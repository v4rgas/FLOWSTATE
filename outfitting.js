import * as T from './node_modules/three/build/three.module.js'

const black=0x101922, ivory=0xfff2cb
function line(parent,points,radius,color=black){
  const path=new T.CatmullRomCurve3(points.map(p=>new T.Vector3(...p)))
  const tube=new T.Mesh(new T.TubeGeometry(path,32,radius,8),new T.MeshStandardMaterial({color}))
  parent.add(tube)
}

export function outfit(hull,shell,torso,oval,rider){
  // Fine molded grain and woven nylon share a repeating bump map.
  const pixels=new Uint8Array(128*128)
  for(let i=0;i<pixels.length;i++)pixels[i]=(i+(i>>7))%2?190:60
  const weave=new T.DataTexture(pixels,128,128,T.RedFormat)
  weave.wrapS=weave.wrapT=T.RepeatWrapping
  weave.repeat.set(3,3)
  weave.needsUpdate=true
  Object.assign(shell.material,{roughness:.28,bumpMap:weave,bumpScale:.00012})
  const jacket=oval(torso,0xe94e1b,0,0,-.025,.235,.272,.177)
  Object.assign(jacket.material,{roughness:.76,bumpMap:weave,bumpScale:.00065})
  oval(torso,black,0,-.213,0,.208,.086,.152)
  oval(torso,black,0,.25,0,.118,.074,.122)
  for(const side of [-1,1]){
    const x=side*.134
    line(torso,[[x,-.14,-.148],[x,.04,-.176],[x,.194,-.12],[x,.235,0],[x,.18,.1]],.026)
    line(torso,[[x,.04,-.201],[x,.117,-.175]],.014,ivory)
    // Follow the helmet ellipsoid so the vents sit flush.
    for(const angle of [.37,.78]){
      const points=Array.from({length:9},(_,i)=>{
        const u=.14+i*.076
        return [side*.146*Math.sin(angle)*Math.cos(u),.863+.115*Math.sin(u),
          -.08-.148*Math.cos(angle)*Math.cos(u)]
      })
      line(rider,points,.009)
    }
    line(hull,[[side*.29,.139,-.52],[side*.23,.151,-.99],[side*.126,.162,-1.43],[side*.043,.182,-1.71]],.008,ivory)
  }
  for(const y of [-.118,-.06]){
    line(torso,[[-.204,y,-.062],[-.14,y,-.158],[0,y,-.208],[.14,y,-.158],[.204,y,-.062]],.018)
  }
  oval(torso,black,0,.01,-.2,.085,.043,.009)
  line(torso,[[-.047,.004,-.211],[-.014,.029,-.211],[.006,.006,-.211],[.03,.021,-.211],[.045,.005,-.211]],.005,ivory)
  // Cockpit coaming, rear hatch, perimeter cord and deck bungees.
  const ring=(z,y,w,d,r,color)=>line(hull,Array.from({length:41},(_,i)=>{
    const a=i*Math.PI/20
    return [w*Math.cos(a),y,z+d*Math.sin(a)]
  }),r,color)
  ring(0,.222,.31,.555,.022,black)
  ring(0,.235,.31,.555,.006,0x939995)
  oval(hull,black,0,.211,-.818,.185,.038,.192)
  ring(-.818,.237,.154,.155,.01,0x48545a)
  oval(hull,0x29333d,0,.246,-.818,.124,.008,.126)
  for(const side of [-1,1]){
    const a=[side*.196,.168,-1.064], b=[-side*.117,.176,-1.434]
    line(hull,[a,[side*.101,.211,-1.164],[0,.221,-1.29],b],.009)
    for(const [x,y,z] of [a,b])oval(hull,black,x,y,z,.025,.018,.035)
  }
  line(hull,[[-.07,.19,-1.59],[0,.247,-1.63],[.07,.19,-1.59]],.019)
}
