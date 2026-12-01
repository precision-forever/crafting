/* Precision Crafting
 * Reads data/crafts.json and renders professions, items and crafters.
 * "I can craft this" opens a prefilled GitHub issue form; a GitHub Action
 * then adds the name to data/crafts.json automatically.
 */

// Set this if the site is NOT hosted on <user>.github.io/<repo>.
// Example: "precision-forever/crafting"
const REPO_OVERRIDE = "";

const WOWHEAD = "https://www.wowhead.com/forever";
const ICON_URL = (icon) => `https://wow.zamimg.com/images/wow/icons/medium/${icon}.jpg`;

const state = {
  data: null,
  prof: "all",
  query: "",
  onlyCrafted: false,
};

const $ = (sel) => document.querySelector(sel);

/* ---------- GitHub repo detection ---------- */
function detectRepo() {
  if (REPO_OVERRIDE) return REPO_OVERRIDE;
  const host = location.hostname;
  if (host.endsWith(".github.io")) {
    const owner = host.replace(".github.io", "");
    const first = location.pathname.split("/").filter(Boolean)[0];
    return `${owner}/${first || host}`;
  }
  return "YOUR-GITHUB-USER/wow-forever-crafters";
}
const REPO = detectRepo();

function issueUrl({ action = "Add me", item = null, profession = "" } = {}) {
  const p = new URLSearchParams({ template: "crafter.yml" });
  p.set("title", item ? `${action}: ${item.name}` : "Add a new craftable item");
  if (item) p.set("item", wowheadUrl(item));
  if (item?.name) p.set("item_name", item.name);
  if (profession) p.set("profession", profession);
  return `https://github.com/${REPO}/issues/new?${p}`;
}

function wowheadUrl(item) {
  return `${WOWHEAD}/${item.type === "spell" ? "spell" : "item"}=${item.id}`;
}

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

function refreshTooltips() {
  // Wowhead's script exposes one of these depending on version
  try {
    if (window.WH?.Tooltips?.refreshLinks) window.WH.Tooltips.refreshLinks();
    else if (window.$WowheadPower?.refreshLinks) window.$WowheadPower.refreshLinks();
  } catch (e) { /* tooltips are a nice-to-have */ }
}

/* ---------- Rendering ---------- */
function renderProfs() {
  const nav = $("#profs");
  nav.replaceChildren();

  const total = state.data.professions.reduce((n, p) => n + p.items.length, 0);
  nav.append(profButton("all", "All professions", null, total));

  for (const p of state.data.professions) {
    nav.append(profButton(p.id, p.name, p.icon, p.items.length));
  }
  // On mobile the list scrolls sideways; keep the selected one visible without moving the page
  const active = nav.querySelector(".active");
  if (active && nav.scrollWidth > nav.clientWidth) {
    nav.scrollLeft = active.offsetLeft - nav.offsetLeft - 16;
  }
}

function profButton(id, name, icon, count) {
  return el("button", {
    class: "prof-btn" + (state.prof === id ? " active" : ""),
    type: "button",
    "aria-pressed": state.prof === id ? "true" : "false",
    onclick: () => { state.prof = id; update(); },
  },
    icon ? el("img", { src: ICON_URL(icon), alt: "", loading: "lazy" }) : el("span", { class: "all-icon" }, "★"),
    el("span", { class: "name" }, name),
    el("span", { class: "count" }, count),
  );
}

function matches(item, q) {
  if (!q) return { show: true, crafterHits: new Set() };
  const crafterHits = new Set(item.crafters.filter((c) => norm(c).includes(q)));
  const nameHit = norm(item.name).includes(q) || String(item.id) === q;
  return { show: nameHit || crafterHits.size > 0, crafterHits };
}

