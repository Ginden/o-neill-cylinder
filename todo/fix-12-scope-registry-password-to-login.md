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
