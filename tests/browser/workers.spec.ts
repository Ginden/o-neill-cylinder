import { expect, test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { openIsolatedPage } from './isolated';
import { captureErrors, renderReport, untilRender, waitForScene } from './canvas';

test('parallel optics agree with serial tables and discard superseded particle sizes', async ({ page }) => {
  await openIsolatedPage(page);
  const errors = captureErrors(page);
  const result = await page.evaluate(async () => {
    const poolModule = '/src/render/particles.ts', mieModule = '/src/render/mie.ts';
    const { ParticlePool } = await import(poolModule), { particleOptics } = await import(mieModule);
    const pool = new ParticlePool(3);
    type Table = { data: Float32Array; maximumExtinction: number; greenExtinction: number };
    const initial = await new Promise<[Table, Table]>(resolve => pool.request(0.15, 0.8, resolve));
    let staleResults = 0;
    pool.request(0.4, 20, () => staleResults++);
    pool.request(0.3, 12, () => staleResults++);
    const latest = await new Promise<[Table, Table]>(resolve => pool.request(0.15, 0.6, resolve));
    const expected = [particleOptics(0.15, 0.35, [1.5, 0.01]), particleOptics(0.6, 0.35, [1.333, 1e-9])];
    const differences = latest.map((actual, population) => {
      const reference = expected[population];
      let maximum = 0;
      for (let i = 0; i < actual.data.length; i++) maximum = Math.max(maximum, Math.abs(actual.data[i] - reference.data[i]));
      return { maximum, extinction: actual.maximumExtinction - reference.maximumExtinction, green: actual.greenExtinction - reference.greenExtinction };
    });
    pool.dispose();
    return { staleResults, differences, reusedAerosol: initial[0] === latest[0] };
  });
  expect(errors).toEqual([]);
  expect(result.staleResults).toBe(0);
  expect(result.reusedAerosol).toBe(true);
  for (const difference of result.differences) {
    expect(difference.maximum).toBeLessThan(1e-6);
    expect(difference.extinction).toBeCloseTo(0, 6);
    expect(difference.green).toBeCloseTo(0, 6);
  }
});

test('exports the worker canvas after resizing and changing quality', async ({ page }) => {
  const errors = captureErrors(page);
  await page.goto('/?s=' + Buffer.from(JSON.stringify({ quality: 'fast', clouds: false, paused: true })).toString('base64'));
  await waitForScene(page);
  const canvas = page.locator('#scene');
  await untilRender(page, { samplesAbove: 2 });
  const firstSize = (await renderReport(page)).raySize;
  await page.setViewportSize({ width: 900, height: 700 });
  await page.getByRole('tab', { name: 'display', exact: true }).click();
  await page.locator('#quality').selectOption('balanced');
  await untilRender(page, { raySizeNot: firstSize });
  // Balanced traces every display pixel; wait for a sample of that image.
  const expected = await canvas.evaluate((node: HTMLCanvasElement) =>
    `${Math.floor(node.clientWidth * devicePixelRatio)}×${Math.floor(node.clientHeight * devicePixelRatio)}`);
  await untilRender(page, { raySize: expected, samplesAbove: 0 });
  const dimensions = await canvas.evaluate((node: HTMLCanvasElement) => ({ width: node.width, height: node.height }));
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button', { name: /^Save image/ }).click();
  const download = await downloadEvent;
  const path = test.info().outputPath('worker-canvas.png');
  await download.saveAs(path);
  const png = await readFile(path);
  expect(png.subarray(0, 8)).toEqual(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  expect(png.readUInt32BE(16)).toBe(dimensions.width);
  expect(png.readUInt32BE(20)).toBe(dimensions.height);
  const range = await page.evaluate(async base64 => {
    const image = await createImageBitmap(await fetch(`data:image/png;base64,${base64}`).then(response => response.blob()));
    const context = new OffscreenCanvas(image.width, image.height).getContext('2d')!;
    context.drawImage(image, 0, 0);
    const pixels = context.getImageData(0, 0, image.width, image.height).data;
    let minimum = 255, maximum = 0;
    for (let i = 0; i < pixels.length; i += 4) { minimum = Math.min(minimum, pixels[i]); maximum = Math.max(maximum, pixels[i]); }
    image.close();
    return maximum - minimum;
  }, png.toString('base64'));
  expect(range).toBeGreaterThan(50);
  expect(errors).toEqual([]);
});

test('splitting GPU work preserves complete samples and abandons interrupted samples', async ({ page }) => {
  await openIsolatedPage(page);
  const result = await page.evaluate(async () => {
    const rendererModule = '/src/render/renderer.ts', settingsModule = '/src/settings.ts', navigationModule = '/src/render/navigation.ts';
    const { HabitatRenderer } = await import(rendererModule), { defaults } = await import(settingsModule), { Navigation } = await import(navigationModule);
    const canvas = document.createElement('canvas'); document.body.append(canvas);
    const settings = { ...defaults, quality: 'fast', clouds: false, paused: true, adaptiveExposure: false };
    const renderer = new HabitatRenderer(canvas, settings);
    const navigation = new Navigation(renderer.camera, canvas, settings);
    // Samples are compared across time: camera paths must not read the
    // surface light atlas, which keeps refining in between.
    renderer.material.uniforms.uSurfaceCache.value = false;
    renderer.resize(64, 48, 'fast', 1);
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const accumulate = async () => { while (renderer.samples < 3) { renderer.render(); await frame(); } };
    const read = () => {
      const target = renderer.targets[renderer.targetIndex];
      const pixels = new Float32Array(target.width * target.height * 4);
      renderer.renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels);
      return pixels;
    };
    await accumulate();
    const reference = read();
    // Force four small bands so SwiftShader can verify partial-frame behavior
    // without tracing a hardware-sized image. This exercises the production band renderer.
    renderer.bands = 4;
    navigation.setView('axis');
    while (!renderer.sampleInProgress) { renderer.render(); await frame(); }
    const partialSamples = renderer.samples;
    navigation.setView('valley');
    await accumulate();
    const actual = read();
    let maximumDifference = 0;
    for (let i = 0; i < reference.length; i++) maximumDifference = Math.max(maximumDifference, Math.abs(reference[i] - actual[i]));
    const error = renderer.renderer.getContext().getError();
    renderer.dispose(); canvas.remove();
    return { partialSamples, maximumDifference, error };
  });
  expect(result.partialSamples).toBe(0);
  expect(result.maximumDifference).toBeLessThan(1e-6);
  expect(result.error).toBe(0);
});

test('live cloud updates retain spectral history and pausing converges the frozen field', async ({ page }) => {
  // Over a hundred cloudy samples on a software rasterizer.
  test.slow();
  await openIsolatedPage(page);
  const errors = captureErrors(page);
  const result = await page.evaluate(async () => {
    const rendererModule = '/src/render/renderer.ts', settingsModule = '/src/settings.ts', navigationModule = '/src/render/navigation.ts', weatherModule = '/src/weather/solver.ts';
    const { HabitatRenderer } = await import(rendererModule), { defaults } = await import(settingsModule);
    const { Navigation } = await import(navigationModule), { WeatherSolver } = await import(weatherModule);
    const transportModule='/src/weather/transport.ts',{prepareWeather}=await import(transportModule);
    const settings = { ...defaults, quality: 'fast', clouds: true, humidity: 65, paused: true, adaptiveExposure: false };
    const canvas = document.createElement('canvas'); document.body.append(canvas);
    const renderer = new HabitatRenderer(canvas, settings);
    new Navigation(renderer.camera, canvas, settings);
    renderer.resize(32, 32, 'fast', 1);
    // Accumulation is tested with exact camera paths: reporting no cloud mass
    // keeps the scattered-light cache off; explicitly re-enable cloud tracking
    // after each update for this controlled exact-path experiment. Camera paths do not read the
    // surface light atlas. Either cache's evolving state would make samples
    // differ between the static and live runs. Droplets stay in the field.
    renderer.material.uniforms.uSurfaceCache.value = false;
    const solved = new WeatherSolver(settings).snapshot();
    const snapshot = { ...solved, stats: { ...solved.stats, cloudMass: 0 }, revision: 1 };
    renderer.setWeather(prepareWeather(snapshot,settings,renderer.transportOptics));
    renderer.material.uniforms.uClouds.value = true;
    const frame = () => new Promise<void>(resolve => requestAnimationFrame(() => resolve()));
    const sample = async () => {
      while (true) {
        const complete = renderer.render();
        await frame();
        if (complete && renderer.mode === 'path') break;
      }
      const target = renderer.targets[renderer.targetIndex];
      const pixels = new Float32Array(target.width * target.height * 4);
      renderer.renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels);
      return pixels;
    };
    // Recover each independent spectral sample from the static running means.
    // Then compare live GPU output to a CPU temporal average over those same rays.
    const means: Float32Array[] = [];
    for (let n = 0; n < 68; n++) means.push(await sample());
    renderer.apply({ ...settings, paused: false });
    renderer.material.uniforms.uClouds.value = true;
    renderer.resize(32, 32, 'fast', 1);
    const expected = new Float64Array(means[0].length);
    let difference = 0, scale = 0;
    for (let n = 0; n < 64; n++) {
      renderer.setWeather(prepareWeather(snapshot,settings,renderer.transportOptics));
      renderer.material.uniforms.uClouds.value = true;
      const actual = await sample();
      for (let i = 0; i < actual.length; i++) {
        const independent = (n + 1) * means[n][i] - n * (means[n - 1]?.[i] ?? 0);
        expected[i] += (independent - expected[i]) / Math.min(n + 1, 32);
        difference = Math.max(difference, Math.abs(actual[i] - expected[i]));
        scale = Math.max(scale, Math.abs(expected[i]));
      }
    }
    const liveSamples = renderer.samples;
    renderer.apply(settings);
    renderer.material.uniforms.uClouds.value = true;
    // A last in-flight weather snapshot may arrive after the pause command.
    renderer.setWeather(prepareWeather(snapshot,settings,renderer.transportOptics));
    renderer.material.uniforms.uClouds.value = true;
    const samplesAtPause = renderer.samples;
    let paused = new Float32Array(0);
    for (let n = 64; n < 68; n++) {
      paused = await sample();
      for (let i = 0; i < paused.length; i++) {
        const independent = (n + 1) * means[n][i] - n * means[n - 1][i];
        expected[i] += (independent - expected[i]) / (n - 64 + 33);
      }
    }
    let pausedDifference = 0;
    for (let i = 0; i < paused.length; i++) pausedDifference = Math.max(pausedDifference, Math.abs(paused[i] - expected[i]));
    const pausedSamples = renderer.samples;
    renderer.apply({ ...settings, paused: false });
    renderer.material.uniforms.uClouds.value = true;
    renderer.setWeather(prepareWeather({ ...snapshot, revision: 2 },settings,renderer.transportOptics));
    const resetSamples = renderer.samples;
    const error = renderer.renderer.getContext().getError();
    renderer.dispose(); canvas.remove();
    return { liveSamples, samplesAtPause, relativeDifference: difference / scale, pausedSamples, pausedDifference: pausedDifference / scale, resetSamples, error };
  });
  expect(errors).toEqual([]);
  expect(result.liveSamples).toBe(64);
  expect(result.relativeDifference).toBeLessThan(1e-5);
  expect(result.samplesAtPause).toBe(result.liveSamples);
  expect(result.pausedSamples).toBe(result.liveSamples+4);
  expect(result.pausedDifference).toBeLessThan(1e-5);
  expect(result.resetSamples).toBe(0);
  expect(result.error).toBe(0);
});

