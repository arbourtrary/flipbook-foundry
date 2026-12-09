// Irreversible erosion: worn text as the only copy.
//
// Worn text is plain text in the weathered font. Each character is a
// letter at some frame (its own codepoint at frame 0, private use after),
// a character the font does not weather (a space), or part of a fused line:
// drift tiles followed by a zero-width space. A fused line has lost its
// letters for good; all it keeps is its width, spelt the one way that width
// can be spelt.
//
// Kept as the only copy of a text, worn text can only go one way. A store
// that checks `isSuccessor` before it overwrites cannot be talked into
// restoring anything, whoever writes to it.
//
// What worn text still gives away, honestly: until a line fuses, every
// letter on it names its letter through the manifest (that is what lets it
// be read while it can be read), and the final drifts are as many as the
// font's distinct widths. Only fusing removes the letters.

import type { Manifest } from './font';

export const ZWSP = '​';

interface Index {
	/** Every character a codepoint can be, with its frame there. */
	owners: Map<number, { ch: string; frame: number }[]>;
	/** Width of each drift tile, by codepoint. */
	tileWidth: Map<number, number>;
}

const indices = new WeakMap<Manifest, Index>();

function index(m: Manifest): Index {
	let ix = indices.get(m);
	if (ix) return ix;
	const owners = new Map<number, { ch: string; frame: number }[]>();
	for (const [ch, frames] of Object.entries(m.chars))
		frames.forEach((cp, frame) => {
			const list = owners.get(cp);
			if (list) list.push({ ch, frame });
			else owners.set(cp, [{ ch, frame }]);
		});
	const tileWidth = new Map<number, number>();
	(m.tiles ?? []).forEach((cp, k) => tileWidth.set(cp, 2 ** k));
	ix = { owners, tileWidth };
	indices.set(m, ix);
	return ix;
}

/** The letter a worn character is (a likely one, where a drift is shared), and its frame; null for anything else. */
export function readChar(c: string, m: Manifest): { ch: string; frame: number } | null {
	const o = index(m).owners.get(c.codePointAt(0)!);
	return o ? o[0] : null;
}

/** Width in font units of a drift tile, or 0 if `c` is not one. */
export function tileWidth(c: string, m: Manifest): number {
	return index(m).tileWidth.get(c.codePointAt(0)!) ?? 0;
}

/** Done: at its last frame, or a character the font does not weather. */
function done(c: string, m: Manifest): boolean {
	const o = index(m).owners.get(c.codePointAt(0)!);
	return !!o && o.some((x) => x.frame === m.chars[x.ch].length - 1);
}

/** The drift tiles for a line `width` units wide: the largest tile as often as it fits, then the rest in binary. */
export function tilesFor(width: number, m: Manifest): string {
	const t = m.tiles;
	if (!t?.length) throw new Error('This manifest has no drift tiles: bake the font again to erode irreversibly.');
	const top = t.length - 1;
	let w = Math.max(0, Math.round(width));
	let out = '';
	for (; w >= 2 ** top; w -= 2 ** top) out += String.fromCodePoint(t[top]);
	for (let k = top - 1; k >= 0; k--) if (w & (2 ** k)) out += String.fromCodePoint(t[k]);
	return out;
}

/** Width in font units of characters of the font, or NaN if one has no known advance. */
export function widthOf(chars: string[], m: Manifest): number {
	let w = 0;
	for (const c of chars) {
		if (c === ZWSP) continue;
		const tw = tileWidth(c, m);
		if (tw) {
			w += tw;
			continue;
		}
		const r = readChar(c, m);
		const a = r ? m.advances?.[r.ch] : undefined;
		if (a === undefined) return NaN;
		w += a;
	}
	return w;
}

/**
 * Whether `next` is `prev` worn further and nothing else: every letter the
 * same letter at the same frame or a later one, other characters unchanged,
 * and every newly fused line covering finished letters of exactly its width.
 * A shared store checks this before it overwrites, so no writer can restore
 * a letter, add one, or swap one for another.
 */
