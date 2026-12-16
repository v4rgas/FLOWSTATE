import * as T from './node_modules/three/build/three.module.js'

// Whitewater creek boat, 2.76 m long, 68 cm beam. Sections run stern to
// bow. A flatter planing bottom meets a rounded deck at the chine.
export function buildHull(hull){
  const plastic=new T.MeshStandardMaterial({color:0xc65a22,roughness:.39})
  const rubber=new T.MeshStandardMaterial({color:0x171b1e,roughness:.77})
  const alloy=new T.MeshStandardMaterial({color:0x757c7d,metalness:.52,roughness:.46})
  function add(geometry,material){
    const mesh=new T.Mesh(geometry,material)
    hull.add(mesh)
    return mesh
  }
  function tube(points,r,material=rubber,closed=false){
    const curve=new T.CatmullRomCurve3(points.map(p=>new T.Vector3(...p)),closed)
    add(new T.TubeGeometry(curve,Math.max(12,points.length*2),r,8,closed),material)
  }
  const sections=[
    [-1.38,.002,.106,.114,.108],[-1.34,.077,.063,.156,.107],
    [-1.21,.141,-.012,.165,.084],[-.94,.224,-.093,.162,.044],
    [-.6,.297,-.141,.184,.021],[-.35,.335,-.158,.218,.016],
    [0,.342,-.164,.231,.015],[.4,.332,-.151,.235,.024],
    [.71,.292,-.119,.222,.049],[.97,.236,-.055,.231,.09],
    [1.17,.164,.026,.25,.137],[1.32,.093,.123,.26,.186],
    [1.38,.002,.215,.223,.219]
  ]
  const pos=[],indices=[],sides=64
  for(const [i,[z,w,bottom,top,seam]] of sections.entries()){
    for(let j=0;j<sides;j++){
      const a=j*2*Math.PI/sides,c=Math.cos(a),s=Math.sin(a)
      const x=w*Math.sign(c)*Math.abs(c)**(s<0?.58:.86)
      const y=seam+(s<0?bottom-seam:top-seam)*Math.abs(s)**.81
      pos.push(x,y,z)
      if(i){
        const u=i*sides+j,v=i*sides+(j+1)%sides
        indices.push(u-sides,v-sides,u,v-sides,v,u)
      }
    }
  }
  const skin=new T.BufferGeometry()
  skin.setAttribute('position',new T.Float32BufferAttribute(pos,3))
  skin.setIndex(indices)
  skin.computeVertexNormals()
  add(skin,plastic)
  // Molded deck channels and recessed security bars on both ends.
  for(const side of [-1,1]){
    tube([[.18*side,.17,-.52],[.15*side,.145,-.67],[.09*side,.147,-.96],[.053*side,.155,-1.16]],.012,plastic)
    tube([[.21*side,.175,.49],[.17*side,.184,.68],[.11*side,.216,.98],[.063*side,.24,1.2]],.011,plastic)
    const z=side*1.155,y=side<0?.163:.248
    tube([[-.062,y-.014,z],[-.05,y+.028,z],[.05,y+.028,z],[.062,y-.014,z]],.013)
    for(const x of [-.062,.062]){
      const bolt=add(new T.CylinderGeometry(.017,.02,.014,10),alloy)
      bolt.position.set(x,y-.004,z)
    }
  }
  // Neoprene spray deck and rolled cockpit lip.
  const deck=add(new T.SphereGeometry(1,48,16),rubber)
  deck.position.set(0,.207,-.045)
  deck.scale.set(.287,.056,.481)
  tube(Array.from({length:48},(_,i)=>{
    const a=i*Math.PI/24
    return [.28*Math.cos(a),.211+.017*Math.sin(a),.47*Math.sin(a)-.045]
  }),.016,rubber,true)
  tube([[-.063,.228,.399],[0,.255,.46],[.063,.228,.399]],.009,plastic)
}
