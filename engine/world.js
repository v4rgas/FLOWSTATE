// The river course. World z is metres downstream, x metres across, y up.
// `course(seed)` is the single owner of the channel: centre line, half
// width, water level, rapids intensity, bed and boulders, and the planned
// line through the opening rapids. It has no THREE dependency, and every
// query takes z or a z range, so a streaming world can ask for any window.
export const clamp = (x, lo, hi) => Math.max(lo, Math.min(x,hi));
export function smooth(a,b,x) {
  const t = clamp((x-a)/(b-a),0,1);
  return t*t*(3-2*t);
}
export function rand(seed) {
  let s = seed | 0;
  return () => {
    s = (s + 0x6D2B79F5) | 0;
    let v = Math.imul(s ^ (s>>>15), 1|s);
    v ^= v + Math.imul(v ^ (v>>>7), 61|v);
    return ((v ^ (v>>>14))>>>0) / 4294967296;
  };
}
// A 32-bit hash of a seed and small integers, for per-section streams that
// do not depend on the order of queries.
export function hash(...n) {
  let h = 0x811c9dc5;
  for (const v of n) {
    h = Math.imul(h ^ (v|0), 0x01000193);
    h ^= h>>>15; h = Math.imul(h, 0x2c1b3c6d); h ^= h>>>12;
  }
  return h>>>0;
}
const rng = rand(35881);
const values = Float32Array.from({length:65536},()=>rng()*2-1);
export function noise(x,z) {
  let i=Math.floor(x), j=Math.floor(z);
  x -= i; z -= j; x=x*x*(3-2*x); z=z*z*(3-2*z);
  const a=i&255, b=(i+1)&255, c=(j&255)<<8, d=((j+1)&255)<<8;
  return (values[a+c]*(1-x)+values[b+c]*x)*(1-z) + (values[a+d]*(1-x)+values[b+d]*x)*z;
}
const {sin,cos,abs,exp,min,max} = Math;
const bell = t => exp(-t*t);
// Smoothstep on [0,1] and its integral P(u) = ∫0^u S.
const S = u => u<=0?0:u>=1?1:u*u*(3-2*u);
const P = u => u<=0?0:u>=1?u-.5:u*u*u-u*u*u*u/2;

// Section types. len: length range, m. w: half width, m. depth: bed scale
// (1 is a riffle about 0.9 m deep at the thalweg). g: surface gradient,
// m/m. r: rapids intensity, 0-1, which drives roughness and standing
// waves. rocks: mid-channel boulders per metre of river. bend: change in
// the centre line's dx/dz across the section.
const TYPES = {
  chute:    {len:[34,58], w:[7.8,9.2], depth:.96, g:[.035,.05], r:[.72,.92], rocks:.10, bend:.25},
  train:   {len:[46,80], w:[8.6,10.4], depth:.95, g:[.030,.048], r:[.85,1],  rocks:.12, bend:.3},
  garden:  {len:[44,84], w:[10,12.4], depth:.88, g:[.034,.058], r:[.5,.72],  rocks:.55, bend:.3},
  ledge:   {len:[34,48], w:[9,11],    depth:.97,  g:[.022,.034], r:[.5,.68], rocks:.18, bend:.2},
  bend:    {len:[48,76], w:[9,10.8],  depth:.95, g:[.026,.040], r:[.55,.75],rocks:.12, bend:.95},
  narrows: {len:[32,50], w:[5.4,6.8], depth:1.75, g:[.020,.032], r:[.6,.8],  rocks:.10, bend:.2},
};
export const sectionTypes = Object.keys(TYPES);
// Weights for the baseline and increasingly technical transitions. Sections
// with gardens, ledges and narrows become likelier as the run goes on.
const EASY = {
  chute:    {train:.4, bend:.3, garden:.15, ledge:.1, narrows:.05},
  train:   {chute:.3, bend:.35, garden:.15, ledge:.1, narrows:.1},
  garden:  {chute:.4, bend:.3, train:.2, ledge:.1},
  ledge:   {chute:.5, bend:.25, train:.25},
  bend:    {train:.35, chute:.25, garden:.2, ledge:.1, narrows:.1},
  narrows: {chute:.55, bend:.25, train:.2},
};
const HARD = {
  chute:    {train:.2, garden:.3, ledge:.25, narrows:.15, bend:.1},
  train:   {garden:.35, ledge:.25, narrows:.2, bend:.1, chute:.1},
  garden:  {ledge:.3, train:.25, narrows:.2, bend:.1, chute:.15},
  ledge:   {garden:.35, train:.25, chute:.2, narrows:.2},
  bend:    {garden:.35, ledge:.25, narrows:.2, train:.2},
  narrows: {garden:.35, ledge:.25, chute:.25, bend:.15},
};
// Section transitions blend over this length, m.
const BLEND = 16;
// The planned line moves across the channel at most this much per metre
// downstream, relative to the channel axis (the current's direction).
export const lineSlope = .25;
// A logarithmic climb has no ceiling. Each doubling of distance adds
// roughly the same challenge once the paddler is past the opening rapids.
export const difficulty = z => Math.log1p(max(0,z)/1500);
// Tributaries add discharge smoothly as the catchment grows.
export const flowGain = z => 1+.32*difficulty(z)**2;
// Keep the thin-film velocity limiter above the main flow. Once
// discharge doubles, allow faster jets as the available head rises.
export const jetScale = gain => Math.sqrt(max(1,gain/2));
// Half width of the rock-free corridor around the planned line, m. The
// hull is 0.68 m in beam and 2.76 m long.
// Negative clearance gradually admits larger rocks across the line.
const clearance = z => 2-1.1*difficulty(z);
export const corridor = z => max(0,clearance(z));

