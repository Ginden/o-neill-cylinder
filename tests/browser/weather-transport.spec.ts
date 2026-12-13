import { expect, test } from '@playwright/test';
import type { PreparedWeatherSnapshot } from '../../src/weather/transport';
import { openIsolatedPage } from './isolated';

// No renderer draws are needed here: the actual worker produces transferable
// coefficients, and setWeather merely attaches their arrays to GPU textures.
test('weather worker prepares matching optics and renderer installs fields without rebuilding them', async ({ page }) => {
  await openIsolatedPage(page);
  const result=await page.evaluate(async()=>{
    const settingsModule='/src/settings.ts',cacheModule='/src/render/cache.ts',mieModule='/src/render/mie.ts';
    const rendererModule='/src/render/renderer.ts',weatherModule='/src/weather/client.ts';
    const {defaults}=await import(settingsModule),{cacheOptics,diffusionFromOptics}=await import(cacheModule),{particleOptics}=await import(mieModule);
    const {HabitatRenderer}=await import(rendererModule),{WeatherClient}=await import(weatherModule);
    const populations=[particleOptics(defaults.aerosolRadius,0.35,[1.5,0.01]),particleOptics(defaults.cloudRadius,0.35,[1.333,1e-9])];
    const optics=cacheOptics(populations),settings={...defaults,clouds:true,humidity:100,terrainHeight:0,paused:true};
    const pending:((snapshot:PreparedWeatherSnapshot)=>void)[]=[];
    const client=new WeatherClient(settings,(snapshot:PreparedWeatherSnapshot)=>pending.shift()!(snapshot));
    const next=(change:()=>void)=>new Promise<PreparedWeatherSnapshot>(resolve=>{pending.push(resolve);change();});
    const first=await next(()=>client.configure(settings,optics));
    const serial=diffusionFromOptics(first,settings,optics);
    let maximumDifference=0;
    for(let i=0;i<serial.diffusion.length;i++) maximumDifference=Math.max(maximumDifference,Math.abs(serial.diffusion[i]-first.transport.diffusion![i]),Math.abs(serial.absorption[i]-first.transport.absorption![i]));
    const habitat=new HabitatRenderer(document.createElement('canvas'),settings,populations);
    habitat.setWeather(first);habitat.updateDiffusion();
    const originalTexture=habitat.material.uniforms.uCloudMajorant.value;
    const times:number[]=[];
    for(let i=0;i<24;i++) {
      const start=performance.now();habitat.setWeather(first);habitat.updateDiffusion();times.push(performance.now()-start);
    }
    const reusedTexture=habitat.material.uniforms.uCloudMajorant.value===originalTexture;
    const attached=originalTexture.image.data===first.transport.majorants && habitat.diffusionTextures[0].image.data===first.transport.diffusion;
    const changed={...settings,aerosol:0.1};
    const updated=await next(()=>client.configure(changed,optics));
    const newSerial=diffusionFromOptics(updated,changed,optics);
    let updatedDifference=0;
    for(let i=0;i<newSerial.absorption.length;i++) updatedDifference=Math.max(updatedDifference,Math.abs(newSerial.absorption[i]-updated.transport.absorption![i]));
    const vacuum={...settings,pressure:0};
    const nonScattering=await next(()=>client.configure(vacuum,optics));
    const skipVacuum=nonScattering.stats.cloudMass>0 && nonScattering.transport.diffusion===undefined;
    const dry={...settings,humidity:0};
    const empty=await next(()=>{client.reset(dry);client.configure(dry,optics);});
    const skipEmpty=empty.stats.cloudMass===0 && empty.transport.diffusion===undefined && !empty.transport.deep;
    const deep=first.transport.deep;
    const serialDeep=serial.diffusion.some((value:number)=>value>0);
    client.dispose();habitat.dispose();times.sort((a,b)=>a-b);
    return {maximumDifference,updatedDifference,deep,serialDeep,reusedTexture,attached,skipEmpty,skipVacuum,medianInstallMs:times[12],maxInstallMs:Math.max(...times)};
  });
  await test.info().attach('weather-install',{body:JSON.stringify(result),contentType:'application/json'});
  expect(result.maximumDifference).toBe(0);
  expect(result.updatedDifference).toBe(0);
  expect(result.deep).toBe(result.serialDeep);
  expect(result.deep).toBe(true);
  expect(result.reusedTexture).toBe(true);
  expect(result.attached).toBe(true);
  expect(result.skipEmpty).toBe(true);
  expect(result.skipVacuum).toBe(true);
  expect(result.medianInstallMs).toBeLessThan(2);
});

