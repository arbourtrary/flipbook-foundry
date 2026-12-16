<script lang="ts">
	import { onMount } from 'svelte';
	import { Sandstone } from '$sandstone/svelte';
	import { localStone, readersNow, letters as stoneLetters, type LocalStone } from '$sandstone/stone';
	import { readChar } from '$sandstone/ruin';
	import { wearOf } from '$sandstone/weather';
	import { DEFAULT_RATES, type Eroded, type Rates } from '$sandstone/runtime';
	import type { Manifest } from '$sandstone/font';

	const FONT = '/sandstone/garamond';
	const SETTINGS = 'sandstone:demo:settings';
	const TITLE = 'Ozymandias';
	const LINES = [
		'I met a traveller from an antique land,',
		'Who said: Two vast and trunkless legs of stone',
		'Stand in the desert. Near them, on the sand,',
		'Half sunk a shattered visage lies, whose frown,',
		'And wrinkled lip, and sneer of cold command,',
		'Tell that its sculptor well those passions read',
		'Which yet survive, stamped on these lifeless things,',
		'The hand that mocked them, and the heart that fed;',
		'And on the pedestal, these words appear:',
		'My name is Ozymandias, King of Kings;',
		'Look on my Works, ye Mighty, and despair!',
		'Nothing beside remains. Round the decay',
		'Of that colossal Wreck, boundless and bare',
		'The lone and level sands stretch far away.'
	];

	type Who = 'me' | 'all';
	interface Settings {
		who: Who;
		irreversible: boolean;
		rates: Rates;
		fastest: number;
		epoch: number;
	}
	function readSettings(): Partial<Settings> {
		try {
			return JSON.parse(localStorage.getItem(SETTINGS) ?? '{}');
		} catch {
			return {};
		}
	}
	const saved = readSettings();
	let who = $state<Who>(saved.who ?? 'me');
	let irreversible = $state(saved.irreversible ?? false);
	let rates = $state<Rates>({ ...DEFAULT_RATES, ...saved.rates });
	let fastest = $state(saved.fastest ?? 60);
	let epoch = $state(saved.epoch ?? 0);

	let eroded = $state<Eroded | null>(null);
	let legible = $state(1);
	let manifest = $state<Manifest | null>(null);
	let stone = $state<LocalStone | null>(null);
	// ?stone=https://…/s/<name> wears a stone on a server instead (see packages/sandstone/worker).
	const remote = new URLSearchParams(location.search).get('stone');
	let readers = $state(0);
	let heat = $state(false);
	let canvas = $state<HTMLCanvasElement>();
	let page = $state<HTMLElement>();
	let geometry = $state({ height: 0, viewport: 1 });

	// Every tab shares these, so each is the same experiment.
	$effect(() => {
		const s: Settings = { who, irreversible, rates: { ...rates }, fastest, epoch };
		try {
			localStorage.setItem(SETTINGS, JSON.stringify(s));
		} catch {
			// Not kept.
		}
	});
	$effect(() => {
		if (!stone) return;
		stone.config.rates = { ...rates };
		stone.config.fastest = fastest;
	});

	onMount(() => {
		fetch(`${FONT}/manifest.json`)
			.then((r) => r.json())
			.then((m: Manifest) => {
				manifest = m;
				stone = localStone('demo', m, { rates: { ...rates }, fastest });
			});
		const onStorage = (e: StorageEvent) => {
			if (e.key !== SETTINGS || !e.newValue) return;
			const s = JSON.parse(e.newValue) as Settings;
			who = s.who;
			irreversible = s.irreversible;
			rates = { ...DEFAULT_RATES, ...s.rates };
			fastest = s.fastest;
			epoch = s.epoch;
		};
		window.addEventListener('storage', onStorage);
		const tick = setInterval(() => {
			const st = stone?.state();
			readers = st ? readersNow(st, Date.now()) : 0;
			if (heat) draw();
		}, 500);
		const measure = () => {
			geometry = { height: page?.getBoundingClientRect().height ?? 0, viewport: window.innerHeight };
		};
		measure();
		window.addEventListener('resize', measure);
		return () => {
			window.removeEventListener('storage', onStorage);
			window.removeEventListener('resize', measure);
			clearInterval(tick);
		};
	});

	// ----- what readers would do to it -----

	const text = [TITLE, ...LINES].join(' ');
	const words = text.split(/\s+/).length;
	const letterCount = [...text].filter((c) => /\S/.test(c)).length;

	/**
	 * A reader who reads it through once: one visit; scrolls past it if it
	 * is taller than the screen; looks at each letter for their share of
	 * reading time at 240 words a minute; passes the pointer over about a
	 * sixth of the letters, an em each; double-clicks once every other visit.
	 */
	let forecast = $derived.by(() => {
		if (!manifest) return null;
		const frames = [...text].filter((c) => manifest!.chars[c]?.length > 1).map((c) => manifest!.chars[c].length - 1);
		const F = frames.reduce((a, b) => a + b, 0) / Math.max(1, frames.length);
		const { height, viewport } = geometry;
		const seen = (words / 4) * Math.min(1, viewport / Math.max(1, height));
		const scrolled = height > viewport ? 1 : 0;
		const E =
			(1 / 6) * rates.hover * (1 + 2 * rates.spread) +
			(0.5 / letterCount) * rates.press * (1 + 3 * rates.spread) +
			scrolled * rates.scroll +
			seen * rates.time +
			rates.visit;
		if (E <= 0) return { share: 0, hard: Infinity, sand: Infinity };
		return { share: E / F, hard: Math.ceil((0.5 * F) / E), sand: Math.ceil(F / (0.7 * E)) };
	});

	const lasting = (min: number) =>
		min < 60 ? `${Math.round(min)} minutes` : min < 60 * 48 ? `${Math.round(min / 60)} hour${Math.round(min / 60) === 1 ? '' : 's'}` : `${Math.round(min / 1440)} days`;
	// The slider moves through time on a log scale: 10 minutes … 30 days.
	const LOG_MIN = Math.log(10);
	const LOG_MAX = Math.log(60 * 24 * 30);
	let fastestSlider = $derived((Math.log(fastest) - LOG_MIN) / (LOG_MAX - LOG_MIN));

	// ----- attention, drawn under the letters -----

	function draw() {
		if (!canvas || !page || !manifest) return;
		const box = page.getBoundingClientRect();
		const dpr = window.devicePixelRatio || 1;
		canvas.width = Math.round(box.width * dpr);
		canvas.height = Math.round(box.height * dpr);
		canvas.style.width = `${box.width}px`;
		canvas.style.height = `${box.height}px`;
		const g = canvas.getContext('2d')!;
		g.setTransform(dpr, 0, 0, dpr, 0, 0);
		g.clearRect(0, 0, box.width, box.height);
		// The letters on the page, in the order the stone counts them.
		const nodes: Text[] = [];
		const walk = document.createTreeWalker(page, NodeFilter.SHOW_TEXT);
		for (let n = walk.nextNode(); n; n = walk.nextNode()) {
			const t = n as Text;
			if (!t.parentElement?.closest('[aria-hidden="true"]')) continue;
			const r = readChar(t.data, manifest);
			if (r && manifest.chars[r.ch].length > 1 && t.data.length <= 2) nodes.push(t);
		}
		let scores: number[];
		if (who === 'all') scores = (stone?.state()?.attention ?? []).map(score);
		else {
			const a = eroded?.attention();
			scores = nodes.map((_, i) => score(a?.letters[i]));
		}
		const max = Math.max(1e-6, ...scores);
		const range = document.createRange();
		// A haze along the foot of each letter, warmer where more attention fell.
		g.filter = 'blur(5px)';
		nodes.forEach((n, i) => {
			const s = scores[i] ?? 0;
			if (s <= 0) return;
			range.selectNodeContents(n);
			const r = range.getBoundingClientRect();
			g.fillStyle = `rgba(214, 110, 30, ${0.08 + 0.55 * Math.sqrt(s / max)})`;
			g.fillRect(r.left - box.left, r.top - box.top + r.height * 0.45, r.width, r.height * 0.45);
		});
		g.filter = 'none';
	}
	const score = (v?: number[]) => (v ? v[0] + 3 * v[1] + 0.5 * v[2] + 0.01 * v[3] : 0);
	$effect(() => {
		if (heat) draw();
		else canvas?.getContext('2d')?.clearRect(0, 0, canvas.width, canvas.height);
	});

	// ----- a bot army -----

	let bot = $state<{ asked: number; took: number; running: boolean } | null>(null);
	async function unleash() {
		if (!stone || !manifest) return;
		bot = { asked: 0, took: 0, running: true };
		const end = performance.now() + 5000;
		for (let k = 0; performance.now() < end; k++) {
			const st = stone.state();
			if (!st) break;
			const n = stoneLetters(st.worn, manifest).length;
			const attention = { visit: true, letters: Object.fromEntries(Array.from({ length: n }, (_, i) => [i, [10_000, 100, 100, 100]])) };
			let asked = 0;
			for (const f of wearOf(attention, stone.config.rates, n).values()) asked += f;
			// A new identity every time: the worst case for per-reader limits.
			const took = await stone.as(`bot-${Date.now()}-${k}`, { attention, worn: null, version: st.version });
			bot = { asked: bot!.asked + asked, took: bot!.took + took, running: true };
			await new Promise((r) => setTimeout(r, 100));
		}
		bot = { ...bot!, running: false };
	}

	function restore() {
		try {
			for (const k of Object.keys(localStorage)) if (k.startsWith('sandstone:') && k !== SETTINGS) localStorage.removeItem(k);
		} catch {
			// Nothing kept.
		}
		eroded?.reset();
		bot = null;
		epoch++;
	}

	const fmt = (n: number) => Math.round(n).toLocaleString();
	const SLIDERS: { key: keyof Rates; label: string; max: number; step: number; unit: string }[] = [
		{ key: 'hover', label: 'Pointer', max: 5, step: 0.05, unit: 'per em it passes' },
		{ key: 'press', label: 'Double-click', max: 40, step: 1, unit: 'per click' },
		{ key: 'scroll', label: 'Scroll', max: 5, step: 0.05, unit: 'per screen scrolled' },
		{ key: 'time', label: 'On screen', max: 1, step: 0.01, unit: 'per second' },
		{ key: 'visit', label: 'Visit', max: 5, step: 0.05, unit: 'per visit' }
	];
