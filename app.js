/* Precision Crafting
 * The item list comes from data/crafts.json (in the repo).
 * Crafter names live in a Google Sheet, read and written through a small
 * Apps Script web app (see apps-script/Code.gs). Anyone can add or remove names.
 */

// Paste the Apps Script web app URL here (ends in /exec)
const API_URL = "https://script.google.com/macros/s/AKfycbzkf2nei19BCg7Gm-r74IJir1t5ctmD4wUHlFe_MhzKgRL93s9_CMjVyKw1PJcPHcumgw/exec";

const WOWHEAD = "https://www.wowhead.com/forever";
const ICON_URL = (icon) => `https://wow.zamimg.com/images/wow/icons/medium/${icon}.jpg`;
const NAME_KEY = "precision-crafting:name";

const state = {
  catalog: null,       // from crafts.json
  rows: [],            // from the Sheet: {type,id,name,profession,character}
  rowsLoaded: false,
  rowsError: false,
  prof: "featured",    // "featured" (Frequently Requested), "all", or a profession id
  query: "",
  openForm: null,      // item key whose "add me" form is open
  limit: 100,          // rows shown so far; more load on scroll
  sort: "skill-desc",  // skill-desc | skill | name | rarity | crafters
  group: null,         // subgroup inside the selected profession
  open: true,          // whether the selected profession's submenu is open
  hideBop: true,       // hide items that bind when picked up (nobody else can use them)
};

// Searching jumps to All professions; clearing the search goes back to the
// profession (and subgroup) that was open before
function setQuery(q) {
  const was = state.query.trim(), now = (q || "").trim();
  state.query = q || "";
  if (now && !was && state.prof !== "all") {
    state.beforeSearch = { prof: state.prof, group: state.group };
    state.prof = "all"; state.group = null;
  } else if (!now && was && state.beforeSearch) {
    ({ prof: state.prof, group: state.group } = state.beforeSearch);
    state.beforeSearch = null;
  }
}

// Items that pass the BoP filter
const vis = (items) => state.hideBop ? items.filter((it) => !it.bop) : items;

// Order subgroups appear in the submenu; anything not listed goes before Campsite/Other
const GROUP_ORDER = ["Weapons", "2H Weapons", "Guns", "Shields", "Head", "Goggles & Helmets", "Neck", "Shoulders",
  "Cloaks", "Chest", "Shirts", "Wrists", "Bracers", "Hands", "Gloves", "Waist", "Legs", "Feet", "Boots", "Necklaces",
  "Relics & Off-hands", "Wands & Staves", "Trinkets", "Wearables", "Potions", "Elixirs", "Flasks", "Transmutes",
  "Oils & Dyes", "Stamina", "Strength", "Agility", "Intellect", "Spirit", "Attack Power", "Spell Power", "Healing",
  "Crit & Hit", "Profession Skill", "Other Buffs", "Health Only", "Special Effects",
  "Bags", "Quivers & Pouches", "Armor Kits & Enhancements", "Stones & Enhancements", "Stones & Oils", "Explosives",
  "Gadgets", "Fireworks", "Pets", "Scopes", "Ammo", "Parts", "Rods", "Tools", "Cloth", "Leather", "Materials",
  "Campsite", "Other"];
const groupRank = (g) => { const i = GROUP_ORDER.indexOf(g); return i < 0 ? GROUP_ORDER.length - 2 : i; };

const PAGE = 100;
const FR = "Frequently Requested";
const isMulti = () => state.prof === "all" || state.prof === "featured";
const featured = new Set();      // "item:123" keys from the Sheet
const featuring = new Set();     // keys waiting on Google
const OFFICER_KEY = "precision-crafting:officer";

const $ = (sel) => document.querySelector(sel);
const keyOf = (type, id) => `${type === "spell" ? "spell" : "item"}:${id}`;
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();

/* ---------- Helpers ---------- */
function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v);
  }
  for (const c of children.flat()) {
    if (c == null) continue;
    node.append(c instanceof Node ? c : document.createTextNode(String(c)));
  }
  return node;
}

const norm = (s) => s.toLocaleLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "");

const NAME_RULE = "Enter the character's first and last name (letters only, up to 50 characters).";

function cleanName(s) {
  // Forever names are first and last name (both required): letters, single spaces between words
  s = (s || "").trim().replace(/\s+/g, " ");
  if (s.length > 50 || !/^\p{L}+( \p{L}+)+$/u.test(s)) return null;
  return s.split(" ").map((w) => w.charAt(0).toLocaleUpperCase() + w.slice(1).toLocaleLowerCase()).join(" ");
}

function savedName() {
  try { return localStorage.getItem(NAME_KEY) || ""; } catch { return ""; }
}
function rememberName(n) {
  try { localStorage.setItem(NAME_KEY, n); } catch { /* ignore */ }
}

function wowheadUrl(item) {
  return `${WOWHEAD}/${item.type === "spell" ? "spell" : "item"}=${item.id}`;
}

function refreshTooltips() {
  try {
    if (window.WH?.Tooltips?.refreshLinks) window.WH.Tooltips.refreshLinks();
    else if (window.$WowheadPower?.refreshLinks) window.$WowheadPower.refreshLinks();
  } catch { /* tooltips are a nice-to-have */ }
}

/* ---------- Toast ---------- */
let toastTimer;
function toast(msg, { undo, error } = {}) {
  let t = $("#toast");
  if (!t) { t = el("div", { id: "toast", class: "toast", role: "status" }); document.body.append(t); }
  t.replaceChildren(el("span", {}, msg));
  if (undo) t.append(el("button", { type: "button", onclick: () => { hideToast(); undo(); } }, "Undo"));
  t.className = "toast show" + (error ? " error" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, 5000);
}
function hideToast() { const t = $("#toast"); if (t) t.className = "toast"; }

/* ---------- API ---------- */
function setFeatured(list) {
  if (!Array.isArray(list)) return;
  featured.clear();
  list.forEach((k) => featured.add(k));
}

/* ---------- Frequently Requested (officers only) ---------- */
function officerPw() { try { return localStorage.getItem(OFFICER_KEY) || ""; } catch { return ""; } }
function setOfficerPw(v) { try { v ? localStorage.setItem(OFFICER_KEY, v) : localStorage.removeItem(OFFICER_KEY); } catch { /* ignore */ } }

function askOfficerPw() {
  return new Promise((resolve) => {
    const dlg = $("#officer");
    const input = dlg.querySelector("input");
    input.value = "";
    const done = (v) => { dlg.close(); resolve(v); };
    dlg.querySelector("form").onsubmit = (e) => { e.preventDefault(); done(input.value.trim()); };
    dlg.querySelector("[data-close]").onclick = () => done("");
    dlg.oncancel = () => resolve("");
    dlg.showModal();
    input.focus();
  });
}

async function toggleFeatured(item) {
  const k = keyOf(item.type, item.id);
  if (featuring.has(k)) return;
  let pw = officerPw();
  if (!pw) { pw = await askOfficerPw(); if (!pw) return; }
  const on = !featured.has(k);
  featuring.add(k);
  renderItems();
  try {
    await send({ action: on ? "feature" : "unfeature", type: item.type, id: item.id, password: pw });
    setOfficerPw(pw);
    toast(on ? `Added ${item.name} to ${FR}` : `Removed ${item.name} from ${FR}`);
  } catch (e) {
    if (/password/i.test(e.message)) setOfficerPw("");
    toast(e.message || "Couldn't save. Try again.", { error: true });
  }
  featuring.delete(k);
  render();
}

