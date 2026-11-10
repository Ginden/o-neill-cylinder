# perf-02 — The cloud cache takes 71% of GPU time, converged or not

**Kind:** speed · **Size:** medium

## Evidence

*Humid afternoon*, paused, 940 × 800, valley view (ground view is the same):
2.55 samples per second. GPU time per camera sample:

| Pass | ms | Share |
| --- | --- | --- |
| Cloud cache | 233.0 | 71% |
| Camera | 75.5 | 23% |
| Surface atlas | 18.4 | 6% |
| Diffusion sweeps | 1.5 | — |
| Denoiser, display | 1.0 | — |

The cache ran 3 iterations per camera sample (78 ms each). It keeps that rate
forever: a paused, converged scene still spends 71% of its GPU time
refreshing a field that no longer changes.

## Why

`renderer.ts:479` advances one cache band with every camera band, and a cache
iteration is always 8 bands (`CACHE_BANDS`, line 39). With clouds on, a camera
sample is `ceil(pixels / 32768)` bands (line 410). So the ratio of cache work
to camera work is fixed at about 24,600 cache paths per 32,768 camera paths,
whatever the cache's state, and cache paths are far longer (64 droplet
scatterings against 2).

Iterations per camera sample therefore depend on the image size: 0.75 at
*Fast*, 3 here, 16 at 4 megapixels.

The share is wrong in both directions:

- **While warming** (192 iterations, `CACHE_WARMUP`), camera samples are a
  bounded running average of a field that is still wrong, yet they get 29% of
  the GPU. Warm-up takes 64 camera samples, 25 s; the cache alone would need
  192 × 78 ms = 15 s.
- **Once warm and static**, the cache needs only enough iterations to keep
  its noise from correlating camera samples.

## Proposed fix

Schedule cache bands from a budget, as the surface atlas already does
(`surfaceBudget`, `renderer.ts:492-493`), with the share chosen by state:

| State | Cache share of traced paths |
| --- | --- |
| Warming (`cacheIteration < CACHE_WARMUP`) | most of it, e.g. 7 cache bands per camera band |
| Live weather | as now |
| Paused and warm | a fraction, e.g. one cache band per 8 camera bands |

At one band per 8, a camera sample costs about 75 + 18 + 29 = 122 ms of GPU
time against 329 ms: roughly 2.5× the sample rate.

For the static case also consider stopping the exponential blend: with
`uCacheBlend = 1/32` the cache never converges below a fixed noise floor. An
exact running mean over iterations (as the atlas uses when not `bounded`)
would let the iteration rate fall to zero.

## How to verify

- `perf` mode of the profiler, *humid afternoon (paused)*: pass shares and
  samples per second, after warm-up (the current run measures while warming;
  add a case that first runs to `cacheIteration >= 192`).
- Time from a weather reset to `cacheIteration == 192`.
- Accuracy: the comparisons in the README's *Accuracy* section (extreme fog
  and *Humid afternoon* against exact paths). A slower-refreshing cache must
  not shift block means; compare per-sample variance too, because a cache
  that changes less often correlates successive camera samples.
- `tests/browser/clouds.spec.ts`.

## Risks

- The diffusion sweeps run at the end of each cache iteration
  (`renderer.ts:376-382`); keep them tied to iterations, not to camera bands.
- Bands must stay short: several cache bands in one submission lengthen it.
  Check navigation cadence with `scripts/benchmark.mjs`, or do perf-04 first.

## Related

- Sparse fields: cells that no droplet lookup can read could be skipped. In
  *Humid afternoon* 97.5% of cells are readable (191,693 of 196,608), so this
  is worth nothing there; measure a sparse field before trying it.
- perf-08 (coefficients computed on the render worker), perf-09 (walking
  resets the cache).

## Implementation status (2026-11-10)

**In progress, not complete.** The initial 192 iterations receive 5.25 cache
paths per camera path instead of 0.75. Each submission still contains only
one adaptive cache band, and diffusion stays tied to completed iterations.
After that initial fill, live and paused scenes both retain the original
0.75 ratio. Reducing the paused ratio to 0.09375 was tested and rejected.
An iteration count alone did not establish a sufficiently settled field.

The profiler now supports a focused `cache` mode and an after-fill case in
`perf`, reporting warm-up duration, camera samples used during warm-up,
cache iterations, pass shares and sample rate. `--legacy-cache` restores the
original constant path budget for a controlled comparison. For example,
with the documented real-GPU environment and Vite running:

```
node scripts/profile-gpu.mjs cache --legacy-cache
node scripts/profile-gpu.mjs cache
```

Experiments on the RTX 5070, frozen weather snapshots after 200 solver steps:

