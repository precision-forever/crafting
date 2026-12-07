/**
 * Precision Crafting: sync crafters from Blizzard's WoW Forever API.
 *
 * What it does:
 *   1. Reads the Precision guild roster from Blizzard.
 *   2. For every level 60 member, reads their professions and known recipes.
 *   3. Matches each known recipe to the site's item list (data/crafts.json) by profession + name.
 *   4. Updates the "Crafters" tab:
 *      - For each profession Blizzard lists for a character, their names on the site are set to
 *        exactly what Blizzard returns (new recipes added, unlearned ones removed).
 *      - Professions Blizzard doesn't list for them, characters Blizzard can't find, and anyone
 *        not in the guild are left alone, so names added by hand stay.
 *   5. Writes a per-character report to the "Blizzard Sync" tab.
 *
 * Setup (Project Settings > Script Properties):
 *   BLIZZARD_CLIENT_ID, BLIZZARD_CLIENT_SECRET
 *
 * Run: syncFromBlizzard (from the editor, or the Precision menu if this project is bound to the sheet).
 * Try first: syncFromBlizzardDryRun, which writes only the report and changes no names.
 */

const BZ_REGION = 'us';
const BZ_NAMESPACE = 'profile-forever-' + BZ_REGION;
const BZ_LOCALE = 'en_US';
const BZ_GUILD_SLUG = 'precision';
const BZ_MIN_LEVEL = 60;          // only max-level characters are synced
const BZ_BATCH = 20;              // requests sent at once (Blizzard allows 100/second)

const BZ_SPREADSHEET_ID = '1oEZPzEYAfN8AQWGolJVUfvi812NYzcZFYjJV9Y6WBlk'; // Precision Crafting - Crafters
const BZ_CRAFTERS_TAB = 'Crafters';
const BZ_REPORT_TAB = 'Blizzard Sync';
const BZ_RECIPES_TAB = 'Blizzard Recipes';   // cache: Blizzard recipe ID -> crafted item
const BZ_STATIC_NAMESPACE = 'static-forever-' + BZ_REGION;
const BZ_CHECK_TAB = 'Blizzard Check';       // every crafts.json item as Blizzard sees it (quality, BoP), re-checked after patches
const BZ_TIME_BUDGET_MS = 4.5 * 60 * 1000;    // Apps Script stops at 6 minutes: the check picks up next run if it runs out
const BZ_ITEMS_TAB = 'Blizzard Items';       // quality, group and BoP for items not in crafts.json (sent to the site by Code.gs)
// Profession abilities Blizzard lists as recipes that aren't crafts (left out of the report)
const BZ_IGNORE_RECIPES = ['disenchant'];
const BZ_CRAFTS_URL ='https://raw.githubusercontent.com/precision-forever/crafting/main/data/crafts.json';

// ---------- entry points ----------

function onOpen() {
  try {
    SpreadsheetApp.getUi()
      .createMenu('Precision')
      .addItem('Sync crafters from Blizzard', 'syncFromBlizzard')
      .addItem('Dry run (report only)', 'syncFromBlizzardDryRun')
      .addToUi();
  } catch (e) { /* not bound to a sheet */ }
}

function syncFromBlizzard() { return bzSync_(false); }
function syncFromBlizzardDryRun() { return bzSync_(true); }

// ---------- main ----------