async function loadRows() {
  if (!API_URL) { state.rowsLoaded = true; return; }
  try {
    const res = await fetch(API_URL, { cache: "no-store" });
    const data = await res.json();
    if (!data.ok) throw new Error(data.error);
    state.rows = data.rows;
    setFeatured(data.featured);
    showStatus("#last-sync", data.lastSync, 7);
    state.itemDetails = new Map((data.items || []).map((d) => [`${d.profession.toLowerCase()}|${d.id}`, d]));
    state.rowsError = false;
  } catch {
    state.rowsError = true;
  }
  state.rowsLoaded = true;
  render();
}

/* ---------- Footer status: last guild sync and Wowhead refresh ---------- */
function showStatus(sel, iso, staleDays) {
  const b = $(sel);
  if (!b) return;
  const wrap = b.parentElement;
  const d = iso ? new Date(iso) : null;
  wrap.classList.remove("stale", "unknown");
  if (!d || isNaN(d)) { b.textContent = "not yet"; wrap.classList.add("unknown"); return; }
  const sameYear = d.getFullYear() === new Date().getFullYear();
  b.textContent = d.toLocaleString(undefined, {
    month: "short", day: "numeric", ...(sameYear ? {} : { year: "numeric" }), hour: "numeric", minute: "2-digit",
  });
  wrap.title = wrap.title.split("\n")[0] + "\n" + d.toLocaleString();
  if (Date.now() - d.getTime() > staleDays * 864e5) wrap.classList.add("stale");
}

async function loadRefreshInfo() {
  try {
    const res = await fetch("data/refresh.json", { cache: "no-cache" });
    const info = res.ok ? await res.json() : {};
    showStatus("#last-wowhead", info.checked, 30);
  } catch {
    showStatus("#last-wowhead", null);
  }
}

async function send(body) {
  // text/plain avoids a CORS preflight, which Apps Script can't answer
  const res = await fetch(API_URL, { method: "POST", body: JSON.stringify(body) });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || "Something went wrong.");
  state.rows = data.rows;
  setFeatured(data.featured);
  return data;
}

// Names waiting on Google to confirm they were saved
const adding = new Map(); // pendingKey -> row

// Manual add/remove is turned off: crafters come from the Blizzard sync
// async function addCrafter(item, profName, character, { quiet } = {}) {
//   const row = { type: item.type, id: item.id, name: item.name, profession: profName, character };
//   const k = pendingKey(item, character);
//   if (adding.has(k)) return;
//   adding.set(k, row);
//   render(); // name shows dimmed with a spinner
//   try {
//     await send({ action: "add", ...row }); // updates state.rows on success
//     if (!quiet) toast(`Added ${character} to ${item.name}`, { undo: () => removeCrafter(item, profName, character, { quiet: true }) });
//   } catch (e) {
//     toast(e.message || "Couldn't save. Try again.", { error: true });
//   }
//   adding.delete(k);
//   render();
// }

// Names waiting on Google to confirm removal: "item:123|name"
const removing = new Set();
const pendingKey = (item, name) => `${keyOf(item.type, item.id)}|${name.toLowerCase()}`;

// async function removeCrafter(item, profName, character, { quiet } = {}) {
//   const k = pendingKey(item, character);
//   if (removing.has(k)) return;
//   removing.add(k);
//   render(); // name stays, spinner replaces the ×
//   try {
//     await send({ action: "remove", type: item.type, id: item.id, character }); // updates state.rows on success
//     if (!quiet) toast(`Removed ${character} from ${item.name}`, { undo: () => addCrafter(item, profName, character, { quiet: true }) });
//   } catch (e) {
//     toast(e.message || "Couldn't remove. Try again.", { error: true });
//   }
//   removing.delete(k);
//   render();
// }

/* ---------- Build the view: catalog + Sheet rows ---------- */
// Recipes above this skill are hidden on the site
const MAX_SKILL = 300;

function buildProfessions() {
  const hidden = new Set(); // items above MAX_SKILL, so their Sheet rows don't come back under "Other"
  const profs = state.catalog.professions.map((p) => ({
    ...p,
    items: p.items.filter((it) => {
      if ((it.skill || 0) <= MAX_SKILL) return true;
      hidden.add(keyOf(it.type || "item", it.id));
      return false;
    }).map((it) => ({
      type: it.type || "item", id: it.id, name: it.name,
      skill: it.skill || 0, source: it.source || "", mf: it.mf || 0, rep: it.rep || "", group: it.group || "Other",
      quality: it.quality ?? 1, bop: !!it.bop, crafters: [],
    })),
  }));
  const byKey = new Map();
  profs.forEach((p) => p.items.forEach((it) => byKey.set(keyOf(it.type, it.id), it)));
  // Where Blizzard's quality or Bind on Pickup differs from Wowhead's, use Blizzard's (found by the guild sync)
  if (state.itemDetails) {
    profs.forEach((p) => p.items.forEach((it) => {
      const det = it.type === "item" && state.itemDetails.get(`${p.name.toLowerCase()}|${it.id}`);
      if (det) { it.quality = det.quality; it.bop = !!det.bop; }
    }));
  }

  const pendingRows = [...adding.values()].map((r) => ({ ...r, pending: true }));
  for (const r of [...state.rows, ...pendingRows]) {
    const k = keyOf(r.type, r.id);
    if (hidden.has(k)) continue;
    let item = byKey.get(k);
    if (!item) {
      // An item someone added that isn't in crafts.json yet
      const prof = profs.find((p) => sameName(p.name, r.profession));
      if (!prof) continue;
      // Quality, group and BoP from Blizzard when the sync has looked them up
      const det = r.type === "item" && state.itemDetails ? state.itemDetails.get(`${prof.name.toLowerCase()}|${r.id}`) : null;
      item = { type: r.type, id: r.id, name: r.name, skill: 0, source: "", rep: "", crafters: [], adding: [],
        group: det ? det.group : "Other", quality: det ? det.quality : 1, bop: det ? !!det.bop : false };
      prof.items.push(item);
      byKey.set(k, item);
    }
    if (item.crafters.some((c) => sameName(c, r.character))) continue;
    if (r.pending) {
      item.adding = item.adding || [];
      if (!item.adding.some((c) => sameName(c, r.character))) item.adding.push(r.character);
    } else {
      item.crafters.push(r.character);
    }
  }
  return profs;
}

/* ---------- Sorting ---------- */
const byName = (a, b) => a.name.localeCompare(b.name);
const SORTS = {
  "skill": (a, b) => a.skill - b.skill || byName(a, b),
  "skill-desc": (a, b) => b.skill - a.skill || byName(a, b),
  "name": byName,
  "rarity": (a, b) => (b.quality ?? 1) - (a.quality ?? 1) || b.skill - a.skill || byName(a, b),
  "crafters": (a, b) => b.crafters.length - a.crafters.length || a.skill - b.skill || byName(a, b),
};

/* ---------- Load more on scroll ---------- */
let moreObserver;
function observeMore(node) {
  if (!("IntersectionObserver" in window)) { state.limit = Infinity; return; }
  moreObserver?.disconnect();
  moreObserver = new IntersectionObserver((entries) => {
    if (entries.some((e) => e.isIntersecting)) {
      moreObserver.disconnect();
      state.limit += PAGE;
      renderItems();
    }
  }, { rootMargin: "600px" });
  moreObserver.observe(node);
}

/* ---------- Rendering ---------- */
let profsCache = [];

function render() {
  profsCache = buildProfessions();
  renderProfs();
  const planning = state.prof === "planner";
  document.body.classList.toggle("planning", planning);
  if (planning) renderPlanner(); else renderItems();
}

