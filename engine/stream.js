import * as T from '../node_modules/three/build/three.module.js'
import {river} from './world.js'
import {chunk,chunkCount,chunkStart,wrap} from './window.js'
import {installSpanCulling} from './cull.js'

// Keep GPU buffers at their high water mark. Three does not resize an
// uploaded attribute, so grow a slot only when a denser patch needs it.
function refill(pool,key,source){
  let g=pool.get(key)
  const {index,attributes,metadata,sphere}=source
  if(g&&(g.index.array.length<index.length||g.index.array.constructor!==index.constructor||
         g.attributes.position.array.length<attributes.position.array.length)){
    g.dispose()
    g=null
  }
  function copy(a,array,size=1,normalized=false){
    if(!a){
      const capacity=Math.ceil(array.length/size*1.15)*size
      a=new T.BufferAttribute(new array.constructor(capacity),size,normalized)
    }
    a.array.set(array)
    a.count=array.length/size
    a.clearUpdateRanges()
    a.addUpdateRange(0,array.length)
    a.needsUpdate=true
    return a
  }
  g??=new T.BufferGeometry()
  g.setIndex(copy(g.index,index))
  for(const [name,a] of Object.entries(attributes))
    g.setAttribute(name,copy(g.attributes[name],a.array,a.itemSize,a.normalized))
  g.userData=metadata
  g.boundingSphere=sphere?new T.Sphere(new T.Vector3().copy(sphere.center),sphere.radius):null
  g.setDrawRange(0,index.length)
  pool.set(key,g)
  return g
}

export function streamValley(ctx){
  const url=new URL('./chunk-worker.js',import.meta.url)
  url.searchParams.set('seed',river.seed)
  const worker=new Worker(url,{type:'module'})
  const {low}=ctx
  // The last retired slot stays ready for a reversal. The other spare
  // uploads one mesh per frame while the boat traverses the prior chunk.
  const slots=Array.from({length:chunkCount+2},()=>({pool:new Map(),meshes:[]}))
  const slot=z=>slots[wrap(z/chunk,slots.length)]
  const warm=new T.Mesh()
  warm.frustumCulled=false
  const pending=new Map()
  let first,failed
  worker.onerror=e=>{
    failed=Error(e.message||'Could not build the valley')
    for(const request of pending.values())request.reject(failed)
  }
  worker.onmessage=({data})=>{
    const request=pending.get(data.base.z)
    if(request){request.data=data;request.resolve(data)}
  }
  function request(z){
    if(!pending.has(z)){
      const job=Promise.withResolvers()
      job.promise.catch(()=>{})
      pending.set(z,job)
      worker.postMessage({z,low})
    }
    return pending.get(z)
  }
  function retire(s){
    s.detach?.()
    for(const mesh of s.meshes)mesh.removeFromParent()
    s.detach=null
  }
  function *prepare({base,crowns,meshes,water:surface}){
    const {landscape,forest}=ctx
    const s=slot(base.z)
    s.z=null
    s.meshes.length=0
    s.crowns=crowns
    s.base=base
    const used=new Map()
    for(const source of meshes){
      const {material,name,castShadow,receiveShadow}=source
      const index=used.get(name)??0
      used.set(name,index+1)
      const g=refill(s.pool,name+index,source)
      const trees=material==='forest'
      const mesh=new T.Mesh(g,trees?forest.material:landscape.materials[material])
      mesh.position.copy(base)
      mesh.name=name
      mesh.castShadow=castShadow
      mesh.receiveShadow=receiveShadow
      if(trees&&low)mesh.onBeforeShadow=forest.foliageShadow
      s.meshes.push(mesh)
      yield g
    }
    installSpanCulling({children:s.meshes})
    s.surface=[]
    for(const [i,source] of surface.entries()){
      const g=refill(s.pool,'water'+i,source)
      s.surface.push(g)
      yield g
    }
    s.z=base.z
    pending.delete(base.z)
  }
  function attach(s){
    const {landscape,forest,water}=ctx
    for(const mesh of s.meshes){
      const parent=mesh.material===forest.material?forest.group:landscape.group
      parent.add(mesh)
    }
    s.detach=water.attach(s.base,s.surface)
  }
  function skyline(){
    const {forest}=ctx
    forest.crowns.length=0
    for(const s of slots)if(s.detach)forest.crowns.push(...s.crowns)
  }
  function prefetch(){
    const ahead=first+chunkCount*chunk,back=first-chunk
    for(const z of pending.keys())if(z!==ahead&&z!==back)pending.delete(z)
    if(slot(ahead).z!==ahead)request(ahead)
    if(first>chunkStart(0)&&slot(back).z!==back)request(back)
  }
  function endUpload(){
    if(!warm.parent)return
    warm.removeFromParent()
    warm.geometry.setDrawRange(0,warm.geometry.index.count)
  }
  async function seek(z){
    endUpload()
    first=chunkStart(z)
    for(const z of pending.keys())if(z<first||z>=first+chunkCount*chunk)pending.delete(z)
    for(const s of slots)retire(s)
    const jobs=[]
    for(let i=0;i<chunkCount;i++){
      const begin=first+i*chunk
      if(slot(begin).z!==begin)jobs.push(request(begin).promise.then(data=>{
        const build=prepare(data)
        while(!build.next().done){}
      }))
    }
    await Promise.all(jobs)
    for(let i=0;i<chunkCount;i++)attach(slot(first+i*chunk))
    skyline()
    prefetch()
  }
  function update(z){
    if(failed)throw failed
    endUpload()
    for(const job of pending.values()){
      if(!job.data)continue
      job.build??=prepare(job.data)
      const {value:g,done}=job.build.next()
      if(done)continue
      // A zero-count draw registers the attributes with Three without
      // exposing half a valley or issuing a triangle.
      warm.geometry=g
      g.setDrawRange(0,0)
      ctx.landscape.group.add(warm)
      break
    }
    const next=chunkStart(z)
    if(next===first)return
    const step=Math.sign(next-first)*chunk
    const begin=step>0?first+chunkCount*chunk:first-chunk
    const s=slot(begin)
    if(s.z!==begin)return
    retire(slot(step>0?first:first+(chunkCount-1)*chunk))
    attach(s)
    first+=step
    skyline()
    prefetch()
  }
  // Build the first bank while the main thread prepares the hydraulics,
  // materials and textures. Only seek() needs those resources ready.
  for(let i=0;i<chunkCount;i++)request(chunkStart(0)+i*chunk)
  return {seek,update,dispose(){worker.terminate()}}
}