function bzSync_(dryRun) {
  const started = new Date();

  // 1. Site item list: "profession|name" -> [{type, id, name, profession}]
  const catalog = bzLoadCatalog_();

  // 2. Guild roster
  const roster = bzGet_('/data/wow/guild/' + encodeURIComponent(BZ_GUILD_SLUG) + '/roster');
  if (roster.code !== 200) throw new Error('Roster request failed (' + roster.code + '): ' + roster.text);
  const members = (roster.data.members || [])
    .map(function (m) { return m.character; })
    .filter(function (c) { return c && c.slug && c.level >= BZ_MIN_LEVEL; });

  // 3. Professions for each member, in batches
  const results = [];
  for (let i = 0; i < members.length; i += BZ_BATCH) {
    const chunk = members.slice(i, i + BZ_BATCH);
    const responses = bzGetAll_(chunk.map(function (c) {
      return '/profile/wow/character/' + encodeURIComponent(c.slug) + '/professions';
    }));
    chunk.forEach(function (c, j) { results.push({ character: c, res: responses[j] }); });
  }

  // 4. Work out what each character should have, per site profession
  //    want: "name lower" -> { character, professions: { Alchemy: Map(key -> row) } }
  const want = new Map();
  const report = [];
  const pending = []; // recipes whose name isn't on the site: looked up by recipe ID below
  results.forEach(function (r) {
    const c = r.character;
    const fullName = bzCleanName_(c.name + ' ' + (c.surname || ''));
    const line = { name: fullName || c.slug, level: c.level, status: '', professions: '', matched: 0, unmatched: [], added: [] };
    report.push(line);

    if (r.res.code !== 200) {
      line.status = r.res.code === 404 ? 'Not found (log out once to update)' : 'Error ' + r.res.code;
      return;
    }
    if (!fullName) { line.status = 'Name not usable'; return; }

    const entry = { character: fullName, professions: {} };
    const profNames = [];
    []
      .concat(r.res.data.primaries || [])
      .concat(r.res.data.secondaries || [])
      .forEach(function (p) {
        const prof = p.profession && p.profession.name;
        const tiers = p.tiers || [];
        const skill = tiers.length ? tiers[0].skill_points : p.skill_points;
        profNames.push(prof + ' ' + (skill != null ? skill : '?'));
        if (!catalog.professions.has(prof)) return; // Fishing, First Aid, gathering, etc.

        const rows = new Map();
        tiers.forEach(function (t) {
          (t.known_recipes || []).forEach(function (rec) {
            if (BZ_IGNORE_RECIPES.indexOf(String(rec.name).toLowerCase()) >= 0) return;
            const hits = catalog.byName.get(prof + '|' + String(rec.name).toLowerCase());
            if (!hits) { pending.push({ prof: prof, recipe: rec, rows: rows, line: line }); return; }
            hits.forEach(function (it) { rows.set(it.type + ':' + it.id, it); });
          });
        });
        entry.professions[prof] = rows;
      });

    line.professions = profNames.join(', ');
    line.status = 'OK';
    line.entry = entry;
    want.set(fullName.toLowerCase(), entry);
  });

  // 4b. Recipes not found by name: ask Blizzard which item they craft
  const newItems = new Map(); // "type:id" -> item, items that weren't on the site before
  if (pending.length) {
    const recipeInfo = bzResolveRecipes_(pending.map(function (p) { return p.recipe.id; }));
    pending.forEach(function (p) {
      const info = recipeInfo.get(Number(p.recipe.id));
      if (!info || !info.itemId) { p.line.unmatched.push(p.prof + ': ' + p.recipe.name); return; }
      const key = 'item:' + info.itemId;
      let it = catalog.byKey.get(p.prof + '|' + key);
      if (!it) {
        it = newItems.get(key) || { type: 'item', id: info.itemId, name: info.itemName || p.recipe.name, profession: p.prof };
        newItems.set(key, it);
        p.line.added.push(it.name);
      }
      p.rows.set(key, it);
    });
  }
  report.forEach(function (l) {
    if (!l.entry) return;
    Object.keys(l.entry.professions).forEach(function (prof) { l.matched += l.entry.professions[prof].size; });
  });

  // 5. Apply to the Crafters tab
  let added = 0, removed = 0;
  if (!dryRun) {
    const lock = LockService.getDocumentLock() || LockService.getScriptLock();
    lock.waitLock(30000);
    try {
      const sh = bzTab_(BZ_CRAFTERS_TAB, ['Added', 'Type', 'Item ID', 'Item Name', 'Profession', 'Character']);
      const values = sh.getDataRange().getValues(); // re-read right before writing
      const header = values[0];
      const kept = [];
      const have = new Set(); // "char|type:id" already present and still wanted

      for (let i = 1; i < values.length; i++) {
        const row = values[i];
        const charKey = String(row[5]).toLowerCase();
        const prof = String(row[4]);
        const entry = want.get(charKey);
        if (entry && entry.professions[prof]) {
          const key = (String(row[1]) === 'spell' ? 'spell' : 'item') + ':' + Number(row[2]);
          if (!entry.professions[prof].has(key)) { removed++; continue; } // no longer known
          have.add(charKey + '|' + key);
        }
        kept.push(row);
      }

      const now = new Date();
      want.forEach(function (entry, charKey) {
        Object.keys(entry.professions).forEach(function (prof) {
          entry.professions[prof].forEach(function (it, key) {
            if (have.has(charKey + '|' + key)) return;
            kept.push([now, it.type, it.id, it.name, it.profession, entry.character]);
            have.add(charKey + '|' + key);
            added++;
          });
        });
      });

      const out = [header].concat(kept);
      sh.getRange(1, 1, Math.max(values.length, 1), header.length).clearContent();
      sh.getRange(1, 1, out.length, header.length).setValues(out);
    } finally {
      lock.releaseLock();
    }
  }

  // 5b. Item details (quality, group, BoP) for items on the site that aren't in crafts.json
  let detailed = 0;
  if (!dryRun) {
    const extra = new Map(); // "item:id" -> { id, profession }
    const rows = SpreadsheetApp.openById(BZ_SPREADSHEET_ID).getSheetByName(BZ_CRAFTERS_TAB).getDataRange().getValues();
    for (let i = 1; i < rows.length; i++) {
      const r = rows[i];
      if (String(r[1]) === 'spell' || !r[2]) continue;
      const key = 'item:' + Number(r[2]);
      if (!catalog.craftsKeys.has(key) && !extra.has(key)) extra.set(key, { id: Number(r[2]), profession: String(r[4]) });
    }
    detailed = bzItemDetails_(Array.from(extra.values()));
  }

  // 5c. Check crafts.json items against Blizzard; where quality or BoP differ, the site uses Blizzard's
  let check = null;
  if (!dryRun) check = bzCheckCrafts_(catalog.craftsItems, started);

  // 6. Record the sync time for the site's footer (Settings tab, A3:B3)
  if (!dryRun) {
    const settings = bzTab_('Settings', []);
    settings.getRange('A3:B3').setValues([['Last Blizzard sync', new Date()]]);
    settings.getRange('A3').setFontWeight('bold');
  }

  // 7. Report
  bzWriteReport_(report, {
    started: started, dryRun: dryRun, members: (roster.data.members || []).length,
    checked: members.length, added: added, removed: removed, newItems: newItems.size, detailed: detailed, check: check,
  });
  const summary = (dryRun ? '[Dry run] ' : '') + 'Checked ' + members.length + ' characters. Added ' +
    added + ', removed ' + removed + ', new items ' + newItems.size + '. See the "' + BZ_REPORT_TAB + '" tab.';
  Logger.log(summary);
  return summary;
}