export function course(seed=1) {
  seed |= 0;
  const sections = [];
  const between = (r,[a,b]) => a+(b-a)*r();
  // Phase of the meander and bank wobble, so seeds look different.
  const phase = rand(hash(seed,0,9))()*6.283;
  function pick(r,type,d) {
    const easy=EASY[type], hard=HARD[type], keys=new Set([...Object.keys(easy),...Object.keys(hard)]);
    // Increase the odds of hard water. Probabilities stay positive even
    // after the difficulty passes one, with occasional straight chutes.
    let total=0;
    const weights=[...keys].map(k=>{
      const technical=k==='garden'||k==='ledge'||k==='narrows';
      const w=((easy[k]??0)+(hard[k]??0)*d)*(technical?1+d:1);
      total+=w;
      return [k,w];
    });
    let u=r()*total;
    for (const [k,w] of weights) if ((u-=w)<=0) return k;
    return weights[weights.length-1][0];
  }
  // Section 0 is the opening chute, long enough to hold the whole tail
  // behind the boat. Each next section depends only on the seed, its index
  // and the previous section, so the chain extends forward on demand.
  function make(i) {
    const prev = sections[i-1];
    const id=prev?prev.i+1:0;
    const r = rand(hash(seed,id,1));
    const z0 = prev ? prev.z1 : -200;
    const d = difficulty(z0);
    const type = prev ? pick(r,prev.type,d) : 'chute';
    const t = TYPES[type];
    const len = prev ? between(r,t.len) : 200+between(r,[30,42]);
    // Harder reaches are steeper and rockier.
    const s = {i:id, type, z0, z1:z0+len, d, level0: prev ? undefined : 0,
      w: between(r,t.w), depth: t.depth*(.92+.16*r()),
      g: between(r,t.g)*(1+.6*d), r: between(r,t.r),
      density: t.rocks*(1+1.6*d), knots: null, rocks: null};
    // dx/dz of the centre line at z0 is the previous section's end value.
    // Keep it bounded, and pull the river back toward x = 0 so it does
    // not wander off over a long run.
    const sigma0 = prev ? prev.sigma1 : 0;
    const x0 = prev ? prev.x0+(prev.z1-prev.z0)*(prev.sigma0+(prev.sigma1-prev.sigma0)/2) : 0;
    const pull = -clamp(x0/220,-.5,.5);
    let turn = (r()*2-1)*t.bend;
    if (type==='bend') turn = Math.sign(pull-sigma0||1)*(.55+.4*r())*t.bend;
    s.sigma0 = sigma0;
    s.sigma1 = prev ? clamp(sigma0+turn+.25*pull,-.5,.5) : 0;
    s.x0 = x0;
    if (type==='ledge') {
      // A single drop of up to 1.2 m over about 3 m, past mid-section.
      s.ledge = {z:z0+len*(.45+.15*r()), h:min(1.2,.45+.75*r()*(.6+.4*d)), run:2.6+.8*r()};
    }
    sections.push(s);
    return s;
  }
  function ensure(z) {
    if (!sections.length) make(0);
    while (sections[sections.length-1].z1 <= z) make(sections.length);
  }
  // Index of the section that holds z.
  function index(z) {
    if(sections[0]?.i && z<sections[0].z1)sections.length=0;
    ensure(z);
    let lo=0, hi=sections.length-1;
    while (lo<hi) {
      const m=(lo+hi+1)>>1;
      if (sections[m].z0<=z) lo=m; else hi=m-1;
    }
    return lo;
  }
  const at = z => sections[index(z)];
  // Blend a per-section value across both boundaries of section i.
  function blend(i,z,key) {
    const s=sections[i], a=sections[max(0,i-1)][key], b=s[key];
    ensure(s.z1+1);
    const c=sections[i+1][key];
    return a+(b-a)*S((z-s.z0)/BLEND+.5)+(c-b)*S((z-s.z1)/BLEND+.5);
  }
  // Level at the start of each section, filled in order.
  function levelStart(i) {
    let k=i;
    while (sections[k].level0===undefined) k--;
    for (k++;k<=i;k++) sections[k].level0=levelIn(k-1,sections[k].z0);
    return sections[i].level0;
  }
  // The water surface: minus the integral of the blended gradient, plus
  // the ledge steps.
  function levelIn(i,z) {
    const s=sections[i], a=sections[max(0,i-1)].g;
    ensure(s.z1+1);
    const c=sections[i+1].g, b=s.g;
    const top=levelStart(i);
    let drop=a*(z-s.z0)
      +(b-a)*BLEND*(P((z-s.z0)/BLEND+.5)-3/32)
      +(c-b)*BLEND*(P((z-s.z1)/BLEND+.5)-P((s.z0-s.z1)/BLEND+.5));
    if (s.ledge) drop += s.ledge.h*S((z-s.ledge.z)/s.ledge.run+.5);
    return top-drop;
  }
  function level(z) { return levelIn(index(z),z); }
  // Centre line: dx/dz eases from sigma0 to sigma1 with a smoothstep, so
  // x is its exact integral, plus a small meander.
  function center(z) {
    const s=at(z), L=s.z1-s.z0, t=clamp((z-s.z0)/L,0,1);
    return s.x0+L*(s.sigma0*t+(s.sigma1-s.sigma0)*(t*t*t-t*t*t*t/2))
      +1.1*sin(z*.069+phase)+.55*sin(z*.108+.2);
  }
  // d²x/dz² of the centre line, 1/m. Positive bends toward +x.
  function curvature(z) {
    const s=at(z), L=s.z1-s.z0, t=clamp((z-s.z0)/L,0,1);
    return (s.sigma1-s.sigma0)*6*t*(1-t)/L-1.1*.069*.069*sin(z*.069+phase)-.55*.108*.108*sin(z*.108+.2);
  }
  function rapids(z) {
    const i=index(z), s=sections[i];
    let r=blend(i,z,'r');
    // White water below a ledge, and its run-in.
    for (const k of [i-1,i,i+1]) {
      const l=sections[k]?.ledge;
      if (l) r=max(r,.95*bell((z-l.z-2.5)/5.5));
    }
    return clamp(r,0,1);
  }
  function width(z) {
    const i=index(z), w=blend(i,z,'w');
    // Bank wobble, scaled with the reach.
    return w+(w/11.6)*(1.1*sin(z*.103+phase)+.9*cos(z*.17)+1.0*noise(7,z*.156)+.5*noise(42,z*.33));
  }
  function bedScale(z) {
    const i=index(z);
    let k=blend(i,z,'depth');
    // A scour pool below each ledge.
    for (const j of [i-1,i,i+1]) {
      const l=sections[j]?.ledge;
      if (l) k+=.9*bell((z-l.z-5)/4.5);
    }
    return k;
  }
  function ground(x,z) {
    const dx=x-center(z), w=width(z), edge=abs(dx)-w;
    const h=level(z), r=rapids(z), n=noise(x*.15,z*.15), d=noise(x*.51,z*.51);
    if (edge<0) {
      // The thalweg swings to the outside of bends. Riffles are shallow
      // and rough, pools deep and smooth.
      const u=dx/w, thalweg=clamp(-18*curvature(z),-.45,.45)+.12*sin(z*.072);
      const core=(.88+.94*bell((u-thalweg)*1.55))*bedScale(z);
      const shelf=smooth(0,1,-edge);
      const cut=core*(1-.49*r)+(.28+.12*r)*n+.15*d+.07*noise(x*1.2,z*1.2);
      return h-max(.02,cut)*(1-exp(edge*.41))-.09*shelf;
    }
    const broad=noise(x*.035,z*.034);
    // Narrows run between steeper granite walls.
    const gorge=1+1.4*smooth(9,6,w);
    const bank=(.24+.13*broad)*edge*gorge+.45*n+.21*d+.09*noise(x*1.33,z*1.33);
    const steep=smooth(12,55,edge)*edge*(.22+.21*broad);
    return h+(.09+max(.015,bank)+steep)*smooth(0,.83,edge);
  }
  const depth = (x,z) => max(0,level(z)-ground(x,z));

  // The planned line: an offset from the centre line, eased between knots
  // with a smoothstep. A knot moves at most lineSlope*L/1.5 from the last,
  // so the line never crosses the current faster than lineSlope.
  function knots(i) {
    const s=sections[i];
    if (s.knots) return s.knots;
    let k=i;
    while (k>0&&!sections[k-1].knots) k--;
    for (;k<i;k++) knots(k);
    const prev = i ? sections[i-1].knots : null;
    const r=rand(hash(seed,s.i,2));
    const list = prev ? [prev[prev.length-1]] : [[s.z0,0],[-30,0],[12,0]];
    for (;;) {
      const [z,l]=list[list.length-1];
      if (z>=s.z1) break;
      let next=z+12+10*r();
      // The last knot sits on the boundary, so the next section starts there.
      if (next>s.z1-8) next=s.z1;
      // Fast water sets the hull sideways while it turns. Ferrying across
      // a rapid takes about twice the distance it takes in a pool.
      const L=next-z, step=lineSlope*L/1.5*(1-.55*rapids(.5*(z+next)));
      // Aim inside the channel over the next 60 m, so the line is already
      // in place when the river narrows.
      let room=Infinity;
      for (let q=next-4;q<=next+60;q+=2) room=min(room,width(q)-corridor(q)-1.3);
      room=max(0,room);
      const target=clamp((r()*2-1)*room*.55+.25*l,-room,room);
      list.push([next,clamp(target,l-step,l+step)]);
    }
    return s.knots=list;
  }
  // Lateral offset of the planned line from the centre line, m.
  function offset(z) {
    const i=index(z), list=knots(i);
    let k=1;
    while (k<list.length-1 && list[k][0]<z) k++;
    const [za,a]=list[k-1], [zb,b]=list[k];
    return a+(b-a)*S((z-za)/(zb-za));
  }
  const line = z => center(z)+offset(z);

  // Boulders of one section, seeded by the section index alone.
  function rocksOf(i) {
    const s=sections[i];
    if (s.rocks) return s.rocks;
    ensure(s.z1+40);
    knots(i+1);
    const r=rand(hash(seed,s.i,3)), list=[];
    // Keep the hull's corridor clear. Check its whole length either side
    // of the rock, since the boat can be yawed along the line.
    function clear(x,z,radius,top) {
      if (top<level(z)-.45) return true;
      for (let q=z-radius-1.4;q<=z+radius+1.4;q+=.5)
        if (abs(x-line(q))-radius<clearance(q)) return false;
      return true;
    }
    function boulder(u,z,rx,ry,rz,top,rot=r()*Math.PI) {
      const x=center(z)+width(z)*u;
      const y=(abs(u)>.98?ground(x,z):level(z))+top-ry;
      if (!clear(x,z,max(rx,rz),y+ry)) return false;
      list.push({x,y,z,rx,ry,rz,rot});
      return true;
    }
    const L=s.z1-s.z0;
    for (const side of [-1,1]) {
      // Shoreline outcrops with a scatter of stones around their bases.
      // Narrows are walled with larger blocks that throw eddies.
      const count=Math.round(L*(.17+(s.type==='narrows'?.12:0)));
      for (let n=0;n<count;n++) {
        const z=s.z0+r()*L;
        const u=side*(.82+r()*.58);
        const size=(.4+2.7*r()**1.6)*(s.type==='narrows'?1.35:1);
        boulder(u,z,size,size*(.54+r()*.52),size*.89,size*(.38+r()*.61));
        for (let j=0;j<5;j++) {
          const q=size*(.09+r()*.36);
          boulder(u+side*(r()-.5)*.34,z+(r()-.5)*size*3,q*1.2,q*.86,q,q*(.19+r()*.68));
        }
      }
    }
    // Mid-channel boulders, often with a smaller partner in the lee.
    const count=Math.round(L*s.density*(.8+.4*r()));
    for (let n=0;n<count;n++) {
      const z=s.z0+r()*L, rr=rapids(z);
      const q=(.28+r()**2*1.4)*(.8+.25*rr)*(1+.25*s.d/(1+.4*s.d));
      const u=(r()*2-1)*.9;
      if (boulder(u,z,q,q*.9,q*1.22,q*(r()*.88-.12)) && r()>.42)
        boulder(u+r()*.19,z+q*1.16,q*.54,q*.55,q*.59,q*.28);
    }
    // The ledge's lip: a broken row of blocks, with the line's chute.
    if (s.ledge) {
      for (let u=-.95;u<.95;u+=.12+.1*r()) {
        const q=.45+.55*r();
        boulder(u,s.ledge.z-.6-.4*r(),q*1.2,q*.8,q,q*(.15+.35*r()));
      }
    }
    return s.rocks=list;
  }
  function rocksNear(z0,z1) {
    const out=[];
    for (let i=index(z0-10);sections[i].z0<=z1+10;i++) {
      for (const rock of rocksOf(i)) if (rock.z>=z0&&rock.z<z1) out.push(rock);
      ensure(sections[i].z1+1);
    }
    return out;
  }
  function sectionsIn(z0,z1) {
    const out=[];
    for (let i=index(z0);i<sections.length&&sections[i].z0<z1;i++) {
      const {type,z0:a,z1:b,ledge}=sections[i];
      out.push({type,z0:a,z1:b,ledge:ledge?{...ledge}:null});
      ensure(sections[i].z1+1);
    }
    return out;
  }
  // Keep two upstream sections for the gradient blend and rock overlap.
  // Cache both integrals before dropping their predecessors. A restart or
  // seek outside the cache replays the same chain from the seed.
  function forgetBefore(z) {
    const cut=index(z)-2;
    if(cut<=0)return;
    levelStart(cut+1);
    knots(cut);
    sections.splice(0,cut);
  }
  return {seed,forgetBefore,center,curvature,width,level,rapids,ground,depth,
    line,offset,corridor,difficulty,rocksNear,sectionsIn,section:z=>sectionsIn(z,z+1e-3)[0]};
}

