import {smooth} from './world.js';

// Fraction of the wave and roller height kept across the channel. Fade
// the orbital motion over the outer 15% of the half-width so the wet
// edge meets the bank at the mean waterline.
export function shoreGain(offset,half){
  return 1-smooth(.87,1.02,Math.abs(offset)/half);
}