test('weather worker completes all requested substeps in a small fast-rotating habitat', async ({ page }) => {
  await openIsolatedPage(page);
  const seconds = await page.evaluate(async () => {
    const module='/src/settings.ts', {defaults}=await import(module);
    const cacheModule='/src/render/cache.ts',mieModule='/src/render/mie.ts';
    const {cacheOptics}=await import(cacheModule),{particleOptics}=await import(mieModule);
    const optics=cacheOptics([particleOptics(defaults.aerosolRadius,0.35,[1.5,0.01]),particleOptics(defaults.cloudRadius,0.35,[1.333,1e-9])]);
    const worker=new Worker(new URL('/src/weather/worker.ts',location.href),{type:'module'});
    try {
      return await new Promise<number>((resolve,reject) => {
        let initialized=false;
        worker.onerror=event=>reject(new Error(event.message));
        worker.onmessage=({data})=>{
          if (initialized) resolve(data.stats.seconds);
          else {initialized=true;worker.postMessage({type:'step',dt:180,revision:1});}
        };
        const settings={...defaults,clouds:true,radius:0.5,length:4,gravity:2,pressure:0};
        worker.postMessage({type:'reset',settings,revision:1});
        worker.postMessage({type:'transport',settings,optics,opticsRevision:1,revision:1});
      });
    } finally {worker.terminate();}
  });
  expect(seconds).toBeCloseTo(180,3);
});

