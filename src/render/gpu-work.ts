/** GPU duration per pixel is shared across bands, but a pass's partition only
 * changes between complete samples/iterations. This keeps scissor rows disjoint. */
export class TimedBands {
  private perPixel=0;
  private observations=0;
  constructor(readonly targetMs:number,private readonly initialPixels:number,private readonly minimumPixels:number) {}
  observe(milliseconds:number,pixels:number) {
    // A first-use program compile or texture allocation is not steady work.
    if (this.observations++===0) return;
    const value=Math.max(0.000001,milliseconds/pixels);
    this.perPixel=this.perPixel ? this.perPixel*0.65+value*0.35 : value;
  }
  count(width:number,height:number) {
    const pixels=this.perPixel ? this.targetMs/this.perPixel : this.initialPixels;
    const minimumRows=Math.max(1,Math.ceil(height/256),Math.ceil(this.minimumPixels/width));
    // Round to the nearest partition: ceil would turn a ~25 ms image into
    // three 8 ms bands instead of two ~12 ms bands, shorter than fence delivery.
    return Math.max(1,Math.min(Math.floor(height/minimumRows),Math.round(width*height/Math.max(pixels,width*minimumRows))));
  }
}

interface BandJob {pixels:number;draw:()=>void}
export type WorkKind='camera'|'cache'|'surface'|'preview';
interface TimerExtension {TIME_ELAPSED_EXT:number;GPU_DISJOINT_EXT:number}
interface Segment {query:WebGLQuery;kind:WorkKind;pixels:number}
interface Submission {fence:WebGLSync;segments:Segment[];kind:WorkKind;pixels:number;submitted:number;external:boolean;discard?:boolean}

/** Two progressive submissions is the hard queue bound. Queries measure GPU
 * work; the fallback conservatively includes waiting behind the preceding band.
 * A camera submission may also contain its small, budgeted atlas draws. */
