// A stone on Cloudflare: one shared text, worn by everyone who reads it.
// Free-plan friendly: one SQLite Durable Object per text, readers on one
// WebSocket each (a message there costs a twentieth of a request).
//
//   GET  /s/<name>          the text as it now is, and a pass for this reader
//   GET  /s/<name>/live     WebSocket: reports in, the text out as it changes
//   POST /s/<name>/report   a report, without a socket
//   POST /s/<name>/seed     the owner's one-time seed      (Bearer SEED_KEY)
//   GET  /s/<name>/stats    attention, visits, readers     (Bearer STATS_KEY)
//   GET  /s/<name>.json     the public snapshot, read from R2 (for local dev;
//                           live pages read the bucket's own address)
//
// The text as it now is also goes to a public R2 file, <name>.json, at most
// every SNAPSHOT_MS while it changes: anyone may read it, only this Worker
// writes it. Pages show it first and keep showing it, frozen, if this Worker
// is down or out of free requests.
//
// Locked down:
// - Readers never write the text. They report what they did; the stone
//   (../src/stone.ts) checks it against a person and wears the text itself.
// - A pass is signed here, names one reader, and holds when they arrived by
//   this server's clock, so nobody can claim to have been reading for hours.
// - Passes are bound to the reader's address (hashed, never kept raw). Past
//   READERS_PER_ADDRESS new readers an hour from one address, the rest are
//   counted as one reader: a household reads as a household, a bot farm on
//   one address as one fast pair of hands.
// - Requests come only from ORIGINS, small (BODY_LIMIT), and at most a few a
//   second per address; anything else is turned away before it costs much.
// - Seeding happens once; there is no other way to write.
// - If the free plan runs out for the day, pages stop wearing the text:
//   it freezes, it is never damaged.

import { DurableObject } from 'cloudflare:workers';
import { readersNow, report, seedStone, viewOf, type StoneConfig, type StoneReport, type StoneState } from '../../src/stone';
import type { Manifest } from '../../src/font';
import type { Rates } from '../../src/runtime';

export interface Env {
	STONE: DurableObjectNamespace<Stone>;
	/** Signs readers' passes. A long random secret. */
	TOKEN_SECRET: string;
	/** Seeds a new text, once. */
	SEED_KEY: string;
	/** Reads attention and visits. Leave unset to turn stats off. */
	STATS_KEY?: string;
	/** Pages allowed to read and wear, comma separated, e.g. "https://arbourtrary.com". */
	ORIGINS: string;
	/** Wear per kind of attention, JSON (see Rates). */
	RATES?: string;
	/** The fewest minutes in which the whole text could ever wear away. */
	FASTEST?: string;
	/** New readers an hour from one address before they count as one. */
	READERS_PER_ADDRESS?: string;
	/** A public R2 bucket for each text's snapshot. Optional. */
	SNAPSHOTS?: R2Bucket;
}

const DEFAULT_RATES: Rates = { hover: 1, press: 8, scroll: 0.6, time: 0, visit: 0, spread: 0.15 };
const BODY_LIMIT = 256 * 1024;
const PASS_HOURS = 12;
/** Reports a second one address may send (a burst of BURST, refilled at RATE). */
const RATE = 3;
const BURST = 10;
const SAVE_MS = 4000;
/** Snapshots written at most this often per text: well inside R2's free million writes a month. */
const SNAPSHOT_MS = 10_000;

// ----- the edge: who may ask, and how much -----

export default {
	async fetch(req: Request, env: Env): Promise<Response> {
		const origin = req.headers.get('origin');
		const allowed = env.ORIGINS.split(',').map((s) => s.trim()).filter(Boolean);
		const cors: Record<string, string> =
			origin && allowed.includes(origin)
				? { 'access-control-allow-origin': origin, 'access-control-allow-headers': 'content-type, x-reader, authorization', 'access-control-allow-methods': 'GET, POST', vary: 'origin' }
				: {};
		if (req.method === 'OPTIONS') return new Response(null, { status: origin && cors['access-control-allow-origin'] ? 204 : 403, headers: cors });
		const url = new URL(req.url);
		const snap = url.pathname.match(/^\/s\/([a-z0-9-]{1,64})\.json$/);
		if (snap && req.method === 'GET') {
			const o = await env.SNAPSHOTS?.get(`${snap[1]}.json`);
			if (!o) return new Response('not here', { status: 404 });
			return new Response(o.body, { headers: { 'content-type': 'application/json', 'cache-control': 'public, max-age=5', 'access-control-allow-origin': '*' } });
		}
		const m = url.pathname.match(/^\/s\/([a-z0-9-]{1,64})(\/(live|report|seed|stats))?$/);
		if (!m) return new Response('not here', { status: 404, headers: cors });
		const what = m[3] ?? '';
		// Browsers say where they come from; only the owner's tools may come from nowhere.
		const ownerOnly = what === 'seed' || what === 'stats';
		if (!ownerOnly && (!origin || !cors['access-control-allow-origin'])) return new Response('not from here', { status: 403 });
		const len = Number(req.headers.get('content-length') ?? 0);
		if (len > BODY_LIMIT) return new Response('too much', { status: 413, headers: cors });
		// The address, hashed with the secret and the day: enough to tell readers apart, never kept raw.
		const ip = req.headers.get('cf-connecting-ip') ?? 'local';
		const day = new Date().toISOString().slice(0, 10);
		const addr = await hmac(env.TOKEN_SECRET, `addr:${ip}:${day}`);
		const stone = env.STONE.get(env.STONE.idFromName(m[1]));
		const fwd = new Request(req.url, req);
		fwd.headers.set('x-addr', addr.slice(0, 24));
		const res = await stone.fetch(fwd);
		if (res.webSocket) return res;
		const out = new Response(res.body, res);
		for (const [k, v] of Object.entries(cors)) out.headers.set(k, v);
		return out;
	}
};