</script>

<svelte:head><title>Sandstone · demo</title></svelte:head>

<main>
	<article bind:this={page} class="page">
		<canvas bind:this={canvas} class="heat" aria-hidden="true"></canvas>
		{#key `${who}:${irreversible}:${epoch}:${!!stone}`}
			{#if manifest && (who === 'me' || stone)}
				<Sandstone
					font={FONT}
					shared={who === 'all' ? (remote ?? stone!) : undefined}
					{irreversible}
					{rates}
					bind:eroded
					onchange={(e) => (legible = e.legible)}
					class="text"
				>
					<h1>{TITLE}</h1>
					<p>
						{#each LINES as line, i}{line}{#if i < LINES.length - 1}<br />{/if}{/each}
					</p>
				</Sandstone>
			{/if}
		{/key}
		<p class="status">
			{Math.round(legible * 100)}% legible{#if who === 'all'}{` · ${readers} ${readers === 1 ? 'reader' : 'readers'} here`}{/if}
		</p>
	</article>

	<aside>
		<div class="who" role="radiogroup" aria-label="Who wears it">
			<button role="radio" aria-checked={who === 'me'} class:on={who === 'me'} onclick={() => (who = 'me')}>Just you</button>
			<button role="radio" aria-checked={who === 'all'} class:on={who === 'all'} onclick={() => (who = 'all')}>Everyone</button>
		</div>
		{#if who === 'all'}
			<p class="note">Every tab is a reader. <a href={location.href} target="_blank" rel="noopener">Open another</a> and watch both.</p>
		{/if}

		<label class="check"><input type="checkbox" bind:checked={irreversible} /> Irreversible</label>

		<div class="rates">
			{#each SLIDERS as s (s.key)}
				<label class="rate">
					<span class="name">{s.label}</span>
					<span class="value">{rates[s.key]} <span class="unit">{s.unit}</span></span>
					<input type="range" min="0" max={s.max} step={s.step} bind:value={rates[s.key]} />
				</label>
			{/each}
			{#if who === 'all'}
				<label class="rate">
					<span class="name">Lasts at least</span>
					<span class="value">{lasting(fastest)} <span class="unit">however many come</span></span>
					<input
						type="range"
						min="0"
						max="1"
						step="0.001"
						value={fastestSlider}
						oninput={(e) => (fastest = Math.exp(LOG_MIN + +e.currentTarget.value * (LOG_MAX - LOG_MIN)))}
					/>
				</label>
			{/if}
		</div>

		{#if forecast}
			<p class="forecast">
				{#if forecast.share === 0}
					At these rates nobody wears it.
				{:else}
					A reader who reads it once wears each letter about {Math.max(0.1, Math.round(forecast.share * 1000) / 10)}%.
					Hard to read after about {fmt(forecast.hard)} {forecast.hard === 1 ? 'reader' : 'readers'}; sand after about {fmt(forecast.sand)}.
				{/if}
			</p>
		{/if}

		<label class="check"><input type="checkbox" bind:checked={heat} /> Show attention</label>

		{#if who === 'all'}
			<div class="bot">
				<button class="link" disabled={bot?.running} onclick={unleash}>{bot?.running ? 'Bots attacking…' : 'Send a bot army'}</button>
				{#if bot}
					<p class="note">Asked for {fmt(bot.asked)} frames of wear. The stone took {fmt(bot.took)}.</p>
				{/if}
			</div>
		{/if}

		<button class="link restore" onclick={restore}>Restore</button>
	</aside>
</main>

<style>
	main {
		display: grid;
		grid-template-columns: minmax(0, 1fr) 280px;
		gap: var(--space-16);
		max-width: var(--container);
		margin: 0 auto;
		padding: var(--space-16) var(--space-6);
		color: var(--ink);
		background: var(--paper);
	}
	@media (max-width: 820px) {
		main {
			grid-template-columns: minmax(0, 1fr);
			gap: var(--space-8);
		}
	}
	.page {
		position: relative;
		isolation: isolate;
	}
	.heat {
		position: absolute;
		left: 0;
		top: 0;
		z-index: -1;
		pointer-events: none;
	}
	.page :global(.text) {
		font-size: clamp(22px, 2.6vw, 32px);
		line-height: 1.45;
	}
	.page :global(.text h1) {
		font-size: 1.6em;
		font-weight: 400;
		margin: 0 0 0.6em;
		line-height: 1.1;
	}
	.page :global(.text p) {
		margin: 0;
	}
	.status {
		margin: var(--space-6) 0 0;
		font: var(--size-14) / 1.4 var(--font-sans);
		color: var(--ink-2);
		font-variant-numeric: tabular-nums;
	}
	aside {
		display: flex;
		flex-direction: column;
		gap: var(--space-6);
		font: var(--size-14) / 1.4 var(--font-sans);
		align-self: start;
		position: sticky;
		top: var(--space-8);
	}
	.who {
		display: flex;
		gap: var(--space-1);
		padding: 3px;
		background: color-mix(in srgb, var(--ink) 6%, transparent);
		border-radius: 8px;
	}
	.who button {
		flex: 1;
		border: none;
		background: none;
		padding: var(--space-2) var(--space-3);
		border-radius: 6px;
		font: inherit;
		color: var(--ink-2);
		cursor: pointer;
	}
	.who button.on {
		background: var(--paper);
		color: var(--ink);
		box-shadow: 0 0 0 1px color-mix(in srgb, var(--ink) 10%, transparent);
	}
	.note {
		margin: calc(-1 * var(--space-4)) 0 0;
		color: var(--ink-2);
	}
	.note a {
		color: var(--ink);
		text-underline-offset: 3px;
	}
	.check {
		display: flex;
		align-items: center;
		gap: var(--space-2);
		cursor: pointer;
	}
	.check input {
		margin: 0;
		accent-color: var(--ink);
	}
	.rates {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	.rate {
		display: grid;
		grid-template-columns: auto minmax(0, 1fr);
		column-gap: var(--space-3);
		row-gap: var(--space-1);
		align-items: baseline;
	}
	.name {
		color: var(--ink);
	}
	.value {
		justify-self: end;
		font-variant-numeric: tabular-nums;
		color: var(--ink);
		text-align: right;
	}
	.unit {
		color: var(--ink-2);
	}
	.rate input {
		grid-column: 1 / -1;
		width: 100%;
		margin: 0;
		accent-color: var(--ink);
	}
	.forecast {
		margin: 0;
		color: var(--ink);
	}
	.bot {
		display: flex;
		flex-direction: column;
		gap: var(--space-4);
	}
	.bot .note {
		margin: 0;
	}
	.link {
		align-self: start;
		background: none;
		border: none;
		padding: 0;
		font: inherit;
		color: var(--ink);
		text-decoration: underline;
		text-underline-offset: 3px;
		cursor: pointer;
	}
	.link:disabled {
		color: var(--ink-2);
		text-decoration: none;
		cursor: default;
	}
	.restore {
		color: var(--ink-2);
	}
</style>
