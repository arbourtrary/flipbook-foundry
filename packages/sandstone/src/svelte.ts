// A Svelte action:  <p use:erosion={{ manifest }}>…</p>
// Pass `onChange` to follow progress; `rates` may change while it runs.

import { erode, type ErodeOptions, type Eroded } from './runtime';

export function erosion(node: HTMLElement, opts: ErodeOptions & { onReady?: (e: Eroded) => void }) {
	let e = erode(node, opts);
	opts.onReady?.(e);
	let manifest = opts.manifest;
	return {
		update(next: ErodeOptions & { onReady?: (e: Eroded) => void }) {
			if (next.manifest !== manifest) {
				e.destroy();
				e = erode(node, next);
				manifest = next.manifest;
				next.onReady?.(e);
			} else if (next.rates) e.setRates(next.rates);
		},
		destroy: () => e.destroy()
	};
}
