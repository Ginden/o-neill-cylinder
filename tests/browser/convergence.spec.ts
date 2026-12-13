import { expect,test } from '@playwright/test';
import { openIsolatedPage } from './isolated';
import { untilRender,captureErrors } from './canvas';

test('image error covers every pixel and bounds surface/haze covariance at any brightness',async({page})=>{
  await openIsolatedPage(page);
  const results=await page.evaluate(async()=>{
    const threeModule='/node_modules/three/build/three.module.js',monitorModule='/src/render/convergence.ts';
    const THREE=await import(threeModule),{ImageConvergence}=await import(monitorModule);
    const renderer=new THREE.WebGLRenderer(),plane=new THREE.PlaneGeometry(2,2),width=67,height=53;
    async function measure(scale:number,outlier:boolean) {
      const surface=new Float32Array(width*height*4),haze=new Float32Array(surface.length);
      for(let i=0;i<surface.length;i+=4) {surface.set([0,2*scale,0,(1+0.005)*scale*scale],i);haze.set([0,scale,0,(1+0.005)*scale*scale],i);}
      // One noisy edge pixel must survive the reduction's odd-size tile bounds.
      if(outlier)surface[surface.length-1]+=(width*height)*scale*scale;
      const textures=[surface,haze].map(p=>{const t=new THREE.DataTexture(p,width,height,THREE.RGBAFormat,THREE.FloatType);t.needsUpdate=true;return t;});
      const monitor=new ImageConvergence(plane);
      await monitor.check(renderer,{textures},128,true,true);
      const error=monitor.relativeError;monitor.dispose();textures.forEach(t=>t.dispose());return error;
    }
    const normal=await measure(1,false),dim=await measure(1e-8,false),outlier=await measure(1,true),error=renderer.getContext().getError();
    renderer.dispose();plane.dispose();return {normal,dim,outlier,error};
  });
  expect(results.error).toBe(0);
  expect(results.normal).toBeCloseTo(Math.sqrt(0.02/(127*4)),5);
  expect(results.dim).toBeCloseTo(results.normal!,5);
  expect(results.outlier).toBeGreaterThan(0.04);
});

test('image convergence requires stable history and ignores an old asynchronous reduction',async({page})=>{
  await openIsolatedPage(page);
  const results=await page.evaluate(async()=>{
    const threeModule='/node_modules/three/build/three.module.js',monitorModule='/src/render/convergence.ts';
    const THREE=await import(threeModule),{ImageConvergence}=await import(monitorModule);
    const renderer=new THREE.WebGLRenderer(),plane=new THREE.PlaneGeometry(2,2);
    const pixels=new Float32Array([0,1,0,1]),zero=new Float32Array(4);
    const textures=[pixels,zero].map(p=>{const t=new THREE.DataTexture(p,1,1,THREE.RGBAFormat,THREE.FloatType);t.needsUpdate=true;return t;});
    const monitor=new ImageConvergence(plane),pending=monitor.check(renderer,{textures},128,true,true);
    monitor.reset();await pending;
    const staleError=monitor.relativeError;
    for(const n of [128,160,192,224])await monitor.check(renderer,{textures},n,true,true);
    const stable=monitor.reason;
    monitor.reset();
    for(const n of [128,160,192,224,256]) {
      const mean=n/128;pixels[1]=mean;pixels[3]=mean*mean;textures[0].needsUpdate=true;
      await monitor.check(renderer,{textures},n,true,true);
    }
    const drifting=monitor.reason;
    monitor.reset();pixels.fill(0);textures[0].needsUpdate=true;
    for(const n of [128,160,192,224])await monitor.check(renderer,{textures},n,true,true);
    const black=monitor.reason,error=renderer.getContext().getError();
    monitor.dispose();textures.forEach(t=>t.dispose());renderer.dispose();plane.dispose();return {staleError,stable,drifting,black,error};
  });
  expect(results).toEqual({staleError:null,stable:'converged',drifting:null,black:'converged',error:0});
});

