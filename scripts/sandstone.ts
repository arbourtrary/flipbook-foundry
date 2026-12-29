// Weather a font into a sandstone flipbook font.
//
//   npx tsx scripts/sandstone.ts <font.ttf|otf|woff|woff2> [--out dir] [--chars "éüß"]
//        [--grain 96] [--frames 64] [--ending 12] [--piles 4] [--smooth 2] [--seed 1]
//        [--height 1.2] [--strength 0.45] [--wind 0.35] [--trample 0.5] [--strata 0.6]
//        [--quality 9]    (Brotli 0–11 for the woff2 files)
//        [--no-cache]     (weather every character again)
//        (--chars adds to plain English, its quotes and dashes)
//        [--ttf]          (also write the whole font, to install)
//
// Writes the folder a site needs (default ./sandstone): the font, its CSS and
// data, and packages/sandstone/kit. Put it where the site serves files from.
//
// Each character's weathering is cached in node_modules/.cache/sandstone,
// keyed by the font, the character, the options and the weathering code, so
// a bake only weathers what changed.
import { readFile, writeFile, mkdir, readdir, cp } from 'node:fs/promises';
import { createHash } from 'node:crypto';
import { serialize, deserialize } from 'node:v8';
import { join, basename, dirname } from 'node:path';
import { fileURLToPath } from 'node:url';
import { cpus } from 'node:os';
import { Worker } from 'node:worker_threads';
import { DEFAULT_BAKE, glyphInputs, parseFont, assemble, weatherChar, renderRun, planEndings, renderEnding, type BakeOptions, type EndOutlines } from '../packages/sandstone/src/bake.ts';
import type { Ending } from '../packages/sandstone/src/piles.ts';
import type { GlyphRun } from '../packages/sandstone/src/simulate.ts';
import { brotliCompress, constants } from 'node:zlib';
import { encodeWoff2 } from '../packages/sandstone/src/woff2.ts';

const args = process.argv.slice(2);
const flag = (k: string) => {
	const i = args.indexOf(`--${k}`);
	return i >= 0 ? args[i + 1] : undefined;
};
const num = (k: string, d: number) => (flag(k) !== undefined ? Number(flag(k)) : d);

// Worker mode: weather a character, or draw its ending, and post it back.
type Job = { ch: string } | { ch: string; end: Ending; grid: GlyphRun['grid']; first: Uint8Array };
if (process.env.SANDSTONE_WORKER) {
	const { parentPort, workerData } = await import('node:worker_threads');
	const { bytes, opts } = workerData as { bytes: ArrayBuffer; opts: BakeOptions };
	const font = parseFont(bytes);
	parentPort!.on('message', (job: Job | null) => {
		if (job === null) process.exit(0);
		const [input] = glyphInputs(font, job.ch);
		if ('end' in job) {
			parentPort!.postMessage({ ch: job.ch, drawn: renderEnding(input, { grid: job.grid, frames: [job.first] }, job.end, opts.smooth) });
			return;
		}
		const run = input ? weatherChar(input, font.unitsPerEm, opts) : null;
		if (input && run) {
			delete run.stress;
			renderRun(input, run, opts.smooth);
		}
		parentPort!.postMessage({ ch: job.ch, run });
	});
	parentPort!.postMessage({ ready: true });
	await new Promise(() => undefined);
}

const src = args.find((a, i) => !a.startsWith('--') && !(i > 0 && args[i - 1].startsWith('--')));
if (!src) {
	console.error('usage: tsx scripts/sandstone.ts <font> [--out dir] [options]');
	process.exit(1);
}
// Brotli runs on libuv's pool: size it to the machine before first use.
process.env.UV_THREADPOOL_SIZE ??= String(cpus().length);
let raw = new Uint8Array(await readFile(src));
if (String.fromCharCode(...raw.subarray(0, 4)) === 'wOF2') raw = new Uint8Array(await (await import('wawoff2')).default.decompress(raw));
const bytes = raw.buffer.slice(raw.byteOffset, raw.byteOffset + raw.byteLength) as ArrayBuffer;

const opts: BakeOptions = {
	...DEFAULT_BAKE,
	chars: [...new Set(DEFAULT_BAKE.chars + '‘’“”–—…' + (flag('chars') ?? ''))].join(''),
	grain: num('grain', DEFAULT_BAKE.grain),
	frames: num('frames', DEFAULT_BAKE.frames),
	ending: num('ending', DEFAULT_BAKE.ending),
	piles: num('piles', DEFAULT_BAKE.piles),
	smooth: num('smooth', DEFAULT_BAKE.smooth),
	weather: {
		...DEFAULT_BAKE.weather,
		seed: num('seed', DEFAULT_BAKE.weather.seed),
		heightM: num('height', DEFAULT_BAKE.weather.heightM),
		tensileMPa: num('strength', DEFAULT_BAKE.weather.tensileMPa),
		wind: num('wind', DEFAULT_BAKE.weather.wind),
		trample: num('trample', DEFAULT_BAKE.weather.trample),
		strata: num('strata', DEFAULT_BAKE.weather.strata)
	}
};

const font = parseFont(bytes);
const inputs = glyphInputs(font, opts.chars);
const t0 = performance.now();
const runs = new Map<string, GlyphRun | null>();

