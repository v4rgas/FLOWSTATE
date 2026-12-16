// All distances are metres. Keep the grid edges aligned to whole pages.
// One spare chunk gives the worker a full chunk of travel to refill it.
export const chunk=48, behind=2*chunk, extent=9*chunk, page=4;
export const wrap=(i,n)=>i-n*Math.floor(i/n);
export const windowStart=z=>Math.floor(Math.max(0,z)/page)*page-behind;
