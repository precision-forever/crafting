/**
 * Precision Crafting: backend for the crafters list and Frequently Requested items.
 * Standalone Apps Script project that reads/writes the Google Sheet below.
 * Deploy > New deployment > Web app (Execute as: Me, Who has access: Anyone).
 *
 * GET  -> { ok, rows: [{type, id, name, profession, character}], featured: ["item:123", "spell:456"], lastSync }
 *   lastSync: when BlizzardSync.gs last updated names from Blizzard (Settings tab, cell B3), or null
 *   items: [{id, profession, quality, group, bop}] for items not in crafts.json ("Blizzard Items" tab, filled by the sync)
 * POST -> body (text/plain JSON):
 *   (add, remove and bulk are turned off: crafters come from the Blizzard sync)
 *   { action: "add"|"remove", type, id, name, profession, character }
 *   { action: "feature"|"unfeature", type, id, password }   (officers only)
 *   { action: "bulk", character, items: [{type, id, name, profession}], replaceProfessions: [names] }
 *     Adds the character to every item; with replaceProfessions, also removes them from
 *     recipes in those professions that are not in the import.
 *
 * The officer password lives in the "Settings" tab, cell B1. It is never stored in code.
 *
 * Excluded tab: characters listed in column A (first and last name) are left out of every
 * response, so they never reach the site, and can't add names. Their rows stay in the sheet.
 */

const SPREADSHEET_ID = '1oEZPzEYAfN8AQWGolJVUfvi812NYzcZFYjJV9Y6WBlk'; // Precision Crafting - Crafters
const SHEET_NAME = 'Crafters';
const HEADERS = ['Added', 'Type', 'Item ID', 'Item Name', 'Profession', 'Character'];
const FEATURED_NAME = 'Frequently Requested';
const FEATURED_HEADERS = ['Added', 'Type', 'Item ID'];
const SETTINGS_NAME = 'Settings';
const EXCLUDED_NAME = 'Excluded';
const MANUAL_OFF = 'Adding and removing names is turned off. Crafters come from the Blizzard sync.';
const EXCLUDED_MESSAGE = "That character can't be added here. Ask an officer.";
const PROFESSIONS = ['Alchemy', 'Blacksmithing', 'Enchanting', 'Engineering', 'Leatherworking', 'Tailoring', 'Cooking'];
const MAX_ROWS = 50000;
const NAME_RULE = "Enter the character's first and last name (letters only, up to 50 characters).";

function doGet() {
  return json_({ ok: true, rows: readRows_(), featured: readFeatured_(), lastSync: lastSync_(), items: readItemDetails_() });
}

function doPost(e) {
  let req;
  try {
    req = JSON.parse(e.postData.contents);
  } catch (err) {
    return json_({ ok: false, error: 'Bad request.' });
  }

  // Manual adding is turned off: crafters come from the Blizzard sync (BlizzardSync.gs)
  if (req.action === 'bulk' || req.action === 'add' || req.action === 'remove') return json_({ ok: false, error: MANUAL_OFF });
//   if (req.action === 'bulk') return bulk_(req);

  const type = req.type === 'spell' ? 'spell' : 'item';
  const id = Number(req.id);
  if (!Number.isInteger(id) || id < 1 || id > 99999999) return json_({ ok: false, error: 'That item ID looks wrong.' });

  const lock = LockService.getScriptLock();
  lock.waitLock(10000);
  try {
    if (req.action === 'feature' || req.action === 'unfeature') {
      const pw = officerPassword_();
      if (!pw) return json_({ ok: false, error: 'No officer password is set yet. Add one in the Settings tab of the sheet.' });
      if (String(req.password || '') !== pw) return json_({ ok: false, error: 'Wrong officer password.', badPassword: true });
      const fs = featuredSheet_();
      const values = fs.getDataRange().getValues();
      const rows = [];
      for (let i = 1; i < values.length; i++) {
        if (String(values[i][1]) === type && Number(values[i][2]) === id) rows.push(i + 1);
      }
      if (req.action === 'unfeature') rows.reverse().forEach((r) => fs.deleteRow(r));
      else if (!rows.length) fs.appendRow([new Date(), type, id]);
      return json_({ ok: true, rows: readRows_(), featured: readFeatured_() });
    }

    // Manual add/remove is turned off: crafters come from the Blizzard sync (BlizzardSync.gs)
    return json_({ ok: false, error: MANUAL_OFF });
//     const sh = sheet_();
//     const character = cleanName_(req.character, req.action === 'remove');
//     if (!character) return json_({ ok: false, error: NAME_RULE });

//     const values = sh.getDataRange().getValues();
//     const matches = [];
//     for (let i = 1; i < values.length; i++) {
//       const r = values[i];
//       if (String(r[1]) === type && Number(r[2]) === id && String(r[5]).toLowerCase() === character.toLowerCase()) {
//         matches.push(i + 1); // sheet row number
//       }
//     }

//     if (req.action === 'remove') {
//       matches.reverse().forEach((row) => sh.deleteRow(row));
//     } else if (req.action === 'add') {
//       if (excluded_().has(character.toLowerCase())) return json_({ ok: false, error: EXCLUDED_MESSAGE });
//       if (!matches.length) {
//         if (values.length > MAX_ROWS) return json_({ ok: false, error: 'The list is full. Ask an officer to tidy it up.' });
//         const profession = PROFESSIONS.find((p) => p.toLowerCase() === String(req.profession || '').toLowerCase());
//         if (!profession) return json_({ ok: false, error: 'Pick a profession.' });
//         const name = cleanText_(req.name, 80) || ('Item ' + id);
//         sh.appendRow([new Date(), type, id, name, profession, character]);
//       }
//     } else {
//       return json_({ ok: false, error: 'Unknown action.' });
//     }

//     return json_({ ok: true, rows: readRows_(), featured: readFeatured_() });
  } finally {
    lock.releaseLock();
  }
}

