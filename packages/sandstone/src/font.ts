// Weathered frames → fonts.
//
// Frame 0 of every character keeps the character's own codepoint, so the
// font installs and types like any other. Later frames live in Plane 15
// private use (U+F0000…). Identical outlines are stored once: that is what
// makes the shared mounds at the end one glyph for many letters. The web
// build is split into chunks with unicode-range, so a page downloads only
// the letters it shows, and the mounds once. Fonts are TrueType: see
// sfnt.ts for why not CFF.

import { writeTTF, type SfntGlyph } from './sfnt';
import { contourKey, type Contour } from './trace';
import type { PathCommand } from './raster';

export const PUA = 0xf0000;

export interface Frame {
	contours: Contour[];
	advance: number;
	/** Exact outline to use instead of the contours (frame 0: the font's own curves). */
	cmds?: PathCommand[];
}

export interface CharFrames {
	ch: string;
	frames: Frame[];
}

export interface FontMeta {
	family: string;
	upm: number;
	ascender: number;
	descender: number;
	/** Name-table strings carried over from the source font. */
	copyright?: string;
	license?: string;
}

export interface Manifest {
	family: string;
	/** Every character's codepoint per frame; frame 0 is the character itself. */
	chars: Record<string, number[]>;
	/** Codepoint ranges of the mounds shared by several characters. */
	shared: [number, number];
	/** Units per em. */
	upm?: number;
	/** Every character's advance in font units (the same in all its frames). */
	advances?: Record<string, number>;
	/**
	 * Drift tiles for irreversible erosion: tiles[k] is a strip of sand
	 * 2^k units wide. A fused line is spelt from them (see ruin.ts), so all
	 * it keeps of its words is how wide they were.
	 */
	tiles?: number[];
}

/** Widths of the drift tiles, 2^0 … 2^TILE_MAX units (glyph coordinates are 16-bit). */
export const TILE_MAX = 14;

/**
 * A drift tile: a low strip of sand on the baseline, 2^k units wide. Wide
 * tiles swell gently, in whole swells, so they meet their neighbours at the
 * same height whatever order they come in.
 */
function tile(k: number, upm: number): Contour[] {
	const w = 2 ** k;
	const h = Math.max(1, Math.round(upm * 0.034));
	if (w < upm * 0.25) return [[0, 0, w, 0, w, h, 0, h]];
	const swells = Math.max(1, Math.round(w / (upm * 0.9)));
	// Each swell its own height, the same in every font: nothing to read.
	const height = (i: number) => {
		let x = Math.imul((k * 131 + i + 1) ^ 0x5bd1e995, 2654435761) >>> 0;
		x = (x ^ (x >>> 15)) >>> 0;
		return upm * (0.012 + 0.03 * ((x % 1000) / 1000));
	};
	const steps = Math.max(8, Math.round(w / (upm / 40)));
	const c: number[] = [0, 0, w, 0];
	for (let i = steps; i >= 0; i--) {
		const x = (i / steps) * w;
		const u = (x / w) * swells;
		const s = Math.min(swells - 1, Math.floor(u));
		c.push(Math.round(x), Math.round(h + height(s) * Math.sin(Math.PI * (u - s)) ** 2));
	}
	return [c];
}

export interface Built {
	/** The whole font, TrueType. */
	font: ArrayBuffer;
	chunks: { file: string; bytes: ArrayBuffer; range: [number, number][] }[];
	css: string;
	manifest: Manifest;
	glyphs: number;
}

interface Shape {
	key: string;
	advance: number;
	contours: Contour[];
	users: Set<string>;
	cp: number;
	cmds?: PathCommand[];
}

function makeFont(meta: FontMeta, glyphs: SfntGlyph[], style = 'Regular') {
	return writeTTF({ ...meta, style, designer: 'Flipbook Foundry sandstone weathering' }, glyphs);
}

const hex = (n: number) => n.toString(16).toUpperCase();
const slug = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'sandstone';

