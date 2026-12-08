// Erosion. Text set in a weathered font wears, letter by letter, as people
// use the page: a pointer passing over it, a double-click, scrolling, time
// on screen, or simply each visit. Wear only accumulates (stone does not
// grow back) and lives wherever you put it: one reader's browser, or a
// store every visitor shares, so that a text can be worn away by its
// readers until nobody can read it.
//
// The page's text must be set in the weathered font (load sandstone.css).
// The text itself degrades: each letter is swapped, in the page, for the
// private-use character of its current frame, so what a reader selects,
// copies or saves is the worn text. Every frame keeps the letter's advance.
//
// Keeping that fast and still:
// - Each letter is its own text node. A paragraph in one node is reshaped
//   whole whenever any letter changes (~16 ms for a stanza); single letters
//   shape once and come from the browser's cache after that.
// - A worn dash or hyphen is a private-use letter, and so no longer a place
//   a line may break. The original text's break opportunities are measured
//   once and kept with zero-width spaces, so lines never rewrap.
// - A letter changes only once its frames' font chunk has loaded, so a
//   fallback font's widths never show.
// - Weathered glyphs are made of many grains, and each newly shown one has
//   to be rasterised. A governor watches the real frame rate and limits how
//   many letters change in one frame, touched letters first; the rest
//   follow a frame or two later, so frames are never dropped.

import type { Manifest } from './font';
import { localStore, type WearStore, type Wear } from './store';

export type { Wear, WearStore } from './store';

/** How much each kind of use wears the text, in frames. */
export interface Rates {
	/** Per em of pointer travel across a letter. */
	hover: number;
	/** Per double-click (or double-tap) on a letter, splashing its neighbours. */
	press: number;
	/** Per viewport height scrolled, on every letter in view. */
	scroll: number;
	/** Per second a letter is on screen. */
	time: number;
	/** Per visit, on every letter, once the stored wear has loaded. */
	visit: number;
	/** Share of hover and press wear that reaches each neighbouring letter. */
	spread: number;
}

export const DEFAULT_RATES: Rates = { hover: 1, press: 8, scroll: 0.6, time: 0, visit: 0, spread: 0.15 };

export type Cause = 'hover' | 'press' | 'scroll' | 'time' | 'visit' | 'set' | 'store';

export interface ErodeEvent {
	/** What wore the text this time. */
	cause: Cause;
	/** Letters that changed frame. */
	changed: number;
	/** 0 intact … 1 every letter at its last frame. */
	progress: number;
	/** Share of letters still more stone than sand. */
	legible: number;
}

export interface ErodeOptions {
	manifest: Manifest;
	rates?: Partial<Rates>;
	/** Where wear is kept: `localStore()` (default), `memoryStore()`, `httpStore(url)`, or your own. False keeps nothing. */
	store?: WearStore | false;
	/** Let the original words go for screen readers too (default false: they keep them). */
	forget?: boolean;
	/** Called whenever letters change frame. */
	onChange?: (e: ErodeEvent) => void;
}

export interface Eroded {
	/** Wear on every letter, in reading order, with the text it belongs to. */
	state(): Wear;
	/** 0 intact … 1 gone. */
	progress(): number;
	/** Share of letters still more stone than sand. */
	legible(): number;
	/** Number of letters (reading-order indices run 0 … letters − 1). */
	readonly letters: number;
	/** Wear the letter at a viewport point, as a step there would. */
	step(x: number, y: number, frames: number): void;
	/** Wear one letter (reading-order index) by `frames`. */
	add(index: number, frames: number, cause?: Cause): void;
	/** Wear every letter by about `frames`, each at its own pace. */
	age(frames: number, cause?: Cause): void;
	/** Show every letter `t` (0…1) of its way through its frames: a scrubber, both ways. */
	wearTo(t: number): void;
	/** Take in wear from elsewhere (other readers); keeps whichever is more worn. */
	merge(wear: number[]): void;
	/** Change rates while running. */
	setRates(r: Partial<Rates>): void;
	/** Subscribe to changes; returns an unsubscribe. */
	subscribe(fn: (e: ErodeEvent) => void): () => void;
	/** Restore every letter, and clear what the store holds for this text if it can. */
	reset(): void;
	destroy(): void;
}

