# fix-09 — A mirror in the habitat's shadow heats a weather cell

**Kind:** weather and optics correctness · **Size:** small · **Hardness:** mid

## Evidence

Set the default habitat's Sun to azimuth 0°, elevation 45°, in Mirrors
mode. At the weather cell centered on `(11/6, 19/6, −5.75)` km,
`directIllumination` returns **0.57664**. Its sole contribution exits a
window and reaches a panel near `(−2.5973, −3.5439, −11.9787)` km. From
that panel, the ray toward the Sun hits opaque land after another 1.050 km.
The production GPU `openRoutes` gives zero for all four routes at this cell.
The cell lies inside the heated surface layer.

The CPU checks the window and the nearest panel, then accepts a front-face
hit. The GPU follows the outgoing ray and checks exterior blockers.
`WeatherSolver` uses the CPU result to build its heating field. [CPU
illumination](../src/physics.ts), [exterior intersection](../src/render/shaders/geometry.glsl),
and [weather solver](../src/weather/solver.ts).

## Proposed fix

Include visibility from a front-facing mirror to the Sun in the weather
model's direct-light calculation. The renderer already defines the finite
hull, endcaps and panel faces that can block this leg.

## How to verify

- The angular fixture above receives zero direct heating. Keep the existing
  positive control at `(0, −3.5, 0.5)` km under the default axial Sun. It
  gave CPU illumination 0.74358 and a single open mirror route on the GPU.
- Compare CPU and GPU route visibility for illuminated and blocked panels,
  including a back face. Compare route visibility separately from irradiance,
  which also includes incidence angle and glass transmission. [Optics tests](../tests/optics.test.ts)
