# Performance and correctness tasks

## Open cards from the 2026-12-12 review

Reviewed `9bac018`. Start with the three cases where the renderer loses
valid sunlight, sees through a ridge or combines two experiments. The
browser probes used bundled Chromium 156 with SwiftShader. Timing figures
in the worker cards measure CPU work and message delivery. The GPU clock
reset in fix-26 uses the existing simulated driver.

| Priority | Card | Evidence |
| --- | --- | --- |
| High | [fix-14 · Keep valid mirror routes](fix-14-valid-mirror-routes.md) | At 28° tilt the shader rejected 11,033 of 16,383 clear solar rays at one receiver. |
| High | [fix-15 · Stop at the first terrain hit](fix-15-skipped-terrain-ridge.md) | A ray crossed a ridge at 17.9 m and reported a window 1,115 m away. |
| High | [fix-16 · Match weather to the new settings](fix-16-weather-settings-before-reset.md) | Eleven images used 514 kt of old condensate after a change that should leave the air dry. |
| Medium | [fix-17 · Include the projected solar disk](fix-17-pane-culling-near-axis.md) | A CPU mask skipped a pane reflection with selection weight 1.461 near the axis. |
| Medium | [fix-18 · Preserve stationary boundary cells](fix-18-stationary-weather-boundaries.md) | Vapor changed in 1,011 cells with zero wind, evaporation and condensate. |
| Medium | [fix-19 · Resolve the surface source model](fix-19-weather-surface-sources.md) | At 70% window coverage, 57.7% of the heating weight fell beneath openings. |
| Medium | [fix-20 · Strafe relative to the camera](fix-20-camera-relative-strafing.md) | D moved 48 m left in Axis view and 48 m backward after a 90° turn. |
| Medium | [fix-21 · Wait for a drawable image before export](fix-21-save-before-first-frame.md) | Save image produced an empty PNG while the first preview was still compiling. |
| Medium | [fix-22 · Keep touch drags on the camera](fix-22-touch-camera-drag.md) | The browser canceled a vertical drag after one move and scrolled the page 127 px. |
| Medium | [fix-24 · Constrain glass audit inputs](fix-24-glass-audit-experiment-input.md) | An exported Air column experiment leaves the audit waiting for an atlas it never fills. |
| Medium | [fix-26 · Reject incomplete GPU comparisons](fix-26-discarded-comparison-timings.md) | Dropping two timings made a simulated 12 ms sample appear to take 11.625 ms. |
| Medium | [perf-13 · Coalesce weather configuration changes](perf-13-superseded-weather-configurations.md) | A burst of 24 edits transferred 150 MB of obsolete results. |
| Medium | [perf-14 · Defer unused droplet tables](perf-14-defer-unused-cloud-tables.md) | Clear daylight requires both tables. In one run the pool finished aerosols at 49 ms and droplets at 219 ms. |
| Low | [fix-23 · Align the mobile sightline](fix-23-mobile-sightline.md) | At 390 × 844 the marker sat 43 CSS pixels above the measurement center. |
| Low | [fix-25 · Distinguish published image versions](fix-25-image-version-collisions.md) | Two revisions with different renderer code generate the same version tag. |

Coordinate fix-16 with [fix-05](fix-05-weather-restart-between-bands.md)
and perf-13. They cover field validity before a reset, interrupted samples
during a reset, and the cost of obsolete worker requests. Fix-17 concerns
the decision to search for a reflection. [Fix-07](fix-07-missing-pane-reflection-pair.md)
covers solutions missed once the search runs.

## Open cards from the 2026-12-10 review

Reviewed `278fc3f`. Start with the two failures that prevent the renderer
from producing another path-traced image. The optics and weather cards include exact
inputs for reproducing each physical discrepancy.

