export {
	erode,
	textId,
	softness,
	wornText,
	DEFAULT_RATES,
	type ErodeOptions,
	type Eroded,
	type ErodeEvent,
	type Rates,
	type Cause
} from './runtime';
export { localStore, memoryStore, httpStore, accumulate, type Wear, type WearSave, type WearStore } from './store';
export type { Manifest } from './font';
export { isSuccessor, isSuccessorAll, mergeWorn, tilesFor, readChar, localTextStore, type TextStore } from './ruin';
export { localStone, httpStone, seedStone, report, viewOf, readersNow, letters, type StoneStore, type StoneState, type StoneView, type StoneReport, type StoneConfig, type LocalStone } from './stone';
export { wearOf, plausible, storm, HUMAN, type Attention } from './weather';
