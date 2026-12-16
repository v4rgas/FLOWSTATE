import test from 'node:test'
import assert from 'node:assert/strict'
import {Scene,PerspectiveCamera} from 'three'
import {createGame,ejectJolt} from './engine/kayak.js'
import {createHydro,riverFlow} from './engine/hydro.js'
import {stepHull,collide,waterState,contactState,strength} from './engine/paddling.js'
import {setMedium} from './engine/waterline.js'
import {river,rocks,level,center,width,clamp,ground} from './engine/world.js'
import {controls,autopilot,idle,cruise,back,left,right} from './autopilot.js'

// Run the river from its start at the game's flow. `input(game)` returns
// the controls for each frame.
function play(input,{seconds=3,each=()=>{}}={}){
  const camera=new PerspectiveCamera(64,16/9),sim=createHydro()
  const river={flow:riverFlow,erosion:false}
  sim.update(0,river)
  let game
  game=createGame({scene:new Scene(),camera,sim},{controls:()=>input(game,sim)})
  game.fitChase()
  game.start()
  const catches=new Set()
  for(let i=0;i<seconds*60;i++){
    sim.update(1/60,river)
    game.update(1/60)
    if(game.blade.wet>.5)catches.add(game.blade.side)
    if(each(game,(i+1)/60)===false)break
  }
  return {game,camera,catches}
}
const run=(keys,options)=>play(()=>controls(keys),options)
const uniform=(vx,vz)=>{
  const water=waterState()
  for(const f of water.flow)Object.assign(f,{vx,vz})
  return water
}
const dry={x:0,z:0,vx:0,vy:0,vz:0,nx:0,ny:0,nz:1,wet:0}
// How far inside a boulder's section at the local waterline the point
// lies, 0 outside. The surface slopes down a rapid, so take its level at
// the point.
function inside(r,x,z){
  const water=level(z),h=clamp(r.y,water-.12,water)
  const k=Math.sqrt(Math.max(0,1-((h-r.y)/r.ry)**2))
  if(r.y+r.ry<water-.12||!k)return 0
  const s=Math.sin(r.rot),c=Math.cos(r.rot),dx=x-r.x,dz=z-r.z
  const q=((c*dx-s*dz)/(r.rx*k))**2+((s*dx+c*dz)/(r.rz*k))**2
  return Math.max(0,1-Math.sqrt(q))
}
// A large emergent boulder in open water.
const boulder=river.rocksNear(0,600).find(r=>r.z>0&&r.y+r.ry>level(r.z)+.3&&
  Math.min(r.rx,r.rz)>.8&&Math.abs(r.x-center(r.z))<.5*width(r.z))

