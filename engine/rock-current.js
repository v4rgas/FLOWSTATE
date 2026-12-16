// A free-slip boundary for the 8 Hz tracer velocities. A dry cell has
// zero velocity, yet bilinear interpolation of its wet neighbours can
// point straight through the rock. Project near the waterline before
// interpolating so CPU contacts and the GPU film see the same bend.
import {width,center,level,smooth,clamp} from './world.js';

function contact(range,radius,dip,height,span) {
  if(dip>=height)return 0;
  const q=Math.max(0,dip/height),rim=radius*Math.sqrt(1-q*q);
  // Keep the wall inside the interpolation footprint. A half-linear
  // shoulder lets adjacent paths separate as soon as they clear it.
  const t=clamp((range-rim-.35*span)/(.75*span+.45*rim),0,1);
  return smooth(0,.15,height-dip)*(1-.5*(t+t*t*(3-2*t)));
}

export function createRockCurrent(rocks,grid) {
  const {nx,nz,dz,vx,vz,depth,row:rowOf,station}=grid,entries=[];
  for(const {x,y,z,rx,ry,rz,rot} of rocks){
    if(y+ry<level(z)+.1)continue;
    const c=Math.cos(rot),s=Math.sin(rot),cross=Math.hypot(rx*c,rz*s);
    if(cross<.45||Math.abs(x-center(z))>width(z)+cross)continue;
    const size=smooth(.18,.53,cross);
    const span=1.5*Math.max(rx,rz)+2*dz;
    const lo=Math.max(0,Math.floor(rowOf(z-span)+.5));
    const hi=Math.min(nz,Math.ceil(rowOf(z+span)+.5));
    for(let j=lo;j<hi;j++){
      const row=station(j),along=row-z,dip=level(row)-y;
      if(dip>=ry)continue;
      const half=width(row),mid=center(row),step=2*half/nx;
      const da=.5*(center(row+dz)-center(row-dz));
      const db=.5*(width(row+dz)-width(row-dz));
      const grade=(level(row+.5*dz)-level(row-.5*dz))/dz;
      const i0=Math.max(0,Math.floor((x-mid+half-span)/step));
      const i1=Math.min(nx,Math.ceil((x-mid+half+span)/step));
      for(let i=i0;i<i1;i++){
        const u=(2*i+1)/nx-1,across=mid+half*u-x;
        const localX=(c*across-s*along)/rx,localZ=(s*across+c*along)/rz;
        const range=Math.hypot(across,along);
        if(range<1e-6)continue;
        // The gradient of the rotated hydraulic roof includes the
        // longitudinal grade. One bilinear footprint spans both the
        // width of a column and the shear of a mapped channel row.
        const gx=c*localX/rx+s*localZ/rz;
        const gz=c*localZ/rz-s*localX/rx+Math.max(0,dip)*grade/(ry*ry);
        const norm=Math.hypot(gx,gz);
        if(norm<1e-6)continue;
        const a=gx/norm,b=gz/norm;
        const shift=da+u*db,alongNormal=b*dz+a*shift;
        const facing=alongNormal/Math.hypot(shift,dz);
        // Give a passing jet room to detach into the lee. Keeping the
        // full turn past both shoulders crowds tracers on the way out.
        const taper=1.15-.15*facing*facing-.55*Math.max(0,facing);
        const cell=Math.hypot(a*step,alongNormal)*taper;
        const radius=range/Math.hypot(localX,localZ);
        const wet=size*contact(range,radius,dip,ry,cell);
        if(wet<=0)continue;
        entries.push({k:j*nx+i,wet,bank:0,
          xx:1.08*a*a-.08,xz:1.08*a*b,zz:1.08*b*b-.08});
      }
    }
  }
  // Both samplers clamp to the first cell centre at each bank. A bank
  // record has slope m and normalizer 1/(1+m²).
  for(let j=0;j<nz;j++){
    const z=station(j),lo=z-.5*dz,hi=z+.5*dz;
    const da=(center(hi)-center(lo))/dz,db=(width(hi)-width(lo))/dz;
    for(const side of [-1,1]){
      const k=j*nx+(side<0?0:nx-1),m=da+side*db;
      entries.push({k,xx:0,xz:m,zz:0,wet:1/(1+m*m),bank:1});
    }
  }
  entries.sort((a,b)=>a.k-b.k);
  const index=Uint32Array.from(entries,e=>e.k),data=new Float32Array(5*index.length);
  for(let i=0;i<entries.length;i++){
    const {xx,xz,zz,wet,bank}=entries[i];
    data.set([xx,xz,zz,wet,bank],5*i);
  }
  // Compute the effect on the section current first. High and Economy
  // then add the same local pressure response as on the original grid.
  // Keep those bounded increments independent of the contact correction.
  const active=new Uint32Array(index.length),delta=new Float64Array(index.length*2);
  let count=0;
  function project(){
    count=0;
    for(let i=0;i<index.length;){
      const k=index[i];
      let xx=0,xz=0,zz=0,n=0,m=0,bank=0;
      do{
        const p=5*i;
        if(data[p+4]){
          m=data[p+1];
          bank=data[p+3];
          i++;
          continue;
        }
        const w=data[p+3];
        // Blend overlapping crowns smoothly, favouring the closest.
        const q=w*w,r=q*q,t=r*w;
        n+=r;
        xx+=t*data[p];xz+=t*data[p+1];zz+=t*data[p+2];
        i++;
      }while(index[i]===k);
      if(!depth[k]||(!n&&!bank))continue;
      const scale=n?1/n:0,x=vx[k],z=vz[k];
      // Redirect part of the slowing current down the flank. Limit
      // the tangential boost to 8% and the final speed to the input.
      let u=x-(xx*x+xz*z)*scale,v=z-(xz*x+zz*z)*scale;
      if(bank){
        const q=(u-m*v)*bank;
        // A turn at the bank could steer back into an adjacent
        // stone. Project its resistance onto the bank tangent
        // (m,1) to slow the current in the wedge between them.
        const pass=1-clamp((m*m*xx+2*m*xz+zz)*scale*bank,0,1);
        u=(u-q)*pass;v=(v+m*q)*pass;
      }
      const before=x*x+z*z,after=u*u+v*v;
      const f=after>before?Math.sqrt(before/after):1;
      active[count]=k;
      delta[2*count]=f*u-x;
      delta[2*count+1]=f*v-z;
      count++;
    }
  }
  function commit(){
    for(let i=0;i<count;i++){
      const k=active[i];
      vx[k]+=delta[2*i];
      vz[k]+=delta[2*i+1];
    }
  }
  return {project,commit};
}
