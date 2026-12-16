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
import { ZWSP, readChar, tileWidth, tilesFor, widthOf, mergeWorn, breakable, type TextStore } from './ruin';
import { emptyAttention, isEmpty, note, softness, HOVER, PRESS, SCROLL, SEEN, type Attention } from './weather';
import type { StoneStore, StoneView } from './stone';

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
	/**
	 * Irreversible erosion (off by default). Once every letter on a line is
	 * gone, the line fuses into one drift of the same width, spelt from the
	 * font's drift tiles: from then on its words are not in the page at all,
	 * only how wide they were. Lines do not move.
	 */
	irreversible?: boolean;
	/**
	 * Keep the worn text itself as the only copy (off by default), instead of
	 * wear figures beside an original. Loaded before anything else and
	 * overwritten as the text wears; the page should not ship the original
	 * at all, except once, to seed an empty store. Implies `forget`, and
	 * replaces `store`. See ruin.ts for `isSuccessor`, the check a shared
	 * store makes so no one can write the text back.
	 */
	keep?: TextStore;
	/**
	 * Share the text through a stone (see stone.ts): the one copy, worn only
	 * by the attention readers report, checked and rated where it lives. The
	 * safe way to let everyone wear one text. Replaces `store` and `keep`;
	 * its rates replace `rates`.
	 */
	stone?: StoneStore;
	/** Called whenever letters change frame. */
	onChange?: (e: ErodeEvent) => void;
	/** Called once the kept or shared text has arrived (or could not), so the page can show it. */
	onLoad?: () => void;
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
	/** The text as it now is, worn and fused, one string per text node: what `keep` stores. */
	worn(): string[];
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
	/** What this reader did this visit, per letter (see weather.ts): hover, press, scroll, seen. */
	attention(): Attention;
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
	/** Fused into a drift: gone from the page. */
	fused?: boolean;
	/** Moving to wear that arrived from elsewhere, a frame at a time: when it last stepped. */
	glide?: number;
}