/* ---------- Planner ---------- */
// Each person's plan lives in their own browser: [{ k: "i13444" | "s20034", q: 4, c: "Crafter Name" }]
const PLAN_KEY = "precision-crafting:plan";
// Notice shown at the top of the Planner. Set to "" to hide it.
const PLANNER_NOTICE = "Blizzard's recent hotfix changed the mats for many recipes. The mats here aren't updated yet, so double-check amounts in game before you buy.";
let plan = [];
let mats = null;          // data/mats.json: { items: {id: [name, quality, icon]}, mats: {key: [[id, n]]}, yield: {key: n} }
let matsLoading = null;

function loadPlan() {
  try { plan = (JSON.parse(localStorage.getItem(PLAN_KEY) || "[]") || []).filter((p) => p && p.k); } catch { plan = []; }
}
function savePlan() { try { localStorage.setItem(PLAN_KEY, JSON.stringify(plan)); } catch { /* storage off: plan lasts this visit */ } }

function loadMats() {
  if (mats || matsLoading) return matsLoading;
  matsLoading = fetch("data/mats.json", { cache: "no-cache" })
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((d) => { mats = d; if (state.prof === "planner") render(); })
    .catch(() => { mats = { items: {}, mats: {}, yield: {}, failed: true }; if (state.prof === "planner") render(); });
  return matsLoading;
}

const planKey = (item) => (item.type === "spell" ? "s" : "i") + item.id;
// How many one craft makes (most recipes make 1; some ammo, armor kits and bars make several)
const makesOf = (k) => mats?.yield?.[k] || 1;
const roundToCrafts = (k, q) => Math.max(1, Math.ceil(q / makesOf(k))) * makesOf(k);

function planIndex() {
  const idx = new Map();
  for (const p of profsCache) for (const it of p.items) idx.set(planKey(it), { item: it, prof: p });
  return idx;
}

// Mats for one plan line: crafts needed (rounded up for recipes that make several) x reagents
function lineMats(line) {
  const per = mats?.mats?.[line.k];
  if (!per) return null;
  const makes = mats.yield?.[line.k] || 1;
  const crafts = Math.ceil(line.q / makes);
  return { crafts, makes, list: per.map(([id, n]) => [id, n * crafts]) };
}

const matName = (id) => mats?.items?.[id]?.[0] || `Item ${id}`;
const matLink = (id, n) => el("span", { class: "mat" }, `${n}× `,
  el("a", { href: `${WOWHEAD}/item=${id}`, class: `q${mats?.items?.[id]?.[1] ?? 1}`, target: "_blank", rel: "noopener" }, matName(id)));

function addToPlan(item) {
  const k = planKey(item);
  const have = plan.find((p) => p.k === k);
  if (have) { have.q = roundToCrafts(k, have.q + makesOf(k)); } else {
    plan.push({ k, q: makesOf(k), c: item.crafters.length === 1 ? item.crafters[0] : "" });
  }
  savePlan();
  render();
  const box = document.querySelector(`.plan-row[data-k="${k}"] .plan-qty`);
  if (box) box.focus();
}

// WoWSims JSON export: every item ID under player.consumables (single IDs and lists)
function wowsimsIds(text) {
  let data;
  try { data = JSON.parse(text); } catch { return { error: "That isn't valid JSON. Copy the whole export from WoWSims." }; }
  const cons = data?.player?.consumables || data?.consumables;
  if (!cons || typeof cons !== "object") return { error: "No consumables found. Make sure it's the JSON export from WoWSims." };
  const ids = [];
  const walk = (v) => {
    if (Array.isArray(v)) v.forEach(walk);
    else if (typeof v === "number" && v > 0) ids.push(v);
    else if (v && typeof v === "object") Object.values(v).forEach(walk);
  };
  walk(cons);
  return { ids: [...new Set(ids)] };
}

// Icons for crafted items and enchants, from Wowhead's tooltip data (cached per item)
const wowheadIcons = new Map();
function itemIcon(it) {
  const img = el("img", { class: "plan-result-icon", alt: "", loading: "lazy" });
  const k = planKey(it);
  if (!wowheadIcons.has(k)) {
    wowheadIcons.set(k, fetch(`https://nether.wowhead.com/forever/tooltip/${it.type === "spell" ? "spell" : "item"}/${it.id}`)
      .then((r) => (r.ok ? r.json() : null)).then((t) => t?.icon || null).catch(() => null));
  }
  wowheadIcons.get(k).then((icon) => { if (icon) img.src = ICON_URL(icon); else img.classList.add("none"); });
  return img;
}

// Name and quality for items the site doesn't list, from Wowhead's tooltip data (cached)
const wowheadNames = new Map();
function skippedLink(id) {
  // the name sits in its own span so Wowhead's icon (added inside the link) isn't wiped when the name arrives
  const label = el("span", {}, `Item ${id}`);
  const link = el("a", { href: `${WOWHEAD}/item=${id}`, target: "_blank", rel: "noopener", class: "q1" }, label);
  const known = mats?.items?.[id];
  const apply = (name, quality) => { label.textContent = name; link.className = `q${quality ?? 1}`; };
  if (known) { apply(known[0], known[1]); return link; }
  if (!wowheadNames.has(id)) {
    wowheadNames.set(id, fetch(`https://nether.wowhead.com/forever/tooltip/item/${id}`)
      .then((r) => (r.ok ? r.json() : null)).catch(() => null));
  }
  wowheadNames.get(id).then((t) => { if (t?.name) { apply(t.name, t.quality); refreshTooltips(); } });
  return link;
}

function openWowsims() {
  const dlg = $("#wowsims");
  if (!dlg) return;
  const form = dlg.querySelector("form");
  const box = form.querySelector("[name=json]"), count = form.querySelector("[name=count]");
  const preview = dlg.querySelector(".wowsims-preview");
  const idx = planIndex();
  let picked = [];
  const check = () => {
    picked = [];
    if (!box.value.trim()) { preview.replaceChildren(); return; }
    const r = wowsimsIds(box.value);
    if (r.error) { preview.replaceChildren(el("span", { class: "warn" }, r.error)); return; }
    const skipped = [];
    for (const id of r.ids) {
      const hit = idx.get("i" + id);
      if (hit) picked.push(hit.item); else skipped.push(id);
    }
    preview.replaceChildren(
      el("div", {}, picked.length ? `Adds ${picked.length}: ${picked.map((it) => it.name).join(", ")}` : "None of these are crafted by a profession on the site."),
      skipped.length ? el("div", { class: "wowsims-skip" }, `Skipped ${skipped.length} that aren't crafted: `,
        skipped.flatMap((id, i) => [i ? ", " : "", skippedLink(id)])) : null,
    );
    refreshTooltips();
  };
  if (!dlg.dataset.ready) {
    dlg.dataset.ready = "1";
    box.addEventListener("input", check);
    dlg.querySelector("[data-close]").addEventListener("click", () => dlg.close());
    dlg.addEventListener("close", () => document.body.classList.remove("dialog-open"));
    dlg.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.preventDefault(); dlg.close(); } });
    form.addEventListener("submit", (e) => {
      e.preventDefault();
      check();
      if (!picked.length) return;
      const n = Math.max(1, parseInt(count.value, 10) || 1);
      for (const it of picked) {
        const k = planKey(it);
        const have = plan.find((p) => p.k === k);
        if (have) have.q = roundToCrafts(k, have.q + n);
        else plan.push({ k, q: roundToCrafts(k, n), c: it.crafters.length === 1 ? it.crafters[0] : "" });
      }
      savePlan();
      dlg.close();
      toast(`Added ${picked.length} item${picked.length === 1 ? "" : "s"} from WoWSims`);
      render();
    });
  }
  box.value = ""; count.value = "1"; preview.replaceChildren();
  loadMats();
  // Not showModal(): a modal dialog sits in the browser's top layer, above Wowhead's tooltips
  dlg.show();
  dlg.classList.add("floating");
  document.body.classList.add("dialog-open");
  box.focus();
}