test('a flat blade pushes only when it moves face-on',()=>{
  const thrust=(vx,vz)=>{
    const body={x:0,z:0,vx:0,vz:0,yaw:0,turn:0,roll:0,rollRate:0,lean:0}
    stepHull(body,.01,uniform(0,0),{...dry,vx,vz,wet:1})
    return body.vz
  }
  assert.ok(thrust(0,-1)>0)
  assert.equal(thrust(1,0),0)
})
test('the blade force stays under the paddler\'s strength',()=>{
  const thrust=vz=>{
    const body={x:0,z:0,vx:0,vz:0,yaw:0,turn:0,roll:0,rollRate:0,lean:0}
    stepHull(body,.01,uniform(0,0),{...dry,vz,wet:1})
    return body.vz
  }
  // Hull and paddler weigh 100 kg before any added mass.
  assert.ok(thrust(-20)<=strength*.01/100)
  assert.equal(thrust(-20),thrust(-10))
})
// Hold the blade still beside the stern on `side` (1 port, -1 starboard),
// upright, its face across the hull turned toward the bow by `angle`.
function rudderOn(body,side,angle){
  const s=Math.sin(body.yaw),c=Math.cos(body.yaw),x=side*.62,z=-1
  const nx=side*Math.cos(angle),nz=Math.sin(angle)
  return {...dry,x:body.x+x*c+z*s,z:body.z-x*s+z*c,nx:nx*c+nz*s,nz:nz*c-nx*s,wet:1}
}
test('a held stern rudder turns a moving hull toward its side and damps yaw',()=>{
  const glide=(side,turn,angle=.5,steps=120)=>{
    const body={x:0,z:0,vx:0,vz:3,yaw:0,turn,roll:0,rollRate:0,lean:0}
    for(let i=0;i<steps;i++)stepHull(body,1/120,uniform(0,0),side?rudderOn(body,side,angle):dry)
    return body
  }
  // Port is positive yaw.
  assert.ok(glide(1,0).yaw>.25)
  assert.ok(glide(-1,0).yaw<-.25)
  // Square across the hull, it stops a spin sooner than the hull alone.
  assert.ok(Math.abs(glide(1,-.8,0,60).turn)<.5*Math.abs(glide(0,-.8,0,60).turn))
})
test('an eddy line turns a hull that crosses it',()=>{
  // The boat points across the river and drifts with the current. When the
  // bow sits in a slack eddy, the current carries the stern on and the bow
  // swings upstream.
  const spin=bow=>{
    const water=uniform(0,2.5)
    water.flow[0].vz=bow
    const body={x:0,z:0,vx:0,vz:2.5,yaw:Math.PI/2,turn:0,roll:0,rollRate:0,lean:0}
    for(let i=0;i<60;i++)stepHull(body,1/120,water,dry)
    return body.turn
  }
  assert.ok(spin(0)>.1)
  assert.ok(Math.abs(spin(2.5))<.02)
  assert.ok(spin(5)<-.1)
})
test('a hull driven into a boulder stops at its face',()=>{
  const reach=Math.max(boulder.rx,boulder.rz)
  const body={x:boulder.x,z:boulder.z-reach-3,vx:0,vz:4,yaw:0,turn:0,roll:0,rollRate:0,lean:0}
  let deepest=0
  for(let i=0;i<240;i++){
    stepHull(body,1/120,uniform(0,0),dry)
    collide(body,level)
    const s=Math.sin(body.yaw),c=Math.cos(body.yaw)
    for(const arm of [1.31,0,-1.31])deepest=Math.max(deepest,inside(boulder,body.x+arm*s,body.z+arm*c))
  }
  // The bow circle meets the rock at the water level 15 cm behind the
  // tip. Down a rapid that level differs by about a centimetre.
  assert.ok(deepest<.02)
  assert.ok(body.z<boulder.z-reach)
  assert.ok(body.vz<.5)
})
test('the current pins a broadside hull against a boulder and a downstream lean holds it upright',()=>{
  // Port faces upstream, so leaning onto the rock is a positive lean.
  const body={x:boulder.x+.3,z:boulder.z-Math.max(boulder.rx,boulder.rz)-.5,vx:0,vz:0,yaw:Math.PI/2,turn:0,roll:0,rollRate:0,lean:1}
  let z,worst=0
  for(let i=0;i<120*6;i++){
    stepHull(body,1/120,uniform(0,2.5),dry)
    collide(body,level)
    if(i===119)z=body.z
    worst=Math.max(worst,Math.abs(body.roll))
  }
  assert.ok(Math.abs(body.z-z)<.3)
  assert.ok(worst<.6)
})
test('an idle boat drifts down the channel clear of the granite',()=>{
  let worst=0,outside=-Infinity
  const {game}=run(idle,{seconds:4,each(game){
    const {x,z}=game.boat.position
    outside=Math.max(outside,Math.abs(x-center(z))-width(z))
    for(const r of rocks)if(Math.abs(r.z-z)<4)worst=Math.max(worst,inside(r,x,z))
  }})
  assert.ok(game.boat.position.z>4)
  assert.ok(outside<0)
  assert.equal(worst,0)
})
test('paddling reaches a downstream mark sooner than drifting',()=>{
  const mark=18,arrive=keys=>{
    let at=Infinity
    run(keys,{seconds:4,each(game,t){
      if(game.boat.position.z>mark)at=Math.min(at,t)
    }})
    return at
  }
  const drift=arrive(idle),paddle=arrive(cruise)
  assert.ok(drift<Infinity)
  assert.ok(paddle<drift-.2)
})
test('a stroke on one side turns the bow to the other side',()=>{
  const still=run(idle).game.boat.rotation.y
  assert.ok(run(left).game.boat.rotation.y<still-.5)
  assert.ok(run(right).game.boat.rotation.y>still+.5)
})
test('back-paddling holds the boat against the current',()=>{
  const still=run(idle).game.boat.position.z
  assert.ok(run(back).game.boat.position.z<still-1.5)
})
test('both blades enter the water and the chase camera follows the hull',()=>{
  const {catches,game,camera}=run(cruise)
  assert.deepEqual(catches,new Set([-1,1]))
  const {position}=game.boat
  assert.ok(camera.position.z<position.z)
  assert.ok(camera.position.y>position.y)
  assert.ok(camera.position.distanceTo(position)<7)
})

