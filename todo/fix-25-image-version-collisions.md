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

## Resolution (2026-12-13)

`.github/workflows/image.yaml` now also publishes `type=sha,format=long`
(`sha-<full commit SHA>`) beside the unchanged tags: the date tag
(`%Y.%j.%H%M`), the branch tag and `latest`. Existing tag formats are
untouched, so any deployment automation that consumes them keeps working. The
OCI title is now "O'Neill Atmosphere Lab" and the description a one-line
summary of the path tracer (the CSV/Excel map visualiser text is gone).
`docker/metadata-action` adds `org.opencontainers.image.revision` itself.
Nothing was published.

Local simulation of the metadata step (date tag computed exactly as the
workflow does from `git show -s --format=%cI`; sha tag as metadata-action
`type=sha,format=long` renders it):

```
9438442  2026.314.2025  sha-943844238fc64b6f88116c36fe2c68737d5bbd1d  main  latest
278fc3f  2026.314.2025  sha-278fc3f59f9483c44e7ed6b5c00c32c5bc732899  main  latest
278fc3f  2026.314.2025  sha-278fc3f59f9483c44e7ed6b5c00c32c5bc732899  main  latest  (repeat build)
```

The date tag still collides for the two commits, as documented, but the sha
tags differ and are stable across a rebuild of the same commit. I did not
search for consumers of the date tag outside this repository, and kept its
format for that reason.
