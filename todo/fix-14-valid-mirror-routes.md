# fix-14 — Roundoff rejects clear sunlight paths through a mirror

**Kind:** optical correctness · **Size:** medium · **Hardness:** senior

## Evidence

At `p = (0, −3.5, 0.5)` km with the default axial Sun and **28°** mirror
offset, source 2 reaches the +Y panel through an open window. For the disk
center, `exteriorPath` returns 0.9 and the normalized outgoing direction
differs from the Sun by only 5.96 × 10⁻⁸ in vector length. The unnormalized
dot product is 0.999999642. The cutoff in `routeWeight` is 0.9999999, so
`openRoutes` gives this mirror zero weight.

On bundled Chromium with SwiftShader, the window and exterior path passed
for all 16,383 directions from `solarSample()` at each tilt below. The
largest normalized direction difference was under 3 × 10⁻⁷. For each
sample, initialize `rngState = i * 9781u + 0x68bc21ebu` for `i` from 1
through 16,383.

| Mirror offset | Valid rays rejected by `openRoutes` |
| --- | ---: |
| 0° | 992 |
| 27° | 0 |
| 28° | 11,033 |
| 29° | 705 |

Two float reflections can change vector length enough to fail this test.
The counts measure route selection on one backend. The effect on an image
still needs measurement. [Route weights and Sun-hit sampling](../src/render/shaders/transport.glsl)
and [exterior tracing](../src/render/shaders/geometry.glsl).

## Proposed fix

Match the actual exterior route or compare directions in a way that
tolerates length roundoff. Keep the route probabilities consistent for
explicit light samples and paths that reach the Sun on their own.

## How to verify

- Add a [transport fixture](../tests/browser/transport.spec.ts) comparing
  source 2 against the clear one-panel path across the disk at these tilts.
  At 30° the same receiver has no open +Y route. Keep that case and a
  blocked route dark.
- Compare direct irradiance with an independent disk integral at the
  receiver. Measure cold compilation and steady tracing cost for any change
  in this frequently inlined code.
