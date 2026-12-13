import { afterEach, expect, it, vi } from 'vitest';
import { WeatherClient } from '../src/weather/client';
import type { WeatherSnapshot } from '../src/weather/client';
import type { CacheOptics } from '../src/render/cache';
import { defaults } from '../src/settings';

class WeatherWorker {
  static current: WeatherWorker;
  onmessage!: (event: {data:WeatherSnapshot}) => void;
  requests: {type:string;dt?:number;revision:number;optics?:CacheOptics;opticsRevision?:number}[] = [];
  constructor() { WeatherWorker.current=this; }
  postMessage(message: {type:string;dt?:number;revision:number;optics?:CacheOptics;opticsRevision?:number}) {this.requests.push(message);}
  terminate() {}
  report(seconds: number, revision=1,opticsRevision=0) {
    this.onmessage({data:{ data:new Float32Array(1),dimensions:[1,1,1],revision,opticsRevision,transport:{majorants:new Float32Array(8),deep:false},
      stats:{seconds,achievedSpeed:0,maxWind:0,cloudMass:0,cloudFraction:0,maxTemperatureAnomaly:0} }});
  }
}
afterEach(() => vi.unstubAllGlobals());

it('reports elapsed simulation rather than the requested speed when the worker falls behind', () => {
  vi.stubGlobal('Worker',WeatherWorker);
  const settings={...defaults,clouds:true,paused:false,timeScale:600};
  let received:WeatherSnapshot|undefined;
  const client=new WeatherClient(settings,snapshot=>{received=snapshot;}),worker=WeatherWorker.current;
  worker.report(0);
  client.update(0.2,settings);
  expect(worker.requests.at(-1)?.dt).toBeCloseTo(120);
  client.update(2,settings); // Worker is busy: active real time continues to pass.
  worker.report(30);
  expect(client.stats.achievedSpeed).toBeCloseTo(30/2.2);
  expect(client.stats.seconds).toBe(30);
  expect(received?.stats.achievedSpeed).toBeCloseTo(30/2.2);
  // Pausing must not make the next active interval appear slower.
  client.update(100,{...settings,paused:true});
  client.update(0.2,settings);worker.report(50);
  expect(client.stats.achievedSpeed).toBeCloseTo(100);
  client.reset(settings);
  worker.report(1000,1); // A stale response cannot leak into the new run.
  expect(client.stats.achievedSpeed).toBe(0);
  expect(client.stats.seconds).toBe(50);
  worker.report(0,2);
  expect(client.stats.seconds).toBe(0);
  client.dispose();
});


it('waits for matching optical fields and resends particle summaries only when radii change', () => {
  vi.stubGlobal('Worker',WeatherWorker);
  const nodes=Array.from({length:4},()=>({extinction:2,scattering:1,g:0.5}));
  const optics:CacheOptics={aerosol:nodes,cloud:nodes,aerosolGreenExtinction:2,cloudMaximumExtinction:2};
  const settings={...defaults,clouds:true,paused:true};
  const client=new WeatherClient(settings,()=>{}),worker=WeatherWorker.current;
  client.configure(settings,optics);
  expect(worker.requests.at(-1)?.optics).toEqual(optics);
  expect(client.matches(settings)).toBe(false);
  worker.report(0,1,1);
  expect(client.matches(settings)).toBe(true);
  expect(client.configure({...settings,exposure:2,paused:false,timeScale:600},optics)).toBe(false);
  // An optical-only edit reuses the evolved field.
  const vacuum={...settings,aerosol:0.02};
  client.configure(vacuum,optics);
  expect(worker.requests.at(-1)?.optics).toBeUndefined();
  worker.report(300,1,1);
  expect(client.stats.seconds).toBe(0);
  expect(client.matches(vacuum)).toBe(false);
  worker.report(0,1,2);
  expect(client.matches(vacuum)).toBe(true);
  expect(client.matches(settings)).toBe(false);
  const changed={...vacuum,cloudRadius:20},newOptics={...optics,cloudMaximumExtinction:3};
  client.configure(changed,newOptics);
  expect(worker.requests.at(-1)?.optics).toEqual(newOptics);
  worker.report(0,1,3);
  expect(client.matches(changed)).toBe(true);
  client.dispose();
});

