# fix-08 — Ordinary humidity settings can launch 922 m/s winds at low pressure

**Kind:** weather correctness · **Size:** medium · **Hardness:** senior

## Evidence

Construct `WeatherSolver` with the defaults plus `clouds: true`,
`humidity: 78`, and `pressure: 23` hPa. At the default wall temperature
of 20 °C, the code returns 1,453.58 kg of saturation vapor per kg of dry
air. One call to `step(2)` gives a peak wind of 921.67 m/s at 2 s. The next
call to `step(2)` advances just 0.181 s under the velocity limit and yields
a 201.08 K temperature anomaly. With wall pressure 1,013.25 hPa, the same
first step gives 2.33 m/s.

The constructor multiplies the saturation mixing ratio by the humidity
fraction for both initial and background vapor. At 20 °C the saturation
vapor pressure is about 23.37 hPa, above the selected total pressure, and
`saturationMixingRatio` floors the denominator at 1 Pa. The requested 78%
corresponds to about 18.23 hPa of vapor. Even that mixture is far outside
the dilute-air assumption behind the buoyancy calculation. [Moist
thermodynamics](../src/physics.ts), [weather initialization and
buoyancy](../src/weather/solver.ts), and [NASA POWER humidity and mixing-ratio equations](https://power.larc.nasa.gov/docs/methodology/data/derived/met-derived-parameters/#relative-humidity).

## Proposed fix

Convert requested relative humidity to vapor partial pressure before
deriving a dry-air mixing ratio. Define how moist weather handles mixtures
outside its physical range, including requested vapor pressure at or above
total pressure. Apply the same domain decision to initialization,
saturation adjustment and the settings shown to the user.

## How to verify

- Exercise the 23 hPa case and pressures on both sides of saturation at
  fixed temperature. Supported mixtures should recover the requested wall
  humidity. An unsupported mixture should yield a clear weather status.
- Check the dry limit, vacuum, and the normal Humid afternoon preset. Run
  the parcel conservation tests and compare ordinary-pressure cloud and
  wind evolution after correcting the initial water content. [Physics
  tests](../tests/physics.test.ts) and [weather tests](../tests/weather.test.ts).

## Resolution (2026-12-13)

**Domain decision:** the moist model stays dilute. `MAX_VAPOR_MIXING_RATIO` is
0.04 kg/kg (40 g/kg; the moistest Earth air holds about 35). Relative humidity
now applies to the vapor partial pressure, `e = RH·eₛ(T)`, `q = 0.622 e/(p − e)`
(`humidAir`/`wallHumidity` in `src/physics.ts`). Where `q` would exceed the
limit, including at or above the boiling pressure, the vapor pressure is
capped at `limit·p/(0.622 + limit)` and the humidity actually used is
reported. One rule covers:

- initialization: the wall mixing ratio, the seeded ±3% perturbation (clipped
  at the limit) and the per-cell `baseVapor` buoyancy reference;
- surface evaporation: its deficit uses `min(q_sat, limit)`;
- saturation adjustment: `saturationMixingRatio` returns `Infinity` instead of
  the old 1 Pa-floored 1,454 kg/kg when eₛ ≥ p, so cloud evaporates. Water stays
  bounded because no source can exceed the limit.
- the UI: the weather panel shows "Limited to N% at this wall pressure and
  temperature …" under *Initial wall humidity*.

Verification (unit tests in `tests/physics.test.ts`, `tests/weather.test.ts`):

| Wall pressure (20 °C, 78%) | Humidity used | q (kg/kg) | Peak wind after 2 × `step(2)` |
| --- | ---: | ---: | ---: |
| 1013.25 hPa | 78.00% | 0.01139 | 2.33 m/s |
| 500 hPa | 78.00% | 0.02353 | 2.33 m/s |
| 300 hPa | 77.57% (limited) | 0.04 | 2.33 m/s |
| 30 hPa | 7.76% (limited) | 0.04 | 2.33 m/s |
| 23 hPa (below boiling) | 5.95% (limited) | 0.04 | 2.33 m/s, both steps full 2 s, ΔT 0.19 K |

Previously the 23 hPa case gave 921.67 m/s and a 201 K anomaly. Supported
mixtures recover the requested humidity from the vapor pressure to 1e-8. Dry
air and vacuum give zero vapor. The parcel conservation tests pass unchanged.
After 400 s of evaporation at 23 hPa, vapor stays ≤ 0.04. A browser test
(`workers.spec.ts`) opens the 23 hPa link, sees "Limited to 5.9% …" in the
weather panel, and sees the hint clear at 1013.25 hPa.

The correction lowers initial water slightly at ordinary pressure. For
example, at 78% and 1013.25 hPa q falls from 0.01145 to 0.01139, because the
old formula scaled the saturation mixing ratio. Seeded Humid afternoon cloud
mass at 300/900/1,800 s: 553.9/628.7/748.5 kt before, 537.0/609.4/725.5 kt
after (−3.1%). Peak wind is 2.87 m/s in both. A 30 °C, 78% run gives 660.4 →
618.9 kt at 900 s, and Small cylinder at 95% gives 5.00 → 4.88 kt. Clear 45%
air stays cloud-free.
