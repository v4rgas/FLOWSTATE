import {deckCamera} from './deck.js';
import * as T from '../node_modules/three/build/three.module.js';
import {glideThroughPort,portRadius} from './waterline.js';
import {bedSampler} from './aquatic.js';
import { center, level, width, clamp, smooth, rocks, rapids, ground } from './world.js';

import { buildBoat } from './paddler.js';
const obstacles=rocks.filter(r=>r.z>-10 && r.z<173 && r.y+r.ry>level(r.z)-.12);
// Approximate the submerged footprint by horizontal sections of an
// inflated ellipsoid. The fore and aft reach account for the bow and stern.
function obstacleBounds(r) {
  const s=Math.sin(r.rot),c=Math.cos(r.rot);
  const span=Math.hypot(r.rx*c,r.rz*s)*1.05+.45;
  const offset=r.x-center(r.z);
  return {
    x:r.x,y:r.y,z:r.z,height:r.ry,
    // Don't try to pass outside a rock if that route closes at the bank.
    inward:Math.abs(offset)+span>.74*width(r.z) ? -Math.sign(offset):0,
    width:span,
    length:Math.hypot(r.rz*c,r.rx*s)*1.05+1.04
  };
}
const hullObstacles=obstacles.map(obstacleBounds);
// When a gap has less than a half-boat length of turning room,
// check whether a bank rock closes the outside line.
const bankRocks=hullObstacles.filter(r=>r.inward);
for(const r of hullObstacles) {
  const offset=r.x-center(r.z),side=Math.sign(offset);
  if(r.inward||.74*width(r.z)-Math.abs(offset)-r.width>1.5)continue;
  if(bankRocks.some(q=>{
    if(q.inward!==-side||side*(q.x-r.x)<=0)return false;
    return Math.abs(q.x-r.x)<q.width+r.width&&Math.abs(q.z-r.z)<q.length+r.length;
  }))r.inward=-side;
}
const lakeObstacles=rocks.filter(r=>r.z>144 && r.y+r.ry>level(r.z)-.15).map(obstacleBounds);
const lakeStart=166, lakeEnd=246;

// Each lake axis keeps its velocity when the wave slope changes. Integrate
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

