import {outfit} from '../outfitting.js'
import * as T from '../node_modules/three/build/three.module.js'
export function buildBoat(){
const hull=new T.Group()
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
const blade={tip:new T.Vector3(),center:new T.Vector3()}
function animate(phase,steer,surface,lead){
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
  blade.side=axis.y>0?-1:1
  blade.center.copy(paddle.position).multiply(hull.scale).applyQuaternion(hull.quaternion).add(hull.position)
  blade.tip.copy(paddle.position).addScaledVector(axis,1.18*blade.side)
    .multiply(hull.scale).applyQuaternion(hull.quaternion).add(hull.position)
  const {tip,center}=blade
  const depth=surface(tip.x,tip.z,lead)-tip.y
  const f=T.MathUtils.clamp(depth/Math.max(.01,center.y-tip.y),0,.46)
  blade.x=T.MathUtils.lerp(tip.x,center.x,f)
  blade.z=T.MathUtils.lerp(tip.z,center.z,f)
  blade.y=surface(blade.x,blade.z,lead)
  blade.wet=T.MathUtils.smoothstep(depth,.002,.24)
}
hull.scale.set(.88,1,.81)
return {boat:hull,blade,animate}
}
