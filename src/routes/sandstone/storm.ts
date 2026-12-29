// The sandstorm. The words on screen are copied exactly where they stand. The
// wind dissolves them from the left, and every speck that goes becomes a
// grain: a character of the font, blown about until it settles. Grains pile
// into dunes. The pointer is a wind of its own: it carries what is in the
// air, lifts sand off the dunes it passes over, and ploughs what it touches.

import { getPress, leaves, reaches, SHAPES, TILE, TRIP } from './press';

export interface Storm {
	/** Send every grain home, then clear up. */
	calm(): void;
	/** Clear up now. */
	end(): void;
}

const STAYS = 'button.b, a.b, .primary, input, select, textarea, svg, canvas';
/** Grains, at most; fewer where the device can't keep up. */
const MOST = 120_000;
/** Work allowed in a frame, in ms: a 120 Hz screen has 8.3 for everything. */
const BUDGET = 3.5;
/** A grain's width in CSS pixels, in the air and in a dune, where they pack. */
const FLYING = 1.35;
const PACKED = 2.7;
/** The words become grains a strip at a time, ahead of the wind. */
const STRIPS = 16;

interface Glyph {
	c: string;
	x: number;
	y: number;
	style: { font: string; color: string; up: number; box: Box; line: { down: number; thick: number } | null; size: number };
	wide: number;
}

/** Left, top, right, bottom. */
type Box = [number, number, number, number];

/** What of an element shows: boxes that scroll hide the rest. */
function showing(el: Element | null, seen: Map<Element, Box>, page: Box): Box {
	if (!el || el === document.body) return page;
	const known = seen.get(el);
	if (known) return known;
	let box = showing(el.parentElement, seen, page);
	const s = getComputedStyle(el);
	if (s.display !== 'inline' && (s.overflowX !== 'visible' || s.overflowY !== 'visible')) {
		const r = el.getBoundingClientRect();
		const x = r.left + el.clientLeft;
		const y = r.top + el.clientTop;
		box = [Math.max(box[0], x), Math.max(box[1], y), Math.min(box[2], x + el.clientWidth), Math.min(box[3], y + el.clientHeight)];
	}
	seen.set(el, box);
	return box;
}

/** A link's line, measured down from the baseline. */
function underline(el: Element) {
	const a = el.closest('a');
	const s = a && getComputedStyle(a);
	if (!s || !s.textDecorationLine.includes('underline')) return null;
	const em = parseFloat(s.fontSize);
	return { down: parseFloat(s.textUnderlineOffset) || em * 0.12, thick: Math.max(1, parseFloat(s.textDecorationThickness) || em / 16) };
}

/** Every character on screen: its font, and where it stands. */
function findWords(root: HTMLElement, ctx: CanvasRenderingContext2D, W: number, H: number) {
	const walk = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
	const range = document.createRange();
	const styles = new Map<Element, Glyph['style'] | null>();
	const found: Glyph[] = [];
	const boxes = new Map<Element, Box>();
	const page: Box = [0, 0, W, H];
	while (walk.nextNode()) {
		const node = walk.currentNode as Text;
		const el = node.parentElement;
		if (!el || !node.data.trim()) continue;
		let style = styles.get(el);
		if (style === undefined) {
			const s = getComputedStyle(el);
			const hidden = s.visibility === 'hidden' || s.clipPath !== 'none' || !!el.closest(STAYS);
			if (hidden) style = null;
			else {
				const font = `${s.fontStyle} ${s.fontWeight} ${s.fontSize} ${s.fontFamily}`;
				ctx.font = font;
				style = { font, color: s.color, up: ctx.measureText('x').fontBoundingBoxAscent, box: showing(el, boxes, page), line: underline(el), size: parseFloat(s.fontSize) };
			}
			styles.set(el, style);
		}
		if (!style) continue;
		range.selectNodeContents(node);
		const [left, top, right, bottom] = style.box;
		const all = range.getBoundingClientRect();
		if (all.bottom <= top || all.top >= bottom || all.right <= left || all.left >= right) continue;
		let i = 0;
		for (const c of node.data) {
			range.setStart(node, i);
			range.setEnd(node, (i += c.length));
			if (!c.trim() && !style.line) continue;
			const r = range.getBoundingClientRect();
			if (r.width && r.bottom > top && r.top < bottom && r.right > left && r.left < right) found.push({ c, x: r.left, y: r.top + style.up, wide: r.width, style });
		}
	}
	return found;
}

