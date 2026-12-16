import * as T from '../node_modules/three/build/three.module.js';
import { center, level, width, clamp, smooth, rocks, ground } from './world.js';

import { buildBoat } from './paddler.js';
import { stepHull, sampleFlow, collide, waterState, contactState } from './paddling.js';
// The run starts below the plunge pool, where the current has settled,
// and ends where the river opens into the lake.
const origin=-6, lakeStart=166;
// A contact that cuts the hull's speed along its keel by more than this,
// in m/s, throws the paddler out over the bow. Thigh braces hold through
// glancing rubs, broadside pins and nudges; a head-on strike at about
// 3 m/s relative to the rock (with the 15% rebound) does not hold.
export const ejectJolt=3.5;
// The paddler leaves the cockpit with the hull's speed before the hit,
// pushing up with the legs (m/s) and pitching forward (rad/s).
const legPush=2.4, tumble=6;
// A swimmer in a buoyancy aid: ½ρC_d·A over mass with added mass,
// 1/m, so the current takes him over in about a second.
const swimDrag=1.1;
// Keep watching the swimmer this long before the run ends, s.
const watchSwim=2.5;
// The camera keeps clear of every boulder that stands above the water.
const obstacles=rocks.filter(r=>r.y+r.ry>level(r.z)-.12).map(r=>{
  const s=Math.sin(r.rot),c=Math.cos(r.rot);
  return {
    x:r.x,y:r.y,z:r.z,height:r.ry,
    width:Math.hypot(r.rx*c,r.rz*s)*1.05+.45,
    length:Math.hypot(r.rz*c,r.rx*s)*1.05+1.04
  };
});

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
  const body={x:0,z:0,vx:0,vz:0,yaw:0,turn:0};
  // The current under each strip and the surface gradient the hull last rode.
  const water=waterState();
  // The blade face as last animated, with its velocity over the frame.
  const stroke={x:0,z:0,vx:0,vz:0,nx:0,nz:1,wet:0};
  // The hardest contact of the last frame.
  const contact=contactState();
  // After a hard hit the paddler flies, then floats: position of the
  // rider's seat point and its velocity, m and m/s.
  const swim={x:0,y:0,z:0,vx:0,vy:0,vz:0,afloat:false,since:0};
  const lateral=new T.Vector3(),pose=new T.Quaternion(),flowAt={};
  // Run time, the outcome {outcome:'lake'|'swim',time} once decided, and
  // the last water entry of the swimmer.
  let clock,result,splash,ejected;
  let speed,phase,pace,feather,impact;
  let heave,heading,camHeight,bank;
  // Bring the buoyancy springs in a little less than their low-frequency lag
  // ahead. Frequencies are in rad/s, decay rates in 1/s.
  const ride={lead:.13,heave:hullMotion(11.7,8.35),pitch:hullMotion(10.6,7.6),roll:hullMotion(10.25,7.3)};
  let releaseAge;
  let azimuth, elevation, viewAzimuth, viewElevation, radius, hold, zoomFactor;
  // The chase camera's smoothed view of the hull's velocity over ground.
  const drift={vx:0,vz:0};
  // Keel stations for the surface tilt: half-length 1.38 m, beam
  // ∝ sqrt(1-(x/1.38)²). keel[i]=w·x for e, a, b and keel[3]=Σ w·x².
  const e=1.2,keel=[e,.93,.46].map(x=>Math.sqrt(1-(x/1.38)**2)*x);
  keel.push(2*[e,.93,.46].reduce((sum,x,i)=>sum+keel[i]*x,0));
  const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
  const api={group,boat,get phase(){return phase||0},
    get speed(){return speed||0},throttle:0,
    // The largest contact impulse in the last frame, N s.
    get impact(){return impact||0},
    // Where that contact touched the hull and the rock's outward normal.
    get impactAt(){return impact?{x:contact.x,z:contact.z,nx:contact.nx,nz:contact.nz}:null},
    get ejected(){return !!ejected},
    // The swimmer's last water entry {x,z,strength,time}: strength is the
    // vertical entry speed, m/s, and time is game.elapsed then.
    get splash(){return splash||null},
    // Seconds since the start, frozen when the run ends.
    get clock(){return clock||0},
    get result(){return result||null},
    length:2.76,beam:.684,blade:kayak.blade,active:false,lake:false,launch:false,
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
    Object.assign(api,{active:true,lake:false,finished:false,elapsed:0});
    boat.add(rider);
    rider.position.set(0,0,0);rider.quaternion.identity();rider.scale.set(1,1,1);
    ejected=false;splash=result=null;clock=0;
    const x=center(origin)+(-1);
    sim.sample(x,origin,sample);
    Object.assign(body,{x,z:origin,vx:sample.vx,vz:sample.vz,turn:0,
      yaw:Math.atan((center(origin+3)-center(origin-3))/6)});
    water.gx=water.gz=0;
    phase=pace=impact=0;feather=1;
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
    for(let i=0;i<steps;i++){
      stepHull(body,dt/steps,water,stroke);
      collide(body,stage,contact);
    }
    impact=contact.impact;
    if(!ejected&&contact.jolt>ejectJolt)eject(vx,vz);
    boat.rotation.y=body.yaw;
    speed=body.vx*Math.sin(body.yaw)+body.vz*Math.cos(body.yaw);
  }

  // The paddler keeps the hull's velocity from before the hit and leaves
  // the cockpit with a push of the legs, tumbling forward.
  function eject(vx,vz){
    ejected=true;api.finished=true;
    stroke.wet=kayak.blade.wet=0;
    group.attach(rider);
    lateral.set(Math.cos(body.yaw),0,-Math.sin(body.yaw));
    Object.assign(swim,{x:rider.position.x,y:rider.position.y,z:rider.position.z,
      vx,vy:legPush,vz,afloat:false,since:0});
  }
  // Ballistic flight, then a swimmer in a buoyancy aid: chest at the
  // surface, on his back with the feet downstream, carried by the current.
  function swimmer(dt){
    swim.since+=dt;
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
    if(!result&&swim.since>watchSwim)result={outcome:'swim',time:clock};
  }

  // One cycle is a right stroke (phase 0 to π) then a left stroke. A side
  // without input swings its blade through the air at a faster rate.
  // Negative input plays the stroke backwards, which back-paddles.
  const strokeRate=5.2;
  function cadence(dt){
    const {left,right}=input.strokes();
    const direction=Math.sign(left+right);
    const half=((phase%(2*Math.PI))+2*Math.PI)%(2*Math.PI);
    const pulling=half<Math.PI?right:left;
    feather=damp(feather,pulling&&direction?0:1,25,dt);
    pace=direction*strokeRate*(pulling?1:1.8);
    phase+=dt*pace;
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
    const target=Math.max(base,next,sight);
    camHeight=dt?Math.max(floor,damp(camHeight,target,target>base?8.2:5.4,dt)):Math.max(floor,target);
    camera.position.set(cx,camHeight,cz);
    camera.lookAt(x+1.6*fx,datum+.5+.2*heave,z+1.6*fz);
    bank=damp(bank,ejected?0:-body.turn*.015,4,dt);
    camera.rotateZ(bank);
  }
  function update(dt) {
    if(!api.active)return;
    step(dt);
  }
  function step(dt){
    if(!dt&&api.elapsed>0)return;
    const oldX=body.x, oldZ=body.z;
    if(dt)paddle(dt);
    if(!ejected)cadence(dt);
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
    const waveRoll=.61*Math.atan(across);
    const roll=clamp(waveRoll-.14*clamp(turn,-1,1)+.017*Math.sin(phase),-.23,.23);
    // The bow buries where the crest stands above its waterline, which
    // sits 1.6 cm above the hull origin. ½ρC_d·B with B ≈ 0.45 m of bow
    // beam and C_d ≈ 1 gives 225 N/(m/s)² per metre buried.
    const bowLine=boat.position.y+.016-a*Math.sin(boat.rotation.x);
    water.plow=225*clamp(bow-bowLine,0,.25);
    boat.rotation.x=ride.pitch(boat.rotation.x,pitch,dt);
    // An empty hull with its spray deck torn off rolls over.
    boat.rotation.z=ejected?damp(boat.rotation.z,Math.PI,1.6,dt):ride.roll(boat.rotation.z,roll,dt);
    boat.position.set(x,datum+heave-.016,z);
    if(ejected)swimmer(dt);
    else{
      kayak.animate(phase,feather,surface,dt);
      const {face,normal,wet}=kayak.blade;
      stroke.vx=dt?(face.x-stroke.x)/dt:0;
      stroke.vz=dt?(face.z-stroke.z)/dt:0;
      Object.assign(stroke,{x:face.x,z:face.z,nx:normal.x,nz:normal.z,wet});
    }
    // The fine wake already carries the near-field pressure. Feed only
    // the longer waves to the hydraulic grid, at its own 32 Hz cadence.
    // The 5 Hz drive remains for devices without the fine wake.
    const power=clamp(.54+.098*speed+.21*sample.turbulence,.5,1.18)*Math.min(1,Math.abs(speed)*.51);
    const fine=ctx.water?.wakeRegion?.value?.z>0;
    const hz=fine?32:5;
    const first=Math.floor(api.elapsed*hz+1e-9)+1,last=Math.floor((api.elapsed+dt)*hz+1e-9);
    if(dt && first<=last) {
      // Across the wide lake the hydraulic cells span several metres.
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
        const edge=.29*Math.sin(phase-pace*lag);
        sim.disturb(x+(oldX-x)*f-trail*sx+edge*sz,z+(oldZ-z)*f-trail*sz-edge*sx,strength,footprint);
      }
    }
    // The lake's renderers take over once the hull clears the delta, and
    // a paddler still in the boat has finished the run.
    if(z>lakeStart){
      api.lake=true;
      if(!result&&!ejected)result={outcome:'lake',time:clock};
    }
    chase(dt);
    api.elapsed+=dt;
    if(!result)clock+=dt;
  }
  return api;
}
