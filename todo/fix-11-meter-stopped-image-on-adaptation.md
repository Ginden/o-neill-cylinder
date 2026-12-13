# fix-11 — Enabling adaptive exposure on a stopped image never meters it

**Kind:** display correctness · **Size:** small · **Hardness:** mid

## Evidence

Trace a static Natural light scene with adaptive exposure off until rendering
stops, then enable **Adapt to scene brightness**. `PathDisplay.show` requests
scene metering only when supplied with a new sample number. The idle renderer
redraws with no sample number, so it can keep adapting to the default or to
a measurement from an earlier scene indefinitely.

A SwiftShader probe supplied the stopped-display path with a uniform raw image
at **12.5354 cd/m²**. Enabling adaptation caused zero meter readbacks and used
the default **1,000 cd/m²**. Explicitly metering the same target returned
12.5354 cd/m². [Display and metering trigger](../src/render/path-display.ts),
[exposure meter](../src/render/postprocess.ts), and [idle redraw](../src/render/renderer.ts).

## Proposed fix

On the transition to adaptive exposure, meter the current complete raw image
if it lacks a current measurement. Let the usual adaptation update the
display as the readback completes.

## How to verify

- Enable adaptation after fixed-exposure convergence on a dim, nonzero
  target. Observe the scene measurement and a corresponding change in the
  displayed pixels while the camera sample count and stop reason stay fixed.
- Repeat after viewing a different brightness with adaptation disabled.
  Once the new reading settles, idle frames should require zero further
  readbacks. [Convergence browser tests](../tests/browser/convergence.spec.ts)

## Resolution (2026-12-13)

`ExposureMeter.current` records whether a reading of the current raw image
(accumulation revision) was taken or is in flight; `PathDisplay.needsMeter`
is true when adaptation is on in Natural light without such a reading. A
redraw without a new sample meters the image when `needsMeter`, and the
stopped renderer submits that redraw while `needsMeter` holds (a busy meter
retries on the next frame). Readings during tracing are unchanged.

Browser test (`tests/browser/convergence.spec.ts`, SwiftShader): a uniform,
noise-free raw image stops with fixed exposure; enabling adaptation takes
exactly one 32 × 32 meter readback, the adaptation target equals Y ×
`SOLAR_ILLUMINANCE` (1e-4 → 12.8 cd/m² here), the displayed green value rises,
and sample count and stop reason stay fixed; 16 further idle frames take zero
readbacks. Repeating after a 4× brighter image viewed with adaptation off
meters it once again to the new value. Without the fix the target stays
unset (the default 1,000 cd/m²) and the test waits until its hang guard.
