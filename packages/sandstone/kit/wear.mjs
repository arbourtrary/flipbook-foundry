#!/usr/bin/env node
// Wears a built site, so that what has gone is gone from the page itself.
//
//   node sandstone/wear.mjs dist                    wear every page in dist
//   node sandstone/wear.mjs site dist               the same, leaving site as it is
//   node sandstone/wear.mjs page.html alone.html    one page, as a single file that works anywhere
//   … --date 2027-06-01                             see how it will be on a day to come
//
// Run it after each build, and build once a day. See README.md.

import { letter, aged, goneFrom, NOT_TEXT } from './sandstone.js';

/** @typedef {import('./sandstone.js').Manifest} Manifest */

const DAY = 86_400_000;

// ----- wearing text -----

/** A random number, 0–1, that is always the same for `n`. @param {number} n */
const chance = (n) => {
	let h = Math.imul(n ^ 0x5bd1e995, 0x9e3779b1);
	h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
	return ((h ^ (h >>> 13)) >>> 0) / 2 ** 32;
};
/** A smooth, uneven swell, 0–1, along `x`. @param {number} x @param {number} seed */
const swell = (x, seed) => {
	const n = Math.floor(x);
	const f = (x - n) ** 2 * (3 - 2 * (x - n));
	return chance(n * 2 + seed) * (1 - f) + chance(n * 2 + 2 + seed) * f;
};

/**
 * Sand where letters were. Its width is theirs to the nearest quarter em,
 * since an exact width can give a word away. Its dunes have nothing to do
 * with the letters: they follow only from how far along the text they are.
 * @param {number} width in font units @param {{ x: number, off: number }} pen @param {Manifest} m
 */
function sand(width, pen, m) {
	if (!m.sand) throw new Error('This font has no sand: bake it again.');
	const { tiles, levels } = m.sand;
	const k = Math.round(Math.log2((m.upm ?? 1000) / 8));
	const cells = 2 * Math.max(1, Math.round((width + pen.off) / 2 ** (k + 1)));
	pen.off += width - cells * 2 ** k;
	let out = '';
	let since = 0;
	for (let c = 0; c < cells; c++, pen.x++) {
		const dune = 1 + 13 * swell(pen.x / 19, 0) ** 2 * (0.45 + 0.55 * swell(pen.x / 6, 1));
		// It thins out at both ends.
		const height = Math.min(dune, 1 + Math.min(c, cells - 1 - c));
		const strips = tiles[levels.findLastIndex((h) => h <= Math.round(height))];
		// One strip or two halves, so level sand never repeats in step.
		out += chance(pen.x) < 0.5 ? String.fromCodePoint(strips[k]) : String.fromCodePoint(strips[k - 1], strips[k - 1]);
		// A line may break in the hollows, not where the words did.
		if (++since > 7 && height < 2.5 && c < cells - 1) {
			out += '\u200b';
			since = 0;
		}
	}
	return out;
}

/**
 * Texts in reading order, worn. `life(i)` is how worn letter `i` is, 0–1.
 * A letter that is all gone leaves the text for good, and so do the spaces
 * between two of them.
 * @param {string[]} texts @param {Manifest} m @param {(i: number) => number} life
 */
export function wearText(texts, m, life) {
	const pen = { x: 0, off: 0 };
	/** @type {number[]} */
	const gone = [];
	let i = 0;
	const worn = texts.map((text) => {
		let out = '';
		let width = 0;
		let space = '';
		const settle = () => {
			if (width) out += sand(width, pen, m);
			out += space;
			width = 0;
			space = '';
		};
		for (const c of text) {
			const is = letter(c, m);
			if (is) {
				const frame = Math.max(is.frame, Math.floor(life(i) * (is.frames.length - 1) + 1e-9));
				if (frame >= is.frames.length - 1) {
					if (width && space) width += m.advances?.[' '] ?? (m.upm ?? 1000) / 4;
					else out += space;
					space = '';
					width += m.advances?.[is.ch] ?? (m.upm ?? 1000) / 2;
					gone.push(i);
				} else {
					settle();
					out += String.fromCodePoint(is.frames[frame]);
				}
				i++;
			} else if (/\s/.test(c)) space += c;
			else {
				settle();
				out += c;
			}
		}
		settle();
		return out;
	});
	return { worn, gone, letters: i };
}

