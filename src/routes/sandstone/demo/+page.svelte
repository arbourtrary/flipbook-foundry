<script lang="ts">
	import { onMount } from 'svelte';
	import { base } from '$app/paths';
	import { replaceState } from '$app/navigation';
	import { Code, Container, Link, Row, Rule, Stack, Text } from '$lib/ds';
	import { REPO } from '$lib/site';
	import { letter, type Manifest } from '$sandstone-kit/sandstone.js';
	import server, { Wear } from '$sandstone-kit/server/worker.js';
	import Mark from '../Mark.svelte';
	import Foot from '../Foot.svelte';
	import Storm from '../Storm.svelte';
	import Worn from './Worn.svelte';

	const description = 'Four ways text can wear away: by time or by touch, for one reader or for everyone, each with the line of HTML that does it.';
	const FONT = `${base}/sandstone/garamond`;
	const YEAR = 365;

	const TEXTS = {
		demo: {
			dated: 'Whoever opens this page today sees the same words, equally worn.',
			first: 'How long ago did you first read this?',
			mine: 'Touch this and it crumbles, for you alone.',
			live: 'Touch this and everyone watches it crumble.'
		},
		// Dev only (break-ui): what real texts do that the demo's do not.
		worst: {
			dated: 'Aleksandra Wiśniewska-Kowalczyk (bartholomew.fitzgerald@northwind-industries-holdings.example.com) wrote: “Read https://example.com/workspaces/acme/projects/q3-launch/docs/9f8e7d6c5b4a?tab=comments&filter=unresolved — twice; it’s 1,284 pages…” ' + 'I met a traveller from an antique land, who said: Two vast and trunkless legs of stone stand in the desert. '.repeat(12),
			first: 'J.',
			mine: '👩🏽‍💻 Priya, 王秀英, نور الهدى, Đặng Thị Ngọc Hân and Zoë wrote <b>this</b> &amp; “that”.',
			live: 'Benachrichtigungseinstellungen: Seán O’Brien-Ó Súilleabháin'
		}
	};
	type Data = keyof typeof TEXTS;
	let data = $state<Data>('demo');
	const text = $derived(TEXTS[data]);

	let manifest = $state.raw<Manifest | null>(null);
	let failed = $state(false);

	// ----- time, which goes both ways here -----

	/** Days since the page went up, and since you first read it. */
	let posted = $state(120);
	let read = $state(60);
	let start = $state(new Date());
	const day = (n: number) => new Date(start.getTime() + n * 86_400_000).toLocaleDateString('en-GB', { day: 'numeric', month: 'long', year: 'numeric' });
	const ago = (n: number) => (n < 1 ? 'today' : n === 1 ? 'yesterday' : `${n} days ago`);
	const from = $derived(start.toISOString().slice(0, 10));

	// ----- touch: putting it back is starting again -----

	let mine = $state(0);
	let live = $state(0);
	/** The real server, running in this page and remembering only while it is open. */
	function serve(m: Manifest, s: string) {
		const kept = new Map<string, unknown>();
		const env = {
			TEXTS: { live: { letters: Array.from(s).filter((c) => letter(c, m)).length, days: 0 } },
			WEAR: {
				idFromName: (name: string) => name,
				get: () => wear
			}
		};
		const storage = { get: async (k: string) => structuredClone(kept.get(k)), put: async (k: string, v: unknown) => void kept.set(k, structuredClone(v)) };
		const wear = new Wear({ storage }, env);
		return async (_: string, touches: [number, number][]) => {
			const url = 'https://sandstone.example.workers.dev/live';
			const r = await server.fetch(new Request(url, touches.length ? { method: 'POST', body: JSON.stringify(touches) } : undefined), env);
			return r.json();
		};
	}

	onMount(() => {
		start = new Date();
		if (import.meta.env.DEV && new URLSearchParams(location.search).get('data') === 'worst') data = 'worst';
		fetch(`${FONT}/manifest.json`)
			.then((r) => r.json())
			.then((m: Manifest) => (manifest = m))
			.catch(() => (failed = true));
	});
</script>

<svelte:head>
	<title>Ways text can wear away · Sandstone</title>
	<meta name="description" content={description} />
	<meta property="og:title" content="Ways text can wear away" />
	<meta property="og:description" content={description} />
	<meta property="og:type" content="website" />
	<link rel="stylesheet" href="{FONT}/sandstone.css" />
</svelte:head>

