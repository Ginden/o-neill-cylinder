import { expect, it } from 'vitest';
import { GpuWorkQueue, TimedBands } from '../src/render/gpu-work';

it('shortens slow bands and lengthens fast ones from measured GPU cost', () => {
  const bands=new TimedBands(10,10000,100);
  const initial=bands.count(100,100);
  bands.observe(10000,10000); // A cold compile must not poison the estimate.
  expect(bands.count(100,100)).toBe(initial);
  bands.observe(50,10000);
  const slow=bands.count(100,100);
  expect(slow).toBeGreaterThan(initial);
  for(let i=0;i<12;i++) bands.observe(5,10000);
  expect(bands.count(100,100)).toBeLessThan(slow);
});

it('bounds the submission count when a software renderer cannot meet the time target', () => {
  const bands=new TimedBands(1,16384,4096);
  bands.observe(1000000,1);bands.observe(1000000,1);
  expect(bands.count(8000,8000)).toBeLessThanOrEqual(256);
  expect(bands.count(16,16)).toBe(1);
});

it('discards timing across a GPU clock reset, including still-pending work, then adapts to valid work', () => {
  // Model the asynchronous driver boundary: a reset can retire one fence
  // while another submission from the same invalid timing interval remains.
  const ready=new Set<WebGLSync>(),fences:WebGLSync[]=[];
  let disjoint=false;
  const timer={TIME_ELAPSED_EXT:0x88BF,GPU_DISJOINT_EXT:0x8FBB};
  const driver={
    TIMEOUT_EXPIRED:0x911B,ALREADY_SIGNALED:0x911A,WAIT_FAILED:0x911D,
    QUERY_RESULT_AVAILABLE:0x8867,QUERY_RESULT:0x8866,SYNC_GPU_COMMANDS_COMPLETE:0x9117,
    getExtension:()=>timer,
    getParameter:()=>{const invalid=disjoint;disjoint=false;return invalid;},
    createQuery:()=>({}) as WebGLQuery,
    beginQuery:()=>{},endQuery:()=>{},deleteQuery:()=>{},
    getQueryParameter:(_:WebGLQuery,name:number)=>name===0x8867 ? true : 50e6,
    fenceSync:()=>{const fence={} as WebGLSync;fences.push(fence);return fence;},
    clientWaitSync:(fence:WebGLSync)=>ready.has(fence) ? 0x911A : 0x911B,
    deleteSync:()=>{},flush:()=>{}
  };
  const queue=new GpuWorkQueue(driver as unknown as WebGL2RenderingContext);
  const initial=queue.camera.count(800,600),measured:number[]=[];
  queue.onMeasured=(_,ms)=>measured.push(ms);
  queue.submit('camera',10000,()=>{});queue.submit('camera',10000,()=>{});
  disjoint=true;ready.add(fences[0]);queue.poll();
  expect(queue.available).toBe(1);
  ready.add(fences[1]);queue.poll();
  expect(queue.available).toBe(2);
  expect(measured).toEqual([]);
  expect(queue.camera.count(800,600)).toBe(initial);
  for(let i=0;i<3;i++) {
    queue.submit('camera',10000,()=>{});ready.add(fences.at(-1)!);queue.poll();
  }
  expect(measured).toEqual([50,50,50]);
  expect(queue.camera.count(800,600)).toBeGreaterThan(initial);
  queue.dispose();
});
