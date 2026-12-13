import type { Settings } from '../settings';
import type { WeatherStats } from '../weather/solver';
import type { StopReason } from './convergence';

export interface RenderState {
  settings: Settings;
  width: number;
  height: number;
  pixelRatio: number;
  position: number[];
  quaternion: number[];
  interacting: boolean;
  resetWeather: boolean;
}

export interface RenderStats {
  samples: number;
  stopReason:StopReason;
  mode: 'preview' | 'path';
  preparing:'shaders'|'atmosphere'|null;
  raySize: string;
  /** Save image has a completed preview or path image of the current size. */
  presentable: boolean;
  /** Increments whenever accumulated samples are discarded. */
  accumulation: number;
  luminance: number | null;
  clearAirBlueExtinction: number;
  weather: WeatherStats;
  fps: number;
  sampleRate: number;
}

export type RenderRequest =
  | { type: 'init'; canvas: OffscreenCanvas; state: RenderState }
  | { type: 'state'; state: RenderState }
  | { type: 'visibility'; visible: boolean }
  | { type: 'screenshot'; id: number };

export type RenderResponse =
  | { type: 'ack' }
  | { type: 'stats'; stats: RenderStats }
  /** `null` when no completed image is drawn yet. */
  | { type: 'screenshot'; id: number; blob: Blob | null }
  | { type: 'error'; message: string };