function totals(idx) {
  const shop = new Map();                 // mat id -> count
  const mail = new Map();                 // crafter -> { items: [[name, q]], mats: Map }
  for (const line of plan) {
    const hit = idx.get(line.k);
    const m = lineMats(line);
    if (!hit || !m) continue;
    const who = line.c || "";
    if (!mail.has(who)) mail.set(who, { items: [], mats: new Map() });
    const box = mail.get(who);
    box.items.push([hit.item.name, line.q]);
    for (const [id, n] of m.list) {
      shop.set(id, (shop.get(id) || 0) + n);
      box.mats.set(id, (box.mats.get(id) || 0) + n);
    }
  }
  return { shop, mail };
}

const sortMats = (map) => [...map.entries()].sort((a, b) => matName(a[0]).localeCompare(matName(b[0])));

// Older copy method, used when the browser refuses navigator.clipboard (e.g. right after switching
// back from the game window)
function copyFallback(text) {
  const ta = el("textarea", { readonly: "", style: "position:fixed;top:-1000px;opacity:0" });
  ta.value = text;
  document.body.append(ta);
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  ta.remove();
  return ok;
}

async function copyText(text, btn) {
  if (!btn.dataset.label) btn.dataset.label = btn.textContent; // the real label, even if clicked again mid-"Copied!"
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch { ok = copyFallback(text); }
  btn.textContent = ok ? "Copied!" : "Copy failed, click again";
  btn.classList.toggle("copy-failed", !ok);
  clearTimeout(btn._reset);
  btn._reset = setTimeout(() => { btn.textContent = btn.dataset.label; btn.classList.remove("copy-failed"); }, ok ? 2000 : 5000);
}

