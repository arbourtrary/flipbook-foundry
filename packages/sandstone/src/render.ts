// Grains → organic outlines.
//
// The simulation works on grains, but nothing about the letter should look
// like a grid. Each frame is drawn from a continuous field sampled k times
// finer than the grains:
//
//   stone = min(original outline coverage, 1 − blur(grains lost))
//         ∪ blur(stone that has moved: fallen pieces)
//   sand  = blur(sand grains, each a little bigger or smaller than the next)
//
// Where nothing has been lost the field is the font's own coverage, so
// untouched edges keep the designer's curves exactly. Where grains are gone
// a Gaussian-blurred hole eats in, which gives pitted, rounded erosion; sand
// becomes soft lumpy heaps. The 0.5 isoline is traced with marching squares
// and lightly simplified.

import { coverage, flatten, type Grid, type PathCommand } from './raster';
import type { Contour } from './trace';
import { STONE, SAND } from './world';

export interface Shaper {
	grid: Grid;
	/** Samples per grain edge. */
	k: number;
	/** Fine sample grid (one sample per fine cell, at its centre). */
	fw: number;
	fh: number;
	/** Original outline coverage per fine sample (null: no glyph, e.g. a mound). */
	base: Float32Array | null;
	/** Grains that were stone at the start. */
	initial: Uint8Array;
	/** Of those, the ones in parts that never touched the ground (an i's dot). */
	aloft: Uint8Array;
}

export function shaper(grid: Grid, k: number, cmds: PathCommand[] | null, initial: Uint8Array | null): Shaper {
	const fw = grid.cols * k;
	const fh = grid.rows * k;
	let base: Float32Array | null = null;
	if (cmds) {
		const fine: Grid = { s: grid.s / k, colMin: grid.colMin * k, rowMin: grid.rowMin * k, cols: fw, rows: fh };
		base = coverage(flatten(cmds, grid.s / k / 2), fine, 3);
	}
	const init = initial ?? new Uint8Array(grid.cols * grid.rows);
	return { grid, k, fw, fh, base, initial: init, aloft: aloftOf(grid, init) };
}

/** Stone grains not 8-connected to the ground row. */
function aloftOf(grid: Grid, solid: Uint8Array): Uint8Array {
	const { cols, rows } = grid;
	const ground = -grid.rowMin;
	const reach = new Uint8Array(cols * rows);
	const stack: number[] = [];
	for (let r = 0; r <= Math.min(ground, rows - 1); r++)
		for (let c = 0; c < cols; c++) {
			const i = r * cols + c;
			if (solid[i]) (reach[i] = 1), stack.push(i);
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
				if (solid[j] && !reach[j]) (reach[j] = 1), stack.push(j);
			}
	}
	const out = new Uint8Array(cols * rows);
	for (let i = 0; i < out.length; i++) out[i] = solid[i] && !reach[i] ? 1 : 0;
	return out;
}

/** Deterministic per-grain size jitter, keyed by absolute position so shared mounds stay identical. */
function jitter(c: number, r: number): number {
	let h = Math.imul(c * 73856093 ^ r * 19349663, 0x9e3779b1) >>> 0;
	h ^= h >>> 15;
	return (h % 1000) / 1000;
}

/**
 * Gaussian blur of a per-grain weight map on the grain grid, then bilinear
 * upsampling to the fine samples. Blurring before upsampling costs k² less
 * and the result is just as smooth.
 */
