// A letter carved from sandstone, standing on bedrock at the baseline.
//
// The letter is a grid of grains. Stone grains are held together by cement
// bonds to their eight neighbours; loose sand is held by nothing but gravity
// and friction. Each step is one slice of weathering time:
//
//   1. Weathering. Cement dissolves where stone meets air. Corners (more
//      exposed faces) go fastest, which rounds the forms; a softened rind a
//      grain or two deep follows the surface in. Wind abrasion and salt are
//      strongest in the saltation layer just above the ground, which undercuts
//      letters into pedestals; the windward face wears faster than the lee.
//      Bedding planes make some strata harder than others.
//   2. Trampling. Feet (the reader's pointer, later) kick random exposed
//      grains: a point load for this step's statics and local abrasion.
//   3. Statics. Every bonded piece is solved as a lattice of springs under
//      its own weight and the sand piled on it (see lattice.ts). Bonds past
//      their tensile, shear or crushing limit snap, one cascade at a time,
//      until the piece holds or splits. Pieces with nothing under them fall
//      as rigid bodies; pieces balanced past their footing topple; whatever
//      lands is damaged in proportion to the height it fell.
//   4. Sand. Grains whose cement is gone, and fragments too small to hold
//      together, become sand: it falls, then slides until no slope exceeds
//      the angle of repose (≈ 34°, a rise of 2 in 3), and the wind drifts
//      the surface grains downwind.
//
// Weathering is slow and collapse is fast, so each step ends at rest: every
// recorded state is one a real ruin could be found in.

import { solve, bondForces, type Lattice } from './lattice';
import { mulberry32, fbm1, gauss, poisson, type Rng } from './rng';
import type { Grid } from './raster';

/** Rows a falling grain drops per settling pass, in gradual wear. */
const FALL = 4;
const EMPTY_F64 = new Float64Array(0);

export const EMPTY = 0;
export const STONE = 1;
export const SAND = 2;
export const ROCK = 3;

export interface WeatherParams {
	/** Height of one em in metres. Sets grain size, and so how much a span can carry. */
	heightM: number;
	/** Tensile strength of fresh cement in MPa (weak sandstone 0.3–1, hard 3–8). */
	tensileMPa: number;
	/** Wind: signed, −1…1. Positive blows toward +x (left to right). */
	wind: number;
	/** Trampling, 0…1: how often and how hard feet kick the letter. */
	trample: number;
	/** Bedding contrast, 0…1: how unequal the strata are. */
	strata: number;
	/**
	 * Share of loosened grains that leave the letter's plane. The letter is a
	 * slab with depth; its sand spreads in three dimensions and most of it
	 * runs off in front of and behind the face we see.
	 */
	spill: number;
	/** Wind deflation, 0…1: how fast exposed sand is carried away for good. */
	deflate: number;
	/** Cement lost per step by a fully exposed face, as a fraction. */
	rate: number;
	/**
	 * Gradual wear: nothing bigger than `crumb` grains ever breaks off at
	 * once. A grain whose loss would cut a larger piece loose holds until
	 * that piece has worn down, so letters wear from their tips and edges
	 * inward instead of collapsing. Off: full brittle fracture and rigid
	 * falls, physically truer but abrupt.
	 */
	gradual: boolean;
	/** Largest piece, in grains, allowed to come away in one go. */
	crumb: number;
	/**
	 * Gradual wear: the most stone, as a share of the letter, that may turn
	 * to sand in one step. Grains that run out together queue, the most
	 * worn first, so a thin stroke thins instead of vanishing at once.
	 */
	pace: number;
	/** Gradual wear: how much faster overhangs and hairline masts wear, at most. */
	loadMax: number;
	seed: number;
	maxSteps: number;
}

export const DEFAULT_WEATHER: WeatherParams = {
	heightM: 1.2,
	tensileMPa: 0.45,
	wind: 0.35,
	trample: 0.5,
	strata: 0.6,
	spill: 0.4,
	deflate: 0.3,
	rate: 1 / 50,
	gradual: true,
	crumb: 3,
	pace: 0.006,
	loadMax: 4,
	seed: 1,
	maxSteps: 2400
};

// Forward bond directions from a cell: E, N, NE, NW. Every bond is stored
// once, on the cell it leaves from.
const DC = [1, 0, 1, -1];
const DR = [0, 1, 1, 1];
const AREA = [1, 1, 0.5, 0.5];

const RHO = 2300; // kg/m³, sandstone
const G = 9.81;
const SHEAR = 1.8; // cohesion / tensile strength
const MU = 0.6; // internal friction (φ ≈ 31°)
const CRUSH = 10; // compressive / tensile strength
const MIN_CHUNK = 3; // fragments below this many grains disintegrate

export class World {
	readonly cols: number;
	readonly rows: number;
	/** Row index of the first row above the baseline. */
	readonly r0: number;
	readonly grid: Grid;
	readonly p: WeatherParams;
	kind: Uint8Array;
	cement: Float32Array;
	hard: Float32Array;
	bond: Float32Array;
	/** Step after which a mounting pin has rusted through (0 = no pin). */
	pin: Float32Array;
	/** Highest failure ratio of any bond touching each grain, last solve. */
	stress: Float32Array;
	ux: Float64Array;
	uy: Float64Array;
	step = 0;
	/** Grains blown or tipped out of the world. */
	lost = 0;
	/** Footing grains dissolved into the ground. */
	dissolved = 0;
	/** Grains that ran out of the plane or were blown off for good. */
	spilled = 0;
	/** Bond tensile strength of fresh stone, in grain weights. */
	readonly tg: number;
	/** Grain edge in metres. */
	readonly d: number;
	private rng: Rng;
	private mark: Int32Array;

