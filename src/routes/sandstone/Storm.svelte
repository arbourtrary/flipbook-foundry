<script lang="ts">
	import { onMount } from 'svelte';
	import { beforeNavigate } from '$app/navigation';
	import { Button } from '$lib/ds';
	import { getPress } from './press';
	import { prepare, raise, type Storm } from './storm';

	interface Props {
		/** The Sandstone font whose grains blow about, and their codepoints. */
		family: string;
		grains: number[] | undefined;
	}
	let { family, grains }: Props = $props();

	// Blows every word on screen away as sand. It settles in dunes that the
	// pointer can plough; press again and each grain flies home.
	let storm: Storm | null = $state.raw(null);
	let going = $state(false);
	let able = $state(true);

	/** The press shows first; then the slow part, while the finger is still down. */
	function down() {
		if (storm || !grains) return;
		const font = { family, grains };
		requestAnimationFrame(() => setTimeout(() => !storm && prepare(document.querySelector('main')!, font)));
	}
	async function press() {
		if (storm) {
			going = true;
			storm.calm();
			return;
		}
		if (!grains) return;
		await Promise.all([document.fonts.ready, document.fonts.load(`20px '${family}'`, String.fromCodePoint(...grains))]);
		if (storm) return;
		storm = raise(document.querySelector('main')!, { family, grains }, () => {
			storm = null;
			going = false;
		});
		able = !!storm;
	}
	beforeNavigate(() => storm?.end());
	onMount(() => {
		// Get the graphics chip ready while nothing else is happening, so the storm starts at once.
		const soon = setTimeout(() => (able = !!getPress()), 1500);
		return () => {
			clearTimeout(soon);
			storm?.end();
		};
	});
</script>

{#if able}
	<!-- The button inside does the work; this only gets it ready. -->
	<div class="dock" role="presentation" onpointerdown={down}>
		<Button variant="secondary" disabled={going || !grains} onclick={press}>{storm ? 'Put it back' : 'Sandstorm!'}</Button>
	</div>
{/if}

<style>
	.dock {
		position: fixed;
		right: max(var(--space-4), env(safe-area-inset-right));
		bottom: max(var(--space-4), env(safe-area-inset-bottom));
		z-index: 1001;
	}
	/* The words are grains now. Words on a button stay, to be pressed. */
	:global(html.storm main *) {
		-webkit-text-fill-color: transparent !important;
		text-decoration-color: transparent !important;
	}
	:global(html.storm main :is(.b-primary, .b-secondary, .primary, input, select, textarea)) {
		-webkit-text-fill-color: currentcolor !important;
	}
</style>
