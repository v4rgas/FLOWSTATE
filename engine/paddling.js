// Planar rigid-body dynamics for a touring kayak with its paddler.
// Units: metres, seconds, kilograms, newtons. Yaw follows three.js
// rotation.y: forward is (sin yaw, cos yaw) and port is (cos yaw, -sin yaw).
// A point at offset (rx,rz) from the cockpit moves at turn*(rz,-rx), and a
// force (fx,fz) there gives the torque rz*fx-rx*fz.
import {center,width,level,depth,clamp,noise,rocks,ZMIN,ZMAX} from './world.js'

const hull={
  weight:100*9.81, // boat and paddler, N. Gravity acts on the dry mass
  surgeMass:110,   // plus ~5% added mass
  swayMass:190,    // a slender hull drags a lot of water when moved sideways
  inertia:48,      // yaw moment of inertia including added inertia, kg m²
  surge:[2,7],     // linear N/(m/s) and quadratic N/(m/s)² resistance
  sway:[30,200],   // the whole hull's lateral resistance, shared by strips
  yaw:[2,4],       // end effects the strips miss, N m/(rad/s) and N m/(rad/s)²
  draft:.12,       // keel depth: a bed shallower than this carries part of the weight
  ride:.08,        // the rounded chine rides onto a rock standing less than this proud
  gravel:.25,      // Coulomb friction of polyethylene on wet, algae-slick gravel and rock
  restitution:.15, // polyethylene on granite barely bounces
  friction:.35     // wet plastic sliding on rock
}
// Roll about the keel, positive with the port side up like three.js
// rotation.z, so a lean to starboard is positive.
const heel={
  inertia:14,      // kg m²: the paddler's mass sits 0.3 m over the keel, plus added inertia
  drag:[10,15],     // N m/(rad/s) and N m/(rad/s)² of the hull and the paddler's body
  righting:70,     // peak righting moment, N m: 7 cm of arm under 100 kg
  vanish:1.13,     // the righting moment peaks at half this and vanishes here, rad (65°)
  hip:[400,40,60], // the hips drive the hull toward the lean: N m/rad, N m/(rad/s), and
                   // at most 60 N m, under the peak righting moment, so a lean alone
                   // never rolls the hull past it
  edge:.5,         // the hips aim here at full lean, rad. Against the righting moment the hull settles near 21°
  mass:100,        // dry mass of boat and paddler, kg
  seat:.1,         // m from the water's side force up to the seat. Loose hips pass the
                   // paddler's lag to the hull there, not at his centre of mass
  keel:.25,        // m from the water's side force up to the centre of mass
  trip:120,        // beyond this torque, N m, the hull skids sideways instead of tripping harder
  carve:8          // N m per (m/s)² of surge with the hull on its side: the lowered chine carves
}
// The hull and paddler right themselves up to `vanish`, then roll on
// toward upside down. N m, positive toward port up.
function righting(a){
  const {righting:peak,vanish}=heel,b=Math.abs(a)
  return b<vanish?-peak*Math.sin(Math.PI*a/vanish):
    .6*peak*Math.sign(a)*Math.sin(Math.PI*(b-vanish)/(Math.PI-vanish))
}
// Strip theory: each strip resists the sideways water speed at its own
// station. The current under the bow and the stern differs across an eddy
// line, so it turns the hull. Arms are metres forward of the cockpit, at
// the centroid of each third's underwater profile. Rocker lifts the ends,
// so the centroids sit well inside the 1.38 m half-length and the hull
// can still pivot. The shares of lateral area put the centre of
// resistance 0.13 m aft, which keeps the hull tracking its course.
export const strips=[[.7,.25],[-.15,.45],[-.8,.3]]
// The 2.76 m by 0.68 m deck in plan, as circles along the keel: arm, radius.
const outline=[[1.16,.15],[.6,.29],[0,.34],[-.6,.29],[-1.16,.15]]
// ½ ρ C_d A for a 900 cm² flat blade moving face-on, N/(m/s)².
const bladeDrag=.5*1000*1.2*.09
// A paddler pulls or pushes a blade with about this force, N.
export const strength=300
const resist=([linear,quadratic],v)=>v*(linear+quadratic*Math.abs(v))

