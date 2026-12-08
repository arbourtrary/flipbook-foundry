// WOFF2: a header, a table directory, and the tables through one Brotli
// stream. A TrueType glyf table is sent in the format's transformed form
// (point counts, flags and coordinates in separate streams, coordinates as
// variable-length triplets), which compresses far better than glyf itself;
// loca is then rebuilt by the reader and sent empty. Other tables, and CFF
// fonts, go as they are. The compressor is passed in, so Node can use its
// native, threaded Brotli and a browser whatever it has.

export type Brotli = (data: Uint8Array) => Uint8Array | Promise<Uint8Array>;

const GLYF = 0x676c7966;
const LOCA = 0x6c6f6361;
const HEAD = 0x68656164;
const MAXP = 0x6d617870;

function base128(n: number): number[] {
	const out: number[] = [];
	do {
		out.unshift(n & 0x7f);
		n = Math.floor(n / 128);
	} while (n > 0);
	for (let i = 0; i < out.length - 1; i++) out[i] |= 0x80;
	return out;
}

class Stream {
	buf = new Uint8Array(4096);
	n = 0;
	byte(v: number) {
		if (this.n === this.buf.length) {
			const b = new Uint8Array(this.buf.length * 2);
			b.set(this.buf);
			this.buf = b;
		}
		this.buf[this.n++] = v;
	}
	u16(v: number) {
		this.byte((v >> 8) & 0xff);
		this.byte(v & 0xff);
	}
	/** The format's 255UInt16. */
	u255(v: number) {
		if (v < 253) this.byte(v);
		else if (v < 506) {
			this.byte(255);
			this.byte(v - 253);
		} else if (v < 762) {
			this.byte(254);
			this.byte(v - 506);
		} else {
			this.byte(253);
			this.u16(v);
		}
	}
	bytes() {
		return this.buf.subarray(0, this.n);
	}
}

/** One point as a flag (into `flags`) and 1–4 bytes (into `glyph`). */
function triplet(on: boolean, x: number, y: number, flags: Stream, glyph: Stream) {
	const ax = Math.abs(x);
	const ay = Math.abs(y);
	const off = on ? 0 : 128;
	const xs = x < 0 ? 0 : 1;
	const ys = y < 0 ? 0 : 1;
	const xy = xs + 2 * ys;
	if (x === 0 && ay < 1280) {
		flags.byte(off + ((ay & 0xf00) >> 7) + ys);
		glyph.byte(ay & 0xff);
	} else if (y === 0 && ax < 1280) {
		flags.byte(off + 10 + ((ax & 0xf00) >> 7) + xs);
		glyph.byte(ax & 0xff);
	} else if (ax < 65 && ay < 65) {
		flags.byte(off + 20 + ((ax - 1) & 0x30) + (((ay - 1) & 0x30) >> 2) + xy);
		glyph.byte((((ax - 1) & 0xf) << 4) | ((ay - 1) & 0xf));
	} else if (ax < 769 && ay < 769) {
		flags.byte(off + 84 + 12 * (((ax - 1) & 0x300) >> 8) + (((ay - 1) & 0x300) >> 6) + xy);
		glyph.byte((ax - 1) & 0xff);
		glyph.byte((ay - 1) & 0xff);
	} else if (ax < 4096 && ay < 4096) {
		flags.byte(off + 120 + xy);
		glyph.byte(ax >> 4);
		glyph.byte(((ax & 0xf) << 4) | (ay >> 8));
		glyph.byte(ay & 0xff);
	} else {
		flags.byte(off + 124 + xy);
		glyph.byte(ax >> 8);
		glyph.byte(ax & 0xff);
		glyph.byte(ay >> 8);
		glyph.byte(ay & 0xff);
	}
}