function renderPlanner() {
  const wrap = $("#items");
  // keep what's being typed in the add box if the page redraws (e.g. crafters finish loading)
  const prevBox = wrap.querySelector(".plan-search");
  const prevText = prevBox?.value || "", hadFocus = prevBox && document.activeElement === prevBox;
  wrap.replaceChildren();
  $("#view-title").textContent = "Planner";
  $("#active-filter").hidden = true;
  $("#empty").hidden = true;
  loadMats();
  const idx = planIndex();
  // once mats (and so yields) are loaded, keep every amount on a whole number of crafts
  if (mats) {
    let fixed = false;
    for (const line of plan) { const r = roundToCrafts(line.k, line.q); if (r !== line.q) { line.q = r; fixed = true; } }
    if (fixed) savePlan();
  }

  // --- add box
  const results = el("div", { class: "plan-results", role: "listbox", hidden: true });
  const input = el("input", { type: "search", class: "plan-search", placeholder: "Search for an item to add to your plan…", autocomplete: "off", "aria-label": "Add an item to your plan" });
  let found = [];
  const showResults = () => {
    const q = norm(input.value.trim());
    results.replaceChildren();
    found = [];
    if (q.length < 2) { results.hidden = true; return; }
    for (const p of profsCache) for (const it of p.items) {
      if (norm(it.name).includes(q)) found.push({ it, p });
    }
    found.sort((a, b) => (norm(a.it.name).startsWith(q) ? 0 : 1) - (norm(b.it.name).startsWith(q) ? 0 : 1) || a.it.name.localeCompare(b.it.name));
    found = found.slice(0, 12);
    if (!found.length) results.append(el("div", { class: "plan-noresult" }, "No recipes match that."));
    for (const { it, p } of found) {
      results.append(el("button", { type: "button", class: "plan-result", onclick: () => { input.value = ""; results.hidden = true; addToPlan(it); } },
        itemIcon(it),
        el("span", { class: `q${it.quality ?? 1}` }, it.name),
        it.bop ? el("span", { class: "tag tag-bop" }, "BoP") : null,
        el("span", { class: "plan-result-prof" }, p.name),
      ));
    }
    results.hidden = false;
  };
  input.addEventListener("input", showResults);
  input.addEventListener("keydown", (e) => {
    if (e.key === "Enter" && found[0]) { e.preventDefault(); input.value = ""; results.hidden = true; addToPlan(found[0].it); }
    if (e.key === "Escape") { input.value = ""; results.hidden = true; }
  });
  if (PLANNER_NOTICE) wrap.append(el("div", { class: "plan-notice", role: "note" }, el("span", { class: "plan-notice-icon", "aria-hidden": "true" }, "!"), PLANNER_NOTICE));
  const simsBtn = el("button", { type: "button", class: "btn btn-ghost", onclick: openWowsims }, "Import from WoWSims");
  wrap.append(el("div", { class: "plan-add" }, el("div", { class: "plan-add-row" }, input, simsBtn), results));
  if (prevText) { input.value = prevText; showResults(); }
  if (hadFocus) input.focus({ preventScroll: true });

  // --- plan rows
  const list = el("div", { class: "plan-list" });
  if (!plan.length) {
    list.append(el("p", { class: "plan-empty" }, "Your plan is empty. Search above to add the things you want made. Your plan is saved in this browser."));
  }
  const rowMats = new Map();
  for (const line of plan) {
    const hit = idx.get(line.k);
    if (!hit) continue;
    const { item, prof } = hit;
    const matsLine = el("div", { class: "plan-mats" });
    rowMats.set(line.k, matsLine);
    const crafter = el("select", { class: "plan-crafter", "aria-label": `Crafter for ${item.name}` },
      el("option", { value: "" }, item.crafters.length ? "Pick a crafter" : "No crafters listed"),
      item.crafters.slice().sort().map((c) => el("option", { value: c }, c)));
    // fill in the only crafter once names have loaded (the item may have been added before they did)
    if (!line.c && !line.picked && item.crafters.length === 1) { line.c = item.crafters[0]; line.picked = true; savePlan(); }
    crafter.value = item.crafters.includes(line.c) ? line.c : "";
    crafter.addEventListener("change", () => { line.c = crafter.value; line.picked = true; savePlan(); refreshOutputs(); });
    const step = makesOf(line.k);
    const qty = el("input", { type: "number", class: "plan-qty", min: String(step), max: "99999", step: String(step), value: String(line.q),
      "aria-label": `How many ${item.name}`, title: step > 1 ? `Makes ${step} per craft` : null });
    qty.addEventListener("input", () => {
      if (!qty.value) return; // let people clear the box while typing
      line.q = Math.max(1, Math.min(99999, parseInt(qty.value, 10) || 0));
      savePlan(); refreshOutputs();
    });
    // in-between amounts round up to whole crafts once you leave the box
    qty.addEventListener("change", () => { line.q = roundToCrafts(line.k, line.q); qty.value = String(line.q); savePlan(); refreshOutputs(); });
    qty.addEventListener("blur", () => { qty.value = String(line.q); });
    const remove = el("button", { type: "button", class: "plan-remove", title: "Remove from plan", "aria-label": `Remove ${item.name}`,
      onclick: () => { plan = plan.filter((p) => p !== line); savePlan(); render(); } }, "×");
    list.append(el("div", { class: "plan-row", "data-k": line.k },
      el("div", { class: "plan-name" },
        el("a", { class: `item-link q${item.quality ?? 1}`, href: wowheadUrl(item), target: "_blank", rel: "noopener" }, item.name),
        el("span", { class: "plan-prof" }, prof.name)),
      crafter, qty, remove, matsLine));
  }
  wrap.append(list);

  // --- shopping and mailing lists
  const shopBody = el("div", { class: "plan-list-body" });
  const mailBody = el("div", { class: "plan-list-body" });
  const mailCopy = el("button", { type: "button", class: "btn btn-ghost btn-sm" }, "Copy all");
  if (plan.length) {
    wrap.append(el("div", { class: "plan-outputs" },
      el("section", { class: "plan-box" }, el("header", {}, el("h3", {}, "Shopping list")), shopBody),
      el("section", { class: "plan-box" }, el("header", {}, el("h3", {}, "Mailing list"), mailCopy), mailBody)));
  }

  function refreshOutputs() {
    for (const line of plan) {
      const box = rowMats.get(line.k);
      if (!box) continue;
      if (!mats) { box.replaceChildren(el("span", { class: "muted" }, "Loading mats…")); continue; }
      const m = lineMats(line);
      if (!m) { box.replaceChildren(el("span", { class: "muted" }, "Mats not known for this one yet.")); continue; }
      const parts = [];
      m.list.forEach(([id, n], i) => { if (i) parts.push(el("span", { class: "sep" }, "·")); parts.push(matLink(id, n)); });
      if (m.makes > 1) parts.push(el("span", { class: "plan-note" }, `(${m.crafts} craft${m.crafts === 1 ? "" : "s"}, makes ${m.makes} each)`));
      box.replaceChildren(...parts);
    }
    if (!plan.length) { $("#view-stats").replaceChildren("Plan what you need, then copy a shopping list and a mailing list"); return; }
    const { shop, mail } = totals(idx);
    $("#view-stats").replaceChildren();

    // Split into what vendors sell for gold and what comes from the Auction House
    const isVendor = (id) => mats?.items?.[id]?.[3] === 1; // only sold by vendors (thread, dyes, vials, flux…)
    const sorted = sortMats(shop);
    const sections = [
      ["Auction House", "Precision AH", sorted.filter(([id]) => !isVendor(id))],
      ["Vendor", "Precision Vendor", sorted.filter(([id]) => isVendor(id))],
    ].filter(([, , rows]) => rows.length);
    shopBody.replaceChildren(...(sections.length ? sections.map(([title, listName, rows]) => {
      const btn = (label, text) => { const b = el("button", { type: "button", class: "btn btn-ghost btn-sm" }, label); b.onclick = () => copyText(text(), b); return b; };
      const plain = () => rows.map(([id, n]) => `${n}x ${matName(id)}`).join("\n");
      // Auctionator: list name, then each item as an exact search with the quantity, separated by ^
      // The list name carries the date and time: importing a name Auctionator already has can keep that
      // list's old items, so each copy makes a fresh list (e.g. "Precision AH Dec 11 11:58")
      const stamp = () => new Date().toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: false }).replace(",", "");
      const auctionator = () => [`${listName} ${stamp()}`, ...rows.map(([id, n]) => `"${matName(id)}";;;;;;;;;;;#;;${n}`)].join("^");
      // TSM: group import string with exact quantities, i:ItemID:Quantity separated by commas
      const tsm = () => rows.map(([id, n]) => `i:${id}:${n}`).join(",");
      return el("div", { class: "shop-section" },
        el("div", { class: "shop-head" },
          el("h4", {}, title),
          el("div", { class: "shop-btns" }, btn("Copy", plain), btn("Auctionator", auctionator), btn("TSM", tsm))),
        ...rows.map(([id, n]) => el("div", { class: "plan-line" }, matLink(id, n))));
    }) : [el("p", { class: "muted" }, mats ? "Nothing to buy." : "Loading mats…")]));

    const groups = [...mail.entries()].sort((a, b) => (a[0] ? 0 : 1) - (b[0] ? 0 : 1) || a[0].localeCompare(b[0]));
    const mailText = ([who, g]) => `${who ? `Mail ${who}` : "No crafter picked yet"} (for ${g.items.map(([n, q]) => `${q}x ${n}`).join(", ")})\n`
      + sortMats(g.mats).map(([id, n]) => `- ${n}x ${matName(id)}`).join("\n");
    mailBody.replaceChildren(...groups.map((grp) => { const [who, g] = grp; const copy = el("button", { type: "button", class: "btn btn-ghost btn-sm" }, "Copy");
      copy.onclick = () => copyText(mailText(grp), copy);
      return el("div", { class: "plan-mail" },
      el("div", { class: "plan-mail-head" },
        who ? el("div", { class: "plan-mail-who" }, "Mail ",
          (() => { const b = el("button", { type: "button", class: "plan-mail-name", title: "Click to copy the name" }, who);
            // a small "Copied!" bubble above the name for 2 seconds; the name itself stays as it is
            b.onclick = () => {
              const show = (msg) => { b.dataset.bubble = msg; b.classList.add("bubble"); clearTimeout(b._t); b._t = setTimeout(() => b.classList.remove("bubble"), 2000); };
              navigator.clipboard.writeText(who).then(() => show("Copied!"), () => show("Couldn't copy"));
            };
            return b; })())
          : el("div", { class: "plan-mail-who none" }, "No crafter picked yet"), copy),
      el("div", { class: "plan-mail-for" }, "for " + g.items.map(([n, q]) => `${q}× ${n}`).join(", ")),
      ...sortMats(g.mats).map(([id, n]) => el("div", { class: "plan-line" }, matLink(id, n)))); }));

    mailCopy.onclick = () => copyText(groups.map(mailText).join("\n\n"), mailCopy);
    refreshTooltips();
  }
  refreshOutputs();
}


function renderProfs() {
  const nav = $("#profs");
  nav.replaceChildren();
  const total = profsCache.reduce((n, p) => n + vis(p.items).length, 0);
  const fr = profsCache.reduce((n, p) => n + vis(p.items).filter((it) => featured.has(keyOf(it.type, it.id))).length, 0);
  // Planner sits on top, set apart from the lists below it
  const plannerBtn = () => { const b = profButton("planner", "Planner", null, plan.length || "", "✎"); b.classList.add("planner-btn"); return b; };
  const buttons = [
    plannerBtn(),
    profButton("featured", FR, null, state.rowsLoaded ? fr : "…", "★"),
    profButton("all", "All professions", null, total, "◆"),
  ];

  if (MOBILE.matches) {
    // Phones: one sideways row of professions, then one row of the open profession's subgroups
    for (const p of profsCache) buttons.push(profButton(p.id, p.name, p.icon, vis(p.items).length));
    const rows = [el("div", { class: "scroll-row prof-row" }, buttons)];
    const cur = profsCache.find((p) => p.id === state.prof);
    if (cur) rows.push(subnav(cur));
    for (const row of rows) {
      const wrap = el("div", { class: "scroll-wrap" }, row,
        el("span", { class: "scroll-hint left", "aria-hidden": "true" }, "‹"),
        el("span", { class: "scroll-hint right", "aria-hidden": "true" }, "›"));
      nav.append(wrap);
      // keep the selected one in view, then show fades/arrows where there's more to scroll to
      const active = row.querySelector(".active");
      if (active) row.scrollLeft = active.offsetLeft - row.offsetLeft - 40;
      const hints = () => {
        wrap.classList.toggle("more-left", row.scrollLeft > 4);
        wrap.classList.toggle("more-right", row.scrollLeft + row.clientWidth < row.scrollWidth - 4);
      };
      row.addEventListener("scroll", hints, { passive: true });
      requestAnimationFrame(hints);
    }
    return;
  }

  nav.append(...buttons);
  for (const p of profsCache) {
    nav.append(profButton(p.id, p.name, p.icon, vis(p.items).length));
    if (state.prof === p.id && state.open) nav.append(subnav(p));
  }
}

