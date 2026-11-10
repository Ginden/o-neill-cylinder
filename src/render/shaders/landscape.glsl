// Procedural land use in ground coordinates (arc length at the wall, axial z),
// in kilometres. Trees and houses are explicit upright geometry standing on the
// terrain at their own centers; the baked land-cover atlas decides where.
// CANOPY_TOP bounds them above the local terrain: crowns reach 29 m above their
// base, which can sit 8 m above terrain within their 5.5 m radius on 1.5 slopes.
const float CANOPY_TOP = 0.04;
const float TREE_CELL = 0.008;
const float CROWN_RADIUS = 0.00552; // 4.8 m × the maximum 1.15 size variation.
const float HOUSE_CELL = 0.03;
const float ROAD_HALF_WIDTH = 0.0035;

vec2 groundAtlas(vec2 g) {return vec2(g.x / (2.0 * PI * uRadius), g.y / uLength + 0.5);}
// Atlas texels are fetched at the base level: random ray directions have no
// meaningful screen-space derivatives for automatic mip selection.
vec4 coverAt(vec2 g) {return textureLod(uLandCover, groundAtlas(g), 0.0);}

// The valley road follows one bank of the river at a varying distance.
float roadOffset(float z, float strip) {
  float side = mod(strip, 2.0) < 0.5 ? 1.0 : -1.0;
  float amplitude = clamp(landHalfWidth() / 2.2, 0.15, 1.0);
  return riverCenter(z, strip) + side * amplitude * (0.2 + 0.07 * sin(z * 0.37 + strip * 1.9));
}
float roadDistance(vec2 g) {return abs(stripOffset(g) - roadOffset(g.y, stripIndex(g)));}

struct Field {
  float edge;   // distance to the nearest field boundary
  float hedge;  // distance to a hedged parcel boundary
  float track;  // distance to a farm track
  float id;     // per-field random value
  float crop;   // per-field crop selector
  float rows;   // coordinate across the sowing direction
};

// Staggered rows of warped parcels, each split into one to three strip fields.
Field fieldAt(vec2 g) {
  float strip = stripIndex(g);
  vec2 warp = vec2(noise(g * 0.7 + 13.0 + strip), noise(g * 0.7 + 47.0 - strip)) - 0.5;
  vec2 frequency = vec2(3.3, 2.5);
  vec2 plots = (g + warp * 0.16) * frequency;
  float row = floor(plots.y);
  plots.x += hash(vec2(row, 19.0 + strip)) * 0.85;
  vec2 cell = floor(plots), f = fract(plots);
  vec2 edge = min(f, 1.0 - f) / frequency;
  float edgeX = f.x < 0.5 ? cell.x : cell.x + 1.0;
  float edgeY = f.y < 0.5 ? row : row + 1.0;
  bool hedgeX = hash(vec2(edgeX, row) + vec2(71.0, 13.0 * strip)) < 0.5;
  // Row boundaries are shared by staggered parcels; hedges run in 400 m sections.
  bool hedgeY = hash(vec2(floor(g.x * 2.5), edgeY) + vec2(5.0, 91.0 + strip)) < 0.4;
  bool trackY = hash(vec2(floor(g.x * 1.5), edgeY) + vec2(17.0, 3.0 + strip)) < 0.3;
  Field field;
  field.hedge = min(hedgeX ? edge.x : 1.0, hedgeY ? edge.y : 1.0);
  field.track = trackY && !hedgeY ? edge.y : 1.0;
  bool alongU = hash(cell + vec2(9.0, strip)) < 0.55;
  float parts = floor(hash(cell + vec2(3.0, strip)) * 3.0) + 1.0;
  float split = (alongU ? f.y : f.x) * parts;
  float inner = min(fract(split), 1.0 - fract(split)) / parts / (alongU ? frequency.y : frequency.x);
  field.edge = min(min(edge.x, edge.y), inner);
  vec2 id = cell * 3.0 + vec2(floor(split), strip * 7.0);
  field.id = hash(id + 29.0);
  field.crop = hash(id + 31.0);
  field.rows = alongU ? g.y : g.x;
  return field;
}