interface Letter {
	node: Text;
	frames: number[];
	/** Frames of wear, fractional. */
	wear: number;
	/** Frame on screen. */
	shown: number;
	/** The original character: its frames load as one font chunk. */
	ch: string;
	em: number;
	/** Reading-order index. */
	g: number;
	run: Run;
}

interface Run {
	el: HTMLElement;
	letters: Letter[];
}

const caretAt = (x: number, y: number): { node: Node; offset: number } | null => {
	const d = document as Document & {
		caretPositionFromPoint?: (x: number, y: number) => { offsetNode: Node; offset: number } | null;
		caretRangeFromPoint?: (x: number, y: number) => Range | null;
	};
	if (d.caretPositionFromPoint) {
		const p = d.caretPositionFromPoint(x, y);
		return p ? { node: p.offsetNode, offset: p.offset } : null;
	}
	const r = d.caretRangeFromPoint?.(x, y);
	return r ? { node: r.startContainer, offset: r.startOffset } : null;
};

const SR_ONLY = 'position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border:0';

/** A short, stable name for a text, so stored wear is only applied to the text it was worn on. */
export function textId(text: string): string {
	let h = 2166136261;
	for (let i = 0; i < text.length; i++) h = Math.imul(h ^ text.charCodeAt(i), 16777619);
	return (h >>> 0).toString(36) + text.length.toString(36);
}

/** How soft a letter's stone is, 0…1, fixed by its place in the text. */
export function softness(i: number): number {
	let h = Math.imul((i + 1) * 2654435761, 0x9e3779b1) >>> 0;
	h = (h ^ (h >>> 13)) >>> 0;
	return (h % 1000) / 1000;
}

/**
 * The text as worn: each letter replaced by its frame's codepoint. Pure, so
 * a server can send already-worn text and the original never reaches the
 * reader at all, the only way to make erosion truly unrecoverable.
 */
export function wornText(text: string, wear: number[], manifest: Manifest): string {
	let g = 0;
	return Array.from(text, (ch) => {
		const fr = manifest.chars[ch];
		if (!fr) return ch;
		return String.fromCodePoint(fr[Math.min(fr.length - 1, Math.max(0, Math.floor(wear[g++] ?? 0)))]);
	}).join('');
}

/**
 * Where the original text may break a line other than at a space, as
 * code-point indices of the character before the break. Laid out as narrow
 * as it goes, text breaks at every opportunity it has, so the browser's own
 * line breaking answers.
 */
function breaks(chars: string[], like: Element): Set<number> {
	const out = new Set<number>();
	if (!chars.some((c) => /[^\p{L}\p{N}\s]/u.test(c))) return out;
	const probe = document.createElement('div');
	const cs = getComputedStyle(like);
	probe.style.cssText = 'position:absolute;visibility:hidden;left:-99999px;top:0;width:0;white-space:normal;overflow-wrap:normal;word-break:normal;hyphens:manual';
	probe.style.font = cs.font;
	const nodes = chars.map((c) => document.createTextNode(c));
	probe.append(...nodes);
	document.body.append(probe);
	const range = document.createRange();
	let top = -Infinity;
	for (let i = 0; i < nodes.length; i++) {
		range.selectNodeContents(nodes[i]);
		const r = range.getClientRects()[0];
		if (!r) continue;
		if (r.top > top + 1 && i > 0 && !/\s/.test(chars[i - 1]) && !/\s/.test(chars[i])) out.add(i - 1);
		top = Math.max(top, r.top);
	}
	probe.remove();
	return out;
}

