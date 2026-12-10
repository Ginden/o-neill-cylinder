# fix-07 — Two sunlight reflections on the same scan interval disappear

**Kind:** optical correctness · **Size:** medium · **Hardness:** senior

## Evidence

Use the default habitat with direct Sun at azimuth 120°, elevation 0°.
At `p = (1.73231464748, −2.00091429324, 0.5)` km, sunlight reflects toward
the receiver from wall azimuths −31° and −29°. The point is the intersection
of the two reflected rays. Both pass the glass-opening and exterior
visibility checks.

The corresponding roots of `paneEquation` are 29° and 31°. Both fall in
one interval of the 16-step scan in `paneRoutes`. The signs at its ends
agree. On SwiftShader at 550 nm, the production shader reported zero pane
weight and one open direct route. Evaluating the two known reflection
points gave weights 0.30177 and 0.30416, with focusing factors 33.75 and
32.42. The existing glass-route test examines only points with positive
returned weight. [Transport shader](../src/render/shaders/transport.glsl)
and [route test](../tests/browser/transport.spec.ts).

`directLight` consequently never samples either branch there. A path that
does reach the Sun by one of these reflections still gets discounted for a
competing light sample. The forced camera-segment estimate relies entirely
on light sampling for this contribution. The fixture establishes missing
local illumination. The image-wide error still needs measurement.

## Proposed fix

Bracket all admissible specular solutions, including close pairs on either
side of a turning point. Share their selection probabilities between light
sampling and Sun-hit multiple importance sampling.

## How to verify

- Compare the total pane weight at the fixture to the sum from the two
  constructed rays. Cover nearby directions within the finite solar disk,
  a single-root case and a blocked opening.
- Compare reflected irradiance around the focus against independent angular
  integration. Check cold compile and steady camera cost with the existing
  profiler because this search runs in both transport estimators.
