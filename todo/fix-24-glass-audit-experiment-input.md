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
