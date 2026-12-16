import test from 'node:test'
import assert from 'node:assert/strict'
import {course,corridor,lineSlope,sectionTypes} from './engine/world.js'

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
    // The first 30 m are a calm pool.
    assert.equal(c.section(0).type,'pool')
    assert.ok(c.rapids(0)<.1)
  }
  assert.deepEqual([...seen].sort(),[...sectionTypes].sort())
})

test('the planned line stays in the channel, turns gently and no boulder blocks it',()=>{
  for(const seed of seeds){
    const c=course(seed)
    const rocks=c.rocksNear(-20,length+20)
    for(let z=0;z<length;z+=.5){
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

test('the corridor narrows and the river gets rockier downstream',()=>{
  assert.equal(corridor(0),2)
  assert.ok(corridor(length)<1.5&&corridor(1e6)>.89)
  let early=0,late=0
  for(const seed of seeds){
    const c=course(seed)
    early+=c.rocksNear(0,500).length
    late+=c.rocksNear(1000,1500).length
  }
  assert.ok(late>early)
})

test('the river stays continuous and runnable after 10 km, including after eviction',()=>{
  for(const seed of seeds.slice(0,8)){
    const c=course(seed),reference=course(seed)
    for(let z=0;z<9900;z+=320)c.forgetBefore(z)
    const rocks=c.rocksNear(10000,10512)
    assert.deepEqual(rocks,reference.rocksNear(10000,10512))
    for(let z=10000;z<10512;z+=.25){
      assert.equal(c.line(z),reference.line(z))
      assert.equal(c.level(z),reference.level(z))
      assert.ok(corridor(z)>=.9&&Math.abs(c.offset(z))+corridor(z)<c.width(z))
      assert.ok(Math.abs(c.center(z+.25)-c.center(z))<.7*.25)
      assert.ok(Math.abs(c.width(z+.25)-c.width(z))<1.5*.25)
      const grade=(c.level(z)-c.level(z+.25))/.25
      assert.ok(grade>=0&&grade<.72)
    }
    for(const r of rocks){
      if(r.y+r.ry<c.level(r.z)-.45)continue
      const radius=Math.max(r.rx,r.rz)
      for(let z=r.z-radius;z<=r.z+radius;z+=.25)
        assert.ok(Math.abs(r.x-c.line(z))-radius>=corridor(z))
    }
    assert.deepEqual(c.rocksNear(0,96),reference.rocksNear(0,96))
  }
})
