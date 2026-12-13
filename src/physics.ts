import type { Settings } from './settings';
import { dot, exteriorPath, glassPlate, mirrorGeometry, reflect, sunDirection, windowOpening, type Vec3 } from './optics';

export const AIR_GAS_CONSTANT = 287.05;
export const HEAT_CAPACITY = 1005;
export const LATENT_HEAT = 2.5e6;
export const EARTH_GRAVITY = 9.80665;
export const RAYLEIGH_PER_KM = [0.005802, 0.013558, 0.0331] as const;

/** Wavelength-dependent dry-air coefficient, at 1013.25 hPa and 288.15 K. */
export function rayleighPerKm(wavelengthNm:number) {
  const index=(lambda:number)=>{
    const sigma2=1/(lambda/1000)**2;
    const n=1+1e-8*(8342.13+2406030/(130-sigma2)+15997/(38.9-sigma2));
    return (n*n-1)/(n*n+2);
  };
  return 0.013558*(550/wavelengthNm)**4*(index(wavelengthNm)/index(550))**2;
}

export function angularVelocity(s: Pick<Settings, 'gravity' | 'radius'>): number {
  return Math.sqrt(s.gravity * EARTH_GRAVITY / (s.radius * 1000));
}

export function effectiveAltitude(radiusKm: number, radialKm: number): number {
  return (radiusKm * radiusKm - radialKm * radialKm) / (2 * radiusKm);
}

/** Hydrostatic ideal gas in the centrifugal potential, with a specified lapse. */
export function backgroundAt(radialKm: number, s: Settings) {
  const h = effectiveAltitude(s.radius, Math.min(radialKm, s.radius)) * 1000;
  const wallT = s.temperature + 273.15;
  const lapse = s.lapseRate / 1000;
  const temperature = wallT - lapse * h;
  const g = s.gravity * EARTH_GRAVITY;
  const pressure = s.pressure * 100 * (lapse < 1e-8
    ? Math.exp(-g * h / (AIR_GAS_CONSTANT * wallT))
    : Math.pow(temperature / wallT, g / (AIR_GAS_CONSTANT * lapse)));
  const density = pressure / (AIR_GAS_CONSTANT * temperature);
  return { temperature, pressure, density, altitude: h };
}

/** Saturation vapor pressure over liquid water (Magnus), in Pa. */
export function saturationVaporPressure(temperature: number) {
  const celsius = temperature - 273.15;
  return 611.2 * Math.exp(17.67 * celsius / (celsius + 243.5));
}

/** Vapor per dry air (kg/kg) at a vapor partial pressure, in Pa. Infinite at
 * or above the total pressure: water boils and no dry-air mixture exists. */
export function mixingRatio(vaporPressure: number, pressure: number) {
  return vaporPressure >= pressure ? Infinity : 0.622 * vaporPressure / (pressure - vaporPressure);
}

export function saturationMixingRatio(temperature: number, pressure: number): number {
  return pressure <= 0 ? 0 : mixingRatio(saturationVaporPressure(temperature), pressure);
}

/** The moist model is dilute: buoyancy is linear in vapor and the background
 * is dry air. Vapor never exceeds 40 g per kg of dry air (moist Earth air
 * holds at most about 35). Near boiling, low wall pressure limits humidity. */
export const MAX_VAPOR_MIXING_RATIO = 0.04;

/** Vapor mixing ratio for a relative humidity (%), applied to the vapor
 * partial pressure and limited to the dilute range. Also returns the relative
 * humidity actually used, which falls below the request where it is limited. */
export function humidAir(temperature: number, pressure: number, humidity: number) {
  if (pressure <= 0 || humidity <= 0) return { vapor: 0, humidity: 0, limited: false };
  const saturation = saturationVaporPressure(temperature), requested = saturation * humidity / 100;
  const limit = MAX_VAPOR_MIXING_RATIO * pressure / (0.622 + MAX_VAPOR_MIXING_RATIO);
  const vaporPressure = Math.min(requested, limit);
  return { vapor: mixingRatio(vaporPressure, pressure), humidity: 100 * vaporPressure / saturation, limited: requested > limit };
}

/** Wall humidity of an experiment's initial weather. */
export function wallHumidity(s: Settings) {
  const wall = backgroundAt(s.radius, s);
  return humidAir(wall.temperature, wall.pressure, s.humidity);
}

export interface MoistParcel {temperature:number;vapor:number;cloud:number}

/** Saturation adjustment conserves total water and cp*T + Lv*qv. An output
 * parcel lets the grid reuse one object for all cells. */
