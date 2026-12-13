import {openIsolatedPage} from './isolated';
import { expect,test,type Page } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { rayleighPerKm } from '../../src/physics';

test('GPU ratio tracking and collision survival agree with analytic Beer–Lambert slabs',async({page})=>{
  const files=['common','landscape','surface','geometry','spectrum','coefficients','cache','transport'];
  const source=(await Promise.all(files.map(file=>readFile(`src/render/shaders/${file}.glsl`,'utf8')))).join('\n');
  await page.goto('about:blank');
  const result=await page.evaluate(fragment=>{
    const canvas=document.createElement('canvas');canvas.width=6144;canvas.height=1;
    const gl=canvas.getContext('webgl2')!;
    function compile(type:number,source:string) {
      const shader=gl.createShader(type)!;gl.shaderSource(shader,source);gl.compileShader(shader);
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader)!);
      return shader;
    }
    const vertex=compile(gl.VERTEX_SHADER,`#version 300 es
      void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.0-1.0,0.0,1.0);}`);
    const shader=compile(gl.FRAGMENT_SHADER,`#version 300 es
      precision highp float;precision highp int;precision highp sampler3D;
      ${fragment}
      out vec4 outColor;
      void main(){
        rngState=uint(gl_FragCoord.x)*9781u+0x68bc21ebu;
        wavelength=vec4(550.0);spectralBin=vec4(17.0);prepareWavelength();
        int band=int(gl_FragCoord.x)/2048;
        float distance=band==0 ? 0.0 : band==1 ? 10.0 : 40.0;
        float transmission=shadowTransmission(vec3(0),vec3(0,0,1),distance).x;
        vec4 beta=vec4(1.0),ru=vec4(1.0),rl=vec4(1.0);vec3 point;int species;
        bool collision=mediumEvent(vec3(0),vec3(0,0,1),distance,beta,ru,rl,point,species);
        outColor=vec4(transmission,collision ? 0.0 : beta.x,0.0,1.0);
      }`);
    const program=gl.createProgram()!;gl.attachShader(program,vertex);gl.attachShader(program,shader);gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program)!);
    gl.useProgram(program);
    for (const [key,value] of Object.entries({uRadius:40,uLength:200,uTemperature:288.15,uPressure:1013.25,uLapse:0,uGravity:0,uAirMajorant:0.063,uAerosol:0,uAerosolScale:0})) {
      gl.uniform1f(gl.getUniformLocation(program,key),value);
    }
    gl.uniform1i(gl.getUniformLocation(program,'uAtmosphere'),1);
    gl.uniform1i(gl.getUniformLocation(program,'uClouds'),0);
    const weather=gl.createTexture()!;gl.activeTexture(gl.TEXTURE0);gl.bindTexture(gl.TEXTURE_3D,weather);
    gl.texImage3D(gl.TEXTURE_3D,0,gl.RGBA32F,1,1,1,0,gl.RGBA,gl.FLOAT,new Float32Array(4));
    gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.uniform1i(gl.getUniformLocation(program,'uWeather'),0);
    const bounds=gl.createTexture()!;gl.activeTexture(gl.TEXTURE1);gl.bindTexture(gl.TEXTURE_3D,bounds);
    gl.texImage3D(gl.TEXTURE_3D,0,gl.R32F,2,2,2,0,gl.RED,gl.FLOAT,new Float32Array(8));
    gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.uniform1i(gl.getUniformLocation(program,'uCloudMajorant'),1);
    const phase=gl.createTexture()!;gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,phase);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,1024,41,0,gl.RGBA,gl.FLOAT,new Float32Array(1024*41*4));
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.uniform1i(gl.getUniformLocation(program,'uAerosolPhase'),2);gl.uniform1i(gl.getUniformLocation(program,'uCloudPhase'),2);
    gl.viewport(0,0,canvas.width,1);gl.drawArrays(gl.TRIANGLES,0,3);
    const pixels=new Uint8Array(canvas.width*4);gl.readPixels(0,0,canvas.width,1,gl.RGBA,gl.UNSIGNED_BYTE,pixels);
    const means=Array.from({length:3},(_,band)=>{
      let ratio=0,survival=0;
      for (let i=band*2048;i<(band+1)*2048;i++) {ratio+=pixels[i*4]/255;survival+=pixels[i*4+1]/255;}
      return {ratio:ratio/2048,survival:survival/2048};
    });
    const error=gl.getError();gl.getExtension('WEBGL_lose_context')!.loseContext();
    return {means,error};
  },source);
  expect(result.error).toBe(0);
  for (const [i,distance] of [0,10,40].entries()) {
    const expected=Math.exp(-0.013558*distance);
    expect(Math.abs(result.means[i].ratio-expected)).toBeLessThan(0.01);
    expect(Math.abs(result.means[i].survival-expected)).toBeLessThan(0.025);
  }
});

