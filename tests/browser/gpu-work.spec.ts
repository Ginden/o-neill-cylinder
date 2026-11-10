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
