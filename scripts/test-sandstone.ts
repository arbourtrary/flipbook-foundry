// What sandstone promises, engine and kit. Needs a font to weather:
//   tsx scripts/test-sandstone.ts [font]      (defaults to Cinzel from jsDelivr)
import { readFile } from 'node:fs/promises';
import opentype from 'opentype.js';
import { World, STONE, SAND, DEFAULT_WEATHER } from '../packages/sandstone/src/world.ts';
import { gridFor } from '../packages/sandstone/src/simulate.ts';
import { coverage, flatten, type Grid } from '../packages/sandstone/src/raster.ts';
import { trace } from '../packages/sandstone/src/trace.ts';
import { mulberry32 } from '../packages/sandstone/src/rng.ts';
import { DEFAULT_BAKE, glyphInputs, parseFont, weatherChar, assemble } from '../packages/sandstone/src/bake.ts';
import { PUA } from '../packages/sandstone/src/font.ts';
import type { Manifest } from '../packages/sandstone/src/font.ts';
import { letter, aged, goneFrom } from '../packages/sandstone/kit/sandstone.js';
import { wearText, wearHtml } from '../packages/sandstone/kit/wear.mjs';
import { take } from '../packages/sandstone/kit/server/worker.js';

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

	// 5. Sand: what stands where letters have gone.
	const m = built.manifest;
	const sd = m.sand!;
	const top = sd.tiles[0].length - 1;
	check(
		sd.tiles.every((row) => row.length === top + 1 && row.every((cp, k) => glyphOf(cp)?.advanceWidth === 2 ** k)) && sd.wide.every((row) => row.every((cp) => glyphOf(cp)?.advanceWidth === 2 ** top)),
		`strips of sand at ${sd.levels.length} heights, 2^0…2^${top} units wide`
	);
}

