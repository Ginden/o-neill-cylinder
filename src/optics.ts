import type { Settings } from './settings';

export type Vec3 = [number, number, number];
export const SOLAR_ANGULAR_RADIUS = Math.asin(695700 / 149597870.7);
export const GLASS_IOR = 1.52;
export const FRAME_WIDTH_KM = 0.01;
export const dot = (a: readonly number[], b: readonly number[]) => a[0]*b[0]+a[1]*b[1]+a[2]*b[2];
export function reflect(d: readonly number[], n: readonly number[]): Vec3 {
  const scale = 2 * dot(d,n);
  return [d[0]-scale*n[0], d[1]-scale*n[1], d[2]-scale*n[2]];
}

export function sunDirection(s: Settings): Vec3 {
  const azimuth = s.sunAzimuth*Math.PI/180, elevation = s.sunElevation*Math.PI/180;
  return [Math.cos(azimuth)*Math.cos(elevation), Math.sin(azimuth)*Math.cos(elevation), Math.sin(elevation)];
}

/** Rectangular panels hinged at the anti-sunward end of each longitudinal window.
 * Their actual dimensions and deployment are independent of the Sun direction.
 */
export function mirrorGeometry(s: Settings) {
  const deployment = (45+s.mirrorTilt)*Math.PI/180;
  const halfLength = s.length/Math.SQRT2;
  const halfWidth = s.radius*Math.sin(Math.PI*s.windowFraction/3);
  return [-Math.PI/6, Math.PI/2, 7*Math.PI/6].map(angle => {
    const radial: Vec3 = [Math.cos(angle),Math.sin(angle),0];
    const across: Vec3 = [-radial[1],radial[0],0];
    const along: Vec3 = [radial[0]*Math.sin(deployment),radial[1]*Math.sin(deployment),Math.cos(deployment)];
    const normal: Vec3 = [radial[0]*Math.cos(deployment),radial[1]*Math.cos(deployment),-Math.sin(deployment)];
    const center: Vec3 = [radial[0]*s.radius+along[0]*halfLength,
      radial[1]*s.radius+along[1]*halfLength,-s.length/2+along[2]*halfLength];
    return { center, across, along, normal, halfWidth, halfLength };
  });
}

/** Whether each sunlight route (direct, then the three mirrors) can be
 * reflected by a pane on the way: a beam entering through one window must meet
 * another window across the habitat. In the plane across the axis, light
 * travelling at angle β that enters the wall at angle α leaves it at
 * 2β + π − α. Routes that cannot need no search for pane reflections.
 *
 * The test covers the whole solar disk, whose image in a plane mirror is a
 * disk of the same radius. A cone of half-angle r around a direction at polar
 * angle θ from the axis spans in-plane angles β ± asin(sin r / sin θ); near the
 * axis that is a wide range, and a disk containing the axis spans every β. The
 * margin covers the sampling of α and β; the test ignores the mirrors' finite
 * size and the habitat's length, so it is conservative. */
export function paneRouteSources(s: Settings): boolean[] {
  const sun = sunDirection(s);
  const routes: Vec3[] = [sun, ...(s.lightMode === 'mirrors' ? mirrorGeometry(s).map(panel => reflect(sun, panel.normal)) : [])];
  const centers = [-Math.PI / 6, Math.PI / 2, 7 * Math.PI / 6], half = s.windowFraction * Math.PI / 3, margin = 0.02;
  const inWindow = (angle: number) => centers.some(center => Math.abs(Math.atan2(Math.sin(angle - center), Math.cos(angle - center))) < half + margin);
  const crosses = (beta: number) => centers.some(center => Array.from({ length: 65 }, (_, k) => center - half + 2 * half * k / 64)
    .some(alpha => Math.cos(alpha - beta) < margin && inWindow(2 * beta + Math.PI - alpha)));
  return [0, 1, 2, 3].map(source => {
    const toward = routes[source];
    if (!toward) return false;
    const across = Math.hypot(toward[0], toward[1]);
    if (across <= Math.sin(SOLAR_ANGULAR_RADIUS)) return true; // The disk spans every β.
    const beta = Math.atan2(-toward[1], -toward[0]), spread = Math.asin(Math.sin(SOLAR_ANGULAR_RADIUS) / across);
    // Steps of at most 0.01 rad move the exit angle by at most the margin.
    const steps = Math.ceil(2 * spread / 0.01);
    return Array.from({ length: steps + 1 }, (_, k) => beta - spread + 2 * spread * k / steps).some(crosses);
  });
}

