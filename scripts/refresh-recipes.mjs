// Rebuilds data/crafts.json from Wowhead's WoW Forever data. Needs Node 20+.
//
// Incremental by default: it loads each profession's three list pages (21 pages in all),
// keeps what data/crafts.json already knows about existing recipes (source, reputation,
// Bind on Pickup, group, quality, Merchant's Favor), and only looks up details for recipes
// that are new. Recipes still without a source are checked again on every run, using the same
// list pages (plus at most SOURCE_PAGES pattern pages, for drops and vendors without a name).
// Skill levels and the recipe list itself always come fresh from the lists.
// Run with --full to look everything up again (about 2,000 requests; Wowhead may block that).
//
// It goes slowly (one request at a time with a pause between) and stops without writing
// anything if Wowhead pushes back (HTTP 403, 405 or 429). It never retries past that.
//
// For every profession it reads:
//   - the profession's recipe (spell) list        -> what can be crafted, skill level
//   - the recipe items (patterns, plans, formulas) -> where recipes come from, reputation
//   - the crafted items list                      -> item type/slot (for subgroups) and quality
//   - each crafted item's tooltip                 -> Bind on Pickup flag
//   - tooltips                                    -> which recipe a pattern teaches, rep, food effects
//   - the Alliance Merchant's Favor vendors       -> vendor name and Merchant's Favor cost
// If anything looks wrong (blocked, empty, far fewer recipes than before) it exits without writing.

import fs from "node:fs";
import vm from "node:vm";

const OUT = "data/crafts.json";
const BASE = "https://www.wowhead.com/forever";
const TIP = (id) => `https://nether.wowhead.com/forever/tooltip/item/${id}`;
const UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Safari/537.36";

const PROFS = [
  { id: "alchemy", name: "Alchemy", icon: "trade_alchemy", group: "professions", filter: 1 },
  { id: "blacksmithing", name: "Blacksmithing", icon: "trade_blacksmithing", group: "professions", filter: 2 },
  { id: "enchanting", name: "Enchanting", icon: "trade_engraving", group: "professions", filter: 4 },
  { id: "engineering", name: "Engineering", icon: "trade_engineering", group: "professions", filter: 5 },
  { id: "leatherworking", name: "Leatherworking", icon: "inv_misc_armorkit_17", group: "professions", filter: 8 },
  { id: "tailoring", name: "Tailoring", icon: "trade_tailoring", group: "professions", filter: 10 },
  { id: "cooking", name: "Cooking", icon: "inv_misc_food_15", group: "secondary-skills", filter: 3 },
];
const SKIP = new Set(["Disenchant"]);
const FULL = (globalThis.process?.argv || []).includes("--full");
const PAGE_GAP = 1500; // ms between www.wowhead.com pages
const TIP_GAP = 400;   // ms between tooltip requests
const SOURCE_PAGES = 10; // pattern pages per run spent on known recipes that still have no source
const stats = { requests: 0, looked: 0, sourcePages: 0, foundSources: [] };

/* ---------- fetching ---------- */
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// One request at a time, with a pause between. If Wowhead pushes back, stop for good.
let queue = Promise.resolve();
class Pushback extends Error {}
function get(url, tries = 2) {
  const run = async () => {
    const isTip = url.startsWith("https://nether.");
    for (let i = 1; ; i++) {
      await sleep(isTip ? TIP_GAP : PAGE_GAP);
      stats.requests++;
      let res;
      try {
        res = await fetch(url, { headers: { "User-Agent": UA, "Accept-Language": "en-US,en;q=0.9" } });
      } catch (e) {
        if (i >= tries) throw new Error(`${url}: ${e.message}`);
        continue; // network hiccup: one quiet retry
      }
      if ([202, 403, 405, 429].includes(res.status)) {
        throw new Pushback(`Wowhead pushed back (HTTP ${res.status}) on ${url}. Stopping without changes. Try again later.`);
      }
      if (!res.ok) {
        if (i >= tries) throw new Error(`${url}: HTTP ${res.status}`);
        continue;
      }
      return res.text();
    }
  };
  const p = queue.then(run, run);
  queue = p.catch(() => {});
  return p;
}

