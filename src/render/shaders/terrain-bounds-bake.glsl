
// One output cell per bilinear patch between four terrain texel centres: patch
// (i, j) spans centres i..i+1 (wrapping around the wall) and j..j+1. Red is the
// patch's maximum height, green bounds |∇h| in ground coordinates. Both
// partial derivatives of a bilinear patch are extreme on its edges. Patches
// that cannot touch land get zero slope: their heights continue across the
// windows to the strip seam, where groundHeight jumps between strips.
uniform ivec2 uBoundsGrid;out vec4 outBound;
void main(){
 ivec2 p=ivec2(gl_FragCoord.xy),size=textureSize(uTerrain,0);
 if(any(greaterThanEqual(p,uBoundsGrid))){outBound=vec4(0);return;}
 int right=(p.x+1)%size.x;
 float a=texelFetch(uTerrain,p,0).r,b=texelFetch(uTerrain,ivec2(right,p.y),0).r;
 float c=texelFetch(uTerrain,ivec2(p.x,p.y+1),0).r,e=texelFetch(uTerrain,ivec2(right,p.y+1),0).r;
 vec2 texel=vec2(2.0*PI*uRadius,uLength)/vec2(size);
 float slopeU=max(abs(b-a),abs(e-c))/texel.x,slopeV=max(abs(c-a),abs(e-b))/texel.y;
 float x0=(float(p.x)+0.5)*texel.x,x1=x0+texel.x;
 float edge=min(abs(stripOffset(vec2(x0,0))),abs(stripOffset(vec2(mod(x1,2.0*PI*uRadius),0))));
 float slope=edge<=landHalfWidth()+texel.x ? length(vec2(slopeU,slopeV)) : 0.0;
 float height=max(max(a,b),max(c,e));
 // Round up through the half-float pyramid (relative error below 2^-11).
 outBound=vec4(height+max(0.0002,0.001*height),slope*1.002+0.001,0,1);
}
