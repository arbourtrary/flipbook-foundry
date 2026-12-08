// One glyph, from its outline to a run of weathered states.

import { coverage, flatten, type Grid, type PathCommand } from './raster';
import { World, EMPTY, ROCK, STONE, DEFAULT_WEATHER, type WeatherParams } from './world';

export interface SimOptions {
	/** Grains per em. */
	grain: number;
	/** Frames from intact to the last of the stone (the pile ending is extra). */
	frames: number;
	weather: WeatherParams;
}

export const DEFAULT_SIM: SimOptions = { grain: 96, frames: 64, weather: DEFAULT_WEATHER };

export interface GlyphRun {
	grid: Grid;
	/** Kind snapshot per chosen frame (EMPTY / STONE / SAND / ROCK). */
	frames: Uint8Array[];
	/** Simulation step each frame was taken at. */
	steps: number[];
	/** Highest bond failure ratio per grain, per frame (for inspection). */
	stress?: Float32Array[];
	lost: number;
	grains: number;
	/** Outlines of frames 1…n, when rendered next to the simulation. */
	outlines?: number[][][];
}

export function gridFor(advance: number, yMin: number, yMax: number, upm: number, grain: number): Grid {
	const s = Math.max(1, Math.round(upm / grain));
	// Sand spills past the advance into the neighbours' space; beyond the
	// margin it is gone.
	const margin = Math.max(advance * 0.1, s * 3);
	const colMin = Math.floor(-margin / s);
	const colMax = Math.ceil((advance + margin) / s);
	const rowMin = Math.min(Math.floor(yMin / s), 0) - 1;
	const rowMax = Math.max(Math.ceil(yMax / s), 1) + 2;
	return { s, colMin, rowMin, cols: colMax - colMin, rows: rowMax - rowMin };
}

/** Visible grains (stone or sand) as a 0/1 mask. */
export function filled(kind: Uint8Array): Uint8Array {
	const m = new Uint8Array(kind.length);
	for (let i = 0; i < kind.length; i++) m[i] = kind[i] !== EMPTY && kind[i] !== ROCK ? 1 : 0;
	return m;
}

function diff(a: Uint8Array, b: Uint8Array): number {
	let d = 0;
	for (let i = 0; i < a.length; i++) if (a[i] !== b[i]) d++;
	return d;
}

export function simulateGlyph(
	cmds: PathCommand[],
	advance: number,
	upm: number,
	opts: SimOptions,
	onStep?: (w: World) => void
): GlyphRun | null {
	const polys = flatten(cmds);
	if (!polys.length) return null;
	let yMin = Infinity;
	let yMax = -Infinity;
	for (const p of polys)
		for (let k = 1; k < p.length; k += 2) {
			yMin = Math.min(yMin, p[k]);
			yMax = Math.max(yMax, p[k]);
		}
	const grid = gridFor(advance, yMin, yMax, upm, opts.grain);
	const cov = coverage(polys, grid);
	const stone = new Uint8Array(cov.length);
	let grains = 0;
	for (let i = 0; i < cov.length; i++)
		if (cov[i] >= 0.3) {
			stone[i] = 1;
			grains++;
		}
	if (!grains) return null;
	const w = new World(grid, stone, upm, opts.weather);
	const snaps: Uint8Array[] = [w.kind.slice()];
	const stress: Float32Array[] = [w.stress.slice()];
	let quiet = 0;
	while (w.step < opts.weather.maxSteps) {
		w.tick();
		onStep?.(w);
		snaps.push(w.kind.slice());
		stress.push(w.stress.slice());
		// Done when no stone above ground is left for the air to reach.
		quiet = w.exposed() === 0 ? quiet + 1 : 0;
		if (quiet >= 6) break;
	}
	// Frames are spaced by visible change, not by time, so each step of
	// wear moves about the same number of grains.
	// Stone weighs more than sand: a stroke thinning shows far more than
	// grains shuffling on a heap.
	const masks = snaps.map(filled);
	// Stone is drawn about a grain wider than it is, so a one-grain wisp
	// shows three wide: measure it dilated, as it will be seen.
	const { cols, rows } = grid;
	const drawn = (k: Uint8Array) => {
		const out = new Uint8Array(k.length);
		for (let i = 0; i < k.length; i++) {
			if (k[i] !== STONE) continue;
			const c = i % cols;
			const r = (i / cols) | 0;
			for (let dr = -1; dr <= 1; dr++)
				for (let dc = -1; dc <= 1; dc++) {
					const cc = c + dc;
					const rr = r + dr;
					if (cc >= 0 && rr >= 0 && cc < cols && rr < rows) out[rr * cols + cc] = 1;
				}
		}
		return out;
	};
	const dil = snaps.map(drawn);
	const stoneDiff = (a: number, b: number) => {
		let d = 0;
		for (let i = 0; i < dil[a].length; i++) if (dil[a][i] !== dil[b][i]) d++;
		return d;
	};
	const cum = [0];
	for (let i = 1; i < masks.length; i++) cum.push(cum[i - 1] + 0.25 * diff(masks[i - 1], masks[i]) + stoneDiff(i - 1, i));
	const total = cum[cum.length - 1];
	const pick = [0];
	const F = Math.max(2, opts.frames);
	for (let k = 1; k < F; k++) {
		const target = (k / (F - 1)) * total;
		let i = pick[pick.length - 1] + 1;
		while (i < masks.length - 1 && cum[i] < target) i++;
		if (i >= masks.length) break;
		if (diff(masks[pick[pick.length - 1]], masks[i]) > 0) pick.push(i);
	}
	return {
		grid,
		frames: pick.map((i) => snaps[i]),
		steps: pick,
		stress: pick.map((i) => stress[i]),
		lost: w.lost,
		grains
	};
}
