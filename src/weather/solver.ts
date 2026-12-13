import type { Settings } from '../settings';
import {
  angularVelocity, backgroundAt, directIllumination, EARTH_GRAVITY, equilibrate, HEAT_CAPACITY,
  humidAir, isWindow, MAX_VAPOR_MIXING_RATIO, saturationMixingRatio, seededRandom, sunlightRoutes, wallHumidity
} from '../physics';

export interface WeatherStats {
  seconds: number;
  /** Simulated seconds per active real second, measured by WeatherClient. */
  achievedSpeed: number;
  maxWind: number;
  cloudMass: number;
  cloudFraction: number;
  maxTemperatureAnomaly: number;
}

/** Coarse, incompressible moist convection in a rotating sealed volume.
 * Velocities are m/s; mixing ratios kg/kg; temperature anomalies K.
 * The prescribed hydrostatic background is not evolved by this Boussinesq model.
 */
export class WeatherSolver {
  readonly nx = 24;
  readonly ny = 24;
  readonly nz = 48;
  readonly count = this.nx * this.ny * this.nz;
  readonly active = new Uint8Array(this.count);
  readonly temperature = new Float32Array(this.count);
  readonly vapor = new Float32Array(this.count);
  readonly cloud = new Float32Array(this.count);
  readonly u = new Float32Array(this.count);
  readonly v = new Float32Array(this.count);
  readonly w = new Float32Array(this.count);
  readonly baseT = new Float32Array(this.count);
  readonly baseP = new Float32Array(this.count);
  readonly baseDensity = new Float32Array(this.count);
  private readonly baseVapor = new Float32Array(this.count);
  /** Surface heating weight (K/s per unit surfaceHeating) and evaporation weight of each cell. */
  readonly heat = new Float32Array(this.count);
  readonly surface = new Float32Array(this.count);
  private readonly px = new Float32Array(this.count);
  private readonly py = new Float32Array(this.count);
  private readonly neighbors = new Int32Array(this.count * 6).fill(-1);
  private readonly scratch = Array.from({ length: 6 }, () => new Float32Array(this.count));
  private readonly divergence = new Float32Array(this.count);
  private readonly pressure = new Float32Array(this.count);
  private readonly pressureOffsets = new Uint32Array(this.count + 1);
  private pressureColumns = new Uint32Array(0);
  private pressureValues = new Float64Array(0);
  private readonly inverseDiagonal = new Float64Array(this.count);
  private readonly cells: number[] = [];
  readonly dx: number;
  readonly dy: number;
  readonly dz: number;
  seconds = 0;

  constructor(readonly settings: Settings) {
    this.dx = settings.radius * 2000 / this.nx;
    this.dy = this.dx;
    this.dz = settings.length * 1000 / this.nz;
    const random = seededRandom(settings.seed);
    // Relative humidity sets the vapor partial pressure, within the dilute
    // range of the moist model (the weather panel reports a limited request).
    const mixedVapor = wallHumidity(settings).vapor;
    // One reset's Sun and mirror geometry serves every cell of the heated layer.
    const routes = sunlightRoutes(settings);
    for (let z = 0; z < this.nz; z++) {
      for (let y = 0; y < this.ny; y++) {
        for (let x = 0; x < this.nx; x++) {
          const i = this.index(x, y, z);
          const px = (x + 0.5) * this.dx - settings.radius * 1000;
          const py = (y + 0.5) * this.dy - settings.radius * 1000;
          const pz = (z + 0.5) * this.dz - settings.length * 500;
          const r = Math.hypot(px, py);
          if (r >= settings.radius * 1000) continue;
          this.active[i] = 1;
          this.cells.push(i);
          this.px[i] = px;
          this.py[i] = py;
          const b = backgroundAt(r / 1000, settings);
          this.baseT[i] = b.temperature;
          this.baseP[i] = b.pressure;
          this.baseDensity[i] = b.density;
          this.baseVapor[i] = humidAir(b.temperature, b.pressure, settings.humidity).vapor;
          // Mixed water vapor can be supersaturated in cooler central air.
          this.vapor[i] = settings.pressure > 0 ? Math.min(MAX_VAPOR_MIXING_RATIO, mixedVapor * (0.97 + random() * 0.06)) : 0;
          this.temperature[i] = (random() - 0.5) * 0.3;
          const nearWall = Math.max(0, 1 - (settings.radius * 1000 - r) / (this.dx * 1.8));
          // Heat and water come from the land strips, never from the panes:
          // weight the layer by the land share of the cell's footprint on the
          // wall. Heating follows direct sunlight on the ground beneath the
          // cell; evaporation from moist land continues in darkness.
          this.surface[i] = nearWall > 0 ? nearWall * this.landFraction(px, py) : 0;
          if (this.surface[i] > 0) {
            const ground = (settings.radius - 0.001) / (r / 1000);
            this.heat[i] = this.surface[i] * directIllumination([px / 1000 * ground, py / 1000 * ground, pz / 1000], settings, routes)
              * (0.5 + 0.5 * Math.sin(pz / 1100 + Math.atan2(py, px) * 5) ** 2);
          }
          this.w[i] = settings.wind * Math.sin(Math.PI * (z + 0.5) / this.nz) * (1 - nearWall);
        }
      }
    }
    const strides = [-1, 1, -this.nx, this.nx, -this.nx * this.ny, this.nx * this.ny];
    for (const i of this.cells) {
      const x = i % this.nx;
      const y = Math.floor(i / this.nx) % this.ny;
      const z = Math.floor(i / (this.nx * this.ny));
      const allowed = [x > 0, x < this.nx - 1, y > 0, y < this.ny - 1, z > 0, z < this.nz - 1];
      for (let j = 0; j < 6; j++) {
        const neighbor = i + strides[j];
        if (allowed[j] && this.active[neighbor]) this.neighbors[i * 6 + j] = neighbor;
      }
    }
    this.buildPressureMatrix();
    this.condense();
    this.project();
  }

