# CLAUDE.md

This file provides guidance to Claude Code (claude.ai/code) when working with code in this repository.

O'Neill Atmosphere Lab: a browser spectral path tracer (WebGL2 via three.js, no backend) for the light inside a rotating space habitat, with a coarse moist-convection weather model. `README.md` explains the physics, validation numbers and known limits; keep it current when behaviour changes.

## Commands

| Command | Purpose |
| --- | --- |
| `npm run dev` | Vite dev server on 127.0.0.1:5173 |
| `npm run check` | ESLint, vitest unit tests, `tsc`, production build (what CI runs first) |
| `npx vitest run tests/optics.test.ts -t 'name'` | One unit test file / test |
| `npm run test:browser` | Playwright browser tests on SwiftShader (starts or reuses the dev server on 5173) |
| `npx playwright test tests/browser/transport.spec.ts -g 'title'` | One browser test |
| `npm run test:render` | Fast filter/cloud subset of the browser tests |
| `node scripts/profile-gpu.mjs <mode>` | Pass timings, cache scheduling, idle and atlas checks (`compile`, `perf`, `cache`, `idle`, `extra`, `correct`); same environment as benchmark; one GPU renderer at a time |
| `node scripts/benchmark.mjs` | samples/s and UI cadence on a real GPU (see README for env vars) |

Browser tests: CI uses Playwright's bundled headless Chromium (`npx playwright install chromium`); `PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium-browser` uses the system one, which is faster and can hide CI timing problems, so reproduce CI failures with the bundled browser. Don't edit files while they run (Vite hot reload breaks them). For a real GPU in headless Chromium use `--use-angle=gl-egl --ignore-gpu-blocklist --enable-gpu --headless=new`; run one GPU renderer at a time and keep draws bounded.