// Villages straddle the valley road every few kilometres.
float villageDensity(vec2 g) {
  float strip = stripIndex(g);
  float along = noise(vec2(g.y * 0.6 + strip * 5.3, strip * 17.0 + 5.0));
  float spread = 0.07 + 0.08 * noise(g * 3.0 + 31.0);
  float road = roadDistance(g);
  float core = smoothstep(0.58, 0.7, along) * exp(-road * road / (spread * spread));
  return core * smoothstep(0.02, 0.06, riverEdge(g));
}
// Houses keep clear of the road; the density decides which 30 m lots are built.
float buildingDensity(vec2 g) {
  return villageDensity(g) * smoothstep(0.009, 0.014, roadDistance(g) - ROAD_HALF_WIDTH);
}

// Night emission: lit patches within settlements (2 cd/m², 2800 K).
float settlementLamp(vec2 g) {
  return step(0.2, villageDensity(g)) * step(0.94, hash(floor(g * 80.0)));
}

float forestDensity(vec2 g) {
  float strip = stripIndex(g);
  vec2 q = g + vec2(strip * 23.0, strip * 7.0);
  float across = abs(stripOffset(g)) / landHalfWidth();
  float woodland = fbm(q * 1.2 + 70.0) + 0.09 * (noise(q * 16.0) - 0.5) + 0.3 * smoothstep(0.4, 0.95, across);
  return smoothstep(0.6, 0.64, woodland) * smoothstep(0.08, 0.2, riverEdge(g));
}

// Baked land cover: tree probability, tree size, and binary tree and building
// occupancy. Averaged mip levels of a binary flag are zero only where the whole
// block is empty, which lets rays skip open land.
vec4 landCover(vec2 g) {
  float edge = landHalfWidth() - abs(stripOffset(g));
  if (edge < 0.012) return vec4(0.0);
  float river = riverEdge(g);
  float road = roadDistance(g) - ROAD_HALF_WIDTH;
  Field field = fieldAt(g);
  float village = villageDensity(g);
  float forest = forestDensity(g) * (1.0 - smoothstep(0.05, 0.2, village));
  float riparian = smoothstep(0.003, 0.006, river) * (1.0 - smoothstep(0.012, 0.024, river)) * (0.35 + 0.65 * noise(g * 40.0));
  float hedge = (1.0 - smoothstep(0.0015, 0.0045, field.hedge)) * smoothstep(0.25, 0.45, noise(g * 45.0 + 7.0));
  vec2 loneCell = floor(g / 0.06);
  vec2 lonePoint = (loneCell + 0.5) * 0.06;
  float lone = hash(loneCell + 211.0) < 0.05 ? 1.0 - smoothstep(0.003, 0.005, length(g - lonePoint)) : 0.0;
  float cover = max(max(forest, riparian * 0.9), max(hedge * 0.85, max(village * 0.14, lone)));
  cover *= step(0.003, river) * smoothstep(0.003, 0.007, road) * step(0.004, field.track);
  float size = forest > 0.5 ? 1.0 : riparian > 0.2 ? 0.7 : 0.45;
  // RGBA8 rounds below 0.5/255 to zero; occupancy covers every stored cover value.
  // Lots are built above 0.06 density. Occupancy is dilated by 15 m and uses a
  // lower threshold, so it covers houses (12 m from their lot center) and texels.
  float building = buildingDensity(g);
  for (int i = 0; i < 4; i++) building = max(building, buildingDensity(g + vec2(i < 2 ? 0.015 : -0.015, i % 2 == 0 ? 0.015 : -0.015)));
  return vec4(cover, size, step(0.03, building), step(0.4 / 255.0, cover));
}

float terrainAtGround(vec2 g) {
  return uCachedTerrain ? textureLod(uTerrain, groundAtlas(g), 0.0).r : groundHeight(g);
}
// Object anchors only need decimetres; full-precision float filtering is slow.
float anchorHeight(vec2 g) {
  return uCachedTerrain ? textureLod(uAnchorTerrain, groundAtlas(g), 0.0).r : groundHeight(g);
}

