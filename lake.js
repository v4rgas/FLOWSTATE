import * as T from './node_modules/three/build/three.module.js'

function texture(name){
  const map=new T.TextureLoader().load('./textures/'+name)
  map.wrapS=map.wrapT=T.RepeatWrapping
  map.colorSpace=T.SRGBColorSpace
  map.anisotropy=4
  return {value:map}
}

const skyCode=`
uniform sampler2D panorama;
varying vec3 world;
vec3 sky(vec3 d){
  float elevation=asin(clamp(d.y,0.,1.));
  float azimuth=atan(-d.x,d.z);
  vec2 uv=vec2(.5+azimuth*.63661977,.137+elevation*1.96);
  vec3 horizon=texture2D(panorama,uv).rgb;
  return mix(horizon,vec3(.29,.45,.68),smoothstep(.39,.56,elevation));
}
`

export function createLake(scene){
  const panorama=texture('cove.png')
  panorama.value.wrapS=T.MirroredRepeatWrapping
  panorama.value.wrapT=T.ClampToEdgeWrapping
  const dome=new T.Mesh(new T.SphereGeometry(350,64,32),new T.ShaderMaterial({
    side:T.BackSide,depthWrite:false,uniforms:{panorama},
    vertexShader:`
      varying vec3 world;
      void main(){
        world=position;
        gl_Position=projectionMatrix*viewMatrix*vec4(cameraPosition+position,1.);
      }`,
    fragmentShader:skyCode+`
      void main(){
        gl_FragColor=vec4(sky(normalize(world)),1.);
        #include <colorspace_fragment>
      }`
  }))
  dome.frustumCulled=false
  scene.add(dome)
  const drops=Array.from({length:6},()=>new T.Vector3(0,0,-10))
  const uniforms={panorama,pebbles:texture('dry_river_pebbles_diff.webp'),sand:texture('gravelly_sand_diff.webp'),
    time:{value:0},boat:{value:new T.Vector2()},forward:{value:new T.Vector2()},speed:{value:0},drops:{value:drops}}
  // Concentrate vertices close to the paddler, with a wide skirt to the horizon.
  const geo=new T.PlaneGeometry(2,2,240,240).rotateX(-Math.PI/2)
  const p=geo.attributes.position
  const expand=x=>x*(12+225*x**6)
  for(let i=0;i<p.count;i++)p.setXYZ(i,expand(p.getX(i)),0,expand(p.getZ(i)))
  const lake=new T.Mesh(geo,new T.ShaderMaterial({
    uniforms,
    vertexShader:`
      varying vec3 world;
      uniform float time;
      void main(){
        world=(modelMatrix*vec4(position,1.)).xyz;
        world.y=.065*sin(dot(world.xz,vec2(1.3,.7))-time*1.6)
               +.035*sin(dot(world.xz,vec2(-.4,2.2))-time*2.);
        gl_Position=projectionMatrix*viewMatrix*vec4(world,1.);
      }`,
    fragmentShader:skyCode+`
      uniform sampler2D pebbles,sand;
      uniform float time,speed;
      uniform vec2 boat,forward;
      uniform vec3 drops[6];
      void main(){
        vec2 p=world.xz;
        vec3 eye=normalize(cameraPosition-world);
        vec2 right=vec2(forward.y,-forward.x);
        vec2 local=vec2(dot(p-boat,right),dot(p-boat,forward));
        float across=abs(local.x), aft=1.45-local.y;
        float t=time;
        vec2 slope=.065*vec2(1.3,.7)*cos(dot(p,vec2(1.3,.7))-t*1.6)
                  +.035*vec2(-.4,2.2)*cos(dot(p,vec2(-.4,2.2))-t*2.);
        vec3 grain=texture2D(sand,p*.28+vec2(.037,-.04)*t).rgb;
        vec2 ripple=texture2D(pebbles,p*.13+vec2(-.031,.019)*t).rg;
        slope*=.54;
        slope+=.09*(ripple-ripple.yx)+.045*(grain.rg-.25);
        slope+=.012*sin(vec2(17.,29.)*p.yx+sin(p.xy*11.+t)+t*2.);
        float trail=smoothstep(0.,.9,aft)*exp(-.24*max(aft,0.))*min(speed*.3,1.);
        float crest=across-.19-.19*aft;
        float churn=abs(across-.115*max(aft-1.,0.)+.22*(ripple.x-.3));
        float foam=trail*(.36*exp(-abs(crest)*12.)+smoothstep(1.6,3.4,aft)*exp(-churn*6.)*2.);
        slope+=trail*exp(-churn*3.)*(grain.rg-.23)*.65;
        slope+=right*sign(local.x)*trail*.24*cos(crest*25.)*exp(-abs(crest)*2.);
        for(int i=0;i<6;i++){
          float age=t-drops[i].z;
          if(age<2.){
            vec2 v=p-drops[i].xy;
            float ring=length(v)-age*.68;
            float strength=exp(-abs(ring)*9.-age*1.7);
            slope+=.36*strength*cos(ring*46.)*v/max(.001,length(v));
            foam+=strength;
          }
        }
        vec3 n=normalize(vec3(-slope.x,1.,-slope.y));
        vec3 ray=reflect(-eye,n);
        ray.y=abs(ray.y);
        vec3 reflection=sky(ray);
        vec2 bed=p+refract(-eye,n,.75).xz*1.45;
        vec3 rocks=texture2D(pebbles,bed*.29).rgb;
        vec3 gravel=texture2D(sand,bed*.15).rgb;
        float clarity=smoothstep(.08,.86,eye.y);
        vec3 deep=vec3(.001,.016,.018);
        vec3 color=deep+.062*clarity*(.34*rocks+.22*gravel)*vec3(.38,1.4,1.28);
        color*=1.-.82*exp(-dot(local*vec2(1.9,.58),local*vec2(1.9,.58)));
        float fresnel=.049+.91*pow(1.-clamp(dot(n,eye),0.,1.),4.);
        color=mix(color,reflection,fresnel);
        vec3 light=normalize(vec3(-.29,.235,1.));
        float gleam=max(dot(ray,light),0.);
        color+=vec3(1.,.95,.87)*(.72*pow(gleam,60.)+3.*pow(gleam,640.));
        color=mix(color,vec3(.76,.96,1.),clamp(foam*max(0.,grain.r+ripple.y-.18)*2.45,0.,.93));
        gl_FragColor=vec4(color,1.);
        #include <colorspace_fragment>
      }`
  }))
  scene.add(lake)
  let cursor=0,last=-1
  return ({x,z,yaw,time,speed},tip)=>{
    lake.position.set(Math.round(x*10)/10,0,Math.round(z*10)/10)
    uniforms.boat.value.set(x,z)
    uniforms.forward.value.set(Math.sin(yaw),Math.cos(yaw))
    uniforms.time.value=time
    uniforms.speed.value=speed
    if(tip && time-last>.135){
      drops[cursor].set(tip.x,tip.z,time)
      cursor=(cursor+1)%drops.length
      last=time
    }
  }
}
