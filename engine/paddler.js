import {buildHull} from '../outfitting.js'
import * as T from '../node_modules/three/build/three.module.js'

const suit=0x273744,neoprene=0x171f25,rubber=0x101418,webbing=0x34383a
const pfd=0xa13b31,edge=0x782d28,ivory=0xe1dfd2,skin=0xad7659

// Each moving body segment gets one indexed mesh. Cross sections run
// from bottom to top: height, half-width, half-depth, forward offset.
function segment(parent,draw){
  const vertices=[],colors=[],indices=[]
  function loft(color,rows,roundness=1,shape=null,n=24){
    const start=vertices.length/3
    const power=x=>Math.sign(x)*Math.abs(x)**roundness
    for(const [j,[y,w,d,z=0,x=0]] of rows.entries()){
      for(let i=0;i<n;i++){
        const a=2*Math.PI*i/n
        const v=new T.Vector3(x+w*power(Math.sin(a)),y,z+d*power(Math.cos(a)))
        const tint=shape?.(v,a,j)??color
        vertices.push(v.x,v.y,v.z)
        new T.Color(tint).toArray(colors,colors.length)
        if(j){
          const k=start+j*n+i,l=start+j*n+(i+1)%n
          indices.push(k-n,l-n,k,k,l-n,l)
        }
      }
    }
    const end=start+(rows.length-1)*n
    for(let i=1;i<n-1;i++)indices.push(start,start+i+1,start+i,end,end+i,end+i+1)
  }
  function pad(color,x,y,z,w,h,d){
    loft(color,Array.from({length:11},(_,i)=>{
      const a=(i-5)*.31,r=Math.cos(a)
      return [y+h*Math.sin(a),w*r,d*r,z,x]
    }),1,null,16)
  }
  draw(loft,pad)
  const geo=new T.BufferGeometry()
  geo.setAttribute('position',new T.Float32BufferAttribute(vertices,3))
  geo.setAttribute('color',new T.Float32BufferAttribute(colors,3))
  geo.setIndex(indices)
  geo.computeVertexNormals()
  const mesh=new T.Mesh(geo,new T.MeshStandardMaterial({vertexColors:true,roughness:.75}))
  parent.add(mesh)
  return mesh
}

function torsoMesh(parent){
  return segment(parent,(loft,pad)=>{
    loft(suit,[[-.115,.176,.116],[-.04,.184,.129],[.03,.162,.121],
      [.062,.172,.123],[.088,.157,.115],[.2,.173,.126],[.34,.202,.138],
      [.402,.218,.121],[.446,.205,.112],[.47,.13,.091],[.486,.078,.074]],.85)
    // Foam panels wrap the ribs below the armpits, narrowing at the shoulders.
    loft(edge,[[.088,.174,.139],[.098,.202,.161],[.125,.204,.163]],.76)
    loft(pfd,[[.114,.202,.162],[.135,.212,.17],[.243,.216,.182],
      [.289,.211,.185],[.348,.176,.179],[.411,.147,.158],[.45,.13,.117]],.73)
    loft(neoprene,[[.45,.113,.108],[.476,.109,.101],[.492,.096,.091],
      [.508,.097,.092],[.516,.076,.075]])
    loft(skin,[[.498,.076,.071],[.562,.073,.08,.013],[.592,.083,.082,.023]])
    loft(neoprene,[[.13,.213,.174],[.169,.217,.178]],.75)
    for(const side of [-1,1]){
      const x=side*.128
      // Webbing curves over the shoulder and disappears into the back panel.
      loft(neoprene,[[.304,.033,.013,-.156,x],[.36,.034,.016,-.137,x],
        [.418,.036,.021,-.111,x],[.467,.036,.035,-.074,x],
        [.486,.033,.055,-.013,x]],.55)
      loft(neoprene,[[.312,.033,.012,.152,x],[.41,.036,.021,.113,x],
        [.47,.035,.037,.07,x],[.486,.033,.055,.012,x]],.55)
      loft(webbing,[[.344,.039,.018,-.145,x],[.371,.039,.018,-.136,x]],.4)
      pad(edge,side*.092,.259,.161,.086,.084,.044)
    }
    loft(webbing,[[.126,.043,.015,.18],[.173,.043,.015,.18]],.36)
  })
}