test('hero-wavelength delta tracking recovers each wavelength’s Beer–Lambert survival',async({page})=>{
  const files=['common','landscape','surface','geometry','spectrum','coefficients','cache','transport'];
  const source=(await Promise.all(files.map(file=>readFile(`src/render/shaders/${file}.glsl`,'utf8')))).join('\n');
  const wavelengths=[400,500,600,700],distance=40;
  await page.goto('about:blank');
  const result=await page.evaluate(({fragment,wavelengths,distance})=>{
    const size=128,canvas=document.createElement('canvas');canvas.width=size;canvas.height=size;
    const gl=canvas.getContext('webgl2')!;
    if (!gl.getExtension('EXT_color_buffer_float')) throw new Error('Float render targets are unavailable.');
    function compile(type:number,source:string) {
      const shader=gl.createShader(type)!;gl.shaderSource(shader,source);gl.compileShader(shader);
      if (!gl.getShaderParameter(shader,gl.COMPILE_STATUS)) throw new Error(gl.getShaderInfoLog(shader)!);
      return shader;
    }
    const vertex=compile(gl.VERTEX_SHADER,`#version 300 es
      void main(){vec2 p=vec2((gl_VertexID<<1)&2,gl_VertexID&2);gl_Position=vec4(p*2.0-1.0,0.0,1.0);}`);
    // Each wavelength is the hero for a quarter of the paths, as the rotation
    // of a uniform hero would make it. Results return in fixed order.
    const shader=compile(gl.FRAGMENT_SHADER,`#version 300 es
      precision highp float;precision highp int;precision highp sampler3D;
      ${fragment}
      uniform vec4 uWavelengths;
      out vec4 outColor;
      void main(){
        uint index=uint(gl_FragCoord.x)+uint(gl_FragCoord.y)*${size}u;
        rngState=index*9781u+0x68bc21ebu;
        int hero=int(index%4u);
        for (int k=0;k<4;k++) wavelength[k]=uWavelengths[(hero+k)%4];
        spectralBin=(wavelength-380.0)/10.0;prepareWavelength();
        vec4 beta=vec4(1.0),ru=vec4(1.0),rl=vec4(1.0);vec3 point;int species;
        bool collision=mediumEvent(vec3(0),vec3(0,0,1),${distance.toFixed(1)},beta,ru,rl,point,species);
        vec4 estimate=collision ? vec4(0.0) : beta/dot(ru,vec4(0.25)),ordered;
        for (int k=0;k<4;k++) ordered[(hero+k)%4]=estimate[k];
        outColor=ordered;
      }`);
    const program=gl.createProgram()!;gl.attachShader(program,vertex);gl.attachShader(program,shader);gl.linkProgram(program);
    if (!gl.getProgramParameter(program,gl.LINK_STATUS)) throw new Error(gl.getProgramInfoLog(program)!);
    gl.useProgram(program);
    for (const [key,value] of Object.entries({uRadius:40,uLength:200,uTemperature:288.15,uPressure:1013.25,uLapse:0,uGravity:0,uAirMajorant:0.063,uAerosol:0,uAerosolScale:0})) {
      gl.uniform1f(gl.getUniformLocation(program,key),value);
    }
    gl.uniform4fv(gl.getUniformLocation(program,'uWavelengths'),wavelengths);
    gl.uniform1i(gl.getUniformLocation(program,'uAtmosphere'),1);
    gl.uniform1i(gl.getUniformLocation(program,'uClouds'),0);
    const texture3D=(unit:number,format:number,base:number,data:Float32Array,size:number)=>{
      const texture=gl.createTexture()!;gl.activeTexture(gl.TEXTURE0+unit);gl.bindTexture(gl.TEXTURE_3D,texture);
      gl.texImage3D(gl.TEXTURE_3D,0,format,size,size,size,0,base,gl.FLOAT,data);
      gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_3D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    };
    texture3D(0,gl.RGBA32F,gl.RGBA,new Float32Array(4),1);gl.uniform1i(gl.getUniformLocation(program,'uWeather'),0);
    texture3D(1,gl.R32F,gl.RED,new Float32Array(8),2);gl.uniform1i(gl.getUniformLocation(program,'uCloudMajorant'),1);
    const phase=gl.createTexture()!;gl.activeTexture(gl.TEXTURE2);gl.bindTexture(gl.TEXTURE_2D,phase);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,1024,41,0,gl.RGBA,gl.FLOAT,new Float32Array(1024*41*4));
    gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MIN_FILTER,gl.NEAREST);gl.texParameteri(gl.TEXTURE_2D,gl.TEXTURE_MAG_FILTER,gl.NEAREST);
    gl.uniform1i(gl.getUniformLocation(program,'uAerosolPhase'),2);gl.uniform1i(gl.getUniformLocation(program,'uCloudPhase'),2);
    const output=gl.createTexture()!;gl.activeTexture(gl.TEXTURE3);gl.bindTexture(gl.TEXTURE_2D,output);
    gl.texImage2D(gl.TEXTURE_2D,0,gl.RGBA32F,size,size,0,gl.RGBA,gl.FLOAT,null);
    const framebuffer=gl.createFramebuffer();gl.bindFramebuffer(gl.FRAMEBUFFER,framebuffer);
    gl.framebufferTexture2D(gl.FRAMEBUFFER,gl.COLOR_ATTACHMENT0,gl.TEXTURE_2D,output,0);
    gl.viewport(0,0,size,size);gl.drawArrays(gl.TRIANGLES,0,3);
    const pixels=new Float32Array(size*size*4);gl.readPixels(0,0,size,size,gl.RGBA,gl.FLOAT,pixels);
    const statistics=[0,1,2,3].map(channel=>{
      let sum=0,squares=0,maximum=0;
      for (let i=channel;i<pixels.length;i+=4) {sum+=pixels[i];squares+=pixels[i]**2;maximum=Math.max(maximum,pixels[i]);}
      const count=size*size,mean=sum/count;
      return {mean,standardError:Math.sqrt(Math.max(0,squares/count-mean*mean)/count),maximum};
    });
    const error=gl.getError();gl.getExtension('WEBGL_lose_context')!.loseContext();
    return {statistics,error};
  },{fragment:source,wavelengths,distance});
  await test.info().attach('spectral-survival',{body:JSON.stringify(result),contentType:'application/json'});
  expect(result.error).toBe(0);
  for (const [i,wavelength] of wavelengths.entries()) {
    const {mean,standardError,maximum}=result.statistics[i];
    expect(Math.abs(mean-Math.exp(-rayleighPerKm(wavelength)*distance))).toBeLessThan(4*standardError+1e-3);
    // The balance heuristic bounds every wavelength's weight by the number of wavelengths.
    expect(maximum).toBeLessThanOrEqual(4.0001);
  }
});