	constructor(grid: Grid, stone: Uint8Array, upm: number, p: WeatherParams) {
		this.grid = grid;
		this.p = p;
		const { cols, rows } = grid;
		this.cols = cols;
		this.rows = rows;
		this.r0 = -grid.rowMin;
		const n = cols * rows;
		this.kind = new Uint8Array(n);
		this.cement = new Float32Array(n);
		this.hard = new Float32Array(n);
		this.bond = new Float32Array(n * 4);
		this.pin = new Float32Array(n);
		this.stress = new Float32Array(n);
		this.ux = new Float64Array(n);
		this.uy = new Float64Array(n);
		this.mark = new Int32Array(n).fill(-1);
		this.rng = mulberry32(p.seed);
		this.d = (p.heightM * grid.s) / upm;
		this.tg = (p.tensileMPa * 1e6) / (RHO * G * this.d);

		// Strata: bedding planes dip slightly; hardness varies along the dip
		// direction with a fractal profile, plus grain-to-grain scatter.
		const rng = this.rng;
		const dip = (rng() - 0.5) * 0.16;
		const span = rows + cols;
		const bed = fbm1(rng, span * 4, 7, 4);
		for (let r = 0; r < rows; r++)
			for (let c = 0; c < cols; c++) {
				const i = r * cols + c;
				if (stone[i]) {
					this.kind[i] = STONE;
					this.cement[i] = 1;
					const u = Math.max(0, Math.min(span * 4 - 1, Math.round((r + c * dip + cols * 0.2) * 4)));
					this.hard[i] = Math.exp(0.32 * p.strata * bed[u] + 0.1 * gauss(rng));
				} else if (r < this.r0) this.kind[i] = ROCK;
			}
		for (let i = 0; i < n; i++) {
			if (this.kind[i] !== STONE) continue;
			for (let d = 0; d < 4; d++) {
				const j = this.nb(i, d);
				if (j >= 0 && this.kind[j] === STONE) this.bond[i * 4 + d] = 1;
			}
		}
		// Pieces that start with nothing under them (the dot of an i, the bars
		// of =) are mounted on an iron pin, as stone sculpture is. The pin rusts
		// through at some point and the piece drops.
		const { comps } = this.label();
		for (const comp of comps) {
			if (comp.some((i) => this.isFixed(i) || this.contact(i, comp))) continue;
			// Only real floating parts (a dot, a quote, an accent) are mounted.
			// A sliver the grid happened to cut loose just falls.
			if (comp.length < 25) continue;
			let cx = 0;
			let cy = 0;
			for (const i of comp) {
				cx += i % cols;
				cy += (i / cols) | 0;
			}
			cx /= comp.length;
			cy /= comp.length;
			let best = comp[0];
			let bd = Infinity;
			for (const i of comp) {
				const dd = (i % cols - cx) ** 2 + (((i / cols) | 0) - cy) ** 2;
				if (dd < bd) {
					bd = dd;
					best = i;
				}
			}
			if (this.p.gradual) for (const i of comp) this.pin[i] = Infinity;
			else this.pin[best] = 60 + rng() * 260;
		}
	}

	// ----- grid helpers -----

	/** Neighbour across forward bond d, or −1 outside the grid. */
	private nb(i: number, d: number): number {
		const c = (i % this.cols) + DC[d];
		const r = ((i / this.cols) | 0) + DR[d];
		if (c < 0 || c >= this.cols || r >= this.rows) return -1;
		return r * this.cols + c;
	}

	/** Kind at (c, r); below the grid is bedrock, beside or above it is air. */
	at(c: number, r: number): number {
		if (r < 0) return ROCK;
		if (c < 0 || c >= this.cols || r >= this.rows) return EMPTY;
		return this.kind[r * this.cols + c];
	}

	/** Bond slot between two neighbouring cells, or −1. */
	private slot(i: number, j: number): number {
		const cols = this.cols;
		let a = i;
		let b = j;
		let dc = (b % cols) - (a % cols);
		let dr = ((b / cols) | 0) - ((a / cols) | 0);
		if (dr < 0 || (dr === 0 && dc < 0)) {
			[a, b] = [b, a];
			dc = -dc;
			dr = -dr;
		}
		for (let d = 0; d < 4; d++) if (DC[d] === dc && DR[d] === dr) return a * 4 + d;
		return -1;
	}

	private clearBonds(i: number) {
		const cols = this.cols;
		const c = i % cols;
		for (let d = 0; d < 4; d++) this.bond[i * 4 + d] = 0;
		if (c > 0) this.bond[(i - 1) * 4] = 0;
		if (i >= cols) {
			this.bond[(i - cols) * 4 + 1] = 0;
			if (c > 0) this.bond[(i - cols - 1) * 4 + 2] = 0;
			if (c < cols - 1) this.bond[(i - cols + 1) * 4 + 3] = 0;
		}
	}

	private toSand(i: number, spill = true) {
		this.kind[i] = SAND;
		if (spill && this.rng() < this.p.spill) {
			this.kind[i] = EMPTY;
			this.spilled++;
		}
		this.cement[i] = 0;
		this.pin[i] = 0;
		this.clearBonds(i);
	}

	isFixed(i: number): boolean {
		const r = (i / this.cols) | 0;
		if (r < this.r0) return true; // footing, buried in bedrock
		if (this.at(i % this.cols, r - 1) === ROCK) return true;
		return this.pin[i] > this.step;
	}

	/** Resting on something that is not part of its own piece. */
	private contact(i: number, comp: number[] | Set<number>): boolean {
		const below = i - this.cols;
		if (below < 0) return true;
		const k = this.kind[below];
		if (k === EMPTY) return false;
		if (k === ROCK || k === SAND) return true;
		return Array.isArray(comp) ? !comp.includes(below) : !comp.has(below);
	}

	/** Connected pieces of bonded stone. */
	label(): { id: Int32Array; comps: number[][] } {
		const n = this.kind.length;
		const id = new Int32Array(n).fill(-1);
		const comps: number[][] = [];
		const stack: number[] = [];
		const cols = this.cols;
		for (let s = 0; s < n; s++) {
			if (this.kind[s] !== STONE || id[s] >= 0) continue;
			const comp: number[] = [];
			id[s] = comps.length;
			stack.push(s);
			while (stack.length) {
				const i = stack.pop()!;
				comp.push(i);
				const c = i % cols;
				for (let d = 0; d < 4; d++) {
					if (this.bond[i * 4 + d] > 0) {
						const j = this.nb(i, d);
						if (j >= 0 && id[j] < 0 && this.kind[j] === STONE) {
							id[j] = id[s];
							stack.push(j);
						}
					}
				}
				// Backward bonds: W, S, SW, SE.
				const back: [number, number][] = [];
				if (c > 0) back.push([i - 1, 0]);
				if (i >= cols) {
					back.push([i - cols, 1]);
					if (c > 0) back.push([i - cols - 1, 2]);
					if (c < cols - 1) back.push([i - cols + 1, 3]);
				}
				for (const [j, d] of back) {
					if (this.bond[j * 4 + d] > 0 && id[j] < 0 && this.kind[j] === STONE) {
						id[j] = id[s];
						stack.push(j);
					}
				}
			}
			comps.push(comp);
		}
		return { id, comps };
	}

	// ----- 1. weathering -----