test('a static sample limit drains GPU work, redraws display settings, and never stops live weather',async({page})=>{
  await openIsolatedPage(page);
  const results=await page.evaluate(async()=>{
    const rendererModule='/src/render/renderer.ts',settingsModule='/src/settings.ts';
    const {HabitatRenderer}=await import(rendererModule),{defaults}=await import(settingsModule);
    const settings={...defaults,paused:true,denoise:false,adaptiveExposure:false};
    const h=new HabitatRenderer(document.createElement('canvas'),settings);h.resize(48,32,'fast',1);
    // Keep camera moments noisy so only the sample limit can stop this workload.
    h.material.fragmentShader='layout(location=0) out vec4 a;layout(location=1) out vec4 b;void main(){a=vec4(0.3,0.4,0.5,100.0);b=vec4(0);}';
    h.material.needsUpdate=true;h.material.uniforms.uSurfaceCache.value=false;h.surfaceSample=h.surfaceHistory=4096;h.guidesDirty=false;
    const tick=()=>new Promise<void>(resolve=>setTimeout(resolve,0));
    while(!h.stopReason){h.render();await tick();}
    while(h.work.size){h.render();await tick();}
    const stopped={samples:h.samples,history:h.historySamples,reason:h.stopReason};
    const gl=h.renderer.getContext(),pixel=()=>{const p=new Uint8Array(4);gl.readPixels(10,10,1,1,gl.RGBA,gl.UNSIGNED_BYTE,p);return p[1];};
    const before=pixel();let draws=0;const draw=h.renderer.render.bind(h.renderer);
    h.renderer.render=(...args:Parameters<typeof draw>)=>{draws++;return draw(...args);};
    for(let i=0;i<8;i++){h.render();await tick();}
    const idle={draws,samples:h.samples,canSubmit:h.canSubmitGpuWork};
    h.apply({...settings,exposure:2});h.render();
    while(h.work.size){h.work.poll();await tick();}
    const display={green:pixel(),samples:h.samples,reason:h.stopReason};
    h.apply({...settings,stopWhenConverged:false});
    while(h.samples<=stopped.samples){h.render();await tick();}
    const optedOut=h.stopReason;
    h.apply({...settings,clouds:true,paused:false});h.surfaceSample=h.surfaceHistory=4096;
    const start=h.samples;
    while(h.samples<start+2112){h.render();await tick();}
    const live={samples:h.samples,history:h.historySamples,reason:h.stopReason},error=gl.getError();h.dispose();
    return {stopped,idle,display,before,optedOut,live,start,error};
  });
  expect(results.error).toBe(0);
  expect(results.stopped).toEqual({samples:2048,history:2048,reason:'limit'});
  expect(results.idle).toEqual({draws:0,samples:2048,canSubmit:false});
  expect(results.display.green).toBeGreaterThan(results.before);
  expect(results.display.samples).toBe(results.stopped.samples);
  expect(results.display.reason).toBe('limit');
  expect(results.optedOut).toBeNull();
  expect(results.live.samples).toBeGreaterThan(results.start);
  expect(results.live.history).toBe(32);
  expect(results.live.reason).toBeNull();
});

