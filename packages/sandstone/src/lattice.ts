// Lattice-spring statics for a cemented granular solid (Born model).
//
// Every grain is a node; cement bridges between neighbouring grains are
// bonds with a normal stiffness kn along the bond and a shear stiffness ks
// across it, so a bond's stiffness tensor is  ks·I + (kn − ks)·n nᵀ.  The
// structure is loaded by its own weight (plus any sand resting on it and
// trampling kicks) and held by fixed nodes; K u = f is solved matrix-free
// with Jacobi-preconditioned conjugate gradients, warm-started from the
// previous step's displacements, which barely change between steps.
//
// Bond forces then follow from the relative displacement:
//   N = kn (Δu·n)   tension positive
//   S = ks |Δu·t|
// and failure is checked against a brittle tension cut-off, Mohr–Coulomb
// shear with friction, and a compressive crushing limit.

export interface Lattice {
	n: number;
	fixed: Uint8Array;
	fx: Float64Array;
	fy: Float64Array;
	/** Bond endpoints (node indices). */
	a: Int32Array;
	b: Int32Array;
	nx: Float64Array;
	ny: Float64Array;
	kn: Float64Array;
	ks: Float64Array;
	nb: number;
}

export function solve(L: Lattice, ux: Float64Array, uy: Float64Array, tol = 1e-5, maxIter = 600): number {
	const { n, fixed, a, b, nx, ny, kn, ks, nb } = L;
	const dx = new Float64Array(n);
	const dy = new Float64Array(n);
	for (let k = 0; k < nb; k++) {
		const kx = ks[k] + (kn[k] - ks[k]) * nx[k] * nx[k];
		const ky = ks[k] + (kn[k] - ks[k]) * ny[k] * ny[k];
		dx[a[k]] += kx;
		dy[a[k]] += ky;
		dx[b[k]] += kx;
		dy[b[k]] += ky;
	}
	for (let i = 0; i < n; i++) {
		// A free grain with no bonds would be singular; components are built so
		// this never happens, but keep the preconditioner finite regardless.
		dx[i] = dx[i] > 0 ? 1 / dx[i] : 0;
		dy[i] = dy[i] > 0 ? 1 / dy[i] : 0;
		if (fixed[i]) {
			ux[i] = 0;
			uy[i] = 0;
		}
	}
	const mul = (px: Float64Array, py: Float64Array, ox: Float64Array, oy: Float64Array) => {
		ox.fill(0);
		oy.fill(0);
		for (let k = 0; k < nb; k++) {
			const i = a[k];
			const j = b[k];
			const ddx = px[j] - px[i];
			const ddy = py[j] - py[i];
			const d = (kn[k] - ks[k]) * (ddx * nx[k] + ddy * ny[k]);
			const tx = ks[k] * ddx + d * nx[k];
			const ty = ks[k] * ddy + d * ny[k];
			ox[i] -= tx;
			oy[i] -= ty;
			ox[j] += tx;
			oy[j] += ty;
		}
		for (let i = 0; i < n; i++)
			if (fixed[i]) {
				ox[i] = 0;
				oy[i] = 0;
			}
	};
	const rx = new Float64Array(n);
	const ry = new Float64Array(n);
	const zx = new Float64Array(n);
	const zy = new Float64Array(n);
	const px = new Float64Array(n);
	const py = new Float64Array(n);
	const qx = new Float64Array(n);
	const qy = new Float64Array(n);
	mul(ux, uy, qx, qy);
	let fnorm = 0;
	for (let i = 0; i < n; i++) {
		if (fixed[i]) continue;
		rx[i] = L.fx[i] - qx[i];
		ry[i] = L.fy[i] - qy[i];
		fnorm += L.fx[i] * L.fx[i] + L.fy[i] * L.fy[i];
	}
	fnorm = Math.sqrt(fnorm) || 1;
	let rz = 0;
	for (let i = 0; i < n; i++) {
		zx[i] = rx[i] * dx[i];
		zy[i] = ry[i] * dy[i];
		px[i] = zx[i];
		py[i] = zy[i];
		rz += rx[i] * zx[i] + ry[i] * zy[i];
	}
	let it = 0;
	for (; it < maxIter; it++) {
		let rn = 0;
		for (let i = 0; i < n; i++) rn += rx[i] * rx[i] + ry[i] * ry[i];
		if (Math.sqrt(rn) <= tol * fnorm) break;
		mul(px, py, qx, qy);
		let pq = 0;
		for (let i = 0; i < n; i++) pq += px[i] * qx[i] + py[i] * qy[i];
		if (pq <= 0) break;
		const alpha = rz / pq;
		let rz2 = 0;
		for (let i = 0; i < n; i++) {
			ux[i] += alpha * px[i];
			uy[i] += alpha * py[i];
			rx[i] -= alpha * qx[i];
			ry[i] -= alpha * qy[i];
			zx[i] = rx[i] * dx[i];
			zy[i] = ry[i] * dy[i];
			rz2 += rx[i] * zx[i] + ry[i] * zy[i];
		}
		const beta = rz2 / rz;
		rz = rz2;
		for (let i = 0; i < n; i++) {
			px[i] = zx[i] + beta * px[i];
			py[i] = zy[i] + beta * py[i];
		}
	}
	return it;
}

/** Normal (tension +) and shear force carried by every bond. */
export function bondForces(L: Lattice, ux: Float64Array, uy: Float64Array, N: Float64Array, S: Float64Array) {
	for (let k = 0; k < L.nb; k++) {
		const ddx = ux[L.b[k]] - ux[L.a[k]];
		const ddy = uy[L.b[k]] - uy[L.a[k]];
		N[k] = L.kn[k] * (ddx * L.nx[k] + ddy * L.ny[k]);
		S[k] = L.ks[k] * Math.abs(-ddx * L.ny[k] + ddy * L.nx[k]);
	}
}