// Manual adding is turned off: crafters come from the Blizzard sync (BlizzardSync.gs)
// function bulk_(req) {
//   const character = cleanName_(req.character);
//   if (!character) return json_({ ok: false, error: NAME_RULE });
//   if (excluded_().has(character.toLowerCase())) return json_({ ok: false, error: EXCLUDED_MESSAGE });
//   const items = Array.isArray(req.items) ? req.items.slice(0, 2000) : [];
//   const replace = (Array.isArray(req.replaceProfessions) ? req.replaceProfessions : [])
//     .map((p) => PROFESSIONS.find((x) => x.toLowerCase() === String(p).toLowerCase())).filter(Boolean);

//   const lock = LockService.getScriptLock();
//   lock.waitLock(20000);
//   try {
//     const sh = sheet_();
//     const values = sh.getDataRange().getValues();
//     const lower = character.toLowerCase();
//     const keyOf = (t, i) => (t === 'spell' ? 'spell' : 'item') + ':' + Number(i);

//     const want = new Map();
//     for (const it of items) {
//       const id = Number(it.id);
//       const profession = PROFESSIONS.find((p) => p.toLowerCase() === String(it.profession || '').toLowerCase());
//       if (!Number.isInteger(id) || id < 1 || id > 99999999 || !profession) continue;
//       want.set(keyOf(it.type, id), { type: it.type === 'spell' ? 'spell' : 'item', id, name: cleanText_(it.name, 80) || ('Item ' + id), profession });
//     }

//     // Remove this character's rows that are no longer in the import (only for replaced professions)
//     let removed = 0;
//     const have = new Set();
//     for (let i = values.length - 1; i >= 1; i--) {
//       const r = values[i];
//       if (String(r[5]).toLowerCase() !== lower) continue;
//       const k = keyOf(String(r[1]), r[2]);
//       if (!want.has(k) && replace.indexOf(String(r[4])) >= 0) { sh.deleteRow(i + 1); removed++; }
//       else have.add(k);
//     }

//     const toAdd = [];
//     const now = new Date();
//     want.forEach((it, k) => { if (!have.has(k)) toAdd.push([now, it.type, it.id, it.name, it.profession, character]); });
//     if (sh.getLastRow() + toAdd.length > MAX_ROWS) return json_({ ok: false, error: 'The list is full. Ask an officer to tidy it up.' });
//     if (toAdd.length) sh.getRange(sh.getLastRow() + 1, 1, toAdd.length, 6).setValues(toAdd);

//     return json_({ ok: true, added: toAdd.length, removed, rows: readRows_(), featured: readFeatured_() });
//   } finally {
//     lock.releaseLock();
//   }
// }