function soft(sh: Shaper, weight: (i: number) => number, sigma: number): Float32Array {
	const { k, fw, fh, grid } = sh;
	const { cols, rows } = grid;
	const out = new Float32Array(fw * fh);
	const a = new Float32Array(cols * rows);
	let any = false;
	for (let i = 0; i < a.length; i++) {
		a[i] = weight(i);
		if (a[i]) any = true;
	}
	if (!any) return out;
	const rad = Math.ceil(sigma * 2.5);
	const ker = new Float32Array(rad * 2 + 1);
	let ks = 0;
	for (let i = 0; i < ker.length; i++) ks += ker[i] = Math.exp(-((i - rad) ** 2) / (2 * sigma * sigma));
	for (let i = 0; i < ker.length; i++) ker[i] /= ks;
	// Separable blur into a buffer padded by one cell, so the upsample below
	// needs no bounds checks.
	const b = new Float32Array(cols * rows);
	for (let r = 0; r < rows; r++) {
		const o = r * cols;
		for (let c = 0; c < cols; c++) {
			let s = 0;
			const t0 = Math.max(-rad, -c);
			const t1 = Math.min(rad, cols - 1 - c);
			for (let t = t0; t <= t1; t++) s += a[o + c + t] * ker[t + rad];
			b[o + c] = s;
		}
	}
	const pw = cols + 2;
	const pad = new Float32Array(pw * (rows + 2));
	for (let c = 0; c < cols; c++)
		for (let r = 0; r < rows; r++) {
			let s = 0;
			const t0 = Math.max(-rad, -r);
			const t1 = Math.min(rad, rows - 1 - r);
			for (let t = t0; t <= t1; t++) s += b[(r + t) * cols + c] * ker[t + rad];
			pad[(r + 1) * pw + c + 1] = s;
		}
	// Where each column samples, the same on every row.
	const cs = new Int32Array(fw);
	const fxs = new Float64Array(fw);
	for (let x = 0; x < fw; x++) {
		const u = (x + 0.5) / k - 0.5;
		cs[x] = Math.floor(u) + 1;
		fxs[x] = u - cs[x] + 1;
	}
	for (let y = 0; y < fh; y++) {
		const v = (y + 0.5) / k - 0.5;
		const r = Math.floor(v);
		const fy = v - r;
		const r0 = (r + 1) * pw;
		const r1 = r0 + pw;
		const o = y * fw;
		for (let x = 0; x < fw; x++) {
			const c = cs[x];
			const fx = fxs[x];
			out[o + x] = (pad[r0 + c] * (1 - fx) + pad[r0 + c + 1] * fx) * (1 - fy) + (pad[r1 + c] * (1 - fx) + pad[r1 + c + 1] * fx) * fy;
		}
	}
	return out;
}

export interface Fields {
	stone: Float32Array;
	sand: Float32Array;
	/** Fills the seam where stone and sand touch, and nowhere else. */
	bridge: Float32Array;
}

/**
 * Sand packed under at least two more grains reads as a solid body; the
 * loose skin above it is drawn grain by grain (see `grains`).
 */
/** Sand that rests on something, all the way down; the rest is falling. */
export function resting(grid: Grid, kind: Uint8Array): Uint8Array {
	const { cols, rows } = grid;
	const rest = new Uint8Array(cols * rows);
	for (let c = 0; c < cols; c++)
		for (let r = 0; r < rows; r++) {
			const i = r * cols + c;
			if (kind[i] !== SAND) continue;
			// The baseline holds sand even where no ground rock is drawn under it.
			rest[i] = r <= -grid.rowMin || (kind[i - cols] !== 0 && (kind[i - cols] !== SAND || rest[i - cols])) ? 1 : 0;
		}
	return rest;
}

export function packed(grid: Grid, kind: Uint8Array): Uint8Array {
	const { cols, rows } = grid;
	const core = new Uint8Array(cols * rows);
	const rest = resting(grid, kind);
	for (let c = 0; c < cols; c++) {
		let depth = 0;
		// Sand under stone carries it, and is drawn solid so the stone is
		// seen to rest on something, never to hover over loose grains.
		// Only the two grains right under it: a whole column switching with
		// the stone above would flicker as one block.
		let capped = 0;
		for (let r = rows - 1; r >= 0; r--) {
			const i = r * cols + c;
			if (kind[i] === SAND) {
				const l = c > 0 && kind[i - 1] !== 0;
				const rt = c < cols - 1 && kind[i + 1] !== 0;
				if (rest[i] && ((depth >= 2 && l && rt) || capped > 0)) core[i] = 1;
				capped--;
				depth++;
			} else if (kind[i] === 0) {
				depth = 0;
				capped = 0;
			} else if (kind[i] === STONE) capped = 2;
		}
	}
	return core;
}

