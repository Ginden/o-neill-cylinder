import * as THREE from 'three';
import type { Settings } from '../settings';
import { backgroundAt,rayleighPerKm } from '../physics';
import { mirrorGeometry, paneRouteSources, sunDirection } from '../optics';
import { ParticleTextures } from './particle-textures';
import type { Populations } from './particles';
import { LAMP_RADIANCE_SCALE, SOLAR_ILLUMINANCE } from './solar';
import type { WeatherSnapshot } from '../weather/client';
import { tracerShader } from './shader-programs';
import { SOLAR_BANDS } from './color';
import cacheDiffusion from './shaders/cache-diffusion.glsl?raw';
import { GpuWorkQueue } from './gpu-work';
import { compileScene,prepareCompilation } from './compile';
import { CameraPrograms } from './camera-programs';
import { PathDisplay } from './path-display';
import { ImageConvergence } from './convergence';
import { NavigationPreview } from './preview';
import { terrainAtlasSize } from '../terrain';
import { CACHE_ANGULAR,CACHE_AXIAL,CACHE_RADIAL } from './cache';
import type { CacheOptics } from './cache';

// Droplet scatterings traced exactly before a path ends in the cache. Cache
// paths go further so that each iteration carries light across more cells.
const CAMERA_DROPLETS=2,CACHE_DROPLETS=64;
// Initial cache fill: camera history stays bounded, as for live weather.
// Reaching this counter does not establish physical convergence (perf-02).
const CACHE_WARMUP=192;
// Red-black SOR sweeps of the deep-cloud diffusion solve per cache iteration.
const DIFFUSION_SWEEPS=16,DIFFUSION_RELAXATION=1.8;
// Initial partition before timing feedback sizes each cache band. Camera
// paths pay a separate cache-path budget, independent of these band sizes.
const CACHE_BANDS=8;
// Light that has scattered or reflected at least once, on the wall and endcaps
// (atlas layout in geometry.glsl): camera paths read it at their second
// surface, and the raster preview shows it. It varies slowly: about 200 m
// texels, 24576 paths per sample, traced in timed bands (initially 3072
// paths). Atlas draws share their camera submission and its time budget. Path tracing spends
// an eighth of its paths on it until SURFACE_FILL samples, then a
// thirty-second; navigation frames add a band each until then. Until filled,
// camera history is a bounded running average. Static scenes stop refining at
// SURFACE_SAMPLES; live weather keeps a running average.
const SURFACE_WIDTH=128,SURFACE_HEIGHT=192,SURFACE_BANDS=8;
const SURFACE_FILL=64,SURFACE_SAMPLES=4096,SURFACE_WINDOW=16;

