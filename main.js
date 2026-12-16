import {outfit} from './outfitting.js'
import {createLake} from "./lake.js"
import * as T from './node_modules/three/build/three.module.js'
import {createKayak,water} from './physics.js'

const renderer=new T.WebGLRenderer({antialias:true})
document.body.append(renderer.domElement)
const scene=new T.Scene(), camera=new T.PerspectiveCamera(53,1,.06,450)
const sun=new T.DirectionalLight(0xffefce,3.6)
sun.position.set(-3,3,9)
scene.add(sun,new T.HemisphereLight(0xe8faff,0x647788,.92))
function resize(){
  renderer.setPixelRatio(Math.min(devicePixelRatio,2))
  renderer.setSize(innerWidth,innerHeight)
  camera.aspect=innerWidth/innerHeight
  camera.updateProjectionMatrix()
}
resize()
addEventListener('resize',resize)

const updateLake=createLake(scene)
const hull=new T.Group()
scene.add(hull)
const dark=0x182431,orange=0xe45a21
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
const torso=new T.Group()
torso.position.set(0,.48,-.12)
hull.add(torso)
oval(torso,0x155678,0,0,0,.219,.295,.148)
oval(hull,dark,0,.79,-.08,.127,.155,.13)
oval(hull,0xf9b02b,0,.863,-.08,.146,.115,.148)
outfit(hull,shell,torso,oval)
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
  oval(paddle,dark,0,side*.36,0,.05,.068,.05)
  oval(paddle,0xffde94,0,side*.848,0,.072,.017,.026)
  const upper=rod(.067),lower=rod(.052)
  upper.material.color.setHex(0x155678)
  lower.material.color.setHex(0x104461)
  const joint=oval(hull,0x104461,0,0,0,.061,.061,.061)
  const cap=oval(hull,0x155678,0,0,0,.077,.079,.079)
  return {side,upper,lower,joint,cap}
})
function animate(phase){
  const s=Math.sin(phase),c=Math.cos(phase),drive=s*s,reach=2*s*c
  torso.rotation.set(.16+.035*Math.cos(2*phase-.36),.377*Math.cos(phase-.16),.086*s,'YXZ')
  paddle.position.set(-s*(.167-.25*c*c-.051*reach),.554-.062*drive,.283+.034*c*c+.054*reach)
  const dy=.813*s*(1+.17*c*c),dz=-c*(.539-.143*drive+.394*drive**4)
  axis.set(Math.sqrt(1-dy*dy-dz*dz),dy,dz)
  paddle.quaternion.setFromUnitVectors(up,axis)
  const along=d=>paddle.position.clone().addScaledVector(axis,d)
  connect(shaft,along(-.95),along(.95))
  for(const {side,upper,lower,joint,cap} of arms){
    const hand=along(side*.36)
    const shoulder=new T.Vector3(side*.191,.136,0).applyQuaternion(torso.quaternion).add(torso.position)
    cap.position.copy(shoulder)
    const elbow=shoulder.clone().lerp(hand,.48)
    const arm=hand.clone().sub(shoulder)
    const bend=new T.Vector3(side,-.8,-.55).projectOnPlane(arm).normalize()
    elbow.addScaledVector(bend,Math.sqrt(Math.max(.001,.31**2-arm.lengthSq()*.25)))
    joint.position.copy(elbow)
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
  const tip=paddle.localToWorld(new T.Vector3(0,axis.y>0?-1.18:1.18,0))
  updateLake(kayak.state,tip.y<water(tip.x,tip.z,time)?tip:null)
  camera.position.set(x-6.75*Math.sin(yaw),1.66,z-6.75*Math.cos(yaw))
  camera.lookAt(x+Math.sin(yaw),.72,z+Math.cos(yaw))
  renderer.render(scene,camera)
})
