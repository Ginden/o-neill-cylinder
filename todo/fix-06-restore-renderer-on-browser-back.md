# fix-06 — Browser Back restores the controls with a terminated renderer

**Kind:** correctness · **Size:** small · **Hardness:** mid

## Evidence

With the production build in bundled Chromium, navigating to another page
and pressing Back produced `pagehide.persisted === true` followed by
`pageshow.persisted === true`. The app had created one render worker and
terminated it. Selecting Axis after returning changed the pressed button,
but the canvas emitted no new render reports.

`start` cancels its animation frame and calls `RenderClient.dispose()` on
every `pagehide`, using a one-shot listener. A back/forward cache restore
resumes the existing document and skips startup, so the controls still
refer to the disposed client. [Page lifecycle](../src/main.ts) and
[worker disposal](../src/render/client.ts).

## Proposed fix

Suspend rendering for a cached page and resume it on restoration. Rebase
frame timing on return so time spent away is excluded from active weather.
Keep cleanup for a document that is actually leaving.

## How to verify

- Serve the production build. Launch bundled Chrome with Playwright's
  default `--disable-back-forward-cache` argument omitted. Wait for a
  sample, navigate away, go Back and observe a persisted `pageshow`.
- Change viewpoint on the restored page, await a new accumulation and a
  complete sample, then save a PNG. Repeat the navigation cycle to cover
  lifecycle handlers that run only once.
