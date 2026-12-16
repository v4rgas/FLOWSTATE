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
// The paddler, the paddle and everything worn ride in one group with the
// hull's frame, so a capsize or a hard hit can throw them out together.
const rider=new T.Group()
hull.add(rider)
const torso=new T.Group()
torso.position.set(0,.48,-.12)
rider.add(torso)
oval(torso,0x155678,0,0,0,.219,.295,.148)
oval(rider,dark,0,.79,-.08,.127,.155,.13)
oval(rider,0xf9b02b,0,.863,-.08,.146,.115,.148)
outfit(hull,shell,torso,oval,rider)
const paddle=new T.Group()
rider.add(paddle)
const up=new T.Vector3(0,1,0),axis=new T.Vector3()
// The shaft's pivot in front of the chest, in the heading frame: metres
// to port and forward of the cockpit. Its height comes with the target.
const pivot={x:0,z:.24}
function rod(radius){
  const part=new T.Mesh(new T.CylinderGeometry(radius,radius,1,12),new T.MeshStandardMaterial({color:dark}))
  rider.add(part)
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
  const joint=oval(rider,0x104461,0,0,0,.061,.061,.061)
  const cap=oval(rider,0x155678,0,0,0,.077,.079,.079)
  return {side,upper,lower,joint,cap}
})
const blade={tip:new T.Vector3(),center:new T.Vector3(),face:new T.Vector3(),normal:new T.Vector3(),other:new T.Vector3()}
const root=new T.Vector3(),pivotAt=new T.Vector3(),turned=new T.Quaternion(),frame=new T.Matrix4(),across=new T.Vector3()
// Place the blade centre at `target` {side,x,y,z} and turn its face to the
// unit normal {nx,ny,nz}, with the shaft through a pivot `pivot` m over
// the hull origin. Both use the hull's heading frame: x metres to
// port, z forward of the cockpit and y above the water under the blade.
// The shaft runs from there through a pivot in front of the chest, so the
// hands follow the blade and the other blade swings high on the far side.
function animate(target,surface,lead){
  const s=Math.sin(hull.rotation.y),c=Math.cos(hull.rotation.y),{x:hx,y:hy,z:hz}=hull.position
  const world=(x,z,v)=>v.set(hx+x*c+z*s,0,hz-x*s+z*c)
  world(target.x,target.z,blade.center).y=surface(blade.center.x,blade.center.z,lead)+target.y
  world(pivot.x,pivot.z,pivotAt).y=hy+target.pivot
  hull.updateMatrix()
  frame.copy(hull.matrix).invert()
  blade.center.applyMatrix4(frame)
  pivotAt.applyMatrix4(frame)
  axis.subVectors(blade.center,pivotAt).normalize()
  paddle.position.copy(blade.center).addScaledVector(axis,-.963)
  // Normals take the transpose of the inverse transform: undo the
  // rotation, then multiply by the non-uniform scale.
  across.set(target.nx*c+target.nz*s,target.ny,target.nz*c-target.nx*s)
    .applyQuaternion(turned.copy(hull.quaternion).invert()).multiply(hull.scale)
  across.addScaledVector(axis,-across.dot(axis))
  if(across.lengthSq()>1e-6){
    across.normalize()
    root.crossVectors(axis,across)
    paddle.quaternion.setFromRotationMatrix(frame.makeBasis(root,axis,across))
  }
  // Lean the chest toward the blade, wind it with the reach and keep the
  // head over the hips while the hull rolls under them.
  const reach=T.MathUtils.clamp(target.z/.95,-1,1)
  torso.rotation.set(.16+.06*Math.max(0,reach),-target.side*.4*reach,
    -.75*hull.rotation.z-.3*target.side*Math.max(0,Math.abs(target.x)-.6),'YXZ')
  const along=d=>paddle.position.clone().addScaledVector(axis,d)
  connect(shaft,along(-.95),along(.95))
  // Each hand keeps the grip on its own side of the chest.
  const grip=axis.x<0?-.36:.36
  for(const {side,upper,lower,joint,cap} of arms){
    const hand=along(side*grip)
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
  blade.side=target.side
  blade.tip.copy(along(1.2)).applyMatrix4(hull.matrix)
  root.copy(along(.72)).applyMatrix4(hull.matrix)
  blade.center.copy(along(.963)).applyMatrix4(hull.matrix)
  blade.other.copy(along(-.963)).applyMatrix4(hull.matrix)
  // The blade ovals are thinnest along the paddle's local z.
  blade.normal.set(0,0,1).applyQuaternion(paddle.quaternion).divide(hull.scale)
    .applyQuaternion(hull.quaternion).normalize()
  // The wet share of the blade, from tip to root, with 2 cm for the
  // thickness of a blade lying flat.
  const {tip}=blade
  const low=surface(tip.x,tip.z,lead)-tip.y+.02,high=surface(root.x,root.z,lead)-root.y+.02
  const wet=low<=0&&high<=0?0:low>=0&&high>=0?1:Math.max(low,high)/Math.abs(low-high)
  blade.face.copy(low>high?tip:root).lerp(low>high?root:tip,wet/2)
  blade.x=blade.face.x;blade.z=blade.face.z
  blade.y=surface(blade.x,blade.z,lead)
  blade.wet=T.MathUtils.smoothstep(wet,0,.6)
}
hull.scale.set(.88,1,.81)
return {boat:hull,rider,blade,animate}
}
