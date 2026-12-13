import { defineConfig } from '@playwright/test';

const origin = `http://127.0.0.1:${process.env.LAB_PORT ?? '5173'}`;

export default defineConfig({
  testDir: './tests/browser',
  // Assertions wait for the observed state (a new sample, a mode switch), not
  // for a time window: software rendering speed varies between machines and
  // runs. The test timeout only guards against hangs, so it is generous.
  timeout: 300000,
  expect: { timeout: 0 },
  workers: 1,
  use: {
    baseURL: origin,
    viewport: { width:1280,height:800 },
    // SwiftShader verifies physical paths at reduced pixel count; CSS layout is unchanged.
    deviceScaleFactor:0.25,
    launchOptions: {
      executablePath: process.env.PLAYWRIGHT_CHROMIUM_EXECUTABLE,
      args: ['--enable-unsafe-swiftshader','--use-angle=swiftshader']
    }
  },
  webServer: { command:'npm run dev',url:origin,reuseExistingServer:true }
});
