# perf-01 — Trees and houses are 72% of path-tracing time

**Kind:** speed and compile time · **Size:** large · **Do before:** perf-03

## Evidence

GPU time of the camera pass per sample, 940 × 800, clear daylight:

| Scene | With trees and houses | `uLandUse = false` |
| --- | --- | --- |
| Valley | 83.7 ms | 23.2 ms |
| Ground | 82.7 ms | 23.0 ms |

Samples per second go from 9.5 to 27.6. For comparison, removing the
atmosphere saves 6 ms.

Cold compile of the tracer: 18.3 s; with `objectDistance` stubbed, 6.5 s. The
object code is 64% of the compile time, because it is inlined at many sites.

The cost is in the march, not in shading the hit: leaving objects out of
`landNormal` (four more distance evaluations per hit) changed nothing
(85.4 ms), though that one inlined copy costs 3.5 s of compile time.

## Where

- `landscape.glsl:139-235`: `treeDistance` (3 × 3 cells, each a hash, a
  land-cover fetch and an anchor-height fetch), `houseDistance`
  (`buildingDensity` is three noise lookups and a road distance),
  `objectDistance`.
- `geometry.glsl:40-97`: `traceInterior` sphere-traces the union of terrain
  and objects, up to 320 steps, then bisects 12 times through
  `surfaceDistance`, a second inlined copy of `objectDistance`.
- `transport.glsl:559-560`, `surface.glsl:79-96`: `landKind` and `landNormal`
  evaluate the distance field five more times at each hit.
- A camera path with the surface cache traces five rays with objects: the
  primary ray, the forced single-scattering shadow ray, the shadow ray and
  bounce at the first surface, and the shadow ray at the second.

## Proposed fix

Intersect objects analytically instead of marching a distance field.

1. Walk the ray through the tree cells (8 m) and house lots (30 m) it crosses
   inside the canopy layer, with a 2D DDA in ground coordinates. Keep the
   occupancy mips to skip empty land and to bound the walk.
2. Per cell, intersect the one candidate: a crown is an axis-aligned
   ellipsoid (a quadratic); a house is a box with two roof planes (slabs).
   The result is an exact distance, an analytic normal and the kind and id.
3. March terrain alone as now, and take the nearer of the two hits. The
   bisection and the normal stencil then only ever see terrain.
4. `landKind` and `landNormal` at the hit no longer need objects; pass the
   kind, id and normal out of the trace.

This leaves one copy of the object code per `traceInterior` call site, where
there are now about ten across the tracer.

The cylinder's curvature matters: cells are in arc length at the wall and
`scale = radius / uRadius` shrinks them with height (`landscape.glsl:224`).
Over the 40 m canopy layer of a 4 km habitat that is 1%; treat the ray as
straight in ground coordinates within a cell and check the error, or
intersect in 3D using each object's own local frame.

Smaller, independent parts:

- Rays without objects (`landObjects == false`: surface-atlas paths and
  segments after the second scattering) still take the canopy step bound and
  fetch a land-cover mip per step, because `geometry.glsl:44` and `:85` test
  `uLandUse` and not `landObjects`.
- Shadow rays only need to know whether anything is hit; they can stop at the
  first object without the kind, id or normal.

## How to verify

- `perf` mode of the profiler: the camera pass in the valley and ground
  scenes should approach the `uLandUse = false` figure (23 ms); expect
  35–45 ms.
- `extra` mode: tracer compile time.
- Correctness: render exact paths (`uSurfaceCache = false`, no cloud) before
  and after at 1280 × 720 and compare block means and per-sample variance, as
  `AGENTS.md` prescribes. Crown silhouettes will differ by the curvature
  approximation only.
- `tests/browser/geometry.spec.ts` and `clearing.spec.ts` (the observer's
  clearing removes whole objects by footprint: keep `clearedObject`).

## Risks

- The denoiser's guides (`guides.glsl`) use the same functions; give them the
  same hit record.
- `occupancyClearance` assumes the atlas texel sizes; a DDA that trusts the
  mips must keep its margins (`landscape.glsl:195-205`).
- Keep the single call site per large function (`AGENTS.md`).

## Implementation status (2026-11-10)

**In progress, not complete.** Terrain now marches separately. A cylindrical
DDA walks occupied tree cells and house lots, intersects crowns and seven
house planes in local 3D frames, and returns normal/kind/id. Forced-air
continuations preserve the record; guides consume the same result. Shadow
queries stop at any obstruction. Occupancy mips and the camera-only clearing
skip empty intervals; candidate bounds avoid unnecessary procedural work.

The geometry regressions exposed two DDA errors during development: global
trig length error displaced crowns on SwiftShader, and angular planes behind
outward rays were treated as zero-distance crossings. Normalized object frames
and crossings computed relative to the current angle fix these. Tests cover
primitive distances/normals/materials, unreachable angular planes, missed and
false geometry, small-cylinder crowns and clearing/cache behavior.
`npm run check` passes (54 unit tests). All 45 distinct browser tests pass:
44 passed in the full run, and its outdated fixed-band assertion was replaced
by the cloud-activation contract and passed in the three-test robustness rerun.
Adaptive partitions already have separate scheduler tests.

