import test from 'node:test'
import assert from 'node:assert/strict'
import {course,corridor,difficulty,flowGain,jetScale,lineSlope,sectionTypes} from './engine/world.js'

const seeds=Array.from({length:24},(_,i)=>i*7919+3)
const length=1500

test('a seed always builds the same course, whatever the query order',()=>{
  const a=course(42),b=course(42)
  // Ask b for a far window first, then the whole range.
  const far=b.rocksNear(900,1000)
  assert.deepEqual(a.rocksNear(900,1000),far)
  assert.deepEqual(a.rocksNear(-64,length),b.rocksNear(-64,length))
  for(let z=-60;z<length;z+=7.3){
    assert.equal(a.center(z),b.center(z))
    assert.equal(a.level(z),b.level(z))
    assert.equal(a.line(z),b.line(z))
  }
  assert.notDeepEqual(course(43).rocksNear(0,200),a.rocksNear(0,200))
})

test('centre, width and level are continuous and the surface only falls',()=>{
  for(const seed of seeds.slice(0,8)){
    const c=course(seed)
    const h=.05
    let pc=c.center(-60),pw=c.width(-60),pl=c.level(-60)
    for(let z=-60+h;z<length+60;z+=h){
      const nc=c.center(z),nw=c.width(z),nl=c.level(z)
      // dx/dz below 0.7. The bank wobble moves less than 1.5 m per m.
      assert.ok(Math.abs(nc-pc)<.7*h,`center jumps at ${z} (seed ${seed})`)
      assert.ok(Math.abs(nw-pw)<1.5*h,`width jumps at ${z} (seed ${seed})`)
      // A ledge falls at most 1.2 m over at least 2.6 m.
      assert.ok(nl<=pl+1e-9&&pl-nl<.7*h,`level jumps at ${z} (seed ${seed})`)
      pc=nc;pw=nw;pl=nl
    }
  }
})

test('every section type appears and gradients stay in bounds',()=>{
  const seen=new Set()
  for(const seed of seeds){
    const c=course(seed)
    for(const s of c.sectionsIn(0,length)){
      seen.add(s.type)
      if(s.ledge)assert.ok(s.ledge.h<=1.2&&s.ledge.h>0)
      // Away from any ledge the surface falls less than 10 cm per metre.
      const ledge=s.ledge?.z
      for(let z=s.z0;z<s.z1-10;z+=5){
        if(ledge!==undefined&&Math.abs(z+5-ledge)<10)continue
        const g=(c.level(z)-c.level(z+10))/10
        assert.ok(g>=0&&g<.1,`gradient ${g} at ${z} (seed ${seed})`)
      }
    }
    // The launch and every transition stay in whitewater.
    assert.equal(c.section(0).type,'chute')
    for(let z=0;z<length;z+=2)assert.ok(c.rapids(z)>=.49)
  }
  assert.deepEqual([...seen].sort(),[...sectionTypes].sort())
})

test('the first kilometre has a clear line and room for the hull',()=>{
  for(const seed of seeds){
    const c=course(seed)
    const rocks=c.rocksNear(-20,1020)
    for(let z=0;z<1000;z+=.5){
      assert.ok(2*corridor(z)>.68)
      const w=c.width(z),o=c.offset(z)
      assert.ok(Math.abs(o)<w-1,`line leaves the channel at ${z} (seed ${seed})`)
      assert.ok(Math.abs(c.offset(z+.25)-o)/.25<=lineSlope+1e-6)
    }
    for(const r of rocks){
      // Rocks deep under the surface do not touch the hull.
      if(r.y+r.ry<c.level(r.z)-.45)continue
      const reach=Math.max(r.rx,r.rz)
      for(let z=r.z-reach;z<=r.z+reach;z+=.25)
        assert.ok(Math.abs(r.x-c.line(z))-reach>=corridor(z)-1e-9,`rock at ${r.x.toFixed(1)},${r.z.toFixed(1)} blocks the line (seed ${seed})`)
    }
  }
})

test('difficulty grows without a ceiling as the corridor narrows and closes',()=>{
  assert.equal(corridor(0),2)
  assert.ok(2*corridor(5500)<.68&&corridor(5500)>0)
  assert.ok(corridor(length)<1.5&&corridor(1e4)===0)
  for(let z=1;z<1e15;z*=2){
    assert.ok(difficulty(2*z)>difficulty(z))
    assert.ok(flowGain(2*z)>flowGain(z))
    if(z>1500)assert.ok(difficulty(2*z)-difficulty(z)>.4)
    if(z>1e4)assert.ok(jetScale(flowGain(2*z))>jetScale(flowGain(z)))
  }
})

test('steep technical sections and boulder density keep increasing past 10 km',()=>{
  const rivers=seeds.map(course)
  const technical=new Set(['ledge','garden','narrows'])
  let prior=[0,0,0]
  for(const z of [0,4000,10000,20000]){
    let hard=0,total=0,drop=0,rocks=0
    for(const c of rivers){
      const sections=c.sectionsIn(z,z+1000)
      hard+=sections.filter(s=>technical.has(s.type)).length
      total+=sections.length
      drop+=c.level(z)-c.level(z+1000)
      rocks+=c.rocksNear(z,z+1000).length
    }
    // Compare like-sized stretches across seeds.
    const next=[hard/total,drop,rocks]
    assert.ok(next.every((x,i)=>x>prior[i]),`difficulty at ${z} m`)
    prior=next
  }
})

