// Sandstone: text that wears away and never grows back. See README.md.
//
// One number per letter, from 0 (whole) to 1 (sand), that only goes up. The
// clock raises it, a touch raises it, and other readers' touches raise it.
// Everything below either raises that number or draws it.

/**
 * What the baker knows about its font.
 * @typedef {object} Manifest
 * @property {string} family
 * @property {Record<string, number[]>} chars Each character's codepoint in every frame, whole to sand.
 * @property {Record<string, number>} [advances] Each character's width, in font units.
 * @property {number} [upm] Font units in an em.
 * @property {number[]} [grains] Loose grains of sand, for making your own.
 * @property {{ levels: number[], tiles: number[][] }} [sand] Strips of sand: tiles[n][k] is levels[n] grains high and 2^k units wide.
 */

// ----- the rules, shared with wear.mjs so page and build agree on every letter -----

/** @type {WeakMap<Manifest, Map<number, { ch: string, frame: number, frames: number[] }>>} */
const known = new WeakMap();

/**
 * Which letter a character is and how worn, or null if it never wears: a
 * space, sand, or a character this font does not have.
 * @param {string} c @param {Manifest} m
 */
export function letter(c, m) {
	let map = known.get(m);
	if (!map) {
		known.set(m, (map = new Map()));
		for (const [ch, frames] of Object.entries(m.chars))
			if (frames.length > 1) for (const [frame, cp] of frames.entries()) map.set(cp, { ch, frame, frames });
	}
	return map.get(c.codePointAt(0) ?? 0) ?? null;
}

/**
 * How worn (0–1) letter `i` is once its text has lived `t` (0–1) of its time.
 * Some letters are softer than others, so a text wears unevenly.
 * @param {number} i @param {number} t
 */
export function aged(i, t) {
	let h = Math.imul(i + 1, 0x9e3779b1);
	h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
	const hardness = ((h ^ (h >>> 13)) >>> 0) / 2 ** 32;
	return Math.min(1, Math.max(0, (t - hardness * 0.3) / 0.7));
}

/** The letters wear.mjs has taken off a page: "0-4,9" is letters 0 to 4 and 9. @param {string} [s] */
export function goneFrom(s) {
	/** @type {Set<number>} */
	const out = new Set();
	for (const part of (s || '').split(',')) {
		if (!part) continue;
		const [a, b = a] = part.split('-').map(Number);
		for (let i = a; i <= b; i++) out.add(i);
	}
	return out;
}

/** Sand, or some other letter's worn frame: nothing a keyboard types. @param {string} c */
const isSand = (c) => /** @type {number} */ (c.codePointAt(0)) >= 0xf0000;

/** Text in here is not on the page to be read. */
export const NOT_TEXT = ['script', 'style', 'textarea', 'template', 'svg'];

const DAY = 86_400_000;

// ----- the page -----

/** Wear per em the pointer travels over a letter, and per click, as a share of the letter's life. */
const RUB = 0.03;
const CLICK = 0.12;
/** What the letter touched takes, then the one beside it, then the next. */
const SPREAD = [1, 0.15, 0.05];
/** Letters crumble one frame at a time, at most this often. */
const FRAME_MS = 22;
/** How often a live text asks for others' touches; it asks less while nothing happens. */
const LIVE_MS = 2000;
const LIVE_IDLE_MS = 5000;

const ZWSP = '​';
const SPOKEN = 'position:absolute;width:1px;height:1px;margin:-1px;overflow:hidden;clip-path:inset(50%);white-space:nowrap;user-select:none';

/**
 * @typedef {object} Letter
 * @property {number} i Its place in the text, counting letters already gone.
 * @property {number} k Its place among the letters still here.
 * @property {Text} node
 * @property {HTMLElement} run
 * @property {string} ch
 * @property {number[]} frames
 * @property {number} floor The frame the page shipped it at: never less worn than this.
 * @property {number} shown
 * @property {number} at When it last changed.
 * @property {number} em
 */

