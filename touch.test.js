import test from 'node:test'
import assert from 'node:assert/strict'
import {applyTouch,stick} from './engine/touch.js'

const point=(x=0,y=0)=>({x,y})
function controls(paddle=point(),edge=point()){
  const c={stroke:{left:false,right:false},rudder:{left:false,right:false},
    cruise:false,back:false,lean:0,angle:0,brace:false}
  applyTouch(c,paddle,edge)
  return c
}

test('left stick cruises or backs and turns toward the thumb with either sweep',()=>{
  assert.equal(controls(point(0,-1)).cruise,true)
  assert.equal(controls(point(0,1)).back,true)
  assert.deepEqual(controls(point(-.7,-.7)).stroke,{left:false,right:true})
  assert.deepEqual(controls(point(.7,-.7)).stroke,{left:true,right:false})
  assert.deepEqual(controls(point(-.7,.7)).stroke,{left:true,right:false})
  assert.deepEqual(controls(point(.7,.7)).stroke,{left:false,right:true})
  assert.deepEqual(controls(point(.1,-.1),point(.1,.1)),controls())
})

test('right stick leans with a stroke, plants a rudder on either side, and braces',()=>{
  const cruising=point(0,-1)
  const lean=controls(cruising,point(-.7,0))
  assert.equal(lean.lean,-.7)
  assert.equal(lean.cruise,true)
  for(const x of [-.6,.6]){
    const c=controls(cruising,point(x,-.8))
    assert.deepEqual(c.rudder,{left:x<0,right:x>0})
    assert.equal(c.angle,.8)
    assert.equal(c.lean,x)
    assert.equal(c.cruise,false)
    assert.equal(c.brace,false)
  }
  const brace=controls(cruising,point(.6,.8))
  assert.equal(brace.brace,true)
  assert.equal(brace.lean,.6)
  assert.equal(brace.cruise,false)
  assert.deepEqual(brace.rudder,{left:false,right:false})
  assert.equal(controls(cruising,point(0,-1)).cruise,true)
})

class Base extends EventTarget{
  firstElementChild={style:{transform:''}}
  captured=new Set()
  getBoundingClientRect(){return {left:0,top:0,width:100}}
  hasPointerCapture(id){return this.captured.has(id)}
  setPointerCapture(id){this.captured.add(id)}
  releasePointerCapture(id){this.captured.delete(id)}
  pointer(type,pointerId,clientX=50,clientY=50){
    this.dispatchEvent(Object.assign(new Event(type),{pointerId,clientX,clientY}))
  }
}

test('two sticks track independent pointers and reset when released or cancelled',()=>{
  const window=new EventTarget(),left=new Base(),right=new Base()
  const paddle=stick(left,window),edge=stick(right,window)
  left.pointer('pointerdown',1,50,0)
  right.pointer('pointerdown',2,100,50)
  left.pointer('pointerdown',3,50,100)
  left.pointer('pointermove',3,50,100)
  left.pointer('pointercancel',3)
  assert.deepEqual(paddle,point(0,-1))
  assert.deepEqual(edge,point(1,0))
  assert.equal(left.firstElementChild.style.transform,'translate(0px,-30px)')
  left.pointer('pointerup',1)
  assert.deepEqual(paddle,point())
  assert.deepEqual(edge,point(1,0))
  assert.equal(left.hasPointerCapture(1),false)
  right.pointer('pointercancel',2)
  assert.deepEqual(edge,point())
  assert.equal(right.firstElementChild.style.transform,'')
})

test('lost capture and window blur reset active sticks and allow new contacts',()=>{
  const window=new EventTarget(),left=new Base(),right=new Base()
  const paddle=stick(left,window),edge=stick(right,window)
  left.pointer('pointerdown',1,50,100)
  left.pointer('lostpointercapture',1)
  assert.deepEqual(paddle,point())
  left.pointer('pointerdown',3,50,0)
  right.pointer('pointerdown',2,0,50)
  window.dispatchEvent(new Event('blur'))
  assert.deepEqual(paddle,point())
  assert.deepEqual(edge,point())
  assert.equal(left.hasPointerCapture(3),false)
  assert.equal(right.hasPointerCapture(2),false)
  left.pointer('pointermove',3,50,0)
  assert.deepEqual(paddle,point())
  left.pointer('pointerdown',4,50,0)
  assert.deepEqual(paddle,point(0,-1))
})
