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
  const {autopilot}=await import('./autopilot.js')
  // The same pilot as physics.test.js, on this seed's planned line.
  const pilot=autopilot(river.line),line=river.line
  let game
  game=createGame({scene:new Scene(),camera:new PerspectiveCamera(64,16/9),sim},{controls:()=>pilot(game,sim)})
  game.fitChase();game.start()
  // Give up after 20 s without 2 m of progress, e.g. pinned in an eddy.
  // Report where the paddler left the boat, not where the swim ended.
  let t=0,best=0,since=0,spill=null
  for(;!game.result&&t-since<20;t+=1/60){
    sim.update(1/60,flow);game.update(1/60)
    const {x,z}=game.boat.position
    if(z>best+2){best=z;since=t}
    if(game.ejected&&!spill)spill={x,z}
  }
  const {x,z}=spill??game.boat.position
  console.log(JSON.stringify({seed:+process.env.PILOT_SEED,outcome:game.result?.outcome??'stuck',
    time:+(game.result?.time??t).toFixed(1),z:+z.toFixed(1),offLine:+(x-line(z)).toFixed(2),
    section:river.section(z).type}))
}
