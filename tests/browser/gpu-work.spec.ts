import { expect, test } from '@playwright/test';
import { openIsolatedPage } from './isolated';

test('queues two partial camera bands and rejects a third until GPU work retires', async ({ page }) => {
  await openIsolatedPage(page);
  const result=await page.evaluate(async()=>{
    const rendererModule='/src/render/renderer.ts',settingsModule='/src/settings.ts',navModule='/src/render/navigation.ts';
    const {HabitatRenderer}=await import(rendererModule),{defaults}=await import(settingsModule),{Navigation}=await import(navModule);
    const settings={...defaults,paused:true,quality:'fast',adaptiveExposure:false};
    const h=new HabitatRenderer(document.createElement('canvas'),settings);h.resize(64,48,'fast',1);new Navigation(h.camera,h.canvas,settings);
    h.material.uniforms.uSurfaceCache.value=false;
    const frame=()=>new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
    while(h.samples<2){h.render();await frame();}
    while(h.work.size){h.work.poll();await frame();}
    h.resetAccumulation();h.bands=4;
    const complete=[h.render(),h.render(),h.render()];
    const queued=h.work.size,band=h.band,samples=h.samples;
    h.camera.position.x+=0.001;
    const blockedPreview=h.render(true);
    while(!h.render(true)) await frame();
    const mode=h.mode,error=h.renderer.getContext().getError();h.dispose();
    return {complete,queued,band,samples,blockedPreview,mode,error};
  });
  expect(result.complete).toEqual([false,false,false]);
  expect(result.queued).toBe(2);
  expect(result.band).toBe(2);
  expect(result.samples).toBe(0);
  expect(result.blockedPreview).toBe(false);
  expect(result.mode).toBe('preview');
  expect(result.error).toBe(0);
});

test('prioritizes a warming cloud field across image sizes and partitions without slowing paused refreshes', async ({ page }) => {
  await openIsolatedPage(page);
  const results=await page.evaluate(async()=>{
    const rendererModule='/src/render/renderer.ts',settingsModule='/src/settings.ts',bandsModule='/src/render/gpu-work.ts';
    const {HabitatRenderer}=await import(rendererModule),{defaults}=await import(settingsModule),{TimedBands}=await import(bandsModule);
    const h=new HabitatRenderer(document.createElement('canvas'),{...defaults,clouds:true,paused:true,adaptiveExposure:false});
    // A cheap physical workload isolates scheduling from transport cost. All
    // passes still draw into their real targets and retire through GPU fences.
    h.material.fragmentShader='layout(location=0) out vec4 a;layout(location=1) out vec4 b;void main(){a=vec4(0);b=vec4(0);}';
    h.material.needsUpdate=true;h.guidesDirty=false;h.cloudMass=1;h.material.uniforms.uClouds.value=true;
    h.material.uniforms.uSurfaceCache.value=false;h.surfaceSample=4096;h.surfaceHistory=4096;
    h.work.externalTiming=true;
    const tick=()=>new Promise<void>(resolve=>setTimeout(resolve,0));
    let cameraPaths=0,cachePaths=0;
    const submit=h.work.submit.bind(h.work);
    h.work.submit=(kind:string,pixels:number,draw:()=>void)=>{
      if(kind==='camera') cameraPaths+=pixels;
      if(kind==='cache') cachePaths+=pixels;
      submit(kind,pixels,draw);
    };
    const results=[];
    for(const [quality,cachePixels] of [['balanced',24576],['fast',12288]] as const) {
      h.resize(320,192,quality,1);
      h.guidesDirty=false;
      while(h.samples<1 || h.mode!=='path'){h.render();await tick();}
      while(h.work.size){h.work.poll();await tick();}
      h.work.cache=new TimedBands(8,cachePixels,2048);
      const rates:Record<string,number>={};
      for(const state of ['warming','live','paused']) {
        h.resetAccumulation();h.cacheBand=0;h.cacheBudget=0;
        h.cacheIteration=state==='warming' ? 0 : 192;h.liveWeather=state==='live';
        cameraPaths=cachePaths=0;
        while(cameraPaths<1_000_000){h.render();await tick();}
        // Spend the last camera band's credit before measuring the path share.
        while(h.cacheBudget>=h.cachePaths()){h.render();await tick();}
        while(h.work.size){h.work.poll();await tick();}
        rates[state]=cachePaths/cameraPaths;
      }
      results.push(rates);
    }
    const error=h.renderer.getContext().getError();h.dispose();return {rates:results,error};
  });
  await test.info().attach('cache-path-shares',{body:JSON.stringify(results),contentType:'application/json'});
  expect(results.error).toBe(0);
  for(const rates of results.rates) {
    expect(rates.paused).toBeGreaterThan(0);
    expect(rates.warming/rates.live).toBeGreaterThan(4);
    expect(rates.warming/rates.paused).toBeGreaterThan(4);
    expect(rates.paused/rates.live).toBeGreaterThan(0.9);
    expect(rates.paused/rates.live).toBeLessThan(1.1);
  }
  for(const state of ['warming','live','paused']) {
    expect(results.rates[0][state]/results.rates[1][state]).toBeGreaterThan(0.9);
    expect(results.rates[0][state]/results.rates[1][state]).toBeLessThan(1.1);
  }
});
