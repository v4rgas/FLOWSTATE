// A moving window of water under the hydraulic jumps. Each column starts
// on the actual rendered sheet. Its contents travel in metres, so moving
// the camera or lifting a wave never drags the whole bubble cloud with it.
import * as T from '../node_modules/three/build/three.module.js';
import {renderTarget} from './targets.js';
import {level} from './world.js';

export const rapidSpan=12,rapidCeiling=1.14,rapidHeight=2.88;
export function rapidGrid(low=false){
  // Each translation is an integral number of cells at both resolutions,
  // in the displacement map as well as in the air atlas.
  return {n:low?64:96,count:low?16:24,top:low?192:256,snap:.375};
}
// The surface datum is the course level, sampled on whole metres of z
// from rapidFrame.w. Ledges step up to 1.2 m inside the 12 m window, so a
// straight grade would push the relief out of its 4 m encoding range.
export const datumRows=18;
const rapidDatumGLSL=/* glsl */`
  uniform vec4 rapidFrame; // centre x, centre z, 1/span, z of the first datum row
  uniform float rapidLevels[${datumRows}];
  float rapidDatum(float z){
    float t=clamp(z-rapidFrame.w,0.,${datumRows-1}.);
    int i=min(int(t),${datumRows-2});
    return mix(rapidLevels[i],rapidLevels[i+1],t-float(i));
  }
`;
export const rapidCoordinates=/* glsl */`
  ${rapidDatumGLSL}
  uniform highp sampler2D rapidTop;
  vec2 rapidUV(vec2 p){return .5+(p-rapidFrame.xy)*rapidFrame.z;}
  float rapidLevel(vec2 p){
    vec2 uv=rapidUV(p);
    float hold=1.-smoothstep(.418,.495,max(abs(uv.x-.5),abs(uv.y-.5)));
    return rapidDatum(p.y)+hold*(textureLod(rapidTop,uv,0.).r-.5)*4.;
  }
`;
export const rapidPort=/* glsl */`
  #define CHUTE_PORT
  uniform bool inRapids;
  ${rapidCoordinates}
`;
// Four slices per row. Clamp to texel centres before trilinear interpolation
// so no sample ever crosses the edge into another slice.
export const rapidAtlas=/* glsl */`
  uniform highp sampler2D rapidAir;
  uniform highp sampler2D rapidWater;
  uniform vec4 rapidSize; // n, layers, 1 / n, 4 / layers
  const float airRoof=${rapidCeiling},airSpan=${rapidHeight};
  vec2 rapidTile(float i){
    float row=floor(.25*i);
    return vec2(i-4.*row,row);
  }
  vec2 insideCell(vec2 uv){
    float m=.5*rapidSize.z;
    return clamp(uv,vec2(m),vec2(1.-m));
  }
  vec2 rapidLoad(vec2 uv,float h){
    vec2 scale=vec2(.25,rapidSize.w);
    float u=clamp((airRoof-h)*(rapidSize.y/airSpan)-.5,0.,rapidSize.y-1.);
    float a=floor(u), b=min(rapidSize.y-1.,a+1.);
    vec2 p=insideCell(uv);
    vec2 q=textureLod(rapidAir,(p+rapidTile(a))*scale,0.).rg;
    vec2 r=textureLod(rapidAir,(p+rapidTile(b))*scale,0.).rg;
    return mix(q,r,u-a);
  }
`;

const captureSurface=/* glsl */`
  ${rapidDatumGLSL}
  uniform float mapTexel;
  layout(location=1) out highp vec4 waterOut;
  void main(){
    vec4 load=loadAt(vGrid);
    vec4 foam=detail(vGrid);
    // Calc derivatives on the orthographic raster, in world space. A
    // steep downstream face and a colliding horizontal flow feed air.
    float relief=vWorld.y-rapidDatum(vWorld.z);
    vec2 u=vHydro.xy;
    vec2 slope=vec2(dFdx(relief),dFdy(relief))/mapTexel;
    float climb=clamp(dot(slope,u),-3.,3.);
    float squeeze=-clamp((dFdx(u.x)+dFdy(u.y))/mapTexel,-5.,5.);
    float energy=smoothstep(.24,.85,vHydro.a)*smoothstep(.45,2.58,length(u));
    float film=max(.64*load.r,foam.r);
    float gas=max(max(foam.g,.37*load.r),.25*energy);
    float crush=.41*smoothstep(.02,1.45,-climb)+.32*smoothstep(.02,2.6,squeeze)
               +.27*smoothstep(.012,.17,relief);
    float plunge=energy*crush;
    float source=smoothstep(.10,.96,.76*gas+.51*film+.46*plunge);
    float wet=smoothstep(.015,.24,load.g);
    gl_FragColor=vec4(.5+.25*relief,clamp(.25*(load.g-load.a),0.,1.),
                      source*wet,energy*wet);
    waterOut=vec4(.5+u/20.,plunge*wet,film*wet);
  }
`;

