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
