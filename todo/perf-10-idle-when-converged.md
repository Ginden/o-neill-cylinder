# perf-10 — A still image keeps the GPU busy forever

**Kind:** power · **Size:** small · **Status:** complete

## Evidence

`render()` has no stopping condition (`renderer.ts:432-508`): while the tab
is visible and the camera still, it traces sample after sample. The GPU busy
fraction measured 0.89–0.96 in every static scene, and it stays there at
sample 10,000 as at sample 10. Only the surface atlas has a cap
(`SURFACE_SAMPLES = 4096`).

At 9.5 samples per second the default view passes 1,000 samples in under two
minutes. After that the displayed image changes by less than the display can
show, and the machine still runs its GPU flat out.

## Proposed fix

Stop tracing when the image has converged, and resume on any change.

- Per-pixel second moments are already accumulated (alpha of both targets,
  `atmosphere.glsl:181-193`). Every N samples, estimate the image's relative
  standard error from them: a 32 × 32 reduction like the exposure meter's
  (`postprocess.ts:43-71`), read back asynchronously.
- Below a threshold, or above a sample cap, stop submitting camera bands.
  Keep the frame loop on `requestAnimationFrame` so input still wakes it.
- Anything that calls `resetAccumulation` resumes. Live weather never stops.
- Show the state: "Converged · 2,048 samples".

## The decision

- The threshold, and whether to expose it. People comparing light levels may
  want to keep refining past the display's needs; the light meter reads raw
  values. A setting ("stop when converged", on by default) covers both.
- A plain sample cap is simpler but wrong for both easy and hard scenes.

## How to verify

- Profiler: GPU busy falls to about zero after the stop; samples stop
  increasing; a camera move resumes within a frame.
- Browser tests wait for sample counts (`untilRender` with `samplesAbove`):
  check none waits for a count above the cap in a scene that now stops.

## Integration note

The refinement worker now immediately fills a free GPU slot through a
MessageChannel task. When converged, `canSubmitGpuWork` and the worker's
refinement/RAF choice must reflect idle state, otherwise a free queue could
spin the message loop despite no rendering. Drain pending work before idling.

## Implementation and verification (2026-11-10)

“Stop when converged” is on by default and round-trips through links and
experiment JSON. Turning it off resumes the existing raw history. The status
reports either `Converged` or `Sample limit`, instead of claiming that every
stopped image has reached a physical convergence criterion.

`ImageConvergence` checks a 32 × 32 reduction every 32 history samples after
128 samples. Every input pixel contributes, including odd image edges and
isolated noisy pixels. The surface and haze moments omit covariance, so the
combined variance uses the conservative Cauchy bound. The luminance RMS error
must be at most 1%, and changes in coarse image means at most 0.25%, for three
successive checks. Zero images and dim images retain the same relative-error
semantics. Async results carry a revision and cannot stop a reset image.

Static images also stop at 2,048 samples in their unbounded history. Initial
cache warming and live weather are excluded. Paused cloud-cache images use
this explicit limit, since their correlated error cannot be inferred from
camera moments alone (see perf-02). The display criterion is an image-quality
heuristic, not certification of lighting-cache or physical-model accuracy.

The renderer finishes a partial camera sample before stopping, submits no
further cache/atlas work, and retires pending fences through RAF. The worker
then sends no refinement messages. Input wakes it in the state-message task;
camera movement and physical changes reset the stop decision. New weather
also wakes a stopped image. `PathDisplay` lets exposure, adaptation and
denoising redraw raw history without tracing. The light meter caches readouts
by sample count rather than repeatedly reading a stopped target.

Verification:

- `npm run check`: all 54 unit tests, lint, type checking and build pass.
  All **54 bundled-Chromium browser tests** pass, including six new checks for
  the reduction, covariance, dim/black inputs, drift, stale async results,
  explicit limit, live weather beyond the limit, diagnostics, UI opt-out and
  worker scheduling. The worker regression observes eight idle reports with
  zero new draws or refinement messages, and a preview before any further RAF.
- The browser-test sample waits were audited: existing tests remain below
  the stop threshold or exercise live history. The new limit tests explicitly
  await the stop state. Throughput benchmarks and `audit-glass.mjs` opt out.
- RTX 5070, `node scripts/profile-gpu.mjs idle`: a real-path dark scene stops
  at 224 samples. Across 60 subsequent frames, samples remain 224, GPU draw
  time is **0 ms**, busy fraction **0**, queue size **0**, and
  `canSubmitGpuWork` is false. Moving the camera resumes a preview and then
  traced samples. `/tmp/idle10-gpu.json` records this probe. Its standalone
  first-use preview took 50.6 ms; cold program latency remains tracked in
  perf-03, rather than being claimed solved by idling.
- In the real app at 1280 × 800, Balanced resolution and fixed exposure, a
  natural-light scene stops at **2,048 samples**. During 90 idle UI frames
  (1.50 s), draw calls, readbacks and refinement messages all remain unchanged;
  the worker advances 86 RAF callbacks. The UI measures **60.1 fps**, maximum
  gap **16.8 ms**. A camera gesture reports a preview in **6.9 ms**, with
  **zero intervening worker RAF callbacks**. The deterministic density view
  stops at 225 samples and similarly performs no idle GPU commands; five
  gestures report 0.3–8.2 ms latency. These exercise the real renderer and
  worker, with counting hooks only, not replacement shaders.
  `.local/idle10-ui.mjs`, `/tmp/idle10-ui.json` and
  `/tmp/idle10-ui-natural.json` preserve the probes and results.