test('the river stays continuous after 10 km, including after eviction',()=>{
  for(const seed of seeds.slice(0,8)){
    const c=course(seed),reference=course(seed)
    for(let z=0;z<9900;z+=320)c.forgetBefore(z)
    const rocks=c.rocksNear(10000,10512)
    assert.deepEqual(rocks,reference.rocksNear(10000,10512))
    for(let z=10000;z<10512;z+=.25){
      assert.equal(c.line(z),reference.line(z))
      assert.equal(c.level(z),reference.level(z))
      assert.ok(Math.abs(c.center(z+.25)-c.center(z))<.7*.25)
      assert.ok(Math.abs(c.width(z+.25)-c.width(z))<1.5*.25)
      const grade=(c.level(z)-c.level(z+.25))/.25
      assert.ok(grade>=0&&grade<.72)
    }
    assert.deepEqual(c.rocksNear(0,96),reference.rocksNear(0,96))
  }
})

import {createHydro,riverFlow} from './engine/hydro.js'
import {river,collisionRows,rockRow} from './engine/world.js'
import {extent} from './engine/window.js'

test('the hydraulic ring keeps overlapping rows and pressure waves across the wrap',()=>{
  const sim=createHydro()
  sim.update(0,{flow:riverFlow})
  sim.flowHistory()
  const {grid}=sim
  const data=grid.vx
  for(const z of [0,extent,extent*2,10000]){
    sim.advance(z)
    const x=river.line(z)
    sim.disturb(x,z)
    sim.update(.04,{flow:riverFlow})
    const before=sim.sample(x,z,{},true)
    assert.ok(Number.isFinite(before.vz)&&before.depth>0)
    sim.advance(z+48)
    assert.deepEqual(sim.sample(x,z,{},true),before)
    assert.equal(grid.vx,data)
    assert.equal(grid.station(grid.row(z+.5)),z+.5)
    const left=sim.sample(x,z-.00001),right=sim.sample(x,z+.00001)
    for(const k in left)assert.ok(Math.abs(left[k]-right[k])<.002,k)
  }
})

test('collision rows follow the paddler and restart',()=>{
  const rows=collisionRows()
  for(const z of [0,2000,5000,0]){
    for(const rock of river.rocksNear(z,z+100))
      assert.ok(rows.get(Math.floor(rock.z/rockRow)).includes(rock))
  }
})

import {Scene,PerspectiveCamera,Vector3} from 'three'
import {createOrigin,chunk} from './engine/window.js'
import {createGame} from './engine/kayak.js'
import {controls,cruise} from './autopilot.js'
import {buildChunk} from './engine/chunk-worker.js'

test('rebasing the physics hierarchy and draw camera preserves the next stroke',()=>{
  function run(rebase){
    const sim=createHydro(),scene=new Scene(),camera=new PerspectiveCamera(64,16/9)
    const origin=createOrigin(river.level),eye=camera.clone()
    const game=createGame({scene,camera,sim},{controls:()=>controls(cruise)})
    sim.update(0,{flow:riverFlow})
    game.start()
    for(let i=0;i<60;i++){
      sim.update(1/60,{flow:riverFlow})
      game.update(1/60)
      if(rebase&&i===30){
        camera.updateMatrixWorld()
        const view=game.boat.position.clone().applyMatrix4(camera.matrixWorldInverse)
        assert.equal(origin.follow(511.99,scene),false)
        assert.equal(origin.follow(512,scene),true)
        assert.equal(origin.value.z,512)
        assert.ok(origin.value.y<0)
        origin.view(camera,eye)
        const local=game.boat.getWorldPosition(new Vector3()).applyMatrix4(eye.matrixWorldInverse)
        assert.ok(local.distanceTo(view)<1e-10)
      }
    }
    return [game.boat.position,game.boat.quaternion.toArray(),game.blade.face,camera.position,game.speed,game.clock]
  }
  assert.deepEqual(run(true),run(false))
})

test('adjacent worker chunks share terrain normals, water edges and forest cover',()=>{
  const z=chunk*104
  const a=buildChunk(z,true),b=buildChunk(z+chunk,true)
  function edge(data,g,at){
    const {position,normal}=g.attributes,out=[]
    for(let i=0;i<position.array.length;i+=3){
      if(position.array[i+2]!==at)continue
      out.push([position.array[i],position.array[i+1]+data.base.y,
        ...normal?normal.array.slice(i,i+3):[]])
    }
    return out
  }
  for(const data of [a,b]){
    assert.ok(data.crowns.length>0)
    assert.ok(data.meshes.some(g=>g.material==='forest'&&g.index.length>0))
  }
  const left=[a.meshes[0],...a.water],right=[b.meshes[0],...b.water]
  for(let i=0;i<left.length;i++){
    const seam=edge(a,left[i],chunk)
    assert.ok(seam.length>30)
    assert.deepEqual(seam,edge(b,right[i],0))
  }
})

test('the main current stays fast through the launch, bends and connecting chutes',()=>{
  const sim=createHydro(),c=course(1)
  sim.update(0,{flow:riverFlow})
  for(const section of c.sectionsIn(0,1000)){
    let sum=0,count=0
    for(let z=Math.max(0,section.z0);z<section.z1;z+=2){
      sim.advance(z)
      sum+=sim.sample(c.line(z),z,{},true).vz
      count++
    }
    // Local eddies can run backwards, but a whole section must carry the boat.
    assert.ok(sum/count>4,section.type+' at '+section.z0+' averaged '+sum/count+' m/s')
  }
})