// Advance `body` {x,z,vx,vz,yaw,turn,roll,rollRate,lean} by dt seconds.
// stepHull keeps the hull's velocity through the water in body.slipX,slipZ.
// `lean` in [-1,1] is the paddler's hip input, positive to starboard. `water.flow[i]` {vx,vz}
// is the current under strip i and `water.bed[i]` {load,bx,bz} the bed
// under it (see sampleFlow). `water.plow` is the bow's wave resistance. `water.gx,gz` is the gradient of the water
// surface under the hull. `blade` {x,z,wet} is the wet blade face in world
// space with its unit face normal {nx,ny,nz} and its velocity {vx,vy,vz}
// relative to the hull, in world axes. The hull's own motion is added
// here, so a blade that moves back slower than the boat brakes it.
// stepHull sets blade.force to the force on the face, N, along its normal.
export function stepHull(body,dt,water,blade){
  const s=Math.sin(body.yaw),c=Math.cos(body.yaw)
  let wx=0,wz=0
  for(let i=0;i<strips.length;i++){
    wx+=strips[i][1]*water.flow[i].vx
    wz+=strips[i][1]*water.flow[i].vz
  }
  const surge=(body.vx-wx)*s+(body.vz-wz)*c
  // A bow buried in a wave crest pushes that water aside like a blunt
  // plate: water.plow is ½ρC_d·B·d in N/(m/s)² for the buried depth d.
  let fu=-resist(hull.surge,surge)-water.plow*surge*Math.abs(surge),fv=0
  // On edge, the bow and stern lift their rocker out of the water and
  // the lowered chine carves the hull toward its side.
  const edge=Math.sin(body.roll)
  let torque=-resist(hull.yaw,body.turn)-heel.carve*edge*surge*Math.abs(surge)
  for(let i=0;i<strips.length;i++){
    const [arm,share]=strips[i],{vx,vz}=water.flow[i]
    const slip=(body.vx-vx)*c-(body.vz-vz)*s+body.turn*arm
    const f=-share*(i===1?1:1-.5*Math.abs(edge))*resist(hull.sway,slip)
    fv+=f
    torque+=arm*f
  }
  // Two things trip the hull toward the side the water pushes it to.
  // First, the dry mass lags when the hull's speed through the water
  // changes sideways, as when an eddy line grabs the bottom. That change
  // includes the contacts collide resolved since the last step. When the
  // water itself swerves, its pressure carries the hull along with it,
  // and a rock, the bed or the water's slope that holds the hull against
  // the current (a pin, a steady slide down a tilted chute) changes
  // nothing. Second, with the upstream chine low, the current piles onto
  // the deck and keeps pushing it down however the hull is held. Edged
  // downstream the bottom meets the flow and that push vanishes. Beyond
  // `trip`, more with a caught chine, the hull skids instead of tripping.
  const ux=body.vx-wx,uz=body.vz-wz
  const sideways=heel.mass*((ux-(body.slipX??ux))*c-(uz-(body.slipZ??uz))*s)/dt
  body.slipX=ux;body.slipZ=uz
  const caught=Math.max(0,1.5*edge*Math.sign(fv)),most=heel.trip*(1+caught)
  let roll=most*Math.tanh((heel.seat*sideways+caught*heel.keel*fv)/most)
  // The hull slides down the water surface like a block on a slope, so it
  // outruns the current down a drop and climbs the face of a standing wave.
  // Where the bed is shallower than the keel, the gravel carries part of
  // the weight instead. That part slides down the bed toward deeper water
  // and drags with Coulomb friction, so a gravel bar stops a boat by
  // grinding, not like a wall, and the current can still work it free.
  let afloat=1
  for(let i=0;i<strips.length;i++){
    const [arm,share]=strips[i],{load,bx,bz}=water.bed[i]
    if(!load)continue
    const n=share*hull.weight*load
    afloat-=share*load
    // Velocity of this station over the gravel, softened below 5 cm/s so
    // friction settles a resting hull instead of chattering about zero.
    const ux=body.vx+body.turn*arm*c,uz=body.vz-body.turn*arm*s
    const k=hull.gravel*n/Math.max(.05,Math.hypot(ux,uz))
    const fx=n*bx-k*ux,fz=n*bz-k*uz
    fu+=fx*s+fz*c
    fv+=fx*c-fz*s
    torque+=arm*(fx*c-fz*s)
  }
  const gx=-afloat*hull.weight*water.gx,gz=-afloat*hull.weight*water.gz
  fu+=gx*s+gz*c
  fv+=gx*c-gz*s
  blade.force=0
  if(blade.wet>0){
    // A flat plate carries a normal force close to ½ρC_d·A·|u|² sin α at
    // an angle of attack α, so take the velocity across the face times the
    // whole speed. A blade slicing edgewise adds almost no force, and a
    // rudder held at a small angle still bites.
    const rx=blade.x-body.x,rz=blade.z-body.z,along=rx*s+rz*c
    let near=0
    for(let i=1;i<strips.length;i++)if(Math.abs(strips[i][0]-along)<Math.abs(strips[near][0]-along))near=i
    const {vx,vz}=water.flow[near]
    const ux=blade.vx+body.vx+body.turn*rz-vx,uz=blade.vz+body.vz-body.turn*rx-vz
    // A flat blade braces: the arms lock it to the hull, so it moves with the roll.
    const side=rx*c-rz*s,uy=blade.vy+blade.ny*blade.ny*body.rollRate*side
    const across=ux*blade.nx+uy*blade.ny+uz*blade.nz
    const k=clamp(-bladeDrag*blade.wet*across*Math.hypot(ux,uy,uz),-strength,strength)
    blade.force=k
    const fx=k*blade.nx,fz=k*blade.nz
    fu+=fx*s+fz*c
    fv+=fx*c-fz*s
    torque+=rz*fx-rx*fz
    roll+=side*k*blade.ny
  }
  const au=fu/hull.surgeMass,av=fv/hull.swayMass
  body.vx+=dt*(au*s+av*c)
  body.vz+=dt*(au*c-av*s)
  // Righting on the local water slope (a 0.68 m beam follows waves only
  // partly), hip torque toward the lean and roll damping. Integrate them
  // implicitly in their linear part: a stiff roll under quadratic drag
  // rings up at 120 Hz otherwise.
  const tilt=body.roll-.61*Math.atan(water.gx*c-water.gz*s)
  const [k,d,cap]=heel.hip,hip=k*(heel.edge*body.lean-body.roll)-d*body.rollRate
  const held=Math.abs(hip)<cap,b=Math.abs(tilt)<heel.vanish
  roll+=righting(tilt)+clamp(hip,-cap,cap)-resist(heel.drag,body.rollRate)
  const stiff=(held?k:0)+(b?Math.max(0,heel.righting*Math.PI/heel.vanish*Math.cos(Math.PI*tilt/heel.vanish)):0)
  const damp=(held?d:0)+heel.drag[0]+2*heel.drag[1]*Math.abs(body.rollRate)
  body.rollRate+=dt*roll/(heel.inertia+dt*damp+dt*dt*stiff)
  body.roll+=dt*body.rollRate
  body.turn+=dt*torque/hull.inertia
  body.yaw+=dt*body.turn
  body.x+=dt*body.vx
  body.z+=dt*body.vz
}