Cold GPU compile is 10.5 s for the tracer (previously 18.3 s), 2.66 s for
guides (6.4 s), and 14.24 s for all programs serially (26.5 s). Parallel
submission finishes in 10.50 s; removing objects compiles in 6.40 s and
removing diagnostics in 8.90 s. Runtime has **not** reached the expected
35–45 ms: the final profiler measures 77.7–80.2 ms camera time in Valley,
84.5 ms in actual Ground view, and 23.5 ms without objects. Exact Valley
paths cost 40.5 ms. Humid camera/cache costs are 47/216 ms in Valley and
56/214 ms in Ground. The profiler now applies the requested view to settings
as well as navigation (so Ground uses its clearing), and waits for an actual
preview transition before timing the first sample.

At 1280 × 720, no cloud mass and `uSurfaceCache=false`, the original 320-step
reference differs systematically: 128-sample image means change by −0.17%
in Valley and −1.39% at the Ground camera position with clearing disabled.
The old marcher was shading budget-exhausted points as terrain/houses. In
one 160 × 180 Ground horizon block, it reports 487 house pixels; increasing
only its march budget gives five, matching the new tracer's five. Its tree
coverage moves from 5,472 to 9,004 pixels, versus 8,992 analytically.

A more resolved reference uses 4,096 march steps, a 5 mm object stopping
threshold, a 2.5 mm minimum step and a 5 cm object-normal stencil. At 64
exact samples per variant (real Ground clearing enabled), Valley's largest
block difference is 2.59 combined standard errors; mean Y is
0.01936989 versus 0.01936514, and mean per-sample block variance is
1.6670e−8 versus 1.6476e−8. Ground's mean is 0.01555176 versus 0.01555198
and variance 1.1859e−8 versus 1.1778e−8, but at that intermediate checkpoint five blocks differed by
4.7–10 standard errors (up to 1.24%). The follow-up below resolves those
local differences; runtime still needs improvement before closing this task. With objects disabled, both image
means match bit-for-bit in the 32-sample control.

Artifacts: `/tmp/objects01-{full-browser,robustness,compare,noobj,resolved,final-perf,final-compile,final-extra}.json`.
`.local/objects-resolved01.mjs` reproduces the resolved comparison using the
saved pre-change shaders in `/tmp/before-objects01`; `.local/objects-gbuffer01.mjs`
and `.local/objects-reference01.mjs` reproduce the horizon diagnosis.

## Grazing traversal follow-up (2026-11-10)

Correctness differences are resolved against a finer **32,768-step** old
reference. At 1280 × 720, 64 exact samples per variant, no cloud mass and
surface caching disabled:

| View | Reference mean Y | Current mean Y | Largest block difference | Mean block variance, reference/current |
| --- | --- | --- | --- | --- |
| Valley | 0.01936989197 | 0.01936482212 | 2.58 combined SE | 1.66702e−8 / 1.64581e−8 |
| Ground | 0.01555175531 | 0.01555108237 | 1.26 combined SE | 1.18593e−8 / 1.17634e−8 |

Terrain now permits 4,096 steps. Both walkers skip an axial segment whose
endpoints lie inside their empty cylindrical core. Object-cell indexing uses
a small forward bias within the candidate stencil's empty border margins.
Terrain skips window intervals analytically, stopping at the core before a
possible angle reversal across the axis. Browser regressions cover captured
Ground grazing rays, 79 km axial core/window rays, the radial axis reversal,
and quantized grid boundaries across supported radii.

At 32 exact samples, instrumented Ground terrain exhaustion fell from
0.03830 per pixel/path to 0.00000309, and Valley from 0.002442 to 0.00000085
(the final axis clipping was added afterward). Object exhaustion was zero.
These are numerical improvements, **not completion of the performance task**.
The longer terrain budget raises the measured camera cost: alternating warm
940 × 800 probes report approximately 109–148 ms, still above the 35–45 ms
runtime gate. First-draw times in the image-comparison script include shader
startup and must not be used as steady GPU timings.

Rejected experiments:

- Exact R8 house-presence bake: every bit matched the independent procedural
  predicate, including 11.2 million maximum-size lots and same-size rebakes.
  Camera time did not improve (about 75/84 ms in Valley/Ground before the
  longer terrain budget), so the extra texture and bake were removed.
- Per-ray local bilinear gradient bounds reduced terrain steps but did not
  improve measured runtime. The nine-texel runtime implementation was removed.
- Searching objects before terrain cost 308–408 ms per sample, versus
  129–146 ms with terrain first, and was removed.

The tracked cold-compile profiler now changes an integer hash multiplier;
its old small float perturbation had too few distinct float32 values and
could accidentally reuse a cached driver program.

`npm run check` passes (54 unit tests). All 57 browser tests passed; after
adding the radial-axis case, the 11 terrain/geometry checks passed again.
Artifacts: `/tmp/objects01-resolved-window-current.json`,
`/tmp/exhaustions01-window.json`, `/tmp/window01-perf.json`,
`/tmp/terrain-window01-full-browser.log`, and
`/tmp/terrain-window01-axis-browser.log`. The exact image comparison is
reproduced by `.local/objects-resolved-long01.mjs`.

