export function stick(base,window){
  const knob=base.firstElementChild,value={x:0,y:0}
  let pointer=null
  function move(e){
    if(e.pointerId!==pointer)return
    const r=base.getBoundingClientRect(),radius=r.width/2
    const x=e.clientX-r.left-radius,y=e.clientY-r.top-radius
    const scale=Math.max(radius*.65,Math.hypot(x,y))
    value.x=x/scale;value.y=y/scale
    knob.style.transform='translate('+value.x*radius*.6+'px,'+value.y*radius*.6+'px)'
  }
  function reset(){
    if(pointer===null)return
    const id=pointer
    pointer=null
    value.x=value.y=0
    knob.style.transform=''
    if(base.hasPointerCapture(id))base.releasePointerCapture(id)
  }
  function finish(e){
    if(e.pointerId===pointer)reset()
  }
  base.addEventListener('pointerdown',e=>{
    if(pointer!==null)return
    pointer=e.pointerId
    base.setPointerCapture(pointer)
    move(e)
  })
  base.addEventListener('pointermove',move)
  base.addEventListener('pointerup',finish)
  base.addEventListener('pointercancel',finish)
  base.addEventListener('lostpointercapture',finish)
  window.addEventListener('blur',reset)
  return value
}

export function applyTouch(c,paddle,edge){
  if(Math.abs(edge.x)>.12)c.lean=edge.x
  c.brace||=edge.y>.35
  // Across and up plants a stern rudder on the side the thumb points to.
  if(edge.y<-.35&&Math.abs(edge.x)>.12){
    c.rudder[edge.x<0?'left':'right']=true
    c.angle=-edge.y
  }
  // A paddle command starts on a press. Let it start again after the
  // brace or rudder gives up the blade, even if the thumb stays down.
  if(c.brace||c.rudder.left!==c.rudder.right)return
  c.cruise||=paddle.y<-.25
  c.back||=paddle.y>.25
  // A forward sweep turns away from the blade. A reverse sweep turns toward it.
  c.stroke.left||=c.back?paddle.x<-.35:paddle.x>.35
  c.stroke.right||=c.back?paddle.x>.35:paddle.x<-.35
}
