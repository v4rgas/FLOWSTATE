import * as T from '../node_modules/three/build/three.module.js';
import { center, level, width, clamp, smooth, river, ground } from './world.js';

import { chuteMargin } from './waterline.js';
import { buildBoat } from './paddler.js';
import { stepHull, sampleFlow, collide, waterState, contactState } from './paddling.js';
// Start in the calm pool at the head of the course.
const origin=0;
// A contact that cuts the hull's speed along its keel by more than this,
// in m/s, throws the paddler out over the bow. Thigh braces hold through
// glancing rubs, broadside pins and nudges; a head-on strike at about
// 3 m/s relative to the rock (with the 15% rebound) does not hold.
export const ejectJolt=3.5;
// Past this roll, rad, the paddler cannot right the hull and swims.
const capsize=1.25;
// The paddler leaves the cockpit with the hull's speed before the hit,
// pushing up with the legs (m/s) and pitching forward (rad/s).
const legPush=2.4, tumble=6;
// A swimmer in a buoyancy aid: ½ρC_d·A over mass with added mass,
// 1/m, so the current takes him over in about a second.
const swimDrag=1.1;
// Keep watching the swimmer this long before the run ends, s.
const watchSwim=2.5;
// Strokes in the hull's heading frame: forward reach of the blade centre
// at the catch and at the exit, its distance out from the keel at both
// ends and at mid-stroke, m, and the time from catch to exit at the
// cadence of a held key, s. A sweep arcs wide to turn the hull. A back
// stroke and a reverse sweep run the other way.
const strokes={
  forward:{from:.95,to:-.3,out:[.4,.4],time:.5},
  sweep:{from:.95,to:-.95,out:[.6,1.05],time:.75},
  back:{from:-.3,to:.9,out:[.5,.5],time:.55},
  reverse:{from:-.95,to:.95,out:[.6,1.05],time:.75}
};
// The blade centre runs this deep at mid-stroke and clears the water by
// this much at the catch and exit, m.
const pull=.28,clear=.12;
// The blade crosses the air at up to this speed, m/s, and turns its face
// at this rate, 1/s.
const swing=12,twist=14;
// Strokes follow the keys. Each press catches a stroke and a held key
// drives it to the exit, then repeats it. Releasing the key lifts the
// blade out at `lift`, m/s, while the wrists turn it edgewise to the
// water at `feather`, 1/s, so it slices out instead of braking.
const lift=8,feather=60;
// Presses closer together than a held key's cadence drive the blade
// faster: the drive takes .9 of the gap since the last press, down to
// `quickest` of its held time. A paddler's hands reach about two strokes
// per second on each side.
const quickest=.4;
// Alternate presses of A and D this close together, s, paddle forward
// instead of sweeping.
const rhythm=.9;
// After a stroke the blade waits over the next catch this long, s, then
// comes to rest.
const linger=1.5;
// A stern rudder holds the blade upright near the stern, its face across
// the hull and turned toward the bow by `angle`, rad, plus `range` per unit
// of Up or Down. Turned forward it pries the stern away from the blade.
const rudder={x:.62,y:-.22,z:-1,angle:.5,range:.6};
// A brace lays the blade flat on the water out on the low side.
const brace={x:.95,y:-.05,z:.1};
// Rest across the deck, with the shaft centred on the pivot.
const rest={x:.92,y:.3,z:.15};
// The camera keeps clear of every boulder that stands above the water.
let obstacles=[],rockOrigin=Infinity;
function followRocks(z){
  if(Math.abs(z-rockOrigin)<24)return;
  rockOrigin=z;
  obstacles=river.rocksNear(z-48,z+48).filter(r=>r.y+r.ry>level(r.z)-.12).map(r=>{
    const s=Math.sin(r.rot),c=Math.cos(r.rot);
    return {
      x:r.x,y:r.y,z:r.z,height:r.ry,
      width:Math.hypot(r.rx*c,r.rz*s)*1.05+.45,
      length:Math.hypot(r.rz*c,r.rx*s)*1.05+1.04
    };
  });
}

// Each axis keeps its velocity when the wave slope changes. Integrate
// y'' + 2 d y' + w² (y - target) = 0 exactly for a target moving at constant
// speed between the last two probe sets. The particular solution follows
// the ramp with a lag of 2 d / w² seconds. The remainder decays freely.
function hullMotion(w,d){
  const k=w*w,f=Math.sqrt(k-d*d);
  let previous=0,velocity=0;
  return (position,target,dt)=>{
    if(!dt){previous=target;velocity=0;return target;}
    const rate=(target-previous)/dt;
    const lag=2*d*rate/k;
    const q=position-previous+lag,v=velocity-rate;
    const decay=Math.exp(-d*dt);
    const s=decay*Math.sin(f*dt)/f,c=decay*Math.cos(f*dt);
    previous=target;
    velocity=rate+(c-d*s)*v-k*s*q;
    return target-lag+(c+d*s)*q+s*v;
  };
}

