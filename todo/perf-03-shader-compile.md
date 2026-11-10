# perf-03 — Cold start blocks the render worker for 26 s

**Kind:** startup · **Size:** medium · **Do after:** perf-01 (for part 2)

## Evidence

Cold compile and link time per program (RTX 5070, NVIDIA driver, source
changed to defeat the caches):

| Program | One at a time | All submitted at once: ready at |
| --- | --- | --- |
| Terrain bake | 0.25 s | 0.2 s |
| Sun bake | 1.2 s | 1.5 s |
| Raster preview | 0.35 s | 1.6 s |
| Guides | 6.4 s | 6.8 s |
| Path tracer | 18.3 s | 18.2 s |
| Diffusion, denoiser, display, meter | 0.04 s | 18.2 s (queued behind the tracer) |
| **Total** | **26.5 s** | **18.2 s** |

`KHR_parallel_shader_compile` is available. Submitting a program takes about
1 ms; the time is spent when three.js first uses it and asks for
`LINK_STATUS`, which blocks.

Today each program compiles on first use, inside `render()`, on the render
worker. The preview shows after about 2 s; 200 ms later the first traced
sample asks for the guides and tracer programs and the worker blocks for 25 s.
During that time it cannot draw the preview or acknowledge state messages, so
the image is frozen and dragging does nothing. The README says 10–20 s.

Tracer compile time with one part stubbed (18.3 s complete):

| Stubbed | Compile | Saved |
| --- | --- | --- |
| `objectDistance` (trees, houses) | 6.5 s | 11.7 s |
| `diagnosticColor` | 14.1 s | 4.2 s |
| Objects in `landNormal` | 14.8 s | 3.5 s |
| `paneRoutes` | 15.3 s | 3.0 s |

## Where

- `worker.ts:41-56`: the renderer is not created until the Mie tables arrive.
- `renderer.ts:432-508`: programs compile on first draw.
- `AGENTS.md` forbids a second call site of `traceInterior`; the tracer has
  three: `transport.glsl:499` (paths), `transport.glsl:374` (shadow rays) and
  `atmosphere.glsl:159` (`diagnosticColor`). It also has two each of
  `shadowTransmission` (`transport.glsl:372`, `:526`) and `paneRoutes`
  (`:335`, `:465`), and three of `openRoutes`.

## Proposed fix

**1. Compile without blocking.**

- Submit every program at construction (`renderer.compileAsync`, or
  `compile` and then poll `COMPLETION_STATUS_KHR` through
  `WebGLProgram.isReady()`).
- While the tracer or guides program is not ready, keep drawing the raster
  preview and keep acknowledging state. Report the state in the stats message
  so the interface can say "Compiling the path tracer…" in place of a frozen
  image.
- Create the renderer before the Mie tables arrive (placeholder 1 × 1 phase
  textures exist already, `renderer.ts:59`), so compilation and the tables run
  side by side. Only path tracing needs to wait for the tables.

This shows an interactive preview after about 2 s and saves 8 s in total.

**2. Remove duplicate inlined copies** (after perf-01, which changes the
largest of them).

- Give the diagnostic layers their own small program. They need one
  `traceInterior` and no transport; that takes 4.2 s out of the tracer.
- Merge `landKind` and `landNormal` at a hit into one loop over five points,
  or make them unnecessary (perf-01).
- `startSurfacePath` calls `interiorNormal`, which compiles a full
  `landKind` + `landNormal` with objects for paths that have objects switched
  off (`atmosphere.glsl:130-131`).
- Share one call site of `openRoutes` + `paneRoutes` between `directLight`
  and the Sun-hit weight in `advancePath`.

The guides program (6.4 s) repeats the same functions; the same changes
shrink it.

## How to verify

- `compile` and `extra` modes of the profiler for cold times.
- A browser test that the preview responds to a camera move while the tracer
  compiles (SwiftShader compiles slowly, which helps here): wait for a
  `renderstate` event with `mode: 'preview'` after a drag, before the first
  `mode: 'path'` sample.
- CI time: SwiftShader compiles these programs in every browser test file.

## Risks

- `compileAsync` only avoids blocking where the extension exists. Without it
  the behaviour stays as now.
- Programs are keyed by render-target state in three.js (output colour
  space); precompile with the target that the pass will draw to, or the first
  draw compiles a second variant.
- Update the README's "expect 10–20 s" afterwards.

## Implementation status (2026-11-10)

**In progress, not complete.** The worker creates its renderer with placeholder
particle textures immediately, applies pending settings to the raster preview,
and overlaps shader compilation with the particle pool. Physical passes wait
for matching tables and weather coefficients. `compileScene` uses the actual
render target and `compileAsync`; preview programs are submitted first. Guides,
display/denoising/meter/diffusion support and camera programs have explicit
readiness gates. Without the extension, first-use compilation is retained.
Failed links are reported in either path. Successful shader info logs are no
longer read again at first use; those reads cost 50–240 ms on this NVIDIA driver.