/** Draw some of them where they stand. */
function drawWords(found: Glyph[], ctx: CanvasRenderingContext2D, page: Box) {
	let style: Glyph['style'] | null = null;
	let box = page;
	ctx.textBaseline = 'alphabetic';
	ctx.save();
	for (const g of found) {
		if (g.style !== style) {
			style = g.style;
			if (style.box.some((v, k) => v !== box[k])) {
				ctx.restore();
				ctx.save();
				box = style.box;
				ctx.beginPath();
				ctx.rect(box[0], box[1], box[2] - box[0], box[3] - box[1]);
				ctx.clip();
			}
			ctx.font = style.font;
			ctx.fillStyle = style.color;
		}
		ctx.fillText(g.c, g.x, g.y);
		if (style.line) ctx.fillRect(g.x, g.y + style.line.down, g.wide, style.line.thick);
	}
	ctx.restore();
}

type Font = { family: string; grains: number[] };

let ready: (NonNullable<ReturnType<typeof copy>> & { scroll: number; font: Font; timer: ReturnType<typeof setTimeout> }) | null = null;

/** Copy the words and hand them to the graphics chip. */
function copy(root: HTMLElement, font: Font) {
	const press = getPress();
	if (!press) return null;
	const W = document.documentElement.clientWidth;
	const H = innerHeight;
	const page: Box = [0, 0, W, H];
	const dpr = Math.min(3, devicePixelRatio || 1);
	const words = document.createElement('canvas');
	words.width = Math.round(W * dpr);
	words.height = Math.round(H * dpr);
	const ctx = words.getContext('2d')!;
	ctx.setTransform(words.width / W, 0, 0, words.height / H, 0, 0);
	const found = findWords(root, ctx, W, H);
	drawWords(found, ctx, page);
	// About how many specks of ink there are, before counting them.
	let guess = 0;
	for (const g of found) guess += g.wide * g.style.size * 0.24;
	const room = Math.ceil(Math.min(MOST, guess * 1.6) + 2000);
	press.cast(font.family, font.grains);
	press.lay(words, W, H, room);
	return { press, W, H, page, found, guess, room };
}

/** Do the slow part early, as the button goes down. It keeps for a second. */
export function prepare(root: HTMLElement, font: Font) {
	forget();
	const c = copy(root, font);
	if (!c) return;
	const timer = setTimeout(() => {
		forget();
		c.press.clear();
	}, 1000);
	ready = { ...c, scroll: scrollY, font, timer };
}
function forget() {
	clearTimeout(ready?.timer);
	ready = null;
}