// Keep the eye and the segment to the paddler clear of granite. Use a
// slightly inflated horizontal ellipse so the camera starts rising early.
function cameraFloor(cx,cz,x,z,aimY,water) {
  let floor=ground(cx,cz)+.45;
  for(const r of obstacles) {
    if(r.z<Math.min(cz,z)-r.length || r.z>Math.max(cz,z)+r.length || r.y+r.height<water+.25)continue;
    const ux=(cx-r.x)/(r.width+.38), uz=(cz-r.z)/r.length;
    const dx=(x-cx)/(r.width+.38), dz=(z-cz)/r.length;
    const t=clamp(-(ux*dx+uz*dz)/(dx*dx+dz*dz),0,.64);
    const d2=(ux+dx*t)**2+(uz+dz*t)**2;
    if(d2>=1)continue;
    const top=r.y+r.height*Math.sqrt(1-d2)+.27;
    floor=Math.max(floor,(top-t*aimY)/(1-t));
  }
  return floor;
}

export function createGame(ctx,input) {
  const {scene,camera,sim}=ctx;
  const group=new T.Group();
  group.visible=false;scene.add(group);
  const kayak=buildBoat(ctx.sunDir);
  const boat=kayak.boat,rider=kayak.rider;
  group.add(boat);
  // The renderer normally owns this history. Standalone contact
  // tools also need both samples before their first hydraulic tick.
  sim.flowHistory?.();
  const sample={}, probe={};
  // Follow the interpolated waterline between hydraulic ticks. Velocity
  // and the pressure gradient below use the last committed flow field.
  const rise=z=>sim.stage?.(z)??sim.rise?.(z)??0;
  const stage=z=>level(z)+rise(z);
  // The GPU surface adds wind waves and breaking crests. Headless tests
  // can still run the boat directly on the simulated hydraulic field.
  function surface(x,z,lead) {
    sim.sample(x,z,probe,true);
    return stage(z)+probe.wave+(ctx.water?.surfaceAt?.(x,z,probe,lead) ?? 0);
  }
  const damp=T.MathUtils.damp;
  // The hull's planar state. Heave, pitch and roll follow the waves below.
  // Roll is positive with the port side up and lean is the hip input.
  const body={x:0,z:0,vx:0,vz:0,yaw:0,turn:0,roll:0,rollRate:0,lean:0};
  // The current under each strip and the surface gradient the hull last rode.
  const water=waterState();
  // The blade face as last animated, with its velocity over the frame.
  const stroke={x:0,z:0,vx:0,vy:0,vz:0,nx:0,ny:0,nz:1,wet:0};
  // The face's last place in the heading frame, m.
  const track={x:0,y:0,z:0};
  // The hardest contact of the last frame.
  const contact=contactState();
  // After a hard hit the paddler flies, then floats: position of the
  // rider's seat point and its velocity, m and m/s.
  const swim={x:0,y:0,z:0,vx:0,vy:0,vz:0,afloat:false,since:0};
  const lateral=new T.Vector3(),pose=new T.Quaternion(),flowAt={};
  // Run time, the outcome {outcome:'swim'|'capsize',time} once decided, and
  // the last water entry of the swimmer.
  let clock,result,splash,ejected,capsized;
  let speed,impact;
  // The blade target in the heading frame, read by paddler.animate: x to
  // port, z forward, y above the water, m, the unit face normal and the
  // height of the shaft's pivot over the hull, m. Mode is rest, ready
  // (over the next catch), approach, drive, exit, rudder or brace.
  const plan={side:-1,x:0,y:0,z:0,nx:0,ny:0,nz:1,pivot:.7};
  let mode,low,since;
  // `current` is the stroke in the water or on its way, {kind,side,key,
  // time}: `key` names the control that keeps it going and `time` is its
  // drive, s. `next` is a stroke waiting for the blade. `progress` runs
  // from 0 at the catch to 1 at the exit.
  let current,next,progress;
  // The side, kind and key of the latest stroke, the time of the latest
  // press, s, and the stroke keys held in the last frame.
  let last,pressedAt;
  const held={left:false,right:false,cruise:false,back:false};
  let heave,heading,camHeight,bank;
  // Bring the buoyancy springs in a little less than their low-frequency lag
  // ahead. Frequencies are in rad/s, decay rates in 1/s.
  const ride={lead:.13,heave:hullMotion(11.7,8.35),pitch:hullMotion(10.6,7.6)};
  let releaseAge;
  let azimuth, elevation, viewAzimuth, viewElevation, radius, hold, zoomFactor;
  // The chase camera's smoothed view of the hull's velocity over ground.
  const drift={vx:0,vz:0};
  // Keel stations for the surface tilt: half-length 1.38 m, beam
  // ∝ sqrt(1-(x/1.38)²). keel[i]=w·x for e, a, b and keel[3]=Σ w·x².
  const e=1.2,keel=[e,.93,.46].map(x=>Math.sqrt(1-(x/1.38)**2)*x);
  keel.push(2*[e,.93,.46].reduce((sum,x,i)=>sum+keel[i]*x,0));
  const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
  const api={group,boat,
    get speed(){return speed||0},throttle:0,
    // The largest contact impulse in the last frame, N s.
    get impact(){return impact||0},
    // The water's force on the blade face in the last step, N.
    get bladeForce(){return stroke.force||0},
    // Where that contact touched the hull and the rock's outward normal.
    get impactAt(){return impact?{x:contact.x,z:contact.z,nx:contact.nx,nz:contact.nz}:null},
    get ejected(){return !!ejected},
    // The swimmer's last water entry {x,z,strength,time}: strength is the
    // vertical entry speed, m/s, and time is game.elapsed then.
    get splash(){return splash||null},
    // Seconds since the start, frozen when the run ends.
    get clock(){return clock||0},
    get result(){return result||null},
    length:2.76,beam:.684,blade:kayak.blade,active:false,launch:false,
    floatPair:null,bowImpact:0,planingLift:0,
    // A handover can inherit almost a quarter turn of camera offset.
    // Ease this first return only. New pointer input still owns the hold.
    releaseOrbit(){
      if(hold){hold=.36;releaseAge=0;}
    },
    fitChase(){
      camera.fov=camera.aspect<1?76:64;
      camera.updateProjectionMatrix();
    },
    finished:false,elapsed:0,start,orbit,zoom,update};
  // Put the boat back at the head of the run, drifting with the current
  // and facing down the channel.
  function start(){
    Object.assign(api,{active:true,finished:false,elapsed:0});
    boat.add(rider);
    rider.visible=true; kayak.animateLegs(0,false);api.fitChase();
    rider.position.set(0,0,0);rider.quaternion.identity();rider.scale.set(1,1,1);
    ejected=false;splash=result=null;clock=0;
    sim.advance?.(origin);
    const x=center(origin)+(-1);
    sim.sample(x,origin,sample);
    Object.assign(body,{x,z:origin,vx:sample.vx,vz:sample.vz,turn:0,
      yaw:Math.atan((center(origin+3)-center(origin-3))/6)});
    water.gx=water.gz=0;
    impact=0;
    Object.assign(body,{roll:0,rollRate:0,lean:0,slipX:null,slipZ:null});capsized=false;
    Object.assign(plan,{side:-1,x:-rest.x,y:rest.y,z:rest.z,nx:0,ny:0,nz:1,pivot:.7});
    mode='rest';current=next=null;since=0;
    last={side:1,kind:'forward',key:null};pressedAt=-Infinity;
    for(const k in held)held[k]=false;
    heave=bank=azimuth=elevation=viewAzimuth=viewElevation=hold=0;
    releaseAge=null;
    radius=zoomFactor=1;
    heading=body.yaw;
    boat.rotation.set(0,body.yaw,0,'YXZ');
    update(0);
  }
  function orbit(dx,dy) {
    if(!api.active)return;
    azimuth=wrap(azimuth-.007*dx);
    elevation=clamp(elevation+.004*dy,-.2,1.02);
    hold=2;
  }
  function zoom(delta) {
    if(!api.active)return;
    zoomFactor=clamp(zoomFactor*Math.exp(delta*.0011),.67,2.3);
    hold=2;
  }

  // Current, gravity on the water slope, hull drag, the wet blade and
  // contacts with granite move the boat.
  function paddle(dt) {
    sampleFlow(body,sim,api.elapsed,water);
    // Keep each step under 1/120 s so the quadratic drag stays stable.
    const steps=Math.ceil(dt*120);
    const vx=body.vx,vz=body.vz;
    contact.impact=contact.jolt=0;
    // The empty hull drifts upright in the physics; only its picture rolls.
    if(ejected)body.roll=body.rollRate=body.lean=0;
    for(let i=0;i<steps;i++){
      stepHull(body,dt/steps,water,stroke);
      collide(body,stage,contact);
    }
    impact=contact.impact;
    if(!ejected&&contact.jolt>ejectJolt)eject(vx,vz,legPush);
    if(!ejected&&Math.abs(body.roll)>capsize){capsized=true;eject(vx,vz,0);}
    boat.rotation.y=body.yaw;
    speed=body.vx*Math.sin(body.yaw)+body.vz*Math.cos(body.yaw);
  }

  // A ballistic swimmer can land inside a bank or a boulder. Pick a short
  // clear drift near the predicted splash once, so the eye never jumps
  // sideways between alternative routes as the swimmer moves.
  const entry=new T.Vector3(),eyePoint=new T.Vector3();
  function planDive(x,z){
    const rocks=river.rocksNear(z-6,z+7);
    const line=river.line(z),steps=Math.max(1,Math.ceil(Math.abs(line-x)/.3));
    let best=-Infinity;
    for(let i=0;i<=steps;i++){
      const px=x+(line-x)*i/steps;
      let clearance=Infinity;
      for(const q of [z,z+.45,z+.9]){
        clearance=Math.min(clearance,level(q)-ground(px,q),chuteMargin(px,q));
        for(const r of rocks){
          const gap=Math.hypot(px-r.x,q-r.z)-Math.max(r.rx,r.rz);
          clearance=Math.min(clearance,gap+.4);
        }
      }
      if(clearance>best){best=clearance;entry.set(px,0,z);}
      if(best>=.95)break;
    }
  }

  // The paddler keeps the hull's velocity from before the hit and leaves
  // the cockpit with a push of the legs, tumbling forward. Out of a
  // capsize he falls out without the push.
  function eject(vx,vz,push){
    ejected=true;api.finished=true;
    stroke.wet=kayak.blade.wet=0;
    group.attach(rider);
    kayak.animateLegs(0,true);
    const flight=push?.56:.25;
    planDive(rider.position.x+vx*flight,rider.position.z+vz*flight);
    lateral.set(Math.cos(body.yaw),0,-Math.sin(body.yaw));
    Object.assign(swim,{x:rider.position.x,y:rider.position.y,z:rider.position.z,
      vx,vy:push,vz,afloat:false,since:0});
  }
  // Ballistic flight, then a swimmer in a buoyancy aid: chest at the
  // surface, on his back with the feet downstream, carried by the current.
  function swimmer(dt){
    swim.since+=dt;
    kayak.animateLegs(swim.since,true,swim.afloat);
    if(!swim.afloat){
      swim.vy-=9.81*dt;
      swim.x+=swim.vx*dt;swim.y+=swim.vy*dt;swim.z+=swim.vz*dt;
      rider.rotateOnWorldAxis(lateral,tumble*dt);
      // The seat point sits about 0.3 m below the chest.
      if(swim.y<surface(swim.x,swim.z,0)-.3){
        swim.afloat=true;
        splash={x:swim.x,z:swim.z,strength:-swim.vy,time:api.elapsed};
      }
    }else{
      sim.sample(swim.x,swim.z,flowAt,true);
      const dx=flowAt.vx-swim.vx,dz=flowAt.vz-swim.vz,k=swimDrag*Math.hypot(dx,dz)*dt;
      const f=k/(1+k);
      swim.vx+=dx*f;swim.vz+=dz*f;
      swim.x+=swim.vx*dt;swim.z+=swim.vz*dt;
      // Lying back 60 degrees puts the chest 0.25 m and the helmet 0.45 m
      // above the hips, so hips 0.2 m down keep both just above water.
      swim.y=damp(swim.y,surface(swim.x,swim.z,0)-.2,6,dt);
      pose.setFromEuler(new T.Euler(-1.05,Math.atan2(flowAt.vx,flowAt.vz),0,'YXZ'));
      rider.quaternion.slerp(pose,1-Math.exp(-2*dt));
    }
    rider.position.set(swim.x,swim.y,swim.z);
    if(!result&&swim.since>watchSwim)result={outcome:capsized?'capsize':'swim',time:clock};
  }

  // Move the blade toward a target at up to `swing`, over the water while
  // it is far. A blade on the wrong side lifts clear first, then the far
  // blade, already high on the other side, takes over. True on arrival.
  function aim(dt,side,x,y,z,nx,ny,nz){
    if(side!==plan.side){
      if(plan.y>.05){
        const {other}=kayak.blade,sy=Math.sin(body.yaw),cy=Math.cos(body.yaw);
        const dx=other.x-body.x,dz=other.z-body.z;
        Object.assign(plan,{side,x:dx*cy-dz*sy,z:dx*sy+dz*cy,y:other.y-surface(other.x,other.z,0)});
      }else{
        side=plan.side;x=plan.x;y=.2;z=plan.z;
      }
    }
    y+=.3*smooth(.15,.6,Math.hypot(x-plan.x,z-plan.z));
    const dx=x-plan.x,dy=y-plan.y,dz=z-plan.z,d=Math.hypot(dx,dy,dz);
    const f=d>swing*dt?swing*dt/d:1;
    plan.x+=f*dx;plan.y+=f*dy;plan.z+=f*dz;
    turnFace(nx,ny,nz,1-Math.exp(-twist*dt));
    return d<.03;
  }
  // Turn the face toward a normal by a fraction f. Either side of the
  // face will do.
  function turnFace(nx,ny,nz,f){
    const flip=nx*plan.nx+ny*plan.ny+nz*plan.nz<0?-1:1;
    plan.nx+=(flip*nx-plan.nx)*f;plan.ny+=(flip*ny-plan.ny)*f;plan.nz+=(flip*nz-plan.nz)*f;
    const n=Math.hypot(plan.nx,plan.ny,plan.nz);
    plan.nx/=n;plan.ny/=n;plan.nz/=n;
  }
  // The blade on a stroke path at progress u in [0,1]: it eases in and
  // out of the drive, plunges after the catch and lifts before the exit,
  // with the face square to its path. Returns the catch point at u = 0.
  const ease=u=>u-.7*Math.sin(2*Math.PI*u)/(2*Math.PI);
  function path(u,side,kind){
    const k=strokes[kind],e=ease(u);
    const z=k.from+(k.to-k.from)*e,rise=k.out[1]-k.out[0];
    const x=side*(k.out[0]+rise*Math.sin(Math.PI*e)),dx=side*rise*Math.PI*Math.cos(Math.PI*e),dz=k.to-k.from;
    const depth=smooth(0,.15,u)*(1-smooth(.82,1,u)),n=Math.hypot(dx,dz);
    return {x,y:clear-(clear+pull)*depth,z,nx:dx/n,nz:dz/n};
  }
  // The progress at which a stroke's path passes the reach z, or null
  // when the blade is past the middle of the stroke and too late to catch.
  function reach(z,kind){
    const k=strokes[kind],t=(z-k.from)/(k.to-k.from);
    if(t>.5)return null;
    let lo=0,hi=.5;
    for(let i=0;i<20;i++){const u=(lo+hi)/2;if(ease(u)<t)lo=u;else hi=u;}
    return lo;
  }
  // The stroke the held keys ask for. W cruises on alternate sides and S
  // backs on alternate sides, or sweeps in reverse with A or D. A or D
  // alone sweeps on its side, but answering the other key within
  // `rhythm` it paddles forward.
  const keyHeld={left:c=>c.stroke.left&&!c.stroke.right&&!c.back,right:c=>c.stroke.right&&!c.stroke.left&&!c.back,
    cruise:c=>!c.back&&(c.cruise&&c.stroke.left===c.stroke.right||c.stroke.left&&c.stroke.right),
    back:c=>c.back&&c.stroke.left===c.stroke.right,
    reverseLeft:c=>c.back&&c.stroke.left&&!c.stroke.right,reverseRight:c=>c.back&&c.stroke.right&&!c.stroke.left};
  function request(c,now){
    const other=-last.side;
    if(keyHeld.reverseLeft(c))return {kind:'reverse',side:1,key:'reverseLeft'};
    if(keyHeld.reverseRight(c))return {kind:'reverse',side:-1,key:'reverseRight'};
    if(keyHeld.back(c))return {kind:'back',side:other,key:'back'};
    for(const [key,side] of [['left',1],['right',-1]]){
      if(!keyHeld[key](c))continue;
      const answer=last.key===(side>0?'right':'left')&&now-pressedAt<rhythm;
      return {kind:answer?'forward':'sweep',side,key};
    }
    if(keyHeld.cruise(c))return {kind:'forward',side:other,key:'cruise'};
    return null;
  }
  // Start the drive of `next` from wherever the blade is: from its catch,
  // or partway along when the blade already hangs over the path.
  function begin(u){
    current=next;next=null;progress=u;mode='drive';
    last={side:current.side,kind:current.kind,key:current.key};
  }
  // Read the controls and set the blade target for this frame. A press
  // catches a stroke, a held key drives it and repeats it, and a release
  // lifts the blade out at once. A rudder or a brace takes the blade.
  function steer(dt){
    const c=input.controls(),now=api.elapsed;
    // The hips take about a quarter second to edge the hull fully. A
    // brace snaps them back under the body.
    body.lean+=clamp((c.brace?0:c.lean)-body.lean,-dt/.25,dt/.25);
    // The hands drop to the deck for a low brace, so the shaft lies
    // almost flat and the face can too.
    plan.pivot=damp(plan.pivot,c.brace?.3:.7,12,dt);
    const keys={left:c.stroke.left,right:c.stroke.right,cruise:c.cruise,back:c.back};
    let pressed=false;
    for(const k in keys){pressed||=keys[k]&&!held[k];held[k]=keys[k];}
    if(c.brace){
      // Brace on the side the hull leans to, or the one the hips edge to.
      if(mode!=='brace')low=Math.abs(body.roll)>.03?-Math.sign(body.roll):-Math.sign(c.lean)||plan.side;
      mode='brace';current=next=null;
      aim(dt,low,low*brace.x,brace.y,brace.z,0,1,0);
      return;
    }
    if(c.rudder.left!==c.rudder.right){
      mode='rudder';current=next=null;
      const side=c.rudder.left?1:-1,a=rudder.angle+rudder.range*clamp(c.angle,-1,1);
      aim(dt,side,side*rudder.x,rudder.y,rudder.z,side*Math.cos(a),0,Math.sin(a));
      return;
    }
    if(mode==='rudder'||mode==='brace'){mode='rest';since=now;}
    const want=request(c,now);
    // Releasing a modifier can leave a different stroke held (e.g. A+W
    // back to W). Resume that stroke even without a new keydown.
    if(!pressed&&want&&(!current||mode!=='drive'||!keyHeld[current.key](c))&&
       (!next||!keyHeld[next.key](c)))next={...want,time:strokes[want.kind].time};
    if(pressed&&want){
      // A press sets the cadence from the gap since the one before.
      const time=strokes[want.kind].time;
      next={...want,time:time*clamp(.9*(now-pressedAt)/strokes.forward.time,quickest,1)};
      pressedAt=now;
      if(mode==='drive')mode='exit';
    }
    // A stroke whose key is let go, or that a press replaced, leaves the water.
    if(mode==='drive'&&!keyHeld[current.key](c))mode='exit';
    if(next&&!keyHeld[next.key](c))next=null;
    if(mode==='drive'){
      // A catch from partway along plunges first, as fast as the blade
      // swings, and pulls once it is in.
      if(plan.y<=path(progress,current.side,current.kind).y+.05)progress+=dt/current.time;
      if(progress<1){
        const p=path(progress,current.side,current.kind);
        plan.x=p.x;plan.z=p.z;plan.y+=clamp(p.y-plan.y,-swing*dt,swing*dt);
        turnFace(p.nx,0,p.nz,1);
        return;
      }
      // A held key strokes again at the held cadence.
      mode='ready';since=now;
      if(want)next={...want,time:strokes[want.kind].time};
    }
    if(mode==='exit'){
      // Lift up and a little out, turning the face across the hull. The
      // hands keep the blade still in the water the hull moves through,
      // so it slices out instead of braking.
      const {vx,vz}=water.flow[1],through=(body.vx-vx)*Math.sin(body.yaw)+(body.vz-vz)*Math.cos(body.yaw);
      plan.y=Math.min(clear,plan.y+lift*dt);
      plan.x+=plan.side*.5*dt;
      plan.z-=Math.max(0,through)*dt;
      turnFace(1,0,0,1-Math.exp(-feather*dt));
      if(plan.y<clear)return;
      mode='ready';since=now;
    }
    if(next){
      // Catch at once where the blade already hangs over the path.
      const u=plan.side===next.side&&mode!=='approach'?reach(plan.z,next.kind):null;
      if(u!==null&&Math.abs(plan.x-path(u,next.side,next.kind).x)<.25){begin(u);return;}
      mode='approach';
      const p=path(0,next.side,next.kind);
      if(aim(dt,next.side,p.x,p.y,p.z,p.nx,0,p.nz)&&plan.side===next.side)begin(0);
      return;
    }
    if(mode==='approach'){mode='ready';since=now;}
    // Wait over the catch a stroke on this side would repeat or the other
    // side would answer, then rest across the deck.
    if(mode==='ready'&&now-since>linger)mode='rest';
    if(mode==='ready'){
      const same=last.kind==='sweep'||last.kind==='reverse',side=same?last.side:-last.side;
      const p=path(0,side,last.kind);
      aim(dt,side,p.x,p.y,p.z,p.nx,0,p.nz);
    }else aim(dt,plan.side,plan.side*rest.x,rest.y,rest.z,0,0,1);
  }

  // A third-person view from behind and above, looking down the course.
  // The course blends the bow with the velocity over ground, so a spin in
  // an eddy does not whip the view round. The pointer can orbit and zoom.
  function chase(dt) {
    // After a spill the camera watches the swimmer instead.
    const subject=ejected?swim:body;
    const {x,z}=subject;
    // Follow the velocity over ground through a 0.35 s low-pass. A contact
    // stops the hull within one step; feeding that step straight into the
    // course and the boom jerked the eye half a metre in a single frame.
    const follow=dt?1-Math.exp(-dt/.35):1;
    drift.vx+=(subject.vx-drift.vx)*follow;
    drift.vz+=(subject.vz-drift.vz)*follow;
    const {vx,vz}=drift;
    hold=Math.max(0,hold-dt);
    if(!hold) {
      let rate=2.9;
      if(releaseAge!==null){
        const angle=Math.hypot(azimuth,elevation);
        if(angle<.03)releaseAge=null;
        else{
          // Bring in the return over 0.7 s, capped at 32 degrees/s.
          releaseAge+=dt;
          rate=Math.min(rate,.56*smooth(0,.7,releaseAge)/angle);
        }
      }
      azimuth=damp(azimuth,0,rate,dt);
      elevation=damp(elevation,0,rate,dt);
    }else if(releaseAge!==null)releaseAge=0;
    radius=damp(radius,zoomFactor,10,dt);
    // Lag the handle by a few frames to absorb coarse pointer events.
    viewAzimuth+=wrap(azimuth-viewAzimuth)*(1-Math.exp(-16*dt));
    viewElevation=damp(viewElevation,elevation,16,dt);
    const yaw=ejected?heading:body.yaw;
    const course=Math.atan2(Math.sin(yaw)+.45*vx,Math.cos(yaw)+.45*vz);
    heading+=wrap(course-heading)*(1-Math.exp(-3.2*dt));
    const bearing=heading+viewAzimuth;
    const tilt=.3+viewElevation;
    const flow=Math.hypot(vx,vz);
    const boom=radius*(4.5+.12*flow+(camera.aspect<.7?.6:0));
    const fx=Math.sin(bearing),fz=Math.cos(bearing);
    const cx=x-fx*Math.cos(tilt)*boom,cz=z-fz*Math.cos(tilt)*boom;
    // Ride a little above the boat's own water so a drop below it stays
    // in view, never below the water at the eye.
    const datum=stage(z),base=datum+.42+Math.sin(tilt)*boom;
    const aimY=(ejected?swim.y:boat.position.y)+.56;
    // Only the water and the ground at the eye bound it hard. Clearing a
    // rock from the line of sight eases in, because snapping to that
    // floor popped the eye up to 0.75 m in one frame.
    const floor=Math.max(stage(cz)+.5,ground(cx,cz)+.45);
    const sight=cameraFloor(cx,cz,x,z,aimY,stage(cz));
    // Look a fraction of a second along the course. Start climbing before
    // high rocks cross the line of sight, then settle back more slowly.
    const look=.25*flow,ax=cx+fx*look,az=cz+fz*look;
    const next=cameraFloor(ax,az,x+fx*look,z+fz*look,aimY,stage(az));
    // Once the rider is airborne, stop climbing to see over the impact
    // rock. The dive already steers away from it. Keep the local floor.
    const target=ejected?camHeight:Math.max(base,next,sight);
    camHeight=dt?Math.max(floor,damp(camHeight,target,target>base?8.2:5.4,dt)):Math.max(floor,target);
    camera.position.set(cx,camHeight,cz);
    camera.lookAt(x+1.6*fx,datum+.5+.2*heave,z+1.6*fz);
    bank=damp(bank,ejected?0:-body.turn*.015,4,dt);
    camera.rotateZ(bank);
    if(ejected){
      const t=swim.since,into=smooth(.28,1.04,t),depth=smooth(1,1.98,t);
      rider.visible=into<.84;
      const ex=entry.x,ez=entry.z+.9*smooth(.55,watchSwim,t);
      const top=surface(ex,ez,dt);
      const eye=Math.max(ground(ex,ez)+.22,Math.min(top,level(ez))-.68);
      const height=(top+.35)*(1-depth)+eye*depth;
      camera.position.lerp(eyePoint.set(ex,height,ez),into);
      const p=camera.position;
      p.y=Math.max(p.y,ground(p.x,p.z)+.2);
      if(into<1){
        for(const r of obstacles){
          const dx=p.x-r.x,dz=p.z-r.z;
          const d=Math.hypot((dx*r.c-dz*r.s)/r.width,(dz*r.c+dx*r.s)/r.length);
          if(d<1)p.y=Math.max(p.y,r.y+r.ry*Math.sqrt(1-d*d)+.18);
        }
      }
      // Blend the look target as well as the eye. Look up through the
      // surface once submerged, with a small roll as the current takes over.
      camera.lookAt(x+(ex-x)*into+fx*(1.6+.4*into),
        (datum+.5+.2*heave)*(1-into)+(height-.22+.98*depth)*into,
        z+(ez-z)*into+fz*(1.6+.4*into));
      camera.rotateZ(bank*(1-into)+into*(.2+.12*Math.sin(t*2.3)));
      const fov=(camera.aspect<1?76:64)-depth*16;
      if(camera.fov!==fov){camera.fov=fov;camera.updateProjectionMatrix();}
    }
  }
  function update(dt) {
    if(!api.active)return;
    sim.advance?.(body.z);
    followRocks(body.z);
    step(dt);
  }
  function step(dt){
    if(!dt&&api.elapsed>0)return;
    const oldX=body.x, oldZ=body.z;
    if(dt)paddle(dt);
    if(!ejected)steer(dt);
    const {x,z,turn}=body;
    // Use the velocity over ground to anticipate the next part of the wave,
    // compensating for a short buoyancy lag. Surface time starts at the
    // previous frame. Paddle contacts use the present, without prediction.
    sim.sample(x,z,sample);
    // Extrapolate both heading and position through the remaining delay,
    // including sideways slip.
    const ahead=dt?ride.lead:0, lead=dt+ahead;
    const yaw=body.yaw+turn*ahead;
    const s=Math.sin(yaw), c=Math.cos(yaw);
    const px=x+body.vx*ahead, pz=z+body.vz*ahead;
    const a=.93, b=.46, r=.34;
    const bow=surface(px+a*s,pz+a*c,lead), stern=surface(px-a*s,pz-a*c,lead);
    const port=surface(px+r*c,pz-r*s,lead), starboard=surface(px-r*c,pz+r*s,lead);
    const fore=surface(px+b*s,pz+b*c,lead), aft=surface(px-b*s,pz-b*c,lead);
    const mid=surface(px,pz,lead);
    const datum=stage(z);
    const mean=.24*mid+.095*(bow+stern)+.16*(fore+aft)+.125*(port+starboard);
    // Gravity acts on the whole waterplane, so the slope it feels is the
    // least-squares tilt of the surface under the full 2.76 m hull, each
    // station weighted by its beam. A short pressure pillow against a rock
    // then pushes in proportion to the hull length it covers.
    const tip=surface(px+e*s,pz+e*c,lead), tail=surface(px-e*s,pz-e*c,lead);
    const along=(keel[0]*(tip-tail)+keel[1]*(bow-stern)+keel[2]*(fore-aft))/keel[3];
    // Across the beam, average the tilt at three keel stations.
    const beam=(u,w)=>surface(px+u*s+w*c,pz+u*c-w*s,lead);
    const across=(port-starboard+beam(b,r)-beam(b,-r)+beam(-b,r)-beam(-b,-r))/(6*r);
    water.gx=along*s+across*c;
    water.gz=along*c-across*s;
    const pitch=clamp(-Math.atan(along),-.136,.185);
    // A crest bears more of the hull weight while the trough unloads.
    // Measure height above the mean waterplane after removing its tilt.
    const high=Math.max(stern-a*pitch,bow+a*pitch,aft-b*pitch,fore+b*pitch,mid);
    // Apply the stage once, at the hull. Damp only the departure of the
    // bow, keel and stern samples from their shared reference surface.
    const lift=mean-stage(pz)+.39*clamp(high-mean-.011,0,.156);
    heave=ride.heave(heave,lift,dt);
    // The bow buries where the crest stands above its waterline, which
    // sits 1.6 cm above the hull origin. ½ρC_d·B with B ≈ 0.45 m of bow
    // beam and C_d ≈ 1 gives 225 N/(m/s)² per metre buried.
    const bowLine=boat.position.y+.016-a*Math.sin(boat.rotation.x);
    water.plow=225*clamp(bow-bowLine,0,.25);
    boat.rotation.x=ride.pitch(boat.rotation.x,pitch,dt);
    // An empty hull with its spray deck torn off rolls over.
    boat.rotation.z=ejected?damp(boat.rotation.z,Math.PI*(Math.sign(boat.rotation.z)||1),1.6,dt):body.roll;
    boat.position.set(x,datum+heave-.016,z);
    if(ejected)swimmer(dt);
    else{
      kayak.animate(plan,surface,dt);
      // The face's velocity relative to the hull, from its track in the
      // heading frame, turned back to world axes. stepHull adds the hull's.
      const {face,normal,wet,y}=kayak.blade,sy=Math.sin(body.yaw),cy=Math.cos(body.yaw);
      const dx=face.x-x,dz=face.z-z,hx=dx*cy-dz*sy,hz=dx*sy+dz*cy,hy=face.y-y;
      const ux=dt?(hx-track.x)/dt:0,uy=dt?(hy-track.y)/dt:0,uz=dt?(hz-track.z)/dt:0;
      Object.assign(track,{x:hx,y:hy,z:hz});
      Object.assign(stroke,{x:face.x,z:face.z,vx:ux*cy+uz*sy,vy:uy,vz:uz*cy-ux*sy,
        nx:normal.x,ny:normal.y,nz:normal.z,wet});
    }
    // The fine wake already carries the near-field pressure. Feed only
    // the longer waves to the hydraulic grid, at its own 32 Hz cadence.
    // The 5 Hz drive remains for devices without the fine wake.
    const power=clamp(.54+.098*speed+.21*sample.turbulence,.5,1.18)*Math.min(1,Math.abs(speed)*.51);
    const fine=ctx.water?.wakeRegion?.value?.z>0;
    const hz=fine?32:5;
    const first=Math.floor(api.elapsed*hz+1e-9)+1,last=Math.floor((api.elapsed+dt)*hz+1e-9);
    if(dt && first<=last) {
      // Across a wide pool the hydraulic cells span several metres.
      // Broaden the pulse to keep the crest sampled between cell centres.
      const footprint=Math.max(.8,.021*width(z));
      const trail=1.17;
      const strength=.092*power*(fine?.14*5/hz:1);
      for(let tick=first;tick<=last;tick++){
        // A slow frame can cross several ticks. Place each source at
        // the stern's position and heading when the wave left the hull.
        const lag=fine?Math.max(0,api.elapsed+dt-tick/hz):0;
        const f=lag/dt,yaw=body.yaw-turn*lag;
        const sx=Math.sin(yaw),sz=Math.cos(yaw);
        const edge=-.29*clamp(plan.x/.6,-1,1);
        sim.disturb(x+(oldX-x)*f-trail*sx+edge*sz,z+(oldZ-z)*f-trail*sz-edge*sx,strength,footprint);
      }
    }
    chase(dt);
    api.elapsed+=dt;
    if(!result)clock+=dt;
  }
  return api;
}
