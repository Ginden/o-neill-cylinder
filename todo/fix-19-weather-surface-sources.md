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
