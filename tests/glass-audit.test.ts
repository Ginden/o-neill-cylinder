import { expect, it } from 'vitest';
import { glassAuditSetup } from '../src/glass-audit';
import { defaults, presets } from '../src/settings';

it('audits light, not an exported diagnostic layer or display state', () => {
  // A full export of a paused Fast experiment on the Air column layer.
  const exported = { ...defaults, paused: true, quality: 'fast', diagnostic: 'density', view: 'axis', exposure: 0.5,
    denoise: true, adaptiveExposure: true, stopWhenConverged: true, clouds: true, radius: 5, humidity: 70 };
  const physicalOnly = { radius: 5, humidity: 70 };
  const full = glassAuditSetup(exported), physical = glassAuditSetup(physicalOnly);
  expect(full).toEqual(physical);
  expect(full.settings).toMatchObject({ diagnostic: 'natural', quality: 'high', clouds: false, radius: 5, humidity: 70 });
});

it('keeps the reference camera and fits short habitats inside their endcaps', () => {
  expect(glassAuditSetup({}).camera).toEqual({ z: -6.2, rule: 'reference' });
  expect(glassAuditSetup({ radius: 17.5 }).camera.z).toBe(-6.2);
  const small = glassAuditSetup(presets['Small cylinder']);
  expect(small.camera.rule).toBe('scaled to half-length');
  // The same fraction of the half-length as −6.2 of 12 km, inside the −4 to 4 km habitat.
  expect(small.camera.z).toBeCloseTo(-6.2 / 3, 12);
  expect(Math.abs(small.camera.z)).toBeLessThan(small.settings.length / 2);
});

it('rejects malformed input before rendering', () => {
  expect(() => glassAuditSetup(null)).toThrow(/settings object/);
  expect(() => glassAuditSetup({ radius: 'big' })).toThrow(/radius/i);
  expect(() => glassAuditSetup({ lightMode: 'lamp' })).toThrow(/lightMode/);
});