| Priority | Card | Evidence |
| --- | --- | --- |
| High | [fix-05 · Resume after a weather restart](fix-05-weather-restart-between-bands.md) | Revision 2 arrived with band 1 of 3 unfinished, and the worker kept drawing previews. |
| High | [fix-06 · Restore rendering on browser Back](fix-06-restore-renderer-on-browser-back.md) | Chromium restored the controls with their only render worker terminated. |
| High | [fix-07 · Recover paired pane reflections](fix-07-missing-pane-reflection-pair.md) | Two visible reflection points with a combined selection weight of 0.606 were both missed. |
| High | [fix-08 · Handle low-pressure humidity](fix-08-low-pressure-humidity.md) | A supported 23 hPa setting produced 922 m/s winds after two simulated seconds. |
| Medium | [fix-12 · Limit registry password scope](fix-12-scope-registry-password-to-login.md) | The image workflow gives every build step the raw password used by registry login. |
| Medium | [fix-09 · Reject shadowed weather mirrors](fix-09-shadowed-weather-mirrors.md) | A weather cell receives 0.577 direct illumination where all four GPU routes are blocked. |
| Medium | [fix-10 · Keep the Ground camera inside the habitat](fix-10-ground-camera-crosses-axis.md) | After climbing and releasing the keys, the eye alternates between opposite sides of the hull. |
| Medium | [fix-11 · Meter a stopped image when adaptation is enabled](fix-11-meter-stopped-image-on-adaptation.md) | A 12.54 cd/m² scene used the 1,000 cd/m² default until explicitly metered. |
| Medium | [perf-11 · Draw static diagnostics once](perf-11-render-static-diagnostics-once.md) | The first and 225th density images matched in every raw component. |
| Medium | [perf-12 · Reuse lighting geometry during weather reset](perf-12-weather-reset-illumination.md) | A CPU probe reduced median solver construction from 130 ms to 93 ms with identical cell heating. |
| Low | [fix-13 · Restore fast denoiser coverage](fix-13-render-test-selection.md) | The documented filter and cloud shortcut selects just one depth-guide test. |

The earlier [object traversal](perf-01-trees-and-houses.md),
[cloud-cache scheduling](perf-02-cloud-cache-schedule.md),
[shader compilation](perf-03-shader-compile.md) and
[GPU scheduling](perf-04-gpu-idle-between-bands.md) investigations are also open.

## Progress (2026-11-10)

Findings from a profiling and code-reading pass on 2026-11-10, at commit
`d4b171c`. Each file is one task with its evidence, the code it concerns, a
proposed fix and how to check it.

- **00 complete:** `scripts/profile-gpu.mjs` tracks all four modes, accepts
  the benchmark environment, and checks private fields. Lint and all four
  modes passed on the RTX 5070. The correctness buckets now use exact
  disc/texel bounds, including slivers missed by the coverage probe.
- **fix-01 complete:** partial endcap texels sample only valid surface points;
  bilinear reads stay within the disc for both surface and direct-sun atlases.
  The browser regression checks every nonempty texel under constant irradiance,
  all 360 rim angles, nine tent offsets, both atlas sizes, and distinct cap
  lighting. All valid texels retain irradiance 1; filtered reads retain 1 with
  no cap mixing. Full transport at 128 atlas samples gives rim group means
  0.025–0.043 (previously 0.00001–0.0032), with entirely outside texels zero.
  Actual wall-adjacent lighting is lower than the wide 0.85–1 R ring (0.063),
  so the constant-irradiance test isolates the erased-mean regression from
  spatial lighting variation. The unsampled-Sun-route probe still changes no
  texels. `npm run check` and the rim browser test pass.
- **fix-02 complete:** snapshots extend liquid-water density into adjacent
  inactive cells. The regression samples uniform fog 10 m inside the wall at
  every degree around the cylinder and checks unchanged mass. Unit tests and
  all 11 cloud/geometry/worker browser tests passed.
- **fix-04 complete:** build base paths (including both favicons), unused image
  build arguments, first-sample exposure, atlas aspect ratios, single-channel
  weather transfers, and documentation corrected. `npm run check` passes
  (49 tests); a `/lab/` production build was inspected. Browser regressions
  cover weather uploads, geometry and live history.
- **fix-03 complete:** the worker stops and reports context loss; startup
  requires linear float filtering. Bundled Chromium tests reproduce a lost
  worker context and an absent filtering extension.
- **perf-05 complete:** shader tracking and band sizes follow actual
  condensate. Tests cover first condensation, evaporation, settings updates
  and checkbox toggles; the live-history/restart regression passes. GPU
  profiler: clear 84.48 ms camera / 4 bands, empty-cloud 84.38 ms / 4 bands.