test('rough water conserves reflected energy and obeys reciprocity',async({page})=>{
  const files=['common','landscape','surface','geometry','spectrum','coefficients','cache','transport'];
  const source=(await Promise.all(files.map(file=>readFile(`src/render/shaders/${file}.glsl`,'utf8')))).join('\n');
  await openIsolatedPage(page);
  const result=await page.evaluate(async(source)=>{
    const threeModule='/node_modules/three/build/three.module.js',THREE=await import(threeModule);
    const renderer=new THREE.WebGLRenderer(),target=new THREE.WebGLRenderTarget(3,1,{type:THREE.FloatType,depthBuffer:false});
    const material=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,
      vertexShader:'void main(){gl_Position=vec4(position.xy,0,1);}',
      fragmentShader:source+`
        out vec4 outColor;
        void main(){
          rngState=uint(gl_FragCoord.x)*9781u+0x68bc21ebu;
          float angle=floor(gl_FragCoord.x)*40.0*PI/180.0;
          vec3 normal=vec3(0,0,1),outgoing=vec3(sin(angle),0,cos(angle));
          float energy=0.0,reciprocity=0.0;
          for(int i=0;i<4096;i++) {
            vec3 incoming=waterSample(normal,outgoing);
            vec2 bsdf=waterReflection(normal,outgoing,incoming);
            if(bsdf.y>0.0) {
              energy+=bsdf.x/bsdf.y/4096.0;
              float a=bsdf.x/dot(normal,incoming);
              float b=waterReflection(normal,incoming,outgoing).x/dot(normal,outgoing);
              reciprocity=max(reciprocity,abs(a-b)/max(1e-8,a+b));
            }
          }
          outColor=vec4(energy,reciprocity,0,1);
        }`});
    const plane=new THREE.PlaneGeometry(2,2),scene=new THREE.Scene();scene.add(new THREE.Mesh(plane,material));
    renderer.setRenderTarget(target);renderer.render(scene,new THREE.Camera());
    const pixels=new Float32Array(12);renderer.readRenderTargetPixels(target,0,0,3,1,pixels);
    const error=renderer.getContext().getError();material.dispose();plane.dispose();target.dispose();renderer.dispose();
    return {pixels:[...pixels],error};
  },source);
  await test.info().attach('water-reflectance',{body:JSON.stringify(result),contentType:'application/json'});
  expect(result.error).toBe(0);
  // Nearly smooth water at normal incidence approaches the analytic Fresnel value.
  expect(result.pixels[0]).toBeCloseTo(((1.333-1)/(1.333+1))**2,2);
  expect(result.pixels[0]).toBeGreaterThan(0.018);
  expect(result.pixels[8]).toBeGreaterThan(result.pixels[0]*5);
  for(const i of [0,4,8]) {
    expect(result.pixels[i]).toBeLessThanOrEqual(1);
    // Single-precision half-vector cancellation is most sensitive at grazing angles.
    expect(result.pixels[i+1]).toBeLessThan(5e-4);
  }
});

