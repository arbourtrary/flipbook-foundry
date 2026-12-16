# Sandstone

Weathers any font into sandstone. Every letter is carved from cemented
grains and stood on bedrock. A physics simulation wears it down, frame by
frame, until it is a heap of sand. The frames are baked into a font, and
at runtime the reader's pointer is the weather: wherever it travels, the
letters under it wear.

Near the end the wind flattens every heap into a low drift. A letter never
changes width, so nothing on the line moves sideways as it wears. Letters
of the same width whose sand weighs about the same end on the same glyph
and the same codepoint, so on screen the text is gone; out of the DOM, a
letter whose width is unique in the font can still be told by its drift.

```sh
npm run sandstone -- MyFont.ttf --out build/my-font     # fonts, CSS, manifest
npm run sandstone:sheet -- MyFont.ttf NATR --stress      # contact sheet, stress in red
npx tsx scripts/test-sandstone.ts MyFont.ttf             # invariants
```

The web app at `/sandstone` does the same in the browser: drop a font,
tune it, trample the sample, then download a zip.

## In a Svelte page

```svelte
<script>
	import { Sandstone } from '@flipbook-foundry/sandstone/svelte';
</script>

<Sandstone font="/sandstone/garamond">
	<h1>Ozymandias</h1>
	<p>I met a traveller from an antique land…</p>
</Sandstone>
```

`font` is a folder the baker made. The component loads its stylesheet and
manifest, sets the text in it, and wears it as people point, double-click,
scroll and look. Wear is kept in each reader's browser, and every tab of
theirs follows along live. Add `irreversible` and finished lines fuse into
drifts for good. Add `rates={{ hover: 2 }}` to change how fast. See it all
at `/sandstone/demo`.

## One text, worn by everyone

`shared` hands the text to a stone (stone.ts): the one copy, kept where
you choose, which readers wear together. Changes crumble into every open
page a frame at a time, and lines others fused cross-fade in.

A stone is built so that nobody can wreck it:

- **Readers never write the text.** They report attention: how far their
  pointer travelled over each letter, where they clicked, how far they
  scrolled, how long each letter was on screen. The stone turns that into
  wear at its own rates. A reader can also propose fusing a line, which the
  stone takes only over letters it has already worn to sand itself.
- **Attention is checked against a person.** No reader's totals outrun
  what the fastest hands could do in the time they have been there (80 em
  of pointer travel, 4 double-clicks and 6 screens of scrolling a second),
  and no letter is on screen longer than the time since they last said.
  Too much is scaled down, never refused.
- **A storm has a ceiling, not a cliff.** However many readers or bots
  arrive, the whole text wears no faster than `fastest` minutes would
  allow. Light wear passes untouched; as a minute's wear nears the
  ceiling, each further frame counts for less, smoothly. Readers slow
  their own wear to match, so what they see is what everyone sees.
- **Failing means freezing.** If the stone cannot be reached, pages stop
  wearing it. Nothing a reader sends can restore, add or swap a letter.

Deploy one with [worker/](worker/README.md), free on Cloudflare, and pass
its address: `shared="https://…/s/ozymandias"`. On top of the rules above
it signs each reader a pass bound to their address and arrival time,
accepts only your site, caps bodies, rate-limits each address, and counts
a crowd of new readers from one address as one.

