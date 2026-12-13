import * as THREE from 'three';
import denoise from './shaders/denoise.glsl?raw';
import meter from './shaders/meter.glsl?raw';
import { SOLAR_ILLUMINANCE } from './solar';
import { VisualAdaptation } from './vision';
import { MATERIAL_XYZ } from './color';
import { compileScene } from './compile';

/** Filters the display only. Radiometric accumulation and light-meter data stay raw.
 * Surface light is demodulated by reflectance; haze is filtered separately. */
export class DisplayDenoiser {
  private readonly targets=[0,1].map(()=>new THREE.WebGLRenderTarget(1,1,{count:2,type:THREE.FloatType,depthBuffer:false}));
  private readonly output=new THREE.WebGLRenderTarget(1,1,{type:THREE.FloatType,depthBuffer:false});
  private readonly material=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,
    vertexShader:'void main(){gl_Position=vec4(position.xy,0.0,1.0);}',fragmentShader:denoise,
    uniforms:{uSurface:{value:null},uHaze:{value:null},uGuideGeometry:{value:null},uGuideAlbedo:{value:null},uGuideMedium:{value:null},
      uMaterialXYZ:{value:MATERIAL_XYZ},uSize:{value:new THREE.Vector2(1,1)},uStride:{value:1},uSamples:{value:1},uMode:{value:0}}});
  private readonly scene=new THREE.Scene();
  private readonly camera=new THREE.Camera();
  constructor(geometry:THREE.BufferGeometry) {this.scene.add(new THREE.Mesh(geometry,this.material));}
  resize(width:number,height:number) {
    for (const target of [...this.targets,this.output]) target.setSize(width,height);
    this.material.uniforms.uSize.value.set(width,height);
  }
  compile(renderer:THREE.WebGLRenderer) {
    return Promise.all([this.targets[0],this.output].map(target=>compileScene(renderer,this.scene,this.camera,target)));
  }
  /** `accumulation` holds total radiance and first-collision haze; `guides` holds
   * normal/depth, reflectance/domain and cloud depth. Returns filtered XYZ radiance. */
  filter(renderer:THREE.WebGLRenderer,accumulation:{textures:THREE.Texture[]},guides:{textures:THREE.Texture[]},samples:number) {
    const u=this.material.uniforms;
    u.uGuideGeometry.value=guides.textures[0];u.uGuideAlbedo.value=guides.textures[1];u.uSamples.value=samples;
    u.uGuideMedium.value=guides.textures[2];
    const draw=(mode:number,input:{textures:THREE.Texture[]},target:THREE.WebGLRenderTarget,stride=1)=>{
      u.uMode.value=mode;u.uStride.value=stride;u.uSurface.value=input.textures[0];u.uHaze.value=input.textures[1];
      renderer.setRenderTarget(target);renderer.render(this.scene,this.camera);
    };
    draw(0,accumulation,this.targets[0]);
    for (let pass=0;pass<5;pass++) draw(1,this.targets[pass%2],this.targets[(pass+1)%2],2**pass);
    draw(2,this.targets[1],this.output);
    renderer.setRenderTarget(null);return this.output.texture;
  }
  dispose() {for(const target of [...this.targets,this.output]) target.dispose();this.material.dispose();}
}

/** Small asynchronous readback for adaptation; never modifies the path history. */
export class ExposureMeter {
  private readonly target=new THREE.WebGLRenderTarget(32,32,{type:THREE.FloatType,depthBuffer:false});
  private readonly material=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,
    vertexShader:'void main(){gl_Position=vec4(position.xy,0.0,1.0);}',fragmentShader:meter,
    uniforms:{uImage:{value:null},uReferenceIlluminance:{value:SOLAR_ILLUMINANCE}}});
  private readonly scene=new THREE.Scene();
  private readonly camera=new THREE.Camera();
  private busy=false;
  private revision=0;
  private measuredRevision=-1;
  private disposed=false;
  private sightlineBusy=false;
  private sightlineSample=-1;
  private sightlineValue:number|null=null;
  readonly adaptation=new VisualAdaptation();
  constructor(geometry:THREE.BufferGeometry) {this.scene.add(new THREE.Mesh(geometry,this.material));}
  invalidate() {this.revision++;this.sightlineSample=-1;this.sightlineValue=null;}
  /** A reading of the current raw image has been taken or is in flight. */
  get current() {return this.measuredRevision===this.revision;}
  sightline(renderer:THREE.WebGLRenderer,image:THREE.WebGLRenderTarget,samples:number) {
    if (this.sightlineBusy || this.sightlineSample===samples) return this.sightlineValue;
    this.sightlineBusy=true;
    const revision=this.revision,pixels=new Float32Array(5*5*4);
    void renderer.readRenderTargetPixelsAsync(image,Math.floor(image.width/2)-2,Math.floor(image.height/2)-2,5,5,pixels).then(()=>{
      if (this.disposed || revision!==this.revision) return;
      let sum=0;for(let i=1;i<pixels.length;i+=4) sum+=pixels[i];
      this.sightlineValue=sum/25*SOLAR_ILLUMINANCE;this.sightlineSample=samples;
    }).finally(()=>{this.sightlineBusy=false;});
    return this.sightlineValue;
  }
  compile(renderer:THREE.WebGLRenderer) {return compileScene(renderer,this.scene,this.camera,this.target);}
  measure(renderer:THREE.WebGLRenderer,image:THREE.Texture) {
    if(this.busy) return;
    this.busy=true;
    const revision=this.revision;this.measuredRevision=revision;
    this.material.uniforms.uImage.value=image;
    renderer.setRenderTarget(this.target);renderer.render(this.scene,this.camera);renderer.setRenderTarget(null);
    const pixels=new Float32Array(32*32*4);
    void renderer.readRenderTargetPixelsAsync(this.target,0,0,32,32,pixels).then(()=>{
      if(this.disposed || revision!==this.revision) return;
      const luminance=[];
      for(let i=0;i<pixels.length;i+=4) luminance.push(pixels[i]);
      this.adaptation.measure(luminance);
    }).finally(()=>{this.busy=false;});
  }
  dispose() {this.disposed=true;this.target.dispose();this.material.dispose();}
}
