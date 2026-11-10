uniform sampler2D uImage;
uniform sampler2D uHaze;
out vec4 outColor;
void main() {
  ivec2 size=textureSize(uImage,0),tile=ivec2(gl_FragCoord.xy);
  ivec2 begin=tile*size/32,end=(tile+1)*size/32;
  vec4 sum=vec4(0.0);
  // Cover every pixel, including isolated bright/noisy ones. The two stored
  // second moments omit covariance; Cauchy gives a conservative total variance.
  for(int y=begin.y;y<end.y;y++) for(int x=begin.x;x<end.x;x++) {
    vec4 total=texelFetch(uImage,ivec2(x,y),0),haze=texelFetch(uHaze,ivec2(x,y),0);
    float surface=total.y-haze.y;
    float a=max(0.0,total.a-surface*surface),b=max(0.0,haze.a-haze.y*haze.y);
    sum+=vec4(a+b+2.0*sqrt(a*b),total.y*total.y,total.y,1.0);
  }
  outColor=sum;
}