	private weather() {
		const { cols, rows, kind, r0, p } = this;
		const n = kind.length;
		// Depth below the nearest air, for the weathering rind.
		const depth = new Uint8Array(n).fill(255);
		const q: number[] = [];
		for (let i = 0; i < n; i++) {
			if (kind[i] !== STONE) continue;
			const c = i % cols;
			const r = (i / cols) | 0;
			if (this.at(c - 1, r) === EMPTY || this.at(c + 1, r) === EMPTY || this.at(c, r - 1) === EMPTY || this.at(c, r + 1) === EMPTY) {
				depth[i] = 1;
				q.push(i);
			}
		}
		for (let h = 0; h < q.length; h++) {
			const i = q[h];
			if (depth[i] >= 4) continue;
			const c = i % cols;
			for (const j of [c > 0 ? i - 1 : -1, c < cols - 1 ? i + 1 : -1, i - cols, i + cols]) {
				if (j < 0 || j >= n || kind[j] !== STONE || depth[j] !== 255) continue;
				depth[j] = depth[i] + 1;
				q.push(j);
			}
		}
		// The root: what is buried below the baseline holds while the letter
		// above stands, and wears back from its tip toward the ground as the
		// letter above goes, so it is gone by the time the letter is a heap.
		// Ground water alone would thin it evenly from every side, and a
		// descender would keep its clean shape (the ring of a g) long after
		// the rest had fallen to sand.
		let open = 0;
		for (let i = r0 * cols; i < n; i++) if (depth[i] === 1) open++;
		if (this.open0 < 0) {
			this.open0 = open;
			for (let i = 0; i < r0 * cols; i++) if (kind[i] === STONE) this.rootDepth = Math.max(this.rootDepth, r0 - ((i / cols) | 0));
		}
		const rooted = this.open0 >= 12;
		if (rooted) this.openFrac = Math.min(this.openFrac, open / this.open0);
		// Rows of root allowed to stand; the front leads the letter a little.
		const front = this.rootDepth * this.openFrac ** 0.8;
		const lever = p.gradual ? this.reach() : null;
		const w = p.wind;
		// The windward face takes the blast; the lee is sheltered.
		const wl = 1 + Math.max(0, w) * 0.9 - Math.max(0, -w) * 0.4;
		const wr = 1 + Math.max(0, -w) * 0.9 - Math.max(0, w) * 0.4;
		for (let i = 0; i < n; i++) {
			if (kind[i] !== STONE) continue;
			const c = i % cols;
			const r = (i / cols) | 0;
			if (r < r0) {
				// The footing: groundwater dissolves it where it meets the soil,
				// slowly, and what dissolves becomes ground, not sand.
				const soil =
					(this.at(c - 1, r) === ROCK ? 1 : 0) + (this.at(c + 1, r) === ROCK ? 1 : 0) + (this.at(c, r - 1) === ROCK ? 1 : 0) + (this.at(c, r + 1) === ROCK ? 1 : 0);
				const air = depth[i] === 1 ? 1 : 0;
				if (!(soil + air)) continue;
				if (!rooted) {
					// Nothing stands above (an underscore): it only dissolves.
					this.cement[i] -= (p.rate * 0.7 * (soil + air) * (0.55 + 0.9 * this.rng())) / this.hard[i];
					continue;
				}
				// A ragged front, fixed per column, so the root crumbles rather
				// than being cut level.
				let h = Math.imul((c + 1) * 2654435761, 0x9e3779b1 ^ p.seed) >>> 0;
				h = (h ^ (h >>> 13)) >>> 0;
				const ragged = ((h % 1000) / 1000 - 0.5) * 4;
				const past = r0 - r - (front + ragged);
				const k = past > 0 ? 5 : 0.12;
				this.cement[i] -= (p.rate * k * (soil + air) * (0.55 + 0.9 * this.rng())) / this.hard[i];
				continue;
			}
			if (depth[i] === 255) continue;
			let rate: number;
			if (depth[i] === 1) {
				const e =
					(this.at(c, r + 1) === EMPTY ? 1 : 0) + // rain on top faces
					(this.at(c, r - 1) === EMPTY ? 0.8 : 0) + // undersides: shade, salt
					(this.at(c - 1, r) === EMPTY ? wl : 0) +
					(this.at(c + 1, r) === EMPTY ? wr : 0);
				// Openness: how much sky and wind a grain sees within two grains.
				// Knobs, edges and thin strokes see the most and wear fastest;
				// hollows are sheltered. This is what rounds sandstone into
				// tapering, wind-polished forms instead of pitting it.
				let open = 0;
				for (let dr = -2; dr <= 2; dr++)
					for (let dc = -2; dc <= 2; dc++) if ((dr || dc) && this.at(c + dc, r + dr) === EMPTY) open++;
				const o = open / 24 / 0.42;
				rate = p.rate * e * o;
			} else rate = p.rate * 0.3 * Math.exp(-(depth[i] - 2) / 1.2);
			// Saltation abrasion and salt weathering peak just above the ground.
			const ym = (r - r0 + 0.5) * this.d;
			// Gradual wear will not let undercut stone topple, so it undercuts less.
			const profile = 1 + (p.gradual ? 0.5 : 1.5) * Math.exp(-ym / 0.3);
			// Overhangs lose their far ends first, and hairlines their tops:
			// a lever over air, or a mast with nothing either side.
			let load = 1;
			if (lever) {
				// Over air: the stone beneath it, followed down, ends in air,
				// not ground or sand.
				let b = r - 1;
				while (b >= r0 && kind[b * cols + c] === STONE) b--;
				const air = b >= r0 && kind[b * cols + c] === EMPTY;
				const hair = this.at(c - 1, r) === EMPTY && this.at(c + 1, r) === EMPTY;
				const ld = this.lean;
				// Squared, so the far end goes well before the near.
				if (air) load += (lever[i] / ld) ** 2;
				if (hair) load += (r - r0) / ld;
				load = Math.min(load, 1 + p.loadMax);
			}
			this.cement[i] -= (rate * profile * load * (0.8 + 0.4 * this.rng())) / this.hard[i];
		}
		const gone: number[] = [];
		for (let i = 0; i < r0 * cols; i++) {
			if (kind[i] !== STONE || this.cement[i] > 0) continue;
			this.toSand(i, false);
			kind[i] = ROCK;
			this.dissolved++;
			gone.push(i);
		}
		if (gone.length) this.risky = true;
		// Gradual wear: a footing grain that is the last hold of more than a
		// crumb of the letter does not dissolve yet. (A descender's stroke can
		// hang from a single buried grain.)
		for (let round = 0; gone.length && this.p.gradual && round < 16; round++) {
			const held = this.supported(true);
			let back = 0;
			for (let k = gone.length - 1; k >= 0; k--) {
				const j = gone[k];
				const c = j % cols;
				const r = (j / cols) | 0;
				let cut = false;
				for (let dr = -1; dr <= 1 && !cut; dr++)
					for (let dc = -1; dc <= 1; dc++) {
						const cc = c + dc;
						const rr = r + dr;
						if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
						const q = rr * cols + cc;
						if (kind[q] === STONE && !held[q]) {
							cut = true;
							break;
						}
					}
				if (!cut) continue;
				kind[j] = STONE;
				this.cement[j] = 0.05;
				this.dissolved--;
				gone.splice(k, 1);
				back++;
			}
			if (!back) break;
		}
		this.crumble();
		void rows;
	}

	// ----- 2. trampling -----