/**
 * Wear one element. Its data- attributes say how; see README.md.
 * @param {HTMLElement} el
 * @param {Manifest} m
 * @param {object} [options] For previews and tests; a page needs none of them.
 * @param {() => number} [options.now] The clock.
 * @param {Pick<Storage, 'getItem' | 'setItem'> | null} [options.storage] Where this reader's wear is kept.
 * @param {(url: string, touches: [number, number][]) => Promise<number[]>} [options.send] Tells the server, and returns everyone's wear.
 * @param {(progress: number) => void} [options.onwear]
 */
export function erode(el, m, { now = Date.now, storage = browserStorage(), send = post, onwear } = {}) {
	const { wear = 'touch', from, days = '365', shared, live, speed = '1' } = el.dataset;
	const byTime = wear.includes('time');
	const byTouch = wear.includes('touch');
	const gone = goneFrom(el.dataset.gone);
	const family = getComputedStyle(el).fontFamily;
	const stopped = new AbortController();
	const { signal } = stopped;

	// Every letter gets a text node of its own: changing one then reshapes
	// only that letter, and the browser keeps its glyph.
	/** @type {Letter[]} */
	const letters = [];
	/** @type {Map<Node, Letter>} */
	const byNode = new Map();
	/** Put the text back in one piece, as worn as it is. @type {(() => void)[]} */
	const undo = [];
	/** Firefox breaks a line between any two worn letters: there, each is joined to the next. */
	const join = breaksIn(['\u{f0000}', '\u{f0000}'], el).size ? '\u2060' : '';
	/** Letters this font does not have, which would stand in the sand for ever. @type {Set<string>} */
	const never = new Set();
	let i = 0;
	for (const node of textIn(el)) {
		const host = /** @type {HTMLElement} */ (node.parentElement);
		const em = parseFloat(getComputedStyle(host).fontSize) || 16;
		const chars = Array.from(node.data);
		const cut = breaksIn(chars.map((c) => letter(c, m)?.ch ?? (isSand(c) ? 'x' : c)), host);
		const run = document.createElement('span');
		run.ariaHidden = 'true';
		let heard = '';
		const nodes = chars.map((c) => document.createTextNode(/\s/.test(c) ? c : c + join));
		nodes.forEach((text, k) => {
			const c = chars[k];
			run.append(text);
			if (cut.has(k)) run.append(ZWSP);
			const is = letter(c, m);
			if (!is) {
				if (!isSand(c)) heard += c;
				if (/[\p{L}\p{N}]/u.test(c)) never.add(c);
				return;
			}
			if (is.frame < is.frames.length / 2) heard += is.ch;
			while (gone.has(i)) i++;
			const l = { i: i++, k: letters.length, node: text, run, ch: is.ch, frames: is.frames, floor: is.frame, shown: is.frame, at: 0, em };
			letters.push(l);
			byNode.set(text, l);
		});
		// Screen readers get the letters that can still be made out.
		const spoken = document.createElement('span');
		spoken.style.cssText = SPOKEN;
		spoken.textContent = heard;
		node.replaceWith(run, spoken);
		undo.push(() => {
			node.data = nodes.map((n) => n.data.replace(join, '')).join('');
			spoken.remove();
			run.replaceWith(node);
		});
	}
	while (gone.has(i)) i++;
	const count = i;
	if (never.size) console.warn(`sandstone: these never wear, because the font lacks them: ${[...never].join(' ')}`);

	// ----- how worn each letter is -----

	const key = 'sandstone:' + (shared || el.id || `${location.pathname}#${[...document.querySelectorAll('[data-wear]')].indexOf(el)}`);
	/** @type {{ count: number, since: number, seen: number, wear: Record<number, number>, unsent: Record<number, number> }} */
	const mine = { count, since: now(), seen: 0, wear: {}, unsent: {} };
	const kept = read();
	// Edited text starts again: the old wear belongs to other letters.
	if (kept?.count === count) Object.assign(mine, kept);

	const began = byTime && from ? Date.parse(from) : mine.since;
	if (Number.isNaN(began)) console.error(`sandstone: data-from="${from}" is not a date. Write it like 2026-12-23.`);
	/** Time only moves forward: a clock turned back changes nothing. */
	const clock = () => (mine.seen = Math.max(mine.seen, now()));
	const lived = () => (byTime ? (clock() - began) / (Number(days) * DAY) : 0);
	/** @param {Letter} l @param {number} t */
	const wornBy = (l, t) => Math.min(1, (byTime ? aged(l.i, t) : 0) + (mine.wear[l.i] ?? 0));
	/** @param {Letter} l @param {number} t */
	const target = (l, t) => Math.max(l.floor, Math.floor(wornBy(l, t) * (l.frames.length - 1) + 1e-9));

	function read() {
		try {
			return JSON.parse(storage?.getItem(key) ?? 'null');
		} catch {
			return null;
		}
	}
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let saving;
	function save() {
		clearTimeout(saving);
		saving = undefined;
		// Another tab may have worn it too: keep whichever is further gone.
		const other = read();
		if (other?.count === count) raise(other.wear);
		try {
			storage?.setItem(key, JSON.stringify(mine));
		} catch {
			// Full or not allowed: the wear lasts as long as the page.
		}
	}
	/** Take in wear from elsewhere. Says whether anything changed. @param {Record<number, number> | number[]} wear */
	function raise(wear) {
		let any = false;
		for (const k in wear) {
			const w = Number(/** @type {Record<string, number>} */ (wear)[k]);
			if (w > (mine.wear[+k] ?? 0)) {
				mine.wear[+k] = w;
				any = true;
			}
		}
		if (any) look();
		return any;
	}

	// ----- drawing it -----

	/** Letters less worn on screen than they are. @type {Set<Letter>} */
	const due = new Set();
	/** Letters whose frames can be drawn: until then a fallback font would show. @type {Set<string>} */
	const ready = new Set();
	let raf = 0;
	// How many letters change in one frame follows what the device keeps up with.
	let budget = 160;
	let last = 0;
	/** @type {number[]} */
	const recent = [];

	function look() {
		const t = lived();
		for (const l of letters) if (target(l, t) > l.shown) due.add(l);
		draw();
	}
	function draw() {
		if (due.size && !raf && !signal.aborted) raf = requestAnimationFrame(paint);
	}
	/** @param {number} time */
	function paint(time) {
		raf = 0;
		const dt = time - last;
		last = time;
		if (dt < 100) {
			recent.push(dt);
			if (recent.length > 90) recent.shift();
			budget = dt > Math.max(Math.min(...recent) * 1.45, 8.4) ? Math.max(12, budget / 2) : Math.min(6000, budget * 1.03 + 1);
		}
		const t = lived();
		let left = budget;
		for (const l of due) {
			if (left < 1) break;
			if (!ready.has(l.ch) || target(l, t) <= l.shown) {
				due.delete(l);
				continue;
			}
			if (time - l.at < FRAME_MS) continue;
			l.at = time;
			show(l, l.shown + 1);
			left--;
		}
		if (left < budget) onwear?.(progress());
		draw();
	}
	/** @param {Letter} l @param {number} frame */
	function show(l, frame) {
		l.shown = frame;
		l.node.data = String.fromCodePoint(l.frames[frame]) + join;
	}
	function progress() {
		const t = lived();
		return letters.reduce((s, l) => s + Math.max(l.floor / (l.frames.length - 1), wornBy(l, t)), count - letters.length) / Math.max(1, count);
	}

	// ----- touch -----

	/** @param {Letter | undefined} l @param {number} amount */
	function touch(l, amount) {
		if (!l) return;
		for (let d = -2; d <= 2; d++) {
			const n = letters[l.k + d];
			if (n?.run !== l.run) continue;
			const w = mine.wear[n.i] ?? 0;
			const a = Math.min(1 - w, amount * SPREAD[Math.abs(d)] * Number(speed));
			if (!(a > 0)) continue;
			mine.wear[n.i] = w + a;
			if (shared) mine.unsent[n.i] = (mine.unsent[n.i] ?? 0) + a;
			due.add(n);
		}
		draw();
		saving ??= setTimeout(save, 500);
		if (wait > LIVE_MS) ask((wait = LIVE_MS));
	}
	/** The letter at a point on screen. @param {number} x @param {number} y */
	function at(x, y) {
		const c = caretAt(x, y);
		const range = document.createRange();
		for (const n of c ? [c, c.previousSibling, c.nextSibling] : []) {
			const l = n && byNode.get(n);
			if (!l) continue;
			range.selectNodeContents(l.node);
			const r = range.getBoundingClientRect();
			if (x >= r.left && x <= r.right && y >= r.top && y <= r.bottom) return l;
		}
	}
	if (byTouch) {
		/** @type {{ x: number, y: number } | null} */
		let was = null;
		el.addEventListener('pointerleave', () => (was = null), { signal });
		el.addEventListener('click', (e) => touch(at(e.clientX, e.clientY), CLICK), { signal });
		el.addEventListener(
			'pointermove',
			({ clientX: x, clientY: y }) => {
				if (was) {
					const far = Math.hypot(x - was.x, y - was.y);
					// Every few pixels along the stroke, so a fast one wears evenly.
					const n = Math.min(24, Math.ceil(far / 4));
					for (let k = 1; k <= n; k++) {
						const l = at(was.x + ((x - was.x) * k) / n, was.y + ((y - was.y) * k) / n);
						if (l) touch(l, (far / n / l.em) * RUB);
					}
				}
				was = { x, y };
			},
			{ passive: true, signal }
		);
	}

	// ----- everyone's touches -----

	let wait = LIVE_MS;
	/** @type {ReturnType<typeof setTimeout> | undefined} */
	let asking;
	/** Send this reader's touches and take in everyone's. Says whether anything happened. */
	async function sync() {
		if (!shared) return false;
		const sent = mine.unsent;
		mine.unsent = {};
		const touches = Object.entries(sent).map(([k, a]) => /** @type {[number, number]} */ ([+k, Math.round(a * 1e4) / 1e4]));
		try {
			return raise(await send(shared, touches)) || touches.length > 0;
		} catch {
			// Offline, or the server is busy: keep them for next time.
			for (const k in sent) mine.unsent[k] = (mine.unsent[k] ?? 0) + sent[k];
			return false;
		}
	}
	/** @param {number} ms */
	function ask(ms) {
		if (!shared || live === undefined || signal.aborted) return;
		clearTimeout(asking);
		asking = setTimeout(async () => {
			if (!document.hidden) wait = (await sync()) ? LIVE_MS : Math.min(LIVE_IDLE_MS, wait * 1.1);
			ask(wait);
		}, ms);
	}

	// ----- begin -----

	const tick = setInterval(() => {
		if (!el.isConnected) stop();
		else if (byTime && !document.hidden) look();
	}, 1000);
	const leave = () => {
		if (navigator.onLine && Object.keys(mine.unsent).length) void sync();
		save();
	};
	document.addEventListener('visibilitychange', () => document.hidden && leave(), { signal });
	window.addEventListener('pagehide', leave, { signal });

	const started = (async () => {
		// Everyone's wear first, if it comes quickly, so whole text never flashes.
		await Promise.race([sync(), new Promise((r) => setTimeout(r, 1000))]);
		const t = lived();
		for (const l of letters) if (target(l, t) > l.shown) show(l, target(l, t));
		await loadFont(family, letters.map((l) => l.node.data).join('') || 'x');
		el.dataset.ready = '';
		save();
		ask(wait);
		// Then every frame these letters will need, so they can wear with no connection.
		await Promise.all(
			[...new Set(letters.map((l) => l.ch))].map(async (ch) => {
				await loadFont(family, String.fromCodePoint(...m.chars[ch]));
				ready.add(ch);
				look();
			})
		);
	})();

	function stop() {
		if (signal.aborted) return;
		leave();
		stopped.abort();
		clearInterval(tick);
		clearTimeout(asking);
		cancelAnimationFrame(raf);
		for (const u of undo) u();
	}

	return {
		/** Settled once the text is on screen and can wear offline. */
		started,
		/** 0 whole, 1 all sand. */
		progress,
		/** Leave the text as worn as it is, and stop. */
		stop,
		/** Catch up now with a clock that has been moved on, not within a second. */
		look,
		/**
		 * Show the text at any age, 0–1, forward or back: for previews only.
		 * @param {number | ((i: number, count: number) => number | null)} t One age for the text, or how worn each letter is: null leaves it be.
		 * @param {boolean} [forward] Leave letters that are further gone as they are.
		 */
		wearTo(t, forward = false) {
			for (const l of letters) {
				const w = typeof t === 'number' ? aged(l.i, t) : t(l.i, count);
				if (w === null) continue;
				mine.wear[l.i] = Math.max(w, forward ? (mine.wear[l.i] ?? 0) : 0);
				const frame = target(l, 0);
				if (ready.has(l.ch) && frame !== l.shown) show(l, frame);
			}
			onwear?.(progress());
		}
	};
}