<main>
	<Container>
		<Stack gap="24">
			<Mark />

			<section class="lede">
				<Stack gap="6">
					<Text variant="title" as="p">Four ways text can wear.</Text>
					<Text variant="subheading" as="p" color="ink-2">
						Time wears it, or touch does. One reader sees it, or everyone. Each takes one line of HTML. On your own site
						nothing grows back; here you can always put it back.
					</Text>
					<Row gap="6" align="center" wrap>
						<Link href="/sandstone">Weather your own font</Link>
						<Link href="{REPO}/tree/main/packages/sandstone">Guide</Link>
					</Row>
					{#if failed}<Text variant="body" color="accent">The font could not be loaded. Reload the page to try again.</Text>{/if}
				</Stack>
			</section>

			<Rule />

			<section>
				<Stack gap="8">
					<div class="two">
						<Stack gap="4">
							<Text variant="heading" as="h2">By time, for everyone.</Text>
							<Text variant="body">
								You choose the day it starts. From then on it wears a little each day, and is sand after a year, or after as
								many days as you set. Every reader sees the same ruin. Drag to see it on any day.
							</Text>
						</Stack>
						<Code label="HTML" code={`<p data-wear="time"\n   data-from="${from}">`} />
					</div>
					<div class="show">{#if manifest}{#key text}<Worn {manifest} text={text.dated} age={posted / YEAR} />{/key}{/if}</div>
					<label class="clock">
						<span>{day(posted)}</span>
						<input type="range" min="0" max={YEAR} bind:value={posted} aria-label="Day" aria-valuetext={day(posted)} />
					</label>
				</Stack>
			</section>

			<Rule />

			<section>
				<Stack gap="8">
					<div class="two">
						<Stack gap="4">
							<Text variant="heading" as="h2">By time, for each reader.</Text>
							<Text variant="body">
								Leave out the date, and the clock starts when someone first reads it. A newcomer gets the whole text. Someone
								coming back finds less of it.
							</Text>
						</Stack>
						<Code label="HTML" code={`<p data-wear="time">`} />
					</div>
					<div class="two show">
						<div>
							<Text variant="mono" color="ink-2">You, who first read it {ago(read)}</Text>
							{#if manifest}{#key text}<Worn {manifest} text={text.first} age={read / YEAR} />{/key}{/if}
						</div>
						<div>
							<Text variant="mono" color="ink-2">Someone new</Text>
							{#if manifest}{#key text}<Worn {manifest} text={text.first} age={0} />{/key}{/if}
						</div>
					</div>
					<label class="clock">
						<span>{day(read)}</span>
						<input type="range" min="0" max={YEAR} bind:value={read} aria-label="Day" aria-valuetext={day(read)} />
					</label>
				</Stack>
			</section>

			<Rule />

			<section>
				<Stack gap="8">
					<div class="two">
						<Stack gap="4">
							<Text variant="heading" as="h2">By touch, for one reader.</Text>
							<Text variant="body">
								Letters wear where the pointer goes, and faster where it clicks. Each reader wears their own copy, and it's
								kept in their browser for the next time they come.
							</Text>
						</Stack>
						<Code label="HTML" code={`<p data-wear="touch">`} />
					</div>
					<div class="show">{#if manifest}{#key [text, mine]}<Worn {manifest} text={text.mine} />{/key}{/if}</div>
					<div><button onclick={() => mine++}>Put it back</button></div>
				</Stack>
			</section>

			<Rule />

			<section>
				<Stack gap="8">
					<div class="two">
						<Stack gap="4">
							<Text variant="heading" as="h2">By touch, for everyone.</Text>
							<Text variant="body">
								All your readers wear one text between them. Rub either copy and the other crumbles too. This one needs a
								small server, which comes with the font. Leave out <code>data-live</code> and others see the wear when they next
								open the page.
							</Text>
						</Stack>
						<Code label="HTML" code={`<p data-wear="touch"\n   data-shared="https://…/my-text"\n   data-live>`} />
					</div>
					{#key [text, live]}
						{@const send = manifest && serve(manifest, text.live)}
						<div class="two show">
							<div>
								<Text variant="mono" color="ink-2">You</Text>
								{#if manifest && send}<Worn {manifest} text={text.live} {send} />{/if}
							</div>
							<div>
								<Text variant="mono" color="ink-2">Another reader</Text>
								{#if manifest && send}<Worn {manifest} text={text.live} {send} />{/if}
							</div>
						</div>
					{/key}
					<div><button onclick={() => live++}>Put it back</button></div>
				</Stack>
			</section>

			<Rule />

			<Foot />
		</Stack>
	</Container>
</main>
<Storm family="Garamond Sandstone" grains={manifest?.grains} />

{#if import.meta.env.DEV}
	<div class="devdata">
		{#each ['demo', 'worst'] as const as d (d)}
			<button
				class:on={data === d}
				onclick={() => {
					replaceState(d === 'demo' ? '?' : `?data=${d}`, {});
					data = d;
				}}>{{ demo: 'Demo data', worst: 'Worst case' }[d]}</button
			>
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
		max-width: 56rem;
	}
	.two {
		display: grid;
		grid-template-columns: repeat(2, minmax(0, 1fr));
		gap: var(--space-8) var(--space-12);
		align-items: start;
	}
	/* Room for the text while its font arrives. */
	.show {
		min-height: 52px;
	}
	.clock {
		display: grid;
		grid-template-columns: 12em minmax(0, 1fr);
		align-items: center;
		gap: var(--space-4);
		font-variant-numeric: tabular-nums;
	}
	.clock input {
		width: 100%;
		height: 40px;
		accent-color: var(--ink);
	}
	section button {
		padding: var(--space-2) 0;
		font: var(--weight-medium) var(--size-16) / 1 var(--font-sans);
		text-decoration: underline;
		text-underline-offset: 3px;
		text-decoration-thickness: 1px;
		touch-action: manipulation;
	}
	section button:active {
		color: var(--ink-2);
	}
	@media (hover: hover) and (pointer: fine) {
		section button:hover {
			color: var(--accent);
		}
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
		.two {
			grid-template-columns: minmax(0, 1fr);
		}
		.clock {
			grid-template-columns: minmax(0, 1fr);
			gap: 0;
		}
	}
</style>
