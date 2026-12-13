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


## Resolution (2026-12-13)

Strafing now uses `strafe = level x up` (level is the yaw-adjusted heading, tangent to the local ground plane), so D moves right and A left at every heading; before, the fixed axis-based vector made A move right at startup and D move backward at 90 degrees. In Ground view `stand()` still follows each step, so eye height stays 1.7 m over relief. `tests/navigation.test.ts` drives the real key handlers and projects displacement onto camera right and level-forward at 0/90/180 degrees in Axis and Ground view (0 and 90 degrees fail on the old code), checks eye height after a 100-update strafe over terrain, and checks W+D equals W and D separately in free flight after turning. `npm run check` passes (65 unit tests); `LAB_PORT=5181 npx playwright test tests/browser/terrain-walk.spec.ts` 3/3.
