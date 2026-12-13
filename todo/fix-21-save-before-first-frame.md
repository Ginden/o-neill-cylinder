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

## Resolution (2026-12-13)

`HabitatRenderer.presentable` is true once a preview or path image has been
drawn to the canvas at its current size; `resize` clears it, since `setSize`
reallocates the drawing buffer even at an unchanged ray size. The worker
includes it in every render report (so a first draw is observable even when
mode and sample count stay the same) and answers a screenshot request with
`blob: null` until then; the client rejects that save with a message, and
*Save image* is enabled from `presentable` instead of a nonempty `raySize`.

Browser tests (`tests/browser/startup.spec.ts`, bundled Chromium,
SwiftShader): with the preview program held, the worker reports a ray size,
polls the program, has drawn nothing and refuses the export; after releasing
the preview (tracer still held) the first report with `presentable` is a
preview at zero samples and the export is a 96 × 64 PNG with nonzero
pixels; a black view (no sunlight, minimum fixed exposure) traced after
releasing the tracer still exports, darker than the preview. An isolated
renderer shows `presentable` false before the first draw, after a resize to
the same size and after a resize to a new size. Not separately covered:
export after convergence (the stopped redraw also sets the flag).
