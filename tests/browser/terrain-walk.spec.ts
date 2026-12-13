import {expect,test} from '@playwright/test';
import {readFile} from 'node:fs/promises';
import {openIsolatedPage} from './isolated';

test('axial rays cross empty core and window intervals without inventing surfaces',async({page})=>{
  await openIsolatedPage(page);
  const rows=await page.evaluate(async()=>{
    const threeModule='/node_modules/three/build/three.module.js',THREE=await import(threeModule);
    const source=(await Promise.all(['common','landscape','surface','geometry'].map(name=>fetch(`/src/render/shaders/${name}.glsl`).then(r=>r.text())))).join('\n');
    const renderer=new THREE.WebGLRenderer(),plane=new THREE.PlaneGeometry(2,2),scene=new THREE.Scene();
    const terrain=new THREE.DataTexture(new Float32Array([0.005,0,0,1]),1,1,THREE.RGBAFormat,THREE.FloatType);
    const cover=new THREE.DataTexture(new Float32Array([1,1,1,1]),1,1,THREE.RGBAFormat,THREE.FloatType);
    terrain.needsUpdate=true;cover.needsUpdate=true;
    const material=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,
      uniforms:{uRadius:{value:20},uLength:{value:80},uWindowFraction:{value:0.45},uTerrainHeight:{value:0.005},
        uTerrain:{value:terrain},uAnchorTerrain:{value:terrain},uLandCover:{value:cover},uCachedTerrain:{value:true},uLandUse:{value:false},uHeight:{value:0.01},uAngle:{value:-Math.PI/2},uRadial:{value:false}},
      vertexShader:'void main(){gl_Position=vec4(position.xy,0,1);}',fragmentShader:source+`
        uniform float uHeight,uAngle;uniform bool uRadial;out vec4 outColor;
        void main(){vec3 p=vec3(vec2(cos(uAngle),sin(uAngle))*(uRadius-uHeight),-39),d=vec3(gl_FragCoord.x<1.0 ? 0.0 : 0.000001,0,1);
          if(uRadial)d=vec3(-normalize(p.xy),0);
          vec4 record;vec2 id;float t=traceInterior(p,d,false,record,id),above;
          outColor=vec4(t,baseDistance(p+d*t,above),record.w,1);
        }`});
    scene.add(new THREE.Mesh(plane,material));
    const target=new THREE.WebGLRenderTarget(2,1,{type:THREE.FloatType,depthBuffer:false}),rows=[];
    const angle=-Math.PI/2+0.275*2*Math.PI/3+0.001/20;
    const cases=[{objects:false,height:0.01,angle:-Math.PI/2,radial:false,expected:79},{objects:true,height:0.05,angle:-Math.PI/2,radial:false,expected:79},
      // One metre into the window beside a terrace. Radially below terrain,
      // this ray cannot use the empty-core shortcut and must skip the window.
      {objects:false,height:0.001,angle,radial:false,expected:79},
      // Crossing the axis from a window reaches land on the opposite side.
      {objects:false,height:0.001,angle,radial:true,expected:39.994}];
    for(const {objects,height,angle,radial,expected} of cases) {
      material.uniforms.uLandUse.value=objects;material.uniforms.uHeight.value=height;material.uniforms.uAngle.value=angle;
      material.uniforms.uRadial.value=radial;
      renderer.setRenderTarget(target);renderer.render(scene,new THREE.Camera());
      const data=new Float32Array(8);renderer.readRenderTargetPixels(target,0,0,2,1,data);
      rows.push({objects,height,angle,radial,expected,data:Array.from(data),error:renderer.getContext().getError()});
    }
    material.dispose();target.dispose();terrain.dispose();cover.dispose();plane.dispose();renderer.dispose();return rows;
  });
  for(const row of rows) {
    expect(row.error).toBe(0);
    for(const i of [0,4]){expect(row.data[i]).toBeCloseTo(row.expected,3);expect(Math.abs(row.data[i+1])).toBeLessThan(0.00006);}
  }
});

