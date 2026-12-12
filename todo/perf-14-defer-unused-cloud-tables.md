# perf-14 — Clear daylight waits for all 41 droplet scattering rows

**Kind:** startup CPU work · **Size:** medium · **Hardness:** mid

## Evidence

The default experiment has clouds disabled. The [render worker](../src/render/worker.ts)
still requests both particle populations. [`ParticlePool.deliver`](../src/render/particles.ts)
waits for both full tables before the worker can configure weather optics
and enable physical passes. With clouds off, droplet density is zero.

In two runs on a Ryzen 9 5950X, a fresh four-worker pool in bundled
Chromium finished all 41 aerosol rows in 49–53 ms and all 41 droplet
rows in 219–231 ms. In Node 26.13,
four warmed serial calls per population to [`particleOptics`](../src/render/mie.ts)
took 56–59 ms each for 0.15 µm aerosols and 595–604 ms each for 10 µm
droplets. These times overlap shader compilation in the app.

## Proposed fix

Investigate deferring droplet work until clouds are enabled. Keep valid
texture bindings and the existing shared shader. On first activation,
wait for the requested droplet size and matching weather coefficients.
Reuse an already prepared population when toggling back.

## How to verify

- Measure table work, first preview and first completed physical image on
  warm and cold shader starts. Include a slower CPU or one-worker pool.
  Report CPU savings separately from any startup latency change and
  measure the delay introduced on first enabling clouds.
- Compare clear-air pixels and the first cloudy field with the current
  full-table path. Exercise an initially cloudy experiment and rapid size
  changes while switching clouds on and off. Extend the [startup](../tests/browser/startup.spec.ts)
  and [particle pool](../tests/browser/workers.spec.ts) checks to cover both
  readiness paths.
