import {foliage} from './materials.js'
import {softenSun} from './sun.js';
import {installSpanCulling} from './cull.js';
import * as THREE from '../node_modules/three/build/three.module.js'
import { center, width, ground, rocks, noise, rand, smooth, level, rapids, ZMIN, ZMAX } from './world.js'
import { terrainSampler, ridgeFogVertex, valleyFloor } from './landscape.js'

const { cos, sin, PI, abs, floor } = Math
// Crown outlines of the six distant-tree textures, in height/width pairs.
// Tapering their support meshes avoids shading the empty top corners.
const outlines = [
  [[0,.55],[.13,1],[.53,.88],[1,.11]],
  [[0,.55],[.22,1],[.62,.8],[1,.15]],
  [[0,.37],[.47,.98],[.79,.77],[1,.21]],
  [[0,.94],[.41,.86],[1,.12]],
  [[0,.51],[.29,1],[.68,.82],[1,.31]],
  [[0,.19],[.257,1],[.78,1],[1,.54]],
]
// Five conifers, aspen, bark, three sprays, snowberry, green / straw /
// lupine / fern, a young willow and four broadleaf branch clusters.
const tiles = Array.from({ length: 20 }, (_, i) => {
  const x = i >= 16 ? (i-16)*512 : i < 7 ? i * 320 : i === 15 ? 1792 : (i - 7) % 4 * 512
  const y = i >= 16 ? 2048 : i < 7 ? 0 : i < 11 || i === 15 ? 1024 : 1536
  const w = i < 6 ? 320 : i === 6 ? 128 : i === 10 || i === 15 ? 256 : 512
  const h = i < 7 ? 1024 : 512
  return [(x+5)/2048, 1-(y+h-5)/2560, (w-10)/2048, (h-10)/2560]
})

function foliageShadow(_renderer,_mesh,_view,_shadow,_geometry,depth){depth.alphaTest=.5}

// Each patch shares one indexed mesh. Vertex normals describe the volume
// of a crown rather than the orientation of its individual leaf planes.
const vertexLayout=[['position',3],['normal',3],['color',3],['flutter',1],['uv',2],['billboard',1]]
class Patch {
  constructor(recordStem,recordTree){this.recordStem=recordStem;this.recordTree=recordTree}
  count = 0
  capacity = 0
  indices = []

  // No construction step reads the vertex values back. Round them
  // directly to their GPU precision as the stand grows.
  grow() {
    this.capacity=Math.max(256,2*this.capacity)
    for(const [name,size] of vertexLayout){
      const data=new Float32Array(this.capacity*size)
      if(this[name])data.set(this[name])
      this[name]=data
    }
  }

  point(x,y,z, nx,ny,nz, tile,u,v, tint,light, movement,offset=0) {
    if(this.count===this.capacity)this.grow()
    const i=this.count++,j=i*3
    this.position[j]=x;this.position[j+1]=y;this.position[j+2]=z
    this.normal[j]=nx;this.normal[j+1]=ny;this.normal[j+2]=nz
    this.color[j]=tint[0]*light;this.color[j+1]=tint[1]*light;this.color[j+2]=tint[2]*light
    this.billboard[i]=offset
    this.flutter[i]=movement
    this.uv[2*i]=tile[0]+tile[2]*u;this.uv[2*i+1]=tile[1]+tile[3]*v
  }

  quad() {
    const i = this.count-4
    this.indices.push(i,i+1,i+2,i+1,i+3,i+2)
  }

  attach(group,material) {
    const geo = new THREE.BufferGeometry()
    // Float32BufferAttribute copies just the live prefix. Do not keep
    // spare capacity in the final mesh or count it in the bounding sphere.
    for(const [name,size] of vertexLayout){
      const data=this[name]?.subarray(0,size*this.count)??[]
      geo.setAttribute(name,new THREE.Float32BufferAttribute(data,size))
    }
    geo.setIndex(this.indices)
    geo.computeBoundingSphere()
    const mesh = new THREE.Mesh(geo,material)
    mesh.castShadow = mesh.receiveShadow = true
    // Three uses half coverage to cast shadows from multisampled leaves.
    // Match that cutoff on Economy without thinning the visible needles.
    if(!material.alphaToCoverage)mesh.onBeforeShadow=foliageShadow
    mesh.matrixAutoUpdate = false
    mesh.updateMatrix()
    mesh.name = 'Sierra mixed conifer'
    group.add(mesh)
    return mesh
  }

  foliage(x,y,z, w,h, angle, tileIndex, tint, leanX,leanZ, strength,single=false,crop=0) {
    const tile = tiles[tileIndex]
    const dx = cos(angle), dz = sin(angle)
    const tree = tileIndex < 6
    if(tree && single && crop===0){
      this.recordTree(x+leanX,y+h,z+leanZ,w*.48)
      // The distant billboards rotate about this same leaning axis.
      this.recordStem([[x,y,z,.012*h],[x+leanX,y+h,z+leanZ,.02]])
      for(const [t,fraction] of outlines[tileIndex]){
        for(const side of [-1,1]){
          const s=side*fraction*.5
          const a=s*w
          this.point(x+dx*a+leanX*t,y+h*t,z+dz*a+leanZ*t,
            dx*s,1,dz*s,tile,.5+s*(dx<0?-1:1),t,
            tint,.44+.57*t,strength*t,a)
        }
        if(t>0)this.quad()
      }
      return
    }
    for(let top=0;top<=1;top++) {
      for(const side of [-1,1]) {
        const a = side*w*(top || tree ? 0.5 : 0.36)
        const spread = side*(tree ? 0.53 : 0.86)
        this.point(x+dx*a+leanX*top, y+h*top, z+dz*a+leanZ*top,
          dx*spread,1,dz*spread, tile,(side*(single&&dx<0?-1:1)+1)/2,top || crop,
          tint,top ? 1.09 : tree ? 0.59 : 0.24, strength*top, single ? a : 0)
      }
    }
    this.quad()
  }

