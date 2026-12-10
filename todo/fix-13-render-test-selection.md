# fix-13 — The fast render test command skips the denoiser

**Kind:** verification tooling · **Size:** small · **Hardness:** junior

## Evidence

`npm run test:render -- --list` lists exactly one test, “cloud filtering
depth follows Beer–Lambert visibility instead of obscured geometry.” It
exercises the depth guide. The command advertises a fast filter and cloud
suite, but its title filter also searches for “sparse cloud” and “crown”,
which match no test in the two selected files. A broken denoiser can pass
this local check. The full browser CI job does run the omitted tests.
[Package scripts](../package.json) and [documented command](../README.md#development).

## Proposed fix

Select the fast shader fixtures by a durable Playwright tag or a dedicated
file. Include actual denoiser output for fog and material boundaries alongside
the depth guide. Both specs already contain small synthetic fixtures.

## How to verify

- Use `npm run test:render -- --list` to confirm that the selected tests
  exercise cloudy depth, noisy fog over hidden geometry, and a material edge.
  The current fixtures live in [clouds.spec.ts](../tests/browser/clouds.spec.ts)
  and [refinement.spec.ts](../tests/browser/refinement.spec.ts).
- Run the shortcut on bundled Chromium. Keep it suitable for quick feedback
  and confirm the same cases are still discoverable by the full suite.