// Wowhead pages embed lists as `var listviewX = [...];` (JS, not always strict JSON)
// Reagents for the planner, gathered from the spell list pages (no extra requests)
const MATS = { items: {}, mats: {}, yield: {}, spellIcons: {} };
const spellRows = [];

async function listview(path, name) {
  const html = await get(BASE + path);
  // reagent names, quality and icons ride along on the page
  for (const m of html.matchAll(/WH\.Gatherer\.addData\(3,\s*\d+,\s*(\{[\s\S]*?\})\);/g)) {
    try { for (const [k, v] of Object.entries(JSON.parse(m[1]))) MATS.items[k] = [v.name_enus, v.quality, v.icon]; } catch { /* skip */ }
  }
  for (const m of html.matchAll(/WH\.Gatherer\.addData\(6,\s*\d+,\s*(\{[\s\S]*?\})\);/g)) {
    try { for (const [k, v] of Object.entries(JSON.parse(m[1]))) if (v.icon) MATS.spellIcons[k] = v.icon; } catch { /* skip */ }
  }
  const key = `var ${name} = `;
  const i = html.indexOf(key);
  if (i < 0) return [];
  const start = i + key.length;
  const txt = html.slice(start, html.indexOf(";\n", start));
  try { return JSON.parse(txt); } catch { /* fall through */ }
  return vm.runInNewContext(`(${txt})`, Object.create(null), { timeout: 2000 });
}

async function tooltip(id) {
  try { return JSON.parse(await get(TIP(id))); } catch (e) { if (e instanceof Pushback) throw e; return null; }
}

// Alliance vendors at the Azeroth Commerce Authority camp. Only the Alliance
// vendor is listed on the site (each has a Horde counterpart selling the same).
const MF_VENDORS = [256729, 256730, 256731, 256732, 256733, 256734, 256735]; // Nina Surefire, Stondry Darkhammer, Kalsey Sanden, Alynsia, Fritz Fizzle, Daniel Stitchsong, Mivin Shadowweave
const MERCHANTS_FAVOR = 3402;

// Returns Map("i<itemID>" | "s<spellID>" -> { vendor, mf }) for every recipe those vendors sell.
// With onlyNames, only recipes whose name matches one of those (new recipes) are looked up.
async function merchantFavor(known, onlyNames) {
  const out = new Map();
  for (const npc of MF_VENDORS) {
    const html = await get(`${BASE}/npc=${npc}`);
    const vendor = (html.match(/<title>([^<]*?) - NPC/) || [])[1];
    const at = html.indexOf("id: 'sells'");
    if (!vendor || at < 0) throw new Error(`Merchant's Favor vendor ${npc}: no sells list`);
    const j = html.indexOf("[", html.indexOf("data:", at));
    let depth = 0, e = j;
    for (; e < html.length; e++) {
      if (html[e] === "[") depth++;
      else if (html[e] === "]" && --depth === 0) break;
    }
    let rows = JSON.parse(html.slice(j, e + 1)).filter((r) => r.classs === 9);
    if (onlyNames) rows = rows.filter((r) => onlyNames.has(teaches(r.name)));
    const tips = await pool(rows, 8, (r) => tooltip(r.id));
    rows.forEach((r, k) => {
      const tt = tips[k]?.tooltip || "";
      const items = [...tt.matchAll(/item=(\d+)/g)].map((m) => "i" + m[1]).filter((x) => x !== "i" + r.id);
      const spells = [...tt.matchAll(/spell=(\d+)/g)].map((m) => "s" + m[1]);
      const key = items.find((x) => known.has(x)) || spells.find((x) => known.has(x));
      const mf = (r.cost?.[0]?.[1] || []).find((c) => c[0] === MERCHANTS_FAVOR)?.[1] || 0;
      if (key) out.set(key, { vendor, mf });
    });
  }
  return out;
}

