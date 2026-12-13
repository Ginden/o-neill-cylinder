import * as THREE from 'three';
import {compileScene} from './compile';
import common from './shaders/common.glsl?raw';
import landscape from './shaders/landscape.glsl?raw';
import upper from './shaders/object-bounds-upper.glsl?raw';
import bake from './shaders/object-bounds-bake.glsl?raw';
import terrainBake from './shaders/terrain-bounds-bake.glsl?raw';
import reduce from './shaders/bounds-reduce.glsl?raw';

type Uniforms=Record<string,THREE.IUniform>;
const vertex='void main(){gl_Position=vec4(position.xy,0,1);}';
const material=(fragmentShader:string,uniforms:Uniforms)=>new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,
  vertexShader:vertex,fragmentShader,uniforms,depthTest:false,depthWrite:false});

/** A maximum mip pyramid over a ground grid: one material bakes the base level,
 * every coarser cell keeps the per-channel maxima of its four children.
 * `prefix` names the shared uniforms (`<prefix>`, `<prefix>Grid`,
 * `<prefix>Levels`); zero levels means the pyramid is not available yet. */
class BoundsPyramid {
  protected readonly scene=new THREE.Scene();
  protected readonly camera=new THREE.Camera();
  protected readonly mesh:THREE.Mesh;
  protected readonly grid=new THREE.Vector2(1,1);
  private readonly target:THREE.WebGLRenderTarget;
  private readonly reduceMaterial:THREE.ShaderMaterial;
  private texture:THREE.FramebufferTexture|null=null;
  private dirty=true;
  private ready=true;
  constructor(protected readonly uniforms:Uniforms,geometry:THREE.BufferGeometry,private readonly prefix:string,
    private readonly format:THREE.PixelFormat,private readonly bakeMaterial:THREE.ShaderMaterial) {
    Object.assign(uniforms,{[prefix]:{value:null},[`${prefix}Grid`]:{value:this.grid},[`${prefix}Levels`]:{value:0}});
    bakeMaterial.uniforms.uBoundsGrid={value:this.grid};
    this.target=new THREE.WebGLRenderTarget(1,1,{format,type:THREE.HalfFloatType,depthBuffer:false});
    this.reduceMaterial=material(reduce,{uBounds:{value:null},uLevel:{value:0}});
    this.mesh=new THREE.Mesh(geometry,bakeMaterial);this.scene.add(this.mesh);
  }
  resize(width:number,height:number) {this.grid.set(width,height);this.invalidate();}
  invalidate() {this.dirty=true;this.uniforms[`${this.prefix}Levels`].value=0;}
  protected programs():[THREE.ShaderMaterial,THREE.WebGLRenderTarget][] {return [[this.bakeMaterial,this.target],[this.reduceMaterial,this.target]];}
  async compile(renderer:THREE.WebGLRenderer) {
    this.ready=false;
    const jobs=[];
    for(const [material,target] of this.programs()) {this.mesh.material=material;jobs.push(compileScene(renderer,this.scene,this.camera,target));}
    await Promise.all(jobs);this.ready=true;
  }
  /** Renders inputs that the base level reads. */
  protected prepareInputs(renderer:THREE.WebGLRenderer):void {void renderer;}
  prepare(renderer:THREE.WebGLRenderer) {
    if(!this.dirty||!this.ready)return;
    const width=2**Math.ceil(Math.log2(this.grid.x)),height=2**Math.ceil(Math.log2(this.grid.y));
    const levels=Math.log2(Math.max(width,height))+1;
    this.texture?.dispose();this.texture=new THREE.FramebufferTexture(width,height);
    Object.assign(this.texture,{format:this.format,type:THREE.HalfFloatType,
      minFilter:THREE.NearestMipmapNearestFilter,magFilter:THREE.NearestFilter,generateMipmaps:false});
    renderer.initTexture(this.texture);
    this.prepareInputs(renderer);
    this.reduceMaterial.uniforms.uBounds.value=this.texture;
    for(let level=0;level<levels;level++) {
      this.target.setSize(Math.max(1,width>>level),Math.max(1,height>>level));
      this.mesh.material=level ? this.reduceMaterial : this.bakeMaterial;
      this.reduceMaterial.uniforms.uLevel.value=level-1;
      renderer.setRenderTarget(this.target);renderer.render(this.scene,this.camera);
      renderer.copyTextureToTexture(this.target.texture,this.texture,null,null,0,level);renderer.setRenderTarget(null);
    }
    // Commands in this context are ordered; later camera/cache draws read the
    // completed pyramid.
    this.uniforms[this.prefix].value=this.texture;this.uniforms[`${this.prefix}Levels`].value=levels;
    this.dirty=false;
  }
  dispose() {this.texture?.dispose();this.target.dispose();this.bakeMaterial.dispose();this.reduceMaterial.dispose();}
}

/** Conservative object heights, including footprints in adjacent ground cells.
 * A temporary maximum filter bounds interpolated occupancy, sizes and anchors;
 * the final mip pyramid takes maxima rather than averaging them. Until it is
 * queued, raw-shader callers keep the DDA. */
export class ObjectBounds extends BoundsPyramid {
  private readonly upperTarget:THREE.WebGLRenderTarget;
  private readonly upperMaterial:THREE.ShaderMaterial;
  constructor(uniforms:Uniforms,geometry:THREE.BufferGeometry,anchors:THREE.WebGLRenderTarget,cover:THREE.WebGLRenderTarget) {
    const upperTarget=new THREE.WebGLRenderTarget(1,1,{type:THREE.HalfFloatType,depthBuffer:false,
      minFilter:THREE.NearestFilter,magFilter:THREE.NearestFilter});
    super(uniforms,geometry,'uObjectBounds',THREE.RedFormat,
      material('#define BAKED_TERRAIN\n'+common+landscape+bake,{...uniforms,uShapeUpper:{value:upperTarget.texture}}));
    this.upperTarget=upperTarget;
    this.upperMaterial=material(upper,{uCover:{value:cover.texture},uAnchors:{value:anchors.texture}});
  }
  protected override programs():[THREE.ShaderMaterial,THREE.WebGLRenderTarget][] {return [[this.upperMaterial,this.upperTarget],...super.programs()];}
  protected override prepareInputs(renderer:THREE.WebGLRenderer) {
    this.upperTarget.setSize(this.grid.x,this.grid.y);this.mesh.material=this.upperMaterial;
    renderer.setRenderTarget(this.upperTarget);renderer.render(this.scene,this.camera);renderer.setRenderTarget(null);
  }
  override dispose() {super.dispose();this.upperTarget.dispose();this.upperMaterial.dispose();}
}

/** Maximum height and slope of the filtered terrain atlas over each cell of a
 * pyramid of bilinear patches. `traceTerrain` skips cells that the ray passes
 * above and elsewhere bounds its steps by the cell's slope. */
export class TerrainBounds extends BoundsPyramid {
  constructor(uniforms:Uniforms,geometry:THREE.BufferGeometry,terrain:THREE.WebGLRenderTarget) {
    super(uniforms,geometry,'uTerrainBounds',THREE.RGFormat,
      material(common+terrainBake,{...uniforms,uTerrain:{value:terrain.texture}}));
  }
  /** Patches of a `width` × `height` terrain atlas: wrapping around the wall,
   * clamped along the axis. */
  resizeAtlas(width:number,height:number) {this.resize(width,height-1);}
}
