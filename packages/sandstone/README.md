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

### Speed

Weathered glyphs are heavy (dozens of grain contours each), and browsers
only cache glyphs as bitmaps up to about 256 device pixels: bigger text is
drawn as paths on every paint, and changing a letter repaints its whole
paragraph. So by default the text is left alone, invisible but still there
for layout, selection and screen readers, and a canvas paints each
letter's current frame from a bitmap made once per glyph and size. A frame
costs the same at any size. `paint: 'text'` swaps the characters in the
text instead; it is slower at large sizes and lets lines rewrap, because a
worn comma or dash is no longer a place a line may break.

Frame 0 of each letter keeps its own codepoint, so the `.ttf` installs and
types like any font. Later frames are in Plane 15 private use. The CSS
splits the font by `unicode-range`, so a page downloads only the letters
it shows, plus the shared mounds once.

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