// ---------- site catalog ----------

function bzLoadCatalog_() {
  const res = UrlFetchApp.fetch(BZ_CRAFTS_URL + '?t=' + Date.now(), { muteHttpExceptions: true });
  if (res.getResponseCode() !== 200) throw new Error('Could not load crafts.json (' + res.getResponseCode() + ')');
  const data = JSON.parse(res.getContentText());

  const byName = new Map();
  const byKey = new Map(); // "profession|type:id" -> item
  const craftsKeys = new Set(); // "type:id" from crafts.json only
  const craftsItems = [];       // crafted items in crafts.json, with Wowhead's quality and BoP
  const professions = new Set();
  const add = function (prof, it) {
    if (!byKey.has(prof + '|' + it.type + ':' + it.id)) byKey.set(prof + '|' + it.type + ':' + it.id, it);
    const k = prof + '|' + String(it.name).toLowerCase();
    if (!byName.has(k)) byName.set(k, []);
    const list = byName.get(k);
    if (!list.some(function (x) { return x.type === it.type && x.id === it.id; })) list.push(it);
  };

  (data.professions || []).forEach(function (p) {
    professions.add(p.name);
    (p.items || []).forEach(function (it) {
      add(p.name, { type: it.type === 'spell' ? 'spell' : 'item', id: Number(it.id), name: it.name, profession: p.name });
      craftsKeys.add((it.type === 'spell' ? 'spell' : 'item') + ':' + Number(it.id));
      if (it.type !== 'spell') craftsItems.push({ id: Number(it.id), name: it.name, profession: p.name, quality: it.quality == null ? 1 : it.quality, bop: !!it.bop, group: it.group || 'Other' });
    });
  });

  // Items people added on the site that aren't in crafts.json
  const sh = SpreadsheetApp.openById(BZ_SPREADSHEET_ID).getSheetByName(BZ_CRAFTERS_TAB);
  if (sh) {
    const values = sh.getDataRange().getValues();
    for (let i = 1; i < values.length; i++) {
      const r = values[i];
      if (!r[2] || !r[3] || !professions.has(String(r[4]))) continue;
      add(String(r[4]), { type: String(r[1]) === 'spell' ? 'spell' : 'item', id: Number(r[2]), name: String(r[3]), profession: String(r[4]) });
    }
  }
  return { byName: byName, byKey: byKey, professions: professions, craftsKeys: craftsKeys, craftsItems: craftsItems };
}

