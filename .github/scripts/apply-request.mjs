// Applies a "crafter-request" issue to data/crafts.json.
// Writes result.md (the reply comment) and sets step outputs `changed` and `ok`.
import fs from "node:fs";

const DATA = "data/crafts.json";
const body = process.env.ISSUE_BODY || "";
const lines = [];
let changed = false;
let ok = false;

function field(label) {
  // Issue forms render as "### Label\n\nvalue"
  const parts = body.split(/^###\s+/m);
  for (const part of parts) {
    const nl = part.indexOf("\n");
    if (nl === -1) continue;
    if (part.slice(0, nl).trim().toLowerCase() === label.toLowerCase()) {
      const v = part.slice(nl + 1).trim();
      return v === "_No response_" || v === "None" ? "" : v;
    }
  }
  return "";
}

function finish() {
  fs.writeFileSync("result.md", lines.join("\n") + "\n");
  const out = process.env.GITHUB_OUTPUT;
  if (out) fs.appendFileSync(out, `changed=${changed}\nok=${ok}\n`);
}

function fail(msg) {
  lines.push(`⚠️ ${msg}`, "", "Please open a new request with the fix. Thanks!");
  finish();
  process.exit(0);
}

const action = field("Add or remove") || "Add me";
const character = field("Character name").replace(/\s+/g, " ").trim();
const itemRaw = field("Item");
const itemName = field("Item name").trim();
const profession = field("Profession").trim();

// Character names: letters only (accents OK), 2-24 chars
if (!/^[\p{L}]{2,24}$/u.test(character)) {
  fail(`"${character}" doesn't look like a character name. Use letters only, 2 to 24 characters.`);
}
const prettyName = character.charAt(0).toLocaleUpperCase() + character.slice(1).toLocaleLowerCase();

// Item: wowhead link (item=123 or spell=123) or a bare ID
let type = "item";
let id = null;
const m = itemRaw.match(/(item|spell)[=/](\d+)/i);
if (m) { type = m[1].toLowerCase(); id = Number(m[2]); }
else if (/^\d+$/.test(itemRaw.trim())) id = Number(itemRaw.trim());
if (!id) fail(`Couldn't find an item ID in "${itemRaw}". Paste a Wowhead link like https://www.wowhead.com/forever/item=13510`);

const data = JSON.parse(fs.readFileSync(DATA, "utf8"));

let found = null, foundProf = null;
for (const p of data.professions) {
  for (const it of p.items) {
    if (it.id === id && (it.type || "item") === type) { found = it; foundProf = p; }
  }
}

const same = (a, b) => a.toLocaleLowerCase() === b.toLocaleLowerCase();

if (action === "Remove me") {
  if (!found) fail(`Item ${type}=${id} isn't on the site.`);
  const before = found.crafters.length;
  found.crafters = found.crafters.filter((c) => !same(c, prettyName));
  if (found.crafters.length === before) {
    lines.push(`${prettyName} wasn't listed on **${found.name}**, so nothing changed.`);
  } else {
    changed = true;
    lines.push(`✅ Removed **${prettyName}** from **${found.name}** (${foundProf.name}).`);
  }
  ok = true;
} else {
  if (!found) {
    const prof = data.professions.find((p) => same(p.name, profession));
    if (!prof) fail(`This item isn't on the site yet, so please pick a **Profession** for it.`);
    if (!itemName) fail(`This item isn't on the site yet, so please fill in the **Item name**.`);
    found = { type, id, name: itemName.slice(0, 80), crafters: [] };
    prof.items.push(found);
    foundProf = prof;
    lines.push(`🆕 Added **${found.name}** to ${prof.name}.`);
    changed = true;
  }
  if (found.crafters.some((c) => same(c, prettyName))) {
    lines.push(`${prettyName} is already listed on **${found.name}**.`);
  } else {
    found.crafters.push(prettyName);
    found.crafters.sort((a, b) => a.localeCompare(b));
    changed = true;
    lines.push(`✅ Added **${prettyName}** as a crafter of **${found.name}** (${foundProf.name}).`);
  }
  ok = true;
}

if (changed) {
  fs.writeFileSync(DATA, JSON.stringify(data, null, 2) + "\n");
  lines.push("", "The site will show the change after GitHub Pages rebuilds (usually about a minute).");
}
finish();
