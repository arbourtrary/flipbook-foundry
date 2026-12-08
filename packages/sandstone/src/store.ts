// Where wear lives. A store is four small functions, so wear can be kept
// for one reader (localStorage), for nobody (memory), or for everyone (any
// server or database you like: bring your own store).
//
// Wear only grows, so stores trade deltas: each save carries how much this
// reader wore each letter since the last save, plus the whole state for
// stores that just keep a snapshot. A shared store adds the deltas up
// (wear[i] += delta[i], capped at the last frame) and so never loses one
// reader's wear to another's. After 10,000 visitors the text is what
// 10,000 visitors made of it.

/** Wear on every letter of one text, in reading order, in frames. */
export interface Wear {
	/** Which text this is (see `textId`), so wear never lands on other words. */
	text: string;
	wear: number[];
	/** How many visits wore it, where the store counts them. */
	visits?: number;
}

export interface WearSave {
	text: string;
	/** Frames added per letter since the last save. */
	delta: number[];
	/** Visits since the last save (1 on a page's first save, else 0). */
	visits: number;
	/** The whole state as this reader sees it. */
	state: Wear;
}

export interface WearStore {
	load(text: string): Wear | null | undefined | Promise<Wear | null | undefined>;
	save(s: WearSave): void | Promise<void>;
	/** Push others' wear as it arrives (a socket, a realtime channel, polling). */
	subscribe?(text: string, fn: (w: Wear) => void): () => void;
	clear?(text: string): void | Promise<void>;
}

/** Add a save to a stored state: the one rule a shared store needs. */
export function accumulate(prev: Wear | null | undefined, s: WearSave): Wear {
	const wear = prev?.text === s.text ? prev.wear.slice() : [];
	for (let i = 0; i < s.delta.length; i++) wear[i] = (wear[i] ?? 0) + (s.delta[i] ?? 0);
	for (let i = 0; i < s.state.wear.length; i++) wear[i] = Math.max(wear[i] ?? 0, s.state.wear[i] ?? 0);
	return { text: s.text, wear, visits: (prev?.text === s.text ? (prev.visits ?? 0) : 0) + s.visits };
}

/** Kept in this browser only: the text wears for one reader. */
export function localStore(prefix = 'sandstone:'): WearStore {
	const key = (t: string) => prefix + t;
	const read = (t: string): Wear | null => {
		try {
			const s = localStorage.getItem(key(t));
			return s ? (JSON.parse(s) as Wear) : null;
		} catch {
			return null;
		}
	};
	return {
		load: read,
		save(s) {
			try {
				localStorage.setItem(key(s.text), JSON.stringify(accumulate(read(s.text), s)));
			} catch {
				// Full or forbidden: wear stays for this visit only.
			}
		},
		subscribe(t, fn) {
			// Other tabs of the same reader.
			const on = (e: StorageEvent) => {
				if (e.key === key(t) && e.newValue) fn(JSON.parse(e.newValue) as Wear);
			};
			window.addEventListener('storage', on);
			return () => window.removeEventListener('storage', on);
		},
		clear(t) {
			try {
				localStorage.removeItem(key(t));
			} catch {
				// Nothing to clear.
			}
		}
	};
}

/** Kept nowhere: every visit starts from whole stone. */
export function memoryStore(): WearStore {
	const m = new Map<string, Wear>();
	return {
		load: (t) => m.get(t) ?? null,
		save: (s) => void m.set(s.text, accumulate(m.get(s.text), s)),
		clear: (t) => void m.delete(t)
	};
}

/**
 * Shared through a server: GET `${url}/${text}` returns a `Wear`, POST
 * `${url}/${text}` takes a `WearSave` (add it with `accumulate`). Polls for
 * others' wear every `poll` ms (0 for never).
 */
export function httpStore(url: string, { poll = 15000, headers = {} as Record<string, string> } = {}): WearStore {
	const at = (t: string) => `${url.replace(/\/$/, '')}/${encodeURIComponent(t)}`;
	const get = async (t: string): Promise<Wear | null> => {
		const r = await fetch(at(t), { headers });
		return r.ok ? ((await r.json()) as Wear) : null;
	};
	return {
		load: get,
		async save(s) {
			const r = await fetch(at(s.text), {
				method: 'POST',
				headers: { 'content-type': 'application/json', ...headers },
				body: JSON.stringify(s),
				keepalive: true
			});
			if (!r.ok) throw new Error(`wear not saved: ${r.status}`);
		},
		subscribe(t, fn) {
			if (!poll) return () => undefined;
			const id = setInterval(() => void get(t).then((w) => w && fn(w), () => undefined), poll);
			return () => clearInterval(id);
		}
	};
}
