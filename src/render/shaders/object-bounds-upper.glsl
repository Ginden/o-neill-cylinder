// One output cell spans two land-cover texels and one anchor texel.
// Maxima include every bilinear corner, including small coordinate-rounding
// differences. Anchor values already have the output's half-float precision.
uniform sampler2D uCover;uniform sampler2D uAnchors;out vec4 outBound;
ivec2 indexAt(ivec2 p,ivec2 size){return ivec2((p.x%size.x+size.x)%size.x,clamp(p.y,0,size.y-1));}
void main(){
 ivec2 p=ivec2(gl_FragCoord.xy),cs=textureSize(uCover,0),asize=textureSize(uAnchors,0);
 vec3 // Round UNORM8 bounds upward through the half-float target, preserving
 // exact zero so empty regions stay empty.
 cover=vec3(0);float anchor=0.0;
 for(int y=-1;y<=2;y++)for(int x=-1;x<=2;x++)cover=max(cover,texelFetch(uCover,indexAt(p*2+ivec2(x,y),cs),0).rgb);
 for(int y=-1;y<=1;y++)for(int x=-1;x<=1;x++)anchor=max(anchor,texelFetch(uAnchors,indexAt(p+ivec2(x,y),asize),0).r);
 // Round UNORM8 bounds upward through the half-float target, preserving
 // exact zero so empty regions stay empty.
 cover=vec3(cover.r>0.0?min(1.0,cover.r+1.0/1024.0):0.0,cover.g>0.0?min(1.0,cover.g+1.0/1024.0):0.0,cover.b>0.0?min(1.0,cover.b+1.0/1024.0):0.0);
 outBound=vec4(cover,anchor);
}
