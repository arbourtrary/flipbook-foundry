// The storm's printing press. It holds two things: the page's words, which it
// dissolves, and the sand, every grain a character of the font. The graphics
// chip prints the lot each frame, from one sheet of the eight characters.

export const SHAPES = 8;
/** Pixels each character has on the sheet. */
const CELL = 32;
/** The noise's side, in grains. */
export const TILE = 256;

/** When the wind reaches a place, in seconds; the noise there is 0–1. */
export const reaches = (x: number, y: number, W: number, noise: number) =>
	(x / W) * 1.1 + Math.sin(y * 0.021) * 0.09 + Math.sin(y * 0.13 + x * 0.05) * 0.04 + noise * noise * 0.6 + 0.08;
/** When a grain sets off for home from there, and how long the trip takes. */
export const leaves = (y: number, H: number, noise: number) => (y / H) * 0.35 + noise * 0.3;
export const TRIP = 0.85;

const WORDS_VERTEX = `
attribute vec2 corner;
uniform vec2 page;
varying vec2 spot;
void main() {
	spot = corner * page;
	gl_Position = vec4(corner.x * 2.0 - 1.0, 1.0 - corner.y * 2.0, 0.0, 1.0);
}`;
// The same two sums as above, for every pixel of the screen.
const WORDS_FRAGMENT = `
precision highp float;
uniform sampler2D words;
uniform sampler2D noise;
uniform vec2 page;
uniform float time;
uniform float home;
varying vec2 spot;
void main() {
	float n = texture2D(noise, spot / ${TILE}.0).r;
	float goes = spot.x / page.x * 1.1 + sin(spot.y * 0.021) * 0.09 + sin(spot.y * 0.13 + spot.x * 0.05) * 0.04 + n * n * 0.6 + 0.08;
	float left = 1.0 - smoothstep(goes, goes + 0.09, time);
	float back = spot.y / page.y * 0.35 + n * 0.3 + ${TRIP};
	left = max(left, smoothstep(back - 0.08, back + 0.06, home));
	gl_FragColor = texture2D(words, spot / page) * left;
}`;
const SAND_VERTEX = `
attribute vec3 at;
attribute vec4 tint;
attribute float shape;
uniform vec2 page;
uniform float scale;
varying vec3 ink;
varying float cell;
void main() {
	// In a dune the grains overlap, with no page between them: what tells one
	// from the next is a slight difference in shade.
	float resting = smoothstep(1.4, 2.4, at.z);
	float shade = fract(shape * 0.381);
	ink = mix(tint.rgb, mix(tint.rgb, vec3(0.055), 0.75) + shade * shade * 0.2, resting);
	cell = shape;
	gl_Position = vec4(at.x / page.x * 2.0 - 1.0, 1.0 - at.y / page.y * 2.0, 0.0, 1.0);
	gl_PointSize = at.z * scale * (0.8 + 0.4 * fract(shape * 0.618));
}`;
const SAND_FRAGMENT = `
precision mediump float;
uniform sampler2D sheet;
varying vec3 ink;
varying float cell;
void main() {
	float a = texture2D(sheet, vec2((cell + gl_PointCoord.x) / ${SHAPES}.0, gl_PointCoord.y)).a;
	gl_FragColor = vec4(ink * a, a);
}`;

export type Press = NonNullable<ReturnType<typeof build>>;
let press: Press | null | undefined;

/** The one press this page needs, made when first asked for. Null where the browser has no WebGL. */
export function getPress() {
	if (press === undefined || press?.gl.isContextLost()) press = build();
	return press;
}

