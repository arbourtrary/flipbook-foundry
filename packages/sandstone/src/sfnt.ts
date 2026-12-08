// A TrueType (glyf) font, written directly.
//
// Weathered glyphs are hundreds of grain contours each. Browsers handle such
// outlines in CFF at a cost that grows with the square of a glyph's length:
// about half a millisecond per glyph the first time it is shaped or drawn,
// which with every letter changing is ten times a frame's budget. The same
// outlines as TrueType cost a hundredth of that. Writing the font here, from
// the contours as they are, is also far quicker than a general font library.

import type { Contour } from './trace';
import type { PathCommand } from './raster';

export interface SfntGlyph {
	/** Codepoint, or -1 for none. */
	cp: number;
	advance: number;
	/** Polygons, as flat x, y pairs. */
	contours: Contour[];
	/** Or an outline with curves (cubics become quadratics). */
	cmds?: PathCommand[];
}

export interface SfntMeta {
	family: string;
	style?: string;
	upm: number;
	ascender: number;
	descender: number;
	copyright?: string;
	license?: string;
	designer?: string;
}

class Bytes {
	buf = new Uint8Array(1024);
	view = new DataView(this.buf.buffer);
	n = 0;
	room(k: number) {
		if (this.n + k <= this.buf.length) return;
		let size = this.buf.length * 2;
		while (size < this.n + k) size *= 2;
		const b = new Uint8Array(size);
		b.set(this.buf.subarray(0, this.n));
		this.buf = b;
		this.view = new DataView(b.buffer);
	}
	u8(v: number) {
		this.room(1);
		this.buf[this.n++] = v;
	}
	u16(v: number) {
		this.room(2);
		this.view.setUint16(this.n, v);
		this.n += 2;
	}
	i16(v: number) {
		this.room(2);
		this.view.setInt16(this.n, v);
		this.n += 2;
	}
	u32(v: number) {
		this.room(4);
		this.view.setUint32(this.n, v >>> 0);
		this.n += 4;
	}
	pad(to = 4) {
		while (this.n % to) this.u8(0);
	}
	done() {
		return this.buf.slice(0, this.n);
	}
}

interface Pt {
	x: number;
	y: number;
	on: boolean;
}

/** Cubic → quadratics, split until each is within a quarter unit. */
function cubicToQuads(p0: Pt, c1: Pt, c2: Pt, p3: Pt, out: Pt[]) {
	const dx = p3.x - 3 * c2.x + 3 * c1.x - p0.x;
	const dy = p3.y - 3 * c2.y + 3 * c1.y - p0.y;
	const err = (Math.sqrt(3) / 36) * Math.hypot(dx, dy);
	const n = Math.max(1, Math.min(16, Math.ceil(Math.cbrt(err / 0.25))));
	const at = (t: number) => {
		const u = 1 - t;
		return {
			x: u * u * u * p0.x + 3 * u * u * t * c1.x + 3 * u * t * t * c2.x + t * t * t * p3.x,
			y: u * u * u * p0.y + 3 * u * u * t * c1.y + 3 * u * t * t * c2.y + t * t * t * p3.y
		};
	};
	const d = (t: number) => {
		const u = 1 - t;
		return {
			x: 3 * (u * u * (c1.x - p0.x) + 2 * u * t * (c2.x - c1.x) + t * t * (p3.x - c2.x)),
			y: 3 * (u * u * (c1.y - p0.y) + 2 * u * t * (c2.y - c1.y) + t * t * (p3.y - c2.y))
		};
	};
	for (let k = 0; k < n; k++) {
		const t0 = k / n;
		const t1 = (k + 1) / n;
		const a = at(t0);
		const b = at(t1);
		const da = d(t0);
		const db = d(t1);
		const h = (t1 - t0) / 2;
		// The control point: where the end tangents meet, approximately.
		out.push({ x: (a.x + da.x * h + b.x - db.x * h) / 2, y: (a.y + da.y * h + b.y - db.y * h) / 2, on: false });
		out.push({ x: b.x, y: b.y, on: true });
	}
}