/** @param {number[]} is */
const ranges = (is) => {
	/** @type {[number, number][]} */
	const out = [];
	for (const i of is) {
		const last = out[out.length - 1];
		if (last && last[1] === i - 1) last[1] = i;
		else out.push([i, i]);
	}
	return out.map(([a, b]) => (a === b ? a : `${a}-${b}`)).join();
};

// ----- finding it in a page -----

const TOKEN = new RegExp(`<!--[\\s\\S]*?-->|<(${NOT_TEXT.join('|')}|title)\\b[\\s\\S]*?</\\1\\s*>|<(/?)([a-z][^\\s/>]*)((?:"[^"]*"|'[^']*'|[^'">])*)>|[^<]+|<`, 'gi');
const VOID = new Set('area base br col embed hr img input link meta source track wbr'.split(' '));
/** Tags that close an open <p>, whose own closing tag HTML lets you leave out. */
const BLOCK = new Set('address article aside blockquote details div dl fieldset figure footer form h1 h2 h3 h4 h5 h6 header hr main nav ol p pre section table ul'.split(' '));
/** @type {Record<string, string>} */
const NAMED = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', shy: '­', mdash: '—', ndash: '–', hellip: '…', lsquo: '‘', rsquo: '’', ldquo: '“', rdquo: '”', middot: '·', copy: '©', eacute: 'é' };

/** @param {string} s */
const decode = (s) =>
	s.replace(/&(#x[0-9a-f]+|#\d+|[a-z][a-z0-9]*);/gi, (all, e) => {
		if (e[0] === '#') return String.fromCodePoint(/^#x/i.test(e) ? parseInt(e.slice(2), 16) : Number(e.slice(1)));
		if (e in NAMED) return NAMED[e];
		throw new Error(`Write ${all} as the character itself.`);
	});
/** @param {string} s */
const encode = (s) => s.replace(/[&<>]/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;' })[c] ?? c);

/**
 * Every data-wear element in a page and the text it wears, as the browser finds them.
 * @param {string} html
 */
function blocksIn(html) {
	/** @typedef {{ data: Record<string, string>, insert: number, texts: { start: number, end: number, text: string }[] }} Block */
	/** @type {Block[]} */
	const blocks = [];
	/** @type {{ tag: string, block: Block | null }[]} */
	const open = [];
	for (const t of html.matchAll(TOKEN)) {
		const [all, , close, name, attrs = ''] = t;
		const block = open[open.length - 1]?.block ?? null;
		if (name) {
			const tag = name.toLowerCase();
			if (close) {
				const k = open.findLastIndex((o) => o.tag === tag);
				if (k >= 0) open.length = k;
				continue;
			}
			if (BLOCK.has(tag) && open[open.length - 1]?.tag === 'p') open.pop();
			if (tag === 'li' && open[open.length - 1]?.tag === 'li') open.pop();
			/** @type {Record<string, string>} */
			const data = {};
			for (const [, k, a, b, c] of attrs.matchAll(/\sdata-([a-z]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+)))?/gi)) data[k.toLowerCase()] = decode(a ?? b ?? c ?? '');
			let own = open[open.length - 1]?.block ?? null;
			if ('wear' in data) blocks.push((own = { data, insert: t.index + 1 + name.length, texts: [] }));
			if (!VOID.has(tag) && !attrs.endsWith('/')) open.push({ tag, block: own });
		} else if (block && all[0] !== '<' && decode(all).trim()) block.texts.push({ start: t.index, end: t.index + all.length, text: decode(all) });
	}
	return blocks;
}

/** @param {string} url @returns {Promise<number[]>} */
async function ask(url) {
	const r = await fetch(url).catch((e) => Promise.reject(new Error(`${url} cannot be reached (${e.cause?.code ?? e.message}).`)));
	if (!r.ok) throw new Error(`${url} answered ${r.status}: ${await r.text()}`);
	return r.json();
}

