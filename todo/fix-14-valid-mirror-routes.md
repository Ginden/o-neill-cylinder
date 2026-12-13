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

## Resolution (2026-12-13)

`exteriorPath` now reports the panels it meets (base-4 digits of index + 1),
and `routeWeight(p,source,sun)` accepts a route only when that sequence is
exactly its own mirror (none for the direct route). The final-direction test
against the Sun is gone, in the transport shader and in the preview sun bake
(`preview-light.glsl`, which used a looser 0.999999 cutoff). Explicit light
samples (`openRoutes`), Sun-hit MIS (`openRoutes` at the last vertex) and pane
routes (`paneRoutes` → `routeWeight`) share the one test, so their route
probabilities stay consistent.

Verification (bundled Chromium, SwiftShader): the new transport fixture
compares source 2 with an independent one-bounce walk (pane opening, front of
the +Y panel, free exit toward the sampled Sun) for the card's 16,383 disk
samples at `(0, −3.5, 0.5)` km, and for 16,383 receivers spread through the
habitat.

| Offset | Rejected before (receiver / sweep) | After | Clear rays at receiver |
| --- | ---: | ---: | ---: |
| 0° | 992 / 601 | 0 / 0 | 16,383 |
| 27° | 0 / 0 | 0 / 0 | 16,383 |
| 28° | 11,033 / 5,275 | 0 / 0 | 16,383 |
| 29° | 705 / 326 | 0 / 0 | 16,383 |
| 30° | 0 / 1,279 | 0 / 0 | 0 (dark) |

No blocked ray is accepted in either version; the sweep covers 7,318–9,922
clear and the rest blocked per tilt. The open weight equals the mirror
reflectivity (|w − 0.9| < 2.4e−8), so selected-route irradiance over the disk
equals the independent disk integral. SwiftShader cold first draw of the
production tracer: 46–56 ms before and after (no measurable change; SwiftShader
compiles far faster than NVIDIA). Hardware cold compile and steady camera cost
are pending.