// Cached lighting sees the full landscape, independently of the observer.
bool cameraClearing=true;
// Remove whole objects whose footprint overlaps the observer's clearing.
// Wrap the arc distance so the clearing also works across the atlas seam.
bool clearedObject(vec2 center, float extent, float top) {
  if (!cameraClearing || uObjectClearing.z <= 0.0) return false;
  vec2 offset = center - uObjectClearing.xy;
  offset.x = mod(offset.x + PI * uRadius, 2.0 * PI * uRadius) - PI * uRadius;
  return length(offset) < uObjectClearing.z + extent * uRadius / (uRadius - top);
}

// An empty linearly filtered mip texel guarantees half a mip cell of clearance
// along each atlas axis. Subtract one base texel for bilinear anchor sampling,
// then the object's footprint. Convert angular separation to a chord bound at
// the smallest possible object radius, including terrain. Fixed metre bounds
// are unsafe when a small habitat makes these texels smaller than a crown.
float occupancyClearance(vec3 p,float level,float extent) {
  vec2 texel=vec2(2.0*PI*uRadius,uLength)/vec2(textureSize(uLandCover,0));
  vec2 gap=texel*(exp2(level-1.0)-1.0);
  float radius=min(length(p.xy),max(0.0,uRadius-1.84*uTerrainHeight-CANOPY_TOP));
  return min(radius*sin(min(gap.x/uRadius,PI*0.5)),gap.y)-extent;
}


float terrainAt(vec3 p) {return terrainAtGround(groundCoordinates(p));}

// Terrain is a solid clipped to each land sector, including its exposed
// terrace sides. Switching heights abruptly at the edge was not a distance
// field: it invented radial normals on these angular faces.
float baseDistance(vec3 p, out float above) {
  float theta = atan(p.y, p.x);
  float radius = length(p.xy);
  float phase = (theta + PI * 0.5) / SECTOR_ANGLE;
  float margin = ((1.0 - uWindowFraction) * 0.5 - abs(fract(phase + 0.5) - 0.5)) * SECTOR_ANGLE;
  float landDistance = radius * sin(margin);
  above = uRadius - radius - terrainAt(p);
  float terrainDistance = max(above, -landDistance);
  return min(min(uRadius - radius, terrainDistance), uLength * 0.5 - abs(p.z));
}

// Ray primitives use each object's upright local 3D frame. This preserves
// curvature while avoiding distance-field stencils on crowns and roofs.
float ellipsoidHit(vec3 p,vec3 d,vec3 radii,out vec3 normal) {
  vec3 q=p/radii,v=d/radii;
  float a=dot(v,v),b=dot(q,v),c=dot(q,q)-1.0;
  float discriminant=b*b-a*c;
  if (discriminant<0.0) return 1e20;
  float near=(-b-sqrt(discriminant))/a,far=(-b+sqrt(discriminant))/a;
  if (far<0.0) return 1e20;
  float t=max(0.0,near);
  vec3 gradient=(p+d*t)/(radii*radii);
  normal=dot(gradient,gradient)>1e-16 ? normalize(gradient) : -d;
  return t;
}

float houseHit(vec3 p,vec3 d,vec3 size,float slope,out vec3 normal,out float kind) {
  float near=0.0,far=1e20,closest=-1e20;
  vec3 insideNormal=vec3(0,1,0);float insideKind=3.0;
  normal=insideNormal;kind=3.0;
  // Two side slabs, two gable ends, the foundation and both roof planes.
  for (int plane=0;plane<7;plane++) {
    vec3 n=plane<2 ? vec3(plane==0 ? -1.0 : 1.0,0,0)
      : plane<4 ? vec3(0,0,plane==2 ? -1.0 : 1.0)
      : plane==4 ? vec3(0,-1,0) : vec3(plane==5 ? -slope : slope,1,0);
    float bound=plane<2 ? size.x : plane<4 ? size.z : plane==4 ? 0.008 : size.y+size.x*slope;
    float outside=dot(n,p)-bound,speed=dot(n,d),faceKind=plane<4 ? 2.0 : 3.0;
    float signedDistance=outside/length(n);
    if (signedDistance>closest) {closest=signedDistance;insideNormal=normalize(n);insideKind=faceKind;}
    if (abs(speed)<1e-9) {if (outside>0.0) return 1e20;continue;}
    float t=-outside/speed;
    if (speed<0.0) {if (t>near) {near=t;normal=normalize(n);kind=faceKind;}}
    else far=min(far,t);
    if (near>far) return 1e20;
  }
  if (far<0.0) return 1e20;
  if (near==0.0) {normal=insideNormal;kind=insideKind;}
  return near;
}

