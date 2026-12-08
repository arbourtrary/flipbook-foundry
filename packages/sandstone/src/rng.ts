// Seeded randomness. Every glyph's weathering is reproducible from
// (seed, character), so a font re-bakes byte-identical.

export type Rng = () => number;

export function mulberry32(seed: number): Rng {
	let a = seed >>> 0;
	return () => {
		a = (a + 0x6d2b79f5) >>> 0;
		let t = a;
		t = Math.imul(t ^ (t >>> 15), t | 1);
		t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
		return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
	};
}

/** FNV-1a over the parts, for deriving per-glyph seeds. */
export function hashSeed(...parts: (string | number)[]): number {
	let h = 0x811c9dc5;
	for (const p of parts) {
		const s = String(p);
		for (let i = 0; i < s.length; i++) {
			h ^= s.charCodeAt(i);
			h = Math.imul(h, 0x01000193);
		}
		h ^= 0xff;
		h = Math.imul(h, 0x01000193);
	}
	return h >>> 0;
}

export function gauss(rng: Rng): number {
	const u = Math.max(rng(), 1e-12);
	return Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * rng());
}

/** Poisson-distributed count (Knuth; fine for small means). */
export function poisson(rng: Rng, mean: number): number {
	if (mean <= 0) return 0;
	const l = Math.exp(-mean);
	let k = 0;
	let p = 1;
	do {
		k++;
		p *= rng();
	} while (p > l);
	return k - 1;
}

/**
 * Fractal value noise sampled at n integer positions, normalised to mean 0
 * and standard deviation 1. `scale` is the wavelength of the coarsest octave
 * in samples.
 */
export function fbm1(rng: Rng, n: number, scale: number, octaves = 4): Float32Array {
	const out = new Float32Array(n);
	let amp = 1;
	let wave = Math.max(1, scale);
	for (let o = 0; o < octaves; o++) {
		const knots = Math.ceil(n / wave) + 2;
		const v = Array.from({ length: knots }, () => rng() * 2 - 1);
		for (let i = 0; i < n; i++) {
			const t = i / wave;
			const k = Math.floor(t);
			const f = t - k;
			const s = f * f * (3 - 2 * f);
			out[i] += amp * (v[k] * (1 - s) + v[k + 1] * s);
		}
		amp *= 0.5;
		wave = Math.max(1, wave / 2);
	}
	let mean = 0;
	for (const x of out) mean += x;
	mean /= n || 1;
	let sd = 0;
	for (const x of out) sd += (x - mean) ** 2;
	sd = Math.sqrt(sd / (n || 1)) || 1;
	for (let i = 0; i < n; i++) out[i] = (out[i] - mean) / sd;
	return out;
}
