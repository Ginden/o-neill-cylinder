const float EPS = 0.00005; // 5 cm; geometric offsets only, never an ambient source.
const float SOLAR_RADIUS = 0.00465048; // asin(R_sun / 1 au).
const float SUN_SOLID_ANGLE = 0.000067943107;

bool windowOpening(vec3 p) {
  if (abs(p.z) >= uLength*0.5-0.005) return false;
  float theta = atan(p.y,p.x);
  float phase = (theta+PI*0.5)/(2.0*PI/3.0);
  float margin = abs(fract(phase+0.5)-0.5)-(1.0-uWindowFraction)*0.5;
  float ring = abs(fract((p.z+uLength*0.5)/1.5+0.5)-0.5)*1.5;
  return margin*(2.0*PI/3.0)*uRadius>0.005 && ring>0.005;
}

vec4 glassIndexAtWavelength() {
  vec4 l2=wavelength*wavelength*1e-6;
  return sqrt(1.0+1.03961212*l2/(l2-0.00600069867)+0.231792344*l2/(l2-0.0200179144)+1.01046945*l2/(l2-103.560653));
}
// Thin-plate reflectance and transmittance at each path wavelength. A parallel
// plate does not bend rays, so all wavelengths keep one direction.
void glassPlate(float cosine,out vec4 reflectance,out vec4 transmittance) {
  float c = clamp(abs(cosine),0.0,1.0);
  vec4 eta=glassIndex;
  vec4 ct = sqrt(1.0-(1.0-c*c)/(eta*eta));
  vec4 rs = (c-eta*ct)/(c+eta*ct);
  vec4 rp = (eta*c-ct)/(eta*c+ct);
  vec4 fs=rs*rs,fp=rp*rp;
  vec4 attenuation=pow(vec4(uWindowTransmission),1.0/ct);
  // Preserve s/p through the internal bounces, then average for unpolarized
  // incident light. Averaging first biases oblique plate reflection.
  vec4 ts=(1.0-fs)*(1.0-fs)*attenuation/max(vec4(1e-8),1.0-fs*fs*attenuation*attenuation);
  vec4 tp=(1.0-fp)*(1.0-fp)*attenuation/max(vec4(1e-8),1.0-fp*fp*attenuation*attenuation);
  reflectance=0.5*(fs+fp+attenuation*(fs*ts+fp*tp));
  transmittance=0.5*(ts+tp);
}

// Shaders without the baked terrain pyramid (raw test fixtures) assume this
// slope bound for |∇h|. It is not certified: relief, narrow strips and the
// filtered atlas can exceed it. Production programs read uTerrainBounds.
const float TERRAIN_SLOPE = 1.5;

// Distance to the half-plane at polar angle offset delta from p's, if the ray
// reaches it before limit (a straight line turns monotonically by under π).
float angleCrossing(vec3 p,vec3 d,float cross,float delta,float limit) {
  float s=sin(delta),c=cos(delta),denominator=c*cross-s*dot(p.xy,d.xy);
  if (abs(denominator)<1e-12) return limit;
  float crossing=dot(p.xy,p.xy)*s/denominator;
  return crossing>=0.0 ? min(crossing,limit) : limit;
}

// Terrain exists only inside land sectors. Cross an intervening window in
// one step, even when a nearly axial ray stays close to its terrace face.
float nextLandSector(vec3 p,vec3 d,float phase,float limit) {
  float cross=p.x*d.y-p.y*d.x;
  if (abs(cross)<1e-12) return limit;
  float halfWidth=(1.0-uWindowFraction)*0.5;
  float edge=cross>0.0 ? ceil(phase+halfWidth)-halfWidth : floor(phase-halfWidth)+halfWidth;
  return angleCrossing(p,d,cross,(edge-phase)*SECTOR_ANGLE,limit);
}
// Where the ray leaves the land sector containing p. Heights are continuous
// only within a strip: the next strip starts behind a terrace face.
float landSectorExit(vec3 p,vec3 d,float phase,float limit) {
  float cross=p.x*d.y-p.y*d.x;
  if (abs(cross)<1e-12) return limit;
  float halfWidth=(1.0-uWindowFraction)*0.5,centre=floor(phase+0.5);
  float delta=(centre+(cross>0.0 ? halfWidth : -halfWidth)-phase)*SECTOR_ANGLE;
  return delta*cross<=0.0 ? 0.0 : angleCrossing(p,d,cross,delta,limit);
}

