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

## Resolution (2026-12-13)

`test:render` is now `playwright test --grep @render`. Three existing
fixtures carry `{ tag: '@render' }`: both tests in `clouds.spec.ts` (noisy fog
over hidden geometry; Beer–Lambert depth guide) and the `edges` case of the
denoiser loop in `refinement.spec.ts` ("keeps pane color separate from
neighboring land", the material edge). No new fixtures were needed. README and
AGENTS.md describe the command and the tag convention.

Verified on bundled Chromium with `LAB_PORT=5182`:

```
npm run test:render -- --list   ->  Total: 3 tests in 2 files
npm run test:render             ->  3 passed (2.1s)
npx playwright test --list      ->  Total: 59 tests in 16 files (all three still listed)
```