  // Separate the two grass fans at the tips. Their bottom edges follow
  // the bed so even the largest tufts stay planted on the sloping banks.
  tuft(x,y,z,w,h,a,id,tint,slant,bed,trim,inlet=false){
    const ax=cos(a),az=sin(a),tile=tiles[id]
    const bank=trim!==undefined
    const spread=w*(inlet ? .244 : bank ? .16 : .27), top=w*(bank ? .292 : .5)
    const left=bed(x-ax*spread,z-az*spread),right=bed(x+ax*spread,z+az*spread)
    // Parallel edges let both triangles fade together at a grazing angle.
    // Extend emergent sedges below the mobile toe to allow for scour.
    const cap=h*(inlet ? .104 : .042)
    const rise=bank ? Math.min(cap,Math.max(-cap,(right-left)*.5)) : 0
    const burial=inlet ? .08+Math.max(0,.23+level(z)-y) : .04
    const root=bank ? Math.min(y,left+rise,right-rise)-burial : 0
    for(let j=0;j<2;j++)for(const s of [-1,1]) {
      const out=s*(j?top:spread)
      const px=x+ax*out, pz=z+az*out
      const elevation=bank ? (j?y+h*(.93-trim):root)+rise*out/spread :
        j ? y+h*(.93+s*.067) : s<0 ? left : right
      this.point(px-j*az*slant,elevation-h*.106-.013,pz+j*ax*slant,
        ax*s*.55-az*.56,.51+j*.42,az*s*.55+ax*.56,tile,
        (s+1)/2,j,tint,j ? 1.16 : bank ? .06 : .17,j*h*.095)
    }
    this.quad()
  }

  // Tapering, curved stems. Carry the reference vector from ring to ring
  // so that the grain follows the bend of the limb without seams.
  stem(path, bark, sides=3) {
    this.recordStem(path)
    const p=new THREE.Vector3(), tangent=new THREE.Vector3()
    const u=new THREE.Vector3(0,0,1), v=new THREE.Vector3()
    for(let j=0; j<path.length; j++) {
      const [x,y,z,r]=path[j]
      const last=path[Math.max(0,j-1)], next=path[Math.min(path.length-1,j+1)]
      tangent.set(next[0]-last[0],next[1]-last[1],next[2]-last[2]).normalize()
      if(abs(tangent.dot(u))>.999)u.set(1,0,0)
      v.crossVectors(tangent,u).normalize()
      u.crossVectors(v,tangent)
      const first=this.count
      for(let i=0;i<sides;i++) {
        const a=2*PI*i/sides
        p.copy(u).multiplyScalar(cos(a)).addScaledVector(v,sin(a))
        this.point(x+p.x*r,y+p.y*r,z+p.z*r,p.x,p.y,p.z,
          tiles[6],i/sides,j/(path.length-1),bark,.85+.12*p.y,0)
        if(j>0) {
          const l=first+i,m=first+(i+1)%sides
          this.indices.push(l-sides,m-sides,l,m-sides,m,l)
        }
      }
    }
  }

  // The broadleaf textures follow convex branch surfaces. A shoot can
  // point up to the sky or hang down from the end of a willow bough.
  spray(x,y,z, w,h, a, reach, roll, id,tint,light, detailed=false) {
    const tile=tiles[id], ax=cos(a),az=sin(a)
    const down=id===18, steps=detailed?2:1, flip=ax<0?-1:1
    const flex=down? .091:.036
    for(let j=0;j<=steps;j++) {
      const t=j/steps
      const d=down ? 1-t : t
      const arch=4*t*(1-t)
      for(let i=-1;i<=1;i++) {
        const s=.5*w*i
        const spread=s*(down? .96-.25*d:.76+.25*d)
        const bow=h*(d*reach+arch*.094) - i*i*w*(.15+.108*d)
        const py=y+(down?t-.77:t)*h+roll*s-i*i*.084*h
        const ny=down ? .17+.96*t : .31+.81*t
        const radial=1.03-.61*t
        const ao=down ? .69+.43*t : .39+.85*t
        this.point(x+ax*bow-az*spread,py,z+az*bow+ax*spread,
          ax*radial-az*i*.69,ny,az*radial+ax*i*.69,
          tile,(flip*i+1)*.5,t,tint,light*ao,flex*d)
      }
      if(j>0) {
        const n=this.count
        for(let k=n-3;k<n-1;k++)this.indices.push(k-3,k-2,k,k-2,k+1,k)
      }
    }
  }

  // Black cottonwoods, aspen and alder on damp terraces. Lobes of a
  // crown grow up its trunk in an irregular spiral, not coplanar pairs.
  broadleaf(x,y,z,h,w,tint,rng,side,low,alder,thin=false){
    const phase=2*PI*rng(), sw=sin(phase)
    const bark=alder?[1.06,1.28,1.29]:[1.79,2.41,2.98]
    const bendX=h*(-side*.061+.086*sw), bendZ=h*(rng()-.5)*.23
    const r=h*(.009+.008*rng())
    const px=t=>x+t*bendX+.037*h*sin(t*5)*cos(phase)
    const pz=t=>z+t*bendZ+.037*h*sin(t*5)*sw
    const start=.13+.23*rng()
    const path=[-.046,.031,start,.52,.82].map(t=>[px(t),y+t*h,pz(t),r*(1.08-t)*(t<0?1.8:1)])
    this.stem(path,bark,low?4:6)
    this.recordTree(px(.8),y+h,pz(.8),.54*w)
    const count=14
    for(let j=0;j<count;j++) {
      const t=(j+rng()*.86)/count
      const f=start+(.76-start)*t
      const a=phase+j*2.4+(rng()-.5)*1.43
      const d=w*(.16+.14*rng())*(1-.82*t*t)
      const sy=y+f*h
      const k=sy<path[3][1]?2:3
      const u=(sy-path[k][1])/(path[k+1][1]-path[k][1])
      const sx=path[k][0]*(1-u)+path[k+1][0]*u
      const sz=path[k][2]*(1-u)+path[k+1][2]*u
      const ex=sx+cos(a)*d, ez=sz+sin(a)*d
      const ey=sy+h*(.058+.097*rng())*(1-.65*t)
      const height=(.22+.18*rng())*h*(1-.23*t)
      const span=w*(.54+.31*rng())*(1-.36*t*t)
      const reach=.15+.37*rng(),roll=(rng()-.5)*.55,light=(.75+.31*t)*(.78+.41*rng())
      // Generate the same canopy on both tiers. Skip small branches
      // after sampling so the next tree keeps its location and lean.
      if(low&&(thin?j%4!==0:j%3===1))continue
      if(!thin)this.stem([[sx,sy,sz,r*.44],[ex,ey,ez,r*.093]],bark)
      this.spray(ex,ey,ez,span,height,a,reach,roll,alder?17:16,tint,light,!low)
    }
  }

