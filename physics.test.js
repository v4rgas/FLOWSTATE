import test from 'node:test'
import assert from 'node:assert/strict'
import {Scene,PerspectiveCamera} from 'three'
import {createGame} from './engine/kayak.js'
import {createHydro} from './engine/hydro.js'

function run(axis,drive){
  const camera=new PerspectiveCamera(64,16/9)
  const sim=createHydro()
  const game=createGame({scene:new Scene(),camera,sim},{axis:()=>axis,accelerate:()=>drive})
  game.fitChase()
  game.startLake()
  const catches=new Set()
  for(let i=0;i<120;i++){
    game.update(1/60)
    if(game.blade.wet>.5)catches.add(game.blade.side)
  }
  return {game,camera,catches}
}

test('brake, cruise and paddle have distinct speeds',()=>{
  assert.ok(run(0,-1).game.speed<.3)
  const cruise=run(0,0).game.speed
  assert.ok(cruise>3 && cruise<4)
  assert.ok(run(0,1).game.speed>5)
})
test('steering turns in opposite directions',()=>{
  assert.ok(run(-1,0).game.boat.rotation.y>0)
  assert.ok(run(1,0).game.boat.rotation.y<0)
})
test('both blades enter the water and the chase camera follows the hull',()=>{
  const {catches,game,camera}=run(0,0)
  assert.deepEqual(catches,new Set([-1,1]))
  assert.ok(game.boat.position.z>166.8)
  assert.ok(camera.position.z<game.boat.position.z)
  assert.ok(camera.position.distanceTo(game.boat.position)<7)
})