async function pool(items, n, fn) {
  const out = new Array(items.length);
  let i = 0;
  await Promise.all(Array.from({ length: n }, async () => {
    while (i < items.length) { const k = i++; out[k] = await fn(items[k]); }
  }));
  return out;
}

// "Pattern: Nightscape Cloak" -> "nightscape cloak" (the recipe a pattern most likely teaches)
// (Wowhead list names can start with a quality digit, like "3Pattern: ...")
const teaches = (name) => String(name || "").replace(/^\d/, "").replace(/^(Pattern|Formula|Recipe|Plans|Schematic|Manual|Design|Book|Tome): /i, "").trim().toLowerCase();

const plain = (html) => (html || "").replace(/<br\s*\/?>/g, "\n").replace(/<[^>]+>/g, "").replace(/&nbsp;/g, " ");

/* ---------- source text ---------- */
const SRC = { 1: "Crafted", 2: "Drop", 4: "Quest", 5: "Vendor", 6: "Trainer", 7: "Discovery", 16: "Fishing", 21: "Pickpocket", 10: "Starter" };
// Wowhead lists a recipe's sources in `source` and the NPC/zone behind each one at the
// same position in `sourcemore`, so names are matched to their own source type
// (a boss that drops it isn't also listed as a vendor).
function sourcePairs(r) {
  if (r.pairs) return r.pairs;
  const src = r.source || [], more = r.sourcemore || [];
  const paired = src.length === more.length;
  return src.map((c, i) => ({ c, m: paired ? more[i] : null }));
}

// When Wowhead gives fewer NPC names than sources, read the recipe's own page:
// its "Sold by" and "Dropped by" tabs say which NPC is which.
function pageList(html, id) {
  const at = html.indexOf(`id: '${id}'`);
  if (at < 0) return [];
  const j = html.indexOf("[", html.indexOf("data:", at));
  let depth = 0, e = j;
  for (; e < html.length; e++) {
    if (html[e] === "[") depth++;
    else if (html[e] === "]" && --depth === 0) break;
  }
  try { return JSON.parse(html.slice(j, e + 1)); } catch { return []; }
}

// Raids whose trash shares one drop table: many droppers, but not a world drop
const RAID_ZONES = { 16597: "Hyjal Summit", 16871: "Barrow Deeps" };
function raidTrash(drop) {
  const zones = [...new Set(drop.flatMap((n) => n.location || []))];
  if (!zones.length || !zones.every((z) => RAID_ZONES[z])) return null;
  return `${zones.map((z) => RAID_ZONES[z]).sort().join(" and ")} trash`;
}

async function pagePairs(r) {
  let html = "";
  try { html = await get(`${BASE}/item=${r.id}`); } catch (e) { if (e instanceof Pushback) throw e; return null; }
  const pairs = [];
  for (const c of r.source || []) {
    if (c === 5) {
      const sold = pageList(html, "sold-by");
      if (sold.length) sold.forEach((n) => pairs.push({ c, m: { n: n.name, t: 1 } }));
      else pairs.push({ c, m: null });
    } else if (c === 2) {
      const drop = pageList(html, "dropped-by");
      const name = drop.length === 1 ? drop[0].name : raidTrash(drop);
      pairs.push({ c, m: name ? { n: name, t: 1 } : null }); // many droppers in many places = world drop
    } else {
      pairs.push({ c, m: null });
    }
  }
  return pairs;
}