// The water under the hull as stepHull reads it, filled by sampleFlow and
// the surface probes in kayak.js.
export function waterState(){
  return {flow:strips.map(()=>({})),bed:strips.map(()=>({load:0,bx:0,bz:0})),gx:0,gz:0,plow:0}
}

// Turbulent eddies about a metre across drift with the mean flow (Taylor's
// frozen turbulence), so a boat riding the current feels them change
// slowly and one ferrying across feels them quickly. A fully turbulent
// cell fluctuates by 15% of its mean speed.
const eddy=1.2,intensity=.15
// Fill water.flow with the current under each strip at time t.
export function sampleFlow(body,sim,t,water){
  const s=Math.sin(body.yaw),c=Math.cos(body.yaw)
  for(let i=0;i<strips.length;i++){
    const arm=strips[i][0],x=body.x+arm*s,z=body.z+arm*c
    const q=sim.sample(x,z,water.flow[i],true)
    const gust=intensity*q.turbulence*Math.hypot(q.vx,q.vz)
    const u=(x-q.vx*t)/eddy,v=(z-q.vz*t)/eddy
    q.vx+=gust*noise(u+31,v+7)
    q.vz+=gust*noise(u+113,v+59)
    // The share of this station's weight the bed carries, and the bed's
    // downhill direction (the depth gradient, m/m) for the grounded part.
    // The bed is the gravel surface; boulders are handled by collide.
    const bed=water.bed[i],h=depth(x,z)
    bed.load=clamp((hull.draft-h)/hull.draft,0,1)
    if(bed.load){
      const d=.3
      bed.bx=(depth(x+d,z)-depth(x-d,z))/(2*d)
      bed.bz=(depth(x,z+d)-depth(x,z-d))/(2*d)
    }
  }
  return water
}

