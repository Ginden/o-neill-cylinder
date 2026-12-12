# fix-21 — Save image can export an empty canvas during startup

**Kind:** image export correctness · **Size:** small · **Hardness:** mid

## Evidence

In bundled Chromium at 390 × 844 with a device scale factor of 0.25,
hold shader completion using the technique in the
[startup test](../tests/browser/startup.spec.ts). Open paused Humid
afternoon in Axis view on the Liquid-water column layer at Fast quality.
The first render returned false, the status still said “Compiling path
tracer…”, and Save image became available. The downloaded 97 × 154 PNG
contained only black pixels. After releasing compilation and waiting for
a complete path-mode image, the same view exported green values of 240.

[`updateReadouts`](../src/main.ts) enables the button once `raySize` is
nonempty. [`resize`](../src/render/renderer.ts) sets that string before
any draw. The [worker](../src/render/worker.ts) will already convert the
canvas to a PNG and report success.

## Proposed fix

Track whether the current drawing buffer has a completed image available
for export. Invalidate that state when resizing clears the canvas. A
completed preview is a valid current view. Make readiness observable even
when the first successful draw leaves the mode and sample count unchanged.

## How to verify

- Hold preview compilation and check that an export cannot succeed until
  a draw completes. Release the preview while physical dependencies are
  still pending, save it and compare with the presented view.
- Repeat across a resize and after convergence using the [worker export
  fixture](../tests/browser/workers.spec.ts). Include a legitimately black
  scene so readiness cannot depend on pixel brightness.
