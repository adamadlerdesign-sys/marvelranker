# Personal previews for shared links

A shared link looks like `https://share.marvelranker.com/s/AQAMABUAEgAMU2Ft#c=MR1.…`

- The part before the `#` holds the name, the top three and how many titles were ranked. `_worker.js` turns it into preview tags and a picture.
- The part after the `#` is the whole list, the same as in every earlier link. Browsers don't send it to any server.
- A person who opens the link goes straight on to marvelranker.com, where the list opens as before.

Nothing is stored: no database, nothing to delete, and nobody can send anything in.

## Where it runs

A Cloudflare Pages project, made by uploading this folder. It is separate from the community service. Only addresses under `/s/` use the free daily allowance (100,000 requests, shared with the community service); the rest is free. With **Fail open** set, a link still opens its list when the allowance has run out, only with the general preview.

## Adding a title

After adding it to `CATALOG`, put its poster in a folder as `<number>.jpg` (about 510 by 765 or larger), then run

    python3 tools/make-previews.py <folder> <number>

It needs `pip install Pillow fonttools brotli`. It writes `previews/<number>.bin` and `previews/titles.json`. The `previews/` folder is about 20 MB, so it isn't kept on GitHub: add it here before you upload. Upload this whole folder again as a new deployment. Until then, a link with that title in the top three shows the general picture and no titles.

## Changing the look

Change `tools/make-previews.py`, raise `DESIGN` there and in `_worker.js`, and make all the pieces again. The new number changes the picture's address, so chat apps fetch it afresh.
