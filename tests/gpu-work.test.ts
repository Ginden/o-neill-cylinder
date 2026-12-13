import { expect, it } from 'vitest';
import { GpuWorkQueue, TimedBands, timeInterval } from '../src/render/gpu-work';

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

/** A driver whose fences retire on demand and whose clock can reset once. */
function simulatedDriver() {
  const ready=new Set<WebGLSync>(),fences:WebGLSync[]=[],durations=new Map<WebGLQuery,number>();
  const state={disjoint:false,nextMs:12};
  const timer={TIME_ELAPSED_EXT:0x88BF,GPU_DISJOINT_EXT:0x8FBB};
  const gl={
    TIMEOUT_EXPIRED:0x911B,ALREADY_SIGNALED:0x911A,WAIT_FAILED:0x911D,
    QUERY_RESULT_AVAILABLE:0x8867,QUERY_RESULT:0x8866,SYNC_GPU_COMMANDS_COMPLETE:0x9117,
    getExtension:()=>timer,
    getParameter:()=>{const invalid=state.disjoint;state.disjoint=false;return invalid;},
    createQuery:()=>{const query={} as WebGLQuery;durations.set(query,state.nextMs);return query;},
    beginQuery:()=>{},endQuery:()=>{},deleteQuery:()=>{},
    getQueryParameter:(query:WebGLQuery,name:number)=>name===0x8867 ? true : durations.get(query)!*1e6,
    fenceSync:()=>{const fence={} as WebGLSync;fences.push(fence);return fence;},
    clientWaitSync:(fence:WebGLSync)=>ready.has(fence) ? 0x911A : 0x911B,
    deleteSync:()=>{},flush:()=>{}
  };
  const queue=new GpuWorkQueue(gl as unknown as WebGL2RenderingContext);
  /** Submit two bands, then retire both, optionally with a clock reset. */
  const pair=(pixels:readonly [number,number],reset=false)=>{
    for (const band of pixels) queue.submit('camera',band,()=>{});
    state.disjoint=reset;for (const fence of fences.slice(-2)) ready.add(fence);queue.poll();
  };
  return {queue,state,pair};
}

const frame=1280*720;

it('rejects a comparison interval when a clock reset discards camera timings', () => {
  // 64 one-band samples in pairs at 12 ms; the reset retires the pair at index 32.
  const {queue,pair}=simulatedDriver(),interval=timeInterval(queue,'camera');
  for (let i=0;i<64;i+=2) pair([frame,frame],i===32);
  const result=interval.finish(64*frame,frame);
  expect(result.complete).toBe(false);
  expect(result.measurements).toBe(62);
  expect(result.discardedPixels).toBe(2*frame);
  // The old accounting divided 62 delivered timings by 64 samples.
  expect(result.milliseconds/64).toBe(11.625);
  expect(queue.onMeasured).toBeNull();
  // The same run without a reset measures the true cost.
  const clean=simulatedDriver(),valid=timeInterval(clean.queue,'camera');
  for (let i=0;i<64;i+=2) clean.pair([frame,frame]);
  expect(valid.finish(64*frame,frame)).toMatchObject({complete:true,perUnit:12});
});

it('accepts an interval after a warm-up reset and with changing band counts', () => {
  const {queue,state,pair}=simulatedDriver();
  pair([frame,frame],true); // Warm-up work is discarded before the interval starts.
  const interval=timeInterval(queue,'camera');
  // Eight samples: four in one band each (12 ms), four in two half bands (6 ms each).
  for (let i=0;i<2;i++) pair([frame,frame]);
  state.nextMs=6;
  for (let i=0;i<4;i++) pair([frame/2,frame/2]);
  // The interval ends with half of the next sample already timed.
  pair([frame/2,frame/2]);
  const result=interval.finish(8*frame,frame);
  expect(result).toMatchObject({complete:true,measurements:14});
  if (result.complete) expect(result.perUnit).toBe(12);
});

it('rejects untimed work and an undrained queue', () => {
  const {queue,pair}=simulatedDriver(),interval=timeInterval(queue,'camera');
  pair([frame,frame]);queue.submit('camera',frame,()=>{});
  expect(()=>interval.finish(3*frame,frame)).toThrow(/drains/);
  const short=simulatedDriver(),partial=timeInterval(short.queue,'camera');
  short.pair([frame,frame]);
  expect(partial.finish(3*frame,frame)).toMatchObject({complete:false,reason:expect.stringMatching(/of 2764800/)});
});