  /** Share of land, not glass, in the wall angles a cell spans (5 × 5 samples). */
  private landFraction(px: number, py: number) {
    let land = 0;
    for (let a = 0; a < 5; a++) for (let b = 0; b < 5; b++) {
      const theta = Math.atan2(py + (b - 2) / 5 * this.dy, px + (a - 2) / 5 * this.dx);
      if (!isWindow(theta, this.settings.windowFraction)) land++;
    }
    return land / 25;
  }

  private index(x: number, y: number, z: number) {
    return x + this.nx * (y + this.ny * z);
  }

  private advect(dt: number) {
    const { u, v, w, temperature, vapor, cloud } = this;
    const [nextU, nextV, nextW, nextTemperature, nextVapor, nextCloud] = this.scratch;
    for (const i of this.cells) {
      const x = Math.max(0, Math.min(this.nx - 1, i % this.nx - u[i] * dt / this.dx));
      const y = Math.max(0, Math.min(this.ny - 1, Math.floor(i / this.nx) % this.ny - v[i] * dt / this.dy));
      const z = Math.max(0, Math.min(this.nz - 1, Math.floor(i / (this.nx * this.ny)) - w[i] * dt / this.dz));
      // The lower stencil index stays one short of the last plane, so a backtrace to its centre weights it fully.
      const ix = Math.min(Math.floor(x), this.nx - 2), iy = Math.min(Math.floor(y), this.ny - 2), iz = Math.min(Math.floor(z), this.nz - 2);
      const fx = x - ix, fy = y - iy, fz = z - iz;
      let sumU = 0, sumV = 0, sumW = 0, sumTemperature = 0, sumVapor = 0, sumCloud = 0, weights = 0;
      // All six fields follow the same backtrace and masked interpolation stencil.
      for (let k = 0; k < 2; k++) for (let j = 0; j < 2; j++) for (let l = 0; l < 2; l++) {
        const source = this.index(ix + l, iy + j, iz + k);
        if (!this.active[source]) continue;
        const weight = (l ? fx : 1 - fx) * (j ? fy : 1 - fy) * (k ? fz : 1 - fz);
        sumU += u[source] * weight;sumV += v[source] * weight;sumW += w[source] * weight;
        sumTemperature += temperature[source] * weight;sumVapor += vapor[source] * weight;sumCloud += cloud[source] * weight;
        weights += weight;
      }
      nextU[i] = weights > 0 ? sumU / weights : u[i];
      nextV[i] = weights > 0 ? sumV / weights : v[i];
      nextW[i] = weights > 0 ? sumW / weights : w[i];
      nextTemperature[i] = weights > 0 ? sumTemperature / weights : temperature[i];
      nextVapor[i] = weights > 0 ? sumVapor / weights : vapor[i];
      nextCloud[i] = weights > 0 ? sumCloud / weights : cloud[i];
    }
    u.set(nextU);v.set(nextV);w.set(nextW);
    temperature.set(nextTemperature);vapor.set(nextVapor);cloud.set(nextCloud);
  }