// How far a ray at q, `above` over the filtered terrain inside a land sector,
// can advance without crossing it. The baked pyramid (object-bounds.ts) gives
// each cell's maximum height and slope. A cell the ray passes above is skipped
// to its exit; elsewhere the step stays inside the cell and is bounded by the
// rate at which clearance can close:
//   d(above)/dt ≥ −(v + k·√(1−v²)),  k = |∇h|·R/r,
// where v is the outward radial speed. Ground coordinates measure arc length
// at the wall, so angular travel at radius r < R moves them R/r faster. Along
// a straight line v grows by at most 1/r per unit length, and limiting the
// step to 5% of r keeps r ≥ 0.95 r.
float terrainStep(vec3 q,vec3 d,float radius,float above,float limit) {
  float slope=TERRAIN_SLOPE;
#ifdef BAKED_TERRAIN
  if (uTerrainBoundsLevels>0) {
    ivec2 grid=uTerrainBoundsGrid;
    // Terrain texel size; patch (i, j) spans texel centres i..i+1, j..j+1.
    vec2 spacing=vec2(2.0*PI*uRadius,uLength)/vec2(grid.x,grid.y+1);
    int level=int(clamp(floor(log2(max(1.0,4.0*above/min(spacing.x,spacing.y)))),0.0,float(uTerrainBoundsLevels-1)));
    float cross=q.x*d.y-q.y*d.x;
    vec2 at=(groundCoordinates(q)+vec2(0.0,uLength*0.5))/spacing-0.5;
    // Bias forward so a point on a cell boundary reads the cell ahead.
    at+=sign(vec2(cross,d.z))*1e-4;
    at.x=mod(at.x,float(grid.x));
    ivec2 cell=clamp(ivec2(floor(at)),ivec2(0),grid-1)>>level;
    vec2 bound=texelFetch(uTerrainBounds,cell,level).rg;
    vec2 low=vec2(cell<<level),high=min(vec2((cell+1)<<level),vec2(grid));
    float edge=limit;
    if (abs(cross)>1e-12) edge=angleCrossing(q,d,cross,((cross>0.0 ? high.x : low.x)-at.x)*spacing.x/uRadius,edge);
    // The first and last at rows extend to the endcaps (clamped atlas).
    if (d.z>1e-10 && high.y<float(grid.y)) edge=min(edge,max(0.0,(high.y-at.y)*spacing.y/d.z));
    if (d.z<-1e-10 && low.y>0.0) edge=min(edge,max(0.0,(low.y-at.y)*spacing.y/d.z));
    float top=uRadius-bound.r;
    if (radius<top) return min(edge,emptyCylinderInterval(q,d,top,edge).y);
    slope=bound.g;limit=edge;
  }
#endif
  float reach=min(limit,0.05*radius);
  float k=slope*uRadius/max(radius-reach,1e-6),v0=dot(d.xy,q.xy)/max(radius,1e-6);
  float v1=min(1.0,v0+reach/max(radius-reach,1e-6)),peak=inversesqrt(1.0+k*k);
  float approach=v0<=peak && peak<=v1 ? sqrt(1.0+k*k)
    : max(v0+k*sqrt(max(0.0,1.0-v0*v0)),v1+k*sqrt(max(0.0,1.0-v1*v1)));
  return approach>0.0 ? min(reach,above/approach) : reach;
}

float traceTerrain(vec3 p,vec3 d,float boundary) {
  float innerRadius=max(0.0,uRadius-1.84*uTerrainHeight);
  vec2 core=emptyCylinderInterval(p,d,innerRadius,boundary);
  float enter=core.x,leave=core.y;
  float t=0.0,previous=0.0;
  for (int i=0;i<4096;i++) {
    if (t>=enter && t<leave-EPS && t<boundary) {previous=t;t=min(leave,boundary);continue;}
    // Steps never pass terrain, so reaching the analytic hull/endcap distance
    // is open. Its rounded wall term must not start a bisection over the last
    // (possibly kilometre-long) step and report terrain short of a window.
    if (t>=boundary) return boundary;
    vec3 q=p+d*t;
    float above,sdf=baseDistance(q,above);
    if (sdf<EPS) {
      if (sdf<0.0) {
        float lo=previous,hi=t;
        for (int j=0;j<12;j++) {float mid=(lo+hi)*0.5,h;if (baseDistance(p+d*mid,h)>0.0) lo=mid;else hi=mid;}
        t=(lo+hi)*0.5;
      }
      return min(t,boundary);
    }
    previous=t;
    float radius=length(q.xy),phase=(atan(q.y,q.x)+PI*0.5)/SECTOR_ANGLE;
    float landDistance=radius*sin(((1.0-uWindowFraction)*0.5-abs(fract(phase+0.5)-0.5))*SECTOR_ANGLE);
    // A radial ray changes angle by π across the axis. Stop at the empty
    // core first, then resume at its far side with the new sector identity.
    float limit=t<enter ? min(enter-t,boundary-t) : boundary-t;
    // Outside land the solid is only the terrace faces, which this crossing reaches.
    if (landDistance<0.0) {t+=max(EPS*0.5,nextLandSector(q,d,phase,limit));continue;}
    t+=max(EPS*0.5,terrainStep(q,d,radius,above,landSectorExit(q,d,phase,limit)));
  }
  return min(t,boundary);
}