const MOBILE = window.matchMedia("(max-width: 820px)");
MOBILE.addEventListener?.("change", () => { if (profsCache.length) renderProfs(); });

function subnav(prof) {
  const counts = new Map();
  for (const it of vis(prof.items)) counts.set(it.group, (counts.get(it.group) || 0) + 1);
  const groups = [...counts.keys()].sort((a, b) => groupRank(a) - groupRank(b) || a.localeCompare(b));
  const btn = (g, label, n) => el("button", {
    class: "sub-btn" + (state.group === g ? " active" : ""),
    type: "button",
    "aria-pressed": state.group === g ? "true" : "false",
    onclick: () => { state.group = g; state.openForm = null; update(); },
  }, el("span", { class: "name" }, label), el("span", { class: "count" }, n));
  return el("div", { class: "subnav", role: "group", "aria-label": `${prof.name} groups` },
    btn(null, `All ${prof.name}`, vis(prof.items).length),
    groups.map((g) => btn(g, g, counts.get(g))),
  );
}

function profButton(id, name, icon, count, glyph = "★") {
  const isProf = id !== "all" && id !== "featured" && id !== "planner";
  return el("button", {
    class: "prof-btn" + (state.prof === id ? " active" : "") + (isProf && state.prof === id && state.open ? " open" : ""),
    type: "button",
    "aria-pressed": state.prof === id ? "true" : "false",
    "aria-expanded": isProf ? String(state.prof === id && state.open) : null,
    onclick: () => {
      if (state.prof === id) { if (!MOBILE.matches) { state.open = !state.open; renderProfs(); } return; }
      state.prof = id; state.group = null; state.open = true; state.openForm = null; state.beforeSearch = null; update();
    },
  },
    icon ? el("img", { src: ICON_URL(icon), alt: "", loading: "lazy" }) : el("span", { class: "all-icon" + (id === "featured" ? " fr-icon" : id === "planner" ? " plan-icon" : "") }, glyph),
    el("span", { class: "name" }, name),
    count === "" ? null : el("span", { class: "count" }, count),
    isProf ? el("span", { class: "caret", "aria-hidden": "true" }, "▸") : null,
  );
}

function matches(item, q) {
  if (!q) return { show: true, crafterHits: new Set() };
  const crafterHits = new Set(item.crafters.filter((c) => norm(c).includes(q)));
  const nameHit = norm(item.name).includes(q) || String(item.id) === q
    || norm(item.source).includes(q) || norm(item.rep).includes(q)
    || (item.mf > 0 && norm("merchant's favor").includes(q));
  return { show: nameHit || crafterHits.size > 0, crafterHits };
}

function renderItems() {
  const wrap = $("#items");
  wrap.replaceChildren();
  const q = norm(state.query.trim());

  const profs = isMulti() ? profsCache : profsCache.filter((p) => p.id === state.prof);
  let shown = 0, withCrafters = 0, drawn = 0, bopHidden = 0;
  const names = new Set();

  for (const prof of profs) {
    const items = [...prof.items].sort(SORTS[state.sort] || SORTS["skill-desc"]);
    let titled = false;
    for (const item of items) {
      if (state.prof === "featured" && !featured.has(keyOf(item.type, item.id))) continue;
      if (state.group && !isMulti() && item.group !== state.group) continue;
      const m = matches(item, q);
      if (!m.show) continue;
      if (state.hideBop && item.bop) { bopHidden++; continue; }
      shown++;
      if (item.crafters.length) withCrafters++;
      item.crafters.forEach((c) => names.add(c.toLowerCase()));
      // Only build the first `limit` cards; the rest load as you scroll
      if (drawn >= state.limit) continue;
      if (!titled && isMulti()) {
        wrap.append(el("h3", { class: "group-title" }, el("img", { src: ICON_URL(prof.icon), alt: "" }), prof.name));
        titled = true;
      }
      if (drawn === 0) wrap.append(listHeader());
      wrap.append(card(item, prof, m.crafterHits));
      drawn++;
    }
  }

  if (drawn < shown) {
    const more = el("div", { class: "load-more" }, `Showing ${drawn} of ${shown}. Scroll for more`);
    wrap.append(more);
    observeMore(more);
  }

  const profName = profsCache.find((p) => p.id === state.prof)?.name;
  $("#view-title").textContent = state.prof === "featured" ? FR : state.prof === "all" ? "All professions"
    : state.group ? `${profName} · ${state.group}` : profName;

  let stats = `${shown} item${shown === 1 ? "" : "s"}`;
  if (state.rowsLoaded) stats += ` · ${withCrafters} with crafters · ${names.size} crafter${names.size === 1 ? "" : "s"}`;
  if (bopHidden) stats += ` · ${bopHidden} BoP hidden`;
  if (state.rowsError) stats += " · couldn't load names, try refreshing";
  const statsEl = $("#view-stats");
  statsEl.replaceChildren(stats);
  if (!state.rowsLoaded) {
    statsEl.append(el("span", { class: "loading-pill" }, el("span", { class: "chip-spin" }), "Loading crafters…"));
  }

  const empty = $("#empty");
  empty.textContent = state.prof === "featured" && !state.query.trim()
    ? (state.rowsLoaded ? `Nothing here yet. Officers can click the ☆ next to any item to add it to ${FR}.` : "Loading…")
    : "Nothing matches that search.";
  empty.hidden = shown > 0;

  const af = $("#active-filter");
  if (state.query.trim()) {
    af.hidden = false;
    af.replaceChildren(
      el("span", {}, "Showing results for "),
      el("b", {}, `“${state.query.trim()}”`),
      el("button", { type: "button", onclick: () => { $("#search").value = ""; setQuery(""); update(); } }, "Clear"),
    );
  } else {
    af.hidden = true;
  }

  refreshTooltips();

  const input = wrap.querySelector(".add-form input");
  if (input && document.activeElement !== input && !input.dataset.focused) { input.dataset.focused = "1"; input.focus({ preventScroll: true }); }
}

function starButton(item) {
  if (!API_URL) return null;
  const k = keyOf(item.type, item.id);
  if (featuring.has(k)) return el("span", { class: "star-spin chip-spin", role: "status", "aria-label": "Saving" });
  const on = featured.has(k);
  return el("button", {
    class: "star" + (on ? " on" : ""),
    type: "button",
    title: on ? `In ${FR} (officers can remove)` : `Add to ${FR} (officers only)`,
    "aria-label": on ? `Remove ${item.name} from ${FR}` : `Add ${item.name} to ${FR}`,
    "aria-pressed": on ? "true" : "false",
    onclick: () => toggleFeatured(item),
  }, on ? "★" : "☆");
}

function listHeader() {
  return el("div", { class: "row row-head", "aria-hidden": "true" },
    el("div", { class: "c-name" }, "Item"),
    el("div", { class: "c-skill" }, "Skill"),
    el("div", { class: "c-meta" }, "Source"),
    el("div", { class: "c-crafters" }, "Crafters"),
  );
}

