import { describe,expect,it } from 'vitest';
import { defaults } from '../src/settings';
import { boundaryDistance,directIllumination,routeThroughput } from '../src/physics';
import { dot,exteriorPath,glassPlate,glassReflectance,intersectMirror,mirrorGeometry,paneRouteSources,reflect,shellHit,sunDirection,windowOpening } from '../src/optics';
import { cloudMajorants } from '../src/render/majorant';
import { plateReference } from './glass-reference';

describe('explicit solar optics',()=>{
  it('redirects one axial Sun according to each panel normal and deployment',()=>{
    const sun=sunDirection(defaults);
    for (const panel of mirrorGeometry(defaults)) {
      const direction=reflect(sun,panel.normal);
      expect(direction[2]).toBeCloseTo(0,10);
      expect(dot(direction,panel.across)).toBeCloseTo(0,10);
      expect(dot(direction,direction)).toBeCloseTo(1,10);
      expect(dot(direction,panel.normal)).toBeCloseTo(-dot(sun,panel.normal),10);
    }
    const tilted=mirrorGeometry({...defaults,mirrorTilt:15})[0];
    expect(reflect(sun,tilted.normal)[2]).toBeCloseTo(-0.5,10);
  });
  it('clips illumination to finite panels and rejects misses, parallel rays, and hits behind the ray',()=>{
    const panel=mirrorGeometry(defaults)[1];
    expect(intersectMirror([0,0,0],[0,1,0],panel)).toBeCloseTo(panel.center[1],8);
    expect(intersectMirror([panel.halfWidth+0.1,0,0],[0,1,0],panel)).toBe(Infinity);
    expect(intersectMirror([0,0,0],[0,-1,0],panel)).toBe(Infinity);
    expect(intersectMirror([0,0,0],panel.across,panel)).toBe(Infinity);
    expect(directIllumination([0,-3.5,0.5],defaults)).toBeGreaterThan(0.6);
    expect(directIllumination([0,-3.5,0.5],{...defaults,mirrorReflectivity:0})).toBe(0);
    expect(directIllumination([0,-3.5,0.5],{...defaults,sunElevation:-90})).toBe(0);
  });
  it('blocks a lit mirror whose leg to the Sun crosses the hull',()=>{
    const s={...defaults,sunAzimuth:0,sunElevation:45},p=[11/6,19/6,-5.75],panels=mirrorGeometry(s);
    // The route through mirror 3 leaves by a pane and meets that panel's
    // reflecting face first; the old model accepted it as 0.577 illumination.
    const d=reflect(sunDirection(s),panels[2].normal),t=boundaryDistance(p,d,s.radius,s.length);
    const exit=p.map((v,i)=>v+d[i]*(t+1e-4)),hit=intersectMirror(exit,d,panels[2]);
    expect(windowOpening(p.map((v,i)=>v+d[i]*t),s)).toBe(true);
    expect(Math.min(...panels.map(panel=>intersectMirror(exit,d,panel)))).toBe(hit);
    expect(dot(d,panels[2].normal)).toBeGreaterThan(0);
    // From that panel the ray towards the Sun meets the hull 1.05 km on.
    expect(shellHit(exit.map((v,i)=>v+d[i]*hit),sunDirection(s),s.radius,s.length)).toBeCloseTo(1.050,3);
    expect(routeThroughput(p,s)).toEqual([0,0,0,0]);
    expect(directIllumination(p,s)).toBe(0);
    // Positive control under the default axial Sun: one open mirror route.
    expect(routeThroughput([0,-3.5,0.5],defaults)).toEqual([0,0,0.9,0]);
    expect(directIllumination([0,-3.5,0.5],defaults)).toBeCloseTo(0.74358,5);
  });
  it('lets a mirror block from behind and count only routes that reflect',()=>{
    const panel=mirrorGeometry(defaults)[1],offset=(k:number)=>panel.center.map((v,i)=>v+panel.normal[i]*k);
    expect(exteriorPath(offset(0.5),panel.normal.map(v=>-v),defaults,[panel])).toMatchObject({weight:0,bounces:0});
    expect(exteriorPath(offset(-0.5),panel.normal,defaults,[panel]).bounces).toBe(1);
    // With the Sun in the plane of mirror 2, its "reflection" is the direct
    // beam; that light is counted once, as without mirrors.
    const grazing={...defaults,sunAzimuth:90,sunElevation:45};
    expect(dot(sunDirection(grazing),mirrorGeometry(grazing)[1].normal)).toBeCloseTo(0,12);
    for (const p of [[0.1859,-0.5799,2.6098],[-1.1026,-2.5561,2.1355]]) {
      const lit=directIllumination(p,grazing);
      expect(lit).toBeGreaterThan(0.4);
      expect(routeThroughput(p,grazing)[2]).toBe(0);
      expect(lit).toBeCloseTo(directIllumination(p,{...grazing,lightMode:'sun'}),12);
    }
  });
  it('treats structural rings and window edges as occluders, not cosmetic lines',()=>{
    expect(windowOpening([0,4,0.5],defaults)).toBe(true);
    expect(windowOpening([0,4,0],defaults)).toBe(false);
    expect(windowOpening([0,4,12],defaults)).toBe(false);
    expect(windowOpening([0,-4,0.5],defaults)).toBe(false);
  });
  it('accounts for both glass interfaces and reduces transmission at grazing angles',()=>{
    const single=((1.52-1)/(1.52+1))**2;
    expect(glassReflectance(1)).toBeCloseTo(2*single/(1+single),10);
    expect(glassReflectance(0.1)).toBeGreaterThan(0.5);
    expect(glassReflectance(0)).toBeCloseTo(1,10);
    expect(glassReflectance(-0.1)).toBeCloseTo(glassReflectance(0.1),10);
    const opaque=glassPlate(1,0);
    expect(opaque.reflectance).toBeCloseTo(single,10); // Only the front interface survives.
    expect(opaque.transmission).toBe(0);
    const absorbing=glassPlate(1,0.8);
    expect(absorbing.reflectance+absorbing.transmission).toBeLessThan(1);
    expect(glassPlate(0.1,0.8).transmission).toBeLessThan(absorbing.transmission);
  });
  it('matches a polarized internal-ray walk for unpolarized light through a plate',()=>{
    for (const angle of [0,30,60,75,80,85,89,89.9,90]) for (const bulk of [0,0.2,0.9,1]) {
      const reference=plateReference(angle,bulk,1.52);
      for (const side of [-1,1]) {
        const actual=glassPlate(side*Math.cos(angle*Math.PI/180),bulk);
        expect(actual.reflectance,`reflection at ${angle}°, bulk ${bulk}`).toBeCloseTo(reference.reflectance,10);
        expect(actual.transmission,`transmission at ${angle}°, bulk ${bulk}`).toBeCloseTo(reference.transmission,10);
        expect(actual.reflectance+actual.transmission).toBeLessThanOrEqual(1+1e-12);
      }
    }
  });
});

