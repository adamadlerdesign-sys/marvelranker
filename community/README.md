# Global ranking and takes

This small service powers the **Global** page and everyone's takes. With no address in `index.html`, the site says the global ranking isn't open yet and nothing is sent anywhere.

It runs on Cloudflare's free plan as one Worker with one D1 database.

## Where it runs

It has been on since Dec 25, 2026, as the Worker `marvel-ranker-scores` in Adam's Cloudflare account. `communityUrl` in `index.html` holds its address. The Worker is not connected to GitHub, so a change in `src/worker.js` reaches it only when you paste the file into **Edit code** in Cloudflare and press **Deploy**, or run `npx wrangler deploy` from this folder.

To set up a copy somewhere else, make a D1 database, put its id in `wrangler.jsonc`, deploy, and paste the new address into `index.html` after `communityUrl`.

To be able to remove takes, open the Worker's settings in Cloudflare, add a secret named `ADMIN_KEY` with a long password of your own, and then open your address with `/admin` at the end. Without it nobody can open that page. Do this before you share the site widely.

If the site moves to another address, change `ALLOWED_ORIGINS` in the Worker's settings. Several addresses can be listed with commas.

## What it stores

- One ranking per person who pressed **Count my list**: title numbers in order, and the day it last changed.
- Takes people chose to post: the words, the name they typed, their rank and grade, and the day.
- Agrees and reports.
- For people who sign in to use several devices: their save, sealed in their browser with a key the service never gets, and the day it was last used. At most 90,000 letters, 600 changes a day, 10 new saves a day from one connection, 3,000 from everyone. New saves stop when the database reaches 380 MB of its 500.
- All of it sits under a scrambled form of a random code that only that person's browser holds. The code lets them change it or take it down. There is no email and no account.
- Votes in today's matchup, under a code that is different each day, so a vote can't be tied to a list or to another day. They are deleted after the day is over, at the next recount. Only each day's two totals stay.
- To limit misuse, the connection a change came from is counted in scrambled form. The scrambling secret is made new each day, and yesterday's is deleted. A report keeps that day's scrambled form, so one connection can't report the same take twice in a day.
- Anything nobody has touched for 18 months is deleted.
- Visitor totals for each day, by the site people came from and phone or computer: visits, lists started and finished, shares. They are sums. There is no row, code or time for a visitor, and the connection is looked at in memory for a minute to stop floods, never stored.
- Request logs are off in Cloudflare, because they would hold visitors' connection details. Only errors are logged.

## Today's matchup

`GET /v1/daily` gives the day's pair, the votes so far and how yesterday ended. `PUT /v1/daily` votes. The day changes at midnight in Toronto.

The pairs are in `PAIRS` in `src/worker.js`, one a day in order, as title numbers from `CATALOG` in `index.html`. After the last one the list starts over. Add new pairs at the end, then deploy: a longer list changes which pair comes up on later days, but a day that already has votes keeps its pair. Someone can change their vote until the day ends.

The page needs this version of the service to show a matchup. With an older one it shows none, so the two can go live in either order.

## Visitor numbers

Open the service's address with `/stats` at the end and type the `ADMIN_KEY` password. The page shows how far people get from a first visit to a finished list, by day, source and device.

- Your own visits: open `/#leave-me-out` on the site once in each browser you use, or press **Leave me out** on its About page.
- To name a link you post, end it with `?utm_source=` and a word.
- One message is sent for a visit, when someone leaves the page, and writes one row. After 30,000 messages in a day the service stops writing them, so counting can't use up the database's free limit. Messages still count toward Cloudflare's 100,000 requests a day. If a day ever passes 30,000 visits, set `countEvery` to 10 in `index.html`: it then counts one visit in ten, as ten.
- Browsers with Do Not Track or Global Privacy Control on send nothing. Known robots are ignored.

## Rules

- A person counts once: sending a list again replaces the old one.
- A title's score leaves the service only from 20 rankings.
- A take is plain text, 280 characters at most, with no links, and one per person per title. Changing its words clears its agrees.
- Three reports hide a take until you look at it on `/admin`. There you can keep it, remove it, or remove it and block its writer.
- Each connection gets 60 list changes, 10 new lists, 20 takes, 200 agrees and 20 reports a day. For the daily matchup it gets 30 voters and 100 changes a day.
- Changes are accepted only from the addresses in `ALLOWED_ORIGINS`.

Someone determined could still send made-up lists or takes from many connections. If that happens, add Cloudflare Turnstile in front of the `PUT` calls.