// Fills the "Blizzard Items" tab for items not yet in it. Returns how many were added.
function bzItemDetails_(items) {
  const sh = bzTab_(BZ_ITEMS_TAB, ['Item ID', 'Item Name', 'Profession', 'Quality', 'Group', 'BoP', 'Looked up']);
  const have = new Set(sh.getDataRange().getValues().slice(1).map(function (r) { return Number(r[0]) + '|' + r[2]; }));
  const missing = items.filter(function (it) { return !have.has(it.id + '|' + it.profession); });
  const now = new Date();
  const newRows = [];
  for (let i = 0; i < missing.length; i += BZ_BATCH) {
    const chunk = missing.slice(i, i + BZ_BATCH);
    const res = bzGetAll_(chunk.map(function (it) { return '/data/wow/item/' + it.id; }), BZ_STATIC_NAMESPACE);
    chunk.forEach(function (it, j) {
      const d = res[j].code === 200 ? res[j].data : null;
      if (!d) return; // tried again next run
      newRows.push([it.id, d.name || '', it.profession, bzQuality_(d), bzGroup_(it.profession, d), bzIsBop_(d), now]);
    });
  }
  if (newRows.length) sh.getRange(sh.getLastRow() + 1, 1, newRows.length, 7).setValues(newRows);
  return newRows.length;
}

// Blizzard's static data version, like "static-1.60.1_70399-forever-us". It changes with game patches.
function bzStaticVersion_() {
  const r = bzGet_('/data/wow/profession/index', BZ_STATIC_NAMESPACE);
  const href = r.data && r.data._links && r.data._links.self && r.data._links.self.href || '';
  const m = href.match(/namespace=([^&]+)/);
  return m ? decodeURIComponent(m[1]) : '';
}

