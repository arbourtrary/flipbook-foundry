// Weathers characters off the main thread, and assembles the fonts.
import { parseFont, glyphInputs, weatherChar, assemble, renderRun, type BakeOptions } from '$sandstone/bake';
import type { GlyphRun } from '$sandstone/simulate';

type In =
	| { kind: 'weather'; id: number; bytes: ArrayBuffer; chars: string; opts: BakeOptions }
	| { kind: 'assemble'; id: number; bytes: ArrayBuffer; chars: string; opts: BakeOptions; runs: Record<string, GlyphRun | null> };

self.onmessage = (e: MessageEvent<In>) => {
	const m = e.data;
	const font = parseFont(m.bytes);
	if (m.kind === 'weather') {
		for (const input of glyphInputs(font, m.chars)) {
			const run = weatherChar(input, font.unitsPerEm, m.opts);
			if (run) renderRun(input, run, m.opts.smooth);
			const transfer = run ? [...run.frames, ...(run.stress ?? [])].map((a) => a.buffer as ArrayBuffer) : [];
			(self as unknown as Worker).postMessage({ id: m.id, ch: input.ch, run }, transfer);
		}
		self.postMessage({ id: m.id, done: true });
	} else {
		const inputs = glyphInputs(font, m.opts.chars);
		const built = assemble(font, inputs, inputs.map((x) => m.runs[x.ch] ?? null), m.opts);
		(self as unknown as Worker).postMessage({ id: m.id, built }, [built.font, ...built.chunks.map((c) => c.bytes)]);
	}
};