test('grazing terrain rays finish at a surface rather than an unfinished march point',async({page})=>{
  await openIsolatedPage(page);
  // Captured from real Ground paths where the 320-step marcher returned air.
  const rays=JSON.parse(await readFile('tests/browser/terrain-grazing-rays.json','utf8'));
  const rows=await page.evaluate(async(rays)=>{
    const rendererModule='/src/render/renderer.ts',settingsModule='/src/settings.ts',threeModule='/node_modules/three/build/three.module.js';
    const {HabitatRenderer}=await import(rendererModule),{defaults}=await import(settingsModule),THREE=await import(threeModule);
    const h=new HabitatRenderer(document.createElement('canvas'),{...defaults,radius:4,length:24,windowFraction:0.45,terrainHeight:0.16,quality:'balanced',paused:true});
    h.preview.prepare(h.renderer);
    const source=(await Promise.all(['common','landscape','surface','geometry'].map(name=>fetch(`/src/render/shaders/${name}.glsl`).then(r=>r.text())))).join('\n');
    const material=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,
      uniforms:{...h.material.uniforms,uOrigins:{value:rays.map((r:{origin:number[]})=>new THREE.Vector3(...r.origin))},uDirections:{value:rays.map((r:{direction:number[]})=>new THREE.Vector3(...r.direction))}},
      vertexShader:'void main(){gl_Position=vec4(position.xy,0,1);}',fragmentShader:source+`
        uniform vec3 uOrigins[${rays.length}],uDirections[${rays.length}];out vec4 outColor;
        void main(){int i=int(gl_FragCoord.x);vec3 p=uOrigins[i],d=uDirections[i];
          float boundary=boundaryDistance(p,d),t=traceTerrain(p,d,boundary),above;
          outColor=vec4(t,baseDistance(p+d*t,above),boundary,above);
        }`});
    const target=new THREE.WebGLRenderTarget(rays.length,1,{type:THREE.FloatType,depthBuffer:false});
    const plane=new THREE.PlaneGeometry(2,2),scene=new THREE.Scene();scene.add(new THREE.Mesh(plane,material));
    h.renderer.setRenderTarget(target);h.renderer.render(scene,new THREE.Camera());
    const data=new Float32Array(rays.length*4);h.renderer.readRenderTargetPixels(target,0,0,rays.length,1,data);
    const rows=rays.map((_:unknown,i:number)=>Array.from(data.slice(i*4,i*4+4))),error=h.renderer.getContext().getError();
    material.dispose();target.dispose();plane.dispose();h.dispose();return {rows,error};
  },rays);
  await test.info().attach('grazing-terrain-hits',{body:JSON.stringify(rows),contentType:'application/json'});
  expect(rows.error).toBe(0);
  for(const row of rows.rows) {expect(row[0]).toBeGreaterThan(0);expect(Math.abs(row[1])).toBeLessThan(0.00006);}
});

test('near-axial and near-angular object rays advance past quantized cell boundaries',async({page})=>{
  await openIsolatedPage(page);
  const rows=await page.evaluate(async()=>{
    const threeModule='/node_modules/three/build/three.module.js',THREE=await import(threeModule);
    const source=(await Promise.all(['common','landscape'].map(name=>fetch(`/src/render/shaders/${name}.glsl`).then(r=>r.text())))).join('\n');
    const renderer=new THREE.WebGLRenderer(),width=128,height=16;
    const material=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,
      uniforms:{uRadius:{value:4},uLength:{value:24}},vertexShader:'void main(){gl_Position=vec4(position.xy,0,1);}',fragmentShader:source+`
        out vec4 outColor;
        void main(){
          float i=gl_FragCoord.x+floor(gl_FragCoord.y)*128.0,signDirection=mod(i,2.0)<1.0 ? -1.0 : 1.0;
          bool angularPlane=gl_FragCoord.y<8.0;
          float cell=floor(i/2048.0*floor(2.0*PI*uRadius/TREE_CELL));
          float arc=(cell+(angularPlane ? 0.0 : 0.25))*TREE_CELL;
          float z=(floor((i/2048.0-0.5)*20.0/TREE_CELL)+(angularPlane ? 0.25 : 0.0))*TREE_CELL;
          float angle=arc/uRadius+PI*0.5;vec2 radial=normalize(vec2(cos(angle),sin(angle))),tangent=vec2(-radial.y,radial.x);
          vec3 p=vec3(radial*(uRadius-0.01),z);
          vec3 d=angularPlane ? vec3(tangent*signDirection*0.0001,1) : vec3(tangent,signDirection*0.0001);
          float t=nextObjectCell(p,d,groundCoordinates(p),TREE_CELL);
          outColor=vec4(t,0,0,1);
        }`});
    const target=new THREE.WebGLRenderTarget(width,height,{type:THREE.FloatType,depthBuffer:false});
    const plane=new THREE.PlaneGeometry(2,2),scene=new THREE.Scene(),rows=[];scene.add(new THREE.Mesh(plane,material));
    for(const radius of [0.5,4,20]) {
      material.uniforms.uRadius.value=radius;renderer.setRenderTarget(target);renderer.render(scene,new THREE.Camera());
      const data=new Float32Array(width*height*4);renderer.readRenderTargetPixels(target,0,0,width,height,data);
      let bad=0,min=Infinity,max=0;
      for(let i=0;i<data.length;i+=4){min=Math.min(min,data[i]);max=Math.max(max,data[i]);if(data[i]<0.004 || data[i]>0.009)bad++;}
      rows.push({radius,bad,min,max,error:renderer.getContext().getError()});
    }
    material.dispose();target.dispose();plane.dispose();renderer.dispose();return rows;
  });
  await test.info().attach('forward-cell-progress',{body:JSON.stringify(rows),contentType:'application/json'});
  for(const row of rows){expect(row.error).toBe(0);expect(row.bad).toBe(0);}
});

