import type { Settings } from '../settings';
import { weatherInitialKey } from '../settings';
import { particleKey } from '../render/particles';
import type { WeatherStats } from './solver';
import type { CacheOptics } from '../render/cache';
import { weatherTransportKey } from './transport';
import type { PreparedWeatherSnapshot } from './transport';
export type { PreparedWeatherSnapshot as WeatherSnapshot } from './transport';

export class WeatherClient {
  private readonly worker = new Worker(new URL('./worker.ts', import.meta.url), { type: 'module' });
  private revision = 0;
  /** A step or optical configuration is on the worker, which answers each
   * with exactly one snapshot (resets have no reply). At most one at a time. */
  private awaiting = false;
  /** The newest optical configuration not yet sent; edits during a long step
   * replace it instead of each preparing and transferring a whole field. */
  private pending: Settings | null = null;
  private optics: CacheOptics | undefined;
  private opticsRevision=0;
  private transportState='';
  /** The initial conditions of the current run (a reset), not of the latest edit. */
  private fieldState='';
  /** Particle radii whose summaries the worker has actually received. */
  private sentParticles='';
  private ready=false;
  private accumulator = 0;
  private activeSeconds = 0;
  private measuredActiveSeconds = 0;
  private measuredSimulatedSeconds = 0;
  stats: WeatherStats = { seconds: 0, maxWind: 0, cloudMass: 0, cloudFraction: 0, maxTemperatureAnomaly: 0, achievedSpeed: 0 };

  constructor(settings: Settings, private readonly receive: (snapshot: PreparedWeatherSnapshot) => void) {
    this.worker.onmessage = (event: MessageEvent<PreparedWeatherSnapshot>) => {
      this.awaiting = false;
      // An obsolete reply still frees the worker for the newest configuration.
      if (this.pending) this.send(this.pending);
      if (event.data.revision !== this.revision || event.data.opticsRevision!==this.opticsRevision) return;
      this.ready=true;
      const elapsed=this.activeSeconds-this.measuredActiveSeconds;
      const advanced=event.data.stats.seconds!==this.measuredSimulatedSeconds;
      const achievedSpeed=advanced && elapsed>0 ? (event.data.stats.seconds-this.measuredSimulatedSeconds)/elapsed : this.stats.achievedSpeed;
      this.stats = {...event.data.stats,achievedSpeed};
      if (advanced) {
        this.measuredActiveSeconds=this.activeSeconds;
        this.measuredSimulatedSeconds=event.data.stats.seconds;
      }
      this.receive({...event.data,stats:this.stats});
    };
    this.reset(settings);
  }

  reset(settings: Settings) {
    this.revision++;
    this.ready=false;this.transportState='';this.fieldState=weatherInitialKey(settings);
    this.pending=null;
    this.accumulator = 0;
    this.activeSeconds=this.measuredActiveSeconds=this.measuredSimulatedSeconds=0;
    this.stats.achievedSpeed=0;
    this.worker.postMessage({ type: 'reset', settings: { ...settings }, revision: this.revision });
  }

  /** Reprepare paused fields too. Old step/configuration replies are ignored,
   * and the renderer waits for a snapshot matching these optical settings. */
  configure(settings:Settings,optics:CacheOptics) {
    const key=weatherTransportKey(settings);
    if (key===this.transportState) return false;
    this.opticsRevision++;this.ready=false;this.transportState=key;this.optics=optics;
    if (this.awaiting) this.pending={...settings};
    else this.send(settings);
    return true;
  }

  private send(settings:Settings) {
    const particles=particleKey(settings);
    this.worker.postMessage({type:'transport',settings:{...settings},revision:this.revision,opticsRevision:this.opticsRevision,
      optics:particles!==this.sentParticles ? this.optics : undefined});
    this.sentParticles=particles;this.pending=null;this.awaiting=true;
  }

  /** The field is usable for these settings: its optical preparation matches,
   * and, when clouds are drawn, it evolved from their initial conditions. An
   * edit to those (which the page debounces before restarting weather)
   * invalidates it at once; without clouds the field is never rendered. */
  matches(settings:Settings) {
    return this.ready && this.transportState===weatherTransportKey(settings)
      && (!settings.clouds || this.fieldState===weatherInitialKey(settings));
  }

  update(deltaSeconds: number, settings: Settings) {
    if (settings.paused || !settings.clouds || settings.pressure <= 0) {this.stats.achievedSpeed=0;return;}
    this.activeSeconds += deltaSeconds;
    this.accumulator += deltaSeconds;
    if (!this.ready || this.awaiting || this.accumulator < 0.12) return;
    this.awaiting = true;
    const dt = Math.min(this.accumulator, 0.3) * settings.timeScale;
    this.accumulator = 0;
    this.worker.postMessage({ type: 'step', dt, revision: this.revision });
  }

  dispose() { this.worker.terminate(); }
}
