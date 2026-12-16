import {causticGLSL} from './caustics.js';
// The bed pass supplies reflected light from the sediments. Attenuate both
// its trip from the sky to the bed and its shorter return trip to the surface.
export const opticsGLSL = /* glsl */`
  uniform vec4 sunWater;
  vec3 scatter(vec3 load,float sun,float bedSun,float path,float drop,vec3 bottom,float agitation,float lift,vec3 N,vec3 V){
    float sediment=smoothstep(.105,.55,load.b);
    float h=clamp(load.g+lift*.48,.0,7.);

    // Incident light reaches the bed along about 1.27 times the depth.
    // Dissolved colour and suspended sediment attenuate separately.
    float downPath=min(h*1.27,path*1.95);
    float L=path+downPath;
    vec3 extinction=vec3(.91,.65,.747)+vec3(.68,1.28,1.62)*sediment;
    vec3 transmission=exp(-extinction*L/climate.z);
    // Only the path from the bed to the surface veils the view.
    vec3 veil=1.-transmission;
    vec3 green=vec3(.0015,.0098,.0068)
             +vec3(.009,.026,.017)*exp(-.88*h);
    vec3 source=mix(green,vec3(.116,.075,.03),sediment);
    source*=mix(vec3(.145,.231,.297),vec3(1.,1.06,.99),sun)*(.91+.18*agitation);
    return source*veil+bottom*vec3(1.02,1.015,.951)*transmission;
  }

  // Keep a second slope for the orientation of a group of glittering
  // facets. Both depend on the same evolving spectrum.
  uniform vec4 rainArea;
  vec2 surfaceWind(vec2 p,vec2 distortion,float foamZone,out vec2 longSlope){
    vec2 impact=vec2(0.);
    if(climate.y>.001){
      vec2 uv=(p-rainArea.xy)*rainArea.z;
      float fade=1.-smoothstep(.36,.5,max(abs(uv.x),abs(uv.y)));
      vec4 ring=texture2D(rainMap,.5+uv)*fade;
      impact=(ring.rg-ring.ba)*(.37*climate.y)*(1.-.81*foamZone);
    }
    #ifdef SPECTRAL
      // Use the projected footprint when it covers more than the filter width.
      vec2 dp=p*(float(textureSize(windMap,0).x)/26.4);
      vec2 dx=dFdx(dp),dy=dFdy(dp);
      float lod=.5*log2(max(1.,max(dot(dx,dx),dot(dy,dy))));
      vec2 macro=textureLod(windMap,p/26.4,lod).rg-.5;
      vec2 q=p+.16*macro+.23*distortion;
      vec2 micro=texture2D(windMap,q/5.82).ba-.5;
      mat2 rotation=mat2(.891,.454,-.454,.891);
      // The capillary band resolves to a few cm beneath the observer.
      // Let the mip chain retire it as the footprint grows.
      vec2 fine=texture2D(windMap,rotation*(q+.061*micro)/1.719).ba-.5;
      // Short transverse ripples break long horizontal glints into
      // brief flashes while passing underneath the long swell.
      mat2 chop=mat2(.2079,.9781,-.9781,.2079);
      vec2 bent=q+.124*micro+.016*fine;
      vec4 crossing=texture2D(windMap,chop*bent/2.67)-.5;
      vec2 groupTilt=micro;
      micro+=.612*transpose(chop)*crossing.ba;
      // Small surface ripples grow in streaks of wind sweeping down the
      // valley. The large waves continue to travel through sheltered water.
      vec2 air=p-gustClock*vec2(.698,2.61);
      vec4 patchWind=texture2D(atlas,(air+.65*macro)*vec2(.019,.015));
      float gust=.43+.57*smoothstep(.32,.724,patchWind.b+.41*(patchWind.g-.5));
      float amount=.72*(1.-.61*foamZone)*windForce;
      macro*=.385;
      longSlope=(macro+groupTilt*.14)*amount;
      vec2 ripples=.468*micro+transpose(rotation)*fine*.262;
      return impact+(macro+gust*ripples)*amount;
    #else
      vec2 q=p+.14*distortion;
      vec2 d=texture2D(windMap,q/7.2).rg-.5;
      longSlope=.46*d*(1.-.54*foamZone)*windForce;
      vec2 s=texture2D(windMap,(q+.082*d)/2.1).ba-.5;
      vec2 fine=texture2D(windMap,mat2(.71,.702,-.702,.71)*q*.73+.08*s).ba-.5;
      mat2 turn=mat2(.391,.92,-.92,.391);
      vec2 shortWave=texture2D(windMap,turn*(q+.087*fine)/3.96).ba-.5;
      return impact+((.46*d+(.28*s+.19*fine+.239*transpose(turn)*shortWave))
                   *vec2(1.22,.99))*(1.-.54*foamZone)*windForce;
    #endif
  }

  float filmFresnel(vec3 V,vec3 N,float path){
    // Average the squared amplitudes of the perpendicular and parallel
    // polarizations. v is the cosine of the incident angle in air.
    float v=saturate(dot(V,N));
    float t=sqrt(.43722+.56278*v*v);
    float rs=(v-1.333*t)/(v+1.333*t);
    float rp=(t-1.333*v)/(t+1.333*v);
    float f=.5*(rs*rs+rp*rp);
    if(climate.w>.5){
      // Project the camera's vertical analyser into the transverse plane.
      // Its alignment with the s basis varies across a wide lens and
      // from facet to facet. Preserve 6% of the unfiltered signal.
      vec3 up=vec3(viewMatrix[0].y,viewMatrix[1].y,viewMatrix[2].y);
      vec3 analyser=up-V*dot(V,up);
      vec3 perpendicular=cross(V,N);
      float a=dot(analyser,perpendicular);
      float s2=saturate(a*a/max(1.e-6,dot(analyser,analyser)*dot(perpendicular,perpendicular)));
      f=mix(f,mix(rp*rp,rs*rs,s2),.94);
    }
    return f*(.43+.57*smoothstep(.0,.13,path));
  }

  // Reflect the finite solar disk in a rough interface. Include the
  // subpixel normal variance so highlights narrow continuously toward us.
  vec3 directSun(vec3 V,vec3 N,vec2 longSlope,float vis,float rough,float arcFresnel){
    float nv=saturate(dot(N,V));
    float nl=saturate(dot(N,sunDir));
    vec3 R=2.*nv*N-V;
    float ldotr=saturate(dot(R,sunDir));
    vec3 toRay=R-sunDir*ldotr;
    float s=.00465;
    vec3 closest=normalize(sunDir+toRay*min(1.,s*inversesqrt(max(.000001,dot(toRay,toRay)))));
    vec3 H=normalize(V+closest);
    float nh=saturate(dot(N,H));
    float hv=saturate(dot(H,V));
    float fresnel=.0204+.9796*pow(1.-hv,5.);
    vec3 sx=dFdx(N);
    vec3 sy=dFdy(N);
    float variance=.088*(dot(sx,sx)+dot(sy,sy));
    float a=.009+.014*rough+.028*smoothstep(8.,50.,vClip.w);
    float aa=a*a+min(.0034,variance);
    // Isotropic GGX. The river's impact-driven foam has no preferred
    // facet direction.
    float residual=max(0.,1.-nh*nh);
    float dn=residual+nh*nh*aa;
    float D=aa/(3.14159265*dn*dn);
    float mask = smoothstep(.001,.09,nl)*smoothstep(.0,.047,nv);
    float reflection=min(25.,D*fresnel*.238/max(.19,nv));
    // Much of the reflected light at dusk comes from the arc of sky
    // immediately around the sun, broad across the horizon and narrow in
    // elevation. Keep this separate from the bright unscattered disk.
    float spread=1.-smoothstep(.226,.415,sunDir.y);
    // Uniform branch. High sun over the chute needs none of the low
    // sky terms. Keep the facet derivatives outside of this branch.
    float close=smoothstep(.143,.34,V.y);
    float haze=0.;
    if(spread>0.){
      float phi=saturate(dot(normalize(R.xz+.00001),normalize(sunDir.xz+.00001)));
      // The angular falloff of four sky components can share a single
      // logarithm. Keep the broad haze even behind a tree in silhouette.
      float elev=R.y-.61*sunDir.y;
      vec4 horizontal=vec4(15.,29.+92.*close,68.,76.+119.*close);
      vec4 vertical=vec4(48.,723.+2090.*close,12.,215.+660.*close);
      vec4 haloLight=exp2(log2(max(.000001,phi))*horizontal-(1.442695*elev*elev)*vertical);
      float arc=1.-smoothstep(.084,.223,V.y);
      haze=dot(haloLight,vec4(.255,3.92,3.51*arc,3.47))
           *(arcFresnel*2.15+.024)*spread;
    }
    // A tree can block the solar disk without hiding the surrounding sky.
    float penumbra=(.49+.51*vis)*smoothstep(-.084,.122,R.y);
    float clear=vis*vis*mix(1.,.58,spread);
    float shoulder=.51*pow(nh,320.)*(.124+.68*fresnel);
    // The water vertices carry the range through camera turns.
    float sunRange=vClip.w;
    #ifdef USE_FOG
      sunRange=vFogDepth;
    #endif
    float dist=1.-.79*smoothstep(47.,135.,sunRange);
    vec3 warmth=mix(vec3(1.,.956,.908),vec3(1.,.489,.173),climate.x);
    float disk=(reflection+shoulder)*mask*clear;
    if(climate.w>.5){
      // Direct glints reflect at H, including when the pixel normal
      // misses the disc. Use the analyser relative to the unfiltered
      // radiance already in the lobe. The sky arc has its own Fresnel.
      // h = n cos(i) cos(t), z = sin²(i), n = 1.333. The fraction
      // (Rs - Rp)/(Rs + Rp) equals 2 h z / (h² + z²). The lens
      // keeps 6% of the unfiltered light, so 1.88 = 2 * .94.
      vec3 up=vec3(viewMatrix[0].y,viewMatrix[1].y,viewMatrix[2].y);
      float upView=dot(V,up),upCross=dot(up,cross(V,H));
      float h=hv*sqrt(.776889+hv*hv),z=1.-hv*hv;
      float projected=clamp(upCross*upCross/max(1.e-6,1.-upView*upView),0.,z);
      disk*=1.+1.88*h*(2.*projected-z)/(h*h+z*z);
    }
    return warmth*(disk*vSunBeam+haze*penumbra)*dist*(1.-.987*climate.y);
  }

  // Correct the range of a planar reflection with the previous mirror depth.
  // A shoreline a few cm from the reflection point should barely shift,
  // while distant trees and sky see the full angular deviation of the wave.
  vec3 riverMirror(vec3 V,vec3 N,float rapid,vec3 nearWater){
    vec2 base=vMirror.xy/max(.0001,vMirror.w);
    vec3 incident=reflect(-V,N);
    vec3 upward=incident;
    // Round the horizon clamp over the last degree. Both the ray and
    // its slope then stay continuous as the wave turns away from us.
    float knee=max(0.,.016-abs(incident.y-.007));
    upward.y=max(incident.y,.007)+15.625*knee*knee;
    // The planar hit only constrains rays near the mirror plane. Reject
    // the clamped border and turbulent faces that point into a different
    // reach. In a rapid we can skip the depth fetch and the inverse matrix.
    float border=max(abs(base.x-.5),abs(base.y-.5));
    float trust=(1.-smoothstep(.07,.48,vHydro.a))*(1.-smoothstep(.41,.495,border));
    float distanceToHit=28.;
    if(trust>0.){
      float depth=textureLod(reflectDepth,base,0.).r;
      vec4 hit=mirrorInverse*vec4(base,depth,1.);
      // hit.w is reciprocal mirror view depth. A cobble between the
      // reflected eye and this facet cannot be the reflected object.
      float ahead=smoothstep(-.06,.68,1./max(.001,hit.w)-vMirror.w);
      float reach=clamp(length(hit.xyz/max(.0001,hit.w)+riverOrigin-vWorld),.05,220.);
      reach=mix(reach,169.,step(.99997,depth));
      float folded=smoothstep(.05,.26,vHydro.a)*(1.-smoothstep(-.035,.12,incident.y));
      distanceToHit=mix(28.,reach,trust*ahead*(1.-folded));
    }
    vec4 rayStep=mirrorMatrix*vec4(upward,0.);
    vec4 probe=vMirror+rayStep*distanceToHit;
    vec2 uv=probe.xy/max(.01,probe.w);
    float rim=max(abs(uv.x-.5),abs(uv.y-.5));
    vec3 sky=mix(vec3(.125,.21,.234),vec3(.37,.526,.705),smoothstep(.06,.4,upward.y));
    // Sum the projected pixel variances along both screen axes. The
    // mirror spans about .4 texel per pixel on flat water. Keep its
    // old .74 mip floor there and widen smoothly through steep folds.
    vec2 sm=uv*vec2(textureSize(reflection,0));
    vec2 dx=dFdx(sm),dy=dFdy(sm);
    float spread=dot(dx,dx)+dot(dy,dy);
    float lod=min(4.,.5*log2(2.65+.32*spread));
    vec3 sampleRGB=textureLod(reflection,uv,lod).rgb;
    // The sky's sun is added separately as a filtered specular highlight.
    sky=mix(sky,vec3(.651,.324,.216),climate.x);
    sky=mix(sky,vec3(.196,.236,.255),climate.y);
    vec3 environment=mix(min(vec3(.84),sampleRGB*.89),sky,smoothstep(.449,.503,rim));
    if(rapid>0.){
      // A ray that dips below the local downstream grade meets the next
      // face. Approximate its dim return with local water. The mesh
      // normal carries the grade as its z component over y.
      float grade=vPlane.z/max(.2,vPlane.y);
      float hidden=rapid*(1.-smoothstep(-.137,.143,incident.y+grade*incident.z));
      environment=mix(environment,.14*environment+.54*nearWater,hidden);
    }
    #ifndef SIMPLE_SHADOW
    // The near side of the hull turns in the reflected image before
    // its centre does. Project the first intersection with the hull
    // ellipsoid. Beyond its tangent keep the closest point so the
    // alpha mask can still resolve a paddle, rail or seated figure.
    if(dot(vHull,vHull)<144. && incident.y>.003){
      vec2 dir=vec2(dot(incident.xz,vec2(hullPose.w,-hullPose.z)),dot(incident.xz,hullPose.zw));
      vec3 scale=motor?vec3(1.16,.48,1.36):vec3(2.,.72,1.78);
      vec3 q=vec3(vHull,motor?-.38:-.26)*scale, ray=vec3(dir,upward.y)*scale;
      float inv=1./dot(ray,ray);
      float t=-dot(q,ray)*inv;
      vec3 closest=q+ray*t;
      float miss2=dot(closest,closest);
      // Reject zero coverage before projecting and reading the vessel.
      if(miss2<2.31*2.31 && t>-.56){
        float entry=t-sqrt(max(0.,1.-miss2)*inv);
        vec4 pos=vMirror+rayStep*max(0.,entry);
        vec2 st=pos.xy/max(.01,pos.w);
        vec4 vessel=textureLod(vesselReflection,st,0.);
        float coverage=(1.-smoothstep(1.05,2.31,sqrt(miss2)))*smoothstep(-.56,.34,t);
        float edge=max(abs(st.x-.5),abs(st.y-.5));
        coverage*=smoothstep(.003,.022,incident.y)*(1.-smoothstep(.484,.5,edge));
        environment=environment*(1.-coverage*vessel.a)+vessel.rgb*coverage;
      }
    }
    #endif
    return environment;
  }

  // Approximate the concentration of neighbouring refracted light rays on a
  // horizontal patch of bed. Caustics follow the animated surface gradients.
  ${causticGLSL}
  float causticsOnBed(vec2 xz,float h,float light,out vec3 solar){
    #ifdef SPECTRAL
      solar.z=max(0.,h);
      return bedFocus(windMap,xz,1./5.82,solar.z,windForce,sunDir,.81*light,solar.xy);
    #else
      solar=vec3(xz,h);
      vec2 q=xz/2.1;
      vec2 g=texture2D(windMap,q).ba-.5;
      return 1.+(.34*g.x-.16*g.y)*windForce*light;
    #endif
  }
`;
