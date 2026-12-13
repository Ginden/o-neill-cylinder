import {openIsolatedPage} from './isolated';
import { expect,test } from '@playwright/test';
import { readFile } from 'node:fs/promises';
import { boundaryDistance, routeThroughput, seededRandom, sunlightRoutes } from '../../src/physics';
import { dot, intersectMirror, mirrorGeometry, windowOpening } from '../../src/optics';
import { defaults, type Settings } from '../../src/settings';

// The weather heats air with routeThroughput; the renderer samples sunlight
// with openRoutes. Both must agree on which routes reach the Sun's centre.
test('weather sunlight routes match the renderer’s open routes, including blocked mirror legs',async({page})=>{
  const files=['common','landscape','surface','geometry','spectrum','coefficients','cache','transport'];
  const source=(await Promise.all(files.map(file=>readFile(`src/render/shaders/${file}.glsl`,'utf8')))).join('\n');
  const random=seededRandom(7);
  const scenarios:{settings:Settings;points:number[][]}[]=[
    // Card fixture: a lit panel whose leg to the Sun crosses the opaque hull, and the axial positive control.
    {settings:{...defaults,sunAzimuth:0,sunElevation:45},points:[[11/6,19/6,-5.75]]},
    {settings:defaults,points:[[0,-3.5,0.5]]},
    {settings:{...defaults,sunAzimuth:30,sunElevation:70},points:[]},
    {settings:{...defaults,sunAzimuth:200,sunElevation:50,mirrorTilt:10},points:[]},
    {settings:{...defaults,sunAzimuth:0,sunElevation:10},points:[]},
    {settings:{...defaults,lightMode:'sun',sunAzimuth:59,sunElevation:-37},points:[]}
  ];
  for (const scenario of scenarios) while (scenario.points.length<256) {
    const r=3.9*Math.sqrt(random()),a=2*Math.PI*random(),z=(random()-0.5)*23.5;
    scenario.points.push([r*Math.cos(a),r*Math.sin(a),z]);
  }
  await openIsolatedPage(page);
  const gpu=await page.evaluate(async({source,scenarios})=>{
    const threeModule='/node_modules/three/build/three.module.js',rendererModule='/src/render/renderer.ts';
    const THREE=await import(threeModule),{HabitatRenderer}=await import(rendererModule);
    const habitat=new HabitatRenderer(document.createElement('canvas'),scenarios[0].settings);
    const count=256,target=new THREE.WebGLRenderTarget(count,1,{type:THREE.FloatType,depthBuffer:false});
    const points=new THREE.DataTexture(new Float32Array(count*4),count,1,THREE.RGBAFormat,THREE.FloatType);
    const material=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,
      uniforms:{...habitat.material.uniforms,uPoints:{value:points}},
      vertexShader:'void main(){gl_Position=vec4(position.xy,0,1);}',
      fragmentShader:source+`
        uniform sampler2D uPoints;
        out vec4 outColor;
        void main(){
          int count;
          outColor=openRoutes(texelFetch(uPoints,ivec2(gl_FragCoord.xy),0).xyz,uSun,count);
        }`});
    const plane=new THREE.PlaneGeometry(2,2),scene=new THREE.Scene();scene.add(new THREE.Mesh(plane,material));
    const results:number[][][]=[];
    for (const scenario of scenarios) {
      habitat.apply(scenario.settings);
      (points.image.data as Float32Array).set(scenario.points.flatMap(p=>[...p,1]));points.needsUpdate=true;
      habitat.renderer.setRenderTarget(target);habitat.renderer.render(scene,new THREE.Camera());
      const pixels=new Float32Array(count*4);habitat.renderer.readRenderTargetPixels(target,0,0,count,1,pixels);
      results.push(Array.from({length:count},(_,i)=>Array.from(pixels.slice(i*4,i*4+4))));
    }
    const error=habitat.renderer.getContext().getError();
    material.dispose();plane.dispose();points.dispose();target.dispose();habitat.dispose();
    return {results,error};
  },{source,scenarios});
  expect(gpu.error).toBe(0);
  // A mirror route whose ray leaves through a pane and meets its panel's
  // reflecting face first: the old weather model accepted every such route.
  const litPanel=(p:number[],s:Settings,source:number)=>{
    const d=sunlightRoutes(s).directions[source],t=boundaryDistance(p,d,s.radius,s.length),panels=mirrorGeometry(s);
    const exit=p.map((v,i)=>v+d[i]*(t+1e-4)),hits=panels.map(panel=>intersectMirror(exit,d,panel));
    return windowOpening(p.map((v,i)=>v+d[i]*t),s) && hits[source-1]===Math.min(...hits) && Number.isFinite(hits[source-1]) && dot(d,panels[source-1].normal)>0;
  };
  let open=0,blocked=0;const mismatches:unknown[]=[];
  scenarios.forEach((scenario,k)=>scenario.points.forEach((p,i)=>{
    const cpu=routeThroughput(p,scenario.settings),renderer=gpu.results[k][i];
    for (let source=0;source<cpu.length;source++) {
      if (cpu[source]>0) open++;
      if ((cpu[source]>0)!==(renderer[source]>0)) mismatches.push({scenario:k,p,source,cpu:cpu[source],gpu:renderer[source]});
      else if (cpu[source]>0) expect(renderer[source]).toBeCloseTo(cpu[source],5);
    }
    for (let source=1;source<cpu.length;source++) if (cpu[source]===0 && litPanel(p,scenario.settings,source)) blocked++;
  }));
  await test.info().attach('routes',{body:JSON.stringify({open,blocked,mismatches}),contentType:'application/json'});
  expect(gpu.results[0][0]).toEqual([0,0,0,0]);
  expect(gpu.results[1][0].map(v=>v>0)).toEqual([false,false,true,false]);
  expect(open).toBeGreaterThan(200);
  expect(blocked).toBeGreaterThan(10);
  expect(mismatches).toEqual([]);
});
