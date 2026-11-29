import AllocatedMemory from './allocated-memory';
import type { SharedAllocatedMemory } from './allocated-memory';
import type MemoryHeap from './memory-heap';
import { getPointer, loadRawPointer, storeRawPointer } from './utils/pointer';
import { CHAR_TYPE, CONSTANT_STRING_ALLOCATE_COUNT, LENGTH_INDEX, POINTER_INDEX, TYPED_ARRAY_MAP, TYPE_INDEX, readConstantString } from './constant-string-reader';

// An immutable SharedString: the value is written once at construction and never changes
export default class ConstantString {
	static readonly ALLOCATE_COUNT = CONSTANT_STRING_ALLOCATE_COUNT;

	private memory: MemoryHeap;
	private allocatedMemory: AllocatedMemory;

	readonly value: string;

	constructor(memory: MemoryHeap, value: string | SharedAllocatedMemory) {
		this.memory = memory;

		if(typeof value === 'string') {
			this.allocatedMemory = this.memory.allocUI32(ConstantString.ALLOCATE_COUNT);
			this.writeString(value);
			this.value = value;
		} else {
			// A read-only view over a header another thread already wrote.
			this.allocatedMemory = new AllocatedMemory(memory, value);
			this.value = this.readString();
		}
	}

	private writeString(value: string) {
		const stringMemory = this.createString(value);

		storeRawPointer(this.allocatedMemory.data, POINTER_INDEX, stringMemory.pointer);
		Atomics.store(this.allocatedMemory.data, LENGTH_INDEX, value.length);
		Atomics.store(this.allocatedMemory.data, TYPE_INDEX, stringMemory.charType);
	}

	private readString(): string {
		return readConstantString(this.allocatedMemory.data, this.memory.positionBits, position => this.memory.buffers[position]?.buf) ?? '';
	}
	private createString(value: string) {
		if(value === '') {
			return {
				pointer: 0,
				charType: CHAR_TYPE.ASCII,
			};
		}

		// NOTE: Scan with a loop instead of Math.max(...charCodes) which blows the stack for large strings
		let maxCharCode = 0;
		for(let i = 0; i < value.length; i++) {
			let charCode = value.charCodeAt(i);
			if(charCode > maxCharCode) {
				maxCharCode = charCode;
			}
		}
		let charType = maxCharCode > 255 ? CHAR_TYPE.UTF16 : CHAR_TYPE.ASCII;

		let typedArray = TYPED_ARRAY_MAP[charType];
		let allocatedMemory = this.memory.allocUI32(Math.ceil(value.length / (4 / typedArray.BYTES_PER_ELEMENT)));
		let data = new typedArray(allocatedMemory.data.buffer as ArrayBuffer, allocatedMemory.data.byteOffset, value.length);
		for(let i = 0; i < value.length; i++) {
			data[i] = value.charCodeAt(i);
		}

		return {
			pointer: allocatedMemory.pointer,
			charType,
		};
	}

	getSharedMemory(): SharedAllocatedMemory {
		return this.allocatedMemory.getSharedMemory();
	}

	get pointer() {
		return this.allocatedMemory.pointer;
	}

	free() {
		let pointer = loadRawPointer(this.allocatedMemory.data, POINTER_INDEX);
		if(pointer) {
			let { bufferPosition, bufferByteOffset } = getPointer(pointer, this.memory.positionBits);
			this.memory.buffers[bufferPosition].free(bufferByteOffset);
		}
		this.allocatedMemory.free();
	}
}
