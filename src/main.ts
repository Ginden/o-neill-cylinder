import './style.css';
import { defaults, presets, weatherKeys } from './settings';
import type { Settings } from './settings';
import { angularVelocity, backgroundAt, boundaryDistance, MAX_VAPOR_MIXING_RATIO, wallHumidity } from './physics';
import { RenderClient } from './render/client';
import { Navigation } from './render/navigation';
import { layout } from './ui/layout';
import { formatValue, parseSettings, sliders, syncControls } from './ui/controls';
import { icon } from './ui/icons';

const settings = { ...defaults };
const params = new URLSearchParams(location.search);
let linkError = '';
if (params.has('s')) {
  try { Object.assign(settings, parseSettings(JSON.parse(atob(params.get('s')!)))); }
  catch { linkError = 'This experiment link is invalid. Loaded the default experiment.'; }
}
document.querySelector<HTMLDivElement>('#app')!.innerHTML = layout(settings);
syncControls(settings);
if (params.has('s')) (document.getElementById('preset') as HTMLSelectElement).value = 'Custom';

const element = <T extends HTMLElement = HTMLElement>(id: string) => document.getElementById(id) as T;
const canvas = element<HTMLCanvasElement>('scene');
let toastTimer: ReturnType<typeof setTimeout>;
function toast(message: string) {
  const node = element('toast');
  node.textContent = message;
  node.hidden = false;
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => { node.hidden = true; }, 5000);
}

function saveFile(url: string, name: string) {
  const a = document.createElement('a');
  a.href = url; a.download = name; a.click();
}