// One procedural candidate, shared by the DDA and geometry tests. Distances
// are relative to a nearby ray point, avoiding quadratic cancellation when
// the camera is kilometres away from a metre-sized crown.
float objectCandidate(vec3 p,vec3 d,vec2 cell,bool tree,float limit,out vec4 normalKind) {
  normalKind=vec4(0.0);
  vec4 a,b;hash8(cell+(tree ? 0.0 : 61.0),a,b);
  vec2 center=tree ? (cell+0.5+(a.xy-0.5)*0.4)*TREE_CELL
    : (cell+0.5)*HOUSE_CELL+(a.xy-0.5)*0.006;
  float angle=center.x/uRadius+PI*0.5;
  // Normalize explicitly: trig length error at kilometre-scale coordinates
  // otherwise moves metre-scale crowns, notably on software renderers.
  vec3 up=-normalize(vec3(cos(angle),sin(angle),0)),tangent=vec3(up.y,-up.x,0);
  vec2 horizontal=vec2(dot(p,tangent),p.z-center.y),travel=vec2(dot(d,tangent),d.z);
  float closest=clamp(-dot(horizontal,travel)/max(dot(travel,travel),1e-20),0.0,limit);
  vec2 nearest=horizontal+travel*closest;
  float extent=tree ? CROWN_RADIUS : 0.0091;
  if (dot(nearest,nearest)>extent*extent) return 1e20;
  vec4 cover=coverAt(center);
  float height,vertical,footprint,top,slope=0.0;
  vec3 size;
  bool rotate=false;
  if (tree) {
    if (cover.r<=a.z) return 1e20;
    height=mix(0.008,0.024,cover.g)*(0.72+0.5*a.w);
    float conifer=step(0.8,b.x)*step(0.9,cover.g);
    float radius=clamp(height*mix(0.3,0.17,conifer),0.0022,0.0048)*(0.85+0.3*b.y);
    vertical=height*mix(0.4,0.46,conifer);size=vec3(radius,vertical,radius);
    footprint=radius;top=height;
  } else {
    if (cover.b==0.0 || buildingDensity(center)*1.3<=max(0.08,a.z)) return 1e20;
    size=vec3(0.0035+0.0015*a.w,0.0045+0.0025*b.y,0.005+0.0025*b.x);
    slope=0.55+0.35*b.z;rotate=b.w>0.7;
    footprint=length(size.xz);top=size.y+size.x*slope;height=0.0;vertical=0.0;
  }
  float anchor=anchorHeight(center);
  if (clearedObject(center,footprint,anchor+top)) return 1e20;
  vec3 q=vec3(horizontal.x,dot(p,up)+uRadius-anchor-(height-vertical),horizontal.y);
  vec3 v=vec3(dot(d,tangent),dot(d,up),d.z),normal;
  if (rotate) {q=q.zyx;v=v.zyx;}
  float kind=1.0,t;
  if (tree) t=ellipsoidHit(q,v,size,normal);
  else t=houseHit(q,v,size,slope,normal,kind);
  if (t>1e19) return t;
  if (rotate) normal=normal.zyx;
  normalKind=vec4(tangent*normal.x+up*normal.y+vec3(0,0,normal.z),kind);
  return t;
}

// Index the cell just ahead of a numerically quantized boundary. Without this
// bias, division can round into the previous cell while its next plane rounds
// to zero distance, repeatedly advancing only 25 mm on nearly axial rays.
// The bias stays inside the candidate stencil's empty border margins.
vec2 objectCell(vec3 p,vec3 d,vec2 g,float spacing) {
  vec2 motion=sign(vec2(p.x*d.y-p.y*d.x,d.z));
  return floor((g+motion*vec2(uRadius,uLength)*2e-6)/spacing);
}