// A hull at rest on `body` fields, upright.
const hull=body=>({x:0,z:0,vx:0,vz:0,yaw:0,turn:0,roll:0,rollRate:0,lean:0,...body})
test('edging turns a gliding hull toward its lowered side',()=>{
  const glide=lean=>{
    const body=hull({vz:3,lean})
    for(let i=0;i<240;i++)stepHull(body,1/120,uniform(0,0),dry)
    return body.yaw
  }
  // Leaning right lowers the starboard chine and turns to starboard.
  assert.ok(glide(1)<-.2)
  assert.ok(glide(-1)>.2)
  assert.equal(glide(0),0)
})
test('full lean on flat water never capsizes the hull',()=>{
  let worst=0
  for(const lean of [1,-1]){
    const body=hull({lean})
    for(let i=0;i<1200;i++){
      // Hold the lean, then throw it from side to side.
      if(i>600&&i%60===0)body.lean=-body.lean
      stepHull(body,1/120,uniform(0,0),dry)
      worst=Math.max(worst,Math.abs(body.roll))
    }
  }
  assert.ok(worst>.25&&worst<.6)
})
// Drop a hull at rest broadside into a current of `speed` m/s flowing
// to +z, so its port side faces upstream. A lean of 1 lowers the
// downstream chine. Returns the lowest roll, rad: negative is port down.
function eddyLine(speed,lean,brace){
  const body=hull({yaw:Math.PI/2,lean,roll:.37*lean})
  let low=0
  for(let i=0;i<240;i++){
    // A flat blade at 0.95 m out on the port side.
    const blade=brace?{...dry,x:body.x+.95*Math.cos(body.yaw),z:body.z-.95*Math.sin(body.yaw),ny:1,nz:0,wet:1}:dry
    stepHull(body,1/120,uniform(0,speed),blade)
    low=Math.min(low,body.roll)
  }
  return low
}
test('crossing an eddy line flat rolls the hull upstream and a downstream lean keeps it upright',()=>{
  assert.ok(eddyLine(4.5,0)<-.15)
  assert.ok(eddyLine(4.5,1)>-.05)
})
test('a brace on the low side saves a hull caught on its upstream chine',()=>{
  // Past 1.25 rad the paddler swims.
  assert.ok(eddyLine(4.5,-1)<-1.25)
  assert.ok(eddyLine(4.5,-1,true)>-1)
})
// Ride a straight chute at 7.5 m/s whose cross-current swings 3.8 m/s
// to each side every `period` s. The hips follow `lean(slip)` at the
// game's quarter second, slip being the water's sideways speed past the
// hull, positive to port. Returns the largest roll, rad.
function chute(period,lean){
  const body=hull({vz:7.5})
  let worst=0
  for(let i=0;i<120*10;i++){
    const cross=3.8*Math.sin(2*Math.PI*i/120/period)
    const s=Math.sin(body.yaw),c=Math.cos(body.yaw)
    const slip=(cross-body.vx)*c-(7.5-body.vz)*s
    body.lean+=clamp(lean(clamp(slip/.4,-1,1))-body.lean,-1/30,1/30)
    stepHull(body,1/120,uniform(cross,7.5),dry)
    worst=Math.max(worst,Math.abs(body.roll))
  }
  return worst
}
test('a hull leaned downstream rides a fast chute and one leaned upstream flips',()=>{
  // Lowering the port chine is a negative lean.
  for(const period of [1,1.5,3])assert.ok(chute(period,slip=>-slip)<.6)
  assert.ok(chute(3,slip=>slip)>1.25)
})
test('a bow buried in a wave crest slows the hull',()=>{
  const coast=plow=>{
    const water=uniform(0,0)
    water.plow=plow
    const body={x:0,z:0,vx:0,vz:3,yaw:0,turn:0,roll:0,rollRate:0,lean:0}
    for(let i=0;i<60;i++)stepHull(body,1/120,water,dry)
    return body.vz
  }
  // 10 cm buried: 22.5 N/(m/s)² on top of the hull's own 7.
  assert.ok(coast(22.5)<coast(0)-.2)
})
test('a hull run onto a shallow bar grinds to a stop and slides back to deep water',()=>{
  // The bed carries most of the weight and drops toward -x.
  const water=uniform(0,0)
  for(const bed of water.bed)Object.assign(bed,{load:.8,bx:-.15,bz:0})
  const body={x:0,z:0,vx:0,vz:2,yaw:0,turn:0,roll:0,rollRate:0,lean:0}
  for(let i=0;i<120;i++)stepHull(body,1/120,water,dry)
  assert.ok(Math.abs(body.vz)<.3)
  assert.ok(body.vx<-.1)
})
test('only a hard head-on hit jolts the hull enough to throw the paddler',()=>{
  const reach=Math.max(boulder.rx,boulder.rz)
  const jolt=(speed,yaw)=>{
    const body={x:boulder.x,z:boulder.z-reach-1.6,vx:speed*Math.sin(yaw),vz:speed*Math.cos(yaw),yaw,turn:0,roll:0,rollRate:0,lean:0}
    const contact=contactState()
    for(let i=0;i<240;i++){
      body.x+=body.vx/120;body.z+=body.vz/120
      collide(body,level,contact)
    }
    return contact.jolt
  }
  assert.ok(jolt(4,0)>ejectJolt)
  assert.ok(jolt(2,0)<ejectJolt)
  // A 4 m/s glancing blow at 60 degrees from head-on.
  assert.ok(jolt(4,1.05)<ejectJolt)
})
// A short left pull before cruising puts seed 1 on a collision course.
const ram=game=>controls(game.clock<.08?left:cruise)
const spill=(input,after,each=()=>{})=>{
  let at=null
  const {game}=play(input,{seconds:90,each(game,t){
    if(game.ejected)at??=t
    each(game)
    if(at!==null&&t>at+after)return false
  }})
  return {game,at}
}
test('cruising after a short left pull ends in a swim',()=>{
  const {game,at}=spill(ram,3)
  assert.ok(at!==null)
  assert.ok(['swim','capsize'].includes(game.result?.outcome))
  const {splash}=game
  assert.ok(splash&&splash.strength>1&&splash.time>0)
})
test('the spill camera goes under in open water and resets on restart',()=>{
  const {game,camera}=play(ram,{seconds:90,each:game=>!game.result})
  assert.ok(game.ejected)
  const rider=game.group.children.find(child=>child!==game.boat)
  assert.equal(rider.visible,false)
  const {x,y,z}=camera.position
  assert.ok(y<level(z)-.3)
  assert.ok(y>ground(x,z)+.15)
  for(const rock of river.rocksNear(z-5,z+5)){
    assert.ok(Math.hypot(x-rock.x,z-rock.z)>Math.max(rock.rx,rock.rz))
  }
  const ctx={game,camera,params:{view:'natural'},invalidate(){}}
  setMedium(ctx)
  assert.ok(ctx.waterline&&ctx.submerged&&ctx.belowSurface)
  assert.ok(camera.fov<64)
  game.start()
  setMedium(ctx)
  assert.equal(rider.parent,game.boat)
  assert.equal(rider.visible,true)
  assert.equal(camera.fov,64)
  assert.equal(camera.near,.12)
  assert.ok(camera.position.y>level(camera.position.z))
  assert.ok(!ctx.waterline&&!ctx.submerged&&!ctx.belowSurface)
})

