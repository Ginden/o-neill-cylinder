import { describe, expect, it } from 'vitest';
import { isWindow, MAX_VAPOR_MIXING_RATIO } from '../src/physics';
import { defaults, type Settings } from '../src/settings';
import { WeatherSolver } from '../src/weather/solver';

describe('moist convection solver', () => {
  it('keeps unsaturated default air at exactly zero cloud mass', () => {
    const solver = new WeatherSolver({ ...defaults, clouds:true });
    expect(solver.snapshot().stats.cloudMass).toBe(0);
    solver.step(4);
    expect(solver.snapshot().stats.cloudMass).toBe(0);
  });
  it('leaves a dry, unheated, motionless habitat free of clouds', () => {
    const solver = new WeatherSolver({ ...defaults, humidity:0, evaporation:0, surfaceHeating:0, wind:0 });
    for (let i = 0; i < 5; i++) solver.step(4);
    expect(solver.snapshot().stats.cloudMass).toBe(0);
    expect(Math.max(...solver.vapor)).toBe(0);
    expect(solver.snapshot().stats.maxWind).toBeLessThan(0.2);
  });
  it('condenses mixed vapor in cool central air without a procedural cloud mask', () => {
    const solver = new WeatherSolver({ ...defaults,humidity:78,clouds:true });
    const initial = solver.snapshot();
    expect(initial.stats.cloudMass).toBeGreaterThan(1e6);
    expect(initial.stats.cloudFraction).toBeGreaterThan(0.1);
    for (let i = 0; i < 6; i++) solver.step(4);
    const evolved = solver.snapshot();
    expect(evolved.stats.seconds).toBeGreaterThan(10);
    expect(evolved.stats.cloudMass).not.toBeCloseTo(initial.stats.cloudMass, -3);
    expect(evolved.stats.maxWind).toBeGreaterThan(0.1);
    expect(Array.from(evolved.data).every(Number.isFinite)).toBe(true);
  });
  it('advects distinct linear temperature and vapor profiles along the same wind', () => {
    const solver = new WeatherSolver({ ...defaults, gravity:0, lapseRate:0, evaporation:0, surfaceHeating:0 });
    const temperature = (x:number,y:number,z:number) => 0.2 + 0.04*x + 0.02*y - 0.003*z;
    const vapor = (x:number,y:number,z:number) => 0.001 + 0.00001*x - 0.00002*y + 0.00003*z;
    for (let i = 0; i < solver.count; i++) {
      if (!solver.active[i]) continue;
      const x = i % solver.nx, y = Math.floor(i / solver.nx) % solver.ny, z = Math.floor(i / (solver.nx*solver.ny));
      solver.u[i] = 10;solver.v[i] = -5;solver.w[i] = 20;
      solver.temperature[i] = temperature(x,y,z);solver.vapor[i] = vapor(x,y,z);solver.cloud[i] = 0;
    }
    const dt = solver.step(4);
    for (const [x,y,z] of [[12,13,5],[8,10,30],[14,9,40]]) {
      const i = x + solver.nx*(y + solver.ny*z);
      const source = [x-10*dt/solver.dx,y+5*dt/solver.dy,z-20*dt/solver.dz] as const;
      expect(solver.temperature[i]).toBeCloseTo(temperature(...source)*Math.exp(-dt/2400), 6);
      expect(solver.vapor[i]).toBeCloseTo(vapor(...source), 9);
    }
  });
  it('preserves uniform vapor when backtraces touch the sealed wall', () => {
    const solver = new WeatherSolver({ ...defaults, gravity:0, lapseRate:0, evaporation:0, surfaceHeating:0 });
    for (let i = 0; i < solver.count; i++) {
      // Solid cells deliberately differ: they must not dilute active parcels.
      solver.vapor[i] = solver.active[i] ? 0.002 : 0;
      solver.cloud[i] = 0;solver.u[i] = 30;solver.v[i] = -20;solver.w[i] = 10;
    }
    solver.step(4);
    let maximumError = 0;
    for (let i = 0; i < solver.count; i++) {
      if (solver.active[i]) maximumError = Math.max(maximumError, Math.abs(solver.vapor[i] - 0.002));
    }
    expect(maximumError).toBeLessThan(1e-9);
  });
  it('leaves motionless seeded vapor unchanged on every plane regardless of step length', () => {
    const still = { ...defaults, clouds:true, humidity:45, seed:42, gravity:0, wind:0, lapseRate:0, surfaceHeating:0, evaporation:0 };
    const edge = (solver:WeatherSolver, i:number) => {
      const x = i % solver.nx, y = Math.floor(i / solver.nx) % solver.ny, z = Math.floor(i / (solver.nx*solver.ny));
      return x === solver.nx-1 || y === solver.ny-1 || z === solver.nz-1;
    };
    const maximumChange = (solver:WeatherSolver, before:Float32Array) => {
      let change = 0;
      for (let i = 0; i < solver.count; i++) if (solver.active[i]) change = Math.max(change, Math.abs(solver.vapor[i] - before[i]) / before[i]);
      return change;
    };
    const probe = new WeatherSolver(still);
    // Seeded vapor must differ between last-plane cells and their inner neighbours, or mixing would be invisible.
    let boundarySpread = 0;
    for (let i = 0; i < probe.count; i++) {
      if (probe.active[i] && edge(probe, i)) for (const stride of [1, probe.nx, probe.nx*probe.ny]) {
        if (i >= stride && probe.active[i-stride]) boundarySpread = Math.max(boundarySpread, Math.abs(probe.vapor[i] - probe.vapor[i-stride]));
      }
    }
    expect(boundarySpread).toBeGreaterThan(1e-5);
    expect(Array.from(probe.cloud).every(value => value === 0)).toBe(true);
    for (const steps of [[1, 200], [20, 10]]) {
      const solver = new WeatherSolver(still);
      const before = Float32Array.from(solver.vapor);
      for (let i = 0; i < steps[1]; i++) solver.step(steps[0]);
      expect(Math.max(...solver.u.map(Math.abs), ...solver.v.map(Math.abs), ...solver.w.map(Math.abs))).toBe(0);
      expect(maximumChange(solver, before)).toBeLessThan(1e-12);
    }
  });
  it('carries a linear profile to the last plane of each axis without leaking its neighbour', () => {
    for (const axis of [0, 1, 2]) {
      const solver = new WeatherSolver({ ...defaults, gravity:0, lapseRate:0, evaporation:0, surfaceHeating:0 });
      const size = [solver.nx, solver.ny, solver.nz][axis];
      const coordinate = (i:number) => [i % solver.nx, Math.floor(i / solver.nx) % solver.ny, Math.floor(i / (solver.nx*solver.ny))][axis];
      const profile = (i:number) => 0.001 + 0.0001*coordinate(i);
      for (let i = 0; i < solver.count; i++) {
        if (!solver.active[i]) continue;
        // Negative velocity along the axis backtraces past the last cell centre, where the exact answer is the cell's own value.
        [solver.u, solver.v, solver.w][axis][i] = -30;
        solver.vapor[i] = profile(i);solver.cloud[i] = 0;
      }
      solver.step(4);
      let checked = 0;
      for (let i = 0; i < solver.count; i++) {
        if (!solver.active[i] || coordinate(i) !== size - 1) continue;
        expect(Math.abs(solver.vapor[i] - profile(i))).toBeLessThan(1e-8);
        checked++;
      }
      expect(checked).toBeGreaterThan(0);
    }
  });
  it('reduces divergence when projecting an arbitrary velocity field', () => {
    const solver = new WeatherSolver({ ...defaults,wind:0,humidity:0 });
    for (let i = 0; i < solver.count; i++) {
      if (!solver.active[i]) continue;
      const x = i%solver.nx;
      const y = Math.floor(i/solver.nx)%solver.ny;
      const z = Math.floor(i/(solver.nx*solver.ny));
      solver.u[i] = Math.sin(x*0.5)*Math.sin(y*0.3);
      solver.v[i] = Math.cos(y*0.4)*Math.sin(z*0.3);
      solver.w[i] = Math.sin(z*0.5)*Math.cos(x*0.2);
    }
    const before = solver.divergenceRms();
    solver.project();
    expect(solver.divergenceRms()).toBeLessThan(before*0.001);
  });
  it('projects a grid-scale axial wave without retaining half its divergence', () => {
    const solver = new WeatherSolver({ ...defaults, wind:0, humidity:0 });
    for (let i = 0; i < solver.count; i++) {
      if (!solver.active[i]) continue;
      const z = Math.floor(i / (solver.nx * solver.ny));
      solver.w[i] = z === 0 || z === solver.nz - 1 ? 0 : Math.sin(Math.PI * z / 2);
    }
    const before = solver.divergenceRms();
    solver.project();
    expect(solver.divergenceRms()).toBeLessThan(before * 0.001);
  });
  it('preserves a divergence-free rotation and does not add kinetic energy when projecting', () => {
    const solver = new WeatherSolver({ ...defaults, wind:0, humidity:0 });
    for (let i = 0; i < solver.count; i++) {
      if (!solver.active[i]) continue;
      const x = (i % solver.nx + 0.5 - solver.nx / 2) * solver.dx;
      const y = (Math.floor(i / solver.nx) % solver.ny + 0.5 - solver.ny / 2) * solver.dy;
      // Compact support keeps this analytic solenoidal flow away from the stair-step wall.
      const radial = Math.max(0, 1 - (x*x + y*y) / (solver.settings.radius * 600) ** 2) ** 2;
      solver.u[i] = -y * radial / 1000;solver.v[i] = x * radial / 1000;
    }
    const energy = () => solver.u.reduce((sum,u,i) => sum + u*u + solver.v[i]**2 + solver.w[i]**2, 0);
    const before = energy(), divergence = solver.divergenceRms();
    solver.project();
    expect(energy()).toBeLessThanOrEqual(before * (1 + 1e-6));
    expect(energy()).toBeGreaterThan(before * 0.99);
    expect(solver.divergenceRms()).toBeLessThan(divergence * 0.001);
  });
  it('preserves uniform optical fog at the curved wall without adding mass', () => {
    const solver = new WeatherSolver({ ...defaults, humidity:0 });
    const liquid = 0.001;
    for (let i = 0; i < solver.count; i++) if (solver.active[i]) {
      const density = solver.baseP[i] / (287.05 * (solver.baseT[i] + solver.temperature[i]));
      solver.cloud[i] = liquid / density;
    }
    const { data, stats } = solver.snapshot();
    expect(stats.cloudMass).toBeCloseTo(solver.active.reduce((sum, active) => sum + active, 0) * liquid * solver.dx * solver.dy * solver.dz, -2);
    expect(stats.cloudFraction).toBe(1);
    const sample = (theta: number) => {
      const radius = defaults.radius * 1000 - 10;
      const gx = Math.max(0, Math.min(solver.nx-1, (radius*Math.cos(theta)/solver.dx + solver.nx/2 - 0.5)));
      const gy = Math.max(0, Math.min(solver.ny-1, (radius*Math.sin(theta)/solver.dy + solver.ny/2 - 0.5)));
      const ix = Math.min(solver.nx-2, Math.floor(gx)), iy = Math.min(solver.ny-2, Math.floor(gy));
      let value = 0;
      for (let y=0;y<2;y++) for (let x=0;x<2;x++) {
        value += data[ix+x+solver.nx*(iy+y+solver.ny*12)] * (x ? gx-ix : 1-gx+ix) * (y ? gy-iy : 1-gy+iy);
      }
      return value;
    };
    // Include every angle so the diagonal interpolation corners are covered.
    for (let degrees=0;degrees<360;degrees++) expect(sample(degrees*Math.PI/180)).toBeCloseTo(liquid, 7);
  });
  it('keeps low-pressure humid air dilute instead of launching extreme winds', () => {
    // 78% at 23 hPa and 20 °C once meant 1,454 kg of vapor per kg of air and
    // a 922 m/s wind after 2 s; at 1013.25 hPa the first step gives 2.33 m/s.
    const ordinary = new WeatherSolver({ ...defaults, clouds:true, humidity:78 });
    ordinary.step(2);
    const solver = new WeatherSolver({ ...defaults, clouds:true, humidity:78, pressure:23 });
    expect(Math.max(...solver.vapor)).toBeLessThanOrEqual(MAX_VAPOR_MIXING_RATIO);
    expect(solver.step(2)).toBe(2);
    expect(solver.step(2)).toBe(2);
    const { stats } = solver.snapshot();
    expect(stats.maxWind).toBeLessThan(ordinary.snapshot().stats.maxWind * 1.1);
    expect(stats.maxTemperatureAnomaly).toBeLessThan(1);
    // Surface evaporation also stops at the dilute limit.
    for (let i = 0; i < 20; i++) solver.step(20);
    expect(Math.max(...solver.vapor)).toBeLessThanOrEqual(MAX_VAPOR_MIXING_RATIO);
  });
  it('keeps vacuum free of water and optical density', () => {
    const solver = new WeatherSolver({ ...defaults,pressure:0 });
    solver.step(3);
    const snapshot = solver.snapshot();
    expect(snapshot.stats.cloudMass).toBe(0);
    expect(Math.max(...snapshot.data)).toBe(0);
  });
});