/** The transformed glyf table, or null if the font has glyphs it does not cover (composites, instructions). */
function transformGlyf(font: DataView, glyf: number, loca: number, numGlyphs: number, longLoca: boolean): Uint8Array | null {
	const at = (g: number) => (longLoca ? font.getUint32(loca + g * 4) : font.getUint16(loca + g * 2) * 2);
	const nContours = new Stream();
	const nPoints = new Stream();
	const flags = new Stream();
	const glyph = new Stream();
	for (let g = 0; g < numGlyphs; g++) {
		const start = at(g);
		const end = at(g + 1);
		if (end <= start) {
			nContours.u16(0);
			continue;
		}
		let p = glyf + start;
		const nc = font.getInt16(p);
		if (nc < 0) return null;
		nContours.u16(nc);
		if (nc === 0) continue;
		p += 10;
		let total = 0;
		let prev = -1;
		for (let c = 0; c < nc; c++) {
			const e = font.getUint16(p + c * 2);
			nPoints.u255(e - prev);
			prev = e;
			total = e + 1;
		}
		p += nc * 2;
		if (font.getUint16(p)) return null; // instructions
		p += 2;
		// Unpack the TrueType flags, then the x and y runs.
		const f = new Uint8Array(total);
		for (let i = 0; i < total; ) {
			const fl = font.getUint8(p++);
			f[i++] = fl;
			if (fl & 8) {
				let r = font.getUint8(p++);
				while (r-- > 0 && i < total) f[i++] = fl;
			}
		}
		const xs = new Int32Array(total);
		const ys = new Int32Array(total);
		for (let i = 0; i < total; i++) {
			const fl = f[i];
			if (fl & 2) {
				const d = font.getUint8(p++);
				xs[i] = fl & 16 ? d : -d;
			} else if (!(fl & 16)) {
				xs[i] = font.getInt16(p);
				p += 2;
			}
		}
		for (let i = 0; i < total; i++) {
			const fl = f[i];
			if (fl & 4) {
				const d = font.getUint8(p++);
				ys[i] = fl & 32 ? d : -d;
			} else if (!(fl & 32)) {
				ys[i] = font.getInt16(p);
				p += 2;
			}
		}
		for (let i = 0; i < total; i++) triplet((f[i] & 1) === 1, xs[i], ys[i], flags, glyph);
		glyph.u255(0); // instruction length
	}
	// No explicit bounding boxes: the reader computes them from the points.
	const bbox = new Uint8Array(4 * Math.floor((numGlyphs + 31) / 32));
	const parts = [nContours.bytes(), nPoints.bytes(), flags.bytes(), glyph.bytes(), new Uint8Array(0), bbox, new Uint8Array(0)];
	const out = new Uint8Array(36 + parts.reduce((s, x) => s + x.length, 0));
	const o = new DataView(out.buffer);
	o.setUint16(0, 0);
	o.setUint16(2, 0);
	o.setUint16(4, numGlyphs);
	o.setUint16(6, longLoca ? 1 : 0);
	parts.forEach((x, i) => o.setUint32(8 + i * 4, x.length));
	let w = 36;
	for (const x of parts) {
		out.set(x, w);
		w += x.length;
	}
	return out;
}

export async function encodeWoff2(font: Uint8Array, brotli: Brotli): Promise<Uint8Array> {
	const v = new DataView(font.buffer, font.byteOffset, font.byteLength);
	const flavor = v.getUint32(0);
	const n = v.getUint16(4);
	const tables: { tag: number; off: number; len: number; data?: Uint8Array }[] = [];
	for (let t = 0; t < n; t++) {
		const e = 12 + t * 16;
		tables.push({ tag: v.getUint32(e), off: v.getUint32(e + 8), len: v.getUint32(e + 12) });
	}
	tables.sort((a, b) => a.tag - b.tag);
	const find = (tag: number) => tables.find((t) => t.tag === tag);
	const glyf = find(GLYF);
	const loca = find(LOCA);
	const head = find(HEAD);
	const maxp = find(MAXP);
	let transformed = false;
	if (glyf && loca && head && maxp) {
		const t = transformGlyf(v, glyf.off, loca.off, v.getUint16(maxp.off + 4), v.getInt16(head.off + 50) === 1);
		if (t) {
			glyf.data = t;
			loca.data = new Uint8Array(0);
			transformed = true;
			// The reader rebuilds loca from glyf: it must come right after.
			tables.splice(tables.indexOf(loca), 1);
			tables.splice(tables.indexOf(glyf) + 1, 0, loca);
		}
	}
	// Directory: every table by explicit tag (63). glyf and loca carry
	// transform version 0 (transformed, then its length) or 3 (as they are);
	// for any other table, 0 means as it is.
	const dir: number[] = [];
	let raw = 0;
	let sfnt = 12 + 16 * n;
	for (const t of tables) {
		const gl = t.tag === GLYF || t.tag === LOCA;
		dir.push(63 | (gl && !transformed ? 0xc0 : 0), t.tag >>> 24, (t.tag >>> 16) & 0xff, (t.tag >>> 8) & 0xff, t.tag & 0xff, ...base128(t.len));
		if (gl && transformed) dir.push(...base128(t.data!.length));
		raw += t.data ? t.data.length : t.len;
		sfnt += (t.len + 3) & ~3;
	}
	const data = new Uint8Array(raw);
	let at = 0;
	for (const t of tables) {
		const d = t.data ?? font.subarray(t.off, t.off + t.len);
		data.set(d, at);
		at += d.length;
	}
	const packed = await brotli(data);
	const hdr = 48 + dir.length;
	const total = (hdr + packed.length + 3) & ~3;
	const out = new Uint8Array(total);
	const o = new DataView(out.buffer);
	o.setUint32(0, 0x774f4632); // wOF2
	o.setUint32(4, flavor);
	o.setUint32(8, total);
	o.setUint16(12, n);
	o.setUint32(16, sfnt);
	o.setUint32(20, packed.length);
	o.setUint16(24, 1);
	out.set(dir, 48);
	out.set(packed, hdr);
	return out;
}