/**
 * A page as it is at a moment in time. Text that wears for one reader only
 * is left whole: each reader's browser wears that.
 * @param {string} html
 * @param {Manifest} m
 * @param {{ now?: number, wearOf?: (url: string) => Promise<number[]> }} [options]
 */
export async function wearHtml(html, m, { now = Date.now(), wearOf = ask } = {}) {
	/** @type {{ start: number, end: number, text: string }[]} */
	const edits = [];
	/** @type {{ name: string, letters: number, left: number, shared: boolean, never: string, phrases: string[] }[]} */
	const report = [];
	for (const { data, insert, texts } of blocksIn(html)) {
		if ('gone' in data) throw new Error('This page is worn already. Build the site again first.');
		const byTime = (data.wear || 'touch').includes('time') && 'from' in data;
		if (byTime && Number.isNaN(Date.parse(data.from))) throw new Error(`data-from="${data.from}" is not a date. Write it like 2026-12-23.`);
		if (!byTime && !data.shared) continue;
		const whole = texts.map((x) => x.text);
		const count = wearText(whole, m, () => 0).letters;
		const set = `Set "letters": ${count} for this text in server/wrangler.jsonc and deploy it.`;
		const touched = data.shared ? await wearOf(data.shared).catch((e) => Promise.reject(new Error(`${e.message} ${set}`))) : [];
		if (data.shared && touched.length !== count) throw new Error(`${data.shared} counts ${touched.length} letters, but the page has ${count}. ${set}`);
		const t = byTime ? (now - Date.parse(data.from)) / (Number(data.days || 365) * DAY) : 0;
		const { worn, gone, letters } = wearText(whole, m, (i) => Math.min(1, (byTime ? aged(i, t) : 0) + (touched[i] ?? 0)));
		worn.forEach((w, k) => edits.push({ ...texts[k], text: encode(w) }));
		if (gone.length) edits.push({ start: insert, end: insert, text: ` data-gone="${ranges(gone)}"` });
		report.push({
			name: data.shared || texts[0]?.text.trim().slice(0, 40) || '(empty)',
			letters,
			left: letters - gone.length,
			shared: !!data.shared,
			never: [...new Set(whole.join(''))].filter((c) => /\S/.test(c) && !letter(c, m)).join(''),
			phrases: (whole.join(' ').match(/[\p{L}\p{N} ,]{24,}/gu) ?? []).map((p) => p.trim()).filter((p) => p.length > 23)
		});
	}
	edits.sort((a, b) => b.start - a.start);
	// The rest of the page, to look for the words in.
	let outside = html;
	for (const e of edits) {
		html = html.slice(0, e.start) + e.text + html.slice(e.end);
		outside = outside.slice(0, e.start) + outside.slice(e.end);
	}
	return { html, outside, report };
}

// ----- one page as one file -----

/**
 * A page with the font, its data and the script inside it: nothing to fetch.
 * @param {string} html @param {Manifest} m
 * @param {{ css: string, script: string, font: (file: string) => string }} parts
 */
export function inOneFile(html, m, { css, script, font }) {
	// Only the parts of the font these letters pass through.
	const used = new Set(m.sand?.tiles.flat());
	for (const c of new Set(decodeAll(html))) {
		used.add(/** @type {number} */ (c.codePointAt(0)));
		for (const cp of letter(c, m)?.frames ?? []) used.add(cp);
	}
	const inside = css.replace(/@font-face\s*{[^}]*}\s*/g, (face) => {
		const spans = [...face.matchAll(/U\+([0-9A-F]+)(?:-([0-9A-F]+))?/gi)].map(([, a, b]) => [parseInt(a, 16), parseInt(b ?? a, 16)]);
		if (![...used].some((cp) => spans.some(([a, b]) => cp >= a && cp <= b))) return '';
		return face.replace(/url\('([^']+)'\)/, (_, file) => `url('${font(file)}')`);
	});
	let found = 0;
	const out = html
		.replace(/<link\b[^>]*sandstone\.css[^>]*>/i, () => (found++, `<style>\n${inside}</style>`))
		.replace(/<script\b[^>]*sandstone\.js[^>]*>\s*<\/script>/i, () => (found++, `<script type="application/json" id="sandstone">${JSON.stringify(m)}</script>\n<script type="module">\n${script}</script>`));
	if (found !== 2) throw new Error('The page needs the two sandstone tags in README.md.');
	return out;
}
/** @param {string} html */
const decodeAll = (html) => html.replace(/&[^;\s]+;/g, (e) => { try { return decode(e); } catch { return ''; } });