  private condense() {
    const parcel={temperature:0,vapor:0,cloud:0};
    for (const i of this.cells) {
      const result = equilibrate(this.baseT[i] + this.temperature[i], this.vapor[i], this.cloud[i], this.baseP[i], parcel);
      this.temperature[i] = result.temperature - this.baseT[i];
      this.vapor[i] = result.vapor;
      this.cloud[i] = result.cloud;
    }
  }

  private neighbor(field: Float32Array, i: number, direction: number, solidValue: number) {
    const j = this.neighbors[i * 6 + direction];
    return j < 0 ? solidValue : field[j];
  }

  /** Face fluxes average adjacent cell velocities; solid faces have zero flux.
   * The pressure gradient below is the negative transpose of this divergence. */
  private velocityDivergence(u: Float32Array, v: Float32Array, w: Float32Array, out: Float32Array) {
    let sum = 0;
    for (const i of this.cells) {
      const d = (this.neighbor(u, i, 1, -u[i]) - this.neighbor(u, i, 0, -u[i])) / (2 * this.dx)
        + (this.neighbor(v, i, 3, -v[i]) - this.neighbor(v, i, 2, -v[i])) / (2 * this.dy)
        + (this.neighbor(w, i, 5, -w[i]) - this.neighbor(w, i, 4, -w[i])) / (2 * this.dz);
      out[i] = d;
      sum += d * d;
    }
    return sum;
  }

  divergenceRms() {
    return Math.sqrt(this.velocityDivergence(this.u, this.v, this.w, this.divergence) / this.cells.length);
  }

  private pressureGradient(p: Float32Array, u: Float32Array, v: Float32Array, w: Float32Array) {
    for (const i of this.cells) {
      u[i] = (this.neighbor(p, i, 1, p[i]) - this.neighbor(p, i, 0, p[i])) / (2 * this.dx);
      v[i] = (this.neighbor(p, i, 3, p[i]) - this.neighbor(p, i, 2, p[i])) / (2 * this.dy);
      w[i] = (this.neighbor(p, i, 5, p[i]) - this.neighbor(p, i, 4, p[i])) / (2 * this.dz);
    }
    this.enforceBoundary(u, v, w);
  }

  /** A = -D B G = (B G)^T (B G), with G = -D^T and the orthogonal
   * wall constraint B. Assemble once: applying this sparse matrix during CG
   * is much cheaper than repeatedly evaluating gradients and wall normals.
   * Interior rows have only seven entries, at offsets of two grid cells. */
  private buildPressureMatrix() {
    const rows = Array.from({ length: this.count }, () => new Map<number, number>());
    const halfInverse = [0.5 / this.dx, 0.5 / this.dy, 0.5 / this.dz];
    for (const i of this.cells) {
      const own = [0, 0, 0];
      const terms = [{ cell:i, gradient:own }];
      for (let d = 0; d < 6; d++) {
        const j = this.neighbors[i * 6 + d];
        if (j < 0) continue;
        const axis = Math.floor(d / 2), coefficient = (d % 2 ? 1 : -1) * halfInverse[axis];
        const gradient = [0, 0, 0];
        gradient[axis] = coefficient;own[axis] -= coefficient;
        terms.push({ cell:j, gradient });
      }
      const wall = this.neighbors[i * 6] < 0 || this.neighbors[i * 6 + 1] < 0
        || this.neighbors[i * 6 + 2] < 0 || this.neighbors[i * 6 + 3] < 0;
      const cap = this.neighbors[i * 6 + 4] < 0 || this.neighbors[i * 6 + 5] < 0;
      const r = Math.hypot(this.px[i], this.py[i]), nx = this.px[i] / r, ny = this.py[i] / r;
      for (const { gradient:g } of terms) {
        if (wall) {const normal = g[0] * nx + g[1] * ny;g[0] -= normal * nx;g[1] -= normal * ny;}
        if (cap) g[2] = 0;
      }
      for (const a of terms) for (const b of terms) {
        const value = a.gradient[0] * b.gradient[0] + a.gradient[1] * b.gradient[1] + a.gradient[2] * b.gradient[2];
        if (value !== 0) rows[a.cell].set(b.cell, (rows[a.cell].get(b.cell) ?? 0) + value);
      }
    }
    const columns: number[] = [], values: number[] = [];
    for (let i = 0; i < this.count; i++) {
      this.pressureOffsets[i] = columns.length;
      for (const [j, value] of rows[i]) {columns.push(j);values.push(value);}
      if (this.active[i]) this.inverseDiagonal[i] = 1 / rows[i].get(i)!;
    }
    this.pressureOffsets[this.count] = columns.length;
    this.pressureColumns = new Uint32Array(columns);this.pressureValues = new Float64Array(values);
  }

