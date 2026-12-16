import {Group} from '../node_modules/three/build/three.module.js'
import {river,level} from './world.js'
import {chunk,chunkBase} from './window.js'
import {createHydro} from './hydro.js'
import {makeLandscapeChunk} from './landscape.js'
import {makeForestChunk} from './forest.js'
import {makeWaterChunk} from './water.js'
import {prepareSpans} from './cull.js'

// The bed shader reads the same sediment mix as the flow solver. This
// worker's copy only advances on chunk requests and never ticks.
let sim
function pack(g){
  const attributes={}
  for(const [name,a] of Object.entries(g.attributes)){
    attributes[name]={array:a.array,itemSize:a.itemSize,normalized:a.normalized}
  }
  return {attributes,index:g.index.array,metadata:g.userData,sphere:g.boundingSphere}
}

export function buildChunk(z,low){
  sim??=createHydro(z)
  sim.advance(z)
  const base=chunkBase(z,level),group=new Group()
  const rocks=river.rocksNear(z-10,z+chunk+10)
  const surface=makeLandscapeChunk(group,sim,low,base,rocks)
  const crowns=makeForestChunk(group,low,base,rocks,surface)
  const meshes=group.children.map(({name,material,geometry:g,castShadow,receiveShadow})=>{
    g.userData.spans=prepareSpans(g,material==='forest')
    delete g.userData.bedSpans
    return {name,material,castShadow,receiveShadow,...pack(g)}
  })
  return {base,crowns,meshes,water:makeWaterChunk(base,low).map(pack)}
}

if(typeof self!=='undefined')self.onmessage=({data:{z,low}})=>{
  const result=buildChunk(z,low)
  const transfer=new Set([result.crowns.buffer])
  for(const g of [...result.meshes,...result.water]){
    transfer.add(g.index.buffer)
    for(const a of Object.values(g.attributes))transfer.add(a.array.buffer)
    const spans=g.metadata.spans
    if(spans){
      transfer.add(spans.boxes.buffer)
      transfer.add(spans.offsets.buffer)
      for(const level of spans.levels??[])transfer.add(level.buffer)
    }
  }
  self.postMessage(result,[...transfer])
}
