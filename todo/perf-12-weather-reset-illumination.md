# perf-12 — Weather resets rebuild the same mirror geometry 43,008 times

**Kind:** weather startup and reset latency · **Size:** small · **Hardness:** mid

## Evidence

Constructing one default-size Humid afternoon solver calls
`directIllumination` for all 21,504 active cells. In 15,936 cells the surface
heating multiplier is already zero. In Mirrors mode the function and its
`lightDirections` helper each construct the same three panels, giving 43,008
calls to `mirrorGeometry` per reset. Initial weather readiness also gates
physical rendering. [Solver initialization](../src/weather/solver.ts),
[illumination](../src/physics.ts), and [worker readiness](../src/render/worker.ts).

In a local Node 26 CPU probe, skipping illumination outside the heating
layer and reusing each reset's panel geometry reduced median constructor time
from **130 ms to 93 ms** across nine alternating trials per version after
warm-up. Every value in the initial heating field matched. These are whole
solver construction times. The existing weather benchmark times subsequent
steps and diffusion refreshes.

## Proposed fix

Prepare the Sun and mirror geometry once per reset and evaluate illumination
only in cells that can receive surface heating. Give the weather benchmark
a separate constructor measurement.

## How to verify

- Compare constructor medians across repeated resets in direct-Sun and
  Mirrors scenes, alongside the existing step timings. Report CPU and Node
  version. [Weather benchmark](../scripts/benchmark-weather.mjs)
- Compare the heating field and seeded evolution with a baseline using the
  same exterior-visibility rules. Include a changed Sun direction and mirror
  tilt so cached geometry cannot carry over between experiments. Coordinate
  the baseline with the [mirror-shadow correction](fix-09-shadowed-weather-mirrors.md).
