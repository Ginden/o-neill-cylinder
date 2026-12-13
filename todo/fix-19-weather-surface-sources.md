# fix-19 — Weather adds heat and vapor beneath window panes

**Kind:** weather model and documentation · **Size:** small · **Hardness:** mid

## Evidence

The [weather description](../README.md#weather) puts heating and
evaporation on sunlit ground. The [solver](../src/weather/solver.ts)
defines its source layer by radial distance alone. Heating includes
illumination at the air cell. Evaporation uses the layer weight and vapor
deficit even in darkness.

- Enable clouds and set window coverage to 70%. Classify each surface
  cell by projecting its center radially onto the wall and calling
  [`windowOpening`](../src/optics.ts) at the same z. Of 5,568 cells in the
  layer, 2,688 beneath openings receive heat. They account for **57.7%**
  of the summed heating weights (635.29 of 1,101.91).
- Start again at default coverage with clouds enabled and solar power,
  gravity, wind and initial humidity all zero. After `step(2)`, cells
  beneath openings account for **42.5%** of the sum of vapor mixing
  ratios. There was no vapor to advect into them.

## Proposed fix

Resolve which surfaces supply heat and water, and whether the vapor source
operates in darkness. If the intended model uses sunlit ground, apply the
receiving surface and illumination masks consistently. If a whole-wall
source is intentional, describe it explicitly in the README and controls.
The [mirror shadow issue](fix-09-shadowed-weather-mirrors.md) concerns
visibility on the incoming path and can be checked independently.

## How to verify

- Compare lit land, shaded land and a pane at equal depth. Repeat with
  zero solar power and with the vapor source disabled. Pin the agreed
  behavior in [weather tests](../tests/weather.test.ts).
- If forcing changes, compare seeded Humid afternoon evolution before
  and after, including cloud mass and peak wind. Update affected examples.

## Resolution (2026-12-13)

**Decision:** the sources follow the README's sunlit ground. Heat and water
come from land, never from glass. Evaporation is a constant source from moist
land (soil and vegetation), limited by the vapor deficit, and it continues in
darkness. Night-time evaporation is physical, and the control is a fixed rate,
not a radiation-driven flux. The README weather section and the in-app
cloud-formation help say so.

`WeatherSolver` weights its wall layer (unchanged depth, 1.8 cells) by the
land share of the wall angles each cell spans (5 × 5 samples, `isWindow`).
`surface` (evaporation) and `heat` both use this weight. Heating evaluates
direct sunlight at the ground beneath the cell (1 m inside the wall) rather
than at the air-cell centre. `heat` and `surface` are now public read-only
fields for tests.

- 70% window coverage: cells whose centre projects onto an opening hold 4.8%
  of the heating weight (22.5 of 465.1), down from 57.7% (635.3 of 1,101.9).
  All 192 remaining cells straddle a pane edge and are partly land. Cells
  entirely beneath glass get nothing.
- Zero solar power, gravity, wind and humidity, after `step(2)`: cells
  beneath openings hold 0.9% of the vapor sum (edge cells), down from 42.5%.
  Cells entirely beneath glass stay at exactly 0.
- New tests in `tests/weather.test.ts` use cells at equal depth in the deepest
  ring. Panes have zero surface and heat weight. Land lit by a direct Sun at
  azimuth 90° (strip at −90°) is heated. The back-lit land strip at 30° gets
  zero heat but keeps its evaporation weight. Zero solar power removes all
  heating and leaves the surface weights unchanged. In darkness, vapor appears
  above land and stays exactly zero above panes; with the source disabled it
  stays zero everywhere.
- Seeded Humid afternoon, before → after: summed heating weight 705.2 → 662.6,
  summed surface weight 2,895.7 → 1,611.5. Cloud mass at 300/900/1,800 s is
  553.9/629.2/751.5 kt before and 553.9/628.7/748.5 kt after. Peak wind is
  2.87 m/s in both, and the largest temperature anomaly at 1,800 s is
  14.81 → 15.02 K. No README example needed new numbers.
