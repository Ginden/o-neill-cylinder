import * as THREE from 'three';
import { compileScene } from './compile';
import shader from './shaders/convergence.glsl?raw';

/** `complete`: a deterministic diagnostic image, final after one evaluation. */
export type StopReason='converged'|'limit'|'complete'|null;
const MIN_SAMPLES=128,INTERVAL=32,SAMPLE_LIMIT=2048,RELATIVE_ERROR=0.01;

/** An image-error estimate, not a certificate that a stochastic lighting cache
 * has converged. Cloud-cache images use the explicit sample-limit fallback. */
export class ImageConvergence {
  reason:StopReason=null;
  relativeError:number|null=null;
  private readonly target=new THREE.WebGLRenderTarget(32,32,{type:THREE.FloatType,depthBuffer:false});
  private readonly scene=new THREE.Scene();
  private readonly camera=new THREE.Camera();
  private readonly material=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,
    vertexShader:'void main(){gl_Position=vec4(position.xy,0,1);}',fragmentShader:shader,
    uniforms:{uImage:{value:null},uHaze:{value:null}}});
  private previous:Float32Array|null=null;
  private stable=0;
  private revision=0;
  private busy=false;
  private disposed=false;
  constructor(geometry:THREE.BufferGeometry) {this.scene.add(new THREE.Mesh(geometry,this.material));}
  reset() {this.revision++;this.reason=null;this.relativeError=null;this.previous=null;this.stable=0;}
  compile(renderer:THREE.WebGLRenderer) {return compileScene(renderer,this.scene,this.camera,this.target);}
  check(renderer:THREE.WebGLRenderer,image:{textures:THREE.Texture[]},samples:number,eligible:boolean,allowError:boolean) {
    if (!eligible || this.reason) return;
    if (samples>=SAMPLE_LIMIT) {this.reason='limit';return;}
    if (!allowError || samples<MIN_SAMPLES || samples%INTERVAL!==0 || this.busy) return;
    this.busy=true;
    const revision=this.revision;
    this.material.uniforms.uImage.value=image.textures[0];this.material.uniforms.uHaze.value=image.textures[1];
    renderer.setRenderTarget(this.target);renderer.render(this.scene,this.camera);renderer.setRenderTarget(null);
    const pixels=new Float32Array(32*32*4);
    return renderer.readRenderTargetPixelsAsync(this.target,0,0,32,32,pixels).then(()=>{
      if (this.disposed || revision!==this.revision || this.reason) return;
      let variance=0,power=0,change=0,tilePower=0;
      const means=new Float32Array(32*32);
      for(let i=0;i<pixels.length;i+=4) {
        variance+=pixels[i];power+=pixels[i+1];
        const count=pixels[i+3],mean=count>0 ? pixels[i+2]/count : 0;
        if (this.previous) change+=(mean-this.previous[i/4])**2*count;
        means[i/4]=mean;tilePower+=mean*mean*count;
      }
      // n-1 converts the population moment into the variance of the sample mean.
      this.relativeError=power>0 ? Math.sqrt(variance/((samples-1)*power)) : variance===0 ? 0 : Infinity;
      const drift=this.previous ? tilePower>0 ? Math.sqrt(change/tilePower) : change===0 ? 0 : Infinity : Infinity;
      this.stable=this.relativeError<=RELATIVE_ERROR && drift<=RELATIVE_ERROR/4 ? this.stable+1 : 0;
      this.previous=means;
      if (this.stable>=3) this.reason='converged';
    }).finally(()=>{this.busy=false;});
  }
  dispose() {this.disposed=true;this.revision++;this.target.dispose();this.material.dispose();}
}