// One terrain march and one analytic object walk. Shadow queries may stop at
// any obstruction; transport and guides receive the nearest kind/id/normal.
float traceInterior(vec3 p,vec3 d,bool shadow,out vec4 normalKind,out vec2 id) {
  float boundary=boundaryDistance(p,d),terrain=traceTerrain(p,d,boundary);
  normalKind=vec4(0.0);id=vec2(0.0);
  if (shadow && terrain<boundary-EPS*4.0) return terrain;
  return traceObjects(p,d,terrain,shadow,normalKind,id);
}

float mirrorHit(vec3 p, vec3 d, int index) {
  float denominator=dot(d,uMirrorNormal[index]);
  if (abs(denominator)<1e-7) return 1e20;
  float t=dot(uMirrorCenter[index]-p,uMirrorNormal[index])/denominator;
  if (t<=EPS) return 1e20;
  vec3 relative=p+d*t-uMirrorCenter[index];
  return abs(dot(relative,uMirrorAcross[index]))<=uMirrorSize.x && abs(dot(relative,uMirrorAlong[index]))<=uMirrorSize.y ? t : 1e20;
}

float shellHit(vec3 p, vec3 d) {
  float a=dot(d.xy,d.xy), b=dot(p.xy,d.xy), c=dot(p.xy,p.xy)-uRadius*uRadius;
  float disc=b*b-a*c;
  float t=1e20;
  if (a>1e-10 && disc>=0.0) {
    float root=sqrt(disc);
    float near=(-b-root)/a,far=(-b+root)/a;
    if (near>EPS && abs(p.z+d.z*near)<=uLength*0.5) t=near;
    else if (far>EPS && abs(p.z+d.z*far)<=uLength*0.5) t=far;
  }
  if (abs(d.z)>1e-10) for (int i=0;i<2;i++) {
    float z=i==0 ? -uLength*0.5 : uLength*0.5;
    float cap=(z-p.z)/d.z;
    if (cap>EPS && length((p+d*cap).xy)<=uRadius) t=min(t,cap);
  }
  return t;
}

// Trace the actual exterior geometry, including the reflecting face and blockers.
// Result contains throughput; outgoing direction can change at a mirror.
// `mirrors` lists the panels met in order, as base-4 digits of index + 1 (0:
// none), so a route is identified exactly rather than by its final direction.
float exteriorPath(inout vec3 p, inout vec3 d, out int mirrors) {
  float weight=1.0;
  mirrors=0;
  for (int bounce=0;bounce<8;bounce++) {
    float closest=shellHit(p,d);
    int panel=-1;
    for (int i=0;i<3;i++) {
      if (i>=uMirrorCount) break;
      float t=mirrorHit(p,d,i);
      if (t<closest) {closest=t;panel=i;}
    }
    if (closest>1e19) return weight;
    if (panel<0 || dot(d,uMirrorNormal[panel])<=0.0) return 0.0;
    p+=d*closest;
    d=reflect(d,uMirrorNormal[panel]);
    p+=d*(EPS*4.0);
    weight*=uMirrorReflectivity;
    mirrors=mirrors*4+panel+1;
  }
  return 0.0;
}

