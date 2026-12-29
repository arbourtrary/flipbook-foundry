<script lang="ts">
	import { untrack } from 'svelte';
	import { erode, type Manifest } from '$sandstone-kit/sandstone.js';

	// One text, worn the way sandstone.js would on a page, but keeping
	// nothing: by an age set from outside, by touch, or with other readers.
	interface Props {
		manifest: Manifest;
		text: string;
		/** 0 whole … 1 sand, and back. Leave out for touch. */
		age?: number;
		/** Everyone's wear, for a text that is shared. */
		send?: (url: string, touches: [number, number][]) => Promise<number[]>;
	}
	let { manifest, text, age, send }: Props = $props();
	let handle: ReturnType<typeof erode> | undefined = $state.raw();

	const wear = (el: HTMLElement) => {
		const h = untrack(() => erode(el, manifest, { storage: null, now: () => 0, ...(send ? { send } : {}) }));
		handle = h;
		return h.stop;
	};
	$effect(() => {
		if (age !== undefined) handle?.wearTo(age);
	});
</script>

<p data-wear={age === undefined ? 'touch' : 'time'} data-shared={send ? 'here' : undefined} data-live={send ? '' : undefined} {@attach wear}>{text}</p>

<style>
	p {
		overflow-wrap: break-word;
		font-size: clamp(28px, 3.6vw, 40px);
		line-height: 1.3;
	}
	p[data-wear='touch'] {
		cursor: crosshair;
		user-select: none;
		-webkit-user-select: none;
	}
</style>
