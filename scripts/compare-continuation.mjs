/* global console, document, performance, setTimeout */
// Compare first-surface continuation with one identical, frozen 256-sample atlas.
// Run Vite and use the same GPU environment as scripts/profile-gpu.mjs.
import {chromium} from '@playwright/test';
const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,args:(process.env.BENCHMARK_GPU_ARGS??'').split(' ').filter(Boolean)});
try{
 const page=await browser.newPage();page.on('console',m=>{if(m.type()==='error')console.error(m.text());});
 await page.route(/\/(?:src\/main\.ts(?:\?.*)?|@vite\/client)$/,r=>r.fulfill({contentType:'application/javascript',body:''}));await page.goto('http://127.0.0.1:5173/');
 console.log(JSON.stringify(await page.evaluate(async()=>{
  const {HabitatRenderer}=await import('/src/render/renderer.ts'),{defaults}=await import('/src/settings.ts'),{Navigation}=await import('/src/render/navigation.ts'),{timeInterval}=await import('/src/render/gpu-work.ts');
  const s={...defaults,paused:true,clouds:false,quality:'balanced',adaptiveExposure:false,denoise:false,stopWhenConverged:false};
  const h=new HabitatRenderer(document.createElement('canvas'),s),nav=new Navigation(h.camera,h.canvas,s);h.resize(1280,720,'balanced',1);
  const source=h.material.fragmentShader,guard='if (s.order>=1 && roulette) {',floorLine='      if (s.surfaceCache && s.surfaces==1) survival=max(survival,0.25);';
  if(!source.includes(guard)||!source.includes(floorLine))throw Error('Surface continuation markers changed');
  const ordinary=source.replace(floorLine,''),original=ordinary.replace(guard,'if (s.order>=1 && roulette && !(s.surfaceCache && s.surfaces==1)) {');
  for(const key of ['work','surfaceSample','surfaceHistory','surfaceBudget','surfacePaths','advanceSurface','targets','targetIndex','resetAccumulation'])if(h[key]===undefined)throw Error(`Comparison needs renderer field ${key}`);
  for(const key of ['drained','onMeasured','onDiscarded'])if(h.work[key]===undefined)throw Error(`Comparison needs GPU queue field ${key}`);
  const floors=[1,0,0.25];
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
  while(h.surfaceSample<256){h.work.poll();if(h.work.available)h.work.submit('surface',h.surfacePaths(),()=>h.advanceSurface(false,false));await tick();}await drain();
  h.surfaceSample=h.surfaceHistory=4096;h.surfaceBudget=0;
  const gl=h.renderer.getContext(),n=128,area=160*180,blocks=32,results=[];
  if(!gl.getExtension('EXT_disjoint_timer_query_webgl2'))throw Error('The comparison requires EXT_disjoint_timer_query_webgl2');
  async function run(floor){
   h.material.fragmentShader=floor===1?original:ordinary.replace('if (randomValue()>=survival)',`if(s.surfaceCache && s.surfaces==1)survival=max(survival,${floor.toFixed(2)});\n      if (randomValue()>=survival)`);h.material.needsUpdate=true;h.resetAccumulation();
   while(h.samples<8){h.render();await tick();}await drain();h.resetAccumulation();
   const pixels=new Float32Array(1280*720*4),previousPixels=new Float32Array(1280*720),previous=Array(blocks).fill(0),means=Array(blocks).fill(0),squares=Array(blocks).fill(0),pixelSquares=Array(blocks).fill(0);
   for(let sample=1;sample<=n;sample++){
    while(h.samples<sample){h.render();await tick();}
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
   return {floor,means,variances:squares.map((v,i)=>Math.max(0,v-means[i]**2)*n/(n-1)),pixelVariances:pixelSquares.map((v,i)=>Math.max(0,v-pixelMeanSquares[i])*n/(n-1)),cameraMs:timing.perUnit,wallMsPerSample:timing.wallMsPerSample,timedCoverage:timing.pixels/(64*1280*720),attempts:timing.attempts,bands:h.bands,units:timing.measurements};
  }
  const mean=a=>a.reduce((x,y)=>x+y)/a.length;
  for(const view of ['valley','ground']){
   Object.assign(s,{view});h.apply({...s});nav.setView(view);h.material.uniforms.uSurfaceCache.value=true;h.surfaceSample=h.surfaceHistory=4096;
   const runs=[];for(const floor of floors)runs.push(await run(floor));const before=runs[0];
   for(const after of runs.slice(1)){const z=before.means.map((v,i)=>Math.abs(v-after.means[i])/Math.sqrt((before.variances[i]+after.variances[i])/n));after.maxBlockSE=Math.max(...z);after.pixelVarianceRatio=mean(after.pixelVariances)/mean(before.pixelVariances);after.blockVarianceRatio=mean(after.variances)/mean(before.variances);after.pixelVarianceTimeRatio=after.pixelVarianceRatio*after.cameraMs/before.cameraMs;after.blockVarianceTimeRatio=after.blockVarianceRatio*after.cameraMs/before.cameraMs;}
   results.push({view,n,resolution:[1280,720],atlasSamples:256,runs});
  }
  const error=gl.getError();h.dispose();return {results,error};
 }),null,2));
}finally{await browser.close();}
