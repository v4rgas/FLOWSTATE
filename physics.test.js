import test from 'node:test'
import assert from 'node:assert/strict'
import {createKayak} from './physics.js'

function run(axis,drive){
  const boat=createKayak(()=>0)
  for(let i=0;i<240;i++)boat.step(1/120,axis,drive)
  return boat.state
}
test('braking and faster strokes bracket cruise',()=>{
  assert.ok(run(0,-1).speed<.3)
  assert.ok(run(0,0).speed>3)
  assert.ok(run(0,1).speed>5)
})
test('left and right mirror each other',()=>{
  const left=run(-1,0),right=run(1,0)
  assert.ok(left.x>0)
  assert.equal(left.x,-right.x)
  assert.equal(left.z,right.z)
})
test('flat water maintains draft and level pitch',()=>{
  const boat=run(0,0)
  assert.equal(boat.y,-.016)
  assert.equal(boat.pitch,0)
})
