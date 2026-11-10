# perf-04 — The GPU idles 11–25% of the time between bands

**Kind:** speed · **Size:** medium

## Evidence

GPU busy fraction (timed GPU work over wall time) while refining:

| Scene | Bands per sample | GPU ms per band | GPU busy | Idle |
| --- | --- | --- | --- | --- |
| Clear valley | 4 | 23 | 0.887 | 11% |
| Clear, no trees | 4 | 7 | 0.75 | 25% |
| Clouds on, none present | 23 | 7 | 0.752 | 25% |
| Humid afternoon | 23 | 14 | 0.84–0.86 | 15% |

In the clear valley, 297 calls of `render()` produced 48 bands; the other 249
found the fence unsignalled and returned. Yielding through a `MessageChannel`
instead of `setTimeout(0)` raised the busy fraction to 0.959 (about 7% more
samples per second for the same GPU work: 91.9 ms per sample against 98.4),
at the price of 90,000 polls per second on one core.

## Why

- `render()` submits one band, creates a fence and returns; the next band is
  submitted only after a later poll finds the fence signalled
  (`renderer.ts:444-449`). Between the GPU finishing and that poll, it has
  nothing queued.
- The worker polls with `setTimeout(0)` (`worker.ts:110`). Nested timers are
  clamped to about 4 ms, so the GPU waits 2–3 ms per band on average.
- Band size is a fixed pixel count: 196,608 without clouds, 32,768 with
  (`renderer.ts:410`). Those suit one GPU. Where a band takes 7 ms, the wait
  is a quarter of the time; on a GPU ten times slower a clear band takes
  230 ms and the fence no longer protects the interface.

## Proposed fix

1. **Keep two bands in flight.** Hold a fence per submitted band; submit the
   next band when at most one is outstanding. The GPU always has work queued
   while the worker sleeps on its timer. Bands of one sample write disjoint
   scissor rows of the same target and read only the previous sample's
   target, so they are independent; the display pass after the last band is
   already ordered behind it in the queue.
2. **Size bands by measured time.** Record submit-to-signal time per band and
   steer the band height toward a target (for example 8–12 ms), replacing the
   two constants. Slow GPUs get short bands, fast ones fewer polls. Cache and
   atlas bands need the same treatment (`CACHE_BANDS`, `SURFACE_BANDS`).

With both, worst-case latency before a preview frame is two bands at the
target time, about what one clear band costs now.

A `MessageChannel` yield alone is not the fix: it spins a core.

## How to verify

- `perf` mode of the profiler: GPU busy at or above 0.97 in all four scenes.
- `node scripts/benchmark.mjs` on a real GPU: `uiFPS` stays 60 and `maxGapMs`
  about 17 in the steady, navigation and particle phases.
- Time from pointer-down to the first preview frame does not grow: measure
  from a `state` message with `interacting: true` to the next `mode:
  'preview'` report.
- Browser tests on SwiftShader, where one band can take seconds: band sizing
  must not shrink bands below a floor that makes samples take thousands of
  submissions.

## Risks

- The fence check must not let a GPU backlog build (`renderer.ts:445-446`
  explains why). Two bands is the bound; do not make it configurable.
- `AGENTS.md` and the README describe "one submission per frame"; update
  both.

## Implementation status (2026-11-10)

The two-submission adaptive pipeline is implemented and correctness/UI checks
pass, including a slow-device preview fairness fix. The GPU utilization gate
and pre-change interaction-latency comparison are not yet verified. Current
measurements and exact remaining gates are recorded in
[the task index](README.md#progress-2026-11-10); this task remains open.

## Scheduler and latency follow-up (2026-11-10)

A full queue now waits **1 ms**, then posts a message task that resets timer
nesting. Free slots still fill immediately. Resetting nesting with a zero-delay
timer was rejected: it polled about 50,000 times/s. The retained 1 ms path
polls roughly 825–915 times/s. Camera/cache targets remain 12/8 ms; an 8/6 ms
trial reduced throughput from 14.76 to 11.37 samples/s and was removed.

A 31-interaction, same-code comparison restores the prior one-slot capacity
and fixed partitions only in the benchmark's fetched modules. It retains the
current transport, so geometry correctness changes do not confound latency:

| Policy | Samples/s | Median state-to-preview | 95th percentile | Maximum |
| --- | --- | --- | --- | --- |
| One slot, original partitions/poll | 13.36 | 16.7 ms | 33.4 ms | 33.6 ms |
| Two slots, retained 1 ms poll | 14.96 | 16.7 ms | 16.9 ms | 18.2 ms |

Steady, navigation and particle phases all retain 60 fps, 16.8 ms maximum
frame gaps, and no long main-thread tasks. The latency comparison is now
verified. `.local/latency04-ui.mjs` reproduces it; `PRE_PIPELINE=1` enables
the controlled baseline. Artifacts: `/tmp/latency04-{one-band,one-ms-poll}.json`.

The utilization requirement is **still open**. The additional
`scripts/profile-utilization.mjs` reports NVIDIA GPU 0's hardware activity
and whole-submission elapsed GPU queries, with the same four scenes and a
12-second window per scene. `--legacy-poll` restores nested polling; the
usual benchmark GPU environment and Vite server are required.

After the continuation optimization, mean hardware activity is 99.49% clear,
95.24% without objects, 98.18% with empty clouds, and 99.73% humid. The fast
object-free case remains below 97%. Whole-submission query fractions are
0.856/0.929/0.960/0.842; draw-only sums omit additional work too, so these
measurements are reported separately, not substituted silently for one
another. Hardware idle activity is zero between browser workloads.
`/tmp/utilization04-current.json` contains the samples and exact intervals.

`npm run check` passes (54 unit tests), and the six queue/clearing browser
checks passed during the shorter-target trial. The retained 12/8 ms targets
are the original tested values; the final scheduling change only alters the
yield between bounded submissions.


## Timer polling follow-up (2026-11-10)

Timer disjoint validation now follows fence retirement, rather than making a
synchronous driver query on every unsuccessful fence poll. A clock-reset
regression verifies that invalid timing from both retiring and still-pending
work is discarded, and later valid timings resume adaptive sizing.
`npm run check` passes (55 unit tests), along with the four focused queue,
interrupted-sample and live-history browser checks.

No throughput gain is claimed: a same-renderer alternating clear-scene run
measures 14.82 / 14.79 / 14.81 samples/s (new / old / new). Other portions of
that run were affected by a competing GPU workload and cannot establish a
scheduler improvement. This cleanup does not satisfy the remaining utilization
gate. Evidence: `/tmp/disjoint04-paired.json`, `/tmp/disjoint04-check.log`,
`/tmp/disjoint04-browser.log`; `.local/disjoint04-paired.mjs` reproduces the
alternating comparison against the committed pre-change poll method.
