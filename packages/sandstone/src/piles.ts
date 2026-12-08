// The ending. Once the stone is down, the wind keeps working the sand. It
// fills the hollows, rounds the heaps and carries some of it off, so every
// heap drifts toward the same low mound whatever letter it used to be. The
// mounds are binned by mass: letters of the same width whose heaps fall in
// the same bin end on one identical glyph, and from there the text cannot
// be read back.

import type { Grid } from './raster';
import { filled, gridFor } from './simulate';
import { SAND, World, DEFAULT_WEATHER } from './world';
import { mulberry32, hashSeed, gauss } from './rng';

export interface Ending {
	/** Mass bin each character's last heap was put in. */
	bin: number;
	/** Grain kinds per frame on the character's own grid, before the last. */
	kinds: Uint8Array[];
	/** The shared mound: its own grid and the width class's advance. */
	final: { kind: Uint8Array; grid: Grid; advance: number };
}

/** Column heights of filled cells above the ground (hollows compacted out). */
export function heights(mask: Uint8Array, g: Grid): number[] {
	const r0 = -g.rowMin;
	const h = new Array(g.cols).fill(0);
	for (let r = r0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) h[c] += mask[r * g.cols + c];
	return h;
}

/** Integer heights summing exactly to `mass`, as near `want` as possible. */
function quantise(want: number[], mass: number): number[] {
	const sum = want.reduce((s, x) => s + x, 0) || 1;
	const scaled = want.map((x) => (x * mass) / sum);
	const out = scaled.map(Math.floor);
	let left = mass - out.reduce((s, x) => s + x, 0);
	const order = scaled.map((x, i) => [x - Math.floor(x), i] as const).sort((a, b) => b[0] - a[0] || a[1] - b[1]);
	for (let k = 0; left > 0 && k < order.length; k++, left--) out[order[k][1]]++;
	return out;
}

/**
 * A heap as the wind leaves it: `mass` grains poured around `centre` and let
 * settle with the same grain physics as the letters, so no two mound shapes
 * are drawn by hand. Seeded by the mass and grid, so every letter that ends
 * in the same bin gets the very same heap.
 */
export function mound(g: Grid, centre: number, mass: number): number[] {
	const w = new World(g, new Uint8Array(g.cols * g.rows), 1000, { ...DEFAULT_WEATHER, gradual: false, spill: 0, deflate: 0, wind: 0, seed: hashSeed('mound', g.cols, g.colMin, mass) });
	const rng = mulberry32(hashSeed('pour', g.cols, g.colMin, mass));
	const top = g.rows - 1;
	const spread = Math.max(1, Math.sqrt(mass) * 0.25);
	for (let k = 0; k < mass; k++) {
		const c = Math.max(0, Math.min(g.cols - 1, Math.round(centre - 0.5 + gauss(rng) * spread)));
		w.kind[top * g.cols + c] = SAND;
		w.settle();
	}
	const h = new Array(g.cols).fill(0);
	const r0 = -g.rowMin;
	for (let r = r0; r < g.rows; r++) for (let c = 0; c < g.cols; c++) if (w.kind[r * g.cols + c] === SAND) h[c]++;
	return h;
}

/** Sand to height h[c] above the ground, over whatever footing is left. */
function kindOf(h: number[], g: Grid, footing: Uint8Array | null): Uint8Array {
	const r0 = -g.rowMin;
	const m = footing ? footing.slice() : new Uint8Array(g.cols * g.rows);
	for (let c = 0; c < g.cols; c++) for (let k = 0; k < h[c] && r0 + k < g.rows; k++) m[(r0 + k) * g.cols + c] = SAND;
	return m;
}

export interface EndingInput {
	grid: Grid;
	last: Uint8Array; // kind snapshot
	advance: number;
}

/**
 * Every letter ends as a low drift of sand, flattened by the wind. Letters
 * of the same width whose sand falls in the same mass bin end on the very
 * same glyph, so the text can no longer be told apart.
 *
 * A letter never changes width: every frame, the drift included, keeps the
 * letter's own advance, so nothing on the line ever moves sideways.
 *
 * @param piles   number of mass bins (fewer = sooner unrecoverable)
 * @param steps   frames from the last of the stone to the drift
 */
