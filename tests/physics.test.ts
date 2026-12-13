import { describe, expect, it } from 'vitest';
import { defaults } from '../src/settings';
import {
  angularVelocity, backgroundAt, boundaryDistance, directIllumination,
  equilibrate, HEAT_CAPACITY, humidAir, isWindow, LATENT_HEAT, MAX_VAPOR_MIXING_RATIO,
  saturationMixingRatio, saturationVaporPressure, wallHumidity
} from '../src/physics';

describe('centrifugal atmosphere', () => {
  it('satisfies hydrostatic balance throughout a non-isothermal cylinder', () => {
    const omega = angularVelocity(defaults);
    for (const r of [0.2, 1, 2, 3.8]) {
      const dr = 0.0001;
      const gradient = (backgroundAt(r+dr,defaults).pressure-backgroundAt(r-dr,defaults).pressure)/(dr*2000);
      const outwardForce = backgroundAt(r,defaults).density * omega**2 * r*1000;
      expect(gradient).toBeCloseTo(outwardForce, 5);
    }
  });
  it('retains substantial axis pressure at 1g but becomes uniform without rotation', () => {
    const isothermal = { ...defaults, lapseRate: 0, temperature: 14.85 };
    const ratio = backgroundAt(0,isothermal).pressure / backgroundAt(4,isothermal).pressure;
    expect(ratio).toBeCloseTo(0.7888, 3);
    expect(backgroundAt(0,{ ...isothermal,gravity:0 }).pressure).toBeCloseTo(defaults.pressure*100, 5);
    expect(backgroundAt(0,{ ...defaults,pressure:0 }).density).toBe(0);
  });
});

describe('moist thermodynamics', () => {
  it('equilibrates cold, warm, low-pressure and strongly saturated parcels without losing water or energy', () => {
    const output={temperature:0,vapor:0,cloud:0};
    for (const temperature of [240,260,280,300,320]) for (const pressure of [1000,30000,101325,150000]) {
      for (const vapor of [0,0.001,0.01,0.06]) for (const cloud of [0,0.003,0.02]) {
        const result=equilibrate(temperature,vapor,cloud,pressure,output);
        expect(result.vapor+result.cloud).toBeCloseTo(vapor+cloud,10);
        expect(result.cloud).toBeGreaterThanOrEqual(0);
        expect(result.vapor).toBeGreaterThanOrEqual(0);
        expect(HEAT_CAPACITY*result.temperature+LATENT_HEAT*result.vapor).toBeCloseTo(HEAT_CAPACITY*temperature+LATENT_HEAT*vapor,6);
        const saturated=saturationMixingRatio(result.temperature,pressure);
        if (result.cloud>0) expect(result.vapor).toBeCloseTo(saturated,8);
        else expect(result.vapor).toBeLessThanOrEqual(saturated);
      }
    }
  });
  it('condenses supersaturation while conserving water and moist enthalpy', () => {
    const t = 293.15, q = 0.03, pressure = 101325;
    const result = equilibrate(t,q,0,pressure);
    expect(result.cloud).toBeGreaterThan(0.001);
    expect(result.temperature).toBeGreaterThan(t+5);
    expect(result.vapor+result.cloud).toBeCloseTo(q, 10);
    expect(HEAT_CAPACITY*result.temperature+LATENT_HEAT*result.vapor).toBeCloseTo(HEAT_CAPACITY*t+LATENT_HEAT*q, 5);
    expect(result.vapor).toBeCloseTo(saturationMixingRatio(result.temperature,pressure), 7);
  });
  it('evaporates cloud into dry air and cools the parcel', () => {
    const result = equilibrate(293.15,0.001,0.002,101325);
    expect(result.cloud).toBe(0);
    expect(result.vapor).toBeCloseTo(0.003, 7);
    expect(result.temperature).toBeCloseTo(288.17488, 4);
  });
  it('does not invent condensate for unsaturated vapor', () => {
    const result = equilibrate(293.15,0.005,0,101325);
    expect(result.cloud).toBe(0);
    expect(result.temperature).toBeCloseTo(293.15, 5);
  });
});

