// Irreversible erosion: worn text as the only copy.
//
// Worn text is plain text in the weathered font. Each character is a
// letter at some frame (its own codepoint at frame 0, private use after),
// a character the font does not weather (a space), or part of a fused line:
// drift tiles followed by a zero-width space. A fused line has lost its
// letters for good. What it keeps is its width and a rough likeness of its
// drifts, lower everywhere and stepped to a few heights, spelt the one way
// those drifts can be spelt.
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
	for (const ch of Object.keys(m.chars))
		m.chars[ch].forEach((cp, frame) => {
			const list = owners.get(cp);
			if (list) list.push({ ch, frame });
			else owners.set(cp, [{ ch, frame }]);
		});
	const tileWidth = new Map<number, number>();
	m.sand?.tiles.forEach((row) => row.forEach((cp, k) => tileWidth.set(cp, 2 ** k)));
	m.sand?.wide.forEach((row, l) => row.forEach((cp) => tileWidth.set(cp, 2 ** (m.sand!.tiles[l].length - 1))));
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

/**
 * The drift tiles a line of finished characters fuses into. The line's
 * sand is measured column by column; each column drops to the highest
 * level at or below the lowest sand around it; each stretch at one level
 * is spelt widest tile first, then in binary. So the fused line is never
 * higher than the drifts it replaces, keeps their rough lie (and the gaps
 * between words), and one line can be spelt only one way.
 */
export function tilesFor(chars: string[] | string, m: Manifest): string {
	const sd = m.sand;
	if (!sd) throw new Error('This manifest has no drift tiles: bake the font again to erode irreversibly.');
	const cs = Array.from(chars).filter((c) => c !== ZWSP);
	const W = widthOf(cs, m);
	if (!Number.isFinite(W)) throw new Error('A character with no known width cannot fuse.');
	const s = sd.s;
	const n = Math.max(1, Math.ceil(W / s));
	const H = new Array<number>(n).fill(0);
	let x = 0;
	for (const c of cs) {
		const mound = sd.mounds[String(c.codePointAt(0))];
		if (mound) {
			const [colMin, hs] = mound;
			for (let i = 0; i < hs.length; i++) {
				const cell = Math.floor((x + (colMin + i + 0.5) * s) / s);
				if (cell >= 0 && cell < n) H[cell] = Math.max(H[cell], parseInt(hs[i], 36));
			}
		}
		x += widthOf([c], m);
	}
	const lv = sd.levels;
	const q = H.map((_, c) => {
		const h = Math.min(H[c], H[c - 1] ?? H[c], H[c + 1] ?? H[c]);
		let l = 0;
		while (l + 1 < lv.length && lv[l + 1] <= h) l++;
		return l;
	});
	// The wind takes short bumps down to their neighbours: lower only, and
	// the line lies in long, quiet stretches.
	for (let changed = true; changed; ) {
		changed = false;
		for (let c = 0; c < n; ) {
			let e = c;
			while (e < n && q[e] === q[c]) e++;
			const left = c > 0 ? q[c - 1] : -1;
			const right = e < n ? q[e] : -1;
			const lower = Math.max(left, right);
			if (e - c < MIN_STRETCH && lower >= 0 && lower < q[c]) {
				for (let k = c; k < e; k++) q[k] = lower;
				changed = true;
			}
			c = e;
		}
	}
	let out = '';
	// Which variant goes where follows from the line alone: one spelling.
	let hash = Math.imul(W ^ 0x9e3779b9, 2654435761) >>> 0;
	for (let c = 0; c < n; ) {
		let e = c;
		while (e < n && q[e] === q[c]) e++;
		let w = Math.min(W, e * s) - c * s;
		const t = sd.tiles[q[c]];
		const wide = sd.wide[q[c]];
		const top = t.length - 1;
		for (; w >= 2 ** top; w -= 2 ** top) {
			hash = Math.imul(hash ^ (hash >>> 15), 2246822507) >>> 0;
			hash = (hash ^ (hash >>> 13)) >>> 0;
			out += String.fromCodePoint(wide[hash % wide.length]);
		}
		for (let k = top - 1; k >= 0; k--) if (w & (2 ** k)) out += String.fromCodePoint(t[k]);
		c = e;
	}
	return out;
}

/** Cells of sand shorter than this, standing above both neighbours, are worn down to them. */
const MIN_STRETCH = 4;

/**
 * Fused tiles as laid out: with a break opportunity after each bare
 * stretch (a word gap), so a fused line can still wrap where its words
 * did, and nowhere in the sand.
 */
