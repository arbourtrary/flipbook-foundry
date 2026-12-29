// Loose grains of sand: eight characters in every weathered font, for making
// sand of one's own. Set them at text size and each is a speck on the line.

import { mulberry32 } from './rng';
import type { Contour } from './trace';

/** Their codepoints, in the private use area. */
export const GRAINS = Array.from({ length: 8 }, (_, k) => 0xe000 + k);
/** A grain's width, as a share of the em. It sits on the baseline. */
export const GRAIN_EM = 0.1;

/** Lopsided pebbles: a few corners at uneven distances, squashed and turned. */
export function grainShapes(upm: number): { cp: number; advance: number; contours: Contour[] }[] {
	const random = mulberry32(7);
	const size = upm * GRAIN_EM;
	return GRAINS.map((cp, g) => {
		const corners = 7 + (g % 3);
		const turn = random() * Math.PI;
		const flat = 0.8 + random() * 0.2;
		const pebble: number[] = [];
		for (let k = 0; k < corners; k++) {
			// Clockwise, as TrueType fills.
			const a = (-(k + (random() - 0.5) * 0.5) / corners) * Math.PI * 2;
			const r = size * (0.42 + random() * 0.08);
			const u = Math.cos(a) * r;
			const v = Math.sin(a) * r * flat;
			pebble.push(
				Math.round(size / 2 + u * Math.cos(turn) - v * Math.sin(turn)),
				Math.round(size / 2 + u * Math.sin(turn) + v * Math.cos(turn))
			);
		}
		return { cp, advance: Math.round(size), contours: [pebble as Contour] };
	});
}
