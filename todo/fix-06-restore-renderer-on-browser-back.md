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

## Resolution (2026-12-13)

`pagehide` no longer disposes the renderer when `event.persisted` is true: it
cancels the page's frame loop and tells the worker the page is hidden (the
worker stops its frames). A persisted `pageshow` restarts the frame loop with
`previous` rebased to the restore time and marks the page visible again; the
worker's visibility handler already restarts its own clock, so time away is
not simulated. A document that is really leaving is still disposed; both
listeners are permanent, so later cycles work.

Browser test (`tests/browser/lifecycle.spec.ts`): a production build served
by a small static server, full Chromium with the back/forward cache enabled.
(Playwright's headless shell refuses the cache with
`BackForwardCacheDisabledForDelegate`, and a restored page fires no `load`, so
`goBack` waits for commit and `pageshow`.) Two cycles of navigating away and
back each log a persisted `pagehide`/`pageshow` pair in the same document;
after each, choosing a new viewpoint produces a new accumulation with a
complete path sample and a nonblack saved PNG. With the old handler the
restore succeeds but no render report follows, and the test hits its guard.
