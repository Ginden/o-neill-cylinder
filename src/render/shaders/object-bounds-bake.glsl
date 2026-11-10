
uniform ivec2 uBoundsGrid;uniform sampler2D uShapeUpper;out vec4 outBound;
void main(){
 ivec2 texel=ivec2(gl_FragCoord.xy);
 if(any(greaterThanEqual(texel,uBoundsGrid))){outBound=vec4(0);return;}
 vec2 size=vec2(2.0*PI*uRadius,uLength)/vec2(uBoundsGrid);
 vec2 low=vec2(texel)*size-vec2(0,uLength*.5),high=low+size;
 // Match the forward cell-index bias used by traversal.
 vec2 bias=vec2(uRadius,uLength)*2e-6+0.00005;
 low-=bias;high+=bias;
 float inner=max(.001,uRadius-1.84*uTerrainHeight-.02928),height=0.0;
 for(int population=0;population<2;population++){
  bool tree=population==0;
  float spacing=tree?TREE_CELL:HOUSE_CELL,extent=tree?CROWN_RADIUS:.012;
  vec2 pad=vec2(extent*uRadius/inner,extent)+(tree?vec2(.2*spacing):vec2(.003));
  bool wrapsLow=low.x-pad.x<0.0,wrapsHigh=high.x+pad.x>2.0*PI*uRadius;
  int regions=1+int(wrapsLow)+int(wrapsHigh);
  for(int region=0;region<regions;region++) {
   // A footprint can enter this cell from the other side of the +Y seam.
   float shift=region==0?0.0:region==1&&wrapsLow?2.0*PI*uRadius:-2.0*PI*uRadius;
   vec2 offset=vec2(shift,0);
   ivec2 first=ivec2(floor((low+offset-pad)/spacing-.5)),last=ivec2(floor((high+offset+pad)/spacing-.5));
  for(int y=first.y;y<=last.y;y++)for(int x=first.x;x<=last.x;x++){
   vec2 cell=vec2(x,y);vec4 a,b;hash8(cell+(tree?0.0:61.0),a,b);
   vec2 center=tree?(cell+.5+(a.xy-.5)*.4)*TREE_CELL:(cell+.5)*HOUSE_CELL+(a.xy-.5)*.006;
   ivec2 us=textureSize(uShapeUpper,0),at=ivec2(floor(groundAtlas(center)*vec2(us)));
   at=ivec2((at.x%us.x+us.x)%us.x,clamp(at.y,0,us.y-1));
   vec4 envelope=texelFetch(uShapeUpper,at,0);
   // House density is omitted: all potentially residential lots are safe
   // to include in an upper bound.
   if((tree&&envelope.r<=a.z)||(!tree&&envelope.b==0.0))continue;
   float top;
   if(tree)top=mix(.008,.024,envelope.g)*(.72+.5*a.w);
   else top=.0045+.0025*b.y+(.0035+.0015*a.w)*(.55+.35*b.z);
   height=max(height,envelope.a+top);
  }
  }
 }
 // Cover half-float rounding and world-coordinate arithmetic.
 if(height>0.0)height+=max(.0002,.001*height);
 outBound=vec4(height,0,0,1);
}
