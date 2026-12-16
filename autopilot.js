// The paddler's input for scripted runs, shared by physics.test.js and
// pilot.mjs. `controls(keys)` is the input with nothing pressed, overridden
// by `keys`, in the shape main.js's controls() returns.
export const controls=(keys={})=>({stroke:{left:false,right:false},cruise:false,back:false,
  rudder:{left:false,right:false},angle:0,lean:0,brace:false,...keys})
export const idle={},cruise={cruise:true},back={back:true}
export const left={stroke:{left:true,right:false}},right={stroke:{left:false,right:true}}

// A pilot that paddles `line(z)`, the world x of a line at each z. It
// returns the input for createGame: (game,sim) => controls.
// Aim a little ahead on the line. A sweep on the far side corrects a small
// error, a reverse sweep on the near side a large one. Edge away from any
// sideways slip through the water so the chine never catches.
export function autopilot(line){
  let last=0,from
  return (game,sim)=>{
    const {x,z}=game.boat.position,yaw=game.boat.rotation.y
    // Yaw rate, rad/s, at 60 frames per second.
    const turn=(yaw-last)*60;last=yaw
    const ahead=Math.max(3,.6*Math.abs(game.speed)),want=Math.atan2(line(z+ahead)-x,ahead)
    const err=Math.atan2(Math.sin(want-yaw),Math.cos(want-yaw))-.35*turn
    // Sideways speed through the water, m/s, positive to port.
    const flow=sim.sample(x,z,{},true),{x:px,z:pz}=from??{x:x-flow.vx/60,z:z-flow.vz/60}
    from={x,z}
    const slip=((x-px)*60-flow.vx)*Math.cos(yaw)-((z-pz)*60-flow.vz)*Math.sin(yaw)
    const keys=err>.6?{...back,...left}:err<-.6?{...back,...right}:err>.15?right:err<-.15?left:cruise
    return controls({...keys,lean:Math.max(-1,Math.min(1,slip/.4))})
  }
}