// Card fix-15: a step crossed a 17.9 m ridge and reported an open window at
// 1,115 m. The residual at a returned hull point cannot detect this, so every
// march result is compared with the first sign change of a fine independent
// walk over the same baked solid (baseDistance), refined by bisection.
test('terrain march stops at the first intersection on narrow, high-relief strips',async({page})=>{
  test.setTimeout(900000);
  await openIsolatedPage(page);
  const card={origin:[-1.1262018480,1.2197612025,0.0615234375],direction:[0.7347228533,0.6783673996,0]};
  const configurations=[
    {radius:2,length:24,terrainHeight:0.4,windowFraction:0.7,quality:'balanced',card:true},
    {radius:2,length:24,terrainHeight:0.4,windowFraction:0.7,quality:'fast',card:true},
    {radius:1,length:8,terrainHeight:0.2,windowFraction:0.7,quality:'balanced',card:false}];
  const results=await page.evaluate(async({configurations,card})=>{
    const rendererModule='/src/render/renderer.ts',settingsModule='/src/settings.ts',terrainModule='/src/terrain.ts',threeModule='/node_modules/three/build/three.module.js';
    const {HabitatRenderer}=await import(rendererModule),{defaults}=await import(settingsModule),THREE=await import(threeModule);
    const {surfaceHeight,terrainAtlasSize}=await import(terrainModule);
    const source=(await Promise.all(['common','landscape','surface','geometry'].map(name=>fetch(`/src/render/shaders/${name}.glsl`).then(r=>r.text())))).join('\n');
    const results=[];
    for(const configuration of configurations) {
      const settings={...defaults,...configuration,paused:true};
      const h=new HabitatRenderer(document.createElement('canvas'),settings);
      h.preview.prepare(h.renderer);
      const size=terrainAtlasSize(settings),sector=2*Math.PI/3,halfLand=(1-settings.windowFraction)*sector/2;
      let seed=12345;const random=()=>{seed=(Math.imul(seed,1664525)+1013904223)>>>0;return seed/4294967296;};
      const rays:{kind:string,origin:number[],direction:number[]}[]=[];
      const normalize=(v:number[])=>{const l=Math.hypot(...v);return v.map(x=>x/l);};
      if(configuration.card) {
        rays.push({kind:'card',...card},{kind:'reverse',origin:card.origin,direction:card.direction.map(x=>-x)});
        // Raise the card ray over the ridge: some offsets still hit it, others pass.
        const up=normalize([-card.origin[0],-card.origin[1],0]);
        for(const lift of [0.002,0.005,0.01,0.02,0.05]) rays.push({kind:'lifted',origin:card.origin.map((x,i)=>x+up[i]*lift),direction:card.direction});
      }
      // Eye-level camera rays near the horizon and shadow rays leaving the
      // surface toward the sky, both from random points on the land strips.
      for(let i=0;i<240;i++) {
        const shadow=i%2===1;
        const theta=Math.PI/2+(Math.floor(random()*3)+0.5)*sector+(2*random()-1)*0.95*halfLand;
        const z=(random()-0.5)*settings.length*0.9;
        const height=shadow ? 0.0001 : 0.0017;
        const ground=surfaceHeight(theta,z,settings,size);
        const radial=[Math.cos(theta),Math.sin(theta)],r=settings.radius-ground-height;
        const azimuth=2*Math.PI*random(),elevation=(shadow ? 2+38*random() : 12*random()-8)*Math.PI/180;
        const tangent=[-radial[1],radial[0]],along=[Math.cos(azimuth)*Math.cos(elevation),Math.sin(azimuth)*Math.cos(elevation)];
        const direction=normalize([tangent[0]*along[0]-radial[0]*Math.sin(elevation),tangent[1]*along[0]-radial[1]*Math.sin(elevation),along[1]]);
        rays.push({kind:shadow ? 'shadow' : 'camera',origin:[radial[0]*r,radial[1]*r,z],direction});
      }
      const data=new Float32Array(rays.length*8);
      rays.forEach((ray,i)=>{data.set([...ray.origin,0],i*4);data.set([...ray.direction,0],(rays.length+i)*4);});
      const input=new THREE.DataTexture(data,rays.length,2,THREE.RGBAFormat,THREE.FloatType);input.needsUpdate=true;
      const material=new THREE.ShaderMaterial({glslVersion:THREE.GLSL3,depthTest:false,depthWrite:false,
        uniforms:{...h.material.uniforms,uRays:{value:input}},
        vertexShader:'void main(){gl_Position=vec4(position.xy,0,1);}',fragmentShader:'#define BAKED_TERRAIN\n'+source+`
          uniform sampler2D uRays;out vec4 outColor;
          // Independent reference: 0.25 m steps up to 6 km, then bisection.
          float referenceHit(vec3 p,vec3 d,float boundary){
            float reach=min(boundary,6.0),previous=0.0,h;
            int steps=int(ceil(reach/0.00025));
            for(int i=1;i<=steps;i++){
              float t=min(float(i)*0.00025,reach);
              if(baseDistance(p+d*t,h)<0.0){float lo=previous,hi=t;for(int j=0;j<24;j++){float mid=(lo+hi)*0.5;if(baseDistance(p+d*mid,h)<0.0)hi=mid;else lo=mid;}return lo;}
              previous=t;
            }
            return -reach;
          }
          void main(){int i=int(gl_FragCoord.x);bool reference=gl_FragCoord.y>1.0;
            vec3 p=texelFetch(uRays,ivec2(i,0),0).xyz,d=texelFetch(uRays,ivec2(i,1),0).xyz;
            float boundary=boundaryDistance(p,d),above;
            if(reference){outColor=vec4(referenceHit(p,d,boundary),boundary,baseDistance(p,above),0);return;}
            float t=traceTerrain(p,d,boundary);
            outColor=vec4(t,baseDistance(p+d*t,above),boundary,0);
          }`});
      const target=new THREE.WebGLRenderTarget(rays.length,2,{type:THREE.FloatType,depthBuffer:false});
      const plane=new THREE.PlaneGeometry(2,2),scene=new THREE.Scene();scene.add(new THREE.Mesh(plane,material));
      h.renderer.setRenderTarget(target);h.renderer.render(scene,new THREE.Camera());
      const out=new Float32Array(rays.length*8);h.renderer.readRenderTargetPixels(target,0,0,rays.length,2,out);
      const error=h.renderer.getContext().getError();
      const rows=rays.map((ray,i)=>({kind:ray.kind,march:out[i*4],residual:out[i*4+1],boundary:out[i*4+2],
        reference:out[(rays.length+i)*4],start:out[(rays.length+i)*4+2]}));
      results.push({configuration,atlas:size,levels:h.material.uniforms.uTerrainBoundsLevels.value,error,rows});
      material.dispose();target.dispose();plane.dispose();input.dispose();h.dispose();
    }
    return results;
  },{configurations,card});
  await test.info().attach('first-terrain-hits',{body:JSON.stringify(results),contentType:'application/json'});
  for(const {configuration,atlas,levels,error,rows} of results) {
    expect(error).toBe(0);
    expect(levels).toBeGreaterThan(0);
    if(configuration.quality==='balanced' && configuration.radius===2) expect(atlas).toEqual([2144,4096]);
    let hits=0,misses=0;const violations:string[]=[];
    rows.forEach((row,i)=>{
      const where=`${configuration.quality} r=${configuration.radius} ${row.kind} #${i} ${JSON.stringify(row)}`;
      if(!(row.start>0)) violations.push(`starts inside terrain: ${where}`);
      // The march ends on the surface or at the open hull/endcap boundary.
      if(row.march<row.boundary-1e-6 && !(Math.abs(row.residual)<0.00006)) violations.push(`ends in air: ${where}`);
      // No intersection found by the reference walk may be skipped.
      if(row.reference>=0) {hits++;if(!(row.march<=row.reference+0.0001)) violations.push(`skips a hit: ${where}`);}
      else misses++;
    });
    expect(violations).toEqual([]);
    // Both outcomes occur, so neither assertion holds vacuously.
    expect(hits).toBeGreaterThan(20);expect(misses).toBeGreaterThan(5);
  }
  for(const {rows} of results.slice(0,2)) {
    // The card ray meets the ridge near 17.9 m in both atlas resolutions.
    expect(rows[0].reference).toBeGreaterThan(0.0175);expect(rows[0].reference).toBeLessThan(0.0182);
    // Lifted by 2 and 5 m it still hits the ridge; by 10, 20 and 50 m it
    // narrowly clears it and reaches the open window.
    for(const row of rows.slice(2,4)) expect(row.march).toBeLessThan(0.025);
    for(const row of rows.slice(4,7)) {expect(row.reference).toBeLessThan(0);expect(row.march).toBeGreaterThanOrEqual(row.boundary-1e-6);}
  }
});