/** Cells of the deepest surface ring whose whole footprint projects onto
 * land or onto glass, by the angles of its four corners. */
function surfaceRing(solver: WeatherSolver) {
  const s = solver.settings, land: number[] = [], pane: number[] = [];
  for (let i = 0; i < solver.count; i++) {
    if (!solver.active[i]) continue;
    const px = (i % solver.nx + 0.5) * solver.dx - s.radius * 1000, py = (Math.floor(i / solver.nx) % solver.ny + 0.5) * solver.dy - s.radius * 1000;
    if (s.radius * 1000 - Math.hypot(px, py) > solver.dx * 0.6) continue;
    const corners = [[-1,-1],[-1,1],[1,-1],[1,1]].map(([a,b]) => isWindow(Math.atan2(py + b * solver.dy / 2, px + a * solver.dx / 2), s.windowFraction));
    if (corners.every(Boolean)) pane.push(i);
    else if (!corners.some(Boolean)) land.push(i);
  }
  return { land, pane };
}
const angle = (solver: WeatherSolver, i: number) => Math.atan2(
  (Math.floor(i / solver.nx) % solver.ny + 0.5) * solver.dy - solver.settings.radius * 1000,
  (i % solver.nx + 0.5) * solver.dx - solver.settings.radius * 1000) * 180 / Math.PI;

