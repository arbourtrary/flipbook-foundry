# How the stone weathers

The physics behind the fonts. To use one, see [README.md](README.md).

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

**Storage.** Frame 0 of each letter keeps its own codepoint, so the font
installs and types like any other. Later frames are in Plane 15 private use.
The CSS splits the font by `unicode-range`, so a page downloads only the
letters it shows, plus the shared mounds and sand once. Fonts are TrueType:
the same outlines in CFF draw about a hundred times slower.

## Options

```sh
npm run sandstone -- MyFont.ttf --grain 64 --wind 0.5
npm run sandstone:sheet -- MyFont.ttf NATR --stress   # a contact sheet, stress in red
npx tsx scripts/test-sandstone.ts MyFont.ttf          # everything it promises
```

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
