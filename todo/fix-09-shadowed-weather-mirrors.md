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

## Resolution (2026-12-13)

`exteriorPath` and `shellHit` in `src/optics.ts` port the shader's exterior
trace: the hull and endcaps block, a mirror's back face blocks, its front face
reflects. `routeThroughput` in `src/physics.ts` decides every route as
`openRoutes` does: open pane in the sidewall, exterior path, final direction
equal to the Sun's. `directIllumination` sums only those routes.

A mirror route must also reflect at least once. With the Sun in a mirror's
plane (azimuth 90°, elevation 45°, tilt 0°) the mirror's reflection *is* the
direct beam. Without this rule the port counted it twice at 257 of 24,000 random
points (illumination 1.03 instead of 0.52). The GPU's `openRoutes` has the same
double count and still needs a fix in `transport.glsl`.

- Fixture `(11/6, 19/6, −5.75)` km, Sun 0°/45°: illumination falls from 0.57664
  to 0. The test shows the route through mirror 3 still leaves by a pane and
  meets that panel's reflecting face first, and that the leg to the Sun hits
  the hull 1.050 km on.
- Positive control `(0, −3.5, 0.5)` km under the axial Sun: unchanged at
  0.74358, with routes `[0, 0, 0.9, 0]`.
- A constructed ray hitting a panel from behind is blocked; from the front it
  reflects. Legs that leave through a pane never meet a back face, because the
  windows face the reflecting side; 30 Sun/tilt combinations found none.
- `tests/browser/routes.spec.ts` compares CPU `routeThroughput` with GPU
  `openRoutes` (SwiftShader) at 1,538 points in six scenes (mirrors, tilts, a
  direct Sun below the axis). It covers 1,078 open routes and 77 lit panels
  whose leg is blocked, with 0 visibility mismatches and throughputs within 1e-5.
- Heating in the surface layer (5,568 cells): Humid afternoon is unchanged (0
  cells). Sun 0°/45° changes 158 cells (summed illumination 409.2 → 341.6), Sun
  30°/70° changes 299 (696.9 → 498.2).
