// Shares touches between readers, so that everyone wears the same text away.
// It keeps one number per letter, which only goes up. It never sees the words.
//
//   GET  /<name>   how worn each letter is: [0, 0.31, 1, …]
//   POST /<name>   the letters a reader touched: [[letter, amount], …]; answers as GET does

const DAY = 86_400_000;
/** The longest list of touches it will read, in characters. */
const LIMIT = 200_000;

/**
 * Add touches to a text, no faster than would wear all of it away in `days`,
 * however many readers or bots send them. That limit is the whole defence:
 * the most anyone can do is use up a day's wear.
 * @param {{ wear: number[], left: number, at: number } | undefined} state
 * @param {unknown} touches
 * @param {{ letters: number, days: number }} text
 * @param {number} now
 */
export function take(state, touches, { letters, days }, now) {
	// The first day's wear is there from the start, so spread the rest over one day more.
	const perDay = letters / (days + 1);
	const { wear, left, at } = state ?? { wear: [], left: perDay, at: now };
	// The text may have been edited since.
	while (wear.length < letters) wear.push(0);
	wear.length = letters;
	let room = Math.min(perDay, left + (Math.max(0, now - at) / DAY) * perDay);
	for (const touch of Array.isArray(touches) ? touches : []) {
		const [i, amount] = Array.isArray(touch) ? touch : [];
		if (!Number.isInteger(i) || i < 0 || i >= letters || !(amount > 0)) continue;
		const a = Math.min(amount, 1 - wear[i], room);
		wear[i] += a;
		room -= a;
	}
	return { wear, left: room, at: now };
}

/** @param {unknown} body @param {number} [status] */
const answer = (body, status = 200) =>
	Response.json(body, { status, headers: { 'access-control-allow-origin': '*', 'cache-control': 'no-store' } });

export default {
	/**
	 * @param {Request} req
	 * @param {{ TEXTS: Record<string, { letters: number, days: number }>, WEAR: any }} env
	 */
	async fetch(req, env) {
		const name = new URL(req.url).pathname.slice(1);
		if (!Object.hasOwn(env.TEXTS, name)) return answer('No text of that name. Add it to TEXTS in wrangler.jsonc.', 404);
		if (req.method !== 'GET' && req.method !== 'POST') return answer('GET or POST', 405);
		if (Number(req.headers.get('content-length')) > LIMIT) return answer('Too long', 413);
		return env.WEAR.get(env.WEAR.idFromName(name)).fetch(req);
	},

	/**
	 * Once a day, ask the site's host to build it again, so that what wore
	 * away leaves the page. DEPLOY_HOOK is the address the host gives you.
	 * @param {unknown} _
	 * @param {{ DEPLOY_HOOK?: string }} env
	 */
	async scheduled(_, env) {
		if (!env.DEPLOY_HOOK) return;
		const r = await fetch(env.DEPLOY_HOOK, { method: 'POST' });
		if (!r.ok) throw new Error(`The deploy hook answered ${r.status}`);
	}
};

/** One text's numbers. Cloudflare runs one of these per name, so touches never race. */
export class Wear {
	/** @param {any} ctx @param {any} env */
	constructor(ctx, env) {
		this.ctx = ctx;
		this.env = env;
	}

	/** @param {Request} req */
	async fetch(req) {
		let touches = null;
		if (req.method === 'POST') {
			const body = await req.text();
			if (body.length > LIMIT) return answer('Too long', 413);
			try {
				touches = JSON.parse(body);
			} catch {
				return answer('Not JSON', 400);
			}
		}
		const text = this.env.TEXTS[new URL(req.url).pathname.slice(1)];
		const before = await this.ctx.storage.get('state');
		const state = take(before, touches, text, Date.now());
		if (touches) await this.ctx.storage.put('state', state);
		return answer(state.wear.map((w) => Math.floor(w * 1000) / 1000));
	}
}
