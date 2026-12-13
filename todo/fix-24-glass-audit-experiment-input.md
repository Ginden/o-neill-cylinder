# fix-24 — An exported diagnostic experiment can hang the glass audit

**Kind:** verification tooling · **Size:** small · **Hardness:** mid

## Evidence

Export a paused Fast experiment with Air column selected and pass it as
`AUDIT_SETTINGS` to the [glass audit](../scripts/audit-glass.mjs). The
[instructions](../README.md#development) say only physical settings are
used. The script spreads the whole file over the defaults and retains
`diagnostic: "density"`. Its first three comparisons then measure the
diagnostic, whose nonzero pixels pass the illumination check.

The cached variant waits for 256 surface samples. The [renderer](../src/render/renderer.ts)
advances the surface atlas only in Natural light. A bounded SwiftShader
replay at the audit camera completed 24 images at 32 × 18, with green
values from 0.083 to 0.630 and **zero** surface samples or budget. The
loop has no remaining way to reach its target.

The fixed camera also assumes z = −6.2 km. The exported Small cylinder
preset spans only −4 to +4 km, placing the audit outside the habitat.

## Proposed fix

Normalize imported physical inputs through the [settings parser](../src/ui/controls.ts)
and explicitly own the audit's view, layer and quality. Validate that the
comparison camera fits. For short habitats choose a documented equivalent
position or report the incompatibility before starting expensive renders.

## How to verify

- Compare a full Air column export with its physical-only counterpart.
  Run a reduced audit and verify that the glass variants use the tracer,
  the cached variant reaches its atlas target and the report records
  the effective settings and camera.
- Cover Small cylinder and the documented 17.5 km radius override. Verify
  that malformed inputs fail early and ordinary runs keep the reference view.

## Resolution (2026-12-13)

`src/glass-audit.ts` (`glassAuditSetup`) parses the imported experiment with
`parseSettings`, then owns layer (Natural), quality (High), view, clouds,
pause, exposure and filtering. The camera stays at z = −6.2 km when the half
length is at least 12 km; shorter habitats use the same fraction of their
half-length. `scripts/audit-glass.mjs` calls it before creating a renderer,
checks that the camera fits radially and axially, records the effective and
requested settings and the camera rule, and fails the cached variant if the
atlas's budget, band and sample all stay unchanged over eight camera samples.

Unit tests (`tests/glass-audit.test.ts`): a full paused Fast Air column export
yields exactly the setup of its physical-only counterpart; the default and
17.5 km radius keep z = −6.2 km; Small cylinder gets −2.0667 km inside its
±4 km; non-objects, non-numeric sliders and unknown enums throw.

Reduced GPU audit with a Small cylinder Air column export (`diagnostic:
"density"`, Fast, 320 × 180, 4 samples): every variant reports `natural`/`high`,
camera (0.485, −0.808, −2.067) km "scaled to half-length"; the cached variant
reached 256 atlas samples. Image means: corrected 0.01005, legacy 0.01016,
no camera reflection 0.00835, cached 0.01006. A first attempt with a stall
limit of 64 camera samples tripped at 64 × 36 (one atlas sample needs ~85
camera samples there), which is why the guard watches budget progress.