test('shows achieved weather speed when a small habitat cannot reach the request', async ({ page }) => {
  const settings={quality:'fast',clouds:true,paused:false,radius:0.5,length:4,humidity:78,timeScale:600};
  await page.goto('/?s='+Buffer.from(JSON.stringify(settings)).toString('base64'));
  await page.getByRole('tab',{name:'weather',exact:true}).click();
  await page.waitForFunction(()=>/^Achieved \d+× of 600× requested$/.test(document.querySelector('#achieved-speed')?.textContent ?? ''));
  const text=await page.locator('#achieved-speed').textContent();
  const achieved=Number(text!.match(/\d+/)![0]);
  expect(achieved).toBeGreaterThan(0);
  expect(achieved).toBeLessThan(540);
});

test('reports humidity limited by the dilute moist model at low wall pressure', async ({ page }) => {
  const settings={quality:'fast',clouds:true,paused:true,humidity:78,pressure:23};
  await page.goto('/?s='+Buffer.from(JSON.stringify(settings)).toString('base64'));
  await page.getByRole('tab',{name:'weather',exact:true}).click();
  await page.waitForFunction(()=>/^Limited to 5\.9% /.test(document.querySelector('#humidity-limit')?.textContent ?? ''));
  await page.getByRole('tab',{name:'habitat',exact:true}).click();
  await page.locator('#pressure').fill('1013.25');
  await page.getByRole('tab',{name:'weather',exact:true}).click();
  await page.waitForFunction(()=>document.querySelector('#humidity-limit')?.textContent==='');
});

