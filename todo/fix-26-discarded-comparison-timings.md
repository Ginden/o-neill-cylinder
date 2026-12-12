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