function readRows_() {
  const values = sheet_().getDataRange().getValues();
  const hidden = excluded_();
  const rows = [];
  for (let i = 1; i < values.length; i++) {
    const r = values[i];
    if (!r[2] || !r[5]) continue;
    if (hidden.has(String(r[5]).trim().replace(/\s+/g, ' ').toLowerCase())) continue;
    rows.push({
      type: String(r[1]) === 'spell' ? 'spell' : 'item',
      id: Number(r[2]),
      name: String(r[3]),
      profession: String(r[4]),
      character: String(r[5]),
    });
  }
  return rows;
}

function readFeatured_() {
  const values = featuredSheet_().getDataRange().getValues();
  const out = [];
  for (let i = 1; i < values.length; i++) {
    if (!values[i][2]) continue;
    out.push((String(values[i][1]) === 'spell' ? 'spell' : 'item') + ':' + Number(values[i][2]));
  }
  return out;
}

function sheet_() {
  return tab_(SHEET_NAME, HEADERS);
}

function featuredSheet_() {
  return tab_(FEATURED_NAME, FEATURED_HEADERS);
}

function officerPassword_() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  let sh = ss.getSheetByName(SETTINGS_NAME);
  if (!sh) {
    sh = ss.insertSheet(SETTINGS_NAME);
    sh.getRange('A1').setValue('Officer password').setFontWeight('bold');
    sh.getRange('A2').setValue('Type the password in B1. Officers use it to mark items as Frequently Requested on the site.');
  }
  return String(sh.getRange('B1').getValue() || '').trim();
}

// Lowercase names from column A of the Excluded tab
function excluded_() {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  let sh = ss.getSheetByName(EXCLUDED_NAME);
  if (!sh) {
    sh = ss.insertSheet(EXCLUDED_NAME);
    sh.appendRow(['Character', 'Note']);
    sh.setFrozenRows(1);
    sh.getRange('A1:B1').setFontWeight('bold');
    sh.getRange('D1').setValue("Put a character's first and last name in column A to hide them on the site. Their names stay in the Crafters tab, so deleting the row here brings them back. Column B is for your own notes.");
  }
  const out = new Set();
  sh.getDataRange().getValues().slice(1).forEach(function (r) {
    const n = String(r[0] || '').trim().replace(/\s+/g, ' ').toLowerCase();
    if (n) out.add(n);
  });
  return out;
}

function readItemDetails_() {
  const sh = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName('Blizzard Items');
  if (!sh) return [];
  return sh.getDataRange().getValues().slice(1).filter(function (r) { return r[0]; }).map(function (r) {
    return { id: Number(r[0]), profession: String(r[2]), quality: Number(r[3]) || 1, group: String(r[4] || 'Other'), bop: r[5] === true || String(r[5]).toUpperCase() === 'TRUE' };
  });
}

function lastSync_() {
  const sh = SpreadsheetApp.openById(SPREADSHEET_ID).getSheetByName(SETTINGS_NAME);
  const v = sh ? sh.getRange('B3').getValue() : '';
  return v instanceof Date ? v.toISOString() : null;
}

function tab_(name, headers) {
  const ss = SpreadsheetApp.openById(SPREADSHEET_ID);
  let sh = ss.getSheetByName(name);
  if (!sh) {
    sh = ss.insertSheet(name);
    sh.appendRow(headers);
    sh.setFrozenRows(1);
    sh.getRange(1, 1, 1, headers.length).setFontWeight('bold');
  }
  return sh;
}

function cleanName_(s, allowSingle) {
  // Forever names are first and last name (both required): letters, single spaces between words.
  // allowSingle lets older one-word names still be removed.
  s = String(s || '').trim().replace(/\s+/g, ' ');
  const re = allowSingle ? /^\p{L}+( \p{L}+)*$/u : /^\p{L}+( \p{L}+)+$/u;
  if (s.length < 2 || s.length > 50 || !re.test(s)) return '';
  return s.split(' ').map(function (w) { return w.charAt(0).toLocaleUpperCase() + w.slice(1).toLocaleLowerCase(); }).join(' ');
}

function cleanText_(s, max) {
  // Strip characters that could make a cell a formula
  return String(s || '').replace(/^[=+\-@\s]+/, '').trim().slice(0, max);
}

function json_(obj) {
  return ContentService.createTextOutput(JSON.stringify(obj)).setMimeType(ContentService.MimeType.JSON);
}
