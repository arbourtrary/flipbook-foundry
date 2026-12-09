<script lang="ts">
	import { onMount } from 'svelte';
	import { base } from '$app/paths';
	import Slider from '../forge/Slider.svelte';
	import { DEFAULT_BAKE, type BakeOptions } from '$sandstone/bake';
	import { endings, type Ending } from '$sandstone/piles';
	import { STONE } from '$sandstone/world';
	import { shaper, outline, type Shaper } from '$sandstone/render';
	import type { GlyphInput } from '$sandstone/bake';
	import type { GlyphRun } from '$sandstone/simulate';
	import type { Built } from '$sandstone/font';
	import { zip } from '$sandstone/zip';
	import { erode, type Eroded } from '$sandstone/runtime';
	import SandStrip from './SandStrip.svelte';

	// An OFL old-style serif with a full lowercase.
	const DEMO = 'https://cdn.jsdelivr.net/fontsource/fonts/eb-garamond@latest/latin-400-normal.ttf';
	const DEMO_NAME = 'EB Garamond';
	// Fonts of different build, to see how each weathers: open-licensed ones
	// from Fontsource, and any kept in static/local-fonts (not committed),
	// listed only when their file is there.
	const cdn = (id: string) => `https://cdn.jsdelivr.net/fontsource/fonts/${id}@latest/latin-400-normal.ttf`;
	const PRESETS = [
		{ name: DEMO_NAME, url: DEMO },
		{ name: 'Playfair Display', url: cdn('playfair-display') },
		{ name: 'Cinzel', url: cdn('cinzel') },
		{ name: 'Inter', url: cdn('inter') },
		{ name: 'Space Mono', url: cdn('space-mono') },
		{ name: 'Pacifico', url: cdn('pacifico') }
	];
	const LOCAL = [
		{ name: 'Alvarado', file: 'Alvarado-Regular.otf' },
		{ name: 'Alvarado Italic', file: 'Alvarado-RegularItalic.otf' },
		{ name: 'Alvarado Bold', file: 'Alvarado-Bold.otf' }
	];
	let presets = $state(PRESETS);
	let preset = $state(DEMO_NAME);
	async function usePreset(name: string) {
		const p = presets.find((x) => x.name === name);
		if (!p) return;
		preset = name;
		chosen = true;
		try {
			const r = await fetch(p.url);
			if (!r.ok) throw new Error(String(r.status));
			await load(await r.arrayBuffer(), p.name);
		} catch {
			error = `${p.name} could not be fetched.`;
		}
	}
	const SAMPLE = `I met a traveller from an antique land,
Who said—“Two vast and trunkless legs of stone
Stand in the desert. Near them, on the sand,
Half sunk a shattered visage lies…”
Round the decay of that colossal wreck, boundless and bare,
the lone and level sands stretch far away.`;

	let fontName = $state(DEMO_NAME);
	let bytes: ArrayBuffer | null = null;
	let opts: BakeOptions = $state(structuredClone(DEFAULT_BAKE));
	let status = $state<'idle' | 'weathering' | 'assembling' | 'ready' | 'error'>('idle');
	let error = $state('');
	let done = $state(0);
	let total = $state(0);
	let runs: Record<string, GlyphRun | null> = $state.raw({});
	let ends: Record<string, Ending> = $state.raw({});
	let built: Built | null = $state.raw(null);
	let family = $state('');
	let text = $state(SAMPLE);
	let size = $state(typeof innerWidth === 'number' ? Math.min(44, Math.round(innerWidth / 11)) : 44);
	let stage: HTMLElement | undefined = $state();
	let worn = $state(0);
	let handle: Eroded | null = null;
	let aging = $state(false);
	let ageRaf = 0;
	// The whole text at one age, 0 intact … 1 sand: a direct handle on the
	// erosion, both ways. Letters swap on the next frame; nothing to load.
	let age = $state(0);
	// Irreversible: finished lines fuse into drifts of their width, and the
	// age only goes forward. Turning it on or off starts again from the text.
	let irreversible = $state(false);
	// Bumped to start again from the text: the only undo fused lines have.
	let restart = $state(0);
	function restore() {
		aging = false;
		cancelAnimationFrame(ageRaf);
		if (irreversible) restart++;
		else handle?.reset();
		worn = 0;
		age = 0;
	}
	function setAge(v: number, input?: HTMLInputElement) {
		if (irreversible && v < age) {
			if (input) input.value = String(age);
			return;
		}
		age = v;
		if (aging) {
			aging = false;
			cancelAnimationFrame(ageRaf);
		}
		handle?.wearTo(v);
		worn = v > 0 ? 1 : 0;
	}

	// Time passes for the whole text: about 6 frames a second, so a
	// paragraph goes from stone to mounds in roughly fifteen seconds.
	function weatherAll() {
		if (aging) {
			aging = false;
			cancelAnimationFrame(ageRaf);
			return;
		}
		if (!handle) return;
		if (handle.progress() >= 1) {
			if (irreversible) return;
			handle.reset();
		}
		aging = true;
		let last = performance.now();
		const tick = (t: number) => {
			if (!aging || !handle) return;
			handle.age(((t - last) / 1000) * 6);
			last = t;
			worn = 1;
			if (handle.progress() >= 1) aging = false;
			else ageRaf = requestAnimationFrame(tick);
		};
		ageRaf = requestAnimationFrame(tick);
	}

	let ch = $state('N');
	let frame = $state(0);
	let playing = $state(false);
	let stress = $state(false);
	let canvas: HTMLCanvasElement | undefined = $state();

	// ----- baking -----

	let workers: Worker[] = [];
	let bakeId = 0;

	function pool(n: number) {
		for (const w of workers) w.terminate();
		workers = Array.from({ length: n }, () => new Worker(new URL('./weather.worker.ts', import.meta.url), { type: 'module' }));
	}

	async function bake() {
		if (!bytes) return;
		const id = ++bakeId;
		const src = bytes;
		const o = $state.snapshot(opts) as BakeOptions;
		const chars = [...new Set(o.chars)].join('');
		pool(Math.max(1, Math.min((navigator.hardwareConcurrency || 4) - 1, 8)));
		status = 'weathering';
		done = 0;
		total = chars.length;
		const got: Record<string, GlyphRun | null> = {};
		try {
			await Promise.all(
				workers.map(
					(w, k) =>
						new Promise<void>((resolve, reject) => {
							const mine = [...chars].filter((_, i) => i % workers.length === k).join('');
							w.onmessage = (e) => {
								if (e.data.id !== id) return;
								if (e.data.done) return resolve();
								got[e.data.ch] = e.data.run;
								done++;
							};
							w.onerror = (e) => reject(new Error(e.message));
							w.postMessage({ kind: 'weather', id, bytes: src, chars: mine, opts: o });
						})
				)
			);
			if (id !== bakeId) return;
			status = 'assembling';
			const live = Object.entries(got).filter(([, r]) => r) as [string, GlyphRun][];
			const e = endings(
				live.map(([c, r]) => ({ grid: r.grid, last: r.frames[r.frames.length - 1], advance: advances[c] })),
				o.piles,
				o.ending,
				upm,
				o.grain
			);
			const lean = Object.fromEntries(Object.entries(got).map(([c, r]) => [c, r ? { ...r, stress: undefined } : null]));
			const b = await new Promise<Built>((resolve, reject) => {
				workers[0].onmessage = (ev) => (ev.data.id === id ? resolve(ev.data.built) : undefined);
				workers[0].onerror = (ev) => reject(new Error(ev.message));
				workers[0].postMessage({ kind: 'assemble', id, bytes: src, chars, opts: o, runs: lean });
			});
			if (id !== bakeId) return;
			const fam = `Sandstone-bake-${id}`;
			const face = new FontFace(fam, b.font);
			await face.load();
			document.fonts.add(face);
			runs = got;
			shapers = {};
			ends = Object.fromEntries(live.map(([c], i) => [c, e[i]]));
			built = b;
			family = fam;
			status = 'ready';
			if (!runs[ch]) ch = live.find(([c]) => /\w/.test(c))?.[0] ?? live[0]?.[0] ?? 'A';
		} catch (err) {
			if (id !== bakeId) return;
			status = 'error';
			error = (err as Error).message;
		}
	}

	// Advances are needed for the endings; read them from the source once.
	let advances: Record<string, number> = {};
	let sources: Record<string, GlyphInput> = {};
	let source: import('opentype.js').Font | null = null;
	let upm = 1000;
	async function load(buf: ArrayBuffer, name: string) {
		try {
			const b = new Uint8Array(buf);
			// No WOFF2 decoder runs in the browser yet (wawoff2's WebAssembly
			// build only exports itself under Node).
			if (String.fromCharCode(...b.subarray(0, 4)) === 'wOF2') {
				status = built ? 'ready' : 'error';
				error = `${name} is WOFF2, which the browser cannot open here yet. Use its TTF, OTF or WOFF.`;
				return;
			}
			const { parseFont, glyphInputs } = await import('$sandstone/bake');
			const ab = b.buffer.slice(b.byteOffset, b.byteOffset + b.byteLength) as ArrayBuffer;
			const font = parseFont(ab);
			source = font;
			upm = font.unitsPerEm;
			const ins = glyphInputs(font, opts.chars);
			advances = Object.fromEntries(ins.map((x) => [x.ch, x.advance]));
			sources = Object.fromEntries(ins.map((x) => [x.ch, x]));
			bytes = ab;
			fontName = name;
			error = '';
			status = 'idle';
			await bake();
		} catch {
			// Keep whatever was baked before; just say what went wrong.
			status = built ? 'ready' : 'error';
			error = `${name} could not be read. Use a TTF, OTF, WOFF or WOFF2 file.`;
		}
	}

	// Pasted text may use characters outside the baked set (curly quotes,
	// dashes, accents): add the ones the font has and bake again.
	let addTimer: ReturnType<typeof setTimeout> | undefined;
	$effect(() => {
		const t = text;
		clearTimeout(addTimer);
		addTimer = setTimeout(async () => {
			if (!source) return;
			const have = new Set(opts.chars);
			const extra = [...new Set(t)].filter((c) => !have.has(c) && !/\s/.test(c) && source!.charToGlyph(c).index !== 0);
			if (!extra.length) return;
			const { glyphInputs } = await import('$sandstone/bake');
			opts.chars += extra.join('');
			for (const x of glyphInputs(source, extra.join(''))) {
				advances[x.ch] = x.advance;
				sources[x.ch] = x;
			}
			await bake();
		}, 500);
	});

	let rebakeTimer: ReturnType<typeof setTimeout> | undefined;
	function set(fn: () => void) {
		fn();
		clearTimeout(rebakeTimer);
		rebakeTimer = setTimeout(bake, 350);
	}

	// ----- files -----

	let picker: HTMLInputElement | undefined = $state();
	let chosen = false;
	async function pick(file: File | undefined) {
		if (!file) return;
		chosen = true;
		preset = file.name;
		await load(await file.arrayBuffer(), file.name.replace(/\.[^.]+$/, ''));
	}
	function drop(e: DragEvent) {
		e.preventDefault();
		pick(e.dataTransfer?.files[0]);
	}

	// WOFF2 needs a Brotli compressor, and none runs in the browser yet
	// (wawoff2's WebAssembly build only exports itself under Node), so the
	// kit ships TrueType; the CLI writes WOFF2.
	async function woff2(_font: ArrayBuffer): Promise<Uint8Array | null> {
		return null;
	}

	async function download() {
		if (!built) return;
		const name = built.manifest.family.toLowerCase().replace(/[^a-z0-9]+/g, '-');
		const readme = `${built.manifest.family}

Install ${name}.ttf like any font: frame 0 of every letter sits on its own key.

On the web:
  <link rel="stylesheet" href="sandstone.css">
  <p style="font-family: '${built.manifest.family}'">…</p>

  import { erode } from '@flipbook-foundry/sandstone';
  import manifest from './manifest.json';
  erode(document.querySelector('p'), { manifest });

Weathered with: ${JSON.stringify($state.snapshot(opts), (k, v) => (k === 'chars' ? undefined : v))}
`;
		const full = await woff2(built.font);
		const chunks = await Promise.all(built.chunks.map(async (c) => ({ c, w: full ? await woff2(c.bytes) : null })));
		const web = chunks.every((x) => x.w);
		const css = web ? built.css.replaceAll('.ttf', '.woff2').replaceAll("format('truetype')", "format('woff2')") : built.css;
		const data = zip([
			{ name: `${name}.ttf`, data: new Uint8Array(built.font) },
			...(full ? [{ name: `${name}.woff2`, data: full }] : []),
			...chunks.map(({ c, w }) => (web ? { name: `fonts/${c.file.replace(/\.ttf$/, '.woff2')}`, data: w! } : { name: `fonts/${c.file}`, data: new Uint8Array(c.bytes) })),
			{ name: 'sandstone.css', data: css + '\n' },
			{ name: 'manifest.json', data: JSON.stringify(built.manifest) },
			{ name: 'README.txt', data: readme }
		]);
		const url = URL.createObjectURL(new Blob([data as BlobPart], { type: 'application/zip' }));
		const a = document.createElement('a');
		a.href = url;
		a.download = `${name}.zip`;
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}

	// ----- trampling -----

	$effect(() => {
		if (!stage || !built || !family) return;
		void restart;
		stage.textContent = text;
		worn = 0;
		age = 0;
		handle = erode(stage, {
			manifest: built.manifest,
			// A playground: every bake starts from whole stone.
			store: false,
			irreversible,
			onChange: (e) => (worn = e.progress)
		});
		return () => {
			aging = false;
			cancelAnimationFrame(ageRaf);
			handle?.destroy();
			handle = null;
		};
	});

	// ----- inspector -----

	const run = $derived(runs[ch] ?? null);
	const end = $derived(ends[ch] ?? null);
	const frames = $derived(run ? run.frames.length + (end ? end.kinds.length + 1 : 0) : 0);

	$effect(() => {
		if (frame >= frames) frame = Math.max(0, frames - 1);
	});

	$effect(() => {
		if (!canvas) return;
		const ctx = canvas.getContext('2d')!;
		if (!run) {
			ctx.clearRect(0, 0, canvas.width, canvas.height);
			return;
		}
		const dpr = devicePixelRatio || 1;
		const W = canvas.clientWidth;
		const H = canvas.clientHeight;
		canvas.width = W * dpr;
		canvas.height = H * dpr;
		ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
		ctx.clearRect(0, 0, W, H);
		const g = run.grid;
		const src = sources[ch];
		const nRun = run.frames.length;
		const e = frame - nRun;
		const last = !!end && e >= end.kinds.length;
		const fg = last ? end!.final.grid : g;
		const kind = frame < nRun ? run.frames[frame] : last ? end!.final.kind : end!.kinds[e];
		const sh: Shaper = last
			? shaper(fg, 4, null, null)
			: (shapers[ch] ??= shaper(g, 4, src?.cmds ?? null, run.frames[0].map((k) => (k === STONE ? 1 : 0))));
		// Fit the character's own grid; mounds sit on the same baseline.
		const unit = Math.min(W / (g.cols * g.s), H / (g.rows * g.s));
		const ox = (W - g.cols * g.s * unit) / 2 - g.colMin * g.s * unit;
		const base = (H + g.rows * g.s * unit) / 2 + g.rowMin * g.s * unit;
		const path = (cs: number[][]) => {
			const p = new Path2D();
			for (const c of cs) {
				p.moveTo(ox + c[0] * unit, base - c[1] * unit);
				for (let i = 2; i < c.length; i += 2) p.lineTo(ox + c[i] * unit, base - c[i + 1] * unit);
				p.closePath();
			}
			return p;
		};
		ctx.fillStyle = 'rgba(15,15,14,0.12)';
		ctx.fillRect(0, Math.round(base), W, 1);
		// Exactly what the font draws: one colour, stone and sand alike.
		ctx.fillStyle = getComputedStyle(canvas).color;
		ctx.fill(path(outline(sh, kind)), 'nonzero');
		const st = frame < nRun ? run.stress?.[frame] : undefined;
		if (stress && st) {
			const r = g.s * unit * 0.45;
			for (let i = 0; i < st.length; i++) {
				if (kind[i] !== STONE || st[i] < 0.05) continue;
				const cx = ox + ((i % g.cols) + g.colMin + 0.5) * g.s * unit;
				const cy = base - (((i / g.cols) | 0) + g.rowMin + 0.5) * g.s * unit;
				ctx.fillStyle = `rgba(255, 59, 0, ${Math.min(1, st[i])})`;
				ctx.beginPath();
				ctx.arc(cx, cy, r, 0, Math.PI * 2);
				ctx.fill();
			}
		}
	});

	let shapers: Record<string, Shaper> = {};

	// ----- dev-only worst-case data (break-ui) -----

	const FIXTURES = {
		demo: null,
		worst: {
			name: 'Noto Sans Inscriptional Parthian Regular',
			text: 'Øyvind Wiśniewska-Kowalczyk read https://northwind-industries-holdings.example.com/archive/2026/inscriptions/colossal-wreck — 東京 🏛️ 1,284 times.',
			ch: 'é'
		},
		empty: { name: DEMO_NAME, text: '', ch: '' },
		one: { name: DEMO_NAME, text: 'I', ch: 'I' }
	} as const;
	type Fixture = keyof typeof FIXTURES | 'bad';
	let fixture = $state<Fixture>('demo');
	function useFixture(f: Fixture) {
		fixture = f;
		const u = new URL(location.href);
		if (f === 'demo') u.searchParams.delete('data');
		else u.searchParams.set('data', f);
		history.replaceState(history.state, '', u);
		if (f === 'bad') return load(new Uint8Array([0x4f, 0x54, 0x54, 0x4f, 1, 2, 3]).buffer, 'Untitled-1 (copy) final FINAL v12');
		const fx = FIXTURES[f];
		text = fx ? fx.text : SAMPLE;
		ch = fx ? fx.ch : 'N';
		if (fx) fontName = fx.name;
	}

	onMount(() => {
		const want = new URL(location.href).searchParams.get('data') as Fixture | null;
		if (import.meta.env.DEV && want && want !== 'bad') setTimeout(() => useFixture(want), 0);
		let raf = 0;
		let last = 0;
		const tick = (t: number) => {
			raf = requestAnimationFrame(tick);
			if (!playing || t - last < 1000 / 12) return;
			last = t;
			frame = frame + 1 >= frames ? 0 : frame + 1;
		};
		raf = requestAnimationFrame(tick);
		for (const l of LOCAL) {
			const url = `${base}/local-fonts/${l.file}`;
			fetch(url, { method: 'HEAD' })
				.then((r) => {
					if (r.ok && (r.headers.get('content-type') ?? '').includes('font')) presets = [...presets, { name: l.name, url }];
				})
				.catch(() => undefined);
		}
		fetch(DEMO)
			.then((r) => r.arrayBuffer())
			.then((b) => (chosen ? undefined : load(b, DEMO_NAME)))
			.catch(() => {
				status = 'idle';
			});
		return () => {
			cancelAnimationFrame(raf);
			for (const w of workers) w.terminate();
		};
	});

	const phase = $derived(
		status === 'weathering' ? `Weathering ${done} of ${total}` : status === 'assembling' ? 'Cutting the font' : error
	);
