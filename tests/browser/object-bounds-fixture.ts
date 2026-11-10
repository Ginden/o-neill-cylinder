import * as THREE from 'three';
import {ObjectBounds} from '../../src/render/object-bounds';
import common from '../../src/render/shaders/common.glsl?raw';
import landscape from '../../src/render/shaders/landscape.glsl?raw';
import surface from '../../src/render/shaders/surface.glsl?raw';
import geometry from '../../src/render/shaders/geometry.glsl?raw';

type Uniforms=Record<string,THREE.IUniform>;
const vertex='void main(){gl_Position=vec4(position.xy,0,1);}';

export function objectBoundsFixture(sparse=false) {
  const renderer=new THREE.WebGLRenderer();renderer.autoClear=false;
  renderer.debug.onShaderError=(gl,_program,_vertex,fragment)=>{throw Error(gl.getShaderInfoLog(fragment)??'Shader failed');};
  const plane=new THREE.PlaneGeometry(2,2),scene=new THREE.Scene(),camera=new THREE.Camera();
  const anchors=new THREE.WebGLRenderTarget(64,48,{format:THREE.RedFormat,type:THREE.HalfFloatType,depthBuffer:false});
  const cover=new THREE.WebGLRenderTarget(128,96,{depthBuffer:false});
  for(const target of [anchors,cover])target.texture.wrapS=THREE.RepeatWrapping;
  const uniforms:Uniforms={uRadius:{value:.5},uLength:{value:2},uTerrainHeight:{value:.1},uWindowFraction:{value:.2},
    uTerrain:{value:anchors.texture},uAnchorTerrain:{value:anchors.texture},uLandCover:{value:cover.texture},
    uNormalSamples:{value:4},uLandUse:{value:true},uObjectClearing:{value:new THREE.Vector3()}};
  const material=(fragmentShader:string,uniforms:Uniforms)=>new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,
    vertexShader:vertex,fragmentShader,uniforms,depthTest:false,depthWrite:false});
  const anchorMaterial=material(`uniform float uBase;out vec4 outColor;void main(){
    ivec2 p=ivec2(gl_FragCoord.xy);outColor=vec4(uBase+(p.x==0&&p.y==24?.04:0.0),0,0,1);
  }`,{uBase:{value:0}});
  const coverMaterial=material(`uniform bool uSparse;out vec4 outColor;void main(){
    float x=gl_FragCoord.x/128.0;
    if(uSparse){outColor=vec4(3.0/255.0,1,0,1);return;}
    outColor=x<.25?vec4(1,.7,0,1):x>.55&&x<.85?vec4(.35,1,1,1):vec4(0);
  }`,{uSparse:{value:sparse}});
  const mesh=new THREE.Mesh(plane,anchorMaterial);scene.add(mesh);
  function fill(target:THREE.WebGLRenderTarget,shader:THREE.ShaderMaterial) {
    mesh.material=shader;renderer.setRenderTarget(target);renderer.render(scene,camera);renderer.setRenderTarget(null);
  }
  fill(anchors,anchorMaterial);fill(cover,coverMaterial);
  const bounds=new ObjectBounds(uniforms,plane,anchors,cover);bounds.resize(64,48);
  const source='#define BAKED_TERRAIN\n'+common+landscape+surface+geometry;
  function draw(fragment:string,width:number,height:number,extra:Uniforms={}) {
    const shader=material(source+fragment,{...uniforms,...extra});
    const target=new THREE.WebGLRenderTarget(width,height,{type:THREE.FloatType,depthBuffer:false});
    fill(target,shader);
    const pixels=new Float32Array(width*height*4);renderer.readRenderTargetPixels(target,0,0,width,height,pixels);
    shader.dispose();target.dispose();return pixels;
  }
  function raiseAnchors() {
    anchorMaterial.uniforms.uBase.value=.08;fill(anchors,anchorMaterial);bounds.invalidate();
  }
  function dispose() {
    bounds.dispose();anchors.dispose();cover.dispose();anchorMaterial.dispose();coverMaterial.dispose();plane.dispose();renderer.dispose();renderer.forceContextLoss();
  }
  return {renderer,bounds,uniforms,draw,raiseAnchors,dispose};
}
