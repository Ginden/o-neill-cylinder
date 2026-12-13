# fix-22 — A one-finger drag scrolls the page and stops the camera

**Kind:** mobile navigation · **Size:** small · **Hardness:** junior

## Evidence

On the 390 × 844 Chromium layout, start a touch at (185, 350) on the
canvas and move upward six times by 22 CSS pixels before lifting. The
canvas received `pointerdown`, one `pointermove`, then `pointercancel`.
The page scrolled 127 pixels during this gesture. The advertised drag to
look ended almost as soon as it began.

The [canvas styles](../src/style.css) leave `touch-action` at `auto`.
[`Navigation`](../src/render/navigation.ts) captures the pointer and
correctly stops on cancellation, but the browser can still take over a
vertical pan. The current [narrow-screen test](../tests/browser/lab.spec.ts)
checks layout and controls without touch input.

## Proposed fix

Give the interactive canvas an explicit touch gesture policy so a
one-finger drag controls the camera. Preserve a clear way to scroll to the
settings below the view and keep browser zoom usable.

## How to verify

- Use real touch input or Chromium touch emulation on a narrow viewport.
  Vertical and diagonal drags should keep changing the camera through the
  final move without scrolling the document. On release the renderer
  should return to a complete physical image.
- Swipe outside the canvas to reach the controls. Check that a genuine
  cancellation or focus loss releases the camera and mouse drag still works.

## Resolution (2026-12-13)

`#scene` now has `touch-action: pinch-zoom` (`src/style.css`). One-finger
pans on the canvas belong to the page's pointer events, so `Navigation`
keeps its pointer to the end of the drag, while two-finger pinch zoom still
works (`none` would have disabled it). A swipe that starts outside the
canvas, such as on the settings panel, still scrolls the document.

Verification: three browser tests in `tests/browser/lab.spec.ts` (Chromium
touch emulation at 390 × 844, real `Input.dispatchTouchEvent` through CDP,
six moves with a paint between them). The vertical drag (185,350 to
185,218) and the diagonal drag (to 255,230) record zero `pointercancel`
events, the last `pointermove` ends at the final y, `window.scrollY` stays
0, the renderer returns to a `path` image after release and `#sightline`
differs from its value before the drag. A swipe from (195,780) to
(195,500) scrolls the document by more than 50 px. Without the CSS change
both drags fail with one `pointercancel` (expected 0, received 1). Mouse
drag is covered by `refinement.spec.ts` and `convergence.spec.ts`; blur
and cancel handling in `Navigation` is unchanged.
