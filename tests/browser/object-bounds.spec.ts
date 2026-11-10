import {expect,test} from '@playwright/test';
import {openIsolatedPage} from './isolated';

test('object-height mip bounds contain real crown and roof hits, including footprints across seams',async({page})=>{
  await openIsolatedPage(page);
  const result=await page.evaluate(async()=>{
    const module='/tests/browser/object-bounds-fixture.ts',{objectBoundsFixture}=await import(module);
    const f=objectBoundsFixture();f.bounds.prepare(f.renderer);
    let trees=0,houses=0,minimum=Infinity;
    const fragment=`uniform bool uTreeProbe,uSeamProbe;uniform vec2 uShift,uProbeSize;out vec4 outColor;
      void main(){
        float spacing=uTreeProbe?TREE_CELL:HOUSE_CELL;
        vec2 count=vec2(ceil(2.0*PI*uRadius/spacing)+2.0,ceil(uLength/spacing)+2.0);
        vec2 cell=floor(gl_FragCoord.xy/uProbeSize*count)-vec2(1,ceil(uLength*.5/spacing)+1.0);
        if(uSeamProbe)cell.x=int(gl_FragCoord.x)%2==0?-1.0:floor(2.0*PI*uRadius/spacing);
        vec2 g=(cell+.5)*spacing+uShift;
        float angle=g.x/uRadius+PI*.5;vec3 radial=normalize(vec3(cos(angle),sin(angle),0));
        vec3 origin=radial*(uRadius-.24)+vec3(0,0,g.y);vec4 normalKind;
        float distance=objectCandidate(origin,radial,cell,uTreeProbe,1.0,normalKind);
        if(distance>1e19){outColor=vec4(0);return;}
        vec3 hit=origin+radial*distance;float height=uRadius-length(hit.xy),margin=1e20;
        ivec2 at=clamp(ivec2(floor(groundAtlas(groundCoordinates(hit))*vec2(uObjectBoundsGrid))),ivec2(0),uObjectBoundsGrid-1);
        for(int level=0;level<uObjectBoundsLevels;level++)margin=min(margin,texelFetch(uObjectBounds,at>>level,level).r-height);
        outColor=vec4(1,margin,normalKind.w,height);
      }`;
    const shifts=[[-.003,-.003],[0,-.003],[.003,-.003],[-.003,0],[0,0],[.003,0],[-.003,.003],[0,.003],[.003,.003]];
    for(const tree of [true,false])for(const shift of shifts) {
      const pixels=f.draw(fragment,128,64,{uTreeProbe:{value:tree},uShift:{value:shift},uSeamProbe:{value:false},uProbeSize:{value:[128,64]}});
      for(let i=0;i<pixels.length;i+=4)if(pixels[i]>0) {
        if(tree)trees++;else houses++;
        minimum=Math.min(minimum,pixels[i+1]);
      }
    }
    const sparse=objectBoundsFixture(true);sparse.bounds.prepare(sparse.renderer);
    let seamHits=0,seamMinimum=Infinity;
    for(const x of [-.006,0,.006])for(const y of [-.003,0,.003]){
      const pixels=sparse.draw(fragment,4,256,{uTreeProbe:{value:true},uShift:{value:[x,y]},uSeamProbe:{value:true},uProbeSize:{value:[4,256]}});
      for(let i=0;i<pixels.length;i+=4)if(pixels[i]>0){seamHits++;seamMinimum=Math.min(seamMinimum,pixels[i+1]);}
    }
    const errors=[f.renderer.getContext().getError(),sparse.renderer.getContext().getError()];f.dispose();sparse.dispose();
    return {trees,houses,minimum,seamHits,seamMinimum,errors};
  });
  expect(result.errors).toEqual([0,0]);
  expect(result.seamHits).toBeGreaterThan(0);
  expect(result.seamMinimum).toBeGreaterThanOrEqual(-.00005);
  expect(result.trees).toBeGreaterThan(1000);
  expect(result.houses).toBeGreaterThan(10);
  expect(result.minimum).toBeGreaterThanOrEqual(-.00005);
});

test('height skips preserve nearest geometry and invalidate before same-size terrain rebakes',async({page})=>{
  await openIsolatedPage(page);
  const result=await page.evaluate(async()=>{
    const module='/tests/browser/object-bounds-fixture.ts',{objectBoundsFixture}=await import(module),f=objectBoundsFixture();
    const fragment=`uniform int uRayCase;out vec4 outColor;
      void main(){
        vec2 uv=gl_FragCoord.xy/vec2(32);float angle=uv.x*2.0*PI;
        vec3 radial=normalize(vec3(cos(angle),sin(angle),0)),tangent=vec3(-radial.y,radial.x,0),p,d;
        if(uRayCase==0){p=vec3(0,0,-.3);d=normalize(radial+vec3(0,0,(uv.y*2.0-1.0)*2.0));}
        else {
          vec2 g=vec2(mod(angle+1.5*PI,2.0*PI)*uRadius,(uv.y-.5)*uLength*.8);
          float height=terrainAtGround(g);p=radial*(uRadius-height-(uRayCase==1?.002:.025))+vec3(0,0,g.y);
          d=uRayCase==1?normalize(tangent*.8-radial*.02+vec3(0,0,.6)):normalize(radial*.0001+vec3(0,0,1));
        }
        vec4 normalKind;vec2 id;float distance=traceInterior(p,d,false,normalKind,id);
        outColor=vec4(distance,normalKind.w,id);
      }`;
    const cases=[];
    for(const raised of [false,true]) {
      if(raised)f.raiseAnchors();
      const before=[];
      for(let ray=0;ray<3;ray++)before.push(f.draw(fragment,32,32,{uRayCase:{value:ray}}));
      f.bounds.prepare(f.renderer);
      for(let ray=0;ray<3;ray++) {
        const after=f.draw(fragment,32,32,{uRayCase:{value:ray}}),reference=before[ray];
        let maxDistance=0,objects=0,different=0;
        for(let i=0;i<after.length;i+=4){
          maxDistance=Math.max(maxDistance,Math.abs(after[i]-reference[i]));objects+=Number(reference[i+1]>.5);
          if(after[i+1]!==reference[i+1]||after[i+2]!==reference[i+2]||after[i+3]!==reference[i+3])different++;
        }
        cases.push({raised,ray,maxDistance,objects,different});
      }
    }
    const error=f.renderer.getContext().getError();f.dispose();return {cases,error};
  });
  expect(result.error).toBe(0);
  expect(result.cases.reduce((sum,c)=>sum+c.objects,0)).toBeGreaterThan(100);
  for(const item of result.cases) {
    expect(item.maxDistance,JSON.stringify(item)).toBeLessThan(.0002);
    expect(item.different,JSON.stringify(item)).toBe(0);
  }
});