function card(item, prof, crafterHits) {
  const k = keyOf(item.type, item.id);
  const editable = !!API_URL;

  const addingNames = (item.adding || []).filter((n) => !item.crafters.some((c) => sameName(c, n)));

  // Manual adding is turned off: crafters come from the Blizzard sync
  const addControl = null;
  // "Add" control that sits after the crafter names
//   let addControl = null;
//   if (editable && state.openForm === k) {
//     const input = el("input", {
//       type: "text",
//       placeholder: "First Last",
//       maxlength: "50",
//       autocomplete: "off",
//       "aria-label": "Character name",
//       value: savedName(),
//     });
//     const submit = (e) => {
//       e.preventDefault();
//       const n = cleanName(input.value);
//       if (!n) { toast(NAME_RULE, { error: true }); return; }
//       rememberName(n);
//       state.openForm = null;
//       if (item.crafters.some((c) => sameName(c, n))) { toast(`${n} is already on ${item.name}`); render(); return; }
//       addCrafter(item, prof.name, n);
//     };
//     addControl = el("form", { class: "add-form", onsubmit: submit },
//       input,
//       el("button", { class: "btn btn-gold", type: "submit" }, "Add"),
//       el("button", { class: "btn btn-ghost btn-icon", type: "button", title: "Cancel", "aria-label": "Cancel", onclick: () => { state.openForm = null; render(); } }, "×"),
//     );
//     input.addEventListener("keydown", (e) => { if (e.key === "Escape") { state.openForm = null; render(); } });
//   } else if (editable) {
//     addControl = el("button", {
//       class: "add-chip",
//       type: "button",
//       title: `I can craft ${item.name}`,
//       "aria-label": `Add yourself as a crafter of ${item.name}`,
//       onclick: () => { state.openForm = k; render(); },
//     }, "Add");
//   }

  const crafters = !state.rowsLoaded
    ? el("span", { class: "crafters-loading", title: "Loading crafters" }, el("span", { class: "chip-spin" }))
    : el("div", { class: "crafters" },
        [...item.crafters].sort((a, b) => a.localeCompare(b)).map((name) =>
          el("span", { class: "chip" + (crafterHits.has(name) ? " hit" : "") + (removing.has(pendingKey(item, name)) ? " removing" : "") },
            el("button", {
              class: "chip-name",
              type: "button",
              title: `Show everything ${name} can craft`,
              onclick: () => { $("#search").value = name; state.query = name; state.prof = "all"; update(); },
            }, name),
//             editable && removing.has(pendingKey(item, name))
//               ? el("span", { class: "chip-spin", role: "status", "aria-label": `Removing ${name}` })
//               : editable ? el("button", {
//               class: "chip-x",
//               type: "button",
//               title: `Remove ${name}`,
//               "aria-label": `Remove ${name} from ${item.name}`,
//               onclick: () => removeCrafter(item, prof.name, name),
//             }, "×") : null,
          )),
        addingNames.map((name) =>
          el("span", { class: "chip removing" },
            el("span", { class: "chip-name" }, name),
            el("span", { class: "chip-spin", role: "status", "aria-label": `Saving ${name}` }),
          )),
        addControl,
        !item.crafters.length ? el("span", { class: "none" }, "None yet") : null,
      );

  return el("article", { class: "row" + (state.openForm === k ? " editing" : "") },
    el("div", { class: "c-name" },
      starButton(item),
      el("a", { class: `item-link q${item.quality ?? 1}`, href: wowheadUrl(item), target: "_blank", rel: "noopener" }, item.name),
      item.bop ? el("span", { class: "tag tag-bop", title: "Binds when picked up: only the crafter can use it" }, "BoP") : null,
    ),
    el("div", { class: "c-skill", title: "Skill needed" }, item.skill || ""),
    el("div", { class: "c-meta" },
      el("span", { class: "src" }, item.source || "Unknown source"),
      item.mf ? el("span", { class: "mf", title: "Cost at the Azeroth Commerce Authority camp" }, `${item.mf} Merchant's Favor`) : null,
      item.rep ? el("span", { class: "rep" }, item.rep) : null,
    ),
    el("div", { class: "c-crafters" }, crafters),
  );
}

function update() {
  state.limit = PAGE;
  render();
  const params = new URLSearchParams();
  if (state.prof !== "featured") params.set("p", state.prof);
  if (state.group && !isMulti()) params.set("g", state.group);
  if (state.sort !== "skill-desc") params.set("s", state.sort);
  if (!state.hideBop) params.set("bop", "1");
  if (state.query.trim()) params.set("q", state.query.trim());
  const qs = params.toString();
  history.replaceState(null, "", qs ? `?${qs}` : location.pathname);
}

/* ---------- Manual adding (Add an item, Import) is turned off: crafters come from the Blizzard sync ---------- */
// /* ---------- Add a new item dialog ---------- */
// function setupAddItem() {
//   const dlg = $("#add-item");
//   const btn = $("#add-new-item");
//   if (!btn) return;
//   // Hide the button if the backend isn't set, or if an older cached page has no dialog
//   if (!API_URL || !dlg) { btn.hidden = true; return; }

//   const sel = dlg.querySelector("[name=profession]");
//   sel.replaceChildren(...state.catalog.professions.map((p) => el("option", { value: p.name }, p.name)));

//   btn.addEventListener("click", () => {
//     dlg.querySelector("[name=character]").value = savedName();
//     const current = state.catalog.professions.find((p) => p.id === state.prof);
//     if (current) sel.value = current.name;
//     dlg.showModal();
//   });
//   dlg.querySelector("[data-close]").addEventListener("click", () => dlg.close());

//   dlg.querySelector("form").addEventListener("submit", (e) => {
//     e.preventDefault();
//     const f = new FormData(e.target);
//     const link = String(f.get("link") || "").trim();
//     const m = link.match(/(item|spell)[=/](\d+)/i) || link.match(/^()(\d+)$/);
//     if (!m) { toast("Paste a Wowhead link like wowhead.com/forever/item=13510", { error: true }); return; }
//     const type = (m[1] || "item").toLowerCase();
//     const id = Number(m[2]);
//     const name = String(f.get("name") || "").trim();
//     const n = cleanName(String(f.get("character") || ""));
//     if (!name) { toast("Add the item's name.", { error: true }); return; }
//     if (!n) { toast(NAME_RULE, { error: true }); return; }
//     rememberName(n);
//     dlg.close();
//     e.target.reset();
//     addCrafter({ type, id, name }, String(f.get("profession")), n);
//   });
// }

// /* ---------- Bulk import from the addon ---------- */
// function parseImport(text) {
//   const t = (text || "").replace(/\r/g, "");
//   const at = t.indexOf("PCX1|");
//   if (at < 0) return null;
//   const line = t.slice(at).split("\n")[0].trim();
//   const parts = line.split("|");
//   const character = cleanName(parts[1]);
//   const index = new Map();
//   for (const p of state.catalog.professions) {
//     for (const it of p.items) index.set(keyOf(it.type || "item", it.id), { it, prof: p.name });
//   }
//   for (const r of state.rows) if (!index.has(keyOf(r.type, r.id))) index.set(keyOf(r.type, r.id), { it: r, prof: r.profession });
//   const profs = [];
//   const items = [];
//   for (const chunk of parts.slice(2)) {
//     const i = chunk.indexOf(":");
//     if (i < 1) continue;
//     const name = chunk.slice(0, i).trim();
//     const prof = state.catalog.professions.find((p) => sameName(p.name, name));
//     const tokens = chunk.slice(i + 1).split(",").filter(Boolean);
//     let matched = 0;
//     for (const t of tokens) {
//       // i<itemID> / s<spellID>, or from the chat commands: <itemID> / -<spellID>
//       const m = t.match(/^([is])(\d+)$/) || t.match(/^(-?)(\d+)$/);
//       if (!m) continue;
//       const isSpell = m[1] === "s" || m[1] === "-";
//       const hit = index.get(keyOf(isSpell ? "spell" : "item", +m[2]));
//       if (!hit || !prof) continue;
//       matched++;
//       items.push({ type: hit.it.type || "item", id: hit.it.id, name: hit.it.name, profession: prof.name });
//     }
//     profs.push({ name, known: !!prof, total: tokens.length, matched });
//   }
//   return { character, profs, items };
// }