// Checks crafts.json items against Blizzard and records where quality or Bind on Pickup differ.
// Each item is looked up once per Blizzard data version, so after the first run only patches cost anything.
function bzCheckCrafts_(craftsItems, started) {
  const version = bzStaticVersion_();
  const sh = bzTab_(BZ_CHECK_TAB, ['Item ID', 'Item Name', 'Found', 'Quality', 'BoP', 'Data version', 'Looked up']);
  const cache = new Map();
  sh.getDataRange().getValues().slice(1).forEach(function (r) {
    if (r[0]) cache.set(Number(r[0]), { found: r[2] === true || String(r[2]).toUpperCase() === 'TRUE', quality: Number(r[3]), bop: r[4] === true || String(r[4]).toUpperCase() === 'TRUE', version: String(r[5]), name: String(r[1]), when: r[6] });
  });

  const ids = [];
  const seen = new Set();
  craftsItems.forEach(function (it) { if (!seen.has(it.id)) { seen.add(it.id); ids.push(it.id); } });
  const todo = ids.filter(function (id) { const c = cache.get(id); return !c || c.version !== version; });

  let thisRun = 0;
  const now = new Date();
  const CHECK_BATCH = 10; // smaller batches with a pause: Blizzard rate-limits bursts
  for (let i = 0; i < todo.length; i += CHECK_BATCH) {
    if (Date.now() - started.getTime() > BZ_TIME_BUDGET_MS) break;
    if (i) Utilities.sleep(150);
    const chunk = todo.slice(i, i + CHECK_BATCH);
    const res = bzGetAll_(chunk.map(function (id) { return '/data/wow/item/' + id; }), BZ_STATIC_NAMESPACE);
    chunk.forEach(function (id, j) {
      const r = res[j];
      if (r.code === 200 && r.data) {
        cache.set(id, { found: true, quality: Math.max(1, bzQuality_(r.data)), bop: bzIsBop_(r.data), version: version, name: r.data.name || '', when: now });
      } else if (r.code === 404) {
        cache.set(id, { found: false, quality: '', bop: '', version: version, name: '', when: now });
      } else return; // error: try again next run
      thisRun++;
    });
  }

  // Save the cache
  const rows = [];
  cache.forEach(function (c, id) { rows.push([id, c.name, c.found, c.quality, c.bop, c.version, c.when]); });
  sh.clearContents();
  sh.getRange(1, 1, 1, 7).setValues([['Item ID', 'Item Name', 'Found', 'Quality', 'BoP', 'Data version', 'Looked up']]);
  if (rows.length) sh.getRange(2, 1, rows.length, 7).setValues(rows);

  // Where Blizzard disagrees with Wowhead, put Blizzard's values in the Blizzard Items tab (Code.gs sends them to the site).
  const overrides = [];
  const differ = [];
  craftsItems.forEach(function (it) {
    const c = cache.get(it.id);
    if (!c || !c.found || c.version !== version) return;
    const wq = Math.max(1, it.quality);
    if (c.quality !== wq || c.bop !== it.bop) {
      overrides.push([it.id, it.name, it.profession, c.quality, it.group, c.bop, now]);
      const what = [];
      if (c.quality !== wq) what.push('quality ' + wq + ' -> ' + c.quality);
      if (c.bop !== it.bop) what.push(c.bop ? 'BoP' : 'not BoP');
      differ.push(it.name + ' (' + what.join(', ') + ')');
    }
  });
  const items = bzTab_(BZ_ITEMS_TAB, ['Item ID', 'Item Name', 'Profession', 'Quality', 'Group', 'BoP', 'Looked up']);
  const craftsIds = new Set(ids);
  const keep = items.getDataRange().getValues().slice(1).filter(function (r) { return r[0] && !craftsIds.has(Number(r[0])); }); // items not in crafts.json
  const all = keep.concat(overrides);
  items.clearContents();
  items.getRange(1, 1, 1, 7).setValues([['Item ID', 'Item Name', 'Profession', 'Quality', 'Group', 'BoP', 'Looked up']]);
  if (all.length) items.getRange(2, 1, all.length, 7).setValues(all);

  const checked = ids.filter(function (id) { const c = cache.get(id); return c && c.version === version; }).length;
  return { total: ids.length, checked: checked, thisRun: thisRun, remaining: ids.length - checked, differ: differ, version: version };
}

function bzQuality_(d) {
  const t = d.quality && d.quality.type;
  const q = { POOR: 0, COMMON: 1, UNCOMMON: 2, RARE: 3, EPIC: 4, LEGENDARY: 5, ARTIFACT: 6, HEIRLOOM: 7 }[t];
  return q == null ? 1 : q;
}

function bzIsBop_(d) {
  return !!(d.preview_item && d.preview_item.binding && d.preview_item.binding.type === 'ON_ACQUIRE');
}

// Same grouping rules as scripts/refresh-recipes.mjs, using Blizzard's item data.
const BZ_INV = { HEAD: 1, NECK: 2, SHOULDER: 3, BODY: 4, CHEST: 5, WAIST: 6, LEGS: 7, FEET: 8, WRIST: 9, HAND: 10, FINGER: 11,
  TRINKET: 12, WEAPON: 13, SHIELD: 14, RANGED: 15, CLOAK: 16, TWOHWEAPON: 17, BAG: 18, TABARD: 19, ROBE: 20,
  WEAPONMAINHAND: 21, WEAPONOFFHAND: 22, HOLDABLE: 23, AMMO: 24, THROWN: 25, RANGEDRIGHT: 26, QUIVER: 27, RELIC: 28 };