- At 940 × 800, the rejected eightfold paused reduction raised sample rate
  from 3.44 to 9.66/s and lowered cache GPU time from 220.84 to 28.91 ms per
  camera sample. These are experimental results, **not the retained behavior**.
  Initial fill took 19.51 versus 19.16 s in this profiler pair; a separate
  1280 × 720 humid run measured 19.47 versus 16.20 s. Faster filling is
  workload dependent; the paused throughput gain failed quality validation.
  A later retained-code pair measured 19.09 versus 23.04 s, so the priority
  change does **not yet establish a repeatable wall-time improvement**.
  The profiler now also conditions both schedules for 32 further camera
  samples before measuring steady throughput, recording that time separately
  from initial fill; the earlier nine-versus-67 camera samples also left
  different camera timing feedback and atlas preparation work.
- At 1280 × 720, with the surface atlas disabled, both cache attachments
  after exactly 192 iterations were bit-identical between schedules, in both
  humid air (668 kt of condensate) and extreme fog (1.81 Mt). The solver and
  the sequence of cache estimates are unchanged by scheduling.
- Nevertheless, over the following 128 camera samples, reducing refreshes
  after 192 iterations shifted humid image mean Y from 0.0284802 to
  0.0332856 (+16.9%) and mean per-pixel variance by 2.99×. Fog mean shifted
  from 0.0112112 to 0.0253135 (+126%); per-pixel variance changed only 2.3%.
  Cache reuse therefore correlates errors across pixels and samples; pixel
  variance alone fails to expose the problem.
- Delaying the reduction until iteration 512 did not resolve it. The fields
  again matched bit-for-bit at 512, but fog means over the next 128 camera
  samples were 0.00354305 versus 0.00456790 (+28.9%), with per-pixel variance
  only 3.3% higher. Sixteen-sample batch means expose drift, but do not span
  enough correlation time to certify independent standard errors.
- The original fog schedule itself changed from mean Y 0.02576 in its first
  16 post-fill samples to 0.00312 in its last 16 of 128. The existing
  `CACHE_WARMUP=192` controls damping and bounded image history; it is not
  evidence of physical convergence. A slower refresh cannot be enabled
  solely because that counter was reached.
- The retained warm-up-only change was checked separately at 1280 × 720 in
  1.81 Mt fog. Starting both camera runs with the same completed 192-iteration
  field, zero path credit and identical partitions, all 32 block means,
  block variances and per-pixel variances over 32 samples match exactly.
  Both runs advance 112 more cache iterations; field differences are zero.
  `/tmp/cache02-retained-fog.json` records that control.

The retained regression exercises actual GPU draws and fences with a cheap
transport workload, covering two image sizes and cache partitions. It checks
warm-up priority without a fixed band count, and preserves the full paused
refresh rate. Accuracy probes, raw block/batch means and variances are in
`/tmp/cache02-accuracy-{humid,fog,fog512}.json`, performance experiments in
`/tmp/cache02-perf-{before,after}.json`; `.local/cache02-accuracy.mjs` and
`.local/cache02-retained.mjs` contain the controlled render comparisons.
`npm run check` passes (54 unit tests), as do all eight bundled-Chromium
scheduler, cloud and walking-cache regressions. The final conditioned timing
pair is `/tmp/cache02-settled-{legacy,current}.json`.

An uncapped reference probe serializes every path state and RNG into float
textures and advances paths in 64-event draws. Its one-event versus
64-event cached-path check passes, but the dense-fog uncapped run was stopped
before its first reference batch finished. **No new uncapped accuracy result
is claimed.** `.local/cache02-reference.mjs` preserves this experiment.

Still required: repeatable warm-up speed measurements, a refresh policy that
handles actual convergence and cache noise rather than a fixed warm-up counter,
plus temporal-error and exact-path validation of that policy. Keep this task open.


## Additional static-cache trials (2026-11-10)

Neither of these experiments is retained. Both start with bit-identical
fields after 192 iterations, then compare 128 camera samples at 1280 × 720,
with the surface atlas disabled and frozen humid weather (668,286,823 kg of
condensate). Sixteen-sample batch means account for temporal correlation.

- Reducing refreshes eightfold while increasing the update blend from 1/32
  to 1/4 shifts mean Y from 0.02846395 to 0.02916587 (+2.47%) and raises
  per-pixel variance **29.62×**. The largest block difference is 4.91 combined
  batch standard errors. Matching the nominal relaxation per camera path
  does not preserve measured image quality.
- Keeping the refresh budget but shortening warm cache paths from 64 to 16
  droplet scatterings shifts mean Y to 0.03356348 (+17.9%). Variance falls
  to 0.308×, but the largest block difference is 7.69 combined batch SE.
  It fails the mean comparison.

A running-mean trial also failed (−4.14% mean Y; 9.38 maximum block SE), but
changed the initial fill as well and is not a controlled identical-field
comparison. No wall-time gain is claimed from these image-readback probes.

Artifacts: `/tmp/cache02-{matched-relaxation,shorter-paths}-humid.json` and
`/tmp/cache02-static-mean-humid.json`; corresponding reproduction scripts
remain in `.local/`. This task is still open.
