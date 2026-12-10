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