function sourceText(codes, pairs) {
  const parts = [];
  const list = (arr, max = 2) => `${arr.slice(0, max).join(", ")}${arr.length > max ? ` +${arr.length - max} more` : ""}`;
  const namesFor = (c, types) => [...new Set(pairs.filter((p) => p.c === c && p.m?.n && types.includes(p.m.t)).map((p) => p.m.n))];
  for (const c of codes) {
    if (!SRC[c]) continue;
    if (c === 6) { parts.push("Trainer"); continue; }
    if (c === 2) { const nm = namesFor(2, [1, 2, 3]); parts.push(nm.length ? `Drop: ${list(nm)}` : "World drop"); continue; }
    if (c === 5) { const nm = namesFor(5, [1]); parts.push(nm.length ? `Vendor: ${list(nm)}` : "Vendor"); continue; }
    if (c === 4) { const nm = namesFor(4, [5]); parts.push(nm.length ? `Quest: ${list(nm, 1)}` : "Quest"); continue; }
    parts.push(SRC[c]);
  }
  return [...new Set(parts)].join(" · ");
}

/* ---------- subgroups ---------- */
const SLOT = { 1: "Head", 2: "Neck", 3: "Shoulders", 4: "Shirts", 5: "Chest", 20: "Chest", 6: "Waist", 7: "Legs", 8: "Feet", 9: "Wrists", 10: "Hands", 11: "Rings", 12: "Trinkets", 16: "Cloaks" };
const ENCH = { bracer: "Bracers", chest: "Chest", cloak: "Cloaks", boots: "Boots", gloves: "Gloves", shield: "Shields", weapon: "Weapons", "2h weapon": "2H Weapons", necklace: "Necklaces", "off-hand": "Shields" };
const MERGE = {
  alchemy: { "Stones & Oils": "Oils & Dyes", "Other Gear": "Other", Materials: "Other" },
  blacksmithing: { "Item Enhancements": "Stones & Enhancements", "Stones & Oils": "Stones & Enhancements" },
  enchanting: { Leather: "Materials" },
  engineering: { Waist: "Wearables", Feet: "Wearables", Cloaks: "Wearables", Neck: "Wearables", Shields: "Wearables", Weapons: "Guns", "Item Enhancements": "Scopes", "Stones & Oils": "Other" },
  leatherworking: { Bags: "Quivers & Pouches" },
};
const FOOD = [["stamina", "Stamina"], ["spirit", "Spirit"], ["strength", "Strength"], ["agility", "Agility"], ["intellect", "Intellect"],
  ["attack power", "Attack Power"], ["spell damage", "Spell Power"], ["spell power", "Spell Power"], ["damage and healing", "Spell Power"],
  ["healing", "Healing"], ["mana every", "Mana Regen"], ["mana per", "Mana Regen"], ["fishing", "Profession Skill"],
  ["herbalism", "Profession Skill"], ["skinning", "Profession Skill"], ["mining", "Profession Skill"], ["resist", "Resistance"],
  ["critical", "Crit & Hit"], ["hit", "Crit & Hit"], ["armor", "Other Buffs"], ["speed", "Other Buffs"]];

const isCamp = (id) => id >= 279940 && id <= 279999;

function foodGroup(text) {
  const t = (text || "").toLowerCase();
  if (t.includes("well fed")) {
    const buff = t.split("well fed")[1];
    let best = null;
    for (const [k, label] of FOOD) {
      const i = buff.indexOf(k);
      if (i >= 0 && (!best || i < best[0])) best = [i, label];
    }
    return best ? best[1] : "Other Buffs";
  }
  if (t.includes("restores") && t.includes("mana")) return "Drinks (Mana)";
  if (t.includes("restores") && t.includes("health")) return "Health Only";
  return "Special Effects";
}