	private kicks(fx: Float64Array, fy: Float64Array) {
		const { p, cols, kind, r0 } = this;
		const count = poisson(this.rng, p.trample * 0.9);
		if (!count) return;
		const surface: number[] = [];
		for (let i = r0 * cols; i < kind.length; i++) {
			if (kind[i] !== STONE) continue;
			const c = i % cols;
			const r = (i / cols) | 0;
			if (this.at(c - 1, r) === EMPTY || this.at(c + 1, r) === EMPTY || this.at(c, r + 1) === EMPTY) surface.push(i);
		}
		for (let k = 0; k < count && surface.length; k++) {
			const hit = surface[(this.rng() * surface.length) | 0];
			const dir = this.rng() < 0.5 ? -1 : 1;
			const P = p.trample * this.tg * 0.05 * (0.4 + 1.2 * this.rng());
			const c = hit % cols;
			const r = (hit / cols) | 0;
			const patch: number[] = [];
			for (let dr = -1; dr <= 1; dr++)
				for (let dc = -1; dc <= 1; dc++) {
					const cc = c + dc;
					const rr = r + dr;
					if (this.at(cc, rr) === STONE) patch.push(rr * cols + cc);
				}
			for (const j of patch) {
				if (!p.gradual) {
					fx[j] += (dir * 0.9 * P) / patch.length;
					fy[j] -= (0.45 * P) / patch.length;
				}
				this.cement[j] -= p.trample * 0.12 * (j === hit ? 1 : 0.4) * this.rng();
			}
		}
		this.crumble();
	}

	// ----- 3. statics -----

	/** Weight of loose sand resting on each stone grain, in grain weights. */
	private sandLoad(): Float64Array {
		const { cols, rows, kind } = this;
		const load = new Float64Array(kind.length);
		for (let c = 0; c < cols; c++) {
			let acc = 0;
			for (let r = rows - 1; r >= 0; r--) {
				const i = r * cols + c;
				const k = kind[i];
				if (k === SAND) acc++;
				else if (k === STONE) {
					load[i] += acc;
					acc = 0;
				} else if (k === ROCK) acc = 0;
			}
		}
		return load;
	}

	/**
	 * Solve one piece and snap whatever it cannot carry. Returns true when
	 * any bond broke.
	 */
	private statics(comp: number[], support: Set<number>, fxExtra: Float64Array, fyExtra: Float64Array, sand: Float64Array): boolean {
		const { cols, kind, cement, hard, bond, mark, tg } = this;
		const n = comp.length;
		comp.forEach((c, k) => (mark[c] = k));
		const L: Lattice = {
			n,
			fixed: new Uint8Array(n),
			fx: new Float64Array(n),
			fy: new Float64Array(n),
			a: new Int32Array(n * 4),
			b: new Int32Array(n * 4),
			nx: new Float64Array(n * 4),
			ny: new Float64Array(n * 4),
			kn: new Float64Array(n * 4),
			ks: new Float64Array(n * 4),
			nb: 0
		};
		const slot = new Int32Array(n * 4);
		const T = new Float64Array(n * 4);
		const ux = new Float64Array(n);
		const uy = new Float64Array(n);
		for (let k = 0; k < n; k++) {
			const i = comp[k];
			L.fixed[k] = support.has(i) ? 1 : 0;
			L.fx[k] = fxExtra[i];
			L.fy[k] = -1 - sand[i] + fyExtra[i];
			ux[k] = this.ux[i];
			uy[k] = this.uy[i];
			for (let d = 0; d < 4; d++) {
				const s = i * 4 + d;
				if (bond[s] <= 0) continue;
				const j = this.nb(i, d);
				if (j < 0 || kind[j] !== STONE || mark[j] < 0) continue;
				const cmin = Math.max(0, Math.min(cement[i], cement[j]));
				const e = L.nb++;
				L.a[e] = k;
				L.b[e] = mark[j];
				const len = Math.hypot(DC[d], DR[d]);
				L.nx[e] = DC[d] / len;
				L.ny[e] = DR[d] / len;
				L.kn[e] = AREA[d] * bond[s] * (0.15 + 0.85 * cmin);
				L.ks[e] = 0.4 * L.kn[e];
				T[e] = tg * AREA[d] * bond[s] * cmin * 0.5 * (hard[i] + hard[j]);
				slot[e] = s;
			}
		}
		const N = new Float64Array(L.nb);
		const S = new Float64Array(L.nb);
		const ratio = new Float64Array(L.nb);
		let broke = false;
		for (let iter = 0; iter < 48; iter++) {
			solve(L, ux, uy);
			bondForces(L, ux, uy, N, S);
			let rmax = 0;
			for (let e = 0; e < L.nb; e++) {
				if (L.kn[e] === 0) {
					ratio[e] = 0;
					continue;
				}
				const t = T[e];
				const rt = N[e] / t;
				const rs = S[e] / (SHEAR * t + MU * Math.max(0, -N[e]));
				const rc = -N[e] / (CRUSH * t);
				ratio[e] = t > 0 ? Math.max(rt, rs, rc) : Infinity;
				if (ratio[e] > rmax) rmax = ratio[e];
			}
			if (iter === 0)
				for (let e = 0; e < L.nb; e++) {
					const r = Math.min(ratio[e], 4);
					const ia = comp[L.a[e]];
					const ib = comp[L.b[e]];
					if (r > this.stress[ia]) this.stress[ia] = r;
					if (r > this.stress[ib]) this.stress[ib] = r;
				}
			if (rmax <= 1) break;
			// Quasi-static brittle fracture: the worst bonds go first, then the
			// load redistributes and the rest are re-checked.
			const cut = Math.max(1, rmax * 0.9);
			for (let e = 0; e < L.nb; e++) {
				if (L.kn[e] === 0 || ratio[e] < cut) continue;
				bond[slot[e]] = 0;
				L.kn[e] = 0;
				L.ks[e] = 0;
				broke = true;
			}
			if (!this.connected(L)) break;
		}
		for (let k = 0; k < n; k++) {
			this.ux[comp[k]] = ux[k];
			this.uy[comp[k]] = uy[k];
			mark[comp[k]] = -1;
		}
		void cols;
		return broke;
	}

	/** Every node still reaches a fixed node through live bonds. */
	private connected(L: Lattice): boolean {
		const adj: number[][] = Array.from({ length: L.n }, () => []);
		for (let e = 0; e < L.nb; e++) {
			if (L.kn[e] === 0) continue;
			adj[L.a[e]].push(L.b[e]);
			adj[L.b[e]].push(L.a[e]);
		}
		const seen = new Uint8Array(L.n);
		const stack: number[] = [];
		for (let k = 0; k < L.n; k++)
			if (L.fixed[k]) {
				seen[k] = 1;
				stack.push(k);
			}
		while (stack.length) {
			const k = stack.pop()!;
			for (const j of adj[k])
				if (!seen[j]) {
					seen[j] = 1;
					stack.push(j);
				}
		}
		return seen.every((v) => v === 1);
	}