// The lake's boulders lie along the shoreline. Inset both banks by a full
// turning radius so that either end can swing round without touching granite.
function lakeBounds(z,launch=false) {
  let left=-Infinity, right=Infinity;
  for(let j=-2;j<=2;j++) {
    const row=z+(launch?1.16:.8)*j, mid=center(row), span=width(row)-(launch?4.5:1.85);
    left=Math.max(left,mid-span);
    right=Math.min(right,mid+span);
  }
  for(const r of lakeObstacles) {
    const dz=(z-r.z)/(r.length+(launch?2.4:.69));
    if(Math.abs(dz)>=1)continue;
    const half=(r.width+(launch?3.2:1.28))*Math.sqrt(1-dz*dz);
    if(r.x<center(r.z))left=Math.max(left,r.x+half);
    else right=Math.min(right,r.x-half);
  }
  return {left,right};
}
// Keep the eye and the segment to the paddler clear of granite. Use a
// slightly inflated horizontal ellipse so the camera starts rising early.
function cameraFloor(cx,cz,x,z,aimY,water,blocks=hullObstacles) {
  let floor=ground(cx,cz)+.45;
  for(const r of blocks) {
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

// Raising an underwater eye over the top of a rock would break the surface.
// Instead shorten the orbit to the first intersection of the boom with the
// expanded shoreline ellipses. Also stay inside the lake's optical domain.
function diveBoom(x,z,dx,dz,distance,stage,diveFloor,clearance=.153){
  if(dz<0)distance=Math.min(distance,(159.25-z)/dz);
  for(const r of lakeObstacles){
    if(Math.abs(z-r.z)>distance+r.length||Math.abs(x-r.x)>distance+r.width)continue;
    const u=(x-r.x)/r.width,v=(z-r.z)/r.length;
    const du=dx/r.width,dv=dz/r.length;
    const a=du*du+dv*dv,b=-(u*du+v*dv);
    if(b<=0)continue;
    const d=b*b-a*(u*u+v*v-1);
    if(d>0)distance=Math.min(distance,(b-Math.sqrt(d))/a);
  }
  // A dry shelf can be closer than the rock. Find the last point with
  // space for both the bed clearance and the near plane below the waves.
  let near=0,far=distance;
  for(let i=0;i<8;i++){
    const t=i===0?far:(near+far)*.5;
    const cx=x+dx*t,cz=z+dz*t;
    if(Math.abs(cx-center(cz))>width(cz)-.18||
       (clearance>0&&stage(cz)-diveFloor(cx,cz)<clearance))far=t;
    else if(!i)return distance;
    else near=t;
  }
  return Math.max(.6,near);
}

// Cache the candidates near each 8 m strip. Only the submerged
// camera tip needs this small neighbourhood of the static lake rocks.
const tipRows=[];
for(const r of lakeObstacles){
  const reach=4.1+Math.max(r.width,r.length);
  for(let i=Math.floor((r.z-reach)/8);i<=(r.z+reach)/8;i++)(tipRows[i]??=[]).push(r);
}

// At grazing incidence the first hit can jump from the far bank to
// the middle of a rock. Ease the lens back as it nears that tangent.
// In ellipse space the near side is -sqrt(1-s*s) for lateral offset s.
// Extend the tangent at s=c a short way beyond the silhouette. The real
// intersection still limits the arm, even if the player turns suddenly.
function rockApproach(cx,cz,dx,dz){
  const c=.9,k=1/Math.sqrt(1-c*c);
  const nearby=tipRows[Math.floor(cz/8)];
  // Leave room for the lens to follow the submerged shelf. Start
  // easing in when less than half a hull length remains to the bank.
  let draw=Math.max(0,2.05+Math.abs(cx-center(cz))-width(cz));
  if(!nearby)return draw;
  for(const r of nearby){
    const px=cx-r.x,pz=cz-r.z;
    // Only warn within one boat length of the rock.
    const reach=4.1+Math.max(r.width,r.length);
    if(Math.abs(px)>=reach||Math.abs(pz)>=reach)continue;
    const room=reach-Math.sqrt(px*px+pz*pz);
    if(room<=draw)continue;
    const u=px/r.width,v=pz/r.length, du=dx/r.width,dv=dz/r.length;
    const radius=1/Math.sqrt(du*du+dv*dv);
    const side=Math.abs(u*dv-v*du)*radius;
    if(side<=c)continue;
    const past=(u*du+v*dv)*radius;
    draw=Math.max(draw,Math.min(room,(past+(1-c*side)*k)*radius));
  }
  return draw;
}

export function createGame(ctx,input) {
  const {scene,camera,sim}=ctx;
  const group=new T.Group();
  group.visible=false;scene.add(group);
  const seat=deckCamera(ctx);
  const kayak=buildBoat(ctx.sunDir);
  const dryBlade={x:0,y:0,z:0,side:0,wet:0,tip:new T.Vector3()};
  const boat=kayak.boat;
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
  const start=-6;
  let x,z,steer,lateral,speed,phase,throttle;
  let bowDepth=0,pilotTurn=0,trailAngle=0;
  let fitScale=0;
  const chaseMotion=hullMotion(5.4,5.1);
  let heave,heading,camHeight,camX,aimX,bank,immersion,liftSpeed;
  let tipArm,rigX,rigZ;
  // Tune the lighter boat for faster recovery. Frequencies are in rad/s,
  // decay rates in 1/s. Look a little less than the low-frequency lag ahead.
  const motorRide={lead:.137,heave:hullMotion(9.5,6.7),pitch:hullMotion(9.1,6.4),roll:hullMotion(7.25,5.45)};
  const paddleRide={lead:.13,heave:hullMotion(11.7,8.35),pitch:hullMotion(10.6,7.6),roll:hullMotion(10.25,7.3)};
  let releaseAge;
  let turn, azimuth, elevation, viewAzimuth, viewElevation, radius, hold, zoomFactor, boomLimit,arm;
  const wrap=a=>Math.atan2(Math.sin(a),Math.cos(a));
  const api={group,get boat(){return boat},get phase(){return phase||0},
    get speed(){return speed||0},get throttle(){return throttle||0},
    get length(){return api.launch?4.1:2.76},get beam(){return api.launch?1.52:.684},
    get blade(){return api.launch?dryBlade:kayak.blade},active:false,lake:false,launch:false,
    floatPair:null,bowImpact:0,planingLift:0,
    get deck(){return seat.active},
    // A handover can inherit almost a quarter turn of camera offset.
    // Ease this first return only. New pointer input still owns the hold.
    releaseOrbit(){
      if(hold){hold=.36;releaseAge=0;}
    },
    fitChase(motor=api.launch){
      // Interactive views select the lens explicitly. Scripted shots
      // and tools can supply their own projection and camera moves.
      camera.fov=motor?76-4*smooth(.85,1.27,camera.aspect):camera.aspect<1?76:64;
      const span=Math.min(1,camera.aspect)*Math.tan(camera.fov*Math.PI/360);
      fitScale=motor?Math.hypot(1,1/span):0;
      camera.updateProjectionMatrix();
    },
    setDeck(on){
      if(!api.active||!on)seat.close();
      else{
        api.submersed=false;
        // A paused switch out of a dive must leave a dry chase pose
        // to return to, even before the next buoyancy update.
        if(api.lake&&!seat.active&&camHeight<stage(z)+portRadius){
          immersion=liftSpeed=0;followLake(0);
        }
        seat.open(kayak,api.launch);
      }
    },

    finished:false,elapsed:0,startLake,orbit,zoom,update}
  function startLake(){
    seat.close(false)
    Object.assign(api,{active:true,moored:false,lake:true,submersed:false,diveTrack:null,elapsed:0})
    x=12.2;z=166.8;speed=3.6;phase=.83;throttle=0
    steer=lateral=heave=bank=turn=azimuth=elevation=viewAzimuth=viewElevation=hold=immersion=liftSpeed=0;
    releaseAge=null;
    radius=zoomFactor=1;
    tipArm=boomLimit=arm=Infinity;
    heading=0; boat.rotation.set(0,0,0,'YXZ')
    update(0);
  }
  function orbit(dx,dy) {
    if(api.active&&seat.active)return seat.look(dx,dy);
    if(!api.active||!api.lake)return;
    azimuth=wrap(azimuth-.007*dx);
    elevation=clamp(elevation+.004*dy,-.238,1.02);
    hold=2;
  }
  function zoom(delta) {
    if(api.active&&seat.active)return seat.lens(delta);
    if(!api.active||!api.lake)return;
    zoomFactor=clamp(zoomFactor*Math.exp(delta*.0011),.67,2.3);
    hold=2;
  }

  // The clear channel can narrow by metres at the tip of a shoreline
  // rock. A sideways clamp there would teleport the boat. Allow a
  // deflection but never add travel or reverse the requested motion.
  function overshoots(dx,dz,vx,vz){
    return vx*vx+vz*vz>dx*dx+dz*dz||vx*dx+vz*dz<0;
  }
  function slideAlongShore(nx,nz){
    let end=clamp(nz,lakeStart,lakeEnd);
    const {left,right}=lakeBounds(end,api.launch);
    let side=clamp(nx,left,right);
    if(side!==nx&&overshoots(nx-x,nz-z,side-x,end-z)){
      // Keep the furthest accepted step. Seven cuts resolve a full
      // 80 ms frame at top speed to less than a centimetre.
      let start=z;
      const home=lakeBounds(z,api.launch);
      side=clamp(nx,home.left,home.right);
      for(let i=0;i<7;i++){
        const p=.5*(start+end);
        const bank=lakeBounds(p,api.launch);
        const q=clamp(nx,bank.left,bank.right);
        if(overshoots(nx-x,nz-z,q-x,p-z))end=p;
        else{start=p;side=q}
      }
      end=start;
    }
    x=side;z=end;
  }

  function paddleLake(dt,drag,stroke) {
    const yaw=boat.rotation.y;
    const target=drag<0 ? .12 : 3.6+2.5*drag;
    speed=damp(speed,target,drag<0?3.4:1.85,dt)+dt*stroke*Math.min(1,speed*.42);
    // Look ahead and gently sweep back into open water at the shoreline.
    // The same hard boundary handles a sudden steer against the bank.
    const look=2.6+speed*1.15;
    const px=x+Math.sin(yaw)*look, pz=z+Math.cos(yaw)*look;
    const ahead=lakeBounds(clamp(pz,lakeStart,lakeEnd));
    const clearance=Math.min(px-ahead.left,ahead.right-px,pz-lakeStart,lakeEnd-pz);
    const assist=clamp((1.7-clearance)/3.2,0,1);
    const inward=wrap(Math.atan2(center(212)-x,212-z)-yaw);
    const rudder=-steer*(1.2+.055*speed);
    turn=damp(turn,rudder*(1-assist)+clamp(inward*1.75,-1.86,1.86)*assist,6.4,dt);
    boat.rotation.y=yaw+turn*dt;
    const drift=drag<0 ? .22 : .65;
    const nz=z+dt*(speed*Math.cos(boat.rotation.y)+drift*sample.vz);
    const nx=x+dt*(speed*Math.sin(boat.rotation.y)+drift*sample.vx);
    slideAlongShore(nx,nz);
    if(x!==nx) speed*=Math.exp(-2.7*dt);
  }

  let bed,bedAt,bedLift=0;
  const nearPoint=new T.Vector3();
  function diveFloor(x,z){
    // The moraine and deposited gravel can sit above the analytic ground.
    // Keep the eye clear of both, even as the orbit retracts.
    const floor=ground(x,z)+.367;
    return bedAt?Math.max(floor,bedAt(x,z)+.11):floor;
  }
  function clearRange(angle,horizontal,distance,clearance){
    const back=-Math.cos(angle)*horizontal;
    const range=back>0?Math.min(distance,(254-z)/back):distance;
    return diveBoom(x,z,-Math.sin(angle)*horizontal,back,range,stage,diveFloor,clearance);
  }
  // Try the previous eye direction first. Only search farther around a
  // blocking rock if retracting the submerged boom would crop the hull.
  function orbitOffset(bearing,horizontal,distance,need,local){
    // The short search favours depth. Near shore allow a shallower
    // view while retaining the same hard bed and near-plane clearance.
    const clearance=local?.153:.045;
    const old=wrap(Math.atan2(x-rigX,z-rigZ)-bearing);
    const steps=local?2:12,angle=local?Math.PI/48:Math.PI/18;
    for(let i=0;i<=steps;i++){
      const side=(i%2===0?-1:1)*(old<0?-1:1);
      let hi=old+side*Math.ceil(i/2)*angle;
      if(clearRange(bearing+hi,horizontal,distance,clearance)<need)continue;
      // Approach the requested angle from the last safe direction.
      let lo=0;
      for(let j=0;j<4;j++){
        const mid=(lo+hi)*.5;
        if(clearRange(bearing+mid,horizontal,distance,clearance)<need)lo=mid;
        else hi=mid;
      }
      return hi;
    }
    return 0;
  }
  function followLake(dt) {
    hold=api.moored?2:Math.max(0,hold-dt);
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
    heading+=wrap(boat.rotation.y-heading)*(1-Math.exp((api.launch?-4.9:-6)*dt));
    // Lag the handle by a few frames to absorb coarse pointer events.
    viewAzimuth+=wrap(azimuth-viewAzimuth)*(1-Math.exp(-16*dt));
    viewElevation=damp(viewElevation,elevation,16,dt);
    const landscape=smooth(.85,1.27,camera.aspect);
    if(api.launch){
      // As the boat planes, let the stern swing past the boom before it
      // follows. Ease the extra 0.18 s of yaw out during manual framing.
      const free=!hold&&!api.submersed&&!api.diveTrack&&!ctx.tour?.active&&!ctx.reducedMotion;
      const gain=free?smooth(4.7,9.8,speed)*(.55+.45*landscape):0;
      trailAngle=chaseMotion(trailAngle,.18*pilotTurn*gain,dt);
    }
    let bearing=heading+viewAzimuth-trailAngle;
    // Widen the interactive launch lens and move toward the transom
    // together. Keep its apparent width as the foreground opens up.
    const fittedChase=api.launch&&fitScale>0&&!ctx.tour?.active;
    const wide=fittedChase?landscape:0;
    const tilt=(api.launch?.234+.038*landscape+.008*wide:.267)+viewElevation;
    const motorBoom=(7.07+.082*speed)*(1-.12*landscape)-.762*wide;
    // Critically damp the boom retraction and pitch target. A step in
    // dive intent should move the rig from rest without snapping the
    // horizon. The exact response also covers a reversal mid-crossing.
    const aimDepth=api.submersed?1:0, rate=api.diveTrack?7.8:17;
    const error=immersion-aimDepth,swing=liftSpeed+rate*error;
    const decay=Math.exp(-rate*dt);
    immersion=aimDepth+(error+swing*dt)*decay;
    liftSpeed=(liftSpeed-rate*swing*dt)*decay;
    const length=radius*((api.launch?motorBoom:5.01+.055*speed)+(camera.aspect<.7?.6:0));
    let fit=0;
    if(fittedChase){
      // A sphere of radius r fits at r / sin(half the narrower FOV).
      // Allow for the longer broadside, trim and roll at close zoom.
      const side=smooth(0,.62,Math.abs(Math.sin(viewAzimuth)));
      fit=Math.max(4.35,(1.94+.48*side)*fitScale);
    }
    const distance=Math.max(length*(1-.134*immersion),fit);
    // During a dive the eye drops below the boom's dry orbit. Maintain
    // the missing range horizontally until the eye clears the driver.
    let horizontal=Math.cos(tilt);
    if(distance*horizontal<fit){
      const rise=dt?Math.max(0,camHeight-stage(z)-1.35):0;
      horizontal=Math.max(horizontal,Math.sqrt(Math.max(0,fit*fit-rise*rise))/distance);
    }
    // The long boom can sweep into the islets beyond the northern edge at
    // full zoom. Shorten it along the view ray to keep the frame centred.
    const away=-Math.cos(bearing)*horizontal;
    let boom=away>0?Math.min(distance,(254-z)/away):distance;
    // Hold the safe orbit on ascent until the lens can clear a low
    // shoreline boulder or the trim spring has settled. Leave scripted
    // shots on their own track.
    const interactive=fittedChase||(!api.launch&&!ctx.tour?.active);
    const exit=interactive&&immersion>.0001?1.25:portRadius;
    const wet=api.submersed||(dt>0&&camHeight<stage(z)+exit);
    let approaching=false,safeArm=0;
    if(wet){
      if(bed!==ctx.landscape?.bedGeo){
        bed=ctx.landscape?.bedGeo;
        bedAt=bed&&bedSampler(bed);
      }
      let limit=diveBoom(x,z,-Math.sin(bearing)*horizontal,away,boom,stage,diveFloor);
      const lowEye=!api.submersed||camHeight<=stage(z)+.405;
      if(interactive){
        // A kayak can glide across shallows where the lens will not fit
        // at the stern. Avoid pulling the camera into the paddler.
        const need=.98*Math.min(distance,(fit||3.1)/horizontal);
        const keep=lowEye?Math.min(distance,arm-(api.launch?18:10)*dt):0;
        const requested=Math.max(need,keep);
        if(limit<requested){
          // Keep the kayak's ordinary straight descent from a high
          // camera until the lens reaches the waterline.
          const orbit=lowEye||api.launch;
          let shift=keep>need?orbitOffset(bearing,horizontal,distance,keep,true):0;
          if(!shift&&limit<need&&orbit)shift=orbitOffset(bearing,horizontal,distance,need,false);
          // Retract a long launch boom in landscape. Portrait views
          // need the available lateral room.
          const target=api.launch&&keep>need
            ?distance-landscape*(distance-keep):orbit?distance:need;
          if(lowEye){
            const old=wrap(Math.atan2(x-rigX,z-rigZ)-bearing);
            const step=Math.min(2.3,15/distance)*dt;
            const free=shift;
            if(shift)shift=clamp(shift,old-step,old+step);
            // Follow a submerged bar vertically. Rocks, banks and map
            // limits still cap the boom before the eye moves.
            limit=clearRange(bearing+shift,horizontal,target,0);
            if(api.launch&&limit<requested){
              // The deepest arc can switch sides as two rocks overlap.
              // Test shallower bearings within the reachable pan first.
              for(let i=0;i<3;i++){
                const offset=old+(i===0?0:i===1?step:-step);
                const room=clearRange(bearing+offset,horizontal,target,0);
                if(room>limit){shift=offset;limit=room;}
                if(limit>=requested)break;
              }
              // The usual range includes trim allowance. Release that
              // before leaving the pan window. The hull half-diagonal
              // in plan is 2.19 m (4.1 m length and 1.52 m beam).
              if(free&&limit<need&&horizontal*limit<2.19*fitScale){
                shift=free;
                limit=clearRange(bearing+shift,horizontal,target,0);
              }
            }
          }else{
            if(shift){
              shift=clamp(shift,-2.8*dt,2.8*dt);
              // Hold the framing radius while the dry camera pans above
              // a rock. Resume diving once the bearing clears.
              safeArm=need;
            }
            limit=clearRange(bearing+shift,horizontal,target,0);
          }
          if(shift){
            bearing+=shift;
            viewAzimuth+=shift;
            azimuth=wrap(viewAzimuth);
            const back=-Math.cos(bearing)*horizontal;
            boom=back>0?Math.min(distance,(254-z)/back):distance;
          }
        }
      }
      // A dive can start over dry land. Ease the boom in above the bank
      // before descending. Once wet, a rock always has priority.
      boomLimit=Math.min(limit,boomLimit+dt*8);
      if(!lowEye&&limit<boom&&arm>limit&&arm<Infinity){
        // Taper both ends of the move, starting with the pitch spring.
        const speed=2.15+7.35*smooth(.012,.56,immersion);
        // Finish the last few centimetres instead of hovering above
        // the bank while the target continues to recede downstream.
        const brake=(arm-limit+.064)*(1-Math.exp(-22*dt));
        boomLimit=Math.max(boomLimit,Math.min(safeArm,arm),arm-Math.min(speed*dt,brake));
        approaching=boomLimit>limit;
      }
    }else boomLimit+=dt*8;
    if(boomLimit>=boom)boomLimit=Infinity;
    // Keep the angular search on the untrimmed orbit. Feeding the lens
    // correction back into it can send the next pan around the other side.
    const previous=arm;
    arm=boom=Math.min(boom,boomLimit);
    const dx=-Math.sin(bearing),dz=-Math.cos(bearing);
    rigX=x+dx*horizontal*arm;rigZ=z+dz*horizontal*arm;
    if(fittedChase&&(wet||tipArm<previous)){
      const draw=wet&&arm*horizontal>fit&&camHeight<stage(z)+.405
        ?rockApproach(rigX,rigZ,dx,dz):0;
      if(draw>0||tipArm<previous){
        const eased=clamp(arm-draw/horizontal,tipArm-15*dt,tipArm+8*dt);
        // Honour the actual rock and the changing lens during a zoom.
        boom=Math.min(arm,Math.max(fit/horizontal,eased));
      }
    }
    tipArm=boom;
    const cx=x+dx*horizontal*boom,cz=z+dz*horizontal*boom;
    const water=stage(cz);
    const dry=Math.max(.58,(api.launch?.41:.263)+.13*heave+Math.sin(tilt)*boom);
    const dive=-1.87+clamp(Math.sin(tilt-.29)*boom,-.66,1.37);
    const desired=water+(api.diveTrack?api.diveTrack(api.elapsed,dry,dive):dry+(dive-dry)*immersion);
    let floor;
    if(approaching){
      floor=Math.max(water+.425,cameraFloor(cx,cz,x,z,boat.position.y+.56,water,lakeObstacles));
      // A dry start can pass a raised bank rock on its way back to the
      // water. Check the next short stretch before the lens meets it.
      if(interactive&&dt){
        const dx=cx-camera.position.x,dz=cz-camera.position.z;
        const span=Math.max(dt,Math.hypot(dx,dz)/27);
        for(let i=1;i<=2;i++){
          const t=.04*i;
          const roof=cameraFloor(cx+dx*t/span,cz+dz*t/span,x,z,boat.position.y+.56,water,lakeObstacles);
          floor=Math.max(floor,roof-14*t);
        }
      }
    }else if(wet){
      // The gravel shelf can rise between eye and transom. Maintain
      // clearance along the sightline too, allowing a shorter plant canopy.
      floor=Math.max(water-3.41,diveFloor(cx,cz));
      const target=level(cz)+rise(z)-.14;
      for(let n=1;n<=5;n++){
        const v=n*.119;
        const bed=ground(cx+(x-cx)*v,cz+(z-cz)*v);
        floor=Math.max(floor,Math.min(water-.17,(bed+.193-target*v)/(1.-v)));
      }
    }else floor=cameraFloor(cx,cz,x,z,boat.position.y+.56,water,lakeObstacles);
    const target=dt?damp(camHeight,desired,10,dt):desired;
    const crossing=dt&&(api.submersed||immersion>.0001||camHeight<water+portRadius);
    camHeight=Math.max(floor,crossing
      ?water+glideThroughPort(camHeight-water,target-water,api.submersed?-1:1,dt,api.diveTrack)
      :target);
    camera.position.set(cx,camHeight,cz);
    const dryAim=api.launch?.62+.491*Math.cos(tilt)*radius-.411*wide:.40+.427*Math.cos(tilt)*radius;
    const aim=dryAim-(dryAim+.073)*immersion;
    const aimY=stage(z)+aim+heave*.21;
    // Lead the turn by the lateral shift of a point 1.14 m toward
    // the bow. Keep the vertical aim independent of this offset.
    const lead=1.14*Math.sin(trailAngle);
    const targetX=x+Math.cos(bearing)*lead,targetZ=z-Math.sin(bearing)*lead;
    camera.lookAt(targetX,aimY,targetZ);
    bank=damp(bank,-turn*.015,4,dt);
    camera.rotateZ(bank);
    if(wet&&bedAt){
      // Check the pitched and banked image plane. Reserve room for the
      // 12 cm near plane even before leaving the split view.
      const h=.12*Math.tan(camera.fov*Math.PI/360),w=h*camera.aspect;
      let lift=-.14;
      for(let i=-1;i<=1;i++)for(let j=-1;j<=1;j++){
        const q=nearPoint.set(i*w,j*h,-.12).applyQuaternion(camera.quaternion).add(camera.position);
        lift=Math.max(lift,bedAt(q.x,q.z)+.031-q.y);
      }
      // Loose cobbles stand about 11 cm above the moving bed. Ease the
      // lens up as they approach and let the boom keep its original
      // damped trajectory. Keep a hard minimum for a sudden deposit.
      // At high speed the lens can travel a cobble diameter in one
      // frame. Sample just ahead so the rise starts before contact.
      let approach=lift;
      if(speed>8){
        const lead=.108*speed;
        const ahead=bedAt(cx+lead*Math.sin(heading),cz+lead*Math.cos(heading))+.115-camHeight;
        approach+=Math.max(0,ahead-lift)*smooth(8,10,speed);
      }
      const extra=.111*smooth(-.14,0,approach);
      bedLift=Math.max(.076+Math.min(0,lift),damp(bedLift,extra,14,dt));
      if(lift>0||bedLift>.00001){
        camHeight+=Math.max(0,lift);
        camera.position.y=camHeight+bedLift;
        camera.lookAt(targetX,aimY,targetZ);
        camera.rotateZ(bank);
      }
    }else bedLift=0;
  }
  function update(dt) {
    if(!api.active)return;
    const save=!api.finished&&(dt>0||api.elapsed===0);
    step(dt);
    if(seat.active)seat.follow(boat,dt,save);
  }
  function step(dt){
    if(!dt&&api.elapsed>0)return;
    sim.sample(x,z,sample);
    const oldX=x, oldZ=z, oldSpeed=speed, axis=input.axis();
    steer=damp(steer,axis,9,dt);
    const drag=input.accelerate();
    const stroke=-Math.cos(phase*2);
    paddleLake(dt,drag,stroke)
    // One complete cycle includes a left and a right catch. A lake cruise
    // uses a longer recovery than a rapid descent.
    const pace=api.lake?(3.04+.125*speed+.39*drag)*clamp(.18+.31*speed,.23,1)
      :4.22+.15*speed+.27*drag;
    if(!api.launch)phase+=dt*pace*(1-.033*Math.cos(2*phase+.42));
    // Use the velocity over ground to anticipate the next part of the wave,
    // compensating for a short buoyancy lag. Surface time starts at the
    // previous frame. Paddle contacts use the present, without prediction.
    sim.sample(x,z,sample);
    // The lake targets already span a full frame. Extrapolate both heading
    // and position through the remaining delay, including sideways slip.
    const ride=api.launch?motorRide:paddleRide;
    const ahead=dt?(api.lake?ride.lead:Math.max(.012,.062-.5*dt)):0, lead=dt+ahead;
    const yaw=boat.rotation.y+(api.lake?turn*ahead:0);
    const s=Math.sin(yaw), c=Math.cos(yaw);
    const vx=dt?(x-oldX)/dt:0;
    const px=x+(api.lake?vx:clamp(vx,-6,6))*ahead;
    const pz=z+(dt?(z-oldZ)/dt*ahead:0);
    const a=api.launch?1.43:.93, b=api.launch?.71:.46, r=api.launch?.69:.34;
    const bow=surface(px+a*s,pz+a*c,lead), stern=surface(px-a*s,pz-a*c,lead);
    const port=surface(px+r*c,pz-r*s,lead), starboard=surface(px-r*c,pz+r*s,lead);
    const fore=surface(px+b*s,pz+b*c,lead), aft=surface(px-b*s,pz-b*c,lead);
    const mid=surface(px,pz,lead);
    const datum=stage(z);
    const mean=.24*mid+.095*(bow+stern)+.16*(fore+aft)+.125*(port+starboard);
    const pitch=clamp(Math.atan((stern-bow)*.354/a+(aft-fore)*.143/b),-.136,.185);
    // A crest bears more of the hull weight while the trough unloads.
    // Measure height above the mean waterplane after removing its tilt.
    const high=Math.max(stern-a*pitch,bow+a*pitch,aft-b*pitch,fore+b*pitch,mid);
    // Apply the stage once, at the hull. Damp only the departure of the
    // bow, keel and stern samples from their shared reference surface.
    const lift=mean-stage(pz)+.39*clamp(high-mean-.011,0,.156);
    heave=api.lake?ride.heave(heave,lift,dt)
      :dt?damp(heave,lift,10.6,dt):lift;
    const waveRoll=.61*Math.atan((port-starboard)/(2*r));
      const roll=clamp(waveRoll+.113*steer+.017*Math.sin(phase),-.23,.23);
      boat.rotation.x=api.lake?ride.pitch(boat.rotation.x,pitch,dt)
        :dt?damp(boat.rotation.x,pitch,9.5,dt):pitch;
      boat.rotation.z=api.lake?ride.roll(boat.rotation.z,roll,dt)
        :dt?damp(boat.rotation.z,roll,8,dt):roll;
      boat.position.set(x,datum+heave-.016,z);
      kayak.animate(phase,steer,surface,dt);
    // The fine wake already carries the near-field pressure. Feed only
    // the longer waves to the lake grid, at its own 32 Hz cadence. The
    // original 5 Hz drive remains for the race and devices without it.
    const slip=speed;
    const power=clamp(.54+.098*slip+.21*sample.turbulence,.5,1.18)*(api.lake?Math.min(1,speed*.51):1);
    const fine=api.lake&&ctx.water?.wakeRegion?.value?.z>0;
    const hz=fine?32:5;
    const first=Math.floor(api.elapsed*hz+1e-9)+1,last=Math.floor((api.elapsed+dt)*hz+1e-9);
    if(dt && first<=last) {
      // Across the wide lake the hydraulic cells span several metres.
      // Broaden the pulse to keep the crest sampled between cell centres.
      const footprint=api.lake?Math.max(.8,.021*width(z)):.8;
      const trail=api.launch?2.08:1.17;
      const strength=(api.launch?.132:.092)*power*(fine?.14*5/hz:1);
      for(let tick=first;tick<=last;tick++){
        // A slow frame can cross several ticks. Place each source at
        // the stern's position and heading when the wave left the hull.
        const lag=fine?Math.max(0,api.elapsed+dt-tick/hz):0;
        const f=lag/dt,yaw=boat.rotation.y-turn*lag;
        const sx=Math.sin(yaw),sz=Math.cos(yaw);
        const edge=api.launch?0:.29*Math.sin(phase-pace*lag);
        sim.disturb(x+(oldX-x)*f-trail*sx+edge*sz,z+(oldZ-z)*f-trail*sz-edge*sx,strength,footprint);
      }
    }
    if(api.lake) {
      followLake(dt);
      api.elapsed+=dt;
      return;
    }
  }
  return api;
}
