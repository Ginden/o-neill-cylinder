# fix-10 — Climbing above the axis sends the Ground camera through the wall

**Kind:** navigation correctness · **Size:** small · **Hardness:** junior

## Evidence

In Ground view with radius 0.5 km and zero terrain relief, hold Shift+E
for six seconds, then release both keys. Driving the production navigation
handler for 60 updates of 0.1 s put the eye at radius 0.884 km. On subsequent
idle updates it alternated between approximately `(0.044, −0.883)` and
`(−0.044, 0.883)` km in the cross-section, outside a habitat only 0.5 km
in radius.

`Navigation.stand` subtracts altitude from the local ground radius.
Once the result is negative, placing the eye reverses its angular position.
The next update takes that new angle as its ground reference and flips the
eye again. The renderer interprets each flip as camera movement.
[Ground navigation](../src/render/navigation.ts).

## Proposed fix

Bound the effective Ground altitude against the local surface-to-axis
distance. Keep a well-defined radial reference at the upper limit and let
the first downward input lower the eye immediately.

## How to verify

- Replay the six-second climb and release. The eye stays inside the cylinder,
  and successive idle updates give a stable position and orientation.
- Lower the camera back to its 1.7 m standing height. Repeat while moving
  from low terrain onto higher terrain at altitude. [Navigation tests](../tests/navigation.test.ts)
