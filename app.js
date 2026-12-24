/* Precision Crafting
 *
 * The recipe list comes from data/crafts.json and the mats from data/mats.json (both in the repo).
 * Crafter names live in a Google Sheet, filled by the Blizzard guild sync and read through a small
 * Apps Script web app (see apps-script/). Plans are saved in each person's own browser.
 *
 * Sections: settings, state, helpers, Wowhead icons and tooltips, guild data, search, list,
 * skill ruler, crafters, planner, page parts, navigation, start.
 */

/* ---------- Settings ---------- */
// The Apps Script web app URL (ends in /exec)
const API_URL = "https://script.google.com/macros/s/AKfycbzkf2nei19BCg7Gm-r74IJir1t5ctmD4wUHlFe_MhzKgRL93s9_CMjVyKw1PJcPHcumgw/exec";
const WOWHEAD = "https://www.wowhead.com/forever";
const NETHER = "https://nether.wowhead.com/forever/tooltip";
const ICON_URL = (icon) => `https://wow.zamimg.com/images/wow/icons/medium/${icon}.jpg`;

const MAX_SKILL = 300;      // recipes above this are hidden on the site
const PAGE = 80;            // rows drawn at a time; more load as you scroll
const PLANNER_NOTICE = "";  // a notice at the top of the Planner, "" to hide it
const FR = "Frequently Requested";

const STORE = {
  plan: "precision-crafting:plan",
  officer: "precision-crafting:officer",
  guild: "precision-crafting:guild",      // last crafter names, shown right away on the next visit
  seen: "precision-crafting:seen",        // what this browser saw last time, to spot new recipes
  news: "precision-crafting:news",
  lists: "precision-crafting:lists",      // saved lists: [{ name, lines }]
  list: "precision-crafting:list",        // the one last saved or opened
  icons: "precision-crafting:icons",
};

// Short names used on phones and in the crafters list
const SHORT = { alchemy: "Alch", blacksmithing: "BS", enchanting: "Ench", engineering: "Engi", leatherworking: "LW", tailoring: "Tailor", cooking: "Cook" };
const RARITY = { 1: "Common", 2: "Uncommon", 3: "Rare", 4: "Epic", 5: "Legendary" };

// What people type in raid chat
const SLANG = {
  fap: "free action potion", lap: "living action potion", lip: "limited invulnerability potion",
  gfpp: "greater fire protection potion", gnpp: "greater nature protection potion", gspp: "greater shadow protection potion",
  gfrpp: "greater frost protection potion", gapp: "greater arcane protection potion",
  mmp: "major mana potion", smp: "superior mana potion", mrp: "mighty rage potion", gsp: "greater stoneshield potion",
  gae: "greater arcane elixir", esp: "elixir of shadow power", eosp: "elixir of shadow power",
  goa: "gift of arthas", bwo: "brilliant wizard oil", bmo: "brilliant mana oil", mongo: "mongoose",
};

// Order groups appear in the menu; anything not listed goes before Campsite and Other
const GROUP_ORDER = ["Weapons", "2H Weapons", "Guns", "Shields", "Head", "Goggles & Helmets", "Neck", "Shoulders",
  "Cloaks", "Chest", "Shirts", "Wrists", "Bracers", "Hands", "Gloves", "Waist", "Legs", "Feet", "Boots", "Necklaces",
  "Relics & Off-hands", "Wands & Staves", "Trinkets", "Wearables", "Potions", "Elixirs", "Flasks", "Transmutes",
  "Oils & Dyes", "Stamina", "Strength", "Agility", "Intellect", "Spirit", "Attack Power", "Spell Power", "Healing",
  "Crit & Hit", "Profession Skill", "Other Buffs", "Health Only", "Special Effects",
  "Bags", "Quivers & Pouches", "Armor Kits & Enhancements", "Stones & Enhancements", "Stones & Oils", "Explosives",
  "Gadgets", "Fireworks", "Pets", "Scopes", "Ammo", "Parts", "Rods", "Tools", "Cloth", "Leather", "Materials",
  "Campsite", "Other"];
const groupRank = (g) => { const i = GROUP_ORDER.indexOf(g); return i < 0 ? GROUP_ORDER.length - 2 : i; };

// Where a recipe comes from, for the filters
const SOURCES = {
  trainer: ["Trainer", (it) => /\bTrainer\b/.test(it.source)],
  vendor: ["Vendor", (it) => /\bVendor\b/.test(it.source) && !it.mf],
  favor: ["Merchant's Favor", (it) => it.mf > 0],
  drop: ["Drop", (it) => /\bDrop:|World drop|Fishing|Pickpocket/.test(it.source)],
  quest: ["Quest", (it) => /\bQuest\b/.test(it.source)],
  rep: ["Reputation", (it) => !!it.rep],
  unknown: ["Unknown", (it) => !it.source],
};

const SORTS = {
  "skill-desc": ["Skill: high to low", (a, b) => b.skill - a.skill || byName(a, b)],
  "skill": ["Skill: low to high", (a, b) => a.skill - b.skill || byName(a, b)],
  "name": ["Name: A to Z", (a, b) => byName(a, b)],
  "rarity": ["Rarity: best first", (a, b) => b.quality - a.quality || b.skill - a.skill || byName(a, b)],
  "crafters": ["Most crafters", (a, b) => b.crafters.length - a.crafters.length || b.skill - a.skill || byName(a, b)],
};
const byName = (a, b) => a.name.localeCompare(b.name);

/* ---------- State ---------- */
const fresh = () => ({
  view: "featured",     // featured | all | crafters | crafter | planner | a profession id
  group: null,          // group inside a profession
  who: null,            // crafter name when view is "crafter"
  only: false,          // on a crafter's page: only recipes nobody else has
  query: "",
  sort: "skill-desc",
  hideBop: true,        // hide items that bind when picked up (nobody else can use them)
  skill: [0, MAX_SKILL],
  rarity: new Set(),
  source: new Set(),
  missing: false,       // only recipes nobody in the guild has
  item: null,           // open row, "i13510" or "s20034"
});
const state = fresh();

const app = {
  catalog: null,        // data/crafts.json
  rows: [],             // guild rows: {type, id, name, profession, character}
  details: null,        // Blizzard's quality, group and BoP for some items
  featured: new Set(),  // "i123" keys from the Sheet
  featuring: new Set(), // keys waiting on Google
  loaded: false,        // crafter names are on screen (fresh or saved)
  saved: false,         // names shown are from the last visit, new ones on the way
  failed: false,        // couldn't reach Google
  lastSync: null,
  fetchedAt: 0,
  profs: [],            // professions with their items and crafters
  index: new Map(),     // "i123" -> item
  people: new Map(),    // crafter name -> { name, items, profs: Map(id -> count), only }
  limit: PAGE,
  open: true,           // the selected profession's group menu is open
  before: null,         // where the search started, to go back to when it's cleared
  filtersOpen: false,
  resultSort: null,     // order of search results, when someone picks one over "Best match"
  coverage: null,       // "What the guild can craft" opened or closed by hand
  hold: null,           // keeps the page where it should be while names are still arriving
  peopleProf: null, peopleSort: "name",
  saving: false,        // naming a list to save
  listsOpen: false,     // the saved lists menu
};

const PHONE = matchMedia("(max-width: 820px)");
// On phones only the part above the bottom bar scrolls, so the browser never moves the bar
const scroller = () => (PHONE.matches ? $("#page") : document.scrollingElement);
const scrolled = () => Math.round(scroller().scrollTop);
const TOUCH = matchMedia("(hover: none)");

/* ---------- Helpers ---------- */
const $ = (sel, root = document) => root.querySelector(sel);

function el(tag, attrs = {}, ...children) {
  const node = document.createElement(tag);
  for (const [k, v] of Object.entries(attrs)) {
    if (v == null || v === false) continue;
    if (k === "class") node.className = v;
    else if (k.startsWith("on")) node.addEventListener(k.slice(2), v);
    else node.setAttribute(k, v === true ? "" : v);
  }
  node.append(...children.flat(3).filter((c) => c != null && c !== false).map((c) => (c instanceof Node ? c : String(c))));
  return node;
}

function icon(name, cls = "") {
  const NS = "http://www.w3.org/2000/svg";
  const svg = document.createElementNS(NS, "svg"), use = document.createElementNS(NS, "use");
  svg.setAttribute("class", `i ${cls}`.trim());
  svg.setAttribute("aria-hidden", "true");
  use.setAttribute("href", `#i-${name}`);
  svg.append(use);
  return svg;
}

