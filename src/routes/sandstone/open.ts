// Reads any font file. WOFF2 goes through Google's decoder, which only
// exports itself under Node: here it runs as a plain script and is picked
// up from the global it leaves.
import decoder from 'wawoff2/build/decompress_binding.js?url';

type Decoder = { decompress(b: Uint8Array): Uint8Array | false; onRuntimeInitialized?: () => void };
let ready: Promise<Decoder> | undefined;

function load(): Promise<Decoder> {
	return (ready ??= new Promise<Decoder>((resolve, reject) => {
		const m = {} as Decoder;
		m.onRuntimeInitialized = () => resolve(m);
		(window as unknown as { Module: Decoder }).Module = m;
		const s = document.createElement('script');
		s.src = decoder;
		s.onerror = () => {
			ready = undefined;
			reject(new Error('The WOFF2 decoder did not load.'));
		};
		document.head.append(s);
	}));
}

export async function openFont(file: ArrayBuffer): Promise<ArrayBuffer> {
	const b = new Uint8Array(file);
	if (String.fromCharCode(...b.subarray(0, 4)) !== 'wOF2') return file;
	const out = (await load()).decompress(b);
	if (!out) throw new Error('Not a WOFF2 file.');
	return new Uint8Array(out).buffer;
}