export class GpuWorkQueue {
  readonly camera=new TimedBands(12,16384,4096);
  readonly cache=new TimedBands(8,24576,2048);
  readonly surface=new TimedBands(2,3072,1024);
  externalTiming=false;
  private preferSurface=false;
  onMeasured:((kind:WorkKind,milliseconds:number,pixels:number)=>void)|null=null;
  /** Work whose timing a GPU clock reset invalidated; it is never measured. */
  onDiscarded:((kind:WorkKind,pixels:number)=>void)|null=null;
  activeWork:{kind:WorkKind;pixels:number}|null=null;
  private readonly pending:Submission[]=[];
  private readonly queries:Submission[]=[];
  private readonly timer:TimerExtension|null;
  private recording:Segment[]|null=null;
  private activeQuery=false;
  constructor(private readonly gl:WebGL2RenderingContext) {this.timer=gl.getExtension('EXT_disjoint_timer_query_webgl2');}
  record(kind:WorkKind,ms:number,pixels:number) {if (kind!=='preview') this[kind].observe(ms,pixels);}
  get size() {return this.pending.length;}
  get available() {return 2-this.pending.length;}
  /** No fence or timer query outstanding: every submission was measured or discarded. */
  get drained() {return !this.pending.length && !this.queries.length;}
  poll() {
    const gl=this.gl;
    while (this.pending.length) {
      const job=this.pending[0],status=gl.clientWaitSync(job.fence,0,0);
      if (status===gl.TIMEOUT_EXPIRED) break;
      if (status===gl.WAIT_FAILED) throw new Error('GPU work fence failed.');
      this.pending.shift();gl.deleteSync(job.fence);
      if (job.segments.length) this.queries.push(job);
      else if (!job.external && !job.discard) this.record(job.kind,performance.now()-job.submitted,job.pixels);
    }
    // Timer validity is needed when retiring results, not while every fence
    // is still pending. Avoid a synchronous driver query on each empty poll.
    const disjoint=this.timer && this.queries.length && gl.getParameter(this.timer.GPU_DISJOINT_EXT);
    if (disjoint) for (const job of [...this.pending,...this.queries]) {
      for (const segment of job.segments) gl.deleteQuery(segment.query);
      if (!job.discard) this.onDiscarded?.(job.kind,job.pixels);
      job.segments.length=0;job.discard=true;
    }
    for (let i=0;i<this.queries.length;) {
      const job=this.queries[i];
      if (job.segments.some(segment=>!gl.getQueryParameter(segment.query,gl.QUERY_RESULT_AVAILABLE))) {i++;continue;}
      let total=0;
      for (const segment of job.segments) {
        const ms=gl.getQueryParameter(segment.query,gl.QUERY_RESULT)/1e6;total+=ms;
        if (segment.kind!==job.kind) this.record(segment.kind,ms,segment.pixels);
        gl.deleteQuery(segment.query);
      }
      if (!job.discard) {this.record(job.kind,total,job.pixels);this.onMeasured?.(job.kind,total,job.pixels);}
      this.queries.splice(i,1);
    }
  }
  private begin(kind:WorkKind,pixels:number) {
    if (!this.timer || this.externalTiming) return;
    const query=this.gl.createQuery()!;
    this.gl.beginQuery(this.timer.TIME_ELAPSED_EXT,query);
    this.recording!.push({kind,pixels,query});this.activeQuery=true;
  }
  private end() {
    if (this.activeQuery) {this.gl.endQuery(this.timer!.TIME_ELAPSED_EXT);this.activeQuery=false;}
  }
  /** Time an atlas section separately while retaining one fence for the
   * combined submission. Its cost also counts toward the camera time target. */
  section(kind:WorkKind,pixels:number,draw:()=>void) {
    this.end();this.begin(kind,pixels);draw();this.end();
    this.begin(this.activeWork!.kind,this.activeWork!.pixels);
  }
  /** Share scarce preview slots fairly. Both passes get a slot when possible;
   * a slow device with only one retiring slot alternates instead of starving. */
  preview(cache:BandJob|null,surface:BandJob|null) {
    const jobs:readonly (readonly [WorkKind,BandJob|null])[]=this.preferSurface
      ? [['surface',surface],['cache',cache]] : [['cache',cache],['surface',surface]];
    let submitted=false;
    for (const [kind,job] of jobs) if (job && this.available) {
      this.submit(kind,job.pixels,job.draw);this.preferSurface=kind==='cache';submitted=true;
    }
    if (!submitted) this.submit('preview',1,()=>{});
  }
  submit(kind:WorkKind,pixels:number,draw:()=>void) {
    if (!this.available) throw new Error('GPU queue exceeded two bands.');
    const submitted=performance.now(),segments:Segment[]=[];
    this.recording=segments;this.activeWork={kind,pixels};this.begin(kind,pixels);
    draw();this.end();this.activeWork=null;this.recording=null;
    const fence=this.gl.fenceSync(this.gl.SYNC_GPU_COMMANDS_COMPLETE,0)!;this.gl.flush();
    this.pending.push({kind,pixels,segments,fence,submitted,external:this.externalTiming});
  }
  dispose() {
    for (const job of this.pending) this.gl.deleteSync(job.fence);
    for (const job of [...this.pending,...this.queries]) for (const segment of job.segments) this.gl.deleteQuery(segment.query);
    this.pending.length=this.queries.length=0;
  }
}

export interface IntervalTiming {milliseconds:number;pixels:number;discardedPixels:number;measurements:number}

/** GPU time of one work kind over a benchmark interval. Benchmarks divide by
 * the work they expect, so a timing the queue discarded after a clock reset
 * would otherwise count as free work. `finish` requires a drained queue,
 * rejects any discarded or untimed work, and scales by timed pixels, since
 * adaptive band counts make the number of callbacks meaningless and the
 * interval can end with bands of the next sample already timed. */
export function timeInterval(queue:GpuWorkQueue,kind:WorkKind) {
  const timing:IntervalTiming={milliseconds:0,pixels:0,discardedPixels:0,measurements:0};
  queue.onMeasured=(measured,milliseconds,pixels)=>{
    if (measured===kind) {timing.milliseconds+=milliseconds;timing.pixels+=pixels;timing.measurements++;}
  };
  queue.onDiscarded=(discarded,pixels)=>{if (discarded===kind) timing.discardedPixels+=pixels;};
  return {
    timing,
    /** Milliseconds per `unitPixels` (one complete sample) for `expectedPixels` of submitted work. */
    finish(expectedPixels:number,unitPixels:number) {
      queue.onMeasured=queue.onDiscarded=null;
      if (!queue.drained) throw new Error('Finish a timed interval only after the GPU queue drains.');
      if (timing.discardedPixels) return {...timing,complete:false as const,reason:`${timing.discardedPixels} ${kind} pixels lost their timing to a GPU clock reset`};
      if (timing.pixels<expectedPixels) return {...timing,complete:false as const,reason:`${timing.pixels} of ${expectedPixels} ${kind} pixels were timed`};
      return {...timing,complete:true as const,perUnit:timing.milliseconds*unitPixels/timing.pixels};
    }
  };
}
