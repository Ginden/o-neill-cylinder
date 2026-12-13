# fix-16 — A changed atmosphere can render clouds from the previous experiment

**Kind:** weather and rendering correctness · **Size:** medium · **Hardness:** mid

## Evidence

Pause Humid afternoon, choose Axis, Fast quality and Liquid-water column.
After a complete image, move Temperature lapse from 6.5 to 0 K/km. In
Chromium at 390 × 844 with a device scale factor of 0.25, the worker
traced at 48 × 77 and completed **11 images** at
zero lapse using revision 1 with **514.10 kt** of liquid water. Revision 2
then arrived with **zero** liquid water. The number of intervening images
depends on the device.

The mismatch also reproduces without WebGL. Configure a paused
`WeatherClient` for the humid preset, then configure it with just the
lapse changed. After the second reply, `matches(newSettings)` is true and
12,735 texels in the snapshot still contain water. Reset and configure with those
same settings and every texel is dry.

[`refresh`](../src/main.ts) sends settings immediately and debounces the
solver reset for 180 ms. A transport request can prepare new coefficients
on the [old solver](../src/weather/worker.ts). The [readiness check](../src/weather/client.ts)
accepts that combination. This happens **before** the restart addressed by
[fix-05](fix-05-weather-restart-between-bands.md), even with single-band images.

## Proposed fix

Track which initial conditions produced the field, using the existing
[weather settings](../src/settings.ts). Invalidate affected physical
passes as soon as the edit arrives. Keep preview updates responsive while
the reset is debounced. Optical-only edits should still reuse evolved water.

## How to verify

- Observe the settings and installed field at every complete image during
  the lapse edit. The first physical image at zero lapse must be dry.
  Cover a burst of edits and a return to the original value before reset.
- In the [worker tests](../tests/browser/weather-transport.spec.ts), delay
  the old reply across a reset. Confirm that aerosol edits and resuming
  weather retain the correct simulation time and field.

## Resolution (2026-12-13)

`WeatherClient` records the initial conditions of the current run
(`weatherInitialKey`, from `weatherKeys`) at each reset. `matches(settings)`
now also requires them to equal the settings' own when clouds are drawn, so an
edit to an initial condition withdraws physical passes as soon as it reaches
the render worker; the debounced restart then supplies a matching field. The
preview keeps drawing. Optical-only edits (not in `weatherKeys`) keep the
evolved field and its simulation time. Without clouds the field is never
drawn, so a pending restart holds nothing back.

Tests: a unit test steps through the card's sequence (lapse 6.5 → 0 with the
old run's reply: not ready; back to 6.5 before the restart: ready; restart
at 0: ready only for revision 2; an aerosol edit and resuming keep 240 s of
simulation). The browser test with the real weather worker reproduces the
card: after the lapse edit the reply matches its coefficients and still has
the old wet texels, but `matches` is false; a restart sent while an old-run
reply is in flight accepts only revision 2, with zero wet texels.
