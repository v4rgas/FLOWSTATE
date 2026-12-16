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
  const {landscape,forest,water,low}=ctx
  const slots=Array.from({length:chunkCount},()=>({pool:new Map(),meshes:[]}))
  const slot=z=>slots[wrap(z/chunk,chunkCount)]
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
      pending.set(z,job)
      worker.postMessage({z,low})
    }
    return pending.get(z)
  }
  function install({base,crowns,meshes,water:surface}){
    const s=slot(base.z)
    pending.delete(base.z)
    s.detach?.()
    for(const mesh of s.meshes)mesh.removeFromParent()
    s.meshes.length=0
    s.z=base.z
    s.crowns=crowns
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
      const parent=trees?forest.group:landscape.group
      parent.add(mesh)
      s.meshes.push(mesh)
    }
    installSpanCulling({children:s.meshes})
    s.detach=water.attach(base,surface.map((source,i)=>refill(s.pool,'water'+i,source)))
    forest.crowns.length=0
    for(const item of slots)if(item.crowns)forest.crowns.push(...item.crowns)
  }
  function prefetch(){
    request(first+chunkCount*chunk)
    if(first>chunkStart(0))request(first-chunk)
  }
  async function seek(z){
    first=chunkStart(z)
    pending.clear()
    const jobs=[]
    for(let i=0;i<chunkCount;i++){
      const begin=first+i*chunk
      if(slot(begin).z!==begin)jobs.push(request(begin).promise.then(install))
    }
    await Promise.all(jobs)
    prefetch()
  }
  function update(z){
    if(failed)throw failed
    const next=chunkStart(z)
    if(next===first)return
    const step=Math.sign(next-first)*chunk
    const begin=step>0?first+chunkCount*chunk:first-chunk
    const job=request(begin)
    if(!job.data)return
    install(job.data)
    first+=step
    pending.clear()
    prefetch()
  }
  return {seek,update,dispose(){worker.terminate()}}
}