describe('humidity of the initial air', () => {
  const t = 293.15, saturation = saturationVaporPressure(t);
  // Vapor partial pressure implied by a mixing ratio of vapor to dry air.
  const vaporPressure = (q: number, p: number) => q * p / (0.622 + q);
  it('applies relative humidity to the vapor partial pressure', () => {
    expect(saturation).toBeCloseTo(2337, 0);
    for (const pressure of [101325, 50000]) {
      const air = humidAir(t, pressure, 78);
      expect(air.limited).toBe(false);
      expect(air.humidity).toBeCloseTo(78, 10);
      expect(vaporPressure(air.vapor, pressure) / saturation * 100).toBeCloseTo(78, 8);
    }
    // Scaling the saturation mixing ratio instead overstates vapor, and
    // diverges as the total pressure approaches the vapor pressure.
    expect(humidAir(t, 101325, 78).vapor).toBeLessThan(saturationMixingRatio(t, 101325) * 0.78);
  });
  it('limits humidity to the dilute range on both sides of the boiling pressure', () => {
    // 23 hPa is below the 23.4 hPa saturation pressure at 20 °C: water boils.
    expect(saturationMixingRatio(t, 2300)).toBe(Infinity);
    for (const pressure of [2300, 3000, 30000]) {
      const air = humidAir(t, pressure, 78);
      expect(air.limited).toBe(true);
      expect(air.vapor).toBeCloseTo(MAX_VAPOR_MIXING_RATIO, 12);
      expect(air.humidity).toBeLessThan(78);
      expect(vaporPressure(air.vapor, pressure) / saturation * 100).toBeCloseTo(air.humidity, 8);
    }
    expect(humidAir(t, 2300, 78).humidity).toBeCloseTo(5.95, 2);
    expect(wallHumidity({ ...defaults, humidity:78, pressure:23 })).toEqual(humidAir(t, 2300, 78));
  });
  it('keeps dry air and vacuum free of vapor', () => {
    expect(humidAir(t, 101325, 0)).toEqual({ vapor:0, humidity:0, limited:false });
    expect(wallHumidity({ ...defaults, pressure:0 })).toEqual({ vapor:0, humidity:0, limited:false });
    expect(wallHumidity({ ...defaults, humidity:78 }).limited).toBe(false);
  });
});

describe('sealed window illumination', () => {
  it('distinguishes the three land strips from their neighboring windows', () => {
    for (const angle of [-Math.PI/2,Math.PI/6,5*Math.PI/6]) expect(isWindow(angle,0.45)).toBe(false);
    for (const angle of [-Math.PI/6,Math.PI/2,7*Math.PI/6]) expect(isWindow(angle,0.45)).toBe(true);
  });
  it('clips rays against the sidewall and endcaps, including axial rays', () => {
    expect(boundaryDistance([0,0,0],[0,0,1],4,24)).toBeCloseTo(12);
    expect(boundaryDistance([0,-3,0],[0,1,0],4,24)).toBeCloseTo(7);
    expect(boundaryDistance([0,0,10],[Math.SQRT1_2,0,Math.SQRT1_2],4,24)).toBeCloseTo(2*Math.SQRT2);
  });
  it('blocks direct sunlight through land and sealed caps but admits it through a window', () => {
    const s = { ...defaults, lightMode:'sun' as const, sunElevation:0, sunAzimuth:90 };
    expect(directIllumination([0,-3.5,0.5],s)).toBeGreaterThan(0.8);
    expect(directIllumination([0,-3.5,0],s)).toBe(0); // Opaque structural ring.
    expect(directIllumination([0,-3.5,0.5],{ ...s,sunAzimuth:270 })).toBe(0);
    expect(directIllumination([0,-3.5,11.9],{ ...s,sunElevation:35 })).toBe(0);
    expect(directIllumination([0,-3.5,0.5],{ ...s,windowTransmission:0 })).toBe(0);
  });
});