function headMesh(parent){
  return segment(parent,(loft,pad)=>{
    loft(skin,[[-.106,.04,.044,.064],[-.087,.074,.075,.037],
      [-.042,.095,.111,.012],[.004,.099,.122,.006],[.089,.089,.106]],.82)
    pad(skin,0,-.025,.123,.018,.032,.022)
    for(const side of [-1,1]){
      pad(skin,side*.098,-.021,0,.014,.033,.021)
      pad(neoprene,side*.042,-.002,.119,.018,.005,.005)
      loft(rubber,[[-.099,.01,.012,.041,side*.052],[-.062,.01,.011,.032,side*.089],
        [.018,.009,.013,.042,side*.103]],.65)
    }
    const rim=(v,a)=>{v.y+=.038*Math.cos(a)}
    loft(neoprene,[[-.013,.109,.129],[.001,.12,.141],[.022,.121,.144]],1,rim,48)
    // Recess dark vent channels into the rounded rear shell.
    const crown=[[0,.12,.143],[.008,.124,.148],[.024,.125,.149],
      [.036,.125,.149],[.045,.124,.148],[.058,.123,.146],[.071,.12,.142],
      [.083,.116,.138],[.094,.111,.131],[.106,.103,.122],
      [.119,.092,.108],[.131,.076,.09],[.14,.054,.063],[.145,.028,.034],[.147,.005,.006]]
    loft(ivory,crown,1,(v,a,j)=>{
      v.y+=.038*Math.cos(a)*(1-j/14)
      const offset=Math.abs(a-Math.PI)
      if(j>=4&&j<=9&&Math.min(Math.abs(offset-.35),Math.abs(offset-.84))<.08){
        v.x*=.968
        v.z*=.968
        return rubber
      }
    },112)
    pad(ivory,0,.046,.12,.102,.011,.065)
  })
}

