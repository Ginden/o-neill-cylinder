# perf-11 — A static density diagnostic renders the same image 225 times

**Kind:** GPU work and power · **Size:** medium · **Hardness:** mid

## Evidence

With the default habitat in Valley view, weather paused and Fast quality, a
40 × 24 density diagnostic stopped at 225 samples on SwiftShader. Every raw
RGBA component matched the first complete frame exactly. Green values ranged
from 0.135 to 0.645 across the image. An earlier app-level measurement also
found 225 samples. [Earlier idle measurement](perf-10-idle-when-converged.md#implementation-and-verification-2026-11-10).

`diagnostic.glsl` evaluates each pixel at its center with a fixed quadrature.
It reads neither a random sample nor the previous image. The renderer still
schedules it like a stochastic camera sample and runs variance reductions until
`ImageConvergence` reports stability. [Diagnostic shader](../src/render/shaders/diagnostic.glsl),
[camera scheduling](../src/render/renderer.ts), and [convergence monitor](../src/render/convergence.ts).

## Proposed fix

Treat one complete diagnostic image as current for its camera, resolution,
layer and underlying field. Schedule the next evaluation when an input
changes. Use the existing band budget so a slow diagnostic remains
interruptible. Preserve the explicit continuous-rendering option used by
benchmarks.

## How to verify

- With automatic stopping enabled, each static diagnostic should reach its
  final pixels after one complete image. Count GPU camera draws, complete
  images and convergence readbacks separately so a multi-band frame is valid.
- Move the camera, resize, change layer, and deliver an evolved liquid-water
  field. Each affected view must present a fresh complete image. Check that
  the status describes the diagnostic correctly and that Natural light still
  uses its statistical stopping rule. [Worker and convergence tests](../tests/browser/convergence.spec.ts).

## Resolution (2026-12-13)

A completed diagnostic image sets `diagnosticComplete`, and `stopReason`
reports `complete` (status “Diagnostic view · complete”) under the usual
conditions: stopping enabled, no live weather, no partial sample. Every input
that changes the image already resets accumulation (camera, resize, layer and
other physical settings), and `setWeather` now also resets a completed
diagnostic, so an evolved paused field is drawn again. Diagnostics no longer
start convergence reductions. Bands, the GPU queue and `stopWhenConverged:false`
are unchanged; Natural light keeps its statistical rule.

Browser test (`tests/browser/convergence.spec.ts`, SwiftShader): a Humid
density diagnostic in four forced bands stops after one image with exactly
4 camera-program draws and 0 readbacks, then 0 draws over 8 idle frames.
Moving the camera, resizing, switching to the liquid-water layer and
installing an evolved field each reset accumulation and produce one fresh
image in 4 draws with 0 readbacks. With stopping disabled the diagnostic keeps
drawing (14 more samples in 24 frames). Previously this layer ran until
`ImageConvergence` agreed, 225 identical images in the card's measurement.
