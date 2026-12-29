// Bakes a font across a pool of workers: the letters on screen first, so
// they can be worn within seconds, then every other letter for the download.
import type { BakeOptions } from '$sandstone/bake';
import type { Built } from '$sandstone/font';
import type { GlyphRun } from '$sandstone/simulate';
import type { Ask } from './weather.worker';

export interface Baking {
	stop(): void;
}

export function bake(
	bytes: ArrayBuffer,
	opts: BakeOptions,
	/** Characters wanted first; the rest of opts.chars follow. */
	first: string,
	on: { progress(share: number): void; first(b: Built): void; done(b: Built): void; error(e: Error): void }
): Baking {
	let stopped = false;
	const size = Math.max(1, Math.min((navigator.hardwareConcurrency || 4) - 1, 8));
	const workers = Array.from({ length: size }, () => new Worker(new URL('./weather.worker.ts', import.meta.url), { type: 'module' }));
	const stop = () => {
		stopped = true;
		for (const w of workers) w.terminate();
	};
	const ask = <T>(w: Worker, m: Ask) =>
		new Promise<T>((resolve, reject) => {
			w.onmessage = (e) => resolve(e.data);
			w.onerror = (e) => reject(new Error(e.message));
			w.postMessage(m);
		});

	const all = [...new Set(opts.chars)];
	const wanted = new Set(first);
	const early = all.filter((c) => wanted.has(c));
	const queue = [...early, ...all.filter((c) => !wanted.has(c))];
	const runs: Record<string, GlyphRun | null> = {};
	let done = 0;
	let earlyLeft = early.length;
	const assemble = (w: Worker, chars: string[]) =>
		ask<Built>(w, { kind: 'assemble', chars: chars.join(''), runs: Object.fromEntries(chars.map((c) => [c, runs[c]])) });

	Promise.all(
		workers.map(async (w) => {
			await ask(w, { kind: 'font', bytes, opts });
			for (let ch = queue.shift(); ch !== undefined; ch = queue.shift()) {
				runs[ch] = await ask<GlyphRun | null>(w, { kind: 'weather', ch });
				if (stopped) return;
				on.progress(++done / all.length);
				if (wanted.has(ch) && --earlyLeft === 0) {
					const b = await assemble(w, early);
					if (!stopped) on.first(b);
				}
			}
		})
	)
		.then(() => assemble(workers[0], all))
		.then((b) => {
			if (stopped) return;
			stop();
			on.done(b);
		})
		.catch((e: Error) => {
			if (stopped) return;
			stop();
			on.error(e);
		});
	return { stop };
}