test('restarting weather between camera bands discards the partial sample and installs the newest field', async ({ page }) => {
  await openIsolatedPage(page);
  const result=await page.evaluate(async()=>{
    const module='/src/settings.ts',{defaults,presets}=await import(module);
    // Hold GPU completion after the first camera band, so the restart arrives
    // with a sample unfinished; record weather replies reaching the render worker.
    const source=`
      let holdAfterBand=true,held=false,cameraDraws=0,currentProgram=null;
      const cameraShaders=new Set(),cameraPrograms=new Set(),replies=[];
      const prototype=WebGL2RenderingContext.prototype;
      const shaderSource=prototype.shaderSource,attach=prototype.attachShader,use=prototype.useProgram,fence=prototype.fenceSync,wait=prototype.clientWaitSync;
      prototype.shaderSource=function(shader,text){if(text.includes('vec3 diagnosticColor('))cameraShaders.add(shader);return shaderSource.call(this,shader,text);};
      prototype.attachShader=function(program,shader){if(cameraShaders.has(shader))cameraPrograms.add(program);return attach.call(this,program,shader);};
      prototype.useProgram=function(program){currentProgram=program;return use.call(this,program);};
      for(const name of ['drawArrays','drawElements']){
        const draw=prototype[name];
        prototype[name]=function(...args){if(cameraPrograms.has(currentProgram))cameraDraws++;return draw.apply(this,args);};
      }
      prototype.fenceSync=function(...args){if(holdAfterBand&&cameraDraws>0)held=true;return fence.apply(this,args);};
      prototype.clientWaitSync=function(...args){return held ? this.TIMEOUT_EXPIRED : wait.apply(this,args);};
      const NativeWorker=globalThis.Worker;
      globalThis.Worker=class extends NativeWorker{constructor(...args){super(...args);this.addEventListener('message',event=>{
        if(event.data?.transport)replies.push({revision:event.data.revision,cloudMass:event.data.stats.cloudMass});
      });}};
      const send=globalThis.postMessage.bind(globalThis);
      globalThis.postMessage=(message,...args)=>send(message.type==='stats'?{...message,probe:{held,cameraDraws,replies:replies.slice()}}:message,...args);
      globalThis.addEventListener('message',event=>{
        if(event.data.type==='test-release'){holdAfterBand=false;held=false;event.stopImmediatePropagation();}
        if(event.data.type==='test-hold'){holdAfterBand=true;cameraDraws=0;event.stopImmediatePropagation();}
      });
      await import(${JSON.stringify(new URL('/src/render/worker.ts',location.href).href)});
      send({type:'test-ready'});
    `;
    type Reply={revision:number;cloudMass:number};
    type Message={type:string;message?:string;stats?:{samples:number;mode:string;accumulation:number;weather:{cloudMass:number}};probe?:{held:boolean;cameraDraws:number;replies:Reply[]}};
    const url=URL.createObjectURL(new Blob([source],{type:'application/javascript'})),worker=new Worker(url,{type:'module'});
    const history:Message[]=[],waiters:{accept:(message:Message)=>boolean;resolve:(message:Message)=>void;reject:(error:Error)=>void}[]=[];
    let failure:Error|undefined,acks=0;
    worker.onerror=event=>{failure=new Error(event.message);for(const waiter of waiters)waiter.reject(failure);};
    worker.onmessage=({data}:MessageEvent<Message>)=>{
      if(data.type==='error'){failure=new Error(data.message);for(const waiter of waiters)waiter.reject(failure);return;}
      if(data.type==='ack')acks++;
      history.push(data);
      for(let i=waiters.length-1;i>=0;i--)if(waiters[i].accept(data)){waiters[i].resolve(data);waiters.splice(i,1);}
    };
    const next=(accept:(message:Message)=>boolean)=>failure?Promise.reject(failure):new Promise<Message>((resolve,reject)=>{
      const found=history.find(accept);if(found){resolve(found);return;}waiters.push({accept,resolve,reject});
    });
    const sendState=async(state:object)=>{const before=acks;worker.postMessage({type:'state',state});await next(message=>message.type==='ack'&&acks>before);};
    try {
      await next(message=>message.type==='test-ready');
      // Several camera bands per sample: a balanced 200 × 400 density diagnostic,
      // which keeps drawing samples only with stopping disabled (one is final).
      const settings={...defaults,...presets['Humid afternoon'],paused:true,diagnostic:'density',quality:'balanced',stopWhenConverged:false};
      const state={settings,width:200,height:400,pixelRatio:1,position:[0.2,-3.8,-8.4],quaternion:[0,0,0,1],interacting:false,resetWeather:false};
      const canvas=new OffscreenCanvas(200,400);worker.postMessage({type:'init',canvas,state},[canvas]);
      const partial=await next(message=>message.probe?.held===true && message.stats!.mode==='path');
      await sendState({...state,resetWeather:true});
      const delivered=await next(message=>!!message.probe?.replies.some(reply=>reply.revision===2));
      worker.postMessage({type:'test-release'});
      const first=await next(message=>message.stats?.mode==='path'&&message.stats.samples>0);
      // Two restarts with different seeds before the first reply: only the last run may be drawn.
      worker.postMessage({type:'test-hold'});
      // Held again with the next sample partly drawn (the first hold had no complete sample).
      const heldAgain=await next(message=>message.probe?.held===true&&message.probe.cameraDraws>0&&message.stats!.samples>0);
      settings.seed=7;await sendState({...state,settings:{...settings},resetWeather:true});
      settings.seed=8;await sendState({...state,settings:{...settings},resetWeather:true});
      await next(message=>!!message.probe?.replies.some(reply=>reply.revision===4));
      worker.postMessage({type:'test-release'});
      const accumulation=heldAgain.stats!.accumulation;
      const second=await next(message=>message.stats?.mode==='path'&&message.stats.samples>0&&message.stats.accumulation>accumulation);
      return {partial,delivered,first,second,replies:second.probe!.replies};
    } finally {worker.terminate();URL.revokeObjectURL(url);}
  });
  expect(result.partial.stats!.samples).toBe(0);
  expect(result.first.stats!.samples).toBeGreaterThan(0);
  const last=result.replies.filter(reply=>reply.revision===4).at(-1)!,earlier=result.replies.filter(reply=>reply.revision===3);
  // Different seeds evolve different water; the drawn run reports the newest.
  expect(last.cloudMass).toBeGreaterThan(0);
  if(earlier.length) expect(earlier.at(-1)!.cloudMass).not.toBe(last.cloudMass);
  expect(result.second.stats!.weather.cloudMass).toBe(last.cloudMass);
});