test('a static diagnostic is final after one complete image and redrawn when an input changes',async({page})=>{
  await openIsolatedPage(page);
  const result=await page.evaluate(async()=>{
    const rendererModule='/src/render/renderer.ts',settingsModule='/src/settings.ts',solverModule='/src/weather/solver.ts',transportModule='/src/weather/transport.ts';
    const {HabitatRenderer}=await import(rendererModule),{defaults,presets}=await import(settingsModule);
    const {WeatherSolver}=await import(solverModule),{prepareWeather}=await import(transportModule);
    const settings={...defaults,...presets['Humid afternoon'],paused:true,diagnostic:'density',adaptiveExposure:false};
    const h=new HabitatRenderer(document.createElement('canvas'),settings);
    h.resize(160,96,'fast',1);
    let cameraDraws=0,readbacks=0;const draw=h.renderer.render.bind(h.renderer),read=h.renderer.readRenderTargetPixelsAsync.bind(h.renderer);
    h.renderer.render=(...args:Parameters<typeof draw>)=>{if(args[0]===h.cameraPrograms.scene)cameraDraws++;return draw(...args);};
    h.renderer.readRenderTargetPixelsAsync=(...args:Parameters<typeof read>)=>{readbacks++;return read(...args);};
    const tick=()=>new Promise<void>(resolve=>setTimeout(resolve,0));
    async function settle(change:()=>void){
      const start={draws:cameraDraws,readbacks,accumulation:h.accumulation};
      change();
      // Four bands per image (80 × 48 traced pixels keep the fixed band count).
      h.work.camera.observe=()=>{};h.bands=4;
      // The first render sees a moved camera, so check the stop only after it.
      do {h.render();await tick();} while(!h.stopReason);
      while(h.work.size){h.work.poll();await tick();}
      const stopped={reason:h.stopReason,samples:h.samples,draws:cameraDraws-start.draws,readbacks:readbacks-start.readbacks,reset:h.accumulation>start.accumulation};
      for(let i=0;i<8;i++){h.render();await tick();}
      return {...stopped,idleDraws:cameraDraws-start.draws-stopped.draws};
    }
    const initial=await settle(()=>{});
    const moved=await settle(()=>{h.camera.position.x+=0.05;});
    const resized=await settle(()=>h.resize(128,96,'fast',1));
    const layer=await settle(()=>h.apply({...settings,diagnostic:'cloud'}));
    // A paused field that evolved further (the last snapshot of a live run).
    const field={...new WeatherSolver(settings).snapshot(),revision:1};
    const evolved=await settle(()=>h.setWeather(prepareWeather(field,settings,h.transportOptics)));
    const live=h.stopReason;
    h.apply({...settings,diagnostic:'cloud',stopWhenConverged:false});
    const continuous=h.samples;for(let i=0;i<24;i++){h.render();await tick();}
    const benchmark={reason:h.stopReason,samples:h.samples-continuous};
    const error=h.renderer.getContext().getError();h.dispose();
    return {initial,moved,resized,layer,evolved,live,benchmark,error};
  });
  expect(result.error).toBe(0);
  expect(result.initial).toMatchObject({reason:'complete',samples:1,draws:4,readbacks:0,idleDraws:0});
  // Each change discards the final image and draws one fresh image in four bands.
  for(const view of [result.moved,result.resized,result.layer,result.evolved]) {
    expect(view).toEqual({reason:'complete',samples:1,draws:4,readbacks:0,reset:true,idleDraws:0});
  }
  expect(result.live).toBe('complete');
  // Benchmarks opt out of stopping and keep drawing the diagnostic.
  expect(result.benchmark.reason).toBeNull();
  expect(result.benchmark.samples).toBeGreaterThan(0);
});

test('a paused cloud cache uses the sample limit instead of claiming independent camera noise',async({page})=>{
  await openIsolatedPage(page);
  const result=await page.evaluate(async()=>{
    const rendererModule='/src/render/renderer.ts',settingsModule='/src/settings.ts';
    const {HabitatRenderer}=await import(rendererModule),{defaults}=await import(settingsModule);
    const h=new HabitatRenderer(document.createElement('canvas'),{...defaults,paused:true,clouds:true,adaptiveExposure:false,denoise:false});
    h.resize(48,32,'fast',1);
    h.material.fragmentShader='layout(location=0) out vec4 a;layout(location=1) out vec4 b;void main(){a=vec4(0.3,0.4,0.5,0.16);b=vec4(0);}';
    h.material.needsUpdate=true;h.material.uniforms.uSurfaceCache.value=false;h.material.uniforms.uClouds.value=true;
    h.cloudMass=1;h.cacheIteration=192;h.surfaceSample=h.surfaceHistory=4096;
    const tick=()=>new Promise<void>(resolve=>setTimeout(resolve,0));
    while(h.samples<512){h.render();await tick();}
    const before=h.stopReason;
    while(!h.stopReason){h.render();await tick();}
    const result={before,reason:h.stopReason,errorEstimate:h.convergence.relativeError,error:h.renderer.getContext().getError()};h.dispose();return result;
  });
  expect(result).toEqual({before:null,reason:'limit',errorEstimate:null,error:0});
});

