import {CanvasTexture,DataTexture,LinearFilter,LinearMipmapLinearFilter} from '../node_modules/three/build/three.module.js'

function random(seed){
  return ()=>((seed=Math.imul(seed,1664525)+1013904223>>>0)/4294967296)
}

export function foliage(){
  const canvas=document.createElement('canvas')
  canvas.width=2048
  canvas.height=2560
  const g=canvas.getContext('2d'),rand=random(78)
  function twig(x,y,u,v,width,color){
    g.strokeStyle=color
    g.lineWidth=width
    g.beginPath()
    g.moveTo(x,y)
    g.lineTo(u,v)
    g.stroke()
  }
  // The forest atlas uses about 30,000 sprays. Rasterize a palette of
  // sprays once, then stamp them at twig scale instead of tracing nearly
  // a million coloured ellipses while the player waits.
  const sprays=document.createElement('canvas'),leaf=random(79)
  sprays.width=32*84
  sprays.height=16*64
  const ink=sprays.getContext('2d')
  for(let i=0;i<512;i++){
    const x=i%32*84+42,y=(i>>5)*64+32,shade=70+leaf()*95
    for(let j=0;j<28;j++){
      const k=shade+leaf()*65
      ink.fillStyle='rgb('+k*.85+','+k+','+k*.69+')'
      ink.beginPath()
      ink.ellipse(x+(leaf()-.5)*56,y+(leaf()-.5)*42,9.8,3.64,leaf()*3,0,7)
      ink.fill()
    }
  }
  function cluster(x,y,r){
    const i=Math.floor(rand()*512),h=r*64/28
    g.drawImage(sprays,i%32*84,(i>>5)*64,84,64,x-1.5*r,y-.5*h,3*r,h)
  }
  for(let tree=0;tree<6;tree++){
    const x=tree*320+160
    twig(x,1014,x,22,10,'#675744')
    for(let y=928;y>18;y-=4){
      const width=128*Math.pow(y/930,.6)*(tree===5?1.3:1)
      const size=(.34+.66*rand())*width
      for(const side of [-1,1]){
        const dy=(rand()-.24)*size*.52
        twig(x,y,x+side*size,y+dy,4,'#465544')
        for(let j=0;j<9;j++)cluster(x+side*size*j/9,y+dy*j/9,8+rand()*14)
      }
    }
  }
  for(let x=1920;x<2048;x++){
    const k=66+rand()*82
    twig(x,0,x,1024,2,'rgb('+k+','+k*.86+','+k*.7+')')
  }
  for(let tile=0;tile<12;tile++){
    const x=512*(tile%4), y=1024+512*Math.floor(tile/4)
    g.save()
    g.translate(x,y)
    g.beginPath()
    g.rect(6,6,500,500)
    g.clip()
    if(tile<3){g.translate(0,512);g.rotate(-Math.PI/2)}
    for(let i=0;i<55;i++){
      const u=rand()*460+26,v=20+rand()*355
      twig(256,510,u,v,4,'#839052')
      for(let j=1;j<=9;j++)cluster(256+(u-256)*j/9,510+(v-510)*j/9,15+rand()*14)
    }
    g.restore()
  }
  return new CanvasTexture(canvas)
}

function filteredMap(pixels,size){
  const map=new DataTexture(pixels,size,size)
  map.generateMipmaps=true
  map.minFilter=LinearMipmapLinearFilter
  map.magFilter=LinearFilter
  map.needsUpdate=true
  return map
}

// Use periodic noise at three wavelengths so foam breaks into connected streaks.
export function frothMap(){
  const rand=random(38),size=256
  const pixels=new Uint8Array(size*size*4).fill(255)
  for(let channel=0;channel<3;channel++){
    const n=16<<channel
    const field=Float32Array.from({length:n*n},rand)
    const sample=(x,y)=>field[(y%n)*n+x%n]
    for(let j=0;j<size;j++)for(let i=0;i<size;i++){
      const u=i*n/size,v=j*n/size,x=Math.floor(u),y=Math.floor(v)
      const row=k=>sample(x,k)*(1-u+x)+sample(x+1,k)*(u-x)
      const noise=row(y)*(1-v+y)+row(y+1)*(v-y)
      pixels[4*(j*size+i)+channel]=193*noise+60*rand()
    }
  }
  return filteredMap(pixels,size)
}
