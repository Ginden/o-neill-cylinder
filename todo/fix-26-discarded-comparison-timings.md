# fix-26 — GPU comparisons count discarded bands as free work

**Kind:** benchmark correctness · **Size:** small · **Hardness:** mid

## Evidence

The [object bounds comparison](../scripts/compare-object-bounds.mjs) and
[continuation comparison](../scripts/compare-continuation.mjs) add camera
times delivered by `onMeasured` and divide by 64 complete samples.
[`GpuWorkQueue.poll`](../src/render/gpu-work.ts) checks for a disjoint
GPU clock and correctly discards affected timings. The scripts check the
flag again after draining. That final read can be clear even when some
camera work is missing from the sum.

Using the simulated driver from the [queue regression](../tests/gpu-work.test.ts),
submit 64 one-band samples in pairs at 12 ms each. Signal a clock reset
when retiring the pair starting at zero-based index 32. The queue delivers
62 measurements totaling 744 ms. The final flag is false and the scripts'
calculation gives **11.625 ms/sample**. Without the reset it gives 12.
These figures illustrate the accounting error in a simulated run.

## Proposed fix

Share a measurement check between the two comparisons. Reject or repeat
an interval when camera timings were discarded. One option is to compare
the sum of timed camera pixels with the complete work expected for the
interval. Adaptive band counts make a fixed callback count unreliable.

## How to verify

- Exercise a reset during measurement, one during warm-up, and a valid
  interval with changing band counts. Only complete measurements should
  feed camera time and variance × time ratios.
- Retain the queue's ability to discard bad timings and adapt to the next
  good ones. On a normal hardware run, check timed coverage for both
  comparisons after the queue drains.

## Resolution (2026-12-13)

`GpuWorkQueue` reports work whose timing a clock reset invalidated through
`onDiscarded` and exposes `drained`. The shared `timeInterval(queue, kind)`
in `src/render/gpu-work.ts` sums timed milliseconds and pixels for one work
kind; `finish(expected, unit)` requires a drained queue and returns an
incomplete result if any camera pixel was discarded or fewer pixels were
timed than submitted for the interval. Complete intervals report time per
`unit` pixels (one sample) from timed pixels, so adaptive band counts and
bands of the next sample timed before the loop stops no longer skew it.
Both comparison scripts use it, repeat an incomplete interval up to three
times and then fail; their output adds `timedCoverage` and `attempts`.

Unit tests (`tests/gpu-work.test.ts`) replay the card's simulated driver:
the reset at pair 32 is rejected (62 measurements, 2 discarded frames, the
old 11.625 ms figure), the reset-free run gives exactly 12 ms; a warm-up
reset followed by changing band counts (one band at 12 ms, then two half
bands at 6 ms, ending with half of the next sample timed) gives 12 ms; an
undrained queue throws and an untimed band is rejected. The existing reset
test still shows the queue discarding bad timings and adapting afterwards.
Pending: timed coverage on a normal hardware run of both comparisons
(hardware benchmarks are deferred).
