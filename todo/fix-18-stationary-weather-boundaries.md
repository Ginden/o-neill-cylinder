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
