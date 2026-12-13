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

## Resolution (2026-12-13)

`sunlightRoutes(settings)` in `src/physics.ts` prepares the Sun direction,
panels and route directions once. `routeThroughput` and `directIllumination`
accept it, and `WeatherSolver` passes one per reset. Illumination is evaluated
only where the surface weight is nonzero (5,568 of 21,504 active cells by
default). The baseline uses the fix-09 visibility rules (`c8cab6b`).

- Identical results: for five scenes (default Mirrors, direct Sun 30°/70°,
  0°/45° with 10° tilt, 200°/50° with −15° tilt, the 90°/45° grazing mirror),
  the heating field, and vapor and temperature after 20 seeded `step(4)`
  calls, differ from the baseline by exactly 0. Cloud mass matches to every
  digit. A unit test constructs tilted-mirror and direct-Sun solvers before and
  after a default one and requires identical heating fields.
- `scripts/benchmark-weather.mjs` now reports `constructors`: the median of
  nine whole-solver constructions after two warm-ups, in Humid Mirrors,
  direct-Sun and tilted-Mirror scenes. Ryzen 9 5950X, Node 26.13.0, two
  alternating runs each. Other agents were using the CPU, so absolute values
  are noisy.

| Scene | Baseline (ms) | After (ms) |
| --- | ---: | ---: |
| Mirrors (default) | 143.2 / 136.5 | 103.4 / 78.3 |
| Direct Sun 30°/70° | 82.5 / 80.5 | 75.8 / 70.4 |
| Mirrors 0°/45°, tilt 10° | 116.2 / 113.0 | 112.9 / 74.8 |

  Step times are unchanged (dry 16.3–19.8 ms, humid 17.6–19.2 ms in both).
  The remaining ~70 ms is mostly pressure-matrix assembly, initial
  condensation and projection, which this card does not cover.
