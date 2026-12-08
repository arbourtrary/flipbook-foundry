// Frame-by-frame audit of a weathered font, drawn exactly as the font draws it.
//
//   tsx scripts/sandstone-frames.ts <font> [--chars abc] [--grain 96] [--frames 64]
//
// For every character it rasterises each frame's outline and reports:
//   jump   – area that changed since the previous frame, as a share of the
//            letter's original area (what the reader perceives as a "jump")
//   float  – drawn pieces that neither reach the ground nor overlap a part
//            of the original letter that was itself floating (an i's dot)
// plus where the time goes (simulation vs drawing).

import { readFile, writeFile } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { parseFont, glyphInputs, weatherChar, shaperFor, DEFAULT_BAKE } from '../packages/sandstone/src/bake.ts';
import { endings } from '../packages/sandstone/src/piles.ts';
import { outline, shaper } from '../packages/sandstone/src/render.ts';
import { coverage, flatten, type Grid } from '../packages/sandstone/src/raster.ts';

const args = process.argv.slice(2);
const flag = (k: string, d: string) => {
	const i = args.indexOf(`--${k}`);
	return i >= 0 ? args[i + 1] : d;
};
const file = args.find((a) => !a.startsWith('--') && !args[args.indexOf(a) - 1]?.startsWith('--'));
if (!file) throw new Error('usage: sandstone-frames <font> [--chars abc]');
const buf = await readFile(file);
const font = parseFont(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength) as ArrayBuffer);
const upm = font.unitsPerEm;
const opts = {
	...DEFAULT_BAKE,
	grain: Number(flag('grain', String(DEFAULT_BAKE.grain))),
	frames: Number(flag('frames', String(DEFAULT_BAKE.frames))),
	weather: { ...DEFAULT_BAKE.weather, ...JSON.parse(flag('weather', '{}')) }
};
const inputs = glyphInputs(font, flag('chars', 'abcdefghijklmnopqrstuvwxyzAEHMNORSW'));

let tSim = 0;
let tDraw = 0;
const runs = inputs.map((x) => {
	const t = performance.now();
	const r = weatherChar(x, upm, opts);
	tSim += performance.now() - t;
	return r;
});
const live = inputs.map((x, i) => ({ x, run: runs[i]! })).filter((e) => e.run);
const ends = endings(
	live.map((e) => ({ grid: e.run.grid, last: e.run.frames[e.run.frames.length - 1], advance: e.x.advance })),
	opts.piles,
	opts.ending,
	upm,
	opts.grain
);

const all: number[] = [];
const worst: { j: number; a: Uint8Array; b: Uint8Array; w: number; h: number; label: string }[] = [];
const report: { ch: string; frames: number; max: number; at: number; p90: number; over: number; floats: number[] }[] = [];
const LIMIT = Number(flag('limit', '0.04'));
// --show s45,g50: put these transitions in the --png instead of the worst.
const SHOW = flag('show', '').split(',').filter(Boolean);
live.forEach(({ x, run }, n) => {
	const t = performance.now();
	const sh = shaperFor(x, run, opts.smooth);
	const end = ends[n];
	const contours = [
		...run.frames.slice(0).map((k, i) => (i === 0 ? null : outline(sh, k))),
		...end.kinds.map((k) => outline(sh, k)),
		outline(shaper(end.final.grid, opts.smooth, null, null), end.final.kind)
	];
	tDraw += performance.now() - t;
	// A common raster: the run's grid at half-grain resolution, in font units.
	const g = run.grid;
	const R: Grid = { s: g.s / 2, colMin: g.colMin * 2, rowMin: g.rowMin * 2, cols: g.cols * 2, rows: g.rows * 2 };
	const masks = contours.map((c, i) => {
		const cov = i === 0 ? coverage(flatten(x.cmds as never, 2), R, 2) : coverage(c!, R, 2);
		return Uint8Array.from(cov, (v) => (v >= 0.5 ? 1 : 0));
	});
	const area0 = masks[0].reduce((s, v) => s + v, 0) || 1;
	const ground = -R.rowMin + 2; // rows at or below the baseline band
	const aloft = floating(masks[0], R, ground, null).flat();
	const aloftSet = new Uint8Array(masks[0].length);
	for (const i of aloft) aloftSet[i] = 1;
	const jumps: number[] = [];
	const floats: number[] = [];
	for (let f = 1; f < masks.length; f++) {
		let d = 0;
		for (let i = 0; i < masks[f].length; i++) if (masks[f][i] !== masks[f - 1][i]) d++;
		jumps.push(d / area0);
		const label = `${x.ch}${f}`;
		if (!SHOW.length || SHOW.includes(label)) {
			worst.push({ j: SHOW.length ? 1 - SHOW.indexOf(label) / 100 : d / area0, a: masks[f - 1], b: masks[f], w: R.cols, h: R.rows, label });
			worst.sort((p, q) => q.j - p.j);
			worst.length = Math.min(worst.length, 8);
		}
		const fl = floating(masks[f], R, ground, aloftSet).filter((c) => c.length / area0 > 0.004);
		if (fl.length) floats.push(f);
	}
	all.push(...jumps);
	const sorted = [...jumps].sort((a, b) => a - b);
	const max = sorted[sorted.length - 1];
	report.push({
		ch: x.ch,
		frames: masks.length,
		max,
		at: jumps.indexOf(max) + 1,
		p90: sorted[Math.floor(sorted.length * 0.9)],
		over: jumps.filter((j) => j > LIMIT).length,
		floats
	});
});