function itemGroup(prof, it, info, foodText) {
  if (it.type === "spell") {
    const m = it.name.match(/^Enchant (.+?) - /);
    return m ? ENCH[m[1].toLowerCase()] || "Other" : "Other";
  }
  if (isCamp(it.id)) return "Campsite";
  if (prof === "cooking") return foodGroup(foodText);
  if (!info) return "Other";
  const [cl, sub, slot] = info;
  if (cl === 2) {
    if (prof === "enchanting") return "Wands & Staves";
    if (prof === "engineering" && slot === 15) return "Guns";
    if (slot === 25) return "Tools";
    return "Weapons";
  }
  if (cl === 4) {
    if (sub === 6) return "Shields";
    if (slot === 23 || slot === 28) return "Relics & Off-hands";
    if (prof === "engineering") { if (slot === 1) return "Goggles & Helmets"; if (slot === 12) return "Trinkets"; }
    return SLOT[slot] || "Other Gear";
  }
  if (cl === 1) return "Bags";
  if (cl === 11) return "Quivers & Pouches";
  if (cl === 6) return "Ammo";
  if (cl === 0) {
    return { 1: "Potions", 2: "Elixirs", 3: "Flasks", 5: "Food & Drink", [-3]: "Stones & Oils", 0: "Explosives", 14: "Gadgets" }[sub]
      ?? (sub === 6 ? (prof === "leatherworking" ? "Armor Kits & Enhancements" : "Item Enhancements") : "Other");
  }
  if (cl === 7) {
    if (it.name.startsWith("Transmute")) return "Transmutes";
    if (prof === "engineering") return sub === 2 ? "Explosives" : "Parts";
    if (prof === "enchanting" && sub === 12) return "Rods";
    if (sub === 5) return "Cloth";
    if (sub === 6) return "Leather";
    if (prof === "alchemy" && sub === 11) return "Oils & Dyes";
    return "Materials";
  }
  if (cl === 15) return { 2: "Pets", 3: "Fireworks" }[sub] || "Gadgets";
  return "Other";
}

