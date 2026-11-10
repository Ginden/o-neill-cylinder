// Averaged mipmaps would miss tall crowns and roofs. Keep the maximum.
uniform sampler2D uBounds;uniform int uLevel;out vec4 outBound;
void main(){ivec2 p=ivec2(gl_FragCoord.xy)*2,size=textureSize(uBounds,uLevel);
 float h=0.0;for(int y=0;y<2;y++)for(int x=0;x<2;x++)h=max(h,texelFetch(uBounds,min(p+ivec2(x,y),size-1),uLevel).r);
 outBound=vec4(h,0,0,1);}
