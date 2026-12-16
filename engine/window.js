// All distances are metres. Keep the grid edges aligned to whole pages.
// Two chunks behind the boat keep the chase camera clear on a reversal.
export const chunk=48, behind=2*chunk, extent=9*chunk, page=4;
export const wrap=(i,n)=>i-n*Math.floor(i/n);
export const windowStart=z=>Math.floor(Math.max(0,z)/page)*page-behind;

// Round chunk bases to metres. Quantizing a shared edge to 1/4096 m
// makes the two local Float32 encodings agree even on a steep descent.
export const chunkBase=(z,level)=>({x:0,y:Math.floor(level(z)),z});
export const edgeHeight=y=>Math.round(y*4096)/4096;

// Shift geometry halfway between hydraulic page arrivals so a single
// frame rarely has to upload both.
export const chunkStart=z=>Math.floor(Math.max(0,z-page/2)/chunk)*chunk-behind;
export const chunkCount=extent/chunk;

// The CPU integrates in double precision in course coordinates. Translate
// the complete physics hierarchy and the draw camera together, before
// Three converts model, view, mirror and light matrices to floats.
export function createOrigin(level){
  const value={x:0,y:0,z:0};
  function follow(distance,scene){
    const z=Math.floor(Math.max(0,distance)/512)*512;
    if(z===value.z)return false;
    value.z=z;
    value.y=z?Math.round(level(z)):0;
    scene.position.set(0,-value.y,-value.z);
    return true;
  }
  function view(camera,eye){
    eye.position.copy(camera.position).sub(value);
    eye.quaternion.copy(camera.quaternion);
    eye.projectionMatrix.copy(camera.projectionMatrix);
    eye.projectionMatrixInverse.copy(camera.projectionMatrixInverse);
    eye.near=camera.near;
    eye.far=camera.far;
    eye.updateMatrixWorld();
  }
  return {value,follow,view};
}
