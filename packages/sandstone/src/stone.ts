// The stone: the one copy of a shared text, and the only thing that wears
// it. No DOM, so the same code runs on a server (see worker/) and, for
// trying it out, in the browser (`localStone`).
//
// Readers never write the text. They report attention (see weather.ts) and
// may propose fusing lines that are already sand; the stone checks the
// attention against what a person could do, wears the text at its own
// rates, lets the whole text wear no faster than a storm would, and takes
// only fusions over letters it has itself already finished. So the worst
// anyone can do, however many requests they send, is read very hard.

import type { Manifest } from './font';
import type { Rates } from './runtime';
import { applyFusions, readChar, tileWidth, ZWSP } from './ruin';
import { emptyAttention, isEmpty, lull, newReader, plausible, storm, wearOf, type Attention, type Reader, type Storm } from './weather';

export interface StoneConfig {
	/** Wear per kind of attention (see Rates). The stone's, not the reader's. */
	rates: Rates;
	/** The fewest minutes in which the whole text could ever wear away, whatever comes at it. */
	fastest: number;
}

export interface StoneState {
	/** The text, one string per text node: the only copy. */
	worn: string[];
	/** Bumped when lines fuse: letters after them change index. */
	version: number;
	/** Wear not yet a whole frame, per letter. */
	carry: number[];
	/** Frames the text had when it was whole: its life. */
	life: number;
	storm: Storm;
	readers: Record<string, Reader>;
	/** Attention every reader paid, per letter: [hover, press, scroll, seen]. */
	attention: number[][];
	/** Attention paid to letters that have since fused away. */
	gone: number[];
	visits: number;
}

/** What a reader is sent. */
export interface StoneView {
	worn: string[];
	version: number;
	rates: Rates;
	/** How much of each frame of wear the text takes right now, 0…1: below 1 in a storm. Readers slow their own wear to match. */
	lull: number;
}

/** What a reader sends. */
export interface StoneReport {
	attention: Attention;
	/** The reader's copy with lines fused that are sand on their screen; null if none. */
	worn: string[] | null;
	/** The version the reader's letter indices refer to. */
	version: number;
}

/** Where a reader finds the stone: a server, or this browser. */
export interface StoneStore {
	/** The text as it now is. `seed` is the page's text, used only if the stone is new (on a server, only by its owner). */
	load(seed: string[], manifest: Manifest): Promise<StoneView>;
	send(r: StoneReport): Promise<StoneView>;
	/** Others' wear as it lands. */
	subscribe?(fn: (v: StoneView) => void): () => void;
	/** How often a reader reports, in ms. */
	every?: number;
}

/** Every letter of a text, in reading order: where it is. */
export function letters(worn: string[], m: Manifest): { run: number; at: number }[] {
	const out: { run: number; at: number }[] = [];
	worn.forEach((t, run) => {
		Array.from(t).forEach((c, at) => {
			if (c === ZWSP || tileWidth(c, m)) return;
			const r = readChar(c, m);
			if (r && m.chars[r.ch].length > 1) out.push({ run, at });
		});
	});
	return out;
}

export function seedStone(worn: string[], m: Manifest): StoneState {
	const ls = letters(worn, m);
	let life = 0;
	const chars = worn.map((t) => Array.from(t));
	for (const { run, at } of ls) {
		const r = readChar(chars[run][at], m)!;
		life += m.chars[r.ch].length - 1 - r.frame;
	}
	return {
		worn: worn.slice(),
		version: 0,
		carry: ls.map(() => 0),
		life: Math.max(1, life),
		storm: { at: 0, asked: 0 },
		readers: {},
		attention: ls.map(() => [0, 0, 0, 0]),
		gone: [0, 0, 0, 0],
		visits: 0
	};
}

const HOUR = 3_600_000;

/**
 * A reader's report, taken: their attention trimmed to what a person could
 * do, worn in at the stone's rates under the storm's ceiling, and their
 * fused lines where the stone agrees. Returns frames of wear taken.
 */
export function report(st: StoneState, m: Manifest, cfg: StoneConfig, who: string, now: number, rep: StoneReport): number {
	for (const [k, r] of Object.entries(st.readers)) if (now - r.last > 2 * HOUR) delete st.readers[k];
	const r = (st.readers[who] ??= newReader(now));
	let took = 0;
	// Letter indices are only good for the version the reader saw.
	if (rep.version === st.version && !isEmpty(rep.attention)) {
		const a = plausible(rep.attention, r, now);
		if (a.visit) st.visits++;
		const ls = letters(st.worn, m);
		const wear = wearOf(a, cfg.rates, ls.length, (i) => ls[i]?.run ?? -1);
		let asked = 0;
		for (const f of wear.values()) asked += f;
		const got = storm(st.storm, now, asked, st.life / Math.max(1, cfg.fastest));
		const k = asked > 0 ? got / asked : 0;
		const chars = st.worn.map((t) => Array.from(t));
		for (const [i, f] of wear) {
			const at = ls[i];
			if (!at) continue;
			st.carry[i] = (st.carry[i] ?? 0) + f * k;
			const whole = Math.floor(st.carry[i]);
			if (whole < 1) continue;
			const c = chars[at.run][at.at];
			const rc = readChar(c, m);
			if (!rc) continue;
			const fr = m.chars[rc.ch];
			const to = Math.min(fr.length - 1, rc.frame + whole);
			st.carry[i] = to === fr.length - 1 ? 0 : st.carry[i] - whole;
			took += to - rc.frame;
			chars[at.run][at.at] = String.fromCodePoint(fr[to]);
		}
		st.worn = chars.map((cs) => cs.join(''));
		for (const kk in a.letters) {
			const v = a.letters[kk];
			const t = st.attention[+kk];
			if (t) for (let q = 0; q < 4; q++) t[q] += v[q] ?? 0;
		}
	}
	if (rep.worn && rep.worn.length === st.worn.length) fuse(st, m, rep.worn);
	return took;
}