// Next angular half-plane or axial slab after the forward cell's candidates.
float nextObjectCell(vec3 p,vec3 d,vec2 g,float spacing) {
  vec2 cell=objectCell(p,d,g,spacing);
  float cross=p.x*d.y-p.y*d.x,angular=1e20,axial=1e20;
  if (abs(cross)>1e-12) {
    // Work relative to the current angle. Global sin/cos approximation error
    // can otherwise move a nearby grid plane behind the point, skipping cells.
    float delta=((cell.x+(cross>0.0 ? 1.0 : 0.0))*spacing-g.x)/uRadius;
    float radius=length(p.xy),s=sin(delta),c=cos(delta);
    float denominator=c*cross-s*dot(p.xy,d.xy);
    if (abs(denominator)>1e-12) {
      float crossing=radius*radius*s/denominator;
      // An outward ray can approach the next angle without ever reaching it.
      // Its plane intersection is behind the ray, not a zero-distance edge.
      if (crossing>=0.0) angular=crossing;
    }
  }
  if (abs(d.z)>1e-10) axial=max(0.0,((cell.y+(d.z>0.0 ? 1.0 : 0.0))*spacing-p.z)/d.z);
  return min(angular,axial);
}

#ifdef BAKED_TERRAIN
// Maximum height of every object whose footprint overlaps this cell. The
// mip pyramid uses maxima, so each skipped interval is certified empty.
float objectBoundSkip(vec3 p,vec3 d,vec2 g,float radius,float safe,float limit){
 if(uObjectBoundsLevels==0)return 0.0;
 vec2 domain=vec2(2.0*PI*uRadius,uLength),spacing=domain/vec2(uObjectBoundsGrid);
 int level=int(clamp(floor(log2(max(1.0,4.0*safe/min(spacing.x,spacing.y)))),0.0,float(uObjectBoundsLevels-1)));
 float cross=p.x*d.y-p.y*d.x;
 vec2 biased=g+sign(vec2(cross,d.z))*vec2(uRadius,uLength)*2e-6;
 biased.x=mod(biased.x,domain.x);biased.y+=uLength*.5;
 ivec2 cell=clamp(ivec2(floor(biased/spacing)),ivec2(0),uObjectBoundsGrid-1)>>level;
 float height=texelFetch(uObjectBounds,cell,level).r+.00005;
 if(uRadius-radius<=height)return 0.0;
 vec2 low=vec2(cell<<level)*spacing,high=min(vec2((cell+1)<<level),vec2(uObjectBoundsGrid))*spacing;
 float edge=limit;
 if(abs(cross)>1e-12){
  float arc=(cross>0.0?high.x:low.x)-g.x;
  if(arc*cross<0.0)arc+=sign(cross)*domain.x;
  float delta=arc/uRadius,s=sin(delta),c=cos(delta),denominator=c*cross-s*dot(p.xy,d.xy);
  if(abs(denominator)>1e-12){float t=radius*radius*s/denominator;if(t>=0.0)edge=min(edge,t);}
 }
 if(abs(d.z)>1e-10)edge=min(edge,max(0.0,((d.z>0.0?high.y:low.y)-uLength*.5-p.z)/d.z));
 float skip=min(edge,emptyCylinderInterval(p,d,max(0.0,uRadius-height),edge).y);
 return skip>max(safe,.0001)?skip:0.0;
}
#endif