interface Run {
	el: HTMLElement;
	letters: Letter[];
	/** The element the text sits in, for its font and break opportunities. */
	host: Element;
	em: number;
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

export { softness } from './weather';

/** Wear arriving from other readers crumbles in one frame per this many ms. */
const GLIDE_MS = 22;

/**
 * The text as worn: each letter replaced by its frame's codepoint. Pure, so
 * a server can send already-worn text and the original never reaches the
 * reader at all, the only way to make erosion truly unrecoverable.
 */
export function wornText(text: string, wear: number[], manifest: Manifest): string {
	let g = 0;
	return Array.from(text, (ch) => {
		const fr = manifest.chars[ch];
		if (!fr || fr.length < 2) return ch;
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
	const stone = opts.stone ?? null;
	const store = opts.keep || stone || opts.store === false ? null : (opts.store ?? localStore());
	const runs: Run[] = [];
	const all: Letter[] = [];
	const byNode = new Map<Node, Letter>();
	const undo: (() => void)[] = [];
	const listeners = new Set<(e: ErodeEvent) => void>();
	if (opts.onChange) listeners.add(opts.onChange);

	const m = opts.manifest;
	const keep = opts.keep ?? null;
	const forget = opts.forget || !!keep || !!stone;
	const dirty = new Set<Letter>();
	const hot = new Set<Letter>();
	// Fused lines: drift tiles, one text node each.
	const fusedNodes = new Set<Text>();
	// Lines fading from their last sand into their drift: the box, and how to finish.
	const fades = new Map<Node, { tiles: string; finish: () => void }>();

	/** Set a run's text, original or worn: worn letters come back as letters at their frame. */
	function fill(run: Run, text: string) {
		for (const l of run.letters) {
			byNode.delete(l.node);
			dirty.delete(l);
			hot.delete(l);
		}
		for (const n of [...run.el.childNodes]) {
			fades.get(n)?.finish();
			fusedNodes.delete(n as Text);
		}
		run.letters = [];
		run.el.textContent = '';
		const chars = Array.from(text);
		const items: { c?: string; fused?: string }[] = [];
		for (let k = 0; k < chars.length; k++) {
			if (tileWidth(chars[k], m)) {
				let t = '';
				while (k < chars.length && tileWidth(chars[k], m)) t += chars[k++];
				items.push({ fused: t });
			} else if (chars[k] !== ZWSP) items.push({ c: chars[k] });
		}
		// Break where the original would: worn letters read as their letters,
		// a fused line as one word.
		const cut = breaks(
			items.map((it) => (it.fused ? 'x' : (readChar(it.c!, m)?.ch ?? it.c!))),
			run.host
		);
		items.forEach((it, i) => {
			if (it.fused) {
				// Tiles may break between them on a narrower page; a fused line
				// is always followed by a break, as its line was.
				const t = document.createTextNode(breakable(it.fused, m));
				fusedNodes.add(t);
				run.el.append(t, document.createTextNode(ZWSP));
				return;
			}
			const t = document.createTextNode(it.c!);
			run.el.append(t);
			if (cut.has(i)) run.el.append(document.createTextNode(ZWSP));
			const r = readChar(it.c!, m);
			const frames = r && m.chars[r.ch];
			// Characters with one frame (a space) never wear: not letters.
			if (!r || !frames || frames.length < 2) return;
			const f = Math.min(r.frame, frames.length - 1);
			const l: Letter = { node: t, frames, wear: f, shown: f, ch: r.ch, em: run.em, g: 0, run };
			run.letters.push(l);
			byNode.set(t, l);
		});
	}
	/** The run as text: what `keep` stores. */
	function serialize(run: Run): string {
		let out = '';
		for (const n of run.el.childNodes) out += nodeText(n);
		return out;
	}
	function nodeText(n: Node): string {
		const t = n as Text;
		const fading = fades.get(n);
		if (fading) return fading.tiles + ZWSP;
		if (fusedNodes.has(t)) return t.data.split(ZWSP).join('') + ZWSP;
		return t.data === ZWSP ? '' : t.data;
	}
	function reindex() {
		all.length = 0;
		for (const run of runs) for (const l of run.letters) l.g = all.push(l) - 1;
		for (const l of all) loadFont(l.ch);
	}

	const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const nodes: Text[] = [];
	for (let n = walker.nextNode(); n; n = walker.nextNode()) if ((n as Text).data.trim()) nodes.push(n as Text);
	const texts: string[] = [];
	for (const node of nodes) {
		const text = node.data;
		texts.push(text);
		const host = node.parentElement ?? root;
		const em = parseFloat(getComputedStyle(host).fontSize) || 16;
		// The letters, each its own text node, in a span of their own; the
		// original words stay beside it for screen readers unless forgotten.
		const wrap = document.createElement('span');
		wrap.setAttribute('aria-hidden', 'true');
		const run: Run = { el: wrap, letters: [], host, em };
		fill(run, text);
		const sr = forget ? null : document.createElement('span');
		if (sr) {
			sr.style.cssText = SR_ONLY;
			sr.textContent = text;
		}
		node.replaceWith(wrap, ...(sr ? [sr] : []));
		undo.push(() => {
			// Irreversible erosion leaves the page as worn as it is.
			if (keep || stone || opts.irreversible) node.data = serialize(run);
			wrap.replaceWith(node);
			sr?.remove();
		});
		runs.push(run);
	}
	for (const run of runs) for (const l of run.letters) l.g = all.push(l) - 1;
	const id = textId(texts.join('\u0000'));
	// This session's wear not yet handed to the store.
	const pending = new Float32Array(all.length);
	let visits = 0;

	// What this reader did: this visit's totals (by letter, this visit's
	// order), and what the stone has not heard yet (by letter as the stone
	// counts them: those not fused).
	const paid = emptyAttention();
	let told = emptyAttention();
	let ords: Map<Letter, number> | null = null;
	const ord = (l: Letter) => {
		if (!ords) {
			ords = new Map();
			let i = 0;
			for (const x of all) if (!x.fused) ords.set(x, i++);
		}
		return ords.get(l) ?? -1;
	};
	function pay(l: Letter | null | undefined, kind: number, amount: number) {
		if (!l || l.fused) return;
		note(paid, l.g, kind, amount);
		const i = ord(l);
		if (stone && i >= 0) note(told, i, kind, amount);
	}

	const target = (l: Letter) => Math.min(l.frames.length - 1, Math.floor(l.wear));

	// ----- showing wear, within the frame budget -----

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
			if (l.fused) {
				dirty.delete(l);
				hot.delete(l);
				return;
			}
			if (!ready.has(l.ch)) return;
			dirty.delete(l);
			hot.delete(l);
			let f = target(l);
			if (f === l.shown) {
				l.glide = undefined;
				return;
			}
			// Wear from elsewhere crumbles in a frame at a time, never jumps.
			if (l.glide !== undefined && f > l.shown + 1) {
				later.add(l);
				if (now - l.glide < GLIDE_MS) return;
				f = l.shown + 1;
				l.glide = now;
			} else l.glide = undefined;
			l.shown = f;
			l.node.data = String.fromCodePoint(l.frames[f]);
			changed++;
			left--;
		};
		// Letters being touched always change; the rest as the budget allows.
		const later = new Set<Letter>();
		for (const l of hot) show(l);
		for (const l of dirty) {
			if (left <= 0) break;
			show(l);
		}
		for (const l of later) dirty.add(l);
		if (later.size) kick();
		if (changed) {
			scheduleFuse();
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
	function loadFont(ch: string) {
		if (seen.has(ch)) return;
		seen.add(ch);
		const sample = m.chars[ch].map((c) => String.fromCodePoint(c)).join('');
		const done = () => {
			ready.add(ch);
			if (dirty.size || hot.size) kick();
		};
		if (!document.fonts?.load) done();
		else document.fonts.load(`16px ${family}`, sample).then(done, done);
	}
	for (const l of all) loadFont(l.ch);

	// ----- irreversible: fusing finished lines -----

	let tilesReady = false;
	if (opts.irreversible && (!m.sand || !m.advances)) throw new Error('Irreversible erosion needs a manifest with drift tiles: bake the font again.');
	// A shared stone may fuse lines other readers saw finish.
	if (m.sand && (opts.irreversible || stone)) {
		const sample = [...m.sand.tiles.flat(), ...m.sand.wide.flat()].map((c) => String.fromCodePoint(c)).join('');
		const done = () => {
			tilesReady = true;
			scheduleFuse();
		};
		if (!document.fonts?.load) done();
		else document.fonts.load(`16px ${family}`, sample).then(done, done);
	}
	let fuseTimer: ReturnType<typeof setTimeout> | undefined;
	// Lines others fused, waiting for their letters to finish crumbling here.
	const incoming: { run: Run; nodes: Node[]; tiles: string }[] = [];
	// Lines this reader saw finish, for the stone to fuse (stone only).
	let proposal: string[] | null = null;
	function scheduleFuse() {
		if ((!opts.irreversible && !incoming.length) || fuseTimer) return;
		fuseTimer = setTimeout(fuse, 400);
	}
	const gone = (l: Letter) => l.wear >= l.frames.length - 1 && l.shown === l.frames.length - 1;
	/** Every line whose letters are all gone becomes one drift of its width. */
	function fuse() {
		fuseTimer = undefined;
		if (!tilesReady || !alive) return;
		// Read everything first, then write: one layout for the whole pass.
		const plans: { run: Run; part: Text[]; tiles: string }[] = [];
		const range = document.createRange();
		// Others' fusions, once their letters are sand here too.
		const waiting = new Set<Node>();
		for (let k = incoming.length - 1; k >= 0; k--) {
			const f = incoming[k];
			if (!f.nodes.every((n) => n.parentNode === f.run.el)) {
				incoming.splice(k, 1);
				continue;
			}
			const ls = f.nodes.map((n) => byNode.get(n)).filter((l): l is Letter => !!l);
			if (ls.every(gone)) {
				incoming.splice(k, 1);
				plans.push({ run: f.run, part: f.nodes as Text[], tiles: f.tiles });
			}
			for (const n of f.nodes) waiting.add(n);
		}
		const mine: typeof plans = [];
		for (const run of runs) {
			if (!opts.irreversible) break;
			if (!run.letters.some(gone)) continue;
			// The run's nodes, line by line.
			const lines: Text[][] = [];
			let top = -Infinity;
			for (const n of Array.from(run.el.childNodes) as Text[]) {
				// A line already fading into its drift is one box on its line.
				const fading = fades.has(n);
				if (!fading) range.selectNodeContents(n);
				const r = fading ? (n as unknown as Element).getClientRects()[0] : n.data === ZWSP ? null : range.getClientRects()[0];
				if (r && r.width > 0 && r.top > top + run.em * 0.5) {
					top = r.top;
					lines.push([]);
				}
				(lines[lines.length - 1] ?? (lines[0] = [])).push(n);
			}
			for (const line of lines) {
				if (line.some((n) => fades.has(n))) continue;
				const blank = (n: Text) => n.data === ZWSP || !n.data.trim();
				let a = 0;
				let b = line.length;
				while (a < b && blank(line[a])) a++;
				while (b > a && blank(line[b - 1])) b--;
				const part = line.slice(a, b);
				if (!part.length || (part.length === 1 && fusedNodes.has(part[0]))) continue;
				if (part.some((n) => waiting.has(n))) continue;
				const ok = part.every((n) => {
					if (fusedNodes.has(n) || n.data === ZWSP) return true;
					const l = byNode.get(n);
					if (l) return gone(l);
					// A space or another character that never wears; anything the
					// font does not have keeps the line from fusing.
					const r = readChar(n.data, m);
					return !!r && m.chars[r.ch].length === 1;
				});
				if (!ok) continue;
				const chars = part.flatMap((n) => Array.from(n.data));
				if (!Number.isFinite(widthOf(chars, m))) continue;
				mine.push({ run, part, tiles: tilesFor(chars, m) });
			}
		}
		// Shared: the stone decides, and every reader fuses when it does.
		if (stone) {
			if (mine.length) propose(mine);
		} else plans.push(...mine);
		for (const { run, part } of plans)
			for (const n of part) {
				const l = byNode.get(n);
				if (!l) continue;
				l.fused = true;
				byNode.delete(n);
				dirty.delete(l);
				hot.delete(l);
				run.letters.splice(run.letters.indexOf(l), 1);
			}
		if (plans.length) ords = null;
		const fresh = plans.map((p) => crossfade(p.part, p.tiles));
		// One read for every drift's baseline, then the writes.
		const shifts = fresh.map(({ first, t }) => {
			range.selectNodeContents(first);
			const a = range.getClientRects()[0];
			range.selectNodeContents(t);
			const b = range.getClientRects()[0];
			return a && b ? a.top - b.top : 0;
		});
		fresh.forEach(({ el }, k) => (el.style.top = `${shifts[k]}px`));
		if (fresh.length)
			requestAnimationFrame(() =>
				requestAnimationFrame(() => {
					for (const f of fresh) f.start();
				})
			);
		const any = plans.length > 0;
		if (any) {
			unsaved = true;
			kick();
			const e: ErodeEvent = { cause: lastCause, changed: 0, progress: api.progress(), legible: api.legible() };
			for (const fn of listeners) fn(e);
		}
	}
	/** The text with these lines fused: what this reader asks the stone to fuse. */
	function propose(ps: { run: Run; part: Text[]; tiles: string }[]) {
		const first = new Map<Node, string>();
		const rest = new Set<Node>();
		for (const p of ps) {
			first.set(p.part[0], p.tiles);
			for (const n of p.part.slice(1)) rest.add(n);
		}
		proposal = runs.map((run) => {
			let out = '';
			for (const n of run.el.childNodes) {
				if (rest.has(n)) continue;
				const t = first.get(n);
				out += t !== undefined ? t + ZWSP : nodeText(n);
			}
			return out;
		});
	}
	/**
	 * A line becomes its drift: the drift is laid exactly over the line's
	 * last sand and the two cross-fade, opacity only, so the compositor runs
	 * it and nothing moves. Then the drift takes the line's place: the same
	 * width, so the swap is invisible.
	 */
	const FADE = 700;
	function crossfade(part: Text[], tiles: string) {
		const box = document.createElement('span');
		box.style.position = 'relative';
		const old = document.createElement('span');
		const fresh = document.createElement('span');
		const t = document.createTextNode(breakable(tiles, m));
		const ease = `opacity ${FADE}ms cubic-bezier(0.4, 0, 0.2, 1)`;
		old.style.cssText = `transition:${ease};will-change:opacity`;
		fresh.style.cssText = `position:absolute;left:0;top:0;white-space:nowrap;pointer-events:none;opacity:0;transition:${ease};will-change:opacity`;
		part[0].before(box);
		old.append(...part);
		fresh.append(t);
		box.append(old, fresh);
		let done = false;
		const finish = () => {
			if (done) return;
			done = true;
			fades.delete(box);
			fusedNodes.add(t);
			box.replaceWith(t, document.createTextNode(ZWSP));
			if (!alive) return;
			unsaved = true;
			kick();
			scheduleFuse();
		};
		fades.set(box, { tiles, finish });
		fresh.addEventListener('transitionend', finish, { once: true });
		// Started by the caller once drawn, so both opacities move from what is on screen.
		const start = () => {
			old.style.opacity = '0';
			fresh.style.opacity = '1';
			setTimeout(finish, FADE + 200);
		};
		return { el: fresh, first: part[0], t, start };
	}

	/** Width in font units of a letter, or 1 where the manifest has no advances. */
	const adv = (l: Letter) => m.advances?.[l.ch] ?? 1;
	function fusedWidth() {
		let w = 0;
		for (const n of fusedNodes) if (n.isConnected) w += widthOf(Array.from(n.data), m) || 0;
		for (const f of fades.values()) w += widthOf(Array.from(f.tiles), m) || 0;
		return m.advances ? w : 0;
	}

	/** Add wear: the one way wear grows, so the store sees every bit of it. */
	// How much of each frame of wear a shared stone takes now (below 1 in a
	// storm), so this reader's own wear never runs ahead of everyone's.
	let lull = 1;
	function wear(l: Letter | undefined, frames: number, cause: Cause, now = false) {
		if (stone) frames *= lull;
		if (!l || l.fused || frames <= 0) return;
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
		if (last) {
			const dx = p.x - last.x;
			const dy = p.y - last.y;
			const dist = Math.hypot(dx, dy);
			// Sample the stride every few pixels so fast strokes wear evenly.
			const n = Math.min(24, Math.ceil(dist / 4));
			for (let k = 1; k <= n; k++) {
				const l = hit(last.x + (dx * k) / n, last.y + (dy * k) / n);
				if (!l) continue;
				pay(l, HOVER, dist / n / l.em);
				if (rates.hover) splash(l, (dist / n / l.em) * rates.hover, 'hover');
			}
		}
		last = p;
	};
	const leave = () => (last = null);
	const press = (e: MouseEvent) => {
		const l = hit(e.clientX, e.clientY);
		if (!l) return;
		pay(l, PRESS, 1);
		if (!rates.press) return;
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
		if (!dy) return;
		for (const run of inView) for (const l of run.letters) pay(l, SCROLL, dy / window.innerHeight);
		if (rates.scroll) ageVisible((dy / window.innerHeight) * rates.scroll, 'scroll');
	};
	window.addEventListener('scroll', scroll, { passive: true });
	let tickAt = performance.now();
	const clock = window.setInterval(() => {
		const now = performance.now();
		const dt = (now - tickAt) / 1000;
		tickAt = now;
		if (document.hidden) return;
		for (const run of inView) for (const l of run.letters) pay(l, SEEN, dt);
		if (rates.time) ageVisible(dt * rates.time, 'time');
	}, 250);

	// ----- the store -----

	let saveTimer: ReturnType<typeof setTimeout> | undefined;
	let loaded = !store && !keep && !stone;
	let saving = false;
	let again = false;
	/** Read, merge, overwrite: whatever another reader wore meanwhile is kept. */
	async function keepSave() {
		if (!keep || !loaded) return;
		if (saving) {
			again = true;
			return;
		}
		saving = true;
		try {
			const mine = api.worn();
			let prev: string[] | null | undefined = null;
			try {
				prev = await keep.load();
			} catch {
				prev = null;
			}
			// A stored text of another shape is never overwritten with this page's.
			if (prev && prev.length !== mine.length) return;
			const merged = prev ? mine.map((w, k) => mergeWorn(prev![k], w, m)) : mine;
			await keep.save(merged);
			if (alive) adopt(merged, true);
		} catch {
			unsaved = true;
		} finally {
			saving = false;
			if (again) {
				again = false;
				save();
			}
		}
	}
	/**
	 * Show stored worn text where it differs from the page. `smooth`: as it
	 * arrives while someone reads, letters crumble to it a frame at a time
	 * and lines others fused cross-fade once their letters are sand here.
	 */
	function adopt(worn: string[], smooth = false) {
		if (worn.length !== runs.length) return;
		let changed = false;
		let refilled = false;
		worn.forEach((w, k) => {
			if (w === serialize(runs[k])) return;
			changed = true;
			if (smooth && meld(runs[k], w)) return;
			fill(runs[k], w);
			refilled = true;
		});
		if (!changed) return;
		if (refilled) {
			reindex();
			ords = null;
		}
		kick();
		scheduleFuse();
		const e: ErodeEvent = { cause: 'store', changed: 1, progress: api.progress(), legible: api.legible() };
		for (const fn of listeners) fn(e);
	}
	/** Line a run up with incoming worn text and move toward it; false if they do not line up. */
	function meld(run: Run, text: string): boolean {
		const nodes = [...run.el.childNodes].filter((n) => !(n.nodeType === 3 && (n as Text).data === ZWSP));
		const want = Array.from(text);
		const raise: [Letter, number][] = [];
		const fusions: { nodes: Node[]; tiles: string }[] = [];
		let j = 0;
		for (let i = 0; i < want.length; ) {
			const c = want[i];
			if (c === ZWSP) {
				i++;
				continue;
			}
			const node = nodes[j];
			if (tileWidth(c, m)) {
				let t = '';
				while (i < want.length && tileWidth(want[i], m)) t += want[i++];
				const have = node && (fades.get(node)?.tiles ?? (fusedNodes.has(node as Text) ? (node as Text).data.split(ZWSP).join('') : null));
				if (have === t) {
					j++;
					continue;
				}
				const w = widthOf(Array.from(t), m);
				let sum = 0;
				const part: Node[] = [];
				while (sum < w && j < nodes.length) {
					const n = nodes[j];
					if (fades.has(n) || fusedNodes.has(n as Text)) return false;
					const cw = widthOf(Array.from((n as Text).data), m);
					if (!Number.isFinite(cw)) return false;
					sum += cw;
					part.push(n);
					j++;
					const l = byNode.get(n);
					if (l) raise.push([l, l.frames.length - 1]);
				}
				if (sum !== w) return false;
				fusions.push({ nodes: part, tiles: t });
				continue;
			}
			if (!node || fades.has(node) || fusedNodes.has(node as Text)) return false;
			const l = byNode.get(node);
			if (l) {
				// The frame within this letter's own frames: last drifts are shared.
				const f = l.frames.indexOf(c.codePointAt(0)!);
				if (f < 0) return false;
				if (f > l.wear) raise.push([l, f]);
			} else if ((node as Text).data !== c) return false;
			i++;
			j++;
		}
		if (j !== nodes.length) return false;
		for (const [l, f] of raise) {
			if (f <= l.wear) continue;
			l.wear = f;
			l.glide ??= 0;
			schedule(l, 'store');
		}
		for (const f of fusions) if (!incoming.some((x) => x.nodes[0] === f.nodes[0])) incoming.push({ run, ...f });
		return true;
	}

	// ----- a shared stone -----

	let version = 0;
	let reporting = false;
	/** Tell the stone what this reader did and which lines are sand here; take back the text as it now is. */
	async function report() {
		if (!stone || !loaded || reporting) return;
		if (isEmpty(told) && !proposal) return;
		const a = told;
		const p = proposal;
		told = emptyAttention();
		proposal = null;
		reporting = true;
		try {
			const v = await stone.send({ attention: a, worn: p, version });
			if (alive) take(v, true);
		} catch {
			// Not heard: tell it next time.
			for (const k in a.letters) for (let q = 0; q < 4; q++) note(told, +k, q, a.letters[k][q]);
			told.visit ||= a.visit;
			proposal ??= p;
		} finally {
			reporting = false;
		}
	}
	function take(v: StoneView, smooth: boolean) {
		if (v.version < 0) return;
		// Fused lines change letter indices: attention counted on the old ones is dropped.
		if (v.version !== version) told.letters = {};
		version = v.version;
		lull = v.lull ?? 1;
		Object.assign(rates, v.rates);
		adopt(v.worn, smooth);
	}
	const reporter = stone ? window.setInterval(() => void report(), stone.every ?? 5000) : 0;

	function save(now = false) {
		if (stone) {
			if (now) void report();
			return;
		}
		if (keep) {
			if (!loaded) return;
			clearTimeout(saveTimer);
			if (now) void keepSave();
			else saveTimer = setTimeout(() => void keepSave(), 800);
			return;
		}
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

	// Progress and legibility are shares of the text's width, so a line
	// fusing (its letters leaving the page) changes neither.
	const api: Eroded = {
		get letters() {
			return all.length;
		},
		worn: () => runs.map(serialize),
		state: () => ({ text: id, wear: all.map((l) => Math.round(l.wear * 100) / 100) }),
		progress() {
			const f = fusedWidth();
			let s = f;
			let t = f;
			for (const l of all) {
				if (l.fused) continue;
				s += adv(l) * Math.min(1, l.wear / (l.frames.length - 1));
				t += adv(l);
			}
			return t ? s / t : 0;
		},
		legible() {
			const f = fusedWidth();
			let s = 0;
			let t = f;
			for (const l of all) {
				if (l.fused) continue;
				if (l.wear / (l.frames.length - 1) < 0.5) s += adv(l);
				t += adv(l);
			}
			return t ? s / t : 1;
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
		attention: () => paid,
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
			// Kept worn text is never restored: the next save keeps what is stored.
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
			clearInterval(reporter);
			io.disconnect();
			unsub?.();
			cancelAnimationFrame(raf);
			clearTimeout(saveTimer);
			clearTimeout(fuseTimer);
			for (const f of [...fades.values()]) f.finish();
			for (const u of undo) u();
		}
	};

	let arrived = false;
	const arrive = () => {
		if (arrived || !alive) return;
		arrived = true;
		opts.onLoad?.();
	};
	if (stone) {
		stone
			.load(runs.map(serialize), m)
			.then((v) => {
				if (!alive) return;
				take(v, false);
				arrive();
				loaded = true;
				paid.visit = told.visit = true;
				if (rates.visit) api.age(rates.visit, 'visit');
				scheduleFuse();
				unsub = stone.subscribe?.((v) => alive && take(v, true));
				void report();
			})
			.catch(() => undefined)
			.finally(arrive);
	} else if (keep) {
		Promise.resolve(keep.load())
			.then((w) => {
				if (alive && w) adopt(w);
			})
			.catch(() => undefined)
			.finally(() => {
				if (!alive) return;
				arrive();
				loaded = true;
				if (rates.visit) api.age(rates.visit, 'visit');
				// Seeds an empty store with the page's text.
				save();
				scheduleFuse();
				unsub = keep.subscribe?.((w) => {
					if (alive && w.length === runs.length) adopt(runs.map((run, k) => mergeWorn(w[k], serialize(run), m)), true);
				});
			});
	} else if (store) {
		Promise.resolve(store.load(id))
			.then((w) => {
				if (alive && w && w.text === id) api.merge(w.wear);
			})
			.catch(() => undefined)
			.finally(() => {
				if (!alive) return;
				arrive();
				loaded = true;
				visits = 1;
				if (rates.visit) api.age(rates.visit, 'visit');
				save();
				unsub = store.subscribe?.(id, (w) => api.merge(w.wear));
			});
	}
	if (!stone && !keep && !store) queueMicrotask(arrive);
	return api;
}
