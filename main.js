import {createSierra} from './engine/sierra.js'

const canvas=document.querySelector('canvas')
const status=document.querySelector('output')
const keys=new Set()
let restart
const held=(a,b)=>keys.has(a)||keys.has(b)
// A and D pull on the left and right blade. W paddles both sides and S
// back-paddles, on one side when combined with A or D.
const input={
  index:3,
  strokes(){
    const left=held('KeyA','ArrowLeft'),right=held('KeyD','ArrowRight')
    const both=held('KeyW','ArrowUp'),back=held('KeyS','ArrowDown')
    const direction=back?-1:1,either=both||back
    return {
      left:left||either&&!right?direction:0,
      right:right||either&&!left?direction:0
    }
  }
}
addEventListener('keydown',e=>keys.add(e.code))
// R puts the boat back at the head of the run.
addEventListener('keydown',e=>{if(e.code==='KeyR'&&!e.repeat)restart?.()})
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
  restart=stage.restart
  // Debug only: ?debug exposes the game for scripted checks.
  if(new URLSearchParams(location.search).has('debug'))globalThis.debugGame=game
  addEventListener('resize',stage.resize)
  canvas.onpointerdown=e=>canvas.setPointerCapture(e.pointerId)
  canvas.onpointermove=e=>{
    if(canvas.hasPointerCapture(e.pointerId))game.orbit(e.movementX,e.movementY)
  }
  canvas.onlostpointercapture=()=>game.releaseOrbit()
  canvas.onwheel=e=>game.zoom(e.deltaY)
  // The run clock while descending, then one line with the outcome.
  status.hidden=false
  const time=t=>`${Math.floor(t/60)}:${(t%60).toFixed(1).padStart(4,'0')}`
  function report(){
    const {result,clock}=game
    const text=!result?time(clock):result.outcome==='finish'?
      `Fin del tramo en ${time(result.time)}. R para bajar de nuevo.`:
      'Te caíste. R para reintentar.'
    if(status.textContent!==text)status.textContent=text
  }
  let last=performance.now()
  function draw(now){
    try{
      stage.frame((now-last)/1000)
      report()
      last=now
      requestAnimationFrame(draw)
    }catch(error){fail(error)}
  }
  requestAnimationFrame(draw)
}
start().catch(fail)
