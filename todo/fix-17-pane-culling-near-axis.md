# fix-17 — The solar disk can reach a pane that its center misses

**Kind:** optical correctness · **Size:** medium · **Hardness:** senior

## Evidence

Set direct Sun, azimuth 90°, elevation 88°, radius 0.5 km, length 48 km
and zero relief. Leave other settings at their defaults. The CPU
[`paneRouteSources`](../src/optics.ts) returns four false flags. Yet the
direction at azimuth 96°, elevation 88° is only 0.003653 radians from the
center, inside the solar radius of 0.004650 radians.

At `p = (−0.02256880, −0.26361079, −13.11961194)` km and 550 nm, the
production [pane search](../src/render/shaders/transport.glsl) returned
zero weight on SwiftShader with that mask. Enabling only the direct source
gave **1.461** selection weight and **1.667** focusing for the same ray.
It enters at z ≈ 21.60 km and reflects at
`(0.29384, −0.40454, −3.20060)` km. Both points clear the frames.

Near the axis a small angular displacement in 3D spans a large range of
azimuths in the cross-section. The CPU uses the center direction and a
fixed 0.02-radian margin. The shader skips this source before reaching
the root scan in [fix-07](fix-07-missing-pane-reflection-pair.md).

## Proposed fix

Cull only when the whole projected disk is excluded, including for
reflected solar directions. A conservative fallback near the axis is
reasonable. Keep the common cases with no possible reflection cheap.

## How to verify

- Compare the masked and fully enabled GPU search for this receiver and
  for samples across the disk. Construct the test ray independently from
  the two open wall points at azimuths 66° and −54°.
- Include a reflected solar disk, directions straddling the axis, and
  negative controls from the [optics tests](../tests/optics.test.ts).
  Check tracing cost in the default habitat and a near-axial scene.

## Resolution (2026-12-13)

`paneRouteSources` now tests the whole solar disk for every route. A plane
mirror images the disk into a disk of the same radius, and a cone of
half-angle r at polar angle θ spans in-plane angles β ± asin(sin r / sin θ),
so the in-plane range is sampled in steps of at most 0.01 rad (the existing
0.02 margin covers that step). A disk that contains the axis spans every β
and keeps its route. Consequence: the axial Sun's direct route is now
searched. Its rim enters a window almost grazing and meets the same pane
again, which with the habitat's finite length only lights air right next to
the glass. The search there costs nothing measurable: at 192 × 128 on
SwiftShader, 52–59 ms/sample with the direct source masked and 51–55 ms
enabled (default scene, exact paths).

Verification:
- Unit (`tests/optics.test.ts`): the card's scene now flags the direct
  route. A sweep of 80 random settings (near-axis Suns at ±85–90°, ordinary
  elevations, both light modes, tilts −35…35°, coverage 10–70%) checks every
  route against a margin-free brute force over 541 disk directions: no route
  that can reach a pane is culled. The sweep includes routes the old
  centre-only test would cull, and still culls routes that cannot reach a pane.
  The old implementation fails both tests.
- GPU (`transport.spec.ts`): the receiver ray is built independently from the
  reflection point at −54° (incoming light = receiver direction reflected at
  the pane). It lies 0.00365 rad from the Sun's centre and enters at 66°,
  z = 21.60 km. The production mask now finds the reflection at that point
  (within 1 cm) with focusing 1.6679 against 1.6672 analytically. Over 4,095
  disk samples at the receiver, 4,095 random receivers, an axial scene and a
  tilted-mirror scene, the masked search equals the fully enabled one
  everywhere. The card's scene has 546 (receiver) and 4 (sweep) reflections
  that the old all-false mask lost. The old code fails this test.
- Cost in the card's near-axial scene: 109–113 ms/sample with the old mask
  against 102–118 ms with the new one (SwiftShader, 192 × 128). Hardware
  timings are pending.