- **perf-06 complete:** zero solar power skips forced air estimates, solar
  connections and Sun-hit MIS. All four transport browser tests pass. At
  1280 × 720, 64 exact samples per variant (no clouds or surface cache),
  disabling the new gates restores the original estimator: 62.95 ms camera
  before, 41.02 ms after. Across 32 blocks, the largest mean difference is
  1.76 combined standard errors; image means are 3.5132e-8 and 3.5028e-8.
  With the surface atlas enabled, the standard profiler measures 60.60 ms
  at night against 84.48 ms in daylight.

- **perf-07 complete:** achieved speed is measured from actual simulated and
  active real time and shown beside the speed slider below 90% of the request;
  pauses and superseded runs are excluded. The 32-substep cap is gone. Newton
  saturation adjustment reuses a parcel, and symmetric Gauss–Seidel CG reduces
  pressure iterations. Typed-index traversal was slower and rejected. A
  sqrt(1e-7) relative projection tolerance passes the existing divergence and
  energy tests. Measured steps improved from 22.8/31.9 ms (dry/humid) to
  16.2/17.5 ms with phase instrumentation; condensation fell from 11.2 to
  2.8 ms in humid air and pressure products from 26–30 to about 7.5 per step.
  The production rotation limit remains 0.3/Ω: 30-minute timestep trials
  rejected 0.5/Ω and 1/Ω because small-habitat cloud mass shifted 37–73%.
  At the original limit, optimized versus original final cloud mass differs
  by at most 0.062%, sampled peak wind by 0.11%, and divergence stays below
  1.6e-7 s⁻¹ across four habitats. `npm run check` passes (51 tests); browser
  checks verify a full 180-second job and the achieved-speed readout.

- **perf-08 complete:** the weather worker prepares majorants and diffusion
  arrays from four optical node rows per population, transferring the arrays
  and `deep` with each snapshot. Particle rows are resent only for changed
  radii; separate weather/optics generations reject stale replies. Settings
  and matching fields are applied together, including paused updates. The
  render worker reuses its majorant texture and only attaches prepared data.
  Worker-versus-serial coefficient differences are exactly zero, and 24
  repeated installations (including diffusion attachment) take at most
  0.10 ms in the browser check. Empty fields and vacuum skip coefficients.
  All 52 unit tests and 10 distinct worker/robustness browser tests pass;
  the hardware profiler remains at 2.55–2.56 samples/s for humid scenes.
  Coefficient work is moved, not removed: the CPU benchmark reports
  10.5–13.9 ms for its refresh.

- **perf-09 complete:** the 50 m clearing applies to camera paths and their
  shadows; cache/atlas paths retain the full landscape. Ground movement resets
  accumulation only. Preview frames advance a cloud-cache band as well as a
  surface band, using the coefficients already prepared off-thread. All four
  clearing browser tests pass; 24 moving frames advance both caches through
  three iterations without a reset. On the RTX 5070, 48 real humid-walking
  frames advance six iterations with a median 16.6 ms frame gap (57.7 fps
  including an initial 42.9 ms gap; compile/band latency work remains in
  perf-03/perf-04). A 23.9 kt uniform fog experiment at 1280 × 720 compares
  caches built 1 km apart: after eight cache iterations, every fluence/flux
  value is bit-identical. At 16 camera samples with the surface cache off,
  all 32 block means match exactly, including the clearing foreground;
  whole-image mean Y is 0.01066878 and foreground mean is 0.00202900.
  Re-enabling the old cache clearing changes seven field values (max
  1.54e-9), confirming that the fixture exercises affected objects. The
  cached-light geometric approximation is documented in the README.

