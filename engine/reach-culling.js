import {Box3,Frustum,Matrix4,Vector3} from '../node_modules/three/build/three.module.js';

// Traverse four cells along the stream before stepping across. The next
// column shares five vertices with this one, even on the 144-cell mesh.
// Each culling strip still owns one contiguous interval of indices.
const bandRows=4;
const reachStripRows=2*bandRows;

export function reachIndices(rows,columns){
  const stride=columns+1;
  if(!Number.isInteger(rows)||!Number.isInteger(columns)||rows<1||columns<1)
    throw new RangeError('Expected positive reach dimensions');
  // WebGL 2 reserves 0xffff as the fixed primitive restart index.
  if((rows+1)*stride>65535)
    throw new RangeError('Split long reaches before 16-bit index overflow');
  const indices=new Uint16Array(rows*columns*6);
  let k=0;
  for(let base=0;base<rows;base+=bandRows){
    const end=Math.min(rows,base+bandRows);
    for(let x=0;x<columns;x++){
      for(let z=base;z<end;z++){
        const v=z*stride+x;
        indices[k++]=v;        indices[k++]=v+stride;   indices[k++]=v+1;
        indices[k++]=v+stride; indices[k++]=v+stride+1; indices[k++]=v+1;
      }
    }
  }
  return indices;
}

// Vertex rows run across x. Indices cover complete strips downstream,
// keeping one interval per reach even when the river bends out of view.
export function strips(geometry,columns,packetOrbit){
  const stride=columns+1,rows=geometry.index.count/(6*columns);
  const position=geometry.attributes.position,point=new Vector3(),blocks=[];
  for(let start=0;start<rows;start+=reachStripRows){
    const end=Math.min(rows,start+reachStripRows),box=new Box3();
    for(let i=start*stride;i<(end+1)*stride;i++)
      box.expandByPoint(point.fromBufferAttribute(position,i));
    box.expandByScalar(.01); // projection and texture-coordinate roundoff
    box.min.x-=packetOrbit;box.min.z-=packetOrbit;
    box.max.x+=packetOrbit;box.max.z+=packetOrbit;
    blocks.push({box,start:start*6*columns,end:end*6*columns});
  }
  return blocks;
}

export function createReachCuller(camera,canvas){
  const reaches=[],volume=new Frustum(),test=new Box3();
  const current=new Matrix4(),prior=new Matrix4();
  let lastMotion,lastWind;
  function add(mesh,coarse=mesh.geometry){
    const normal=mesh.geometry;
    const reach={mesh,normal,moving:coarse};
    reaches.push(reach);
    lastWind=undefined;
    return ()=>reaches.splice(reaches.indexOf(reach),1);
  }
  function update(motion,wind){
    // The stage calls this after updating the camera, before applying
    // temporal jitter. Expand each edge by half a drawing-buffer pixel.
    camera.updateWorldMatrix(true,false);
    current.multiplyMatrices(camera.projectionMatrix,camera.matrixWorldInverse);
    const m=current.elements,w=canvas?.width||1,h=canvas?.height||1;
    for(let i=0;i<16;i+=4){
      m[i]*=w/(w+1);
      m[i+1]*=h/(h+1);
    }
    if(motion===lastMotion&&wind===lastWind&&prior.equals(current))return;
    lastMotion=motion;lastWind=wind;
    prior.copy(current);
    volume.setFromProjectionMatrix(current);

    // Metres. Include pulses, rollers, wake and history. Summing
    // absolute long-band coefficients bounds wind height by 1.36 m
    // per wind unit.
    const lift=2.5+1.5*wind;
    for(const reach of reaches){
      const {mesh}=reach,geometry=motion?reach.moving:reach.normal;
      const blocks=geometry.userData.blocks;
      let first=geometry.index.count,last=0;
      for(const {box,start,end} of blocks){
        test.min.set(box.min.x,box.min.y-lift,box.min.z);
        test.max.set(box.max.x,box.max.y+lift,box.max.z);
        test.translate(mesh.position);
        if(!volume.intersectsBox(test))continue;
        if(!last)first=start;
        last=end;
      }
      mesh.geometry=geometry;
      // The strip bounds above already include the displaced surface.
      mesh.frustumCulled=false;
      mesh.visible=last>0;
      geometry.setDrawRange(last?first:0,last?last-first:0);
    }
  }
  return {add,update};
}