test('the render worker idles on animation frames and wakes for controls and camera input',async({page})=>{
  const errors=captureErrors(page);
  await page.route(/\/src\/render\/worker\.ts(?:\?.*)?$/,async route=>{
    const response=await route.fetch(),body=await response.text();
    // Replace transport cost, retaining the real worker, renderer, error
    // reduction, GL commands, fences and message/RAF scheduling.
    const hook=`
      let idleRenderer,refinementMessages=0,animationFrames=0,draws=0,lastAckFrame=0;
      const compilePhysical=HabitatRenderer.prototype.compile;
      HabitatRenderer.prototype.compile=function(){
        idleRenderer=this;this.material.fragmentShader='layout(location=0) out vec4 a;layout(location=1) out vec4 b;void main(){a=vec4(0.3,0.4,0.5,0.16);b=vec4(0);}';
        this.material.needsUpdate=true;this.material.uniforms.uSurfaceCache.value=false;this.surfaceSample=this.surfaceHistory=4096;
        return compilePhysical.call(this);
      };
      const sendPort=MessagePort.prototype.postMessage;
      MessagePort.prototype.postMessage=function(value,...args){if(value===0)refinementMessages++;return sendPort.call(this,value,...args);};
      const raf=self.requestAnimationFrame.bind(self);
      self.requestAnimationFrame=callback=>raf(time=>{animationFrames++;callback(time);});
      for(const method of ['drawArrays','drawElements']){
        const original=WebGL2RenderingContext.prototype[method];
        WebGL2RenderingContext.prototype[method]=function(...args){draws++;return original.apply(this,args);};
      }
      const send=self.postMessage.bind(self);
      self.postMessage=(message,...args)=>{
        if(message.type==='ack')lastAckFrame=animationFrames;
        if(message.type==='stats')message.stats.idleTelemetry={refinementMessages,animationFrames,draws,lastAckFrame,pending:idleRenderer.work.size};
        return send(message,...args);
      };
    `;
    await route.fulfill({response,body:hook+'\n'+body});
  });
  await page.goto('/?s='+Buffer.from(JSON.stringify({quality:'fast',paused:true,denoise:false,adaptiveExposure:false})).toString('base64'));
  const telemetry=await page.locator('#scene').evaluate((canvas:HTMLCanvasElement)=>new Promise<{messages:number;frames:number;draws:number;samples:number}[]>(resolve=>{
    const reports:{messages:number;frames:number;draws:number;samples:number}[]=[];
    canvas.addEventListener('renderstate',function listener(event){
      const stats=(event as CustomEvent).detail,t=stats.idleTelemetry;
      if(stats.stopReason!=='converged'||t.pending!==0)return;
      reports.push({messages:t.refinementMessages,frames:t.animationFrames,draws:t.draws,samples:stats.samples});
      if(reports.length===8){canvas.removeEventListener('renderstate',listener);resolve(reports);}
    });
  }));
  expect(telemetry.at(-1)!.messages).toBe(telemetry[0].messages);
  expect(telemetry.at(-1)!.draws).toBe(telemetry[0].draws);
  expect(telemetry.at(-1)!.samples).toBe(telemetry[0].samples);
  expect(telemetry.at(-1)!.frames).toBeGreaterThan(telemetry[0].frames+8);
  await page.locator('#render-state').evaluate(element=>new Promise<void>(resolve=>{
    if(element.textContent?.startsWith('Converged'))return resolve();
    const observer=new MutationObserver(()=>{if(element.textContent?.startsWith('Converged')){observer.disconnect();resolve();}});
    observer.observe(element,{childList:true});
  }));
  await page.getByRole('tab',{name:'display',exact:true}).click();
  await page.getByLabel('Stop when converged').uncheck();
  await untilRender(page,{samplesAbove:telemetry[0].samples});
  await page.getByLabel('Stop when converged').check();
  await page.locator('#scene').evaluate((canvas:HTMLCanvasElement)=>new Promise<void>(resolve=>{
    const stopped=()=>canvas.dataset.stopReason==='converged';
    if(stopped())return resolve();
    canvas.addEventListener('renderstate',function listener(){if(stopped()){canvas.removeEventListener('renderstate',listener);resolve();}});
  }));
  const canvas=page.locator('#scene'),box=(await canvas.boundingBox())!;
  const previewFrame=canvas.evaluate((canvas:HTMLCanvasElement)=>new Promise<{animationFrames:number;lastAckFrame:number}>(resolve=>{
    canvas.addEventListener('renderstate',function listener(event){
      const stats=(event as CustomEvent).detail;
      if(stats.mode==='preview'){canvas.removeEventListener('renderstate',listener);resolve(stats.idleTelemetry);}
    });
  }));
  await page.mouse.move(box.x+box.width/2,box.y+box.height/2);await page.mouse.down();
  await page.mouse.move(box.x+box.width/2+25,box.y+box.height/2+5);
  await untilRender(page,{mode:'preview'});await page.mouse.up();
  const firstPreview=await previewFrame;
  expect(firstPreview.animationFrames).toBe(firstPreview.lastAckFrame);
  await untilRender(page,{mode:'path',samplesAbove:0});
  expect(await canvas.getAttribute('data-stop-reason')).toBe('');
  expect(errors).toEqual([]);
});

