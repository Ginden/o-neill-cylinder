/* global console, document, performance, setTimeout */
// Compare exact camera paths before/after the object-height acceleration.
// Usage: node scripts/compare-object-bounds.mjs <baseline-git-ref>
// Run Vite and use the same GPU environment as scripts/profile-gpu.mjs.
import {execFileSync} from 'node:child_process';
import {chromium} from '@playwright/test';
const baselineRef=process.argv[2];
if(baselineRef==='--help'){console.log('Usage: node scripts/compare-object-bounds.mjs <baseline-git-ref>');process.exit(0);}
if(!baselineRef)throw Error('Pass a baseline Git ref, for example e72dd90');
const names=['common','landscape','surface','geometry','spectrum','coefficients','cache','transport','atmosphere'];
const beforeSource='#define BAKED_TERRAIN\n'+names.map(name=>execFileSync('git',['show',`${baselineRef}:src/render/shaders/${name}.glsl`],{encoding:'utf8'})).join('');
const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,args:(process.env.BENCHMARK_GPU_ARGS??'').split(' ').filter(Boolean)});
try{
 const page=await browser.newPage();page.on('console',m=>{if(m.type()==='error')console.error(m.text());});
 await page.route(/\/(?:src\/main\.ts(?:\?.*)?|@vite\/client)$/,r=>r.fulfill({contentType:'application/javascript',body:''}));await page.goto(process.env.BENCHMARK_URL??'http://127.0.0.1:5173/');
 const comparison=await page.evaluate(async({beforeSource})=>{
  const {HabitatRenderer}=await import('/src/render/renderer.ts'),{defaults}=await import('/src/settings.ts'),{Navigation}=await import('/src/render/navigation.ts'),{timeInterval}=await import('/src/render/gpu-work.ts');
  const s={...defaults,paused:true,clouds:false,quality:'balanced',adaptiveExposure:false,denoise:false,stopWhenConverged:false};
  const h=new HabitatRenderer(document.createElement('canvas'),s),nav=new Navigation(h.camera,h.canvas,s);h.resize(1280,720,'balanced',1);
  h.renderer.debug.onShaderError=(gl,program,_vertex,fragment)=>{throw Error(gl.getShaderInfoLog(fragment)||gl.getProgramInfoLog(program));};
  const source=h.material.fragmentShader;
  for(const key of ['work','surfaceSample','surfaceHistory','surfaceBudget','surfacePaths','advanceSurface','targets','targetIndex','resetAccumulation'])if(h[key]===undefined)throw Error(`Comparison needs renderer field ${key}`);
  for(const key of ['drained','onMeasured','onDiscarded'])if(h.work[key]===undefined)throw Error(`Comparison needs GPU queue field ${key}`);
  const variants=[{label:'baseline',source:beforeSource},{label:'bounds',source}];
  h.material.uniforms.uSurfaceCache.value=false;
  const tick=()=>new Promise(r=>setTimeout(r,0));
  async function drain(){while(!h.work.drained){h.work.poll();await tick();}}
  /** 64 samples of camera GPU time. A clock reset discards timings, so an
   * interval with any discarded or untimed camera pixels is repeated, never counted. */
  async function timeCamera(){
   for(let attempt=1;attempt<=3;attempt++){
    h.resetAccumulation();while(h.samples<8){h.render();await tick();}await drain();
    const interval=timeInterval(h.work,'camera'),start=h.samples,now=performance.now();
    while(h.samples<start+64){h.render();await tick();}await drain();
    const wallMsPerSample=(performance.now()-now)/64,timing=interval.finish(64*1280*720,1280*720);
    if(timing.complete)return {...timing,wallMsPerSample,attempts:attempt};
    console.warn(`Repeating camera timing: ${timing.reason}`);
   }
   throw Error('Camera timing was incomplete in three attempts');
  }
  while(h.samples<2){h.render();await tick();}await drain();
  h.surfaceSample=h.surfaceHistory=4096;h.surfaceBudget=0;
  const gl=h.renderer.getContext(),timer=gl.getExtension('EXT_disjoint_timer_query_webgl2'),debug=gl.getExtension('WEBGL_debug_renderer_info'),gpuName=gl.getParameter(debug?debug.UNMASKED_RENDERER_WEBGL:gl.RENDERER),n=64,area=160*180,blocks=32,results=[];
  if(!timer)throw Error('The comparison requires EXT_disjoint_timer_query_webgl2');
  async function run(variant){
   h.material.fragmentShader=variant.source;h.material.needsUpdate=true;h.resetAccumulation();
   while(h.samples<8){h.render();await tick();}await drain();h.resetAccumulation();
   const pixels=new Float32Array(1280*720*4),previousPixels=new Float32Array(1280*720),previous=Array(blocks).fill(0),means=Array(blocks).fill(0),squares=Array(blocks).fill(0),pixelSquares=Array(blocks).fill(0);
   for(let sample=1;sample<=n;sample++){
    while(h.samples<sample){h.render();await tick();}
    if(h.historySamples!==sample)throw Error('Exact camera history was bounded or reset');
    h.renderer.readRenderTargetPixels(h.targets[h.targetIndex],0,0,1280,720,pixels);
    const current=Array(blocks).fill(0);
    for(let y=0;y<720;y++)for(let x=0;x<1280;x++){
     const j=x+y*1280,b=Math.floor(y/180)*8+Math.floor(x/160),p=pixels[j*4+1],v=sample*p-(sample-1)*previousPixels[j];
     current[b]+=p/area;pixelSquares[b]+=v*v/(area*n);previousPixels[j]=p;
    }
    for(let b=0;b<blocks;b++){const v=sample*current[b]-(sample-1)*previous[b];means[b]+=v/n;squares[b]+=v*v/n;previous[b]=current[b];}
   }
   await drain();
   const pixelMeanSquares=Array(blocks).fill(0);for(let y=0;y<720;y++)for(let x=0;x<1280;x++){const j=x+y*1280,b=Math.floor(y/180)*8+Math.floor(x/160);pixelMeanSquares[b]+=previousPixels[j]**2/area;}
   const timing=await timeCamera();
   return {label:variant.label,means,variances:squares.map((v,i)=>Math.max(0,v-means[i]**2)*n/(n-1)),pixelVariances:pixelSquares.map((v,i)=>Math.max(0,v-pixelMeanSquares[i])*n/(n-1)),cameraMs:timing.perUnit,wallMsPerSample:timing.wallMsPerSample,timedCoverage:timing.pixels/(64*1280*720),attempts:timing.attempts,bands:h.bands,units:timing.measurements};
  }
  const mean=a=>a.reduce((x,y)=>x+y)/a.length;
  for(const view of ['valley','ground']){
   Object.assign(s,{view});h.apply({...s});nav.setView(view);h.material.uniforms.uSurfaceCache.value=false;h.surfaceSample=h.surfaceHistory=4096;
   const runs=[];for(const variant of variants)runs.push(await run(variant));const before=runs[0];
   for(const after of runs.slice(1)){const z=before.means.map((v,i)=>(before.variances[i]+after.variances[i])>0?Math.abs(v-after.means[i])/Math.sqrt((before.variances[i]+after.variances[i])/n):v===after.means[i]?0:Infinity);after.maxBlockSE=Math.max(...z);after.pixelVarianceRatio=mean(after.pixelVariances)/mean(before.pixelVariances);after.blockVarianceRatio=mean(after.variances)/mean(before.variances);after.pixelVarianceTimeRatio=after.pixelVarianceRatio*after.cameraMs/before.cameraMs;after.blockVarianceTimeRatio=after.blockVarianceRatio*after.cameraMs/before.cameraMs;}
   results.push({view,n,resolution:[1280,720],surfaceCache:false,cloudMass:h.cloudMass,runs});
  }
  const error=gl.getError();h.dispose();return {gpu:gpuName,results,error};
 },{beforeSource});
 console.log(JSON.stringify({baselineRef,...comparison},null,2));
}finally{await browser.close();}
