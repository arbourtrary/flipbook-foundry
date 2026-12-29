<script lang="ts">
	import { onMount, tick, untrack } from 'svelte';
	import { base } from '$app/paths';
	import { REPO } from '$lib/site';
	import { Button, Code, Container, Link, Row, Rule, Stack, Text } from '$lib/ds';
	import Mark from './Mark.svelte';
	import Foot from './Foot.svelte';
	import Storm from './Storm.svelte';
	import type { BakeOptions } from '$sandstone/bake';
	import { ASCII, DEFAULT_BAKE } from '$sandstone/defaults';
	import type { Built, Manifest } from '$sandstone/font';
	import { erode } from '$sandstone-kit/sandstone.js';
	import { bake, type Baking } from './baker';
	import { ruin } from './ruin';
	import type { Ask } from './weather.worker';

	const description =
		'A font whose letters wear away like sandstone. Rub them, drag them from stone to sand, or weather a font of your own and put it on your site.';

	// Open-licensed fonts of different build, to see how each weathers. The
	// first is served ready made, so the page works at once.
	const cdn = (id: string) => `https://cdn.jsdelivr.net/fontsource/fonts/${id}@latest/latin-400-normal.ttf`;
	const STOCK = 'EB Garamond';
	const STOCK_FAMILY = 'Garamond Sandstone';
	const STOCK_DIR = `${base}/sandstone/garamond`;
	const PRESETS = [
		{ name: STOCK, url: cdn('eb-garamond') },
		{ name: 'Playfair Display', url: cdn('playfair-display') },
		{ name: 'Cinzel', url: cdn('cinzel') },
		{ name: 'Inter', url: cdn('inter') },
		{ name: 'Space Mono', url: cdn('space-mono') },
		{ name: 'Pacifico', url: cdn('pacifico') }
	];

	const SAMPLE = `I met a traveller from an antique land,
Who said—“Two vast and trunkless legs of stone
Stand in the desert… Near them, on the sand,
Half sunk a shattered visage lies, whose frown,
And wrinkled lip, and sneer of cold command,
Tell that its sculptor well those passions read
Which yet survive, stamped on these lifeless things,
The hand that mocked them, and the heart that fed;
And on the pedestal, these words appear:
My name is Ozymandias, King of Kings;
Look on my Works, ye Mighty, and despair!
Nothing beside remains. Round the decay
Of that colossal Wreck, boundless and bare
The lone and level sands stretch far away.”`;
	const CHARS = ASCII + '‘’“”–—…';
	const defaults = (): BakeOptions => ({ ...structuredClone(DEFAULT_BAKE), chars: CHARS });

	// ----- the font -----

	/** A weathered font the page can show. */
	interface View {
		family: string;
		manifest: Manifest;
	}
	let fontName = $state(STOCK);
	let opts: BakeOptions = $state(defaults());
	let view = $state.raw<View | null>(null);
	/** What Download gives: every letter, or the ready-made Garamond. */
	let full = $state.raw<Built | 'stock' | null>(null);
	/** Until its first letters are weathered, a new font shows as it is. */
	let plain = $state(STOCK_FAMILY);
	let making = $state(false);
	let made = $state(0);
	let error = $state('');

	let bytes: ArrayBuffer | null = null;
	let source: import('opentype.js').Font | null = null;
	let baking: Baking | null = null;
	let stock: Manifest | null = null;
	let turn = 0;
	let faces = 0;

	async function addFace(data: ArrayBuffer) {
		const family = `Sandstone-${++faces}`;
		const face = new FontFace(family, data);
		await face.load();
		document.fonts.add(face);
		return family;
	}

	async function useStock() {
		const mine = ++turn;
		stopBaking();
		fontName = STOCK;
		opts = defaults();
		bytes = source = null;
		error = '';
		plain = STOCK_FAMILY;
		try {
			if (!stock) {
				const r = await fetch(`${STOCK_DIR}/manifest.json`);
				if (!r.ok) throw new Error(String(r.status));
				stock = await r.json();
			}
			if (mine !== turn) return;
			fresh = true;
			view = { family: STOCK_FAMILY, manifest: stock! };
			full = 'stock';
			void complete();
		} catch {
			if (mine === turn) error = 'The font could not be loaded. Reload the page to try again.';
		}
	}

	async function useUrl(name: string) {
		if (name === STOCK) return useStock();
		const p = PRESETS.find((x) => x.name === name);
		if (!p) return;
		const mine = ++turn;
		stopBaking();
		making = true;
		try {
			const r = await fetch(p.url);
			if (!r.ok) throw new Error(String(r.status));
			const b = await r.arrayBuffer();
			if (mine === turn) await useFont(b, name);
		} catch {
			if (mine !== turn) return;
			making = false;
			error = `${name} could not be fetched.`;
		}
	}

	async function useFont(file: ArrayBuffer, name: string) {
		const mine = ++turn;
		const had = making;
		try {
			const [{ openFont }, { parseFont }] = await Promise.all([import('./open'), import('$sandstone/bake')]);
			const b = await openFont(file);
			const font = parseFont(b);
			const family = await addFace(b.slice(0));
			if (mine !== turn) return;
			stopBaking();
			bytes = b;
			source = font;
			fontName = name;
			plain = family;
			error = '';
			fresh = true;
			view = null;
			opts.chars = CHARS + needed().filter(has).join('');
			start();
		} catch {
			if (mine !== turn) return;
			// Whatever was there stays; just say what went wrong.
			if (had && !baking) making = false;
			error = `${name} could not be read. Use a TTF, OTF, WOFF or WOFF2 file.`;
		}
	}

	function stopBaking() {
		baking?.stop();
		baking = null;
		clearTimeout(settling);
		making = false;
		made = 0;
		full = null;
	}

	/** Bake what is loaded with the settings as they are. */
	function start() {
		if (!bytes) return;
		stopBaking();
		making = true;
		const show = async (b: Built) => {
			const family = await addFace(b.font);
			if (baking !== current) return;
			view = { family, manifest: b.manifest };
			trial = null;
		};
		const current: Baking = (baking = bake(bytes, $state.snapshot(opts) as BakeOptions, text + closeCh + 'N', {
			progress: (p) => (made = p),
			first: (b) => void show(b).catch(fail),
			done: (b) => {
				full = b;
				making = false;
				void complete();
			},
			error: fail
		}));
		function fail(e: unknown) {
			console.error(e);
			if (baking !== current) return;
			making = false;
			error = `${fontName} could not be weathered.`;
		}
	}

	/** Settings and rare letters start from the source file, which the ready-made font does without. */
	async function loadSource() {
		if (source) return true;
		const mine = turn;
		making = true;
		full = null;
		try {
			const { parseFont } = await import('$sandstone/bake');
			const r = await fetch(PRESETS[0].url);
			if (!r.ok) throw new Error(String(r.status));
			const b = await r.arrayBuffer();
			if (mine !== turn) return false;
			bytes = b;
			source = parseFont(b);
			return true;
		} catch {
			if (mine === turn) {
				making = false;
				full = 'stock';
				error = `${STOCK} could not be fetched.`;
			}
			return false;
		}
	}

	const needed = () => [...new Set(text + closeCh)].filter((c) => /\S/.test(c));
	const has = (c: string) => !!source && !CHARS.includes(c) && source.charToGlyph(c).index !== 0;

	/** See that every letter on the page can wear, if the font has it. */
	async function complete() {
		const chars = view?.manifest.chars;
		if (!chars || making) return;
		const missing = needed().filter((c) => !chars[c]);
		if (!missing.length) return;
		// The finished font may have what the quick one lacked.
		if (full && full !== 'stock' && missing.some((c) => (full as Built).manifest.chars[c])) {
			const b = full;
			const mine = turn;
			const family = await addFace(b.font.slice(0));
			if (mine === turn) view = { family, manifest: b.manifest };
			return;
		}
		if (!(await loadSource())) return;
		const extra = missing.filter((c) => has(c) && !opts.chars.includes(c));
		if (extra.length) {
			opts.chars += extra.join('');
			start();
		} else if (making) {
			making = false;
			full = 'stock';
		}
	}

	// ----- the stone -----

	/** One letter, weathered at once with new settings, while the rest of the font follows. */
	let trial = $state.raw<{ family: string; ch: string; frames: number[] } | null>(null);
	let trier: Worker | null = null;
	let trierFor: ArrayBuffer | null = null;
	let trying = false;
	let again = false;
	let trialFace: FontFace | null = null;
	async function tryLetter() {
		if (trying) return void (again = true);
		trying = true;
		do {
			again = false;
			if (!(await loadSource()) || !bytes) break;
			const mine = turn;
			const ch = shownCh;
			const o = $state.snapshot(opts) as BakeOptions;
			trier ??= new Worker(new URL('./weather.worker.ts', import.meta.url), { type: 'module' });
			const ask = <T,>(m: Ask) =>
				new Promise<T | null>((resolve) => {
					trier!.onmessage = (e) => resolve(e.data);
					trier!.onerror = () => resolve(null);
					trier!.postMessage(m);
				});
			if (trierFor !== bytes) {
				trierFor = bytes;
				await ask({ kind: 'font', bytes, opts: o });
			}
			const got = await ask<{ font: ArrayBuffer; frames: number[] }>({ kind: 'try', ch, opts: o });
			if (!got || mine !== turn || !making) continue;
			const face = new FontFace(`Sandstone-try-${++faces}`, got.font);
			await face.load();
			document.fonts.add(face);
			const old = trialFace;
			trialFace = face;
			trial = { family: face.family, ch, frames: got.frames };
			await tick();
			if (old) document.fonts.delete(old);
		} while (again);
		trying = false;
	}

	let settling: ReturnType<typeof setTimeout> | undefined;
	function set(change: () => void) {
		change();
		error = '';
		stopBaking();
		making = true;
		void tryLetter();
		settling = setTimeout(async () => {
			if (await loadSource()) start();
		}, 700);
	}
	const changed = $derived(opts.grain !== DEFAULT_BAKE.grain || opts.weather.seed !== DEFAULT_BAKE.weather.seed);
	function resetSettings() {
		trial = null;
		if (fontName === STOCK) return void useStock();
		set(() => (opts = { ...defaults(), chars: opts.chars }));
	}

	// ----- files -----

	let picker: HTMLInputElement | undefined = $state();
	async function pick(file: File | undefined) {
		if (!file) return;
		document.getElementById('poem')?.scrollIntoView({ block: 'nearest' });
		await useFont(await file.arrayBuffer(), file.name.replace(/\.[^.]+$/, ''));
	}
	function drop(e: DragEvent) {
		e.preventDefault();
		void pick(e.dataTransfer?.files[0]);
	}

	const KIT = import.meta.glob<string>(['/packages/sandstone/kit/**/*.{js,mjs,json,jsonc}', '/packages/sandstone/README.md', '!**/node_modules/**', '!**/.wrangler/**'], { query: '?raw', import: 'default' });
	type File_ = { name: string; data: Uint8Array | string };
	let packing = $state(false);
	async function download() {
		if (!full || packing) return;
		packing = true;
		error = '';
		try {
			await pack(full);
		} catch (e) {
			console.error(e);
			error = 'The download could not be made. Reload the page and try again.';
		}
		packing = false;
	}
	async function pack(what: Built | 'stock') {
		const { zip } = await import('$sandstone/zip');
		const family = what === 'stock' ? STOCK_FAMILY : what.manifest.family;
		const name = family.toLowerCase().replace(/[^a-z0-9]+/g, '-');
		// The page script, the build step and the server, as they are: see packages/sandstone/README.md.
		const kit = await Promise.all(Object.entries(KIT).map(async ([path, load]) => ({ name: `sandstone/${path.replace(/^.*\/packages\/sandstone\/(kit\/)?/, '')}`, data: await load() })));
		const data = zip([...(what === 'stock' ? await stockFiles() : await builtFiles(what, name)), ...kit]);
		const url = URL.createObjectURL(new Blob([data as BlobPart], { type: 'application/zip' }));
		const a = document.createElement('a');
		a.href = url;
		a.download = `${name}.zip`;
		a.click();
		setTimeout(() => URL.revokeObjectURL(url), 1000);
	}
	async function stockFiles(): Promise<File_[]> {
		const get = async (path: string) => {
			const r = await fetch(`${STOCK_DIR}/${path}`);
			if (!r.ok) throw new Error(`${path}: ${r.status}`);
			return { name: `sandstone/${path}`, data: new Uint8Array(await r.arrayBuffer()) };
		};
		const css = await get('sandstone.css');
		const fonts = [...new TextDecoder().decode(css.data).matchAll(/url\('\.\/([^']+)'\)/g)].map((m) => m[1]);
		return [css, ...(await Promise.all(['manifest.json', 'OFL.txt', ...fonts].map(get)))];
	}
	async function builtFiles(b: Built, name: string): Promise<File_[]> {
		const { encodeWoff2 } = await import('$sandstone/woff2');
		const brotli = await (await import('brotli-wasm')).default;
		const fonts: File_[] = [];
		for (const c of b.chunks) {
			fonts.push({ name: `sandstone/fonts/${c.file.replace(/\.ttf$/, '.woff2')}`, data: await encodeWoff2(new Uint8Array(c.bytes), (d) => brotli.compress(d, { quality: 9 })) });
			// Let the page breathe between fonts.
			await new Promise((r) => setTimeout(r));
		}
		return [
			// To install like any font: the whole letters sit on their own keys.
			{ name: `${name}.ttf`, data: new Uint8Array(b.font) },
			// To put on a site.
			...fonts,
			{ name: 'sandstone/sandstone.css', data: b.css.replaceAll('.ttf', '.woff2').replaceAll("format('truetype')", "format('woff2')") + '\n' },
			{ name: 'sandstone/manifest.json', data: JSON.stringify(b.manifest) }
		];
	}

	// ----- the text -----

	let text = $state(SAMPLE);
	let editing = $state(false);
	let handle: ReturnType<typeof erode> | null = null;
	let worn = $state(0);
	/** How far the ruin has come through the text, 0 all stone … 1 all sand. It goes both ways here, and nothing is kept. */
	let age = $state(0);
	const REST = 0.5;
	let aging = $state(false);
	let ageRaf = 0;
	/** A new font crumbles into place; new words or a new stone stay as worn as they were. */
	let fresh = true;

	function wearable(el: HTMLElement) {
		let gone = false;
		untrack(() => {
			if (!view) return;
			worn = 0;
			const h = (handle = erode(el, view.manifest, { storage: null, onwear: (p) => (worn = p) }));
			if (!fresh) return h.wearTo(ruin(age));
			fresh = false;
			age = 0;
			void h.started.then(() => {
				if (gone || age) return;
				if (matchMedia('(prefers-reduced-motion: reduce)').matches) setAge(REST);
				else sweep(REST, 1400);
			});
		});
		return () => {
			gone = true;
			handle?.stop();
			handle = null;
		};
	}
	/** Redrawing every letter at once is too much for a slow phone: a few lines a frame, in turn. */
	const TURNS = 6;
	let part = 0;
	let wornAt = 0;
	function wearSome(forward: boolean) {
		// Sixty times a second is plenty, on a faster screen too.
		const now = performance.now();
		if (now - wornAt < 12) return false;
		wornAt = now;
		const mine = (part = (part + 1) % TURNS);
		const how = ruin(age);
		handle?.wearTo((i, count) => ((i >> 5) % TURNS === mine ? how(i, count) : null), forward);
		return true;
	}
	/** Every line, over the next few frames. */
	function settle(forward: boolean, turns = TURNS) {
		cancelAnimationFrame(ageRaf);
		ageRaf = requestAnimationFrame(() => {
			if (!wearSome(forward)) settle(forward, turns);
			else if (turns > 1) settle(forward, turns - 1);
		});
	}
	function pause() {
		aging = false;
		cancelAnimationFrame(ageRaf);
	}
	function setAge(v: number) {
		aging = false;
		age = v;
		settle(false);
	}
	function sweep(to: number, ms: number) {
		pause();
		const from = age;
		const began = performance.now();
		const step = (now: number) => {
			const p = Math.min(1, Math.max(0, now - began) / ms);
			age = from + (to - from) * (1 - (1 - p) ** 3);
			wearSome(true);
			if (p < 1) ageRaf = requestAnimationFrame(step);
			else settle(true);
		};
		ageRaf = requestAnimationFrame(step);
	}
	const PLAY_MS = 8000;
	function play() {
		if (aging) return pause();
		pause();
		if (age >= 1) {
			age = 0;
			handle?.wearTo(ruin(0));
		}
		aging = true;
		let last = performance.now();
		const step = (t: number) => {
			if (!aging) return;
			age = Math.min(1, age + Math.max(0, t - last) / PLAY_MS);
			last = t;
			// Letters rubbed further than this stay as they are.
			wearSome(true);
			if (age >= 1) {
				aging = false;
				settle(true);
			} else ageRaf = requestAnimationFrame(step);
		};
		ageRaf = requestAnimationFrame(step);
	}
	async function edit() {
		if (editing) {
			editing = false;
			if (!text.trim()) text = SAMPLE;
			void complete();
			return;
		}
		pause();
		editing = true;
		await tick();
		editor?.focus();
	}
	let editor: HTMLTextAreaElement | undefined = $state();

	// ----- one letter -----

	let ch = $state('N');
	const closeCh = $derived([...ch.trim()].pop() ?? 'N');
	/** The letter shown: the one typed, or N where the font has no such letter. */
	const shownCh = $derived((view?.manifest.chars[closeCh]?.length ?? 0) > 1 ? closeCh : 'N');
	const sheet = $derived(trial?.ch === shownCh ? trial : { family: view?.family ?? plain, frames: view?.manifest.chars[shownCh] ?? [] });
	const frames = $derived(sheet.frames);
	const size = $derived(text.length > 900 ? 'small' : text.length < 90 ? 'big' : '');
	const hex = (n: number) => n.toString(16).toUpperCase();
	// ----- dev-only worst-case data (break-ui) -----

	const FIXTURES = {
		demo: SAMPLE,
		worst:
			'Øyvind Wiśniewska-Kowalczyk read https://northwind-industries-holdings.example.com/archive/2026/inscriptions/colossal-wreck — 東京 🏛️ 1,284 times. ' +
			'I met a traveller from an antique land, who said: Two vast and trunkless legs of stone stand in the desert. '.repeat(8),
		empty: '',
		one: 'I'
	};
	type Fixture = keyof typeof FIXTURES | 'bad';
	let fixture = $state<Fixture>('demo');
	function useFixture(f: Fixture) {
		fixture = f;
		const u = new URL(location.href);
		if (f === 'demo') u.searchParams.delete('data');
		else u.searchParams.set('data', f);
		history.replaceState(history.state, '', u);
		if (f === 'bad') return void useFont(new Uint8Array([0x4f, 0x54, 0x54, 0x4f, 1, 2, 3]).buffer, 'Untitled-1 (copy) final FINAL v12');
		text = FIXTURES[f];
		ch = f === 'worst' ? 'é' : f === 'empty' ? '' : 'N';
		if (f === 'worst') fontName = 'Noto Sans Inscriptional Parthian Regular';
		void complete();
	}

	const snippet = `<link rel="stylesheet" href="/sandstone/sandstone.css">
<script type="module" src="/sandstone/sandstone.js"><\/script>

<!-- Gone a year after each reader first sees it -->
<p data-wear="time">Read me while you can.</p>

<!-- Crumbles wherever a pointer touches it -->
<p data-wear="touch">Careful.</p>`;

	onMount(() => {
		void useStock();
		if (import.meta.env.DEV) {
			const want = new URL(location.href).searchParams.get('data') as Fixture | null;
			if (want) setTimeout(() => useFixture(want), 300);
		}
		return () => {
			turn++;
			pause();
			baking?.stop();
			clearTimeout(settling);
			trier?.terminate();
		};
	});
</script>

<svelte:head>
	<title>Sandstone: a font that wears away</title>
	<meta name="description" content={description} />
	<meta property="og:title" content="Sandstone: a font that wears away" />
	<meta property="og:description" content={description} />
	<meta property="og:type" content="website" />
	<meta name="theme-color" content="#FFFFFF" />
	<link rel="preload" as="font" type="font/woff2" href="{STOCK_DIR}/fonts/garamond-sandstone-base.woff2" crossorigin="anonymous" />
	<link rel="stylesheet" href="{STOCK_DIR}/sandstone.css" />
</svelte:head>

<svelte:window ondragover={(e) => e.preventDefault()} ondrop={drop} />

<main>
	<Container>
		<Stack gap="24">
			<Mark />

			<section class="lede">
				<div class="say">
					<Text variant="title" as="p">A font that turns to sand.</Text>
					<p class="sub">
						Every letter wears away little by little, from whole to sand. Each stage is a character in the font, so this is
						still text. Rub it, or drag it through time.
					</p>
					<div class="actions">
						<Button onclick={() => picker?.click()}>Use your own font</Button>
						<button class="primary" disabled={!full || packing} onclick={download}>
							{making ? `Weathering ${Math.floor(made * 100)}%` : packing ? 'Packing' : 'Download'}
						</button>
						<input
							bind:this={picker}
							type="file"
							accept=".ttf,.otf,.woff,.woff2"
							hidden
							onchange={(e) => {
								void pick(e.currentTarget.files?.[0]);
								e.currentTarget.value = '';
							}}
						/>
					</div>
					<Row gap="6" align="center" wrap>
						<select class="link" value={fontName} onchange={(e) => useUrl(e.currentTarget.value)} aria-label="Font">
							{#each PRESETS as p (p.name)}
								<option value={p.name}>{p.name}</option>
							{/each}
							{#if !PRESETS.some((p) => p.name === fontName)}<option value={fontName}>{fontName}</option>{/if}
						</select>
						<Link href="/sandstone/demo">Ways to use it</Link>
						<Link href="{REPO}/tree/main/packages/sandstone">GitHub</Link>
					</Row>
					{#if error}<p class="error" role="alert">{error}</p>{/if}
				</div>

				<div id="poem">
					{#if editing}
						<textarea
							class="stage {size}"
							bind:this={editor}
							bind:value={text}
							style:font-family="'{view?.family ?? plain}'"
							rows={Math.max(14, text.split('\n').length)}
							aria-label="Text"
							placeholder="Type or paste your own"
							spellcheck="false"
							onkeydown={(e) => e.key === 'Escape' && edit()}
						></textarea>
					{:else}
						{#key [view, text]}
							<p class="stage {size}" data-wear="touch" style:font-family="'{view?.family ?? plain}'" {@attach wearable}>{#each text.split('\n') as line, i (i)}<span class="line">{line}</span>{/each}</p>
						{/key}
					{/if}
					<label class="scrub" class:off={!view || editing}>
						<span>Stone</span>
						<input
							type="range"
							min="0"
							max="1"
							step="0.001"
							value={age}
							disabled={!view || editing}
							oninput={(e) => setAge(+e.currentTarget.value)}
							aria-label="From stone to sand"
							aria-valuetext="{Math.round(age * 100)}% worn"
						/>
						<span>Sand</span>
					</label>
					<div class="row">
						<button class="link" disabled={!view || editing} onclick={play}>{aging ? 'Pause' : 'Play'}</button>
						<button class="link" disabled={editing || (!worn && !age)} onclick={() => setAge(0)}>Restore</button>
						<button class="link" onclick={edit}>{editing ? 'Done' : 'Use your own text'}</button>
					</div>
				</div>
			</section>

			<Rule />

			<section>
				<Stack gap="8">
					<Stack gap="4">
						<Text variant="heading" as="h2">It's just text.</Text>
						<div class="two">
							<Text variant="body">
								Here is everything one letter goes through, in order. To wear it, the page swaps its character for the next:
								no images, no canvas, no video. Select them and copy them, and you're holding an erosion.
							</Text>
							<Text variant="body">
								The drawings come from a simulation. Weather eats at the edges, whatever can't hold itself up breaks and
								falls, and the grains pile up and drift. Coarser grain crumbles in chunks. Weather it again and it falls
								another way.
							</Text>
						</div>
					</Stack>
					<div>
						<div class="stone">
							<label><span>Letter</span><input class="ch" bind:value={ch} onfocus={(e) => e.currentTarget.select()} onchange={() => trial && void tryLetter()} autocapitalize="none" autocomplete="off" spellcheck="false" /></label>
							<label class="grain"><span>Fine</span><input type="range" min="0" max="72" step="6" value={96 - opts.grain} oninput={(e) => set(() => (opts.grain = 96 - +e.currentTarget.value))} aria-label="Grain, from fine to coarse" /><span>Coarse</span></label>
							<Button variant="secondary" onclick={() => set(() => (opts.weather.seed = 1 + Math.floor(Math.random() * 998)))}>Weather it again</Button>
							<button class="link" disabled={!changed} onclick={resetSettings}>Reset</button>
						</div>
						<p class="sheet" style:font-family="'{sheet.family}'">{#each frames as cp, i (i)}<span>{String.fromCodePoint(cp)}</span>{/each}</p>
						{#if frames.length > 1}
							<p class="codes">{shownCh} · U+{hex(frames[0])}, then U+{hex(frames[1])}–U+{hex(frames[frames.length - 1])}</p>
						{/if}
					</div>
				</Stack>
			</section>

			<Rule />

			<section>
				<Stack gap="6">
					<Text variant="heading" as="h2">Put it on your site.</Text>
					<div class="two">
						<Stack gap="4">
							<Text variant="body">
								Download the font, put its <code>sandstone</code> folder on your site, and add two lines to the page. Then say
								what wears each piece of text: time, touch, or both.
							</Text>
							<Text variant="body">
								There it never grows back. It can wear for each reader alone, or for everyone at once.
								<Link href="/sandstone/demo">See each way working</Link>.
							</Text>
							<Text variant="body">
								Your font is weathered in this browser and never uploaded. Check that its licence lets you change it.
								<Link href="{REPO}/blob/main/packages/sandstone/MODEL.md">How the simulation works</Link>.
							</Text>
						</Stack>
						<Code label="HTML" code={snippet} />
					</div>
				</Stack>
			</section>

			<Rule />

			<Foot />
		</Stack>
	</Container>
</main>
<Storm family={view?.family ?? STOCK_FAMILY} grains={view?.manifest.grains} />

{#if import.meta.env.DEV}
	<div class="devdata">
		{#each ['demo', 'worst', 'empty', 'one', 'bad'] as const as f (f)}
			<button class:on={fixture === f} onclick={() => useFixture(f)}>{{ demo: 'Demo data', worst: 'Worst case', empty: 'Empty', one: 'One', bad: 'Bad font' }[f]}</button>
		{/each}
	</div>
{/if}

<style>
	main {
		background: var(--paper);
		padding-bottom: var(--space-16);
		-webkit-tap-highlight-color: transparent;
	}
	.lede {
		/* The poem and its slider belong on the first screen. */
		margin-top: calc(var(--space-12) * -1);
		display: grid;
		grid-template-columns: minmax(0, 5fr) minmax(0, 6fr);
		gap: var(--space-12) var(--space-16);
		align-items: start;
	}
	.say {
		display: flex;
		flex-direction: column;
		gap: var(--space-6);
	}
	.sub {
		font-size: var(--size-20);
		line-height: 1.4;
		color: var(--ink-2);
		text-wrap: pretty;
	}
	.two {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: var(--space-12);
		align-items: start;
	}
	#poem {
		scroll-margin: var(--space-8);
	}
	.actions {
		display: flex;
		flex-wrap: wrap;
		gap: var(--space-3);
		align-items: stretch;
	}
	button,
	select {
		white-space: nowrap;
		font: var(--weight-medium) var(--size-14) / 1 var(--font-sans);
		cursor: pointer;
		touch-action: manipulation;
		user-select: none;
		-webkit-user-select: none;
	}
	.primary {
		min-width: 10.5em;
		padding: var(--space-3) var(--space-4);
		box-shadow: inset 0 0 0 1px var(--ink);
		font-size: var(--size-16);
		font-variant-numeric: tabular-nums;
		transition: transform 120ms cubic-bezier(0.23, 1, 0.32, 1);
	}
	.primary:active {
		transform: scale(0.97);
	}
	.primary:disabled {
		color: var(--ink-2);
		box-shadow: inset 0 0 0 1px var(--ink-2);
		cursor: default;
		transform: none;
	}
	.link {
		padding: var(--space-3) 0;
		color: var(--ink);
	}
	select.link {
		max-width: 12rem;
		text-overflow: ellipsis;
	}
	.link:active {
		color: var(--ink-2);
	}
	.link:disabled {
		color: color-mix(in srgb, var(--ink) 30%, transparent);
		cursor: default;
	}
	:is(button, select, .ch):focus-visible {
		outline: 2px solid var(--ink);
		outline-offset: 3px;
	}
	@media (hover: hover) and (pointer: fine) {
		.link:not(:disabled):hover {
			color: var(--accent);
		}
		.primary:not(:disabled):hover {
			background: var(--ink);
			color: var(--paper);
		}
	}
	.error {
		color: var(--accent);
		overflow-wrap: anywhere;
	}

	main .stage {
		display: block;
		width: 100%;
		min-height: 6lh;
		font-size: clamp(16px, 2vw, 24px);
		line-height: 1.42;
		white-space: pre-wrap;
		overflow-wrap: anywhere;
		/* Here it is whole to begin with: nothing to hide. */
		animation: none;
	}
	main .stage.big {
		font-size: clamp(28px, 4vw, 44px);
		line-height: 1.3;
	}
	main .stage.small {
		font-size: 18px;
	}
	/* Each line is laid out alone, so wearing one costs only that one. */
	.line {
		display: block;
		min-height: 1lh;
		contain: layout style;
	}
	p.stage {
		cursor: crosshair;
		user-select: none;
		-webkit-user-select: none;
	}
	textarea.stage {
		field-sizing: content;
		resize: none;
		outline: none;
	}
	textarea.stage::placeholder {
		color: color-mix(in srgb, var(--ink) 30%, transparent);
	}

	.scrub {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr) auto;
		align-items: center;
		gap: var(--space-4);
		margin-top: var(--space-3);
		font-size: var(--size-14);
	}
	input[type='range'] {
		width: 100%;
		height: 40px;
		appearance: none;
		background: linear-gradient(var(--ink), var(--ink)) center / 100% 1px no-repeat;
		cursor: ew-resize;
		touch-action: pan-y;
	}
	input[type='range']::-webkit-slider-thumb {
		appearance: none;
		width: 22px;
		height: 22px;
		border-radius: 50%;
		background: var(--ink);
	}
	input[type='range']::-moz-range-thumb {
		width: 22px;
		height: 22px;
		border: 0;
		border-radius: 50%;
		background: var(--ink);
	}
	/* The ring goes round the handle. */
	input[type='range']:focus-visible {
		outline: none;
	}
	input[type='range']:focus-visible::-webkit-slider-thumb {
		box-shadow: 0 0 0 3px var(--paper), 0 0 0 5px var(--ink);
	}
	input[type='range']:focus-visible::-moz-range-thumb {
		box-shadow: 0 0 0 3px var(--paper), 0 0 0 5px var(--ink);
	}
	.off {
		opacity: 0.3;
	}
	.off input {
		cursor: default;
	}
	.row {
		display: flex;
		flex-wrap: wrap;
		gap: 0 var(--space-6);
	}
	/* Pause is wider than Play: nothing beside it may move. */
	.row button:first-child {
		min-width: 3em;
		text-align: left;
	}

	/* Every drawing of one letter: nineteen across makes four full rows. */
	.sheet {
		font-size: clamp(26px, 5vw, 56px);
		line-height: 1.3;
		letter-spacing: 0;
	}
	.sheet span {
		display: inline-block;
		width: calc(100% / 19);
		text-align: center;
		white-space: pre;
	}
	.stone {
		display: flex;
		flex-wrap: wrap;
		align-items: center;
		gap: var(--space-3) var(--space-8);
		margin-bottom: var(--space-8);
		font-size: var(--size-14);
	}
	.stone label {
		display: flex;
		align-items: center;
		gap: var(--space-3);
	}
	.stone .grain {
		flex: 1 1 240px;
	}
	.codes {
		margin-top: var(--space-6);
		font: var(--size-12) / 1.4 var(--font-mono);
		color: var(--ink-2);
	}
	.ch {
		width: 40px;
		height: 40px;
		flex: none;
		font-size: var(--size-16);
		text-align: center;
		box-shadow: inset 0 0 0 1px var(--ink);
		border-radius: 0;
	}
	code {
		font-family: var(--font-mono);
		font-size: 0.92em;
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
		z-index: 10;
	}
	.devdata button {
		font: 12px system-ui, sans-serif;
		padding: 4px 10px;
		border-radius: 6px;
	}
	.devdata .on {
		background: #fff;
	}
	@media (max-width: 860px) {
		.lede {
			grid-template-columns: minmax(0, 1fr);
		}
		.two {
			grid-template-columns: minmax(0, 1fr);
			gap: var(--space-8);
		}
	}
	@media (max-width: 760px) {
		.actions > :global(button) {
			flex: 1 1 0;
			min-width: 0;
			padding-inline: var(--space-3);
		}
		.sheet span {
			width: 10%;
		}
	}
	/* iOS zooms the page into any field smaller than this. */
	@media (pointer: coarse) {
		select {
			font-size: 16px;
		}
	}
</style>
