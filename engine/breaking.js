export const breakingGLSL=/* glsl */`
  // The front face steepens, then collapses. Keep the standing wave
  // underneath the moving breakers translucent between bursts.
  float spilling(float downslope,float rate,float gust) {
    return smoothstep(-.074,.207,downslope-.19*rate+.23*(gust-.5));
  }
`;
