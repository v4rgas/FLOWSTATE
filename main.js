import {createSierra} from './engine/sierra.js'

const canvas=document.querySelector('canvas')
const status=document.querySelector('output')
const keys=new Set()
const held=(a,b)=>Number(keys.has(a)||keys.has(b))
const input={
  index:3,
  axis:()=>held('KeyD','ArrowRight')-held('KeyA','ArrowLeft'),
  accelerate:()=>held('KeyW','ArrowUp')-held('KeyS','ArrowDown')
}
addEventListener('keydown',e=>keys.add(e.code))
addEventListener('keyup',e=>keys.delete(e.code))
addEventListener('blur',()=>keys.clear())

function fail(error){
  status.hidden=false
  status.textContent=error.message
  console.error(error)
}

async function start(){
  const stage=await createSierra(canvas,input,{
    progress(_,label){status.textContent=label}
  })
  const {game}=stage
  status.hidden=true
  addEventListener('resize',stage.resize)
  canvas.onpointerdown=e=>canvas.setPointerCapture(e.pointerId)
  canvas.onpointermove=e=>{
    if(canvas.hasPointerCapture(e.pointerId))game.orbit(e.movementX,e.movementY)
  }
  canvas.onlostpointercapture=()=>game.releaseOrbit()
  canvas.onwheel=e=>game.zoom(e.deltaY)
  let last=performance.now()
  function draw(now){
    try{
      stage.frame((now-last)/1000)
      last=now
      requestAnimationFrame(draw)
    }catch(error){fail(error)}
  }
  requestAnimationFrame(draw)
}
start().catch(fail)