// Boulders that can reach a hull's waterline, in 2 m rows along the
// valley. A flood rise of half a metre still finds them.
const row=2,rows=new Map()
for(const r of rocks){
  if(r.y+r.ry<level(r.z)+hull.ride-.5)continue
  const reach=Math.max(r.rx,r.rz)+1.5
  for(let j=Math.floor((r.z-reach)/row);j<=Math.floor((r.z+reach)/row);j++){
    if(!rows.has(j))rows.set(j,[])
    rows.get(j).push(r)
  }
}
// Signed distance past the waterline, negative in open water. The
// shallows inside it ground the hull through the bed load above. The ends
// of the simulated reach close the course, 4 m inside each.
function shore(x,z){
  return Math.max(Math.abs(x-center(z))-width(z),ZMIN+4-z,z-ZMAX+4)
}
const hit={nx:0,nz:0,depth:0}
// Contact between a hull circle and the waterline section of a boulder.
function rock(r,px,pz,radius,water){
  // The rounded chine rides over a lower top, and the current carries the
  // hull across it.
  if(r.y+r.ry<water+hull.ride)return false
  const h=clamp(r.y,water-hull.draft,water)
  const k=Math.sqrt(Math.max(0,1-((h-r.y)/r.ry)**2))
  const a=r.rx*k+radius,b=r.rz*k+radius
  const sn=Math.sin(r.rot),cs=Math.cos(r.rot),dx=px-r.x,dz=pz-r.z
  const u=cs*dx-sn*dz,v=sn*dx+cs*dz
  const q=(u/a)**2+(v/b)**2
  if(q>=1)return false
  // Leave along the gradient of the inflated ellipse. Scaling the point
  // radially onto it gives the depth (sqrt(q)-q)/|gradient|.
  const gu=u/(a*a),gv=v/(b*b),g=Math.hypot(gu,gv)
  if(g<1e-6)return false
  hit.nx=(cs*gu+sn*gv)/g
  hit.nz=(cs*gv-sn*gu)/g
  hit.depth=(Math.sqrt(q)-q)/g
  return true
}
function bank(px,pz,radius){
  const d=shore(px,pz)+radius
  if(d<=0)return false
  const e=.05,gx=shore(px+e,pz)-shore(px-e,pz),gz=shore(px,pz+e)-shore(px,pz-e)
  const g=Math.hypot(gx,gz)
  hit.nx=-gx/g;hit.nz=-gz/g
  hit.depth=d*2*e/g
  return true
}

