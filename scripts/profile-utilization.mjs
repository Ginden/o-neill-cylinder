/* global console, document, performance, setTimeout, MessageChannel */
// NVIDIA hardware utilization alongside whole-submission GPU timing.
// Requires nvidia-smi and the GPU environment used by profile-gpu.mjs.
import {spawn,execFileSync} from 'node:child_process';
import {chromium} from '@playwright/test';
const nvidiaGpu=execFileSync('nvidia-smi',['--id=0','--query-gpu=name','--format=csv,noheader'],{encoding:'utf8'}).trim();
const samples=[];let pending='',monitorError='';
const monitor=spawn('nvidia-smi',['--id=0','--query-gpu=utilization.gpu','--format=csv,noheader,nounits','--loop-ms=200']);
monitor.stdout.on('data',chunk=>{pending+=chunk;const lines=pending.split('\n');pending=lines.pop();for(const line of lines)if(line.trim())samples.push({at:Date.now(),percent:Number(line.trim())});});
monitor.stderr.on('data',chunk=>monitorError+=chunk);
const browser=await chromium.launch({executablePath:process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,args:(process.env.BENCHMARK_GPU_ARGS??'').split(' ').filter(Boolean)});
try{
 const page=await browser.newPage({viewport:{width:940,height:800}});page.on('console',m=>{if(m.type()==='error')console.error(m.text());});
 await page.route(/\/(?:src\/main\.ts(?:\?.*)?|@vite\/client)$/,r=>r.fulfill({contentType:'application/javascript',body:''}));
 await page.goto(process.env.BENCHMARK_URL??'http://127.0.0.1:5173/');
 const report=await page.evaluate(async(pollMode)=>{
  const {HabitatRenderer}=await import('/src/render/renderer.ts'),{defaults}=await import('/src/settings.ts'),{Navigation}=await import('/src/render/navigation.ts');
  const {WeatherSolver}=await import('/src/weather/solver.ts'),{prepareWeather}=await import('/src/weather/transport.ts');
  const canvas=document.createElement('canvas');canvas.style.cssText='width:940px;height:800px';document.body.replaceChildren(canvas);document.body.style.margin='0';
  const s={...defaults,paused:true,stopWhenConverged:false},h=new HabitatRenderer(canvas,s);h.resize(940,800,'balanced',1);new Navigation(h.camera,h.canvas,s);
  for(const key of ['queries','onMeasured'])if(h.work[key]===undefined)throw Error(`Profiler needs GPU queue field ${key}`);
  const gl=h.renderer.getContext(),debug=gl.getExtension('WEBGL_debug_renderer_info'),gpu=gl.getParameter(debug?debug.UNMASKED_RENDERER_WEBGL:gl.RENDERER);
  const c=new MessageChannel();let wake;c.port1.onmessage=()=>wake();const fast=()=>new Promise(r=>{wake=r;c.port2.postMessage(0);}),slow=()=>new Promise(r=>setTimeout(r,0));
  const reset=async()=>{await new Promise(r=>setTimeout(r,1));await fast();},tick=()=>h.work.available?fast():pollMode==='legacy'?slow():reset();
  async function drain(){while(h.work.size||h.work.queries.length){h.work.poll();await reset();}}
  const dry=new WeatherSolver({...s,clouds:true,humidity:45}).snapshot(),solver=new WeatherSolver({...s,clouds:true,humidity:78});
  for(let i=0;i<200;i++){solver.step(20);if(i%20===0)await slow();}const humid=solver.snapshot();
  const rows=[];
  for(const state of [{name:'clear',trees:true,clouds:false},{name:'no objects',trees:false,clouds:false},{name:'empty clouds',trees:true,clouds:true,humidity:45,weather:dry},{name:'humid paused',trees:true,clouds:true,humidity:78,weather:humid}]){
   Object.assign(s,defaults,{paused:true,stopWhenConverged:false,clouds:state.clouds,humidity:state.humidity??78});h.apply({...s});
   if(state.weather)h.setWeather(prepareWeather({...state.weather,revision:rows.length+1},s,h.transportOptics));
   h.material.uniforms.uLandUse.value=state.trees;h.resetAccumulation();
   const warm=state.name==='humid paused'?192:0;
   while(h.samples<16||h.cacheIteration<warm){h.render();await tick();}await drain();
   let gpu=0,units=0,calls=0;h.work.onMeasured=(kind,ms)=>{gpu+=ms;units++;};
   const start=h.samples,at=Date.now(),now=performance.now();
   while(performance.now()-now<12000){h.render();calls++;await tick();}await drain();
   const wall=performance.now()-now;h.work.onMeasured=null;
   rows.push({name:state.name,at,end:Date.now(),samples:h.samples-start,samplesPerSecond:(h.samples-start)*1000/wall,submittedGPUms:gpu,wallMs:wall,busy:gpu/wall,bands:h.bands,units,calls,cacheIteration:h.cacheIteration,cloudMass:h.cloudMass});
  }
  h.dispose();return {rows,gpu};
 },process.argv.includes('--legacy-poll')?'legacy':'reset');
 if(monitorError)throw Error(monitorError);
 if(!report.gpu.includes(nvidiaGpu.replace(/^NVIDIA /,'')))throw Error(`Hardware monitor ${nvidiaGpu} differs from renderer ${report.gpu}`);
 for(const row of report.rows){const data=samples.filter(s=>s.at>row.at+2000&&s.at<row.end-1000).map(s=>s.percent).sort((a,b)=>a-b);row.hardware={samples:data.length,min:data[0],median:data[Math.floor(data.length/2)],mean:data.reduce((a,b)=>a+b,0)/data.length,max:data.at(-1)};}
 console.log(JSON.stringify({...report,nvidiaGpu,telemetry:samples},null,2));
}finally{await browser.close();monitor.kill('SIGTERM');}
