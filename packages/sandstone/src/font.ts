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
import { GRAINS, grainShapes } from './grains';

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
	/** Codepoints of the loose grains of sand. */
	grains?: number[];
	/** Every character's advance in font units (the same in all its frames). */
	advances?: Record<string, number>;
	/** What stands where letters have gone (see kit/wear.mjs). */
	sand?: SandTiles;
}

export interface SandTiles {
	/** Width in font units of one column of sand. */
	s: number;
	/** Heights in grains; levels[0] is 0, bare ground. */
	levels: number[];
	/** tiles[l][k]: a strip of sand at levels[l], 2^k units wide. */
	tiles: number[][];
	/** wide[l]: variants of the widest strip at levels[l]. */
	wide: number[][];
}

/** A drift tile's outline: a strip of sand `width` units wide at a level (see bake.ts). */
export interface TileShape {
	width: number;
	level: number;
	/** 0 for the one tile of each width and level; 1… for further variants of the widest. */
	variant: number;
	contours: Contour[];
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

/**
 * @param tiles drift tiles 2^0 … 2^top units wide, then further variants
 *              of the widest
 */
export function buildFonts(meta: FontMeta, chars: CharFrames[], tiles: TileShape[] = [], levels: number[] = [], grainWidth = 0): Built {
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
	const grid: number[][] = levels.map(() => []);
	const wide: number[][] = levels.map(() => []);
	for (const t of tiles) {
		const key = `tile:${t.level}:${t.width}:${t.variant}`;
		shapes.set(key, { key, advance: t.width, contours: t.contours, users: new Set(), cp: next });
		if (t.variant) wide[t.level].push(next);
		else grid[t.level][Math.log2(t.width)] = next;
		next++;
	}
	for (let l = 0; l < levels.length; l++) if (grid[l].length) wide[l].unshift(grid[l][grid[l].length - 1]);
	const shared: [number, number] = [sharedStart, next - 1];
	// Loose grains travel with the plain letters.
	for (const g of grainShapes(meta.upm)) shapes.set(`grain:${g.cp}`, { ...g, key: `grain:${g.cp}`, users: new Set() });

	const manifest: Manifest = {
		family: meta.family,
		chars: Object.fromEntries(chars.map((cf) => [cf.ch, frameKeys[cf.ch].map((k) => shapes.get(k)!.cp)])),
		shared,
		grains: GRAINS,
		upm: meta.upm,
		advances: Object.fromEntries(chars.map((cf) => [cf.ch, Math.round(cf.frames[0].advance)])),
		...(tiles.length ? { sand: { s: grainWidth, levels, tiles: grid, wide } } : {})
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
	const faces = chunks
		.map((c) => {
			const ranges = mergeRanges(c.range)
				.map(([a, b]) => (a === b ? `U+${hex(a)}` : `U+${hex(a)}-${hex(b)}`))
				.join(', ');
			return `@font-face {\n\tfont-family: '${meta.family}';\n\tsrc: url('./fonts/${c.file}') format('truetype');\n\tunicode-range: ${ranges};\n\tfont-display: block;\n}`;
		})
		.join('\n');
	return { font, chunks, css: `${faces}\n${pageStyles(meta.family)}`, manifest, glyphs: all.length };
}

/** What any element with data-wear needs. */
export const pageStyles = (family: string) => `
[data-wear] {
	font-family: '${family}';
}
/* A finger rubs sideways and still scrolls up and down. */
[data-wear~='touch'] {
	touch-action: pan-y pinch-zoom;
}
/* Hidden until it is as worn as it should be, so the whole text never flashes. If the script fails, it shows. */
@media (scripting: enabled) {
	[data-wear]:not([data-ready]) {
		animation: sandstone-wait 3s step-end;
	}
	[data-ready] {
		animation: sandstone-show 300ms ease-out;
	}
}
@keyframes sandstone-wait {
	from {
		opacity: 0;
	}
}
@keyframes sandstone-show {
	from {
		opacity: 0;
	}
}`;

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
