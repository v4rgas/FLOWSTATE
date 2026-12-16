import {createSierra} from './engine/sierra.js'
import {applyTouch,stick} from './engine/touch.js'

const canvas=document.querySelector('canvas')
const status=document.querySelector('output')
const keys=new Set(),taps=new Set()
let restart,started=false
const mobile=matchMedia('(any-pointer:coarse)')
function launch(){
  started=true
  document.body.classList.add('started')
}
addEventListener('pointerdown',launch,{once:true})
const paddle=stick(document.getElementById('paddle'),window),edge=stick(document.getElementById('edge'),window)
// A tap shorter than one frame still counts once.
const held=code=>keys.has(code)||taps.has(code)
const axis=(minus,plus)=>held(plus)-held(minus)
// A and D stroke on one side, W cruises on alternate sides and S strokes
// backward, as a reverse sweep with A or D. Q and E hold a stern rudder,
// Up and Down set its angle. Left and Right edge the hull, Space braces.
// A standard gamepad: left stick X leans, LB and RB stroke, LT and RT
// hold the rudders, right stick Y sets their angle, A cruises, B backs
// and X braces.
function pad(){
  const p=[...navigator.getGamepads?.()??[]].find(p=>p?.mapping==='standard')
  if(!p)return null
  const b=i=>p.buttons[i]?.value>.3,dead=v=>Math.abs(v)>.15?v:0
  return {stroke:{left:b(4),right:b(5)},cruise:b(0),back:b(1),rudder:{left:b(6),right:b(7)},
    angle:-dead(p.axes[3]??0),lean:dead(p.axes[0]??0),brace:b(2)}
}
const input={
  index:3,
  controls(){
    const c={
      stroke:{left:held('KeyA'),right:held('KeyD')},
      cruise:held('KeyW'),back:held('KeyS'),
      rudder:{left:held('KeyQ'),right:held('KeyE')},
      angle:axis('ArrowDown','ArrowUp'),lean:axis('ArrowLeft','ArrowRight'),
      brace:held('Space')
    }
    applyTouch(c,paddle,edge)
    taps.clear()
    const g=pad()
    if(g){
      for(const k of ['left','right']){
        c.stroke[k]||=g.stroke[k]
        c.rudder[k]||=g.rudder[k]
      }
      for(const k of ['cruise','back','brace'])c[k]||=g[k]
      c.angle=Math.max(-1,Math.min(1,c.angle+g.angle))
      c.lean=Math.max(-1,Math.min(1,c.lean+g.lean))
    }
    return c
  }
}
const playing=new Set(['ArrowUp','ArrowDown','ArrowLeft','ArrowRight','Space'])
addEventListener('keydown',e=>{
  if(!started)launch()
  else if(e.code==='KeyR'&&!e.repeat)restart?.()
  keys.add(e.code);taps.add(e.code)
  if(playing.has(e.code))e.preventDefault()
})

addEventListener('keyup',e=>keys.delete(e.code))
addEventListener('blur',()=>keys.clear())

function fail(error){
  status.hidden=false
  status.textContent=error.message
  console.error(error)
}

async function start(){
  const stage=await createSierra(canvas,input,{
    progress(n){status.textContent=Math.round(100*n)+'%'}
  })
  const {game}=stage
  document.body.classList.add('ready')
  restart=stage.restart
  canvas.addEventListener('pointerdown',()=>{if(game.result)restart()})
  status.textContent=mobile.matches?'Toca para empezar':'Pulsa cualquier tecla'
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
    document.body.classList.toggle('spill',game.ejected)
    const text=result?(mobile.matches?'Toca para reintentar':'R para reintentar'):game.ejected?'':`${time(clock)}   ${Math.max(0,Math.floor(game.boat.position.z))} m`
    if(status.textContent!==text)status.textContent=text
  }
  let last=performance.now()
  function draw(now){
    try{
      if(!started&&Array.from(navigator.getGamepads?.()??[]).some(p=>p?.buttons.some(b=>b.pressed)))launch()
      stage.frame((now-last)/1000,started)
      if(started)report()
      last=now
      requestAnimationFrame(draw)
    }catch(error){fail(error)}
  }
  requestAnimationFrame(draw)
}
start().catch(fail)