  willow(x,y,z,h,tint,rng,side,low,water,rootGround,leanScale=1) {
    const bark=[.87,.98,1.21]
    const radius=h*(.031+.012*rng())
    const lean=h*(.18+.11*rng())*leanScale
    const x1=x-side*lean*.21, y1=y+.19*h, z1=z+h*(rng()-.5)*.16
    const x2=x-side*lean*.57, y2=y+.39*h, z2=z1+h*(rng()-.5)*.22
    this.stem([[x,y-.07*h,z,1.54*radius],[x,y+.057*h,z,radius],
      [x1,y1,z1,.81*radius],[x2,y2,z2,.54*radius]],bark,low?6:8)
    const phase=rng()*2*PI
    if(rootGround)for(let i=0;i<5;i++){
      const a=phase+i*1.257
      const reach=radius*(3+4*rng())
      const tx=x+reach*cos(a), tz=z+reach*sin(a)
      const mx=(x+tx)*.5+radius*rng(), mz=(z+tz)*.5
      this.stem([[x,y+.09*h,z,.64*radius],[mx,rootGround(mx,mz),mz,.46*radius],
        [tx,rootGround(tx,tz)-.11,tz,.09*radius]],bark,4)
    }
    this.recordTree(x2,y+.93*h,z2,.42*h)
    const n=low ? 9:11
    for(let i=0;i<n;i++){
      const a=phase+i*2.4+(rng()-.5)*.88
      const along=cos(a), across=sin(a)
      const upper=i>n*.43
      const sx=upper ? x2:x1, sy=upper ? y2:y1, sz=upper ? z2:z1
      const reach=h*(upper? .16+.24*rng():.22+.31*rng())
      const tx=sx+along*reach-side*lean*.68
      const ty=sy+h*(upper? .17+.32*rng():.18+.19*rng())
      const tz=sz+across*reach
      const mx=sx+.42*(tx-sx)+across*.054*h
      const my=sy+.68*(ty-sy)
      const mz=sz+.42*(tz-sz)-along*.054*h
      const ex=tx+.32*(mx-tx), ey=ty+.13*(my-ty), ez=tz+.35*(mz-tz)
      this.stem([[sx,sy,sz,.37*radius],[mx,my,mz,.24*radius],
        [ex,ey,ez,.15*radius],[tx,ty,tz,.055*radius]],bark,low?3:4)
      const light=(upper? .94:.8)*(.79+.35*rng())
      this.spray(mx,my,mz,h*(.44+.22*rng()),h*(.26+.15*rng()),
        a+.68,.55,(rng()-.5)*.51,19,tint,light,true)
      // Shorter curtains on the shore side. Low, waterside leaders can
      // trail right down to the water before turning back up at the tip.
      for(let j=0;j<3;j++) {
        // Exposed branches fork to either side. The two long shoots
        // frame a shorter one at the crown of the arch.
        const fork=upper ? -side*(j===0?1.29:j===1?-1.43:.19)
                         : (j===0?.48:j===1?1.54:-1.01)
        const heading=a+fork+(rng()-.5)*.6
        const height=upper ? h*(.21+.36*rng()) :
          Math.min(h*.76,(ty-water)*(.52+.96*rng()))
        const ratio=j===2? .72:.0
        const w=h*(.21+.22*rng()), tilt=.087+.24*rng()
        const roll=.49*(rng()-.5), k=.86+.36*rng()
        if(!low || j<2 || i%2===0) {
          // The short, sheltered shoot at the fork leaves a gap between
          // the two long trailing sprays, exposing the branch behind it.
          const short=j===2
          this.spray(tx+(ex-tx)*ratio,ty+(ey-ty)*ratio,tz+(ez-tz)*ratio,
            short?w*.63:w,short?height*(.62+roll*.46):height,
            heading,tilt,roll,18,tint,light*k,true)
        }
      }
    }
  }