// Inverse effective mass of the hull for an impulse along (dx,dz) at the
// offset (rx,rz). Surge and sway have different added masses.
function compliance(dx,dz,rx,rz,s,c){
  const du=dx*s+dz*c,dv=dx*c-dz*s,arm=rz*dx-rx*dz
  return du*du/hull.surgeMass+dv*dv/hull.swayMass+arm*arm/hull.inertia
}
function push(body,jx,jz,rx,rz,s,c){
  const du=(jx*s+jz*c)/hull.surgeMass,dv=(jx*c-jz*s)/hull.swayMass
  body.vx+=du*s+dv*c
  body.vz+=du*c-dv*s
  body.turn+=(rz*jx-rx*jz)/hull.inertia
}
// Remove the penetration, then apply a normal impulse with a little
// restitution and Coulomb friction at the contact point. A contact off the
// centre of mass turns the hull. Returns the normal impulse, N s.
function resolve(body,px,pz,radius,s,c){
  const {nx,nz,depth}=hit
  body.x+=nx*depth;body.z+=nz*depth
  const rx=px-body.x-nx*radius,rz=pz-body.z-nz*radius
  const vn=(body.vx+body.turn*rz)*nx+(body.vz-body.turn*rx)*nz
  if(vn>=0)return 0
  // Resting contact under a steady push must not bounce.
  const e=vn<-.4?hull.restitution:0
  const j=-(1+e)*vn/compliance(nx,nz,rx,rz,s,c)
  push(body,j*nx,j*nz,rx,rz,s,c)
  const tx=-nz,tz=nx
  const vt=(body.vx+body.turn*rz)*tx+(body.vz-body.turn*rx)*tz
  const jt=clamp(-vt/compliance(tx,tz,rx,rz,s,c),-hull.friction*j,hull.friction*j)
  push(body,jt*tx,jt*tz,rx,rz,s,c)
  return j
}
// The hardest contact of one collide call. `impact` is the normal
// impulse, N s; (x,z) the contact point on the hull; (nx,nz) the outward
// normal of the rock or bank. `jolt` is the step change of the hull's
// speed along its keel, m/s: the deceleration that throws the paddler
// forward out of the cockpit. A broadside pin or a sideways rub barely
// changes it.
export function contactState(){
  return {impact:0,x:0,z:0,nx:0,nz:0,jolt:0}
}
function record(contact,j,px,pz,radius,s,c){
  const jolt=Math.abs(j*(hit.nx*s+hit.nz*c))/hull.surgeMass
  contact.jolt=Math.max(contact.jolt,jolt)
  if(j<=contact.impact)return
  contact.impact=j
  contact.x=px-hit.nx*radius;contact.z=pz-hit.nz*radius
  contact.nx=hit.nx;contact.nz=hit.nz
}
// Keep the hull out of the banks and boulders. `stage(z)` is the mean
// water level. Raises the fields of `contact` to this step's contacts.
export function collide(body,stage,contact=contactState()){
  const s=Math.sin(body.yaw),c=Math.cos(body.yaw)
  for(const [arm,radius] of outline){
    let px=body.x+arm*s,pz=body.z+arm*c
    if(bank(px,pz,radius)){
      record(contact,resolve(body,px,pz,radius,s,c),px,pz,radius,s,c)
      px=body.x+arm*s;pz=body.z+arm*c
    }
    const near=rows.get(Math.floor(pz/row))
    if(!near)continue
    const water=stage(pz)
    for(const r of near){
      if(!rock(r,px,pz,radius,water))continue
      record(contact,resolve(body,px,pz,radius,s,c),px,pz,radius,s,c)
      px=body.x+arm*s;pz=body.z+arm*c
    }
  }
  return contact
}