bool landObjects=true;
float traceObjects(vec3 p,vec3 d,float limit,bool shadow,out vec4 normalKind,out vec2 id) {
  normalKind=vec4(0.0);id=vec2(0.0);
  if (!uLandUse || !landObjects) return limit;
  // Even the largest crown is below 29.28 m above its anchor. The global
  // terrain bound includes every anchor; no terrain-slope allowance is needed.
  float inner=max(0.0,uRadius-1.84*uTerrainHeight-0.02928);
  vec2 core=emptyCylinderInterval(p,d,inner,limit);
  float enter=core.x,leave=core.y;
  vec2 previousTree=vec2(-1e8),previousHouse=vec2(-1e8);
  int previousHouseNeighbours=0;
  float t=0.0,best=limit;
  for (int iteration=0;iteration<4096;iteration++) {
    if (t>=best) return best;
    if (t>=enter && t<leave-0.00005) {t=min(leave,best);continue;}
    vec3 q=p+d*t;
    float r=length(q.xy),above=uRadius-r-terrainAt(q);
    float rise=-dot(d.xy,q.xy)/max(r,1e-6);
    float scale=min(1.0,r/uRadius);
    float approach=max(1.5/max(scale,0.1)*sqrt(max(0.0,1.0-rise*rise))-rise,0.1);
    vec2 g=groundCoordinates(q),uv=groundAtlas(g);
    if (cameraClearing && uObjectClearing.z>0.0) {
      vec2 offset=g-uObjectClearing.xy;
      offset.x=mod(offset.x+PI*uRadius,2.0*PI*uRadius)-PI*uRadius;
      float inside=uObjectClearing.z-length(offset);
      // Every object covering this disc was removed by footprint. The global
      // minimum object radius bounds ground-coordinate travel along the ray.
      if (inside>0.0001) {t+=max(0.000025,min(best-t,inside*inner/uRadius));continue;}
    }
    vec4 occupied=textureLod(uLandCover,uv,5.0);
    float treeClear=occupied.a==0.0 ? occupancyClearance(q,5.0,CROWN_RADIUS) : 0.0;
    float houseClear=occupied.b==0.0 ? occupancyClearance(q,5.0,0.012) : 0.0;
    vec4 fine=textureLod(uLandCover,uv,3.0);
    if (treeClear<=0.001 && fine.a==0.0) treeClear=max(treeClear,occupancyClearance(q,3.0,CROWN_RADIUS));
    if (houseClear<=0.001 && fine.b==0.0) houseClear=max(houseClear,occupancyClearance(q,3.0,0.012));
    float empty=min(treeClear,houseClear);
    // The crown can stand upslope of this point. Convert its physical radius
    // to ground arc length, then leave a 2 m pad above the height bound. The
    // pad permits metre-sized progress without creeping toward the canopy.
    float canopy=max(CANOPY_TOP,0.02928+1.5*CROWN_RADIUS*uRadius/max(r,0.1*uRadius)+0.002);
#ifdef BAKED_TERRAIN
    float safe=above>canopy||empty>0.001 ? max(above>canopy?.001*scale:.000025,min(best-t,max(empty,(above-canopy)/approach))) : 0.0;
    // The global empty core handles a possible angle reversal across the axis.
    float skip=objectBoundSkip(q,d,g,r,safe,t<enter?min(best-t,enter-t):best-t);
    if(skip>0.0){t+=skip;continue;}
#endif
    if (above>canopy || empty>0.001) {
      t+=max(above>canopy ? 0.001*scale : 0.000025,min(best-t,max(empty,(above-canopy)/approach)));continue;
    }
    float next=best-t;
    // A newly entered tree cell adds only its new row/column of neighbours.
    // Crowns overhang their 8 m cells, so the initial stencil is 3 × 3.
    int populations=houseClear<=0.001 ? 2 : 1;
    for (int population=0;population<populations;population++) {
      bool tree=population==0;
      if ((tree ? treeClear : houseClear)>0.001) continue;
      float spacing=tree ? TREE_CELL : HOUSE_CELL;
      vec2 cell=objectCell(q,d,g,spacing),old=tree ? previousTree : previousHouse;
      int neighbours=tree || r/uRadius<=0.75 ? 9 : 1;
      for (int neighbour=0;neighbour<neighbours;neighbour++) {
        vec2 offset=neighbours==1 ? vec2(0.0) : vec2(neighbour%3-1,neighbour/3-1);
        // Houses fit their lots at ordinary radii; include neighbours in the
        // smallest, steepest habitats where the arc footprint can overhang.
        vec2 candidate=cell+offset;
        if (neighbours==9 && (tree || previousHouseNeighbours==9) && all(lessThanEqual(abs(candidate-old),vec2(1.0)))) continue;
        if (!tree && all(equal(candidate,old))) continue;
        vec4 hit;
        float distance=objectCandidate(q,d,candidate,tree,best-t,hit);
        if (t+distance<best) {
          best=t+distance;normalKind=hit;id=candidate;
          if (shadow) return best;
        }
      }
      if (tree) previousTree=cell;else {previousHouse=cell;previousHouseNeighbours=neighbours;}
      next=min(next,nextObjectCell(q,d,g,spacing));
    }
    t+=max(0.000025,min(best-t,next));
  }
  // Preserve the existing conservative treatment of exhausted grazing walks:
  // an unvisited interval must not become a false open route to sunlight.
  return min(best,t);
}