  pine(x,y,z,h, tint, rng, low,rootGround,lean=0,thin=false) {
    const open = rng() > 0.52
    // Old exposed pines have a thicker butt, a leader recovering towards
    // vertical and a broad crown with most live growth to leeward.
    const exposed = abs(lean)>.3
    const girth = h*(0.008+rng()*0.0065)*(exposed?1.54:1)
    const radius = h*(0.126+rng()*0.086)*(exposed?1.79:lean?1.21:1)
    const dx = ((rng()-0.5)*.102+lean)*h
    const dz = (rng()-0.5)*h*0.102
    const start = open ? 0.27+rng()*0.26 : 0.04+rng()*0.15
    const phase = rng()*PI*2
    const bark = [1.07,.99,.93]
    const sides = thin ? 3 : low ? 5 : 8
    const bowX=(rng()-.5)*girth*4, bowZ=(rng()-.5)*girth*4
    const sweep=exposed?.29*dx:0
    const axisX=f=>x+dx*f+(bowX+sweep)*sin(PI*f)
    const axisZ=f=>z+dz*f+bowZ*sin(PI*f)
    const spine=[]
    const ring = (f,r,v,c) => {
      if(f!==.42 || v)spine.push([axisX(f),y+h*f,axisZ(f),r*(f<.03?1.19:1.032)])
      const base = this.count
      for(let i=0;i<=sides;i++){
        const a = i*2*PI/sides + phase
        const lobe = r*(1+(f<0.03 ? 0.19*cos(3*a) : 0.032*cos(3*a)))
        this.point(axisX(f)+cos(a)*lobe, y+h*f, axisZ(f)+sin(a)*lobe,
          cos(a),0.11,sin(a), tiles[6],i/sides,v, bark,c,f*f*0.054)
        if (v > 0 && i > 0) {
          const p = base+i
          this.indices.push(p-1,p-sides-2,p, p,p-sides-2,p-sides-1)
        }
      }
    }
    ring(-0.038,girth*2.14,0,0.15)
    if(!thin)ring(0.042,girth,0.2,0.89)
    ring(0.42,girth*0.68,1,0.83)
    ring(0.42,girth*0.68,0,0.83)
    if(!thin)ring(0.716,girth*0.36,.61,0.68)
    ring(0.999,girth*0.017,1,0.89)
    this.recordStem(spine)
    this.recordTree(axisX(1),y+h,axisZ(1),radius)

    // Follow the actual bank slope, exposing the root flare of shore trees.
    if(rootGround && h>12) {
      for(let i=0;i<4;i++) {
        const a=phase+1.57*i
        const ax=cos(a),az=sin(a)
        const length=girth*(6+1.2*sin(phase+i))
        for(let j=0;j<3;j++) {
          const t=j*.5
          const bend=j===1 ? girth*.69*sin(3*a) : 0
          const rx=x+ax*t*length-az*bend,rz=z+az*t*length+ax*bend
          const ry=rootGround(rx,rz)
          const size=girth*(1-t*.98)
          const base=this.count
          for(let k=-1;k<=1;k++) {
            this.point(rx-az*size*k*.89,ry-.08+(k===0?size*(j===0?2.84:.96):0),rz+ax*size*k*.89,
              -az*k,.81,ax*k,tiles[6],.5+k*.24,t,bark,k===0? .82:.26,0)
          }
          if(j>0)for(let k=base;k<base+2;k++)this.indices.push(k-3,k-2,k,k-2,k+1,k)
        }
      }
    }

    // Preserve the thin leader even when the last bud is smaller than a pixel.
    const crown=thin?.15:lean? .57 : .74
    this.foliage(axisX(crown),y+h*crown,axisZ(crown),h*(thin?.419:lean? .405 : .324),
      h*(1.006-crown),phase,3,tint,axisX(1)-axisX(crown),axisZ(1)-axisZ(crown),.049,true,crown)

    // Broken lower limbs and sun-starved branch stubs below the live crown.
    for(let i=0;i<start*23;i++){
      const f=.045+rng()*(start+.04)
      const a=phase+i*2.4+rng()
      const ax=cos(a),az=sin(a)
      const length=girth*(1.6+rng()*5.8)
      const lift=length*(rng()-.54)*.77
      const r=girth*(.11+.14*rng())
      if(thin||low&&i%3===2)continue
      const base=this.count
      const oy=y+h*f
      const ox=axisX(f), oz=axisZ(f)
      this.recordStem([[ox+ax*girth*.53,oy,oz+az*girth*.53,r],
        [ox+ax*length,oy+lift,oz+az*length,.004]])
      for(let j=0;j<3;j++){
        const u=2*j*PI/3
        this.point(ox+ax*girth*.53-az*sin(u)*r,oy+cos(u)*r,oz+az*girth*.53+ax*sin(u)*r,
          -az*sin(u),cos(u),ax*sin(u),tiles[6],j*.5,0,bark,.54,0)
      }
      this.point(ox+ax*length,oy+lift,oz+az*length,ax,.35,az,tiles[6],.5,.3,bark,.96,.004)
      this.indices.push(base,base+1,base+3,base+1,base+2,base+3,base+2,base,base+3)
    }

    // Each limb is one continuous twisting ribbon. Its centreline droops
    // under the needle weight, curving up toward the light at the bud.
    const count = floor(77*(1.08-start*.96)*(lean?1.23:1))
    const fullness = open ? .49 : .79
    const tilt=(rng()-.55)*.36
    for(let i=0;i<count;i++) {
      const t = (i+rng()*.95)/count
      const f = start+(0.994-start)*t
      const angle = phase+i*2.39996+rng()*1.2
      const ax=cos(angle), az=sin(angle)
      const band = 1+.15*sin(phase+t*23)+.12*sin(phase+angle+t*6)
      const exposure=exposed ? .91+lean*ax : lean ? .71+.29*smooth(.03,.38,t) : 1
      const length = radius*band*(.72+.53*rng())*(1-t)**fullness*exposure+.19
      const pitch = (rng()-.5)*.49 + .36*t - .093 + tilt*(1-t)
      const tile = tiles[t>.76 ? 8 : rng()<.37 ? 9 : rng()<.44 ? 8:7]
      const light = (.64+.53*t)*(.78+rng()*.44)
      const roll = (rng()-.5)*2.21
      const twist = (rng()-.5)*1.52
      const bend = (rng()-.5)*.45, sag=.07+.14*rng()
      // The distant crown card covers the shortened trunk. The nearby
      // stand retains three quarters of the full twisting ribbons.
      if(thin||low&&i%4===1)continue
      for(let j=0;j<=2;j++) {
        const u=j*.5, arch=j===1 ? 1:0
        const d=length*u-girth*(1-f)*.32
        const spread=length*(j===0? .22:j===1? .39:.32)
        const a=roll+twist*u
        for(const side of [-1,1]) {
          const wing=side*spread
          const tx = sin(a)*wing+arch*bend*length
          const ty = cos(a)*wing-arch*sag*length
          const offset = side*.49*sin(a)
          this.point(axisX(f)+ax*d-az*tx, y+h*f+pitch*d+ty,
            axisZ(f)+az*d+ax*tx,
            ax*.61-az*offset,.79+side*.35*cos(a),az*.61+ax*offset,
            tile,u,(side+1)/2,tint,light*(.41+.94*u),f*f*.042+u*.037)
        }
        if(j>0)this.quad()
      }
      // A secondary shoot forks out of the elbow of longer boughs.
      // This also keeps a fine silhouette when the parent turns edge-on.
      if(length>1.64 && i%3===0) {
        const a=angle+(i%2 ? -.74 : .69)
        const tx=axisX(f)+length*(ax*.5-az*bend)
        const tz=axisZ(f)+length*(az*.5+ax*bend)
        const ty=y+h*f+length*(pitch*.5-sag)
        const dx=cos(a), dz=sin(a)
        for(let j=0;j<2;j++)for(const side of [-1,1]) {
          const d=j*length*.47
          const fan=length*(.14+.065*j)*side
          this.point(tx+dx*d-dz*fan*cos(roll),ty+d*(.21+.34*t)+fan*sin(roll),
            tz+dz*d+dx*fan*cos(roll),dx*.72,.7+side*.25,dz*.72,
            tiles[8],j,(side+1)*.5,tint,light*(.62+.46*j),.02+.036*j)
        }
        this.quad()
      }
    }
  }
}

