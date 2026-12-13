# fix-05 — Restarting weather can leave the renderer on “Preparing atmosphere”

**Kind:** correctness · **Size:** small · **Hardness:** mid

## Evidence

In bundled Chromium with SwiftShader, a paused, dry cloud experiment was
tracing a 320 × 176 density diagnostic in three bands. Sending the normal
weather-restart state after band 1 left the worker drawing previews. The
weather worker delivered revision 2. Six subsequent render callbacks all
had a matching snapshot available, band 1 still pending, transport disabled
and revision 1 still installed. The probe used a constant-color diagnostic
to control draw cost and kept the real workers, GPU queue and restart path.

`updateState` disables transport when `WeatherClient.reset` invalidates the
old field. On later frames, both the readiness update and the installation
of the new field wait for `sampleInProgress` to clear. Only a physical
camera draw can finish that partial sample. [Render worker](../src/render/worker.ts)
and [renderer band handling](../src/render/renderer.ts).

## Proposed fix

Give an explicit weather restart a way to discard the partial camera sample
and install the next matching field. Routine snapshots from the same live
run can still wait for a complete camera sample.

## How to verify

- In a worker browser test, issue Restart weather between two camera bands,
  await delivery of the new revision, then await a complete path-mode sample
  with the camera still and no further input.
- Restart again before the first reply arrives. Only the newest field may
  contribute to the first complete image. Exercise an ordinary live update
  as a control for retaining accumulated history. [Worker tests](../tests/browser/workers.spec.ts)

## Resolution (2026-12-13)

The renderer discards a partial camera sample whenever physical passes are
not ready (`render` sets `band=0`). The worker installs fields and readiness
only between samples, and only a physical draw could finish one, so a restart
that withdrew transport waited for itself. The partial bands describe the
withdrawn inputs. Routine snapshots of a live run still wait for complete
samples, and the restart path is not special-cased.

Browser test (`tests/browser/workers.spec.ts`, real render and weather workers,
SwiftShader): a balanced 200 × 400 Humid density diagnostic (five bands) has
GPU fences held after its first band; Restart weather is sent, revision 2 is
delivered, fences are released, and a complete path sample follows with no
further input. With fences held again mid-sample, two restarts with seeds 7
and 8 are sent before any reply; the first complete image after release
reports the cloud mass of the newest run (revision 4), which differs from
seed 7's. Without the renderer change the test waits until its hang guard (60 s).