const BZ_SLOT = { 1: 'Head', 2: 'Neck', 3: 'Shoulders', 4: 'Shirts', 5: 'Chest', 20: 'Chest', 6: 'Waist', 7: 'Legs', 8: 'Feet', 9: 'Wrists', 10: 'Hands', 11: 'Rings', 12: 'Trinkets', 16: 'Cloaks' };
const BZ_MERGE = {
  alchemy: { 'Stones & Oils': 'Oils & Dyes', 'Other Gear': 'Other', Materials: 'Other' },
  blacksmithing: { 'Item Enhancements': 'Stones & Enhancements', 'Stones & Oils': 'Stones & Enhancements', Shields: 'Weapons' },
  enchanting: { Leather: 'Materials' },
  engineering: { Waist: 'Wearables', Feet: 'Wearables', Cloaks: 'Wearables', Neck: 'Wearables', Shields: 'Wearables', Weapons: 'Guns', 'Item Enhancements': 'Scopes', 'Stones & Oils': 'Other' },
  leatherworking: { Bags: 'Quivers & Pouches' },
};
const BZ_FOOD = [['stamina', 'Stamina'], ['spirit', 'Spirit'], ['strength', 'Strength'], ['agility', 'Agility'], ['intellect', 'Intellect'],
  ['attack power', 'Attack Power'], ['spell damage', 'Spell Power'], ['spell power', 'Spell Power'], ['damage and healing', 'Spell Power'],
  ['healing', 'Healing'], ['mana every', 'Mana Regen'], ['mana per', 'Mana Regen'], ['fishing', 'Profession Skill'],
  ['herbalism', 'Profession Skill'], ['skinning', 'Profession Skill'], ['mining', 'Profession Skill'], ['resist', 'Resistance'],
  ['critical', 'Crit & Hit'], ['hit', 'Crit & Hit'], ['armor', 'Other Buffs'], ['speed', 'Other Buffs']];

function bzFoodGroup_(text) {
  const t = String(text || '').toLowerCase();
  if (t.indexOf('well fed') >= 0) {
    const buff = t.split('well fed')[1];
    let best = null;
    BZ_FOOD.forEach(function (f) { const i = buff.indexOf(f[0]); if (i >= 0 && (!best || i < best[0])) best = [i, f[1]]; });
    return best ? best[1] : 'Other Buffs';
  }
  if (t.indexOf('restores') >= 0 && t.indexOf('mana') >= 0) return 'Drinks (Mana)';
  if (t.indexOf('restores') >= 0 && t.indexOf('health') >= 0) return 'Health Only';
  return 'Special Effects';
}

function bzGroup_(profession, d) {
  const prof = String(profession).toLowerCase();
  const g = bzRawGroup_(prof, d);
  return (BZ_MERGE[prof] && BZ_MERGE[prof][g]) || g;
}

function bzRawGroup_(prof, d) {
  if (d.id >= 279940 && d.id <= 279999) return 'Campsite';
  const pi = d.preview_item || {};
  if (prof === 'cooking') {
    const text = (pi.spells || []).map(function (s) { return s.description || ''; }).join(' ');
    return bzFoodGroup_(text);
  }
  const cl = d.item_class ? d.item_class.id : -1;
  const sub = d.item_subclass ? d.item_subclass.id : -1;
  const slot = d.inventory_type ? BZ_INV[d.inventory_type.type] || 0 : 0;
  const name = String(d.name || '');
  // Name rules where Wowhead's grouping differs from Blizzard's item type
  if (prof === 'engineering' && /scope/i.test(name)) return 'Scopes';
  if (prof === 'enchanting' && /\boil\b/i.test(name)) return 'Stones & Oils';
  if (prof === 'alchemy' && /^(essence of|living essence|elemental fire|arcanite bar|transmute)/i.test(name)) return 'Transmutes';
  if (cl === 2) {
    if (prof === 'enchanting') return 'Wands & Staves';
    if (prof === 'engineering' && slot === 15) return 'Guns';
    if (slot === 25) return 'Tools';
    return 'Weapons';
  }
  if (cl === 4) {
    if (sub === 6) return 'Shields';
    if (slot === 23 || slot === 28) return 'Relics & Off-hands';
    if (prof === 'engineering') { if (slot === 1) return 'Goggles & Helmets'; if (slot === 12) return 'Trinkets'; }
    return BZ_SLOT[slot] || 'Other Gear';
  }
  if (cl === 1) return 'Bags';
  if (cl === 11) return 'Quivers & Pouches';
  if (cl === 6) return 'Ammo';
  if (cl === 0) {
    const c = { 1: 'Potions', 2: 'Elixirs', 3: 'Flasks', 5: 'Food & Drink', 0: 'Explosives', 14: 'Gadgets' }[sub];
    if (c) return c;
    if (sub === 6) return prof === 'leatherworking' ? 'Armor Kits & Enhancements' : 'Item Enhancements';
    return 'Other';
  }
  if (cl === 7) {
    if (name.indexOf('Transmute') === 0) return 'Transmutes';
    if (prof === 'engineering') return sub === 2 ? 'Explosives' : 'Parts';
    if (prof === 'enchanting' && sub === 12) return 'Rods';
    if (sub === 5) return 'Cloth';
    if (sub === 6) return 'Leather';
    if (prof === 'alchemy' && sub === 11) return 'Oils & Dyes';
    return 'Materials';
  }
  if (cl === 15) return { 2: 'Pets', 3: 'Fireworks' }[sub] || 'Gadgets';
  return 'Other';
}