export function buildFonts(meta: FontMeta, chars: CharFrames[]): Built {
	const shapes = new Map<string, Shape>();
	const frameKeys: Record<string, string[]> = {};
	for (const cf of chars) {
		frameKeys[cf.ch] = [];
		cf.frames.forEach((fr, f) => {
			const contours = fr.contours;
			// Frame 0 is the character itself and never shared.
			const key = f === 0 ? `0:${cf.ch}` : `${Math.round(fr.advance)}:${contourKey(contours)}`;
			let s = shapes.get(key);
			if (!s) shapes.set(key, (s = { key, advance: fr.advance, contours: fr.cmds ? [] : contours, users: new Set(), cp: 0, cmds: fr.cmds }));
			s.users.add(cf.ch);
			frameKeys[cf.ch].push(key);
		});
	}
	// Codepoints: each character's own frames in one run, then the shared ones.
	let next = PUA;
	const own = new Map<string, [number, number]>();
	for (const cf of chars) {
		const start = next;
		for (const key of frameKeys[cf.ch]) {
			const s = shapes.get(key)!;
			if (s.cp || s.users.size > 1) continue;
			s.cp = key.startsWith('0:') ? cf.ch.codePointAt(0)! : next++;
		}
		if (next > start) own.set(cf.ch, [start, next - 1]);
	}
	const sharedStart = next;
	for (const s of shapes.values()) if (!s.cp) s.cp = next++;
	// The drift tiles come last in the shared range, so they load with the mounds.
	const tiles: number[] = [];
	for (let k = 0; k <= TILE_MAX; k++) {
		const key = `tile:${k}`;
		shapes.set(key, { key, advance: 2 ** k, contours: tile(k, meta.upm), users: new Set(), cp: next });
		tiles.push(next++);
	}
	const shared: [number, number] = [sharedStart, next - 1];

	const manifest: Manifest = {
		family: meta.family,
		chars: Object.fromEntries(chars.map((cf) => [cf.ch, frameKeys[cf.ch].map((k) => shapes.get(k)!.cp)])),
		shared,
		upm: meta.upm,
		advances: Object.fromEntries(chars.map((cf) => [cf.ch, Math.round(cf.frames[0].advance)])),
		tiles
	};
	const glyphOf = (s: Shape): SfntGlyph => ({ cp: s.cp, advance: s.advance, contours: s.contours, cmds: s.cmds });
	const all = [...shapes.values()].sort((a, b) => a.cp - b.cp);
	const font = makeFont(meta, all.map(glyphOf));

	const name = slug(meta.family);
	const chunks: Built['chunks'] = [];
	const base = all.filter((s) => s.cp < PUA);
	if (base.length)
		chunks.push({
			file: `${name}-base.ttf`,
			bytes: makeFont(meta, base.map(glyphOf)),
			range: base.map((s) => [s.cp, s.cp] as [number, number])
		});
	for (const cf of chars) {
		const r = own.get(cf.ch);
		if (!r) continue;
		const list = all.filter((s) => s.cp >= r[0] && s.cp <= r[1]);
		chunks.push({ file: `${name}-${hex(cf.ch.codePointAt(0)!)}.ttf`, bytes: makeFont(meta, list.map(glyphOf)), range: [r] });
	}
	if (shared[1] >= shared[0]) {
		const list = all.filter((s) => s.cp >= shared[0]);
		chunks.push({ file: `${name}-mounds.ttf`, bytes: makeFont(meta, list.map(glyphOf)), range: [shared] });
	}
	const css = chunks
		.map((c) => {
			const ranges = mergeRanges(c.range)
				.map(([a, b]) => (a === b ? `U+${hex(a)}` : `U+${hex(a)}-${hex(b)}`))
				.join(', ');
			return `@font-face {\n\tfont-family: '${meta.family}';\n\tsrc: url('./fonts/${c.file}') format('truetype');\n\tunicode-range: ${ranges};\n\tfont-display: block;\n}`;
		})
		.join('\n');
	return { font, chunks, css, manifest, glyphs: all.length };
}

function mergeRanges(rs: [number, number][]): [number, number][] {
	const s = [...rs].sort((a, b) => a[0] - b[0]);
	const out: [number, number][] = [];
	for (const r of s) {
		const last = out[out.length - 1];
		if (last && r[0] <= last[1] + 1) last[1] = Math.max(last[1], r[1]);
		else out.push([r[0], r[1]]);
	}
	return out;
}
