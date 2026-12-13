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

## Resolution (2026-12-13)

`paneRoutes` no longer scans 16 fixed intervals. With t = tan(θ/2), (1 + t²)²
times the pane equation is a quartic P(t) on (−1, 1). Its coefficients come
from p's components along and across the beam (c = p·b̂, s = b̂ × p), and the
wall direction is the beam rotated by ((1 − t²), 2t)/(1 + t²), so no
trigonometry enters. P'' is quadratic. Its roots split P' into monotone
pieces, and P' roots (bisection + Newton) split P into pieces with at most one
root each. Every root is isolated, including close pairs on either side of a
turning point. Per-root weighting moved into `paneRoot`, one call site. Light
sampling and Sun-hit MIS both read `paneRoutes`, so they share the selection
probabilities.

A first version kept `sin δ`/`cos δ` and refined on sin(2θ − δ). On
SwiftShader the coarse sines put the two formulations 5e−4 apart, more than the
2.6e−4 depth of the card's pair, and 177 disk directions lost both roots. The
trig-free form also tightened the existing pane test. Law-of-reflection error
fell from 0.25 mrad (old scan; 1 mrad bound) to 4.4 µrad, and focusing error
from 4.8e−3 to 2.2e−6.

Verification (bundled Chromium, SwiftShader, 550 nm):
- Card fixture (Sun 120°/0°, receiver `(1.7323, −2.0009, 0.5)` km): total
  weight 0.605931 against 0.605931 from the two constructed reflections at
  −31°/−29°. Those were built independently, and both reflected rays pass
  through the receiver within 1e−9. The old scan gave 0.
- Against an independent 4,096-interval scan of the quartic (no culling
  mask, same per-root weighting): 4,095 solar-disk directions at the receiver
  (2,394 keep the pair, 1,701 have one root), plus 4,095 random receivers in
  each of three scenes (Sun 120°/0°, Sun 59°/−37°, mirrors at tilt 12°). Zero
  missed, zero extra; largest relative difference 3.5e−5. Old scan spliced
  into the same harness: fixture 0, all 2,394 paired directions missed, and
  13/5/4 receivers missed plus 14/18/12 misweighted in the sweeps.
- Blocked opening: the receiver at z = 0 puts both panes on a structural
  ring, and production, reference and constructed sum are all 0.
- A double-precision replay of the algorithm over 20,000 random receivers and
  beams agrees with a 100,000-step scan in root count everywhere (worst
  residual 1.9e−7).
- Cost: medians over six rounds at 192 × 128 in the pane-heavy Sun 59°/−37°
  scene are 53 ms/sample (new, 6 bisection + 3 Newton steps per level) against
  66 ms (old scan). A 12/10-step variant took 66 ms and was no more precise.
  The SwiftShader cold first draw is 49–63 ms in both versions, which says
  little about NVIDIA. Hardware cold compile and steady cost are **pending**.
- Not measured: image-wide error of the previously missed pairs, and reflected
  irradiance around the focus against independent angular integration (the
  weights are checked root by root instead).