  private pressureProduct(p: Float32Array, out: Float32Array) {
    let dot = 0;
    for (const i of this.cells) {
      let value = 0;
      for (let j = this.pressureOffsets[i]; j < this.pressureOffsets[i + 1]; j++) value += this.pressureValues[j] * p[this.pressureColumns[j]];
      out[i] = value;
      // CG needs p·A p as well; use the stored Float32 result, as in a separate dot pass.
      dot += p[i] * out[i];
    }
    return dot;
  }

  /** Symmetric Gauss–Seidel: (D+U)^-1 D (D+L)^-1 r. */
  private precondition(residual: Float32Array, out: Float32Array) {
    for (const i of this.cells) {
      let value=residual[i];
      for (let k=this.pressureOffsets[i];k<this.pressureOffsets[i+1];k++) {
        const j=this.pressureColumns[k];
        if (j<i) value-=this.pressureValues[k]*out[j];
      }
      out[i]=value*this.inverseDiagonal[i];
    }
    for (let cell=this.cells.length-1;cell>=0;cell--) {
      const i=this.cells[cell];
      let upper=0;
      for (let k=this.pressureOffsets[i];k<this.pressureOffsets[i+1];k++) {
        const j=this.pressureColumns[k];
        if (j>i) upper+=this.pressureValues[k]*out[j];
      }
      out[i]-=upper*this.inverseDiagonal[i];
    }
  }

  project() {
    this.enforceBoundary();
    const initial = this.velocityDivergence(this.u, this.v, this.w, this.divergence);
    if (initial === 0) return;
    // Solve -D B G p = -D velocity, where B removes wall-normal velocity.
    // This positive semidefinite operator is exactly the correction applied
    // below. A nearest-neighbor Laplacian does not match centered D and G and
    // leaves grid-scale divergence even when its pressure solve converges.
    // Advection has finished with these buffers, so symmetric Gauss–Seidel
    // preconditioned CG needs no allocations. Stop at sqrt(1e-7) relative
    // divergence (below 0.001), or 128 steps.
    const [gx, gy, gz, residual, direction, product] = this.scratch;
    // Consecutive forcing steps usually need similar pressure corrections.
    // Reuse the preceding solve as the initial guess, but measure convergence
    // against this step's divergence, not against the warm start's residual.
    this.pressureProduct(this.pressure, product);
    let squaredResidual = 0;
    let rho = 0;
    for (const i of this.cells) {
      residual[i] = -this.divergence[i] - product[i];
      squaredResidual += residual[i] ** 2;
    }
    this.precondition(residual,gx);direction.set(gx);
    for (const i of this.cells) rho+=residual[i]*gx[i];
    for (let iteration = 0; iteration < 128 && squaredResidual > initial * 1e-7; iteration++) {
      const denominator = this.pressureProduct(direction, product);
      const alpha = rho / denominator;
      let nextRho = 0;
      squaredResidual = 0;
      for (const i of this.cells) {
        this.pressure[i] += alpha * direction[i];
        residual[i] -= alpha * product[i];
        squaredResidual += residual[i] ** 2;
      }
      this.precondition(residual,gx);
      for (const i of this.cells) nextRho+=residual[i]*gx[i];
      const beta = nextRho / rho;
      for (const i of this.cells) direction[i] = gx[i] + beta * direction[i];
      rho = nextRho;
    }
    this.pressureGradient(this.pressure, gx, gy, gz);
    for (const i of this.cells) {
      this.u[i] -= gx[i];
      this.v[i] -= gy[i];
      this.w[i] -= gz[i];
    }
    this.enforceBoundary();
  }

  private enforceBoundary(u: Float32Array = this.u, v: Float32Array = this.v, w: Float32Array = this.w) {
    for (const i of this.cells) {
      if (this.neighbors[i * 6] < 0 || this.neighbors[i * 6 + 1] < 0
        || this.neighbors[i * 6 + 2] < 0 || this.neighbors[i * 6 + 3] < 0) {
        const r = Math.hypot(this.px[i], this.py[i]);
        const nx = this.px[i] / r, ny = this.py[i] / r;
        const outward = u[i] * nx + v[i] * ny;
        u[i] -= outward * nx;
        v[i] -= outward * ny;
      }
      if (this.neighbors[i * 6 + 4] < 0 || this.neighbors[i * 6 + 5] < 0) w[i] = 0;
    }
  }