	/** Lift a piece out of the grid, keeping its internal bonds. */
	private lift(comp: number[]) {
		const set = new Set(comp);
		const out = comp.map((i) => {
			const bonds = [0, 0, 0, 0];
			for (let d = 0; d < 4; d++) {
				const j = this.nb(i, d);
				if (j >= 0 && set.has(j)) bonds[d] = this.bond[i * 4 + d];
			}
			return { c: i % this.cols, r: (i / this.cols) | 0, cement: this.cement[i], hard: this.hard[i], bonds };
		});
		for (const i of comp) {
			this.clearBonds(i);
			this.kind[i] = EMPTY;
			this.cement[i] = 0;
			this.pin[i] = 0;
			this.ux[i] = 0;
			this.uy[i] = 0;
		}
		return out;
	}

	private dropPiece(comp: number[]) {
		const { cols } = this;
		const set = new Set(comp);
		let drop = Infinity;
		for (const i of comp) {
			const c = i % cols;
			const r = (i / cols) | 0;
			if (set.has(i - cols)) continue;
			let k = 1;
			while (this.at(c, r - k) === EMPTY) k++;
			drop = Math.min(drop, k - 1);
		}
		if (!Number.isFinite(drop) || drop <= 0) return;
		const grains = this.lift(comp);
		const placed: number[] = [];
		for (const g of grains) {
			const i = (g.r - drop) * cols + g.c;
			this.kind[i] = STONE;
			this.cement[i] = g.cement;
			this.hard[i] = g.hard;
			for (let d = 0; d < 4; d++) this.bond[i * 4 + d] = g.bonds[d];
			placed.push(i);
		}
		this.impact(placed, drop);
	}

	/** A landed piece cracks in proportion to the height it fell. */
	private impact(comp: number[], h: number) {
		const set = new Set(comp);
		let bottom = Infinity;
		for (const i of comp) bottom = Math.min(bottom, (i / this.cols) | 0);
		const size = Math.sqrt(comp.length);
		for (const i of comp) {
			const r = (i / this.cols) | 0;
			const nearFace = r - bottom < 2 ? 2 : 1;
			for (let d = 0; d < 4; d++) {
				const s = i * 4 + d;
				if (this.bond[s] <= 0) continue;
				const j = this.nb(i, d);
				if (j < 0 || !set.has(j)) continue;
				const toughness = 0.5 * (this.hard[i] + this.hard[j]) * Math.max(0.05, Math.min(this.cement[i], this.cement[j]));
				const sev = (h * 0.035 * (1 + size / 6) * nearFace * (0.4 + 1.2 * this.rng())) / toughness;
				this.bond[s] *= Math.exp(-sev);
				if (this.bond[s] < 0.3) this.bond[s] = 0;
			}
		}
	}

	/**
	 * Tip a piece over the edge of its footing, ten degrees at a time, until
	 * it hits something. Returns false when it cannot move at all.
	 */
	private topple(comp: number[], contacts: number[]): boolean {
		const { cols } = this;
		let cx = 0;
		for (const i of comp) cx += (i % cols) + 0.5;
		cx /= comp.length;
		let lo = Infinity;
		let hi = -Infinity;
		let base = Infinity;
		for (const i of contacts) {
			lo = Math.min(lo, i % cols);
			hi = Math.max(hi, (i % cols) + 1);
			base = Math.min(base, (i / cols) | 0);
		}
		if (cx >= lo && cx <= hi) return false;
		const sign = cx < lo ? 1 : -1; // left of the footing: counter-clockwise
		const px = cx < lo ? lo : hi;
		const py = base;
		const set = new Set(comp);
		const src = comp.map((i) => ({ x: (i % cols) + 0.5 - px, y: ((i / cols) | 0) + 0.5 - py, i }));
		let best: { cells: number[]; from: number[] } | null = null;
		let bestA = 0;
		for (let k = 1; k <= 9; k++) {
			const a = (sign * k * 10 * Math.PI) / 180;
			const ca = Math.cos(a);
			const sa = Math.sin(a);
			const cells: number[] = [];
			const from: number[] = [];
			const seen = new Set<number>();
			let ok = true;
			for (const g of src) {
				const c = Math.floor(px + g.x * ca - g.y * sa);
				const r = Math.floor(py + g.x * sa + g.y * ca);
				if (r < 0) {
					ok = false;
					break;
				}
				if (c < 0 || c >= cols || r >= this.rows) continue; // tipped out of the world
				const j = r * cols + c;
				if (seen.has(j)) continue;
				const kk = this.kind[j];
				if (kk !== EMPTY && !set.has(j)) {
					ok = false;
					break;
				}
				seen.add(j);
				cells.push(j);
				from.push(g.i);
			}
			if (!ok) break;
			best = { cells, from };
			bestA = k;
		}
		if (!best) return false;
		const data = new Map(comp.map((i) => [i, { cement: this.cement[i], hard: this.hard[i] }]));
		this.lift(comp);
		this.lost += comp.length - best.cells.length;
		const placed = new Set(best.cells);
		best.cells.forEach((j, k) => {
			const g = data.get(best!.from[k])!;
			this.kind[j] = STONE;
			this.cement[j] = g.cement;
			this.hard[j] = g.hard;
		});
		for (const j of best.cells)
			for (let d = 0; d < 4; d++) {
				const t = this.nb(j, d);
				if (t >= 0 && placed.has(t)) this.bond[j * 4 + d] = 0.75;
			}
		this.impact(best.cells, bestA * 0.6);
		return true;
	}

	/**
	 * Stone that reaches the ground, a pin, or (unless `stoneOnly`) something
	 * solid, through touching stone. Gradual wear asks for stone only: a
	 * letter must stay joined to the ground by stone, so that sand moving
	 * beneath it can never leave it hanging.
	 */
	private supported(stoneOnly = false): Uint8Array {
		const { cols, rows, kind } = this;
		const held = new Uint8Array(kind.length);
		const stack: number[] = [];
		for (let i = 0; i < kind.length; i++) {
			if (kind[i] !== STONE) continue;
			const below = i - cols;
			// Soil holds buried stone on every side, not only from beneath.
			const c = i % cols;
			const r = (i / cols) | 0;
			const soil = r < this.r0 + 1 && (this.at(c - 1, r) === ROCK || this.at(c + 1, r) === ROCK || this.at(c, r + 1) === ROCK);
			if (this.isFixed(i) || below < 0 || (!stoneOnly && kind[below] === SAND) || kind[below] === ROCK || soil) {
				held[i] = 1;
				stack.push(i);
			}
		}
		while (stack.length) {
			const i = stack.pop()!;
			const c = i % cols;
			const r = (i / cols) | 0;
			for (let dr = -1; dr <= 1; dr++)
				for (let dc = -1; dc <= 1; dc++) {
					const cc = c + dc;
					const rr = r + dr;
					if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
					const j = rr * cols + cc;
					if (kind[j] === STONE && !held[j]) {
						held[j] = 1;
						stack.push(j);
					}
				}
		}
		return held;
	}

	/**
	 * Grains whose cement is spent come loose. In gradual mode a grain that
	 * is the last hold of a piece bigger than a crumb stays put (just) until
	 * the piece has worn small; crumbs that do come away go as sand.
	 */
	private initial = 0;
	/** Something this step may have cut stone loose: the loose-stone check must run. */
	private risky = true;
	/** Stone above ground that air reached at the start, and the share still reached since (never rising). */
	private open0 = -1;
	private openFrac = 1;
	/** Rows the letter reaches below the baseline at the start. */
	private rootDepth = 0;