export function breakable(tiles: string, m: Manifest): string {
	const bare = new Set(m.sand?.tiles[0] ?? []);
	for (const cp of m.sand?.wide[0] ?? []) bare.add(cp);
	const cs = Array.from(tiles).filter((c) => c !== ZWSP);
	let out = '';
	cs.forEach((c, k) => {
		out += c;
		const next = cs[k + 1];
		if (next && bare.has(c.codePointAt(0)!) && !bare.has(next.codePointAt(0)!)) out += ZWSP;
	});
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
 * and every newly fused line spelt from the finished letters under it.
 * A shared store checks this before it overwrites, so no writer can restore
 * a letter, add one, or swap one for another.
 */
export function isSuccessor(prev: string, next: string, m: Manifest, only: 'any' | 'fusions' = 'any'): boolean {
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
			skip();
			// The same fused line, or finished characters fused just now.
			const before = p.slice(i, i + Array.from(run).length).join('');
			if (before === run && p[i + Array.from(run).length] === ZWSP) {
				i += Array.from(run).length;
				continue;
			}
			// Finished characters of exactly its width, spelt as they must be.
			let sum = 0;
			const under: string[] = [];
			while (sum < w && i < p.length) {
				const c = p[i];
				if (c !== ZWSP) {
					if (tileWidth(c, m) || !done(c, m)) return false;
					const cw = widthOf([c], m);
					if (Number.isNaN(cw)) return false;
					sum += cw;
					under.push(c);
				}
				i++;
			}
			if (sum !== w || tilesFor(under, m) !== run) return false;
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
			if (only === 'fusions') return false;
			if (!oa.some((x) => ob.some((y) => y.ch === x.ch && y.frame >= x.frame))) return false;
		}
		i++;
		j++;
	}
	skip();
	return i === p.length;
}

/**
 * Whether `next` is `prev` with finished lines fused and nothing else: no
 * letter worn any further. What a server accepts from a reader, whose wear
 * it works out itself from what the reader did.
 */
export function onlyFusions(prev: string, next: string, m: Manifest): boolean {
	return isSuccessor(prev, next, m, 'fusions');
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
	/** Others' wear as it lands (other tabs, other readers). */
	subscribe?(fn: (worn: string[]) => void): () => void;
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
		},
		subscribe(fn) {
			// This reader's other tabs.
			const on = (e: StorageEvent) => {
				if (e.key === k && e.newValue) fn(JSON.parse(e.newValue) as string[]);
			};
			window.addEventListener('storage', on);
			return () => window.removeEventListener('storage', on);
		}
	};
}

/** `isSuccessor` over a whole text, node by node: what a shared store checks before every overwrite. */
export function isSuccessorAll(prev: string[] | null | undefined, next: string[], m: Manifest): boolean {
	if (!prev) return true;
	return prev.length === next.length && prev.every((p, k) => isSuccessor(p, next[k], m));
}

/**
 * The lines a reader's copy fused, laid onto the server's: every fused line
 * in `proposal` that `cur` has not fused yet, over letters `cur` has already
 * finished and spelt exactly as they fuse, goes in; everything else stays
 * as `cur` has it. The reader's own wear is never taken (the server works
 * that out from what they did). Null when the copies do not line up.
 * `fused` lists, in reading order within this run, which of `cur`'s letters
 * left.
 */
export function applyFusions(cur: string, proposal: string, m: Manifest): { text: string; fused: number[] } | null {
	const { owners } = index(m);
	const isLetter = (c: string) => {
		const o = owners.get(c.codePointAt(0)!);
		return !!o && m.chars[o[0].ch].length > 1;
	};
	const p = Array.from(proposal);
	const c = Array.from(cur);
	let i = 0;
	let j = 0;
	let letter = 0;
	let out = '';
	const fused: number[] = [];
	const skipC = () => {
		while (c[i] === ZWSP) i++;
	};
	while (j < p.length) {
		if (p[j] === ZWSP) {
			j++;
			continue;
		}
		skipC();
		if (tileWidth(p[j], m)) {
			let run = '';
			while (j < p.length && tileWidth(p[j], m)) run += p[j++];
			const n = Array.from(run).length;
			// Already fused here.
			if (c.slice(i, i + n).join('') === run) {
				out += run + ZWSP;
				i += n;
				skipC();
				continue;
			}
			const w = widthOf(Array.from(run), m);
			let sum = 0;
			const under: string[] = [];
			const gone: number[] = [];
			while (sum < w && i < c.length) {
				const ch = c[i];
				if (ch !== ZWSP) {
					if (tileWidth(ch, m) || !done(ch, m)) return null;
					const cw = widthOf([ch], m);
					if (Number.isNaN(cw)) return null;
					sum += cw;
					under.push(ch);
					if (isLetter(ch)) gone.push(letter++);
				}
				i++;
			}
			if (sum !== w || tilesFor(under, m) !== run) return null;
			out += run + ZWSP;
			fused.push(...gone);
			continue;
		}
		if (i >= c.length) return null;
		const a = c[i];
		const b = p[j];
		if (tileWidth(a, m)) return null;
		if (a !== b) {
			const oa = owners.get(a.codePointAt(0)!);
			const ob = owners.get(b.codePointAt(0)!);
			if (!oa || !ob || !oa.some((x) => ob.some((y) => y.ch === x.ch))) return null;
		}
		out += a;
		if (isLetter(a)) letter++;
		i++;
		j++;
	}
	skipC();
	if (i < c.length) return null;
	return { text: out, fused };
}
