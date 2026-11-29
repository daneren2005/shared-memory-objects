import MemoryHeap from '../memory-heap';
import MemoryView from '../memory-view';
import SharedPool from '../shared-pool';
import SharedPoolView from '../shared-pool-view';
import ConstantString from '../constant-string';
import { readConstantString } from '../constant-string-reader';

describe('MemoryView', () => {
	it('resolves allocations with the heap\'s own position bits', () => {
		let heap = new MemoryHeap({ bufferSize: 1024 * 64 });
		let memory = heap.allocUI32(5);
		memory.data.set([1, 2, 3, 4, 5]);

		let view = new MemoryView(heap.getSharedMemory());
		expect(view.positionBits).toEqual(heap.positionBits);
		let resolved = view.getPointerUint32Array(memory.pointer)!;
		expect(resolved.length).toEqual(heap.getSharedAlloc({ bufferPosition: memory.bufferPosition, bufferByteOffset: memory.bufferByteOffset })!.data.length);
		expect([...resolved.subarray(0, 5)]).toEqual([1, 2, 3, 4, 5]);
	});

	it('reads buffers only once they are shared', () => {
		let heap = new MemoryHeap({ bufferSize: 1024 });
		let view = new MemoryView(heap.getSharedMemory());
		let grown: Array<{ bufferPosition: number, buffer: SharedArrayBuffer }> = [];
		heap.addOnGrowBufferHandlers(data => grown.push(data));
		heap.allocUI32(200);
		let memory = heap.allocUI32(200);
		expect(memory.bufferPosition).toBeGreaterThan(0);

		expect(view.getUint32Array(memory.getSharedMemory())).toBeUndefined();
		grown.forEach(data => view.addSharedBuffer(data));
		expect(view.getUint32Array(memory.getSharedMemory())!.length).toEqual(200);
	});
});

describe('SharedPoolView', () => {
	it('reads every block a pool holds, across chunk-pointer segments and buffers', () => {
		// Small buffers cap the pointer stack's segments at 64, so 400 one-block chunks pass the geometric segments.
		let heap = new MemoryHeap({ bufferSize: 2048 });
		let pool = new SharedPool(heap, { type: Uint32Array, dataLength: 2, maxChunkSize: 1, maxLength: 1000, maxRecycledLength: 10 });
		for(let i = 0; i < 400; i++) {
			pool.push([i, i * 2]);
		}

		let view = new SharedPoolView(new MemoryView(heap.getSharedMemory()), pool.getSharedMemory());
		for(let i = 0; i < 400; i++) {
			expect([...view.at(i)]).toEqual([i, i * 2]);
		}
	});

	it('returns live views of 64-bit blocks', () => {
		let heap = new MemoryHeap({ bufferSize: 1024 * 16 });
		let pool = new SharedPool(heap, { type: Float64Array, dataLength: 3, maxChunkSize: 4 });
		for(let i = 0; i < 10; i++) {
			pool.push([i + 0.5, -i, i * 1.25]);
		}

		let view = new SharedPoolView<Float64Array>(new MemoryView(heap.getSharedMemory()), pool.getSharedMemory());
		expect([...view.at(9)]).toEqual([9.5, -9, 11.25]);
		pool.set(9, 1, 42);
		expect(view.at(9)[1]).toEqual(42);
	});

	it('picks up chunks the pool adds after the view is made', () => {
		let heap = new MemoryHeap({ bufferSize: 1024 * 16 });
		let pool = new SharedPool(heap, { type: Int32Array, maxChunkSize: 2 });
		pool.push(-1);
		let view = new SharedPoolView<Int32Array>(new MemoryView(heap.getSharedMemory()), pool.getSharedMemory());
		expect(() => view.at(4)).toThrow('the pool has only allocated 1');

		pool.push(-2);
		pool.push(-3);
		pool.push(-4);
		pool.push(-5);
		expect(view.at(4)[0]).toEqual(-5);
	});
});

describe('readConstantString', () => {
	it('decodes what ConstantString wrote', () => {
		let heap = new MemoryHeap({ bufferSize: 1024 * 64 });
		let view = new MemoryView(heap.getSharedMemory());
		let long = 'x'.repeat(10_000);
		for(let value of ['Miner', 'Teǭst', '', long]) {
			let string = new ConstantString(heap, value);
			let header = view.getPointerUint32Array(string.pointer, ConstantString.ALLOCATE_COUNT)!;
			expect(readConstantString(header, view.positionBits, position => view.buffers[position])).toEqual(value);
		}
	});

	it('is undefined while the characters are in an unshared buffer', () => {
		let heap = new MemoryHeap({ bufferSize: 1024 });
		let view = new MemoryView(heap.getSharedMemory());
		// Fill the first buffer so the header fits there but the characters land in a new one.
		heap.allocUI32(150);
		let string = new ConstantString(heap, 'y'.repeat(600));
		expect(new ConstantString(heap, string.getSharedMemory()).value).toEqual('y'.repeat(600));

		let header = view.getPointerUint32Array(string.pointer, ConstantString.ALLOCATE_COUNT)!;
		expect(readConstantString(header, view.positionBits, position => view.buffers[position])).toBeUndefined();
	});
});