export function endings(inputs: EndingInput[], piles: number, steps: number, upm: number, grain: number): Ending[] {
	const masses = inputs.map((x) => heights(filled(x.last), x.grid).reduce((s, v) => s + v, 0));
	// Quantile bins over the whole font; the drift keeps half the bin's
	// median mass, the rest blown away.
	const sorted = [...masses].sort((a, b) => a - b);
	const edges = Array.from({ length: piles - 1 }, (_, k) => sorted[Math.floor(((k + 1) / piles) * sorted.length)] ?? Infinity);
	const binOf = (m: number) => edges.filter((e) => m >= e).length;
	const binMass = Array.from({ length: piles }, (_, b) => {
		const ms = masses.filter((m) => binOf(m) === b).sort((a, c) => a - c);
		return ms.length ? Math.round(ms[ms.length >> 1] * 0.5) : 0;
	});
	const cache = new Map<string, number[]>();
	return inputs.map((x, i) => {
		const g = x.grid;
		const adv = x.advance;
		const mask = filled(x.last);
		const r0 = -g.rowMin;
		const h0 = heights(mask, g);
		const bin = binOf(masses[i]);
		const target = binMass[bin];
		const fg = gridFor(adv, 0, (target + 4) * g.s, upm, grain);
		const key = `${adv}:${target}`;
		const hFinal = cache.get(key) ?? drift(fg, adv, target);
		cache.set(key, hFinal);
		const hEnd = Array.from({ length: g.cols }, (_, c) => hFinal[c + g.colMin - fg.colMin] ?? 0);
		// What is left of the footing below ground sinks out of sight.
		const below: number[] = [];
		for (let k = 0; k < r0 * g.cols; k++) if (mask[k]) below.push(k);
		below.sort((a, b) => ((a * 2654435761) >>> 0) - ((b * 2654435761) >>> 0));
		const kinds: Uint8Array[] = [];
		for (let e = 1; e <= steps; e++) {
			const t0 = e / steps;
			const t = t0 * t0 * (3 - 2 * t0);
			const mass = Math.round((1 - t) * masses[i] + t * target);
			const h = quantise(h0.map((v, c) => (1 - t) * v + t * hEnd[c]), mass);
			const foot = new Uint8Array(g.cols * g.rows);
			const keep = Math.round(below.length * (1 - t0));
			for (let k = 0; k < keep; k++) foot[below[k]] = x.last[below[k]];
			if (e < steps) kinds.push(kindOf(h, g, foot));
		}
		const final = { kind: kindOf(hFinal, fg, null), grid: fg, advance: adv };
		return { bin, kinds, final };
	});
}

/**
 * A wind-levelled drift across the letter's own width. Every drift meets
 * its edges at the same low floor, so the sand runs on unbroken from letter
 * to letter, and between the edges it swells in one or two long, uneven
 * undulations, seeded per drift, instead of a row of identical bumps.
 */
function drift(g: Grid, advance: number, mass: number): number[] {
	let h = 2166136261;
	for (const ch of `${advance}:${mass}`) h = Math.imul(h ^ ch.charCodeAt(0), 16777619);
	const rnd = () => {
		h = Math.imul(h ^ (h >>> 15), 2246822507);
		h = Math.imul(h ^ (h >>> 13), 3266489909);
		return ((h ^= h >>> 16) >>> 0) / 4294967296;
	};
	const width = advance / g.s;
	const left = -g.colMin;
	const floor = 2;
	const crest = 0.5 + (rnd() - 0.5) * 0.4;
	const skew = 0.7 + rnd() * 0.6;
	const l1 = width * (0.55 + rnd() * 0.45);
	const l2 = l1 * (0.38 + rnd() * 0.12);
	const p1 = rnd() * Math.PI * 2;
	const p2 = rnd() * Math.PI * 2;
	const body = Array.from({ length: g.cols }, (_, c) => {
		const x = (c + 0.5 - left) / width;
		if (x <= 0 || x >= 1) return 0;
		// An uneven swell: steeper on one side of its crest than the other.
		const u = x < crest ? x / crest : (1 - x) / (1 - crest);
		const swell = Math.pow(Math.sin((u * Math.PI) / 2), x < crest ? skew : 1 / skew);
		const wave = 1 + 0.3 * Math.sin((2 * Math.PI * (c + g.colMin)) / l1 + p1) + 0.12 * Math.sin((2 * Math.PI * (c + g.colMin)) / l2 + p2);
		return Math.max(0, swell * wave);
	});
	const inside = body.filter((_, c) => {
		const x = (c + 0.5 - left) / width;
		return x > 0 && x < 1;
	}).length;
	const rest = Math.max(0, mass - floor * inside);
	const sum = body.reduce((s, v) => s + v, 0) || 1;
	const want = body.map((v, c) => {
		const x = (c + 0.5 - left) / width;
		return x > 0 && x < 1 ? floor + (v * rest) / sum : 0;
	});
	return quantise(want, mass);
}