/** Take a reader's fused lines, where the stone agrees they are sand. */
function fuse(st: StoneState, m: Manifest, proposal: string[]) {
	let base = 0;
	const left: number[] = [];
	const next = st.worn.slice();
	let any = false;
	st.worn.forEach((t, run) => {
		const n = letters([t], m).length;
		if (proposal[run] !== t) {
			const f = applyFusions(t, proposal[run], m);
			if (f && f.fused.length) {
				next[run] = f.text;
				any = true;
				for (const i of f.fused) left.push(base + i);
			}
		}
		base += n;
	});
	if (!any) return;
	const goneSet = new Set(left);
	for (const i of left) for (let q = 0; q < 4; q++) st.gone[q] += st.attention[i]?.[q] ?? 0;
	st.carry = st.carry.filter((_, i) => !goneSet.has(i));
	st.attention = st.attention.filter((_, i) => !goneSet.has(i));
	st.worn = next;
	st.version++;
}

export const viewOf = (st: StoneState, cfg: StoneConfig, now = Date.now()): StoneView => ({
	worn: st.worn,
	version: st.version,
	rates: cfg.rates,
	lull: lull(st.storm, now, st.life / Math.max(1, cfg.fastest))
});

/** Readers here in the last `within` ms. */
export const readersNow = (st: StoneState, now: number, within = 30_000) => Object.values(st.readers).filter((r) => now - r.last < within).length;

// ----- on a server -----

/** A view that says: no stone here (yet). Pages show their own text and wear nothing shared. */
const NONE = (seed: string[], rates?: Rates): StoneView => ({ worn: seed, version: -1, rates: rates as Rates, lull: 1 });

/**
 * A stone on a server (see worker/): `url` is its address, e.g.
 * "https://stone.you.workers.dev/s/ozymandias". Reports and others' wear
 * travel over one WebSocket, falling back to plain requests.
 *
 * `snapshot` is the public copy the stone keeps of its text (worker/:
 * an R2 file). Pages show it first, and keep showing it, frozen, if the
 * stone itself cannot be reached.
 *
 * `seedKey`, given only by the text's owner, seeds an empty stone with the
 * page's own text on first load.
 */
