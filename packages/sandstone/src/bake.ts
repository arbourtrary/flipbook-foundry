// Font in, weathered font out. Split so the simulation (the slow part) can
// run per character in workers and the assembly runs once at the end.

import opentype from 'opentype.js';
import { simulateGlyph, gridFor, DEFAULT_SIM, type SimOptions, type GlyphRun } from './simulate';
import { endings, heights, type Ending } from './piles';
import { buildFonts, type Built, type CharFrames, type TileShape } from './font';
import { SAND, STONE } from './world';
import { shaper, outline } from './render';
import type { Contour } from './trace';
import { hashSeed } from './rng';
import type { PathCommand } from './raster';

export interface BakeOptions extends SimOptions {
	/** Characters to weather. */
	chars: string;
	/** Frames from the last stone to the shared mound. */
	ending: number;
	/** Distinct mound masses. Fewer means more letters end identical. */
	piles: number;
	/** Width classes for the last mound (proportional fonts need a few). */
	/** Outline samples per grain edge: higher is smoother and larger. */
	smooth: number;
}

export const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('');

export const DEFAULT_BAKE: BakeOptions = { ...DEFAULT_SIM, chars: ASCII, ending: 12, piles: 4, smooth: 2 };

export interface GlyphInput {
	ch: string;
	cmds: PathCommand[];
	advance: number;
}

export function parseFont(bytes: ArrayBuffer): opentype.Font {
	return opentype.parse(bytes);
}

export function glyphInputs(font: opentype.Font, chars: string): GlyphInput[] {
	const seen = new Set<string>();
	const out: GlyphInput[] = [];
	for (const ch of chars) {
		if (seen.has(ch)) continue;
		seen.add(ch);
		const g = font.charToGlyph(ch);
		if (!g || (g.index === 0 && ch !== ' ')) continue;
		out.push({ ch, cmds: (g.path?.commands ?? []) as PathCommand[], advance: g.advanceWidth ?? font.unitsPerEm / 2 });
	}
	return out;
}

export function weatherChar(input: GlyphInput, upm: number, opts: SimOptions): GlyphRun | null {
	return simulateGlyph(input.cmds, input.advance, upm, {
		...opts,
		weather: { ...opts.weather, seed: hashSeed(opts.weather.seed, input.ch) }
	});
}

export function shaperFor(input: GlyphInput, run: GlyphRun, smooth: number) {
	const first = run.frames[0];
	return shaper(run.grid, smooth, input.cmds, first.map((k) => (k === STONE ? 1 : 0)));
}

/** Outlines for a run's frames after the first, in the same worker that weathered it. */
export function renderRun(input: GlyphInput, run: GlyphRun, smooth: number): GlyphRun {
	const sh = shaperFor(input, run, smooth);
	run.outlines = run.frames.slice(1).map((kind) => outline(sh, kind));
	return run;
}

export function familyName(font: opentype.Font): string {
	const n = font.names as unknown as Record<string, Record<string, string>>;
	const fam = n.fontFamily?.en ?? n.preferredFamily?.en ?? 'Font';
	return `${fam} Sandstone`;
}

/** Every character's way from its last stone to a shared drift, aligned with `inputs`; null where it has no run. */
export function planEndings(font: opentype.Font, inputs: GlyphInput[], runs: (GlyphRun | null)[], opts: BakeOptions): (Ending | null)[] {
	const live = inputs.map((x, i) => ({ x, run: runs[i], i })).filter((e) => e.run) as { x: GlyphInput; run: GlyphRun; i: number }[];
	const ends = endings(
		live.map((e) => ({ grid: e.run.grid, last: e.run.frames[e.run.frames.length - 1], advance: e.x.advance })),
		opts.piles,
		opts.ending,
		font.unitsPerEm,
		opts.grain
	);
	const out: (Ending | null)[] = inputs.map(() => null);
	live.forEach((e, k) => (out[e.i] = ends[k]));
	return out;
}

export interface EndOutlines {
	kinds: Contour[][];
	mound: Contour[];
}

/**
 * Outlines of a character's ending: independent of every other character
 * once the endings are planned, so workers can draw them in parallel.
 */
export function renderEnding(input: GlyphInput, run: Pick<GlyphRun, 'grid' | 'frames'>, end: Ending, smooth: number): EndOutlines {
	const sh = shaperFor(input, run as GlyphRun, smooth);
	const mound = shaper(end.final.grid, smooth, null, null);
	return {
		kinds: end.kinds.map((kind) => outline(sh, kind)),
		mound: outline(mound, end.final.kind)
	};
}

/**
 * The fonts. Endings are planned and drawn here unless given, already
 * drawn, as `pre` (aligned with `inputs`).
 */