/** @param {string} url @param {[number, number][]} touches */
async function post(url, touches) {
	// Plain text needs no preflight, so each visit costs the server one request.
	const r = await fetch(url, touches.length ? { method: 'POST', body: JSON.stringify(touches), keepalive: true } : undefined);
	if (!r.ok) throw new Error(`${url}: ${r.status}`);
	return r.json();
}

function browserStorage() {
	try {
		return localStorage;
	} catch {
		return null;
	}
}

/** @param {string} family @param {string} text */
async function loadFont(family, text) {
	try {
		await document.fonts.load(`16px ${family}`, text);
	} catch {
		// Not there: the text shows in whatever font is.
	}
}

/** The text a block wears: its own, not that of a block inside it. @param {HTMLElement} el */
function textIn(el) {
	const skip = NOT_TEXT.join();
	/** @type {Text[]} */
	const out = [];
	const walk = document.createTreeWalker(el, NodeFilter.SHOW_TEXT);
	while (walk.nextNode()) {
		const t = /** @type {Text} */ (walk.currentNode);
		if (t.data.trim() && t.parentElement?.closest('[data-wear]') === el && !t.parentElement.closest(skip)) out.push(t);
	}
	return out;
}

/** @param {number} x @param {number} y @returns {Node | null} */
function caretAt(x, y) {
	if (document.caretPositionFromPoint) return document.caretPositionFromPoint(x, y)?.offsetNode ?? null;
	return document.caretRangeFromPoint?.(x, y)?.startContainer ?? null;
}