function cmdsToContours(cmds: PathCommand[]): Pt[][] {
	const out: Pt[][] = [];
	let cur: Pt[] = [];
	let last: Pt = { x: 0, y: 0, on: true };
	for (const c of cmds) {
		if (c.type === 'M') {
			if (cur.length) out.push(cur);
			last = { x: c.x!, y: c.y!, on: true };
			cur = [last];
		} else if (c.type === 'L') {
			last = { x: c.x!, y: c.y!, on: true };
			cur.push(last);
		} else if (c.type === 'Q') {
			cur.push({ x: c.x1!, y: c.y1!, on: false });
			last = { x: c.x!, y: c.y!, on: true };
			cur.push(last);
		} else if (c.type === 'C') {
			const end = { x: c.x!, y: c.y!, on: true };
			cubicToQuads(last, { x: c.x1!, y: c.y1!, on: false }, { x: c.x2!, y: c.y2!, on: false }, end, cur);
			last = end;
		} else if (c.type === 'Z') {
			if (cur.length) out.push(cur);
			cur = [];
		}
	}
	if (cur.length) out.push(cur);
	return out;
}

/** Points to whole units, without repeats; a contour too small to keep three goes. */
function tidy(c: Pt[]): Pt[] | null {
	const out: Pt[] = [];
	for (const p of c) {
		const q = { x: Math.round(p.x), y: Math.round(p.y), on: p.on };
		const prev = out[out.length - 1];
		if (prev && prev.x === q.x && prev.y === q.y && prev.on === q.on) continue;
		out.push(q);
	}
	while (out.length > 1 && out[0].x === out[out.length - 1].x && out[0].y === out[out.length - 1].y && out[out.length - 1].on) out.pop();
	return out.length >= 3 ? out : null;
}

interface Encoded {
	data: Uint8Array;
	xMin: number;
	yMin: number;
	xMax: number;
	yMax: number;
	points: number;
	contours: number;
}

function encodeGlyph(g: SfntGlyph): Encoded | null {
	const raw: Pt[][] = g.cmds ? cmdsToContours(g.cmds) : [];
	for (const c of g.contours) {
		const pts: Pt[] = [];
		for (let k = 0; k < c.length; k += 2) pts.push({ x: c[k], y: c[k + 1], on: true });
		raw.push(pts);
	}
	const cs = raw.map(tidy).filter((c): c is Pt[] => !!c);
	if (!cs.length) return null;
	let xMin = Infinity;
	let yMin = Infinity;
	let xMax = -Infinity;
	let yMax = -Infinity;
	let points = 0;
	for (const c of cs)
		for (const p of c) {
			if (p.x < xMin) xMin = p.x;
			if (p.x > xMax) xMax = p.x;
			if (p.y < yMin) yMin = p.y;
			if (p.y > yMax) yMax = p.y;
			points++;
		}
	const b = new Bytes();
	b.i16(cs.length);
	b.i16(xMin);
	b.i16(yMin);
	b.i16(xMax);
	b.i16(yMax);
	let end = -1;
	for (const c of cs) b.u16((end += c.length));
	b.u16(0); // no instructions
	// Flags, then x deltas, then y deltas, each as short as it goes.
	const flags: number[] = [];
	const xs = new Bytes();
	const ys = new Bytes();
	let px = 0;
	let py = 0;
	for (const c of cs)
		for (const p of c) {
			let f = p.on ? 1 : 0;
			const dx = p.x - px;
			const dy = p.y - py;
			px = p.x;
			py = p.y;
			if (dx === 0) f |= 0x10;
			else if (dx > -256 && dx < 256) {
				f |= 0x02 | (dx > 0 ? 0x10 : 0);
				xs.u8(Math.abs(dx));
			} else xs.i16(dx);
			if (dy === 0) f |= 0x20;
			else if (dy > -256 && dy < 256) {
				f |= 0x04 | (dy > 0 ? 0x20 : 0);
				ys.u8(Math.abs(dy));
			} else ys.i16(dy);
			flags.push(f);
		}
	for (let i = 0; i < flags.length; ) {
		let r = 0;
		while (i + r + 1 < flags.length && flags[i + r + 1] === flags[i] && r < 255) r++;
		if (r > 0) {
			b.u8(flags[i] | 0x08);
			b.u8(r);
		} else b.u8(flags[i]);
		i += r + 1;
	}
	const xb = xs.done();
	const yb = ys.done();
	b.room(xb.length + yb.length);
	b.buf.set(xb, b.n);
	b.n += xb.length;
	b.buf.set(yb, b.n);
	b.n += yb.length;
	return { data: b.done(), xMin, yMin, xMax, yMax, points, contours: cs.length };
}