	/** Stone that holds by itself, as `supported(true)` seeds it. */
	private seed(i: number): boolean {
		const { cols, kind } = this;
		const c = i % cols;
		const r = (i / cols) | 0;
		if (this.isFixed(i) || i < cols || kind[i - cols] === ROCK) return true;
		return r < this.r0 + 1 && (this.at(c - 1, r) === ROCK || this.at(c + 1, r) === ROCK || this.at(c, r + 1) === ROCK);
	}

	/**
	 * Whether a stone grain can go without splitting anything: it is not a
	 * grain the stone rests on, and its stone neighbours are all joined to
	 * each other around it (the simple-point test).
	 */
	private simple(i: number): boolean {
		const { cols, rows, kind } = this;
		const c = i % cols;
		const r = (i / cols) | 0;
		if (r < this.r0 || c === 0 || c === cols - 1 || r === rows - 1) return false;
		// The ring, clockwise from the top left.
		const ring = [i + cols - 1, i + cols, i + cols + 1, i + 1, i - cols + 1, i - cols, i - cols - 1, i - 1];
		// A grain the stone rests on may go only if a neighbour rests too.
		if (this.seed(i) && !ring.some((j) => kind[j] === STONE && this.seed(j))) return false;
		let on = 0;
		for (const j of ring) if (kind[j] === STONE) on++;
		if (on === 0) return true;
		// Count runs of stone round the ring; an edge cell joins its two
		// corner neighbours, a corner only touches through the edges.
		let runs = 0;
		for (let k = 0; k < 8; k++) {
			const a = kind[ring[k]] === STONE;
			const b = kind[ring[(k + 1) % 8]] === STONE;
			if (a && !b) runs++;
		}
		if (runs <= 1) return true;
		// Corners count as joined to a run through a stone edge either side.
		const st = ring.map((j) => kind[j] === STONE);
		const edge = [1, 3, 5, 7];
		const groups: number[] = [];
		const g = new Int8Array(8).fill(-1);
		let n = 0;
		for (let k = 0; k < 8; k++) {
			if (!st[k] || g[k] >= 0) continue;
			const stack = [k];
			g[k] = n;
			while (stack.length) {
				const a = stack.pop()!;
				for (const d of [-1, 1]) {
					const b = (a + d + 8) % 8;
					// Neighbours on the ring touch; a corner and an edge always,
					// two edges only through the corner between them.
					if (st[b] && g[b] < 0 && (edge.includes(a) || edge.includes(b))) {
						g[b] = n;
						stack.push(b);
					}
				}
			}
			groups.push(n++);
		}
		return n <= 1;
	}
	/** Grains of lever that double an overhang's wear: a fifth of the letter's height. */
	private get lean() {
		return Math.max(4, (this.rows - this.r0) / 5);
	}

	/**
	 * Gradual wear's stand-in for statics, since nothing topples: how far
	 * each grain reaches, sideways, from where its stone meets the ground,
	 * traced through touching stone from the ground up.
	 */
	private reach(): Float32Array {
		const { cols, rows, kind } = this;
		const n = kind.length;
		const rootX = new Float32Array(n).fill(NaN);
		const q: number[] = [];
		for (let i = 0; i < n; i++)
			if (kind[i] === STONE && this.isFixed(i)) {
				rootX[i] = i % cols;
				q.push(i);
			}
		for (let h = 0; h < q.length; h++) {
			const i = q[h];
			const c = i % cols;
			const r = (i / cols) | 0;
			for (let dr = -1; dr <= 1; dr++)
				for (let dc = -1; dc <= 1; dc++) {
					const cc = c + dc;
					const rr = r + dr;
					if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
					const j = rr * cols + cc;
					if (kind[j] === STONE && Number.isNaN(rootX[j])) {
						rootX[j] = rootX[i];
						q.push(j);
					}
				}
		}
		const out = new Float32Array(n);
		for (let i = 0; i < n; i++) if (!Number.isNaN(rootX[i])) out[i] = Math.abs((i % cols) - rootX[i]);
		return out;
	}

	private spendTip(piece: number[], from: number, k: number) {
		const { cols } = this;
		const inPiece = new Set(piece);
		const dist = new Map<number, number>([[from, 0]]);
		const q = [from];
		for (let h = 0; h < q.length; h++) {
			const i = q[h];
			const c = i % cols;
			for (let dr = -1; dr <= 1; dr++)
				for (let dc = -1; dc <= 1; dc++) {
					if (!dr && !dc) continue;
					if (c + dc < 0 || c + dc >= cols) continue;
					const j = i + dr * cols + dc;
					if (inPiece.has(j) && !dist.has(j)) {
						dist.set(j, dist.get(i)! + 1);
						q.push(j);
					}
				}
		}
		// Farthest first; among equals, the most exposed.
		const far = [...dist.entries()].sort((a, b) => b[1] - a[1] || this.cement[a[0]] - this.cement[b[0]]);
		for (let t = 0; t < Math.min(k, far.length); t++) this.cement[far[t][0]] = Math.min(this.cement[far[t][0]], 0);
	}