export function fields(sh: Shaper, kind: Uint8Array): Fields {
	const { grid, initial, base } = sh;
	const core = packed(grid, kind);
	const lost = soft(sh, (i) => (initial[i] && kind[i] !== STONE ? 1 : 0), 1.1);
	// The outline only stands where original stone still stands nearby, so
	// hairlines and serifs go when the stone they hang from goes.
	const held = soft(sh, (i) => (initial[i] && kind[i] === STONE ? 1 : 0), 1.0);
	const moved = soft(sh, (i) => (!initial[i] && kind[i] === STONE ? 1 : 0), 0.8);
	const sand = soft(
		sh,
		(i) => (core[i] ? 0.5 + 0.4 * jitter((i % grid.cols) + grid.colMin, ((i / grid.cols) | 0) + grid.rowMin) : 0),
		0.6
	);
	const solid = soft(sh, (i) => (kind[i] === STONE ? 1 : 0), 0.6);
	// A thin neck of stone the simulation still holds together is drawn
	// as a neck, never as a gap: the smooth carving may round it, not cut it.
	// Grains bonded only corner to corner still bear on each other, so the
	// cell between them counts as stone too.
	const { cols, rows } = grid;
	const neck = new Uint8Array(cols * rows);
	for (let r = 0; r < rows - 1; r++)
		for (let c = 0; c < cols; c++) {
			const i = r * cols + c;
			if (kind[i] !== STONE) continue;
			if (c < cols - 1 && kind[i + cols + 1] === STONE && kind[i + 1] !== STONE && kind[i + cols] !== STONE) neck[i + 1] = 1;
			if (c > 0 && kind[i + cols - 1] === STONE && kind[i - 1] !== STONE && kind[i + cols] !== STONE) neck[i - 1] = 1;
		}
	const spine = soft(sh, (i) => (kind[i] === STONE || neck[i] ? 1 : 0), 0.5);
	const n = sh.fw * sh.fh;
	const bridge = new Float32Array(n);
	for (let i = 0; i < n; i++) bridge[i] = Math.min(solid[i] * 1.6, sand[i] * 3);
	const stone = new Float32Array(n);
	const sandF = new Float32Array(n);
	for (let i = 0; i < n; i++) {
		const keep = 1 - Math.min(1, lost[i] * 1.25);
		const carved = base ? Math.min(base[i], keep, held[i] * 2) : 0;
		const mv = Math.min(1, moved[i] * 1.5);
		// The spine never reaches past the letter's own edge: a grain cell
		// overhangs the outline it was cut from, and an unworn letter must
		// draw exactly as designed.
		const sp = base ? Math.min(spine[i], Math.max(base[i] * 1.6, mv)) : spine[i];
		stone[i] = Math.max(carved, mv, sp);
		sandF[i] = Math.min(1, sand[i] * 1.6);
	}
	return { stone, sand: sandF, bridge };
}

/** Marching squares at `iso`, filled side on the left; simplified to `tol` font units. */
export function isolines(sh: Shaper, f: Float32Array, iso = 0.5, tol?: number): Contour[] {
	const { fw, fh, grid, k } = sh;
	const step = grid.s / k;
	const x0 = grid.colMin * grid.s + step / 2;
	const y0 = grid.rowMin * grid.s + step / 2;
	// Padded sample access: outside the grid is empty, so every contour closes.
	const W = fw + 2;
	const H = fh + 2;
	const P = new Float32Array(W * H);
	for (let j = 1; j <= fh; j++) P.set(f.subarray((j - 1) * fw, j * fw), j * W + 1);
	const v = (i: number, j: number) => P[j * W + i];
	// Edge ids: horizontal edge (i,j)-(i+1,j) = 2*(j*W+i); vertical (i,j)-(i,j+1) = 2*(j*W+i)+1.
	const pt = new Map<number, [number, number]>();
	const point = (e: number): [number, number] => {
		let p = pt.get(e);
		if (p) return p;
		const cell = e >> 1;
		const i = cell % W;
		const j = (cell / W) | 0;
		const a = v(i, j);
		const b = e & 1 ? v(i, j + 1) : v(i + 1, j);
		const t = Math.abs(b - a) < 1e-9 ? 0.5 : (iso - a) / (b - a);
		const xi = (e & 1 ? i : i + t) - 1;
		const yj = (e & 1 ? j + t : j) - 1;
		p = [x0 + xi * step, y0 + yj * step];
		pt.set(e, p);
		return p;
	};
	const next = new Map<number, number>();
	for (let j = 0; j < H - 1; j++)
		for (let i = 0; i < W - 1; i++) {
			// Most cells are wholly in or out: decide that before anything else.
			const o = j * W + i;
			const q = (P[o] >= iso ? 1 : 0) + (P[o + 1] >= iso ? 1 : 0) + (P[o + W + 1] >= iso ? 1 : 0) + (P[o + W] >= iso ? 1 : 0);
			if (q === 0 || q === 4) continue;
			const c = [v(i, j), v(i + 1, j), v(i + 1, j + 1), v(i, j + 1)];
			const ins = c.map((x) => x >= iso);
			if (ins.every((b) => b) || ins.every((b) => !b)) continue;
			// Edges counter-clockwise: bottom, right, top, left.
			const edges = [2 * (j * W + i), 2 * (j * W + i + 1) + 1, 2 * ((j + 1) * W + i), 2 * (j * W + i) + 1];
			const outs: number[] = [];
			const intos: number[] = [];
			for (let e = 0; e < 4; e++) {
				if (ins[e] && !ins[(e + 1) % 4]) outs.push(e);
				if (!ins[e] && ins[(e + 1) % 4]) intos.push(e);
			}
			if (outs.length === 1) next.set(edges[outs[0]], edges[intos[0]]);
			else {
				// Saddle: join the inside corners through the centre when it is inside.
				const centre = (c[0] + c[1] + c[2] + c[3]) / 4 >= iso;
				for (const o of outs) {
					let m = o;
					do m = centre ? (m + 1) % 4 : (m + 3) % 4;
					while (!intos.includes(m));
					next.set(edges[o], edges[m]);
				}
			}
		}
	const out: Contour[] = [];
	const seen = new Set<number>();
	const tolerance = tol ?? step * 0.35;
	for (const start of next.keys()) {
		if (seen.has(start)) continue;
		const loop: number[] = [];
		let e: number | undefined = start;
		while (e !== undefined && !seen.has(e)) {
			seen.add(e);
			const p = point(e);
			loop.push(p[0], p[1]);
			e = next.get(e);
		}
		const s = simplify(loop, tolerance);
		if (s.length >= 6 && Math.abs(area(s)) > step * step * 0.6) out.push(s.map((x) => Math.round(x)));
	}
	return out;
}