// Blizzard recipe ID -> { itemId, itemName }. Answers are saved in the "Blizzard Recipes" tab,
// so each recipe is only looked up once.
function bzResolveRecipes_(recipeIds) {
  const sh = bzTab_(BZ_RECIPES_TAB, ['Recipe ID', 'Recipe Name', 'Item ID', 'Item Name', 'Looked up']);
  const out = new Map();
  sh.getDataRange().getValues().slice(1).forEach(function (r) {
    if (r[0]) out.set(Number(r[0]), { itemId: Number(r[2]) || 0, itemName: String(r[3] || '') });
  });

  const missing = [];
  recipeIds.forEach(function (id) {
    id = Number(id);
    if (id && !out.has(id) && missing.indexOf(id) < 0) missing.push(id);
  });

  const now = new Date();
  const newRows = [];
  for (let i = 0; i < missing.length; i += BZ_BATCH) {
    const chunk = missing.slice(i, i + BZ_BATCH);
    const res = bzGetAll_(chunk.map(function (id) { return '/data/wow/recipe/' + id; }), BZ_STATIC_NAMESPACE);
    chunk.forEach(function (id, j) {
      const r = res[j];
      if (r.code === 200 && r.data) {
        const item = r.data.crafted_item || r.data.alliance_crafted_item || null;
        const info = { itemId: item ? Number(item.id) : 0, itemName: item ? String(item.name || '') : '' };
        out.set(id, info);
        newRows.push([id, r.data.name || '', info.itemId || '', info.itemName, now]);
      } else if (r.code === 404) {
        out.set(id, { itemId: 0, itemName: '' });
        newRows.push([id, '(not found)', '', '', now]);
      } // other errors: not saved, so the next run tries again
    });
  }
  if (newRows.length) sh.getRange(sh.getLastRow() + 1, 1, newRows.length, 5).setValues(newRows);
  return out;
}

// ---------- report ----------

function bzWriteReport_(report, info) {
  const sh = bzTab_(BZ_REPORT_TAB, []);
  sh.clear();
  const tz = Session.getScriptTimeZone();
  const top = [
    ['Last run', Utilities.formatDate(info.started, tz, 'yyyy-MM-dd HH:mm') + (info.dryRun ? '  (dry run, no names changed)' : ''), '', '', '', '', ''],
    ['Guild members', info.members + ' total, ' + info.checked + ' at level ' + BZ_MIN_LEVEL + '+', '', '', '', '', ''],
    ['Names', info.dryRun ? 'not changed' : info.added + ' added, ' + info.removed + ' removed', '', '', '', '', ''],
    ['New items', info.newItems + ' recipes not in crafts.json' + (info.dryRun ? ' (would be added)' : ' added; details looked up for ' + info.detailed + ' items'), '', '', '', '', ''],
    ['Blizzard check', !info.check ? 'not run (dry run)' :
      info.check.checked + ' of ' + info.check.total + ' crafted items checked against Blizzard (' + info.check.thisRun + ' this run' +
      (info.check.remaining ? ', ' + info.check.remaining + ' left for next run' : '') + '). ' +
      (info.check.differ.length ? info.check.differ.length + ' differ from Wowhead, site uses Blizzard: ' + info.check.differ.join('; ').slice(0, 40000) : 'All match Wowhead.'),
      '', '', '', '', ''],
    ['Character', 'Level', 'Status', 'Professions (skill)', 'Recipes matched', 'New items from Blizzard', 'Could not match'],
  ];
  report.sort(function (a, b) {
    return (a.status === 'OK' ? 0 : 1) - (b.status === 'OK' ? 0 : 1) || b.matched - a.matched || a.name.localeCompare(b.name);
  });
  const rows = report.map(function (l) {
    return [l.name, l.level, l.status, l.professions, l.matched, l.added.join('; ').slice(0, 45000), l.unmatched.join('; ').slice(0, 45000)];
  });
  const all = top.concat(rows);
  sh.getRange(1, 1, all.length, 7).setValues(all);
  sh.getRange(1, 1, 5, 1).setFontWeight('bold');
  sh.getRange(6, 1, 1, 7).setFontWeight('bold');
  sh.setFrozenRows(6);
}

