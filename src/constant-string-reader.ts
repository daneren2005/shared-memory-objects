import { getPointer, loadRawPointer } from './utils/pointer';

// ConstantString's header layout, shared with this reader so the two cannot drift.
export enum CHAR_TYPE {
	UNDEFINED,
	ASCII,
	UTF16,
}
export const TYPED_ARRAY_MAP = {
	[CHAR_TYPE.ASCII]: Uint8Array,
	[CHAR_TYPE.UTF16]: Uint16Array,
};
export const POINTER_INDEX = 0;
export const LENGTH_INDEX = 1;
export const TYPE_INDEX = 2;
export const CONSTANT_STRING_ALLOCATE_COUNT = 3;

// Decodes the value a ConstantString wrote into `header`, or undefined while its characters sit in a buffer this
// thread has not been sent yet. Lets a read-only thread (see MemoryView) decode without the ConstantString class.
export function readConstantString(header: Uint32Array, positionBits: number, getBuffer: (bufferPosition: number) => ArrayBufferLike | undefined): string | undefined {
	let pointer = loadRawPointer(header, POINTER_INDEX);
	if(pointer === 0) {
		return '';
	}
	let { bufferPosition, bufferByteOffset } = getPointer(pointer, positionBits);
	let buffer = getBuffer(bufferPosition);
	if(buffer === undefined) {
		return undefined;
	}

	// No lock: the value never changes after it is written once, so the memory it points at is never freed or
	// rewritten underneath us.
	let charType = Atomics.load(header, TYPE_INDEX);
	let length = Atomics.load(header, LENGTH_INDEX);
	return fromCharCodes(charType === CHAR_TYPE.UTF16 ? new Uint16Array(buffer, bufferByteOffset, length) : new Uint8Array(buffer, bufferByteOffset, length));
}

// String.fromCharCode.apply throws a RangeError (Maximum call stack size exceeded) when handed too many
// arguments at once, so decode large buffers in chunks to support arbitrarily long strings
function fromCharCodes(data: Uint8Array | Uint16Array): string {
	const CHUNK_SIZE = 8192;
	if(data.length <= CHUNK_SIZE) {
		return String.fromCharCode.apply(null, data as unknown as Array<number>);
	}

	let string = '';
	for(let i = 0; i < data.length; i += CHUNK_SIZE) {
		string += String.fromCharCode.apply(null, data.subarray(i, i + CHUNK_SIZE) as unknown as Array<number>);
	}

	return string;
}