export function buildBoat(){
  const hull=new T.Group()
  // The arm rig and paddle use a scaled frame. Keep the shell in metres.
  const shell=new T.Group()
  hull.add(shell)
  buildHull(shell)
  const rider=new T.Group()
  hull.add(rider)
  const torso=torsoMesh(rider),head=headMesh(rider)
  torso.position.set(0,.227,-.14)
  const legs=new T.Group()
  legs.visible=false
  rider.add(legs)
  const hips=[-1,1].map(side=>{
    const hip=segment(legs,loft=>{
      loft(suit,[[-.422,.067,.067],[-.358,.081,.084],[-.327,.076,.082],
        [-.21,.093,.101],[-.116,.104,.119],[-.035,.105,.126],[.071,.081,.082]])
    })
    hip.position.set(side*.097,.195,-.113)
    const knee=segment(hip,(loft,pad)=>{
      pad(neoprene,0,0,.018,.081,.087,.082)
      loft(suit,[[-.384,.052,.057],[-.322,.061,.065],[-.286,.057,.06],
        [-.178,.074,.088,-.015],[-.107,.078,.086,-.012],[-.03,.07,.071]])
      loft(neoprene,[[-.449,.069,.14,.068],[-.415,.071,.142,.069],
        [-.381,.07,.104,.036],[-.345,.061,.072],[-.313,.061,.064]],.69)
      loft(rubber,[[-.468,.064,.139,.068],[-.444,.072,.147,.07]],.68)
    })
    knee.position.y=-.411
    return {hip,knee,side}
  })
  function animateLegs(time,visible,afloat=false){
    legs.visible=visible
    const extend=T.MathUtils.smoothstep(time,0,.47)
    for(const {hip,knee,side} of hips){
      const kick=side*Math.sin(time*(afloat?7:10))*(afloat?.12:.28)
      hip.rotation.set(-1.78+extend*(afloat?.98:1.42)+kick,0,side*(.13+.14*extend))
      knee.rotation.x=.68-.35*extend+kick
    }
  }
  // The same .72 to 1.20 m blade span drives immersion and rendering.
  const paddle=segment(rider,loft=>{
    loft(rubber,[[-.79,.017,.017],[.79,.017,.017]],1,null,12)
    for(const side of [-1,1]){
      const profile=[[.72,.018,.018],[.789,.042,.019],[.876,.079,.017],
        [1.02,.107,.014],[1.141,.105,.012],[1.179,.089,.009],[1.2,.056,.006]]
      if(side<0)profile.reverse()
      loft(0x30383c,profile.map(([y,w,d])=>[side*y,w,d]),.84,v=>{
        v.y+=.22*v.x
        v.z+=side*(1.3*v.x*v.x+.028*((Math.abs(v.y)-.72)/.48)**2)
      })
    }
  })
  paddle.material.roughness=.36
  const arms=[-1,1].map(side=>{
    // Distance along the arm is normalized, so the cuff follows the wrist.
    const upper=segment(rider,loft=>{
      loft(suit,[[-.2,.023,.028],[-.148,.062,.066],[0,.085,.091],
        [.19,.086,.092],[.43,.076,.081],[.57,.069,.073],[.62,.074,.078],
        [.76,.062,.07],[.88,.067,.073],[1,.06,.063],[1.13,.04,.043],[1.18,.014,.015]])
    })
    const lower=segment(rider,loft=>{
      loft(suit,[[-.11,.033,.038],[0,.064,.067],[.17,.068,.07],
        [.3,.065,.066],[.55,.051,.053],[.61,.056,.057],[.67,.047,.05],
        [.75,.05,.052],[.8,.043,.045]])
      loft(neoprene,[[.77,.048,.049],[.84,.046,.047],[.94,.036,.037]])
    })
    const hand=segment(rider,(loft,pad)=>{
      pad(neoprene,0,0,.026,.042,.061,.04)
      for(let i=0;i<4;i++)pad(webbing,.008,(i-1.5)*.024,-.007,.035,.014,.028)
      pad(neoprene,-.029,side*.035,.003,.019,.034,.032)
    })
    return {side,upper,lower,hand}
  })
  const up=new T.Vector3(0,1,0),axis=new T.Vector3(),direction=new T.Vector3()
  function connect(part,a,b){
    part.position.copy(a)
    part.scale.y=direction.subVectors(b,a).length()
    part.quaternion.setFromUnitVectors(up,direction.normalize())
  }
  const pivot={x:0,z:.24}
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
    // Rotate about the waist. The neck follows the shoulders but the gaze
    // stays downstream as the torso winds up beneath it.
    const reach=T.MathUtils.clamp(target.z/.95,-1,1)
    torso.rotation.set(.14+.14*Math.max(0,reach),-target.side*.5*reach,
      -.72*hull.rotation.z-.28*target.side*Math.max(0,Math.abs(target.x)-.6),'YXZ')
    head.position.set(0,.619,.032).applyQuaternion(torso.quaternion).add(torso.position)
    head.rotation.set(.055+.04*reach,.3*torso.rotation.y,-.88*hull.rotation.z,'YXZ')
    const along=d=>paddle.position.clone().addScaledVector(axis,d)
    const grip=axis.x<0?-.355:.355
    for(const {side,upper,lower,hand} of arms){
      hand.position.copy(along(side*grip))
      const shoulder=new T.Vector3(side*.207,.414,0).applyQuaternion(torso.quaternion).add(torso.position)
      const arm=hand.position.clone().sub(shoulder)
      const bend=new T.Vector3(side,-.84,-.63).projectOnPlane(arm).normalize()
      const elbow=shoulder.clone().lerp(hand.position,.5)
        .addScaledVector(bend,Math.sqrt(Math.max(.001,.335**2-arm.lengthSq()*.25)))
      connect(upper,shoulder,elbow)
      connect(lower,elbow,hand.position)
      const palm=elbow.clone().sub(hand.position).projectOnPlane(axis).normalize()
      const fingers=axis.clone().multiplyScalar(Math.sign(grip))
      hand.quaternion.setFromRotationMatrix(frame.makeBasis(root.crossVectors(fingers,palm),fingers,palm))
    }
    blade.side=target.side
    blade.tip.copy(along(1.2)).applyMatrix4(hull.matrix)
    root.copy(along(.72)).applyMatrix4(hull.matrix)
    blade.center.copy(along(.963)).applyMatrix4(hull.matrix)
    blade.other.copy(along(-.963)).applyMatrix4(hull.matrix)
    // The blades are thinnest along the paddle's local z.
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
  shell.scale.set(1,1,1).divide(hull.scale)
  return {boat:hull,rider,blade,animate,animateLegs}
}
