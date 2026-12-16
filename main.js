import * as T from './node_modules/three/build/three.module.js'
import {createKayak,water} from './physics.js'

const renderer=new T.WebGLRenderer({antialias:true})
document.body.append(renderer.domElement)
const scene=new T.Scene(), camera=new T.PerspectiveCamera(48,1,.06,90)
scene.background=new T.Color(0xd5edf2)
scene.fog=new T.FogExp2(scene.background,.047)
const sun=new T.DirectionalLight(0xffefce,2.4)
sun.position.set(4,6,8)
scene.add(sun,new T.HemisphereLight(0xe8faff,0x84a4ae,1.8))
function resize(){
  renderer.setSize(innerWidth,innerHeight)
  camera.aspect=innerWidth/innerHeight
  camera.updateProjectionMatrix()
}
resize()
addEventListener('resize',resize)

const grid=new T.PlaneGeometry(96,96,240,240).rotateX(-Math.PI/2)
const lake=new T.Mesh(grid,new T.MeshPhongMaterial({color:0x087886,specular:0xb2eded,shininess:65}))
scene.add(lake)
const hull=new T.Group()
scene.add(hull)
const dark=0x182431,orange=0xff5716
function oval(parent,color,x,y,z,w,h,d){
  const mesh=new T.Mesh(new T.SphereGeometry(1,32,20),new T.MeshStandardMaterial({color}))
  mesh.position.set(x,y,z)
  mesh.scale.set(w,h,d)
  parent.add(mesh)
  return mesh
}
const shell=oval(hull,orange,0,.025,0,.39,.21,1.82)
const vertices=shell.geometry.attributes.position
for(let i=0;i<vertices.count;i++){
  const z=vertices.getZ(i)
  vertices.setX(i,vertices.getX(i)*(1-.65*z*z))
  vertices.setY(i,vertices.getY(i)+.72*z**4)
}
shell.geometry.computeVertexNormals()
oval(hull,dark,0,.205,0,.31,.064,.56)
const torso=oval(hull,0xffb626,0,.465,-.12,.215,.32,.15)
oval(hull,dark,0,.79,-.08,.127,.155,.13)
oval(hull,0xf2eee2,0,.863,-.08,.146,.115,.148)
const paddle=new T.Group()
hull.add(paddle)
const up=new T.Vector3(0,1,0),axis=new T.Vector3()
function rod(radius){
  const part=new T.Mesh(new T.CylinderGeometry(radius,radius,1,12),new T.MeshStandardMaterial({color:dark}))
  hull.add(part)
  return part
}
function connect(part,a,b){
  part.position.lerpVectors(a,b,.5)
  part.scale.y=a.distanceTo(b)
  part.quaternion.setFromUnitVectors(up,new T.Vector3().subVectors(b,a).normalize())
}
const shaft=rod(.016)
const arms=[-1,1].map(side=>{
  oval(paddle,orange,0,side*.963,0,.087,.243,.024)
  return {side,upper:rod(.059),lower:rod(.046)}
})
function animate(phase){
  const s=Math.sin(phase),c=Math.cos(phase),drive=s*s,reach=2*s*c
  torso.rotation.y=.377*Math.cos(phase-.16)
  paddle.position.set(-s*(.167-.25*c*c-.051*reach),.554-.062*drive,.283+.034*c*c+.054*reach)
  const dy=.813*s*(1+.17*c*c),dz=-c*(.539-.143*drive+.394*drive**4)
  axis.set(Math.sqrt(1-dy*dy-dz*dz),dy,dz)
  paddle.quaternion.setFromUnitVectors(up,axis)
  const along=d=>paddle.position.clone().addScaledVector(axis,d)
  connect(shaft,along(-.95),along(.95))
  for(const {side,upper,lower} of arms){
    const hand=along(side*.36)
    const shoulder=new T.Vector3(side*.17,.62,-.11-side*.07*c)
    const elbow=shoulder.clone().lerp(hand,.48)
    elbow.x+=side*.132
    elbow.y-=.105
    connect(upper,shoulder,elbow)
    connect(lower,elbow,hand)
  }
}

const keys=new Set(), kayak=createKayak()
addEventListener('keydown',e=>keys.add(e.code))
addEventListener('keyup',e=>keys.delete(e.code))
addEventListener('blur',()=>keys.clear())
const held=(a,b)=>Number(keys.has(a)||keys.has(b))
let last=performance.now(),remaining=0
renderer.setAnimationLoop(now=>{
  remaining+=Math.min(.1,(now-last)/1000)
  last=now
  const steer=held('KeyD','ArrowRight')-held('KeyA','ArrowLeft')
  const drive=held('KeyW','ArrowUp')-held('KeyS','ArrowDown')
  while(remaining>=1/120){
    kayak.step(1/120,steer,drive)
    remaining-=1/120
  }
  const {x,y,z,pitch,yaw,roll,phase,time}=kayak.state
  hull.position.set(x,y,z)
  hull.rotation.set(pitch,yaw,roll,'YXZ')
  animate(phase)
  lake.position.set(Math.round(x/.4)*.4,0,Math.round(z/.4)*.4)
  const p=grid.attributes.position
  for(let i=0;i<p.count;i++)p.setY(i,water(p.getX(i)+lake.position.x,p.getZ(i)+lake.position.z,time))
  p.needsUpdate=true
  grid.computeVertexNormals()
  camera.position.set(x-4.5*Math.sin(yaw),2.45,z-4.5*Math.cos(yaw))
  camera.lookAt(x+Math.sin(yaw),.22,z+Math.cos(yaw))
  renderer.render(scene,camera)
})
