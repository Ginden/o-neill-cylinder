import * as THREE from 'three';
import type { Settings } from '../settings';
import { DisplayDenoiser,ExposureMeter } from './postprocess';
import { SOLAR_ILLUMINANCE } from './solar';
import { SOLAR_WHITE_BALANCE } from './color';
import { compileScene } from './compile';
import display from './shaders/display.glsl?raw';
import tonemap from './shaders/tonemap.glsl?raw';

/** Display changes and brightness adaptation can redraw a stopped image without
 * tracing another sample. Filtering and metering never change its raw history. */
export class PathDisplay {
  readonly scene=new THREE.Scene();
  readonly material:THREE.ShaderMaterial;
  readonly denoiser:DisplayDenoiser;
  readonly meter:ExposureMeter;
  private readonly camera=new THREE.Camera();
  private previous=performance.now();
  private shownExposure=NaN;
  private reconstruct=true;
  private state='';
  private settings!:Settings;
  dirty=true;
  constructor(geometry:THREE.BufferGeometry) {
    this.denoiser=new DisplayDenoiser(geometry);this.meter=new ExposureMeter(geometry);
    this.material=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,
      vertexShader:'void main(){gl_Position=vec4(position.xy,0,1);}',fragmentShader:'uniform float uReferenceIlluminance;\n'+tonemap+display,
      uniforms:{uImage:{value:null},uExposure:{value:1},uAdaptive:{value:true},uWhiteBalance:{value:SOLAR_WHITE_BALANCE},
        uReferenceIlluminance:{value:SOLAR_ILLUMINANCE},uDiagnostic:{value:0},uDisplayResolution:{value:new THREE.Vector2(1,1)}}});
    this.scene.add(new THREE.Mesh(geometry,this.material));
  }
  apply(settings:Settings) {
    const state=JSON.stringify([settings.exposure,settings.adaptiveExposure,settings.denoise,settings.diagnostic]);
    if (state!==this.state) {this.dirty=true;this.reconstruct=true;this.state=state;}
    this.settings=settings;
    this.material.uniforms.uAdaptive.value=settings.adaptiveExposure;
    this.material.uniforms.uDiagnostic.value=['natural','transmission','density','cloud'].indexOf(settings.diagnostic);
  }
  update(now:number) {
    this.meter.adaptation.update((now-this.previous)/1000);this.previous=now;
    const exposure=this.settings.exposure*(this.settings.adaptiveExposure ? this.meter.adaptation.exposure(SOLAR_ILLUMINANCE) : 1);
    this.material.uniforms.uExposure.value=exposure;
    if (!Number.isFinite(this.shownExposure) || Math.abs(exposure-this.shownExposure)>Math.abs(exposure)*0.0001) this.dirty=true;
    return exposure;
  }
  resize(width:number,height:number) {this.material.uniforms.uDisplayResolution.value.set(width,height);}
  compile(renderer:THREE.WebGLRenderer) {
    return Promise.all([compileScene(renderer,this.scene,this.camera,null),this.denoiser.compile(renderer),this.meter.compile(renderer)]);
  }
  /** Adaptation lacks a reading of the current raw image, for example when it
   * is enabled on a stopped image measured only with fixed exposure, or never. */
  get needsMeter() {return this.settings.adaptiveExposure && this.settings.diagnostic==='natural' && !this.meter.current;}
  show(renderer:THREE.WebGLRenderer,image:THREE.WebGLRenderTarget,guides:THREE.WebGLRenderTarget,history:number,sample?:number) {
    const natural=this.settings.diagnostic==='natural';
    if (sample!==undefined || this.reconstruct) {
      this.material.uniforms.uImage.value=this.settings.denoise && natural ? this.denoiser.filter(renderer,image,guides,history) : image.textures[0];
      this.reconstruct=false;
    }
    if (sample!==undefined ? this.settings.adaptiveExposure && natural && (sample===1 || sample%8===0) : this.needsMeter) this.meter.measure(renderer,image.textures[0]);
    renderer.setRenderTarget(null);renderer.render(this.scene,this.camera);
    this.shownExposure=this.material.uniforms.uExposure.value;this.dirty=false;
  }
  dispose() {this.material.dispose();this.denoiser.dispose();this.meter.dispose();}
}