/** Drawn pieces (8-connected) that reach neither the ground nor an originally floating part. */
function floating(m: Uint8Array, R: Grid, ground: number, aloft: Uint8Array | null): number[][] {
	const seen = new Uint8Array(m.length);
	const out: number[][] = [];
	for (let s = 0; s < m.length; s++) {
		if (!m[s] || seen[s]) continue;
		const comp: number[] = [];
		const st = [s];
		seen[s] = 1;
		let ok = false;
		while (st.length) {
			const i = st.pop()!;
			comp.push(i);
			const c = i % R.cols;
			const r = (i / R.cols) | 0;
			if (r <= ground || (aloft && aloft[i])) ok = true;
			for (let dr = -1; dr <= 1; dr++)
				for (let dc = -1; dc <= 1; dc++) {
					const cc = c + dc;
					const rr = r + dr;
					if (cc < 0 || rr < 0 || cc >= R.cols || rr >= R.rows) continue;
					const j = rr * R.cols + cc;
					if (m[j] && !seen[j]) (seen[j] = 1), st.push(j);
				}
		}
		if (!ok) out.push(comp);
	}
	return out;
}

const pct = (v: number) => `${(v * 100).toFixed(1)}%`;
report.sort((a, b) => b.max - a.max);
console.log('char  frames  biggest jump (frame)  p90    frames over limit  floating frames');
for (const r of report)
	console.log(
		`${r.ch.padEnd(5)} ${String(r.frames).padStart(6)}  ${pct(r.max).padStart(7)} (${String(r.at).padStart(2)})        ${pct(r.p90).padStart(6)}  ${String(r.over).padStart(4)}               ${r.floats.length ? r.floats.join(',') : '-'}`
	);
const s = [...all].sort((a, b) => a - b);
console.log(
	`\nall ${s.length} transitions: median ${pct(s[s.length >> 1])}, p90 ${pct(s[Math.floor(s.length * 0.9)])}, p99 ${pct(s[Math.floor(s.length * 0.99)])}, max ${pct(s[s.length - 1])}; over ${pct(LIMIT)}: ${s.filter((j) => j > LIMIT).length}`
);
console.log(`floating frames: ${report.reduce((t, r) => t + r.floats.length, 0)}`);
console.log(`time: simulate ${(tSim / 1000).toFixed(1)}s, draw ${(tDraw / 1000).toFixed(1)}s for ${live.length} characters`);

const out = flag('png', '');
if (out) {
	// Before | after pairs of the worst transitions, one pair per row.
	const W = Math.max(...worst.map((p) => p.w)) * 2 + 12;
	const H = worst.reduce((t, p) => t + p.h + 6, 0);
	const img = new Uint8Array(W * H).fill(250);
	let y0 = 0;
	for (const p of worst) {
		for (let y = 0; y < p.h; y++)
			for (let x = 0; x < p.w; x++) {
				const yy = y0 + p.h - 1 - y;
				if (p.a[y * p.w + x]) img[yy * W + x] = 20;
				if (p.b[y * p.w + x]) img[yy * W + p.w + 12 + x] = 20;
			}
		y0 += p.h + 6;
	}
	const raw = new Uint8Array((W + 1) * H);
	for (let y = 0; y < H; y++) raw.set(img.subarray(y * W, (y + 1) * W), y * (W + 1) + 1);
	const crcT = new Uint32Array(256).map((_, n) => {
		let c = n;
		for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
		return c >>> 0;
	});
	const crc = (b: Uint8Array) => {
		let c = 0xffffffff;
		for (const x of b) c = crcT[(c ^ x) & 0xff] ^ (c >>> 8);
		return (c ^ 0xffffffff) >>> 0;
	};
	const chunk = (t: string, d: Uint8Array) => {
		const o = new Uint8Array(12 + d.length);
		const v = new DataView(o.buffer);
		v.setUint32(0, d.length);
		for (let i = 0; i < 4; i++) o[4 + i] = t.charCodeAt(i);
		o.set(d, 8);
		v.setUint32(8 + d.length, crc(o.subarray(4, 8 + d.length)));
		return o;
	};
	const ih = new Uint8Array(13);
	new DataView(ih.buffer).setUint32(0, W);
	new DataView(ih.buffer).setUint32(4, H);
	ih.set([8, 0, 0, 0, 0], 8);
	const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ih), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())];
	await writeFile(out, Buffer.concat(parts));
	console.log('worst transitions:', worst.map((p) => `${p.label} ${pct(p.j)}`).join(', '), '→', out);
}
