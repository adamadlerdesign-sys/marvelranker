# Marvel Ranker

Rank every Marvel film and show, two posters at a time, then compare with friends. Live at https://marvelranker.com

The site is one file, `index.html`, with no build step and nothing to install. It works from GitHub Pages, any other web host, or opened straight from disk.

## What it does

- **Versus**: start a new list or carry on with one of yours. Pick everything you've seen, do a quick warm-up if you like, then pick the better of two. Each title is compared with the middle of the part it could land in, so 60 titles take about 300 matchups instead of 1,770. *Too close, skip* puts two titles side by side. Progress saves after every tap.
- **My list**: podium, search, filters, drag to reorder, add a title at any spot, and undo on every change. Arrows show how far a title moved since last time. Lock a list to keep its order as it is.
- **Tiers**: S to D by tap or drag. Tiers never change the order of the list.
- **Title pages**: your place, tier, grade out of 10, takes, and you against everyone.
- **Takes**: a short opinion that always shows your rank and grade beside it. Words can be covered as a spoiler.
- **Global**: everyone's order for the titles you've ranked, and everyone's takes. The service in `community/` counts the lists. A title gets a score from 20 rankings, and no numbers are made up before that.
- **Sharing**: a link that holds the whole list with grades and takes, a picture of your top ten, or plain text. A link's preview shows the sender's name and top three when `shareUrl` is set. **Compare** shows a friend's list next to yours.
- Several lists, head starts from lists you've finished, backups, dark and light.

## Settings

Near the top of the script in `index.html`:

- `communityUrl`: the address of the service in `community/`. Empty keeps Global closed.
- `shareUrl`: the address of the preview service in `share/`. Empty shares the plain link, with the same preview for everyone.
- `minRankings`: how many lists a title needs before its global score shows.

## Adding a title

Titles are in `CATALOG`, one per line. Add new ones **at the end**. Never reorder, insert or delete, because saves and share links point at titles by their place. Then put its number in `NEW_SET` to give it the New badge and to keep takes on it covered. Its full plot goes at the same place in `PLOTS`; a title without one simply has no Spoilers section. For its place in link previews, see `share/README.md`; until then a link with it in the top three shows the general picture.

## Saves and links

Saves stay in the browser under `marvelRankerV2`, in the same shape as before with extra fields beside it. Saves, backups and links from every earlier version still open. Grades and takes sit at the end of a share link, where older versions stop reading. The version before this one is commit `431f9e7`.

## Tests

- `node tests/core.test.js` checks the ranking rules, and old saves and links, using the earlier version's own code.
- `node tests/site.test.js` walks the whole site. It needs `npm i --no-save jsdom`.
- `node tests/worker.test.mjs` checks the service. It needs `npm i --no-save miniflare@4`.
- `node tests/share.test.mjs` checks link previews, and `node tests/share-page.test.js` walks the share buttons. The second needs `jsdom`.
- `node tests/stats.site.test.js` and `node tests/stats.worker.test.mjs` check the visitor counts, with made-up visits.

## Rights

Unofficial fan site, not connected with Marvel or Disney. Posters belong to their studios and load from the sites that host them. Link previews use small copies, kept with the preview service. The headline font is Barlow Condensed Extra Bold Italic, spaced so letters never touch, and the text font is Archivo, both under the SIL Open Font License and built into the file.

## Address

GitHub Pages serves this repository at marvelranker.com, set by the `CNAME` file. The records for the name are at Namecheap: four `A` records and four `AAAA` records for GitHub Pages, and `www` pointing to `adamadlerdesign-sys.github.io`.

The old address, adamadlerdesign-sys.github.io/marvel-ranker, is served by the `marvel-ranker` repository. Its page hands over the lists saved there and any share link, then sends people here. Keep it, because lists live in each person's browser under the address they were made at.