test('finds pane reflections of sunlight that obey the law of reflection and focus as the curved glass does',async({page})=>{
  const files=['common','landscape','surface','geometry','spectrum','coefficients','cache','transport'];
  const source=(await Promise.all(files.map(file=>readFile(`src/render/shaders/${file}.glsl`,'utf8')))).join('\n');
  await openIsolatedPage(page);
  const result=await page.evaluate(async(source)=>{
    const threeModule='/node_modules/three/build/three.module.js',rendererModule='/src/render/renderer.ts',settingsModule='/src/settings.ts';
    const THREE=await import(threeModule),{HabitatRenderer}=await import(rendererModule),{defaults}=await import(settingsModule);
    // The Sun 37° below the axis: light enters one window and meets the panes across.
    const settings={...defaults,clouds:false,lightMode:'sun',sunAzimuth:59,sunElevation:-37};
    const habitat=new HabitatRenderer(document.createElement('canvas'),settings);
    const count=256,target=new THREE.WebGLRenderTarget(count,2,{type:THREE.FloatType,depthBuffer:false});
    const material=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,uniforms:habitat.material.uniforms,
      vertexShader:'void main(){gl_Position=vec4(position.xy,0,1);}',
      fragmentShader:source+`
        out vec4 outColor;
        void main(){
          rngState=uint(gl_FragCoord.x)*9781u+0x68bc21ebu;randomValue();
          wavelength=vec4(550.0);spectralBin=vec4(17.0);prepareWavelength();
          float r=uRadius*sqrt(randomValue())*0.99,a=2.0*PI*randomValue(),z=(randomValue()-0.5)*uLength*0.9;
          vec3 p=vec3(r*cos(a),r*sin(a),z);
          PaneRoute route;
          float total=paneRoutes(p,uSun,true,route);
          outColor=gl_FragCoord.y<1.0 ? vec4(p,total) : vec4(route.point,route.ratio);
        }`});
    const plane=new THREE.PlaneGeometry(2,2),scene=new THREE.Scene();scene.add(new THREE.Mesh(plane,material));
    habitat.renderer.setRenderTarget(target);habitat.renderer.render(scene,new THREE.Camera());
    const pixels=new Float32Array(count*2*4);habitat.renderer.readRenderTargetPixels(target,0,0,count,2,pixels);
    const sun=habitat.material.uniforms.uSun.value.toArray(),radius=settings.radius;
    let routes=0,wall=0,reflection=0,focus=0;
    for(let i=0;i<count;i++) {
      const [px,py,pz,total]=pixels.slice(i*4,i*4+4),[bx,by,bz,ratio]=pixels.slice((count+i)*4,(count+i)*4+4);
      if(total<=0) continue;
      routes++;
      const rb=Math.hypot(bx,by),n=[-bx/rb,-by/rb,0],v=sun.map((c:number)=>-c);
      wall=Math.max(wall,Math.abs(rb-radius));
      // Reflected light must travel from the pane point straight to the receiver.
      const vn=v[0]*n[0]+v[1]*n[1],reflected=[v[0]-2*vn*n[0],v[1]-2*vn*n[1],v[2]];
      const offset=[px-bx,py-by,pz-bz],length=Math.hypot(...offset);
      reflection=Math.max(reflection,Math.acos(Math.min(1,(reflected[0]*offset[0]+reflected[1]*offset[1]+reflected[2]*offset[2])/length)));
      // Focusing of the concave glass across the axis: R·cos θ / |R·cos θ − 2t|.
      const cosine=Math.abs(v[0]*bx+v[1]*by)/(rb*Math.hypot(v[0],v[1])),inPlane=radius*cosine;
      focus=Math.max(focus,Math.abs(ratio/(inPlane/Math.abs(inPlane-2*Math.hypot(px-bx,py-by)))-1));
    }
    const error=habitat.renderer.getContext().getError();material.dispose();plane.dispose();target.dispose();habitat.dispose();
    return {routes,wall,reflection,focus,error};
  },source);
  await test.info().attach('pane-routes',{body:JSON.stringify(result),contentType:'application/json'});
  expect(result.error).toBe(0);
  expect(result.routes).toBeGreaterThan(20);
  // Kilometres and radians. Software rasterizers' sine and cosine are coarser
  // than a GPU's; 1 mrad is a fifth of the Sun's radius.
  expect(result.wall).toBeLessThan(1e-6);
  expect(result.reflection).toBeLessThan(1e-3);
  expect(result.focus).toBeLessThan(1e-2);
});