describe('surface forcing', () => {
  it('heats sunlit land only, and evaporates from land but never from panes', () => {
    // A direct Sun at azimuth 90° shines through the window at 90° onto the
    // land strip at −90°; the strips at 30° and 150° face away from it.
    const settings: Settings = { ...defaults, clouds:true, lightMode:'sun', sunAzimuth:90, sunElevation:30 };
    const solver = new WeatherSolver(settings), { land, pane } = surfaceRing(solver);
    expect(pane.length).toBeGreaterThan(20);
    for (const i of pane) {expect(solver.surface[i]).toBe(0);expect(solver.heat[i]).toBe(0);}
    for (const i of land) expect(solver.surface[i]).toBeGreaterThan(0.5);
    const lit = land.filter(i => Math.abs(angle(solver, i) + 90) < 20), shaded = land.filter(i => Math.abs(angle(solver, i) - 30) < 20);
    expect(lit.length).toBeGreaterThan(20);expect(shaded.length).toBeGreaterThan(20);
    expect(lit.filter(i => solver.heat[i] > 0).length).toBeGreaterThan(lit.length * 0.8);
    for (const i of shaded) expect(solver.heat[i]).toBe(0);
    // Zero solar power removes heating, not the land's water source.
    const dark = new WeatherSolver({ ...settings, solarPower:0 });
    expect(dark.heat.every(v => v === 0)).toBe(true);
    expect(dark.surface).toEqual(solver.surface);
  });
  it('adds vapor in darkness above land and none above the panes', () => {
    const solver = new WeatherSolver({ ...defaults, clouds:true, solarPower:0, gravity:0, wind:0, humidity:0 });
    const { land, pane } = surfaceRing(solver);
    solver.step(2);
    for (const i of pane) expect(solver.vapor[i]).toBe(0);
    for (const i of land) expect(solver.vapor[i]).toBeGreaterThan(0);
    const without = new WeatherSolver({ ...defaults, clouds:true, solarPower:0, gravity:0, wind:0, humidity:0, evaporation:0 });
    without.step(2);
    expect(without.vapor.every(v => v === 0)).toBe(true);
  });

  it('rebuilds sunlight geometry for each experiment, with no carry-over between resets', () => {
    const humid = { ...defaults, clouds:true, humidity:78 };
    const changed = [{ ...humid, sunAzimuth:0, sunElevation:45, mirrorTilt:10 }, { ...humid, lightMode:'sun' as const, sunAzimuth:30, sunElevation:70 }];
    const fresh = changed.map(settings => new WeatherSolver(settings).heat);
    new WeatherSolver(humid);
    const afterDefault = changed.map(settings => new WeatherSolver(settings).heat);
    for (const [k, heat] of afterDefault.entries()) {
      expect(heat).toEqual(fresh[k]);
      expect(heat.some(v => v > 0)).toBe(true);
    }
    // The Sun direction and mirror tilt matter, so equality is not vacuous.
    expect(fresh[0]).not.toEqual(fresh[1]);
    expect(new WeatherSolver(humid).heat).not.toEqual(fresh[0]);
  });
});