function utf16be(s: string): number[] {
	const out: number[] = [];
	for (let i = 0; i < s.length; i++) {
		const c = s.charCodeAt(i);
		out.push(c >> 8, c & 0xff);
	}
	return out;
}

function nameTable(meta: SfntMeta): Uint8Array {
	const style = meta.style ?? 'Regular';
	const ps = `${meta.family}-${style}`.replace(/[^A-Za-z0-9-]/g, '').slice(0, 63) || 'Sandstone';
	const recs: [number, string][] = [
		[1, meta.family],
		[2, style],
		[3, `${ps};1.0`],
		[4, `${meta.family} ${style}`],
		[5, 'Version 1.000'],
		[6, ps]
	];
	if (meta.copyright) recs.unshift([0, meta.copyright]);
	if (meta.designer) recs.push([9, meta.designer]);
	if (meta.license) recs.push([13, meta.license]);
	const strs = recs.map(([, s]) => utf16be(s));
	const b = new Bytes();
	b.u16(0);
	b.u16(recs.length);
	b.u16(6 + 12 * recs.length);
	let off = 0;
	recs.forEach(([id], i) => {
		b.u16(3);
		b.u16(1);
		b.u16(0x409);
		b.u16(id);
		b.u16(strs[i].length);
		b.u16(off);
		off += strs[i].length;
	});
	for (const s of strs) for (const c of s) b.u8(c);
	return b.done();
}

function cmapTable(map: [number, number][]): Uint8Array {
	// map: [codepoint, glyph id], sorted by codepoint.
	const bmp = map.filter(([c]) => c < 0xffff);
	// Format 4: runs of consecutive codepoints with consecutive glyphs.
	const segs: { start: number; end: number; delta: number }[] = [];
	for (const [c, g] of bmp) {
		const s = segs[segs.length - 1];
		if (s && c === s.end + 1 && g - c === s.delta) s.end = c;
		else segs.push({ start: c, end: c, delta: g - c });
	}
	segs.push({ start: 0xffff, end: 0xffff, delta: 1 });
	const n = segs.length;
	const f4 = new Bytes();
	const entry = Math.floor(Math.log2(n));
	f4.u16(4);
	f4.u16(16 + 8 * n);
	f4.u16(0);
	f4.u16(n * 2);
	f4.u16(2 * 2 ** entry);
	f4.u16(entry);
	f4.u16(2 * n - 2 * 2 ** entry);
	for (const s of segs) f4.u16(s.end);
	f4.u16(0);
	for (const s of segs) f4.u16(s.start);
	for (const s of segs) f4.u16(s.delta & 0xffff);
	for (let i = 0; i < n; i++) f4.u16(0);
	// Format 12: groups over all planes.
	const groups: { start: number; end: number; gid: number }[] = [];
	for (const [c, g] of map) {
		const s = groups[groups.length - 1];
		if (s && c === s.end + 1 && g === s.gid + (c - s.start)) s.end = c;
		else groups.push({ start: c, end: c, gid: g });
	}
	const f12 = new Bytes();
	f12.u16(12);
	f12.u16(0);
	f12.u32(16 + 12 * groups.length);
	f12.u32(0);
	f12.u32(groups.length);
	for (const g of groups) {
		f12.u32(g.start);
		f12.u32(g.end);
		f12.u32(g.gid);
	}
	const a = f4.done();
	const c = f12.done();
	const b = new Bytes();
	b.u16(0);
	b.u16(3);
	const at4 = 4 + 8 * 3;
	const at12 = at4 + a.length;
	b.u16(0);
	b.u16(4);
	b.u32(at12);
	b.u16(3);
	b.u16(1);
	b.u32(at4);
	b.u16(3);
	b.u16(10);
	b.u32(at12);
	for (const x of a) b.u8(x);
	for (const x of c) b.u8(x);
	return b.done();
}

