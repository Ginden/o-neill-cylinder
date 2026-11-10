// Particle tables have one row per 10 nm; `bin` selects one wavelength's rows.
vec4 particleRow(int column,int species,float bin) {
  int row=min(39,int(bin));
  vec4 a=species==1 ? texelFetch(uAerosolPhase,ivec2(column,row),0) : texelFetch(uCloudPhase,ivec2(column,row),0);
  vec4 b=species==1 ? texelFetch(uAerosolPhase,ivec2(column,row+1),0) : texelFetch(uCloudPhase,ivec2(column,row+1),0);
  return mix(a,b,bin-float(row));
}
vec4 rayleighCoefficient() {
  vec4 sigma2=1.0/(wavelength*wavelength*1e-6);
  vec4 n=1.0+1e-8*(8342.13+2406030.0/(130.0-sigma2)+15997.0/(38.9-sigma2));
  float nRef=1.000277824; // Edlén dry-air dispersion at 550 nm.
  vec4 factor=(n*n-1.0)/(n*n+2.0)/((nRef*nRef-1.0)/(nRef*nRef+2.0));
  return 0.013558*pow(550.0/wavelength,vec4(4.0))*factor*factor;
}
void prepareWavelength() {
  sigmaRayleigh=rayleighCoefficient();
  for (int k=0;k<4;k++) {
    vec2 aerosol=particleRow(0,1,spectralBin[k]).ba,cloud=particleRow(0,2,spectralBin[k]).ba;
    aerosolExtinction[k]=aerosol.x;aerosolScattering[k]=aerosol.y;
    cloudExtinction[k]=cloud.x;cloudScattering[k]=cloud.y;
  }
  aerosolExtinction*=uAerosol*uAerosolScale;aerosolScattering*=uAerosol*uAerosolScale;
  glassIndex=glassIndexAtWavelength();
  solarSpectrum=blackbody(5772.0)*uSolarPower;lampSpectrum=blackbody(2800.0)*uLampScale;
}