// ?seed=N selects a reproducible river.
const query = new URLSearchParams(globalThis.location?.search ?? '');
export const river = course(Number(query.get('seed')??1)|0);
export const {center,width,level,rapids,ground,depth,curvature} = river;
// The put-in is the only closed boundary. Launch fixtures use these
// rocks. Runtime queries always use the moving range.
export const ZMIN=-64;
export const rocks=river.rocksNear(ZMIN,160);

// Collision rows follow the hull independently of the render loop, so
// headless paddlers and a restart see the same rocks. Include the whole
// hull on both sides of each obstacle for the substep contact queries.
export const rockRow=2;
export function collisionRows(minTop=-Infinity){
  const rows=new Map();
  let base;
  const length=24;
  function get(j){
    const next=base===undefined||j<base||j>=base+length?j-length/2:base;
    if(next!==base){
      rows.clear();
      base=next;
      for(const r of river.rocksNear(base*rockRow-6,(base+length)*rockRow+6)){
        if(r.y+r.ry<level(r.z)+minTop)continue;
        const reach=Math.max(r.rx,r.rz)+1.5;
        const lo=Math.floor((r.z-reach)/rockRow),hi=Math.floor((r.z+reach)/rockRow);
        for(let i=lo;i<=hi;i++){
          if(!rows.has(i))rows.set(i,[]);
          rows.get(i).push(r);
        }
      }
    }
    return rows.get(j);
  }
  return {get};
}