test('after a spill the blades do nothing and a restart seats the paddler again',()=>{
  const path=stroke=>{
    const z=[]
    spill(game=>game.ejected?controls(stroke):ram(game),2,game=>{if(game.ejected)z.push(game.boat.position.z)})
    return z
  }
  const pulled=path(cruise)
  assert.ok(pulled.length>60)
  assert.deepEqual(pulled,path(idle))
  const {game}=spill(ram,0)
  assert.equal(game.ejected,true)
  game.start()
  assert.equal(game.ejected,false)
  assert.equal(game.result,null)
  assert.equal(game.splash,null)
})

test('a pilot who paddles the planned line clears the first 170 m in under 40 s',()=>{
  let arrived=Infinity,outcome
  play(autopilot(river.line),{seconds:40,each(game,t){
    if(game.result||game.boat.position.z>170){arrived=t;outcome=game.result?.outcome??'clear';return false}
  }})
  assert.equal(outcome,'clear')
  assert.ok(arrived<40)
})

test('releasing the paddle lifts the blade and a held stroke resumes after a brace',()=>{
  let released=false,wet=false,resumed=false
  play(game=>{
    if(!released&&game.blade.wet>.8)released=game.clock
    if(!released)return controls(cruise)
    const t=game.clock-released
    if(t<.2)return controls(idle)
    if(t<.5)return controls({...cruise,brace:true})
    return controls(cruise)
  },{seconds:1.7,each(game){
    if(!released)return
    const t=game.clock-released
    if(t>.12&&t<.2)wet||=game.blade.wet>.1
    if(t>1)resumed||=game.blade.wet>.5
  }})
  assert.ok(released)
  assert.equal(wet,false)
  assert.ok(resumed)
})