  /** The optional rotation limit supports timestep convergence studies; the
   * weather worker always uses the validated 0.3-radian production limit. */
  step(requestedDt: number, rotationLimit=0.3) {
    let maxSpeed = 1;
    for (const i of this.cells) maxSpeed = Math.max(maxSpeed, Math.hypot(this.u[i], this.v[i], this.w[i]));
    const omega = angularVelocity(this.settings);
    const dt = Math.min(requestedDt, 0.5 * Math.min(this.dx, this.dy, this.dz) / maxSpeed, omega > 0 ? rotationLimit / omega : Infinity, 20);
    this.advect(dt);
    const s = this.settings;
    // Integrate Coriolis exactly: no spurious kinetic energy from Euler stepping.
    const cos = Math.cos(2 * omega * dt), sin = Math.sin(2 * omega * dt);
    const damping = Math.exp(-dt / 1200), thermalDamping = Math.exp(-dt / 2400);
    const dryLapse = s.gravity * EARTH_GRAVITY / HEAT_CAPACITY;
    for (const i of this.cells) {
      const r = Math.hypot(this.px[i], this.py[i]);
      const nx = this.px[i] / Math.max(r, 1), ny = this.py[i] / Math.max(r, 1);
      const radialFraction = r / (s.radius * 1000);
      const inwardWind = -(this.u[i] * nx + this.v[i] * ny);
      const buoyancy = s.gravity * EARTH_GRAVITY * radialFraction
        * (this.temperature[i] / this.baseT[i] + 0.61 * (this.vapor[i] - this.baseVapor[i]) - this.cloud[i]);
      const u = this.u[i], v = this.v[i];
      this.u[i] = (cos * u + sin * v - nx * buoyancy * dt) * damping;
      this.v[i] = (cos * v - sin * u - ny * buoyancy * dt) * damping;
      this.w[i] *= damping;
      this.temperature[i] += dt * (s.surfaceHeating * this.heat[i]
        - (dryLapse - s.lapseRate / 1000) * inwardWind * radialFraction);
      this.temperature[i] *= thermalDamping;
      if (s.pressure > 0) {
        const saturation = Math.min(saturationMixingRatio(this.baseT[i] + this.temperature[i], this.baseP[i]), MAX_VAPOR_MIXING_RATIO);
        const deficit = Math.max(0, saturation - this.vapor[i]);
        this.vapor[i] += Math.min(deficit, s.evaporation * this.surface[i] * dt);
      }
    }
    this.condense();
    this.project();
    this.seconds += dt;
    return dt;
  }

  snapshot() {
    const data = new Float32Array(this.count);
    let mass = 0, cloudy = 0, maxWind = 0, maxTemperatureAnomaly = 0;
    for (const i of this.cells) {
      const t = this.baseT[i] + this.temperature[i];
      const density = this.baseP[i] / (287.05 * t);
      data[i] = this.cloud[i] * density;
      mass += data[i] * this.dx * this.dy * this.dz;
      if (data[i] > 1e-5) cloudy++;
      maxWind = Math.max(maxWind, Math.hypot(this.u[i], this.v[i], this.w[i]));
      maxTemperatureAnomaly = Math.max(maxTemperatureAnomaly, Math.abs(this.temperature[i]));
    }
    // Extend the optical field across the stair-step wall for trilinear
    // sampling. Only original active neighbours contribute; these ghost
    // values never enter the solver or its mass/fraction statistics.
    for (let y = 0; y < this.ny; y++) for (let x = 0; x < this.nx; x++) {
      const xy = x + this.nx * y;
      if (this.active[xy]) continue;
      const neighbours: number[] = [];
      for (let dy = -1; dy <= 1; dy++) for (let dx = -1; dx <= 1; dx++) {
        const xx = x + dx, yy = y + dy;
        if (xx < 0 || xx >= this.nx || yy < 0 || yy >= this.ny) continue;
        const j = xx + this.nx * yy;
        if (this.active[j]) neighbours.push(j);
      }
      if (!neighbours.length) continue;
      for (let z = 0; z < this.nz; z++) {
        const offset = this.nx * this.ny * z;
        let sum = 0;
        for (const j of neighbours) sum += data[j + offset];
        data[xy + offset] = sum / neighbours.length;
      }
    }
    const stats: WeatherStats = {
      seconds: this.seconds, achievedSpeed: 0, maxWind, cloudMass: mass,
      cloudFraction: cloudy / this.cells.length, maxTemperatureAnomaly
    };
    return { data, stats, dimensions: [this.nx, this.ny, this.nz] as const };
  }
}
