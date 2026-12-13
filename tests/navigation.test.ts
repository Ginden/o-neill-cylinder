import { describe, expect, it } from 'vitest';
import { PerspectiveCamera, Vector3 } from 'three';
import { Navigation } from '../src/render/navigation';
import { defaults } from '../src/settings';
import { surfaceHeight, terrainAtlasSize } from '../src/terrain';

/** A canvas that only collects listeners, so tests can press keys. */
function fakeCanvas() {
  const listeners = new Map<string, (event: unknown) => void>();
  const canvas = { addEventListener: (type: string, listener: (event: unknown) => void) => listeners.set(type, listener) };
  const key = (type: 'keydown' | 'keyup', code: string) => listeners.get(type)!({ code, preventDefault() {} });
  return { canvas: canvas as unknown as HTMLCanvasElement, key };
}

describe('ground view', () => {
  const settings = { ...defaults, view: 'ground' as const };
  const eyeHeight = (camera: PerspectiveCamera) => {
    const { x, y, z } = camera.position;
    return settings.radius - Math.hypot(x, y) - surfaceHeight(Math.atan2(y, x), z, settings, terrainAtlasSize(settings));
  };

  it('keeps the eye at standing height while walking over the terrain', () => {
    const camera = new PerspectiveCamera(), { canvas, key } = fakeCanvas();
    const navigation = new Navigation(camera, canvas, settings);
    expect(eyeHeight(camera)).toBeCloseTo(0.0017, 9);
    const start = camera.position.clone();
    key('keydown', 'KeyW');
    for (let frame = 0; frame < 60; frame++) navigation.update(0.1);
    key('keyup', 'KeyW');
    expect(camera.position.distanceTo(start)).toBeGreaterThan(0.02);
    expect(eyeHeight(camera)).toBeCloseTo(0.0017, 9);
  });

  it('rises above the ground and settles back to standing height', () => {
    const camera = new PerspectiveCamera(), { canvas, key } = fakeCanvas();
    const navigation = new Navigation(camera, canvas, settings);
    key('keydown', 'KeyE');
    for (let frame = 0; frame < 10; frame++) navigation.update(0.1);
    key('keyup', 'KeyE');
    expect(eyeHeight(camera)).toBeGreaterThan(0.01);
    key('keydown', 'KeyQ');
    for (let frame = 0; frame < 100; frame++) navigation.update(0.1);
    expect(eyeHeight(camera)).toBeCloseTo(0.0017, 9);
  });

  it('stays inside the cylinder when climbing past the axis and lowers at once', () => {
    const flat = { ...settings, radius: 0.5, terrainHeight: 0 };
    const camera = new PerspectiveCamera(), { canvas, key } = fakeCanvas();
    const navigation = new Navigation(camera, canvas, flat);
    key('keydown', 'ShiftLeft'); key('keydown', 'KeyE');
    for (let frame = 0; frame < 60; frame++) {
      navigation.update(0.1);
      expect(Math.hypot(camera.position.x, camera.position.y)).toBeLessThan(flat.radius);
    }
    key('keyup', 'KeyE'); key('keyup', 'ShiftLeft');
    navigation.update(0);
    const position = camera.position.clone(), orientation = camera.quaternion.clone();
    for (let frame = 0; frame < 5; frame++) navigation.update(0);
    expect(camera.position.distanceTo(position)).toBeLessThan(1e-9);
    expect(camera.quaternion.angleTo(orientation)).toBeLessThan(1e-6);
    expect(Math.hypot(position.x, position.y)).toBeGreaterThan(0.001);
    // One downward update must already lower the eye, not first burn off stored altitude.
    const radial = () => Math.hypot(camera.position.x, camera.position.y);
    const before = radial();
    key('keydown', 'KeyQ');
    navigation.update(0.1);
    expect(radial()).toBeGreaterThan(before);
    for (let frame = 0; frame < 200; frame++) navigation.update(0.1);
    expect(flat.radius - radial()).toBeCloseTo(0.0017, 9);
  });

  it('keeps the altitude cap when walking from low onto higher terrain at altitude', () => {
    const camera = new PerspectiveCamera(), { canvas, key } = fakeCanvas();
    const navigation = new Navigation(camera, canvas, settings);
    key('keydown', 'ShiftLeft'); key('keydown', 'KeyE');
    for (let frame = 0; frame < 60; frame++) navigation.update(0.1);
    key('keyup', 'KeyE'); key('keydown', 'KeyW');
    for (let frame = 0; frame < 100; frame++) {
      navigation.update(0.1);
      expect(Math.hypot(camera.position.x, camera.position.y)).toBeLessThan(settings.radius);
    }
    key('keyup', 'KeyW'); key('keyup', 'ShiftLeft'); key('keydown', 'KeyQ');
    for (let frame = 0; frame < 400; frame++) navigation.update(0.1);
    expect(eyeHeight(camera)).toBeCloseTo(0.0017, 9);
  });
});