export function erode(root: HTMLElement, opts: ErodeOptions): Eroded {
	const rates: Rates = { ...DEFAULT_RATES, ...opts.rates };
	const store = opts.store === false ? null : (opts.store ?? localStore());
	const runs: Run[] = [];
	const all: Letter[] = [];
	const byNode = new Map<Node, Letter>();
	const undo: (() => void)[] = [];
	const listeners = new Set<(e: ErodeEvent) => void>();
	if (opts.onChange) listeners.add(opts.onChange);

	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const nodes: Text[] = [];
	for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n as Text).data.trim()) nodes.push(n as Text);
	const texts: string[] = [];
	for (const node of nodes) {
		const text = node.data;
		texts.push(text);
		const chars = Array.from(text);
		const host = node.parentElement ?? root;
		const em = parseFloat(getComputedStyle(host).fontSize) || 16;
		const cut = breaks(chars, host);
		// The letters, each its own text node, in a span of their own; the
		// original words stay beside it for screen readers unless forgotten.
		const wrap = document.createElement('span');
		wrap.setAttribute('aria-hidden', 'true');
		const run: Run = { el: wrap, letters: [] };
		chars.forEach((ch, i) => {
			const t = document.createTextNode(ch);
			wrap.append(t);
			if (cut.has(i)) wrap.append(document.createTextNode('​'));
			const frames = opts.manifest.chars[ch];
			if (!frames) return;
			const l: Letter = { node: t, frames, wear: 0, shown: 0, ch, em, g: all.length, run };
			all.push(l);
			run.letters.push(l);
			byNode.set(t, l);
		});
		const sr = opts.forget ? null : document.createElement('span');
		if (sr) {
			sr.style.cssText = SR_ONLY;
			sr.textContent = text;
		}
		node.replaceWith(wrap, ...(sr ? [sr] : []));
		undo.push(() => {
			wrap.replaceWith(node);
			sr?.remove();
		});
		runs.push(run);
	}
	const letters = all.length;
	const id = textId(texts.join('\u0000'));
	// This session's wear not yet handed to the store.
	const pending = new Float32Array(letters);
	let visits = 0;

	const target = (l: Letter) => Math.min(l.frames.length - 1, Math.floor(l.wear));

	// ----- showing wear, within the frame budget -----

	const dirty = new Set<Letter>();
	const hot = new Set<Letter>();
	let raf = 0;
	let lastCause: Cause = 'set';
	let unsaved = false;
	// Letters that may change in one frame, tuned to what the device keeps up with.
	let budget = 160;
	let calm = 0;
	let lastFrame = 0;
	const recent: number[] = [];
	function flush(now: number) {
		raf = 0;
		if (unsaved) {
			unsaved = false;
			save();
		}
		// The display's frame period is the shortest recent interval; a frame
		// much longer than that was dropped, so change fewer letters.
		const dt = lastFrame ? now - lastFrame : 0;
		lastFrame = now;
		if (dt > 0 && dt < 100) {
			recent.push(dt);
			if (recent.length > 90) recent.shift();
			// Never aim slower than 120 fps, even on a 60 Hz display.
			const period = Math.min(...recent);
			if (dt > Math.max(period * 1.45, 8.4)) {
				budget = Math.max(12, budget * 0.5);
				calm = 0;
			} else if (++calm > 6) budget = Math.min(6000, budget * 1.04 + 2);
		}
		let left = Math.ceil(budget);
		let changed = 0;
		const show = (l: Letter) => {
			if (!ready.has(l.ch)) return;
			dirty.delete(l);
			hot.delete(l);
			const f = target(l);
			if (f === l.shown) return;
			l.shown = f;
			l.node.data = String.fromCodePoint(l.frames[f]);
			changed++;
			left--;
		};
		// Letters being touched always change; the rest as the budget allows.
		for (const l of hot) show(l);
		for (const l of dirty) {
			if (left <= 0) break;
			show(l);
		}
		if (changed) {
			const e: ErodeEvent = { cause: lastCause, changed, progress: api.progress(), legible: api.legible() };
			for (const fn of listeners) fn(e);
		}
		// Waiting only on fonts: their loading calls back.
		if ([...hot, ...dirty].some((l) => ready.has(l.ch))) kick();
		else lastFrame = 0;
	}
	function kick() {
		if (!raf) raf = requestAnimationFrame(flush);
	}
	function schedule(l: Letter, cause: Cause, now = false) {
		lastCause = cause;
		if (target(l) === l.shown) {
			dirty.delete(l);
			return;
		}
		(now ? hot : dirty).add(l);
		kick();
	}

	// ----- fonts: a letter changes only once its frames can be drawn -----

	const ready = new Set<string>();
	const family = getComputedStyle(root).fontFamily;
	const seen = new Set<string>();
	for (const l of all) {
		if (seen.has(l.ch)) continue;
		seen.add(l.ch);
		const ch = l.ch;
		const sample = l.frames.map((c) => String.fromCodePoint(c)).join('');
		const done = () => {
			ready.add(ch);
			if (dirty.size || hot.size) kick();
		};
		if (!document.fonts?.load) done();
		else document.fonts.load(`16px ${family}`, sample).then(done, done);
	}

	/** Add wear: the one way wear grows, so the store sees every bit of it. */
	function wear(l: Letter | undefined, frames: number, cause: Cause, now = false) {
		if (!l || frames <= 0) return;
		const room = l.frames.length - 1 - l.wear;
		if (room <= 0) return;
		const d = Math.min(room, frames);
		l.wear += d;
		pending[l.g] += d;
		unsaved = true;
		schedule(l, cause, now);
		kick();
	}

	function hit(x: number, y: number): Letter | null {
		const c = caretAt(x, y);
		if (!c) return null;
		// The caret is at a letter's edge: the letter is its node, or a neighbour.
		const range = document.createRange();
		const tries = [c.node, c.node.previousSibling, c.node.nextSibling];
		for (const n of tries) {
			const l = n && byNode.get(n);
			if (!l) continue;
			range.selectNodeContents(l.node);
			const r = range.getBoundingClientRect();
			if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return l;
		}
		return null;
	}

	const near = (l: Letter, d: number) => {
		const m = all[l.g + d];
		return m && m.run === l.run ? m : undefined;
	};
	function splash(l: Letter, frames: number, cause: Cause) {
		wear(l, frames, cause, true);
		wear(near(l, -1), frames * rates.spread, cause, true);
		wear(near(l, 1), frames * rates.spread, cause, true);
	}

	// ----- inputs -----

	let last: { x: number; y: number } | null = null;
	const move = (e: PointerEvent) => {
		const p = { x: e.clientX, y: e.clientY };
		if (last && rates.hover) {
			const dx = p.x - last.x;
			const dy = p.y - last.y;
			const dist = Math.hypot(dx, dy);
			// Sample the stride every few pixels so fast strokes wear evenly.
			const n = Math.min(24, Math.ceil(dist / 4));
			for (let k = 1; k <= n; k++) {
				const l = hit(last.x + (dx * k) / n, last.y + (dy * k) / n);
				if (l) splash(l, (dist / n / l.em) * rates.hover, 'hover');
			}
		}
		last = p;
	};
	const leave = () => (last = null);
	const press = (e: MouseEvent) => {
		if (!rates.press) return;
		const l = hit(e.clientX, e.clientY);
		if (!l) return;
		// A hard blow: the letter, and more softly two either side.
		splash(l, rates.press, 'press');
		wear(near(l, -2), rates.press * rates.spread * 0.5, 'press', true);
		wear(near(l, 2), rates.press * rates.spread * 0.5, 'press', true);
	};
	root.addEventListener('pointermove', move, { passive: true });
	root.addEventListener('pointerleave', leave);
	root.addEventListener('dblclick', press);

	// What is on screen, run by run, for scrolling and time.
	const inView = new Set<Run>();
	const io = new IntersectionObserver((entries) => {
		for (const en of entries) {
			const run = runs.find((r) => r.el === en.target);
			if (run) en.isIntersecting ? inView.add(run) : inView.delete(run);
		}
	});
	for (const run of runs) io.observe(run.el);
	function ageVisible(frames: number, cause: Cause) {
		for (const run of inView) for (const l of run.letters) wear(l, frames * (0.7 + 0.6 * softness(l.g)), cause);
	}
	let scrollY = window.scrollY;
	const scroll = () => {
		const dy = Math.abs(window.scrollY - scrollY);
		scrollY = window.scrollY;
		if (rates.scroll && dy) ageVisible((dy / window.innerHeight) * rates.scroll, 'scroll');
	};
	window.addEventListener('scroll', scroll, { passive: true });
	let tickAt = performance.now();
	const clock = window.setInterval(() => {
		const now = performance.now();
		const dt = (now - tickAt) / 1000;
		tickAt = now;
		if (rates.time && !document.hidden) ageVisible(dt * rates.time, 'time');
	}, 250);

	// ----- the store -----

	let saveTimer: ReturnType<typeof setTimeout> | undefined;
	let loaded = !store;
	function save(now = false) {
		if (!store || !loaded) return;
		clearTimeout(saveTimer);
		const go = () => {
			const delta = Array.from(pending, (d) => Math.round(d * 1000) / 1000);
			const v = visits;
			pending.fill(0);
			visits = 0;
			Promise.resolve(store.save({ text: id, delta, visits: v, state: api.state() })).catch(() => {
				// Not saved: keep it for the next try.
				for (let i = 0; i < delta.length; i++) pending[i] += delta[i];
				visits += v;
			});
		};
		if (now) go();
		else saveTimer = setTimeout(go, 800);
	}
	const hide = () => save(true);
	window.addEventListener('pagehide', hide);
	let unsub: (() => void) | undefined;
	let alive = true;

	const api: Eroded = {
		letters,
		state: () => ({ text: id, wear: all.map((l) => Math.round(l.wear * 100) / 100) }),
		progress() {
			let s = 0;
			for (const l of all) s += Math.min(1, l.wear / Math.max(1, l.frames.length - 1));
			return letters ? s / letters : 0;
		},
		legible() {
			let s = 0;
			for (const l of all) if (l.wear / Math.max(1, l.frames.length - 1) < 0.5) s++;
			return letters ? s / letters : 1;
		},
		step(x, y, frames) {
			const l = hit(x, y);
			if (l) splash(l, frames, 'hover');
		},
		add(g, frames, cause = 'set') {
			wear(all[g], frames, cause);
		},
		age(frames, cause = 'time') {
			for (const l of all) wear(l, frames * (0.7 + 0.6 * softness(l.g)), cause);
		},
		wearTo(t) {
			const STAGGER = 0.3;
			for (const l of all) {
				// Soft stone starts early, hard stone late; all are gone by 1.
				const lead = (1 - softness(l.g)) * STAGGER;
				const u = Math.min(1, Math.max(0, (t - lead) / (1 - STAGGER)));
				const w = u * (l.frames.length - 1);
				if (w > l.wear) pending[l.g] += w - l.wear;
				l.wear = w;
				schedule(l, 'set');
			}
			save();
		},
		merge(ws) {
			for (const l of all) {
				const w = ws[l.g];
				if (w !== undefined && w > l.wear) {
					l.wear = Math.min(w, l.frames.length - 1);
					schedule(l, 'store');
				}
			}
		},
		setRates(r) {
			Object.assign(rates, r);
		},
		subscribe(fn) {
			listeners.add(fn);
			return () => listeners.delete(fn);
		},
		reset() {
			for (const l of all) {
				l.wear = 0;
				schedule(l, 'set');
			}
			pending.fill(0);
			if (store?.clear) void store.clear(id);
		},
		destroy() {
			alive = false;
			save(true);
			root.removeEventListener('pointermove', move);
			root.removeEventListener('pointerleave', leave);
			root.removeEventListener('dblclick', press);
			window.removeEventListener('scroll', scroll);
			window.removeEventListener('pagehide', hide);
			clearInterval(clock);
			io.disconnect();
			unsub?.();
			cancelAnimationFrame(raf);
			clearTimeout(saveTimer);
			for (const u of undo) u();
		}
	};

	if (store) {
		Promise.resolve(store.load(id))
			.then((w) => {
				if (alive && w && w.text === id) api.merge(w.wear);
			})
			.catch(() => undefined)
			.finally(() => {
				if (!alive) return;
				loaded = true;
				visits = 1;
				if (rates.visit) api.age(rates.visit, 'visit');
				save();
				unsub = store.subscribe?.(id, (w) => api.merge(w.wear));
			});
	}
	return api;
}
