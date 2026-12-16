// A metre grid in world coordinates resolves the near-shore shelves more
// closely than the 44 cells across the channel. The bed and the stage are
// static, so each row is cached once and a tile only moves with the boat.
import * as T from '../node_modules/three/build/three.module.js';
import {center,width,level,ground,river,clamp} from './world.js';

export const bedSize=64;

function section(z){
  const mid=center(z),w=width(z),water=level(z);
  const left=Math.floor(mid-w)-4,right=Math.ceil(mid+w)+4;
  const bottom=new Float32Array(right-left).fill(NaN);
  const gap=new Float32Array(right-left).fill(Infinity);
  // Stone clearance is the water above the crown of any rock here.
  for(const r of river.rocksNear(z-5,z+5)){
    const radius=Math.max(r.rx,r.rz),v=z-r.z;
    if(Math.abs(v)>=radius)continue;
    const c=Math.cos(r.rot),s=Math.sin(r.rot);
    const end=Math.min(right,Math.ceil(r.x+radius));
    for(let x=Math.max(left,Math.floor(r.x-radius));x<end;x++){
      const u=x+.5-r.x;
      const a=((c*u-s*v)/r.rx)**2+((s*u+c*v)/r.rz)**2;
      if(a<1)gap[x-left]=Math.min(gap[x-left],water-r.y-r.ry*Math.sqrt(1-a));
    }
  }
  return {water,left,right,bottom,gap};
}

export function makeWakeBed(){
  const data=new Uint8Array(bedSize*bedSize),rows=new Map();
  const texture=new T.DataTexture(data,bedSize,bedSize,T.RedFormat);
  texture.magFilter=texture.minFilter=T.LinearFilter;
  // The launch uses a 1.3 m stencil. A wet pair of endpoints can
  // straddle a dry rock. Cache depth and a conservative clearance flag
  // together so checking both costs no extra simulation texture reads.
  let wide,wideVersion=-1;
  function wideBed(){
    if(!wide){
      wide=new T.DataTexture(new Uint8Array(2*data.length),bedSize,bedSize,T.RGFormat);
      wide.magFilter=wide.minFilter=T.LinearFilter;
    }
    if(wideVersion===texture.version)return wide;
    const out=wide.image.data,n=bedSize;
    for(let j=0,k=0;j<n;j++)for(let i=0;i<n;i++,k++){
      // Raw 34 is 3.125 cm of water. Flag any dry node and all
      // neighbours a Chebyshev distance of one grid cell from it.
      // Match the texture's clamp-to-edge extension. In a uniform
      // fallback bed even probes beyond the tile see open water.
      const left=i?k-1:k,right=i+1<n?k+1:k;
      const down=j?n:0,up=j+1<n?n:0;
      const clear=Math.min(data[left-down],data[k-down],data[right-down],
                           data[left],data[k],data[right],
                           data[left+up],data[k+up],data[right+up])>=34;
      out[2*k]=data[k];
      out[2*k+1]=clear?255:0;
    }
    wideVersion=texture.version;
    wide.needsUpdate=true;
    return wide;
  }
  const tile={texture,wideBed,x:NaN,z:NaN,update};
  function update(x,z){
    // The motor patch reaches 24.96 m astern at most. Leave another
    // metre for the stencil and several metres for motion between ticks.
    const x0=Math.floor(x)-bedSize/2,z0=Math.floor(z)-bedSize/2;
    if(Math.abs(x0-tile.x)<5&&Math.abs(z0-tile.z)<5)return;
    tile.x=x0;tile.z=z0;
    // Keep only rows near the tile, so the cache stays bounded on a long run.
    for(const row of rows.keys())if(row<z0-bedSize||row>z0+2*bedSize)rows.delete(row);
    data.fill(0);
    for(let j=0;j<bedSize;j++){
      const row=z0+j;
      if(!rows.has(row))rows.set(row,section(row+.5));
      const {water,left,right,bottom,gap}=rows.get(row);
      const end=Math.min(right,x0+bedSize);
      for(let i=Math.max(left,x0);i<end;i++){
        const k=i-left;
        if(!Number.isFinite(bottom[k]))bottom[k]=water-ground(i+.5,row+.5);
        // Signed water column, -0.50 .. 3.48 m. Interpolate across the
        // shoreline before discarding dry cells, not after clamping.
        data[j*bedSize+i-x0]=clamp(Math.round(64*Math.min(bottom[k],gap[k]))+32,0,255);
      }
    }
    texture.needsUpdate=true;
  }
  return tile;
}