// Renders `main` (with the transport shaders and the uniforms of a renderer for
// each settings object) into a size × size float target per settings object.
async function routeProbe(page:Page,overrides:Record<string,unknown>[],main:string,size:number,extra:Record<string,number[]>={}) {
  const files=['common','landscape','surface','geometry','spectrum','coefficients','cache','transport'];
  const source=(await Promise.all(files.map(file=>readFile(`src/render/shaders/${file}.glsl`,'utf8')))).join('\n');
  await openIsolatedPage(page);
  return page.evaluate(async({source,overrides,main,size,extra})=>{
    const threeModule='/node_modules/three/build/three.module.js',rendererModule='/src/render/renderer.ts',settingsModule='/src/settings.ts';
    const THREE=await import(threeModule),{HabitatRenderer}=await import(rendererModule),{defaults}=await import(settingsModule);
    const results:number[][]=[];
    for (const override of overrides) {
      const habitat=new HabitatRenderer(document.createElement('canvas'),{...defaults,clouds:false,...override});
      const uniforms:Record<string,{value:unknown}>={...habitat.material.uniforms};
      for (const [key,value] of Object.entries(extra)) uniforms[key]={value:value.length===4 ? new THREE.Vector4(...value) : new THREE.Vector3(...value)};
      const target=new THREE.WebGLRenderTarget(size,size,{type:THREE.FloatType,depthBuffer:false});
      const material=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,uniforms,
        vertexShader:'void main(){gl_Position=vec4(position.xy,0,1);}',fragmentShader:source+'\nout vec4 outColor;\n'+main});
      const plane=new THREE.PlaneGeometry(2,2),scene=new THREE.Scene();scene.add(new THREE.Mesh(plane,material));
      habitat.renderer.setRenderTarget(target);habitat.renderer.render(scene,new THREE.Camera());
      const pixels=new Float32Array(size*size*4);habitat.renderer.readRenderTargetPixels(target,0,0,size,size,pixels);
      const error=habitat.renderer.getContext().getError();
      material.dispose();plane.dispose();target.dispose();habitat.dispose();
      if (error) throw new Error(`GL error ${error}`);
      results.push([...pixels]);
    }
    return results;
  },{source,overrides,main,size,extra});
}

