// Depth-integrated, quasi-steady hydraulics on a channel-fitted grid, with
// live pressure waves on top. The bed is fixed: grain mixes and turbidity
// come from the course and are computed once. See MODEL.md for the
// discretization.
import {ZMIN, ZMAX, center, width, level, depth, clamp, smooth, rapids, rocks, noise} from './world.js';
import {createShedding} from './shedding.js';
import {createRockCurrent} from './rock-current.js';
import {grainSizes as sizes,coverDepth} from './entrainment.js';

// One row per metre of river. row(z) is the only map from world z to the
// grid. A streaming grid replaces it with a ring index.
const dz = 1, nx = 44, nz = Math.ceil((ZMAX-ZMIN)/dz);
const size = nx*nz, stride = nx+1;
const field = () => new Float32Array(size);
// Fractional row of z, with row centres at integers.
const row = z => (z-ZMIN)/dz-.5;
const station = j => ZMIN+(j+.5)*dz;
const axis = i => (2*i+1)/nx-1;
const bell = x => Math.exp(-x*x);

// Quartz-density grains in 20 C water. Ferguson & Church (2004), C1=18, C2=1.
const settling = sizes.map(d => 1.65*9.81*d*d / (18e-6 + Math.sqrt(.75*1.65*9.81*d*d*d)));
const threshold = sizes.map((d,g) => g === 0 ? .55 : .045*1650*9.81*d);
const capacity = [48e-6, 1.6e-6, .52e-6]; // equivalent bed volume / water volume
const inlet = [11e-6, .85e-6, .07e-6];

