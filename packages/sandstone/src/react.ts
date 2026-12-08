// React bindings: a hook, and a component for the common case.
//
//   const { ref, progress, legible, eroded } = useErode({ manifest, rates: { press: 12 } });
//   return <p ref={ref}>Round the decay of that colossal wreck…</p>;
//
//   <Erode as="h1" manifest={manifest} store={httpStore('/api/wear')}>Ozymandias</Erode>

import { createElement, useEffect, useRef, useState, type ReactNode, type RefCallback } from 'react';
import { erode, type ErodeOptions, type Eroded, type Rates } from './runtime';

export interface ErodeState {
	/** Put on the element whose text should wear. */
	ref: RefCallback<HTMLElement>;
	/** 0 intact … 1 gone. */
	progress: number;
	/** Share of letters still more stone than sand. */
	legible: number;
	/** The running erosion, for `age`, `wearTo`, `state`, `reset`…; null until mounted. */
	eroded: Eroded | null;
}

/**
 * Erode an element's text. The element's children should be plain text set
 * in the weathered font; when they change, erosion restarts on the new text
 * (stored wear is kept per text). Rates may change freely between renders.
 */
export function useErode(opts: ErodeOptions & { text?: string }): ErodeState {
	const [el, setEl] = useState<HTMLElement | null>(null);
	const [eroded, setEroded] = useState<Eroded | null>(null);
	const [stats, setStats] = useState({ progress: 0, legible: 1 });
	const latest = useRef(opts);
	latest.current = opts;
	const { manifest, store, forget, text } = opts;

	useEffect(() => {
		if (!el) return;
		const o = latest.current;
		const e = erode(el, {
			...o,
			onChange: (ev) => {
				setStats({ progress: ev.progress, legible: ev.legible });
				latest.current.onChange?.(ev);
			}
		});
		setEroded(e);
		setStats({ progress: e.progress(), legible: e.legible() });
		return () => {
			e.destroy();
			setEroded(null);
		};
	}, [el, manifest, store, forget, text]);

	const rates = JSON.stringify(opts.rates ?? {});
	useEffect(() => {
		eroded?.setRates(JSON.parse(rates) as Partial<Rates>);
	}, [eroded, rates]);

	return { ref: setEl, progress: stats.progress, legible: stats.legible, eroded };
}

export interface ErodeProps extends ErodeOptions {
	/** Element to render, default 'p'. */
	as?: string;
	/** Plain text only: erosion works on text nodes. */
	children: string;
	className?: string;
	style?: Record<string, string | number>;
	/** Receives the running erosion once mounted. */
	onReady?: (e: Eroded) => void;
}

export function Erode({ as = 'p', children, className, style, onReady, ...opts }: ErodeProps): ReactNode {
	const { ref, eroded } = useErode({ ...opts, text: children });
	useEffect(() => {
		if (eroded) onReady?.(eroded);
	}, [eroded, onReady]);
	// Keyed by the text: React must not patch nodes erosion has wrapped.
	return createElement(as, { key: children, ref, className, style }, children);
}