export function intersectMirror(p: readonly number[], d: readonly number[], panel: ReturnType<typeof mirrorGeometry>[number]) {
  const denominator = dot(d,panel.normal);
  if (Math.abs(denominator)<1e-10) return Infinity;
  const offset = panel.center.map((v,i)=>v-p[i]);
  const distance = dot(offset,panel.normal)/denominator;
  if (distance<=1e-5) return Infinity;
  const relative = p.map((v,i)=>v+d[i]*distance-panel.center[i]);
  return Math.abs(dot(relative,panel.across))<=panel.halfWidth && Math.abs(dot(relative,panel.along))<=panel.halfLength
    ? distance : Infinity;
}

/** Nearest hit of the closed hull (sidewall within its length, or an endcap
 * disc) beyond 1 cm, as the renderer's shellHit. */
export function shellHit(p: readonly number[], d: readonly number[], radius: number, length: number) {
  const a = d[0]*d[0]+d[1]*d[1], b = p[0]*d[0]+p[1]*d[1], c = p[0]*p[0]+p[1]*p[1]-radius*radius;
  const disc = b*b-a*c;
  let t = Infinity;
  if (a > 1e-12 && disc >= 0) {
    const root = Math.sqrt(disc), near = (-b-root)/a, far = (-b+root)/a;
    if (near > 1e-5 && Math.abs(p[2]+d[2]*near) <= length/2) t = near;
    else if (far > 1e-5 && Math.abs(p[2]+d[2]*far) <= length/2) t = far;
  }
  if (Math.abs(d[2]) > 1e-12) for (const z of [-length/2, length/2]) {
    const cap = (z-p[2])/d[2];
    if (cap > 1e-5 && Math.hypot(p[0]+d[0]*cap, p[1]+d[1]*cap) <= radius) t = Math.min(t, cap);
  }
  return t;
}

/** Light leaving the hull at p along d, traced through the exterior as the
 * renderer's exteriorPath does: the hull and a mirror's back face block it, a
 * mirror's front face reflects it. Returns the throughput, the number of
 * reflections and the final direction, which reaches the Sun only if it
 * equals the Sun direction. */
export function exteriorPath(p: readonly number[], d: readonly number[], s: Settings,
  panels: ReturnType<typeof mirrorGeometry>) {
  let weight = 1, q = [...p], direction: Vec3 = [d[0], d[1], d[2]];
  for (let bounce = 0; bounce < 8; bounce++) {
    let closest = shellHit(q, direction, s.radius, s.length), panel = -1;
    panels.forEach((candidate, i) => {
      const t = intersectMirror(q, direction, candidate);
      if (t < closest) {closest = t;panel = i;}
    });
    if (!Number.isFinite(closest)) return { weight, direction, bounces: bounce };
    if (panel < 0 || dot(direction, panels[panel].normal) <= 0) return { weight: 0, direction, bounces: bounce };
    q = q.map((v, i) => v+direction[i]*closest);
    direction = reflect(direction, panels[panel].normal);
    q = q.map((v, i) => v+direction[i]*2e-4);
    weight *= s.mirrorReflectivity;
  }
  return { weight: 0, direction, bounces: 8 };
}

/** Incoherent plane-parallel glass plate, including repeated internal reflection. */
export function glassPlate(cosine: number,bulkTransmission:number) {
  const c = Math.min(1,Math.abs(cosine));
  const ct = Math.sqrt(1-(1-c*c)/(GLASS_IOR*GLASS_IOR));
  const rs = (c-GLASS_IOR*ct)/(c+GLASS_IOR*ct);
  const rp = (GLASS_IOR*c-ct)/(GLASS_IOR*c+ct);
  const attenuation=bulkTransmission**(1/ct);
  // Internal bounces preserve polarization. Average the two complete plate
  // responses, not the interface reflectances before the nonlinear sum.
  let reflectance=0,transmission=0;
  for (const f of [rs*rs,rp*rp]) {
    const denominator=Math.max(1e-12,1-f*f*attenuation*attenuation);
    reflectance+=(f+(1-f)**2*f*attenuation*attenuation/denominator)/2;
    transmission+=(1-f)**2*attenuation/denominator/2;
  }
  return {reflectance,transmission};
}

export function glassReflectance(cosine:number) {
  return glassPlate(cosine,1).reflectance;
}

export function windowOpening(p: readonly number[], s: Settings) {
  if (Math.abs(p[2])>=s.length/2-FRAME_WIDTH_KM/2) return false;
  const theta = Math.atan2(p[1],p[0]);
  const phase = (theta+Math.PI/2)/(2*Math.PI/3);
  const angularMargin = Math.abs(phase-Math.round(phase))-(1-s.windowFraction)/2;
  const ringDistance = Math.abs((p[2]+s.length/2)/1.5-Math.round((p[2]+s.length/2)/1.5))*1.5;
  return angularMargin*(2*Math.PI/3)*s.radius>FRAME_WIDTH_KM/2 && ringDistance>FRAME_WIDTH_KM/2;
}