export function equilibrate(temperature: number, vapor: number, cloud: number, pressure: number,
  result: MoistParcel = {temperature:0,vapor:0,cloud:0}) {
  if (pressure <= 0) {
    result.temperature=temperature;result.vapor=0;result.cloud=0;return result;
  }
  const total = vapor + cloud;
  const evaporatedTemperature = temperature - LATENT_HEAT * cloud / HEAT_CAPACITY;
  if (total <= saturationMixingRatio(evaporatedTemperature, pressure)) {
    result.temperature=evaporatedTemperature;result.vapor=total;result.cloud=0;return result;
  }
  const energy = HEAT_CAPACITY * temperature + LATENT_HEAT * vapor;
  let lo = 0, hi = total, q = vapor;
  // Safeguarded Newton on q - q_sat((energy - Lv*q)/cp) = 0.
  // The Magnus derivative is analytic; evolved parcels are already near the
  // root. The bracket also handles strongly supersaturated initial parcels.
  for (let iteration=0;iteration<16;iteration++) {
    const t=(energy-LATENT_HEAT*q)/HEAT_CAPACITY,c=t-273.15;
    const e=611.2*Math.exp(17.67*c/(c+243.5)),denominator=Math.max(pressure-e,1);
    const f=q-0.622*e/denominator;
    if (Math.abs(f)<1e-11) break;
    if (f>0) hi=q;else lo=q;
    const de=e*17.67*243.5/((c+243.5)*(c+243.5));
    const derivative=0.622*de*(pressure-e>1 ? pressure/(denominator*denominator) : 1);
    const next=q-f/(1+LATENT_HEAT/HEAT_CAPACITY*derivative);
    q=next>lo && next<hi ? next : (lo+hi)*0.5;
  }
  result.temperature=(energy-LATENT_HEAT*q)/HEAT_CAPACITY;
  result.vapor=q;result.cloud=total-q;return result;
}

export function isWindow(theta: number, fraction: number): boolean {
  const phase = (theta + Math.PI / 2) / (2 * Math.PI / 3);
  const distance = Math.abs(phase - Math.round(phase));
  return distance > (1 - fraction) * 0.5;
}

/** Sun and mirror geometry of one experiment: route directions (direct, then
 * one per mirror) and the panels. Prepare it once to evaluate many points. */
export function sunlightRoutes(s: Settings) {
  const sun = sunDirection(s), panels = s.lightMode === 'mirrors' ? mirrorGeometry(s) : [];
  return { sun, panels, directions: [sun, ...panels.map(panel => reflect(sun, panel.normal))] as Vec3[] };
}
export type SunlightRoutes = ReturnType<typeof sunlightRoutes>;

/** Distance from an interior point to the sidewall or sealed endcap, in km. */
export function boundaryDistance(p: readonly number[], d: readonly number[], radius: number, length: number) {
  const a = d[0] ** 2 + d[1] ** 2;
  const b = p[0] * d[0] + p[1] * d[1];
  const c = p[0] ** 2 + p[1] ** 2 - radius ** 2;
  const side = a < 1e-12 ? Infinity : (-b + Math.sqrt(Math.max(0, b * b - a * c))) / a;
  const cap = Math.abs(d[2]) < 1e-12 ? Infinity : (Math.sign(d[2]) * length / 2 - p[2]) / d[2];
  return Math.min(side, cap);
}

/** Exterior throughput of each sunlight route to p (direct, then one per
 * mirror), as the renderer's openRoutes decides it for the Sun's centre: the
 * route leaves through a pane in the sidewall and its exterior path, including
 * blockers, ends travelling towards the Sun. A mirror route must reflect:
 * with the Sun in a mirror's plane its reflection is the direct route itself.
 * Zero for a closed route. */
export function routeThroughput(p: readonly number[], s: Settings, routes: SunlightRoutes = sunlightRoutes(s)) {
  return routes.directions.map((d, source) => {
    const t = boundaryDistance(p, d, s.radius, s.length);
    const opening = [p[0]+d[0]*t, p[1]+d[1]*t, p[2]+d[2]*t];
    if (!windowOpening(opening, s) || Math.abs(Math.hypot(opening[0], opening[1])-s.radius) > 0.001) return 0;
    const exterior = exteriorPath(opening.map((v, i) => v+d[i]*2e-4), d, s, routes.panels);
    return dot(exterior.direction, routes.sun) > 1-1e-9 && (source === 0 || exterior.bounces > 0) ? exterior.weight : 0;
  });
}

export function directIllumination(p: readonly number[], s: Settings, routes: SunlightRoutes = sunlightRoutes(s)) {
  let sum = 0;
  const r = Math.hypot(p[0], p[1]);
  for (const [source, throughput] of routeThroughput(p, s, routes).entries()) {
    if (throughput <= 0) continue;
    const d = routes.directions[source];
    const t = boundaryDistance(p, d, s.radius, s.length);
    const cosine = ((p[0]+d[0]*t)*d[0]+(p[1]+d[1]*t)*d[1])/s.radius;
    sum += throughput*glassPlate(cosine, s.windowTransmission).transmission
      *Math.max(0, -(p[0]*d[0]+p[1]*d[1])/Math.max(r, 0.001));
  }
  return sum * s.solarPower;
}

export function seededRandom(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    return state / 4294967296;
  };
}