Diagnostics now have their own program, without transport. `coefficients.glsl`
holds shared particle rows, Rayleigh coefficients and wavelength preparation;
`shader-programs.ts` owns composition. A proposed shared NEE/Sun-hit route
search was tested and rejected: on one GPU/context, serial query copies cost
74.98 ms per camera sample and 9.01 s cold compile; sharing cost 82.72 ms and
8.55 s. Deferred initialization still cost 82.28 ms (8.20 s compile). Keeping
the faster original routing also avoids an unnecessary transport refactor.

The full 47-test browser run passes, including explicit shader failure and
startup dependency tests. The latter models completion flags on SwiftShader
(which lacks KHR), holds tracer and guides separately, delays real particle
jobs, and checks that changed camera state draws a new raster preview before
physical work is allowed. A later 15-test startup/worker/robustness/clearing
run also passes after restoring the extension-free path and moving guide
ownership into `CameraPrograms`. `npm run check` passes (54 unit tests).

At 1280 × 720, 32 exact samples per variant, no cloud mass and surface cache
off, the final separate-program renderer agrees with `3a76045`: maximum
spatial block differences are 0.0322 combined standard errors in Valley,
0.0141 in Ground and 0.0041 with the Sun at 59°/−37°. Density diagnostics
differ by at most 5.96e−8, transmission by 2.98e−7, and cloud diagnostics
match exactly. Program separation preserves the estimator.

Cold tracer compile is 8.89 s, diagnostic 1.15 s and guides 2.68 s; the
serial set takes 13.71 s and parallel submission 9.32 s. On the actual app
with a cold constant and real pointer dragging, the first preview appears
after 1.56 s and the first traced image after 10.62 s. The 95th percentile
sent-state-to-preview latency is 17.8 ms, **but one update takes 3.18 s**.
JavaScript callback instrumentation records no long task above 15 ms in that
final run: GPU work remains pending during the last compiler stage. The
earlier successful-log reads explain separate 200 ms JavaScript hitches;
removing them does not fix the multi-second GPU pause.

An experimental compiler-only context reused its compiled programs on the
drawing context in 68 ms, but the drawing context still paused 3.16 s while
the other context compiled. That approach is not in production. **The cold
preview responsiveness gate remains unmet; do not mark this task complete
from its early preview or typical latency alone.** Further shader reduction
may help, but measure an entire cold drag sequence, not just its first frames.

Artifacts: `/tmp/compile03-{final-compare,final-startup-ui,final-compile,correct,saved-browser}.json`;
`.local/compile-final-compare03.mjs` uses shaders saved in `/tmp/before-compile03`,
`.local/startup03-ui.mjs` exercises the real app with cache-defeating source
and continuous pointer dragging, and `.local/compile-registers03.mjs` records
the route-sharing ablation. `.local/startup03-separate2.mjs` is the rejected
cross-context probe; it reports both warm-up and cached linking times.


## Baked terrain specialization (2026-11-10)

Production programs now specialize to the baked terrain atlas, letting the
compiler remove the procedural height fallback. Normal stencils retain a
runtime loop bound: a constant, unrolled stencil speculatively executed on
object hits and made the camera about 70% slower in the rejected variant.
Preview compilation finishes and gets a frame before heavy compilation starts.

At 1280 × 720, 64 exact samples per view, no clouds and surface cache off,
maximum block differences from `983b45d` are 0.0114 combined SE in Valley
and 0.0176 in Ground. Pixel variance ratios are 0.99998 and 0.99992;
GPU camera time changes from 68.02 to 63.67 ms and 72.21 to 67.45 ms.
`npm run check` passes (54 unit tests), as do all 57 browser tests.

The tracked `scripts/profile-startup.mjs` uses an empty private NVIDIA cache
without modifying shader text. It waits for GPU-completed previews carrying
the applied state epoch; counting queued draws had hidden the remaining stall.
The first completed preview takes 1.73 s and the first sample 9.06 s.
Typical state-to-completed-preview latency is short (P95 49.2 ms), but the
maximum is still **2.20 s**; the main UI has a 2.15 s gap. The tracer takes
6.94 s to compile. **This task remains open.**

Separate compile-time camera/cache/surface passes were rejected: the cold
trial took 41.1 s to its first sample and paused for 9.47 s, without a useful
camera-runtime gain. A CPU loading preview and a desynchronized context hint
also failed to preserve real compositor responsiveness and are not retained.

Evidence: `/tmp/normal-loops03-accuracy.json`,
`/tmp/baked-terrain03-browser.log`, `/tmp/startup-fences03.json`, and
`/tmp/startup-passes03.json`. `.local/normal-loops03-accuracy.mjs` reproduces
the exact comparison using saved baseline shaders in `/tmp/before-normal-loops03`.
