import { expect, it } from 'vitest';
import { TimedBands } from '../src/render/gpu-work';

it('shortens slow bands and lengthens fast ones from measured GPU cost', () => {
  const bands=new TimedBands(10,10000,100);
  const initial=bands.count(100,100);
  bands.observe(10000,10000); // A cold compile must not poison the estimate.
  expect(bands.count(100,100)).toBe(initial);
  bands.observe(50,10000);
  const slow=bands.count(100,100);
  expect(slow).toBeGreaterThan(initial);
  for(let i=0;i<12;i++) bands.observe(5,10000);
  expect(bands.count(100,100)).toBeLessThan(slow);
});

it('bounds the submission count when a software renderer cannot meet the time target', () => {
  const bands=new TimedBands(1,16384,4096);
  bands.observe(1000000,1);bands.observe(1000000,1);
  expect(bands.count(8000,8000)).toBeLessThanOrEqual(256);
  expect(bands.count(16,16)).toBe(1);
});