export function assemble(
	font: opentype.Font,
	inputs: GlyphInput[],
	runs: (GlyphRun | null)[],
	opts: BakeOptions,
	family = familyName(font),
	pre?: { ends: (Ending | null)[]; drawn: (EndOutlines | null)[] }
): Built {
	const ends = pre?.ends ?? planEndings(font, inputs, runs, opts);
	const chars: CharFrames[] = inputs.map((x, i) => {
		const run = runs[i];
		const end = ends[i];
		if (!run || !end) return { ch: x.ch, frames: [{ contours: [], advance: x.advance }] };
		const drawn = pre?.drawn[i] ?? renderEnding(x, run, end, opts.smooth);
		const sh = run.outlines ? null : shaperFor(x, run, opts.smooth);
		return {
			ch: x.ch,
			frames: [
				{ contours: [], cmds: x.cmds, advance: x.advance },
				...(run.outlines ?? run.frames.slice(1).map((kind) => outline(sh!, kind))).map((contours) => ({ contours, advance: x.advance })),
				...drawn.kinds.map((contours) => ({ contours, advance: x.advance })),
				{ contours: drawn.mound, advance: end.final.advance }
			],
			sand: { colMin: end.final.grid.colMin, s: end.final.grid.s, h: heights(end.final.kind.map((k) => (k ? 1 : 0)), end.final.grid) }
		};
	});
	// What fused lines are spelt from: strips of sand at a few heights.
	const tiles = driftTiles(font.unitsPerEm, opts.grain, opts.smooth);
	const grainWidth = Math.max(1, Math.round(font.unitsPerEm / opts.grain));
	const os2 = (font.tables as Record<string, Record<string, number>>).os2;
	const hhea = (font.tables as Record<string, Record<string, number>>).hhea;
	const names = font.names as unknown as Record<string, Record<string, string>>;
	return buildFonts(
		{
			family,
			upm: font.unitsPerEm,
			ascender: hhea?.ascender ?? os2?.sTypoAscender ?? font.ascender,
			descender: hhea?.descender ?? os2?.sTypoDescender ?? font.descender,
			copyright: names.copyright?.en,
			license: names.license?.en
		},
		chars,
		tiles,
		SAND_LEVELS,
		grainWidth
	);
}

/**
 * Heights in grains a fused line's sand keeps: each stretch of it drops to
 * the highest of these at or below the lowest sand around it, so fusing
 * only ever takes sand away, and a drift's exact shape is lost with its
 * letters.
 */
export const SAND_LEVELS = [0, 1, 2, 3, 4, 5, 6, 8, 10, 13, 17, 22, 28, 35];
/** Variants of each level's widest strip. */
const WIDE_VARIANTS = 3;

/**
 * The drift tiles: at each level, strips 2^k units wide for k up to about
 * half an em (small enough that browsers keep each as a bitmap), and
 * variants of the widest. Level 0 is bare ground, for word gaps.
 */
export function driftTiles(upm: number, grain: number, smooth: number): TileShape[] {
	let top = 0;
	while (2 ** (top + 1) <= upm * 0.6) top++;
	const out: TileShape[] = [];
	SAND_LEVELS.forEach((h, level) => {
		for (let k = 0; k <= top; k++) out.push(strip(2 ** k, h, level, 0, upm, grain, smooth));
		for (let v = 1; v < WIDE_VARIANTS; v++) out.push(strip(2 ** top, h, level, v, upm, grain, smooth));
	});
	return out;
}

function strip(width: number, h: number, level: number, variant: number, upm: number, grain: number, smooth: number): TileShape {
	if (!h) return { width, level, variant, contours: [] };
	const s = Math.max(1, Math.round(upm / grain));
	const g = gridFor(width, 0, (h + 6) * s, upm, grain);
	const { cols, rows } = g;
	const r0 = -g.rowMin;
	const kind = new Uint8Array(cols * rows);
	for (let c = 0; c < cols; c++) {
		// Wind-pocked: a grain or two lower here and there, never higher.
		const u = mix(hashSeed('pock', level, width, variant, c)) / 4294967296;
		const hc = Math.max(1, h - (u < 0.12 ? 2 : u < 0.4 ? 1 : 0));
		for (let r = r0; r < r0 + hc && r < rows; r++) kind[r * cols + c] = SAND;
	}
	// A little thinner than the sand it replaces: its grains fall in other
	// places than the drifts' did, so it keeps fewer of them.
	const contours = outline(shaper(g, smooth, null, null), kind)
		.filter((_, k) => mix(hashSeed('thin', level, width, variant, k)) / 4294967296 >= THIN)
		.map((c) => clipX(c, 0, width))
		.filter((c) => c.length >= 6);
	return { width, level, variant, contours };
}

/** A well-spread 32-bit hash of a 32-bit one. */
function mix(x: number): number {
	x = Math.imul(x ^ (x >>> 16), 0x7feb352d);
	x = Math.imul(x ^ (x >>> 15), 0x846ca68b);
	return (x ^ (x >>> 16)) >>> 0;
}

/** Share of grains a fused line drops from the floor it replaces. */
const THIN = 0;

/** A contour cut to lo ≤ x ≤ hi (Sutherland–Hodgman, both sides). */
function clipX(c: Contour, lo: number, hi: number): Contour {
	const side = (pts: number[], keep: (x: number) => boolean, at: number) => {
		const out: number[] = [];
		const n = pts.length / 2;
		for (let i = 0; i < n; i++) {
			const ax = pts[i * 2];
			const ay = pts[i * 2 + 1];
			const bx = pts[((i + 1) % n) * 2];
			const by = pts[((i + 1) % n) * 2 + 1];
			const ia = keep(ax);
			const ib = keep(bx);
			if (ia) out.push(ax, ay);
			if (ia !== ib) out.push(at, Math.round(ay + ((by - ay) * (at - ax)) / (bx - ax)));
		}
		return out;
	};
	return side(side(c, (x) => x >= lo, lo), (x) => x <= hi, hi);
}
