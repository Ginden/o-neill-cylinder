# fix-15 — A terrain step crosses a ridge and reports an open window

**Kind:** geometry correctness · **Size:** medium · **Hardness:** senior

## Evidence

Use Balanced quality and the defaults with `radius = 2` km,
`terrainHeight = 0.4` km and `windowFraction = 0.7`. Bake the 2144 × 4096
terrain atlas. Trace this ray in kilometres with objects disabled.

```text
origin     (-1.1262018480, 1.2197612025, 0.0615234375)
direction  ( 0.7347228533, 0.6783673996, 0)
```

In SwiftShader, `baseDistance` starts at +37.160 m and is negative at
20 m. Bisecting that interval on the same baked surface gives a hit at
**17.915 m**. The first step in `traceTerrain` travels 24.774 m, already
past the ridge and inside a window sector. The function returns the open
hull at **1,115.281 m**. The error occurs on the first step, well before
the 4,096-step limit.

The assumed slope bound of 1.5 understates how fast clearance can close
here. Ground coordinates measure arc length at the wall, while the ray
travels at a smaller radius. [Terrain march](../src/render/shaders/geometry.glsl),
[signed distance](../src/render/shaders/landscape.glsl) and [CPU surface
sampler](../src/terrain.ts).

## Proposed fix

Bound travel against the actual bilinear surface and the end of the
current land sector. Account for the conversion between wall arc length
and distance along the ray. Preserve the fast skips through empty regions.

## How to verify

- Extend the [terrain walk tests](../tests/browser/terrain-walk.spec.ts)
  to check the **first** intersection against a fine independent walk.
  The residual at the returned hull point alone passes on this failure.
  Check camera and shadow rays, nearby misses and the reverse direction.
- Sweep narrow strips at high relief in Fast and Balanced quality. Keep
  the long axial and empty-window cases passing. Compare compile time,
  steps and camera cost with [perf-01](perf-01-trees-and-houses.md).

## Resolution (2026-12-13)

**Cause.** `traceTerrain` assumed |∇h| ≤ 1.5 everywhere and ignored two
things. Ground coordinates move R/r faster than the ray at radius r, and a
step could leave the land strip into the next one. On the bilinear 2144 × 4096
atlas of the card's settings, the largest land-patch gradient is **2.62**
(1.33 in the default habitat; CPU sweep over all patches).

**Fix.** `TerrainBounds` (`src/render/object-bounds.ts`, sharing a max-pyramid
base class with `ObjectBounds`) bakes one cell per bilinear patch from the
four texel centres. It stores the maximum height and the exact edge-maximum
gradient, setting the gradient to zero for patches that cannot touch land
(the strip seam inside each window jumps). It then max-reduces both channels
into a half-float mip pyramid with upward rounding. At each step,
`terrainStep` picks a level from the clearance and does one of two things:

- If the ray is above the cell's maximum height, it skips to the cell's exit.
- Otherwise it stays inside the cell and the current land strip
  (`landSectorExit`) and advances by `above / max_v (v + k√(1−v²))`, where
  k = |∇h|·R/r, v is the outward radial speed bounded over the step (it grows
  by at most 1/r per unit length), and steps are capped at 5% of r.

Points outside land use the window crossing. Reaching the analytic boundary
now returns it directly. Before, the wall term's rounding started a 12-step
bisection over the last skip and reported terrain 0.14–0.37 m in front of
windows (5 of 120 shadow rays in the new test, pre-existing), which
`traceInterior` treats as a blocked shadow ray. Shaders without
`BAKED_TERRAIN` keep the constant (documented as uncertified).

**Verification** (bundled Chromium, SwiftShader, `LAB_PORT` dev server):

- New test *terrain march stops at the first intersection on narrow,
  high-relief strips* (`tests/browser/terrain-walk.spec.ts`). It compares
  every march with the first sign change of an independent 0.25 m walk over
  `baseDistance` (bisected). The rays: the card ray, its reverse, five lifted
  copies, and 240 eye-level camera and shadow rays. Configurations:
  radius 2 km / 0.4 km relief / 70% windows in Balanced (2144 × 4096) and
  Fast, plus radius 1 km / 0.2 km relief in Balanced.
- New code: the card ray hits at 17.912 m (reference 17.915 m) Balanced and
  17.812 m Fast. The reverse direction hits at 887.08 m. Lifted by 2 m and
  5 m the ray still meets the ridge; lifted by 10, 20 and 50 m it reaches
  the open window, matching the reference.
- With the old `geometry.glsl` the same test fails: the card ray returns
  1,115.28 m against 17.915 m, the 2 m/5 m lifts skip their ridge, and five
  shadow rays end in air.
- March iterations, new against old, on 1,024 mixed rays (eye-level, shadow
  and 300 m downward):

  | Habitat | Mean | p99 | Max |
  | --- | --- | --- | --- |
  | Default | 34.5 vs 112.4 | 201 vs 652 | 438 vs 1,167 |
  | Card settings | 25.9 vs 58.7 | 136 vs 443 | 360 vs 3,343 |
  | Giant | 25.9 vs 101.4 | 173 vs 554 | 396 vs 1,634 |

  No ray exhausted the 4,096-step budget in either version.
- SwiftShader compile plus a 1-pixel first draw, median of three alternating
  cold runs: guides 485 → 560 ms, tracer 2,896 → 3,055 ms. This includes the
  1-pixel trace, so it is only indicative.
- `npm run check` passes (55 unit tests). Browser tests pass:
  terrain-walk, geometry, object-bounds and startup (16), plus clearing,
  transport and glass (10).

**Pending:** hardware cold compile and steady camera cost (perf-01 profiler)
were not run, at the coordinator's instruction. Hardware bilinear filtering
quantizes weights, so the surface can step by about gradient × texel / 256
(≈3 cm here) between the bounded patches, below the 5 cm hit threshold.