</script>

<svelte:head>
	<title>Sandstone · Flipbook Foundry</title>
</svelte:head>

<svelte:window ondragover={(e) => e.preventDefault()} ondrop={drop} />

<main>
	<header>
		<h1>{fontName} Sandstone</h1>
		<div class="actions">
			<select class="quiet preset" value={preset} onchange={(e) => usePreset(e.currentTarget.value)} aria-label="Font">
				{#each presets as p (p.name)}
					<option value={p.name}>{p.name}</option>
				{/each}
				{#if !presets.some((p) => p.name === preset)}<option value={preset}>{fontName}</option>{/if}
			</select>
			<button class="quiet" onclick={() => picker?.click()}>Choose a font</button>
			<button class="primary" disabled={!built || status !== 'ready'} onclick={download}>Download</button>
			<input bind:this={picker} type="file" accept=".ttf,.otf,.woff,.woff2" hidden onchange={(e) => pick((e.currentTarget as HTMLInputElement).files?.[0])} />
		</div>
	</header>

	<p class="status" aria-live="polite">{phase || (built ? 'Move across the letters to wear them down.' : 'Drop a font anywhere on the page.')}</p>

	<p class="stage" bind:this={stage} style:font-family={family ? `'${family}'` : 'inherit'} style:font-size="{size}px" class:waiting={!family}>
		{#if !family}{text}{/if}
	</p>

	<div class="under">
		<textarea class="text" bind:value={text} aria-label="Text" placeholder="Paste or type any text" spellcheck="false" rows="3"></textarea>
		<label class="size">
			<input type="range" min="16" max="160" bind:value={size} aria-label="Size" />
		</label>
		<label class="age">
			<span>Age</span>
			<input type="range" min="0" max="1" step="0.001" value={age} disabled={!built} oninput={(e) => setAge(+e.currentTarget.value, e.currentTarget)} aria-label="Age of the whole text" />
		</label>
		<label class="mode" title="Finished lines fuse into lower drifts of the same width, and the words are gone from the page for good">
			<input type="checkbox" bind:checked={irreversible} disabled={!built} />
			<span>Irreversible</span>
		</label>
		<button class="link" disabled={!built || (irreversible && worn >= 1)} onclick={weatherAll}>{aging ? 'Stop' : 'Weather'}</button>
		<button class="link" disabled={!worn} onclick={restore}>Restore</button>
	</div>

	<section class="bench">
		<div class="inspect">
			<canvas bind:this={canvas}></canvas>
			<div class="scrub">
				<input class="ch" maxlength="2" bind:value={ch} aria-label="Letter" />
				<button class="link" onclick={() => (playing = !playing)}>{playing ? 'Pause' : 'Play'}</button>
				<input type="range" min="0" max={Math.max(0, frames - 1)} bind:value={frame} aria-label="Frame" />
				<span class="num">{frame}</span>
				<label class="check"><input type="checkbox" bind:checked={stress} /> Stress</label>
			</div>
		</div>

		<div class="params">
			<Slider label="grains/em" value={opts.grain} min={16} max={96} onchange={(v) => set(() => (opts.grain = v))} />
			<Slider label="frames" value={opts.frames} min={8} max={160} onchange={(v) => set(() => (opts.frames = v))} />
			<Slider label="height m" value={opts.weather.heightM} min={0.1} max={10} step={0.1} onchange={(v) => set(() => (opts.weather.heightM = v))} />
			<Slider label="MPa" value={opts.weather.tensileMPa} min={0.02} max={2} step={0.01} onchange={(v) => set(() => (opts.weather.tensileMPa = v))} />
			<Slider label="wind" value={opts.weather.wind} min={-1} max={1} step={0.05} onchange={(v) => set(() => (opts.weather.wind = v))} />
			<Slider label="trample" value={opts.weather.trample} min={0} max={1} step={0.05} onchange={(v) => set(() => (opts.weather.trample = v))} />
			<Slider label="strata" value={opts.weather.strata} min={0} max={1} step={0.05} onchange={(v) => set(() => (opts.weather.strata = v))} />
			<Slider label="mounds" value={opts.piles} min={1} max={12} onchange={(v) => set(() => (opts.piles = v))} />
			<Slider label="seed" value={opts.weather.seed} min={1} max={999} onchange={(v) => set(() => (opts.weather.seed = v))} />
			{#if built}
				<p class="meta">{built.glyphs} glyphs · {built.manifest.shared[1] - built.manifest.shared[0] + 1 === 1 ? '1 shared mound' : `${built.manifest.shared[1] - built.manifest.shared[0] + 1} shared mounds`} · {(built.font.byteLength / 1024).toFixed(0)} KB</p>
			{/if}
		</div>
	</section>

	{#if built && family && built.manifest.chars[ch]}
		<section class="strips">
			<SandStrip {ch} frames={built.manifest.chars[ch]} {family} />
		</section>
	{/if}
</main>

{#if import.meta.env.DEV}
	<div class="devdata">
		{#each ['demo', 'worst', 'empty', 'one', 'bad'] as const as f (f)}
			<button class:on={fixture === f} onclick={() => useFixture(f)}>{{ demo: 'Demo data', worst: 'Worst case', empty: 'Empty', one: 'One', bad: 'Bad font' }[f]}</button>
		{/each}
	</div>
{/if}

<style>
	.strips {
		margin-top: var(--space-12);
	}
	main {
		max-width: var(--container);
		margin: 0 auto;
		padding: var(--space-8) var(--space-6) var(--space-16);
		color: var(--ink);
		font-family: var(--font-sans);
	}
	header {
		display: flex;
		flex-wrap: wrap;
		align-items: baseline;
		justify-content: space-between;
		gap: var(--space-4);
	}
	h1 {
		min-width: 0;
		overflow-wrap: anywhere;
		font-size: var(--size-20);
		font-weight: var(--weight-medium);
		margin: 0;
	}
	.actions {
		display: flex;
		gap: var(--space-4);
		align-items: center;
	}
	button {
		white-space: nowrap;
		font: var(--weight-medium) var(--size-14) / 1 var(--font-sans);
		border-radius: 0;
		cursor: pointer;
	}
	.primary {
		background: var(--ink);
		color: var(--paper);
		border: 1px solid var(--ink);
		padding: var(--space-3) var(--space-6);
	}
	.primary:hover {
		background: var(--paper);
		color: var(--ink);
	}
	.primary:disabled {
		opacity: 0.35;
		pointer-events: none;
	}
	.quiet,
	.link {
		background: none;
		border: none;
		padding: 0;
		color: var(--ink);
	}
	.preset {
		font: var(--weight-medium) var(--size-14) / 1 var(--font-sans);
		cursor: pointer;
		max-width: 12rem;
		text-overflow: ellipsis;
	}
	.quiet:hover,
	.link:hover {
		color: var(--accent);
	}
	.link {
		text-decoration: underline;
		text-underline-offset: 3px;
	}
	.link:disabled {
		color: var(--ink-2);
		text-decoration: none;
		cursor: default;
	}
	.status {
		margin: var(--space-2) 0 0;
		font-size: var(--size-14);
		color: var(--ink-2);
		min-height: 1.5em;
	}
	.stage {
		white-space: pre-wrap;
		margin: var(--space-12) 0 var(--space-6);
		line-height: 1.25;
		min-height: 3em;
		overflow-wrap: anywhere;
		cursor: crosshair;
		user-select: none;
		-webkit-user-select: none;
		touch-action: none;
	}
	.stage.waiting {
		color: var(--ink-2);
	}
	.under {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3) var(--space-6);
		align-items: center;
	}
	.text {
		flex: 1 1 240px;
		min-width: 0;
		resize: vertical;
		font: var(--size-14) / 1.4 var(--font-sans);
		border: none;
		border-bottom: 1px solid transparent;
		background: none;
		color: var(--ink-2);
		padding: var(--space-1) 0;
	}
	.text:focus {
		outline: none;
		color: var(--ink);
		border-bottom-color: var(--ink);
	}
	.size input {
		width: 120px;
		accent-color: var(--ink);
	}
	.age {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--size-14);
		color: var(--ink-2);
	}
	.age input {
		width: 200px;
		accent-color: var(--ink);
	}
	.mode {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		font-size: var(--size-14);
		color: var(--ink-2);
		cursor: pointer;
		white-space: nowrap;
	}
	.mode input {
		margin: 0;
		accent-color: var(--ink);
	}
	.bench {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 320px;
		gap: var(--space-12);
		margin-top: var(--space-16);
	}
	canvas {
		width: 100%;
		height: 420px;
		display: block;
		color: var(--ink);
	}
	.scrub {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-4);
		margin-top: var(--space-4);
		font-size: var(--size-14);
	}
	.scrub input[type='range'] {
		flex: 1 1 120px;
		min-width: 0;
		accent-color: var(--ink);
	}
	.ch {
		width: 2.2em;
		font: var(--size-14) / 1 var(--font-mono);
		text-align: center;
		border: 1px solid var(--ink);
		border-radius: 0;
		padding: 4px 0;
		background: var(--paper);
	}
	.num {
		font: var(--size-12) / 1 var(--font-mono);
		width: 3ch;
		text-align: right;
		color: var(--ink-2);
	}
	.check {
		display: flex;
		align-items: center;
		gap: var(--space-1);
		accent-color: var(--ink);
	}
	.params {
		display: flex;
		flex-direction: column;
		gap: var(--space-3);
	}
	.meta {
		margin: var(--space-4) 0 0;
		font: var(--size-12) / 1.4 var(--font-mono);
		color: var(--ink-2);
	}
	.devdata {
		position: fixed;
		bottom: 12px;
		left: 50%;
		transform: translateX(-50%);
		display: flex;
		gap: 2px;
		padding: 2px;
		background: #ddd;
		border-radius: 8px;
		font: 12px system-ui, sans-serif;
		z-index: 10;
	}
	.devdata button {
		font: inherit;
		border: 0;
		background: none;
		padding: 4px 10px;
		border-radius: 6px;
	}
	.devdata .on {
		background: #fff;
	}
	@media (max-width: 760px) {
		.bench {
			grid-template-columns: 1fr;
		}
	}
</style>