/* ---------- build ---------- */
async function buildProfession(p, prev) {
  const spells = await listview(`/spells/${p.group}/${p.id}`, "listviewspells");
  spellRows.push(...spells);
  const recipes = await listview(`/items/recipes/${p.id}`, "listviewitems");
  const crafted = await listview(`/items?filter=86;${p.filter};0`, "listviewitems");
  const info = new Map(crafted.map((x) => [x.id, [x.classs, x.subclass, x.slot || 0, x.quality]]));

  // Incremental: which recipes in the list aren't in data/crafts.json yet?
  // Matched by item (or spell) and name, since different recipes can make the same item
  const keyOf = (s) => (s.creates ? "item:" + s.creates[0] : "spell:" + s.id) + "|" + (s.displayName || s.name).toLowerCase();
  const isNew = (s) => FULL || !prev.has(keyOf(s));
  const newNames = new Set(spells.filter((s) => (s.creates || p.id === "enchanting") && isNew(s)).map((s) => (s.displayName || s.name).toLowerCase()));
  // Only look at patterns that could teach a new recipe
  const toCheck = FULL ? recipes : recipes.filter((r) => newNames.has(teaches(r.name)));

  // Recipes whose NPC names can't be matched to their sources from the list alone
  const unclear = toCheck.filter((r) => (r.source || []).length !== (r.sourcemore || []).length && (r.source || []).some((c) => c === 2 || c === 5));
  const fixed = await pool(unclear, 1, pagePairs);
  unclear.forEach((r, i) => { if (fixed[i]) r.pairs = fixed[i]; });

  // Which recipe does each pattern teach, and does it need reputation?
  const tips = new Array(recipes.length);
  const checkTips = await pool(toCheck, 1, (r) => tooltip(r.id));
  toCheck.forEach((r, i) => { tips[recipes.indexOf(r)] = checkTips[i]; });
  const bySpell = new Map();
  recipes.forEach((r, i) => {
    const html = tips[i]?.tooltip || "";
    const sp = html.match(/spell=(\d+)/);
    if (!sp) return;
    const rep = plain(html).match(/Requires ([^\n]+?) - (Neutral|Friendly|Honored|Revered|Exalted)/);
    const list = bySpell.get(+sp[1]) || [];
    list.push({ r, rep: rep ? `${rep[1].trim()} - ${rep[2]}` : null });
    bySpell.set(+sp[1], list);
  });

  // A known recipe that never got a source: Wowhead may have learned it since. Uses the lists
  // already loaded, and opens the pattern's own page only when a drop or vendor has no name.
  async function findSource(s, name) {
    const patterns = recipes.filter((r) => teaches(r.name) === name.toLowerCase());
    const codes = new Set([...(s.source || []), ...patterns.flatMap((r) => r.source || [])]);
    if (![...codes].some((c) => SRC[c])) return "";
    for (const r of patterns) {
      const vague = (r.source || []).some((c) => c === 2 || c === 5) && !(r.sourcemore || []).some((m) => m.n);
      if (!vague || r.pairs || stats.sourcePages >= SOURCE_PAGES) continue;
      stats.sourcePages++;
      const found = await pagePairs(r);
      if (found) r.pairs = found;
    }
    return sourceText([...codes].sort((a, b) => (a === 6 ? -1 : b === 6 ? 1 : a - b)), patterns.flatMap(sourcePairs));
  }

  const items = [];
  const seen = new Set();
  for (const s of spells) {
    const name = s.displayName || s.name;
    if (s.learnedat === 9999 || s.name === p.name || SKIP.has(name)) continue;
    if (!s.creates && p.id !== "enchanting") continue;
    const linked = bySpell.get(s.id) || [];
    const codes = new Set(s.source || []);
    linked.forEach((l) => (l.r.source || []).forEach((c) => codes.add(c)));
    const it = { type: s.creates ? "item" : "spell", id: s.creates ? s.creates[0] : s.id, name, skill: s.learnedat || 0 };
    const key = it.type + it.id + it.name;
    if (seen.has(key)) continue;
    seen.add(key);
    const old = !FULL && prev.get(it.type + ":" + it.id + "|" + it.name.toLowerCase());
    if (old) {
      // Known recipe: keep what we already found, refresh skill and (for items) quality from the lists
      for (const f of ["source", "mf", "rep", "group", "bop"]) if (old[f] !== undefined) it[f] = old[f];
      if (!it.source) {
        const found = await findSource(s, name);
        if (found) { it.source = found; stats.foundSources.push(name); }
      }
      const q = it.type === "item" ? info.get(it.id)?.[3] : null;
      it.quality = Number.isInteger(q) ? Math.max(1, q) : (old.quality ?? 1);
      it.known = true;
      items.push(it);
      continue;
    }
    stats.looked++;
    const src = sourceText([...codes].sort((a, b) => (a === 6 ? -1 : b === 6 ? 1 : a - b)), linked.flatMap((l) => sourcePairs(l.r)));
    if (src) it.source = src;
    const rep = linked.map((l) => l.rep).find(Boolean);
    if (rep) it.rep = rep;
    // Quality: crafted item's rarity; enchants use their formula's rarity. Never grey.
    const q = it.type === "item" ? info.get(it.id)?.[3] : Math.max(-1, ...linked.map((l) => l.r.quality ?? -1));
    it.quality = Math.max(1, Number.isInteger(q) ? q : 1);
    items.push(it);
  }

  // Bind on Pickup: read from the crafted item's own tooltip (not the recipe's),
  // so BoE items with a BoP recipe stay visible on the site
  // (one tooltip per new crafted item; it's also used for cooking groups)
  const fresh = items.filter((it) => !it.known);
  const itemTips = await pool(fresh, 1, (it) => (it.type === "item" ? tooltip(it.id) : null));
  const food = new Map();
  fresh.forEach((it, i) => {
    const tt = itemTips[i]?.tooltip || "";
    if (/Binds when picked up|Soulbound/.test(tt)) it.bop = true;
    if (p.id === "cooking") food.set(it.id, plain(tt));
  });
  for (const it of fresh) {
    const g = itemGroup(p.id, it, info.get(it.id), food.get(it.id));
    it.group = MERGE[p.id]?.[g] || g;
  }
  for (const it of items) delete it.known;

  items.sort((a, b) => a.skill - b.skill || a.name.localeCompare(b.name));
  return { id: p.id, name: p.name, icon: p.icon, items, spellCount: spells.length, newNames: fresh.map((it) => it.name.toLowerCase()) };
}

