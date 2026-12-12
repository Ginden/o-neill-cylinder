# fix-25 — Different simulator builds can receive the same version tag

**Kind:** release correctness · **Size:** small · **Hardness:** junior

## Evidence

The [image workflow](../.github/workflows/image.yaml) derives its only
versioned tag from the commit time rounded down to a UTC minute. Applying
its metadata step to `9438442` and `278fc3f` yields **2026.314.2025** for
both. They have identical committer timestamps and different renderer
code. Adding seconds would still collide. The remaining tags track the
branch and `latest`.

This reproduces a collision in tag generation. It does not establish that
both images were published. The same metadata step also describes a CSV
and Excel map visualiser in the simulator image's OCI labels.

## Proposed fix

Publish a revision-specific tag for pinning and rollback. Preserve the
existing aliases that deployment automation may consume. Correct the
title and description to identify O’Neill Atmosphere Lab.

## How to verify

- Generate the tags locally for both commits and for a repeat build of
  one commit. Distinct revisions must have distinct stable references.
  Check existing consumers before changing the date-based tag format.
- Inspect the generated metadata without publishing. Confirm the
  application identity, source revision and expected moving tags. Keep
  [login credential scoping](fix-12-scope-registry-password-to-login.md)
  separate.
