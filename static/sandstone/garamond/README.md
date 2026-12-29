# Sandstone

Text that wears away and never grows back: by time, by touch, for one reader
or for everyone.

## 1. Get the folder

Open the [Sandstone page](https://flipbook-foundry.pages.dev/sandstone), choose a font and press Download. Put the
`sandstone` folder from the zip where your site serves files from (often
`public/` or `static/`).

## 2. Add two lines to your page

```html
<link rel="stylesheet" href="/sandstone/sandstone.css">
<script type="module" src="/sandstone/sandstone.js"></script>
```

## 3. Say what wears it

```html
<p data-wear="time">Gone a year after you first read it.</p>
<p data-wear="touch">Crumbles where you rub or click it.</p>
```

That is all it needs. Mix as many as you like on one page.

| Write | What wears it | Who sees it worn |
| --- | --- | --- |
| `data-wear="time"` | time since their first visit | each reader, their own |
| `data-wear="time" data-from="2026-12-23"` | time since that day | everyone, the same |
| `data-wear="touch"` | their pointer | each reader, their own |
| `data-wear="touch" data-shared="https://…"` | everyone's pointers | everyone, when they open the page |
| … and `data-live` | everyone's pointers | everyone, within seconds |
| `data-wear="time touch"` | both | as above |

`data-days="30"` sets how long time takes (365 if you leave it out).
`data-speed="2"` makes touch wear twice as fast. Links, emphasis and whole
sections can go inside.

Accents and other letters the font was not baked with never wear, and the
browser's console names them. Type your text on the Sandstone page before you
download, and the font will have all of it.

Once the page is open it works offline. Time goes on, and touches are sent
when there is a connection again. To open it offline too, see
[One file, no site](#one-file-no-site).

## Make it permanent

Until you do this, the page's source still holds every word.

Run this after your build. It takes the letters that have gone out of the
page itself:

```sh
node public/sandstone/wear.mjs dist
```

Then build once a day, so each day's page holds a little less. Any scheduler
that calls your host's deploy hook will do. `--date 2027-06-01` shows you a
day to come.

It covers text with `data-from` or `data-shared`. For the words to be
really gone:

- Keep the original out of any public repository.
- Delete old deploys, if your host keeps them online. Cloudflare Pages,
  Netlify and Vercel do.
- Heed the warnings. It tells you if a feed, or your framework's JavaScript,
  still has the words.

## Share touches

Only `data-shared` needs a server. This one runs on Cloudflare's free plan.
Name your text in `server/wrangler.jsonc`:

```jsonc
"ephemera": { "letters": 648, "days": 90 }
```

`wear.mjs` tells you how many letters. `days` is the soonest the text could
ever be gone, however many people or bots come. It works by sharing out a
little wear each day. Once that is used up, touches show only to whoever made
them, so give a short or live text fewer days. If you edit the text later, give
it a new name: the old wear belongs to other letters. Then:

```sh
cd public/sandstone/server
npx wrangler deploy
```

Your text's address is the one it prints, plus `/ephemera`.

The same server can do the daily build. Give it your deploy hook:

```sh
npx wrangler secret put DEPLOY_HOOK
```

## One file, no site

```sh
node sandstone/wear.mjs page.html alone.html
```

`alone.html` has the font and script inside it. Open it from a disk, send it
to someone, keep it for years: it goes on wearing.

## What it can and cannot stop

- **Turning the clock back** does nothing. Clearing the browser's storage
  brings back text worn for that reader alone. Text worn for everyone goes
  back to how the page was last built, never earlier.
- **Copies.** Nothing can stop someone saving what they see today.
- **Half-worn letters** can be worked out from the page's source. A letter
  is only lost once it is sand and the page is built again.
- **An attack on the server** can use up each day's wear, no more. If it runs
  out of free requests (100,000 a day), sharing pauses until midnight UTC.
  The text stays up, and on the free plan there is no bill.

## Loose sand

Every font also has eight grains of sand, `U+E000` to `U+E007` (`grains` in
`manifest.json`). They are characters like any other: type them, scatter them,
or print thousands on a canvas, as the page's sandstorm does.

```html
<p style="font-family: 'Garamond Sandstone'">&#xE000;&#xE001;&#xE002;</p>
```

## React, Svelte and others

In Svelte, put the two lines in `<svelte:head>`. In React, keep the stylesheet
and load the script once the page is running:

```js
// in useEffect
const s = document.createElement('script');
s.type = 'module';
s.src = '/sandstone/sandstone.js';
document.head.append(s);
```

If your build turns Markdown into pages, wear the text there instead of running
`wear.mjs` afterwards. Then the framework's own JavaScript has only what is
left, too:

```js
import { wearHtml } from './static/sandstone/wear.mjs';
html = (await wearHtml(html, manifest)).html; // manifest.json, parsed
```

---

Bake a font from the command line: `npm run sandstone -- MyFont.ttf --out
my-site/public/sandstone`. Letters beyond plain English: `--chars "éüß"`.
How the stone weathers: [MODEL.md](MODEL.md).