**This task remains open for runtime optimization.** A possible next experiment
is an exact maximum reduction of the baked terrain and anchor heights, to
replace the loose global height bound when skipping the empty core.

## First-surface continuation (2026-11-10)

Cached camera paths had forced every first-surface continuation to reach a
second surface. A 25% roulette survival floor now retains the expected energy
while avoiding most weak continuations. Full removal of the floor was faster,
but the 25% floor gives better variance per render time in both tested views.

The controlled comparison holds the **same 256-sample atlas** fixed for all
three variants, with no clouds, at 1280 × 720 and 128 samples per variant.
The normal GPU queue supplies adaptive bands and timing; a separate 64-sample
phase measures performance without image readbacks. This avoids an earlier
probe error where external timing disabled band feedback and kept tiny bands.

| View | Forced continuation | 25% floor | Pixel variance ratio | Variance × GPU time ratio | Largest block difference |
| --- | --- | --- | --- | --- | --- |
| Valley | 165.42 ms | 79.73 ms | 1.401 | 0.675 | 2.51 combined SE |
| Ground | 188.77 ms | 89.84 ms | 1.400 | 0.666 | 2.18 combined SE |

Mean Y is 0.0193735693 / 0.0193745033 in Valley and
0.0155593723 / 0.0155592081 in Ground. Per-sample block variance ratios are
1.427 and 1.374; their variance × time ratios are 0.688 and 0.654.
Thus individual samples are noisier, but equal render time gives about a
third less variance. Ordinary roulette with no floor gives pixel variance ×
time ratios 0.696 / 0.763, worse than the retained floor.

`npm run check` and all 57 browser tests pass. Reproduce with
`scripts/compare-continuation.mjs`; data is `/tmp/roulette-variance01.json`.
The original 35–45 ms absolute target remains unmet; this measured improvement
is retained while further geometry optimization continues.


Baked-terrain specialization with runtime normal stencils further reduces
exact camera time by 6.4–6.7% in the controlled 1280 × 720 comparison, with
block differences below 0.018 combined SE and unchanged variance. The 940 × 800
cached probe measures approximately 65/69 ms in Valley/Ground. All 57 browser
tests pass. The 35–45 ms target remains unmet; see the baked-terrain follow-up
in [perf-03](perf-03-shader-compile.md#baked-terrain-specialization-2026-11-10).


## Conservative object-height bounds (2026-11-10)

A maximum-height pyramid now bounds all crowns and possible roofs whose
footprints overlap each ground cell. Maximum filtering bounds interpolated
land-cover occupancy, tree height and half-precision anchors; reductions use
maxima, never averages. The bake includes candidates from both sides of the
angular seam. A sparse seam regression first failed by 40 m and passes after
adding those wrapped candidates. The table is invalidated before geometry
changes and ordinary DDA remains available until its replacement is queued.

The pyramid shares the anchor grid, with power-of-two padding and R16F levels.
Default storage is about 11 MiB; the temporary RGBA16F upper-filter target is
about 25 MiB. Preview programs retain priority over transport compilation.
The bound only certifies empty intervals; shape intersections remain analytic.

Before hardware benchmarking was deferred at the user's request, a stable
alternating prototype measured 63.05–63.16 / 51.28–51.67 ms in Valley and
68.27–69.32 / 52.34–52.68 ms in Ground (baseline / height bounds, 940 × 800).
These are **prototype measurements**, not final validation of the production
integration. A six-case SwiftShader comparison found no missing/extra objects
or changed identities; maximum hit-distance difference was below 4 mm.

The two new CPU-rendered browser regressions check real crown/roof hits
against every mip level, sparse seam-crossing crowns, nearest intersections,
and invalidation before same-size terrain rebakes. `npm run check` passes
(55 unit tests), as do all 59 browser tests on SwiftShader. The 35–45 ms target and native 1280 × 720 block-mean/variance checks
remain open. When a clean GPU window is available, run:

```
node scripts/compare-object-bounds.mjs e72dd90
node scripts/profile-gpu.mjs perf
node scripts/profile-startup.mjs
```

The comparison disables both lighting caches, reports cloud mass, and measures
GPU timing separately from image readbacks. It reads baseline shader sources
from Git, so keep the referenced history available.

Rejected experiments: primary-object rasterization matched almost every hit,
but its extra pass did not save enough tracing time; adding a traversal branch
also made the transport shader much slower. Seeding the existing pending-hit
record removed that compiler regression, but total cost still did not improve.
Short object-first shadow prefixes (15–60 m) cost 68–76 ms rather than 62–69 ms
and were removed. Early procedural rejection before object frames also did not
improve runtime.

Evidence: `/tmp/object-bounds01-upper-perf.json`,
`/tmp/object-bounds01-swift-geometry.json`,
`/tmp/object-bounds01-browser-seam{,-fixed}.log`,
`/tmp/primary-raster01-{geometry,pending-perf}.json`, and
`/tmp/shadow-prefix01-perf.json`.