export class HabitatRenderer {
  readonly camera = new THREE.PerspectiveCamera(70, 1, 0.001, 200);
  readonly renderer: THREE.WebGLRenderer;
  private readonly cameraPrograms:CameraPrograms;
  private get scene() {return this.cameraPrograms.scene;}
  private readonly screenCamera = new THREE.Camera();
  private weather: THREE.Data3DTexture;
  private cloudBounds: THREE.Data3DTexture;
  private readonly particles=new ParticleTextures();
  private readonly material: THREE.ShaderMaterial;
  private readonly display:PathDisplay;
  private readonly convergence:ImageConvergence;
  private readonly targets = [0,1].map(() => new THREE.WebGLRenderTarget(1,1,{count:2,type:THREE.FloatType,depthBuffer:false,stencilBuffer:false}));
  private targetIndex=0;
  private band=0;
  private bands=1;
  get sampleInProgress() { return this.band>0; }
  get stopReason() {
    return this.settings.stopWhenConverged && !this.liveWeather && this.mode==='path' && !this.band
      ? this.diagnosticComplete ? 'complete' : this.convergence.reason : null;
  }
  /** Diagnostic layers evaluate each pixel at its centre with fixed quadrature
   * and read no random sample or history: one complete image is final for its
   * camera, resolution, layer and field (all of which reset accumulation). */
  private diagnosticComplete=false;
  get canSubmitGpuWork() {return this.stopReason===null && this.work.available>0;}
  private readonly previousCamera = new THREE.Matrix4();
  private physicalState='';
  private terrainState='';
  private readonly preview:NavigationPreview;
  private get denoiser() {return this.display.denoiser;}
  private get guideTarget() {return this.cameraPrograms.guideTarget;}
  private get guideScene() {return this.cameraPrograms.guideScene;}
  get guideMaterial() {return this.cameraPrograms.guideMaterial;}
  private guidesDirty=true;
  private get exposureMeter() {return this.display.meter;}
  private lastMovement=0;
  private readonly work:GpuWorkQueue;
  private cacheBands=CACHE_BANDS;
  private surfaceBands=SURFACE_BANDS;
  private cacheBudget=0;
  /** Increments whenever accumulated samples are discarded. */
  accumulation=0;
  private weatherRevision=-1;
  private liveWeather=false;
  private cloudMass=0;
  private historySamples=0;
  private readonly cacheTargets=[0,1].map(()=>new THREE.WebGLRenderTarget(CACHE_ANGULAR,CACHE_RADIAL*CACHE_AXIAL,
    {count:2,type:THREE.FloatType,depthBuffer:false,stencilBuffer:false,minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter}));
  private cacheIndex=0;
  private cacheIteration=0;
  private cacheBand=0;
  // Diffusion coefficient (signed: positive in deep cells) and absorption per cache cell.
  private readonly diffusionTextures=[0,1].map(()=>{
    const texture=new THREE.DataTexture(new Float32Array(CACHE_ANGULAR*CACHE_RADIAL*CACHE_AXIAL*4).fill(-1),CACHE_ANGULAR,CACHE_RADIAL*CACHE_AXIAL,THREE.RGBAFormat,THREE.FloatType);
    texture.needsUpdate=true;return texture;
  });
  private readonly diffusionMaterial:THREE.ShaderMaterial;
  private readonly diffusionScene=new THREE.Scene();
  private weatherTransport?:WeatherSnapshot['transport'];
  private diffusionDirty=true;
  private deepCloud=false;
  // Two float attachments like the camera and cache targets, of which only the
  // first is used: a pipeline per attachment layout would compile the tracer
  // again (2–3 s on SwiftShader).
  private readonly surfaceTargets=[0,1].map(()=>new THREE.WebGLRenderTarget(SURFACE_WIDTH,SURFACE_HEIGHT,
    {count:2,type:THREE.FloatType,wrapS:THREE.RepeatWrapping,depthBuffer:false,stencilBuffer:false}));
  private surfaceIndex=0;
  private surfaceBand=0;
  private surfaceSample=0;
  private surfaceHistory=0;
  private surfaceBudget=0;
  transportOptics!:CacheOptics;
  private settings:Settings;
  private previewReady=true;
  private supportReady=true;
  /** The worker holds physical passes until matching weather coefficients arrive. */
  transportReady=true;
  get preparing():'shaders'|'atmosphere'|null {
    return !this.previewReady || !this.supportReady || !this.cameraPrograms.ready(this.material.uniforms.uDiagnostic.value===0)
      ? 'shaders' : !this.particles.ready || !this.transportReady ? 'atmosphere' : null;
  }
  mode:'preview'|'path'='preview';
  samples=0;
  raySize='';
  /** The drawing buffer holds a completed preview or path image of the current
   * size. Resizing clears it; exporting before the first draw saves black. */
  presentable=false;
  private readonly geometry = new THREE.PlaneGeometry(2, 2);

