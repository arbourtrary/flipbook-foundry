// Font in, weathered font out. Split so the simulation (the slow part) can
// run per character in workers and the assembly runs once at the end.

import opentype from 'opentype.js';
import { simulateGlyph, DEFAULT_SIM, type SimOptions, type GlyphRun } from './simulate';
import { endings, type Ending } from './piles';
import { buildFonts, type Built, type CharFrames } from './font';
import { STONE } from './world';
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
	return { kinds: end.kinds.map((kind) => outline(sh, kind)), mound: outline(mound, end.final.kind) };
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
			]
		};
	});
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
		chars
	);
}