test('selects every clear mirror route across the solar disk despite float reflections',async({page})=>{
  // Source 2 is the +Y panel. An independent one-bounce walk decides whether
  // sunlight sampled on the disk reaches the receiver through a pane by that
  // panel's front face; route selection must agree with it ray by ray.
  const tilts=[0,27,28,29,30],size=128;
  const main=`
    uniform vec3 uReceiver;
    uniform vec3 uSweep;
    void main(){
      uint i=uint(gl_FragCoord.x)+uint(gl_FragCoord.y)*${size}u;
      rngState=i*9781u+0x68bc21ebu;
      vec3 p=uReceiver;
      if (uSweep.x>0.5) {
        uint seed=rngState;rngState=i*7919u+0x2545f491u;
        float r=uRadius*0.9*sqrt(randomValue()),a=2.0*PI*randomValue(),z=(randomValue()-0.5)*uLength*0.9;
        p=vec3(r*cos(a),r*sin(a),z);rngState=seed;
      }
      vec3 sun=solarSample();
      int count;vec4 routes=openRoutes(p,sun,count);
      vec3 toward=reflect(sun,uMirrorNormal[1]);
      vec3 opening=p+toward*boundaryDistance(p,toward),q=opening+toward*(EPS*4.0);
      float hit=mirrorHit(q,toward,1);
      bool clear=windowOpening(opening) && abs(length(opening.xy)-uRadius)<0.001 && hit<1e19 && dot(toward,uMirrorNormal[1])>0.0
        && shellHit(q,toward)>hit && mirrorHit(q,toward,0)>hit && mirrorHit(q,toward,2)>hit;
      vec3 r=q+toward*hit+sun*(EPS*4.0);
      clear=clear && shellHit(r,sun)>1e19 && mirrorHit(r,sun,0)>1e19 && mirrorHit(r,sun,1)>1e19 && mirrorHit(r,sun,2)>1e19;
      outColor=vec4(i==0u ? -1.0 : routes.z,clear ? 1.0 : 0.0,0.0,1.0);
    }`;
  const run=async(sweep:number)=>(await routeProbe(page,tilts.map(mirrorTilt=>({mirrorTilt})),main,size,{uReceiver:[0,-3.5,0.5],uSweep:[sweep,0,0]})).map(pixels=>{
    let rejected=0,accepted=0,open=0,clear=0,weight=0;
    for (let i=0;i<pixels.length;i+=4) {
      if (pixels[i]<0) continue;
      const selected=pixels[i]>0,valid=pixels[i+1]>0.5;
      if (valid) clear++;
      if (selected) {open++;weight=Math.max(weight,Math.abs(pixels[i]-0.9));}
      if (valid && !selected) rejected++;
      if (selected && !valid) accepted++;
    }
    return {rejected,accepted,open,clear,weight};
  });
  const receiver=await run(0),sweep=await run(1);
  await test.info().attach('mirror-routes',{body:JSON.stringify({tilts,receiver,sweep}),contentType:'application/json'});
  for (const [k,tilt] of tilts.entries()) {
    expect(receiver[k].rejected,`valid rays rejected at ${tilt}°`).toBe(0);
    expect(receiver[k].accepted,`blocked rays accepted at ${tilt}°`).toBe(0);
    expect(receiver[k].weight).toBeLessThan(1e-6); // Mirror reflectivity, nothing else.
    expect(sweep[k].rejected+sweep[k].accepted,`mismatches across receivers at ${tilt}°`).toBe(0);
  }
  // The clear disk at the card's receiver; at 30° no +Y route reaches it.
  expect(receiver[2].clear).toBe(size*size-1);
  expect(receiver[4].clear).toBe(0);
  // Receivers across the habitat cover open and blocked routes alike.
  for (const k of [0,2,3]) {expect(sweep[k].clear).toBeGreaterThan(200);expect(sweep[k].clear).toBeLessThan(size*size-200);}
});

test('culls pane searches only when the whole projected solar disk misses the windows',async({page})=>{
  // fix-17: the Sun at 88° elevation, a narrow habitat. The ray is built from
  // the open reflection point at −54° and the receiver: reflecting the
  // receiver's direction at the pane gives the incoming sunlight.
  const radius=0.5,receiver=[-0.02256880,-0.26361079,-13.11961194],pane=[0.29384,-0.40454,-3.20060];
  const card={lightMode:'sun',sunAzimuth:90,sunElevation:88,radius,length:48,terrainHeight:0};
  const out=receiver.map((c,i)=>c-pane[i]),outLength=Math.hypot(...out),u=out.map(c=>c/outLength);
  const wall=[pane[0]/Math.hypot(pane[0],pane[1]),pane[1]/Math.hypot(pane[0],pane[1]),0];
  const v=u.map((c,i)=>c-2*(u[0]*wall[0]+u[1]*wall[1])*wall[i]),sun=v.map(c=>-c);
  const centre=[0,Math.cos(88*Math.PI/180),Math.sin(88*Math.PI/180)];
  const offAxis=Math.acos(sun[0]*centre[0]+sun[1]*centre[1]+sun[2]*centre[2]);
  // The light enters through the window at 66°, far up the habitat.
  const across=Math.hypot(v[0],v[1]),cosine=(v[0]*wall[0]+v[1]*wall[1])/across,chord=2*radius*cosine;
  const entry=[pane[0]-v[0]/across*chord,pane[1]-v[1]/across*chord,pane[2]-v[2]/across*chord];
  expect(offAxis).toBeLessThan(0.00465);
  expect(Math.atan2(entry[1],entry[0])*180/Math.PI).toBeCloseTo(66,0);
  expect(Math.abs(entry[2])).toBeLessThan(24);
  const inPlane=radius*cosine,focus=inPlane/Math.abs(inPlane-2*Math.hypot(out[0],out[1]));
  const size=64;
  const main=`
    uniform vec3 uReceiver;
    uniform vec3 uRay;
    uniform vec3 uSweep;
    void main(){
      uint i=uint(gl_FragCoord.x)+uint(gl_FragCoord.y)*${size}u;
      wavelength=vec4(550.0);spectralBin=vec4(17.0);prepareWavelength();
      rngState=i*7919u+0x2545f491u;
      vec3 p=uReceiver,sun=normalize(uRay);
      if (i>0u) {
        if (uSweep.x>0.5) {float r=uRadius*0.99*sqrt(randomValue()),a=2.0*PI*randomValue(),z=(randomValue()-0.5)*uLength*0.95;p=vec3(r*cos(a),r*sin(a),z);}
        rngState=i*9781u+0x68bc21ebu;sun=solarSample();
      }
      PaneRoute route;
      float total=paneRoutes(p,sun,true,route);
      // Pixel 0: the constructed ray's drawn reflection; others: total weight.
      outColor=i==0u ? (total>0.0 ? vec4(route.point,route.ratio) : vec4(0.0)) : vec4(total,0.0,0.0,1.0);
    }`;
  const probe=async(settings:Record<string,unknown>,sweep:number,mask?:number[])=>(await routeProbe(page,[settings],main,size,
    {uReceiver:receiver,uRay:sun,uSweep:[sweep,0,0],...(mask ? {uPaneSources:mask} : {})}))[0];
  const scenes:Record<string,unknown>[]=[card,{lightMode:'sun',sunAzimuth:0,sunElevation:90},{lightMode:'mirrors',sunAzimuth:59,sunElevation:-37,mirrorTilt:12}];
  const rows=[];
  for (const [k,scene] of scenes.entries()) for (const sweep of k===0 ? [0,1] : [1]) {
    const masked=await probe(scene,sweep),full=await probe(scene,sweep,[1,1,1,1]),none=await probe(scene,sweep,[0,0,0,0]);
    let lost=0,found=0,culledFound=0;
    for (let i=4;i<masked.length;i+=4) {
      if (Math.abs(masked[i]-full[i])>1e-6) lost++;
      if (full[i]>0) found++;
      if (full[i]>0 && none[i]<=0) culledFound++;
    }
    rows.push({scene,sweep,lost,found,culledFound,ray:[...masked.slice(0,4)],fullRay:[...full.slice(0,4)]});
  }
  await test.info().attach('pane-culling',{body:JSON.stringify({offAxis,focus,entry,rows}),contentType:'application/json'});
  // The constructed ray: the production mask keeps the reflection at −54°.
  const [bx,by,bz,ratio]=rows[0].ray;
  expect(Math.hypot(bx-pane[0],by-pane[1],bz-pane[2])).toBeLessThan(0.002);
  expect(Math.abs(ratio/focus-1)).toBeLessThan(0.01);
  for (const row of rows) expect(row.lost,`routes lost to culling in ${JSON.stringify(row.scene)}`).toBe(0);
  // Across the disk the card's scene has reflections that culling every
  // source would lose, at its receiver and through the habitat.
  expect(rows[0].culledFound).toBeGreaterThan(100);
  expect(rows[1].culledFound).toBeGreaterThan(0);
});