const nodes=Array.from({length:4},()=>({extinction:2,scattering:1,g:0.5}));
const optics:CacheOptics={aerosol:nodes,cloud:nodes,aerosolGreenExtinction:2,cloudMaximumExtinction:2};

it('rejects a field from earlier initial conditions until weather restarts with the edited ones', () => {
  vi.stubGlobal('Worker',WeatherWorker);
  const humid={...defaults,clouds:true,humidity:78,paused:true};
  const client=new WeatherClient(humid,()=>{}),worker=WeatherWorker.current;
  client.configure(humid,optics);worker.report(0,1,1);
  expect(client.matches(humid)).toBe(true);
  // The page sends the edit at once and restarts weather 180 ms later. The
  // worker prepares coefficients for it on the old run's field meanwhile.
  const flat={...humid,lapseRate:0};
  client.configure(flat,optics);worker.report(0,1,2);
  expect(client.matches(flat)).toBe(false);
  // Returning to the original value before the restart makes the field valid again.
  client.configure(humid,optics);worker.report(0,1,3);
  expect(client.matches(humid)).toBe(true);
  client.configure(flat,optics);worker.report(0,1,4);
  client.reset(flat);client.configure(flat,optics);
  expect(client.matches(flat)).toBe(false);
  worker.report(0,2,5);
  expect(client.matches(flat)).toBe(true);
  // Optical edits and resuming keep the evolved field and its simulation time.
  client.update(0.2,{...flat,paused:false});worker.report(240,2,5);
  const hazy={...flat,aerosol:0.03};
  client.configure(hazy,optics);worker.report(240,2,6);
  expect(client.matches(hazy)).toBe(true);
  expect(client.stats.seconds).toBe(240);
  expect(worker.requests.filter(request=>request.type==='reset')).toHaveLength(2);
  // Without clouds the field is not drawn, so a pending restart holds nothing back.
  const clear={...hazy,clouds:false};client.configure(clear,optics);worker.report(240,2,7);
  expect(client.matches({...clear,sunAzimuth:120})).toBe(true);
  client.dispose();
});

it('coalesces optical edits during a long step into one configuration with the newest settings', () => {
  vi.stubGlobal('Worker',WeatherWorker);
  const settings={...defaults,clouds:true,humidity:78,paused:false,timeScale:600};
  let received:WeatherSnapshot|undefined;
  const client=new WeatherClient(settings,snapshot=>{received=snapshot;}),worker=WeatherWorker.current;
  client.configure(settings,optics);worker.report(0,1,1);
  client.update(0.3,settings);
  expect(worker.requests.at(-1)).toMatchObject({type:'step',dt:180});
  const sent=worker.requests.length;
  let latest=settings;
  for(let i=7;i<=30;i++){
    latest={...settings,aerosol:i/1000};
    // A radius change in the middle of the burst must still reach the worker.
    if(i===15) latest={...latest,cloudRadius:20};
    if(i>15) latest={...latest,cloudRadius:20};
    expect(client.configure(latest,optics)).toBe(true);
    client.update(0.3,latest); // No step is queued behind the outstanding one either.
  }
  expect(worker.requests).toHaveLength(sent);
  // The step's reply is obsolete, but it frees the worker for one configuration.
  worker.report(180,1,1);
  expect(received?.stats.seconds).toBe(0);
  expect(worker.requests).toHaveLength(sent+1);
  expect(worker.requests.at(-1)).toMatchObject({type:'transport',opticsRevision:25,optics});
  expect((worker.requests.at(-1) as unknown as {settings:typeof latest}).settings).toEqual(latest);
  expect(client.matches(latest)).toBe(false);
  worker.report(180,1,25);
  expect(client.matches(latest)).toBe(true);
  expect(client.stats.seconds).toBe(180);
  // Radii the worker already has are not resent; a restart drops an unsent edit.
  client.configure({...latest,aerosol:0.04},optics);
  expect(worker.requests.at(-1)?.optics).toBeUndefined();
  client.configure({...latest,aerosol:0.05},optics);
  client.reset(latest);client.configure(latest,optics);
  worker.report(180,1,26);
  const transports=worker.requests.filter(request=>request.type==='transport');
  expect(transports.at(-1)).toMatchObject({revision:2,opticsRevision:28});
  client.dispose();
});