/**
 * Where a line may break other than at a space: after which characters. A
 * worn hyphen is no longer a hyphen to the browser, so the breaks are found
 * once, from the whole letters, and kept: lines then never move. Text laid
 * out with no room breaks everywhere it can, which is how this asks.
 * @param {string[]} chars @param {Element} like
 */
function breaksIn(chars, like) {
	/** @type {Set<number>} */
	const out = new Set();
	if (!chars.some((c) => /[^\p{L}\p{N}\s]/u.test(c))) return out;
	const probe = document.createElement('div');
	probe.style.cssText = 'position:absolute;visibility:hidden;left:0;top:0;width:0;white-space:normal;overflow-wrap:normal;word-break:normal;hyphens:manual';
	probe.style.font = getComputedStyle(like).font;
	const nodes = chars.map((c) => document.createTextNode(c));
	probe.append(...nodes);
	document.body.append(probe);
	const range = document.createRange();
	let top = -Infinity;
	nodes.forEach((n, k) => {
		range.selectNodeContents(n);
		const r = range.getClientRects()[0];
		if (!r) return;
		if (k && r.top > top + 1 && /\S/.test(chars[k - 1]) && /\S/.test(chars[k])) out.add(k - 1);
		top = Math.max(top, r.top);
	});
	probe.remove();
	return out;
}

// On a page, start by itself. Imported from code, wait to be called.
const tag = globalThis.document?.querySelector(/** @type {'script'} */ ('script[src*="sandstone.js"], script#sandstone'));
if (tag) void start(tag);

/** @param {HTMLScriptElement} tag */
async function start(tag) {
	/** @type {Manifest} */
	const m = tag.src ? await (await fetch(new URL('manifest.json', tag.src))).json() : JSON.parse(tag.textContent ?? '');
	/** @type {WeakSet<Element>} */
	const seen = new WeakSet();
	const begin = () => {
		for (const el of /** @type {NodeListOf<HTMLElement>} */ (document.querySelectorAll('[data-wear]')))
			if (!seen.has(el)) {
				seen.add(el);
				erode(el, m);
			}
	};
	begin();
	// Pages that change without loading again.
	new MutationObserver(begin).observe(document.documentElement, { childList: true, subtree: true });
}
