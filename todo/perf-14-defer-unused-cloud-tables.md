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

## Resolution (2026-12-13)

`particleKey(settings)` names the tables an experiment needs: the droplet
radius only when clouds are on. The render worker requests droplets only
then; `ParticlePool.request(aerosol, null)` prepares and awaits only aerosols
and delivers `[aerosols, null]`. Each population keeps its last complete
table, so turning clouds off and back on at the same droplet size is answered
synchronously. `ParticleTextures` keeps the bound droplet texture (placeholder
or earlier table) for a `null` population, `cacheOptics` gives zero cloud
coefficients, and the weather client resends particle summaries when the key
changes. The shared shader and bindings are unchanged; the shader reads cloud
optics only where `uClouds` is set.

Measurements (bundled Chromium, Ryzen 9 5950X, SwiftShader, three fresh pools
each, `.local/pool-timing.mjs`): four workers 40–46 ms for clear air against
200–203 ms with droplets; one worker 82–84 ms against 736–742 ms. That is CPU
work removed from clear-air startup; whether it shortens time to the first
physical image depends on shader compilation, which dominates and overlaps
it (not measured on hardware). Enabling clouds in the startup harness reached
a traced cloudy image 399 ms after the state was sent, including the droplet
table and weather reconfiguration.

Browser tests: the pool sends 11 aerosol tasks and no droplet tasks for clear
air, 11 droplet tasks when clouds are enabled, none when toggling off and back
(the same table object is reused), and after rapid 12 µm → clear → 14 µm
requests delivers only the 14 µm table, equal to serial generation within 1e-6.
A clear-air renderer given `[aerosols, null]` produces raw images bit-identical
to one given both tables (3 samples, 48 × 32). The startup harness holds only
aerosol jobs in clear air, then on enabling clouds waits in “atmosphere” with
no sample and traces cloudy samples once droplets arrive. Initially cloudy
experiments are exercised by the worker restart test (Humid afternoon).
