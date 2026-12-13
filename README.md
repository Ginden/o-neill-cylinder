# O’Neill Atmosphere Lab

What would daylight look like inside an O’Neill cylinder? This is a browser lab
for that question: a spectral path tracer of sunlight entering a rotating,
sealed habitat through windows and mirrors, scattering in its air, haze and
clouds, plus a coarse weather model that makes those clouds. Everything runs
locally in the browser; there is no backend, CDN or analytics.

Source: [github.com/Ginden/o-neill-cylinder](https://github.com/Ginden/o-neill-cylinder), under the [MIT license](LICENSE).

![Valley view: path-traced farmland, woodland, river and a village inside the cylinder, refined at 256 samples](public/preview.png)

## Quick start

Needs Node.js 26+ and a browser with WebGL 2 and float render targets
(`EXT_color_buffer_float`) and linear float-texture filtering
(`OES_texture_float_linear`); any recent desktop Chrome or Firefox does.

```sh
npm ci
npm run dev        # then open http://127.0.0.1:5173/
```

The navigation preview appears while shaders and particle tables prepare.
Clear air prepares only the aerosol table; the droplet table is prepared when
clouds are first enabled (about 0.2 s with four workers) and kept for later.
Programs compile asynchronously where supported, with progress shown in the
view. Cold compilation can still cause a multi-second driver pause; startup
and image-quality measurements for the new object-height pyramid are pending.
Devices without parallel compilation retain first-use compilation; software
rendering works but is slow.

## Using the lab

**Moving around.** Drag to look, scroll to fly. Click the view, then WASD to
fly, Q/E down/up, arrows to look, Shift to go faster. *Ground* stands you on
the land at eye height (1.7 m): WASD and scroll walk over the terrain, E lifts
you above it and Q sets you back down. *Valley*, *Overlook* and *Axis* are
free-flight viewpoints; the circular arrow recenters.
For a clear view at eye height, *Ground* removes trees and buildings whose
footprints touch a 50 m circle around you. This clearing follows you as you
walk; free-flight views restore the objects.

While you move, a fast raster preview is shown, lit by light the path tracer
has already computed. About 200 ms after you stop, the path tracer takes over
and the image keeps refining as long as the camera stays still.

**The panel.**

| Tab | What it changes |
| --- | --- |
| Habitat | Size, wall gravity, window coverage, terrain, air pressure, temperature, lapse rate |
| Light | Sun direction, mirror deployment and reflectivity, glass absorption, aerosol and droplet size |
| Weather | Clouds on/off, humidity, surface heating, evaporation, wind, simulation speed, seed |
| Display | Atmosphere on/off, quality, adaptive exposure, denoising, diagnostic layers |

*Starting conditions* holds presets (clear daylight, humid afternoon, hazy,
small and giant cylinders, night, vacuum). *Copy link* puts the settings in
the URL; *Export/Import experiment JSON* saves them to a file. Both store
initial conditions and the chosen viewpoint, not evolved weather. *Save image*
exports the canvas without the interface.

**Comparing light levels.** Turn off *Adapt to scene brightness* and keep the
exposure fixed; otherwise the display rescales every view to look similar.
The **sightline luminance** readout is the physical luminance (cd/m²) of the
central pixels before any display processing.

Things worth comparing: air against vacuum, clean against hazy air, ground
against axis views, small against giant cylinders, direct sun against mirror
light, day against night.

**Quality.** *Fast*, *Balanced* (default) and *High* trace at most 0.2, 1 and
4 megapixels and upsample to the screen. All use the same physics.

**Denoising** only affects what is displayed; the light meter and saved
measurements always use the raw estimate. Turn it off in Display to see the
raw sampling noise.

**Automatic stopping** saves power when the camera is still. “Stop when
converged” is enabled in Display by default. The status distinguishes a
settled image from reaching its sample limit; camera and physical setting
changes resume rendering. Disable it for longer measurements. Live weather
keeps rendering. Diagnostic layers are deterministic (each pixel is a fixed
quadrature along its central ray), so one complete image is final until the
camera, image size, layer or field changes.

## Development

| Command | What it does |
| --- | --- |
| `npm run check` | Lint, unit tests (physics, optics, Mie, weather), type check, production build |
| `npm run test:browser` | Playwright tests: shader correctness, estimator checks, interface flows |
| `npm run test:render` | Browser tests tagged `@render`: the cloudy depth guide, the denoiser on noisy fog over hidden geometry and on a material edge (seconds) |
| `npm run preview` | Serve the production build |
| `node scripts/benchmark.mjs` | Measure samples/s, UI cadence and input-to-preview latency (see below) |
| `node scripts/profile-gpu.mjs <mode>` | Pass GPU timings, cold compile and atlas checks; run one renderer at a time (same environment as benchmark) |
| `node scripts/profile-startup.mjs` | Cold NVIDIA/OpenGL startup and pointer-to-completed-preview latency; same GPU environment |
| `node scripts/compare-object-bounds.mjs <git-ref>` | Exact 1280 × 720 image means, variance and GPU timings against baseline shaders |
| `node scripts/benchmark-weather.mjs` | Measure CPU weather steps and cloud-cache coefficient refreshes |

The startup profiler launches Chromium with a private, empty NVIDIA shader
cache and removes it afterward. It leaves production shader text unchanged,
drags until compilation completes, and waits for GPU fences for each preview.
Queued draw counts alone can hide a multi-second stall. Cache isolation is
specific to NVIDIA/OpenGL; the output includes the actual GPU and context.

The GPU profiler accepts `compile`, `perf`, `cache`, `idle`, `extra` and
`correct` modes. `cache --legacy-cache` compares the original cache budget;
`idle` checks stopping and resuming with real paths in a dark scene. Throughput
benchmarks and the glass audit disable automatic stopping.

Browser tests need Chromium: `npx playwright install chromium`, or set
`PLAYWRIGHT_CHROMIUM_EXECUTABLE` to an existing one. They run on SwiftShader
(software WebGL), so they check correctness, not speed. Finish editing before
starting them; hot reload interrupts running tests.

CI (`.github/workflows/ci.yml`) runs `check` and the browser tests on every
push. `image.yaml` builds the `Dockerfile`, a `scratch` image holding only the
static `dist/` build, and pushes it to the registry.

To measure performance on a real GPU, start `npm run dev`, then:

```sh
PLAYWRIGHT_CHROMIUM_EXECUTABLE=/usr/bin/chromium-browser \
  BENCHMARK_GPU_ARGS='--use-angle=gl-egl --ignore-gpu-blocklist --enable-gpu' \
  node scripts/benchmark.mjs
```

Run one renderer at a time: two browsers sharing a GPU measure each other.
The UI benchmark also reports `stateToPreviewMs`, from a sent interaction
state to the first preview report; this excludes time before sending.

The CPU benchmark needs no browser or dev server. It reports medians of three
warmed runs with dry and humid initial conditions, excluding setup and Mie
table generation. `BENCHMARK_SOURCE=/path/to/checkout` measures another checkout
with the same harness. Run comparisons sequentially to avoid CPU contention.
Phase timings split projection, condensation and advection; pressure-product
counts show the conjugate-gradient work. `BENCHMARK_DURATION=1800` also compares
30-minute runs at rotation limits 0.3, 0.5 and 1; use
`BENCHMARK_ROTATIONS=0.3` for a production-only run. The larger limits are
experiments, not production settings.
Its cache timings cover coefficient preparation, not the GPU light solve;
clear air normally skips that work entirely.

To audit glass in a representative view near a land-strip edge, run
`node scripts/audit-glass.mjs` against the dev server. It writes PNGs and raw
luminance statistics to `.local/glass-audit/`: corrected glass, the previous
plate formula, camera-visible pane reflections disabled, and a surface-cache
comparison. The default is 1280 × 720 at 256 samples, fixed exposure, no
denoising or clouds. The first three use exact paths; the last freezes the
surface atlas after 256 samples. `AUDIT_WIDTH`, `AUDIT_HEIGHT`, `AUDIT_SAMPLES`,
`AUDIT_OUTPUT` and `AUDIT_URL` override the run; `AUDIT_SETTINGS` accepts an
exported experiment JSON file. It goes through the same parser as imported
experiments (malformed values fail before rendering), and only its physical
settings are used: the audit always traces Natural light at High quality with
clouds off. The camera stands 6.2 km toward the −z endcap; habitats shorter
than 24 km keep the same fraction of their half-length (−2.07 km in Small
cylinder). The cached variant fails if the atlas stops advancing. JSON includes
the camera and its placement rule, the effective and requested settings, GPU,
block means and per-sample variances. Luminance is
CIE Y relative to `SOLAR_ILLUMINANCE`, before display exposure or tone mapping.

## How it works

### Threads

- The **main thread** runs the interface and navigation only.
- A **render worker** owns WebGL (through an OffscreenCanvas), the light meter
  and the weather client.
- The **weather worker** solves the flow and prepares cloud majorants and
  diffusion coefficients. It receives four optical node rows per particle
  population when sizes change, and transfers prepared arrays with snapshots.
  The render worker applies matching settings and fields together and reuses
  the majorant texture across snapshots. Empty fields skip diffusion work.
- Up to four **Mie workers** compute particle scattering tables when a particle
  size changes.

The GPU queue holds at most two progressive submissions. Band partitions adapt
from GPU timer queries (or conservative submit-to-fence elapsed time), with
pixel floors and a 256-band ceiling. Small atlas draws share their camera
submission and its measured time; cloud-cache bands submit separately.
The worker fills an available slot with a message task and waits 1 ms on a timer
when both slots are occupied. Preview slots alternate fairly between cloud
and surface work if a slow GPU cannot accept both.

### Geometry and light sources

- A cylinder (default radius 4 km, length 24 km) with three land strips and
  three window bands. Windows have 10 m structural rings every 1.5 km.
- **Sunlight** comes from a 0.533° solar disk with a 5772 K blackbody spectrum.
  It enters directly or by way of three finite flat mirrors hinged at one
  end of the window bands. Mirror angles are fixed; moving the Sun does not
  re-aim them.
- **Panes** are thin BK7 glass plates: wavelength-dependent Fresnel reflection
  at both surfaces, repeated internal reflection, adjustable absorption.
  Internal bounces preserve s and p polarization separately; the complete
  plate responses are then averaged for unpolarized incident light.
- **Land**: procedural valleys with a river, road, fields, hedgerows,
  woodland and villages. Trees (ellipsoid crowns) and houses (gabled boxes)
  are real geometry: they cast shadows and block light, not just textures.
  Terrain is marched separately; rays walk occupied 8 m tree cells and 30 m
  house lots, intersecting crowns and roof planes in each object's upright
  3D frame. Hits carry their material, identity and analytic normal into
  transport and the denoiser's guides.
  Terrain height and land cover are baked into GPU atlases of up to 4096².
  A conservative object-height pyramid bounds crowns and roofs, including
  footprints across cell edges and the angular seam. Rays skip space above
  these maxima; it does not replace object intersections or approximate light.
  A second pyramid stores the maximum height and slope of the filtered
  terrain over each cell. The terrain march skips cells it passes above and
  elsewhere bounds each step by the slope, scaled by R/r because ground
  coordinates measure arc length at the wall, without leaving the cell or
  land strip. A fixed slope bound of 1.5 skipped ridges on narrow,
  high-relief strips, where the baked surface reaches 2.6.
- **Materials** are diffuse spectra defined at 440, 550 and 680 nm (assumed,
  not measured). The river is a rough dielectric mirror over dark water.
- **Night**: settlements have 2 cd/m², 2800 K lamps; there are no stars.

Windows can look mirror-like near a land-strip edge. For uncoated glass with
index 1.52 and the default bulk transmission of 0.9, plate reflectance rises
from 7.4% at normal incidence to 14.2% at 60°, 35.1% at 75°, 50.1% at 80° and
70.6% at 85° (angles from the pane normal). Even a weak reflection of sunlit
land can dominate the black space behind the window. Shortening the air
column reduces the blue haze, but leaves the reflected interior visible.
The [Fresnel and thin-dielectric model](https://pbr-book.org/4ed/Reflection_Models/Dielectric_BSDF)
explains this angular dependence; coatings and pane roughness are not modeled.

### Light transport

The renderer is a Monte Carlo path tracer for the radiative-transfer
equation, working in physical units throughout.

- **Spectral.** Each path carries four wavelengths: a random "hero" and three
  companions shifted by 100, 200 and 300 nm. The hero's probabilities steer
  the path; the companions are reweighted with spectral multiple importance
  sampling (as in PBRT-v4). Results go into CIE XYZ.
- **Air** scatters by Rayleigh's law with the measured dispersion of air.
- **Haze and cloud droplets** use full Lorenz–Mie scattering tables for
  lognormal size distributions, including the sharp forward peak.
- **Media** are sampled by delta tracking; shadow rays use ratio tracking.
- **Direct sunlight** is sampled explicitly at every scattering point through
  the actual windows and mirrors (next-event estimation), combined with the
  path's own chance of hitting the Sun by multiple importance sampling.
- **Sunlight reflected by a pane** is sampled the same way. Light entering one
  window and meeting the glass across the habitat is partly reflected back
  inside, a dim second Sun. For each point the reflection points on the
  concave pane are solved in the plane across the axis, and the glass's
  focusing (focal length R·cos θ / 2) sets the reflected Sun's brightness.
  With the Sun off the axis this light can be a tenth of what reaches the
  land; before, paths found it only by chance, as rare, very bright pixels.
- **Single scattering of air** along each camera ray is estimated
  separately, which removes most noise from clear-sky haze.
- **Russian roulette** ends weak paths without changing the expected result.
  Camera paths are never stopped at their first surface (see the surface
  light cache).

### Clouds: the scattered-light cache

Light in a thick cloud scatters hundreds to hundreds of thousands of times
before it leaves, which a path tracer cannot follow interactively. Clouds
therefore use a cache of the light that has already scattered at least once:

- The cache is a cylindrical grid (32 radial × 96 around × 64 along) that is
  finest near the ground and windows. Each cell stores the scattered light's
  intensity at 400, 500, 600 and 700 nm and its net direction of flow.
- **Camera paths** follow two droplet scatterings exactly, then take the
  remaining light from the cache. Direct sunlight is never cached; it is
  always sampled exactly.
- **The cache fills itself.** Each iteration traces a path from every cell,
  64 droplet scatterings long, which ends in the previous cache. Repeating
  this converges to a consistent field. Moving around keeps it; preview
  frames also advance one cache band, so it warms while you walk.
- **Optically deep cloud** (where light travels less than about 200 m between
  direction changes, everywhere in a cell's neighborhood) is solved with the
  diffusion equation instead. Light flows between the two regions through
  partial currents (a Marshak boundary condition).

Unsaturated air has exactly zero condensate and does not activate this cache.
Diffusion passes run only when the weather field contains deep cells.
Coefficient refreshes reuse a 146 KiB lookup table of interpolation indices
and weights between the weather and cylindrical grids. Air coefficients are
computed once per radial layer; only the liquid-water contribution varies
around and along it.

This is an approximation; the fine angular detail of light scattered more
than twice in cloud is lost. It agrees with exact renders (see *Accuracy*)
and makes cloudy scenes about 8× faster per sample.

After a reset (new weather, a changed setting), tracing prioritizes the first
192 cache iterations, about 20 s on the tested RTX 5070. This initial fill
does not guarantee convergence: dense fog can keep changing for hundreds
more iterations. Paused scenes retain the full refresh rate; reducing it
after either 192 or 512 iterations prolonged transients and correlated image
noise in validation. Until settled, clouds can look blotchy. Walking, looking
around and free flight keep both lighting caches.
The observer's clearing affects camera paths, including their shadow rays;
cache and atlas paths see the full landscape. Cached indirect light therefore
includes objects hidden by the clearing, a small geometric approximation.

### Surfaces: the surface light cache

Land that the Sun does not reach directly is lit by sky, endcaps and other
land. A path tracer finds that light by bouncing: with Russian roulette at a
dark field or tree (3–15% reflectance) most samples of such land were zero
and a few were very bright, the colored speckles of dim scenes. Surfaces
therefore use a cache too:

- The **surface light atlas** covers the wall and both endcaps with texels of
  about 200 m. It holds the irradiance of light that has scattered or
  reflected at least once, per reflectance band (680, 550 and 440 nm,
  luminance-weighted), relative to sunlight. Direct sunlight is never cached.
  Endcap rim texels sample their in-disc area, and filtered reads stay inside
  each disc in both the scattered-light atlas and the direct-sun bake.
- **The path tracer fills it** with paths that start on the surfaces
  themselves, in cosine-distributed directions; these paths do not read the
  atlas, so it has no feedback. After a change it takes an eighth of the
  tracing work until 64 samples, and it also fills while you move; then it
  refines with a thirty-second. Moving the camera keeps it, including Ground
  walking.
- **Camera paths** use Russian roulette after their first surface, with at
  least 25% survival. Surviving paths are reweighted to retain energy. At their
  second surface, sunlight is sampled exactly and the rest comes from the
  atlas. Until the atlas has 64 samples, the image is a running average, so
  its early state fades out.
- **The navigation preview** shows it: while the camera moves, a raster view
  of the wall and endcaps replaces the path tracer, with direct sunlight
  baked analytically (without terrain shadows) and all other light from the
  atlas. The glow of the air itself (haze, the sky seen through the windows)
  is missing from the preview.

This is an approximation: light that has bounced twice or more is resolved
at about 200 m, and trees and houses do not cast it. It agrees with exact
path tracing in the mean (see *Accuracy*) and cuts noise per unit of work
1.4–4.5×, most in dim scenes.

### Display

- **Denoising** is an edge-aware à-trous filter (in the style of SVGF). Light
  from visible surfaces is filtered with their texture divided out, and haze
  is filtered separately, so neither smears the other. Depth, normals,
  materials and per-pixel variance stop it at edges.
- **Exposure** adapts to the scene's measured brightness over 0.6 s
  (brightening) to 3 s (darkening). Color fades out below about 5 cd/m², a
  crude stand-in for night vision.
- **Tone mapping** is AgX (Blender/Filament constants): highlights go to
  white like film, neutrals stay neutral, black stays black.
- **Automatic stopping** estimates RMS luminance error from the raw second
  moments every 32 samples after 128 samples, and requires three stable checks
  below 1%. A 2,048-sample limit bounds static refinement after initial cache
  warming. Paused cloud-cache images use that limit rather than interpreting
  correlated cache noise as independent camera noise. “Converged” describes
  display convergence; it does not certify the physical model or lighting
  caches. Display controls and brightness adaptation can redraw a stopped
  image without tracing again.

### Weather

The optical snapshot contains liquid-water density only. It extends the field
one cell beyond the curved wall for filtering, without adding simulated mass.

Simulation speed is a requested maximum. The weather panel reports achieved
simulated seconds per active real second when it falls below 90% of the
request; paused time is excluded. Work requests cover at most 0.3 real seconds
so slow machines do not accumulate an unbounded backlog. Every requested
simulated interval is fully substepped, with no silent substep cap.

`WeatherSolver` is a coarse moist-convection model on a 24 × 24 × 48 grid:

- semi-Lagrangian advection and a pressure projection (incompressible flow),
  using matching divergence and gradient operators with closed wall fluxes;
- buoyancy in the centrifugal gravity field, including vapor and liquid
  water; Coriolis force;
- heating and evaporation from the land strips in a layer about 1.8 cells
  deep along the wall. Each cell is weighted by the land share of the wall it
  spans, so panes supply neither heat nor water. Heating is proportional to
  direct sunlight on the ground beneath the cell. That sunlight follows the
  renderer's routes for the Sun's centre (`routeThroughput()` in
  `src/physics.ts`, `openRoutes` in the shader): a pane, then the exterior path,
  with the hull, endcaps and mirror faces as blockers. Evaporation is a
  constant moist-land source limited by the vapor deficit, so it continues in
  darkness and with zero solar power;
- saturation adjustment that conserves water and moist static energy.

Initial wall humidity sets the vapor partial pressure, e = RH·eₛ(T), giving the
mixing ratio 0.622 e/(p − e). The moist model is dilute: buoyancy is linear in
vapor over a dry-air background. Vapor is therefore limited to 40 g per kg of
dry air (`MAX_VAPOR_MIXING_RATIO`), above the roughly 35 g/kg of the moistest
Earth air. The same limit applies to the initial field, the background
reference and surface evaporation. Where low wall pressure or warm air
exceeds it, the weather panel reports the humidity actually used. At 20 °C
and 23 hPa, below the 23.4 hPa boiling pressure, 78% becomes 5.95%. Without
the limit, that request was 1,454 kg/kg and produced 922 m/s winds.

The pressure solve uses conjugate gradients on a precomputed sparse matrix,
with symmetric Gauss–Seidel preconditioning and the previous solution as its
starting point. Its matrix product and dot product share a traversal. The
projection targets about a 3,160-fold reduction in divergence, bounded to
128 iterations per step; extreme grid
aspect ratios can reach that limit before converging. Fully evaporated parcels
are handled exactly, so unsaturated air does not accumulate numerical cloud water.
Saturated parcels use safeguarded Newton adjustment with the analytic Magnus
derivative and reuse one output parcel across grid cells. The production
rotation timestep stays at 0.3/Ω: larger limits significantly change clouds
and winds in long runs, despite the exact Coriolis rotation.
Advection shares one interpolation stencil across all six transported fields.

Humid air condenses in the colder air near the axis. The *Humid afternoon*
preset therefore grows a central cloud from its initial conditions; it is
not drawn by hand.

### Rotating atmosphere

Spin gives wall gravity, Ω = √(g/R), and the effective height above the wall
is h(r) = (R² − r²)/2R. With a temperature lapse along h, hydrostatic balance
gives the air pressure at every radius (`backgroundAt()` in
`src/physics.ts`). At 1 g, a 4 km radius and the default 20 °C, 6.5 K/km
profile, the axis is at about 798 hPa.

## Accuracy and limits

**Validated:**

- Analytic crowns and houses are checked against known surface points,
  outward normals and an independent distance-field reference, including
  grazing rays, small-cylinder occupancy and the observer clearing. The old
  combined marcher could exhaust its budget near the horizon and shade its
  stopping point as a surface. Increasing that reference budget removes the
  largest before/after differences. At 1280 × 720, 64 exact samples per
  variant, a longer, finer reference agrees with the new Valley estimator
  within 2.58 combined standard errors in every one of 32 blocks; Ground is
  within 1.26. Mean Y differs by −0.026% and −0.0043%, respectively; mean
  per-sample block variance differs by −1.27% and −0.81%. The reference uses
  32,768 steps with finer object stopping. Terrain now has a longer budget,
  skips empty window intervals, and object cells advance across quantized
  boundaries. Browser regressions also cover 79 km axial rays and radial
  rays crossing the axis from a window to opposite land. No clouds or surface
  light cache are used in these comparisons. Runtime optimization remains open.
- Ratio and delta tracking reproduce Beer–Lambert transmittance, per
  wavelength (browser tests).
- Rough water conserves energy and is reciprocal (browser test).
- Glass coefficients agree with an independent explicit s/p internal-ray
  walk over 0–90°, including absorbing and lossless plates. GPU tests also
  check energy conservation and the actual reflection/transmission path
  sampler from both sides, including grazing rays and their geometric offsets.
  Averaging interface reflectances before summing internal bounces used to
  give 37.0% rather than 35.1% reflection at 75° and bulk transmission 0.9.
- A representative edge view at 1280 × 720 and 256 samples on an RTX 5070,
  at the default 4 km radius, with no cloud mass, fixed exposure and no
  denoising: correcting that plate formula lowers whole-image luminance by
  0.93%, and by about 3.2% in a
  window-dominated horizontal band 56–67% down the image. In that band,
  suppressing camera-visible pane reflections removes 66.8% of the light.
  The surface cache at 256 atlas samples agrees with exact paths to 0.12%
  in the image mean, with half the per-sample block variance; 14 of 144 blocks
  differ by more than three estimated standard errors, so agreement in the
  mean does not imply local exactness. Repeating at a 17.5 km radius with
  the other physical defaults gives a 0.53% image-mean correction, 1.4% in
  the same window band, and up to 62% of an 80 × 80-pixel window block's light
  from pane reflections. Its cache image mean differs from exact by −0.03%.
  Reproduce with `scripts/audit-glass.mjs` (set `AUDIT_SETTINGS` to a JSON
  containing `{"radius":17.5}` for the second run). These are representative
  cameras, not reconstructions from screenshots.
- Four-wavelength paths agree with the earlier one-wavelength estimator in
  every image region of clear, hazy, overhead, cloudy and night scenes at 1024
  samples. At one sample per pixel, color error in clear air is 4.5× lower.
- The cloud cache was checked against exact path tracing with no event limit,
  advanced in short bounded steps:
  - extreme fog (96% humidity, 1.8 Mt of water): 405–508 cd/m² against
    418 ± 53 cd/m²; the capped exact renderer showed about 40 cd/m², because
    most light there needs far more than 1024 scattering events;
  - Humid afternoon: within about 10% of the exact camera estimator, at 7.7×
    its speed (12.7 against 1.6 samples/s at 480 × 360);
  - uniform fog of 30/km, without deep cells: converges slowly and noisily,
    3300–4400 cd/m² after two minutes in two runs, against 3495 ± 217 cd/m².
- The surface light cache against exact camera paths at 1280 × 720: image
  means within 0.3% in daylight, Sun at 85° and Sun at −37°, 59°;
  per-sample noise lower by 1.4–2.5× at about 1.9× the cost (including atlas samples). Light bounced twice
  or more differs locally: in the dimmest scene 6% of 20 × 20-pixel blocks
  differ from exact by more than three standard errors.
- Pane reflections: next-event estimation agrees with brute-force sampling of
  the reflected Sun at 16 land points (χ²/n = 1.4, 25 million samples each).
  The reflection points and focusing match a dense fan of reflected rays to
  0.1% (browser test for the GPU solver). Every reflection point is isolated
  exactly (a quartic in tan(θ/2), split at the roots of its derivatives, with
  no trigonometry), including close pairs near the caustic. Weights agree with
  an independent 4096-interval scan to 4 × 10⁻⁵ over 16,000 receivers and disk
  directions, and the reflected direction obeys the law of reflection to 5 µrad.
- Mirror routes: route selection agrees ray by ray with an independent
  one-bounce walk over 16,383 solar-disk directions at mirror offsets 0–30°,
  at a fixed receiver and across the habitat. A route is identified by the
  mirrors its exterior walk meets; comparing the final direction with the Sun
  rejected up to 67% of clear rays after two float reflections.
- The droplet phase function is sampled with its own normalized value as the
  density. Differencing the float32 CDF instead multiplied rare paths' weights
  by about 10⁸, which showed up as fireflies.

**Assumed:** material spectra; constant refractive indices for aerosol (1.50 +
0.01i) and water (1.333); procedural trees and houses; a smooth solar spectrum
without absorption lines or limb darkening.

**Not modeled:** polarization between separate interactions (each plate
handles s/p internally for unpolarized input), atmospheric refraction,
non-spherical aerosols, measured surface reflectance (BRDFs), glass thickness,
stars, rain or ice.

**Numerical limits:** cloud-free paths stop after 64 events and cloud paths
after 1024. Geometry walks have conservative budgets of 4096 terrain steps
and 4096 object steps; very long grazing rays can stop before an actual
surface. The cloud cache approximates high-order scattering in cloud and
the surface light cache light bounced twice or more; sunlight that reaches a
scattering point only after two pane reflections or two mirrors is omitted
(paths would find it only as rare, extremely bright pixels; the Sun's images
seen directly in glass and mirrors remain); weather is a coarse Boussinesq
model, not a climate model. Treat numbers as
illustrations, not habitat predictions.

## Code map

| Path | Contents |
| --- | --- |
| `src/settings.ts` | Parameters and presets |
| `src/physics.ts`, `src/optics.ts` | Hydrostatics, thermodynamics, window, glass and mirror geometry |
| `src/weather/` | Moist solver and its worker |
| `src/render/renderer.ts` | GPU passes: tracing bands, accumulation, cloud cache, surface light cache, display |
| `src/render/path-display.ts` | Display reconstruction, metering, exposure and redraws without tracing |
| `src/render/convergence.ts`, `shaders/convergence.glsl` | Image-error reduction and static-render stopping |
| `src/render/cache.ts` | Cloud cache grid and diffusion coefficients |
| `src/render/shaders/transport.glsl` | The path tracer |
| `src/render/shaders/cache.glsl`, `cache-diffusion.glsl` | Cache lookup and deep-cloud diffusion solve |
| `src/render/shaders/landscape.glsl`, `surface.glsl`, `geometry.glsl` | Terrain, land use, trees, houses, materials, glass |
| `src/render/shaders/denoise.glsl`, `tonemap.glsl` | Display filter and tone mapping |
| `src/render/mie.ts`, `particles.ts` | Mie tables and their workers |
| `src/render/preview.ts` | Raster navigation preview and atlas bakes |
| `src/render/worker.ts`, `client.ts` | Render worker and its main-thread client |
| `src/ui/` | Controls, settings import and model notes |
| `tests/` | Unit tests (`*.test.ts`) and browser tests (`browser/`) |

## References

- PBRT-v4: [volume scattering integrators](https://www.pbr-book.org/4ed/Light_Transport_II_Volume_Rendering/Volume_Scattering_Integrators) (spectral MIS, delta and ratio tracking) and [dielectric BSDF](https://www.pbr-book.org/4ed/Reflection_Models/Dielectric_BSDF).
- Wilkie et al., [Hero Wavelength Spectral Sampling](https://doi.org/10.1111/cgf.12419), 2014.
- Prahl, [Mie scattering algorithms](https://miepython.readthedocs.io/en/stable/07_algorithm.html).
- Wyman, Sloan & Shirley, [CIE XYZ fits](https://jcgt.org/published/0002/02/01/).
- [SCHOTT N-BK7 data](https://media.schott.com/api/public/content/41e799d0bf874807a0bb8e702fbb75b5?v=54856406); [NIST refractive index of air](https://emtoolbox.nist.gov/wavelength/documentation.asp).
- Bruneton & Neyret, [Precomputed Atmospheric Scattering](https://ebruneton.github.io/precomputed_atmospheric_scattering/).
- Reinhard et al., [Photographic Tone Reproduction](https://www-old.cs.utah.edu/docs/techreports/2002/pdf/UUCS-02-001.pdf); Ferwerda et al., [A Model of Visual Adaptation](https://www.graphics.cornell.edu/pubs/1996/FPSG96.pdf).
- [NCAR Community Atmosphere Model](https://www.cesm.ucar.edu/models/atm-cam/docs/description/description.pdf), for context on the weather model's much simpler physics.
