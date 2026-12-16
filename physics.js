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

const clamp = (x,min,max) => Math.max(min,Math.min(max,x))
const damp = (x,target,k,dt) => target+(x-target)*Math.exp(-k*dt)

export function water(x,z,t) {
  return .065*Math.sin(x*1.3+z*.7-t*1.6)+.035*Math.sin(z*2.2-x*.4-t*2)
}

export function createKayak(surface=water) {
  const heave=hullMotion(11.7,8.35), tilt=hullMotion(10.6,7.6), bank=hullMotion(10.25,7.3)
  const state={x:0,z:0,y:0,yaw:0,pitch:0,roll:0,phase:0,speed:3.6,steer:0,turn:0,time:0}
  function step(dt,axis=0,drag=0) {
    let {x,z,yaw,turn,speed,phase,steer}=state
    steer=damp(steer,axis,9,dt)
    const stroke=-Math.cos(phase*2)
    const target=drag<0 ? .12 : 3.6+2.5*drag
    speed=damp(speed,target,drag<0?3.4:1.85,dt)+dt*stroke*Math.min(1,speed*.42)
    turn=damp(turn,-steer*(1.2+.055*speed),6.4,dt)
    yaw+=turn*dt
    const vx=speed*Math.sin(yaw), vz=speed*Math.cos(yaw)
    x+=dt*vx
    z+=dt*vz
    const pace=(3.04+.125*speed+.39*drag)*clamp(.18+.31*speed,.23,1)
    phase+=dt*pace*(1-.033*Math.cos(2*phase+.42))
    state.time+=dt

    // Predict the waterplane at seven points to compensate for buoyancy lag.
    const ahead=.13, s=Math.sin(yaw+turn*ahead), c=Math.cos(yaw+turn*ahead)
    const probe=(forward,side=0)=>surface(x+vx*ahead+s*forward+c*side,
      z+vz*ahead+c*forward-s*side,state.time+ahead)
    const a=.93,b=.46,r=.34
    const bow=probe(a),stern=probe(-a),fore=probe(b),aft=probe(-b)
    const port=probe(0,r),starboard=probe(0,-r),mid=probe(0)
    const mean=.24*mid+.095*(bow+stern)+.16*(fore+aft)+.125*(port+starboard)
    const pitch=clamp(Math.atan((stern-bow)*.354/a+(aft-fore)*.143/b),-.136,.185)
    const high=Math.max(stern-a*pitch,bow+a*pitch,aft-b*pitch,fore+b*pitch,mid)
    const lift=mean+.39*clamp(high-mean-.011,0,.156)
    const waveRoll=.61*Math.atan((port-starboard)/(2*r))
    const roll=clamp(waveRoll+.113*steer+.017*Math.sin(phase),-.23,.23)
    Object.assign(state,{x,z,yaw,turn,speed,phase,steer,
      y:heave(state.y+.016,lift,dt)-.016,
      pitch:tilt(state.pitch,pitch,dt),roll:bank(state.roll,roll,dt)})
    return state
  }
  step(0)
  return {state,step}
}