// The cache: one file per character run.
const cacheDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'node_modules', '.cache', 'sandstone');
const srcDir = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'sandstone', 'src');
const code = createHash('sha1');
for (const f of (await readdir(srcDir)).filter((f) => f.endsWith('.ts')).sort()) code.update(await readFile(join(srcDir, f)));
const salt = createHash('sha1')
	.update(code.digest('hex'))
	.update(new Uint8Array(bytes))
	.update(JSON.stringify({ ...opts, chars: '' }))
	.digest('hex');
const keyOf = (ch: string) => join(cacheDir, createHash('sha1').update(salt).update(ch).digest('hex') + '.bin');
const useCache = !args.includes('--no-cache');
const todo: typeof inputs = [];
if (useCache) {
	await mkdir(cacheDir, { recursive: true });
	await Promise.all(
		inputs.map(async (x) => {
			try {
				runs.set(x.ch, deserialize(await readFile(keyOf(x.ch))) as GlyphRun | null);
			} catch {
				todo.push(x);
			}
		})
	);
} else todo.push(...inputs);
const cached = inputs.length - todo.length;

// A pool of workers that pull jobs one at a time, the heaviest first, so
// none is left with a long tail.
const nw = Math.max(1, Math.min(cpus().length - 1, 12));
const pool = Array.from({ length: nw }, () => {
	const worker = new Worker(new URL(import.meta.url), {
		workerData: { bytes, opts },
		env: { ...process.env, SANDSTONE_WORKER: '1' },
		execArgv: ['--import', 'tsx']
	});
	const ready = new Promise<void>((res) => worker.once('message', () => res()));
	return { worker, ready };
});
async function run<T>(jobs: Job[], take: (m: { ch: string } & T) => void) {
	const queue = [...jobs];
	await Promise.all(
		pool.map(async ({ worker, ready }) => {
			await ready;
			while (queue.length) {
				const job = queue.shift()!;
				const reply = await new Promise<{ ch: string } & T>((res, rej) => {
					worker.once('message', res);
					worker.once('error', rej);
					worker.postMessage(job);
				});
				worker.removeAllListeners('error');
				take(reply);
			}
		})
	);
}

const weight = (x: (typeof inputs)[number]) => JSON.stringify(x).length;
await run<{ run: GlyphRun | null }>(
	todo.sort((a, b) => weight(b) - weight(a)).map((x) => ({ ch: x.ch })),
	(m) => {
		runs.set(m.ch, m.run);
		if (useCache) void writeFile(keyOf(m.ch), serialize(m.run));
		if (process.stdout.isTTY) process.stdout.write(`\r${runs.size}/${inputs.length} weathered`);
	}
);
console.log(`${todo.length} weathered, ${cached} from cache, in ${((performance.now() - t0) / 1000).toFixed(1)}s`);

// Endings: planned together (letters share drifts), drawn in parallel.
const t1 = performance.now();
const runList = inputs.map((x) => runs.get(x.ch) ?? null);
const ends = planEndings(font, inputs, runList, opts);
const drawn = new Map<string, EndOutlines>();
await run<{ drawn: EndOutlines }>(
	inputs.flatMap((x, i) => {
		const r = runList[i];
		const end = ends[i];
		return r && end ? [{ ch: x.ch, end, grid: r.grid, first: r.frames[0] }] : [];
	}),
	(m) => drawn.set(m.ch, m.drawn)
);
for (const { worker } of pool) worker.postMessage(null);
const built = assemble(font, inputs, runList, opts, flag('family'), { ends, drawn: inputs.map((x) => drawn.get(x.ch) ?? null) });
console.log(`assembled in ${((performance.now() - t1) / 1000).toFixed(1)}s`);
const name = basename(src).replace(/\.[^.]+$/, '') + '-sandstone';
const out = flag('out') ?? 'sandstone';
await mkdir(join(out, 'fonts'), { recursive: true });
// Native Brotli on the thread pool, every file at once. Quality 9 is
// within 5% of 10 at a twelfth of the time.
const quality = num('quality', 9);
const brotli = (d: Uint8Array) =>
	new Promise<Uint8Array>((res, rej) =>
		brotliCompress(d, { params: { [constants.BROTLI_PARAM_QUALITY]: quality, [constants.BROTLI_PARAM_SIZE_HINT]: d.length } }, (e, b) =>
			e ? rej(e) : res(new Uint8Array(b.buffer, b.byteOffset, b.byteLength))
		)
	);
const parts = await Promise.all(built.chunks.map((c) => encodeWoff2(new Uint8Array(c.bytes), brotli)));
if (args.includes('--ttf')) await writeFile(join(out, `${name}.ttf`), new Uint8Array(built.font));
let total = 0;
await Promise.all(
	built.chunks.map((c, i) => {
		total += parts[i].length;
		return writeFile(join(out, 'fonts', c.file.replace(/\.ttf$/, '.woff2')), parts[i]);
	})
);
await writeFile(join(out, 'sandstone.css'), built.css.replaceAll('.ttf', '.woff2').replaceAll("format('truetype')", "format('woff2')") + '\n');
await writeFile(join(out, 'manifest.json'), JSON.stringify(built.manifest));
const pkg = join(dirname(fileURLToPath(import.meta.url)), '..', 'packages', 'sandstone');
await cp(join(pkg, 'kit'), out, { recursive: true, filter: (f) => !/[\\/](node_modules|\.wrangler)([\\/]|$)/.test(f) });
await cp(join(pkg, 'README.md'), join(out, 'README.md'));
console.log(`${built.glyphs} glyphs, ${built.chunks.length} chunks (${(total / 1024).toFixed(0)} KB woff2) → ${out}`);