  constructor(readonly canvas: HTMLCanvasElement | OffscreenCanvas, settings: Settings, populations?: Populations|null) {
    this.renderer = new THREE.WebGLRenderer({ canvas, antialias: false, preserveDrawingBuffer: true });
    this.renderer.outputColorSpace = THREE.LinearSRGBColorSpace;
    if (!this.renderer.extensions.has('EXT_color_buffer_float')) throw new Error('Floating-point render targets are required for physical light accumulation.');
    if (!this.renderer.extensions.has('OES_texture_float_linear')) throw new Error('Linear filtering of floating-point textures is required for physical light transport.');
    this.work=new GpuWorkQueue(this.renderer.getContext() as WebGL2RenderingContext);
    this.weather = new THREE.Data3DTexture(new Float32Array(1), 1, 1, 1);
    this.weather.format=THREE.RedFormat;
    this.configureTexture(this.weather);
    this.cloudBounds = new THREE.Data3DTexture(new Float32Array(8),2,2,2);
    this.cloudBounds.format=THREE.RedFormat;
    this.configureTexture(this.cloudBounds);
    this.material = new THREE.ShaderMaterial({
      glslVersion: THREE.GLSL3,
      depthTest: false, depthWrite: false,
      vertexShader: 'void main() { gl_Position = vec4(position.xy, 0.0, 1.0); }',
      fragmentShader: tracerShader,
      uniforms: {
        uRadius: { value: settings.radius }, uLength: { value: settings.length },
        uGravity: { value: settings.gravity }, uPressure: { value: settings.pressure },
        uTemperature: { value: settings.temperature + 273.15 }, uLapse: { value: settings.lapseRate },
        uWindowFraction: { value: settings.windowFraction },
        uWindowTransmission: { value: settings.windowTransmission },
        uTerrainHeight: { value: settings.terrainHeight }, uAerosol: { value: settings.aerosol },
        uTerrain:{value:null},uAnchorTerrain:{value:null},uCachedTerrain:{value:true},uNormalSamples:{value:4},uLandCover:{value:null},uLandUse:{value:true},
        uObjectClearing:{value:new THREE.Vector3()},
        uSolarPower: { value: settings.solarPower },
        uAerosolPhase:{value:this.particles.textures[0]},uCloudPhase:{value:this.particles.textures[1]},
        uAerosolScale:{value:1},uReferenceIlluminance:{value:SOLAR_ILLUMINANCE},uLampScale:{value:LAMP_RADIANCE_SCALE},
        uSun: {value: new THREE.Vector3()},uMirrorCount:{value:0},
        uMirrorCenter:{value:Array.from({length:3},()=>new THREE.Vector3())},
        uMirrorNormal:{value:Array.from({length:3},()=>new THREE.Vector3())},
        uMirrorAcross:{value:Array.from({length:3},()=>new THREE.Vector3())},
        uMirrorAlong:{value:Array.from({length:3},()=>new THREE.Vector3())},
        uMirrorSize:{value:new THREE.Vector2()},uMirrorReflectivity:{value:settings.mirrorReflectivity},
        uAirMajorant:{value:0},uCloudMajorant:{value:this.cloudBounds},
        uAtmosphere: { value: settings.atmosphere }, uClouds: { value: settings.clouds },
        uWeather: { value: this.weather }, uInverseProjection: { value: this.camera.projectionMatrixInverse },
        uCameraMatrix: { value: this.camera.matrixWorld }, uCameraPosition: { value: this.camera.position },
        uResolution: { value: new THREE.Vector2(1, 1) }, uSteps: { value: 56 },
        uDiagnostic: { value: 0 }, uSample:{value:0},uHistory:{value:0},uPrevious:{value:this.targets[0].textures[0]},uPreviousHaze:{value:this.targets[0].textures[1]},
        uDropletLimit:{value:0},uCachePass:{value:false},uCacheIteration:{value:0},uCacheBlend:{value:1},uCloudAsymmetry:{value:0.86},
        uCacheFluence:{value:this.cacheTargets[0].textures[0]},uCacheFlux:{value:this.cacheTargets[0].textures[1]},uCacheDiffusion:{value:this.diffusionTextures[0]},
        uSurfacePass:{value:false},uPreviousSurface:{value:this.surfaceTargets[0].textures[0]},uSurfaceSample:{value:0},uSurfaceHistory:{value:0},
        uSolarBands:{value:SOLAR_BANDS},uSurfaceLight:{value:this.surfaceTargets[0].textures[0]},uSurfaceCache:{value:true},uPaneSources:{value:new THREE.Vector4()}
      }
    });
    this.cameraPrograms=new CameraPrograms(this.material,this.geometry);
    this.display=new PathDisplay(this.geometry);this.convergence=new ImageConvergence(this.geometry);
    this.preview=new NavigationPreview(this.material.uniforms,this.geometry);
    this.material.uniforms.uTerrain.value=this.preview.terrain.texture;
    this.material.uniforms.uAnchorTerrain.value=this.preview.anchors.texture;
    this.material.uniforms.uLandCover.value=this.preview.cover.texture;
    this.diffusionMaterial=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,
      vertexShader:'void main(){gl_Position=vec4(position.xy,0.0,1.0);}',fragmentShader:cacheDiffusion,
      uniforms:{uFluence:{value:null},uFlux:{value:null},uDiffusion:{value:this.diffusionTextures[0]},uAbsorption:{value:this.diffusionTextures[1]},
        uRadius:{value:settings.radius},uLength:{value:settings.length},uColor:{value:0},uRelaxation:{value:DIFFUSION_RELAXATION}}});
    this.diffusionScene.add(new THREE.Mesh(this.geometry,this.diffusionMaterial));
    this.settings=settings;
    this.apply(settings,populations);
  }

  /** The worker starts compilation before particle tables arrive. Controlled
   * renderers may still compile on first use, including shader experiments. */
  async compile() {
    // compileScene validates failures after completion; avoid three.js reading
    // every successful shader/program log again on its first draw.
    if (!prepareCompilation(this.renderer)) return;
    this.previewReady=false;this.supportReady=false;
    const preview=this.preview.compile(this.renderer,this.camera).then(()=>{this.previewReady=true;});
    const bounds=Promise.all([this.preview.objectBounds.compile(this.renderer),this.preview.terrainBounds.compile(this.renderer)]);
    await Promise.all([preview,bounds]);
    // Let the already scheduled worker frame submit its first preview before
    // the heavier programs enter the driver's compilation queue.
    await new Promise<void>(resolve=>requestAnimationFrame(()=>resolve()));
    // Submit small display programs before the long tracer, so they don't
    // start compiling only after its first sample.
    const display=this.display.compile(this.renderer),convergence=this.convergence.compile(this.renderer);
    const diffusion=compileScene(this.renderer,this.diffusionScene,this.screenCamera,this.cacheTargets[0]);
    const guides=compileScene(this.renderer,this.guideScene,this.screenCamera,this.guideTarget);
    const tracer=this.cameraPrograms.compile(this.renderer,this.screenCamera,this.targets[0]);
    const support=Promise.all([display,convergence,diffusion,guides,bounds]).then(()=>{this.supportReady=true;});
    await Promise.all([preview,support,tracer]);
  }

  private configureTexture(texture: THREE.Data3DTexture) {
    texture.type = THREE.FloatType;
    texture.minFilter = THREE.LinearFilter;
    texture.magFilter = THREE.LinearFilter;
    texture.unpackAlignment = 1;
    texture.needsUpdate = true;
  }

  setWeather(snapshot: WeatherSnapshot) {
    if (this.convergence.reason || this.diagnosticComplete) this.resetAccumulation();
    this.cloudMass=snapshot.stats.cloudMass;
    this.material.uniforms.uClouds.value=this.settings.clouds && this.cloudMass>0;
    this.updateBands(this.targets[0].width,this.targets[0].height);
    const [x,y,z] = snapshot.dimensions;
    if (this.weather.image.width !== x || this.weather.image.height !== y || this.weather.image.depth !== z) {
      this.weather.dispose();
      this.weather = new THREE.Data3DTexture(snapshot.data, x, y, z);
      this.weather.format=THREE.RedFormat;
      this.configureTexture(this.weather);
      this.material.uniforms.uWeather.value = this.weather;
    } else {
      this.weather.image.data = snapshot.data;
      this.weather.needsUpdate = true;
    }
    this.updateCloudBounds(snapshot.transport.majorants,snapshot.dimensions);
    this.weatherTransport=snapshot.transport;
    this.diffusionDirty=true;
    this.guidesDirty=true;
    // Live snapshots of the same run keep the cache as a warm start.
    if (snapshot.revision!==this.weatherRevision) this.resetCache();
    if (this.settings.clouds && snapshot.revision!==this.weatherRevision) {this.resetAccumulation();this.resetSurface();}
    this.weatherRevision=snapshot.revision;
  }

  private updateCloudBounds(data:Float32Array,[x,y,z]:readonly [number,number,number]) {
    const image=this.cloudBounds.image;
    if (image.width!==x+1 || image.height!==y+1 || image.depth!==z+1) {
      this.cloudBounds.dispose();
      this.cloudBounds=new THREE.Data3DTexture(data,x+1,y+1,z+1);
      this.cloudBounds.format=THREE.RedFormat;this.configureTexture(this.cloudBounds);
      this.material.uniforms.uCloudMajorant.value=this.cloudBounds;
    } else {image.data=data;this.cloudBounds.needsUpdate=true;}
  }

  apply(s: Settings, preparedPopulations?: Populations|null) {
    const u = this.material.uniforms;
    const liveWeather=s.clouds && !s.paused && s.pressure>0;
    // Retain the live estimate as a bounded warm start when pausing. Its weight
    // decays as the frozen field converges; the spectral sequence never rewinds.
    if (this.liveWeather!==liveWeather) {this.band=0;this.convergence.reset();}
    if (this.settings.stopWhenConverged!==s.stopWhenConverged) this.convergence.reset();
    this.liveWeather=liveWeather;
    this.particles.apply(s,preparedPopulations);
    const particleState=this.particles.key;
    u.uAerosolPhase.value=this.particles.textures[0];u.uCloudPhase.value=this.particles.textures[1];
    u.uAerosolScale.value=this.particles.aerosolScale;u.uCloudAsymmetry.value=this.particles.cloudAsymmetry;
    if (this.particles.ready) this.transportOptics=this.particles.optics;
    const scalar = {
      uRadius: s.radius, uLength: s.length, uGravity: s.gravity, uPressure: s.pressure,
      uTemperature: s.temperature + 273.15, uLapse: s.lapseRate,
      uWindowFraction: s.windowFraction, uWindowTransmission: s.windowTransmission,
      uTerrainHeight: s.terrainHeight, uAerosol: s.aerosol,
      uSolarPower: s.solarPower,uMirrorReflectivity:s.mirrorReflectivity,
      uAtmosphere: s.atmosphere, uClouds: s.clouds
    };
    for (const [name, value] of Object.entries(scalar)) u[name].value = value;
    u.uClouds.value=s.clouds && this.cloudMass>0;
    this.updateBands(this.targets[0].width,this.targets[0].height);
    u.uSun.value.set(...sunDirection(s));
    const panels=mirrorGeometry(s);
    panels.forEach((panel,i)=>{
      for (const [name,key] of [['uMirrorCenter','center'],['uMirrorNormal','normal'],['uMirrorAcross','across'],['uMirrorAlong','along']] as const) {
        u[name].value[i].set(...panel[key]);
      }
    });
    u.uMirrorSize.value.set(panels[0].halfWidth,panels[0].halfLength);
    u.uMirrorCount.value=s.lightMode==='mirrors' ? 3 : 0;
    u.uPaneSources.value.fromArray(paneRouteSources(s).map(Number));
    const density=Math.max(...[0,s.radius].map(r=>{
      const b=backgroundAt(r,s);return b.pressure/101325*288.15/b.temperature;
    }));
    u.uAirMajorant.value=(0.063+s.aerosol*this.particles.aerosolExtinction)*density*1.0001;
    u.uSteps.value = { fast: 28, balanced: 56, high: 112 }[s.quality];
    u.uDiagnostic.value = ['natural', 'transmission', 'density', 'cloud'].indexOf(s.diagnostic);
    this.display.apply(s);
    const terrainState=JSON.stringify([s.radius,s.length,s.terrainHeight,s.windowFraction,s.quality]);
    if (terrainState!==this.terrainState) this.preview.resizeAtlas(...terrainAtlasSize(s));
    const physicalState=JSON.stringify([scalar,particleState,s.sunAzimuth,s.sunElevation,s.mirrorTilt,s.lightMode,s.quality,s.diagnostic]);
    this.preview.invalidate(terrainState!==this.terrainState,physicalState!==this.physicalState);
    this.terrainState=terrainState;
    this.settings=s;
    if (physicalState!==this.physicalState) {
      this.resetAccumulation();this.resetCache();this.resetSurface();this.physicalState=physicalState;
      this.diffusionMaterial.uniforms.uRadius.value=s.radius;this.diffusionMaterial.uniforms.uLength.value=s.length;
      this.diffusionDirty=true;
    }
  }

  /** Only attach the prepared arrays; coefficient construction stays on the
   * weather worker, outside the render worker's frame and input loop. */
  private updateDiffusion() {
    this.diffusionDirty=false;
    const transport=this.weatherTransport;
    this.deepCloud=transport?.deep ?? false;
    if (!transport?.diffusion) return;
    this.diffusionTextures[0].image.data=transport.diffusion;this.diffusionTextures[1].image.data=transport.absorption!;
    for (const texture of this.diffusionTextures) texture.needsUpdate=true;
  }

  private resetAccumulation() {this.diagnosticComplete=false;this.samples=0;this.historySamples=0;this.band=0;this.convergence.reset();this.exposureMeter.invalidate();this.guidesDirty=true;this.accumulation++;}

  /** The cache holds only scattered light from clouds. */
  private get cacheActive() {
    const u=this.material.uniforms;
    return u.uClouds.value && u.uAtmosphere.value && u.uPressure.value>0 && this.cloudMass>0 && u.uDiagnostic.value===0;
  }

  private resetCache() {
    this.cacheIteration=0;this.cacheBand=0;this.cacheBudget=0;
    this.clearTargets(this.cacheTargets);
  }

  /** The preview shows no scattered light from earlier settings. */
  private resetSurface() {
    this.surfaceSample=0;this.surfaceHistory=0;this.surfaceBand=0;
    this.clearTargets(this.surfaceTargets);
  }

  private updateObjectClearing() {
    const p=this.camera.position,clearing=this.material.uniforms.uObjectClearing.value;
    const walking=this.settings.view==='ground';
    const angle=(Math.atan2(p.y,p.x)+Math.PI*1.5)%(2*Math.PI);
    const x=walking ? angle*this.settings.radius : 0,y=walking ? p.z : 0,radius=walking ? 0.05 : 0;
    if (clearing.x===x && clearing.y===y && clearing.z===radius) return;
    clearing.set(x,y,radius);this.resetAccumulation();
    // Cache and atlas paths see all objects, so walking only resets the image.
  }

  private clearTargets(targets:THREE.WebGLRenderTarget[]) {
    const color=this.renderer.getClearColor(new THREE.Color()),alpha=this.renderer.getClearAlpha();
    this.renderer.setClearColor(0x000000,0);
    for (const target of targets) {this.renderer.setRenderTarget(target);this.renderer.clear(true,false,false);}
    this.renderer.setRenderTarget(null);this.renderer.setClearColor(color,alpha);
  }

  /** Traces one band of the current cache iteration; the camera keeps reading
   * the previous complete cache until every band is done. */
  private advanceCache() {
    if (!this.cacheBand) this.cacheBands=this.work.cache.count(CACHE_ANGULAR,CACHE_RADIAL*CACHE_AXIAL);
    const u=this.material.uniforms;
    const source=this.cacheTargets[this.cacheIndex],target=this.cacheTargets[1-this.cacheIndex];
    const rows=CACHE_RADIAL*CACHE_AXIAL;
    const bottom=Math.floor(this.cacheBand*rows/this.cacheBands),top=Math.floor((this.cacheBand+1)*rows/this.cacheBands);
    u.uCachePass.value=true;u.uDropletLimit.value=CACHE_DROPLETS;
    u.uCacheIteration.value=this.cacheIteration;
    // The first iterations replace the cache, filling it quickly; damping
    // slows the fixed-point iteration as much as it averages noise. Then a
    // running average smooths noise, more strongly once warm, following live weather.
    u.uCacheBlend.value=this.cacheIteration<32 ? 1 : this.cacheIteration<CACHE_WARMUP ? 1/4 : 1/32;
    u.uCacheFluence.value=source.textures[0];u.uCacheFlux.value=source.textures[1];
    target.scissorTest=true;target.scissor.set(0,bottom,CACHE_ANGULAR,top-bottom);
    this.renderer.setRenderTarget(target);this.renderer.render(this.scene,this.screenCamera);
    target.scissorTest=false;
    u.uCachePass.value=false;
    if (++this.cacheBand<this.cacheBands) return;
    this.cacheBand=0;
    this.cacheIndex=1-this.cacheIndex;this.cacheIteration++;
    // Deep cloud follows the diffusion solve, with transport cells as its boundary.
    const d=this.diffusionMaterial.uniforms;
    for (let pass=0;this.deepCloud && pass<DIFFUSION_SWEEPS*2;pass++) {
      const from=this.cacheTargets[this.cacheIndex],to=this.cacheTargets[1-this.cacheIndex];
      d.uFluence.value=from.textures[0];d.uFlux.value=from.textures[1];d.uColor.value=pass%2;
      this.renderer.setRenderTarget(to);this.renderer.render(this.diffusionScene,this.screenCamera);
      this.cacheIndex=1-this.cacheIndex;
    }
    const current=this.cacheTargets[this.cacheIndex];
    u.uCacheFluence.value=current.textures[0];u.uCacheFlux.value=current.textures[1];
  }

  /** Traces one band of the next sample of the preview's surface light; the
   * preview keeps the previous complete sample until every band is done. */
  private advanceSurface(cacheActive:boolean,bounded:boolean) {
    if (!bounded && this.surfaceHistory>=SURFACE_SAMPLES) return;
    if (!this.surfaceBand) this.surfaceBands=this.work.surface.count(SURFACE_WIDTH,SURFACE_HEIGHT);
    const u=this.material.uniforms;
    const target=this.surfaceTargets[1-this.surfaceIndex];
    const bottom=Math.floor(this.surfaceBand*SURFACE_HEIGHT/this.surfaceBands),top=Math.floor((this.surfaceBand+1)*SURFACE_HEIGHT/this.surfaceBands);
    const history=bounded ? Math.min(this.surfaceHistory,SURFACE_WINDOW-1) : this.surfaceHistory;
    u.uSurfacePass.value=true;u.uDropletLimit.value=cacheActive ? CAMERA_DROPLETS : 0;
    u.uSurfaceSample.value=this.surfaceSample;u.uSurfaceHistory.value=history;
    u.uPreviousSurface.value=this.surfaceTargets[this.surfaceIndex].textures[0];
    target.scissorTest=true;target.scissor.set(0,bottom,SURFACE_WIDTH,top-bottom);
    this.renderer.setRenderTarget(target);this.renderer.render(this.scene,this.screenCamera);
    target.scissorTest=false;
    this.renderer.setRenderTarget(null);u.uSurfacePass.value=false;
    if (++this.surfaceBand<this.surfaceBands) return;
    this.surfaceBand=0;this.surfaceIndex=1-this.surfaceIndex;
    this.surfaceHistory=history+1;this.surfaceSample++;
    u.uSurfaceLight.value=this.surfaceTargets[this.surfaceIndex].textures[0];
  }

  private updateBands(width:number,height:number) {
    const bands=this.work.camera.count(width,height);
    if (bands!==this.bands) {this.bands=bands;this.band=0;}
  }
  private cachePaths() {
    if (!this.cacheBand) this.cacheBands=this.work.cache.count(CACHE_ANGULAR,CACHE_RADIAL*CACHE_AXIAL);
    return CACHE_ANGULAR*(Math.floor((this.cacheBand+1)*CACHE_RADIAL*CACHE_AXIAL/this.cacheBands)-Math.floor(this.cacheBand*CACHE_RADIAL*CACHE_AXIAL/this.cacheBands));
  }
  private surfacePaths() {
    if (!this.surfaceBand) this.surfaceBands=this.work.surface.count(SURFACE_WIDTH,SURFACE_HEIGHT);
    return SURFACE_WIDTH*(Math.floor((this.surfaceBand+1)*SURFACE_HEIGHT/this.surfaceBands)-Math.floor(this.surfaceBand*SURFACE_HEIGHT/this.surfaceBands));
  }

  resize(width: number, height: number, quality: Settings['quality'], pixelRatio=globalThis.devicePixelRatio ?? 1) {
    const scale = { fast: 0.5, balanced: 1, high: 1 }[quality];
    this.renderer.setPixelRatio(Math.min(pixelRatio, 1.5));
    this.renderer.setSize(width, height, false);
    this.camera.aspect = width / height;
    this.camera.updateProjectionMatrix();
    const size=this.renderer.getDrawingBufferSize(new THREE.Vector2());
    this.display.resize(size.x,size.y);
    const budget={fast:196608,balanced:1048576,high:4194304}[quality];
    const reduction=Math.min(1,Math.sqrt(budget/(size.x*size.y*scale*scale)));
    const x=Math.max(16,Math.floor(size.x*scale*reduction)),y=Math.max(16,Math.floor(size.y*scale*reduction));
    this.updateBands(x,y);
    this.material.uniforms.uResolution.value.set(x,y);
    for (const target of this.targets) target.setSize(x,y);
    this.guideTarget.setSize(x,y);this.denoiser.resize(x,y);
    this.resetAccumulation();this.raySize=`${x}×${y}`;
    // setSize reallocates (and clears) the drawing buffer even at an unchanged ray size.
    this.presentable=false;
  }

  render(interacting=false) {
    const now=performance.now();
    const exposure=this.display.update(now);
    this.camera.updateMatrixWorld();
    const changed=!this.camera.matrixWorld.equals(this.previousCamera);
    if (changed || (interacting && this.convergence.reason)) {
      this.resetAccumulation();this.previousCamera.copy(this.camera.matrixWorld);
    }
    if(changed || interacting) this.lastMovement=performance.now();
    this.work.poll();
    if (!this.work.available) return false;
    if (!this.previewReady) {this.mode='preview';return false;}
    this.updateObjectClearing();
    this.preview.prepare(this.renderer);
    const natural=this.material.uniforms.uDiagnostic.value===0;
    this.cameraPrograms.use(natural);
    const physicalReady=this.supportReady && this.cameraPrograms.ready(natural) && this.particles.ready && this.transportReady;
    // Only a physical draw can finish a partial sample, and the worker installs
    // fields and readiness only between samples: a restart that withdraws
    // transport would otherwise wait for itself. The partial bands describe
    // the withdrawn inputs, so they are discarded.
    if (!physicalReady) this.band=0;
    this.mode=interacting || !physicalReady || performance.now()-this.lastMovement<200 ? 'preview' : 'path';
    const cacheActive=this.cacheActive;
    // Live weather, and a warming cache, change what paths return: their
    // estimates are bounded running averages; static scenes use the exact mean.
    const bounded=this.liveWeather || (cacheActive && this.cacheIteration<CACHE_WARMUP);
    if(this.mode==='preview') {
      this.preview.render(this.renderer,this.camera,exposure,this.settings.adaptiveExposure);this.presentable=true;
      if (!physicalReady) {this.work.preview(null,null);return true;}
      if (cacheActive && this.diffusionDirty) this.updateDiffusion();
      this.work.preview(cacheActive ? {pixels:this.cachePaths(),draw:()=>this.advanceCache()} : null,
        natural && this.surfaceSample<SURFACE_FILL ? {pixels:this.surfacePaths(),draw:()=>this.advanceSurface(cacheActive,bounded)} : null);
      return true;
    }
    if (this.stopReason) {
      // A stopped image is metered once when adaptation needs it (a busy meter retries next frame).
      if (this.display.dirty || (this.display.needsMeter && this.historySamples>0)) this.work.submit('preview',1,()=>{this.display.show(this.renderer,this.targets[this.targetIndex],this.guideTarget,this.historySamples);this.presentable=true;});
      return false;
    }
    // Budgets count paths, independently of image size and adaptive band size.
    if (cacheActive && this.cacheBudget>=this.cachePaths()) {
      const paths=this.cachePaths();this.cacheBudget-=paths;
      if (this.diffusionDirty) this.updateDiffusion();
      this.work.submit('cache',paths,()=>this.advanceCache());return false;
    }
    if (!this.band && this.targets[0].width*this.targets[0].height>4096)
      this.updateBands(this.targets[0].width,this.targets[0].height);
    let complete=false;
    this.work.submit('camera',this.targets[0].width*(Math.floor((this.band+1)*this.targets[0].height/this.bands)-Math.floor(this.band*this.targets[0].height/this.bands)),()=>{
      const previous=this.targets[this.targetIndex];
      const target=this.targets[1-this.targetIndex];
      const bottom=Math.floor(this.band*target.height/this.bands);
      const top=Math.floor((this.band+1)*target.height/this.bands);
      // Keep individual GPU submissions small enough for input and compositing.
      // Only complete samples become visible or participate in accumulation.
      for (const output of [target,this.guideTarget]) {
        output.scissorTest=true;output.scissor.set(0,bottom,target.width,top-bottom);
      }
      if(this.guidesDirty && natural) {
        this.renderer.setRenderTarget(this.guideTarget);this.renderer.render(this.guideScene,this.screenCamera);
      }
      this.material.uniforms.uDropletLimit.value=cacheActive ? CAMERA_DROPLETS : 0;
      this.material.uniforms.uSample.value=this.samples;
      // Keep the spectral sequence advancing after the temporal weight saturates.
      // A 1/32 update weight smooths live weather and a warming cache.
      const warming=bounded || (natural && this.material.uniforms.uSurfaceCache.value && this.surfaceSample<SURFACE_FILL);
      const history=warming ? Math.min(this.historySamples,31) : this.historySamples;
      this.material.uniforms.uHistory.value=history;
      this.material.uniforms.uPrevious.value=previous.textures[0];
      this.material.uniforms.uPreviousHaze.value=previous.textures[1];
      this.renderer.setRenderTarget(target);
      this.renderer.render(this.scene, this.screenCamera);
      this.renderer.setRenderTarget(null);
      const paths=target.width*(top-bottom);
      // Prioritize filling the field. Even after this initial fill, reducing
      // refreshes prolonged fog transients and correlated the camera samples.
      if (cacheActive) this.cacheBudget+=paths*(this.cacheIteration<CACHE_WARMUP ? 5.25 : 0.75);
      if (natural && (bounded || this.surfaceHistory<SURFACE_SAMPLES)) this.surfaceBudget+=paths/(this.surfaceSample<SURFACE_FILL ? 8 : 32);
      // Tiny atlas draws share the camera submission, so they cannot consume
      // the second queue slot and finish before the next timer poll. Their
      // duration is included in the camera band's adaptive timing.
      while (natural && this.surfaceBudget>=this.surfacePaths() && (bounded || this.surfaceHistory<SURFACE_SAMPLES)) {
        const count=this.surfacePaths();this.surfaceBudget-=count;
        this.work.section('surface',count,()=>this.advanceSurface(cacheActive,bounded));
      }
      if (++this.band<this.bands) return;
      this.band=0;this.targetIndex=1-this.targetIndex;this.guidesDirty=false;
      this.display.show(this.renderer,target,this.guideTarget,history+1,this.samples+1);this.presentable=true;
      this.historySamples=history+1;
      this.samples++;
      if (natural) void this.convergence.check(this.renderer,target,history+1,this.settings.stopWhenConverged && !warming,!cacheActive);
      else this.diagnosticComplete=true;
      complete=true;
    });
    return complete;
  }

  luminance() {
    if(this.mode==='preview' || this.samples===0) return null;
    return this.exposureMeter.sightline(this.renderer,this.targets[this.targetIndex],this.samples);
  }

  get clearAirBlueExtinction() {
    return rayleighPerKm(440)+this.material.uniforms.uAerosol.value*this.particles.blueRatio;
  }

  dispose() {
    this.geometry.dispose(); this.material.dispose();this.display.dispose();this.convergence.dispose();
    for (const target of [...this.targets,...this.cacheTargets,...this.surfaceTargets]) target.dispose();
    for (const texture of this.diffusionTextures) texture.dispose();
    this.diffusionMaterial.dispose();
    this.cameraPrograms.dispose();
    this.weather.dispose();this.cloudBounds.dispose();
    this.particles.dispose();
    this.preview.dispose();
    this.work.dispose();
    this.renderer.dispose();
  }
}
