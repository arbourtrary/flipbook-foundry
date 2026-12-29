// Weathers characters off the main thread, and assembles the fonts. Given
// its font once, then answers one message at a time.
import { parseFont, glyphInputs, weatherChar, assemble, renderRun, type BakeOptions } from '$sandstone/bake';
import type { GlyphRun } from '$sandstone/simulate';

export type Ask =
	| { kind: 'font'; bytes: ArrayBuffer; opts: BakeOptions }
	| { kind: 'weather'; ch: string }
	/** One letter as a font of its own, to try settings on. */
	| { kind: 'try'; ch: string; opts: BakeOptions }
	| { kind: 'assemble'; chars: string; runs: Record<string, GlyphRun | null> };

let font: ReturnType<typeof parseFont>;
let opts: BakeOptions;

self.onmessage = ({ data: m }: MessageEvent<Ask>) => {
	const reply = (r: unknown, transfer: Transferable[] = []) => (self as unknown as Worker).postMessage(r, transfer);
	if (m.kind === 'font') {
		font = parseFont(m.bytes);
		opts = m.opts;
		reply(null);
	} else if (m.kind === 'weather') {
		const [input] = glyphInputs(font, m.ch);
		const run = input ? weatherChar(input, font.unitsPerEm, opts) : null;
		if (run) {
			renderRun(input, run, opts.smooth);
			delete run.stress;
		}
		reply(run);
	} else if (m.kind === 'try') {
		const inputs = glyphInputs(font, m.ch);
		const run = inputs[0] ? weatherChar(inputs[0], font.unitsPerEm, m.opts) : null;
		const built = run && assemble(font, inputs, [renderRun(inputs[0], run, m.opts.smooth)], m.opts);
		reply(built && { font: built.font, frames: built.manifest.chars[m.ch] }, built ? [built.font] : []);
	} else {
		const inputs = glyphInputs(font, m.chars);
		const built = assemble(font, inputs, inputs.map((x) => m.runs[x.ch] ?? null), opts);
		reply(built, [built.font, ...built.chunks.map((c) => c.bytes)]);
	}
};
