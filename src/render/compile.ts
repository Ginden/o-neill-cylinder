import type * as THREE from 'three';

/** First-use compilation is the fallback when the completion extension is
 * absent. Both paths report failed links through the worker's error channel. */
export function prepareCompilation(renderer:THREE.WebGLRenderer) {
  const parallel=renderer.extensions.has('KHR_parallel_shader_compile');
  renderer.debug.onShaderError=(gl,program)=>{throw new Error(`Shader linking failed: ${gl.getProgramInfoLog(program)}`);};
  renderer.debug.checkShaderErrors=!parallel;
  return parallel;
}

/** Submit with the same output state as the eventual draw. compileAsync
 * submits synchronously, then polls KHR_parallel_shader_compile without
 * blocking on LINK_STATUS. Restore the target before its first async poll. */
export function compileScene(renderer:THREE.WebGLRenderer,scene:THREE.Scene,camera:THREE.Camera,target:THREE.WebGLRenderTarget|null) {
  const previous=renderer.getRenderTarget();
  try {
    renderer.setRenderTarget(target);
    const materials=new Set<THREE.Material>();
    scene.traverse(object=>{
      const mesh=object as THREE.Mesh;
      if (mesh.isMesh) for(const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) materials.add(material);
    });
    const ready=renderer.compileAsync(scene,camera);
    // Capture each program now: bake and camera scenes change materials while
    // these jobs are pending. Validate failures without reading successful
    // info logs, which can stall NVIDIA's first-use path for hundreds of ms.
    const programs=new Set([...materials].map(material=>
      (renderer.properties.get(material) as {currentProgram:{program:WebGLProgram}}).currentProgram.program));
    return ready.then(()=>{
      const gl=renderer.getContext();
      for(const program of programs) if (!gl.getProgramParameter(program,gl.LINK_STATUS))
        throw new Error(`Shader linking failed: ${gl.getProgramInfoLog(program)}`);
      return scene;
    });
  } finally {renderer.setRenderTarget(previous);}
}
