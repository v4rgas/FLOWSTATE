import {ground} from './world.js';

export function prepareBedTile(geometry,box,columns){
  // Long reaches run along z, wide terraces across x.
  const across=box.max.x-box.min.x>1.5*(box.max.z-box.min.z);
  geometry.userData.bedSpans=orderBedGrid(geometry.index.array,columns,across);
}

// The bed is a continuous grid, but a camera usually sees a strip of
// each tile. Traverse short strips across the longer world-space axis
// and split each strip into small boxes. Only the ends are culled, so
// the draw stays contiguous and the shadow still gets the full tile.
export function orderBedGrid(index,columns,across){
  const rows=index.length/(6*columns);
  if(!Number.isInteger(columns)||columns<1||!Number.isInteger(rows)||rows<1)
    throw new RangeError('Invalid bed grid');
  const bands=across?columns:rows,runs=across?rows:columns;
  const stepBand=across?1:columns,stepRun=across?columns:1;
  const strip=6,block=5;
  const offsets=new Uint32Array(1+Math.ceil(bands/strip)*Math.ceil(runs/block));
  const original=index.slice();
  let offset=0,k=0;
  // Two adjacent columns of seven vertices fit a 16-entry cache.
  for(let b=0;b<bands;b+=strip){
    const last=Math.min(bands,b+strip);
    for(let r=0;r<runs;r++){
      if(r%block===0)offsets[k++]=offset;
      for(let y=b;y<last;y++){
        const cell=6*(y*stepBand+r*stepRun);
        for(let t=0;t<6;t++)index[offset++]=original[cell+t];
      }
    }
  }
  offsets[k]=offset;
  return offsets;
}

// The bed mesh is coarsely tessellated away from the channel. Reconstruct
// the triangle that is actually drawn.
export function bedSampler(bed) {
  if (!bed?.attributes?.position) return (x,z)=>ground(x,z)
  const p=bed.attributes.position
  let cols=1
  while (cols<p.count && p.getZ(cols)===p.getZ(0)) cols++
  const end=p.count/cols-1
  function height(i) { return p.getY(i) }
  return (x,z)=>{
    let lo=0,hi=end
    while (hi-lo>1) {
      const k=(hi+lo)>>1
      if (z<p.getZ(k*cols)) hi=k
      else lo=k
    }
    const a=lo*cols
    const v=(z-p.getZ(a))/(p.getZ(a+cols)-p.getZ(a))
    lo=a;hi=a+cols-1
    while (hi-lo>1) {
      const k=(hi+lo)>>1
      if (x<p.getX(k)*(1-v)+p.getX(k+cols)*v) hi=k
      else lo=k
    }
    const diagonal=p.getX(lo+cols)*v+p.getX(hi)*(1-v)
    const y=height(lo+cols)*v+height(hi)*(1-v)
    const i=x<diagonal?lo:lo+cols
    return y+(x-diagonal)*(height(i+1)-height(i))/(p.getX(i+1)-p.getX(i))
  }
}
