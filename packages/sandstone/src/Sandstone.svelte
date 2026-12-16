<!--
	Text that wears away as people read it.

		<Sandstone font="/sandstone/garamond">
			<p>Round the decay of that colossal wreck…</p>
		</Sandstone>

	`font` is a folder made by the sandstone baker (manifest.json,
	sandstone.css, fonts/). Wear is kept in this reader's browser unless
	`shared` names a stone everyone wears together.
-->
<script lang="ts" module>
	import type { Manifest } from './font';
	import { httpStone, type StoneStore } from './stone';

	// One connection per stone, however many components show it.
	const stones = new Map<string, StoneStore>();
	function stoneAt(url: string, snapshot?: string): StoneStore {
		let s = stones.get(url);
		if (!s) {
			// The owner seeds a new stone by visiting once with ?sandstone-seed=<key>.
			const seedKey = new URLSearchParams(location.search).get('sandstone-seed') ?? undefined;
			stones.set(url, (s = httpStone(url, { seedKey, snapshot })));
		}
		return s;
	}

	const manifests = new Map<string, Promise<Manifest>>();

	/** The font's manifest, and its stylesheet in the page: once per font. */
	function loadFont(font: string): Promise<Manifest> {
		const base = font.replace(/\/$/, '');
		let p = manifests.get(base);
		if (!p) {
			if (!document.querySelector(`link[data-sandstone="${CSS.escape(base)}"]`)) {
				const link = document.createElement('link');
				link.rel = 'stylesheet';
				link.href = `${base}/sandstone.css`;
				link.dataset.sandstone = base;
				document.head.append(link);
			}
			p = fetch(`${base}/manifest.json`).then((r) => {
				if (!r.ok) throw new Error(`No sandstone font at ${base}: ${r.status}`);
				return r.json() as Promise<Manifest>;
			});
			manifests.set(base, p);
		}
		return p;
	}
</script>

<script lang="ts">
	import { untrack, type Snippet } from 'svelte';
	import { erode, textId, type Eroded, type ErodeEvent, type Rates } from './runtime';
	import { localTextStore } from './ruin';


	interface Props {
		/** Where the baked font lives, e.g. "/sandstone/garamond". */
		font: string;
		/** A stone every reader wears together: its address (see worker/), or a store. Leave out to keep wear in each reader's browser. */
		shared?: string | StoneStore;
		/** The stone's public copy of the text (worker/: an R2 file), shown first and kept if the stone is unreachable. */
		snapshot?: string;
		/** Finished lines fuse into drifts, and the words are gone for good. */
		irreversible?: boolean;
		/** How much each kind of use wears the text. A shared stone's own rates win. */
		rates?: Partial<Rates>;
		/** The running erosion, once ready. */
		eroded?: Eroded | null;
		onchange?: (e: ErodeEvent) => void;
		children?: Snippet;
		[attr: string]: unknown;
	}

	let { font, shared, snapshot, irreversible = false, rates, eroded = $bindable(null), onchange, children, ...rest }: Props = $props();

	let el: HTMLElement;
	let family = $state<string>();
	// Hidden until the kept or shared text is in, so the original never flashes.
	let ready = $state(false);

	$effect(() => {
		const f = font;
		const stone = typeof shared === 'string' ? stoneAt(shared, snapshot) : shared;
		const irr = irreversible;
		let e: Eroded | null = null;
		let dead = false;
		ready = false;
		loadFont(f)
			.then(async (manifest) => {
				if (dead) return;
				family = manifest.family;
				// The base letters first, so nothing shows in a fallback face.
				await document.fonts?.load(`16px '${manifest.family}'`).catch(() => undefined);
				if (dead) return;
				const r = untrack(() => (rates ? { ...rates } : undefined));
				e = erode(el, {
					manifest,
					rates: r,
					irreversible: irr,
					stone,
					// Irreversible for one reader: the worn text itself is what is kept.
					keep: !stone && irr ? localTextStore(textId(el.textContent ?? '')) : undefined,
					onChange: (ev) => onchange?.(ev),
					onLoad: () => (ready = true)
				});
				eroded = e;
			})
			.catch((err) => {
				console.error(err);
				ready = true;
			});
		return () => {
			dead = true;
			e?.destroy();
			eroded = null;
		};
	});

	$effect(() => {
		const r = rates ? { ...rates } : null;
		if (r) untrack(() => eroded)?.setRates(r);
	});
</script>

<div
	bind:this={el}
	style:font-family={family ? `'${family}'` : undefined}
	style:opacity={ready ? 1 : 0}
	style:transition="opacity 300ms ease-out"
	{...rest}
>
	{@render children?.()}
</div>
