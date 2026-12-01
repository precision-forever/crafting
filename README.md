# Precision Crafting

A small site that lists WoW Forever professions, the items each one makes, and which guild members can craft them. Hover any item for the in-game style Wowhead tooltip. Click it to open the item on Wowhead.

Live site: https://precision-forever.github.io/crafting/

## Adding your name

- Click **+ I can craft this** on an item, type your character name, and press **Add**. The site remembers your name for next time.
- To take a name off, hover the name and click the **×**.
- **Item not listed?** Click **+ Add an item**, paste the Wowhead Forever link (for example `https://www.wowhead.com/forever/item=13510`), and fill in the item name and profession.

No account needed. Anyone with the link can add or remove names.

## How it works

- **The item list** is `data/crafts.json` in this repo.
- **The names** live in a Google Sheet called "Precision Crafting - Crafters", tab "Crafters". You can view, fix, or delete rows there directly.
- A Google Apps Script web app (`apps-script/Code.gs`) sits between the site and the Sheet. Its URL is `API_URL` at the top of `app.js`.

### Changing the Apps Script

1. Open the "Precision Crafting API" project at https://script.google.com.
2. Edit the code (keep `apps-script/Code.gs` in this repo in sync).
3. **Deploy → Manage deployments → ✏️ Edit → Version: New version → Deploy.** This keeps the same URL, so the site doesn't need to change.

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

## Run it locally

```
python -m http.server 8000
```

Then open http://localhost:8000.

## Bulk import (addon)

Guild members can import all their known recipes at once:

1. Install the addon from `downloads/PrecisionCrafting.zip` (source in `addon/`) into `World of Warcraft\_forever_\Interface\AddOns`.
2. In game, open each profession window once, then type `/pc`. (`/pc reset` clears what it saved.)
3. Copy the line from the popup and paste it into **Import** on the site.

The export line looks like `PCX1|Character|Alchemy:i13510,i13512|Enchanting:s20034`.
`i` = the item the recipe makes, `s` = the recipe's spell ID (used for enchants).
