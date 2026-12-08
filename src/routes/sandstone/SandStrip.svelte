<script lang="ts">
	// Every frame of one letter, stone to drift, set as plain text in a row.
	// Select it and copy it: it is just characters in the weathered font.
	interface Props {
		ch: string;
		/** The letter's codepoint per frame, from the manifest. */
		frames: number[];
		family: string;
		size?: number;
	}
	let { ch, frames, family, size = 56 }: Props = $props();
	const text = $derived(frames.map((c) => String.fromCodePoint(c)).join(''));
	const hex = (n: number) => n.toString(16).toUpperCase();
	// One line: shrink to fit the width, down to a floor, then scroll
	// sideways rather than wrap.
	const MIN = 28;
	let el: HTMLParagraphElement | undefined = $state();
	let fit: number | null = $state(null);
	function measure() {
		if (!el) return;
		const natural = (el.scrollWidth / (fit ?? size)) * size;
		fit = Math.max(MIN, Math.min(size, (size * el.clientWidth) / natural));
	}
	$effect(() => {
		if (!el) return;
		void text;
		void family;
		fit = null;
		requestAnimationFrame(measure);
		const ro = new ResizeObserver(measure);
		ro.observe(el);
		return () => ro.disconnect();
	});
</script>

<p class="strip" bind:this={el} style:font-family="'{family}'" style:font-size="{fit ?? size}px">{text}</p>
<p class="codes">
	{ch} · U+{hex(frames[0])}, then U+{hex(frames[1] ?? frames[0])}–U+{hex(frames[frames.length - 1])} · {frames.length} glyphs
</p>

<style>
	.strip {
		margin: 0;
		line-height: 1.25;
		white-space: nowrap;
		overflow-x: auto;
		scrollbar-width: none;
	}
	.codes {
		margin: var(--space-2) 0 0;
		font: var(--size-12) var(--font-mono);
		color: var(--ink-2);
	}
</style>
