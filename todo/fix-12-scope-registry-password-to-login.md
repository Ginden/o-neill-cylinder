# fix-12 — Every image-build step inherits the registry password

**Kind:** CI credential handling · **Size:** small · **Hardness:** junior

## Evidence

The image workflow places the package-write secret in
`jobs.build.env.REGISTRY_PASSWORD`. Checkout and the version-metadata shell
step inherit the raw credential before the registry login, and the metadata
and build actions inherit it afterward. The login action's `password` input
is the only explicit consumer in the workflow. This finding comes from the
workflow's environment scope. [Image workflow](../.github/workflows/image.yaml)

## Proposed fix

Pass the existing secret directly to the login action's password input.
Subsequent publishing steps can use the registry session established by
that action.

## How to verify

- Inspect the workflow with the runner's secret values redacted. The login
  input should be the only reference to the package-write secret, and the
  job environment should contain only ordinary configuration.
- On the next authorized image build, verify registry login and image
  publication with the existing tags.

## Resolution (2026-12-13)

Removed `REGISTRY_PASSWORD` from `jobs.build.env` in
`.github/workflows/image.yaml`; the login step now passes
`${{ secrets.ADMIN_PACKAGES_RW_TOKEN }}` directly to `docker/login-action`'s
`password:` input. `REGISTRY_HOST` and `REGISTRY_USERNAME` stay as ordinary job
env. Verified by `grep -n "REGISTRY_PASSWORD\|secrets" .github/workflows/*`:
the only match is `image.yaml:41` (the login input); `ci.yml` has none. No
`.gitea/` copy of the workflow exists. Not yet exercised on a real build: the
next authorized image build should confirm login and publication.