Remotes: `origin` is a self-hosted Gitea; `github` is the public repository (https://github.com/Ginden/o-neill-cylinder). CI runs on Gitea (`gh` does not work): `tea actions runs list|view|logs <id> --repo nuc/o-neill-cylinder`. `ci.yml` runs check + browser tests; `image.yaml` builds the static `dist/` Docker image.

## Architecture

**Threads.** The main thread (`src/main.ts`, `src/ui/`, `src/render/navigation.ts`) owns the DOM, settings and camera. `RenderClient` (`src/render/client.ts`) sends at most one unacknowledged `state` message to the render worker (`src/render/worker.ts`), which owns WebGL through an OffscreenCanvas, the `HabitatRenderer`, and the weather client. The weather solver and the Mie-table pool run in their own workers. The weather worker prepares majorants and diffusion coefficients from compact optical summaries. Matching weather/optics revisions gate physical passes; pending settings can already update the raster preview. The worker reports every change of sample count, mode, preparation, image size or accumulation; the client mirrors it into `#scene` data attributes and dispatches a `renderstate` event on the canvas.

**One transport shader.** `shader-programs.ts` concatenates GLSL in dependency order (`common`, `landscape`, `surface`, `geometry`, `spectrum`, `coefficients`, `cache`, `transport`, `atmosphere`). The three transport modes (camera, cloud cache, surface atlas) share one `pathRadiance` call. Diagnostics have a separate small program, sharing optical coefficients but no transport. Keep `pathRadiance` at one call site and avoid adding call sites of other large functions (`traceInterior`, `shadowTransmission`, …; these already have multiple sites): the compiler inlines each copy. Use runtime loop counts where appropriate (the legs loop in `directLight`). Measure both cold compile and steady GPU time: sharing the NEE/Sun-hit route query saved 0.46 s of compile but slowed tracing 10%, so that experiment was rejected. Deferring its locals did not fix the slowdown. Inject a changed constant for cold compile measurements; comments are stripped and cached.

**Startup.** The worker constructs the renderer before particle tables arrive (`null` means pending; standalone renderers retain serial generation when the argument is omitted). `compile.ts` submits programs for their actual targets and validates links after completion. Preview, guides/display support and the selected camera program have separate readiness gates; no physical/cache/atlas passes run with missing tables or coefficients. Without `KHR_parallel_shader_compile`, retain first-use compilation. The startup browser test holds tracer, guides and particle work independently. Cold NVIDIA compilation still causes a roughly 3 s GPU-side pause despite short JavaScript tasks; a compiler-only second context did not remove it (see perf-03).

**Frame loop.** `render(interacting)` draws the raster `NavigationPreview` while the camera moves (and 200 ms after), otherwise path-traces in adaptive scissored bands with at most two progressive submissions queued (`gpu-work.ts`). GPU timers or conservative fence elapsed time size bands; small atlas draws share their camera submission and its time budget. Only complete samples are displayed or accumulated. Accumulation is an exact running mean, bounded to a 1/32 weight while weather is live or a cache is warming. Cloud-cache iterations and surface-atlas samples are advanced in bands interleaved with camera bands; the atlas is paid from a budget of camera paths. Preview frames advance cache and atlas bands; scarce slots alternate fairly. The observer clearing applies only to camera paths; both lighting caches see all objects. Camera movement resets accumulation, not the caches; physical setting changes reset everything (`physicalState` in `apply`).

**Light transport (`transport.glsl`).** Spectral: four wavelengths per path (hero + 3 at +100 nm) with spectral MIS; delta/ratio tracking with per-cell majorants; forced single scattering of air on the camera segment. Next-event estimation samples the finite Sun through routes: direct through a window, via one mirror, or via one reflection off the inside of a pane (2D root of ρ·sin(2θ−δ) = R·sin θ, focusing R·cos θ/|R·cos θ − 2t|); paths that hit the Sun along these routes get the matching MIS weight (`paneRatio`/`paneWeight` in `PathState`). Sun hits after a scattering vertex that no route covers (two pane reflections, two mirrors) are omitted on purpose. `paneRouteSources` (`src/optics.ts`) culls the pane search on the CPU.

**Caches (approximations, validated against exact paths).**
- Cloud cache (`cache.ts`, `cache.glsl`, `cache-diffusion.glsl`): cylindrical grid of scattered fluence and flux (P1); camera paths follow two droplet scatterings exactly, then read it; optically deep cells are solved by diffusion.
- Surface light atlas (layout in `geometry.glsl`, 128×192 over the wall and both endcaps): irradiance of light scattered or reflected at least once, per reflectance band relative to sunlight (`SOLAR_BANDS` in `color.ts`). Filled by paths starting on the surfaces, which never read it. Camera paths use at least 25% roulette survival after their first surface and end at their second in the atlas (`uSurfaceCache`). The raster preview shows it plus an analytic direct-sun bake.

Long benchmarks and exact comparisons set `stopWhenConverged:false` in settings. General transport comparisons also set `renderer.material.uniforms.uSurfaceCache.value = false` (the atlas keeps refining) and report no cloud mass (cloud cache off). Surface-cache policy comparisons instead freeze one populated atlas for all variants; `scripts/compare-continuation.mjs` does this and measures per-pixel/block variance with the normal adaptive GPU queue. To validate transport changes, compare exact paths (cache off) with the cached estimator: block means and per-sample variance at real resolution on a GPU.

**Units and conventions.** Geometry is in kilometres; `EPS` is 5 cm. Camera output is CIE XYZ relative to `SOLAR_ILLUMINANCE`. Surface materials are spectra through 680/550/440 nm anchors (`materialSpectrum`). Leave glass along its normal, not the new direction (grazing steps re-hit the pane). Settings ranges and parsing of untrusted links/imports live in `src/ui/controls.ts`.

**Terrain.** The GPU bakes terrain height and land-cover atlases (`preview.ts`, `terrain.glsl`) from `groundHeight` in `common.glsl`. `src/terrain.ts` is a CPU port sampled like the GPU's bilinear atlas (used by the eye-level Ground view); keep the two in sync — a browser test compares them.

**Objects.** `traceInterior` returns the nearest terrain/object distance plus normal/kind/id; terrain normals never query objects. A forced-air estimate must preserve that hit record with its pending distance (`PathState.pendingGeometry`/`pendingId`). Object frames explicitly normalize trig results: software-renderer length error otherwise shifts metre-sized geometry at kilometre-scale coordinates. Keep the independent distance-field fixture in geometry tests separate from occupancy skipping.

**Display and idling.** `PathDisplay` owns filtering, exposure and drawing independently of camera tracing. `DisplayDenoiser` and the light meter use raw history without changing it; `display.glsl` upsamples with clamped Catmull-Rom, then AgX (`tonemap.glsl`) with optional adaptation (`vision.ts`). `ImageConvergence` reduces every pixel's moments asynchronously; reset invalidates old readbacks. Cloud-cache images use the sample-limit fallback, since correlated cache noise invalidates an independent-camera error claim. Live weather keeps rendering. A stopped worker drains pending GPU work on RAF without refinement messages; an incoming state wakes it in the message task. Keep display-only redraws and camera-history resets distinct. Diagnostics never wait for an atlas they do not fill.

## Tests

Unit tests (`tests/*.test.ts`, vitest, node) cover physics, optics, Mie, weather, colour, terrain and navigation. Browser tests (`tests/browser/*.spec.ts`) either drive the app or use `openIsolatedPage` to import modules and compile shaders directly. Wait for observable state, never time windows: `expect.timeout` is 0, the test timeout is only a hang guard, app flows use `untilRender`/`renderReport` (`tests/browser/canvas.ts`), and pixel checks read the worker's image via *Save image* (`savedPixels`). WebGL fences only signal between tasks, so in-page loops must yield (`requestAnimationFrame`/`setTimeout`) between `render()` calls.
