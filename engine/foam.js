import {wrap} from './window.js';
import {flowGLSL,streamTexture} from './flow-map.js';
import {renderTarget} from './targets.js';
// Persistent sub-cell water detail on the moving river. Transport of froth,
// entrained air and small-amplitude relief takes place on a finer grid than
// the sediment solver. The foam has no mass feedback into that solver.
import * as T from '../node_modules/three/build/three.module.js';
import {breakingGLSL} from './breaking.js';
import {rollerGLSL} from './rollers.js';
import {center,width,level,smooth} from './world.js';

const c=.94,tick=1/60;
// Undo part of the variance introduced by a bilinear departure sample.
// Coefficients up to 1/2 contract every constant-velocity Fourier mode.
export const filmRestore=.44,airRestore=.53*filmRestore;

export function makeFoam(ctx,uniforms){
  const {renderer,low}=ctx;
  const grid=ctx.sim.grid,extent=grid.nz,rate=low?4:8;
  const nx=low?96:240,nz=extent*rate,reach=low?59:96;
  if(!renderer.setRenderTarget || !renderer.extensions.has('EXT_color_buffer_float'))return null;
  function target(){
    const t=renderTarget(renderer,nx,nz,{depthBuffer:false,type:T.HalfFloatType,count:low?1:2});
    if(!low)t.textures[1].format=T.RGFormat;
    for(const map of t.textures)map.wrapT=T.RepeatWrapping;
    return t;
  }
  let a=target(),b=target(),fresh=true,timeBalance=0,lastClock=-1;
  // Both targets keep their original world coordinates. On each swap
  // remember which rows need clearing if the window has shifted. Start
  // with the full targets so even the first readback has defined borders.
  let aLo=0,aHi=nz,bLo=0,bHi=nz;
  const band=uniforms.foamBand?.value??new T.Vector2();
  const rowLimits={value:new T.Vector4()};
  const param=new T.DataTexture(new Float32Array(nz*4),1,nz,T.RGBAFormat,T.FloatType);
  streamTexture(renderer,grid,param,rate,(section,row,begin,count)=>{
    for(let j=0;j<count;j++){
      const z=begin+(j+.5)/rate;
      section.set([center(z),width(z),center(z+.5)-center(z-.5),width(z+.5)-width(z-.5)],(row+j)*4);
    }
  });
  const previous={value:null},step={value:tick},clock={value:0},reset={value:true};
  const eddyState={value:null},eddy=low?null:{value:null};
  const packets=uniforms.wavePackets.value;
  const older=packets.slice(),sample=packets.slice();
  const wavePackets={value:sample},peak={value:0};
  const material=new T.ShaderMaterial({
    defines:low?{ECONOMY:1}:{},
    uniforms:{wavePackets,peak,eddyState,floatPair:uniforms.floatPair,previous,stepSize:step,clock,reset,rowLimits,section:{value:param},
      channel:uniforms.channel,flowTime:uniforms.flowTime,wakeMask:uniforms.wakeMask,
      atlas:uniforms.atlas,frothMap:uniforms.frothMap},
    depthWrite:false,depthTest:false,
    vertexShader:'varying vec2 v;void main(){v=uv;gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:`
      varying vec2 v;
      ${rollerGLSL}
      ${breakingGLSL}
      uniform sampler2D previous,wakeMask,atlas,frothMap;
      ${flowGLSL}
      uniform highp sampler2D section;
      #ifndef ECONOMY
        uniform highp sampler2D eddyState;
        layout(location=1) out highp vec2 eddyOut;
      #endif
      uniform bool reset;
      uniform float stepSize,clock,peak;
      uniform vec4 floatPair;
      uniform vec4 rowLimits; // prior and current world row intervals
      const vec2 pixel=vec2(1./${nx}.,1./${nz}.);
      const float dz=${extent.toFixed(1)}/${nz}.;
      const float meters=${extent.toFixed(1)};
      const float waveSpeed=${c};
      void main(){
        #ifndef ECONOMY
          eddyOut=vec2(0.); // also clears abandoned rows and local seeds
        #endif
        // Clear rows left behind by this target's previous use in the
        // same draw. Do no texture work there, even on the first pass.
        float row=rowLimits.z+mod(gl_FragCoord.y-rowLimits.z,${nz}.);
        if(row>=rowLimits.w){
          gl_FragColor=vec4(0.);
          return;
        }
        vec2 uv0=v;
        vec4 flow=flowAt(uv0);
        float tke=flow.w;
        vec4 load=loadAt(uv0);
        float wet=smoothstep(.013,.16,load.g);
        // u is the signed cross-stream coordinate. The position of an
        // iso-u line changes both with width and with meander.
        vec4 xs=texture2D(section,vec2(.5,v.y));
        float u=v.x*2.-1.;
        float dx=2.*xs.y*pixel.x;
        vec2 s=vec2(xs.x+u*xs.y,row*dz);
        vec4 gust=texture2D(atlas,s*vec2(.133,.090)-clock*vec2(.059,.282));
        vec2 vortices=vec2(gust.g-.5,.5-gust.r)*vec2(1.27,1.10)*tke;
        float bend=xs.z+xs.w*u;
        vec2 halfStep=v-.5*stepSize*vec2((flow.x-bend*flow.y)/max(2.,2.*xs.y),flow.y/meters);
        vec2 vel=flowAt(halfStep).xy+vortices;
        // A moored float turns the surface flow around its sides.
        // Potential flow around a circular cylinder cancels the normal
        // component at the shell. Blend back to the river within 76 cm.
        float collar=0.;
        if(abs(s.y-floatPair.y)<3.){
          vec2 r=s-(s.x<.5*(floatPair.x+floatPair.z)?floatPair.xy:floatPair.zw);
          float d=length(r);
          if(d<.76){
            vec2 normal=r/max(.001,d);
            float obstruction=min(1.,.0361/max(.00001,d*d))*(1.-smoothstep(.38,.76,d));
            float toward=dot(vel,normal);
            collar=(1.-smoothstep(.03,.194,abs(d-.195)))*smoothstep(.6,3.2,length(vel));
            vel+=obstruction*(vel-2.*toward*normal);
            vel*=smoothstep(.06,.196,d);
          }
        }
        vec2 back=v-stepSize*vec2((vel.x-bend*vel.y)/(2.*xs.y),vel.y/meters);
        // Check the actual departure point.
        // New or uncovered rows take the same local seed as a fresh solve.
        float source=row+(back.y-v.y)*${nz}.;
        bool seed=reset||source<rowLimits.x||source>rowLimits.y;
        vec4 prior=seed?vec4(0.):texture2D(previous,back);
        vec2 wake=texture2D(wakeMask,uv0+(gust.rg-.5)*vec2(.015,.00087)).rg;
        float speed=length(vel);
        vec4 noise=texture2D(frothMap,vec2(.211,.154)*s-.16*clock*vec2(.37,1.7)+.083*gust.rg);
        float strength=smoothstep(.17,.71,tke)*smoothstep(.46,3.35,speed);
        vec3 rolling=vec3(0.);
        if(strength>.001){
          float swell=texture2D(atlas,s*vec2(.023,.042)-clock*vec2(.016,.034)).b;
          // The only use of rolling is gated by jump. If even all six
          // packets peaking together cannot activate it, skip their trig.
          #ifdef ECONOMY
            if(flow.z+prior.b+peak*strength*(.43+.84*swell)>.0449)
          #endif
              rolling=train(s,swell)*strength*(.43+.84*swell);
        }
        float crest=flow.z+rolling.z+prior.b;
        float front=spilling(-dot(rolling.xy,vel)/(speed+.1),prior.a,gust.b);
        float jump=smoothstep(.045,.267,crest)*strength;
        float ejection=max(wake.g*.45,wake.r*.89)*smoothstep(.11,1.8,speed);
        float fold=max(.81*collar,max(ejection,jump*(.29+.88*front)));
        if(seed) {
          float film=max(fold*.77,load.r*(.16+.44*noise.r));
          gl_FragColor=vec4(clamp(film*wet,0.,1.),clamp(.64*load.r*wet,0.,1.),0.,0.);
          return;
        }
        vec4 left=texture2D(previous,back-vec2(pixel.x,0.));
        vec4 right=texture2D(previous,back+vec2(pixel.x,0.));
        vec4 above=texture2D(previous,back-vec2(0.,pixel.y));
        vec4 below=texture2D(previous,back+vec2(0.,pixel.y));
        // Massless wavelets are emitted by splashes, with the smallest
        // cells setting the stability cap for the two-axis stencil.
        float lap=(left.b+right.b-2.*prior.b)/(dx*dx)+(above.b+below.b-2.*prior.b)/(dz*dz);
        float limit=.81/(stepSize*stepSize*(1./(dx*dx)+1./(dz*dz)));
        float c2=min(waveSpeed*waveSpeed,limit);
        float impulse=(noise.r-.5)*(.73*strength+fold*1.61)+.656*fold*(noise.b-.5);
        float accel=c2*lap+impulse*13.7-54.*prior.b;
        float exchange=0.;
        float activeJet=smoothstep(.16,.29,load.g)*min(1.,strength+ejection);
        #ifndef ECONOMY
          // A thin layer rides the bulk current. Its transverse and
          // downstream velocities live on left and upstream faces (m/s).
          vec2 eddy=texture2D(eddyState,back).rg;
          vec2 across=texture2D(eddyState,back+vec2(pixel.x,0.)).rg;
          vec2 along=texture2D(eddyState,back+vec2(0.,pixel.y)).rg;
          vec2 gx=(across-eddy)/dx, gz=(along-eddy)/dz;
          float div=gx.x+gz.y;
          // Squared strain minus squared vorticity. The cross derivatives
          // are offset by half a cell, so use this only as a local estimate.
          float stretch=gx.x-gz.y;
          float shear=stretch*stretch+4.*gx.y*gz.x;

          // The forward divergence of the backward pressure gradient is
          // the same five-tap Laplacian. Share the Courant cap with c2.
          const float layer=.154, drag=.942;
          float pressure=min(4.9,(limit-c2)/layer);
          vec2 slope=(prior.b-vec2(left.b,above.b))/vec2(dx,dz);
          vec2 kick=29.*(.52*strength+1.18*fold)*vortices-5.3*rolling.xy;
          kick.x-=bend*kick.y;
          eddyOut=wet*clamp(drag*eddy+stepSize*(kick-pressure*slope),vec2(-1.55),vec2(1.55));
          exchange=layer*(stepSize*pressure*lap-drag*div);

        #endif
        // Rotation depresses a surface boil. Strain raises its rim.
        // Steepen the restoring force as relief nears the storage cap.
        accel+=13.7*(1.45*strength+2.58*fold)*(gust.b-.5);
        #ifndef ECONOMY
          accel+=activeJet*clamp(.26*shear,-5.,5.);
        #endif
        accel-=255.*smoothstep(.043,.13,abs(prior.b))*prior.b;

        // Linear backtracing spreads a parcel with variance f(1-f)
        // in each direction, f the fractional texel index. Cancel
        // most of its second-order error for film, less for air.
        // Compute this before applying the eddy displacement. The
        // pressure and face velocities still use the original taps.
        vec2 fraction=fract(back/pixel-.5);
        vec2 blend=${filmRestore}*fraction*(1.-fraction);
        vec2 restore=blend.x*(2.*prior.rg-left.rg-right.rg)
                    +blend.y*(2.*prior.rg-above.rg-below.rg);
        #ifndef ECONOMY
          // Move film and air with the mean face velocity after the
          // bulk backtrace. The bounded upwind step reuses its taps.
          vec2 shift=.5*stepSize*(eddy+vec2(across.x,along.y))/vec2(dx,dz);
          shift/=max(1.,abs(shift.x)+abs(shift.y));
          vec2 donorX=shift.x>0.?left.rg:right.rg;
          vec2 donorZ=shift.y>0.?above.rg:below.rg;
          prior.rg+=abs(shift.x)*(donorX-prior.rg)+abs(shift.y)*(donorZ-prior.rg);
        #endif
        prior.rg=clamp(prior.rg+restore*vec2(1.,${airRestore/filmRestore}),vec2(0.),vec2(1.));
        float rate=(prior.a+stepSize*accel)*exp(-stepSize*4.9);
        float surface=clamp(prior.b+(rate+exchange)*stepSize,-.097,.107)*wet;
        // Two residence times. Air clouds persist below the surface after
        // large bubbles have broken apart. Compression replenishes streaks
        // of coherent foam and high shear stretches them into filaments.
        float breaking=fold*(.55+.84*noise.g);
        float ridge=smoothstep(.012,.058,prior.b)*smoothstep(.28,3.,-lap);
        breaking+=.35*activeJet*ridge;
        float birth=smoothstep(.16,.88,breaking+strength*(noise.r-.4)*.41);
        float entrain=min(1.,max(.74*jump,max(.42*tke*tke,fold)));
        // For a surface film, convergence packs bubbles into the open
        // fraction. The material rise of a short wave estimates its
        // convergence. Surface boils clear their centres and gather
        // bubbles along the moving rims already stored in atlas alpha.
        float mobile=strength*smoothstep(.16,.28,load.g);
        #ifdef ECONOMY
          float strain=10.*(surface-prior.b)+stepSize*22.*(.43-gust.a);
        #else
          // Resolved convergence replaces part of the rise and rim proxy.
          float strain=4.*(surface-prior.b)+stepSize*(12.*(.43-gust.a)-4.8*div);
        #endif
        float packedFilm=prior.r+prior.r*(1.-prior.r)*mobile*clamp(strain,-.65,.65);
        #ifndef ECONOMY
          packedFilm*=1.-stepSize*mobile*.59*smoothstep(.55,7.,shear);
        #endif
        // Fine bubbles survive longer on the outward, aerated flow at
        // the foot of the falls. Resume normal decay outside its fans.
        float film=packedFilm*exp(-stepSize*(.93+.87*noise.b));
        film+=(1.-film)*(1.-exp(-stepSize*12.8*birth));
        float air=mix(prior.y,.25*(left.g+right.g+above.g+below.g),.14);
        // A dense newly entrained pocket contains larger, faster-rising
        // bubbles. After they escape, the finer population clears slowly.
        // Approximate the rise time by depth of mixing / slip velocity.
        float before=air;
        float slip=mix(.058,.23,smoothstep(.20,.64,air));
        float mixingDepth=clamp(.30*load.g,.06,.22);
        air=mix(air,entrain,1.-exp(-stepSize*(entrain>air?7.1:slip/mixingDepth)));
        film+=(1.-film)*.45*max(0.,before-air);
        gl_FragColor=vec4(clamp(film*wet,0.,1.),clamp(air*wet,0.,1.),surface,clamp(rate*wet,-1.85,1.85));
      }`
  });
  const plane=new T.Mesh(new T.PlaneGeometry(2,2),material),camera=new T.Camera();
  plane.frustumCulled=false;
  const ray=new T.Vector3();
  // Keep a band around a low eye. The surface shader reaches
  // full weight 32 m inside each edge and zero 12 m inside. Keep the
  // virtual edges continuous even as the real rows clip to the texture.
  function selectBand(){
    const view=ctx.camera;
    const begin=grid.zmin,end=begin+extent;
    band.set(begin,end);
    if(!view?.isPerspectiveCamera)return band.y;
    const eye=view.matrixWorld.elements,z=eye[14],scale=view.projectionMatrix.elements[5];
    if(!(z>begin-96&&z<end+96&&scale>0&&Number.isFinite(eye[13])))return band.y;
    const altitude=Math.abs(eye[13]-level(z));
    // Tall overlooks and telephoto views resolve distant foam. Widen
    // gradually so a zoom never switches an entire river on in one tick.
    const near=1-Math.max(smooth(9,24,altitude),smooth(2.1,2.75,scale));
    band.x+=(z-reach-band.x)*near;
    band.y+=(z+reach-band.y)*near;
    if(near>0){
      // With all padded rays facing upriver, the downstream strip
      // lies behind the eye. Keep 32 m for the fade and 3 m for mesh
      // interpolation and the stencil. Preserve upstream history for
      // parcels carried into view and open both sides before a turn.
      const sx=1+1/(renderer.domElement?.width||100);
      const sy=1+1/(renderer.domElement?.height||100);
      let lo=1,hi=-1;
      for(let i=0;i<4;i++){
        ray.set(i&1?sx:-sx,i&2?sy:-sy,0)
          .applyMatrix4(view.projectionMatrixInverse).transformDirection(view.matrixWorld);
        lo=Math.min(lo,ray.z);hi=Math.max(hi,ray.z);
      }
      if(low)band.x+=(reach-35)*near*smooth(.08,.37,lo);
      const upriver=near*smooth(.08,.37,-hi);
      band.y-=(reach-35)*upriver;
      // Economy has no crest particles reading the far edge. The last
      // 12 m have zero weight in detail(). Leave 1 m for filtered taps.
      if(low)return band.y-11*upriver;
    }
    return band.y;
  }
  function clear(){fresh=true;timeBalance=0;}
  function samplePackets(f){
    if(f>=1){sample.set(packets);return;}
    // A newborn packet moves all the older ones down by one slot. Match
    // their wave vectors before interpolating the unwrapped phases.
    const shift=(older[0]!==packets[0]||older[1]!==packets[1])?4:0;
    for(let k=0;k<packets.length;k+=4){
      sample[k]=packets[k];sample[k+1]=packets[k+1];
      if(k<shift){
        sample[k+2]=packets[k+2];sample[k+3]=packets[k+3]*f*f;
      } else {
        for(let j=k+2;j<=k+3;j++)sample[j]=older[j-shift]*(1-f)+packets[j]*f;
      }
    }
  }
  function update(dt,time){
    if(!fresh&&time===lastClock)return;
    if(time<lastClock)clear();
    if(time-lastClock>.163)clear();
    else if(!fresh)dt=Math.max(dt,time-lastClock); // Brief orbit, bounded catch-up below.
    lastClock=time;
    dt=Math.max(0,Math.min(.08,dt));
    timeBalance+=dt;
    const count=Math.floor((timeBalance+1e-10)/tick);
    timeBalance=Math.max(0,timeBalance-count*tick);
    if(!fresh&&!count){older.set(packets);return;}
    if(fresh)older.set(packets);
    const solveEnd=selectBand();
    // Keep at least one valid seed row, invisible under the fade.
    const lo=Math.max(grid.zmin*rate,Math.floor(band.x*rate));
    const hi=Math.max(lo+1,Math.min((grid.zmin+extent)*rate,Math.ceil(solveEnd*rate)));
    const old=renderer.getRenderTarget();
    // A fixed number of interpolation and diffusion operations per second
    // keeps the residence time of a foam patch independent of display Hz.
    // Pass zero only seeds the field, without integrating any elapsed time.
    for(let i=fresh?0:1;i<=count;i++){
      const lag=timeBalance+(count-i)*tick;
      clock.value=time-lag;
      samplePackets(dt>0?Math.max(0,1-lag/dt):1);
      if(low){
        // |h| <= 1.109 and envelope <= 1.28 in rollers.js.
        let total=0;
        for(let k=3;k<sample.length;k+=4)total+=Math.abs(sample[k]);
        peak.value=1.42*total;
      }
      previous.value=a.texture;reset.value=fresh;
      if(!low)eddyState.value=a.textures[1];
      // Keep history in physical slots. Split the scissor, never the
      // backtrace, so linear filtering crosses the wrap without a seam.
      rowLimits.value.set(aLo+2,aHi-2,lo,hi);
      const first=Math.min(lo,bLo),last=Math.max(hi,bHi);
      const offset=wrap(first,nz),length=Math.min(nz,last-first);
      b.scissorTest=true;
      function draw(y,height){
        b.scissor.set(0,y,nx,height);
        renderer.setRenderTarget(b);renderer.render(plane,camera);
      }
      draw(offset,Math.min(nz-offset,length));
      if(offset+length>nz)draw(0,offset+length-nz);
      const oldTarget=a;a=b;b=oldTarget;
      bLo=aLo;bHi=aHi;aLo=lo;aHi=hi;
      fresh=false;
    }
    renderer.setRenderTarget(old);
    uniforms.foamHistory.value=a.texture;
    if(eddy)eddy.value=a.textures[1];
    older.set(packets);
  }
  function inspect(){
    const old=renderer.getRenderTarget(),gl=renderer.getContext();
    renderer.setRenderTarget(a);
    const pixels=new Float32Array(nx*nz*4);
    gl.readPixels(0,0,nx,nz,gl.RGBA,gl.FLOAT,pixels);
    renderer.setRenderTarget(old);
    const data={bad:0,active:0,air:0,foam:0,maxHeight:0,maxRate:0,bounded:true};
    for(let i=0;i<pixels.length;i+=4){
      const f=pixels[i],s=pixels[i+1],h=pixels[i+2],r=pixels[i+3];
      if(!Number.isFinite(f+s+h+r))data.bad++;
      if(Math.abs(h)>.001)data.active++;
      if(f<0||f>1||s<0||s>1)data.bounded=false;
      data.air+=s;data.foam+=f;
      data.maxHeight=Math.max(data.maxHeight,Math.abs(h));data.maxRate=Math.max(data.maxRate,Math.abs(r));
    }
    data.air/=nx*nz;data.foam/=nx*nz;return data;
  }
  return {update,clear,inspect,eddy,section:{value:param}};
}