// ----- the stone -----

interface Pass {
	reader: string;
	/** When the reader arrived. */
	since: number;
	/** When this pass was signed. */
	at: number;
	addr: string;
}

/** Readers the stone remembers at once; past this, the quietest are forgotten (their wear stays). */
const MAX_READERS = 5000;

export class Stone extends DurableObject<Env> {
	private st: StoneState | null = null;
	private manifest: Manifest | null = null;
	private dirty = false;
	/** New readers per address this hour. */
	private arrivals = new Map<string, { at: number; n: number }>();
	/** Reports per address: a token bucket. */
	private buckets = new Map<string, { at: number; tokens: number }>();
	private broadcastTimer: ReturnType<typeof setTimeout> | null = null;
	/** This text's name, for its snapshot's file. */
	private name: string | null = null;
	private snapDirty = false;
	private snapAt = 0;

	constructor(ctx: DurableObjectState, env: Env) {
		super(ctx, env);
		ctx.blockConcurrencyWhile(async () => {
			this.st = (await ctx.storage.get<StoneState>('state')) ?? null;
			this.manifest = (await ctx.storage.get<Manifest>('manifest')) ?? null;
			this.name = (await ctx.storage.get<string>('name')) ?? null;
		});
	}

	private config(): StoneConfig {
		let rates = DEFAULT_RATES;
		try {
			if (this.env.RATES) rates = { ...DEFAULT_RATES, ...(JSON.parse(this.env.RATES) as Partial<Rates>) };
		} catch {
			// Keep the defaults.
		}
		return { rates, fastest: Math.max(1, Number(this.env.FASTEST ?? 360) || 360) };
	}

	async fetch(req: Request): Promise<Response> {
		const url = new URL(req.url);
		const what = url.pathname.split('/')[3] ?? '';
		this.name ??= url.pathname.split('/')[2] ?? null;
		const addr = req.headers.get('x-addr') ?? 'unknown';
		if (what === 'seed') return this.seed(req);
		if (what === 'stats') return this.stats(req);
		if (!this.st || !this.manifest) return json({ error: 'no text here yet' }, 404);
		if (what === '' && req.method === 'GET') return this.enter(addr);
		if (what === 'live') {
			if (req.headers.get('upgrade') !== 'websocket') return new Response('expected a socket', { status: 426 });
			const pass = await this.check(url.searchParams.get('t'), addr);
			const pair = new WebSocketPair();
			// A bad pass still gets a socket, closed at once with 4401: come in again.
			this.ctx.acceptWebSocket(pair[1]);
			if (!pass) pair[1].close(4401, 'pass');
			else {
				pair[1].serializeAttachment(pass);
				pair[1].send(JSON.stringify(viewOf(this.st, this.config())));
			}
			return new Response(null, { status: 101, webSocket: pair[0] });
		}
		if (what === 'report' && req.method === 'POST') {
			const pass = await this.check(req.headers.get('x-reader'), addr);
			if (!pass) return json({ error: 'pass' }, 401);
			if (!this.allow(addr)) return json({ error: 'slow down' }, 429);
			const body = await readLimited(req);
			if (body === null) return json({ error: 'too much' }, 413);
			this.take(pass, body);
			return json(viewOf(this.st, this.config()));
		}
		return json({ error: 'not here' }, 404);
	}