function build() {
	const canvas = document.createElement('canvas');
	const gl = canvas.getContext('webgl', { antialias: false, depth: false });
	if (!gl) return null;
	const program = (vertex: string, fragment: string) => {
		const p = gl.createProgram();
		for (const [kind, source] of [[gl.VERTEX_SHADER, vertex], [gl.FRAGMENT_SHADER, fragment]] as const) {
			const s = gl.createShader(kind);
			if (!s) return null;
			gl.shaderSource(s, source);
			gl.compileShader(s);
			gl.attachShader(p, s);
		}
		gl.linkProgram(p);
		return gl.getProgramParameter(p, gl.LINK_STATUS) ? p : null;
	};
	const paper = program(WORDS_VERTEX, WORDS_FRAGMENT);
	const sand = program(SAND_VERTEX, SAND_FRAGMENT);
	if (!paper || !sand) return null;

	const texture = (unit: number, filter: number, wrap: number) => {
		gl.activeTexture(gl.TEXTURE0 + unit);
		gl.bindTexture(gl.TEXTURE_2D, gl.createTexture());
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MIN_FILTER, filter);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_S, wrap);
		gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_WRAP_T, wrap);
	};
	const noise = new Uint8Array(TILE * TILE);
	for (let k = 0; k < noise.length; k++) noise[k] = Math.random() * 256;
	texture(0, gl.LINEAR, gl.CLAMP_TO_EDGE);
	texture(1, gl.LINEAR, gl.REPEAT);
	gl.texImage2D(gl.TEXTURE_2D, 0, gl.LUMINANCE, TILE, TILE, 0, gl.LUMINANCE, gl.UNSIGNED_BYTE, noise);
	texture(2, gl.LINEAR_MIPMAP_LINEAR, gl.CLAMP_TO_EDGE);

	const corners = gl.createBuffer();
	gl.bindBuffer(gl.ARRAY_BUFFER, corners);
	gl.bufferData(gl.ARRAY_BUFFER, new Float32Array([0, 0, 1, 0, 0, 1, 1, 1]), gl.STATIC_DRAW);
	const places = gl.createBuffer();
	const looks = gl.createBuffer();
	const u = (p: WebGLProgram, name: string) => gl.getUniformLocation(p, name);
	const where = {
		corner: gl.getAttribLocation(paper, 'corner'),
		at: gl.getAttribLocation(sand, 'at'),
		tint: gl.getAttribLocation(sand, 'tint'),
		shape: gl.getAttribLocation(sand, 'shape')
	};
	const time = u(paper, 'time');
	const home = u(paper, 'home');
	const page = [u(paper, 'page'), u(sand, 'page')];
	const scale = u(sand, 'scale');
	gl.useProgram(paper);
	gl.uniform1i(u(paper, 'words'), 0);
	gl.uniform1i(u(paper, 'noise'), 1);
	gl.useProgram(sand);
	gl.uniform1i(u(sand, 'sheet'), 2);
	gl.enable(gl.BLEND);
	gl.blendFunc(gl.ONE, gl.ONE_MINUS_SRC_ALPHA);
	let set = '';

	return {
		gl,
		canvas,
		noise,
		/** Cut the sheet: the grains, as the font draws them. Its grains are a tenth of an em. */
		cast(family: string, grains: number[]) {
			if (set === family) return;
			set = family;
			const sheet = document.createElement('canvas');
			sheet.width = CELL * SHAPES;
			sheet.height = CELL;
			const ctx = sheet.getContext('2d')!;
			ctx.font = `${CELL * 10}px '${family}'`;
			grains.forEach((cp, k) => ctx.fillText(String.fromCodePoint(cp), k * CELL, CELL));
			gl.activeTexture(gl.TEXTURE2);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, sheet);
			gl.generateMipmap(gl.TEXTURE_2D);
		},
		/** Lay down the page. */
		lay(words: HTMLCanvasElement, W: number, H: number, room: number) {
			canvas.width = words.width;
			canvas.height = words.height;
			gl.viewport(0, 0, canvas.width, canvas.height);
			gl.activeTexture(gl.TEXTURE0);
			gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, true);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, gl.RGBA, gl.UNSIGNED_BYTE, words);
			gl.pixelStorei(gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL, false);
			gl.useProgram(paper);
			gl.uniform2f(page[0], W, H);
			gl.useProgram(sand);
			gl.uniform2f(page[1], W, H);
			gl.uniform1f(scale, words.width / W);
			// A colour and a shape each, five bytes, padded to eight.
			gl.bindBuffer(gl.ARRAY_BUFFER, looks);
			gl.bufferData(gl.ARRAY_BUFFER, room * 8, gl.DYNAMIC_DRAW);
		},
		/** New grains, from the `from`th on. */
		add(from: number, look: Uint32Array) {
			gl.bindBuffer(gl.ARRAY_BUFFER, looks);
			gl.bufferSubData(gl.ARRAY_BUFFER, from * 8, look);
		},
		/** `at`: x, y and width of each grain, in CSS pixels. */
		print(at: Float32Array, count: number, now: number, since: number, words: boolean) {
			gl.clear(gl.COLOR_BUFFER_BIT);
			if (words) {
				gl.useProgram(paper);
				gl.uniform1f(time, now);
				gl.uniform1f(home, since);
				gl.bindBuffer(gl.ARRAY_BUFFER, corners);
				gl.enableVertexAttribArray(where.corner);
				gl.vertexAttribPointer(where.corner, 2, gl.FLOAT, false, 0, 0);
				gl.drawArrays(gl.TRIANGLE_STRIP, 0, 4);
				gl.disableVertexAttribArray(where.corner);
			}
			if (!count) return;
			gl.useProgram(sand);
			gl.bindBuffer(gl.ARRAY_BUFFER, looks);
			gl.enableVertexAttribArray(where.tint);
			gl.vertexAttribPointer(where.tint, 4, gl.UNSIGNED_BYTE, true, 8, 0);
			gl.enableVertexAttribArray(where.shape);
			gl.vertexAttribPointer(where.shape, 1, gl.UNSIGNED_BYTE, false, 8, 4);
			gl.bindBuffer(gl.ARRAY_BUFFER, places);
			gl.bufferData(gl.ARRAY_BUFFER, at.subarray(0, count * 3), gl.DYNAMIC_DRAW);
			gl.enableVertexAttribArray(where.at);
			gl.vertexAttribPointer(where.at, 3, gl.FLOAT, false, 0, 0);
			gl.drawArrays(gl.POINTS, 0, count);
			for (const a of [where.tint, where.shape, where.at]) gl.disableVertexAttribArray(a);
		},
		/** Let go of the page. */
		clear() {
			canvas.remove();
			canvas.width = canvas.height = 1;
			gl.activeTexture(gl.TEXTURE0);
			gl.texImage2D(gl.TEXTURE_2D, 0, gl.RGBA, 1, 1, 0, gl.RGBA, gl.UNSIGNED_BYTE, null);
		}
	};
}
