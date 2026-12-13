import { expect, test } from '@playwright/test';
import type { Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
// Pixel statistics come from the image the worker drew for the reported sample.
import { captureErrors, renderReport, savedPixels as pixels, untilRender, waitForScene } from './canvas';

const errors = new WeakMap<Page, string[]>();
test.beforeEach(({ page }) => { errors.set(page, captureErrors(page)); });
test.afterEach(({ page }) => { expect(errors.get(page)).toEqual([]); });

/** Waits for the first sample rendered after `change`, or for the next sample. */
async function settleRender(page: Page, change?: () => Promise<unknown>) {
  const before = await renderReport(page);
  if (!change) return untilRender(page, { samplesAbove: before.samples });
  await change();
  await untilRender(page, { accumulationAbove: before.accumulation, samplesAbove: 0 });
}

test('renders a varied landscape without shader errors and exposes physical comparisons', async ({ page }) => {
  // Fast rendering makes this a shader correctness check even on software graphics.
  await page.goto('/?s='+Buffer.from(JSON.stringify({ quality:'fast',clouds:false,paused:true })).toString('base64'));
  await waitForScene(page);
  await untilRender(page, { mode:'path' });
  await settleRender(page);
  expect(errors.get(page)).toEqual([]);
  const natural = await pixels(page);
  expect(natural.max-natural.min).toBeGreaterThan(70);
  expect(natural.mean).toBeGreaterThan(10);
  await page.screenshot({ path:'test-results/clear-daylight.png' });
  await page.getByRole('tab',{ name:'display',exact:true }).click();
  await settleRender(page, () => page.locator('#diagnostic').selectOption('transmission'));
  const air = await pixels(page);
  expect(air.min).toBeLessThan(240);
  await settleRender(page, () => page.locator('#atmosphere').uncheck());
  const vacuum = await pixels(page);
  expect(vacuum.min).toBeGreaterThan(253);
  expect(vacuum.mean).toBeGreaterThan(air.mean+3);
  await page.locator('#atmosphere').check();
  await page.locator('#diagnostic').selectOption('natural');
  await settleRender(page, () => page.getByRole('button',{ name:'Axis',exact:true }).click());
  await page.screenshot({ path:'test-results/axis-view.png' });
  await page.getByRole('button',{ name:'Model & assumptions ↗' }).click();
  await expect(page.getByRole('dialog')).toBeVisible();
  await expect(page.getByRole('dialog')).toContainText('Boussinesq');
  await page.getByRole('button',{ name:'Close model notes' }).click();
  expect(errors.get(page)).toEqual([]);
});

// Weather physics is covered by tests/weather.test.ts and live snapshot
// accumulation by workers.spec.ts; this checks settings persistence only.
test('updates the habitat and round-trips an exported experiment', async ({ page }) => {
  await page.goto('/?s='+Buffer.from(JSON.stringify({ quality:'fast',clouds:false,paused:true })).toString('base64'));
  await waitForScene(page);
  await page.getByRole('tab',{ name:'habitat',exact:true }).click();
  await page.locator('#radius').fill('8');
  await expect(page.locator('#radius-value')).toContainText('8 km');
  await expect(page.locator('#rotation')).toContainText('2.99 min');
  await page.getByRole('tab',{ name:'display',exact:true }).click();
  await page.locator('#adaptiveExposure').uncheck();
  const downloadEvent = page.waitForEvent('download');
  await page.getByRole('button',{ name:'Export experiment JSON' }).click();
  const download = await downloadEvent;
  await download.saveAs('test-results/experiment.json');
  const exported = JSON.parse(await readFile('test-results/experiment.json','utf8'));
  expect(exported.radius).toBe(8);
  expect(exported.paused).toBe(true);
  expect(exported.adaptiveExposure).toBe(false);
  await page.getByRole('tab',{ name:'habitat',exact:true }).click();
  await page.locator('#radius').fill('2');
  await page.locator('#pressure').fill('500');
  await page.getByRole('tab',{ name:'display',exact:true }).click();
  await page.locator('#adaptiveExposure').check();
  await page.locator('#import-settings').setInputFiles('test-results/experiment.json');
  await expect(page.locator('#toast')).toContainText('Experiment imported');
  await expect(page.locator('#adaptiveExposure')).not.toBeChecked();
  await page.getByRole('tab',{ name:'habitat',exact:true }).click();
  await expect(page.locator('#radius-value')).toContainText('8 km');
  await expect(page.locator('#pressure-value')).toContainText('1013.25 hPa');
  await page.getByRole('button',{ name:'Copy link',exact:true }).click();
  await expect(page).toHaveURL(/s=/);
  await page.reload();
  await expect(page.locator('#radius-value')).toContainText('8 km');
  await expect(page.locator('#pressure-value')).toContainText('1013.25 hPa');
});

test('keeps the experiment usable on a narrow screen', async ({ page }) => {
  await page.setViewportSize({ width:390,height:844 });
  await page.goto('/?s='+Buffer.from(JSON.stringify({ quality:'fast',clouds:false,paused:true })).toString('base64'));
  await waitForScene(page);
  await untilRender(page, { mode:'path' });
  const overflow = await page.evaluate(() => document.documentElement.scrollWidth > window.innerWidth);
  expect(overflow).toBe(false);
  await page.screenshot({ path:'test-results/mobile.png',fullPage:true });
  await page.getByRole('tab',{ name:'light',exact:true }).click();
  await page.locator('#lightMode').selectOption('sun');
  await expect(page.locator('#lightMode')).toHaveValue('sun');
});

test('keeps an unlit habitat dark at the same camera exposure',async({page})=>{
  await page.goto('/?s='+Buffer.from(JSON.stringify({quality:'fast',clouds:false,paused:true,solarPower:0,view:'axis',adaptiveExposure:false})).toString('base64'));
  await waitForScene(page);
  await untilRender(page, { mode:'path' });
  await settleRender(page);
  const dark=await pixels(page);
  expect(dark.mean).toBeLessThan(1);
  await expect(page.locator('#luminance')).toContainText('cd/m²');
});

const quickLink = '/?s='+Buffer.from(JSON.stringify({ quality:'fast',clouds:false,paused:true })).toString('base64');

/** Centre-to-centre offset of the marker from the canvas, in CSS pixels. */
function crosshairOffset(page: Page) {
  return page.evaluate(() => {
    const centre = (element: Element) => { const r = element.getBoundingClientRect(); return { x: r.left+r.width/2, y: r.top+r.height/2 }; };
    const marker = centre(document.querySelector('.crosshair')!), canvas = centre(document.querySelector('#scene')!);
    return { dx: marker.x-canvas.x, dy: marker.y-canvas.y };
  });
}

test('keeps the crosshair on the sightline the camera and luminance meter measure', async ({ page }) => {
  await page.setViewportSize({ width:390,height:844 });
  await page.goto(quickLink);
  await waitForScene(page);
  const sizes = [[390,844],[699,900],[701,900],[1280,800],[360,560],[390,844]];
  for (const [width,height] of sizes) {
    await page.setViewportSize({ width,height });
    const { dx,dy } = await crosshairOffset(page);
    expect(Math.abs(dx),`${width}x${height} horizontal`).toBeLessThanOrEqual(1);
    expect(Math.abs(dy),`${width}x${height} vertical`).toBeLessThanOrEqual(1);
  }
  // The caption must not cover the marker on the phone layouts.
  for (const [width,height] of [[390,844],[360,560]]) {
    await page.setViewportSize({ width,height });
    const overlaps = await page.evaluate(() => {
      const m = document.querySelector('.crosshair')!.getBoundingClientRect();
      return [...document.querySelectorAll('.scene-caption > *, .scene-readouts, .view-tools, .masthead')].filter(element => {
        const r = element.getBoundingClientRect();
        return r.width>0 && r.left<m.right && r.right>m.left && r.top<m.bottom && r.bottom>m.top;
      }).map(element => element.className || element.tagName);
    });
    expect(overlaps,`${width}x${height} overlays on the marker`).toEqual([]);
  }
});

test.describe('touch navigation', () => {
  test.use({ viewport: { width:390,height:844 }, hasTouch: true, isMobile: true });

  /** One-finger gesture through real touch events; the page paints between moves. */
  async function swipe(page: Page, from: [number,number], to: [number,number], steps: number) {
    const cdp = await page.context().newCDPSession(page);
    const touch = (type: string, x?: number, y?: number) => cdp.send('Input.dispatchTouchEvent',
      { type, touchPoints: type === 'touchEnd' ? [] : [{ x: x!, y: y! }] } as never);
    await touch('touchStart', ...from);
    for (let i = 1; i <= steps; i++) {
      await touch('touchMove', from[0]+(to[0]-from[0])*i/steps, from[1]+(to[1]-from[1])*i/steps);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => resolve(undefined))));
    }
    return () => touch('touchEnd');
  }

  async function watchPointer(page: Page) {
    await page.locator('#scene').evaluate((canvas: HTMLCanvasElement) => {
      const log = { moves: 0, cancels: 0, lastY: NaN };
      (window as unknown as { pointerLog: typeof log }).pointerLog = log;
      canvas.addEventListener('pointermove', e => { log.moves++; log.lastY = e.clientY; });
      canvas.addEventListener('pointercancel', () => { log.cancels++; });
    });
  }
  const pointerLog = (page: Page) => page.evaluate(() => (window as unknown as { pointerLog: { moves: number; cancels: number; lastY: number } }).pointerLog);

  for (const [name, to] of [['vertical', [185,218]], ['diagonal', [255,230]]] as const) {
    test(`a one-finger ${name} drag on the canvas turns the camera and does not scroll`, async ({ page }) => {
      await page.goto(quickLink);
      await waitForScene(page);
      await untilRender(page, { mode:'path' });
      await watchPointer(page);
      const before = await page.locator('#sightline').textContent();
      const end = await swipe(page, [185,350], [to[0],to[1]], 6);
      const during = await pointerLog(page);
      expect(during.cancels).toBe(0);
      expect(during.moves).toBeGreaterThanOrEqual(1);
      expect(during.lastY).toBeCloseTo(to[1], 0);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
      await untilRender(page, { mode:'preview' });
      await end();
      expect((await pointerLog(page)).cancels).toBe(0);
      await untilRender(page, { mode:'path', samplesAbove:0 });
      expect(await page.locator('#sightline').textContent()).not.toBe(before);
      expect(await page.evaluate(() => window.scrollY)).toBe(0);
    });
  }

  test('a swipe outside the canvas still scrolls to the settings', async ({ page }) => {
    await page.goto(quickLink);
    await waitForScene(page);
    const end = await swipe(page, [195,780], [195,500], 8);
    await end();
    expect(await page.evaluate(() => window.scrollY)).toBeGreaterThan(50);
  });
});