// Light on the raster preview is cached in a surface atlas: the wall (ground
// angle × axial position, as atlasCoordinates) fills the lower two thirds, and
// the endcaps at z = −L/2 and +L/2, as x–y squares, the left and right halves
// of the top third.
const float ATLAS_WALL=2.0/3.0;
vec2 surfaceAtlasCoordinates(vec3 p,bool endcap) {
  if (endcap) {
    // Keep the cap identity at the exact seam between the two squares.
    vec2 square=clamp(p.xy/(2.0*uRadius)+0.5,1e-6,1.0-1e-6);
    return vec2((square.x+(p.z>0.0 ? 1.0 : 0.0))*0.5,ATLAS_WALL+square.y*(1.0-ATLAS_WALL));
  }
  vec2 uv=atlasCoordinates(p);
  return vec2(uv.x,uv.y*ATLAS_WALL);
}
// Filtered atlas lookup, offset by whole texels, that stays within the texel
// centres of one region: the wall (which wraps around) or one endcap.
vec3 surfaceAtlasLight(sampler2D atlas,vec2 uv,bool endcap,vec2 offset) {
  vec2 size=vec2(textureSize(atlas,0)),margin=0.5/size;
  vec2 low=endcap ? vec2(uv.x<0.5 ? 0.0 : 0.5,ATLAS_WALL) : vec2(-1e3,0.0);
  vec2 high=endcap ? low+vec2(0.5,1.0-ATLAS_WALL) : vec2(1e3,ATLAS_WALL);
  vec2 lookup=uv+offset/size;
  if (endcap) {
    vec2 region=high-low;
    vec2 disc=(lookup-low)/region*2.0-1.0;
    // Every bilinear corner must stay inside the disc, including diagonal
    // corners. This applies to both the scattered atlas and direct-sun bake.
    // A contributing centre can be almost a full texel from the lookup.
    float radius=1.0-length(2.0/(size*region));
    disc*=min(1.0,radius/max(length(disc),1e-8));
    lookup=low+(disc*0.5+0.5)*region;
  }
  return textureLod(atlas,clamp(lookup,low+margin,high-margin),0.0).rgb;
}
// The surface point at atlas coordinates `uv`: on the terrain, on a pane or
// frame, or on an endcap. False outside the endcap discs.
bool surfaceAtlasPoint(vec2 uv,out vec3 p) {
  if (uv.y<ATLAS_WALL) {
    float theta=uv.x*2.0*PI+PI*0.5,z=(uv.y/ATLAS_WALL-0.5)*uLength;
    float height=windowAt(theta) ? 0.0 : terrainAtGround(vec2(uv.x*2.0*PI*uRadius,z));
    p=vec3(vec2(cos(theta),sin(theta))*(uRadius-height),z);
    return true;
  }
  vec2 square=vec2(fract(uv.x*2.0),(uv.y-ATLAS_WALL)/(1.0-ATLAS_WALL));
  p=vec3((square-0.5)*2.0*uRadius,uv.x<0.5 ? -uLength*0.5 : uLength*0.5);
  return length(p.xy)<uRadius;
}

vec3 interiorNormal(vec3 p) {
  if (abs(p.z)>=uLength*0.5-0.001) return vec3(0,0,-sign(p.z));
  if (windowAt(atan(p.y,p.x)) && abs(length(p.xy)-uRadius)<0.001) return -normalize(vec3(p.xy,0));
  return terrainNormal(p);
}

// Endcaps: concrete and steel structure with concentric service terraces,
// radial ribs and panel-to-panel variation.
vec3 endcapAlbedo(vec3 p) {
  float radius=length(p.xy),angle=atan(p.y,p.x);
  float terrace=fract(radius/0.25);
  float rib=abs(fract(angle/(PI/12.0)+0.5)-0.5)*PI/12.0*radius;
  vec2 panel=floor(vec2(radius/0.06,angle*radius/0.06));
  vec3 color=vec3(0.23,0.28,0.3)*(0.85+0.3*hash(panel+vec2(p.z>0.0 ? 7.0 : 3.0,0.0)));
  color=mix(color,vec3(0.12,0.13,0.13),1.0-smoothstep(0.0,0.06,terrace));
  return mix(color,vec3(0.36,0.37,0.36),1.0-smoothstep(0.004,0.008,rib));
}

vec3 materialAlbedo(vec3 p, vec3 n, float kind, vec2 id) {
  if (abs(p.z)>=uLength*0.5-0.001) return endcapAlbedo(p);
  if (windowAt(atan(p.y,p.x)) && abs(length(p.xy)-uRadius)<0.001) return vec3(0.38,0.43,0.46);
  return kind>0.5 ? objectAlbedo(p,kind,id) : groundAlbedo(p,n);
}
// Shading normal: smooth terrain slopes with metre-scale relief, and leaf
// clumps on crowns. The geometric normal still offsets and bounds new rays.
vec3 shadingNormal(vec3 p,vec3 geometric,float kind,vec2 id) {
  if (abs(length(p.xy)-uRadius)<0.001) return geometric;
  if (kind<0.5) {
    // Exposed terrace faces keep their angular normals.
    if (abs(dot(geometric.xy,normalize(p.xy)))<0.7) return geometric;
    return terrainShadingNormal(p);
  }
  if (kind>1.5) return geometric;
  vec2 g=groundCoordinates(p)*1300.0;
  vec3 clumps=vec3(noise(g),noise(g+31.0),noise(g+57.0))-0.5;
  return normalize(geometric+clumps*0.9);
}
