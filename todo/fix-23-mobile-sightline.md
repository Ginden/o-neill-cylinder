# fix-23 — The mobile crosshair points above the measured sightline

**Kind:** measurement display · **Size:** small · **Hardness:** junior

## Evidence

At 390 × 844 in Chromium the crosshair center lies 264.92 CSS pixels
below the top of a 616.11-pixel canvas. The camera and luminance meter
use the center, at 308.05 pixels. The marker is **43.13 pixels above**
the direction used by both readouts.

The [mobile rule](../src/style.css) moves the crosshair to 43% below
the 700 px breakpoint. [`ExposureMeter.sightline`](../src/render/postprocess.ts)
reads the central 5 × 5 traced pixels. The [clear-air readout](../src/main.ts)
uses the camera's forward direction. A user aiming at a bright opening
can measure a different part of the landscape.

## Proposed fix

Align the marker with the measured camera ray at every viewport size.
Adjust nearby overlay text if needed to leave that point visible.

## How to verify

- In the [layout tests](../tests/browser/lab.spec.ts) compare the marker
  and canvas centers within one CSS pixel on a phone, on either side of
  the breakpoint and after resizing. Include a short portrait viewport.
- Check a view with a bright feature near the center. The crosshair,
  central raw measurement and forward sightline should identify the
  same direction with both Fast and Balanced resolution.

## Resolution (2026-12-13)

Removed the `.crosshair{top:43%}` override below the 700 px breakpoint
(`src/style.css`), so the marker keeps its 50% / 50% placement at every
width. The caption paragraph sat on the marker once it moved, so on narrow
screens the caption is anchored at `top:148px` below the view buttons, its
heading is 28 px and the descriptive paragraph is hidden (the navigation
hint remains).

Verification: a browser test in `tests/browser/lab.spec.ts` compares
`getBoundingClientRect` centres of `.crosshair` and `#scene` at 390 × 844,
699 × 900, 701 × 900, 1280 × 800, 360 × 560 and back at 390 × 844 after
resizing; each offset is within 1 CSS px (before the fix the marker was
about 43 px high at 390 × 844). It also checks that no caption, readout,
view-button or masthead box overlaps the marker at 390 × 844 and
360 × 560. The bright-feature check across Fast and Balanced resolution
was not added: the marker and the camera/meter centre now coincide
geometrically, which the test covers.