test('a field from earlier initial conditions is never ready, even when its coefficients match', async ({ page }) => {
  await openIsolatedPage(page);
  const result=await page.evaluate(async()=>{
    const settingsModule='/src/settings.ts',cacheModule='/src/render/cache.ts',mieModule='/src/render/mie.ts',weatherModule='/src/weather/client.ts';
    const {defaults,presets}=await import(settingsModule),{cacheOptics}=await import(cacheModule),{particleOptics}=await import(mieModule),{WeatherClient}=await import(weatherModule);
    const optics=cacheOptics([particleOptics(defaults.aerosolRadius,0.35,[1.5,0.01]),particleOptics(defaults.cloudRadius,0.35,[1.333,1e-9])]);
    const humid={...defaults,...presets['Humid afternoon'],paused:true},flat={...humid,lapseRate:0};
    const received:PreparedWeatherSnapshot[]=[];let waiting:(()=>void)|undefined;
    const client=new WeatherClient(humid,(snapshot:PreparedWeatherSnapshot)=>{received.push(snapshot);waiting?.();});
    const reply=()=>new Promise<void>(resolve=>{waiting=resolve;});
    const wet=(snapshot:PreparedWeatherSnapshot)=>snapshot.data.reduce((count:number,value:number)=>count+(value>0 ? 1 : 0),0);
    let next=reply();client.configure(humid,optics);await next;
    const initial={matches:client.matches(humid),wet:wet(received.at(-1)!)};
    // The lapse edit reaches the worker at once; the restart is debounced.
    next=reply();client.configure(flat,optics);await next;
    const edited={matches:client.matches(flat),wet:wet(received.at(-1)!)};
    // Restart while a reply for the old run is still on its way: only the new run is accepted.
    next=reply();client.configure({...flat,aerosol:0.02},optics);client.reset(flat);client.configure(flat,optics);await next;
    const restarted={matches:client.matches(flat),wet:wet(received.at(-1)!),revisions:received.map(snapshot=>snapshot.revision)};
    client.dispose();
    return {initial,edited,restarted};
  });
  expect(result.initial).toEqual({matches:true,wet:expect.any(Number)});
  expect(result.initial.wet).toBeGreaterThan(0);
  // Coefficients match the edit, but the water evolved from 6.5 K/km.
  expect(result.edited.matches).toBe(false);
  expect(result.edited.wet).toBe(result.initial.wet);
  expect(result.restarted).toEqual({matches:true,wet:0,revisions:[1,1,2]});
});

test('an optical slider burst during a long step prepares one field for the newest settings', async ({ page }) => {
  await openIsolatedPage(page);
  const result=await page.evaluate(async()=>{
    const settingsModule='/src/settings.ts',cacheModule='/src/render/cache.ts',mieModule='/src/render/mie.ts',weatherModule='/src/weather/client.ts';
    const {defaults,presets}=await import(settingsModule),{cacheOptics,diffusionFromOptics}=await import(cacheModule),{particleOptics}=await import(mieModule),{WeatherClient}=await import(weatherModule);
    const optics=cacheOptics([particleOptics(defaults.aerosolRadius,0.35,[1.5,0.01]),particleOptics(defaults.cloudRadius,0.35,[1.333,1e-9])]);
    const settings={...defaults,...presets['Humid afternoon'],paused:false,timeScale:600};
    let accepted:PreparedWeatherSnapshot|undefined,waiting:(()=>void)|undefined;
    const client=new WeatherClient(settings,(snapshot:PreparedWeatherSnapshot)=>{accepted=snapshot;waiting?.();});
    const reply=()=>new Promise<void>(resolve=>{waiting=resolve;});
    // Every reply the worker sends, including obsolete ones the client ignores.
    let replies=0,bytes=0;
    (client as unknown as {worker:Worker}).worker.addEventListener('message',(event:MessageEvent<PreparedWeatherSnapshot>)=>{
      replies++;const t=event.data.transport;
      bytes+=event.data.data.byteLength+t.majorants.byteLength+(t.diffusion?.byteLength??0)+(t.absorption?.byteLength??0);
    });
    let next=reply();client.configure(settings,optics);await next;
    replies=0;bytes=0;
    const start=performance.now();
    client.update(0.3,settings); // 180 simulated seconds.
    let latest=settings;
    for(let i=7;i<=30;i++){latest={...settings,aerosol:i/1000};client.configure(latest,optics);await new Promise(resolve=>setTimeout(resolve,0));}
    while(!client.matches(latest)){next=reply();await next;}
    const finalMs=performance.now()-start,snapshot=accepted!;
    const serial=diffusionFromOptics(snapshot,latest,optics);
    let difference=0;
    for(let i=0;i<serial.diffusion.length;i++) difference=Math.max(difference,Math.abs(serial.diffusion[i]-snapshot.transport.diffusion![i]),Math.abs(serial.absorption[i]-snapshot.transport.absorption![i]));
    client.dispose();
    return {replies,bytes,finalMs,difference,seconds:snapshot.stats.seconds};
  });
  await test.info().attach('burst',{body:JSON.stringify(result),contentType:'application/json'});
  // The step and one coalesced configuration: the 23 obsolete edits are never prepared.
  expect(result.replies).toBe(2);
  expect(result.difference).toBe(0);
  expect(result.seconds).toBeGreaterThan(170);
});