- **perf-04 in progress, not complete:** `gpu-work.ts` enforces two progressive
  submissions, adapts camera/cache/atlas partitions from measured durations,
  and bounds slow-device partitions by pixel floors and 256 bands. Small
  atlas draws are timed separately inside their camera submission, whose
  aggregate time controls its size. Free slots fill through message tasks;
  a full queue uses timers. Preview slots alternate when capacity is scarce
  (the slow-GPU regression caught and fixed atlas starvation).
  `npm run check` passes (54 tests); the worker suite passed 10/11 before
  that preview fix, and all five queue/clearing tests passed after it. The
  interrupted-sample and live-history comparisons remain unchanged and pass.
  The hardware UI benchmark reports 60 fps, max gap 16.8 ms, no long tasks,
  and 30.3 ms sent-state-to-preview latency. The later same-code baseline below verifies latency. The utilization gate is also unmet:
  draw-timed busy fractions are 0.966 clear, 0.932 without trees, 0.957 with
  empty clouds and 0.977–0.983 humid. A separate 64-sample whole-submission
  timing probe measures 0.968 clear and 0.975 without trees; it includes GPU
  state work omitted by per-draw queries. Do not close this task by silently
  changing that measurement definition or lowering the 0.97 requirement.
  Diagnostic files are `/tmp/profile-pipeline04-fastfill.json`,
  `/tmp/group-busy04.json` and `/tmp/benchmark-pipeline04-ui.json`;
  `.local/group-busy04.mjs` reproduces whole-submission timing.