export function httpStone(url: string, { seedKey, snapshot }: { seedKey?: string; snapshot?: string } = {}): StoneStore {
	const base = url.replace(/\/$/, '');
	let token: string | null = null;
	let last: StoneView | null = null;
	let ws: WebSocket | null = null;
	let wait = 1000;
	let closed = false;
	const fns = new Set<(v: StoneView) => void>();
	const take = (v: StoneView) => {
		last = v;
		for (const fn of fns) fn(v);
	};
	async function enter(): Promise<StoneView | null> {
		const r = await fetch(base, { credentials: 'omit', signal: AbortSignal.timeout(5000) });
		if (!r.ok) return null;
		const { view, token: t } = (await r.json()) as { view: StoneView; token: string };
		token = t;
		last = view;
		return view;
	}
	function connect() {
		if (closed || !token || typeof WebSocket === 'undefined') return;
		const s = new WebSocket(`${base.replace(/^http/, 'ws')}/live?t=${encodeURIComponent(token)}`);
		ws = s;
		s.onopen = () => (wait = 1000);
		s.onmessage = (e) => {
			try {
				take(JSON.parse(e.data as string) as StoneView);
			} catch {
				// Not a view.
			}
		};
		s.onclose = (e) => {
			if (ws === s) ws = null;
			if (closed) return;
			// The pass expired or the address changed: come in again.
			const again = e.code === 4401 ? () => void enter().then(connect, () => setTimeout(again, (wait *= 2))) : connect;
			setTimeout(again, wait);
			wait = Math.min(30_000, wait * 2);
		};
	}
	async function snap(): Promise<StoneView | null> {
		if (!snapshot) return null;
		try {
			const r = await fetch(snapshot, { credentials: 'omit', signal: AbortSignal.timeout(5000) });
			if (!r.ok) return null;
			const v = (await r.json()) as StoneView;
			return Array.isArray(v?.worn) && typeof v.version === 'number' ? v : null;
		} catch {
			return null;
		}
	}
	// The stone could not be reached: keep trying, now and then, while the page shows the snapshot.
	let retry = 30_000;
	function later() {
		setTimeout(async () => {
			if (closed) return;
			const v = await enter().catch(() => null);
			if (v) {
				take(v);
				connect();
			} else {
				retry = Math.min(300_000, retry * 2);
				later();
			}
		}, retry);
	}
	return {
		every: 5000,
		async load(seed, manifest) {
			const [s, e] = await Promise.all([snap(), enter().catch(() => null)]);
			let v = e;
			if (!v && s) {
				last = s;
				later();
				return s;
			}
			// Never seed a page's shell (runs with no letters): a stone is seeded once.
			const hasWords = seed.some((s) => /[\p{L}\p{N}]/u.test(s));
			if (!v && seedKey && hasWords) {
				await fetch(`${base}/seed`, {
					method: 'POST',
					headers: { authorization: `Bearer ${seedKey}`, 'content-type': 'application/json' },
					body: JSON.stringify({ worn: seed, manifest })
				}).catch(() => undefined);
				v = await enter().catch(() => null);
			}
			if (!v) return NONE(seed);
			connect();
			return v;
		},
		async send(rep) {
			const body = JSON.stringify(rep);
			if (ws?.readyState === 1) {
				ws.send(body);
				// The answer comes as a view on the socket, to everyone.
				return last ?? NONE([]);
			}
			const r = await fetch(`${base}/report`, {
				method: 'POST',
				headers: { 'content-type': 'application/json', 'x-reader': token ?? '' },
				body,
				keepalive: true
			});
			if (r.status === 401) await enter();
			if (!r.ok) throw new Error(`not heard: ${r.status}`);
			const v = (await r.json()) as StoneView;
			last = v;
			return v;
		},
		subscribe(fn) {
			fns.add(fn);
			if (closed) {
				closed = false;
				connect();
			}
			return () => {
				fns.delete(fn);
				if (!fns.size) {
					closed = true;
					ws?.close();
				}
			};
		}
	};
}

// ----- in this browser -----

export interface LocalStone extends StoneStore {
	/** The whole state, for showing. */
	state(): StoneState | null;
	/** Take a report as another reader: for trying what a bot can do. */
	as(who: string, r: StoneReport): Promise<number>;
	config: StoneConfig;
	clear(): void;
}

/**
 * A stone kept in this browser and shared by its tabs, each tab a reader:
 * the server's rules, without a server. Changes land in every open tab at
 * once.
 */
export function localStone(key: string, m: Manifest, config: StoneConfig): LocalStone {
	const k = `sandstone:stone:${key}`;
	const me = (() => {
		try {
			let id = sessionStorage.getItem(`${k}:me`);
			if (!id) sessionStorage.setItem(`${k}:me`, (id = Math.random().toString(36).slice(2)));
			return id;
		} catch {
			return Math.random().toString(36).slice(2);
		}
	})();
	const read = (): StoneState | null => {
		try {
			const s = localStorage.getItem(k);
			return s ? (JSON.parse(s) as StoneState) : null;
		} catch {
			return null;
		}
	};
	const write = (st: StoneState) => {
		try {
			localStorage.setItem(k, JSON.stringify(st));
		} catch {
			// Full: this tab goes on alone.
		}
	};
	const channel = typeof BroadcastChannel === 'undefined' ? null : new BroadcastChannel(k);
	const fns = new Set<(v: StoneView) => void>();
	const tell = (v: StoneView) => {
		for (const fn of fns) fn(v);
	};
	channel?.addEventListener('message', (e) => tell(e.data as StoneView));
	// One writer at a time across tabs.
	const locked = <T>(fn: () => T): Promise<T> =>
		navigator.locks ? (navigator.locks.request(k, () => fn()) as Promise<T>) : Promise.resolve(fn());
	const take = (who: string, r: StoneReport) =>
		locked(() => {
			const st = read();
			if (!st) return { took: 0, view: null };
			const v0 = st.version;
			const w0 = st.worn.join('\u0000');
			const took = report(st, m, store.config, who, Date.now(), r);
			write(st);
			const view = viewOf(st, store.config);
			if (st.version !== v0 || st.worn.join('\u0000') !== w0) {
				channel?.postMessage(view);
				tell(view);
			}
			return { took, view };
		});
	const store: LocalStone = {
		config,
		every: 2000,
		async load(seed) {
			return locked(() => {
				let st = read();
				if (!st || st.worn.length !== seed.length) {
					st = seedStone(seed, m);
					write(st);
				}
				return viewOf(st, store.config);
			});
		},
		async send(r) {
			const { view } = await take(me, r);
			return view ?? { worn: [], version: -1, rates: store.config.rates, lull: 1 };
		},
		subscribe(fn) {
			fns.add(fn);
			return () => fns.delete(fn);
		},
		state: read,
		async as(who, r) {
			return (await take(who, r)).took;
		},
		clear() {
			try {
				localStorage.removeItem(k);
			} catch {
				// Nothing kept.
			}
		}
	};
	return store;
}

export { emptyAttention };
