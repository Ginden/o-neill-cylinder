uniform mat4 uInverseProjection;
uniform mat4 uCameraMatrix;
uniform vec3 uCameraPosition;
uniform vec2 uResolution;
uniform int uSteps;
uniform int uDiagnostic;
layout(location=0) out vec4 outColor;
layout(location=1) out vec4 outHaze;

vec3 diagnosticColor(vec3 ray) {
  vec4 geometry;vec2 id;
  float distance=traceInterior(uCameraPosition,ray,false,geometry,id);
  vec3 opticalDepth=vec3(0.0);
  float densityIntegral=0.0,liquidIntegral=0.0;
  vec3 airBeta=vec3(0.0),cloudBeta=vec3(0.0);
  if(uAtmosphere && uPressure>0.0) {
    wavelength=vec4(680.0,550.0,440.0,550.0);
    spectralBin=(wavelength-380.0)/10.0;prepareWavelength();
    airBeta=(sigmaRayleigh+aerosolExtinction).xyz;cloudBeta=cloudExtinction.xyz;
  }
  for (int i=0;i<128;i++) {
    if (i>=uSteps) break;
    vec3 p=uCameraPosition+ray*distance*(float(i)+0.5)/float(uSteps);
    float segment=distance/float(uSteps);
    opticalDepth+=(airBeta*airDensity(p)+cloudBeta*weatherAt(p).r)*segment;
    densityIntegral+=airDensity(p)*segment;
    liquidIntegral+=weatherAt(p).r*segment*1000.0;
  }
  if (uDiagnostic==2) return mix(vec3(0.02,0.08,0.18),vec3(0.98,0.7,0.19),1.0-exp(-densityIntegral/8.0));
  if (uDiagnostic==3) return mix(vec3(0.015,0.025,0.04),vec3(0.48,0.87,0.83),1.0-exp(-liquidIntegral*2.0));
  return exp(-opticalDepth);
}

void main() {
  vec2 ndc=gl_FragCoord.xy/uResolution*2.0-1.0;
  vec4 view=uInverseProjection*vec4(ndc,1.0,1.0);
  vec3 ray=normalize((uCameraMatrix*vec4(normalize(view.xyz/view.w),0.0)).xyz);
  vec3 color=diagnosticColor(ray);
  outColor=vec4(color,color.y*color.y);outHaze=vec4(0.0);
}