	private crumble() {
		const { cols, rows, kind, r0 } = this;
		const cand: number[] = [];
		for (let i = r0 * cols; i < kind.length; i++) if (kind[i] === STONE && this.cement[i] <= 0) cand.push(i);
		if (!cand.length) return;
		if (!this.p.gradual) {
			for (const i of cand) this.toSand(i);
			return;
		}
		// Pace: only so much may go this step; the rest wait their turn.
		if (this.initial === 0) for (let i = r0 * cols; i < kind.length; i++) if (kind[i] === STONE) this.initial++;
		// Late on, little is left and each grain shows more: the pace follows
		// what still stands as well as what stood.
		let standing = 0;
		for (let i = r0 * cols; i < kind.length; i++) if (kind[i] === STONE) standing++;
		const cap = Math.max(1, Math.round(Math.min(this.initial * this.p.pace, standing * this.p.pace * 4)));
		if (cand.length > cap) {
			cand.sort((a, b) => this.cement[a] - this.cement[b]);
			for (const i of cand.splice(cap)) this.cement[i] = 1e-4;
		}
		// Fast path: most steps only wear grains whose stone neighbours stay
		// joined around them, which can disconnect nothing. Then no flood is
		// needed at all.
		let safe = true;
		const taken: number[] = [];
		for (const i of cand) {
			if (!this.simple(i)) {
				safe = false;
				break;
			}
			kind[i] = EMPTY;
			taken.push(i);
		}
		if (safe) {
			for (const i of cand) {
				kind[i] = STONE;
				this.toSand(i);
			}
			return;
		}
		for (const i of taken) kind[i] = STONE;
		this.risky = true;
		let budget = Math.max(this.p.crumb, cap - cand.length);
		const doomed = new Uint8Array(kind.length);
		const isCand = new Uint8Array(kind.length);
		for (const i of cand) {
			isCand[i] = 1;
			kind[i] = EMPTY;
		}
		for (let round = 0; round < 64; round++) {
			const held = this.supported(true);
			const seen = new Uint8Array(kind.length);
			let restored = 0;
			for (let s = 0; s < kind.length; s++) {
				if (kind[s] !== STONE || held[s] || seen[s]) continue;
				const piece: number[] = [];
				const st = [s];
				seen[s] = 1;
				while (st.length) {
					const i = st.pop()!;
					piece.push(i);
					const c = i % cols;
					const r = (i / cols) | 0;
					for (let dr = -1; dr <= 1; dr++)
						for (let dc = -1; dc <= 1; dc++) {
							const cc = c + dc;
							const rr = r + dr;
							if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
							const j = rr * cols + cc;
							if (kind[j] === STONE && !held[j] && !seen[j]) {
								seen[j] = 1;
								st.push(j);
							}
						}
				}
				// Crumbs fall only once every larger piece has its hold back:
				// a crumb now may be the very link a larger piece needs. And
				// they share the step's budget: a wisp cut in five places
				// still goes a crumb at a time.
				if (piece.length <= this.p.crumb) {
					if (piece.some((i) => doomed[i])) continue;
					if (budget >= piece.length) {
						budget -= piece.length;
						for (const i of piece) doomed[i] = 1;
						continue;
					}
				}
				// Too big to fall: the shortest run of spent grains joining it back
				// to standing stone holds on, and nothing more.
				const from = new Int32Array(kind.length).fill(-2);
				const q: number[] = [];
				for (const i of piece) (from[i] = -1), q.push(i);
				let hit = -1;
				for (let h = 0; h < q.length && hit < 0; h++) {
					const i = q[h];
					const c = i % cols;
					const r = (i / cols) | 0;
					for (let dr = -1; dr <= 1 && hit < 0; dr++)
						for (let dc = -1; dc <= 1; dc++) {
							const cc = c + dc;
							const rr = r + dr;
							if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
							const j = rr * cols + cc;
							if (from[j] !== -2) continue;
							if (kind[j] === STONE && held[j]) {
								hit = i;
								break;
							}
							if ((isCand[j] && kind[j] === EMPTY) || (kind[j] === STONE && !held[j])) {
								from[j] = i;
								q.push(j);
								// A spent grain on the ground itself: holding it holds.
								if (isCand[j] && (j < (this.r0 + 1) * cols || kind[j - cols] === ROCK)) {
									hit = j;
									break;
								}
							}
						}
				}
				let attach = -1;
				let gave = 0;
				for (let i = hit; i >= 0; i = from[i]) {
					if (from[i] === -1) attach = i;
					if (isCand[i] && kind[i] === EMPTY) {
						kind[i] = STONE;
						this.cement[i] = 0.02;
						isCand[i] = 0;
						restored++;
						gave++;
					}
				}
				// The neck held, so the wear goes to the far end instead: the
				// piece's tip, as far through it from the neck as it reaches,
				// is spent in its place. A held stick crumbles from its end at
				// the pace its root would have worn, instead of outliving the
				// solid stumps.
				if (gave && attach >= 0) this.spendTip(piece, attach, gave);
			}
			if (!restored) break;
		}
		// What is loose now is crumbs: they go to sand where they are.
		const held = this.supported(true);
		// Crumbs fall and land rather than blow away: the eye should see
		// where a piece went.
		for (let i = 0; i < kind.length; i++) if (kind[i] === STONE && !held[i] && !this.isFixed(i)) this.toSand(i, !this.p.gradual);
		for (const i of cand) {
			if (!isCand[i]) continue;
			kind[i] = STONE;
			this.toSand(i);
		}
	}

	/**
	 * The invariant every snapshot keeps: stone either reaches the ground, a
	 * live pin, or something solid, through stone that touches. Anything
	 * else falls now, before the frame is taken.
	 */
	private unfloat() {
		const { cols, rows, kind } = this;
		for (let round = 0; round < 200; round++) {
			const held = this.supported(this.p.gradual);
			const stack: number[] = [];
			// Everything unheld that touches falls together, as one piece.
			let seed = -1;
			for (let i = 0; i < kind.length; i++)
				if (kind[i] === STONE && !held[i]) {
					seed = i;
					break;
				}
			if (seed < 0) return;
			const piece: number[] = [];
			held[seed] = 1;
			stack.push(seed);
			while (stack.length) {
				const i = stack.pop()!;
				piece.push(i);
				const c = i % cols;
				const r = (i / cols) | 0;
				for (let dr = -1; dr <= 1; dr++)
					for (let dc = -1; dc <= 1; dc++) {
						const cc = c + dc;
						const rr = r + dr;
						if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
						const j = rr * cols + cc;
						if (kind[j] === STONE && !held[j]) {
							held[j] = 1;
							stack.push(j);
						}
					}
			}
			if (this.p.gradual && piece.length <= this.p.crumb * 4) {
				// A loose crumb: it goes to sand where it is.
				for (const i of piece) this.toSand(i);
				this.settle();
				continue;
			}
			if (this.p.gradual) {
				// It sinks, a grain at a time, rather than dropping.
				const set = new Set(piece);
				const order = piece.slice().sort((a, b) => a - b);
				const can = order.every((i) => i - cols >= 0 && (kind[i - cols] === EMPTY || set.has(i - cols)));
				if (!can) return;
				const keep = order.map((i) => ({ i, c: this.cement[i], h: this.hard[i], p: this.pin[i] }));
				for (const g of keep) kind[g.i] = EMPTY;
				for (const g of keep) {
					const j = g.i - cols;
					kind[j] = STONE;
					this.cement[j] = g.c;
					this.hard[j] = g.h;
					this.pin[j] = g.p;
				}
				return;
			}
			this.dropPiece(piece);
			this.settle();
		}
	}

	private structure(fx: Float64Array, fy: Float64Array) {
		this.stress.fill(0);
		// Until nothing more gives way: a frame must never catch a piece that
		// has lost its support but not yet fallen.
		for (let pass = 0; pass < 2000; pass++) {
			const { comps } = this.label();
			let changed = false;
			for (const comp of comps)
				if (comp.length < MIN_CHUNK) {
					for (const i of comp) this.toSand(i);
					changed = true;
				}
			if (changed) {
				this.settle();
				continue;
			}
			const sand = this.sandLoad();
			comps.sort((a, b) => Math.min(...a.map((i) => i)) - Math.min(...b.map((i) => i)));
			for (const comp of comps) {
				const set = new Set(comp);
				const fixed = comp.filter((i) => this.isFixed(i));
				const contacts = fixed.length ? [] : comp.filter((i) => this.contact(i, set));
				if (!fixed.length && !contacts.length) {
					this.dropPiece(comp);
					changed = true;
					break;
				}
				if (!fixed.length && this.topple(comp, contacts)) {
					changed = true;
					break;
				}
				const support = new Set([...fixed, ...contacts]);
				if (this.statics(comp, support, fx, fy, sand)) changed = true;
			}
			if (!changed) break;
			this.settle();
			fx.fill(0); // a kick is spent once something has given way
			fy.fill(0);
		}
	}

