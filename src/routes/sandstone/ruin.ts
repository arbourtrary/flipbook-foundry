// A text that crumbles as it is read: whole at its first letter, sand by its
// last. `t` moves the ruin through it, 0 all stone … 1 all sand; at a half,
// the text runs the whole way from one to the other.

/** Some letters are harder than their neighbours. */
function luck(i: number) {
	let h = Math.imul(i + 1, 0x9e3779b1);
	h = Math.imul(h ^ (h >>> 15), 0x85ebca6b);
	return ((h ^ (h >>> 13)) >>> 0) / 2 ** 32 - 0.5;
}

export const ruin = (t: number) => (i: number, count: number) => {
	const place = count > 1 ? i / (count - 1) : 0.5;
	return Math.min(1, Math.max(0, 2 * t - 1 + place + luck(i) * 1.2 * t * (1 - t)));
};
