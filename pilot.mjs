// Measure how far the pilot survives on each seed's planned line.
// node pilot.mjs [first=1] [last=first] [distanceLimit]
// Each seed needs its own process because world.js reads the seed on import.
import {spawnSync} from 'node:child_process'
import {fileURLToPath} from 'node:url'

if(process.env.PILOT_SEED===undefined){
  const [first=1,last=first,limit=Infinity]=process.argv.slice(2).map(Number)
  const distances=[]
  let failures=0,limited=0
  for(let seed=first;seed<=last;seed++){
    const run=spawnSync(process.execPath,[fileURLToPath(import.meta.url),String(limit)],
      {env:{...process.env,PILOT_SEED:String(seed)},encoding:'utf8'})
    if(run.stderr)process.stderr.write(run.stderr)
    if(run.error||run.status!==0){
      const failure=run.error?.message??(run.signal?`signal ${run.signal}`:`exit status ${run.status}`)
      console.error(`Seed ${seed} failed: ${failure}`)
      failures++
      continue
    }
    let report
    try{
      report=JSON.parse(run.stdout)
      if(report.seed!==seed||!Number.isFinite(report.z))throw new Error('unexpected seed or distance')
    }catch(error){
      console.error(`Seed ${seed} returned an invalid report: ${error.message}`)
      failures++
      continue
    }
    process.stdout.write(run.stdout)
    distances.push(report.z)
    if(report.outcome==='limit')limited++
  }
  if(distances.length){
    distances.sort((a,b)=>a-b)
    const mid=(distances.length-1)/2
    const median=(distances[Math.floor(mid)]+distances[Math.ceil(mid)])/2
    console.log(`Survival distance across ${distances.length} seeds: median ${median.toFixed(1)} m, range ${distances[0]}–${distances.at(-1)} m${limited?` (${limited} reached the distance limit)`:''}`)
  }
  if(failures)process.exitCode=1
}else{
  const seed=Number(process.env.PILOT_SEED),limit=Number(process.argv[2]??Infinity)
  globalThis.location={search:`?seed=${seed}`}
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
  // Stop at a spill, a distance limit, or after 20 s without 2 m of progress.
  let t=0,best=0,since=0
  while(!game.ejected&&game.boat.position.z<limit&&t-since<20){
    sim.update(1/60,flow);game.update(1/60)
    t+=1/60
    const {z}=game.boat.position
    if(z>best+2){best=z;since=t}
  }
  const {x,z}=game.boat.position
  while(game.ejected&&!game.result){
    sim.update(1/60,flow);game.update(1/60)
  }
  console.log(JSON.stringify({seed,outcome:game.result?.outcome??(z>=limit?'limit':'stuck'),
    time:+t.toFixed(1),z:+z.toFixed(1),offLine:+(x-line(z)).toFixed(2),
    section:river.section(z).type}))
}
