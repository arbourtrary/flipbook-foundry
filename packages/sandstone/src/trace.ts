// Grain mask → outline. The union of filled cells is traced as rectilinear
// contours (corners only), oriented so filled area is always on the left:
// outer contours run counter-clockwise and holes clockwise, which is what
// the nonzero rule wants in a CFF font.

import type { Grid } from './raster';

export type Contour = number[]; // flat x,y in font units

export function trace(mask: Uint8Array, g: Grid): Contour[] {
	const { cols, rows } = g;
	const W = cols + 1;
	const on = (c: number, r: number) => c >= 0 && r >= 0 && c < cols && r < rows && mask[r * cols + c] === 1;
	// Directed boundary edges keyed by their start vertex. A vertex has at
	// most two outgoing edges (where two cells touch only at a corner).
	const out = new Map<number, number[]>();
	const add = (x0: number, y0: number, x1: number, y1: number) => {
		const k = y0 * W + x0;
		const e = y1 * W + x1;
		const l = out.get(k);
		if (l) l.push(e);
		else out.set(k, [e]);
	};
	for (let r = 0; r < rows; r++)
		for (let c = 0; c < cols; c++) {
			if (!on(c, r)) continue;
			if (!on(c, r - 1)) add(c, r, c + 1, r);
			if (!on(c + 1, r)) add(c + 1, r, c + 1, r + 1);
			if (!on(c, r + 1)) add(c + 1, r + 1, c, r + 1);
			if (!on(c - 1, r)) add(c, r + 1, c, r);
		}
	const contours: Contour[] = [];
	for (const start of [...out.keys()].sort((a, b) => a - b)) {
		while (out.get(start)?.length) {
			const pts: number[] = [start];
			let prev = start;
			let cur = out.get(start)!.shift()!;
			while (cur !== start) {
				pts.push(cur);
				const l = out.get(cur)!;
				let pick = 0;
				if (l.length > 1) {
					// At a pinch take the left turn, so corner-touching cells
					// trace as separate loops.
					const dx = (cur % W) - (prev % W);
					const dy = Math.floor(cur / W) - Math.floor(prev / W);
					pick = l.findIndex((n) => {
						const ex = (n % W) - (cur % W);
						const ey = Math.floor(n / W) - Math.floor(cur / W);
						return dx * ey - dy * ex > 0;
					});
					if (pick < 0) pick = 0;
				}
				prev = cur;
				cur = l.splice(pick, 1)[0];
			}
			// Keep corners only.
			const n = pts.length;
			const flat: number[] = [];
			for (let i = 0; i < n; i++) {
				const a = pts[(i + n - 1) % n];
				const b = pts[i];
				const c = pts[(i + 1) % n];
				const ax = a % W, ay = Math.floor(a / W);
				const bx = b % W, by = Math.floor(b / W);
				const cx = c % W, cy = Math.floor(c / W);
				if ((bx - ax) * (cy - by) - (by - ay) * (cx - bx) === 0) continue;
				flat.push((bx + g.colMin) * g.s, (by + g.rowMin) * g.s);
			}
			if (flat.length >= 8) contours.push(flat);
		}
	}
	return contours;
}

/** Stable key for deduplicating identical outlines. */
export function contourKey(cs: Contour[]): string {
	return cs.map((c) => c.join(',')).join('|');
}
