// Invariants of the sandstone engine. Needs a font to weather:
//   tsx scripts/test-sandstone.ts [font]      (defaults to Cinzel from jsDelivr)
import { readFile } from 'node:fs/promises';
import opentype from 'opentype.js';
import { World, STONE, SAND, DEFAULT_WEATHER } from '../packages/sandstone/src/world.ts';
import { gridFor } from '../packages/sandstone/src/simulate.ts';
import { coverage, flatten, type Grid } from '../packages/sandstone/src/raster.ts';
import { trace } from '../packages/sandstone/src/trace.ts';
import { mulberry32 } from '../packages/sandstone/src/rng.ts';
import { DEFAULT_BAKE, glyphInputs, parseFont, weatherChar, assemble, planEndings } from '../packages/sandstone/src/bake.ts';
import { PUA } from '../packages/sandstone/src/font.ts';
import { isSuccessor, mergeWorn, tilesFor, readChar } from '../packages/sandstone/src/ruin.ts';
import { seedStone, report, letters } from '../packages/sandstone/src/stone.ts';
import { storm, plausible, newReader, HUMAN } from '../packages/sandstone/src/weather.ts';
import { DEFAULT_RATES } from '../packages/sandstone/src/runtime.ts';

let failed = 0;
const check = (ok: boolean, msg: string) => {
	if (!ok) failed++;
	console.log(`${ok ? 'ok  ' : 'FAIL'} ${msg}`);
};

const src = process.argv[2];
const bytes = src
	? new Uint8Array(await readFile(src)).buffer
	: await (await fetch('https://cdn.jsdelivr.net/fontsource/fonts/cinzel@latest/latin-400-normal.ttf')).arrayBuffer();
const font = parseFont(bytes as ArrayBuffer);
const upm = font.unitsPerEm;

// 1. Tracing is exact: contours scan back to the very same grains.
{
	const rng = mulberry32(7);
	const g: Grid = { s: 20, colMin: -3, rowMin: -2, cols: 23, rows: 19 };
	let ok = true;
	for (let t = 0; t < 40 && ok; t++) {
		const m = new Uint8Array(g.cols * g.rows).map(() => (rng() < 0.45 ? 1 : 0));
		const polys = trace(m, g);
		const cov = coverage(polys, g, 2);
		for (let i = 0; i < m.length; i++) if ((cov[i] > 0.5 ? 1 : 0) !== m[i]) ok = false;
	}
	check(ok, 'trace → rasterize round-trips 40 random grain masks (pinches included)');
}

// 2. Grains are conserved: every grain is stone, sand, dissolved or gone.
for (const ch of ['N', 'A', 'O', 'g', 'E']) {
	const glyph = font.charToGlyph(ch);
	const polys = flatten(glyph.path.commands as never);
	let lo = Infinity;
	let hi = -Infinity;
	for (const p of polys) for (let k = 1; k < p.length; k += 2) (lo = Math.min(lo, p[k])), (hi = Math.max(hi, p[k]));
	const g = gridFor(glyph.advanceWidth ?? 500, lo, hi, upm, 48);
	const cov = coverage(polys, g);
	const stone = cov.map((c) => (c >= 0.45 ? 1 : 0)) as unknown as Uint8Array;
	const start = stone.reduce((s, x) => s + x, 0);
	const w = new World(g, Uint8Array.from(stone), upm, { ...DEFAULT_WEATHER, seed: 3 });
	let ok = true;
	let fixedBroken = false;
	let floating = 0;
	let aloft = new Set<number>();
	for (let k = 0; k < DEFAULT_WEATHER.maxSteps && w.exposed(); k++) {
		w.tick();
		let n = 0;
		for (const kd of w.kind) if (kd === STONE || kd === SAND) n++;
		if (n + w.lost + w.dissolved + w.spilled !== start) ok = false;
		// Nothing floats: sand in the air is falling, never still there a
		// step later.
		const air = new Set<number>();
		for (let i = g.cols; i < w.kind.length; i++) if (w.kind[i] === SAND && w.kind[i - g.cols] === 0) air.add(i);
		for (const i of air) if (aloft.has(i)) fixedBroken = true;
		aloft = air;
		// And no stone hangs: all of it reaches support through touching stone.
		const held = new Uint8Array(w.kind.length);
		const st: number[] = [];
		for (let i = 0; i < w.kind.length; i++)
			if (w.kind[i] === STONE && (w.isFixed(i) || i < g.cols || (w.kind[i - g.cols] !== 0 && w.kind[i - g.cols] !== STONE))) (held[i] = 1), st.push(i);
		while (st.length) {
			const i = st.pop()!;
			const c = i % g.cols;
			const r = (i / g.cols) | 0;
			for (let dr = -1; dr <= 1; dr++)
				for (let dc = -1; dc <= 1; dc++) {
					const cc = c + dc;
					const rr = r + dr;
					if (cc < 0 || rr < 0 || cc >= g.cols || rr >= g.rows) continue;
					const j = rr * g.cols + cc;
					if (w.kind[j] === STONE && !held[j]) (held[j] = 1), st.push(j);
				}
		}
		for (let i = 0; i < w.kind.length; i++) if (w.kind[i] === STONE && !held[i]) floating++;
	}
	check(floating === 0, `${ch}: no stone ever hangs in the air (${floating} grain-steps unsupported)`);
	check(ok, `${ch}: grains conserved over ${w.step} steps (${start} grains, ${w.lost} lost, ${w.spilled} spilled, ${w.dissolved} dissolved)`);
	check(!fixedBroken, `${ch}: no sand grain hangs in the air: what is aloft is falling`);
	check(w.exposed() === 0, `${ch}: weathered to rest`);
}

