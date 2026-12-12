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