`localStone(key, manifest, config)` runs the same rules in the browser,
with each tab a reader, for trying it out (the demo's "Everyone").

## Ephemeral text

Set text in a baked font and it wears away as people use the page. How
fast, from what, and whose wear counts are all yours to decide.

```html
<link rel="stylesheet" href="sandstone.css" />
<p id="poem" style="font-family: 'My Font Sandstone'">Round the decay…</p>
```

```js
import { erode, localStore } from '@flipbook-foundry/sandstone';
import manifest from './manifest.json';

const poem = erode(document.getElementById('poem'), {
  manifest,
  rates: { hover: 1, press: 8, scroll: 0.6, time: 0, visit: 0 },
  store: localStore(),          // the default: wear stays with this reader
  onChange: (e) => console.log(e.cause, e.progress, e.legible)
});
```

**Rates** are frames of wear (a letter has about 40):

| rate | wears | default |
| --- | --- | --- |
| `hover` | the letter under the pointer, per em travelled | 1 |
| `press` | a double-clicked letter, and its neighbours more softly | 8 |
| `scroll` | every letter in view, per viewport height scrolled | 0.6 |
| `time` | every letter in view, per second on screen | 0 |
| `visit` | every letter, once per page load | 0 |
| `spread` | share of hover and press wear that reaches neighbours | 0.15 |

Change them live with `poem.setRates({…})`.

**Stores** decide whose wear it is. Wear only grows, so a store adds up
deltas from each reader and never loses anyone's wear to a race:

- `localStore()`: one reader, across visits and tabs.
- `memoryStore()`: nobody; every visit starts as whole stone.
- `httpStore('/api/wear')`: everyone. GET `/api/wear/:text` returns the
  wear; POST takes a save, which the server folds in with `accumulate`:
  ```js
  import { accumulate } from '@flipbook-foundry/sandstone';
  app.post('/api/wear/:text', async (req, res) => {
    await db.put(req.params.text, accumulate(await db.get(req.params.text), req.body));
    res.end();
  });
  ```
- Your own: any `{ load, save, subscribe?, clear? }`, e.g. Supabase or
  Firebase, with `subscribe` pushing others' wear live.

With `rates: { visit: 0.004 }` and a shared store, each visit wears every
letter by a 10,000th of its life: after 10,000 visitors the text is sand.

**Unrecoverable.** A page that holds the original text can always show it
again. To make loss real, render the worn text on the server with
`wornText(text, wear, manifest)` and send only that, never the original.
By default screen readers keep the original words; `forget: true` lets
them go too.

**Driving it yourself:** `step(x, y, frames)`, `add(i, frames)`,
`age(frames)`, `wearTo(t)` (a scrubber, both ways), `merge(wear)`,
`state()`, `progress()`, `legible()`, `reset()`, `destroy()`.

### React and Svelte

```jsx
import { Erode, useErode } from '@flipbook-foundry/sandstone/react';

<Erode as="h1" manifest={manifest} rates={{ press: 20 }}>Ozymandias</Erode>

const { ref, progress, legible, eroded } = useErode({ manifest });
<p ref={ref}>Look on my works, ye Mighty, and despair!</p>
```

```svelte
<script>import { erosion } from '@flipbook-foundry/sandstone/svelte';</script>
<p use:erosion={{ manifest }}>Nothing beside remains.</p>
```

### Irreversible erosion (optional)

By default the original text stays in the page and the store keeps only
wear figures: erosion is something readers see, not something done to the
text. And it is never quite gone. Until a letter reaches its end, its
private-use codepoint names it through the manifest; at the end, each
letter keeps its own width, and in a proportional font most widths belong
to one letter. A worn-out paragraph in EB Garamond still decodes to the
right dictionary word nearly every time.

Two options make it final.

`irreversible: true` fuses each line, once every letter on it is gone, into
one drift spelt from the font's drift tiles: strips of sand at a few
heights, 2^k units wide. Column by column the line's sand drops to the
highest step at or below the lowest sand around it, and short bumps wear
down to their neighbours, so fusing only ever takes sand away (about a
fifth of it) and never puts any where there was less. The letters leave
the page. What is left keeps the rough lie of the drifts and the gaps
between words, so word lengths stay readable and the drifts' coarse shape
still hints at the letters' widths; the letters themselves, and which drift
was which, are gone. Lines do not move: the drift is exactly as wide as the
words were, and breaks only where they did.

`keep` makes the worn text itself the only copy. It is loaded first,
replaces what the page shipped, and is overwritten as the text wears: read,
merge with whatever other readers did meanwhile, write. A store is two
functions:

```ts
import { erode, isSuccessorAll } from 'sandstone';

erode(article, {
	manifest,
	irreversible: true,
	rates: { visit: 76 / 10_000, hover: 0.05, press: 0.5, scroll: 0.02 },
	keep: {
		load: () => fetch(url).then((r) => (r.ok ? r.json() : null)),
		save: (worn) => fetch(url, { method: 'PUT', body: JSON.stringify(worn) })
	}
});

// On the server, before every overwrite (sandstone/ruin has no DOM):
if (!isSuccessorAll(stored, incoming, manifest)) return new Response(null, { status: 409 });
```

`isSuccessor` accepts a write only if every letter is the same letter at
the same frame or a later one, nothing else changed, and every newly fused
line is exactly the drift its finished letters fuse into. Nobody with the write
URL can restore a letter, change one or add one; at most they can wear the
text further, which anyone can do by reading it.

For it to be unrecoverable, the original must not be anywhere else: not in
the page's HTML (render a placeholder; the store's copy replaces it), not
in a feed, and not in the repository. Seed the store once yourself (an
empty store takes the first text it is sent) and keep the source out of
git. `keep` implies `forget`: screen readers get the worn text too.
Elements with markup inside (links, emphasis) are kept text node by text
node; if the page's structure changes, the stored copy no longer fits it,
and the page neither shows it nor overwrites it.

