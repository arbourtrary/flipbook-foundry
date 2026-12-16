// What readers do to a text, and what it does to the stone. No DOM: the
// same code runs in the page (to show a reader's own wear at once) and on a
// server (where shared wear is decided).
//
// A shared text is worn by attention, never by a reader's say-so. Readers
// report what they did: how far their pointer travelled over each letter,
// where they double-clicked, how far they scrolled, how long each letter was
// on screen. The server checks that against what a person could do in the
// time they have been there, turns it into wear at its own rates, and lets
// the whole text wear no faster than a storm would.

import type { Rates } from './runtime';

/** Indices into a letter's attention. */
export const HOVER = 0;
export const PRESS = 1;
export const SCROLL = 2;
export const SEEN = 3;

/** What one reader did, since they last said. */
export interface Attention {
	/** A new visit (once per reader). */
	visit: boolean;
	/**
	 * Per letter, by reading-order index: [em of pointer travel over it,
	 * double-clicks on it, viewport heights scrolled while it was on screen,
	 * seconds it was on screen].
	 */
	letters: Record<number, number[]>;
}

export const emptyAttention = (): Attention => ({ visit: false, letters: {} });

export function note(a: Attention, i: number, kind: number, amount: number) {
	if (!(amount > 0)) return;
	(a.letters[i] ??= [0, 0, 0, 0])[kind] += amount;
}

export function isEmpty(a: Attention): boolean {
	if (a.visit) return false;
	for (const _ in a.letters) return false;
	return true;
}

/** How soft a letter's stone is, 0…1, fixed by its place in the text. */
export function softness(i: number): number {
	let h = Math.imul((i + 1) * 2654435761, 0x9e3779b1) >>> 0;
	h = (h ^ (h >>> 13)) >>> 0;
	return (h % 1000) / 1000;
}

/** Soft stone wears faster, hard stone slower: 0.7 … 1.3. */
export const pace = (i: number) => 0.7 + 0.6 * softness(i);

/**
 * Frames of wear per letter that attention makes, at these rates. Pointer
 * wear splashes onto neighbours on the same line of text (`run` gives each
 * letter's paragraph); visits wear every one of the `n` letters.
 */
export function wearOf(a: Attention, rates: Rates, n: number, run?: (i: number) => number): Map<number, number> {
	const out = new Map<number, number>();
	const add = (i: number, f: number) => {
		if (i < 0 || i >= n || !(f > 0)) return;
		out.set(i, (out.get(i) ?? 0) + f);
	};
	const near = (i: number, d: number, f: number) => {
		if (!run || run(i + d) === run(i)) add(i + d, f);
	};
	for (const k in a.letters) {
		const i = +k;
		const [h = 0, p = 0, s = 0, t = 0] = a.letters[k];
		const touch = h * rates.hover + p * rates.press;
		if (touch) {
			add(i, touch);
			near(i, -1, touch * rates.spread);
			near(i, 1, touch * rates.spread);
		}
		if (p) {
			near(i, -2, p * rates.press * rates.spread * 0.5);
			near(i, 2, p * rates.press * rates.spread * 0.5);
		}
		add(i, (s * rates.scroll + t * rates.time) * pace(i));
	}
	if (a.visit && rates.visit) for (let i = 0; i < n; i++) add(i, rates.visit * pace(i));
	return out;
}

// ----- what a person can do -----

/** The most a person does in a second. Fast hands, generously. */
export const HUMAN = {
	/** Em of pointer travel over letters: a fast sweep across a wide column. */
	hover: 80,
	/** Double-clicks. */
	press: 4,
	/** Viewport heights scrolled. */
	scroll: 6
};

/** One reader, as the server sees them. */
export interface Reader {
	/** When they arrived, by the server's clock (ms). */
	since: number;
	/** When they last reported. */
	last: number;
	hover: number;
	press: number;
	scroll: number;
	visited: boolean;
}

export const newReader = (now: number): Reader => ({ since: now, last: now, hover: 0, press: 0, scroll: 0, visited: false });

/**
 * Attention trimmed to what a person could have done since they arrived:
 * totals never outrun HUMAN times the seconds they have been here, and no
 * letter is on screen longer than the time since they last reported. What
 * is over is scaled down, never refused: a fast reader is still a reader.
 */
export function plausible(a: Attention, r: Reader, now: number): Attention {
	const age = Math.max(0, (now - r.since) / 1000) + 2;
	const since = Math.max(0, (now - r.last) / 1000) + 2;
	let h = 0;
	let p = 0;
	let s = 0;
	for (const k in a.letters) {
		const v = a.letters[k];
		h += Math.max(0, v[HOVER] || 0);
		p += Math.max(0, v[PRESS] || 0);
		s = Math.max(s, v[SCROLL] || 0);
	}
	const fit = (have: number, total: number, per: number) => (have > 0 ? Math.min(1, Math.max(0, per * age - total) / have) : 1);
	const kh = fit(h, r.hover, HUMAN.hover);
	const kp = fit(p, r.press, HUMAN.press);
	const ks = fit(s, r.scroll, HUMAN.scroll);
	r.hover += h * kh;
	r.press += p * kp;
	r.scroll += s * ks;
	r.last = now;
	const out: Attention = { visit: a.visit && !r.visited, letters: {} };
	if (a.visit) r.visited = true;
	for (const k in a.letters) {
		const v = a.letters[k];
		const w = [
			Math.max(0, v[HOVER] || 0) * kh,
			Math.max(0, v[PRESS] || 0) * kp,
			Math.max(0, v[SCROLL] || 0) * ks,
			Math.min(since, Math.max(0, v[SEEN] || 0))
		];
		if (w.some((x) => x > 0)) out.letters[+k] = w;
	}
	return out;
}

// ----- what a text can take -----

/** This minute's wear on the whole text. */
export interface Storm {
	/** Start of the minute (ms). */
	at: number;
	/** Wear asked for this minute, in frames. */
	asked: number;
}

/**
 * How much of `frames` the text takes, given what it already took this
 * minute. Stone erodes at a finite rate however hard the wind blows: wear
 * passes through untouched while it is light, and as a minute's wear nears
 * `ceiling` (frames a minute) each further frame counts for less, smoothly,
 * never cut off. A text of `life` frames can be worn away in no less than
 * `life / ceiling` minutes.
 */
/** How much of the next frame of wear the text would take now, 0…1: how hard the storm is blowing. */
export function lull(st: Storm, now: number, ceiling: number): number {
	if (now - st.at >= 60_000) return 1;
	return Math.exp(-st.asked / ceiling);
}

export function storm(st: Storm, now: number, frames: number, ceiling: number): number {
	if (now - st.at >= 60_000) {
		st.at = now;
		st.asked = 0;
	}
	if (!(frames > 0)) return 0;
	const took = (x: number) => ceiling * (1 - Math.exp(-x / ceiling));
	const got = took(st.asked + frames) - took(st.asked);
	st.asked += frames;
	return got;
}