/** Displacement of one update projected on the camera's screen-right and level-forward axes. */
function strafeStep(code: string, turn: number, view: 'axis' | 'ground', pitchUp = false) {
  const settings = { ...defaults, view };
  const camera = new PerspectiveCamera(), { canvas, key } = fakeCanvas();
  const navigation = new Navigation(camera, canvas, settings);
  if (turn) { key('keydown', 'ArrowRight'); navigation.update(turn); key('keyup', 'ArrowRight'); }
  if (pitchUp) { key('keydown', 'ArrowUp'); navigation.update(0.5); key('keyup', 'ArrowUp'); }
  navigation.update(0);
  camera.updateMatrixWorld();
  const e = camera.matrixWorld.elements;
  const right = new Vector3(e[0], e[1], e[2]);
  const up = new Vector3(camera.up.x, camera.up.y, camera.up.z);
  const look = new Vector3(-e[8], -e[9], -e[10]), level = look.addScaledVector(up, -look.dot(up)).normalize();
  const start = camera.position.clone();
  key('keydown', code); navigation.update(0.1); key('keyup', code);
  const d = camera.position.clone().sub(start);
  return { side: d.dot(right), ahead: d.dot(level), camera, settings };
}

describe('strafing', () => {
  for (const view of ['axis', 'ground'] as const) for (const turn of [0, Math.PI / 2, Math.PI]) {
    it(`D goes right and A left in ${view} view after turning ${Math.round(turn * 180 / Math.PI)} degrees`, () => {
      const d = strafeStep('KeyD', turn, view), a = strafeStep('KeyA', turn, view);
      expect(d.side).toBeGreaterThan(0.1 * Math.hypot(d.side, d.ahead));
      expect(Math.abs(d.ahead)).toBeLessThan(1e-4 * Math.abs(d.side));
      expect(Math.abs(a.side + d.side)).toBeLessThan(0.01 * d.side);
      expect(Math.abs(a.ahead)).toBeLessThan(1e-4 * Math.abs(a.side));
    });
  }

  it('keeps the eye at standing height after strafing over relief', () => {
    const camera = new PerspectiveCamera(), { canvas, key } = fakeCanvas();
    const settings = { ...defaults, view: 'ground' as const };
    const navigation = new Navigation(camera, canvas, settings);
    key('keydown', 'ArrowRight'); navigation.update(1); key('keyup', 'ArrowRight');
    key('keydown', 'KeyD');
    const start = camera.position.clone();
    for (let frame = 0; frame < 100; frame++) navigation.update(0.1);
    expect(camera.position.distanceTo(start)).toBeGreaterThan(0.02);
    const { x, y, z } = camera.position;
    expect(settings.radius - Math.hypot(x, y) - surfaceHeight(Math.atan2(y, x), z, settings, terrainAtlasSize(settings))).toBeCloseTo(0.0017, 9);
  });

  it('free flight: strafing ignores pitch and forward/sideways stay independent after turning', () => {
    const s = strafeStep('KeyD', 1, 'axis', true);
    expect(s.side).toBeGreaterThan(0);
    expect(Math.abs(s.ahead)).toBeLessThan(1e-4 * s.side);
    // W and D together equal the sum of the separate moves.
    const run = (codes: string[]) => {
      const camera = new PerspectiveCamera(), { canvas, key } = fakeCanvas();
      const navigation = new Navigation(camera, canvas, { ...defaults, view: 'axis' as const });
      key('keydown', 'ArrowRight'); navigation.update(1); key('keyup', 'ArrowRight');
      const start = camera.position.clone();
      codes.forEach(c => key('keydown', c)); navigation.update(0.1);
      return camera.position.clone().sub(start);
    };
    const both = run(['KeyW', 'KeyD']), sum = run(['KeyW']).add(run(['KeyD']));
    expect(both.distanceTo(sum)).toBeLessThan(1e-9);
    expect(run(['KeyW']).dot(run(['KeyD']))).toBeCloseTo(0, 9);
  });
});