function format(profs) {
  const lines = ["{", '  "professions": ['];
  profs.forEach((p, pi) => {
    lines.push("    {", `      "id": ${JSON.stringify(p.id)},`, `      "name": ${JSON.stringify(p.name)},`, `      "icon": ${JSON.stringify(p.icon)},`, '      "items": [');
    p.items.forEach((it, i) => lines.push("        " + JSON.stringify(it) + (i < p.items.length - 1 ? "," : "")));
    lines.push("      ]", "    }" + (pi < profs.length - 1 ? "," : ""));
  });
  lines.push("  ]", "}", "");
  return lines.join("\n");
}

async function main() {
  const before = JSON.parse(fs.readFileSync(OUT, "utf8"));
  const beforeCount = Object.fromEntries(before.professions.map((p) => [p.id, p.items.length]));
  // What data/crafts.json already knows, per profession: "type:id|name" -> item
  const prevBy = Object.fromEntries(before.professions.map((p) => [p.id, new Map(p.items.map((it) => [(it.type || "item") + ":" + it.id + "|" + it.name.toLowerCase(), it]))]));
  console.log(FULL ? "Full refresh: looking up every recipe." : "Incremental refresh: only new recipes get looked up.");
  const profs = [];
  const allNew = new Set();
  for (const p of PROFS) {
    const built = await buildProfession(p, prevBy[p.id] || new Map());
    built.newNames.forEach((n) => allNew.add(n));
    console.log(`  ${p.name}: ${built.newNames.length} new${built.newNames.length ? " (" + built.newNames.slice(0, 5).join(", ") + (built.newNames.length > 5 ? ", ..." : "") + ")" : ""}`);
    const prev = beforeCount[p.id] || 0;
    console.log(`${p.name}: ${built.items.length} recipes (was ${prev}), ${built.items.filter((i) => i.rep).length} need rep, ${built.items.filter((i) => !i.source).length} unknown source`);
    // Safety: a blocked or broken page shows up as an empty or much smaller list
    if (!built.spellCount || built.items.length < prev * 0.8) {
      console.error(`Stopping: ${p.name} returned ${built.items.length} recipes, expected about ${prev}. Leaving ${OUT} unchanged.`);
      process.exit(1);
    }
    delete built.spellCount;
    delete built.newNames;
    profs.push(built);
  }
  const known = new Set(profs.flatMap((p) => p.items.map((it) => (it.type === "item" ? "i" : "s") + it.id)));
  // Merchant's Favor vendors: skipped when nothing is new (known recipes keep their cost)
  const favor = FULL ? await merchantFavor(known) : allNew.size ? await merchantFavor(known, allNew) : new Map();
  console.log(`Merchant's Favor vendors: ${favor.size} recipes`);
  for (const p of profs) {
    for (const it of p.items) {
      const f = favor.get((it.type === "item" ? "i" : "s") + it.id);
      if (!f) continue;
      const rest = (it.source || "").split(" · ").filter((x) => x && !x.startsWith("Vendor"));
      it.source = [...rest, `Vendor: ${f.vendor}`].join(" · ");
      if (f.mf) it.mf = f.mf;
    }
  }
  // data/mats.json: reagents per recipe (crafted item "i<id>" or enchant "s<id>"), how many a craft makes, and reagent names
  for (const r of spellRows) {
    if (!r.reagents) continue;
    const ki = r.creates ? "i" + r.creates[0] : null, ks = "s" + r.id;
    const key = ki && known.has(ki) ? ki : known.has(ks) ? ks : null;
    if (!key || MATS.mats[key]) continue;
    MATS.mats[key] = r.reagents.map(([id, n]) => [id, n]);
    if (r.creates && r.creates[1] > 1) MATS.yield[key] = r.creates[1];
  }
  const used = new Set(Object.values(MATS.mats).flat().map(([id]) => String(id)));
  const items = Object.fromEntries(Object.entries(MATS.items).filter(([k]) => used.has(k)).sort((a, b) => a[0] - b[0]));
  // 4th value: 1 if vendors are the only source (thread, dyes, vials, flux...), so the Planner lists it
  // under Vendor; 0 for anything that also drops, is gathered or crafted (Auction House).
  // Known mats keep their value; new mats are checked against Wowhead's item category lists.
  let prevItems = {};
  try { prevItems = JSON.parse(fs.readFileSync("data/mats.json", "utf8")).items || {}; } catch { /* first run */ }
  const fresh = Object.keys(items).filter((k) => !(prevItems[k] && prevItems[k].length > 3));
  const sources = {};
  if (fresh.length) {
    for (const cat of ["trade-goods", "reagents", "consumables", "gems", "quest", "miscellaneous", "containers", "projectiles", "armor", "weapons", "recipes", "keys"]) {
      for (const r of await listview(`/items/${cat}`, "listviewitems")) if (fresh.includes(String(r.id))) sources[r.id] = r.source || [];
    }
  }
  const VENDOR_ONLY = new Set([4, 5, 16]); // vendor, quest, and a vendor-related code Wowhead pairs with vials
  for (const [k, v] of Object.entries(items)) {
    if (prevItems[k] && prevItems[k].length > 3) { v[3] = prevItems[k][3]; continue; }
    const src = sources[k] || [];
    v[3] = src.includes(5) && src.every((c) => VENDOR_ONLY.has(c)) ? 1 : 0;
  }
  const block = (o, f) => Object.entries(o).map(([k, v]) => `  "${k}": ${f(v)}`).join(",\n");
  if (Object.keys(MATS.mats).length > known.size * 0.8) {
    // icons of what each recipe makes, so the site doesn't have to ask Wowhead for them one by one
    const icons = Object.fromEntries([...known].sort().map((k) => [k, k[0] === "i" ? MATS.items[k.slice(1)]?.[2] : MATS.spellIcons[k.slice(1)]]).filter(([, v]) => v));
    fs.writeFileSync("data/mats.json", `{"items": {\n${block(items, (v) => JSON.stringify(v))}\n},\n"mats": {\n${block(Object.fromEntries(Object.entries(MATS.mats).sort()), (v) => JSON.stringify(v))}\n},\n"yield": {\n${block(Object.fromEntries(Object.entries(MATS.yield).sort()), String)}\n},\n"icons": {\n${block(icons, (v) => JSON.stringify(v))}\n}}\n`);
    console.log(`Mats: ${Object.keys(MATS.mats).length} recipes, ${Object.keys(items).length} reagents, ${Object.keys(icons).length} icons`);
  } else {
    console.warn(`Mats: only ${Object.keys(MATS.mats).length} recipes had reagents, leaving data/mats.json unchanged`);
  }

  const text = format(profs);
  const changed = text !== fs.readFileSync(OUT, "utf8");
  fs.writeFileSync(OUT, text);
  fs.writeFileSync("data/refresh.json", JSON.stringify({
    checked: new Date().toISOString(),
    mode: FULL ? "full" : "incremental",
    requests: stats.requests,
    newRecipes: [...allNew],
    foundSources: stats.foundSources,
    changed,
    recipes: Object.fromEntries(profs.map((p) => [p.name, p.items.length])),
  }, null, 2) + "\n");
  console.log(`Wrote ${OUT}: ${profs.reduce((n, p) => n + p.items.length, 0)} recipes (${changed ? "changed" : "no changes"}), ${allNew.size} new, ${stats.foundSources.length} sources found, ${stats.requests} requests to Wowhead.`);
}

main().catch((e) => { console.error(e); process.exit(1); });
