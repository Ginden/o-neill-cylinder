import { expect, test } from '@playwright/test';
import { execFileSync } from 'node:child_process';
import { readFile } from 'node:fs/promises';
import { createServer, type Server } from 'node:http';
import { extname, join, normalize } from 'node:path';
import { renderReport, savedPixels, untilRender, waitForScene } from './canvas';

// Playwright disables the back/forward cache by default, and its headless shell
// refuses it outright (BackForwardCacheDisabledForDelegate): use the full
// browser. The dev server's hot-reload socket would also keep the page out of
// the cache, so serve a production build.
test.use({ channel: 'chromium', launchOptions: {
  executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
  args: ['--enable-unsafe-swiftshader', '--use-angle=swiftshader'],
  ignoreDefaultArgs: ['--disable-back-forward-cache']
} });

const output = join('test-results', 'lifecycle-dist');
const types: Record<string, string> = { '.html': 'text/html', '.js': 'text/javascript', '.css': 'text/css', '.svg': 'image/svg+xml', '.png': 'image/png', '.json': 'application/json' };
let server: Server, origin = '';

test.beforeAll(async () => {
  execFileSync('npx', ['vite', 'build', '--outDir', output, '--emptyOutDir', '--logLevel', 'error'], { stdio: 'inherit' });
  server = createServer(async (request, response) => {
    const path = new URL(request.url!, 'http://localhost').pathname;
    if (path === '/away') { response.writeHead(200, { 'content-type': 'text/html' }).end('<!doctype html><title>Away</title><p>Away'); return; }
    try {
      const file = normalize(join(output, path === '/' ? 'index.html' : path));
      if (!file.startsWith(normalize(output))) throw new Error('Outside the build');
      const body = await readFile(file);
      response.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream' }).end(body);
    } catch { response.writeHead(404).end(); }
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  origin = `http://127.0.0.1:${typeof address === 'object' && address ? address.port : 0}`;
});
test.afterAll(() => new Promise<void>(resolve => server.close(() => resolve())));

test('a page restored from the back/forward cache keeps rendering', async ({ page }) => {
  await page.addInitScript(() => {
    const events: { type: string; persisted: boolean }[] = [];
    (globalThis as unknown as { lifecycle: typeof events }).lifecycle = events;
    for (const type of ['pagehide', 'pageshow']) addEventListener(type, event => events.push({ type, persisted: (event as PageTransitionEvent).persisted }));
  });
  await page.goto(`${origin}/`);
  await waitForScene(page);
  for (const [cycle, view] of [[1, 'Axis'], [2, 'Overlook']] as const) {
    await page.goto(`${origin}/away`);
    // A restored page fires no load event.
    await page.goBack({ waitUntil: 'commit' });
    await page.waitForFunction(() => (globalThis as unknown as { lifecycle: { type: string }[] }).lifecycle.at(-1)?.type === 'pageshow');
    const events = await page.evaluate(() => (globalThis as unknown as { lifecycle: { type: string; persisted: boolean }[] }).lifecycle);
    // The same document came back: its event log spans both visits.
    expect(events.slice(-2 * cycle)).toEqual(Array.from({ length: cycle }, () => [
      { type: 'pagehide', persisted: true }, { type: 'pageshow', persisted: true }
    ]).flat());
    const before = await renderReport(page);
    await page.getByRole('button', { name: view, exact: true }).click();
    await untilRender(page, { mode: 'path', samplesAbove: 0, accumulationAbove: before.accumulation });
    const pixels = await savedPixels(page);
    expect(pixels.max).toBeGreaterThan(0);
  }
});
