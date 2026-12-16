// All distances are metres. Keep the grid edges aligned to whole pages.
// One spare chunk gives the worker a full chunk of travel to refill it.
export const chunk=48, behind=2*chunk, extent=9*chunk, page=4;
export const wrap=(i,n)=>i-n*Math.floor(i/n);
export const windowStart=z=>Math.floor(Math.max(0,z)/page)*page-behind;

// Round chunk bases to metres. Quantizing a shared edge to 1/4096 m
// makes the two local Float32 encodings agree even on a steep descent.
export const chunkBase=(z,level)=>({x:0,y:Math.floor(level(z)),z});
export const edgeHeight=y=>Math.round(y*4096)/4096;

export const chunkStart=z=>Math.floor(Math.max(0,z)/chunk)*chunk-behind;
export const chunkCount=extent/chunk;
