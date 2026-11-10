// Distance-field reference retained independently of the analytic tracer.
// Crowns are ellipsoids above their anchor's terrain. The bound for objects
// outside the 3 × 3 neighborhood shrinks with arc length above the wall.
// `elevation` is the height of p above the wall, `scale` converts arc length.
float treeDistance(vec2 g, float elevation, float scale, out vec2 nearest) {
  vec2 base = floor(g / TREE_CELL);
  float best = 1.3*TREE_CELL*min(scale,1.0)-CROWN_RADIUS;
  nearest = vec2(-1e4);
  for (int j = -1; j <= 1; j++) for (int i = -1; i <= 1; i++) {
    vec2 cell = base + vec2(i, j);
    vec4 a, b;
    hash8(cell, a, b);
    vec2 center = (cell + 0.5 + (a.xy - 0.5) * 0.4) * TREE_CELL;
    // Both fetches are issued before the branch so their latencies overlap.
    vec4 cover = coverAt(center);
    float anchor = anchorHeight(center);
    if (cover.r <= a.z) continue;
    float height = mix(0.008, 0.024, cover.g) * (0.72 + 0.5 * a.w);
    float conifer = step(0.8, b.x) * step(0.9, cover.g);
    float radius = clamp(height * mix(0.3, 0.17, conifer), 0.0022, 0.0048) * (0.85 + 0.3 * b.y);
    if (clearedObject(center, radius, anchor + height)) continue;
    float vertical = height * mix(0.4, 0.46, conifer);
    vec3 local = vec3((g.x - center.x) * scale, elevation - anchor - (height - vertical), g.y - center.y);
    vec3 r = vec3(radius, vertical, radius);
    float k0 = length(local / r), k1 = max(length(local / (r * r)), 1e-6);
    float d = k0 * (k0 - 1.0) / k1;
    if (d < best) {best = d; nearest = cell;}
  }
  return best;
}

// Gable-roofed houses stay at least 3 m inside their 30 m lots, so the own lot
// plus the distance to its border bounds every house. Walls continue 8 m below
// the anchor, so houses on slopes meet the ground.
float houseDistance(vec2 g, float elevation, float scale, out float roof, out vec2 cell) {
  cell = floor(g / HOUSE_CELL);
  vec2 f = g - cell * HOUSE_CELL;
  float bound = min(min(f.x, HOUSE_CELL - f.x) * scale, min(f.y, HOUSE_CELL - f.y)) + 0.003;
  roof = 0.0;
  vec4 a, b;
  hash8(cell + 61.0, a, b);
  vec2 center = (cell + 0.5) * HOUSE_CELL + (a.xy - 0.5) * 0.006;
  if (buildingDensity(center) * 1.3 <= max(0.08, a.z)) return bound;
  vec2 extent = vec2(0.0035 + 0.0015 * a.w, 0.005 + 0.0025 * b.x);
  float wall = 0.0045 + 0.0025 * b.y;
  float rise = extent.x * (0.55 + 0.35 * b.z);
  float anchor = anchorHeight(center);
  if (clearedObject(center, length(extent), anchor + wall + rise)) return bound;
  vec2 local = vec2((g.x - center.x) * scale, g.y - center.y);
  if (b.w > 0.7) local = local.yx;
  vec2 q = abs(local) - extent;
  float horizontal = length(max(q, 0.0)) + min(max(q.x, q.y), 0.0);
  float above = elevation - anchor;
  float top = wall + rise * max(0.0, 1.0 - abs(local.x) / extent.x);
  // Roof slopes stay below 0.9, so 0.7 × vertical distance is a bound.
  float vertical = max((above - top) * 0.7, -above - 0.008);
  roof = step(horizontal, vertical);
  return min(max(horizontal, vertical), bound);
}

float objectDistance(vec3 p, float above, out float kind, out vec2 id) {
  kind = 0.0; id = vec2(0.0);
  if (!uLandUse || !landObjects || above < -0.003 || above > CANOPY_TOP + 0.01) return 1e3;
  vec2 g = groundCoordinates(p);
  vec2 uv = groundAtlas(g);
  vec4 occupied = textureLod(uLandCover, uv, 4.0);
  float treeClearance=occupied.a==0.0 ? occupancyClearance(p,4.0,CROWN_RADIUS) : 0.0;
  if (treeClearance<0.001 && textureLod(uLandCover, uv, 3.0).a==0.0)
    treeClearance=max(treeClearance,occupancyClearance(p,3.0,CROWN_RADIUS));
  float houseClearance=occupied.b==0.0 ? occupancyClearance(p,4.0,0.012) : 0.0;
  bool traceTree=treeClearance<0.001,traceHouse=houseClearance<0.001;
  float radius = length(p.xy), scale = radius / uRadius;
  vec2 treeCell, houseCell;
  float roof = 0.0;
  float tree = traceTree ? treeDistance(g, uRadius - radius, scale, treeCell) : min(treeClearance,0.033);
  float house = traceHouse ? houseDistance(g, uRadius - radius, scale, roof, houseCell) : min(houseClearance,0.03);
  if (tree < house) {
    if (traceTree && treeCell.x > -1e3) {kind = 1.0; id = treeCell;}
    return tree;
  }
  if (traceHouse) {kind = roof > 0.5 ? 3.0 : 2.0; id = houseCell;}
  return house;
}
