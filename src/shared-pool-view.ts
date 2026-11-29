import type { SharedAllocatedMemory } from './allocated-memory';
import type MemoryView from './memory-view';
import type { SharedPoolMemory } from './shared-pool';
import { MAX_CHUNK_SIZE_INDEX, POINTER_STACK_INDEX, POOL_TYPE_INDEX } from './shared-pool';
import {
	BASE_SEGMENT_LENGTH_INDEX, MAX_SEGMENTS_INDEX, MAX_SEGMENT_LENGTH_INDEX, SEGMENT_START_INDEX, STACK_LENGTH_INDEX, STACK_LENGTH_MASK, STACK_TYPE_INDEX,
} from './shared-stack';
import { getByteMultipler, makeArrayView, type NumericArray } from './utils/array-type';

// Reads blocks of a SharedPool another thread owns, through a MemoryView. It never pushes, deletes or grows, so it
// leaves out SharedPool's allocator, locks and recycle stack; an index the pool has not allocated yet throws.
export default class SharedPoolView<T extends NumericArray = Uint32Array> {
	private readonly view: MemoryView;
	private readonly type: number;
	private readonly dataLength: number;
	private readonly maxChunkSize: number;
	private readonly chunks: Array<T | undefined> = [];

	// The pool's chunk-pointer stack, read as SharedStack.at does.
	private readonly stack: Uint32Array;
	private readonly baseSegmentLength: number;
	private readonly maxSegmentLength: number;
	private readonly stackByteMultipler: number;
	private readonly capSegmentCount: number;
	private readonly geometricCapacity: number;
	private readonly segments: Array<Uint32Array | undefined> = [];
	private readonly sequences: Array<Int32Array | undefined> = [];

	constructor(view: MemoryView, memory: SharedPoolMemory) {
		this.view = view;
		const header = this.read({ bufferPosition: memory.firstBlock.bufferPosition, bufferByteOffset: memory.firstBlock.bufferByteOffset }, POINTER_STACK_INDEX + 1);
		const typeAndLength = new Uint16Array(header.buffer, header.byteOffset + POOL_TYPE_INDEX * Uint32Array.BYTES_PER_ELEMENT, 2);
		this.type = typeAndLength[0];
		this.dataLength = Math.max(1, typeAndLength[1]);
		this.maxChunkSize = header[MAX_CHUNK_SIZE_INDEX];

		// The stack is inlined in the pool's allocation, so its length comes from its own header, not a block header.
		const stackPointer = Atomics.load(header, POINTER_STACK_INDEX);
		const maxSegments = this.read(stackPointer, MAX_SEGMENTS_INDEX + 1)[MAX_SEGMENTS_INDEX];
		this.stack = this.read(stackPointer, SEGMENT_START_INDEX + maxSegments);
		this.stackByteMultipler = getByteMultipler(new Uint16Array(this.stack.buffer, this.stack.byteOffset + STACK_TYPE_INDEX * Uint32Array.BYTES_PER_ELEMENT, 1)[0]);
		this.baseSegmentLength = this.stack[BASE_SEGMENT_LENGTH_INDEX];
		this.maxSegmentLength = this.stack[MAX_SEGMENT_LENGTH_INDEX];
		this.capSegmentCount = 32 - Math.clz32(((this.maxSegmentLength / this.baseSegmentLength) | 0));
		this.geometricCapacity = this.baseSegmentLength * ((1 << this.capSegmentCount) - 1);
	}

	at(index: number): T {
		const pointerIndex = Math.floor(index / this.maxChunkSize);
		const chunk = this.chunks[pointerIndex] ?? this.getChunk(pointerIndex);
		const start = (index % this.maxChunkSize) * this.dataLength;
		return chunk.subarray(start, start + this.dataLength) as T;
	}

	private getChunk(pointerIndex: number): T {
		const memory = this.read(this.chunkPointer(pointerIndex), this.maxChunkSize * this.dataLength * getByteMultipler(this.type));
		const chunk = makeArrayView(this.type, memory.buffer, memory.byteOffset, this.maxChunkSize * this.dataLength) as T;
		this.chunks[pointerIndex] = chunk;
		return chunk;
	}

	private chunkPointer(pointerIndex: number): number {
		const length = Atomics.load(this.stack, STACK_LENGTH_INDEX) & STACK_LENGTH_MASK;
		if(pointerIndex >= length) {
			throw new Error(`SharedPoolView can't read chunk ${pointerIndex}: the pool has only allocated ${length}`);
		}

		let segmentIndex: number;
		let localIndex: number;
		if(pointerIndex < this.geometricCapacity) {
			segmentIndex = 31 - Math.clz32(((pointerIndex / this.baseSegmentLength) | 0) + 1);
			localIndex = pointerIndex - this.baseSegmentLength * ((1 << segmentIndex) - 1);
		} else {
			const offset = pointerIndex - this.geometricCapacity;
			const extra = (offset / this.maxSegmentLength) | 0;
			segmentIndex = this.capSegmentCount + extra;
			localIndex = offset - extra * this.maxSegmentLength;
		}

		let segment = this.segments[segmentIndex];
		let sequences = this.sequences[segmentIndex];
		if(!segment || !sequences) {
			const segmentLength = segmentIndex < this.capSegmentCount ? this.baseSegmentLength << segmentIndex : this.maxSegmentLength;
			const memory = this.read(Atomics.load(this.stack, SEGMENT_START_INDEX + segmentIndex), segmentLength * (this.stackByteMultipler + 1));
			segment = new Uint32Array(memory.buffer, memory.byteOffset, segmentLength);
			sequences = new Int32Array(memory.buffer, memory.byteOffset + segmentLength * this.stackByteMultipler * Uint32Array.BYTES_PER_ELEMENT, segmentLength);
			this.segments[segmentIndex] = segment;
			this.sequences[segmentIndex] = sequences;
		}
		// Counted in the length but possibly still mid-publish on the pushing thread, as in SharedStack.at.
		while((Atomics.load(sequences, localIndex) & 1) === 0) { /* spin */ }
		return segment[localIndex];
	}

	private read(memory: number | SharedAllocatedMemory, length: number): Uint32Array {
		const data = typeof memory === 'number'
			? this.view.getPointerUint32Array(memory, length)
			: this.view.getUint32Array({ ...memory, length });
		if(!data) {
			throw new Error('SharedPoolView reached a buffer that has not been shared with this thread');
		}
		return data;
	}
}