export function isSuccessor(prev: string, next: string, m: Manifest): boolean {
	const { owners } = index(m);
	const p = Array.from(prev);
	const n = Array.from(next);
	let i = 0;
	let j = 0;
	const skip = () => {
		while (p[i] === ZWSP) i++;
	};
	while (j < n.length) {
		if (n[j] === ZWSP) {
			j++;
			continue;
		}
		if (tileWidth(n[j], m)) {
			let run = '';
			while (j < n.length && tileWidth(n[j], m)) run += n[j++];
			// Fused lines end with a zero-width space, and are spelt only one way.
			if (n[j] !== ZWSP) return false;
			const w = widthOf(Array.from(run), m);
			if (tilesFor(w, m) !== run) return false;
			skip();
			// The same fused line, or finished characters fused just now.
			const before = p.slice(i, i + Array.from(run).length).join('');
			if (before === run && p[i + Array.from(run).length] === ZWSP) {
				i += Array.from(run).length;
				continue;
			}
			let sum = 0;
			while (sum < w && i < p.length) {
				const c = p[i];
				if (c !== ZWSP) {
					if (!tileWidth(c, m) && !done(c, m)) return false;
					const cw = widthOf([c], m);
					if (Number.isNaN(cw)) return false;
					sum += cw;
				}
				i++;
			}
			if (sum !== w) return false;
			continue;
		}
		skip();
		if (i >= p.length) return false;
		const a = p[i];
		const b = n[j];
		if (a !== b) {
			const oa = owners.get(a.codePointAt(0)!);
			const ob = owners.get(b.codePointAt(0)!);
			if (!oa || !ob) return false;
			if (!oa.some((x) => ob.some((y) => y.ch === x.ch && y.frame >= x.frame))) return false;
		}
		i++;
		j++;
	}
	skip();
	return i === p.length;
}

/** How far a worn text has gone: fused width counts for more than any letter. */
function ruin(text: string, m: Manifest): number {
	let s = 0;
	for (const c of text) {
		const tw = tileWidth(c, m);
		if (tw) s += tw * 1000;
		else {
			const r = readChar(c, m);
			if (r) s += r.frame;
		}
	}
	return s;
}

/**
 * Two readers' worn copies of one text, as one: letter by letter the more
 * worn, where both have the same lines fused; otherwise whichever is further
 * gone (the other's latest wear is lost, never restored).
 */
export function mergeWorn(a: string | null | undefined, b: string, m: Manifest): string {
	if (a == null || a === b) return b;
	if (isSuccessor(a, b, m)) return b;
	if (isSuccessor(b, a, m)) return a;
	const pa = Array.from(a);
	const pb = Array.from(b);
	if (pa.length === pb.length) {
		const { owners } = index(m);
		const out: string[] = [];
		let ok = true;
		for (let k = 0; k < pa.length && ok; k++) {
			if (pa[k] === pb[k]) {
				out.push(pa[k]);
				continue;
			}
			const oa = owners.get(pa[k].codePointAt(0)!);
			const ob = owners.get(pb[k].codePointAt(0)!);
			const both = oa?.flatMap((x) => ob?.filter((y) => y.ch === x.ch).map((y) => [x, y] as const) ?? []) ?? [];
			if (!both.length) ok = false;
			else out.push(both[0][0].frame >= both[0][1].frame ? pa[k] : pb[k]);
		}
		if (ok) return out.join('');
	}
	return ruin(a, m) > ruin(b, m) ? a : b;
}

/** Worn text kept as the only copy: wherever you like, as long as it can be read and overwritten. */
export interface TextStore {
	/** The worn text, one string per text node of the eroded element; null before the first save. */
	load(): string[] | null | undefined | Promise<string[] | null | undefined>;
	/** Overwrite it. */
	save(worn: string[]): void | Promise<void>;
}

/** Worn text kept in this browser: for trying irreversible erosion out. */
export function localTextStore(key: string): TextStore {
	const k = `sandstone:worn:${key}`;
	return {
		load: () => {
			try {
				const v = localStorage.getItem(k);
				return v ? (JSON.parse(v) as string[]) : null;
			} catch {
				return null;
			}
		},
		save: (w) => {
			try {
				localStorage.setItem(k, JSON.stringify(w));
			} catch {
				// Full or forbidden: the page goes on wearing without keeping it.
			}
		}
	};
}

/** `isSuccessor` over a whole text, node by node: what a shared store checks before every overwrite. */
export function isSuccessorAll(prev: string[] | null | undefined, next: string[], m: Manifest): boolean {
	if (!prev) return true;
	return prev.length === next.length && prev.every((p, k) => isSuccessor(p, next[k], m));
}
