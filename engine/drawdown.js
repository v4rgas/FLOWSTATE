// Rain wetness of the exposed terrain. The course holds a steady stage,
// so rain is the only source of wet banks.
import {clamp,smooth} from './world.js';

// Two optical stores for the exposed terrain. The short game clock
// advances only during play. Scripted comparisons and film cuts keep
// their authored weather without disturbing the player's wet surfaces.
export function rainWetness(state) {
  let thickness=0,pores=0,previous;
  function reset(){previous=undefined;}
  function update(dt,time,intensity,scripted=false){
    const rain=clamp(intensity||0,0,1);
    if(scripted){
      state.set(rain,time,rain,rain);
      return;
    }
    if(previous===undefined||time<previous){
      // The initial preset, a reset or a rewind establishes equilibrium.
      thickness=pores=rain;
    }else if(dt>0){
      if(rain>0){
        // A heavy shower can supply 0.10 mm in 3.6 s at 100 mm/h.
        // Approach the wet limit as the collecting area fills.
        thickness=rain+(thickness-rain)*Math.exp(-dt/3.6);
        pores=rain+(pores-rain)*Math.exp(-dt/6);
      }else if(thickness>0||pores>0){
        // Drain a 0.10 mm vertical film over 12 cm, then lose the
        // diffuse wet mark over about 21 s.
        // h/h0 solves dh/dt = -g h^3 / (3 nu L).
        thickness/=Math.sqrt(1+.545*dt*thickness*thickness);
        pores=Math.max(0,(pores+.018)*Math.exp(-dt/21)-.018);
        if(!pores&&thickness<=.24)thickness=0;
      }
    }
    previous=time;
    state.set(rain,time,smooth(.24,.90,thickness),pores);
  }
  return {reset,update};
}