// ---------- Blizzard API ----------

function bzToken_() {
  const cache = CacheService.getScriptCache();
  const cached = cache.get('blizzard_token');
  if (cached) return cached;

  const props = PropertiesService.getScriptProperties();
  const id = props.getProperty('BLIZZARD_CLIENT_ID');
  const secret = props.getProperty('BLIZZARD_CLIENT_SECRET');
  if (!id || !secret) throw new Error('Add BLIZZARD_CLIENT_ID and BLIZZARD_CLIENT_SECRET in Script Properties.');

  const res = UrlFetchApp.fetch('https://oauth.battle.net/token', {
    method: 'post',
    payload: { grant_type: 'client_credentials' },
    headers: { Authorization: 'Basic ' + Utilities.base64Encode(id.trim() + ':' + secret.trim()) },
    muteHttpExceptions: true,
  });
  if (res.getResponseCode() !== 200) throw new Error('Token request failed (' + res.getResponseCode() + '): ' + res.getContentText());
  const token = JSON.parse(res.getContentText()).access_token;
  cache.put('blizzard_token', token, 50 * 60);
  return token;
}

function bzUrl_(path, namespace) {
  return 'https://' + BZ_REGION + '.api.blizzard.com' + path + '?namespace=' + (namespace || BZ_NAMESPACE) + '&locale=' + BZ_LOCALE;
}

function bzParse_(res) {
  const text = res.getContentText();
  let data = null;
  try { data = JSON.parse(text); } catch (e) { /* not JSON */ }
  return { code: res.getResponseCode(), data: data, text: text };
}

function bzGet_(path) {
  return bzParse_(UrlFetchApp.fetch(bzUrl_(path), {
    headers: { Authorization: 'Bearer ' + bzToken_() }, muteHttpExceptions: true,
  }));
}

function bzGetAll_(paths, namespace) {
  const token = bzToken_();
  const reqs = paths.map(function (p) {
    return { url: bzUrl_(p, namespace), headers: { Authorization: 'Bearer ' + token }, muteHttpExceptions: true };
  });
  let out = UrlFetchApp.fetchAll(reqs).map(bzParse_);
  // One retry for rate-limit or server hiccups
  const retry = [];
  out.forEach(function (r, i) { if (r.code === 429 || r.code >= 500) retry.push(i); });
  if (retry.length) {
    Utilities.sleep(1500);
    const again = UrlFetchApp.fetchAll(retry.map(function (i) { return reqs[i]; })).map(bzParse_);
    retry.forEach(function (i, j) { out[i] = again[j]; });
  }
  return out;
}

// ---------- helpers ----------

function bzTab_(name, headers) {
  const ss = SpreadsheetApp.openById(BZ_SPREADSHEET_ID);
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    if (headers.length) {
      sh.appendRow(headers);
      sh.setFrozenRows(1);
      sh.getRange(1, 1, 1, headers.length).setFontWeight('bold');
    }
  }
  return sh;
}

// Same rules as the site: first and last name, letters only, each word capitalized.
function bzCleanName_(s) {
  s = String(s || '').trim().replace(/\s+/g, ' ');
  if (s.length < 2 || s.length > 50 || !/^\p{L}+( \p{L}+)+$/u.test(s)) return '';
  return s.split(' ').map(function (w) { return w.charAt(0).toLocaleUpperCase() + w.slice(1).toLocaleLowerCase(); }).join(' ');
}
