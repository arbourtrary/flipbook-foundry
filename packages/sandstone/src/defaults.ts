// The settings a font is weathered with unless told otherwise. On their own,
// so a page can read them without loading the builder.

import type { WeatherParams } from './world';
import type { SimOptions } from './simulate';
import type { BakeOptions } from './bake';

export const DEFAULT_WEATHER: WeatherParams = {
	heightM: 1.2,
	tensileMPa: 0.45,
	wind: 0.35,
	trample: 0.5,
	strata: 0.6,
	spill: 0.4,
	deflate: 0.3,
	rate: 1 / 50,
	gradual: true,
	crumb: 3,
	pace: 0.006,
	loadMax: 4,
	seed: 1,
	maxSteps: 2400
};

export const DEFAULT_SIM: SimOptions = { grain: 96, frames: 64, weather: DEFAULT_WEATHER };

export const ASCII = Array.from({ length: 95 }, (_, i) => String.fromCharCode(32 + i)).join('');

export const DEFAULT_BAKE: BakeOptions = { ...DEFAULT_SIM, chars: ASCII, ending: 12, piles: 4, smooth: 2 };