test('enabling adaptation meters a stopped image once without tracing another sample',async({page})=>{
  await openIsolatedPage(page);
  const result=await page.evaluate(async()=>{
    const rendererModule='/src/render/renderer.ts',settingsModule='/src/settings.ts',solarModule='/src/render/solar.ts';
    const {HabitatRenderer}=await import(rendererModule),{defaults}=await import(settingsModule),{SOLAR_ILLUMINANCE}=await import(solarModule);
    const settings={...defaults,paused:true,denoise:false,adaptiveExposure:false,stopWhenConverged:true};
    const h=new HabitatRenderer(document.createElement('canvas'),settings);h.resize(48,32,'fast',1);
    h.material.uniforms.uSurfaceCache.value=false;h.surfaceSample=h.surfaceHistory=4096;h.guidesDirty=false;
    // A uniform, noise-free raw image: Y relative to sunlight, zero variance moments.
    const uniform=(y:number)=>{h.material.fragmentShader=`layout(location=0) out vec4 a;layout(location=1) out vec4 b;void main(){a=vec4(${y},${y},${y},${y*y});b=vec4(0);}`;h.material.needsUpdate=true;};
    const tick=()=>new Promise<void>(resolve=>setTimeout(resolve,0));
    let readbacks=0;const read=h.renderer.readRenderTargetPixelsAsync.bind(h.renderer);
    h.renderer.readRenderTargetPixelsAsync=(...args:Parameters<typeof read>)=>{if(args[3]===32&&args[4]===32)readbacks++;return read(...args);};
    const gl=h.renderer.getContext(),pixel=()=>{const p=new Uint8Array(4);gl.readPixels(10,10,1,1,gl.RGBA,gl.UNSIGNED_BYTE,p);return p[1];};
    const meter=h.display.meter;
    async function stopWithFixedExposure(y:number){
      uniform(y);h.apply({...settings});h.camera.position.x+=0.01;
      // The first render sees the moved camera and discards the previous stopped image.
      do {h.render();await tick();} while(!h.stopReason);
      while(h.work.size){h.render();await tick();}
    }
    async function enableAdaptation(){
      const stopped={samples:h.samples,reason:h.stopReason,green:pixel(),readbacks};
      h.apply({...settings,adaptiveExposure:true});
      while(meter.adaptation.target===null || meter.busy || h.work.size){h.render();await tick();}
      // Let the display apply the reading, then idle.
      for(let i=0;i<4;i++){h.render();await tick();}
      while(h.work.size){h.work.poll();await tick();}
      const settled=readbacks;
      for(let i=0;i<16;i++){h.render();await tick();}
      return {stopped,target:meter.adaptation.target,samples:h.samples,reason:h.stopReason,green:pixel(),readbacks:settled-stopped.readbacks,idleReadbacks:readbacks-settled};
    }
    const dim=1e-4;await stopWithFixedExposure(dim);const first=await enableAdaptation();
    // A different brightness viewed with adaptation disabled must be metered again.
    const brighter=4e-4;h.apply({...settings});await stopWithFixedExposure(brighter);const second=await enableAdaptation();
    const error=gl.getError();h.dispose();
    return {first,second,expected:[dim*SOLAR_ILLUMINANCE,brighter*SOLAR_ILLUMINANCE],error};
  });
  expect(result.error).toBe(0);
  for(const [i,stage] of [result.first,result.second].entries()) {
    expect(stage.stopped.reason).not.toBeNull();
    expect(stage.samples).toBe(stage.stopped.samples);
    expect(stage.reason).toBe(stage.stopped.reason);
    expect(stage.readbacks).toBe(1);
    expect(stage.idleReadbacks).toBe(0);
    expect(stage.target).toBeCloseTo(result.expected[i],2);
  }
  // The default 1,000 cd/m² exposure made the dim scene darker than its adapted view.
  expect(result.first.green).toBeGreaterThan(result.first.stopped.green);
});