	/** A reader arrives: the text, and a pass. */
	private async enter(addr: string): Promise<Response> {
		const now = Date.now();
		const max = Number(this.env.READERS_PER_ADDRESS ?? 20) || 20;
		let a = this.arrivals.get(addr);
		if (!a || now - a.at > 3_600_000) this.arrivals.set(addr, (a = { at: now, n: 0 }));
		a.n++;
		// Past the limit, everyone new from this address is one reader.
		const reader = a.n > max ? `addr:${addr}` : crypto.randomUUID();
		const since = a.n > max ? (this.st!.readers[reader]?.since ?? now) : now;
		const pass = await this.sign({ reader, since, at: now, addr });
		return json({ view: viewOf(this.st!, this.config(), now), token: pass });
	}

	async webSocketMessage(ws: WebSocket, msg: string | ArrayBuffer) {
		const pass = ws.deserializeAttachment() as Pass | null;
		if (!pass || !this.st) return;
		if (typeof msg !== 'string' || msg.length > BODY_LIMIT) return;
		if (!this.allow(pass.addr)) return;
		this.take(pass, msg);
	}

	async webSocketClose(ws: WebSocket, code: number) {
		try {
			ws.close(code, 'bye');
		} catch {
			// Already closed.
		}
	}

	/** A report, checked and taken. Malformed reports are dropped without a word. */
	private take(pass: Pass, body: string) {
		if (!this.st || !this.manifest) return;
		const rep = parseReport(body, this.st);
		if (!rep) return;
		const v0 = this.st.version;
		const w0 = this.st.worn.join('\u0000');
		const now = Date.now();
		// The pass says when they arrived; the stone takes it from there.
		this.st.readers[pass.reader] ??= { since: pass.since, last: pass.since, hover: 0, press: 0, scroll: 0, visited: false };
		report(this.st, this.manifest, this.config(), pass.reader, now, rep);
		const ids = Object.keys(this.st.readers);
		if (ids.length > MAX_READERS) {
			ids.sort((a, b) => this.st!.readers[a].last - this.st!.readers[b].last);
			for (const k of ids.slice(0, ids.length - MAX_READERS)) delete this.st.readers[k];
		}
		this.dirty = true;
		void this.ctx.storage.getAlarm().then((t) => {
			if (t === null) return this.ctx.storage.setAlarm(Date.now() + SAVE_MS);
		});
		if (this.st.version !== v0 || this.st.worn.join('\u0000') !== w0) {
			this.broadcastSoon();
			this.snapDirty = true;
		}
	}

	/** The text as it now is, to its public file, if it changed and the last went out long enough ago. */
	private async snapshot(force = false) {
		const bucket = this.env.SNAPSHOTS;
		if (!bucket || !this.st || !this.name || (!this.snapDirty && !force)) return;
		const wait = this.snapAt + SNAPSHOT_MS - Date.now();
		if (wait > 0 && !force) {
			const t = await this.ctx.storage.getAlarm();
			if (t === null) await this.ctx.storage.setAlarm(Date.now() + wait);
			return;
		}
		this.snapDirty = false;
		this.snapAt = Date.now();
		const v = viewOf(this.st, this.config());
		await bucket.put(`${this.name}.json`, JSON.stringify({ worn: v.worn, version: v.version, rates: v.rates, lull: 1 }), {
			httpMetadata: { contentType: 'application/json', cacheControl: 'public, max-age=5' }
		});
	}

	/** Others' wear to every open page, at most four times a second. */
	private broadcastSoon() {
		if (this.broadcastTimer) return;
		this.broadcastTimer = setTimeout(() => {
			this.broadcastTimer = null;
			if (!this.st) return;
			const msg = JSON.stringify(viewOf(this.st, this.config()));
			for (const ws of this.ctx.getWebSockets()) {
				try {
					ws.send(msg);
				} catch {
					// Gone.
				}
			}
		}, 250);
	}

	async alarm() {
		if (this.dirty && this.st) {
			this.dirty = false;
			await this.ctx.storage.put('state', this.st);
		}
		await this.snapshot();
	}

	private allow(addr: string): boolean {
		const now = Date.now();
		const b = this.buckets.get(addr) ?? { at: now, tokens: BURST };
		b.tokens = Math.min(BURST, b.tokens + ((now - b.at) / 1000) * RATE);
		b.at = now;
		this.buckets.set(addr, b);
		if (b.tokens < 1) return false;
		b.tokens--;
		if (this.buckets.size > 10_000) this.buckets.clear();
		return true;
	}