const airStep=/* glsl */`
  ${rapidCoordinates}
  ${rapidAtlas}
  uniform vec4 older;
  uniform highp sampler2D oldTop,atlas;
  uniform float dt,clock;
  uniform bool fresh;
  void main(){
    vec2 p=gl_FragCoord.xy*rapidSize.z;
    float layer=floor(p.x)+4.*floor(p.y);
    vec2 uv=fract(p);
    vec2 xz=rapidFrame.xy+(uv-.5)/rapidFrame.z;
    float h=airRoof-(layer+.5)*(airSpan/rapidSize.y);
    vec4 top=textureLod(rapidTop,uv,0.);
    float roof=(top.r-.5)*4., dip=roof-h;
    float overBed=h+4.*top.g;
    float dz=airSpan/rapidSize.y;
    float wet=smoothstep(-.62*dz,.36*dz,min(dip,overBed));
    if(wet<=0.||top.g<=0.){gl_FragColor=vec4(0.);return;}
    vec4 flow=textureLod(rapidWater,uv,0.);
    float energy=top.a, plunge=flow.b, birth=top.b;
    float depth=max(.0,dip);
    vec3 noise=textureLod(atlas,xz*vec2(.144,.105)-vec2(.062,.286)*clock+vec2(.06,-.15)*h,0.).rgb-.5;
    vec2 velocity=(flow.rg-.5)*20.*mix(.63,.99,smoothstep(.0,.67,overBed))
              +vec2(1.24*noise.g,-1.13*noise.r)*energy;
    vec2 q=.5+(xz-older.xy-dt*velocity)*older.z;
    float edge=max(abs(q.x-.5),abs(q.y-.5));
    vec2 state=vec2(0.);
    float down=plunge*(1.82+.86*flow.a);
    float jet=exp(-depth*1.94);
    if(!fresh&&edge<.5){
      // Use the change in elevation seen by the moving water, rather
      // than a camera-space change. Both frames share the absolute datum.
      // Only the top layers follow it fully.
      float last=(textureLod(oldTop,q,0.).r-.5)*4.;
      float rise=clamp(roof-last,-2.6*dt,2.6*dt);
      float lift=jet*(.78*rise-dt*down)+dt*energy*(1.52*noise.b+.103);
      float origin=h-lift*smoothstep(.01,.28,overBed);
      // Separate buoyant slip for small and coarse bubbles. At the air
      // interface escaping mass leaves the volume instead of reflecting.
      float small=origin-dt*.058, large=origin-dt*.23;
      vec2 fine=rapidLoad(q,small);
      vec2 coarse=rapidLoad(q,large);
      float bottom=airRoof-airSpan;
      state=vec2(fine.x,coarse.y)*smoothstep(vec2(bottom),vec2(bottom+dz),vec2(small,large));
      // Break up large inclusions in shear, with a fraction retained as
      // fine air. Dissolution and venting keep dead water transparent.
      float breakRate=.88+2.35*energy;
      float broken=state.y*(1.-exp(-breakRate*dt));
      state=vec2((state.x+.64*broken)*exp(-1.25*dt),state.y-broken);
    }
    float shear=energy*(.54*noise.b-.26*noise.g+.18*noise.r);
    float lengthScale=clamp(.036+.154*birth+.36*plunge+.067*energy+shear*.26,.038,.694);
    float cloud=birth*exp(-depth/lengthScale)*max(.18,1.+1.3*shear);
    vec2 target=cloud*vec2(.43+.21*energy,.42+.21*plunge);
    if(fresh||edge>=.5)state=target*vec2(.98,.71);
    else state+=max(vec2(0.),target-state)*(1.-exp(-dt*(8.5+14.*plunge)));
    gl_FragColor=vec4(clamp(state*wet,0.,1.),0.,1.);
  }
`;