// function setupImport() {
//   const dlg = $("#import");
//   const btn = $("#import-btn");
//   if (!dlg || !btn) return;
//   if (!API_URL) { btn.hidden = true; return; }
//   const form = dlg.querySelector("form");
//   const area = form.querySelector("textarea");
//   const preview = form.querySelector(".import-preview");
//   const nameInput = form.querySelector("[name=character]");
//   let nameEdited = false;
//   const submit = form.querySelector("button[type=submit]");
//   let parsed = null;

//   const refresh = () => {
//     parsed = parseImport(area.value);
//     // Use the name from the export unless the person typed their own
//     if (!nameEdited) nameInput.value = parsed?.character || "";
//     preview.replaceChildren();
//     submit.disabled = true;
//     if (!area.value.trim()) return;
//     if (!parsed) { preview.append(el("p", { class: "import-bad" }, "That doesn't look like a Precision Crafting export. It should start with PCX1|")); return; }
//     const who = cleanName(nameInput.value);
//     if (!who) { preview.append(el("p", { class: "import-bad" }, NAME_RULE)); return; }
//     parsed.character = who;
//     preview.append(el("p", {}, "Saving as: ", el("b", {}, who)));
//     preview.append(el("ul", {}, parsed.profs.map((p) => el("li", {},
//       el("b", {}, p.name), ": ",
//       p.known ? `${p.matched} of ${p.total} recipes found on the site` : "not tracked on this site, skipped"))));
//     submit.disabled = parsed.items.length === 0;
//     submit.textContent = parsed.items.length ? `Import ${parsed.items.length} recipes` : "Import";
//   };
//   area.addEventListener("input", refresh);
//   nameInput.addEventListener("input", () => { nameEdited = nameInput.value.trim() !== ""; refresh(); });

//   const copyBtn = form.querySelector("#copy-aura");
//   copyBtn?.addEventListener("click", async () => {
//     try {
//       const text = (await (await fetch("downloads/PrecisionCrafting.weakaura.txt", { cache: "no-cache" })).text()).trim();
//       await navigator.clipboard.writeText(text);
//       copyBtn.textContent = "Copied!";
//     } catch {
//       copyBtn.textContent = "Copy failed";
//       toast("Couldn't copy automatically. Open downloads/PrecisionCrafting.weakaura.txt and copy it from there.", { error: true });
//     }
//     setTimeout(() => { copyBtn.textContent = "Copy aura"; }, 2000);
//   });
//   // Chat command export (no install). Each line must stay under WoW's 255-character chat limit.
//   const CHAT_CMDS = [
//       "/run local C=C_TradeSkillUI T={}for _,r in next,C.GetAllRecipeIDs()do if C.GetRecipeInfo(r).learned then T[#T+1]=(C.GetRecipeOutputItemData(r)or{}).itemID or-r end end P=C.GetBaseProfessionInfo().professionName N=strjoin(\" \",UnitFullName(\"player\"))",
//       "/run local e=CreateFrame(\"EditBox\",nil,UIParent,\"InputBoxTemplate\")e:SetSize(500,200)e:SetPoint(\"CENTER\")e:SetMultiLine(1)e:SetMaxLetters(0)e:SetText(\"PCX1|\"..N..\"|\"..P..\":\"..table.concat(T,\",\"))e:SetScript(\"OnEscapePressed\",e.Hide)"
//   ];
//   form.querySelectorAll("[data-copy-cmd]").forEach((b) => {
//     const label = b.textContent;
//     b.addEventListener("click", async () => {
//       try {
//         await navigator.clipboard.writeText(CHAT_CMDS[b.dataset.copyCmd]);
//         b.textContent = "Copied!";
//       } catch {
//         b.textContent = "Copy failed";
//       }
//       setTimeout(() => { b.textContent = label; }, 2000);
//     });
//   });
//   dlg.querySelector("[data-close]").addEventListener("click", () => dlg.close());
//   btn.addEventListener("click", () => { area.value = ""; nameInput.value = ""; nameEdited = false; refresh(); dlg.showModal(); area.focus(); });

//   form.addEventListener("submit", async (e) => {
//     e.preventDefault();
//     if (!parsed || !parsed.items.length) return;
//     submit.disabled = true;
//     submit.replaceChildren(el("span", { class: "chip-spin" }), " Importing…");
//     try {
//       const replaceProfessions = form.querySelector("[name=replace]").checked
//         ? parsed.profs.filter((p) => p.known).map((p) => p.name) : [];
//       const data = await send({ action: "bulk", character: parsed.character, items: parsed.items, replaceProfessions });
//       rememberName(parsed.character);
//       dlg.close();
//       toast(`Added ${parsed.character} to ${data.added} new recipe${data.added === 1 ? "" : "s"}` + (data.removed ? `, removed ${data.removed}` : "") + ".");
//       render();
//     } catch (err) {
//       toast(err.message || "Import failed. Try again.", { error: true });
//       refresh();
//     }
//   });
// }

/* ---------- Init ---------- */
function syncTopbar() {
  const bar = document.querySelector(".topbar");
  if (bar) document.documentElement.style.setProperty("--topbar-h", bar.offsetHeight + "px");
}

async function init() {
  syncTopbar();
  window.addEventListener("resize", syncTopbar);
  const params = new URLSearchParams(location.search);
  state.prof = params.get("p") || "featured";
  state.group = params.get("g") || null;
  state.sort = SORTS[params.get("s")] ? params.get("s") : "skill-desc";
  $("#sort").value = state.sort;
  state.hideBop = params.get("bop") !== "1";
  const bopBox = $("#hide-bop");
  if (bopBox) {
    bopBox.checked = state.hideBop;
    bopBox.addEventListener("change", (e) => { state.hideBop = e.target.checked; state.openForm = null; update(); });
  }
  $("#sort").addEventListener("change", (e) => { state.sort = e.target.value; update(); });
  state.query = params.get("q") || "";
  $("#search").value = state.query;

  try {
    const res = await fetch("data/crafts.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(res.status);
    state.catalog = await res.json();
  } catch {
    $("#items").replaceChildren(el("p", { class: "load-error" },
      "Couldn't load data/crafts.json. If you opened index.html straight from disk, run a local server instead (see README)."));
    return;
  }

  if (!isMulti() && state.prof !== "planner" && !state.catalog.professions.some((p) => p.id === state.prof)) state.prof = "featured";
  loadPlan();
  if (state.prof === "planner") loadMats();

  let t;
  $("#search").addEventListener("input", (e) => {
    clearTimeout(t);
    t = setTimeout(() => { setQuery(e.target.value); state.openForm = null; update(); }, 120);
  });
  document.addEventListener("keydown", (e) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
    if (e.key === "/" && !typing) { e.preventDefault(); $("#search").focus(); }
    if (e.key === "Escape" && document.activeElement === $("#search")) { $("#search").value = ""; setQuery(""); update(); }
  });
  // Pick up other people's changes when coming back to the tab
  document.addEventListener("visibilitychange", () => { if (!document.hidden && state.openForm === null) loadRows(); });

//   try { setupAddItem(); } catch (e) { console.error(e); }
//   try { setupImport(); } catch (e) { console.error(e); }
  update();
  loadRows();
  loadRefreshInfo();
}

init();