function start() {
  const renderer = new RenderClient(canvas, settings, error => {
    cancelAnimationFrame(frameHandle); showRendererError(error);
  });
  const navigation = new Navigation(renderer.camera, canvas, settings);
  element<HTMLButtonElement>('snapshot').disabled = true;
  let resetTimer: ReturnType<typeof setTimeout>;
  let elapsed = 0;
  let previous = performance.now();
  const cameraDirection = renderer.camera.position.clone();

  function resize() {
    renderer.resize(canvas.clientWidth, canvas.clientHeight);
  }
  new ResizeObserver(resize).observe(element('scene').parentElement!);
  resize();

  function refresh(changed: (keyof Settings)[], resetCamera = false) {
    settings.terrainHeight = Math.min(settings.terrainHeight, settings.radius * 0.2);
    renderer.apply(settings);
    if (changed.includes('quality')) resize();
    if (resetCamera || changed.includes('view') || changed.includes('radius') || changed.includes('length') || changed.includes('terrainHeight')) {
      navigation.setView(settings.view);
    }
    if (changed.some(key => weatherKeys.includes(key))) {
      clearTimeout(resetTimer);
      resetTimer = setTimeout(() => renderer.resetWeather(), 180);
    }
    for (const node of document.querySelectorAll<HTMLElement>('[data-clouds]')) node.hidden = !settings.clouds;
    element('speed-label').textContent = settings.clouds && settings.pressure > 0 ? `${settings.timeScale}×` : 'Weather off';
    element<HTMLButtonElement>('pause').disabled = !settings.clouds || settings.pressure <= 0;
    element<HTMLButtonElement>('pause').innerHTML = icon(settings.paused ? 'play' : 'pause');
    element<HTMLButtonElement>('pause').setAttribute('aria-label', settings.paused ? 'Resume weather' : 'Pause weather');
    for (const button of document.querySelectorAll<HTMLButtonElement>('[data-view]')) {
      button.setAttribute('aria-pressed', String(button.dataset.view === settings.view));
    }
  }

  for (const specs of Object.values(sliders)) for (const spec of specs) {
    element<HTMLInputElement>(spec.key).addEventListener('input', event => {
      const value = Number((event.target as HTMLInputElement).value);
      settings[spec.key] = spec.logarithmic ? 2 ** value : value;
      element(`${spec.key}-value`).textContent = formatValue(spec, settings[spec.key]);
      if (spec.key === 'radius' || spec.key === 'terrainHeight') {
        settings.terrainHeight = Math.min(settings.terrainHeight, settings.radius * 0.2);
        const relief = sliders.habitat.find(s => s.key === 'terrainHeight')!;
        element<HTMLInputElement>('terrainHeight').value = String(settings.terrainHeight);
        element('terrainHeight-value').textContent = formatValue(relief, settings.terrainHeight);
      }
      element<HTMLSelectElement>('preset').value = 'Custom';
      refresh([spec.key]);
    });
  }
  for (const key of ['clouds','atmosphere','denoise','adaptiveExposure','stopWhenConverged'] as const) element<HTMLInputElement>(key).addEventListener('change', event => {
    settings[key] = (event.target as HTMLInputElement).checked;
    refresh([key]);
    element<HTMLSelectElement>('preset').value = 'Custom';
  });
  for (const key of ['lightMode','quality','diagnostic'] as const) element<HTMLSelectElement>(key).addEventListener('change', event => {
    Object.assign(settings, { [key]: (event.target as HTMLSelectElement).value });
    refresh([key]);
    element<HTMLSelectElement>('preset').value = 'Custom';
  });

  function loadExperiment(value: Settings) {
    Object.assign(settings, value);
    syncControls(settings);
    refresh(Object.keys(settings) as (keyof Settings)[], true);
  }
  element<HTMLSelectElement>('preset').addEventListener('change', event => {
    const name = (event.target as HTMLSelectElement).value;
    if (presets[name]) loadExperiment({ ...defaults, ...presets[name] });
  });
  element('reset-all').addEventListener('click', () => {
    loadExperiment({ ...defaults });
    element<HTMLSelectElement>('preset').value = 'Clear daylight';
    toast('Experiment reset.');
  });
  element('reset-weather').addEventListener('click', () => {
    clearTimeout(resetTimer); renderer.resetWeather(); toast('Weather restarted from the selected initial conditions.');
  });
  element('pause').addEventListener('click', () => { settings.paused = !settings.paused; refresh(['paused']); });
  for (const button of document.querySelectorAll<HTMLButtonElement>('[data-view]')) button.addEventListener('click', () => {
    settings.view = button.dataset.view as Settings['view']; refresh(['view']);
  });
  element('recenter').addEventListener('click', () => navigation.setView(settings.view));

  const tabs = [...document.querySelectorAll<HTMLButtonElement>('[data-tab]')];
  function selectTab(button: HTMLButtonElement) {
    for (const tab of tabs) {
      const selected = tab === button;
      tab.setAttribute('aria-selected', String(selected));
      tab.tabIndex = selected ? 0 : -1;
      element(`pane-${tab.dataset.tab}`).hidden = !selected;
    }
  }
  for (const [index,button] of tabs.entries()) {
    button.addEventListener('click', () => selectTab(button));
    button.addEventListener('keydown', event => {
      let next: number;
      if (event.key === 'ArrowRight') next = (index + 1) % tabs.length;
      else if (event.key === 'ArrowLeft') next = (index + tabs.length - 1) % tabs.length;
      else return;
      event.preventDefault(); selectTab(tabs[next]); tabs[next].focus();
    });
  }
  const dialog = element<HTMLDialogElement>('model-dialog');
  element('model-details').addEventListener('click', () => dialog.showModal());
  element('close-model').addEventListener('click', () => dialog.close());
  element('snapshot').addEventListener('click', async () => {
    try {
      const name = `oneill-${settings.view}-${Math.floor(renderer.stats.weather.seconds)}s.png`;
      const url = URL.createObjectURL(await renderer.screenshot());
      saveFile(url, name);
      setTimeout(() => URL.revokeObjectURL(url), 1000);
      toast('Saved the current view.');
    } catch (error) { toast(error instanceof Error ? error.message : 'Could not save this view.'); }
  });
  element('export-settings').addEventListener('click', () => {
    const url = URL.createObjectURL(new Blob([JSON.stringify(settings, null, 2)], { type: 'application/json' }));
    saveFile(url, 'oneill-experiment.json'); setTimeout(() => URL.revokeObjectURL(url), 1000);
  });
  element<HTMLInputElement>('import-settings').addEventListener('change', async event => {
    const input = event.target as HTMLInputElement;
    const file = input.files?.[0];
    if (!file) return;
    try {
      loadExperiment(parseSettings(JSON.parse(await file.text())));
      element<HTMLSelectElement>('preset').value = 'Custom';
      toast('Experiment imported. Weather starts from its initial conditions.');
    } catch (error) { toast(error instanceof Error ? error.message : 'Could not import this experiment.'); }
    input.value = '';
  });
  element('share').addEventListener('click', async () => {
    const url = new URL(location.href);
    url.searchParams.set('s', btoa(JSON.stringify(settings)));
    history.replaceState(null, '', url);
    try { await navigator.clipboard.writeText(url.toString()); toast('Experiment link copied. It includes settings, not evolved weather.'); }
    catch { toast('The experiment link is in the address bar. Copy it to share these settings.'); }
  });

  function updateReadouts() {
    const luminance=settings.diagnostic==='natural' ? renderer.stats.luminance : null;
    element('luminance').textContent=luminance===null ? settings.diagnostic!=='natural' ? 'Diagnostic layer' : renderer.stats.mode==='preview' ? 'Navigation preview' : 'Measuring…' : `${luminance>=1 ? luminance.toFixed(1) : luminance.toExponential(1)} cd/m²`;
    const omega = angularVelocity(settings);
    element('rotation').textContent = omega > 0 ? `${(2*Math.PI/omega/60).toFixed(2)} min / turn` : 'Not rotating';
    element('axis-pressure').textContent = `${(backgroundAt(0,settings).pressure/100).toFixed(0)} hPa`;
    renderer.camera.getWorldDirection(cameraDirection);
    const p = renderer.camera.position.toArray(), d = cameraDirection.toArray();
    const distance = boundaryDistance(p, d, settings.radius, settings.length);
    let column = 0;
    for (let i = 0; i < 24; i++) {
      const t = distance * (i + 0.5) / 24;
      const radius = Math.hypot(p[0]+d[0]*t,p[1]+d[1]*t);
      const b = backgroundAt(radius,settings);
      column += b.pressure / 101325 * 288.15 / b.temperature * distance / 24;
    }
    const transmission = settings.atmosphere ? Math.exp(-renderer.stats.clearAirBlueExtinction*column) : 1;
    element('sightline').textContent = `${distance.toFixed(1)} km · B ${(transmission*100).toFixed(0)}%`;
    const seconds = Math.floor(renderer.stats.weather.seconds);
    element('sim-time').textContent = [Math.floor(seconds/3600),Math.floor(seconds/60)%60,seconds%60].map(v => String(v).padStart(2,'0')).join(':');
    element('achieved-speed').textContent=!settings.paused && renderer.stats.weather.achievedSpeed>0 && renderer.stats.weather.achievedSpeed<settings.timeScale*0.9
      ? `Achieved ${renderer.stats.weather.achievedSpeed.toFixed(0)}× of ${settings.timeScale}× requested` : '';
    const moisture = wallHumidity(settings);
    element('humidity-limit').textContent = moisture.limited
      ? `Limited to ${moisture.humidity.toFixed(1)}% at this wall pressure and temperature: the moist model allows at most ${MAX_VAPOR_MIXING_RATIO*1000} g of vapor per kg of dry air.` : '';
    element('cloud-fraction').textContent = `${(renderer.stats.weather.cloudFraction*100).toFixed(1)}%`;
    element('max-wind').textContent = `${renderer.stats.weather.maxWind.toFixed(1)} m/s`;
    element('cloud-mass').textContent = `${(renderer.stats.weather.cloudMass/1e6).toFixed(1)} kt`;
    element<HTMLButtonElement>('snapshot').disabled = !renderer.stats.presentable;
    if (renderer.stats.raySize) element('render-state').textContent=renderer.stats.preparing
      ? renderer.stats.preparing==='shaders' ? 'Compiling path tracer…' : 'Preparing atmosphere…'
      : renderer.stats.stopReason==='complete'
      ? 'Diagnostic view · complete'
      : renderer.stats.stopReason
      ? `${renderer.stats.stopReason==='converged' ? 'Converged' : 'Sample limit'} · ${renderer.stats.samples.toLocaleString()} samples`
      : settings.diagnostic==='natural' && renderer.stats.mode==='path'
      ? `Path tracing · ${settings.clouds && !settings.paused && settings.pressure>0 ? 'live weather' : `${renderer.stats.samples} samples`} · ${renderer.stats.sampleRate.toFixed(1)} samples/s`
      : `${renderer.stats.mode==='preview' ? 'Navigation preview' : 'Diagnostic view'} · ${Math.round(renderer.stats.fps)} fps`;
  }

  refresh([]);
  if (linkError) toast(linkError);
  let frameHandle: number;
  function frame(now: number) {
    const actualDt = (now-previous)/1000;
    const dt = Math.min(actualDt,0.1);
    previous = now;
    navigation.update(dt);
    renderer.update(navigation.interacting);
    elapsed += actualDt;
    if (elapsed >= 0.5) {
      elapsed = 0;
      updateReadouts();
    }
    frameHandle = requestAnimationFrame(frame);
  }
  frameHandle = requestAnimationFrame(frame);
  document.addEventListener('visibilitychange', () => renderer.setVisible(!document.hidden));
  // A page entering the back/forward cache keeps its worker, suspended; a
  // restore resumes the same document without running startup again.
  window.addEventListener('pagehide', event => {
    cancelAnimationFrame(frameHandle);
    if (event.persisted) renderer.setVisible(false);
    else renderer.dispose();
  });
  window.addEventListener('pageshow', event => {
    if (!event.persisted) return;
    // Time away from the page is not simulated weather time; the worker also
    // restarts its clock when it becomes visible again.
    previous = performance.now(); elapsed = 0;
    renderer.setVisible(!document.hidden);
    frameHandle = requestAnimationFrame(frame);
  });
}

function showRendererError(error: unknown) {
  element('render-state').textContent = 'Renderer unavailable';
  element<HTMLButtonElement>('snapshot').disabled = true;
  const message = document.createElement('div');
  message.className = 'error-message';
  message.textContent = `The 3D renderer is unavailable. This experiment needs a browser with WebGL 2 enabled. ${error instanceof Error ? error.message : ''}`;
  element('scene').parentElement!.append(message);
  // Model notes remain available even when graphics initialization fails.
  element('model-details').addEventListener('click', () => element<HTMLDialogElement>('model-dialog').showModal());
  element('close-model').addEventListener('click', () => element<HTMLDialogElement>('model-dialog').close());
}

try { start(); }
catch (error) { showRendererError(error); }