// The river's discharge as a multiple of 60 m³/s. At 1.25 (75 m³/s) the
// rapids run at 5-8 m/s: a careful line survives them and a lazy one does not.
export const riverFlow=1.25;
export function createHydro() {
  const grid = {
    nx, nz, dz, zmin:ZMIN, row, station,
    // The grid's z extent for shaders: x is the first row's upstream
    // edge and y the length, both in metres.
    span: {value:{x:ZMIN,y:nz*dz}},
    vx: field(), vz: field(), wave: field(), turbulence: field(), foam: field(),
    depth: field(), turbidity: field(), silt: field(), sand: field(),
    gravel: field(), discharge: field()
  };
  const steerCurrent=createRockCurrent(rocks,grid);
  const sim = {grid, update, reset, sample, sampleParticle, disturb, revision: 0,
    get flowRevision(){return flowRevision;}};
  // Only pressure waves change between the slower hydraulic revisions.
  let flowRevision=0;
  function publishFlow(){flowRevision++;sim.revision++;}
  const dx = new Float32Array(nz), riffle = new Float32Array(nz);
  const x = field(), bankSlope = field(), crossBias = field(), standing = field();
  const bottom = field(), clearance = field().fill(Infinity), cover = field();
  const wake = field(), bow = field(), ribs = field();
  const eddyX0=field(),eddyZ0=field(),bedSpeedSquared=field(),bedTurbulence=field();
  const thickness = field();
  const fractions = [grid.silt,grid.sand,grid.gravel];
  const resistance = field(), psi = new Float64Array(nz*stride);
  const load = sizes.map(() => new Float64Array(size));
  const incoming = new Float64Array(3);
  let elapsed = 0, lastFlow = NaN;
  const step=1/8;

  const baseWave = field(), height = field(), rate = field();
  const tempHeight = field(), tempRate = field();
  let first=nz, last=-1, waveClock=0;

  // Render between consecutive hydraulic samples. Keep the faster impact
  // field separate so it still responds on contact.
  let history;
  function rememberFlow(){
    history.vx.set(grid.vx);
    history.vz.set(grid.vz);
    history.baseWave.set(baseWave);
    history.turbulence.set(grid.turbulence);
  }
  sim.flowHistory=()=>{
    if(!history){
      const data=new Float32Array(4*size);
      history={data,impact:height,vx:data.subarray(0,size),vz:data.subarray(size,2*size),
        baseWave:data.subarray(2*size,3*size),turbulence:data.subarray(3*size),
        // Outside this inclusive row range the live impact is zero.
        // first > last denotes an empty field, including after reset.
        get firstImpact(){return first},get lastImpact(){return last},
        get fraction(){return clamp(elapsed*8,0,1)}};
      rememberFlow();
    }
    return history;
  };

  function buildDomain() {
    for (let j=0;j<nz;j++) {
      const z=station(j), mid=center(z), w=width(z);
      dx[j]=2*w/nx;
      const bend=clamp((center(z+6)-2*mid+center(z-6)) * w/36,-.6,.6);
      const midSlope=(center(z+1)-center(z-1))*.5;
      const edgeSlope=(width(z+1)-width(z-1))*.5;
      riffle[j]=rapids(z);
      for (let i=0;i<nx;i++) {
        const k=j*nx+i, u=axis(i);
        x[k]=mid+u*w;
        standing[k]=.072*noise(x[k]*.49,z*.61);
        // Stationary wave trains in the riffles. Warp the phase across the
        // channel and shorten the downstream face of each breaking crest.
        if(riffle[j]>0){
          const s=u*w, bend=noise(.122*s,.085*z);
          const a=1.33*z+.56*s+2.3*bend+.8*Math.sin(.31*z-.37*s);
          const b=1.07*z-.79*s+1.8*noise(.15*s+20,.12*z);
          const crest=Math.cos(a+.29*Math.sin(a))*.69+Math.cos(b)*.47;
          ribs[k]=riffle[j]*(.7+.3*noise(.25*s,.11*z))*(crest+.145);
        }
        bottom[k]=depth(x[k],z);
        bankSlope[k]=midSlope+u*edgeSlope;
        crossBias[k]=1-.7*u*bend; // higher conveyance along the outside of a bend
      }
    }
    for (const rock of rocks) projectRock(rock);
    for (let j=0;j<nz;j++) {
      const z=station(j);
      for (let i=0;i<nx;i++) {
        const k=j*nx+i, u=axis(i), h=bottom[k];
        const patch=noise(.19*x[k],.12*z), outcrop=cover[k];
        // Fine bars form on the inside of bends and in the lee of obstructions.
        const energy=clamp(.20+.58*riffle[j]+.35*h/(1+h)
          -.28*u*u +.7*(crossBias[k]-1) +.29*patch -.25*wake[k],0,1);
        const silt=.025+.69*(1-energy)**3;
        const gravel=.035+.85*energy*energy;
        thickness[k]=(.57-.24*energy+.08*patch)*(1-outcrop)*smooth(0,.4,h);
        grid.silt[k]=silt;
        grid.sand[k]=1-silt-gravel;
        grid.gravel[k]=gravel;
      }
    }
  }

  // Analytic ellipsoid intersection in the rock's local frame. The soft
  // footprint avoids a binary dry mask on obstacles smaller than one cell.
  function projectRock({x:rx,z:rz,y,rx:a,ry:b,rz:c,rot}) {
    const r=Math.max(a,c), cs=Math.cos(rot), sn=Math.sin(rot);
    const relative=(rx-center(rz))/width(rz);
    const j0=Math.max(0,Math.floor(row(rz-2*r)+.5));
    const j1=Math.min(nz,Math.ceil(row(rz+8*r)+.5));
    for (let j=j0;j<j1;j++) {
      const z=station(j), ds=z-rz;
      const w=width(z), surface=level(z);
      const lee=ds/Math.max(.56,r);
      const anchor=rx+(center(z)+relative*w-rx)*smooth(0,3,lee);
      for (let i=0;i<nx;i++) {
        const k=j*nx+i, dxr=x[k]-rx, lateral=(x[k]-anchor)/Math.max(.48,r);
        if (Math.abs(dxr)<r && Math.abs(ds)<r) {
          const t=((cs*dxr-sn*ds)/a)**2+((sn*dxr+cs*ds)/c)**2;
          if (t<1) {
            const top=y+b*Math.sqrt(1-t), gap=surface-top;
            // Retain the height of emergent rock. A wave can wash a
            // shoulder without creating a water film across the entire top.
            clearance[k]=Math.min(clearance[k],gap);
            cover[k]=Math.max(cover[k],smooth(0,.5,1-gap/bottom[k]));
          }
        }
        if (Math.abs(lateral)>3.6) continue;
        const influence=smooth(-.4,.1,(y+b-surface)/b)*Math.min(1,1.5*r);
        const head=influence*bell((lee+1)*1.9)*bell(lateral*.9);
        bow[k]=Math.max(bow[k],head);
        if (lee<0) continue;
        const trail=influence*bell((lee-1.1)*.36)*bell(lateral/(1+.13*lee));
        wake[k]=Math.max(wake[k],trail);
        const arm=lee-.87-1.12*Math.abs(lateral);
        ribs[k]+=.74*influence*bell(lee*.24)*(bell(arm*1.32)-.52*bell((arm+.95)*1.43));
        // The steady recirculation pair uses the same footprint as the foam.
        const sigma=1+.13*lee, dX=-2*lateral/(sigma*sigma);
        const dZ=-2*.36*.36*(lee-1.1)-.13*lateral*dX/sigma;
        eddyX0[k]+=.85*trail*lateral*dZ;
        eddyZ0[k]-=.85*trail*(1+lateral*dX);
      }
    }
  }

  // At fixed bed and stage the normalized streamfunction depends on
  // geometry and roughness alone. Compute it once.
  function updateConveyance() {
    // Normalized discharge streamfunction on transverse faces. No flow
    // through banks, psi=0 and psi=1. Start from local Manning conveyance.
    for (let j=0;j<nz;j++) {
      const b=j*stride;
      let sum=0;
      for (let i=0;i<nx;i++) {
        const k=j*nx+i, h=grid.depth[k]=Math.max(0,Math.min(bottom[k],clearance[k]));
        const rough=1+.42*grid.gravel[k]+.68*wake[k]+.95*cover[k];
        const conductance=.0004+h**(5/3)*crossBias[k]/rough;
        resistance[k]=1/conductance;
        sum+=conductance;
        psi[b+i+1]=sum;
      }
      for(let i=1;i<nx;i++) psi[b+i]/=sum;
      psi[b+nx]=1;
    }
    // Minimize discharge weighted by local resistance. Project Gauss-Seidel
    // iterates onto increasing psi, so the downstream sweep stays upwind.
    for(let sweep=0;sweep<5;sweep++) {
      for(let l=1;l<nz-1;l++) {
        const j=sweep%2===0 ? l : nz-1-l;
        const aspect=Math.min(3,dx[j]*dx[j]/(dz*dz));
        for(let m=1;m<nx;m++) {
          const i=sweep%2===0 ? m : nx-m, k=j*nx+i, p=j*stride+i;
          const left=resistance[k-1], right=resistance[k];
          const side=aspect*2*left*right/(left+right);
          const a=psi[p-1], b=psi[p+1];
          const next=(left*a+right*b+side*(psi[p-stride]+psi[p+stride]))/(left+right+2*side);
          // Project only at a bound. The interior value feeds the next
          // face in this serial sweep, so keep its common path short.
          const high=b-1e-9,low=a+1e-9;
          const down=next>high?high:next;
          psi[p]=down<low?low:down;
        }
      }
    }
  }

  // The current, turbulence and standing waves for discharge 60*flow m³/s.
  function solve(flow,dt=0) {
    shedding.sample(dt,flow);
    const Q=60*flow, intensity=Math.min(1.7,flow);
    for(let j=0;j<nz;j++) {
      const before=j===0?0:stride, after=j===nz-1?0:stride;
      const L=before===0||after===0?dz:2*dz;
      const cellWidth=dx[j];
      const rowRoughness=.016+.30*riffle[j]*intensity;
      for(let i=0;i<nx;i++) {
        const p=j*stride+i, k=j*nx+i;
        const q=Q*(psi[p+1]-psi[p]);
        grid.discharge[k]=q;
        const lateral=.5*Q*(psi[p-before]+psi[p+1-before]-psi[p+after]-psi[p+1+after])/L;
        const h=Math.max(.18,grid.depth[k]);
        const speed=q/cellWidth/h;
        const v=speed*bankSlope[k]+lateral/h;
        const f=smooth(0,.18,grid.depth[k]);
        // Bounded tracers in thin films.
        const meanZ=(13*Math.tanh(speed/13)+eddyZ0[k]*intensity)*f;
        const meanX=(6*Math.tanh(v/6)+eddyX0[k]*intensity)*f;
        const rough=rowRoughness+(.58*wake[k]+.48*bow[k])*intensity;
        // The independent-phase second moment sets the bed shear for the
        // suspended load. Keep instantaneous velocity for boats and foam.
        const m2=bedSpeedSquared[k]=meanX*meanX+meanZ*meanZ+f*f*shedding.energy[k];
        bedTurbulence[k]=Math.min(1,rough+.39*Math.min(1,.36*m2/(9.81*h)));
        const swirlX=f*(eddyX0[k]*intensity+shedding.X[k]);
        const vz=grid.vz[k]=meanZ+f*shedding.Z[k];
        const vx=grid.vx[k]=meanX+f*shedding.X[k];
        const froude2=(vz*vz+vx*vx)/(9.81*h);
        const boil=Math.min(1,.36*froude2);
        const t=grid.turbulence[k]=Math.min(1,.39*boil+rough);
        const relief=ribs[k]*Math.min(.245,.18*froude2,.35*h)*f;
        baseWave[k]=clamp((bow[k]*.10-.045*wake[k])*intensity
          +t*standing[k]+.028*swirlX+relief,-.21,.32);
        grid.wave[k]=baseWave[k]+height[k];
      }
    }
    steerCurrent.project();
    steerCurrent.commit();
  }

  // Route foam and suspended load down the river. The outflow of row j-1
  // enters row j by exact overlap in discharge coordinates, including
  // deflections around rocks. With `loads` false only foam is routed: the
  // fixed bed keeps the suspended load of the first solve.
  function transport(flow,loads) {
    const Q=60*flow;
    for(let j=0;j<nz;j++) {
      let upstream=(j-1)*stride, prev=(j-1)*nx;
      const area=dx[j]*dz;
      for(let i=0;i<nx;i++) {
        const k=j*nx+i, p=j*stride+i;
        const left=psi[p], right=psi[p+1], q=Q*(right-left);
        let froth=0;
        if (j===0) {
          for(let g=0;g<3;g++) incoming[g]=inlet[g];
        } else {
          let edge=left,silt=0,sand=0,gravel=0;
          while(edge<right) {
            const end=Math.min(psi[upstream+1],right);
            const share=(end-edge)/(right-left);
            silt+=share*load[0][prev];
            sand+=share*load[1][prev];
            gravel+=share*load[2][prev];
            froth+=share*grid.foam[prev];
            edge=end;
            if(edge===psi[upstream+1]) { upstream++; prev++; }
          }
          incoming[0]=silt;incoming[1]=sand;incoming[2]=gravel;
        }
        const h=Math.max(.12,grid.depth[k]);
        const live=grid.turbulence[k];
        const life=area*h/(q+.0001);
        const source=Math.min(.99,live*live*(1.10+.35*bow[k]+.25*wake[k]));
        grid.foam[k]=Math.min(1,source+(1-source)*froth*Math.exp(-life/.99));
        if(!loads)continue;
        const v2=bedSpeedSquared[k], t=bedTurbulence[k];
        // Dimensionless Shields mobility from a skin-friction estimate.
        const shear=1000*.0023*v2*crossBias[k]*(1+.7*t);
        const exposure=.67+.17*Math.sqrt(v2);
        for(let g=0;g<3;g++) {
          const excess=Math.max(0,shear/threshold[g]-1);
          const mobility=excess/(excess+12);
          // A thin layer cannot expose a class over its whole footprint.
          const fraction=Math.min(fractions[g][k],fractions[g][k]*thickness[k]/coverDepth[g]);
          const eq=capacity[g]*fraction*mobility*(1+.85*t)*exposure;
          // Exponential adaptation towards local capacity, including settling.
          const adapt=-Math.expm1(-settling[g]*area/q)*(1-cover[k]);
          const flux=(incoming[g]-eq)*q*adapt;
          load[g][k]=Math.max(0,incoming[g]-flux/q);
        }
        const concentration=load[0][k]+load[1][k]*1.4+load[2][k]*.3;
        grid.turbidity[k]=1-Math.exp(-concentration*12200);
      }
    }
  }

  // Disturbances ride on the hydraulic solution in real time. Each pulse
  // raises a crest and removes the same initial volume from a neighbouring
  // trough, even beside a bank.
  function disturb(x0,z0,strength=.23,radius=1.2) {
    if(z0<ZMIN || z0>ZMAX || Math.abs(x0-center(z0))>width(z0)) return false;
    const r=clamp(radius,.65,4);
    const lo=Math.max(0,Math.floor(row(z0-3*r)+.5));
    const hi=Math.min(nz-1,Math.floor(row(z0+3*r)+.5));
    let mass=0, volume=0;
    for(let j=lo;j<=hi;j++) {
      const ds=(station(j)-z0)/r;
      for(let k=j*nx;k<(j+1)*nx;k++) {
        const d2=ds*ds+((x[k]-x0)/r)**2;
        const w=d2<9 ? Math.exp(-.5*d2)*smooth(.02,.35,grid.depth[k]) : 0;
        tempHeight[k]=w;
        tempRate[k]=w*(1-.5*d2);
        mass+=w*dx[j];
        volume+=tempRate[k]*dx[j];
      }
    }
    if(mass<1e-6) return false;
    for(let k=lo*nx;k<(hi+1)*nx;k++) {
      const eta=strength*(tempRate[k]-tempHeight[k]*volume/mass);
      height[k]=clamp(height[k]+eta,-.35,.35);
      grid.wave[k]=baseWave[k]+height[k];
    }
    first=Math.min(lo,first);
    last=Math.max(hi,last);
    sim.revision++;
    return true;
  }

  // Linearized shallow-water wave equation, harmonic face depths, closed
  // rock boundaries. Step at 32 Hz (maximum mapped-grid Courant number 0.60).
  function waves(dt) {
    if(first>last) return;
    const step=1/32;
    waveClock+=dt;
    if(waveClock+1e-10<step) return;
    const h=grid.depth;
    while(waveClock+1e-10>=step && first<=last) {
      waveClock=Math.max(0,waveClock-step);
      const lo=Math.max(first-2,0), hi=Math.min(last+2,nz-1);
      for(let j=lo;j<=hi;j++) {
        const scale=1/(dx[j]*dx[j]);
        for(let i=0;i<nx;i++) {
          const k=j*nx+i, a=h[k], v=height[k];
          if(a<.02) { tempHeight[k]=tempRate[k]=0; continue; }
          const l=i>0?k-1:k, r=i<nx-1?k+1:k;
          const u=j>0?k-nx:k, d=j<nz-1?k+nx:k;
          const lap=scale*(h[l]*(height[l]-v)/(a+h[l])+h[r]*(height[r]-v)/(a+h[r]))
            +(h[u]*(height[u]-v)/(a+h[u])+h[d]*(height[d]-v)/(a+h[d]))/(dz*dz);
          const accel=2*9.81*a*lap;
          const drag=1/(1+step*(.64+1.3*grid.turbulence[k]));
          tempRate[k]=(rate[k]+step*accel)*drag;
          tempHeight[k]=v+step*tempRate[k];
        }
      }
      // Semi-Lagrangian drift in mapped coordinates. Restrict work to rows
      // with measurable wave energy and their immediate neighbours.
      first=nz;
      last=-1;
      for(let j=lo;j<=hi;j++) {
        let energy=0;
        for(let i=0;i<nx;i++) {
          const k=j*nx+i;
          const sx=clamp(i-(grid.vx[k]-bankSlope[k]*grid.vz[k])*step/dx[j],0,nx-1.000001);
          const sz=clamp(j-grid.vz[k]*step/dz,lo,hi-.000001);
          const p=(sz|0)*nx+(sx|0), u=sx-(sx|0), v=sz-(sz|0);
          const a=(1-u)*(1-v), b=u*(1-v), c=(1-u)*v, d=u*v;
          const eta=a*tempHeight[p]+b*tempHeight[p+1]+c*tempHeight[p+nx]+d*tempHeight[p+nx+1];
          const vel=a*tempRate[p]+b*tempRate[p+1]+c*tempRate[p+nx]+d*tempRate[p+nx+1];
          const active=h[k]>=.02 && Math.abs(eta)+step*Math.abs(vel)>1e-4;
          height[k]=active ? clamp(eta,-.35,.35) : 0;
          rate[k]=active ? clamp(vel,-5,5) : 0;
          grid.wave[k]=baseWave[k]+height[k];
          if(active) energy++;
        }
        if(energy) { first=Math.min(first,j); last=j; }
      }
    }
    if(first>last)waveClock=0;
    sim.revision++;
  }

  function reset() {
    first=nz;
    last=-1;
    waveClock=0;
    elapsed=0;
    height.fill(0);
    rate.fill(0);
    shedding.phase.fill(0);
    lastFlow=NaN;
    solve(1);
    transport(1,true);
    if(history)rememberFlow();
    publishFlow();
  }

  // Advance the hydraulic tick at 8 Hz and the pressure waves at 32 Hz.
  // A new discharge takes effect at once, even while paused.
  function update(dt,{flow=1}={}) {
    if(flow!==lastFlow){
      solve(flow);
      transport(flow,true);
      if(history)rememberFlow();
      lastFlow=flow;
      publishFlow();
    }
    while(elapsed+dt+1e-10>=step) {
      const span=step-elapsed;
      waves(span);
      dt=Math.max(0,dt-span);
      elapsed=0;
      if(history)rememberFlow();
      solve(flow,step);
      transport(flow,false);
      publishFlow();
    }
    waves(dt);
    elapsed+=dt;
  }

  // Pass the weights explicitly to avoid creating a local interpolation
  // function for every contact.
  function read(f,k,A,B,C,D) {
    return A*f[k]+B*f[k+1]+C*f[k+nx]+D*f[k+nx+1];
  }
  function sample(x,z,out={},surface=false) {
    return probe(x,z,out,surface);
  }
  // Offscreen tracers only need the velocity. A visible particle also
  // uses depth, foam, turbulence and wave height.
  function sampleParticle(x,z,out={},drift=false) {
    return probe(x,z,out,true,drift?'drift':'particle');
  }
  function probe(x,z,out,surface,fields) {
    const u=(x-center(z))/width(z);
    const a=clamp((.5+.5*u)*nx-.5,0,nx-1.000001);
    const b=clamp(row(z),0,nz-1.000001);
    const i=a|0, j=b|0, k=j*nx+i, s=a-i, v=b-j;
    const A=(1-s)*(1-v), B=s*(1-v), C=(1-s)*v, D=s*v;
    out.vx=read(grid.vx,k,A,B,C,D);
    out.vz=read(grid.vz,k,A,B,C,D);
    // Surface contacts use the same 8 Hz interval as the natural water
    // shader. Movement and survey probes use the latest solve.
    const interpolate=surface&&history;
    const w=interpolate?1-history.fraction:0;
    if(interpolate){
      out.vx+=w*(read(history.vx,k,A,B,C,D)-out.vx);
      out.vz+=w*(read(history.vz,k,A,B,C,D)-out.vz);
    }
    if(fields==='drift')return out;
    out.foam=read(grid.foam,k,A,B,C,D);
    out.depth=read(grid.depth,k,A,B,C,D);
    if(!fields){
      out.turbidity=read(grid.turbidity,k,A,B,C,D);
      out.sand=read(grid.sand,k,A,B,C,D);
      out.silt=read(grid.silt,k,A,B,C,D);
      out.gravel=read(grid.gravel,k,A,B,C,D);
    }
    out.wave=read(grid.wave,k,A,B,C,D);
    out.turbulence=read(grid.turbulence,k,A,B,C,D);
    if(interpolate){
      out.turbulence+=w*(read(history.turbulence,k,A,B,C,D)-out.turbulence);
      // Both wave samples contain the same live impact displacement.
      out.wave+=w*(read(history.baseWave,k,A,B,C,D)-read(baseWave,k,A,B,C,D));
    }
    return out;
  }

  buildDomain();
  const shedding=createShedding(rocks,grid,dx,psi);
  updateConveyance();
  reset();
  return sim;
}