describe('sunlight reflected by panes',()=>{
  it('searches routes only where light entering one window can meet another',()=>{
    // The default mirrors and a Sun on the 90° azimuth send light onto land.
    expect(paneRouteSources(defaults)).toEqual([false,false,false,false]);
    expect(paneRouteSources({...defaults,lightMode:'sun',sunElevation:30})).toEqual([false,false,false,false]);
    // Along the axis no light crosses the habitat at all.
    expect(paneRouteSources({...defaults,lightMode:'sun',sunAzimuth:59,sunElevation:90})[0]).toBe(false);
    // Off the symmetric azimuths a direct beam reaches the panes across.
    expect(paneRouteSources({...defaults,lightMode:'sun',sunAzimuth:59,sunElevation:-37})).toEqual([true,false,false,false]);
  });
});

describe('heterogeneous medium bounds',()=>{
  it('bounds every trilinear cell, including clamped edges and a narrow dense cloud',()=>{
    const n=3,data=new Float32Array(n*n*n);
    data[1+n*(1+n)]=0.002;
    const bounds=cloudMajorants(data,[n,n,n]);
    for (let z=0;z<=n;z++) for (let y=0;y<=n;y++) for (let x=0;x<=n;x++) {
      let interpolated=0;
      for (let dz=0;dz<2;dz++) for (let dy=0;dy<2;dy++) for (let dx=0;dx<2;dx++) {
        const ix=Math.max(0,Math.min(n-1,x-1+dx)),iy=Math.max(0,Math.min(n-1,y-1+dy)),iz=Math.max(0,Math.min(n-1,z-1+dz));
        interpolated+=data[ix+n*(iy+n*iz)]/8*150000;
      }
      expect(bounds[x+(n+1)*(y+(n+1)*z)]).toBeGreaterThanOrEqual(interpolated);
    }
    expect(bounds[1+4*(1+4)]).toBeGreaterThan(300);
    expect(bounds[0]).toBe(0);
  });
});
