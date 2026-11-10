/* global console, document, performance, requestAnimationFrame, URL */
// Cold NVIDIA/OpenGL startup, with completed GPU previews rather than queued
// draw calls. Use the hardware-GPU environment documented in README.md.
// A private, empty NVIDIA shader cache preserves the production shader source.
// The driver-cache isolation is NVIDIA-specific; report the actual GPU too.
import {mkdtemp,readdir,rm} from 'node:fs/promises';
import {chromium} from '@playwright/test';
const cacheDirectory=await mkdtemp('/tmp/o-neill-cold-shaders-');let browser;
try{
 browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,args:(process.env.BENCHMARK_GPU_ARGS??'').split(' ').filter(Boolean),env:{...process.env,__GL_SHADER_DISK_CACHE:'1',__GL_SHADER_DISK_CACHE_PATH:cacheDirectory}});
 const page=await browser.newPage({viewport:{width:1280,height:800},deviceScaleFactor:1}),errors=[];page.on('pageerror',e=>errors.push(e.message));
 const prefix=`
 let epoch=0,current=null,draws=0,lastFenced=0,tracerSubmitted=null,tracerReady=null,parallel=false,gpu='',attributes=null;
 const previewShaders=new Set(),previewPrograms=new Set(),tracerShaders=new Set(),tracerPrograms=new Set(),pending=new Map();
 const p=WebGL2RenderingContext.prototype,send=globalThis.postMessage.bind(globalThis),clock=()=>performance.timeOrigin+performance.now();
 globalThis.addEventListener('message',e=>{if(e.data.__startupEpoch!==undefined)epoch=e.data.__startupEpoch;});
 const shader=p.shaderSource,attach=p.attachShader,use=p.useProgram,fence=p.fenceSync,wait=p.clientWaitSync,remove=p.deleteSync,parameter=p.getProgramParameter,extension=p.getExtension;
 p.shaderSource=function(s,text){
  if(!attributes){attributes=this.getContextAttributes();const debug=extension.call(this,'WEBGL_debug_renderer_info');gpu=this.getParameter(debug?debug.UNMASKED_RENDERER_WEBGL:this.RENDERER);}
  if(text.includes('uSurfaceKind'))previewShaders.add(s);if(text.includes('void advancePath('))tracerShaders.add(s);return shader.call(this,s,text);
 };
 p.attachShader=function(program,s){if(previewShaders.has(s))previewPrograms.add(program);if(tracerShaders.has(s)){tracerPrograms.add(program);tracerSubmitted=clock();}return attach.call(this,program,s);};
 p.useProgram=function(program){current=program;return use.call(this,program);};
 p.getExtension=function(name){const found=extension.call(this,name);if(name==='KHR_parallel_shader_compile')parallel=!!found;return found;};
 p.getProgramParameter=function(program,name){const ready=parameter.call(this,program,name);if(name===0x91B1&&tracerPrograms.has(program)&&ready)tracerReady??=clock();return ready;};
 for(const name of ['drawArrays','drawElements']){const draw=p[name];p[name]=function(...args){if(previewPrograms.has(current))draws++;return draw.apply(this,args);};}
 p.fenceSync=function(...args){const sync=fence.apply(this,args);if(draws>lastFenced){pending.set(sync,{epoch,draws});lastFenced=draws;}return sync;};
 p.clientWaitSync=function(sync,...args){const status=wait.call(this,sync,...args);if(status!==this.TIMEOUT_EXPIRED&&status!==this.WAIT_FAILED&&pending.has(sync)){send({type:'startup-preview',...pending.get(sync),at:clock()});pending.delete(sync);}return status;};
 p.deleteSync=function(sync){pending.delete(sync);return remove.call(this,sync);};
 globalThis.postMessage=(message,...args)=>send(message.type==='stats'?{...message,probe:{gpu,attributes,parallel,tracerSubmitted,tracerReady}}:message,...args);
 `;
 await page.context().route(/\/src\/render\/worker\.ts(?:\?|$)/,async route=>{const response=await route.fetch();await route.fulfill({response,body:prefix+(await response.text())});});
 await page.addInitScript(()=>{
  globalThis.__startup={epoch:0,needed:0,states:{},completion:null,latest:null,gaps:[]};let last=null;
  function frame(now){if(last!==null)globalThis.__startup.gaps.push({at:performance.timeOrigin+now,ms:now-last});last=now;requestAnimationFrame(frame);}requestAnimationFrame(frame);
  document.addEventListener('pointermove',()=>{globalThis.__startup.needed=globalThis.__startup.epoch+1;},true);
  const Native=globalThis.Worker;globalThis.Worker=class extends Native{
   constructor(url,options){super(url,options);this.render=String(url).includes('/render/worker.ts');if(this.render)this.addEventListener('message',event=>{const s=globalThis.__startup;if(event.data.type==='startup-preview'){s.completion={...event.data,receivedAt:performance.timeOrigin+performance.now()};event.stopImmediatePropagation();}else if(event.data.type==='stats')s.latest={...event.data,at:performance.timeOrigin+performance.now()};});}
   postMessage(message,...args){if(this.render&&(message.type==='state'||message.type==='init')){const s=globalThis.__startup,id=++s.epoch;s.states[id]={at:performance.timeOrigin+performance.now()};message={...message,__startupEpoch:id};}return super.postMessage(message,...args);}
  };
 });
 const begin=Date.now(),url=new URL(process.env.BENCHMARK_URL??'http://127.0.0.1:5173/');url.searchParams.set('s',Buffer.from(JSON.stringify({clouds:false,paused:true,quality:'balanced',stopWhenConverged:false})).toString('base64'));await page.goto(url.toString());
 await page.waitForFunction(()=>globalThis.__startup.completion!==null,{}, {polling:1,timeout:120000});
 const first=await page.evaluate(()=>globalThis.__startup.completion),box=await page.locator('#scene').boundingBox();await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
 const moves=[];
 for(let i=0;i<600;i++){
  const inputAt=Date.now();await page.mouse.move(box.x+box.width/2+(i%2?12:-12),box.y+box.height/2+(i%3-1)*5);
  await page.waitForFunction(()=>{const s=globalThis.__startup;return s.completion.epoch>=s.needed;},{},{polling:1,timeout:120000});
  const state=await page.evaluate(()=>{const s=globalThis.__startup,c=s.completion;return {inputReadyAt:c.receivedAt,stateLatency:c.receivedAt-s.states[c.epoch].at,preparing:s.latest?.stats.preparing};});
  moves.push({...state,inputLatency:state.inputReadyAt-inputAt});if(state.preparing===null)break;
 }
 if(moves.at(-1).preparing!==null)throw Error('Compilation outlasted the measured drag sequence');
 await page.mouse.up();await page.waitForFunction(()=>globalThis.__startup.latest?.stats.mode==='path'&&globalThis.__startup.latest.stats.samples>0,{},{polling:1,timeout:120000});
 const state=await page.evaluate(()=>globalThis.__startup),latencies=moves.map(m=>m.stateLatency).sort((a,b)=>a-b),inputs=moves.map(m=>m.inputLatency).sort((a,b)=>a-b),gaps=state.gaps.filter(g=>g.at>=first.receivedAt&&g.at<=moves.at(-1).inputReadyAt).map(g=>g.ms).sort((a,b)=>a-b);
 await browser.close();browser=null;const cacheEntries=await readdir(cacheDirectory,{recursive:true});
 console.log(JSON.stringify({firstCompletedPreviewMs:first.receivedAt-begin,firstSampleMs:state.latest.at-begin,moves:moves.length,p95StateLatency:latencies[Math.floor(latencies.length*.95)],maxStateLatency:latencies.at(-1),p95InputLatency:inputs[Math.floor(inputs.length*.95)],maxInputLatency:inputs.at(-1),p95UiGap:gaps[Math.floor(gaps.length*.95)],maxUiGap:gaps.at(-1),driverCacheEntries:cacheEntries.length,tracerCompileMs:state.latest.probe.tracerReady-state.latest.probe.tracerSubmitted,probe:state.latest.probe,errors,measurements:moves},null,2));
}finally{if(browser)await browser.close();await rm(cacheDirectory,{recursive:true,force:true});}