function area(c: number[]): number {
	let a = 0;
	const n = c.length / 2;
	for (let i = 0; i < n; i++) {
		const j = (i + 1) % n;
		a += c[i * 2] * c[j * 2 + 1] - c[j * 2] * c[i * 2 + 1];
	}
	return a / 2;
}

/** Ramer–Douglas–Peucker on a closed loop. */
function simplify(c: number[], tol: number): number[] {
	const n = c.length / 2;
	if (n < 4) return c;
	// Split the loop at its two farthest-apart points, simplify both halves.
	let far = 0;
	let best = -1;
	for (let i = 1; i < n; i++) {
		const d = (c[i * 2] - c[0]) ** 2 + (c[i * 2 + 1] - c[1]) ** 2;
		if (d > best) {
			best = d;
			far = i;
		}
	}
	const keep = new Uint8Array(n);
	keep[0] = keep[far] = 1;
	const rdp = (a: number, b: number) => {
		// indices a..b along the loop (b may wrap)
		const ax = c[(a % n) * 2], ay = c[(a % n) * 2 + 1];
		const bx = c[(b % n) * 2], by = c[(b % n) * 2 + 1];
		const len = Math.hypot(bx - ax, by - ay) || 1e-9;
		let dmax = 0;
		let idx = -1;
		for (let i = a + 1; i < b; i++) {
			const px = c[(i % n) * 2], py = c[(i % n) * 2 + 1];
			const d = Math.abs((bx - ax) * (ay - py) - (ax - px) * (by - ay)) / len;
			if (d > dmax) {
				dmax = d;
				idx = i;
			}
		}
		if (dmax > tol && idx > 0) {
			keep[idx % n] = 1;
			rdp(a, idx);
			rdp(idx, b);
		}
	};
	rdp(0, far);
	rdp(far, n);
	const out: number[] = [];
	for (let i = 0; i < n; i++) if (keep[i]) out.push(c[i * 2], c[i * 2 + 1]);
	return out;
}

/** The glyph outline for one frame: stone, packed sand, and loose grains. */
export function outline(sh: Shaper, kind: Uint8Array): Contour[] {
	const f = fields(sh, kind);
	// Loose sand bears weight even where it is drawn grain by grain.
	const rest = soft(sh, (i) => (kind[i] === SAND ? 1 : 0), 0.6);
	return [...isolines(sh, grounded(sh, union(f), kind, rest)), ...grains(sh, kind)];
}

/**
 * Nothing hangs in the air. A drawn piece that does not reach the ground
 * stays only if it is still a mounted part of the original letter (the dot
 * of an i, a quote, on its pin). Anything else floating is a crumb the
 * smooth outline split off a thin stroke: it is not drawn.
 */
