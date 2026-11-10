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
