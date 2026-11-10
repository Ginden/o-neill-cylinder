import common from './shaders/common.glsl?raw';
import landscape from './shaders/landscape.glsl?raw';
import surface from './shaders/surface.glsl?raw';
import geometry from './shaders/geometry.glsl?raw';
import spectrum from './shaders/spectrum.glsl?raw';
import coefficients from './shaders/coefficients.glsl?raw';
import cache from './shaders/cache.glsl?raw';
import transport from './shaders/transport.glsl?raw';
import atmosphere from './shaders/atmosphere.glsl?raw';
import guides from './shaders/guides.glsl?raw';
import diagnostic from './shaders/diagnostic.glsl?raw';

// Later blocks use earlier definitions. Keep the dependency order shared by
// every consumer; the transport graph still has one pathRadiance call site.
const surfaces='#define BAKED_TERRAIN\n'+common+landscape+surface+geometry;
const spectral=surfaces+spectrum+coefficients;
export const tracerShader=spectral+cache+transport+atmosphere;
export const guideShader=surfaces+guides;
export const diagnosticShader=spectral+diagnostic;
