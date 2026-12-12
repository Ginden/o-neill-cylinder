# fix-20 — D moves left at startup and backward after a quarter turn

**Kind:** navigation correctness · **Size:** small · **Hardness:** junior

## Evidence

In the default Axis view, press D for one `update(0.1)`. The camera
moves **48 m left** when measured against its screen-right vector. Turn
90° with ArrowRight, release it and update once to settle the view. D
now moves **48 m backward** with essentially zero lateral displacement.
At 180° it moves right. Ground view shows the same reversal at walking
speed, about 0.51 m per 0.1 s.

[`Navigation.update`](../src/render/navigation.ts) uses the cross product
of the cylinder axis and local up for both strafing keys. Yaw rotates the
forward direction only. At the initial heading A adds the right vector
and D subtracts it.

## Proposed fix

Use the camera's yaw-adjusted lateral direction for walking and free
flight. Keep strafing perpendicular to the current heading and tangent
to the local ground plane.

## How to verify

- Drive real key handlers using the [navigation fixture](../tests/navigation.test.ts).
  Project displacement onto the camera's right and level-forward axes
  before each step. D should go right and A left at 0°, 90° and 180°.
- In Ground view check eye height after a strafe over relief. Check that
  turning and strafing together leaves forward and sideways movement
  independent in free flight.
