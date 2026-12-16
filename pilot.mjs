// Run the game physics down each seed's planned line and print one JSON
// line per seed: node pilot.mjs [first=1] [last=first] [length=1500]
// Each seed needs its own process, since world.js builds the active course
// from location.search at import time. About 30 s per 1.5 km seed.
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

const [first=1,last=first,length=1500]=process.argv.slice(2).map(Number)
if(process.env.PILOT_SEED===undefined){
  let finished=0
  for(let seed=first;seed<=last;seed++){
    const run=spawnSync(process.execPath,[fileURLToPath(import.meta.url),String(length)],
      {env:{...process.env,PILOT_SEED:String(seed)},encoding:'utf8'})
    process.stdout.write(run.stdout||run.stderr)
    if(run.stdout.includes('"finish"'))finished++
  }
  console.log(`${finished}/${last-first+1} seeds finished`)
}else{
  globalThis.location={search:`?seed=${process.env.PILOT_SEED}&length=${process.argv[2]}`}
  const {Scene,PerspectiveCamera}=await import('three')
  const {createGame}=await import('./engine/kayak.js')
  const {createHydro,riverFlow}=await import('./engine/hydro.js')
  const {river}=await import('./engine/world.js')
  const sim=createHydro(),flow={flow:riverFlow}
  sim.update(0,flow)
  const line=z=>river.center(z)+river.offset(z)
  let game,yaw0=0,error0=null
  // Cross-track PD law: hold the line's direction, and turn toward it in
  // proportion to the offset (rad/m) and to how fast the current sets
  // the hull off it (rad per m/s). Blade input as in physics.test.js.
  const strokes=()=>{
    const {x,z}=game.boat.position,yaw=game.boat.rotation.y
    const turn=(yaw-yaw0)*60;yaw0=yaw
    const e=x-line(z),de=error0===null?0:(e-error0)*60;error0=e
    const want=Math.atan(line(z+1)-line(z))-Math.max(-1.1,Math.min(1.1,.6*e+.8*de))
    const err=Math.atan2(Math.sin(want-yaw),Math.cos(want-yaw))-.35*turn
    return err>.6?{left:-1,right:0}:err<-.6?{left:0,right:-1}:
      err>.15?{left:0,right:1}:err<-.15?{left:1,right:0}:{left:1,right:1}
  }
  game=createGame({scene:new Scene(),camera:new PerspectiveCamera(64,16/9),sim},{strokes})
  game.fitChase();game.start()
  // Give up after 20 s without 2 m of progress, e.g. pinned in an eddy.
  let t=0,best=0,since=0
  for(;!game.result&&t-since<20;t+=1/60){
    sim.update(1/60,flow);game.update(1/60)
    const z=game.boat.position.z
    if(z>best+2){best=z;since=t}
  }
  const {x,z}=game.boat.position
  console.log(JSON.stringify({seed:+process.env.PILOT_SEED,outcome:game.result?.outcome??'stuck',
    time:+(game.result?.time??t).toFixed(1),z:+z.toFixed(1),offLine:+(x-line(z)).toFixed(2),
    section:river.section(z).type}))
}
