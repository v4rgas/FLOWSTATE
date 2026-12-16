// node --expose-gc endurance.mjs
// Count the actual hydraulic ticks, including any concurrent pressure
// wave steps. Sample live memory between frames, outside the timer.
const seed=53
globalThis.location={search:'?seed='+seed}
const {Scene,PerspectiveCamera}=await import('three')
const {createGame}=await import('./engine/kayak.js')
const {createHydro,riverFlow}=await import('./engine/hydro.js')
const {river}=await import('./engine/world.js')
const {autopilot}=await import('./autopilot.js')
// Three 15 m gates on seed 53. Move the pilot's aim a few metres to
// clear obstacles. The course, boat, controls and time step are stock.
const route=[[1812,2],[2615,-.75],[2880,-1]]
const line=z=>route.reduce((x,[start,delta])=>x+(z>=start&&z<start+15?delta:0),river.line(z))
const sim=createHydro(),flow={flow:riverFlow},pilot=autopilot(line)
sim.update(0,flow)
const game=createGame({scene:new Scene(),camera:new PerspectiveCamera(64,16/9),sim},
  {controls:()=>pilot(game,sim)})
game.fitChase()
game.start()
let next=500,best=0,since=0
const ticks=[],bands=[]
while(!game.ejected&&game.clock-since<20){
  const revision=sim.flowRevision,start=performance.now()
  sim.update(1/60,flow)
  if(revision!==sim.flowRevision)ticks.push(performance.now()-start)
  game.update(1/60)
  const z=game.boat.position.z
  if(z>best+2){best=z;since=game.clock}
  if(z>=next){
    globalThis.gc?.()
    const {heapUsed,arrayBuffers,rss}=process.memoryUsage()
    const mb=n=>+(n/1048576).toFixed(2)
    ticks.sort((a,b)=>a-b)
    bands.push({metres:next,mean:+(ticks.reduce((a,b)=>a+b,0)/ticks.length).toFixed(3),
      p95:+ticks[Math.floor(ticks.length*.95)].toFixed(3),heap:mb(heapUsed),buffers:mb(arrayBuffers),rss:mb(rss)})
    ticks.length=0
    next+=500
  }
}
const z=game.boat.position.z
while(game.ejected&&!game.result){
  sim.update(1/60,flow)
  game.update(1/60)
}
console.table(bands)
console.log({seed,z,outcome:game.result?.outcome??'stuck'})
