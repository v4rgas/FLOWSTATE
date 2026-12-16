import * as T from '../node_modules/three/build/three.module.js';
import {createStage} from './stage.js';
import {createHydro,riverFlow} from './hydro.js';
import {createLandscape} from './landscape.js';
import {createForest} from './forest.js';
import {createAquatic} from './aquatic.js';
import {createWater} from './water.js';
import {createGame} from './kayak.js';
import {createEffects} from './effects.js';
import {setMedium} from './waterline.js';
const nextTask=()=>new Promise(resolve=>setTimeout(resolve,0));
// Do not queue multiple full-world passes while the first shaders are
// compiling. Give the browser time to present each warm-up frame and let
// the host process its controls. Never block in a synchronous GPU wait.
async function finishWarmFrame(gl,signal){
  const fence=gl.fenceSync(gl.SYNC_GPU_COMMANDS_COMPLETE,0);
  if(!fence)return !gl.isContextLost();
  // The browser may replace the context while a warm-up draw is in
  // flight. A sync object is only valid on the context that issued it.
  let lost=false;
  const cancel=()=>{lost=true};
  gl.canvas.addEventListener('webglcontextlost',cancel);
  gl.flush();
  try{
    while(!signal?.aborted&&!lost&&!gl.isContextLost()&&gl.clientWaitSync(fence,0,0)===gl.TIMEOUT_EXPIRED){
      await new Promise(resolve=>setTimeout(resolve,16));
    }
    return !lost&&!gl.isContextLost();
  }finally{
    gl.canvas.removeEventListener('webglcontextlost',cancel);
    if(!lost&&!gl.isContextLost())gl.deleteSync(fence);
  }
}
export async function createSierra(canvas,input,{progress=()=>{},worker=true,canDraw=()=>true,signal}={}){
  function check(){if(signal?.aborted)throw new DOMException('Stopped','AbortError')}
  const report=async (n,label)=>{check();progress(n,label);await nextTask();check()};
  await report(.05,'Setting up WebGL');
  const ctx=createStage(canvas);
  const {camera,renderer}=ctx;
  function dispose(){
    ctx.sim?.background(null);
    ctx.detach();

    renderer.dispose();
    if(!renderer.getContext().isContextLost())renderer.forceContextLoss();
  }
  signal?.addEventListener('abort',dispose,{once:true});
  // WebGL shader failures otherwise surface as a blank scene. Let the
  // player keep the current scene in the lightweight renderer instead.
  let shaderFailure=false;
  renderer.debug.onShaderError=()=>{shaderFailure=true};
  const motion=matchMedia('(prefers-reduced-motion: reduce)');
  ctx.reducedMotion=motion.matches;
  const params=ctx.params={flow:riverFlow,speed:1,sediment:1,fromLake:true,wind:.5,weather:'evening',
    view:'natural',erosion:true,paused:false,blur:motion.matches?0:.49,drops:!motion.matches,
    warm:1,noon:0,storm:0,haze:1,clarity:1,polar:false};
  // warm: a low golden sun ahead of the paddler for the whole descent.
  // The chase camera looks down the river into it, so spray and wave
  // crests are backlit and boulders cast long shadows back up the river.

  // Start one loading batch before yielding between construction stages.
  // Otherwise the first group of maps can finish before the next is queued.
  const assets=ctx.assets=new T.LoadingManager();
  const missing=[];
  const loaded=new Promise(resolve=>{assets.onLoad=resolve});
  assets.onError=path=>missing.push(path);
  assets.itemStart('scene');
  await report(.12,'Mapping the channel');
  const sim=ctx.sim=createHydro({narrows:'table'});

  if(worker && typeof Worker!=='undefined'){
    sim.background(new Worker(new URL('./bed.worker.js',import.meta.url),{type:'module'}))
  }
  const nav=ctx.nav=input
  await report(.22,'Growing the valley');
  ctx.landscape=createLandscape(ctx);
  await report(.28,'Planting the pines');
  ctx.forest=createForest(ctx);
  ctx.aquatic=createAquatic(ctx);
  ctx.landscape.group.add(ctx.aquatic.group);
  await report(.36,'Preparing the water');
  ctx.water=createWater(ctx);
  const game=ctx.game=createGame(ctx,nav);
  ctx.effects=createEffects(ctx);
  assets.itemEnd('scene');
  await loaded;check();
  if(missing.length)throw Error('Could not load '+missing.join(', '));

  const start=()=>{
    game.fitChase()
    game.start()
    ctx.water.clearStones()
    ctx.water.clearFoam?.()
    ctx.invalidate(true)
  }
  let time=0
  function frame(seconds){
    check()
    const dt=Math.min(.08,Math.max(0,seconds))
    if(dt>0)ctx.measure(dt*1000)
    time+=dt
    sim.update(dt,params)
    ctx.landscape.update(dt,time)
    game.update(dt)
    ctx.forest.update(dt,time)
    ctx.aquatic.update(dt,time)
    setMedium(ctx,dt)
    ctx.water.update(dt,time)
    ctx.effects.update(dt,time)
    ctx.draw(ctx,time)
    if(shaderFailure)throw Error('Water shader compilation failed')
  }
  // Compile into the linear terrain target to match the water pass.
  // would compile a second, unused set of output transforms.
  start();
  // A GPU handoff can happen during texture decoding or any progress
  // callback. Never allocate render targets on a lost context. Three
  // replaces its GL property maps when the context comes back.
  async function waitForGraphics(){
    while(renderer.getContext().isContextLost()||!canDraw()){
      check();await new Promise(resolve=>setTimeout(resolve,100));
    }
  }
  for(const [group,fraction,label] of [
    [ctx.landscape.group,.45,'Shading granite'],
    [ctx.forest.group,.56,'Lighting the forest'],
    [ctx.water.group,.67,'Compiling reflections']
  ]){
    await report(fraction,label);
    await waitForGraphics();
    const oldTarget=renderer.getRenderTarget();
    try{
      renderer.setRenderTarget(ctx.refraction);
      if(renderer.extensions.has('KHR_parallel_shader_compile')){
        await renderer.compileAsync(group,camera,ctx.scene);
      }else{
        renderer.compile(group,camera,ctx.scene);
      }
    }finally{renderer.setRenderTarget(oldTarget)}
  }
  // One visible frame. Drawing the whole valley for four viewpoints
  // before accepting any input used to rebuild the targets repeatedly.
  await report(.81,'Lighting the lake');
  for(;;){
    await waitForGraphics();
    check();
    start();
    frame(.016);
    await report(.91,'Finishing the reflections');
    if(await finishWarmFrame(renderer.getContext(),signal))break;
    await waitForGraphics();
    ctx.water.invalidate();
    ctx.resize();
  }
  check();

  return {frame,game,dispose,restart:start,resize(){ctx.resize();game.fitChase();ctx.invalidate(true)}}
}