function renderItems() {
  const wrap = $("#items");
  wrap.replaceChildren();
  const q = norm(state.query.trim());

  const profs = state.prof === "all"
    ? state.data.professions
    : state.data.professions.filter((p) => p.id === state.prof);

  let shown = 0, withCrafters = 0, names = new Set();

  for (const prof of profs) {
    const cards = [];
    const items = [...prof.items].sort((a, b) => a.name.localeCompare(b.name));
    for (const item of items) {
      if (state.onlyCrafted && item.crafters.length === 0) continue;
      const m = matches(item, q);
      if (!m.show) continue;
      cards.push(card(item, prof, m.crafterHits));
      shown++;
      if (item.crafters.length) withCrafters++;
      item.crafters.forEach((c) => names.add(c.toLowerCase()));
    }
    if (cards.length) {
      if (state.prof === "all") {
        wrap.append(el("h3", { class: "group-title" },
          el("img", { src: ICON_URL(prof.icon), alt: "" }), prof.name));
      }
      wrap.append(...cards);
    }
  }

  const title = state.prof === "all"
    ? "All professions"
    : state.data.professions.find((p) => p.id === state.prof)?.name;
  $("#view-title").textContent = title;
  $("#view-stats").textContent =
    `${shown} item${shown === 1 ? "" : "s"} · ${withCrafters} with crafters · ${names.size} crafter${names.size === 1 ? "" : "s"}`;

  $("#empty").hidden = shown > 0;

  const af = $("#active-filter");
  if (state.query.trim()) {
    af.hidden = false;
    af.replaceChildren(
      el("span", {}, "Showing results for "),
      el("b", {}, `“${state.query.trim()}”`),
      el("button", { type: "button", onclick: () => { $("#search").value = ""; state.query = ""; update(); } }, "Clear"),
    );
  } else {
    af.hidden = true;
  }

  const profName = state.prof === "all" ? "" :
    state.data.professions.find((p) => p.id === state.prof)?.name || "";
  $("#add-new-item").href = issueUrl({ profession: profName });

  refreshTooltips();
}

function card(item, prof, crafterHits) {
  const crafters = item.crafters.length
    ? el("div", { class: "crafters" },
        [...item.crafters].sort((a, b) => a.localeCompare(b)).map((name) =>
          el("button", {
            class: "chip" + (crafterHits.has(name) ? " hit" : ""),
            type: "button",
            title: `Show everything ${name} can craft`,
            onclick: () => { $("#search").value = name; state.query = name; state.prof = "all"; update(); },
          }, name)))
    : el("p", { class: "none" }, "No crafters yet. Be the first!");

  return el("article", { class: "card" },
    el("div", { class: "card-head" },
      el("a", {
        class: "item-link",
        href: wowheadUrl(item),
        target: "_blank",
        rel: "noopener",
      }, item.name),
      item.type === "spell" ? el("span", { class: "tag" }, "Enchant") : null,
    ),
    crafters,
    el("div", { class: "card-foot" },
      el("a", {
        class: "btn btn-gold",
        href: issueUrl({ action: "Add me", item, profession: prof.name }),
        target: "_blank",
        rel: "noopener",
      }, "+ I can craft this"),
      item.crafters.length
        ? el("a", {
            class: "remove-link",
            href: issueUrl({ action: "Remove me", item, profession: prof.name }),
            target: "_blank",
            rel: "noopener",
          }, "Remove my name")
        : null,
    ),
  );
}

function update() {
  renderProfs();
  renderItems();
  const params = new URLSearchParams();
  if (state.prof !== "all") params.set("p", state.prof);
  if (state.query.trim()) params.set("q", state.query.trim());
  if (state.onlyCrafted) params.set("crafted", "1");
  const qs = params.toString();
  history.replaceState(null, "", qs ? `?${qs}` : location.pathname);
}

/* ---------- Init ---------- */
async function init() {
  const params = new URLSearchParams(location.search);
  state.prof = params.get("p") || "all";
  state.query = params.get("q") || "";
  state.onlyCrafted = params.get("crafted") === "1";
  $("#search").value = state.query;
  $("#only-crafted").checked = state.onlyCrafted;

  try {
    const res = await fetch("data/crafts.json", { cache: "no-cache" });
    if (!res.ok) throw new Error(res.status);
    state.data = await res.json();
  } catch (e) {
    $("#items").replaceChildren(el("p", { class: "load-error" },
      "Couldn't load data/crafts.json. If you opened index.html straight from disk, run a local server instead (see README)."));
    return;
  }

  if (state.prof !== "all" && !state.data.professions.some((p) => p.id === state.prof)) state.prof = "all";

  let t;
  $("#search").addEventListener("input", (e) => {
    clearTimeout(t);
    t = setTimeout(() => { state.query = e.target.value; update(); }, 120);
  });
  $("#only-crafted").addEventListener("change", (e) => { state.onlyCrafted = e.target.checked; update(); });
  document.addEventListener("keydown", (e) => {
    if (e.key === "/" && document.activeElement !== $("#search")) { e.preventDefault(); $("#search").focus(); }
    if (e.key === "Escape" && document.activeElement === $("#search")) { $("#search").value = ""; state.query = ""; update(); }
  });

  update();
}

init();