test('clear air prepares only aerosols; enabling clouds prepares or reuses droplets', async ({ page }) => {
  await openIsolatedPage(page);
  const errors = captureErrors(page);
  const result = await page.evaluate(async () => {
    const poolModule = '/src/render/particles.ts', mieModule = '/src/render/mie.ts';
    const { ParticlePool } = await import(poolModule), { particleOptics } = await import(mieModule);
    // Count the row tasks each population sends to the pool's workers.
    const posted = [0, 0], send = Worker.prototype.postMessage;
    Worker.prototype.postMessage = function (this: Worker, message: { population?: number }, ...rest: unknown[]) {
      if (message?.population !== undefined) posted[message.population]++;
      return (send as (...args: unknown[]) => void).call(this, message, ...rest);
    } as Worker['postMessage'];
    type Table = { data: Float32Array } | null;
    const pool = new ParticlePool(3);
    const request = (aerosol: number, cloud: number | null) => new Promise<{ tables: [Table, Table]; posted: number[]; synchronous: boolean }>(resolve => {
      const before = [...posted];let returned = false;
      pool.request(aerosol, cloud, (tables: [Table, Table]) => resolve({ tables, posted: posted.map((count, i) => count - before[i]), synchronous: !returned }));
      returned = true;
    });
    const clear = await request(0.15, null);
    const cloudy = await request(0.15, 10);
    const off = await request(0.15, null);
    const back = await request(0.15, 10);
    // Rapid size changes while toggling: only the last request is delivered.
    // Clear air is answered at once from the cached aerosols; 12 µm droplets never are.
    let stale = 0, clearAgain = 0;
    pool.request(0.15, 12, () => stale++);
    pool.request(0.15, null, () => clearAgain++);
    const latest = await request(0.15, 14);
    const reference = particleOptics(14, 0.35, [1.333, 1e-9]);
    let difference = 0;
    for (let i = 0; i < reference.data.length; i++) difference = Math.max(difference, Math.abs(latest.tables[1]!.data[i] - reference.data[i]));
    pool.dispose();Worker.prototype.postMessage = send;
    const summary = (step: typeof clear) => ({ posted: step.posted, droplets: step.tables[1] !== null, synchronous: step.synchronous });
    return { clear: summary(clear), cloudy: summary(cloudy), off: summary(off), back: { ...summary(back), reused: back.tables[1] === cloudy.tables[1] }, stale, clearAgain, difference };
  });
  expect(errors).toEqual([]);
  // 41 spectral rows in tasks of four rows.
  expect(result.clear).toEqual({ posted: [11, 0], droplets: false, synchronous: false });
  expect(result.cloudy).toEqual({ posted: [0, 11], droplets: true, synchronous: false });
  expect(result.off).toEqual({ posted: [0, 0], droplets: false, synchronous: true });
  expect(result.back).toEqual({ posted: [0, 0], droplets: true, synchronous: true, reused: true });
  expect(result.stale).toBe(0);
  expect(result.clearAgain).toBe(1);
  expect(result.difference).toBeLessThan(1e-6);
});