const norm = (s) => String(s || "").toLocaleLowerCase().normalize("NFD").replace(/\p{Diacritic}/gu, "").replace(/[’']/g, "");
const sameName = (a, b) => a.toLowerCase() === b.toLowerCase();
const plural = (n, one, many = one + "s") => `${n.toLocaleString()} ${n === 1 ? one : many}`;
const listOf = (names) => (names.length < 2 ? names.join("") : `${names.slice(0, -1).join(", ")} and ${names[names.length - 1]}`);
const keyOf = (type, id) => (type === "spell" ? "s" : "i") + id;
const sheetKey = (k) => (k[0] === "s" ? "spell:" : "item:") + k.slice(1);
const fromSheetKey = (k) => (k.startsWith("spell:") ? "s" : "i") + k.split(":")[1];
const wowheadUrl = (k) => `${WOWHEAD}/${k[0] === "s" ? "spell" : "item"}=${k.slice(1)}`;

const store = {
  get(key, fallback = null) { try { const v = localStorage.getItem(key); return v == null ? fallback : JSON.parse(v); } catch { return fallback; } },
  set(key, value) { try { localStorage.setItem(key, JSON.stringify(value)); } catch { /* storage is off or full: it lasts this visit */ } },
  remove(key) { try { localStorage.removeItem(key); } catch { /* ignore */ } },
};

let toastTimer;
function toast(msg, { undo, error } = {}) {
  const t = $("#toast");
  t.replaceChildren(el("span", {}, msg), undo ? el("button", { type: "button", onclick: () => { hideToast(); undo(); } }, "Undo") : "");
  t.className = "toast show" + (error ? " error" : "");
  clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, undo ? 8000 : 5000);
}
function hideToast() { $("#toast").className = "toast"; }

// Older copy method, for when the browser refuses navigator.clipboard (e.g. right after switching
// back from the game window)
function copyFallback(text) {
  const ta = el("textarea", { readonly: true, style: "position:fixed;top:-1000px;opacity:0" });
  ta.value = text;
  document.body.append(ta);
  const had = document.activeElement;
  ta.select();
  let ok = false;
  try { ok = document.execCommand("copy"); } catch { ok = false; }
  ta.remove();
  had?.focus?.({ preventScroll: true });
  return ok;
}

// Copies text and shows a small bubble on the button for 2 seconds. The button itself stays as it is.
async function copy(text, btn, done = "Copied!") {
  let ok = false;
  try { await navigator.clipboard.writeText(text); ok = true; } catch { ok = copyFallback(text); }
  btn.dataset.bubble = ok ? done : "Couldn't copy, try again";
  btn.classList.add("bubble");
  btn.classList.toggle("bubble-bad", !ok);
  clearTimeout(btn._bubble);
  btn._bubble = setTimeout(() => btn.classList.remove("bubble", "bubble-bad"), ok ? 2000 : 4000);
}
const copyBtn = (label, text, attrs = {}, ic = "copy") =>
  el("button", { type: "button", class: "btn btn-sm", ...attrs, onclick: (e) => copy(typeof text === "function" ? text() : text, e.currentTarget) }, ic ? icon(ic) : null, label);

/* ---------- Wowhead icons and tooltips ---------- */
// Icons are looked up once per item and remembered, so lists draw at full size right away.
const icons = store.get(STORE.icons, {});
const tips = new Map();        // key -> { k, promise, resolve, want, asked } for Wowhead's tooltip data
let queue = [], running = 0, misses = 0, pausedUntil = 0, iconsTimer;

function lookUp(k, urgent) {
  let job = tips.get(k);
  if (!job) {
    job = { k, want: 0, asked: false };
    job.promise = new Promise((r) => { job.resolve = r; });
    tips.set(k, job);
    if (!urgent) queue.push(job);
  }
  job.want++;
  if (urgent && !job.asked) { queue = queue.filter((j) => j !== job); ask(job); } // someone opened this one: don't make them wait
  pump();
  return job.promise;
}
function letGo(k) { // the row left the screen before its turn came
  const job = tips.get(k);
  if (!job || job.asked || --job.want > 0) return;
  queue = queue.filter((j) => j !== job);
  giveUp(job);
}
function giveUp(job) { tips.delete(job.k); job.resolve(null); }
function pump() {
  if (Date.now() < pausedUntil) { queue.splice(0).forEach(giveUp); return; }
  while (running < 4 && queue.length) ask(queue.shift());
}
function ask(job) {
  const k = job.k;
  job.asked = true;
  running++;
  fetch(`${NETHER}/${k[0] === "s" ? "spell" : "item"}/${k.slice(1)}`)
    .then((r) => (r.ok ? r.json() : null)).catch(() => null)
    .then((t) => {
      running--;
      misses = t ? 0 : misses + 1;
      if (misses >= 3) { pausedUntil = Date.now() + 5 * 60000; misses = 0; } // Wowhead is busy or turning us away: leave it alone for 5 minutes
      if (!t) giveUp(job);
      else {
        if (t.icon) {
          icons[k] = t.icon;
          clearTimeout(iconsTimer);
          iconsTimer = setTimeout(() => store.set(STORE.icons, icons), 1500);
        }
        job.resolve(t);
      }
      pump();
    });
}

// Icons are only looked up for rows that stay on screen for a moment
const iconSeen = "IntersectionObserver" in window ? new IntersectionObserver((entries) => {
  for (const { target: box, isIntersecting } of entries) {
    clearTimeout(box._wait);
    if (isIntersecting) box._wait = setTimeout(() => { box._asked = true; fillIcon(box); }, 200);
    else if (box._asked) { box._asked = false; letGo(box.dataset.icon); }
  }
}, { rootMargin: "120px", scrollMargin: "120px" }) : null;

const knownIcon = (k) => icons[k] || mats?.icons?.[k] || (k[0] === "i" && mats?.items?.[k.slice(1)]?.[2]);
// Pictures already loaded are kept, so redrawing a list shows them right away with no flash of the placeholder
const pictures = new Map();
function setIcon(box, name) {
  const src = ICON_URL(name), ready = pictures.has(src);
  const img = el("img", { alt: "", decoding: ready ? "sync" : "async",
    onload: () => { if (!pictures.has(src)) pictures.set(src, img); box.classList.add("pic"); }, onerror: () => { img.remove(); box.classList.remove("pic"); } });
  if (ready) box.classList.add("pic");
  img.src = src;
  box.append(img);
}
function fillIcon(box) {
  const done = (name) => { if (!name) { if (box._asked !== false) box.classList.add("none"); return; } box.classList.remove("none"); iconSeen?.unobserve(box); if (!box.querySelector("img")) setIcon(box, name); };
  const known = knownIcon(box.dataset.icon);
  if (known) done(known); else lookUp(box.dataset.icon).then((t) => done(t?.icon));
}
// A framed icon. The profession's glyph shows until (or if never) the game icon arrives.
function itemIcon(k, { quality = 1, glyph = "all", cls = "" } = {}) {
  const box = el("span", { class: `ico q-frame${quality} ${cls}`.trim(), "data-icon": k, "aria-hidden": "true" }, icon(glyph));
  const known = knownIcon(k);
  if (known) setIcon(box, known);
  else if (iconSeen) iconSeen.observe(box);
  else fillIcon(box);
  return box;
}
function profIcon(p, cls = "") {
  const box = el("span", { class: `ico ${cls}`.trim(), "aria-hidden": "true" }, icon(`p-${p.id}`));
  if (p.icon) setIcon(box, p.icon);
  return box;
}

// Turns Wowhead's tooltip into plain lines: [{ text, right, cls }]. Only text is used, never their markup.
function tooltipLines(html) {
  const doc = new DOMParser().parseFromString(html || "", "text/html");
  doc.querySelectorAll("script, style, .whtt-sellprice, .whtt-droppedby, .whtt-dropchance").forEach((n) => n.remove());
  doc.querySelector("b")?.remove(); // the name, already in the row
  const lines = [];
  let cur = { text: "", cls: "" };
  const flush = () => { const text = cur.text.replace(/\s+/g, " ").trim(); if (text) lines.push({ text, cls: cur.cls }); cur = { text: "", cls: "" }; };
  const walk = (node, cls) => {
    for (const n of node.childNodes) {
      if (n.nodeType === 3) { cur.text += n.data; if (cls && n.data.trim() && !cur.cls) cur.cls = cls; continue; }
      if (n.nodeType !== 1) continue;
      if (n.tagName === "BR") { flush(); continue; }
      const q = [...n.classList].find((c) => /^q\d?$/.test(c)) || cls;
      if (n.tagName === "TR" && [...n.children].some((c) => c.tagName === "TH")) {
        flush();
        const cell = (t) => [...n.children].filter((c) => c.tagName === t).map((c) => c.textContent.replace(/\s+/g, " ").trim()).join(" ");
        lines.push({ text: cell("TD"), right: cell("TH"), cls: "" });
        continue;
      }
      const block = /^(TABLE|TBODY|TR|TD|DIV|P|UL|LI)$/.test(n.tagName);
      if (block) flush();
      walk(n, q);
      if (block) flush();
    }
  };
  walk(doc.body, "");
  flush();
  const reagents = lines.findIndex((l) => /^Reagents:/.test(l.text));
  if (reagents >= 0) lines.splice(reagents, /^Reagents:$/.test(lines[reagents].text) ? 2 : 1); // the mats are listed next to it
  return lines.filter((l) => !/^(Sell Price|Max Stack|Dropped by)/i.test(l.text)).slice(0, 16);
}

/* ---------- Guild data ---------- */
// Names are kept in a small form so the next visit can show them right away
function packGuild() {
  const names = [], at = new Map(), items = new Map();
  for (const r of app.rows) {
    if (!at.has(r.character)) { at.set(r.character, names.length); names.push(r.character); }
    const k = `${keyOf(r.type, r.id)}|${r.profession}|${r.name}`;
    if (!items.has(k)) items.set(k, [keyOf(r.type, r.id), r.profession, r.name, []]);
    items.get(k)[3].push(at.get(r.character));
  }
  return { names, items: [...items.values()], featured: [...app.featured], lastSync: app.lastSync, details: app.details ? [...app.details.values()] : [] };
}
function unpackGuild(g) {
  app.rows = g.items.flatMap(([k, profession, name, who]) => who.map((i) => ({ type: k[0] === "s" ? "spell" : "item", id: +k.slice(1), name, profession, character: g.names[i] })));
  app.featured = new Set(g.featured);
  app.lastSync = g.lastSync;
  setDetails(g.details);
}
function setDetails(list) { app.details = new Map((list || []).map((d) => [`${String(d.profession).toLowerCase()}|${d.id}`, d])); }
function setFeatured(list) { if (Array.isArray(list)) app.featured = new Set(list.map(fromSheetKey)); }

async function loadGuild() {
  app.fetchedAt = Date.now();
  let data = null;
  try {
    const res = await fetch(API_URL, { cache: "no-store" });
    data = await res.json();
    if (!data.ok) throw new Error(data.error);
  } catch {
    app.failed = true;
    render();
    $("#last-sync").parentElement.className = "unknown"; // can't tell how fresh the names are
    return;
  }
  const before = app.loaded ? JSON.stringify(packGuild()) : "";
  app.rows = data.rows || [];
  setFeatured(data.featured);
  app.lastSync = data.lastSync;
  setDetails(data.items);
  const packed = packGuild();
  const changed = JSON.stringify(packed) !== before;
  const first = !app.loaded || app.saved || app.failed;
  app.loaded = true; app.saved = false; app.failed = false;
  if (changed) { store.set(STORE.guild, packed); findNews(packed); buildGuild(); }
  if (changed || first) render();
  showStatus("#last-sync", app.lastSync, 7);
}

// Recipes guild members learned since this browser last looked
function findNews(packed) {
  const seen = store.get(STORE.seen);
  const now = new Date().toISOString();
  const have = {};
  for (const [k, , , who] of packed.items) for (const i of who) (have[packed.names[i]] ||= []).push(k);
  // half the guild going missing is a hiccup in the Sheet, not news: wait for a full list
  if (!packed.names.length || (seen?.have && packed.names.length < Object.keys(seen.have).length / 2)) return;
  if (seen?.have) {
    const learned = [];
    for (const [name, keys] of Object.entries(have)) {
      const old = seen.have[name] ? new Set(seen.have[name]) : null;
      const fresh = old ? keys.filter((k) => !old.has(k)) : keys;
      if (fresh.length) learned.push({ name, joined: !old, keys: fresh });
    }
    if (learned.length) store.set(STORE.news, { since: seen.at, found: now, learned });
  }
  store.set(STORE.seen, { at: now, have });
}
function news() {
  const n = store.get(STORE.news);
  return n?.learned?.length && Date.now() - new Date(n.found) < 7 * 864e5 ? n : null;
}

// Joins the recipe list with the guild's names. Only runs when one of them changes.
function buildGuild() {
  const hidden = new Set(); // above MAX_SKILL, so their Sheet rows don't come back under "Other"
  app.index = new Map();
  app.people = new Map();
  const byProf = new Map(); // a few items can be made by two professions, or by two recipes
  const make = (prof, it) => {
    const item = { k: keyOf(it.type, it.id), name: it.name, skill: it.skill || 0, source: it.source || "", mf: it.mf || 0, rep: it.rep || "",
      group: it.group || "Other", quality: it.quality ?? 1, bop: !!it.bop, prof, crafters: [] };
    const same = byProf.get(`${prof.id}|${item.k}`) || [];
    byProf.set(`${prof.id}|${item.k}`, [...same, item]);
    item.row = app.index.has(item.k) ? `${item.k}.${prof.id}${same.length}` : item.k; // its row on the page
    app.index.set(item.row, item);
    return item;
  };
  app.profs = app.catalog.professions.map((p) => {
    const prof = { id: p.id, name: p.name, icon: p.icon };
    prof.items = p.items.filter((it) => (it.skill || 0) <= MAX_SKILL || (hidden.add(keyOf(it.type, it.id)), false)).map((it) => make(prof, it));
    return prof;
  });
  const profByName = new Map(app.profs.map((p) => [p.name.toLowerCase(), p]));
  const detail = (prof, id) => app.details?.get(`${prof.name.toLowerCase()}|${id}`);
  // Where Blizzard's quality or Bind on Pickup differs from Wowhead's, use Blizzard's (found by the guild sync)
  for (const it of app.profs.flatMap((p) => p.items)) {
    const d = it.k[0] === "i" && detail(it.prof, it.k.slice(1));
    if (d) { it.quality = d.quality; it.bop = !!d.bop; }
  }
  for (const r of app.rows) {
    const k = keyOf(r.type, r.id);
    if (hidden.has(k)) continue;
    const prof = profByName.get(String(r.profession).toLowerCase());
    const made = (prof && byProf.get(`${prof.id}|${k}`)) || [];
    let it = made.find((x) => x.name === r.name) || made[0] || app.index.get(k);
    if (!it) { // a recipe Blizzard knows that isn't in crafts.json yet
      if (!prof) continue;
      const d = r.type === "item" ? detail(prof, r.id) : null;
      it = make(prof, { type: r.type, id: r.id, name: r.name, group: d?.group, quality: d?.quality, bop: d?.bop });
      prof.items.push(it);
    }
    if (!it.crafters.some((c) => sameName(c, r.character))) it.crafters.push(r.character);
  }
  for (const it of app.profs.flatMap((p) => p.items)) {
    it.crafters.sort((a, b) => a.localeCompare(b));
    for (const c of it.crafters) {
      let p = app.people.get(c);
      if (!p) app.people.set(c, p = { name: c, items: [], profs: new Map(), only: 0 });
      p.items.push(it);
      p.profs.set(it.prof.id, (p.profs.get(it.prof.id) || 0) + 1);
      if (it.crafters.length === 1 && !it.bop) p.only++;
    }
    indexItem(it);
  }
}

/* Frequently Requested (officers only) */
async function send(body) {
  // text/plain avoids a CORS preflight, which Apps Script can't answer
  const res = await fetch(API_URL, { method: "POST", body: JSON.stringify(body) });
  const data = await res.json();
  if (!data.ok) throw new Error(data.error || "Something went wrong.");
  return data;
}
function askOfficerPassword() {
  return new Promise((resolve) => {
    const dlg = $("#officer"), input = $("input", dlg);
    input.value = "";
    let answer = "";
    $("form", dlg).onsubmit = (e) => { e.preventDefault(); answer = input.value.trim(); dlg.close(); };
    $("[data-close]", dlg).onclick = () => dlg.close();
    dlg.onclose = () => resolve(answer);
    dlg.showModal();
    input.focus();
  });
}
async function toggleFeatured(it) {
  if (app.featuring.has(it.k)) return;
  let password = "";
  try { password = localStorage.getItem(STORE.officer) || ""; } catch { /* ask */ }
  if (!password) password = await askOfficerPassword();
  if (!password) return;
  const on = !app.featured.has(it.k);
  const [type, id] = sheetKey(it.k).split(":");
  app.featuring.add(it.k);
  render();
  try {
    const data = await send({ action: on ? "feature" : "unfeature", type, id: +id, password });
    if (Array.isArray(data.rows)) { app.rows = data.rows; buildGuild(); }
    setFeatured(data.featured);
    store.set(STORE.guild, packGuild());
    try { localStorage.setItem(STORE.officer, password); } catch { /* ask again next time */ }
    toast(on ? `Added ${it.name} to ${FR}` : `Removed ${it.name} from ${FR}`);
  } catch (e) {
    if (/password/i.test(e.message)) store.remove(STORE.officer);
    toast(e.message || "Couldn't save. Try again.", { error: true });
  }
  app.featuring.delete(it.k);
  render();
}

/* ---------- Search ---------- */
function indexItem(it) {
  it._name = norm(it.name);
  it._meta = norm([it.source, it.rep, it.group, it.prof.name, it.mf ? "merchants favor" : ""].join(" "));
  it._crafters = it.crafters.map(norm);
}
function parseQuery(raw) {
  const typed = norm(raw).trim().replace(/\s+/g, " ");
  const text = SLANG[typed] || typed.split(" ").map((w) => SLANG[w] || w).join(" ");
  return { text, words: text.split(" ").filter(Boolean) };
}
// "potions" also finds "potion"
const one = (w) => (w.length > 3 && w.endsWith("s") ? w.slice(0, -1) : w);
const has = (text, w) => text.includes(w) || text.includes(one(w));
// null, or how well an item matches: name first, then crafters, then where it comes from, then its mats
function match(it, q) {
  const names = new Set(it.crafters.filter((_, i) => it._crafters[i].includes(q.text)));
  let score = 0, uses = null;
  if (q.words.every((w) => has(it._name, w))) score = 100 + (it._name.startsWith(q.text) ? 30 : 0) + (has(it._name, q.text) ? 10 : 0);
  else if (it.k.slice(1) === q.text) score = 100;
  else if (names.size) score = 60;
  else if (q.words.every((w) => has(it._meta, w) || has(it._name, w))) score = 40;
  else {
    uses = q.text.length > 2 ? (mats?.mats?.[it.k] || []).filter(([id]) => has(matNorm(id), q.text)) : [];
    if (uses.length) score = 30;
    else if (q.words.length > 1 && q.words.every((w) => has(it._name, w) || has(it._meta, w) || it._crafters.some((c) => c.includes(w)))) score = 20;
  }
  return score ? { score, names, uses: uses?.length ? uses : null } : null;
}

// Letters changed, added, missing or swapped between two words
function typos(a, b, max) {
  if (Math.abs(a.length - b.length) > max) return 99;
  let two = [], one = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const row = [i];
    for (let j = 1; j <= b.length; j++) {
      row[j] = Math.min(one[j] + 1, row[j - 1] + 1, one[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) row[j] = Math.min(row[j], two[j - 2] + 1);
    }
    two = one; one = row;
  }
  return one[b.length];
}
// Closest names when nothing matches ("flaks of titens")
// Matches for a search that are outside the profession or group being looked at
function elsewhere(q) {
  const out = [];
  for (const it of app.index.values()) {
    if ((state.hideBop && it.bop) || (state.rarity.size && !state.rarity.has(it.quality)) || (state.missing && it.crafters.length)) continue;
    if (state.source.size && ![...state.source].some((s) => SOURCES[s][1](it))) continue;
    const m = match(it, q);
    if (m) out.push([m.score, it]);
  }
  return out.sort((a, b) => b[0] - a[0] || b[1].skill - a[1].skill || byName(a[1], b[1])).map((x) => x[1]);
}
function closest(q, n = 5) {
  const words = q.words.filter((w) => w.length > 2);
  if (!words.length) return [];
  const out = [];
  for (const it of app.index.values()) {
    if (state.hideBop && it.bop) continue;
    const have = it._name.split(/[^a-z0-9]+/).filter(Boolean);
    let total = 0;
    for (const w of words) {
      const max = w.length > 6 ? 2 : w.length > 3 ? 1 : 0;
      const best = Math.min(...have.map((h) => (h.startsWith(w) ? 0 : typos(w, h, max))));
      if (best > max) { total = -1; break; }
      total += best;
    }
    if (total >= 0) out.push([total + have.length / 20, it]);
  }
  return out.sort((a, b) => a[0] - b[0] || byName(a[1], b[1])).slice(0, n).map((x) => x[1]);
}

function highlighted(name, q) {
  if (!q?.words.length) return [name];
  const parts = q.words.filter((w) => w.length > 1).map((w) => [...one(w)].map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")).join("['’]?") + (one(w) === w ? "" : "s?"));
  if (!parts.length) return [name];
  return name.split(new RegExp(`(${parts.join("|")})`, "gi")).map((s, i) => (i % 2 ? el("mark", {}, s) : s));
}

/* ---------- The list ---------- */
const isProf = (v = state.view) => app.profs.some((p) => p.id === v);
const isList = () => state.view !== "planner" && state.view !== "crafters";
const visible = (items) => (state.hideBop ? items.filter((it) => !it.bop) : items);
const narrowed = () => state.skill[0] > 0 || state.skill[1] < MAX_SKILL;
const filterCount = () => state.rarity.size + state.source.size + (state.missing ? 1 : 0) + (narrowed() ? 1 : 0);

// Everything that passes the view, search and filters, before the skill ruler narrows it
function collect() {
  const q = state.query.trim() ? parseQuery(state.query) : null;
  const from = state.view === "crafter" ? app.people.get(state.who)?.items || []
    : isProf() ? app.profs.find((p) => p.id === state.view).items
    : app.profs.flatMap((p) => p.items);
  const hits = [];
  let bop = 0;
  for (const it of from) {
    if (state.view === "featured" && !app.featured.has(it.k)) continue;
    if (state.view === "crafter" && state.group && it.prof.id !== state.group) continue;
    if (state.view === "crafter" && state.only && (it.crafters.length !== 1 || it.bop)) continue;
    if (isProf() && state.group && it.group !== state.group) continue;
    if (state.rarity.size && !state.rarity.has(it.quality)) continue;
    if (state.source.size && ![...state.source].some((s) => SOURCES[s][1](it))) continue;
    if (state.missing && it.crafters.length) continue;
    const m = q ? match(it, q) : null;
    if (q && !m) continue;
    if (state.hideBop && it.bop) { bop++; continue; }
    hits.push({ it, m });
  }
  return { q, hits, bop };
}
const inSkill = ({ it }) => it.skill >= state.skill[0] && it.skill <= state.skill[1];

function arrange(hits, q) {
  const picked = q && app.resultSort, sort = SORTS[picked || state.sort][1];
  const rank = (h) => (h.m ? (h.m.score >= 100 ? h.m.score : Math.floor(h.m.score / 10)) : 0);
  const rows = [...hits].sort((a, b) => (picked ? 0 : rank(b) - rank(a)) || sort(a.it, b.it));
  if (isProf()) return [{ prof: null, rows }];
  const sections = app.profs.map((prof) => ({ prof, rows: rows.filter((h) => h.it.prof === prof) })).filter((s) => s.rows.length);
  // While searching, the profession with the best match comes first
  return q && !picked ? sections.sort((a, b) => rank(b.rows[0]) - rank(a.rows[0])) : sections;
}

let moreObserver;
let lastList = null; // what's on screen, for the skill ruler

function renderList() {
  const view = $("#view");
  const found = collect();
  lastList = found;
  const shown = found.hits.filter(inSkill);
  const sections = arrange(shown, found.q);
  renderStats(shown, found);
  renderRuler(found.hits);

  const people = found.q && state.view === "all" ? [...app.people.values()].filter((p) => norm(p.name).includes(found.q.text)) : [];
  const out = [];
  if (people.length) out.push(peopleHits(people));

  if (shown.length) {
    const flat = sections.flatMap((s) => [...(s.prof ? [{ prof: s.prof, n: s.rows.length }] : []), ...s.rows]);
    const well = el("div", { class: "well list" + (state.view === "crafter" ? " of-crafter" : "") }, listHead());
    const at = state.item ? flat.findIndex((h) => h.it?.row === state.item) : -1;
    if (at >= app.limit) app.limit = at + 20;
    let drawn = 0;
    const more = el("div", { class: "more" });
    const draw = (to) => {
      const nodes = [];
      for (; drawn < Math.min(to, flat.length); drawn++) {
        const h = flat[drawn];
        if (h.prof) { nodes.push(el("h2", { class: "section" }, profIcon(h.prof, "ico-s"), h.prof.name, el("span", { class: "count" }, h.n))); continue; }
        nodes.push(row(h.it, h.m, found.q));
        if (h.it.row === state.item) nodes.push(details(h.it));
      }
      more.before(...nodes);
      if (drawn >= flat.length) { moreObserver?.disconnect(); more.remove(); }
      if (well.isConnected) fitChips();
      tooltips();
    };
    well.append(more);
    draw(app.limit);
    out.push(well);
    moreObserver?.disconnect();
    if (drawn < flat.length) {
      if ("IntersectionObserver" in window) {
        moreObserver = new IntersectionObserver((entries) => {
          if (entries.some((e) => e.isIntersecting)) { app.limit = drawn + PAGE; draw(app.limit); }
        }, { root: PHONE.matches ? $("#page") : null, rootMargin: "800px" });
        moreObserver.observe(more);
      } else draw(Infinity);
    }
  } else if (!people.length || found.hits.length) {
    out.push(nothing(found));
  }
  view.replaceChildren(...out);
  fitChips();
}

function nothing(found) {
  if (!app.loaded && !app.failed && (state.view === "featured" || state.view === "crafter")) return skeleton();
  const act = (label, fn) => el("button", { type: "button", class: "btn", onclick: fn }, label);
  if (state.view === "featured" && !state.query.trim() && !filterCount()) {
    if (app.failed && !app.loaded) return empty("The list couldn't be loaded from Google.", act("Try again", retry));
    return empty(`Nothing here yet. Officers can click the star next to any item to add it to ${FR}.`);
  }
  if (state.view === "crafter" && !app.people.has(state.who)) {
    return empty(app.loaded ? `${state.who} isn't on the crafters list. They may have left the guild, changed their name, or not be level 60 yet.` : "The crafters list couldn't be loaded from Google.",
      app.loaded ? act("See all crafters", () => go({ view: "crafters", who: null })) : act("Try again", retry));
  }
  if (found.hits.length && narrowed()) {
    return empty(`Nothing between skill ${state.skill[0]} and ${state.skill[1]}.`, act("Show every skill level", () => { state.skill = [0, MAX_SKILL]; go({}, { replace: true }); }));
  }
  if (found.bop && !found.hits.length) {
    return empty(`${plural(found.bop, "match", "matches")}, but ${found.bop === 1 ? "it binds" : "they bind"} when picked up, so only the crafter can use ${found.bop === 1 ? "it" : "them"}.`,
      act("Show BoP items", () => go({ hideBop: false }, { replace: true })));
  }
  if (found.q && state.view !== "all") {
    const there = elsewhere(found.q), here = $("#title").textContent;
    if (there.length) {
      return empty(state.view === "crafter" ? `Not in the recipes shown for ${state.who}, but it's on the site:` : there.length === 1 ? `Not in ${here}, but it's in another category:` : `Nothing in ${here}, but there are ${there.length} matches in other categories:`,
        el("div", { class: "near" }, there.slice(0, 5).map((it) => el("button", { type: "button", class: "near-btn", onclick: () => go({ view: it.prof.id, group: it.group, who: null, only: false, item: null, skill: [0, MAX_SKILL] }) },
          itemIcon(it.k, { quality: it.quality, glyph: `p-${it.prof.id}`, cls: "ico-s" }), el("span", { class: `near-name q${it.quality}` }, it.name), el("span", { class: "near-where" }, `${it.prof.name}: ${it.group}`)))),
        there.length > 5 ? act(`See all ${there.length} matches`, () => go({ view: "all", group: null, who: null, only: false, item: null, skill: [0, MAX_SKILL] })) : null);
    }
  }
  if (filterCount()) return empty("Nothing matches those filters.", act("Clear filters", clearFilters));
  if (found.q) {
    const near = closest(found.q);
    return empty(near.length ? "Nothing matches exactly. Did you mean one of these?" : "Nothing matches that search.",
      near.length ? el("div", { class: "near" }, near.map((it) => el("button", { type: "button", class: "near-btn", onclick: () => search(it.name) },
        itemIcon(it.k, { quality: it.quality, glyph: `p-${it.prof.id}`, cls: "ico-s" }), el("span", { class: `near-name q${it.quality}` }, it.name)))) : act("Clear search", () => search("")));
  }
  return empty("Nothing to show here.");
}
const empty = (text, ...more) => el("div", { class: "empty" }, el("p", {}, text), ...more);
const skeleton = () => el("div", { class: "well list", "aria-hidden": "true" }, Array.from({ length: 6 }, () => el("div", { class: "row ghost" }, el("span"), el("span"), el("span"), el("span"))));
const retry = () => { app.failed = false; render(); loadGuild(); };

function listHead() {
  return el("div", { class: "row row-head", "aria-hidden": "true" },
    el("div", { class: "c-name" }, "Item"), el("div", { class: "c-skill" }, "Skill"),
    el("div", { class: "c-source" }, "Source"), el("div", { class: "c-crafters" }, state.view === "crafter" ? "Also crafted by" : "Crafters"));
}

function star(it) {
  if (app.featuring.has(it.k)) return el("span", { class: "star spin", role: "status", "aria-label": "Saving" });
  const on = app.featured.has(it.k);
  return el("button", {
    type: "button", class: "star" + (on ? " on" : ""), "aria-pressed": String(on),
    title: on ? `In ${FR} (officers can remove)` : `Add to ${FR} (officers only)`,
    "aria-label": on ? `Remove ${it.name} from ${FR}` : `Add ${it.name} to ${FR}`,
    onclick: () => toggleFeatured(it),
  }, icon("star"));
}

function itemLink(it, q) {
  const name = highlighted(it.name, q);
  // On touch screens the name opens the details (there's no hover there); the details link to Wowhead
  if (TOUCH.matches) return el("span", { class: `item q${it.quality}` }, name);
  return el("a", { class: `item q${it.quality}`, href: wowheadUrl(it.k), target: "_blank", rel: "noopener" }, name);
}

const chip = (name, hit) => el("button", { type: "button", class: "chip" + (hit ? " hit" : ""), title: `Everything ${name} can craft`, onclick: () => openCrafter(name) }, name);

function crafterChips(it, m) {
  if (!app.loaded) return app.failed ? el("span", { class: "nobody" }, "Not loaded") : el("span", { class: "chip-ghost", title: "Loading crafters" });
  let names = it.crafters;
  if (state.view === "crafter") names = names.filter((n) => n !== state.who);
  if (!names.length) return el("span", { class: "nobody" }, state.view === "crafter" ? "Nobody else" : "Nobody yet");
  if (m?.names.size) names = [...names].sort((a, b) => m.names.has(b) - m.names.has(a));
  const box = el("div", { class: "chiplist" });
  const inTurn = m?.names.size ? names : takeTurns(names, it.k);
  box.fill = (room) => {
    const fits = howManyFit(inTurn, room), show = inTurn.slice(0, fits);
    if (!m?.names.size) show.sort((a, b) => a.localeCompare(b));
    box.replaceChildren(...show.map((n) => chip(n, m?.names.has(n))),
      ...(fits < names.length ? [el("button", { type: "button", class: "chip chip-more", title: "Show everyone", onclick: () => toggleRow(it.row) }, `+${names.length - fits}`)] : []));
  };
  return box;
}

// Names take up to two lines: as many as fit, then "+N"
const nameWidths = new Map();
function measureNames() {
  const box = el("div", { class: "chiplist measure", "aria-hidden": "true" }, [...app.people.keys()].map((n) => chip(n)), chip("+88"));
  document.body.append(box);
  const nodes = [...box.children], w = nodes.map((n) => n.getBoundingClientRect().width);
  nodes.forEach((n, i) => nameWidths.set(n.textContent, w[i]));
  box.remove();
}
function howManyFit(names, room) {
  if (!nameWidths.size) measureNames();
  const gap = 16, more = nameWidths.get("+88"), widths = names.map((n) => Math.min(room, nameWidths.get(n) || n.length * 8));
  const fits = (n, ...extra) => {
    let line = 1, x = 0;
    for (const w of [...widths.slice(0, n), ...extra]) {
      if (x && x + gap + w > room) { line++; x = 0; }
      x += (x ? gap : 0) + w;
    }
    return line <= 2;
  };
  if (fits(names.length)) return names.length;
  let n = names.length - 1;
  while (n > 1 && !fits(n, more)) n--;
  return n;
}
// When not everyone fits, a different few show each day, so the same people don't get every whisper
function takeTurns(names, k) {
  let h = Math.floor(Date.now() / 864e5);
  for (const c of k) h = (h * 31 + c.charCodeAt(0)) >>> 0;
  const at = h % names.length;
  return [...names.slice(at), ...names.slice(0, at)];
}
function fitChips() {
  const cell = [...document.querySelectorAll("#view .row[data-row] .c-crafters")].find((c) => c.clientWidth);
  if (!cell) return;
  const room = cell.clientWidth - parseFloat(getComputedStyle(cell).paddingLeft);
  for (const b of document.querySelectorAll("#view .chiplist")) if (b.fill && b.room !== room) { b.fill(room); b.room = room; }
}

function row(it, m, q) {
  const open = state.item === it.row;
  return el("article", { class: "row" + (open ? " open" : ""), "data-row": it.row },
    el("div", { class: "c-name" }, itemIcon(it.k, { quality: it.quality, glyph: `p-${it.prof.id}` }),
      el("div", { class: "c-title" }, itemLink(it, q),
        it.bop ? el("span", { class: "bop", title: "Binds when picked up: only the crafter can use it" }, "BoP") : null,
        m?.uses ? el("span", { class: "uses" }, "uses ", m.uses.map(([id, n], i) => `${i ? ", " : ""}${n} ${matName(id)}`).join("")) : null)),
    el("div", { class: "c-skill", title: "Skill needed" }, it.skill || ""),
    el("div", { class: "c-source" },
      el("span", {}, (it.source || "Unknown source").split(" · ").flatMap((part, i, all) => [el("span", { class: "src" }, part + (i < all.length - 1 ? " ·" : "")), " "])),
      it.mf ? el("span", { class: "favor", title: "Cost at the Azeroth Commerce Authority camp" }, `${it.mf} Merchant's Favor`) : null,
      it.rep ? el("span", { class: "rep" }, it.rep) : null),
    el("div", { class: "c-crafters" }, crafterChips(it, m)),
    el("div", { class: "c-end" }, star(it),
      el("button", { type: "button", class: "expand", "aria-expanded": String(open), "aria-label": `Details for ${it.name}`, onclick: () => toggleRow(it.row) }, icon("chev"))));
}

function toggleRow(k) {
  const was = state.item;
  if (was) {
    const old = $(`.row[data-row="${was}"]`);
    old?.classList.remove("open");
    old?.querySelector(".expand")?.setAttribute("aria-expanded", "false");
    const inside = $(".details")?.contains(document.activeElement);
    $(".details")?.remove();
    if (inside && was === k) old?.querySelector(".expand")?.focus({ preventScroll: true });
    fitChips();
  }
  state.item = was === k ? null : k;
  if (state.item) {
    const r = $(`.row[data-row="${k}"]`);
    r.classList.add("open");
    r.querySelector(".expand").setAttribute("aria-expanded", "true");
    const d = details(app.index.get(k));
    r.after(d);
    tooltips();
    // bring the bottom into view if it opened below the fold
    const over = d.getBoundingClientRect().bottom - (innerHeight - ($(".foot").offsetHeight || 0) - ($("#tabbar").offsetHeight || 0));
    const room = r.getBoundingClientRect().top - $(".topbar").offsetHeight - 44;
    if (over > 0) scroller().scrollBy({ top: Math.min(over + 12, Math.max(0, room)), behavior: calm() ? "auto" : "smooth" });
  }
  writeUrl(true);
}
const calm = () => matchMedia("(prefers-reduced-motion: reduce)").matches;

// The open row: what it does, what it takes, and who can make it
function details(it) {
  const stats = el("div", { class: "d-stats" }, el("p", { class: "ghost-line" }), el("p", { class: "ghost-line" }), el("p", { class: "ghost-line" }));
  lookUp(it.k, true).then((t) => {
    const lines = t?.tooltip ? tooltipLines(t.tooltip) : [];
    stats.replaceChildren(...(lines.length ? lines.map((l) => el("p", { class: l.cls ? `t-${l.cls}` : "" }, l.text, l.right ? el("span", { class: "right" }, l.right) : null))
      : [el("p", { class: "muted" }, "Item stats couldn't be loaded from Wowhead.")]));
  });

  const matBox = el("div", { class: "d-mats" });
  const drawMats = () => {
    const need = mats?.mats?.[it.k], makes = mats?.yield?.[it.k] || 1;
    matBox.replaceChildren(
      el("h3", {}, makes > 1 ? `Mats for 1 craft (makes ${makes})` : "Mats for 1"),
      !mats ? el("p", { class: "ghost-line" }) : need ? matList(need) : el("p", { class: "muted" }, "Mats not known for this one yet."));
    tooltips();
  };
  drawMats();
  if (!mats) loadMats().then(drawMats);

  const names = it.crafters;
  return el("section", { class: "details", "aria-label": `${it.name} details` },
    el("div", { class: "d-crafters" },
      el("h3", {}, !app.loaded ? (app.failed ? "Crafter names couldn't be loaded" : "Loading crafters…") : names.length ? plural(names.length, "crafter") : "Nobody in the guild can craft this yet"),
      names.length ? el("ul", { class: "names" }, names.map((n) => el("li", {}, chip(n), el("button", { type: "button", class: "icon-btn", title: `Copy ${n}`, "aria-label": `Copy ${n}`, onclick: (e) => copy(n, e.currentTarget) }, icon("copy")))))
        : !app.loaded && !app.failed ? el("div", { class: "names" }, el("span", { class: "chip-ghost" }), el("span", { class: "chip-ghost" })) : null),
    stats, matBox,
    TOUCH.matches ? el("div", { class: "d-actions" },
      el("button", { type: "button", class: "btn btn-sm", onclick: () => toggleFeatured(it) }, icon("star"), `${app.featured.has(it.k) ? "Remove from" : "Add to"} ${FR} (officers)`)) : null);
}

function renderStats(shown, found) {
  const s = $("#stats");
  const known = shown.filter((h) => h.it.crafters.length).length;
  const bits = [];
  if (state.view === "crafter") {
    const p = app.people.get(state.who), of = [...new Set(shown.map((h) => h.it.prof.name))];
    if (p) bits.push(`${plural(shown.length, "recipe")}${state.only ? " only they know" : ""}${of.length ? ` in ${listOf(of)}` : ""}`);
  } else if (found.q) bits.push(`${plural(shown.length, "match", "matches")} for “${state.query.trim()}”`);
  else if (state.view !== "featured" || shown.length) bits.push(`${plural(shown.length, "recipe")}${app.loaded && !state.missing && state.view !== "featured" ? `, the guild can craft ${known.toLocaleString()}` : ""}`);
  if (found.bop) bits.push(`${found.bop} BoP hidden`);
  s.replaceChildren(bits.join(". ") + (bits.length ? ". " : ""), status());
}
// Says so when names are still on their way, or couldn't be loaded
function status() {
  if (app.failed && !app.loaded && ["featured", "crafter", "crafters"].includes(state.view)) return ""; // the page itself says so
  if (app.failed) return el("span", { class: "note bad" }, app.loaded ? "Couldn't reach Google, so these names are from your last visit. " : "Couldn't load crafter names from Google. ", el("button", { type: "button", onclick: retry }, "Try again"));
  if (!app.loaded) return el("span", { class: "note" }, el("span", { class: "spin" }), "Loading crafters…");
  if (app.saved) return el("span", { class: "note" }, el("span", { class: "spin" }), "Checking for new names…");
  return "";
}

/* ---------- Skill ruler ---------- */
// A 0 to 300 ruler with every recipe marked in its rarity color. Drag the two jaws to pick a range.
let ruler = null;
function makeRuler() {
  const canvas = el("canvas", { "aria-hidden": "true" });
  const input = (i, label) => el("input", { type: "range", min: "0", max: String(MAX_SKILL), step: "5", value: String(state.skill[i]), "aria-label": label,
    oninput: (e) => {
      const v = +e.target.value;
      state.skill[i] = i ? Math.max(v, state.skill[0] + 5) : Math.min(v, state.skill[1] - 5);
      e.target.value = state.skill[i];
      app.limit = PAGE; state.item = null;
      cancelAnimationFrame(ruler.raf);
      ruler.raf = requestAnimationFrame(() => { renderList(); renderTools(); $("#f-clear").hidden = !filterCount(); });
    },
    onchange: () => writeUrl(true) });
  const lo = input(0, "Lowest skill"), hi = input(1, "Highest skill");
  const loTag = el("output", { class: "jaw-tag" }), hiTag = el("output", { class: "jaw-tag" });
  $("#ruler").replaceChildren(canvas, lo, hi, loTag, hiTag);
  ruler = { canvas, lo, hi, loTag, hiTag, hits: [], raf: 0 };
  new ResizeObserver(() => drawRuler()).observe($("#ruler"));
}
function renderRuler(hits) {
  if ($("#filters").hidden) return;
  if (!ruler) makeRuler();
  ruler.hits = hits;
  ruler.lo.value = state.skill[0]; ruler.hi.value = state.skill[1];
  drawRuler();
}
function drawRuler() {
  const box = $("#ruler"), { canvas, hits, lo, hi } = ruler;
  const w = box.clientWidth, h = box.clientHeight;
  if (!w || !h) return;
  const dpr = Math.min(3, devicePixelRatio || 1);
  canvas.width = Math.round(w * dpr); canvas.height = Math.round(h * dpr);
  const c = canvas.getContext("2d");
  c.scale(dpr, dpr);
  const css = getComputedStyle(document.documentElement);
  const color = (n) => css.getPropertyValue(n).trim();
  const pad = 20, base = h - 22, X = (s) => pad + (s / MAX_SKILL) * (w - pad * 2);
  // recipes: one bar per 5 skill, stacked by rarity
  const bins = Array.from({ length: MAX_SKILL / 5 + 1 }, () => ({}));
  for (const { it } of hits) { const b = bins[Math.round(it.skill / 5)]; b[it.quality] = (b[it.quality] || 0) + 1; }
  const tall = Math.max(1, ...bins.map((b) => Object.values(b).reduce((a, n) => a + n, 0)));
  const bar = Math.max(2, Math.min(7, (w - pad * 2) / (MAX_SKILL / 5) - 2));
  bins.forEach((b, i) => {
    const total = Object.values(b).reduce((a, n) => a + n, 0);
    if (!total) return;
    c.globalAlpha = i * 5 >= state.skill[0] && i * 5 <= state.skill[1] ? 0.95 : 0.2;
    const full = Math.max(3, (base - 10) * Math.sqrt(total / tall));
    let y = base - 1;
    for (const q of [1, 2, 3, 4, 5]) {
      if (!b[q]) continue;
      const part = (full * b[q]) / total;
      c.fillStyle = color(`--q${q}`);
      c.fillRect(X(i * 5) - bar / 2, y - part, bar, Math.max(1, part - (part > 3 ? 1 : 0)));
      y -= part;
    }
  });
  // the ruler: a brass edge with a mark every 5, longer every 25, numbered every 50
  c.globalAlpha = 1;
  c.fillStyle = color("--brass-dim");
  c.fillRect(X(0), base, X(MAX_SKILL) - X(0), 1);
  c.fillStyle = color("--brass");
  c.fillRect(X(state.skill[0]), base, X(state.skill[1]) - X(state.skill[0]), 1);
  c.font = `500 11px ${getComputedStyle(document.body).fontFamily}`;
  c.textBaseline = "alphabetic";
  const fine = w > 560 ? 5 : 10;
  for (let s = 0; s <= MAX_SKILL; s += fine) {
    const long = s % 50 === 0 ? 7 : s % 25 === 0 ? 5 : 3;
    c.fillStyle = color(s >= state.skill[0] && s <= state.skill[1] ? "--brass" : "--brass-dim");
    c.fillRect(Math.round(X(s)) - 0.5, base + 1, 1, long);
    if (s % 50 === 0) {
      c.fillStyle = color("--ash");
      c.textAlign = s === 0 ? "left" : s === MAX_SKILL ? "right" : "center";
      c.fillText(String(s), s === 0 ? X(0) - 1 : s === MAX_SKILL ? X(s) + 1 : X(s), base + 19);
    }
  }
  const tag = (t, v, on) => { t.textContent = v; t.style.left = `${X(v)}px`; t.hidden = !on; };
  tag(ruler.loTag, state.skill[0], state.skill[0] > 0);
  tag(ruler.hiTag, state.skill[1], state.skill[1] < MAX_SKILL);
  lo.style.zIndex = state.skill[0] > MAX_SKILL - 20 ? 3 : 2;
  hi.style.zIndex = 2;
}

/* ---------- Crafters ---------- */
function openCrafter(name) { go({ view: "crafter", who: name, group: null, only: false, query: "", skill: [0, MAX_SKILL], item: null }); }

// How many recipes someone has per profession, leaving out BoP while it's hidden, like the lists do
function tally(p) {
  const n = new Map();
  for (const it of visible(p.items)) n.set(it.prof.id, (n.get(it.prof.id) || 0) + 1);
  return n;
}
function badges(p, n = tally(p)) {
  return el("span", { class: "badges" }, app.profs.filter((x) => n.has(x.id)).map((x) =>
    el("span", { class: "badge", title: `${x.name}: ${plural(n.get(x.id), "recipe")}` }, profIcon(x, "ico-s"), el("span", { class: "badge-n" }, SHORT[x.id] || x.name), el("b", {}, n.get(x.id)))));
}

function peopleHits(people) {
  const show = people.sort((a, b) => a.name.localeCompare(b.name)).slice(0, 6);
  return el("div", { class: "people-hits" }, show.map((p) => el("button", { type: "button", class: "person-hit", onclick: () => openCrafter(p.name) }, el("b", {}, p.name), badges(p))),
    people.length > show.length ? el("p", { class: "muted" }, `and ${plural(people.length - show.length, "more crafter")}. Keep typing to narrow it down.`) : null);
}

function renderCrafters() {
  const view = $("#view");
  if (!app.loaded) {
    $("#stats").replaceChildren(status());
    view.replaceChildren(app.failed ? empty("The crafters list couldn't be loaded from Google.", el("button", { type: "button", class: "btn", onclick: retry }, "Try again")) : skeleton());
    return;
  }
  const everyone = [...app.people.values()];
  const by = { name: (a, b) => a.name.localeCompare(b.name), recipes: (a, b) => count(b) - count(a) || a.name.localeCompare(b.name), only: (a, b) => b.only - a.only || a.name.localeCompare(b.name) };
  const totals = new Map(everyone.map((p) => [p, tally(p)]));
  const count = (p) => (app.peopleProf ? totals.get(p).get(app.peopleProf) || 0 : [...totals.get(p).values()].reduce((a, n) => a + n, 0));
  const list = everyone.filter((p) => !app.peopleProf || p.profs.has(app.peopleProf)).sort(by[app.peopleSort]);
  const prof = app.profs.find((p) => p.id === app.peopleProf);
  $("#stats").replaceChildren(prof ? `${plural(list.length, "crafter")} with ${prof.name}. ` : `${plural(everyone.length, "crafter")} at level 60. `, status());

  const fresh = news();
  const learned = (fresh?.learned || []).map((n) => ({ ...n, items: n.keys.map((k) => app.index.get(k)).filter(Boolean).sort((a, b) => b.quality - a.quality || b.skill - a.skill) })).filter((n) => n.items.length);
  const coverage = el("details", { class: "coverage", open: app.coverage ? true : null, ontoggle: (e) => { app.coverage = e.target.open; } }, el("summary", {}, "What the guild can craft"),
    el("div", { class: "well" }, app.profs.map((p) => {
      const all = visible(p.items), known = all.filter((it) => it.crafters.length).length, who = everyone.filter((x) => x.profs.has(p.id)).length;
      return el("div", { class: "cov-row" }, profIcon(p, "ico-s"),
        el("button", { type: "button", class: "cov-name", "aria-pressed": String(app.peopleProf === p.id), title: `Show crafters with ${p.name}`, onclick: () => { app.peopleProf = app.peopleProf === p.id ? null : p.id; render(); } }, p.name),
        el("span", { class: "cov-who" }, plural(who, "crafter")),
        el("span", { class: "cov-n" }, el("b", {}, known), ` of ${all.length}`),
        el("button", { type: "button", class: "text-btn", onclick: () => go({ view: p.id, group: null, missing: true, sort: "rarity", query: "", rarity: new Set(), source: new Set(), skill: [0, MAX_SKILL] }) }, all.length - known ? `${all.length - known} missing` : ""));
    })));
  const newBox = learned.length ? el("section", { class: "news" },
    el("div", { class: "news-head" }, el("h2", {}, `New since ${shortDate(fresh.since)}`), el("button", { type: "button", class: "icon-btn", "aria-label": "Hide this", title: "Hide this", onclick: () => { store.remove(STORE.news); render(); } }, icon("x"))),
    el("ul", {}, learned.slice(0, 3).map(({ items, ...n }) => {
      return el("li", {}, el("button", { type: "button", class: "text-btn strong", onclick: () => openCrafter(n.name) }, n.name),
        n.joined ? ` is new on the list, with ${plural(items.length, "recipe")}` : [" learned ", items.slice(0, 3).map((it, i) => [i ? ", " : "", el("a", { class: `item q${it.quality}`, href: wowheadUrl(it.k), target: "_blank", rel: "noopener" }, it.name)]), items.length > 3 ? ` and ${items.length - 3} more` : ""]);
    })),
    learned.length > 3 ? el("p", { class: "muted" }, `and ${plural(learned.length - 3, "more crafter")}.`) : null) : null;

  view.replaceChildren(...[newBox, coverage,
    el("div", { class: "well people" }, list.map((p) => el("div", { class: "person", "data-who": p.name },
      el("button", { type: "button", class: "person-name", onclick: () => openCrafter(p.name) }, p.name),
      badges(p, totals.get(p)),
      p.only ? el("button", { type: "button", class: "text-btn only", title: `Recipes nobody else in the guild has`, onclick: () => go({ view: "crafter", who: p.name, only: true, group: null, query: "", skill: [0, MAX_SKILL], item: null }) }, `only crafter of ${p.only}`) : null)))].filter(Boolean));
  tooltips();
}
const shortDate = (iso) => new Date(iso).toLocaleDateString(undefined, { month: "short", day: "numeric" });

/* ---------- Mats ---------- */
// data/mats.json: { items: { id: [name, quality, icon, vendor only] }, mats: { key: [[id, n]] }, yield: { key: n } }
let mats = null, matsLoading = null;
function loadMats() {
  matsLoading ||= fetch("data/mats.json", { cache: "no-cache" })
    .then((r) => (r.ok ? r.json() : Promise.reject(r.status)))
    .then((d) => { mats = d; })
    .catch(() => { mats = { items: {}, mats: {}, yield: {}, failed: true }; matsLoading = null; });
  return matsLoading;
}
const matName = (id) => mats?.items?.[id]?.[0] || `Item ${id}`;
const matNames = new Map();
const matNorm = (id) => { if (!matNames.has(id)) matNames.set(id, norm(matName(id))); return matNames.get(id); };
const matQuality = (id) => mats?.items?.[id]?.[1] ?? 1;
const isVendor = (id) => mats?.items?.[id]?.[3] === 1; // only sold by vendors (thread, dyes, vials, flux…)
const matLink = (id) => el("a", { class: `item q${matQuality(id)}`, href: `${WOWHEAD}/item=${id}`, target: "_blank", rel: "noopener" }, matName(id));
// Every amount in a list is as wide as the longest one, so icons and names line up
const widest = (list) => Math.max(2, ...list.map(([, n]) => n.toLocaleString().length)) + 1; // and the ×
const matList = (list) => el("ul", { class: "mats", style: `--own:${widest(list)}ch` }, list.map(([id, n]) =>
  el("li", {}, el("span", { class: "n" }, `${n.toLocaleString()}×`), itemIcon(`i${id}`, { quality: matQuality(id), glyph: "p-engineering", cls: "ico-s" }), matLink(id))));

// Tells Wowhead's script about new links, so hovering them shows the in-game tooltip
let tipTimer;
function tooltips() {
  clearTimeout(tipTimer);
  tipTimer = setTimeout(() => {
    try { (window.WH?.Tooltips || window.$WowheadPower)?.refreshLinks?.(); } catch { /* tooltips are a nice-to-have */ }
  }, 60);
}

/* ---------- Planner ---------- */
// A plan is [{ k: "i13444", q: 4, c: "Crafter Name", picked: true }]
let plan = [];
// Reads the saved plan. Says whether it differs from what's here (if not, the lines on screen stay the same objects)
function loadPlan() {
  const p = store.get(STORE.plan, null), saved = Array.isArray(p) ? p.filter((x) => x && x.k && x.q > 0) : plan;
  if (JSON.stringify(saved) === JSON.stringify(plan)) return false;
  plan = saved;
  return true;
}
const savePlan = () => { hideToast(); store.set(STORE.plan, plan); }; // an Undo from before this change would take it back too
// The plan may have changed in another tab
function syncPlan() {
  if (!loadPlan()) return;
  hideToast();
  render();
}
const planned = () => plan.filter((l) => app.index.has(l.k)).length;

// How many one craft makes (most recipes make 1; ammo, armor kits and some parts make several)
const makesOf = (k) => mats?.yield?.[k] || 1;
const wholeCrafts = (k, q) => Math.max(1, Math.ceil(q / makesOf(k))) * makesOf(k);

function lineMats(line) {
  const per = mats?.mats?.[line.k];
  if (!per) return null;
  const crafts = Math.ceil(line.q / makesOf(line.k));
  return { crafts, makes: makesOf(line.k), list: per.map(([id, n]) => [id, n * crafts]) };
}
function putInPlan(it, amount) {
  const have = plan.find((p) => p.k === it.k);
  if (have) have.q = wholeCrafts(it.k, have.q + amount);
  else plan.push({ k: it.k, q: wholeCrafts(it.k, amount), c: it.crafters.length === 1 ? it.crafters[0] : "" });
}
// Runs a change to the plan, saves it, and offers to undo it
function changePlan(fn, msg) {
  loadPlan();
  const before = structuredClone(plan);
  fn();
  savePlan();
  render();
  if (msg) toast(typeof msg === "function" ? msg() : msg, { undo: () => { plan = before; savePlan(); render(); } });
}

// Fills in crafters so as few people as possible get mail: first anyone already picked, then
// whoever covers the most of what's left
function pickCrafters() {
  const open = plan.filter((l) => !l.c && app.index.get(l.k)?.crafters.length);
  const left = new Set(open);
  const can = (name, l) => app.index.get(l.k).crafters.includes(name);
  const give = (name) => { for (const l of [...left]) if (can(name, l)) { l.c = name; l.picked = true; left.delete(l); } };
  [...new Set(plan.map((l) => l.c).filter(Boolean))].forEach(give);
  while (left.size) {
    const score = new Map();
    for (const l of left) for (const c of app.index.get(l.k).crafters) score.set(c, (score.get(c) || 0) + 1);
    give([...score].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))[0][0]);
  }
}

/* Saved lists: plans people name and keep, in their own browser like the plan itself */
const savedLists = () => { const l = store.get(STORE.lists, []); return Array.isArray(l) ? l.filter((x) => x?.name && Array.isArray(x.lines)) : []; };
const sameList = (a, b) => a.trim().toLowerCase() === b.trim().toLowerCase();
function keepLists(lists) {
  store.set(STORE.lists, lists);
  if (JSON.stringify(savedLists()) === JSON.stringify(lists)) return true;
  toast("Your browser didn't let the site save that. Private windows and blocked site data can cause this.", { error: true });
  return false;
}
function saveList(name) {
  name = name.trim().replace(/\s+/g, " ");
  if (!name || !plan.length) return;
  const before = savedLists(), there = before.some((l) => sameList(l.name, name));
  const entry = { name, lines: plan.map(({ k, q, c }) => ({ k, q, c: c || "" })) };
  const after = [...before.filter((l) => !sameList(l.name, name)), entry].sort((a, b) => a.name.localeCompare(b.name));
  if (!keepLists(after)) return;
  store.set(STORE.list, name);
  app.saving = false;
  render();
  $("#save-btn")?.focus({ preventScroll: true });
  toast(there ? `Updated "${name}"` : `Saved "${name}"`, there ? { undo: () => { keepLists(before); render(); } } : {});
}
function openList(l) {
  app.listsOpen = false; app.saving = false;
  changePlan(() => { plan = l.lines.map((x) => ({ ...x, picked: !!x.c })); }, `Opened "${l.name}"`);
  store.set(STORE.list, l.name);
}
function deleteList(l) {
  const before = savedLists(), after = before.filter((x) => x.name !== l.name);
  if (!keepLists(after)) return;
  if (!after.length) app.listsOpen = false;
  render();
  toast(`Deleted "${l.name}"`, { undo: () => { keepLists(before); render(); } });
}
function listsMenu() {
  const lists = savedLists();
  if (!lists.length) { app.listsOpen = false; return null; }
  const now = store.get(STORE.list, "");
  const shut = () => { app.listsOpen = false; render(); $("#lists-btn")?.focus({ preventScroll: true }); };
  return el("div", { class: "saved", onkeydown: (e) => { if (e.key === "Escape" && app.listsOpen) { e.stopPropagation(); shut(); } } },
    el("button", { type: "button", id: "lists-btn", class: "btn" + (app.listsOpen ? " pressed" : ""), "aria-expanded": String(app.listsOpen), "aria-controls": "lists", onclick: () => { app.listsOpen = !app.listsOpen; render(); } }, "Saved lists", count(lists.length)),
    app.listsOpen ? el("ul", { id: "lists", class: "saved-menu" }, lists.map((l) => el("li", {},
      el("button", { type: "button", class: "saved-open", onclick: () => openList(l) }, el("span", { class: "saved-name" }, l.name), el("span", { class: "muted" }, plan.length && now === l.name ? `${plural(l.lines.length, "item")}, last opened` : plural(l.lines.length, "item"))),
      el("button", { type: "button", class: "icon-btn", title: "Delete this list", "aria-label": `Delete ${l.name}`, onclick: () => deleteList(l) }, icon("trash"))))) : null);
}
function saveBox() {
  if (!app.saving) return el("button", { type: "button", id: "save-btn", class: "btn", onclick: () => { app.saving = true; render(); $("#list-name").select(); } }, icon("save"), "Save list");
  const lists = savedLists();
  const name = el("input", { id: "list-name", class: "field", type: "text", maxlength: "40", placeholder: "Name, like Raid night", "aria-label": "Name for this list", autocomplete: "off", value: app.saving === true ? store.get(STORE.list, "") || "" : app.saving });
  const ok = el("button", { type: "submit", class: "btn btn-main" });
  const label = () => { app.saving = name.value || true; ok.textContent = lists.some((l) => sameList(l.name, name.value)) ? "Replace" : "Save"; ok.disabled = !name.value.trim(); };
  name.addEventListener("input", label);
  label();
  const stop = () => { app.saving = false; render(); $("#save-btn")?.focus({ preventScroll: true }); };
  name.addEventListener("keydown", (e) => { if (e.key === "Escape") { e.stopPropagation(); stop(); } });
  return el("form", { class: "save-form", onsubmit: (e) => { e.preventDefault(); saveList(name.value); } }, name, ok, el("button", { type: "button", class: "btn quiet", onclick: stop }, "Cancel"));
}

function totals() {
  const shop = new Map(), mail = new Map(), lost = { items: [], mats: new Map() };
  for (const line of plan) {
    const it = app.index.get(line.k), m = lineMats(line);
    if (!it || !m) continue;
    if (app.loaded && !it.crafters.length) { // kept apart, so nobody buys mats for something they can't get made
      lost.items.push([it.name, line.q]);
      for (const [id, n] of m.list) lost.mats.set(id, (lost.mats.get(id) || 0) + n);
      continue;
    }
    if (!mail.has(line.c || "")) mail.set(line.c || "", { items: [], mats: new Map() });
    const box = mail.get(line.c || "");
    box.items.push([it.name, line.q]);
    for (const [id, n] of m.list) {
      shop.set(id, (shop.get(id) || 0) + n);
      box.mats.set(id, (box.mats.get(id) || 0) + n);
    }
  }
  return { shop, mail, lost };
}
const sortMats = (map) => [...map].sort((a, b) => matName(a[0]).localeCompare(matName(b[0])));

// The list name carries the date and time: importing a name Auctionator already has can keep that
// list's old items, so each copy makes a fresh list (e.g. "Precision AH Dec 11 11:58")
const stamp = () => new Date().toLocaleString("en-US", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit", hour12: false }).replace(",", "");
const FORMATS = {
  plain: (rows) => rows.map(([id, n]) => `${n}x ${matName(id)}`).join("\n"),
  auctionator: (rows, list) => [`${list} ${stamp()}`, ...rows.map(([id, n]) => `"${matName(id)}";;;;;;;;;;;#;;${n}`)].join("^"),
  // TSM's Shopping search: exact name and how many to buy, separated by semicolons. Names rather than
  // item IDs, because TSM refuses the whole search if it hasn't seen one of the IDs yet
  tsm: (rows) => rows.map(([id, n]) => `${matName(id)}/exact/x${n}`).join(";"),
};
const mailText = ([who, g]) => `${who ? `Mail ${who}` : "No crafter picked yet"} (for ${g.items.map(([n, q]) => `${q}x ${n}`).join(", ")})\n${sortMats(g.mats).map(([id, n]) => `- ${n}x ${matName(id)}`).join("\n")}`;
// What to write in the in-game mail. The body holds 500 characters, so a long mats list is left out.
function letter([who, g]) {
  const hi = `Hi ${who.split(" ")[0]}! Could you craft this for me, please?\n\n`, bye = "Mats are attached. Thank you!";
  const items = g.items.map(([n, q]) => `${q}x ${n}`);
  const full = `${hi}${items.join("\n")}\n\nMats attached:\n${sortMats(g.mats).map(([id, n]) => `${n}x ${matName(id)}`).join("\n")}\n\nThank you!`;
  if (full.length <= 500) return { text: full, left: 0 };
  let n = items.length;
  const short = () => `${hi}${items.slice(0, n).join("\n")}${n < items.length ? `\nand ${items.length - n} more, in my next mail` : ""}\n\n${bye}`;
  while (n > 1 && short().length > 500) n--;
  return { text: short(), left: items.length - n };
}

function renderPlanner() {
  const view = $("#view");
  // keep what's being typed in the add box if the page redraws (e.g. crafters finish loading)
  const typed = $("#plan-search")?.value || "";
  const was = JSON.stringify(plan);
  if (!mats) loadMats().then(() => { if (state.view === "planner") render(); });
  else {
    // once mats (and so yields) are loaded, keep every amount on a whole number of crafts
    for (const l of plan) l.q = wholeCrafts(l.k, l.q);
  }
  // fill in the only crafter once names have loaded (the item may have been added before they did)
  if (app.loaded) for (const l of plan) { const c = app.index.get(l.k)?.crafters; if (!l.c && !l.picked && c?.length === 1) { l.c = c[0]; l.picked = true; } }
  if (JSON.stringify(plan) !== was) store.set(STORE.plan, plan);
  $("#stats").replaceChildren(plan.length ? "" : "Add what you need made, pick who makes it, and get a shopping list and a mailing list.", app.loaded ? "" : status());

  const lines = plan.map((l) => ({ l, it: app.index.get(l.k) })).filter((x) => x.it);
  const list = el("div", { class: "well plan" });
  const matBoxes = new Map();
  const chosen = new Set(plan.map((l) => l.c).filter(Boolean));

  for (const { l, it } of lines) {
    const step = makesOf(l.k);
    const mine = it.crafters.filter((c) => chosen.has(c)), rest = it.crafters.filter((c) => !chosen.has(c));
    const opts = (names) => names.map((c) => el("option", { value: c }, c));
    const who = el("select", { id: `who-${l.k}`, class: "select plan-who", "aria-label": `Crafter for ${it.name}`,
      onchange: (e) => { l.c = e.target.value; l.picked = true; savePlan(); render(); } },
      el("option", { value: "" }, !app.loaded ? "Loading crafters…" : it.crafters.length ? "Pick a crafter" : "Nobody can craft it yet"),
      mine.length && rest.length ? [el("optgroup", { label: "Already in this plan" }, opts(mine)), el("optgroup", { label: "Everyone else" }, opts(rest))] : opts(it.crafters));
    who.value = it.crafters.includes(l.c) ? l.c : "";
    who.classList.toggle("todo", app.loaded && it.crafters.length > 0 && !who.value);
    who.classList.toggle("nobody-can", app.loaded && !it.crafters.length);
    who.disabled = app.loaded && !it.crafters.length;

    const qty = el("input", { id: `qty-${l.k}`, type: "number", class: "qty", min: step, max: "99999", step, value: l.q, inputmode: "numeric",
      "aria-label": `How many ${it.name}`, title: step > 1 ? `Makes ${step} per craft` : null, onfocus: (e) => e.target.select() });
    qty.addEventListener("input", () => {
      if (!qty.value) return; // let people clear the box while typing
      l.q = Math.max(1, Math.min(99999, parseInt(qty.value, 10) || 0));
      savePlan(); outputs();
    });
    // in-between amounts round up to whole crafts once you leave the box
    const settle = () => { l.q = wholeCrafts(l.k, l.q); qty.value = l.q; savePlan(); outputs(); };
    qty.addEventListener("change", settle);
    qty.addEventListener("keydown", (e) => { if (e.key === "Enter") { e.preventDefault(); settle(); if (TOUCH.matches) qty.blur(); else $("#plan-search")?.focus(); } }); // ready for the next item
    qty.addEventListener("blur", () => { qty.value = l.q; });
    const nudge = (d) => { l.q = Math.max(step, Math.min(99999, l.q + d * step)); settle(); };

    const box = el("div", { class: "plan-mats" });
    matBoxes.set(l.k, box);
    list.append(el("div", { class: "plan-row", "data-k": l.k },
      el("div", { class: "plan-name" }, itemIcon(l.k, { quality: it.quality, glyph: `p-${it.prof.id}` }),
        el("div", {}, el("a", { class: `item q${it.quality}`, href: wowheadUrl(l.k), target: "_blank", rel: "noopener" }, it.name), el("span", { class: "plan-prof" }, it.prof.name))),
      who,
      el("div", { class: "stepper" },
        el("button", { type: "button", "aria-label": `Fewer ${it.name}`, onclick: () => nudge(-1) }, icon("minus")), qty,
        el("button", { type: "button", "aria-label": `More ${it.name}`, onclick: () => nudge(1) }, icon("plus"))),
      el("button", { type: "button", class: "icon-btn", title: "Remove from plan", "aria-label": `Remove ${it.name}`,
        onclick: () => changePlan(() => { plan = plan.filter((p) => p.k !== l.k); }, `Removed ${it.name}`) }, icon("x")),
      box));
  }

  const need = lines.filter(({ l, it }) => !l.c && it.crafters.length).length, lost = app.loaded ? lines.filter(({ it }) => !it.crafters.length).length : 0;
  const shopBody = el("div", {}), mailBody = el("div", {});
  const copyAll = el("button", { type: "button", class: "btn btn-sm" }, icon("copy"), "Copy all");
  view.replaceChildren(...[
    PLANNER_NOTICE ? el("p", { class: "notice", role: "note" }, PLANNER_NOTICE) : null,
    planSearch(typed),
    need > 0 ? el("div", { class: "plan-bar plan-next" },
      el("button", { type: "button", class: "btn btn-main", title: "Picks crafters so you mail as few people as possible",
        onclick: () => changePlan(pickCrafters, () => `Done. ${plural(new Set(plan.map((l) => l.c).filter(Boolean)).size, "person", "people")} to mail.${lost ? ` ${plural(lost, "item has", "items have")} no crafter in the guild.` : ""}`) }, icon("assign"), `Pick crafters for me (${need})`)
    ) : null,
    lines.length ? list : el("div", { class: "empty" }, el("p", {}, "Your plan is empty. Search above, or import your consumables from WoWSims."), el("p", { class: "muted" }, "Your plan is saved in this browser.")),
    lines.length ? el("div", { class: "plan-bar" },
      el("span", { class: "spacer" }),
      saveBox(),
      app.saving ? null : el("button", { type: "button", class: "btn quiet", onclick: () => changePlan(() => { plan = []; store.remove(STORE.list); }, "Cleared your plan") }, icon("trash"), "Clear")) : null,
    lines.length ? el("div", { class: "plan-out" },
      el("section", { class: "panel" }, el("header", {}, el("h2", {}, "Shopping list")), shopBody),
      el("section", { class: "panel" }, el("header", {}, el("h2", {}, "Mailing list"), copyAll), mailBody)) : null,
  ].filter(Boolean));

  function outputs() {
    for (const { l } of lines) {
      const box = matBoxes.get(l.k), m = lineMats(l);
      if (!mats) { box.replaceChildren(el("span", { class: "muted" }, "Loading mats…")); continue; }
      if (!m) { box.replaceChildren(el("span", { class: "muted" }, "Mats not known for this one yet.")); continue; }
      box.replaceChildren(...m.list.map(([id, n]) => el("span", { class: "mat" }, el("b", {}, `${n.toLocaleString()}×`), itemIcon(`i${id}`, { quality: matQuality(id), glyph: "p-engineering", cls: "ico-xs" }), matLink(id))),
        m.makes > 1 ? el("span", { class: "muted" }, `${plural(m.crafts, "craft")}, makes ${m.makes} each`) : "");
    }
    if (!lines.length) return;
    const { shop, mail, lost } = totals();
    const sorted = sortMats(shop);
    // one width for the whole page, so the lists line up with each other too
    view.style.setProperty("--wide", `${widest([...shop, ...lost.mats])}ch`);
    // Split into what vendors sell for gold and what comes from the Auction House
    const parts = [["Auction House", "Precision AH", sorted.filter(([id]) => !isVendor(id))], ["Vendor", "Precision Vendor", sorted.filter(([id]) => isVendor(id))]].filter((p) => p[2].length);
    const itemsOf = (box) => box.items.map(([n, q]) => `${q.toLocaleString()}× ${n}`).join(", ");
    const apart = lost.items.length ? [el("div", { class: "part" },
      el("div", { class: "part-head" }, el("h3", { class: "bad" }, "Nobody can craft these yet"), el("div", { class: "btns" }, copyBtn("Copy", () => FORMATS.plain(sortMats(lost.mats))))),
      el("p", { class: "for" }, `${itemsOf(lost)}. These mats aren't in the lists above.`), matList(sortMats(lost.mats)))] : [];
    shopBody.replaceChildren(...(parts.length ? parts.map(([title, name, rows]) => el("div", { class: "part" },
      el("div", { class: "part-head" }, el("h3", {}, title), el("div", { class: "btns" },
        copyBtn("Copy", () => FORMATS.plain(rows)),
        copyBtn("Auctionator", () => FORMATS.auctionator(rows, name), { title: "In Auctionator: Shopping, Import, then paste" }),
        copyBtn("TSM", () => FORMATS.tsm(rows), { title: "In TSM: Shopping, then paste into the search box" }))),
      matList(rows))) : apart.length ? [] : [el("p", { class: "muted" }, mats ? "Nothing to buy." : "Loading mats…")]), ...apart);

    const groups = [...mail].sort((a, b) => (a[0] ? 0 : 1) - (b[0] ? 0 : 1) || a[0].localeCompare(b[0]));
    mailBody.replaceChildren(...groups.map((g) => {
      const [who, box] = g;
      return el("div", { class: "part" },
        el("div", { class: "part-head" },
          who ? el("h3", {}, "Mail ", el("button", { type: "button", class: "name-btn", title: "Click to copy the name", onclick: (e) => copy(who, e.currentTarget) }, who)) : el("h3", { class: "none" }, "No crafter picked yet"),
          el("div", { class: "btns" }, who ? el("button", { type: "button", class: "btn btn-sm", title: "Copies a message for the in-game mail", onclick: (e) => { const m = letter(g); copy(m.text, e.currentTarget, m.left ? `Copied, but ${plural(m.left, "item")} didn't fit` : "Copied!"); } }, icon("mail"), "Letter") : null)),
        el("p", { class: "for" }, "for ", itemsOf(box)),
        matList(sortMats(box.mats)));
    }));
    if (!groups.length) mailBody.replaceChildren(el("p", { class: "muted" }, mats ? "Nobody to mail." : "Loading mats…"));
    copyAll.hidden = groups.length < 2;
    copyAll.onclick = () => copy(groups.map(mailText).join("\n\n"), copyAll);
    tooltips();
  }
  outputs();
}

function planSearch(typed) {
  const results = el("div", { id: "plan-results", class: "results", role: "listbox", hidden: true });
  const input = el("input", { id: "plan-search", type: "search", class: "field", placeholder: "Search for an item to add to your plan…", autocomplete: "off", autocapitalize: "off", spellcheck: "false",
    role: "combobox", "aria-label": "Add an item to your plan", "aria-expanded": "false", "aria-controls": "plan-results", "aria-autocomplete": "list" });
  input.value = typed;
  let found = [], at = 0;
  const add = (it) => {
    input.value = ""; show();
    changePlan(() => putInPlan(it, makesOf(it.k)));
    const box = $(`#qty-${it.k}`);
    if (TOUCH.matches) toast(`Added ${it.name}`); else { box?.focus(); box?.scrollIntoView({ block: "nearest" }); }
  };
  const mark = (i) => {
    at = i;
    [...results.children].forEach((n, j) => { n.classList.toggle("at", j === i); n.setAttribute("aria-selected", String(j === i)); });
    input.setAttribute("aria-activedescendant", found[i] ? `res-${found[i].k}` : "");
    results.children[i]?.scrollIntoView({ block: "nearest" });
  };
  const show = () => {
    const q = parseQuery(input.value);
    found = [];
    if (q.text.length > 1) {
      for (const it of app.index.values()) { if (it.row !== it.k) continue; const m = match(it, q); if (m?.score >= 100) found.push([m.score, it]); }
      found = found.sort((a, b) => b[0] - a[0] || b[1].skill - a[1].skill || byName(a[1], b[1])).slice(0, 12).map((x) => x[1]);
      if (!found.length) found = closest(q, 4);
    }
    results.replaceChildren(...(found.length ? found.map((it, i) => el("button", { type: "button", id: `res-${it.k}`, class: "result", role: "option", tabindex: "-1", onmousemove: () => { if (at !== i) mark(i); }, onclick: () => add(it) },
      itemIcon(it.k, { quality: it.quality, glyph: `p-${it.prof.id}`, cls: "ico-s" }), el("span", { class: `q${it.quality}` }, highlighted(it.name, q)),
      it.bop ? el("span", { class: "bop" }, "BoP") : null,
      el("span", { class: "result-side" }, it.prof.name, app.loaded ? el("span", { class: it.crafters.length ? "" : "none" }, it.crafters.length ? plural(it.crafters.length, "crafter") : "nobody yet") : null)))
      : [el("p", { class: "muted" }, "No recipes match that.")]));
    results.hidden = q.text.length < 2;
    input.setAttribute("aria-expanded", String(!results.hidden));
    if (found.length) mark(0);
  };
  input.addEventListener("input", show);
  input.addEventListener("keydown", (e) => {
    if (e.key === "ArrowDown" || e.key === "ArrowUp") { if (!found.length) return; e.preventDefault(); mark((at + (e.key === "ArrowDown" ? 1 : found.length - 1)) % found.length); }
    if (e.key === "Enter") { e.preventDefault(); if (found[at] && !results.hidden) add(found[at]); }
    if (e.key === "Escape") { input.value = ""; show(); }
  });
  const box = el("div", { class: "plan-add" }, el("div", { class: "plan-find" }, input, results), listsMenu(), el("button", { type: "button", id: "sims-btn", class: "btn", onclick: openSims }, "Import from WoWSims"));
  box.addEventListener("focusout", (e) => { if (!box.contains(e.relatedTarget)) setTimeout(() => { if (!box.contains(document.activeElement)) results.hidden = true; }, 150); });
  input.addEventListener("focus", () => { if (input.value) show(); });
  if (typed) queueMicrotask(show);
  return box;
}

/* WoWSims JSON export: every item ID under player.consumables (single IDs and lists) */
function simsIds(text) {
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
function simsLink(id) { // an item the site doesn't list, named from Wowhead
  const k = `i${id}`, a = el("a", { class: "item q1", href: wowheadUrl(k), target: "_blank", rel: "noopener" }, matName(id));
  const box = el("span", { class: "sims-item" }, itemIcon(k, { glyph: "planner", cls: "ico-xs" }), a);
  lookUp(k, true).then((t) => { if (t?.name) { a.textContent = t.name; a.className = `item q${t.quality ?? 1}`; } });
  return box;
}
let simsPicked = [];
function checkSims() {
  const dlg = $("#wowsims"), text = $("[name=json]", dlg).value, preview = $(".sims-preview", dlg);
  simsPicked = [];
  if (!text.trim()) { preview.replaceChildren(); return; }
  const r = simsIds(text);
  if (r.error) { preview.replaceChildren(el("span", { class: "bad" }, r.error)); return; }
  const skipped = [];
  for (const id of r.ids) { const it = app.index.get(`i${id}`); if (it) simsPicked.push(it); else skipped.push(id); }
  preview.replaceChildren(
    simsPicked.length ? el("div", {}, `Adds ${simsPicked.length}: `, simsPicked.map((it) => el("span", { class: "sims-item" }, itemIcon(it.k, { quality: it.quality, glyph: `p-${it.prof.id}`, cls: "ico-xs" }), el("a", { class: `item q${it.quality}`, href: wowheadUrl(it.k), target: "_blank", rel: "noopener" }, it.name)))) : "None of these are crafted by a profession on the site.",
    skipped.length ? el("div", {}, `Skipped ${skipped.length} that ${skipped.length === 1 ? "isn't" : "aren't"} crafted: `, skipped.map(simsLink)) : "");
  tooltips();
}
const BEHIND = () => document.querySelectorAll(".topbar, .layout, .foot, .tabbar");
function openSims() {
  hideToast();
  const dlg = $("#wowsims");
  $("[name=json]", dlg).value = ""; $("[name=count]", dlg).value = "1";
  checkSims();
  loadMats();
  // Not showModal(): a modal dialog sits in the browser's top layer, above Wowhead's tooltips
  dlg.show();
  document.body.classList.add("dialog-open");
  BEHIND().forEach((n) => { n.inert = true; });
  $("[name=json]", dlg).focus();
}
function setupSims() {
  const dlg = $("#wowsims");
  $("[name=json]", dlg).addEventListener("input", checkSims);
  $("[data-close]", dlg).addEventListener("click", () => dlg.close());
  dlg.addEventListener("close", () => {
    document.body.classList.remove("dialog-open");
    BEHIND().forEach((n) => { n.inert = false; });
    $("#sims-btn")?.focus({ preventScroll: true });
  });
  document.addEventListener("keydown", (e) => { if (e.key === "Escape" && dlg.open) { e.preventDefault(); dlg.close(); } });
  $("form", dlg).addEventListener("submit", (e) => {
    e.preventDefault();
    checkSims();
    if (!simsPicked.length) return;
    const n = Math.max(1, parseInt($("[name=count]", dlg).value, 10) || 1);
    dlg.close();
    changePlan(() => simsPicked.forEach((it) => putInPlan(it, n)), `Added ${plural(simsPicked.length, "item")} from WoWSims`);
  });
}

/* ---------- Page parts ---------- */
const count = (n) => el("span", { class: "count" }, typeof n === "number" ? n.toLocaleString() : n);

// The sidebar and the phone tiles are redrawn on every click, but always with the same icons
const navIcons = new Map();
function navIcon(p, where) {
  const k = `${where}-${p.id}`;
  if (!navIcons.has(k)) navIcons.set(k, profIcon(p));
  return navIcons.get(k);
}
function navBtn(id, label, ic, n, { cls = "", caret } = {}) {
  const on = state.view === id || (id === "crafters" && state.view === "crafter");
  return el("button", { type: "button", id: `nav-${id}`, class: `nav-btn ${cls}${on ? " on" : ""}`, "aria-current": on ? "page" : null, "aria-expanded": caret ? String(on && app.open) : null,
    onclick: () => {
      if (state.view === id && isProf(id)) { app.open = !app.open; renderSide(); return; }
      app.open = true; openView(id);
    } }, ic, el("span", { class: "name" }, label), n === "" ? null : count(n), caret ? icon("chev", "caret") : null);
}
function openView(id) {
  // picking a profession during a search narrows the search to it; anywhere else ends the search
  const keep = isProf(id) || id === "all";
  if (!keep) { state.query = ""; $("#search").value = ""; }
  app.before = null;
  go({ view: id, group: null, who: null, only: false, item: null, skill: [0, MAX_SKILL], missing: false, ...(keep ? {} : { rarity: new Set(), source: new Set() }) });
}

function groupsOf(prof) {
  const n = new Map();
  for (const it of visible(prof.items)) n.set(it.group, (n.get(it.group) || 0) + 1);
  return [...n].sort((a, b) => groupRank(a[0]) - groupRank(b[0]) || a[0].localeCompare(b[0]));
}
const frCount = () => (app.loaded || app.featured.size ? visible([...app.featured].map((k) => app.index.get(k)).filter(Boolean)).length : "…");

function renderSide() {
  const all = app.profs.reduce((n, p) => n + visible(p.items).length, 0);
  $("#side").replaceChildren(
    navBtn("planner", "Planner", icon("planner", "nav-i"), planned() || "", { cls: "nav-plan" }),
    navBtn("featured", FR, icon("star", "nav-i"), frCount()),
    navBtn("crafters", "Crafters", icon("people", "nav-i"), app.loaded ? app.people.size : "…"),
    navBtn("all", "All professions", icon("all", "nav-i"), all),
    ...app.profs.flatMap((p) => [
      navBtn(p.id, p.name, navIcon(p, "side"), visible(p.items).length, { caret: true }),
      state.view === p.id && app.open ? el("div", { class: "groups", role: "group", "aria-label": `${p.name} groups` },
        [[null, visible(p.items).length], ...groupsOf(p)].map(([g, n]) => el("button", { type: "button", id: `grp-${g || "all"}`, class: "grp" + (state.group === g ? " on" : ""), "aria-pressed": String(state.group === g),
          onclick: () => go({ group: g, item: null, skill: [0, MAX_SKILL] }) }, el("span", { class: "name" }, g || `All ${p.name}`), count(n)))) : null,
    ]).filter(Boolean));
}

function renderPhoneNav() {
  if (!PHONE.matches) return;
  const tab = (id, label, ic, on, to, n) => el("button", { type: "button", id: `tab-${id}`, class: on ? "on" : "", "aria-current": on ? "page" : null, onclick: to }, el("span", { class: "tab-i" }, icon(ic), n ? el("span", { class: "tab-n" }, n) : null), label);
  $("#tabbar").replaceChildren(
    tab("featured", "Requested", "star", state.view === "featured", () => openView("featured")),
    tab("all", "Professions", "all", state.view === "all" || isProf(), () => openView(isProf() ? "all" : app.lastProf || "all")),
    tab("crafters", "Crafters", "people", state.view === "crafters" || state.view === "crafter", () => openView("crafters")),
    tab("planner", "Planner", "planner", state.view === "planner", () => openView("planner"), planned()));
  const bar = $("#profbar");
  bar.hidden = !(state.view === "all" || isProf());
  if (bar.hidden) return;
  const tile = (id, label, full, ic) => el("button", { type: "button", id: `tile-${id}`, class: state.view === id ? "on" : "", "aria-label": full, "aria-pressed": String(state.view === id), onclick: () => openView(id) }, ic, el("span", {}, label));
  bar.replaceChildren(tile("all", "All", "All professions", el("span", { class: "ico" }, icon("all"))), ...app.profs.map((p) => tile(p.id, SHORT[p.id] || p.name, p.name, navIcon(p, "tile"))));
}

function renderHead() {
  const p = app.profs.find((x) => x.id === state.view);
  const title = { featured: FR, all: "All professions", planner: "Planner", crafters: "Crafters" }[state.view] || p?.name || state.who;
  const h = $("#title"), crumb = $("#crumb");
  crumb.hidden = state.view !== "crafter";
  if (state.view === "crafter") {
    crumb.replaceChildren(el("button", { type: "button", class: "text-btn", onclick: () => go({ view: "crafters", who: null, group: null, only: false, item: null }) }, icon("back"), "All crafters"));
    h.replaceChildren(el("button", { type: "button", class: "name-btn", title: "Click to copy the name", onclick: (e) => copy(state.who, e.currentTarget) }, state.who));
  } else h.replaceChildren(state.group ? `${title}: ${state.group}` : title);
  document.title = state.view === "featured" ? "Precision Crafting" : `${state.group ? `${state.group}, ` : ""}${title} | Precision Crafting`;
}

function select(id, label, value, options, onchange) {
  const s = el("select", { id, class: "select", "aria-label": label, onchange: (e) => onchange(e.target.value) }, options.map(([v, t]) => el("option", { value: v }, t)));
  s.value = value;
  return s;
}
function renderTools() {
  const box = $("#tools");
  if (state.view === "planner") { box.replaceChildren(); return; }
  if (state.view === "crafters") {
    box.replaceChildren(...(app.loaded ? [
      select("people-prof", "Profession", app.peopleProf || "", [["", "Any profession"], ...app.profs.map((p) => [p.id, p.name])], (v) => { app.peopleProf = v || null; render(); }),
      select("people-sort", "Sort crafters", app.peopleSort, [["name", "Name: A to Z"], ["recipes", "Most recipes"], ["only", "Most that only they know"]], (v) => { app.peopleSort = v; render(); })] : []));
    return;
  }
  const p = app.profs.find((x) => x.id === state.view), n = filterCount(), person = app.people.get(state.who);
  box.replaceChildren(...[
    p && PHONE.matches ? select("group", "Group", state.group || "", [["", `Everything (${visible(p.items).length})`], ...groupsOf(p).map(([g, c]) => [g, `${g} (${c})`])], (v) => go({ group: v || null, item: null, skill: [0, MAX_SKILL] })) : null,
    state.view === "crafter" && person?.profs.size > 1 ? select("group", "Profession", state.group || "", [["", "All their recipes"], ...app.profs.filter((x) => person.profs.has(x.id)).map((x) => [x.id, x.name])], (v) => go({ group: v || null, item: null })) : null,
    state.view === "crafter" && person?.only ? el("label", { class: "btn check" }, el("input", { type: "checkbox", id: "only", checked: state.only, onchange: (e) => go({ only: e.target.checked, item: null }, { replace: true }) }), el("span", { class: "tick" }, icon("check")), `Only they know (${person.only})`) : null,
    state.query.trim()
      ? select("sort", "Sort results", app.resultSort || "", [["", "Best match"], ...Object.entries(SORTS).map(([k, v]) => [k, v[0]])], (v) => { app.resultSort = v || null; render(); })
      : select("sort", "Sort items", state.sort, Object.entries(SORTS).map(([k, v]) => [k, v[0]]), (v) => go({ sort: v }, { replace: true })),
    el("button", { type: "button", id: "filter-btn", "aria-label": n ? `Filters, ${n} on` : "Filters", class: "btn" + (app.filtersOpen ? " pressed" : ""), "aria-expanded": String(app.filtersOpen), "aria-controls": "filters", onclick: () => { app.filtersOpen = !app.filtersOpen; renderTools(); renderFilters(); renderChips(); renderRuler(lastList?.hits || []); $("#filter-btn").focus(); } }, icon("filter"), el("span", { class: "label" }, "Filters"), n ? count(n) : null),
  ].filter(Boolean));
}

function renderFilters() {
  const box = $("#filters");
  box.hidden = !app.filtersOpen || !isList();
  if (box.hidden) return;
  const flip = (set, v) => { const s = new Set(set); s.has(v) ? s.delete(v) : s.add(v); return s; };
  const opt = (id, label, on, fn, cls = "") => el("button", { type: "button", id, class: `opt ${cls}${on ? " on" : ""}`, "aria-pressed": String(on), onclick: fn }, label);
  const group = (label, ...opts) => el("div", { class: "f-group", role: "group", "aria-label": label }, el("span", { class: "f-label" }, label), ...opts);
  $("#f-groups").replaceChildren(
    group("Rarity", Object.entries(RARITY).map(([q, name]) => opt(`f-q${q}`, name, state.rarity.has(+q), () => go({ rarity: flip(state.rarity, +q), item: null }, { replace: true }), `q${q}`))),
    group("Recipe from", Object.entries(SOURCES).map(([id, [name]]) => opt(`f-${id}`, name, state.source.has(id), () => go({ source: flip(state.source, id), item: null }, { replace: true })))),
    group("Other", opt("hide-bop", "Hide BoP", state.hideBop, () => go({ hideBop: !state.hideBop, item: null }, { replace: true })),
      state.view === "crafter" ? "" : opt("f-missing", "Nobody can craft it yet", state.missing, () => go({ missing: !state.missing, item: null }, { replace: true }))));
  $("#f-clear").hidden = !filterCount();
}
function clearFilters() { go({ rarity: new Set(), source: new Set(), missing: false, skill: [0, MAX_SKILL], item: null }, { replace: true }); }

// What's narrowing the list, each with an × to take it off
function renderChips() {
  const box = $("#chips");
  const list = [];
  const add = (label, off) => list.push(el("button", { type: "button", class: "opt on", title: "Remove", onclick: off }, label, icon("x")));
  if (isList() && !app.filtersOpen) {
    if (narrowed()) add(`Skill ${state.skill[0]} to ${state.skill[1]}`, () => go({ skill: [0, MAX_SKILL] }, { replace: true }));
    for (const q of state.rarity) add(RARITY[q], () => { state.rarity.delete(q); go({}, { replace: true }); });
    for (const s of state.source) add(SOURCES[s][0], () => { state.source.delete(s); go({}, { replace: true }); });
    if (state.missing) add("Nobody can craft it yet", () => go({ missing: false }, { replace: true }));
    if (list.length > 1) list.push(el("button", { type: "button", class: "text-btn", onclick: clearFilters }, "Clear all"));
  }
  box.hidden = !list.length;
  box.replaceChildren(...list);
}

function render() {
  if (!app.catalog) return;
  const spot = focusSpot();
  if (isProf()) app.lastProf = state.view;
  document.body.dataset.view = state.view;
  document.body.classList.toggle("searching", isList() && !!state.query.trim());
  renderSide(); renderPhoneNav(); renderHead(); renderTools(); renderFilters(); renderChips();
  $("#search-clear").hidden = !state.query;
  $("#view").style.removeProperty("--wide");
  if (state.view === "planner") renderPlanner();
  else if (state.view === "crafters") renderCrafters();
  else renderList();
  if (spot) focusAgain(spot);
  app.hold?.();
}

// Redrawing replaces buttons and boxes, so remember where the keyboard was and put it back
const FOCUSABLE = "a[href], button:not(:disabled), input, select:not(:disabled), textarea";
function focusSpot() {
  const a = document.activeElement;
  if (!a || a === document.body || a.closest("dialog")) return null;
  if (a.id) return { id: a.id, typing: a.selectionStart };
  const box = a.closest("[data-row], [data-k], [data-who], #chips, .details");
  if (!box) return null;
  const name = ["row", "k", "who"].find((n) => box.dataset[n]);
  return { key: box.id ? `#${box.id}` : name ? `[data-${name}="${CSS.escape(box.dataset[name])}"]` : ".details",
    n: [...box.querySelectorAll(FOCUSABLE)].indexOf(a), at: [...box.parentElement.children].indexOf(box), kin: box.classList[0] };
}
function focusAgain({ id, typing, key, n, at, kin }) {
  if (id) {
    const box = document.getElementById(id);
    if (!box || document.activeElement === box) return;
    box.focus({ preventScroll: true });
    if (typeof typing === "number" && box.setSelectionRange) try { box.setSelectionRange(typing, typing); } catch { /* number boxes can't */ }
    return;
  }
  // gone (a removed plan row, the last filter)? the next one along, then the nearest thing that makes sense
  const rows = kin === "plan-row" ? document.querySelectorAll(".plan-row") : [];
  const box = $(key) || rows[Math.min(at, rows.length - 1)];
  const spots = box && !box.hidden ? [...box.querySelectorAll(FOCUSABLE)] : [];
  const next = spots[Math.min(n, spots.length - 1)] || (TOUCH.matches ? null : key === "#chips" ? $("#filter-btn") : $("#plan-search"));
  next?.focus({ preventScroll: true });
}

/* ---------- Footer: last guild sync and Wowhead refresh ---------- */
function showStatus(sel, iso, staleDays) {
  const b = $(sel), wrap = b.parentElement, d = iso ? new Date(iso) : null;
  wrap.hidden = false;
  wrap.classList.remove("stale", "unknown");
  if (!d || isNaN(d)) { b.textContent = "not yet"; wrap.classList.add("unknown"); return; }
  const year = d.getFullYear() === new Date().getFullYear() ? {} : { year: "numeric" };
  b.textContent = d.toLocaleString(undefined, { month: "short", day: "numeric", ...year, hour: "numeric", minute: "2-digit" });
  wrap.title = `${wrap.title.split("\n")[0]}\n${d.toLocaleString()}`;
  if (Date.now() - d.getTime() > staleDays * 864e5) wrap.classList.add("stale");
}

/* ---------- Navigation ---------- */
// What Back needs to land where you were: how much of the list was drawn, how far down, and where a search began
const place = () => ({ limit: app.limit, y: scrolled(), before: app.before });
const keepPlace = () => { try { history.replaceState(place(), ""); } catch { /* fine */ } };
function goToPlace(y) {
  const to = () => scroller().scrollTo(0, y);
  to();
  app.hold = to; // names arriving can change row heights: stay put until the person moves
}
// Puts a row right under the search bar
function goToRow(k) {
  const to = () => {
    const r = $(`.row[data-row="${k}"]`);
    if (r) scroller().scrollTo(0, Math.max(0, r.getBoundingClientRect().top + scrolled() - $(".topbar").offsetHeight - ($(".row-head")?.offsetHeight || 0) - 8));
  };
  to();
  app.hold = to;
}

// Every view has its own address, so links can be shared and the Back button works
function writeUrl(replace) {
  const p = new URLSearchParams();
  if (state.view === "crafter") p.set("c", state.who);
  else if (state.view !== "featured") p.set("p", state.view);
  if (state.group) p.set("g", state.group);
  if (state.only) p.set("only", "1");
  if (state.sort !== "skill-desc") p.set("s", state.sort);
  if (!state.hideBop) p.set("bop", "1");
  if (narrowed()) p.set("sk", state.skill.join("-"));
  if (state.rarity.size) p.set("r", [...state.rarity].join("."));
  if (state.source.size) p.set("src", [...state.source].join("."));
  if (state.missing) p.set("missing", "1");
  if (state.query.trim()) p.set("q", state.query.trim());
  if (state.item) p.set("item", state.item);
  const url = p.size ? `?${p}` : location.pathname;
  if (`?${p}` === (location.search || "?")) return;
  try { history[replace ? "replaceState" : "pushState"](place(), "", url); } catch { /* opened as a file in a strict browser: the address just stays put */ }
}
function readUrl() {
  const p = new URLSearchParams(location.search);
  Object.assign(state, fresh());
  if (p.get("c")) { state.view = "crafter"; state.who = p.get("c"); } else state.view = p.get("p") || "featured";
  state.group = p.get("g");
  state.only = p.get("only") === "1";
  if (Object.hasOwn(SORTS, p.get("s"))) state.sort = p.get("s");
  state.hideBop = p.get("bop") !== "1";
  const sk = /^(\d+)-(\d+)$/.exec(p.get("sk") || "");
  if (sk && +sk[1] < +sk[2]) state.skill = [Math.min(MAX_SKILL - 5, +sk[1]), Math.min(MAX_SKILL, +sk[2])];
  state.rarity = new Set((p.get("r") || "").split(".").map(Number).filter((q) => RARITY[q]));
  state.source = new Set((p.get("src") || "").split(".").filter((s) => Object.hasOwn(SOURCES, s)));
  state.missing = p.get("missing") === "1";
  state.query = p.get("q") || "";
  state.item = p.get("item");
  $("#search").value = state.query;
}
// Fixes up an address that points at something that isn't there
function checkState() {
  if (state.item) {
    const it = app.index.get(state.item);
    if (!it) state.item = null;
    else {
      if (state.view === "featured" && !app.featured.has(it.k)) state.view = it.prof.id;
      if (it.bop) state.hideBop = false;
    }
  }
  if (!["featured", "all", "crafters", "crafter", "planner"].includes(state.view) && !isProf()) state.view = "featured";
}
function go(changes, { replace = false } = {}) {
  const from = state.view + state.who + state.group;
  if (!replace) keepPlace();
  app.hold = null;
  Object.assign(state, changes);
  if ($("#search").value.trim() !== state.query.trim()) $("#search").value = state.query;
  app.limit = PAGE;
  render();
  writeUrl(replace);
  if (from !== state.view + state.who + state.group && scrolled() > 0) scroller().scrollTo(0, 0);
  keepPlace();
}

// Searching jumps to All professions; clearing the search goes back to where it started
function search(text) {
  const was = state.query.trim(), now = text.trim();
  if ($("#search").value !== text) $("#search").value = text;
  const changes = { query: text, item: null };
  if (!now) app.resultSort = null;
  let back = null;
  if (now && !was) {
    app.before = { view: state.view, group: state.group, who: state.who, only: state.only, missing: state.missing, skill: state.skill, y: scrolled(), limit: app.limit };
    Object.assign(changes, { view: "all", group: null, who: null, only: false, skill: [0, MAX_SKILL], missing: false });
  } else if (!now && was && app.before) {
    const { y, limit, ...rest } = app.before;
    Object.assign(changes, rest);
    app.before = null;
    back = { y, limit };
  }
  go(changes, { replace: !!was });
  if (now && scrolled() > 0) scroller().scrollTo(0, 0);
  if (back) { app.limit = back.limit || PAGE; render(); goToPlace(back.y || 0); }
}

/* ---------- Start ---------- */
function measure() {
  document.documentElement.style.setProperty("--top", `${$(".topbar").offsetHeight}px`);
}

async function start() {
  measure();
  addEventListener("resize", () => { measure(); fitChips(); });
  document.fonts?.ready.then(() => { nameWidths.clear(); document.querySelectorAll(".chiplist").forEach((b) => { b.room = null; }); if (app.catalog) fitChips(); if (ruler) drawRuler(); });
  readUrl();
  try { history.scrollRestoration = "manual"; } catch { /* the browser's own way is fine too */ }
  app.limit = history.state?.limit || PAGE;
  app.before = history.state?.before || null;

  try {
    const res = await fetch("data/crafts.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(res.status);
    app.catalog = await res.json();
  } catch {
    $("#view").replaceChildren(empty("The recipe list couldn't be loaded. Check your connection, then try again.", el("button", { type: "button", class: "btn", onclick: () => location.reload() }, "Try again")));
    return;
  }

  // Names from the last visit show right away; fresh ones replace them when Google answers
  const saved = store.get(STORE.guild);
  if (saved?.items) { try { unpackGuild(saved); app.loaded = app.saved = true; showStatus("#last-sync", app.lastSync, 7); } catch { app.rows = []; } }
  buildGuild();
  loadPlan();
  checkState();
  setupSims();
  render();
  if (history.state?.y != null) goToPlace(history.state.y);
  else if (state.item) goToRow(state.item);

  // --- search box
  let t;
  const box = $("#search");
  box.addEventListener("input", () => { clearTimeout(t); t = setTimeout(() => search(box.value), 90); });
  box.addEventListener("keydown", (e) => {
    if (e.key === "Escape") { clearTimeout(t); search(""); }
    if (e.key === "Enter") { clearTimeout(t); search(box.value); if (TOUCH.matches) box.blur(); }
  });
  $("#f-clear").addEventListener("click", () => { clearFilters(); $("#filter-btn").focus(); });
  $("#search-clear").addEventListener("click", () => { search(""); box.focus(); });

  // --- anywhere on a row opens it, except its own buttons and links
  $("#view").addEventListener("click", (e) => {
    const r = e.target.closest(".row[data-row]");
    if (r && !e.target.closest("a, button") && !String(getSelection())) toggleRow(r.dataset.row);
  });
  document.addEventListener("keydown", (e) => {
    const typing = /INPUT|TEXTAREA|SELECT/.test(document.activeElement?.tagName);
    if (e.key === "/" && !typing && !e.ctrlKey && !e.metaKey) { e.preventDefault(); box.focus(); box.select(); }
    if (e.key === "Escape" && !typing && state.item && !$("dialog[open]")) toggleRow(state.item);
  });
  addEventListener("popstate", () => {
    const s = history.state || {};
    app.hold = null; app.before = s.before || null; app.limit = s.limit || PAGE;
    readUrl(); checkState(); render();
    goToPlace(s.y || 0);
  });
  let placing;
  addEventListener("scroll", () => { clearTimeout(placing); placing = setTimeout(keepPlace, 250); }, { passive: true, capture: true });
  for (const e of ["wheel", "touchmove", "pointerdown", "keydown"]) addEventListener(e, () => { app.hold = null; }, { passive: true, capture: true });
  addEventListener("storage", (e) => { if (e.key === STORE.plan || e.key === null) syncPlan(); if (e.key === STORE.lists && state.view === "planner") render(); });
  document.addEventListener("pointerdown", (e) => { if (app.listsOpen && !e.target.closest(".saved, .toast")) { app.listsOpen = false; $("#lists")?.remove(); $("#lists-btn")?.setAttribute("aria-expanded", "false"); $("#lists-btn")?.classList.remove("pressed"); } });
  PHONE.addEventListener("change", render);
  // Pick up new names when coming back to the tab
  document.addEventListener("visibilitychange", () => { if (document.hidden) return; syncPlan(); if (Date.now() - app.fetchedAt > 60000) loadGuild(); });

  loadGuild();
  loadMats().then(() => { if (state.query.trim() && isList()) render(); });
  fetch("data/refresh.json", { cache: "no-cache" }).then((r) => r.json()).then((i) => showStatus("#last-wowhead", i.checked, 30)).catch(() => showStatus("#last-wowhead", null));
}

start();