	// ----- 4. sand -----

	/** Row a grain dropped down column c from row r would come to rest in. */
	private rest(c: number, r: number): number {
		if (c < 0 || c >= this.cols) return -Infinity;
		let y = r - 1;
		while (y >= 0 && this.kind[y * this.cols + c] === EMPTY) y--;
		return y + 1;
	}

	settle(passes = this.p.gradual ? 2 : Infinity) {
		const { cols, rows, kind } = this;
		// Gradual wear: grains still drop straight to rest, but a slope runs
		// down a layer or two per step, so a ledge pours instead of vanishing.
		for (let pass = 0; pass < Math.min(passes, rows * 4); pass++) {
			let moved = false;
			const flip = pass & 1;
			for (let r = 0; r < rows; r++) {
				for (let k = 0; k < cols; k++) {
					const c = flip ? cols - 1 - k : k;
					const i = r * cols + c;
					if (kind[i] !== SAND) continue;
					if (this.at(c, r - 1) === EMPTY) {
						// Gradual wear lets the eye see grains fall: a few rows a
						// pass, so crumbs trail down over the next frames instead
						// of vanishing from the stone and appearing on the heap.
						const land = this.rest(c, r);
						if (this.p.gradual && r - land > FALL) {
							kind[i] = EMPTY;
							kind[(r - FALL) * cols + c] = SAND;
							moved = true;
							continue;
						}
						kind[i] = EMPTY;
						// A falling grain bounces where it lands: the higher the fall,
						// the further it can skip sideways.
						const h = r - this.rest(c, r);
						let c2 = c;
						if (h > 2) {
							const reach = Math.min(2, Math.round(this.rng() * Math.sqrt(h) * 0.35));
							const d = this.rng() < 0.5 ? -1 : 1;
							for (let k = 1; k <= reach; k++) {
								const cc = c + d * k;
								const yy = this.rest(c, r);
								if (cc < 0 || cc >= cols || kind[yy * cols + cc] !== EMPTY) break;
								c2 = cc;
							}
						}
						kind[this.rest(c2, c2 === c ? r : this.rest(c, r) + 1) * cols + c2] = SAND;
						moved = true;
						continue;
					}
					// A heap is stable while no column within three of the top grain
					// sits more than 2 in 3 below it (≈ 34°, the angle of repose of
					// dry sand). Otherwise the grain runs down to wherever along that
					// slope it would land lowest. Heights differ from drops by one:
					// a drop of k rows between rest positions is a step of k + 1.
					// Grains differ in shape and friction, so the threshold is drawn
					// per grain: most hold at 2 in 3 (34°), angular ones cling at up
					// to 45°. Nothing holds shallower than repose, so heaps stay
					// heaps instead of smearing flat.
					const NEED = this.rng() < 0.3 ? [0, 2, 2, 3] : [0, 1, 2, 2];
					let go = 0;
					let best = 0;
					const first = this.rng() < 0.5 ? -1 : 1;
					for (const d of [first, -first]) {
						for (let k = 1; k <= 3; k++) {
							const cc = c + k * d;
							if (cc < 0 || cc >= cols) {
								// Over the edge of the world.
								if (k === 1 || best < 1) {
									best = Infinity;
									go = k * d;
								}
								break;
							}
							if (kind[r * cols + cc] !== EMPTY) break;
							const drop = r - this.rest(cc, r);
							if (drop >= NEED[k] && drop > best) {
								best = drop;
								go = k * d;
							}
						}
					}
					if (go) {
						kind[i] = EMPTY;
						const c2 = c + go;
						if (c2 < 0 || c2 >= cols) this.lost++;
						else kind[this.rest(c2, r) * cols + c2] = SAND;
						moved = true;
					}
				}
			}
			if (!moved) break;
		}
	}

	/** Wind lifts surface grains and drops them downwind, or carries them off. */
	private drift() {
		const { cols, rows, kind, p } = this;
		const w = Math.abs(p.wind);
		// Deflation: exposed sand is scuffed and blown out of the scene.
		const off = p.deflate * (0.3 + w) * 0.02;
		for (let i = 0; i < kind.length; i++) {
			if (kind[i] !== SAND || this.at(i % cols, ((i / cols) | 0) + 1) !== EMPTY) continue;
			if (this.rng() < off) {
				kind[i] = EMPTY;
				this.spilled++;
			}
		}
		if (w < 0.01) return;
		const dir = p.wind > 0 ? 1 : -1;
		for (let r = rows - 1; r >= 0; r--)
			for (let c = 0; c < cols; c++) {
				const i = r * cols + c;
				if (kind[i] !== SAND || this.at(c, r + 1) !== EMPTY) continue;
				if (this.rng() > w * 0.06) continue;
				const hop = this.rng() < 0.7 ? 1 : 2;
				let ok = true;
				for (let h = 1; h <= hop; h++) if (this.at(c + dir * h, r) !== EMPTY) ok = false;
				if (!ok) continue;
				kind[i] = EMPTY;
				const c2 = c + dir * hop;
				if (c2 < 0 || c2 >= cols) this.lost++;
				else kind[this.rest(c2, r) * cols + c2] = SAND;
			}
	}

	// ----- the clock -----

	tick() {
		this.step++;
		const n = this.kind.length;
		const fx = this.p.gradual ? EMPTY_F64 : new Float64Array(n);
		const fy = this.p.gradual ? EMPTY_F64 : new Float64Array(n);
		this.weather();
		this.kicks(fx, fy);
		this.drift();
		this.settle();
		// Last, so nothing is left resting on sand the wind just took.
		if (!this.p.gradual) this.structure(fx, fy);
		// Gradual wear moves stone only through crumble and the footing,
		// which say when something may have come loose.
		if (!this.p.gradual || this.risky) this.unfloat();
		this.risky = false;
	}

	/** Stone that air (or, below ground, soil) can still reach. */
	exposed(): number {
		let s = 0;
		const { cols } = this;
		for (let i = 0; i < this.r0 * cols; i++) if (this.kind[i] === STONE) s++;
		for (let i = this.r0 * cols; i < this.kind.length; i++) {
			if (this.kind[i] !== STONE) continue;
			const c = i % cols;
			const r = (i / cols) | 0;
			if (this.at(c - 1, r) === EMPTY || this.at(c + 1, r) === EMPTY || this.at(c, r + 1) === EMPTY || this.at(c, r - 1) === EMPTY) s++;
		}
		return s;
	}

	count(k: number): number {
		let s = 0;
		for (let i = this.r0 * this.cols; i < this.kind.length; i++) if (this.kind[i] === k) s++;
		return s;
	}
}
