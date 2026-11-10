import * as THREE from 'three';
import { compileScene } from './compile';
import { diagnosticShader,guideShader } from './shader-programs';

/** Camera diagnostics share physical uniforms, but don't inline transport.
 * Cache/atlas work always selects the tracer through the natural-view path. */
export class CameraPrograms {
  readonly scene=new THREE.Scene();
  readonly diagnosticMaterial:THREE.ShaderMaterial;
  readonly guideScene=new THREE.Scene();
  readonly guideTarget=new THREE.WebGLRenderTarget(1,1,{count:3,type:THREE.FloatType,depthBuffer:false});
  readonly guideMaterial:THREE.ShaderMaterial;
  private readonly mesh:THREE.Mesh;
  private tracerReady=true;
  private diagnosticReady=true;
  constructor(private readonly tracer:THREE.ShaderMaterial,geometry:THREE.BufferGeometry) {
    this.diagnosticMaterial=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,
      vertexShader:'void main(){gl_Position=vec4(position.xy,0,1);}',fragmentShader:diagnosticShader,uniforms:tracer.uniforms});
    this.mesh=new THREE.Mesh(geometry,tracer);this.scene.add(this.mesh);
    this.guideMaterial=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,
      vertexShader:'void main(){gl_Position=vec4(position.xy,0.0,1.0);}',fragmentShader:guideShader,uniforms:tracer.uniforms});
    this.guideScene.add(new THREE.Mesh(geometry,this.guideMaterial));
  }
  ready(natural:boolean) {return natural ? this.tracerReady : this.diagnosticReady;}
  use(natural:boolean) {this.mesh.material=natural ? this.tracer : this.diagnosticMaterial;}
  async compile(renderer:THREE.WebGLRenderer,camera:THREE.Camera,target:THREE.WebGLRenderTarget) {
    this.tracerReady=false;this.diagnosticReady=false;
    this.use(false);
    const diagnostic=compileScene(renderer,this.scene,camera,target).then(()=>{this.diagnosticReady=true;});
    this.use(true);
    const tracer=compileScene(renderer,this.scene,camera,target).then(()=>{this.tracerReady=true;});
    await Promise.all([diagnostic,tracer]);
  }
  dispose() {this.diagnosticMaterial.dispose();this.guideMaterial.dispose();this.guideTarget.dispose();}
}
