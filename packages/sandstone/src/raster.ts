// Glyph outline → grain grid. Outlines are flattened to polygons and
// scan-converted with the nonzero rule at ss×ss samples per cell; a cell is
// stone when at least `threshold` of it is covered.

export interface PathCommand {
	type: 'M' | 'L' | 'Q' | 'C' | 'Z';
	x?: number;
	y?: number;
	x1?: number;
	y1?: number;
	x2?: number;
	y2?: number;
}

/** A cell grid laid over a glyph, in font units (y up). */
export interface Grid {
	/** Font units per cell edge. */
	s: number;
	/** Column of cell 0 (font x = (colMin + c) * s). */
	colMin: number;
	/** Row of cell 0 (font y = (rowMin + r) * s); rowMin < 0, row −rowMin sits on the baseline. */
	rowMin: number;
	cols: number;
	rows: number;
}

type Poly = number[]; // flat x,y,x,y…

export function flatten(cmds: PathCommand[], tol = 4): Poly[] {
	const polys: Poly[] = [];
	let cur: Poly = [];
	let x = 0;
	let y = 0;
	let sx = 0;
	let sy = 0;
	const close = () => {
		if (cur.length >= 6) polys.push(cur);
		cur = [];
	};
	for (const c of cmds) {
		switch (c.type) {
			case 'M':
				close();
				x = sx = c.x!;
				y = sy = c.y!;
				cur.push(x, y);
				break;
			case 'L':
				x = c.x!;
				y = c.y!;
				cur.push(x, y);
				break;
			case 'Q': {
				const n = Math.max(2, Math.ceil(Math.hypot(c.x! - x, c.y! - y) / (tol * 6)));
				for (let i = 1; i <= n; i++) {
					const t = i / n;
					const u = 1 - t;
					cur.push(u * u * x + 2 * u * t * c.x1! + t * t * c.x!, u * u * y + 2 * u * t * c.y1! + t * t * c.y!);
				}
				x = c.x!;
				y = c.y!;
				break;
			}
			case 'C': {
				const n = Math.max(3, Math.ceil(Math.hypot(c.x! - x, c.y! - y) / (tol * 5)));
				for (let i = 1; i <= n; i++) {
					const t = i / n;
					const u = 1 - t;
					cur.push(
						u * u * u * x + 3 * u * u * t * c.x1! + 3 * u * t * t * c.x2! + t * t * t * c.x!,
						u * u * u * y + 3 * u * u * t * c.y1! + 3 * u * t * t * c.y2! + t * t * t * c.y!
					);
				}
				x = c.x!;
				y = c.y!;
				break;
			}
			case 'Z':
				x = sx;
				y = sy;
				close();
				break;
		}
	}
	close();
	return polys;
}

/** Fractional coverage of every cell by the polygons (nonzero winding). */
export function coverage(polys: Poly[], g: Grid, ss = 4): Float32Array {
	const cov = new Float32Array(g.cols * g.rows);
	const inc = 1 / (ss * ss);
	const xs: number[] = [];
	const ws: number[] = [];
	const order: number[] = [];
	for (let r = 0; r < g.rows; r++) {
		for (let j = 0; j < ss; j++) {
			const sy = (g.rowMin + r + (j + 0.5) / ss) * g.s;
			xs.length = 0;
			ws.length = 0;
			for (const p of polys) {
				const n = p.length / 2;
				for (let k = 0; k < n; k++) {
					const x0 = p[k * 2];
					const y0 = p[k * 2 + 1];
					const k1 = (k + 1) % n;
					const x1 = p[k1 * 2];
					const y1 = p[k1 * 2 + 1];
					if (y0 === y1) continue;
					const up = y1 > y0;
					const lo = up ? y0 : y1;
					const hi = up ? y1 : y0;
					if (sy < lo || sy >= hi) continue;
					xs.push(x0 + ((sy - y0) / (y1 - y0)) * (x1 - x0));
					ws.push(up ? 1 : -1);
				}
			}
			if (!xs.length) continue;
			order.length = xs.length;
			for (let i = 0; i < xs.length; i++) order[i] = i;
			order.sort((a, b) => xs[a] - xs[b]);
			let wind = 0;
			for (let i = 0; i < order.length - 1; i++) {
				wind += ws[order[i]];
				if (!wind) continue;
				const xa = xs[order[i]];
				const xb = xs[order[i + 1]];
				// Sample columns whose centre lies in [xa, xb).
				const ca = Math.ceil(xa / g.s * ss - 0.5) - g.colMin * ss;
				const cb = Math.ceil(xb / g.s * ss - 0.5) - g.colMin * ss;
				for (let q = Math.max(0, ca); q < Math.min(cb, g.cols * ss); q++) cov[r * g.cols + ((q / ss) | 0)] += inc;
			}
		}
	}
	return cov;
}
