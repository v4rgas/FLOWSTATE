// Scattering by the two transported gas populations. The ray terminates
// at the visible interface or solid surface, even inside a breaking wave.
// A second path through the volume is available to internally reflected
// rays, with the same packed surface normal used at Granite Falls.
import * as T from '../node_modules/three/build/three.module.js';
import {rapidPort,rapidAtlas} from './rapid-volume.js';
import {portClip} from './waterline.js';
import {portUnpack} from './port-normal.js';
import {createPlumeNoise} from './plume-noise.js';
const rapidOptics=/* glsl */`
  ${rapidPort}
  ${rapidAtlas}
  uniform highp sampler3D plumeNoise;
  vec3 rollTrace(vec3 p,vec3 velocity,float dense){
    const mat3 frame=mat3(.8,.48,.36,-.6,.64,.48,0.,-.6,.8);
    vec3 q=frame*p*.227;
    vec2 age=clock*2.13+dot(p,vec3(.0415,-.053,.021))+vec2(0.,.5);
    vec2 phase=fract(age);
    vec3 shift=(frame*velocity)*(.227/(2.13+dot(velocity,vec3(.0415,-.053,.021))));
    vec3 stride=vec3(.231,.413,.677);
    vec3 a=q+(.5-phase.x)*shift+fract(floor(age.x)*stride);
    vec3 b=q+(.5-phase.y)*shift+fract(floor(age.y)*stride)+vec3(.423,.295,.833);
    float k=smoothstep(.0,.5,abs(.5-phase.x));
    float gain=inversesqrt(1.-2.*k*(1.-k));
    vec3 coarse=gain*(mix(textureLod(plumeNoise,a,0.).rgb,textureLod(plumeNoise,b,0.).rgb,k)-.5);
    #ifndef ECONOMY
      if(dense>.009){
        vec3 warp=.021*coarse.zxy;
        vec4 f=textureLod(plumeNoise,(a+warp)*5.34,0.);
        vec4 g=textureLod(plumeNoise,(b+warp)*5.34,0.);
        vec4 fine=gain*(mix(f,g,k)-.5);
        coarse.rg+=vec2(.37,.55)*fine.rg;
        coarse.b=.65*coarse.b+.64*fine.b+1.29*fine.a;
      }
    #endif
    return coarse;
  }
  vec4 bubblesAlongRay(vec3 origin,vec3 dir,float depth,float entry,float direct){
    #ifdef ECONOMY
      const int n=9;
    #else
      const int n=16;
    #endif
    float travel=min(depth,6.6);
    float through=1.;
    vec3 radiance=vec3(0.);
    // Quadrature grows coarser with distance. Short steps at the eye
    // stop a band of dense air from popping through the spherical port.
    for(int i=0;i<n;i++){
      float u=float(i)/float(n);
      float t=travel*u*(.42+.58*u);
      float ds=(travel/float(n))*(.42+1.16*(u+.5/float(n)));
      t+=ds*.5;
      vec3 p=origin+dir*t;
      vec2 uv=rapidUV(p.xz);
      float r=max(abs(uv.x-.5),abs(uv.y-.5));
      if(r>.499)break;
      float height=p.y-rapidDatum(p.z);
      if(height>airRoof||height<airRoof-airSpan)continue;
      vec2 gas=rapidLoad(uv,height);
      float density=dot(gas,vec2(1.18,.74));
      if(density<.00013)continue;
      vec4 water=textureLod(rapidWater,uv,0.);
      vec4 top=textureLod(rapidTop,uv,0.);
      float dip=max(0.,(top.r-.5)*4.-height);
      vec2 advect=(water.xy-.5)*20.;
      float down=(1.82+.86*water.a)*water.b*exp(-1.94*dip);
      float slip=.058+.172*gas.g/max(.001,gas.r+gas.g);
      vec3 drift=vec3(advect.x,slip-down-.089*advect.y,advect.y);
      vec3 roll=rollTrace(p,drift,density);
      float dense=smoothstep(.031,.34,density);
      float clusters=(.086+smoothstep(-.113,.123,roll.x+.091*dense-.035))*
                      exp2(clamp(5.38*roll.g,-2.4,1.26));
      float rate=3.38*density*clusters*(1.-smoothstep(.353,.5,r));
      float trapped=1.-exp(-ds*rate);
      float shape=clamp(1.+3.61*roll.b-1.14*roll.g,.22,2.28);
      vec3 flux=vec3(.006,.031,.029)+vec3(.785,.952,.923)*
                (.132+.427*dense)*exp(-dip*1.23)*shape*(.83+.44*direct);
      vec3 transport=exp(-vec3(.29,.168,.152)*t);
      radiance+=through*trapped*mix(vec3(.006,.083,.097),flux,transport);
      through*=1.-trapped;
      if(through<.014)break;
    }
    return vec4(radiance*(.21+.79*light),through);
  }
`;