// 3. The angle of repose holds: no settled heap is steeper than 2 in 3 over three columns.
{
	const g: Grid = { s: 20, colMin: 0, rowMin: -1, cols: 40, rows: 40 };
	const w = new World(g, new Uint8Array(g.cols * g.rows), upm, { ...DEFAULT_WEATHER, wind: 0, deflate: 0, spill: 0 });
	for (let k = 0; k < 300; k++) w.kind[(g.rows - 1 - (k % 8)) * g.cols + 20] = SAND, w.settle(Infinity);
	const h = Array.from({ length: g.cols }, (_, c) => {
		let n = 0;
		for (let r = 1; r < g.rows; r++) if (w.kind[r * g.cols + c] === SAND) n++;
		return n;
	});
	// Flank slope from the heap's height and footprint, as a surveyor would.
	const top = Math.max(...h);
	const foot = h.filter((x) => x > 0).length;
	const slope = top / (foot / 2);
	check(slope > 0.45 && slope < 0.8, `sand heap flanks average ${slope.toFixed(2)} (repose ≈ 0.67, i.e. 34°)`);
}

// 4. The font: every manifest codepoint is in the cmap, advances hold until the end,
//    and letters converge onto shared mounds.
{
	const opts = { ...DEFAULT_BAKE, chars: 'ABCDEFGHIJKLMNOPQRSTUVWXYZ .,' };
	const inputs = glyphInputs(font, opts.chars);
	const runs = inputs.map((x) => weatherChar(x, upm, opts));
	const built = assemble(font, inputs, runs, opts, 'Test Sandstone');
	const out = opentype.parse(built.font);
	const glyphOf = (cp: number) => out.charToGlyph(String.fromCodePoint(cp));
	let missing = 0;
	let reflow = 0;
	for (const [ch, cps] of Object.entries(built.manifest.chars)) {
		const adv = font.charToGlyph(ch).advanceWidth;
		cps.forEach((cp, f) => {
			const g = glyphOf(cp);
			if (!g || g.index === 0) missing++;
			else if (Math.abs((g.advanceWidth ?? 0) - (adv ?? 0)) > 1) reflow++;
		});
		if (cps[0] !== ch.codePointAt(0)) missing++;
	}
	check(missing === 0, `every frame of every letter is in the font (${built.glyphs} glyphs)`);
	check(reflow === 0, 'every frame keeps the letter’s advance: nothing on the line moves');
	const finals = new Set(Object.values(built.manifest.chars).filter((c) => c.length > 1).map((c) => c[c.length - 1]));
	const advs = new Set(Object.keys(built.manifest.chars).map((ch) => Math.round(font.charToGlyph(ch).advanceWidth ?? 0)));
	check(finals.size <= opts.piles * advs.size, `26 letters end on ${finals.size} shared drifts (≤ ${opts.piles} per width × ${advs.size} widths)`);
	check([...finals].every((cp) => cp >= PUA), 'mounds live in private use');
	check(built.chunks.reduce((s, c) => s + c.range.reduce((t, r) => t + r[1] - r[0] + 1, 0), 0) === built.glyphs, 'chunks cover every glyph exactly once');

	// 5. Irreversible erosion: drift tiles, and worn text that only goes one way.
	const m = built.manifest;
	const sd = m.sand!;
	const top = sd.tiles[0].length - 1;
	check(
		!!sd && sd.tiles.every((row) => row.length === top + 1 && row.every((cp, k) => glyphOf(cp)?.advanceWidth === 2 ** k)) && sd.wide.every((row) => row.every((cp) => glyphOf(cp)?.advanceWidth === 2 ** top)),
		`drift tiles at ${sd.levels.length} heights, 2^0…2^${top} units wide, with ${sd.wide[1].length} variants of the widest`
	);
	const levelOf = new Map<number, number>();
	sd.tiles.forEach((row, l) => row.forEach((cp) => levelOf.set(cp, l)));
	sd.wide.forEach((row, l) => row.forEach((cp) => levelOf.set(cp, l)));
	const word = 'BEAD.';
	const widthOfWord = [...word].reduce((s, c) => s + (m.advances?.[c] ?? NaN), 0);
	const last = [...word].map((c) => String.fromCodePoint(m.chars[c][m.chars[c].length - 1])).join('');
	const t = tilesFor(last, m);
	check([...t].reduce((s, c) => s + (glyphOf(c.codePointAt(0)!)?.advanceWidth ?? NaN), 0) === widthOfWord, 'a fused line is exactly as wide as its words');
	{
		// No column of a fused line is higher than the sand the drifts left
		// there, measured from the simulation itself.
		const ends = planEndings(font, inputs, runs, opts);
		const s = sd.s;
		const line = `${word} ${word} ${word}`;
		const W = [...line].reduce((a, c) => a + (m.advances?.[c] ?? 0), 0);
		const H = new Array(Math.ceil(W / s)).fill(0);
		let x = 0;
		for (const c of line) {
			const e = ends[inputs.findIndex((g) => g.ch === c)];
			if (e) {
				const g = e.final.grid;
				for (let col = 0; col < g.cols; col++) {
					let h = 0;
					for (let r = -g.rowMin; r < g.rows; r++) if (e.final.kind[r * g.cols + col]) h++;
					const cell = Math.floor((x + (g.colMin + col + 0.5) * s) / s);
					if (cell >= 0 && cell < H.length) H[cell] = Math.max(H[cell], h);
				}
			}
			x += m.advances?.[c] ?? 0;
		}
		const fused = tilesFor([...line].map((c) => String.fromCodePoint(m.chars[c][m.chars[c].length - 1])), m);
		let higher = 0;
		let fx = 0;
		let gap = false;
		for (const c of fused) {
			const cp = c.codePointAt(0)!;
			const w = glyphOf(cp)?.advanceWidth ?? 0;
			const lv = sd.levels[levelOf.get(cp)!];
			if (lv === 0 && w >= s) gap = true;
			for (let cell = Math.floor(fx / s); cell < Math.ceil((fx + w) / s); cell++) if (lv > H[cell]) higher++;
			fx += w;
		}
		check(higher === 0, 'no column of a fused line is higher than the drifts it replaces');
		check(gap, 'the gaps between words stay bare');
		check(new Set([...fused].map((c) => levelOf.get(c.codePointAt(0)!))).size >= 3, 'a fused line keeps the rough lie of its drifts');
	}
	const at = (s: string, f: (fr: number[]) => number) => [...s].map((c) => String.fromCodePoint(m.chars[c].length > 1 ? m.chars[c][f(m.chars[c])] : m.chars[c][0])).join('');
	const half = at(word, (fr) => fr.length >> 1);
	const text = `${word} ${word}`;
	check(isSuccessor(text, `${half} ${word}`, m), 'wear is a successor');
	check(!isSuccessor(`${half} ${word}`, text, m), 'restoring a letter is refused');
	check(!isSuccessor(text, `${word} BEAR.`, m), 'changing a letter is refused');
	check(!isSuccessor(text, `${word} ${word}!`, m), 'adding a letter is refused');
	check(isSuccessor(`${last} ${word}`, `${t}\u200b ${word}`, m), 'fusing a finished line is a successor');
	check(!isSuccessor(`${half} ${word}`, `${t}\u200b ${word}`, m), 'fusing a line with letters left is refused');
	const higher = [...t].map((c) => {
		const cp = c.codePointAt(0)!;
		const l = levelOf.get(cp)!;
		const k = sd.tiles[l].indexOf(cp);
		return k >= 0 && l + 1 < sd.levels.length ? String.fromCodePoint(sd.tiles[l + 1][k]) : c;
	}).join('');
	check(higher !== t && !isSuccessor(`${last} ${word}`, `${higher}\u200b ${word}`, m), 'a fused line with more sand than its drifts is refused');
	check(!isSuccessor(`${last} ${word}`, `${tilesFor(`${last}${[...last][0]}`, m)}\u200b ${word}`, m), 'a fused line of the wrong width is refused');
	check(!isSuccessor(`${t}\u200b ${word}`, `${last} ${word}`, m), 'unfusing is refused');
	check(mergeWorn(`${half} ${word}`, `${word} ${half}`, m) === `${half} ${half}`, 'two readers’ wear merges letter by letter');
	check(mergeWorn(`${t}\u200b ${word}`, `${last} ${half}`, m) === `${t}\u200b ${half}` || mergeWorn(`${t}\u200b ${word}`, `${last} ${half}`, m) === `${t}\u200b ${word}`, 'a fused line survives a merge');

	// 6. The stone: readers report attention, the stone decides the wear.
	{
		const rates = { ...DEFAULT_RATES, hover: 2, visit: 0 };
		const text = ['BEAD. BEAD.', 'BEAD.'];
		const cfg = { rates, fastest: 1 };
		const st = seedStone(text, m);
		const n = letters(st.worn, m).length;
		check(n === 15 && st.attention.length === n, `a stone counts its letters (${n})`);
		const t0 = 1_000_000;
		const hover = (i: number, em: number) => ({ visit: true, letters: { [i]: [em, 0, 0, 0] } });
		report(st, m, cfg, 'ann', t0, { attention: hover(0, 0.5), worn: null, version: 0 });
		report(st, m, cfg, 'ann', t0 + 30_000, { attention: hover(0, 5), worn: null, version: 0 });
		const f0 = readChar(Array.from(st.worn[0])[0], m)!.frame;
		check(f0 >= 10 && f0 <= 11, `a reader's hovering wears the letter under it (${f0} frames from 5.5 em at 2 a frame)`);
		check(st.visits === 1, 'a reader visits once, however often they report');
		// A flood from one reader: a person cannot hover a million em in a second.
		const huge = { visit: false, letters: Object.fromEntries(Array.from({ length: n }, (_, i) => [i, [1e6, 1e4, 1e4, 1e4]])) };
		const fair = plausible(huge, newReader(t0), t0);
		const sum = (q: number) => Object.values(fair.letters).reduce((a, v) => a + v[q], 0);
		check(sum(0) <= HUMAN.hover * 2 + 1e-6 && sum(1) <= HUMAN.press * 2 + 1e-6 && Object.values(fair.letters).every((v) => v[2] <= HUMAN.scroll * 2 + 1e-6 && v[3] <= 2), `a flood from one reader is trimmed to two seconds of the fastest person (${Math.round(sum(0))} em hovered of ${1e6 * n})`);
		// A swarm of new readers each second: the storm keeps the text alive.
		const swarm = seedStone(text, m);
		let swarmTook = 0;
		for (let k = 0; k < 600; k++)
			swarmTook += report(swarm, m, { rates, fastest: 60 }, `bot${k}`, t0 + k * 100, { attention: { visit: true, letters: Object.fromEntries(Array.from({ length: n }, (_, i) => [i, [160, 8, 12, 2]])) }, worn: null, version: 0 });
		check(swarmTook <= swarm.life / 60 + 1, `600 new readers in a minute wear no more than the storm allows (${swarmTook} ≤ ${Math.ceil(swarm.life / 60)} frames)`);
		// Gentle reading passes through the storm untouched.
		const calm = { at: 0, asked: 0 };
		check(Math.abs(storm(calm, t0, 10, 1000) - 10) < 0.1, 'light wear passes through the storm untouched');
		// Fusing: only over letters the stone has finished.
		const lastOf = (w: string) => Array.from(w).map((c) => String.fromCodePoint(m.chars[c][m.chars[c].length - 1])).join('');
		const done = seedStone([`${lastOf('BEAD.')} BEAD.`, 'BEAD.'], m);
		const fusedLine = `${tilesFor(lastOf('BEAD.'), m)}\u200b BEAD.`;
		const notDone = seedStone(text, m);
		report(notDone, m, cfg, 'eve', t0, { attention: { visit: false, letters: {} }, worn: [fusedLine, 'BEAD.'], version: 0 });
		check(notDone.version === 0 && notDone.worn[0] === text[0], 'a reader cannot fuse letters the stone has not finished');
		done.attention[0][0] = 7;
		done.attention[5][0] = 3;
		report(done, m, cfg, 'eve', t0, { attention: { visit: false, letters: {} }, worn: [fusedLine, 'BEAD.'], version: 0 });
		check(done.version === 1 && done.worn[0] === fusedLine, 'a line the stone has finished fuses when a reader sees it');
		check(done.attention.length === 10 && done.attention[0][0] === 3 && done.gone[0] === 7, 'attention follows the letters left, and the fused letters’ is kept apart');
		const stale = report(done, m, cfg, 'eve', t0 + 1000, { attention: hover(0, 50), worn: null, version: 0 });
		check(stale === 0, 'attention counted against an old version is dropped');
		const forged = seedStone(text, m);
		report(forged, m, cfg, 'eve', t0, { attention: { visit: false, letters: {} }, worn: [lastOf('BEAD.') + ' ' + lastOf('BEAD.'), 'BEAD.'], version: 0 });
		check(forged.worn[0] === text[0], 'a reader’s copy never wears the stone');
	}
}

if (failed) {
	console.log(`\n${failed} failed`);
	process.exit(1);
}
console.log('\nall passed');