- **perf-01 in progress, not complete:** objects use analytic local-frame
  intersections and a cylindrical DDA; terrain alone is marched. Hit records
  propagate through transport, forced-air continuations and guides. All 54
  unit and 45 browser tests pass. Cold tracer compile falls from 18.3 to
  10.5 s, guides from 6.4 to 2.66 s, but runtime remains 78–85 ms rather than
  the expected 35–45 ms. The before/after comparison found legacy phantom
  horizon surfaces caused by the old 320-step union march. With a longer,
  finer reference, every Valley block is within 2.59 combined standard errors;
  A 32,768-step reference and corrected grazing traversal now agree within
  2.58 combined standard errors in every Valley block and 1.26 in Ground;
  mean per-sample block variance changes by −1.27%/−0.81%. All 57 browser
  tests pass, followed by 11 focused checks after adding the axis-crossing
  regression. The longer terrain budget increases cost; runtime remains
  unresolved. Full evidence
  and reproduction files are in [perf-01](perf-01-trees-and-houses.md#implementation-status-2026-11-10).

The first-surface continuation follow-up roughly halves cached camera cost:
at 1280 × 720 it falls from 165/189 ms to 80/90 ms in Valley/Ground. A 25%
roulette survival floor preserves block means within 2.51 combined standard
errors. Per-pixel variance rises 40%, but variance × GPU time falls 32–33%.
The same populated atlas is frozen for all variants; adaptive queue timings
are measured separately from image readback. All 57 browser tests pass.

The perf-04 follow-up retains a real 1 ms yield between full-queue polls
and resets timer nesting with a message task. At 31 controlled interactions,
95th-percentile preview latency improves from 33.4 to 16.9 ms, throughput
from 13.36 to 14.96 samples/s, with 60 fps and 16.8 ms maximum UI gaps.
Hardware utilization is 99.49/95.24/98.18/99.73% in the four scenes; the fast
object-free case still misses 97%, so perf-04 remains open. The tracked
hardware profiler keeps these measurements separate from GL query sums.

Tasks **perf-01, perf-02, perf-03 and perf-04** remain open. The
latest geometry run measures clear GPU busy fractions of 0.76–0.90 and
humid 0.83–0.84, below perf-04's gate; timing/latency comparisons still need
to be resolved there. Initial cloud-cache filling now gets priority, but
reducing paused refreshes still needs a policy that passes image-quality
comparisons.

- **perf-10 complete:** a default-on Display setting stops static refinement
  using image-error/stability checks or an explicit sample limit. Cloud-cache
  images use the limit; live weather keeps rendering. Idle workers retire
  fences on RAF without refinement messages, and state input wakes immediately.
  Display controls redraw without tracing or changing raw history. All 54 unit
  and 54 browser tests pass. The RTX 5070 idle profiler measures zero GPU draw
  time; in the real natural-light app, 2,048 samples stay fixed with zero new
  draws/readbacks/refinement messages, 60.1 UI fps and a 6.9 ms camera wake.
  [perf-10](perf-10-idle-when-converged.md#implementation-and-verification-2026-11-10)
  records the decisions and complete verification.

- **perf-02 in progress, not complete:** initial cache filling gets seven
  times the old path budget, while later refreshes retain the original rate.
  The profiler adds after-fill measurements, a focused `cache` mode, and
  `--legacy-cache` for before/after comparisons. An eightfold paused reduction
  improved throughput from 3.44 to 9.66 samples/s but shifted 128-sample humid
  image means by 16.9% and extreme-fog means by 126%. Delaying it until cache
  iteration 512 still shifted fog means by 28.9%, despite identical fields at
  that iteration. The reduction was rejected. Fixed iteration counts do not
  establish convergence, and per-pixel variance misses correlated cache noise.
  [perf-02](perf-02-cloud-cache-schedule.md#implementation-status-2026-11-10)
  records the experiments and remaining gate.

- **perf-03 in progress, not complete:** the renderer is created before Mie
  tables arrive, compiles programs asynchronously where supported, and keeps
  the preview active while physical dependencies are pending. Diagnostics
  have a separate program. Full browser coverage (47 checks), shader failure
  tests and the exact estimator comparison pass. The tracer compiles in
  8.89 s; on the real cold app the preview appears after 1.56 s and a traced
  image after 10.62 s. Typical drag latency is 17–18 ms, but a 3.18 s GPU-side
  pause remains, even with a compiler-only second context. Route-search
  deduplication was rejected because its 0.46 s compile saving cost 10% of
  tracing performance. [perf-03](perf-03-shader-compile.md#implementation-status-2026-11-10)
  records the unresolved gate and complete experiment details.

## How the numbers were measured

- GPU: RTX 5070 through ANGLE/OpenGL in headless Chromium, 940 × 800 traced
  pixels, *Balanced* quality, weather paused, one renderer at a time.
- CPU: Ryzen 9 5950X, Node 26.
- GPU time per pass comes from `EXT_disjoint_timer_query_webgl2` around every
  draw, tagged by pass (camera, cloud cache, surface atlas, guides, denoiser,
  display). "GPU busy" is the sum of those times over wall time.
- Cold shader compile times force a new program by changing one constant in
  the source, then block on `LINK_STATUS`.
- The GPU profiler is tracked as `scripts/profile-gpu.mjs` (`compile`,
  `perf`, `extra`, `correct`; needs `npm run dev`). Additional original
  probes remain in `.local/`: `bottleneck-cpu.mjs <repo path>` and
  `bottleneck-wall-fade.mjs`.

## Tasks, by expected effect

| Task | Kind | Evidence | Expected effect | Size |
| --- | --- | --- | --- | --- |
| [00](00-profiler-script.md) Track the pass profiler | tooling | every other task needs it to verify | — | S |
| [perf-01](perf-01-trees-and-houses.md) Trees and houses | speed, compile | 72% of camera path time; 64% of tracer compile time | about 2× samples/s in clear scenes | L |
| [perf-02](perf-02-cloud-cache-schedule.md) Cloud cache schedule | speed | cache is 71% of GPU time in cloudy scenes, converged or not | about 2.5× samples/s once warm; warm-up 25 s → 15 s | M |
| [perf-03](perf-03-shader-compile.md) Shader compile at startup | startup | 26.5 s cold, blocking; preview could show after 1.6 s | interactive preview after 2 s; 8 s less in total | M |
| [perf-04](perf-04-gpu-idle-between-bands.md) GPU idle between bands | speed | GPU busy 75–89% | +10–30% samples/s | M |
| [perf-05](perf-05-clouds-on-without-cloud.md) Clouds on, no cloud | speed | 4.7 against 9.5 samples/s with zero condensate | 2× in that state | S |
| [perf-06](perf-06-night-sun-sampling.md) Night samples a dark Sun | speed | Night costs the same 84 ms per sample as day | 1.5–2× at night | S |
| [perf-07](perf-07-weather-solver-speed.md) Weather speed | speed, correctness | at most 150–350× real time; slider offers 600× and drops the rest silently | honest speed; 2–3× faster steps | M |
| [perf-08](perf-08-cache-coefficients-off-render-worker.md) Cache coefficients on the render worker | responsiveness | 11–15 ms of CPU per weather snapshot | render worker stays free | S |
| [perf-09](perf-09-ground-walk-resets-caches.md) Walking resets the cloud cache | speed | each step in *Ground* view restarts a 25 s warm-up | usable cloudy walks | M |
| [perf-10](perf-10-idle-when-converged.md) Never idles | power | GPU stays about 90% busy on a still image indefinitely | idle GPU once converged | S |
| [fix-01](fix-01-endcap-rim-atlas.md) Endcap rim of the surface atlas | correctness | rim texels 20–300× darker than their neighbours | no dark ring at the endcap junction | S |
| [fix-02](fix-02-weather-field-fades-at-wall.md) Weather field fades at the wall | correctness | uniform fog reads 58% at 10 m above ground; two land strips of three | even ground fog | S |
| [fix-03](fix-03-context-loss-and-float-filtering.md) Context loss and float filtering | robustness | no handler, no capability check | an error message instead of a frozen or black canvas | S |
| [fix-04](fix-04-small-fixes.md) Small fixes | correctness, docs | six items, each verified in the code | — | S |

perf-01 and perf-03 overlap: the tree and house code is most of the tracer's
compile time, so do perf-01 first and re-measure before the deduplication part
of perf-03.

## Checked and not a bottleneck

- **Denoiser, display, exposure meter**: 1.0 + 0.07 + under 0.5 ms per sample
  against 84 ms of tracing.
- **View**: valley, ground, overlook and axis cost 76–84 ms per sample.
- **Air** (no clouds): 78 ms without atmosphere against 84 ms with it.
- **Guides pass**: 37 ms once after each camera move; the first sample
  appears about 125 ms after the 200 ms preview hold ends.
- **Atlas bakes** (terrain, anchors, land cover, sunlight): 3.4 ms of GPU
  time at 4096 × 3904 by timer query. This GPU is fast; not measured on an
  integrated one.
- **Mie tables**: 0.6 s (10 µm droplets) to 1.1 s (20 µm) on one thread,
  spread over up to four workers.
- **Bundle and CI**: 129 kB main and 668 kB render-worker bundles; CI took
  5–6 minutes per run in October and 12–15 on the two latest runs (not
  investigated).

## Suspected, not confirmed

- **Sunlight by routes that next-event estimation does not cover, in atlas
  and cache paths.** `transport.glsl:474` keeps such Sun hits when
  `s.order==0`. For camera paths that is the visible image of the Sun; for
  surface-atlas and cloud-cache paths the start point is a lit point, where
  the same light is deliberately left out for camera paths (two pane
  reflections, two mirrors, a pass through the habitat and back off a
  mirror). Omitting it there (`s.order==0 && !excludeDirect`) changed no
  texel in a million atlas paths (64 samples, Sun at azimuth 59°, elevation
  −37°), so if the inconsistency matters it is rarer than that test can see.
- **Pane-route search cost.** With the Sun at 59°/−37° a camera sample costs
  135 ms against 84 ms. The lighting differs too, so the search itself was not
  isolated; stub `paneRoutes` at run time (the profiler's `stub` helper) to
  split it.
- **Surface cache cost.** Camera samples cost 83.7 ms with the atlas and
  46.7 ms without (exact paths), 1.8× rather than the README's 1.5×. Most of
  it is the two extra traces through trees and houses, which perf-01 shrinks.


Baked-terrain specialization retains runtime normal stencils to avoid
speculative normal work. Exact images agree within 0.018 combined block SE,
with 6–7% lower camera GPU time. All 57 browser tests pass. The tracked cold
startup probe waits for completed GPU previews with unchanged production
shaders and an empty private NVIDIA cache: first preview 1.73 s, first sample
9.06 s, maximum drag latency 2.20 s. Separate transport-pass programs worsened
the cold pause to 9.47 s and were rejected. Perf-01 and perf-03 remain open.


The object-height pyramid is now implemented, with maximum-filtered shape
bounds, cylindrical footprint overlap and wrapped seam candidates. A sparse
seam regression exposed a 40 m underbound, which is fixed. All 55 unit and
59 SwiftShader browser tests pass. A prior native prototype measured camera
costs around 51–53 ms, versus 63–69 ms; final production timing, exact image
comparison and startup latency are **pending**, with hardware benchmarks
deferred at the user's request. The tracked comparison script accepts a Git
baseline and the compile profiler includes the three new programs.

Further perf-02 trials remain rejected: matching static relaxation while
refreshing eightfold less often increased variance 29.62×; shortening cache
paths shifted humid mean brightness by 17.9%. Tasks perf-01 through perf-04
remain open. No completion claim follows from these partial improvements.