// ----- the command -----

/** @param {string[]} args */
async function main(args) {
	const { readFile, writeFile, readdir, cp } = await import('node:fs/promises');
	const { readFileSync } = await import('node:fs');
	const { join, dirname } = await import('node:path');
	const { fileURLToPath } = await import('node:url');
	const here = dirname(fileURLToPath(import.meta.url));

	const d = args.indexOf('--date');
	const now = d >= 0 ? Date.parse(args.splice(d, 2)[1]) : Date.now();
	const [from, to] = args;
	if (!from || Number.isNaN(now)) throw new Error('Usage: node sandstone/wear.mjs <site folder or page> [output] [--date 2027-06-01]');
	/** @type {Manifest} */
	const m = JSON.parse(await readFile(join(here, 'manifest.json'), 'utf8'));

	/** @param {string} file @param {Awaited<ReturnType<typeof wearHtml>>['report']} report */
	const say = (file, report) => {
		for (const r of report) {
			console.log(`${file}: ${r.left} of ${r.letters} letters left in ${r.shared ? r.name : `“${r.name}…”`}`);
			if (r.never) console.warn(`  These never wear, because the font lacks them: ${r.never}`);
		}
	};

	if (from.endsWith('.html')) {
		if (!to) throw new Error('Say where to write it: node sandstone/wear.mjs page.html alone.html');
		const { html, report } = await wearHtml(await readFile(from, 'utf8'), m, { now });
		const css = await readFile(join(here, 'sandstone.css'), 'utf8');
		const script = await readFile(join(here, 'sandstone.js'), 'utf8');
		const font = (/** @type {string} */ file) => `data:font/${file.split('.').pop()};base64,${readFileSync(join(here, file)).toString('base64')}`;
		await writeFile(to, inOneFile(html, m, { css, script, font }));
		return say(to, report);
	}

	if (to) await cp(from, to, { recursive: true });
	const dir = to ?? from;
	const files = (await readdir(dir, { recursive: true })).filter((f) => !/(^|[\\/])(node_modules|sandstone)[\\/]/.test(f));
	/** @type {Map<string, Awaited<ReturnType<typeof wearHtml>>>} */
	const pages = new Map();
	for (const file of files.filter((f) => f.endsWith('.html'))) {
		const page = await wearHtml(await readFile(join(dir, file), 'utf8'), m, { now }).catch((e) => Promise.reject(new Error(`${file}: ${e.message}`)));
		if (page.report.length) pages.set(file, page);
	}
	// Written only once every page is ready: a failure leaves the site as it was.
	for (const [file, { html, report }] of pages) {
		await writeFile(join(dir, file), html);
		say(file, report);
	}
	if (!pages.size) console.log('No text here wears for everyone. Only data-shared and data-from do.');

	// The words may be elsewhere in the site: a feed, or a framework's own copy.
	const phrases = [...pages.values()].flatMap((p) => p.report.flatMap((r) => r.phrases));
	for (const file of files.filter((f) => /\.(html|js|mjs|json|xml|txt|md)$/.test(f))) {
		const text = decodeAll(pages.get(file)?.outside ?? (await readFile(join(dir, file), 'utf8')));
		const p = phrases.find((x) => text.includes(x));
		if (p) console.warn(`${file} still has the words in full: “${p.slice(0, 40)}…”. Take them out, or they can always be read there.`);
	}
}

if (globalThis.process?.argv?.[1]?.endsWith('wear.mjs'))
	main(process.argv.slice(2)).catch((e) => {
		console.error(e.message);
		process.exitCode = 1;
	});