// Trace the gas volume at half width and height. Carry integrated light
// in RGB and the fraction still visible through it in A. The full-res
// lens retains the independent surfaces on either side of the port.
export function createRapidOptics(pass,target,draw,low,u){
  const fog=target();
  const mesh=pass(`
    uniform highp sampler2D depthMap;
    uniform sampler2D inputColor;
    uniform bool waterline;
    uniform mat4 inversePV;
    uniform vec3 eye,sunDir;
    uniform float surface,clock,light;
    ${rapidOptics}
    ${portClip}
    #ifdef PORT_NORMAL
      ${portUnpack}
    #endif
    void main(){
      float z=textureLod(depthMap,v,0.).x;
      vec4 hit=inversePV*vec4(2.*v-1.,2.*z-1.,1.);
      vec3 delta=hit.xyz-eye*hit.w;
      vec3 ray=normalize(delta);
      float depth=min(36.,length(delta)/max(.00001,hit.w));
      vec3 at=eye+ray*depth;
      ivec2 size=textureSize(inputColor,0);
      ivec2 p=min(ivec2(v*vec2(size)),size-1);
      float alpha=texelFetch(inputColor,p,0).a;
      #ifndef PORT_NORMAL
        vec3 geo=cross(dFdx(at),dFdy(at));
        geo*=inversesqrt(max(1.e-22,dot(geo,geo)));
      #endif
      if(waterline){
        bool wet=wetRay(alpha,delta,hit.w,eye,surface);
        if(!wet){gl_FragColor=vec4(0.,0.,0.,1.);return;}
      }
      vec3 sun=-refract(-sunDir,vec3(0.,1.,0.),.7502);
      float h=max(.0,surface-eye.y);
      vec4 path=bubblesAlongRay(eye,ray,depth,h,max(.0,dot(sun,ray)));
      // The regular reflection map stores opaque geometry. At shallow
      // incidence the underwater plume is reflected above itself too.
      vec3 n=vec3(0.,1.,0.);
      if(alpha<.60){
        #ifdef PORT_NORMAL
          vec3 beam=undersideNormal(alpha);
          ivec2 other=max(p-1,ivec2(0));
          beam+=undersideNormal(texelFetch(inputColor,ivec2(p.x,other.y),0).a);
          beam+=undersideNormal(texelFetch(inputColor,ivec2(other.x,p.y),0).a);
          beam+=undersideNormal(texelFetch(inputColor,other,0).a);
          if(beam.y>.05)n=normalize(beam);
        #else
          if(abs(geo.y)>.54)n=normalize(mix(n,geo*sign(geo.y),.36));
        #endif
      }
      float tir=1.-smoothstep(.55,.701,abs(dot(ray,n)));
      float coat=tir*(1.-smoothstep(2.8,8.,depth));
      if(alpha<.60&&coat>.012){
        vec3 back=reflect(ray,n);
        back.y=-max(.025,abs(back.y));
        float dip=max(.0,surface-at.y);
        vec4 reflected=bubblesAlongRay(at,back,min(12.,3.45/-back.y),dip,max(.0,dot(sun,back)));
        vec3 water=exp(-vec3(.38,.184,.139)*depth);
        path.rgb+=path.a*.89*coat*reflected.rgb*water;
        path.a*=1.-.94*coat*(1.-reflected.a);
      }
      gl_FragColor=path;
    }
  `,{...u,plumeNoise:{value:createPlumeNoise()}});
  mesh.material.name='Rapid optics';
  if(fog.texture.type===T.HalfFloatType)mesh.material.defines.PORT_NORMAL=1;
  if(low)mesh.material.defines.ECONOMY=1;
  return (width,height)=>{
    const ratio=low?.37:.5;
    fog.setSize(Math.ceil(width*ratio),Math.ceil(height*ratio));
    draw(mesh,fog);
    u.plumeMap.value=fog.texture;
  };
}
export const rapidResolveGLSL=/* glsl */`
  uniform sampler2D plumeMap;
  vec3 resolvePlume(vec3 color,float z){
    // A small foreground fish must not inherit the entire cloud behind
    // it. Weight four taps by the relative change of inverse eye depth.
    // The near distance cancels even as the camera enters the port.
    vec2 dims=vec2(textureSize(plumeMap,0));
    vec2 p=v*dims-.5;
    vec2 u=(floor(p)+.5)/dims;
    vec2 stepUV=1./dims;
    vec2 b=u+vec2(stepUV.x,0.),c=u+vec2(0.,stepUV.y),d=u+stepUV;
    vec4 hit=vec4(textureLod(depthMap,u,0.).x,textureLod(depthMap,b,0.).x,
                  textureLod(depthMap,c,0.).x,textureLod(depthMap,d,0.).x);
    vec2 f=fract(p);
    vec4 weight=mix(vec4(1.,0.,1.,0.),vec4(0.,1.,0.,1.),f.x)*
                mix(vec4(1.,1.,0.,0.),vec4(0.,0.,1.,1.),f.y);
    vec4 diff=(hit-z)*13./max(vec4(.000001),1.-min(hit,vec4(z)));
    vec4 sq=diff*diff;
    // In fast water an isolated distant ray can escape between two
    // slopes, while all four neighbouring samples reach the opposite
    // face. Their common path still includes the near part of the cloud.
    vec4 preserve=.016*step(hit,vec4(z));
    weight*=max(preserve,1./(1.+sq*sq));
    float sum=dot(weight,vec4(1.));
    vec4 cloud=textureLod(plumeMap,u,0.)*weight.x+textureLod(plumeMap,b,0.)*weight.y+
               textureLod(plumeMap,c,0.)*weight.z+textureLod(plumeMap,d,0.)*weight.w;
    // A very narrow silhouette may have no matching sample.
    return mix(color,(color*cloud.a+cloud.rgb)/max(.0001,sum),smoothstep(.001,.012,sum));
  }
`;