test('clear-air images without droplet tables equal those with them', async ({ page }) => {
  await openIsolatedPage(page);
  const result = await page.evaluate(async () => {
    const rendererModule = '/src/render/renderer.ts', settingsModule = '/src/settings.ts', mieModule = '/src/render/mie.ts';
    const { HabitatRenderer } = await import(rendererModule), { defaults } = await import(settingsModule), { particleOptics } = await import(mieModule);
    const settings = { ...defaults, paused: true, clouds: false, denoise: false, adaptiveExposure: false, stopWhenConverged: false };
    const aerosol = particleOptics(settings.aerosolRadius, 0.35, [1.5, 0.01]), droplets = particleOptics(settings.cloudRadius, 0.35, [1.333, 1e-9]);
    const tick = () => new Promise<void>(resolve => setTimeout(resolve, 0));
    async function image(populations: unknown[]) {
      const h = new HabitatRenderer(document.createElement('canvas'), settings, populations);
      h.resize(48, 32, 'fast', 1);h.camera.position.set(0.2, -3.8, -8.4);
      h.material.uniforms.uSurfaceCache.value = false;h.surfaceSample = h.surfaceHistory = 4096;
      while (h.samples < 3) {h.render();await tick();}
      const target = h.targets[h.targetIndex], pixels = new Float32Array(target.width * target.height * 4);
      h.renderer.readRenderTargetPixels(target, 0, 0, target.width, target.height, pixels);h.dispose();
      return pixels;
    }
    // A key that differs from the renderer's settings would never become ready.
    const deferred = await image([aerosol, null]);
    const full = await image([aerosol, droplets]);
    let different = 0, lit = 0;
    for (let i = 0; i < deferred.length; i++) {if (deferred[i] !== full[i]) different++;if (i % 4 === 1 && deferred[i] > 0) lit++;}
    return { different, lit };
  });
  expect(result.lit).toBeGreaterThan(0);
  expect(result.different).toBe(0);
});