export function createRapidVolume(ctx,geometry,columns,uniforms,vertex,shared,defines){
  const {camera,renderer,low}=ctx;
  const {n,count,top,snap}=rapidGrid(low);
  const type=renderer.extensions.has('EXT_color_buffer_float')?T.HalfFloatType:T.UnsignedByteType;
  const surface=()=>renderTarget(renderer,top,top,{type,count:2});
  const volume=()=>renderTarget(renderer,n*4,n*(count/4),{type,format:T.RGFormat,depthBuffer:false});
  let surfaceA=surface(),surfaceB=surface(),a=volume(),b=volume();
  const frame=new T.Vector4(0,0,1/rapidSpan,0),levels=new Float32Array(datumRows);
  const size=new T.Vector4(n,count,1/n,4/count);
  const u={
    rapidFrame:{value:frame},rapidLevels:{value:levels},rapidSize:{value:size},rapidTop:{value:null},rapidWater:{value:null},
    rapidAir:{value:null},oldTop:{value:null},older:{value:frame.clone()},clock:uniforms.clock,
    atlas:uniforms.atlas,dt:{value:0},fresh:{value:true}
  };
  // Share all vertex/index buffers but not the frustum's draw range.
  const bed=new T.BufferGeometry();
  bed.index=geometry.index;
  for(const [name,a] of Object.entries(geometry.attributes))bed.setAttribute(name,a);
  const rows=bed.attributes.position.count/(columns+1)-1;
  const stations=Float32Array.from({length:rows+1},(_,j)=>bed.attributes.position.getZ(j*(columns+1)));
  // Rows of the strip under the window. The index buffer runs in bands
  // of four rows, so the range must start and end on a band edge.
  function window(z){
    let lo=0,hi=rows;
    while(lo<rows&&stations[lo+1]<z-rapidSpan/2-.9)lo++;
    while(hi>0&&stations[hi-1]>z+rapidSpan/2+.9)hi--;
    return [4*Math.floor(lo/4),Math.min(rows,4*Math.ceil(hi/4))];
  }
  const position='gl_Position = vClip;';
  if(!vertex.includes(position))throw new Error('Missing river vertex projection');
  const mesh=new T.Mesh(bed,new T.ShaderMaterial({
    uniforms:{...uniforms,rapidFrame:u.rapidFrame,rapidLevels:u.rapidLevels,mapTexel:{value:rapidSpan/top},moving:{value:false}},
    vertexShader:rapidDatumGLSL+vertex.replace(position,
      'gl_Position=vec4((vWorld.xz-rapidFrame.xy)*(2.*rapidFrame.z),-(vWorld.y-rapidDatum(vWorld.z)+3.0)*.159,1.);'),
    fragmentShader:shared+captureSurface,defines:{...defines},side:T.DoubleSide,name:'Water above the rapids'
  }));
  const advance=new T.Mesh(new T.PlaneGeometry(2,2),new T.ShaderMaterial({
    uniforms:u,vertexShader:'void main(){gl_Position=vec4(position.xy,0.,1.);}',
    fragmentShader:airStep,depthTest:false,depthWrite:false,name:'Rapid bubble transport'
  }));
  advance.frustumCulled=mesh.frustumCulled=false;
  const empty=new Float32Array([.5,0,0,0]),still=new Float32Array([.5,.5,0,0]);
  let latest=-1,shown=-1;
  function clear(){latest=shown=-1;}
  function update(time){
    const {x,z}=camera.position;
    const nx=snap*Math.round(x/snap),nz=snap*Math.round(z/snap);
    const age=time-latest;
    const shift=nx!==frame.x||nz!==frame.y;
    if(latest>=0&&time===shown&&!shift)return;
    // Keep the exact new silhouette for *every* displayed frame,
    // including displays faster than the tracer transport. A stores the
    // roof seen by the last completed solve. B can be redrawn in place.
    const advanceGas=latest<0||age<0||age>=1/80||shift;
    u.dt.value=Math.max(0,Math.min(.10,age));
    u.fresh.value=latest<0||age<0||age>.22||Math.abs(nx-frame.x)+Math.abs(nz-frame.y)>6;
    const base=Math.floor(nz)-datumRows/2+1;
    frame.set(nx,nz,1/rapidSpan,base);
    for(let i=0;i<datumRows;i++)levels[i]=level(base+i);
    const [lo,hi]=window(nz);
    bed.setDrawRange(lo*columns*6,(hi-lo)*columns*6);
    const prev=renderer.getRenderTarget(),gl=renderer.getContext?.();
    try {
      renderer.setRenderTarget(surfaceB);
      renderer.clear(false,true,false);
      gl?.clearBufferfv(gl.COLOR,0,empty);
      gl?.clearBufferfv(gl.COLOR,1,still);
      renderer.render(mesh,camera);
      u.rapidTop.value=surfaceB.texture;
      u.rapidWater.value=surfaceB.textures[1];
      shown=time;
      if(!advanceGas)return;
      u.oldTop.value=surfaceA.texture;
      u.rapidAir.value=a.texture;
      renderer.setRenderTarget(b);
      renderer.render(advance,camera);
      [a,b]=[b,a];
      [surfaceA,surfaceB]=[surfaceB,surfaceA];
      u.rapidAir.value=a.texture;
      latest=time;
      u.older.value.copy(frame);
    } finally {
      renderer.setRenderTarget(prev);
    }
  }
  function dispose(){
    for(const item of [surfaceA,surfaceB,a,b,mesh.material,advance.material,advance.geometry])item.dispose();
  }
  return {geometry,u,clear,update,dispose};
}
