// Contact sheets for eyeballing sandstone weathering. One row per character,
// one cell per frame: stone in ink, sand in ochre, stress in red.
//   tsx scripts/sandstone-sheet.ts <font> [chars] [--grain 48] [--frames 24] [--seed 1] [--stress]
import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { deflateSync } from 'node:zlib';
import { join } from 'node:path';
import opentype from 'opentype.js';
import { simulateGlyph, DEFAULT_SIM } from '../packages/sandstone/src/simulate.ts';
import { STONE, SAND } from '../packages/sandstone/src/world.ts';
import { shaper, fields, union } from '../packages/sandstone/src/render.ts';

const args = process.argv.slice(2);
const flag = (k: string, d: string) => {
	const i = args.indexOf(`--${k}`);
	return i >= 0 ? args[i + 1] : d;
};
const pos = args.filter((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--') && args[i - 1] !== '--stress'));
const fontPath = pos[0];
const chars = [...(pos[1] ?? 'NAHTRfig')];
const grain = Number(flag('grain', '48'));
const frames = Number(flag('frames', '24'));
const seed = Number(flag('seed', '1'));
const showStress = args.includes('--stress');
const overrides = JSON.parse(flag('weather', '{}'));

const buf = await readFile(fontPath);
const font = opentype.parse(buf.buffer.slice(buf.byteOffset, buf.byteOffset + buf.byteLength));
const upm = font.unitsPerEm;
const PX = Number(flag('px', '3'));
const K = Number(flag('k', '4')); // samples per grain when drawing outlines; --k 1 draws raw grains

const cmdsOf: unknown[] = [];
const runs = chars.map((ch, k) => {
	const g = font.charToGlyph(ch);
	cmdsOf.push(g.path.commands);
	const t0 = performance.now();
	const run = simulateGlyph(g.path.commands as never, g.advanceWidth ?? upm / 2, upm, {
		...DEFAULT_SIM,
		grain,
		frames,
		weather: { ...DEFAULT_SIM.weather, seed: seed * 1000 + k, ...overrides }
	});
	console.log(ch, run ? `${run.frames.length} frames, ${run.steps.at(-1)} steps, ${run.grains} grains, lost ${run.lost}, ${(performance.now() - t0).toFixed(0)}ms` : 'empty');
	return run;
});

const cellW = Math.max(...runs.map((r) => (r ? r.grid.cols : 0))) * K;
const cellH = Math.max(...runs.map((r) => (r ? r.grid.rows : 0))) * K;
const W = (cellW + 4) * frames * PX;
const H = (cellH + 4) * chars.length * PX;
const img = new Uint8Array(W * H * 3).fill(250);
const put = (x: number, y: number, rgb: number[]) => {
	for (let dy = 0; dy < PX; dy++)
		for (let dx = 0; dx < PX; dx++) {
			const o = ((y * PX + dy) * W + x * PX + dx) * 3;
			img[o] = rgb[0];
			img[o + 1] = rgb[1];
			img[o + 2] = rgb[2];
		}
};
runs.forEach((run, row) => {
	if (!run) return;
	const g = run.grid;
	const sh = shaper(g, K, cmdsOf[row] as never, run.frames[0].map((k) => (k === STONE ? 1 : 0)));
	run.frames.forEach((kind, f) => {
		const ox = f * (cellW + 4) + 2;
		const oy = row * (cellH + 4) + 2;
		const base = oy + cellH - 1 + g.rowMin * K; // fine row of the baseline
		for (let x = 0; x < g.cols * K; x++) put(ox + x, base + 1, [215, 210, 200]);
		if (K === 1) {
			for (let r = 0; r < g.rows; r++)
				for (let c = 0; c < g.cols; c++) {
					const k = kind[r * g.cols + c];
					const y = oy + (cellH - 1 - r);
					if (k === STONE) {
						const s = showStress ? Math.min(1, run.stress![f][r * g.cols + c]) : 0;
						put(ox + c, y, s > 0.05 ? [Math.round(30 + 225 * s), 30, 30] : [30, 28, 26]);
					} else if (k === SAND) put(ox + c, y, [196, 150, 90]);
				}
			return;
		}
		const fl = fields(sh, kind);
		const { stone, sand } = fl;
		const all = union(fl);
		for (let y = 0; y < sh.fh; y++)
			for (let x = 0; x < sh.fw; x++) {
				const i = y * sh.fw + x;
				const yy = oy + (cellH - 1 - y);
				if (stone[i] >= 0.5) put(ox + x, yy, [30, 28, 26]);
				else if (sand[i] >= 0.5 && args.includes('--tint')) put(ox + x, yy, [196, 150, 90]);
				else if (all[i] >= 0.5) put(ox + x, yy, [30, 28, 26]);
			}
	});
});

function png(w: number, h: number, rgb: Uint8Array) {
	const raw = new Uint8Array((w * 3 + 1) * h);
	for (let y = 0; y < h; y++) raw.set(rgb.subarray(y * w * 3, (y + 1) * w * 3), y * (w * 3 + 1) + 1);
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
	const chunk = (type: string, data: Uint8Array) => {
		const out = new Uint8Array(12 + data.length);
		const dv = new DataView(out.buffer);
		dv.setUint32(0, data.length);
		for (let i = 0; i < 4; i++) out[4 + i] = type.charCodeAt(i);
		out.set(data, 8);
		dv.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
		return out;
	};
	const ihdr = new Uint8Array(13);
	const dv = new DataView(ihdr.buffer);
	dv.setUint32(0, w);
	dv.setUint32(4, h);
	ihdr.set([8, 2, 0, 0, 0], 8);
	const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk('IHDR', ihdr), chunk('IDAT', deflateSync(raw)), chunk('IEND', new Uint8Array())];
	const out = new Uint8Array(parts.reduce((s, p) => s + p.length, 0));
	let o = 0;
	for (const p of parts) {
		out.set(p, o);
		o += p.length;
	}
	return out;
}

const dir = process.env.SHEET_OUT ?? '.sheets';
await mkdir(dir, { recursive: true });
const file = join(dir, `sandstone-${flag('name', 'sheet')}.png`);
await writeFile(file, png(W, H, img));
console.log(file);
