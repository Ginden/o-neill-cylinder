import { HabitatRenderer } from './renderer';
import { ParticlePool } from './particles';
import { particleKey } from './particles';
import type { Populations } from './particles';
import { cacheOptics } from './cache';
import type { CacheOptics } from './cache';
import { WeatherClient } from '../weather/client';
import type { WeatherSnapshot } from '../weather/client';
import type { RenderRequest, RenderResponse, RenderState } from './protocol';

let canvas: OffscreenCanvas;
let renderer: HabitatRenderer | undefined;
let weather: WeatherClient;
let latestWeather: WeatherSnapshot | undefined;
let weatherDirty = false;
let state: RenderState;
let populations: Populations | undefined;
let transportOptics:CacheOptics|undefined;
let particleState = '';
let appliedState = '';
let appliedPopulations:Populations|undefined;
let size = '';
let previous = performance.now();
let lastStats = 0;
let lastReport = '';
let lastRate = 0;
let frames = 0;
let paths = 0;
let fps = 0;
let sampleRate = 0;
let frameHandle = 0;
let refinementHandle: ReturnType<typeof setTimeout>;
let visible = true;
let fastRefinement=false;
const refinementChannel=new MessageChannel();
refinementChannel.port1.onmessage=()=>{
  if (!fastRefinement) return;
  fastRefinement=false;if (visible) frame(performance.now());
};
let failed = false;

function stopFrames() { fastRefinement=false;cancelAnimationFrame(frameHandle); clearTimeout(refinementHandle); }

function post(message: RenderResponse) { self.postMessage(message); }
function fail(error: unknown) {
  if (failed) return;
  failed = true;
  stopFrames();
  particles.dispose();
  weather?.dispose();
  post({ type: 'error', message: error instanceof Error ? error.message : String(error) });
}
const particles = new ParticlePool(undefined, event => fail(new Error(event.message)));

function applyState() {
  if (failed) return;
  const nextState = JSON.stringify(state.settings);
  const created=!renderer;
  if (!renderer) {
    renderer = new HabitatRenderer(canvas, state.settings, populations??null);
    appliedState = nextState;
    appliedPopulations=populations;
  } else if (appliedState !== nextState || appliedPopulations!==populations) {
    renderer.apply(state.settings, populations??null);
    appliedState = nextState;
    appliedPopulations=populations;
  }
  renderer.transportReady=!!populations && weather.matches(state.settings);
  const nextSize = JSON.stringify([state.width, state.height, state.pixelRatio, state.settings.quality]);
  if (nextSize !== size) {
    renderer.resize(state.width, state.height, state.settings.quality, state.pixelRatio);
    size = nextSize;
  }
  if (created) void renderer.compile().catch(fail);
}

function configureWeather() {
  if (transportOptics && weather.configure(state.settings,transportOptics)) {
    latestWeather=undefined;weatherDirty=false;
  }
}

function updateState(next: RenderState) {
  state = next;
  if (state.resetWeather) weather.reset(state.settings);
  // Clear air needs no droplet table; enabling clouds requests it (or reuses it).
  const key = particleKey(state.settings);
  if (key !== particleState) {
    particleState = key;
    populations = undefined;transportOptics=undefined;
    particles.request(state.settings.aerosolRadius, state.settings.clouds ? state.settings.cloudRadius : null, result => {
      populations = result;transportOptics=cacheOptics(result);
      try { configureWeather();applyState(); } catch (error) { fail(error); }
    });
  }
  configureWeather();applyState();
  post({ type: 'ack' });
}

function frame(now: number) {
  if (failed) return;
  try {
    weather.update((now - previous) / 1000, state.settings);
    previous = now;
    const prepared=weather.matches(state.settings);
    if (!renderer?.sampleInProgress) applyState();
    if (renderer) {
      if (prepared && weatherDirty && !renderer.sampleInProgress) {
        renderer.setWeather(latestWeather!);
        weatherDirty = false;
      }
      renderer.camera.position.fromArray(state.position);
      renderer.camera.quaternion.fromArray(state.quaternion);
      if (renderer.render(state.interacting)) {
        frames++;
        if (renderer.mode === 'path') paths++;
      }
      // Count submitted paths directly, including accumulation resets from weather.
      if (now - lastRate >= 500) {
        fps = frames * 1000 / (now - lastRate);
        sampleRate = paths * 1000 / (now - lastRate);
        frames = 0; paths = 0; lastRate = now;
      }
      // Every change of the image's state is reported as it happens; readouts
      // also refresh ten times a second.
      const report = [renderer.samples, renderer.stopReason,renderer.mode, renderer.preparing, renderer.raySize, renderer.presentable, renderer.accumulation].join();
      if (report !== lastReport || now - lastStats >= 100) {
        post({ type: 'stats', stats: {
          samples: renderer.samples, stopReason:renderer.stopReason,mode: renderer.mode, preparing:renderer.preparing, raySize: renderer.raySize, presentable: renderer.presentable, accumulation: renderer.accumulation,
          luminance: renderer.luminance(), clearAirBlueExtinction: renderer.clearAirBlueExtinction,
          weather: weather.stats, fps, sampleRate
        } });
        lastStats = now; lastReport = report;
      }
    }
    if (visible) {
      // Refinement is fenced by the GPU, not the monitor refresh. Yield between
      // bands without wasting a whole vsync waiting for a fence to signal.
      if (renderer?.mode === 'path' && !renderer.stopReason && !state.interacting) {
        if (renderer.canSubmitGpuWork) {fastRefinement=true;refinementChannel.port2.postMessage(0);}
        else refinementHandle = setTimeout(() => {
          // A message task resets timer nesting; retain a real 1 ms yield
          // rather than letting nested polls clamp to 4 ms or spin at zero.
          fastRefinement=true;refinementChannel.port2.postMessage(0);
        }, 1);
      }
      else frameHandle = requestAnimationFrame(frame);
    }
  } catch (error) { fail(error); }
}

self.onmessage = ({ data }: MessageEvent<RenderRequest>) => {
  if (failed) return;
  try {
    if (data.type === 'init') {
      canvas = data.canvas;
      canvas.addEventListener('webglcontextlost', () => fail(new Error('The WebGL context was lost. Reload the page to restart the renderer.')), { once: true });
      weather = new WeatherClient(data.state.settings, snapshot => {
        latestWeather = snapshot;
        weatherDirty = true;
      });
      updateState(data.state);
      previous = lastRate = performance.now();
      frameHandle = requestAnimationFrame(frame);
    } else if (data.type === 'state') {
      const idle=!!renderer?.stopReason;
      updateState(data.state);
      // Input wakes an idle renderer in this task, without waiting for vsync.
      if (idle && visible) {stopFrames();frame(performance.now());}
    }
    else if (data.type === 'visibility') {
      if (visible === data.visible) return;
      visible = data.visible;
      stopFrames();
      if (visible) {
        previous = lastRate = performance.now(); frames = 0; paths = 0;
        frameHandle = requestAnimationFrame(frame);
      }
    } else if (!renderer?.presentable) post({ type: 'screenshot', id: data.id, blob: null });
    else {
      void canvas.convertToBlob({ type: 'image/png' }).then(blob => {
        post({ type: 'screenshot', id: data.id, blob });
      }).catch(fail);
    }
  } catch (error) { fail(error); }
};