// 6. The kit, on a ready-made font.
{
	const dir = new URL('../static/sandstone/', import.meta.url);
	const m = JSON.parse(await readFile(new URL('garamond/manifest.json', dir), 'utf8')) as Manifest;
	const DAY = 86_400_000;
	const words = 'I met a traveller from an antique land, who said: Two vast and trunkless legs of stone stand in the desert.';
	const frames = (s: string) => Array.from(s, (c) => letter(c, m)).filter((l) => !!l).map((l) => l.frame / (l.frames.length - 1));

	let back = 0;
	for (let i = 0; i < 500; i++) for (let t = 0, was = 0; t <= 1; t += 0.01) {
		const w = aged(i, t);
		if (w < was) back++;
		was = w;
	}
	check(back === 0 && [...Array(500).keys()].every((i) => aged(i, 0) === 0 && aged(i, 1) === 1), 'time only wears: whole at the start, all sand by the end');
	check(Object.values(m.chars).every((f) => {
			const l = f.length > 1 && letter(String.fromCodePoint(f.at(-1)!), m);
			return !l || l.frame === l.frames.length - 1;
		}), 'every letter is seen to finish, full stops and commas too');

	// The page a build makes.
	const from = Date.parse('2026-01-01');
	const page = (attrs: string) => `<!doctype html><title>I met</title><p data-wear="time" data-from="2026-01-01" ${attrs}>${words.replace('traveller', '<em>traveller</em>')}</p><p>${'untouched'}</p>`;
	const at = (day: number) => wearHtml(page('data-days="100"'), m, { now: from + day * DAY });
	const [young, old, dead] = [await at(20), await at(80), await at(100)];
	const text = (html: string) => html.replace(/^.*?<p[^>]*>/s, '').replace(/<\/p>.*$/s, '').replace(/<[^>]+>/g, '');
	check(young.report[0].left === young.report[0].letters && old.report[0].left > 0 && old.report[0].left < old.report[0].letters && dead.report[0].left === 0, `a build takes letters off the page as they go (${young.report[0].left}, ${old.report[0].left}, ${dead.report[0].left} left)`);
	check(frames(text(dead.html)).length === 0 && !/[a-z]/i.test(text(dead.html)), 'nothing in a finished page names a letter');
	check(dead.html.includes('<p>untouched</p>') && dead.html.includes('<title>I met</title>'), 'the rest of the page is left alone');
	const gone = goneFrom(/data-gone="([^"]*)"/.exec(old.html)?.[1]);
	check(gone.size === old.report[0].letters - old.report[0].left && [...gone].every((i) => aged(i, 0.8) >= 1), 'the page says which letters have gone, so the rest keep their places');
	await wearHtml(old.html, m, { now: from }).then(() => check(false, 'worn twice'), () => check(true, 'a page already worn is refused, not worn twice'));
	const mine = '<p data-wear="touch">For you &amp; me</p><p data-wear="time">From today</p>';
	check((await wearHtml(mine, m, { now: from })).html === mine, 'text that wears for one reader is left whole');
	const hard = '<div data-wear="touch" data-shared="u"><p>One &lt;two&gt;<p>three<br/>four</div><p>after';
	const some = await wearHtml(hard, m, { wearOf: async () => [1, 1, 1, ...Array(14).fill(0)] });
	check(some.html.endsWith('&lt;two&gt;<p>three<br/>four</div><p>after') && some.html.includes('data-gone="0-2"'), 'entities, unclosed paragraphs and line breaks survive');
	await wearHtml(hard, m, { wearOf: async () => [0] }).then(() => check(false, 'a wrong count'), (e) => check(/"letters": 17/.test(e.message), 'a wrong letter count is refused, and says the right one'));

	// Sand must not give the words away: how many dictionary words fit each one's drift?
	const width = (s: string) => Array.from(wearText([s], m, () => 1).worn[0]).filter((c) => c !== '\u200b').reduce((a, c) => a + 2 ** Math.max(...sd2.map((row) => row.indexOf(c.codePointAt(0)!))), 0);
	const sd2 = m.sand!.tiles;
	const some2 = [...new Set((await readFile(new URL('../README.md', import.meta.url), 'utf8') + (await readFile(new URL('../CHANGELOG.md', import.meta.url), 'utf8'))).toLowerCase().match(/\b[a-z]{2,12}\b/g)!)];
	const by = new Map<string, number>();
	for (const w of some2) by.set(`${width(w)}:${w.length}`, (by.get(`${width(w)}:${w.length}`) ?? 0) + 1);
	const crowd = some2.map((w) => by.get(`${width(w)}:${w.length}`)!).sort((a, b) => a - b);
	check(crowd[crowd.length >> 1] >= 10, `a lone word's drift fits many words (${crowd[crowd.length >> 1]} of ${some2.length} at the median)`);

	// The server: numbers only go up, and never faster than a text's days allow.
	const cfg = { letters: 648, days: 90 };
	const all = Array.from({ length: 648 }, (_, i) => [i, 1]);
	let st = take(undefined, all, cfg, 0);
	let hours = 0;
	let fell = 0;
	while (st.wear.some((w) => w < 1 - 1e-9)) {
		const was = st.wear.slice();
		for (let bot = 0; bot < 20; bot++) st = take(st, all, cfg, hours * 3_600_000);
		if (st.wear.some((w, i) => w < was[i])) fell++;
		hours++;
	}
	check(Math.abs(hours / 24 - 90) < 0.5, `twenty bots asking for everything, every hour, take ${(hours / 24).toFixed(1)} days`);
	const bad = [[0, -1], [0, NaN], [-1, 1], [648, 1], [1.5, 1], ['__proto__', 1], [0], null, 'x', [0, '1e9'], [0, Infinity]];
	const after = take(take(undefined, [[0, 0.5]], cfg, 0), bad, cfg, 0);
	check(fell === 0 && after.wear.length === 648 && after.wear.every((w) => w >= 0 && w <= 1) && after.wear[0] >= 0.5, 'nothing sent can lower a number, add one or break one');
	check(take({ wear: Array(648).fill(0.2), left: 0, at: 0 }, [], { letters: 63, days: 90 }, 0).wear.length === 63, 'a text cut short still matches its page');
	check(take(st, [], cfg, -5 * DAY).wear.every((w) => w > 0.99) && take(undefined, { a: 1 }, cfg, 0).wear.every((w) => w === 0), 'a clock gone back, or nonsense, changes nothing');

	// The ready-made folder carries the kit as it is.
	const kit = new URL('../packages/sandstone/kit/', import.meta.url);
	const files = ['sandstone.js', 'wear.mjs', 'package.json', 'server/worker.js', 'server/wrangler.jsonc'];
	let stale = 0;
	for (const [f, base] of [...files.map((f) => [f, kit] as const), ['README.md', new URL('../packages/sandstone/', import.meta.url)] as const])
		if ((await readFile(new URL(`garamond/${f}`, dir), 'utf8').catch(() => '')) !== (await readFile(new URL(f, base), 'utf8'))) stale++;
	check(stale === 0, 'static/sandstone/garamond has the kit as it is (npm run sandstone:kit)');
}

if (failed) {
	console.log(`\n${failed} failed`);
	process.exit(1);
}
console.log('\nall passed');