A letter is worn out after `frames + ending` frames (76 by default), so
`visit: 76 / N` wears a text away in about N visits: letters vary in
hardness, so the first go at about 0.77 N and the last at about 1.4 N.

### Speed

Each letter is its own text node set in the weathered font: changing one
reshapes only that letter, and the browser caches its glyph after the
first time. The fonts are TrueType, which browsers draw in a few
microseconds per glyph; the same outlines in CFF cost about half a
millisecond each. A governor watches the frame rate and limits how many
letters change per frame, touched letters first. Worn dashes and hyphens
are private-use letters and so no longer places a line may break: the
original break opportunities are measured once and kept with zero-width
spaces, so lines never rewrap.

Frame 0 of each letter keeps its own codepoint, so the `.ttf` installs and
types like any font. Later frames are in Plane 15 private use. The CSS
splits the font by `unicode-range`, so a page downloads only the letters
it shows, plus the shared mounds and drift tiles once.

## The model

`world.ts` runs one step per slice of weathering time:

1. **Weathering.** Cement dissolves where stone meets air. The rate grows
   with the number of exposed faces, so corners go first, and a softened
   rind follows the surface inwards. Saltation abrasion and salt peak about
   0.3 m above the ground, which undercuts letters into pedestals and
   mushroom rocks. The windward face wears faster than the lee, bedding
   planes leave some strata harder than others, and buried footings
   dissolve slowly into the ground.
2. **Trampling.** Random kicks on exposed grains: a point load for this
   step's statics, plus local abrasion.
3. **Statics** (`lattice.ts`). Each bonded piece is a Born-model spring
   lattice (normal and shear springs between all eight neighbours), loaded
   by its own weight, the sand resting on it and any kicks. K u = f is
   solved with warm-started preconditioned conjugate gradients. Bonds fail
   on tension, Mohr–Coulomb shear or crushing, worst first, re-solving
   between breaks, until the piece holds or splits.
4. **Collapse.** Unsupported pieces fall as rigid bodies. A piece balanced
   past its footing topples about the edge. Landings crack bonds in
   proportion to the height of the fall.
5. **Sand.** Loose grains fall, then run down any slope steeper than
   2 in 3 (≈ 34°, the angle of repose of dry sand), and the wind drifts
   surface grains downwind.

**Drawing.** Grains are only the simulation's unit; nothing is drawn as a
grid (`render.ts`). Frame 0 is the font's own outline. Later frames are the
0.5 isoline of a field sampled 4× finer than the grains: the original
coverage, carved by a Gaussian-blurred map of the grains that are gone and
held only where original stone still stands, plus blurred sand. Untouched
edges keep the designer's curves; erosion reads as rounded pits; sand as
soft heaps.

Strength scales physically: a bond carries σₜ / (ρ g d) grain weights, so
a taller letter (larger grains) fails sooner under its own weight. The
defaults describe a firm sandstone (0.45 MPa, 1.2 m em) that wears slender before it breaks. Frames are
spaced by visible change, not by time, so each one moves about the same
number of grains.

## Options

| | default | |
|---|---|---|
| `grain` | 96 | grains per em |
| `frames` | 64 | frames from intact to the last stone |
| `smooth` | 2 | outline samples per grain: smoother, larger fonts |
| `ending` | 12 | frames from the last stone to the flat drift |
| `piles` | 4 | mound masses; fewer makes the text unreadable sooner |
| `heightM` | 1.2 | metres per em |
| `tensileMPa` | 0.45 | cement strength |
| `wind` | 0.35 | −1…1, signed direction |
| `trample` | 0.5 | how often and how hard the kicks land |
| `strata` | 0.6 | bedding contrast |
| `gradual` | on | wear from tips and edges; nothing bigger than `crumb` breaks off at once. Off: brittle fracture and rigid falls |
| `crumb` | 3 | largest piece, in grains, that may come away in one step; crumbs fall as sand you can see, never blown away |
| `loadMax` | 4 | gradual wear's stand-in for statics: overhangs wear up to this much faster at their far ends, hairline masts at their tops, so they go before solid stumps |
| `pace` | 0.006 | most stone that may turn to sand in one step: this share of the letter, or 4× it of what still stands, whichever is less |
| `quality` (CLI) | 10 | Brotli quality for the woff2 files; 11 is ~4% smaller and ~4× slower |
