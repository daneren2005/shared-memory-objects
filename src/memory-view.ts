import type { SharedAllocatedMemory } from './allocated-memory';
import { FIRST_BLOCK_DATA_BYTE_OFFSET, readAllocationLength } from './memory-buffer';
import { BUFFER_POSITION_BITS_INDEX, type GrowBufferData, type MemoryHeapMemory } from './memory-heap';
import { getPointer } from './utils/pointer';

// Read-only access to another thread's MemoryHeap: resolves pointers into its buffers without the allocator, so a
// thread that never allocates can leave out MemoryHeap, MemoryBuffer and the pools and stacks built on them.
export default class MemoryView {
	// Undefined at a position this thread has not been sent yet.
	buffers: Array<ArrayBufferLike | undefined>;
	readonly positionBits: number;

	constructor(memory: MemoryHeapMemory) {
		this.buffers = [...memory.buffers];
		// The heap's state block is always the first allocation in buffer 0.
		this.positionBits = new Uint32Array(memory.buffers[0], FIRST_BLOCK_DATA_BYTE_OFFSET, BUFFER_POSITION_BITS_INDEX + 1)[BUFFER_POSITION_BITS_INDEX];
	}

	addSharedBuffer(data: GrowBufferData) {
		this.buffers[data.bufferPosition] = data.buffer;
	}

	// Without a length, the allocation's own length from its block header, as AllocatedMemory resolves it.
	getUint32Array(memory: SharedAllocatedMemory): Uint32Array | undefined {
		const buffer = this.buffers[memory.bufferPosition];
		if(buffer === undefined) {
			return undefined;
		}

		return new Uint32Array(buffer, memory.bufferByteOffset, memory.length ?? readAllocationLength(buffer, memory.bufferByteOffset));
	}
	getPointerUint32Array(pointer: number, length?: number): Uint32Array | undefined {
		return this.getUint32Array({ ...getPointer(pointer, this.positionBits), length });
	}
}
