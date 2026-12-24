# Precision Crafting

A small site that lists WoW Forever professions, the items each one makes, and which guild members can craft them. Hover any item for the in-game style Wowhead tooltip, or click its row for stats, mats and everyone who can make it.

Live site: https://precision-forever.github.io/crafting/

## Where the names come from

Crafters are synced from Blizzard for level 60 guild members (see "Guild sync from Blizzard" below). Adding and removing names by hand on the site, **+ Add an item**, and **Import** are turned off. The site's half of that code was removed in the December 2026 redesign; it's in git history at commit `6765634` (`index.html` and `app.js`). The other half is still commented out in `apps-script/Code.gs`.

## How it works

- **The item list** is `data/crafts.json` in this repo.
- **The names** live in a Google Sheet called "Precision Crafting - Crafters", tab "Crafters". You can view, fix, or delete rows there directly.
- A Google Apps Script web app (`apps-script/Code.gs`) sits between the site and the Sheet. Its URL is `API_URL` at the top of `app.js`.
- **Hiding people:** put a character's first and last name in the "Excluded" tab. Code.gs leaves them out of what it sends the site and won't let them add names. Their rows stay in the Crafters tab, so deleting the row in Excluded brings them back right away.
- **Guild sync from Blizzard:** `apps-script/BlizzardSync.gs` reads the Precision roster and every level 60 member's known recipes from Blizzard's WoW Forever API, and updates the Crafters tab. Recipes not in `data/crafts.json` are looked up by recipe ID and added, and their quality, group and Bind on Pickup come from Blizzard's item data (saved in the "Blizzard Items" tab and sent to the site by Code.gs). Only skill and source stay blank until a Wowhead refresh. The sync also checks every crafted item in `data/crafts.json` against Blizzard's quality and Bind on Pickup ("Blizzard Check" tab, re-checked when Blizzard's data version changes after a patch). Where they differ, Blizzard's value goes in the "Blizzard Items" tab and the site uses it. Run `syncFromBlizzard` (or the Precision menu in the Sheet). It needs `BLIZZARD_CLIENT_ID` and `BLIZZARD_CLIENT_SECRET` in Script Properties. Each run writes a report to the "Blizzard Sync" tab and its time to Settings B3.
- **Skill cap:** recipes above skill 300 are hidden on the site (`MAX_SKILL` near the top of `app.js`). They stay in `data/crafts.json`.
- **Footer status:** the site shows when the guild was last synced (`lastSync` from the Apps Script) and when recipes were last refreshed from Wowhead (`data/refresh.json`, written by `scripts/refresh-recipes.mjs`).

### Changing the Apps Script

1. Open the "Precision Crafting API" project at https://script.google.com.
2. Edit the code (keep `apps-script/Code.gs` in this repo in sync).
3. **Deploy → Manage deployments → ✏️ Edit → Version: New version → Deploy.** This keeps the same URL, so the site doesn't need to change.

## What's on the page

- **Frequently Requested** (the landing page): officers click the star at the end of a row and enter the officer password (Settings tab, B1) to add or remove an item.
- **Crafters:** everyone on the list, how many recipes each profession has covered, links to what nobody can craft yet, and what's new since your last visit. Click a name anywhere to see everything that person can make, and which recipes only they know.
- **Search** looks at item names (any word order, small typos, and short names like `gfpp` or `lip`, see `SLANG` in `app.js`), crafters, sources and mats ("black lotus" lists everything that uses one).
- **Filters:** rarity, where the recipe comes from, recipes nobody has yet, and a 0 to 300 skill ruler (drag the two ends).
- **Crafter names in a row** take up to two lines, then "+N". When they don't all fit, a different few show each day so the same people don't get every whisper. Opening the row lists everyone.
- **Links:** every view, filter, search and open item has its own address, so it can be pasted in Discord, and Back works.
- **Speed:** the last crafter names are kept in the browser and shown right away, then replaced once Google answers. If Google can't be reached they stay up with a note.
- **Icons and stats** come from Wowhead's tooltip data, only for rows that stay on screen, and are remembered in the browser. After three failed tries in a row the site leaves Wowhead alone for 5 minutes. Icon names for every recipe are in `data/mats.json` (`icons`), saved by the recipe refresh, so icons only need a lookup for recipes Blizzard knows and the refresh hasn't seen yet.

### Files

`index.html`, `style.css` and `app.js` are the whole site, with no build step. After changing `style.css` or `app.js`, raise the `?v=` number on both in `index.html` so nobody gets an old copy. The font is Archivo (`fonts/`, open license in `fonts/OFL.txt`). `img/share.png` is the picture Discord shows for links.

## Editing the item list by hand

Each item in `data/crafts.json` looks like this:

```json
{ "type": "item", "id": 13510, "name": "Flask of the Titans" }
```

- `type` is `item` for things you make, or `spell` for enchants (enchants link to the spell on Wowhead).
- `id` is the number in the Wowhead link (`.../forever/item=13510`).
- Items people add on the site are saved in the Sheet, so you don't have to put them here. Moving them into this file is optional.
- To add a profession, copy one of the profession blocks and change `id`, `name` and `icon` (the icon name from Wowhead, like `trade_alchemy`). Also add it to `PROFESSIONS` in the Apps Script.

The starting items are a few well-known recipes from the original game, as examples.

## Planner

The **Planner** tab lets anyone search for recipes, set how many they want and pick a crafter. Under each item it shows the mats for that amount (rounded up to whole crafts for recipes that make several). Below the list, the **Shopping list** totals every mat and the **Mailing list** groups mats by crafter. The shopping list is split into **Auction House** and **Vendor** (mats only vendors sell, like thread, dyes, vials and flux; flagged as the 4th value of each item in `data/mats.json`). Each part has Copy, an **Auctionator** import string (`Precision AH Dec 11 11:58^"Name";;;;;;;;;;;#;;qty^...`; the date and time in the list name make each import a fresh list) and a **TSM** Shopping search with exact names and quantities (`Dreamfoil/exact/x40;Icecap/exact/x10`). The mailing list has Copy all, and a **Letter** button per recipient that copies a ready-made in-game mail message (up to 500 characters), and clicking a recipient's name copies it. **Pick crafters for me** fills in crafters so you mail as few people as possible. **Save list** keeps the plan under a name (items, amounts and crafters) and **Saved lists** opens or deletes them; they stay in that browser too. Items nobody can craft are kept out of the lists and shown on their own. Removing items and clearing can be undone. **Import from WoWSims** takes a WoWSims JSON export and adds every craftable consumable under `player.consumables` (flask, food, elixirs, potions, explosives, imbues, extras) to the plan, with a "how many of each" amount; anything not crafted on the site is listed as skipped. Plans are saved in each person's own browser (localStorage), nothing goes to the Sheet. Mats come from `data/mats.json`.

## Refreshing recipes from Wowhead

`scripts/refresh-recipes.mjs` rebuilds `data/crafts.json`. By default it is **incremental**: it loads the 7 profession list pages (21 pages), keeps everything already known about existing recipes, refreshes skill levels, and only looks up details for new recipes. Recipes that still have no source are checked again every time, from the same list pages plus at most 10 pattern pages. It goes one request at a time and stops without writing anything if Wowhead pushes back. `--full` looks everything up again (about 2,000 requests, which Wowhead tends to block). The GitHub workflow can't reach Wowhead, so it's run from a browser on wowhead.com or with `node scripts/refresh-recipes.mjs` on a home computer. `data/refresh.json` records when it ran, which the site shows in the footer. It also rewrites `data/mats.json` (the reagents for every recipe, used by the Planner) from the same pages, so mat changes come in with any refresh.

## Run it locally

```
python -m http.server 8000
```

Then open http://localhost:8000.

## Bulk import

The **Import** button was taken off the site now that names come from the Blizzard sync (it's in git history at commit `6765634`). With it, guild members could import all their known recipes at once, using either:

- **ForeverAuras (recommended):** the aura string is `downloads/PrecisionCrafting.weakaura.txt` (the site's Import box has a **Copy aura** button). Import it in ForeverAuras, open each profession window once, then click **Export recipes** at the top of the profession window.
- **Addon:** `downloads/PrecisionCrafting.zip` (source in `addon/`), unzipped into `World of Warcraft\_forever_\Interface\AddOns`. Open each profession window once, then type `/pc` (`/pc reset` clears what it saved).

Both show one line to copy and paste into **Import** on the site, for example
`PCX1|Character|Alchemy:i13510,i13512|Enchanting:s20034`
(`i` = the item the recipe makes, `s` = the recipe's spell ID, used for enchants).
The character name comes from the line, but can be changed in the Import box.

### Rebuilding the aura string

The aura's code is `weakaura/init.lua` and `weakaura/trigger.lua`. After editing, run
`python3 weakaura/build.py`. It packs the aura in the WeakAuras/ForeverAuras import format,
decodes it again to check, and writes `downloads/PrecisionCrafting.weakaura.txt`.

### Chat commands (no install)

With a profession window open, paste these into chat one at a time (each is under the 255-character chat limit). The second one opens a box with the export line for that profession.

```
/run local C=C_TradeSkillUI T={}for _,r in next,C.GetAllRecipeIDs()do if C.GetRecipeInfo(r).learned then T[#T+1]=(C.GetRecipeOutputItemData(r)or{}).itemID or-r end end P=C.GetBaseProfessionInfo().professionName N=strjoin(" ",UnitFullName("player"))
/run local e=CreateFrame("EditBox",nil,UIParent,"InputBoxTemplate")e:SetSize(500,200)e:SetPoint("CENTER")e:SetMultiLine(1)e:SetMaxLetters(0)e:SetText("PCX1|"..N.."|"..P..":"..table.concat(T,","))e:SetScript("OnEscapePressed",e.Hide)
```