export function grounded(sh: Shaper, f: Float32Array, kind: Uint8Array, rest?: Float32Array): Float32Array {
	const { fw, fh, k, grid, aloft } = sh;
	const { cols, rows } = grid;
	// Which grains stand, by the simulation's own rule: stone joined through
	// touching stone to the ground, or to a mounted part of the letter.
	const ground = -grid.rowMin;
	const held = new Uint8Array(cols * rows);
	const st: number[] = [];
	for (let i = 0; i < kind.length; i++)
		if (kind[i] === STONE && (((i / cols) | 0) <= ground || aloft[i])) (held[i] = 1), st.push(i);
	while (st.length) {
		const i = st.pop()!;
		const c = i % cols;
		const r = (i / cols) | 0;
		for (let dr = -1; dr <= 1; dr++)
			for (let dc = -1; dc <= 1; dc++) {
				const cc = c + dc;
				const rr = r + dr;
				if (cc < 0 || rr < 0 || cc >= cols || rr >= rows) continue;
				const j = rr * cols + cc;
				if (kind[j] === STONE && !held[j]) (held[j] = 1), st.push(j);
			}
	}
	const label = new Int32Array(fw * fh).fill(-1);
	const out = new Float32Array(f);
	const stack: number[] = [];
	const members: number[] = [];
	const solid = (i: number) => f[i] >= 0.5 || (rest ? rest[i] >= 0.35 : false);
	for (let s = 0; s < f.length; s++) {
		if (f[s] < 0.5 || label[s] >= 0) continue;
		members.length = 0;
		let touches = false;
		label[s] = s;
		stack.push(s);
		while (stack.length) {
			const i = stack.pop()!;
			members.push(i);
			const x = i % fw;
			const y = (i / fw) | 0;
			if (!touches) {
				const g = Math.min(rows - 1, (y / k) | 0) * cols + Math.min(cols - 1, (x / k) | 0);
				if ((kind[g] === STONE && held[g]) || kind[g] === SAND) touches = true;
			}
			for (let dy = -1; dy <= 1; dy++)
				for (let dx = -1; dx <= 1; dx++) {
					const xx = x + dx;
					const yy = y + dy;
					if (xx < 0 || yy < 0 || xx >= fw || yy >= fh) continue;
					const j = yy * fw + xx;
					if (label[j] < 0 && solid(j)) {
						label[j] = s;
						stack.push(j);
					}
				}
		}
		if (!touches) for (const i of members) if (f[i] >= 0.5) out[i] = 0;
	}
	return out;
}

function hash(c: number, r: number, salt: number): number {
	let h = Math.imul((c * 73856093) ^ (r * 19349663) ^ (salt * 83492791), 0x9e3779b1) >>> 0;
	h ^= h >>> 15;
	h = Math.imul(h, 0x85ebca6b) >>> 0;
	h ^= h >>> 13;
	return (h % 10007) / 10007;
}

/**
 * Loose sand, drawn grain by grain: a small irregular pentagon per grain,
 * fewer of them the nearer the surface, so a heap thins out into air like
 * a stipple and reads lighter than stone. Everything is keyed by absolute
 * position, so identical heaps draw identically and dedupe.
 */
export function grains(sh: Shaper, kind: Uint8Array): Contour[] {
	const { grid } = sh;
	const { cols, rows, s } = grid;
	const core = packed(grid, kind);
	const rest = resting(grid, kind);
	const out: Contour[] = [];
	for (let c = 0; c < cols; c++) {
		let depth = 0;
		for (let r = rows - 1; r >= 0; r--) {
			const i = r * cols + c;
			const kd = kind[i];
			if (kd !== SAND) {
				depth = kd === 0 ? 0 : depth;
				continue;
			}
			const d = depth++;
			if (core[i]) continue;
			const ac = c + grid.colMin;
			const ar = r + grid.rowMin;
			// Next to the packed body grains crowd; on the open surface they
			// scatter. Lone grains on the ground are kept: they are the wisp.
			const lone = (c === 0 || kind[i - 1] !== SAND) && (c === cols - 1 || kind[i + 1] !== SAND);
			// A grain in the air is falling: drawn as a faint trickle, a few
			// small grains, never a cloud.
			const falling = !rest[i];
			const p = falling ? 0.3 : lone ? 0.7 : d === 0 ? 0.5 : 0.75;
			if (hash(ac, ar, 1) > p) continue;
			const cx = (ac + 0.5 + (hash(ac, ar, 2) - 0.5) * 0.6) * s;
			const cy = (ar + 0.5 - hash(ac, ar, 3) * 0.3) * s;
			const rad = s * (falling ? 0.28 : 0.4 + 0.25 * hash(ac, ar, 4));
			const rot = hash(ac, ar, 5) * Math.PI * 2;
			const pts: number[] = [];
			for (let v = 0; v < 5; v++) {
				const a = rot + (v / 5) * Math.PI * 2;
				const rr = rad * (0.75 + 0.5 * hash(ac, ar, 6 + v));
				pts.push(Math.round(cx + Math.cos(a) * rr), Math.round(cy + Math.sin(a) * rr));
			}
			out.push(pts);
		}
	}
	return out;
}

/** Stone and sand as one material, as the font draws them. */
export function union(f: Fields): Float32Array {
	const all = new Float32Array(f.stone.length);
	for (let i = 0; i < all.length; i++) all[i] = Math.max(f.stone[i], f.sand[i], f.bridge[i]);
	return all;
}