function canopyMaterial(renderer, elapsed, low, sunDepth, blades=false,manager) {
  const map = blades?null:foliage()
  if(map){
    map.colorSpace = THREE.SRGBColorSpace
    map.anisotropy=low?1:2
  }
  const material = new THREE.MeshLambertMaterial({
    map, side: THREE.DoubleSide, vertexColors: true, alphaTest: blades ? 0 : low ? .29 : .22,
    alphaToCoverage: !low&&!blades,
  })
  material.onBeforeCompile = shader => {
    shader.uniforms.uGustTime = elapsed
    shader.uniforms.valleyFloor = valleyFloor
    softenSun(shader,sunDepth,low)
    shader.vertexShader = 'attribute float flutter, billboard; uniform float uGustTime, valleyFloor;\n' +
      shader.vertexShader.replace('#include <fog_vertex>',ridgeFogVertex)
      .replace('#include <begin_vertex>', `
      #include <begin_vertex>
      // Rotate low-detail single-plane trees around their own trunks so
      // they retain a full silhouette as the camera crosses the valley.
      if (billboard != 0.) {
        vec2 axis = position.xz - normalize(normal.xz) * abs(billboard);
        vec2 toward = normalize(cameraPosition.xz - axis);
        transformed.xz = axis + billboard * vec2(toward.y, -toward.x);
      }
      float breeze = sin(position.z * 0.23 + position.x * 0.21 - uGustTime * 1.48);
      float ripple = sin(position.y * 1.41 + position.x * 2.17 - uGustTime * 3.83);
      float gust = .68 + .29 * sin(.06*position.z + .14*position.x - .64*uGustTime);
      transformed.xz += flutter * vec2(breeze + ripple * .35, ripple * .44) * gust;
    `)
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <normal_fragment_begin>', `
        #include <normal_fragment_begin>
        normal *= faceDirection;
      `)
    if(blades)return
    shader.fragmentShader = shader.fragmentShader
      .replace('#include <map_fragment>', `
        // Let tiny crowns merge to a filtered silhouette while retaining
        // the individual lobes of trees close to the camera.
        bool shrub = (vMapUv.x > .75 && vMapUv.y > .4 && vMapUv.y < .6) || vMapUv.y < .2;
        bool herb = vMapUv.y > .2 && vMapUv.y < .4;
        bool needles = vMapUv.y > .4 && vMapUv.y < .6 && vMapUv.x < .75;
        bool crown = vMapUv.y>.6 && vMapUv.x<.9375;
        float distanceFade=smoothstep(33.,120.,length(vViewPosition));
        float bias=mix(shrub || herb ? -.42 : -.26,crown ? .19 : .1,distanceFade);
        diffuseColor *= texture2D(map, vMapUv, bias);
        bool foliage = vMapUv.x < .9375 || vMapUv.y < .6;
        vec3 panel = normalize(cross(dFdx(vViewPosition), dFdy(vViewPosition)));
        float facing = abs(dot(panel, normalize(vViewPosition)));
        if (foliage) {
          // Mip averages include transparent black between the leaves.
          // Restore some radiance at partially covered silhouette pixels.
          diffuseColor.rgb *= inversesqrt(max(.34,diffuseColor.a+distanceFade*.18));
          if(crown) diffuseColor.a *= 1.+.11*distanceFade;
          if(herb) diffuseColor.a *= 1.18;
          diffuseColor.a *= needles ? smoothstep(.035,.23,facing) : smoothstep(.1,.39,facing);
        }
      `)
      .replace('#include <opaque_fragment>', `
        // Forward scattering through thin leaves and the fine outer needles.
        // directLight.color includes the directional shadow visibility.
        #if NUM_DIR_LIGHTS > 0
          if(foliage) {
            float back = max(0.,dot(-geometryViewDir,directLight.direction));
            float glint = pow(back, 5.)*(.32+.68*(1.-abs(dot(geometryNormal,geometryViewDir))));
            // Only exposed outer sprays transmit full backlight. At a
            // distance the shaded interior accounts for most of a crown.
            if(crown) {
              glint *= .79-.54*distanceFade;
              outgoingLight -= reflectedLight.directDiffuse*(.09+.28*distanceFade);
            }
            outgoingLight += reflectedLight.indirectDiffuse*(shrub? .32:.19);
            outgoingLight += diffuseColor.rgb * directLight.color * vec3(.365,.35,.261)*glint;
            // The cuticle reflects broad spectrum sky light, particularly
            // at the sunward edge of a bough. Ease the yellow cast there.
            float luma=dot(outgoingLight,vec3(.21,.72,.07));
            outgoingLight=mix(outgoingLight,vec3(luma),.038+.098*smoothstep(.115,.44,luma));
          }
        #endif
        #include <opaque_fragment>
      `)
  }
  return material
}

export function createForest({scene,camera,renderer,landscape,low,sunDepth,assets},spatial=true) {
  const group = new THREE.Group()
  group.name = 'Riparian forest'
  scene.add(group)
  const elapsed = { value:0 }
  const material = canopyMaterial(renderer,elapsed,low,sunDepth,false,assets)
  const surfaceAt=terrainSampler(landscape?.bedGeo)
  const patches = new Map(), understory = new Map()
  function tuftPair(batch,x,y,z,w,h,angle,tile,tint,margin){
    // Where the bank runs obliquely to the valley, trace the taller fan
    // along it.
    if(margin<1.65){
      const side=x<center(z) ? -1 : 1
      const slope=center(z+.5)-center(z-.5)+side*(width(z+.5)-width(z-.5))
      if(abs(slope)>.68){
        // Project the lowest clumps down to the toe along the local
        // shore normal (1,-slope). Keep flowers on higher ground.
        if(margin<.71 && tile!==13){
          const toe=-.07+.08*sin(angle)
          const dx=side*(toe-margin)*(1-smooth(.28,.71,margin))/(1+slope*slope)
          const tx=x+dx,tz=z-slope*dx,ty=surfaceAt(tx,tz)
          if(!blocked(tx,ty,tz,0)){x=tx;y=ty;z=tz}
        }
        const yaw=Math.atan2(1,slope)+(side<0 ? PI : 0)+.48*sin(angle)
        const turn=sin(angle*2)<0 ? -1 : 1
        batch.tuft(x,y,z,w*.8,h,yaw,tile,tint,h*(.31+.14*cos(angle)),surfaceAt,.018,true)
        batch.tuft(x,y,z,w*.54,h*.81,yaw+turn*(1.19+.28*cos(angle)),
          tile===12||tile===13 ? 11 : tile,tint,h*(.14+.085*cos(angle)),surfaceAt,.09,true)
        return
      }
    }
    batch.tuft(x,y,z,w,h,angle,tile,tint,.32*h,surfaceAt)
    batch.tuft(x,y,z,w*1.32,h*.81,angle+2.23,tile===13?11:tile,tint,.46*h,surfaceAt)
  }
  // Index the same tapered stem segments used to build the bark. No
  // mesh raycasts on a moving camera, and leaves stay permeable.
  // Crown centres for directions outside the underwater camera image.
  // No branch planes or per-frame animation data are needed there.
  const crowns=[]
  function recordTree(x,y,z,r){
    if(abs(x-center(z))<80)crowns.push(x,y,z,r)
  }
  const trunks=new Map()
  function recordStem(path) {
    for(let i=1;i<path.length;i++){
      const [x,y,z,r]=path[i-1], [tx,ty,tz,tr]=path[i]
      if(Math.max(z,tz)<ZMIN-50 || Math.min(z,tz)>ZMAX+50 || abs(x-center(z))>42)continue
      const u=tx-x,v=ty-y,w=tz-z, inv=1/(u*u+v*v+w*w)
      const segment={x,y,z,r,u,v,w,dr:tr-r,inv}
      const pad=Math.max(r,tr)+.45
      for(let a=floor((Math.min(x,tx)-pad)/4);a<=floor((Math.max(x,tx)+pad)/4);a++)
        for(let b=floor((Math.min(z,tz)-pad)/4);b<=floor((Math.max(z,tz)+pad)/4);b++){
          const key=b*128+a
          if(!trunks.has(key))trunks.set(key,[])
          trunks.get(key).push(segment)
        }
    }
  }
  function trunkAt(x,y,z) {
    const nearby=trunks.get(floor(z/4)*128+floor(x/4))
    if(!nearby)return false
    for(const a of nearby){
      const dx=x-a.x,dy=y-a.y,dz=z-a.z
      const t=Math.max(0,Math.min(1,(dx*a.u+dy*a.v+dz*a.w)*a.inv))
      if((dx-t*a.u)**2+(dy-t*a.v)**2+(dz-t*a.w)**2 < (a.r+t*a.dr+.42)**2)return true
    }
    return false
  }
  function patch(x,z) {
    const key = floor(z/71)*100 + floor(x/100)
    if(!patches.has(key)) patches.set(key,new Patch(recordStem,recordTree))
    return patches.get(key)
  }

  // Index the talus once to keep tree bases off exposed boulders.
  const bins = new Map()
  for(const r of rocks) {
    const m = Math.max(r.rx,r.rz)+0.35
    for(let k=floor((r.z-m)/6);k<=floor((r.z+m)/6);k++) {
      if(!bins.has(k)) bins.set(k,[])
      bins.get(k).push(r)
    }
  }
  function blocked(x,y,z,pad) {
    return bins.get(floor(z/6))?.some(r =>
      y < r.y + r.ry*0.86 && abs(x-r.x)<r.rx+pad && abs(z-r.z)<r.rz+pad &&
        ((x-r.x)/(r.rx+pad))**2 + ((z-r.z)/(r.rz+pad))**2 < 1.02)
  }

  const pick = rand(1437), shape = rand(5327), thinning=rand(9546)
  for(const side of [-1,1]) {
    for(let row=ZMIN-92;row<ZMAX+70;row+=4.15) {
      for(let col=0;col<150;col+=col<42 ? 4.45 : 7.5) {
        const z=row+pick()*3.92
        const distance=col+1.32+pick()*3.58
        const x=center(z)+side*(width(z)+distance)
        const vigor=noise(x*0.076,z*0.076)
        if(pick()>(col>40 ? 0.57 : 0.72)+0.39*vigor) continue
        const surface=ground(x,z)
        if(blocked(x,surface,z,0.29) || abs(ground(x,z+1)-surface)>1.5 || abs(ground(x+1,z)-surface)>1.4) continue
        const y=surfaceAt(x,z)
        const h=(8.5+pick()*16.5+4.2*vigor)*(pick()<0.12 ? 0.51 : 1)
        const shade = (.82+.45*pick())*(col<22 ? 1.05 : .94)
        const warm=smooth(-.34,.46,noise(x*.061,z*.081))
        const tint = [shade*(.75+warm*.47+pick()*.24),shade*(.92+pick()*.19),shade*(.73+pick()*.32-.16*warm)]
        const batch=patch(x,z)
        if(distance<16 && row>ZMIN-20 && row<ZMAX+20) {
          batch.pine(x,y-0.12,z,h,tint,shape,low,distance<4.4 ? surfaceAt : null,0,low&&distance>=11)
        } else {
          const angle=shape()*PI
          const w=h*(0.29+shape()*0.19)
          let tile=floor(shape()*5)
          const leanX=(shape()-0.5)*h*0.066, leanZ=(shape()-0.5)*h*0.066
          let reach=1
          if(distance>24){
            const stand=noise(.031*x+38,.039*z)
            const clearing=smooth(.24,.72,stand)
            if(thinning()<.73*clearing+(distance>73 ? .21:0))continue
            reach=(1.-.54*clearing)*(.97-.24*stand)
            if(noise(.031*x,.034*z)>.24){
              tile=thinning()<.5 ? 0:3
              tint[0]*=.78
              tint[1]*=.88
              tint[2]*=1.32
            }
          }
          batch.foliage(x,y-h*.052,z,w*reach,h*reach,angle,tile,tint,leanX,leanZ,.061,true)
        }
      }
    }
  }
  // Further out, successive stands of ponderosa, fir, cottonwood and
  // aspen, one every 50-120 m of valley on alternating sides.
  const fir=0,pine=1,cottonwood=2,aspen=3
  const hues=[[.58,.82,1.06],[.92,.97,.76],[.52,.79,.78],[1.03,1.02,.65]]
  const woods=rand(11276)
  for(let cz=ZMIN-60+woods()*50;cz<ZMAX+80;cz+=50+70*woods()){
    const side=woods()<.5?-1:1
    const cx=center(cz)+side*(width(cz)+32+40*woods())
    const rx=12+18*woods(),rz=9+12*woods(),maximum=9+23*woods()
    const count=floor(10+.05*rx*rz),dominant=floor(woods()*4)
    const shade=.78+.26*woods()
    for(let i=0;i<count;i++) {
      const a=woods()*PI*2, r=Math.sqrt(woods())
      const x=cx+r*rx*cos(a), z=cz+r*rz*sin(a)
      const y=surfaceAt(x,z)
      if(y<level(z)+0.28||abs(x-center(z))-width(z)<24) continue
      const kind=woods()<.81?dominant:floor(woods()*4)
      const gain=shade*(.74+woods()*.44)
      const tint=hues[kind].map(c=>c*gain)
      const tile=kind===fir ? (woods()<.61?0:3) : kind===pine ? [1,2,4][floor(3*woods())]:5
      // Cottonwoods beneath mature conifers stay under the top canopy.
      const reach=kind===cottonwood && dominant<=pine ? .61:1
      const h=maximum*reach*(.59+.62*woods())*(1.07-.38*r*r)
      const w=h*([.35,.51,.88,.52][kind])*(.83+.42*woods())
      patch(x,z).foliage(x,y-h*.044,z,w,h,woods()*PI,
        tile,tint,(woods()-.5)*h*.15,(woods()-.5)*h*.09,.048,true)
    }
  }
  // Plant counts below are per 460 m of valley.
  const span=(ZMAX-ZMIN)/460
  // Clonal stands on damp terraces. Members of each stand share a crown
  // colour but grow at different rates and bend toward the open water.
  // A fifth of them stand right at the bank.
  const grove=rand(71831)
  for(const side of [-1,1]) {
    for(let j=0;j<41*span;j++) {
      const near=grove()<.2
      const z0=ZMIN+18+grove()*(ZMAX-ZMIN-31)
      const distance=1.6+grove()*(near?4:17)
      const gold=grove()**2
      const alder=grove()<.58
      const size=5.6+grove()*9.3
      const count=floor(4+grove()*6)
      for(let k=0;k<count;k++) {
        const z=z0+(grove()-.5)*13
        const d=Math.max(.97,distance+(grove()-.5)*7)
        const x=center(z)+side*(width(z)+d)
        const y=surfaceAt(x,z)
        if(blocked(x,y,z,.25) || abs(ground(x,z+.65)-y)>.7)continue
        const h=size*(.47+grove()*.64), w=h*((alder? .62:.39)+grove()*.25)
        const tint=[.73+gold*.53,.89+grove()*.21,.79+grove()*.27]
        const batch=patch(x,z)
        if(d<7.6 && z>ZMIN-20 && z<ZMAX+20) {
          batch.broadleaf(x,y-.079,z,h,w,tint,shape,side,low,alder,low&&d>=5.3)
        } else {
          const leanX=h*((grove()-.5)*.28-side*.087), leanZ=h*(grove()-.5)*.25
          batch.foliage(x,y-h*.048,z,w,h,grove()*PI,5,
            tint,leanX,leanZ,.086,true)
        }
      }
    }
  }
  // Willow and young broadleaf clumps give way to low sedges at the water.
  const r=rand(3025)
  const bank=rand(923)
  for(const side of [-1,1]) {
    // Larger willows bend out over the quieter shallows, one every 15-30 m.
    // Stagger the leading shoots so their sprays drape toward the surface.
    for(let z0=ZMIN+bank()*20;z0<ZMAX;z0+=15+15*bank()) {
      const height=3.5+bank()*3.37, kind=bank()
      for(let k=0;k<9;k++) {
        const z=z0+(bank()-.5)*k*.68
        const distance=.74+bank()*.79
        const x=center(z)+side*(width(z)+distance)
        const y=surfaceAt(x,z)
        if(blocked(x,y,z,.17) || y-level(z)<.07 || abs(ground(x,z+.55)-y)>.71)continue
        const tint=[.72+bank()*.42,.94+bank()*.13,.79+bank()*.31]
        const form=rand(1167+floor(z0*701))
        if(kind<.08){
          // A low willow leans back toward the gravel shelf.
          patch(x,z).willow(x,y,z,height*.71,[.72,.85,.73],form,side,low,level(z),surfaceAt,-.28)
        }else if(kind<.6&&rapids(z)>.3||kind<.3){
          // Fast water favours compact regrowth on the exposed shore.
          for(let j=0;j<6;j++) {
            const a=j*2.4, h=height*(.23+.32*form())
            patch(x,z).spray(x,y-.21,z,h*1.36,h,a,.44,.33*form(),17,
              [.68,.81,.85],.69+form()*.31,!low)
          }
        }else if(kind<.72){
          patch(x,z).broadleaf(x,y-.14,z,height*1.17,height,
            [.97,.94,.74],form,side,low,kind>.32)
        }else{
          patch(x,z).willow(x,y,z,height,tint,form,side,low,level(z),surfaceAt)
        }
        break
      }
    }
    for(let i=0;i<1400*span;i++) {
      const z=ZMIN+r()*(ZMAX-ZMIN)
      const distance=0.61+22*r()**1.66
      const x=center(z)+side*(width(z)+distance)
      const y=surfaceAt(x,z)
      if(blocked(x,y,z,0) || abs(ground(x,z+0.42)-y)>0.69) continue
      const lush=.77+.4*noise(x*.21,z*.25)
      const h=(.63+(distance>1.9 ? 3.3 : 1.15)*r()**2)*lush
      const gold=smooth(0.02,0.6,noise(x*.12,z*.15))
      const hue=r(), tint=[0.66+0.33*hue+gold*.72,0.81+gold*0.11,0.76+0.37*r()]
      const angle=r()*2*PI, w=h*(1.09+r()*0.79)
      const batch=patch(x,z)
      if(distance<6.4 && z>ZMIN-20 && z<ZMAX+20 && h>.76) {
        for(let k=0;k<3;k++) {
          const a=angle+k*2.24
          batch.spray(x,y-.12*h,z,w*.81,h*(k===0?1:.64+.24*r()),a,
            .28+r()*.46,.56*(r()-.5),distance<3.5?19:k===2?16:17,tint,1.)
        }
      } else {
        batch.foliage(x,y-.11*h,z,w,h,angle,
          distance<3.5 || r()<.55 ? 15 : 10,tint,cos(angle)*h*.3,sin(angle)*h*.29,0.045,true)
      }
    }
    for(let i=0;i<(low ? 6800 : 11200)*span;i++) {
      const z=ZMIN+r()*(ZMAX-ZMIN)
      const distance=0.21+10*r()**1.72
      const x=center(z)+side*(width(z)+distance), y=surfaceAt(x,z)
      if(y-level(z)<0.042 || blocked(x,y,z,0) || abs(ground(x,z+0.25)-y)>0.44) continue
      const lush = noise(x*0.38,z*0.38)
      if(lush< -0.54) continue
      const sedge=distance<1.6 && lush>.21 && noise(.71*x,.71*z)>-.17
      const tile = lush>.48 && r()<.21 ? 13 : distance>1.7 && r()<.28 ? 14 :
        sedge || r()<.17 ? 12 : 11
      const tint=[.91-.21*lush,.98,.79]
      const h=(.2+.57*r()+.21*lush)*(sedge?1.39:1)
      const angle=r()*2*PI, w=h*(1.44+r()*.73)
      const band=floor(z/42)
      if(!understory.has(band)) understory.set(band,new Patch(recordStem,recordTree))
      const batch=understory.get(band)
      if(distance>4.3){
        batch.foliage(x,y-h*.12,z,w,h,angle,tile,tint,0,0,.06*h,true)
      }else tuftPair(batch,x,y,z,w,h,angle,tile,tint,distance)
    }
  }
  for(const batch of patches.values()) batch.attach(group,material)
  const details=[]
  for(const [band,batch] of understory) {
    const mesh=batch.attach(group,material)
    mesh.name='Sedges, ferns and lupines'
    mesh.geometry.userData.herbs=true
    mesh.castShadow=!low
    details.push({mesh,z:42*(band+.5)})
  }
  patches.clear()
  understory.clear()
  installSpanCulling(group,spatial)
  return {group,trunkAt,crowns:new Float32Array(crowns),update(_dt,time){
    elapsed.value=time
    // Draw the nearest patches first. The cutouts reject hidden rock
    // and bed samples before their terrain shaders need to run.
    // The camera and its planar mirror share this ground position.
    const {x,z}=camera.position
    for(const mesh of group.children) {
      const c=mesh.geometry.boundingSphere.center
      const d2=(c.x-x)**2+(c.z-z)**2
      mesh.renderOrder=-1/(1+d2)
    }
    // Tiny grass sprays become subpixel in the distant valley. Cull these
    // bands separately to preserve the full silhouettes of the trees.
    for(const strip of details)
      strip.mesh.visible=abs(camera.position.z-strip.z)<(low ? 103 : 176)
  }}
}