function checksum(d: Uint8Array): number {
	let s = 0;
	const n = d.length;
	for (let i = 0; i < n; i += 4) s = (s + ((d[i] << 24) | ((d[i + 1] ?? 0) << 16) | ((d[i + 2] ?? 0) << 8) | (d[i + 3] ?? 0))) >>> 0;
	return s;
}

/** A TrueType font of these glyphs; glyph 0 (.notdef) is added. */
export function writeTTF(meta: SfntMeta, glyphs: SfntGlyph[]): ArrayBuffer {
	const all: SfntGlyph[] = [{ cp: -1, advance: meta.upm / 2, contours: [] }, ...glyphs];
	const enc = all.map(encodeGlyph);
	const glyf = new Bytes();
	const loca: number[] = [];
	let xMin = 0;
	let yMin = 0;
	let xMax = 0;
	let yMax = 0;
	let any = false;
	let maxPoints = 0;
	let maxContours = 0;
	let advMax = 0;
	let minL = 0;
	let minR = 0;
	let maxExtent = 0;
	let advSum = 0;
	const hmtx = new Bytes();
	all.forEach((g, i) => {
		const e = enc[i];
		const adv = Math.max(0, Math.round(g.advance));
		advMax = Math.max(advMax, adv);
		advSum += adv;
		loca.push(glyf.n);
		if (e) {
			glyf.room(e.data.length);
			glyf.buf.set(e.data, glyf.n);
			glyf.n += e.data.length;
			glyf.pad(4);
			if (!any) [xMin, yMin, xMax, yMax, minL, minR] = [e.xMin, e.yMin, e.xMax, e.yMax, e.xMin, adv - e.xMax];
			any = true;
			xMin = Math.min(xMin, e.xMin);
			yMin = Math.min(yMin, e.yMin);
			xMax = Math.max(xMax, e.xMax);
			yMax = Math.max(yMax, e.yMax);
			minL = Math.min(minL, e.xMin);
			minR = Math.min(minR, adv - e.xMax);
			maxExtent = Math.max(maxExtent, e.xMax);
			maxPoints = Math.max(maxPoints, e.points);
			maxContours = Math.max(maxContours, e.contours);
		}
		hmtx.u16(adv);
		hmtx.i16(e ? e.xMin : 0);
	});
	loca.push(glyf.n);
	const n = all.length;
	const locaB = new Bytes();
	for (const o of loca) locaB.u32(o);

	const head = new Bytes();
	head.u32(0x00010000);
	head.u32(0x00010000);
	head.u32(0); // checkSumAdjustment, set below
	head.u32(0x5f0f3cf5);
	head.u16(0x000b);
	head.u16(meta.upm);
	// Created and modified: seconds since 1904.
	const secs = Math.floor(Date.now() / 1000) + 2082844800;
	for (let i = 0; i < 2; i++) {
		head.u32(Math.floor(secs / 2 ** 32));
		head.u32(secs % 2 ** 32);
	}
	head.i16(xMin);
	head.i16(yMin);
	head.i16(xMax);
	head.i16(yMax);
	head.u16(0);
	head.u16(8);
	head.i16(2);
	head.i16(1); // long loca
	head.i16(0);

	const hhea = new Bytes();
	hhea.u32(0x00010000);
	hhea.i16(Math.round(meta.ascender));
	hhea.i16(Math.round(meta.descender));
	hhea.i16(0);
	hhea.u16(advMax);
	hhea.i16(minL);
	hhea.i16(minR);
	hhea.i16(maxExtent);
	hhea.i16(1);
	hhea.i16(0);
	hhea.i16(0);
	for (let i = 0; i < 4; i++) hhea.i16(0);
	hhea.i16(0);
	hhea.u16(n);

	const maxp = new Bytes();
	maxp.u32(0x00010000);
	maxp.u16(n);
	maxp.u16(maxPoints);
	maxp.u16(maxContours);
	maxp.u16(0);
	maxp.u16(0);
	maxp.u16(1); // maxZones
	for (let i = 0; i < 8; i++) maxp.u16(0);

	const map = glyphs
		.map((g, i) => [g.cp, i + 1] as [number, number])
		.filter(([c]) => c >= 0)
		.sort((a, b) => a[0] - b[0]);
	const first = map.length ? map[0][0] : 0;
	const last = map.length ? map[map.length - 1][0] : 0;
	const os2 = new Bytes();
	os2.u16(4);
	os2.i16(Math.round(advSum / n));
	os2.u16(400);
	os2.u16(5);
	os2.u16(0); // installable
	const em = meta.upm;
	for (const v of [em * 0.65, em * 0.6, 0, em * 0.075, em * 0.65, em * 0.6, 0, em * 0.35, em * 0.05, Math.round(em * 0.25)]) os2.i16(Math.round(v));
	os2.i16(0);
	for (let i = 0; i < 10; i++) os2.u8(0); // panose
	// Unicode ranges: Basic Latin, Latin-1, non-BMP, Plane 15 private use.
	os2.u32(0x3);
	os2.u32(1 << (57 - 32));
	os2.u32(1 << (90 - 64));
	os2.u32(0);
	for (const c of 'NONE') os2.u8(c.charCodeAt(0));
	os2.u16(0x40);
	os2.u16(Math.min(first, 0xffff));
	os2.u16(Math.min(last, 0xffff));
	os2.i16(Math.round(meta.ascender));
	os2.i16(Math.round(meta.descender));
	os2.i16(0);
	os2.u16(Math.max(0, yMax));
	os2.u16(Math.max(0, -yMin));
	os2.u32(1);
	os2.u32(0);
	os2.i16(Math.round(em * 0.5));
	os2.i16(Math.round(em * 0.7));
	os2.u16(0);
	os2.u16(32);
	os2.u16(0);

	const post = new Bytes();
	post.u32(0x00030000);
	post.u32(0);
	post.i16(Math.round(-em * 0.075));
	post.i16(Math.round(em * 0.05));
	for (let i = 0; i < 5; i++) post.u32(0);

	const tables: [string, Uint8Array][] = [
		['OS/2', os2.done()],
		['cmap', cmapTable(map)],
		['glyf', glyf.done()],
		['head', head.done()],
		['hhea', hhea.done()],
		['hmtx', hmtx.done()],
		['loca', locaB.done()],
		['maxp', maxp.done()],
		['name', nameTable(meta)],
		['post', post.done()]
	];
	const count = tables.length;
	const out = new Bytes();
	const entry = Math.floor(Math.log2(count));
	out.u32(0x00010000);
	out.u16(count);
	out.u16(16 * 2 ** entry);
	out.u16(entry);
	out.u16(count * 16 - 16 * 2 ** entry);
	let off = 12 + 16 * count;
	for (const [tag, d] of tables) {
		for (const c of tag) out.u8(c.charCodeAt(0));
		out.u32(checksum(d));
		out.u32(off);
		out.u32(d.length);
		off += (d.length + 3) & ~3;
	}
	let headAt = 0;
	for (const [tag, d] of tables) {
		if (tag === 'head') headAt = out.n;
		out.room(d.length);
		out.buf.set(d, out.n);
		out.n += d.length;
		out.pad(4);
	}
	const font = out.done();
	new DataView(font.buffer).setUint32(headAt + 8, (0xb1b0afba - checksum(font)) >>> 0);
	return font.buffer;
}