test('finds every pane reflection, including close pairs near a turning point',async({page})=>{
  // fix-07: sunlight at azimuth 120°, elevation 0° reflects to this receiver
  // from the panes at −31° and −29°, roots 2° apart.
  const receiver=[1.73231464748,-2.00091429324,0.5],card={lightMode:'sun',sunAzimuth:120,sunElevation:0},size=64;
  const constructed=[-31,-29].map(degrees=>[4*Math.cos(degrees*Math.PI/180),4*Math.sin(degrees*Math.PI/180),0.5]);
  // The two reflected rays meet at the receiver.
  const sun=[Math.cos(120*Math.PI/180),Math.sin(120*Math.PI/180),0];
  for (const b of constructed) {
    const n=[-b[0]/4,-b[1]/4],vn=-(sun[0]*n[0]+sun[1]*n[1]),r=[-sun[0]-2*vn*n[0],-sun[1]-2*vn*n[1]];
    const o=[receiver[0]-b[0],receiver[1]-b[1]];
    expect(Math.abs(r[0]*o[1]-r[1]*o[0])/Math.hypot(...o)).toBeLessThan(1e-9);
    expect(r[0]*o[0]+r[1]*o[1]).toBeGreaterThan(0);
  }
  const main=`
    uniform vec3 uReceiver;
    uniform vec3 uFirst;
    uniform vec3 uSecond;
    uniform vec3 uSweep;
    // Independent root isolation: a dense scan of the pane quartic, with no
    // culling mask; each root is weighted as production does.
    vec2 referenceRoutes(vec3 p,vec3 sun) {
      float total=0.0;int roots=0;PaneRoute route;
      for (int source=0;source<4;source++) {
        if (source>uMirrorCount) break;
        vec3 v=-routeDirection(source,sun);
        if (length(v.xy)<1e-4) continue;
        vec4 k=paneCoefficients(p,normalize(v.xy));
        float lo=-1.0,hLo=paneQuartic(lo,k);
        for (int i=1;i<=4096;i++) {
          float hi=-1.0+2.0*float(i)/4096.0,hHi=paneQuartic(hi,k);
          if ((hLo<0.0)!=(hHi<0.0)) {
            float a=lo,b=hi,hA=hLo;
            for (int j=0;j<24;j++) {float m=0.5*(a+b),hM=paneQuartic(m,k);if ((hM<0.0)==(hA<0.0)) {a=m;hA=hM;} else b=m;}
            paneRoot(p,0.5*(a+b),v,source,sun,false,total,route);roots++;
          }
          lo=hi;hLo=hHi;
        }
      }
      return vec2(total,float(roots));
    }
    float constructedWeight(vec3 p,vec3 b,vec3 sun) {
      if (!windowOpening(b) || routeWeight(b-vec3(normalize(b.xy),0.0)*(EPS*4.0),0,sun)<=0.0) return 0.0;
      return paneReflection(p,b,normalize(b-p)).y;
    }
    void main(){
      uint i=uint(gl_FragCoord.x)+uint(gl_FragCoord.y)*${size}u;
      wavelength=vec4(550.0);spectralBin=vec4(17.0);prepareWavelength();
      rngState=i*7919u+0x2545f491u;
      vec3 p=uReceiver,sun=uSun;
      if (i>0u) {
        if (uSweep.x>0.5) {float r=uRadius*0.99*sqrt(randomValue()),a=2.0*PI*randomValue(),z=(randomValue()-0.5)*uLength*0.95;p=vec3(r*cos(a),r*sin(a),z);}
        rngState=i*9781u+0x68bc21ebu;sun=solarSample();
      }
      PaneRoute route;
      float total=paneRoutes(p,sun,false,route);
      vec2 reference=referenceRoutes(p,sun);
      outColor=vec4(total,reference,i==0u ? constructedWeight(p,uFirst,sun)+constructedWeight(p,uSecond,sun) : 0.0);
    }`;
  const probe=async(scene:Record<string,unknown>,sweep:number,z=receiver[2])=>(await routeProbe(page,[scene],main,size,{uReceiver:[receiver[0],receiver[1],z],
    uFirst:[constructed[0][0],constructed[0][1],z],uSecond:[constructed[1][0],constructed[1][1],z],uSweep:[sweep,0,0]}))[0];
  const scenes:[Record<string,unknown>,number][]=[[card,0],[card,1],[{lightMode:'sun',sunAzimuth:59,sunElevation:-37},1],[{lightMode:'mirrors',sunAzimuth:59,sunElevation:-37,mirrorTilt:12},1]];
  const rows=[];
  for (const [scene,sweep] of scenes) {
    const pixels=await probe(scene,sweep);
    let missed=0,extra=0,lit=0,one=0,three=0,largest=0;
    for (let i=4;i<pixels.length;i+=4) {
      const [total,reference,roots]=pixels.slice(i,i+3),tolerance=1e-3*Math.max(reference,1e-2);
      if (total<reference-tolerance) missed++;
      if (total>reference+tolerance) extra++;
      if (reference>0) lit++;
      if (roots===1) one++;
      if (roots===3) three++;
      largest=Math.max(largest,Math.abs(total-reference)/Math.max(reference,1e-2));
    }
    rows.push({scene,sweep,fixture:[...pixels.slice(0,4)],missed,extra,lit,one,three,largest});
  }
  const blocked=await probe(card,0,0); // z = 0 is a structural ring: both panes are framed.
  await test.info().attach('pane-pairs',{body:JSON.stringify({rows,blocked:[...blocked.slice(0,4)]}),contentType:'application/json'});
  const [total,reference,roots,constructedSum]=rows[0].fixture;
  expect(constructedSum).toBeGreaterThan(0.6);
  expect(Math.abs(total/constructedSum-1)).toBeLessThan(1e-3);
  expect(Math.abs(reference/constructedSum-1)).toBeLessThan(1e-3);
  expect(roots).toBe(3);
  expect(blocked[0]).toBe(0);
  expect(blocked[1]).toBe(0);
  expect(blocked[3]).toBe(0);
  for (const row of rows) {
    expect(row.missed,`reflections missed in ${JSON.stringify(row.scene)}`).toBe(0);
    expect(row.extra,`reflections added in ${JSON.stringify(row.scene)}`).toBe(0);
  }
  // The solar disk straddles the caustic at the receiver: some directions
  // keep the close pair, others a single root. Receivers through the habitat
  // include single- and triple-root cases of the direct beam.
  expect(rows[0].three).toBeGreaterThan(2000);
  expect(rows[0].one).toBeGreaterThan(1000);
  for (const row of rows.slice(1,3)) {expect(row.one).toBeGreaterThan(100);expect(row.three).toBeGreaterThan(100);}
  for (const row of rows.slice(1)) expect(row.lit).toBeGreaterThan(500);
});
