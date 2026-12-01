# Precision Crafting

A small site that lists WoW Forever professions, the items each one makes, and which players can craft them. Hover any item for the in-game style Wowhead tooltip. Click it to open the item on Wowhead.

## Add your name to an item

1. On the site, click **+ I can craft this** on the item.
2. GitHub opens a short form with the item already filled in. Type your character name and click **Submit new issue**.
3. A bot adds you to the list, replies on the issue, and closes it. The site updates in about a minute.

Use **Remove my name** the same way to take yourself off.

**Item not listed?** Click **+ Add an item**, paste the Wowhead Forever link (for example `https://www.wowhead.com/forever/item=13510`), and fill in the item name and profession.

You need a free GitHub account to submit the form.

## Setup (one time, for the repo owner)

1. Create a new public repo on GitHub, for example `wow-forever-crafters`, and upload all these files (keep the `.github` folder).
2. **Settings → Pages**: Source = *Deploy from a branch*, Branch = `main`, folder `/ (root)`. Save.
3. **Settings → Actions → General → Workflow permissions**: pick *Read and write permissions*. Save.
4. **Issues → Labels**: create a label named `crafter-request` (the form adds it, and the bot only runs on issues with it).
5. Open `https://<your-user>.github.io/wow-forever-crafters/`.

The site figures out the repo from the `github.io` address. If you use a custom domain, set `REPO_OVERRIDE` at the top of `app.js` to `your-user/your-repo`.

## Editing the list by hand

Everything lives in `data/crafts.json`. Each item looks like this:

```json
{ "type": "item", "id": 13510, "name": "Flask of the Titans", "crafters": ["Soggy"] }
```

- `type` is `item` for things you make, or `spell` for enchants (enchants link to the spell on Wowhead).
- `id` is the number in the Wowhead link (`.../forever/item=13510`).
- To add a profession, copy one of the profession blocks and change `id`, `name` and `icon` (the icon name from Wowhead, like `trade_alchemy`). Also add it to the Profession dropdown in `.github/ISSUE_TEMPLATE/crafter.yml`.

The starting items are a few well-known recipes from the original game, as examples. Swap them for whatever your guild cares about.

## Run it locally

Browsers block loading the JSON file straight from disk, so use a tiny local server:

```
python -m http.server 8000
```

Then open http://localhost:8000.
