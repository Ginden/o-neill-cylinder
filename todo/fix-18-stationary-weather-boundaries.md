# fix-18 — Motionless air exchanges vapor at only one end of the grid

**Kind:** weather correctness · **Size:** small · **Hardness:** junior

## Evidence

Enable clouds and set gravity, wind, lapse rate, surface heating and
evaporation to zero. Leave humidity at 45% and seed at 42. Copy
`WeatherSolver.vapor`, then call `step(1)`. The peak wind stays zero
and there is no condensate, but **1,011** active cells change vapor.
All are on the last x, y or z plane.

After 200 one-second steps, the largest change is 8.07 × 10⁻⁵ kg/kg.
Ten 20-second steps cover the same duration with a maximum change of
4.75 × 10⁻⁶ kg/kg. The extra mixing depends on the number of updates.

[`advect`](../src/weather/solver.ts) clamps backtraces to `n - 1.001`.
Even with zero velocity, the last cell samples 0.1% of its neighbor.
The [uniform vapor test](../tests/weather.test.ts) cannot detect mixing
between identical parcels.

## Proposed fix

Allow coordinates at the last cell center and keep the interpolation
stencil in bounds by constraining its lower index. Preserve the existing
mask and weight normalization at the curved wall.

## How to verify

- Use the nonuniform seeded field above. With no source, phase change or
  flow, vapor must stay unchanged on both sides of each axis, including
  after repeated steps of different lengths.
- Check a linear profile carried toward each endcap and retain the existing
  moving-profile and masked-wall tests. Compare step cost with the
  [weather benchmark](../scripts/benchmark-weather.mjs).

## Resolution (2026-12-13)

`advect` now clamps backtraces to the last cell centre (`n - 1`) and keeps
the trilinear stencil in bounds by limiting the lower index to `n - 2`, so
zero velocity reproduces every value exactly. The mask and weight
normalization are unchanged; no other interpolation helper used the clamp.

Verification: the seeded motionless scenario (humidity 45%, seed 42) now
changes no active cell (relative change below 1e-12) after 200 x `step(1)`
and after 10 x `step(20)`; before the fix one step changed vapor by 1.2%
relative. A new test carries a linear profile outward along each axis and
checks the last plane keeps its own value (error was 1.0e-7, now below
1e-8). `npm run check` and `weather-transport.spec.ts` pass. Weather
benchmark (CPU, median step): 16.70 -> 16.96 ms at 45% humidity and
17.61 -> 18.43 ms at 78%; advection 2.24 -> 2.24 ms (run-to-run noise).