/** Null where the browser can't: there is then no storm. */
export function raise(root: HTMLElement, font: Font, onend: () => void): Storm | null {
	const early = ready;
	forget();
	const fits = early && early.scroll === scrollY && early.H === innerHeight && early.W === document.documentElement.clientWidth && early.font.family === font.family;
	const copied = fits ? early : copy(root, font);
	if (!copied) return null;
	const { press, W, H, page, found, guess, room } = copied;
	const still = matchMedia('(prefers-reduced-motion: reduce)').matches;
	/** The share of the specks that fly. The rest just fade: nobody can count. */
	let share = Math.min(1, MOST / Math.max(1, guess));
	/** However slow the device, most of the sand stays: the dunes are the point. */
	const least = share * 0.7;
	press.canvas.setAttribute('aria-hidden', 'true');
	press.canvas.style.cssText = `position:fixed;left:0;top:0;width:${W}px;height:${H}px;pointer-events:none;z-index:1000`;

	// ----- grains -----

	const x = new Float32Array(room);
	const y = new Float32Array(room);
	const vx = new Float32Array(room);
	const vy = new Float32Array(room);
	/** Where each came from. */
	const cell = new Uint32Array(room);
	/** Where each is seen, and how wide: a landed grain takes a moment to roll into place. */
	const at = new Float32Array(room * 3).fill(-99);
	/** The grains in the air. */
	const air = new Uint32Array(room);
	let flying = 0;
	let made = 0;
	const noiseAt = (cx: number, cy: number) => press.noise[(cy % TILE) * TILE + (cx % TILE)] / 255;

	// Grains wait in the order they will go: a list for each moment.
	const SLOTS = 512;
	const LAST = 2;
	const first = new Int32Array(SLOTS).fill(-1);
	const after = new Int32Array(room);
	let slot = 0;
	/** The share still in when these were cut from the words. */
	const keep = share;

	const wideStrip = Math.ceil(W / STRIPS);
	const strips: Glyph[][] = Array.from({ length: STRIPS }, () => []);
	for (const g of found) {
		const a = Math.max(0, Math.floor((g.x - 4) / wideStrip));
		const b = Math.min(STRIPS - 1, Math.floor((g.x + g.wide + 4) / wideStrip));
		for (let k = a; k <= b; k++) strips[k].push(g);
	}
	let cut = 0;
	const small = document.createElement('canvas');
	small.width = wideStrip;
	small.height = H;
	const read = small.getContext('2d', { willReadFrequently: true })!;
	/** Turn the next strip of words into grains. */
	function cutStrip() {
		const left = cut * wideStrip;
		const list = strips[cut++];
		if (!list.length) return;
		read.setTransform(1, 0, 0, 1, 0, 0);
		read.clearRect(0, 0, wideStrip, H);
		read.setTransform(1, 0, 0, 1, -left, 0);
		drawWords(list, read, page);
		const ink = new Uint32Array(read.getImageData(0, 0, wideStrip, H).data.buffer);
		const from = made;
		const look: number[] = [];
		for (let p = 0; p < ink.length && made < room; p++) {
			if (ink[p] >>> 24 <= 50 || Math.random() > keep) continue;
			const cx = left + (p % wideStrip);
			const cy = (p / wideStrip) | 0;
			if (cx >= W) continue;
			const i = made++;
			cell[i] = cy * W + cx;
			look.push((ink[p] | 0xff000000) >>> 0, (Math.random() * SHAPES) | 0);
			const s = Math.max(slot, Math.min(SLOTS - 1, ((reaches(cx, cy, W, noiseAt(cx, cy)) / LAST) * SLOTS) | 0));
			after[i] = first[s];
			first[s] = i;
		}
		if (made > from) press.add(from, Uint32Array.from(look));
	}

	// ----- the ground -----

	/** Each column's grains, bottom to top. */
	const pile = new Uint32Array(W * H);
	const height = new Int32Array(W);
	/** Sand settles towards rolling dunes, not a flat floor. */
	const swell = new Float32Array(W);
	const deep = Math.min(H * 0.3, (guess * share) / W);
	const turn = Math.random() * 7;
	const wide = Math.max(1, Math.round(W / 620));
	for (let c = 0; c < W; c++) {
		const u = (c / W) * Math.PI * 2;
		swell[c] = deep * (0.5 * Math.sin(u * wide + turn) + 0.2 * Math.sin(u * (wide * 2 + 1) + turn * 2));
	}
	const wrap = (c: number) => ((c % W) + W) % W;
	/** The lowest grain in each column that may be out of place. */
	const loose = new Int32Array(W);
	/** Grains this near the top bend to the smoothed line. */
	const CRUST = 14;
	const drawn = new Float32Array(W);
	function push(c: number, i: number) {
		if (height[c] >= H - 1) return;
		pile[c * H + height[c]] = i;
		if (height[c] < loose[c]) loose[c] = height[c];
		height[c]++;
	}
	function pop(c: number) {
		const h = --height[c];
		if (h < loose[c]) loose[c] = h;
		return pile[c * H + h];
	}
	/** A grain comes down, and rolls to somewhere nearby that wants it. */
	function lay(i: number) {
		let c = wrap(Math.round(x[i]));
		for (let k = 0; k < 5; k++) {
			const to = wrap(c + Math.round((Math.random() - 0.5) * 56));
			if (height[to] - swell[to] < height[c] - swell[c] - 1) c = to;
		}
		push(c, i);
	}
	/** Sand is never steep for long, nor sharp: slopes slide, crests round off and hollows fill. */
	function slump(passes: number) {
		let slid = 0;
		for (let k = 0; k < passes; k++) {
			const s = 2 + ((Math.random() * 22) | 0);
			for (let c = (Math.random() * 3) | 0; c < W; c += 3) {
				const h = height[c];
				const l = c >= s ? c - s : c - s + W;
				const r = c + s < W ? c + s : c + s - W;
				const to = height[l] < height[r] ? l : r;
				const crest = h - (height[l] + height[r]) / 2;
				const soft = 1.5 + s * 0.05;
				if (h && (h - height[to] > s * 0.42 + 1 || crest > soft)) {
					push(to, pop(c));
					slid++;
				} else if (-crest > soft) {
					push(c, pop(to === l ? r : l));
					slid++;
				}
			}
		}
		return slid;
	}
	/** Roll landed grains towards their places, under a line smoothed across the columns. Says how many still roll. */
	function settle(ease: number) {
		const R = 5;
		let sum = 0;
		let rolling = 0;
		for (let d = -R; d <= R; d++) sum += height[wrap(d)];
		for (let c = 0; c < W; c++) {
			const top = sum / (2 * R + 1);
			sum += height[c + R + 1 < W ? c + R + 1 : c + R + 1 - W] - height[c >= R ? c - R : c - R + W];
			const has = height[c];
			const moved = Math.abs(top - drawn[c]) > 0.03;
			if (!moved && loose[c] >= has) continue;
			drawn[c] = top;
			let still = has;
			for (let k = Math.max(0, Math.min(loose[c], moved ? has - CRUST : has)); k < has; k++) {
				const i = pile[c * H + k];
				const bend = 1 - (has - 1 - k) / CRUST;
				const up = Math.max(0.4, k + ((i * 0.7549) % 1) + (bend > 0 ? (top - has) * bend : 0));
				const p = i * 3;
				// Round the edge of the page it is quicker to jump.
				let dx = c + ((i * 0.618) % 1) * 1.6 - 0.3 - at[p];
				if (dx > W / 2 || dx < -W / 2) {
					at[p] += dx;
					dx = 0;
				}
				const dy = H - up - at[p + 1];
				const dz = PACKED - at[p + 2];
				if (dx * dx + dy * dy + dz * dz < 0.04) {
					at[p] += dx;
					at[p + 1] += dy;
					at[p + 2] = PACKED;
					continue;
				}
				at[p] += dx * ease;
				at[p + 1] += dy * ease;
				at[p + 2] += dz * ease;
				if (k < still) still = k;
				rolling++;
			}
			loose[c] = still;
		}
		return rolling;
	}

	// ----- the pointer's wind -----

	/** How far it reaches, and the gust it leaves behind, in pixels a second. */
	const REACH = Math.min(130, W * 0.25);
	const wind = { x: 0, y: 0, vx: 0, vy: 0 };
	const speed = () => Math.hypot(wind.vx, wind.vy);
	/** Lift the top grain of a column into the air. */
	function lift(c: number, across: number, up: number) {
		const i = pop(c);
		x[i] = Math.max(0, Math.min(W - 0.01, at[i * 3]));
		y[i] = at[i * 3 + 1];
		vx[i] = across;
		vy[i] = up;
		air[flying++] = i;
	}
	/** It skims the dunes, taking most from where it passes closest. */
	function skim(dt: number, force: number) {
		for (let c = Math.max(0, (wind.x - REACH) | 0); c < Math.min(W, wind.x + REACH); c++) {
			const far = Math.hypot(c - wind.x, Math.max(0, H - height[c] - wind.y)) / REACH;
			if (far >= 1) continue;
			const near = (1 - far) ** 2;
			let count = (near * force * 0.5 * dt + Math.random()) | 0;
			for (; count > 0 && height[c]; count--)
				lift(c, wind.vx * (0.25 + Math.random() * 0.5), wind.vy * 0.3 - Math.random() ** 2 * (60 + force * 0.75));
		}
	}

	// ----- time -----

	let raf = 0;
	let last = 0;
	let t = 0;
	let done = false;
	let homeAt = -1;
	let cost = 0;
	const gusts = new Float32Array(Math.ceil(H + W * 0.22) + 2);
	const swirls = new Float32Array(Math.ceil(H * 0.4 + W) + 2);

	function frame(now: number) {
		raf = 0;
		const began = performance.now();
		// The first frame after a pause starts from nothing: no jump.
		const dt = last ? Math.min(1 / 30, Math.max(0, (now - last) / 1000)) : 0;
		last = now;
		t += dt;
		if (homeAt >= 0) return flyHome(dt);
		if (cut < STRIPS) cutStrip();

		const force = speed();
		const gusty = force > 25;
		if (gusty) skim(dt, force);

		const until = Math.min(SLOTS, ((t / LAST) * SLOTS) | 0);
		for (; slot < until; slot++)
			for (let i = first[slot]; i >= 0; i = after[i]) {
				if (Math.random() * keep > share) continue;
				// Off the grid they stood on, and slowly: the wind has yet to take hold.
				x[i] = Math.min(W - 0.01, (cell[i] % W) + Math.random());
				y[i] = ((cell[i] / W) | 0) + Math.random();
				vx[i] = Math.random() * 40;
				vy[i] = (Math.random() - 0.7) * 40;
				at[i * 3 + 2] = 0.8;
				air[flying++] = i;
			}

		const blow = 60 + 900 * Math.exp(-Math.max(0, t - 1.5) * 1.6);
		for (let k = 0; k < gusts.length; k++) gusts[k] = blow * (0.65 + 0.35 * Math.sin(k * 0.018 + t * 7));
		// Eddies: neighbours rise and fall together, as smoke does.
		for (let k = 0; k < swirls.length; k++) swirls[k] = blow * (0.9 * Math.sin(k * 0.017 - t * 5) + 0.6 * Math.sin(k * 0.047 - t * 8.3));
		// The same storm at any frame rate.
		const shake = Math.sqrt(dt * 60);
		const shakeX = 34 * shake;
		const shakeY = (26 + blow * 0.06) * shake;
		const drag = 3.2 * dt;
		const grow = Math.min(1, 9 * dt);
		const R2 = REACH * REACH;
		let kept = 0;
		for (let k = 0; k < flying; k++) {
			const i = air[k];
			let ix = x[i];
			let iy = y[i];
			let ax = vx[i];
			let ay = vy[i];
			const row = (iy + ix * 0.22) | 0;
			ax += (gusts[row < 0 ? 0 : row < gusts.length ? row : gusts.length - 1] - ax) * drag + (Math.random() - 0.5) * shakeX;
			const eddy = (ix + iy * 0.4) | 0;
			ay += (620 + swirls[eddy < 0 ? 0 : eddy < swirls.length ? eddy : swirls.length - 1] - ay * 1.1) * dt + (Math.random() - 0.5) * shakeY;
			if (gusty) {
				const dx = ix - wind.x;
				const dy = iy - wind.y;
				const d = dx * dx + dy * dy;
				if (d < R2) {
					const far = 1 - Math.sqrt(d) / REACH;
					const pull = Math.min(1, far * 12 * dt);
					// It curls as it goes past.
					ax += (wind.vx - dy * 2.5 - ax) * pull;
					ay += (wind.vy - force * 0.15 + dx * 2.5 - ay) * pull;
				}
			}
			ix += ax * dt;
			if (ix < 0) ix += W;
			else if (ix >= W) ix -= W;
			if (!(ix >= 0 && ix < W)) ix = 0;
			iy += ay * dt;
			x[i] = ix;
			y[i] = iy;
			vx[i] = ax;
			vy[i] = ay;
			const p = i * 3;
			at[p] = ix;
			at[p + 1] = iy;
			at[p + 2] += (FLYING - at[p + 2]) * grow;
			if (ay > 0 && iy >= H - 1 - height[ix | 0]) lay(i);
			else air[kept++] = i;
		}
		flying = kept;
		const slid = slump(Math.max(1, Math.round(dt * 900)));
		const rolling = settle(1 - Math.exp(-13 * dt));
		press.print(at, made, t, -1, t < LAST + 0.1);

		// A gust dies away once the pointer stops.
		const fade = Math.exp(-3.5 * dt);
		wind.vx *= fade;
		wind.vy *= fade;
		cost += (performance.now() - began - cost) * 0.2;
		if (cost > BUDGET) share = Math.max(least, share * 0.97);
		if (flying || slot < SLOTS || t < LAST + 0.1 || slid || rolling || gusty) raf = requestAnimationFrame(frame);
		else last = 0;
	}

	const fromX = new Float32Array(room);
	const fromY = new Float32Array(room);
	const wait = new Float32Array(room);
	const HOME_ALL = 0.65 + TRIP + 0.12;
	function flyHome(dt: number) {
		const h = t - homeAt;
		if (h >= HOME_ALL) return end();
		let kept = 0;
		const shrink = Math.min(1, 9 * dt);
		for (let k = 0; k < flying; k++) {
			const i = air[k];
			const q = i * 3;
			const p = (h - wait[i]) / TRIP;
			if (p >= 1.12) {
				at[q + 1] = -99;
				continue;
			}
			air[kept++] = i;
			if (p <= 0) continue;
			const e = p >= 1 ? 1 : p < 0.5 ? 4 * p * p * p : 1 - 4 * (1 - p) ** 3;
			at[q] = fromX[i] + ((cell[i] % W) + 0.5 - fromX[i]) * e;
			at[q + 1] = fromY[i] + (((cell[i] / W) | 0) + 0.5 - fromY[i]) * e - 4 * e * (1 - e) * vy[i];
			// It shrinks into the letter, which sharpens around it.
			at[q + 2] += ((p > 0.95 ? 0 : FLYING) - at[q + 2]) * shrink;
		}
		flying = kept;
		press.print(at, made, t - h, h, true);
		raf = requestAnimationFrame(frame);
	}
	function wake() {
		if (!raf && !done) raf = requestAnimationFrame(frame);
	}

	// ----- the pointer ploughs it -----

	let was: { x: number; y: number; at: number } | null = null;
	function plough(e: PointerEvent) {
		const here = { x: e.clientX, y: e.clientY, at: e.timeStamp };
		const before = was;
		was = here;
		if (!before || homeAt >= 0 || still) return;
		const s = Math.max(0.008, (here.at - before.at) / 1000);
		const mx = Math.max(-900, Math.min(900, (here.x - before.x) / s));
		const my = Math.max(-900, Math.min(900, (here.y - before.y) / s));
		wind.x = here.x;
		wind.y = here.y;
		wind.vx += (mx - wind.vx) * 0.35;
		wind.vy += (my - wind.vy) * 0.35;
		wake();
		// Scoop a bowl, a little at a time, along the way it came.
		const R = 30;
		const a = Math.min(before.x, here.x);
		const b = Math.max(before.x, here.x);
		for (let c = Math.max(0, Math.ceil(a - R)); c < Math.min(W, b + R); c++) {
			const off = c < a ? a - c : c > b ? c - b : 0;
			const over = height[c] - (H - here.y - Math.sqrt(Math.max(0, R * R - off * off)));
			for (let k = Math.min(height[c], Math.ceil(over * 0.2)); k > 0; k--) {
				const push = 0.2 + Math.random() * 0.4;
				lift(c, mx * push + (Math.random() - 0.5) * 120, Math.min(0, my) * push - Math.random() * 260);
			}
		}
	}

	// ----- leaving -----

	function calm() {
		if (done || homeAt >= 0) return;
		if (still) return end();
		homeAt = t;
		for (let c = 0; c < W; c++) while (height[c]) lift(c, 0, 0);
		for (let k = 0; k < flying; k++) {
			const i = air[k];
			const cy = (cell[i] / W) | 0;
			fromX[i] = at[i * 3];
			fromY[i] = at[i * 3 + 1];
			// Top lines first, each letter gathering out of a scatter.
			wait[i] = leaves(cy, H, noiseAt(cell[i] % W, cy));
			vy[i] = 20 + Math.random() * 90;
		}
		wake();
	}
	function end() {
		if (done) return;
		done = true;
		cancelAnimationFrame(raf);
		off.abort();
		document.documentElement.classList.remove('storm');
		press.clear();
		onend();
	}

	const off = new AbortController();
	const { signal } = off;
	addEventListener('pointermove', plough, { signal, passive: true });
	addEventListener('pointerdown', (e) => (was = { x: e.clientX, y: e.clientY, at: e.timeStamp }), { signal, passive: true });
	// The words must be home before the page can move under them.
	addEventListener('wheel', (e) => (e.preventDefault(), calm()), { signal, passive: false });
	addEventListener('touchmove', (e) => e.preventDefault(), { signal, passive: false });
	addEventListener('keydown', (e) => e.key === 'Escape' && calm(), { signal });
	addEventListener('scroll', end, { signal, passive: true });
	addEventListener('resize', end, { signal });
	press.canvas.addEventListener('webglcontextlost', end, { signal });

	document.body.append(press.canvas);
	document.documentElement.classList.add('storm');
	if (still) {
		while (cut < STRIPS) cutStrip();
		for (let i = 0; i < made; i++) {
			x[i] = cell[i] % W;
			lay(i);
		}
		for (let k = 0; k < 60 && slump(20); k++);
		settle(1);
		press.print(at, made, LAST, -1, false);
	} else {
		press.print(at, 0, 0, -1, true);
		raf = requestAnimationFrame(frame);
	}
	return { calm, end };
}
