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
 * Excluded tab: put a character's first and last name in column A to leave them out.
 * The sync skips them and removes their names from the site (including ones added by hand).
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
const BZ_EXCLUDED_TAB = 'Excluded';           // characters the sync skips and takes off the site
const BZ_STATIC_NAMESPACE = 'static-forever-' + BZ_REGION;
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
  const excluded = bzLoadExcluded_(); // Set of lowercase "first last"
  const excludedSeen = [];
  const members = (roster.data.members || [])
    .map(function (m) { return m.character; })
    .filter(function (c) { return c && c.slug && c.level >= BZ_MIN_LEVEL; })
    .filter(function (c) {
      const n = bzCleanName_(c.name + ' ' + (c.surname || ''));
      if (excluded.has(n.toLowerCase())) { excludedSeen.push(n); return false; }
      return true;
    });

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
        if (excluded.has(charKey)) { removed++; continue; } // excluded: off the site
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

  // 6. Record the sync time for the site's footer (Settings tab, A3:B3)
  if (!dryRun) {
    const settings = bzTab_('Settings', []);
    settings.getRange('A3:B3').setValues([['Last Blizzard sync', new Date()]]);
    settings.getRange('A3').setFontWeight('bold');
  }

  // 7. Report
  bzWriteReport_(report, {
    started: started, dryRun: dryRun, members: (roster.data.members || []).length,
    checked: members.length, added: added, removed: removed, newItems: newItems.size,
    excludedSeen: excludedSeen,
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
  return { byName: byName, byKey: byKey, professions: professions };
}

// Names in column A of the Excluded tab, as lowercase "first last".
function bzLoadExcluded_() {
  const sh = bzTab_(BZ_EXCLUDED_TAB, ['Character', 'Note']);
  if (!sh.getRange('D1').getValue()) {
    sh.getRange('D1').setValue('Put a character\'s first and last name in column A. The Blizzard sync skips them and removes their names from the site. Column B is for your own notes.');
  }
  const out = new Set();
  sh.getDataRange().getValues().slice(1).forEach(function (r) {
    const n = bzCleanName_(r[0]);
    if (n) out.add(n.toLowerCase());
  });
  return out;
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
    ['Guild members', info.members + ' total, ' + info.checked + ' at level ' + BZ_MIN_LEVEL + '+ synced' +
      (info.excludedSeen.length ? '. Skipped (Excluded tab): ' + info.excludedSeen.join(', ') : ''), '', '', '', '', ''],
    ['Names', info.dryRun ? 'not changed' : info.added + ' added, ' + info.removed + ' removed', '', '', '', '', ''],
    ['New items', info.newItems + ' recipes not in crafts.json' + (info.dryRun ? ' (would be added)' : ' (added to the site under "Other")'), '', '', '', '', ''],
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
  sh.getRange(1, 1, 4, 1).setFontWeight('bold');
  sh.getRange(5, 1, 1, 7).setFontWeight('bold');
  sh.setFrozenRows(5);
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