	private async seed(req: Request): Promise<Response> {
		if (req.method !== 'POST' || !(await sameSecret(req.headers.get('authorization'), `Bearer ${this.env.SEED_KEY}`))) return json({ error: 'no' }, 403);
		if (this.st) return json({ error: 'already seeded' }, 409);
		const body = await readLimited(req, 4 * 1024 * 1024);
		if (!body) return json({ error: 'too much' }, 413);
		let seed: { worn: string[]; manifest: Manifest };
		try {
			seed = JSON.parse(body);
			if (!Array.isArray(seed.worn) || !seed.worn.every((w) => typeof w === 'string') || !seed.manifest?.chars) throw 0;
		} catch {
			return json({ error: 'expected { worn, manifest }' }, 400);
		}
		this.manifest = seed.manifest;
		this.st = seedStone(seed.worn, seed.manifest);
		this.name = new URL(req.url).pathname.split('/')[2];
		await this.ctx.storage.put({ manifest: this.manifest, state: this.st, name: this.name });
		await this.snapshot(true);
		return json({ seeded: this.st.worn.length, letters: this.st.attention.length });
	}

	private async stats(req: Request): Promise<Response> {
		if (!this.env.STATS_KEY || !(await sameSecret(req.headers.get('authorization'), `Bearer ${this.env.STATS_KEY}`))) return json({ error: 'no' }, 403);
		if (!this.st) return json({ error: 'no text here yet' }, 404);
		return json({
			visits: this.st.visits,
			readersNow: readersNow(this.st, Date.now()),
			readersLately: Object.keys(this.st.readers).length,
			attention: this.st.attention,
			gone: this.st.gone,
			worn: this.st.worn,
			version: this.st.version,
			life: this.st.life
		});
	}

	// ----- passes -----

	private async sign(p: Pass): Promise<string> {
		const body = btoa(JSON.stringify(p));
		return `${body}.${await hmac(this.env.TOKEN_SECRET, body)}`;
	}

	private async check(token: string | null, addr: string): Promise<Pass | null> {
		if (!token || token.length > 1024) return null;
		const [body, sig] = token.split('.');
		if (!body || !sig || !(await sameSecret(sig, await hmac(this.env.TOKEN_SECRET, body)))) return null;
		try {
			const p = JSON.parse(atob(body)) as Pass;
			if (p.addr !== addr || typeof p.at !== 'number' || Date.now() - p.at > PASS_HOURS * 3_600_000) return null;
			return p;
		} catch {
			return null;
		}
	}
}

// ----- small things -----

function json(v: unknown, status = 200): Response {
	return new Response(JSON.stringify(v), { status, headers: { 'content-type': 'application/json', 'cache-control': 'no-store' } });
}

async function hmac(secret: string, msg: string): Promise<string> {
	const key = await crypto.subtle.importKey('raw', new TextEncoder().encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
	const sig = await crypto.subtle.sign('HMAC', key, new TextEncoder().encode(msg));
	return btoa(String.fromCharCode(...new Uint8Array(sig))).replace(/[+/=]/g, (c) => ({ '+': '-', '/': '_', '=': '' })[c]!);
}

/** Compare secrets without telling, by timing, how much of a guess was right. */
async function sameSecret(a: string | null, b: string): Promise<boolean> {
	if (a === null) return false;
	const [x, y] = await Promise.all([a, b].map((s) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(s))));
	return crypto.subtle.timingSafeEqual(x, y);
}

async function readLimited(req: Request, limit = BODY_LIMIT): Promise<string | null> {
	const reader = req.body?.getReader();
	if (!reader) return '';
	const parts: Uint8Array[] = [];
	let n = 0;
	for (;;) {
		const { done, value } = await reader.read();
		if (done) break;
		n += value.byteLength;
		if (n > limit) return null;
		parts.push(value);
	}
	const all = new Uint8Array(n);
	let at = 0;
	for (const p of parts) {
		all.set(p, at);
		at += p.byteLength;
	}
	return new TextDecoder().decode(all);
}

/** A report, or null if it is not one: only finite numbers, known letters, and text the shape of the stone's. */
function parseReport(body: string, st: StoneState): StoneReport | null {
	let r: StoneReport;
	try {
		r = JSON.parse(body);
	} catch {
		return null;
	}
	if (!r || typeof r !== 'object' || typeof r.version !== 'number' || !r.attention || typeof r.attention !== 'object') return null;
	const n = st.attention.length;
	const letters: Record<number, number[]> = {};
	const src = r.attention.letters;
	if (!src || typeof src !== 'object') return null;
	let count = 0;
	for (const k in src) {
		const i = Number(k);
		const v = src[i];
		if (!Number.isInteger(i) || i < 0 || i >= n || !Array.isArray(v) || v.length > 4) return null;
		if (++count > n) return null;
		letters[i] = v.map((x) => (typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : 0));
	}
	let worn: string[] | null = null;
	if (r.worn != null) {
		if (!Array.isArray(r.worn) || r.worn.length !== st.worn.length) return null;
		if (!r.worn.every((w, k) => typeof w === 'string' && w.length <= st.worn[k].length * 4 + 64)) return null;
		worn = r.worn;
	}
	return { attention: { visit: r.attention.visit === true, letters }, worn, version: r.version };
}
