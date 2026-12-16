import {rockFilm,rockFilmGLSL} from './rock-film.js';
import {rainWetness} from './drawdown.js';
import {reflectedLightGLSL} from './return-light.js';
import {softenSun} from './sun.js';
import {installSpanCulling,orderTerrainGrid} from './cull.js';
import {prepareBedTile} from './bed-grid.js';
import * as THREE from '../node_modules/three/build/three.module.js';
import { hash, river, center, width, ground, level, rapids, rand, smooth, noise, clamp } from './world.js';

import {chunk,edgeHeight} from './window.js';

const { sin, cos, abs, max, min, pow, PI } = Math;
const TAU = PI * 2;

// Packed periodic fields for weathering, soil sorting, rock fissures and
// exposed wood fibres. Build once, then let the GPU filter the small scales.
function weatherMap() {
  const n=256, pixels=new Uint8Array(n*n*4);
  const pick=rand(6472), lattice=Float32Array.from({length:n*n},()=>pick()*2-1);
  function tile(x,y,m,seed=0) {
    const i=Math.floor(x), j=Math.floor(y);
    const a=(i&(m-1))+seed,b=((i+1)&(m-1))+seed;
    const c=(j&(m-1))*n,d=((j+1)&(m-1))*n;
    x-=i;y-=j;
    x*=x*(3-2*x);y*=y*(3-2*y);
    return (lattice[a+c]*(1-x)+lattice[b+c]*x)*(1-y)+(lattice[a+d]*(1-x)+lattice[b+d]*x)*y;
  }
  for(let i=0;i<n*n;i++){
    const x=i%n/n,y=(i/n|0)/n;
    const a=tile(x*4,y*4,4), b=tile(x*8,y*8,8,11);
    const c=tile(x*16,y*16,16,26), d=tile(x*32,y*32,32,57), e=tile(x*64,y*64,64,122);
    const f=tile(x*128,y*128,128);
    const patch=.58*a+.38*b+.22*c+.14*d+.087*e+.05*f;
    const vein=tile(x*8+c*.24,y*8+d*.23,8,38)+.14*d+.061*e;
    pixels[i*4]=clamp(128+133*patch,0,255);
    pixels[i*4+1]=clamp(128+105*(c+.52*d+.31*e+.24*f),0,255);
    pixels[i*4+2]=255*(1-smooth(.014,.117,abs(vein)))*smooth(-.47,.17,b+.32*c);
    pixels[i*4+3]=clamp(128+128*(.61*d+.48*e+.34*f),0,255);
  }
  const texture=new THREE.DataTexture(pixels,n,n);
  texture.wrapS=texture.wrapT=THREE.RepeatWrapping;
  texture.minFilter=THREE.LinearMipmapLinearFilter;
  texture.magFilter=THREE.LinearFilter;
  texture.generateMipmaps=true;
  texture.needsUpdate=true;
  return texture;
}

// Photographic detail maps under broad procedural colour and mineral zoning.
// Normal maps are composed in world space, so a boulder has no polar UV seams.
function loadMaps(low,manager) {
  const loader = new THREE.TextureLoader(manager);
  const maps = {weather:{value:weatherMap()}};
  const names = { granite:'rock_boulder_dry', joint:'marble_cliff_05',
    moraine:'aerial_grass_rock', stone:'dry_river_pebbles', fine:'gravelly_sand' };
  for (const [id, name] of Object.entries(names)) {
    for (const type of ['diff', 'nor_gl']) {
      if (low && type==='nor_gl' && (id==='fine'||id==='granite')) continue;
      const key = `${name}_${type}${low?"-small":""}.webp`;
      const tex = loader.load(`./terrain/${key}`);
      if (type === 'diff') tex.colorSpace = THREE.SRGBColorSpace;
      tex.wrapS = tex.wrapT = THREE.RepeatWrapping;
      tex.anisotropy = low?1:2;
      maps[id + (type === 'diff' ? '' : 'N')] = {value:tex};
    }
  }
  return maps;
}

// The river level below the camera, in metres. Height-dependent haze,
// snow and vegetation lines are measured from it, so they hold as the run
// descends tens of metres.
export const valleyFloor={value:0};
const common = /*glsl*/`
  uniform vec3 riverOrigin;
  uniform float valleyFloor;
  varying vec3 vLandPos;
  varying vec3 vSurface;
  varying vec4 vSite;
  varying vec2 vMarks; // bank stage and drying, or alpine air column and range
  #ifdef RIVERBED
    varying vec4 vGrain;
  #endif
`;

const mapping = /*glsl*/`
  uniform sampler2D granite, graniteN, joint, jointN, moraine, weather;
  uniform vec4 rainState; // active rain, seconds, surface film, retained moisture
  #ifdef RIVERBED
    uniform sampler2D moraineN, stone, stoneN, fine, fineN;
  #endif

  vec3 tri(in sampler2D tex, vec3 p, vec3 w, float bias) {
    return texture2D(tex,p.zy,bias).rgb*w.x
         + texture2D(tex,p.xy,bias).rgb*w.z
         + texture2D(tex,p.xz,bias).rgb*w.y;
  }

  vec3 tri(in sampler2D tex, vec3 p, vec3 w) {
    return tri(tex,p,w,0.);
  }

  // A projected tangent perturbation from each of the three texture planes.
  vec3 relief(in sampler2D tex, vec3 p, vec3 w, float bias) {
    vec2 sx=texture2D(tex,p.zy,bias).rg-0.5;
    vec2 sy=texture2D(tex,p.xz,bias).rg-0.5;
    vec2 sz=texture2D(tex,p.xy,bias).rg-0.5;
    return vec3(0.,sx.yx)*w.x+vec3(sy.x,0.,sy.y)*w.y+vec3(sz,0.)*w.z;
  }

  vec3 relief(in sampler2D tex, vec3 p, vec3 w) {
    return relief(tex,p,w,0.);
  }

  float gray(vec3 c){return dot(c,vec3(.27,.54,.19));}


  // Tone the warm limestone grain towards cool grey granite.
  vec3 granitoid(vec3 c) {
    return mix(c,vec3(gray(c)),0.7)*vec3(.77,.81,.83);
  }
`;

const groundShader = /*glsl*/`
  float shore = vSite.y;
  vec2 survey = vLandPos.xz;
  vec4 patches = texture2D(weather, survey*.029+vec2(.128,.921));
  vec4 scallops = texture2D(weather, survey*.115+.067*patches.rg);
  vec2 warp = (patches.rg-.5)*.102+(scallops.ra-.5)*.012;
  vec2 st = mat2(.74,-.67,.67,.74)*survey*.38+warp;
  vec2 smallUV = survey*.964+warp*.55;
  vec3 largeStones = texture2D(stone, st).rgb;
  vec3 smallStones = texture2D(stone,smallUV).rgb;
  float broad = smoothstep(.465,.582,.56*patches.r+.31*scallops.r+.14*patches.g+
    .34*(gray(largeStones)-gray(smallStones)));
  vec3 pebbles = mix(smallStones,largeStones,broad);
  vec3 alluvium = texture2D(fine, survey*.53+warp).rgb;
  vec2 soilUV = survey*.103+warp*.46;
  vec3 soil = texture2D(moraine,soilUV).rgb;
  vec3 p = vLandPos * .088;
  vec2 cliffUV = vec2(p.x+p.z*.53,p.y)+soil.xy*.18+warp*.51;
  vec3 face = texture2D(joint,cliffUV).rgb;

  vec2 largeBump = mat2(.74,.67,-.67,.74)*(texture2D(stoneN,st).rg-.5);
  vec2 pebbleBump = mix(texture2D(stoneN,smallUV).rg-.5,largeBump,broad);
  #ifdef LIGHT_TERRAIN
    vec2 sandBump = vec2(0.);
  #else
    vec2 sandBump = texture2D(fineN,survey*.47).rg-.5;
  #endif
  vec2 soilBump = texture2D(moraineN,soilUV).rg-.5;
  vec2 faceBump = texture2D(jointN,cliffUV).rg-.5;

  float pebbleTone = gray(pebbles);
  float edge = shore+vSite.w*.62+gray(soil)*1.3+1.33*(scallops.r-.54);
  float dry = smoothstep(.02,1.37,edge);
  float ledge = 1.-smoothstep(.44,.8,up.y);
  // Above the riparian belt, streaks of exposed granite emerge through
  // thinner soil. Use the same rock and weather samples as the river banks.
  float upland = smoothstep(19.,42.,shore)*smoothstep(6.,21.,vSite.x);
  float outcrop = smoothstep(.34,.71,.48*patches.r+.39*scallops.g+.18*vSite.w);
  ledge = max(ledge,upland*(.12+.81*outcrop));
  // Sorted gravel lenses on the shallows. Some grains remain visible through
  // the finer top layer, especially on bars within a metre of the surface.
  float shoal = smoothstep(-1.1,-.08,vSite.x);
  float sorting = .71*patches.r + .46*scallops.r + .27*scallops.g - .72;
  float gravel = smoothstep(.005,.38,vGrain.g+.093*vSite.w+.64*(pebbleTone-.13)+.09*shoal+sorting);
  float silt = smoothstep(.21,.85,vGrain.b+.07*vSite.w);
  float moss = smoothstep(.4,.82,soil.g/(soil.r+.085));
  vec3 mud = mix(alluvium,vec3(gray(alluvium)),.31)
           * mix(vec3(1.76,1.76,1.58),vec3(.83,.91,.67),silt);
  vec3 cobble = mix(pebbles,vec3(pebbleTone),.18);
  cobble *= mix(vec3(.86,1.04,.77),vec3(1.88,1.59,1.24),smoothstep(.19,.85,patches.g+.18*scallops.a));
  cobble *= mix(.19,1.42,smoothstep(.032,.195,pebbleTone));
  vec3 bank = soil*mix(vec3(.58,.52,.42),vec3(.34,.64,.40),moss);
  // Ochre plants in the aerial map sit among warmer patches of soil.
  // Let grains from the adjacent gravel bar show through at its edge.
  if(dry>0. && shore>-.35 && shore<12. && vSite.x<4.3){
    float belt=smoothstep(-.35,.29,shore)*(1.-smoothstep(5.,12.,shore))
      *(1.-smoothstep(1.15,4.3,vSite.x));
    float cover=smoothstep(.003,.063,.39*soil.g-soil.b+.035*(patches.g+scallops.r-1.));
    float chips=(1.-.91*cover)*smoothstep(.18,.49,pebbleTone+.18*(scallops.a-.5));
    vec3 humic=mix(soil,vec3(gray(soil)),.39);
    humic*=mix(vec3(.58,.49,.36),vec3(.31,.62,.38),cover);
    humic*=.57+1.95*gray(alluvium)+.215*scallops.a;
    bank=mix(bank,mix(humic,cobble*.59,.59*chips),belt);
    soilBump+=belt*(.38*sandBump+.54*pebbleBump*chips);
  }
  bank *= mix(vec3(1.),vec3(.68,.83,.73),upland);
  vec3 color = mix(mix(mud,cobble,gravel),bank,dry);
  color = mix(color,granitoid(face)*mix(.62,1.04,moss),ledge);
  color *= (.67+.63*patches.r+.12*vSite.w) * vSite.z;
  // Sediment lenses and outcrops stay anchored as the waterline moves.
  float height = vSite.x;
  // The wet margin follows the grain along the steady waterline.
  float grainEdge=scallops.g-.48;
  float film=1.-smoothstep(.025,.246,vSite.x+.077*grainEdge);
  film*=smoothstep(-.186,-.019,height);
  color *= 1.-.45*film;
  glint = .006+.16*film;
  wetLobe = film;
  vec2 groundBump = mix(mix(sandBump*.8,pebbleBump*2.15,gravel),soilBump*1.4,dry);
  micro = mix(vec3(groundBump.x,0.,groundBump.y),vec3(faceBump,.0)*1.8,ledge);

  float sheen=0.;

  if(rainState.z+rainState.w>0. && shore>.08) {
    // Pores saturate over the entire bank. A smooth reflecting film collects
    // only in shallow depressions and on the exposed faces of ledges.
    float contact = smoothstep(.08,.38,shore);
    float soilWater = smoothstep(.36,.79,.51*patches.g+.38*scallops.r+.2*silt);
    float pools = soilWater*smoothstep(.87,.987,up.y);
    // Hollows hold moisture longer than exposed, coarse gravel.
    float damp = mix(rainState.w*rainState.w,rainState.w,soilWater);
    float sheet = contact*rainState.z*(.09+.64*pools+.42*ledge)*(1.-.58*moss*dry);
    color *= 1.-contact*max(rainState.z,damp)*(.27+.24*soilWater)*(1.-film);
    micro *= 1.-.68*sheet;
    wetLobe = max(wetLobe,sheet);
    glint = max(glint,.005+.105*sheet);
    sheen=max(sheen,sheet);
  }
  #ifndef LIGHT_TERRAIN
    if(sheen>0.) {
      vec3 incident = normalize(vLandPos-riverOrigin-cameraPosition);
      vec3 poolNormal = normalize(up+.41*micro);
      float f = 1.-saturate(-dot(incident,poolNormal));
      float skylight = smoothstep(.03,.46,reflect(incident,poolNormal).y);
      totalEmissiveRadiance += vec3(.24,.31,.35)*vSite.z*sheen*skylight*(.021+.4*f*f*f*f);
    }
  #endif

  diffuseColor.rgb = color;
`;

const rockShader = /*glsl*/`
  vec3 w = up*up;
  w *= w;
  w /= dot(w,vec3(1.));
  vec3 p = vLandPos*.58;
  vec4 exposure = texture2D(weather,vec2(p.x-.62*p.z+.095*p.y,p.y-.48*p.z)*.192);
  p += (exposure.rrr-.5)*vec3(.04,.029,.037);
  vec3 closeGrain = tri(granite,p,w);
  vec3 facets = tri(joint,p*.26,w);
  // Crossing the two texture scales gives broad weather stains and narrow
  // quartz seams while the local projected axes keep water marks horizontal.
  vec2 washUV = vec2(p.x+.42*p.z,p.y*.32-.65*p.z);
  vec3 growth = texture2D(moraine,washUV*.51).rgb;
  float blotch = gray(closeGrain);
  float vein = gray(facets);
  float crevice = smoothstep(.1,.268,vein+.11*(blotch-.27));
  float flake = smoothstep(.35,.58,vein+blotch*.22);
  vec3 stoneColor = granitoid(closeGrain) * (.47+1.17*vein)*mix(.32,1.,crevice);
  stoneColor *= mix(vec3(.69,.78,.86),vec3(1.11,1.,.83),vSite.y);
  stoneColor += vec3(.076,.071,.061)*flake;
  float crag = 1.-step(0.,vSite.w);
  float stain = smoothstep(.11,.29,growth.r+.16*vein+.045*up.y);
  stoneColor *= mix(vec3(.50,.57,.52),vec3(1.08,1.08,1.03),stain);
  float habitat = vSite.x + .34*(blotch-.27) + .19*(growth.r-.1);
  float waterline = vSite.x;
  // The dark band beneath a dry cap follows the grain.
  float wet = 1.-smoothstep(.094,.224,habitat);
  float gloss = wet*smoothstep(-.085,.012,waterline);
  #ifndef LIGHT_TERRAIN
    vec4 runoffBump;
    vec4 flow=rockWash(vLandPos,waterline,up,vSite.y,exposure,crevice,growth.r,runoffBump);
    wet=max(wet,flow.z);
    gloss=max(gloss,flow.y);
  #endif
  float patina = growth.g*1.1-growth.r*.69+.17*blotch+.15*up.y+.064*abs(vSite.w)+.24*(exposure.g-.5);
  float lichen = smoothstep(.27,.44,patina)*smoothstep(.21,.73,habitat);
  vec3 moss = mix(vec3(.043,.052,.027),vec3(.156,.183,.084),stain);
  stoneColor = mix(stoneColor,moss*(.53+.95*blotch),.72*lichen);
  stoneColor *= (.61+.84*exposure.r) * (1.-.57*exposure.b);
  float submerged = smoothstep(.018,.178,-waterline);
  vec3 film = mix(vec3(.226,.268,.265),vec3(1.41,1.16,.87),submerged);
  #ifndef LIGHT_TERRAIN
    // A thin, incomplete coating still leaves the quartz visible.
    film=mix(film,vec3(.52,.506,.48)*(.54+1.23*blotch+.34*(1.-flow.y)),flow.z*.95);
  #endif
  stoneColor *= mix(vec3(1.),film,wet);
  stoneColor *= 1.+crag*.31;
  diffuseColor.rgb = stoneColor*vSite.z;
  #ifdef LIGHT_TERRAIN
    micro = relief(jointN,p*.26,w)*2.26;
  #else
    micro = relief(graniteN,p,w)*1.87 + relief(jointN,p*.26,w)*2.01;
  #endif
  #ifndef LIGHT_TERRAIN
    micro=micro*(1.-.164*flow.y)+runoffBump.xyz;
  #endif
  if(rainState.z+rainState.w>0.) {
    float contact = smoothstep(-.02,.13,waterline);
    float rain = rainState.z*contact;
    float pores = 1.-.5*crevice-.5*smoothstep(.16,.39,blotch);
    float catchment = smoothstep(-.14,.79,up.y+.38*(exposure.a-.5));
    float runoff = saturate(.25+.46*exposure.g+.21*exposure.b-.27*lichen);
    #ifndef LIGHT_TERRAIN
      // Flow is anchored to the joint. The crest of a trickle descends
      // along it, with a different phase in each narrow runnel.
      if(rainState.z>0.){
        vec2 lane = vec2(p.x-.62*p.z,p.y*.072)*.64+.017*(exposure.gr-.5);
        vec4 channels = texture2D(weather,lane);
        float streak = (1.-abs(up.y))*smoothstep(.6,.83,channels.g+.22*channels.b);
        float crest = smoothstep(.27,.94,sin(5.2*vLandPos.y+3.8*rainState.y+11.*channels.r));
        runoff = saturate(runoff+rainState.z*streak*(.19+.42*crest));
        micro.y += rain*streak*(crest-.5)*.17;
      }
    #endif
    float sheet = rain*mix(runoff*.72,.64+.34*runoff,catchment);
    float damp = mix(rainState.w*rainState.w,rainState.w,pores);
    diffuseColor.rgb *= 1.-max(rain,contact*damp)*(1.-wet)*(.27+.22*pores+.19*runoff);
    // Water fills fine pits before it smooths over the larger fractures.
    micro *= 1.-sheet*(.28+.26*pores);
    gloss = max(gloss,sheet*(.48+.52*crevice));
  }
  // A thin water film catches the sky, with a brighter rim at grazing angles.
  vec3 eye = normalize(cameraPosition+riverOrigin-vLandPos);
  vec3 worn = normalize(up+.39*micro);
  float fresnel = .022+.48*pow(1.-clamp(dot(eye,worn),0.,1.),4.);
  float sky = smoothstep(-.21,.53,reflect(-eye,worn).y);
  vec3 glimmer=gloss*fresnel*sky*vec3(.46,.58,.67)*vSite.z;
  #ifndef LIGHT_TERRAIN
    if(flow.x>.001){
      vec3 skyIrr=vec3(.61,.74,.94);
      #if NUM_HEMI_LIGHTS > 0
        skyIrr=hemisphereLights[0].skyColor;
      #endif
      float chip=.09+.91*smoothstep(.18,.59,blotch*.62+exposure.a*.54+.28*crevice-.117);
      vec3 reflected=coatingLight(up,micro,eye,skyIrr,flow,chip,gloss,vSite.z,exposure.g);
      reflected+=skyIrr*vec3(1.02,1.,.88)*(.17+.15*chip)*min(1.,vSite.z)*runoffBump.w;
      glimmer=mix(glimmer,reflected,flow.x);
    }
  #endif
  totalEmissiveRadiance+=glimmer;
  #if NUM_HEMI_LIGHTS > 0
    // Light scattered off the upper terraces reaches the exposed dry
    // facets. Use the sky irradiance so the fill tracks weather and dusk.
    float terrace = smoothstep(-.14,.81,up.y)*(.48+.52*crevice);
    vec3 quartz = diffuseColor.rgb + vec3(.031,.028,.024)*vSite.z*crevice;
    totalEmissiveRadiance += hemisphereLights[0].skyColor * RECIPROCAL_PI *
      quartz * (.79*terrace*(1.-wet)*(1.-gloss));
  #endif
  wetLobe = saturate(gloss*1.32);
  #ifdef LIGHT_TERRAIN
    glint = .006 + .19*wetLobe;
  #else
    glint=.006+mix(.19,.058,flow.x)*wetLobe;
  #endif
`;

const summitShader = /*glsl*/`
  vec3 w = up*up;
  w *= w;
  w /= dot(w,vec3(1.));
  vec2 strataUV = vec2(vLandPos.x+.37*vLandPos.z+.076*vLandPos.y,
    vLandPos.y-.19*vLandPos.x-.13*vLandPos.z);
  // The mirrored cliff can be less than half the width of the sky
  // view. Filter fine joints before the nonlinear albedo and normal
  // operations. Nearby boulders use their normal mip selection.
  vec4 ribs = texture2D(weather,strataUV*vec2(.015,.0053),.71);
  vec4 seams = texture2D(weather,strataUV*vec2(.048,.017)+.034*ribs.gr,.71);
  // Spread the main fractures over ~115 m of cliff. A second joint
  // set crosses them obliquely and channels runoff into fissures.
  vec3 p = vLandPos*.0087 + 0.008*(ribs.rrr-.5);
  vec3 face = tri(joint,p,w,.87);
  vec2 columnUV = vec2(p.x+.52*p.z+.17*p.y,.31*p.y-.09*p.x-.04*p.z)*1.46+0.031*ribs.rg;
  vec3 runs = texture2D(joint,columnUV,.8).rgb;
  float strata = gray(face);
  float wash = .53*gray(runs)+.47*strata+.103*(ribs.r-.5);
  float rock = smoothstep(.195,.365,wash+.13*vSite.y);
  vec3 base = granitoid(face)*vec3(1.47,1.33,1.19)*mix(.29,1.76,rock);
  base *= (.73+.52*seams.r)*(1.-.46*ribs.b-.21*seams.b);
  // Recesses collect oxide staining. Freshly broken edges show paler
  // feldspar across the columnar grain, with cooler light in the joints.
  float dark = 1.-smoothstep(.14,.72,wash+.17*vSite.y+.24*(ribs.g-.5));
  float fresh = smoothstep(.37,.76,.43*seams.r+.37*ribs.g+.23*vSite.y+.75*(strata-.18));
  vec3 stain = mix(vec3(.53,.75,.97),vec3(1.29,1.06,.87),smoothstep(.17,.74,ribs.r));
  base *= stain*(1.11-.23*dark)+vec3(.74,.69,.61)*fresh;
  base += vec3(.084,.064,.046)*fresh;
  float mantle = smoothstep(.19,.68,up.y-.33*vSite.y+.81*(seams.g-.45)) *
    (1.-smoothstep(24.,91.,vLandPos.y-valleyFloor+21.*(ribs.g-.5)));
  base = mix(base,vec3(.031,.056,.037)*(.63+.71*seams.g),.84*mantle);
  float line = smoothstep(40.,123.,vLandPos.y-valleyFloor+vSite.w*21.);
  float snow = smoothstep(.95,1.18,up.y+.25*line+.15*vSite.y+.77*(strata-.28));
  snow *= line * vSite.x;
  if(rainState.x>0.) {
    float washout = rainState.x*(1.-snow)*(.18+.25*(1.-rock)+.18*ribs.b);
    base *= 1.-washout;
    wetLobe = washout*(1.-mantle);
    glint += .046*wetLobe;
  }
  diffuseColor.rgb = mix(base,vec3(.82,.92,1.1),snow)*vSite.z;
  totalEmissiveRadiance+=base*vec3(.036,.071,.106)*vSite.z;
  #ifndef LIGHT_TERRAIN
    micro = relief(jointN,p,w,1.)*1.94*(1.-snow);
  #endif
`;

const timberShader = /*glsl*/`
  // Broad patches of sapwood and finer bark ridges follow the same
  // grain. The second sample wraps four times around the branch.
  vec2 localUV=vec2(vSite.z,vSite.y*.119);
  vec4 husk=texture2D(weather,localUV);
  vec4 grain=texture2D(weather,localUV*vec2(4.,1.28)+.014*husk.gr,-.18);
  float bare=smoothstep(.24,.77,.37*husk.r+.34*husk.g+.29*grain.r);
  vec3 wood=mix(vec3(.093,.046,.021),vec3(.478,.373,.271),bare);
  float height=vSite.x;
  float wet=1.-smoothstep(-.023,.201,height+.102*(grain.r-.5)+.03*husk.b);
  float check=1.-smoothstep(.018,.052,abs(grain.r-.36-.061*husk.g));
  float split=max(max(.84*husk.b,grain.b),check*(.28+.65*grain.a));
  wood*=(.13+.882*grain.a+.438*grain.g+.17*husk.a)*(1.-.9*split);
  float absorb=.48+.27*up.y+.22*grain.g;
  float damp=max(wet,max(rainState.z,rainState.w)*absorb);
  diffuseColor.rgb=wood*vSite.w*(1.-.52*damp);
  wetLobe=max(wet,rainState.z*absorb)*smoothstep(-.08,.01,height);
  glint=.003+.098*wetLobe;
  micro=vec3(grain.g-.5,grain.r-.5,.1)*.41;
`;

// Distant crowns and their supporting slopes sit in the same thinning
// air as the granite behind them. Both meshes use world-space positions.
// Adjust Three's fog distance per vertex, leaving the near forest alone.
// Declare valleyFloor before main() in any shader that uses this chunk.
export const ridgeFogVertex = /*glsl*/`
  #include <fog_vertex>
  #if defined(USE_FOG) && defined(FOG_EXP2)
    float above=(modelMatrix*vec4(transformed,1.)).y+riverOrigin.y-valleyFloor;
    if(vFogDepth>80. && above>12.){
      float ridge=smoothstep(80.,122.,vFogDepth)*smoothstep(12.,32.,above);
      ridge*=1.-smoothstep(23.,52.,cameraPosition.y+riverOrigin.y-valleyFloor);
      float thinAir=mix(.88,.33,smoothstep(7.,98.,above));
      vFogDepth*=mix(1.,thinAir,ridge);
    }
  #endif`;

function stratifiedMaterial(maps, kind, low) {
  const mat = new THREE.MeshPhongMaterial({shininess:38});
  const bed = kind==='bed', peak=kind==='peak';
  const spray=kind==='boulder'&&!low;
  mat.defines={};
  if (bed) mat.defines.RIVERBED=1;
  if (low) mat.defines.LIGHT_TERRAIN=1;
  mat.customProgramCacheKey = ()=>'sierra.terrain.'+kind;
  mat.onBeforeCompile = shader => {
    Object.assign(shader.uniforms,maps);
    softenSun(shader,maps.sunlightDepth);
    shader.vertexShader = common + `
      attribute vec4 site;
      #ifdef RIVERBED
        attribute vec4 grain;
      #endif
    ` + shader.vertexShader.replace('#include <begin_vertex>', `
      #include <begin_vertex>
      vSite = site;
      #ifdef RIVERBED
        vGrain = grain;
      #endif
      vMarks = vec2(0.);
      vLandPos = (modelMatrix*vec4(transformed,1.)).xyz+riverOrigin;
      vSurface = normal;`);
    shader.fragmentShader = common + mapping + (spray?rockFilmGLSL:'') + shader.fragmentShader
      .replace('#include <map_fragment>', `
        vec3 up = normalize(vSurface);
        vec3 micro = vec3(0.);
        float glint = .004;
        float wetLobe = 0.;
        ${bed ? groundShader : peak ? summitShader : kind==='wood' ? timberShader : rockShader}`)
      .replace('#include <normal_fragment_maps>', `
        vec3 faceNormal = normalize(cross(dFdx(vLandPos),dFdy(vLandPos)));
        vec3 surface = mix(up, faceNormal, ${bed ? '0.14' : peak ? '0.112' : '0.'});
        surface = normalize(surface+micro-dot(micro,surface)*surface);
        normal = normalize(mat3(viewMatrix)*surface);`)
      .replace('#include <lights_phong_fragment>', `
        #include <lights_phong_fragment>
        material.specularColor = vec3(glint);
        material.specularShininess = mix(24.,${spray?'mix(272.,173.,flow.x)':'272.'},wetLobe);`);
    if(spray&&maps.lightReach){
      shader.fragmentShader=shader.fragmentShader.replace('void main() {',reflectedLightGLSL+'\nvoid main() {')
        .replace('#include <aomap_fragment>', `
          #if defined(USE_SHADOWMAP) && NUM_DIR_LIGHT_SHADOWS > 0 && NUM_DIR_LIGHTS > 0
            float solarReturn=riverReturn(vLandPos,surface,waterline,true);
            reflectedLight.indirectDiffuse+=directionalLights[0].color*diffuseColor.rgb
                       *(RECIPROCAL_PI*vSunBeam*solarReturn);
          #endif
          #include <aomap_fragment>`);
    }
    if(!peak){
      // The low-sun glow reaches a thin layer of moist air above the
      // far rocks. Use the same world azimuth in the eye and mirror.
      shader.vertexShader=shader.vertexShader.replace('#include <fog_vertex>',ridgeFogVertex);
    }
    if (peak) {
      // A turn in place does not shorten the column of air. Blend the far
      // walls into radial range, retaining the valley calibration.
      shader.vertexShader='uniform vec4 rainState;\n'+shader.vertexShader.replace('#include <fog_vertex>',`
        #include <fog_vertex>
        #if defined(USE_FOG) && defined(FOG_EXP2)
          float d=length(mvPosition.xyz);
          float ridge=smoothstep(250.,340.,d);
          vMarks.x=ridge;
          // Mean density of an exponential layer above the valley floor.
          // Evaluate once per vertex. The 20 m scale height follows the
          // compressed valley, with a thin background above the mist.
          float h=max(.001,(vLandPos.y-valleyFloor-5.)*.05);
          float column=.167+.684*(1.-exp(-h))/h;
          float altitude=smoothstep(7.,98.,vLandPos.y-valleyFloor);
          float overlook=smoothstep(23.,52.,cameraPosition.y+riverOrigin.y-valleyFloor)*smoothstep(92.,224.,vFogDepth);
          float layer=mix(mix(.88,.33,altitude),column,(1.-rainState.x)*(1.-overlook));
          float depth=mix(vFogDepth,.91*d,ridge*(1.-overlook));
          vMarks.y=depth*mix(layer,1.,overlook);
        #endif`);
      // Thin, high-elevation air admits greater contrast on the ridge.
      shader.fragmentShader = shader.fragmentShader.replace('#include <fog_fragment>', `
        #ifdef USE_FOG
          float altitude = smoothstep(7.,98.,vLandPos.y-valleyFloor);
          // A descending view crosses the same valley haze in front of
          // the far rock as in front of the trees overlapping its base.
          float overlook=smoothstep(23.,52.,cameraPosition.y+riverOrigin.y-valleyFloor)*smoothstep(92.,224.,vFogDepth);
          float air=(1.-rainState.x)*(1.-overlook);
          float path=fogDensity*vMarks.y;
          // The distant divide is seen through a second basin of valley air.
          float divide=smoothstep(420.,520.,vFogDepth);
          path*=1.+(.16+.51*air)*divide;
          float sunward=0.;
          #if NUM_DIR_LIGHTS > 0
            sunward=saturate(-dot(geometryViewDir,directionalLights[0].direction));
          #endif
          float spread=air*vMarks.x*(.245+.545*sunward*sunward);
          // Above the hollow, the shorter column still scatters sunlight
          // over the exposed granite. Keep the distant pass cool.
          float faceAir=spread*(1.-.75*divide);
          path*=1.+.39*faceAir;
          float haze=1.-exp(-path*path);
          vec3 tone=mix(vec3(.89,.97,1.04),vec3(1.),overlook)+spread*vec3(.22,.135,.052)
            +faceAir*altitude*vec3(.76,.6,.42);
          gl_FragColor.rgb = mix(gl_FragColor.rgb, fogColor*tone,haze);
        #endif`);
    }
  };
  return mat;
}

function geometry(vertices, indices, data,base) {
  if(base)for(let i=0;i<vertices.length;i+=3){
    vertices[i+1]-=base.y;
    vertices[i+2]-=base.z;
  }
  const geo = new THREE.BufferGeometry();
  geo.setAttribute('position',new THREE.Float32BufferAttribute(vertices,3));
  geo.setAttribute('site',new THREE.Float32BufferAttribute(data,4));
  geo.setIndex(indices);
  geo.computeVertexNormals();
  geo.computeBoundingSphere();
  return geo;
}

// Each tile stores just its index buffer. Sharing the vertex attributes keeps
// a single upload for the whole mobile bed and continuous normals on seams.
function drawTiles(group, source, tiles, material, name, shadow=false, caster=null, layout=null) {
  const p=source.attributes.position;
  const point=new THREE.Vector3();
  for(const indices of tiles) {
    const geom=new THREE.BufferGeometry();
    for(const [key,attribute] of Object.entries(source.attributes))geom.setAttribute(key,attribute);
    geom.setIndex(indices);
    const box=new THREE.Box3();
    for(const i of indices) box.expandByPoint(point.fromBufferAttribute(p,i));
    if(layout)prepareBedTile(geom,box,layout.widths.get(indices));
    box.expandByScalar(.01);
    geom.boundingBox=box;
    geom.boundingSphere=box.getBoundingSphere(new THREE.Sphere());
    const mesh=new THREE.Mesh(geom,material);
    mesh.name=name;
    mesh.receiveShadow=shadow;
    mesh.castShadow=indices===caster;
    group.add(mesh);
  }
}

// Beyond the channel the valley rises into terraces under the granite
// walls. Shared with the distant-tree scatter to keep the roots on the
// terrain. Heights are relative to the river, which falls downstream.
export function terrainHeight(x,z,edge=abs(x-center(z))-width(z)) {
  let y=ground(x,z);
  const h=level(z);
  if(edge>23) {
    // Outer cross-sections can span 46 m. Use longer ribs across those
    // strips and cut narrow drainage grooves down their flanks.
    const mass=noise(.017*x+8,.031*z-3);
    const drain=z-.24*x+5.6*noise(.013*x,.041*z);
    const rib=noise(.012*x+.19,.084*drain);
    const riblet=noise(.017*x+.57,.221*drain+.22*rib);
    const slot=1-smooth(.018,.38,abs(rib));
    const mantle=h+edge*(.338+.126*mass)+4.9*rib+2.36*riblet-2.58*slot;
    y+=smooth(32,69,edge)*(.54+.35*smooth(44,92,edge))*(mantle-y);
  }
  // The far benches level out about 21 m above the river.
  y-=smooth(74,205,edge)*max(0,y-h-21);
  return y;
}

// Interpolate on the actual triangular bed. On the far slopes a single
// terrain cell spans several metres, enough to expose a tree's roots.
export function terrainSampler(geo) {
  // The optional root anchor belongs to the triangle sampler alone.
  if(!geo) return (x,z)=>terrainHeight(x,z)
  const p=geo.attributes.position
  const base=geo.userData.base
  let cols=1
  while(cols<p.count && p.getZ(cols)===p.getZ(0))cols++
  const last=p.count/cols-1
  return function surface(x,z,anchor) {
    z-=base.z
    if(z<p.getZ(0) || z>p.getZ(last*cols)) return terrainHeight(x,z+base.z)
    let a=0,b=last
    while(b-a>1) {
      const mid=(a+b)>>1
      if(p.getZ(mid*cols)<z)a=mid
      else b=mid
    }
    const k=a*cols
    const t=(z-p.getZ(k))/(p.getZ(k+cols)-p.getZ(k))
    a=k
    b=k+cols-1
    while(b-a>1) {
      const mid=(a+b)>>1
      if((1-t)*p.getX(mid)+t*p.getX(mid+cols)<x)a=mid
      else b=mid
    }
    // Diagonal runs from upper left to lower right in each cell.
    const sx=t*p.getX(a+cols)+(1-t)*p.getX(b)
    const sy=t*p.getY(a+cols)+(1-t)*p.getY(b)
    const i=x<sx ? a : a+cols
    // For a mobile clast, keep the same triangle and interpolation
    // weights. Only the vertical displacement changes on a bed refresh.
    if(anchor){
      anchor.left=a+cols
      anchor.right=b
      anchor.row=i
      anchor.t=t
      anchor.u=(x-sx)/(p.getX(i+1)-p.getX(i))
    }
    return base.y+sy+(x-sx)*(p.getY(i+1)-p.getY(i))/(p.getX(i+1)-p.getX(i))
  }
}

// The same measured cross-sections as the numerical channel. Pack more samples
// into the shallows and the banks than the outer forest.
// Keep extra resolution at the banks where water depth falls rapidly.
function bedFraction(v,bias){
  return v+bias*v*(1-v);
}
// Rocks in 4 m bins along the river, for local shading queries.
function rockBins(rocks){
  const bins=new Map();
  for(const r of rocks){
    const reach=r.rz*1.85;
    for(let j=Math.floor((r.z-reach)/4);j<=Math.floor((r.z+reach)/4);j++){
      if(!bins.has(j))bins.set(j,[]);
      bins.get(j).push(r);
    }
  }
  return z=>bins.get(Math.floor(z/4))??[];
}
function makeBed(sim,low,base,rocks) {
  const begin=base.z,end=begin+chunk;
  const positions=[], site=[], indices=[], grains=[];
  const tiles=new Map();
  const {nx,nz,row,sand,gravel,silt}=sim.grid;
  const bankOffsets=[.34,.74,1.25,1.9,2.7,3.7,4.9,6.4,8,10,12.5,15.5,19,23,28,34,42,53,65,80,98,124,158,204];
  const half=low?16:22;
  const side=half+bankOffsets.length;
  const cols=side*2+1;
  const near=rockBins(rocks);
  let rows = 0;
  // One halo on either side gives both neighbours the same normals.
  for(let z=begin-.75;z<=end+.75;z+=.75) {
    const x0=center(z), radius=width(z), h=level(z);
    const nearby=near(z).filter(r=>abs(r.z-z)<r.rz*1.85);
    const bias=.59*smooth(14,55,radius);
    for(let i=-side;i<=side;i++) {
      const v=abs(i)/half;
      const u=bedFraction(v,bias);
      const distance=abs(i)<=half ? radius*u : radius+bankOffsets[abs(i)-half-1];
      const x=x0+Math.sign(i)*distance;
      const edge=distance-radius;
      const swash=(1.-smooth(.08,.9,abs(edge)))*(.049*noise(x*2.41,z*1.6)+.029*noise(x*.67,z*.72));
      const y=edgeHeight(terrainHeight(x,z,edge)+swash);
      const k=positions.length/3;
      // The grain mix of the hydraulic cell under the vertex. The bed is
      // fixed, so this is set once.
      if(abs(i)<=half) {
        const a=clamp((.5+.5*Math.sign(i)*u)*nx-.5,0,nx-1.000001);
        const b=row(z);
        const s=a-(a|0), t=b-(b|0), c=(b|0)*nx+(a|0);
        const w=[(1-s)*(1-t),s*(1-t),(1-s)*t,s*t];
        const next=(c+nx)%(nz*nx);
        const mix=f=>f[c]*w[0]+f[c+1]*w[1]+f[next]*w[2]+f[next+1]*w[3];
        grains.push(mix(sand),mix(gravel),mix(silt),0);
      }else grains.push(.37,.56,.07,0);
      positions.push(x,y,z);
      let ao=1;
      for(const r of nearby) {
        if(abs(x-r.x)>r.rx*1.85 || r.y+r.ry<y) continue;
        const d=((x-r.x)/r.rx)**2+((z-r.z)/r.rz)**2;
        ao = min(ao,.093+.907*smooth(.36,2.25,d));
      }
      site.push(y-h,edge,ao,noise(x*.11,z*.11)+noise(x*.47,z*.47)*.26);
      if(i>-side && rows>0) {
        const zone=i<=-half-10?-1:i>half+10?1:0;
        if(z>begin&&z<=end){
          if(!tiles.has(zone))tiles.set(zone,[]);
          tiles.get(zone).push(k-cols-1,k-1,k-cols,k-cols,k-1,k);
        }
        indices.push(k-cols-1,k-1,k-cols,k-cols,k-1,k);
      }
    }
    rows++;
  }
  const geo=geometry(positions,indices,site,base);
  geo.userData.base=base;
  geo.setAttribute('grain',new THREE.Float32BufferAttribute(grains,4));
  // Retain the source index order for terrain queries and normals.
  const layout={widths:new Map()};
  for(const [key,indices] of tiles)layout.widths.set(indices,key%3===0?2*(half+10):bankOffsets.length-10);
  return {geo,tiles,layout};
}

// Reuse the welded topology. Each boulder gets its own fracture planes,
// roundness, and surface displacement. No per-stone transform or draw call.
function ico(detail) {
  const base = new THREE.IcosahedronGeometry(1,detail);
  const pos = base.getAttribute('position').array;
  const points=[],indices=[],ids=new Map();
  for(let i=0; i<pos.length; i+=3){
    const key = [0,1,2].map(d=>Math.round(pos[i+d]*1e5)).join(',');
    if(!ids.has(key)){
      ids.set(key,points.length);
      points.push([pos[i],pos[i+1],pos[i+2]]);
    }
    indices.push(ids.get(key));
  }
  base.dispose();
  return {points, indices};
}

// Bake neighbouring boulder contacts once, using oriented ellipsoids for
// the projected volume of each obstruction. The same occlusion darkens wet
// reflections and diffuse light in seams between the rocks.
function contactShading(batches, obstacles) {
  const bins=new Map();
  for(const o of obstacles) {
    const r=max(o.rx,o.rz)*1.25+.5;
    const a=1/(o.rx*o.rx), b=1/(o.rz*o.rz);
    const obstacle={
      ...o, xx:a*o.ca*o.ca+b*o.sa*o.sa, zz:b*o.ca*o.ca+a*o.sa*o.sa,
      xz:2*(b-a)*o.sa*o.ca, yy:1/(o.ry*o.ry)
    };
    for(let j=Math.floor((o.z-r)/6); j<=Math.floor((o.z+r)/6);j++) {
      for(let i=Math.floor((o.x-r)/6); i<=Math.floor((o.x+r)/6);i++) {
        const key=256*j+i;
        if(!bins.has(key))bins.set(key,[]);
        bins.get(key).push(obstacle);
      }
    }
  }
  for(const {vertices,data} of batches.values()) {
    for(let k=0;k<vertices.length;k+=3) {
      const x=vertices[k], y=vertices[k+1], z=vertices[k+2];
      const nearby=bins.get(256*Math.floor(z/6)+Math.floor(x/6));
      if(!nearby) continue;
      let ao=1;
      for(const o of nearby) {
        if(o.vertices===vertices && k>=o.start && k<o.end)continue;
        const dx=x-o.x, dy=y-o.y, dz=z-o.z;
        const d=dx*dx*o.xx+dz*dz*o.zz+dy*dy*o.yy+dx*dz*o.xz;
        if(d<1.77)ao=min(ao,.34+.66*smooth(.77,1.77,d));
      }
      data[4*(k/3)+2]*=ao;
    }
  }
}

function bevel(a,b,r) {
  const overlap=max(0,r-abs(a-b));
  return min(a,b)-overlap*overlap/(4*r);
}

let shapes;
function makeBoulders(group,material,low,surfaceAt,base,rocks) {
  const begin=base.z,end=begin+chunk;
  const random=rand(hash(3381,begin,river.seed));
  shapes??=[0,1,2,3,4,5].map(ico);
  const obstacles=[];
  const batches=new Map();
  function add({x,y,z,rx,ry,rz,rot,shelf=0,scree=false,chip=false,loose=false}, embankment=false) {
    // Talus batches stay short along the valley so culling keeps working.
    const key=scree?'talus':0;
    if(!batches.has(key))batches.set(key,{vertices:[],indices:[],data:[]});
    const {vertices,indices,data}=batches.get(key);
    const start=vertices.length/3;
    const detail=scree ? Number(rx>1.71) :
      shelf?2:rx<.35?0:embankment||rx<.96?1:rx<2.2?2:rx<3.4?3:4;
    // The start pool fills the first view. Give its stones more facets.
    const close = !embankment && z>-6 && z<25 && rx>.35 &&
      abs(x-center(z))<width(z)+2;
    const simplify = low && (!embankment || rx<.62);
    let resolution=close ? (rx>1 ? low?4:5 : low?2:3) : simplify ? max(0,detail-1):detail;
    // At eye height even a metre-wide rock fills much of the image.
    // Retain the fractures along the exposed rim of mid-channel boulders.
    if(!low&&!embankment&&rx>.42&&y+ry>level(z)+.12&&abs(x-center(z))<width(z)*.93)
      resolution=max(resolution,rx>.69?3:2);
    // An exposed, small cap can sit well above the gravel in a scour
    // hole. A single vertical extrusion makes an artificial post here.
    // Resolve the joint below the cap separately on these outcrops.
    const flute=!embankment&&!chip&&!loose&&!scree&&rapids(z)>.5&&
        abs(x-center(z))<width(z)-1.2&&y-ry-ground(x,z)>.16;
    if(flute)resolution=max(resolution,low?2:3);
    const form=shapes[resolution];
    let rounded=shelf ? (scree?3.04:3.79) : embankment ? 2.34 : 2.24+random()*1.45;
    const tiltX=.82*(random()-.5), tiltZ=.76*(random()-.5);
    const sa=sin(rot),ca=cos(rot);
    const phase=random()*TAU;
    const fragment=.53+.45*random();
    const value=(.55+.62*random())*(shelf?1.33:1.);
    const tint=random(),moss=random();
    // Use a worn profile on the exposed caps in white water. A sharp
    // joint otherwise makes a diamond at eye level beside the paddler.
    const worn=flute&&y+ry>level(z)+.12;
    if(worn)rounded=1.97+.29*tint;
    for(const [a,b,c] of form.points) {
      let d=1/pow(pow(abs(a),rounded)+pow(abs(b),rounded)+pow(abs(c),rounded),1/rounded);
      const block=noise(3.7*(a+b)+phase,5.4*c);
      const weathering=.086*sin(4.1*a-2.3*b+phase)*cos(5.8*c-phase)+.087*block;
      d*=1+(worn?.47:1)*weathering;
      // Joint planes and exfoliation: split the tops in two directions.
      // Keeping the cuts in object space gives each erratic a different rake.
      const cut=a*.72+b*.58+c*.39;
      d=worn?bevel(d,(.89+.14*tint)/max(.1,cut),.12):min(d,(.78+.19*tint)/max(.1,cut));
      const sx=(a+.68*b*tiltX)*d;
      const sz=(c+.66*b*tiltZ)*d;
      const lateral=sx*ca+sz*sa;
      const sy=shelf ? bevel(bevel(b*d,.76+shelf*lateral+.17*sz,.076),.96+.62*sz-.11*sx,.052) :
        worn ? bevel(b*d,.79+.14*tint+.37*tiltX*sx+.45*tiltZ*sz,.23) :
          bevel(bevel(b*d,fragment+tiltX*sx+tiltZ*c+.076*block,.137),1.09+.67*sz-.31*sx,.11);
      let wx=x+sx*rx*ca+sz*rz*sa;
      let wz=z+sz*rz*ca-sx*rx*sa;
      // Seat any detached erratic in the bed. Preserve its waterline footprint.
      const base=scree?surfaceAt(wx,wz):ground(wx,wz);
      const foundation=sy<0 && !chip ? max(0,y-ry-base+.43) : 0;
      // Rockfall partly embeds in the slope. Keep a fractured upper edge
      // but let the downhill face follow the actual inclination of the bed.
      let wy=scree ? bevel(y,base+.13*ry,.24*ry)+sy*ry :
        y+sy*ry-foundation*smooth(0,.72,-sy);
      let shade=1;
      if(flute){
        // Open the foot of a block towards the bed. Fracture the
        // downstream shoulder, leaving the hydraulic throat at the top.
        const dip=level(wz)-wy;
        const foot=smooth(.11,.69,dip)*smooth(.01,.37,-sy);
        const facet=cos(4.7*sx+1.5*sz+phase)*sin(3.13*sy+2.61*sz+phase);
        const spread=foot*clamp(.56+.24*facet+.17*block,.19,.81);
        const ax=(wx-x)*ca-(wz-z)*sa, az=(wz-z)*ca+(wx-x)*sa;
        const along=ax*(1+spread)+.064*foot*(.78*facet+.37*tint);
        const cross=az*(1+.79*spread)-.038*foot*(.61*facet+.6*block);
        // Stay inside the hull's collision ellipse, including the room
        // around its lens. No camera or boat collision geometry changes.
        const scale=1/max(1,Math.hypot(along/(1.2*rx+.137),cross/(1.2*rz+.137)));
        wx=x+scale*(along*ca+cross*sa);
        wz=z+scale*(cross*ca-along*sa);
        wy+=foot*(.051*facet+.042*block);
        // Carry the lighter granite of the joint up to a worn crown.
        shade=1+(worn?1:smooth(.07,.4,dip))*(.76+.31*facet);
      }
      vertices.push(wx,wy,wz);
      const occlusion=(.51+.49*smooth(-.59,.29,sy))*(.49+.51*smooth(-.02,.38,wy-base));
      data.push(wy-level(wz),tint,value*occlusion*shade,moss);
    }
    for(const i of form.indices)indices.push(start+i);
    if(rx>.33)obstacles.push({vertices,start:start*3,end:vertices.length,x,y,z,rx,ry,rz,ca,sa});
  }
  for(const r of rocks)if(r.z>=begin&&r.z<end)add(r);

  // Gravel lenses, cobbles and rubble at the feet of larger erratics,
  // about one cluster per 1.8 m of river.
  const lenses=Math.round((low?.31:.55)*(end-begin));
  for(let i=0;i<lenses;i++) {
    const z0=begin+random()*(end-begin);
    const side=random()<.5?-1:1;
    const shore=random()<.54;
    const edge0=shore?random()*random()*5.6-.2 : -.71-random()*2.6;
    for(let j=0;j<6;j++) {
      const z=z0+(random()-.5)*4;
      const x=center(z)+side*(width(z)+edge0+(random()-.5)*2);
      const r=.062+(shore?.22:.31)*random()**2;
      const y=min(ground(x,z)-.024,shore?Infinity:level(z)-r*1.17);
      add({x,y,z,rx:1.11*r,ry:(.55+.48*random())*r,rz:r,rot:random()*PI,loose:true},true);
    }
  }
  // Small gravel lobes interrupt the straight wet/dry boundary of the bars.
  for(let z0=begin+random()*40;z0<end;z0+=25+40*random()) {
    const side=random()<.5?-1:1;
    for(let i=0;i<12;i++) {
      const z1=z0+random()*12;
      const margin=(random()-.48)*.84;
      for(let j=0;j<4;j++) {
        const z=z1+(random()-.5)*1.45;
        const x=center(z)+side*(width(z)+margin+(random()-.5)*.6);
        const r=.059+.176*random()**2;
        add({x,y:ground(x,z)-.018,z,rx:r,ry:.67*r,rz:1.28*r,rot:random()*PI,loose:true},true);
      }
    }
  }
  // Exfoliated slabs lie across the grade, with a fan of smaller fragments
  // below them. Place them on the actual coarse terrain triangles, on the
  // valley sides 40-80 m from the river, one every 45-90 m.
  const scatter=rand(hash(74812,begin));
  for(let cz=begin+scatter()*65;cz<end;cz+=45+45*scatter()) {
    const side=scatter()<.5?-1:1, size=2.5+2.3*scatter(), drift=(scatter()-.5)*1.7;
    const cx=center(cz)+side*(width(cz)+40+40*scatter());
    for(let i=0;i<(low?11:17);i++){
      const distance=i<2?i*.32:scatter()**.65*3.5;
      const x=cx-side*distance*size;
      const z=cz+size*((scatter()-.5)*(1.12+distance)+distance*drift);
      if(abs(x-center(z))-width(z)<19)continue;
      const r=size*(i<2 ? 1-.36*i : (.057+.31*scatter()**2)*(1-.11*distance));
      const y=surfaceAt(x,z)-.19*r;
      if(y<level(z)+4)continue;
      add({x,y,z,rx:r,ry:r*(.57+.52*scatter()),rz:r*(.81+.84*scatter()),
        rot:drift+.73*(scatter()-.5),shelf:i<3?side*.32:0,scree:true},true);
    }
  }
  contactShading(batches,obstacles);
  for(const [key,{vertices,indices,data}] of batches){
    const upland=typeof key==='string';
    const rocksMesh=new THREE.Mesh(geometry(vertices,indices,data,base),material);
    if(!upland)rocksMesh.geometry.userData.rockBar=true;
    rocksMesh.name=upland?'Granite talus':'Granite erratics and cobble bars';
    rocksMesh.castShadow=!upland;
    rocksMesh.receiveShadow=true;
    group.add(rocksMesh);
  }
}

// Stranded pine trunks have a root fan upstream, snapped branch stubs and a
// wet tip in the shallows. Sweep tapered rings through the centreline; store
// distance and azimuth for the bark texture so the fibres follow each branch.
function makeDriftwood(group,material,bed,low,base) {
  const begin=base.z,end=begin+chunk;
  const vertices=[],indices=[],data=[];
  const point=(x,y,z)=>new THREE.Vector3(x,y,z);
  const random=rand(hash(54331,begin));

  // Parallel transport keeps the lobed cross section stable around bends.
  // Grain coordinates follow arc length and the local radius at the base.
  function timber(path,r0,r1,sides=5,trunk=false) {
    const start=vertices.length/3, phase=random()*TAU;
    const axis=path[1].clone().sub(path[0]).normalize();
    const side=point(0,1,0).cross(axis).normalize(),up=point(0,0,0);
    const last=path.length-1,scale=.74/(r0+.018);
    const tone=.85+.33*random();
    let distance=0;
    for(let j=0;j<=last;j++) {
      const p=path[j],t=j/last;
      if(j)distance+=p.distanceTo(path[j-1]);
      axis.subVectors(path[j+1]||p,path[j-1]||p).normalize();
      side.addScaledVector(axis,-side.dot(axis)).normalize();
      up.crossVectors(axis,side).normalize();
      // Butt swell, branch sockets and a splintered fracture at the tip.
      const base=r1+(r0-r1)*(1-t)*(1-(trunk ? .33 : .64)*t);
      const neck=trunk ? (j===0 ? 1.19 : j===1 ? .98 : .96+.148*sin(phase+18*t)) :
        j===1 ? 1.29 : j===2 ? 1.08 : 1;
      const twist=.027*sin(phase+5*t)+.016*cos(phase+16*t);
      const collar=trunk ? 1 : j===0 ? .5 : j===1 ? .78 : 1;
      for(let i=0;i<=sides;i++) {
        const f=i/sides,a=TAU*f;
        const grain=3*a+phase+1.27*t;
        const r=base*neck*(1+.17*sin(grain)+.085*cos(5*a+phase-3*t)+.08*sin(23*t-a));
        const q=p.clone().addScaledVector(side,r*sin(a)).addScaledVector(up,-r*.91*cos(a));
        const split=sin(4*a+phase)*.74+cos(a+phase)*.36;
        if(j===0||j===last)q.addScaledVector(axis,r*split*(trunk ? 1.16 : j===0 ? .39 : .85));
        const k=vertices.length/3;
        vertices.push(q.x,q.y,q.z);
        data.push(q.y-level(q.z),phase+distance*scale+.12*sin(grain),
          f+twist+.065*phase,tone*collar*(1-.38*cos(a)+.20*sin(grain)));
        if(i&&j)indices.push(k-sides-2,k-sides-1,k-1,k-1,k-sides-1,k);
      }
    }
    const end=start+last*(sides+1);
    for(let i=1;i<sides-1;i++)indices.push(start,start+i+1,start+i);
    // Let the grain end on a ragged, freshly exposed face. Duplicate
    // only wider tips so the end normal stays separate from the bark.
    let rim=end;
    if(r1>.018&&!low){
      rim=vertices.length/3;
      for(let i=0;i<sides;i++){
        const j=end+i,a=TAU*i/sides;
        vertices.push(vertices[3*j],vertices[3*j+1],vertices[3*j+2]);
        data.push(data[4*j],phase+.64*cos(a),phase*.1+.083*sin(a),
          tone*(1.41+.29*cos(3*a+phase)));
      }
    }
    for(let i=1;i<sides-1;i++)indices.push(rim,rim+i,rim+i+1);
  }

  function seat(z,side,d,r,tip=false) {
    const x=center(z)+side*(width(z)+d);
    // One end wedges in gravel. The broken end continues into the water.
    return point(x,max(level(z)-(tip ? .79 : .27)*r,bed(x,z)+(tip ? .3 : .56)*r),z);
  }

  // Channel side, root station, reach, radius, bank setback and arch.
  // One stranded trunk every 40-110 m of bank: side, root station,
  // reach and radius, m.
  const logs=[];
  for(let z=begin+random()*60;z<end;z+=40+70*random())
    logs.push([random()<.5?-1:1,z,2.4+1.3*random(),.07+.07*random()]);
  for(const [side,z,reach,r] of logs) {
    const root=seat(z,side,.28+.35*random(),r);
    const end=seat(z+reach,side,-.7-.38*random(),r,true);
    const axis=end.clone().sub(root).normalize(),across=point(axis.z,0,-axis.x).normalize();
    const path=[],phase=TAU*random();
    for(let i=0;i<=10;i++) {
      const t=i*.1;
      const bend=sin(t*PI);
      const p=root.clone().lerp(end,t).addScaledVector(across,
        bend*r*(1.5*sin(phase)+.46*sin(9*t+phase))+.16*r*sin(19*t+phase));
      p.y=max(bed(p.x,p.z)+r*(.51-.26*t),
        p.y+r*(.31*bend+.27*sin(8*t+phase)+.09*sin(19*t-phase)));
      path.push(p);
    }
    timber(path,1.27*r,.59*r,low ? 7 : 9,true);

    // Coarse roots leave a wide, broken fan where the trunk is embedded.
    const foot=path[0];
    for(let i=0;i<5;i++){
      const angle=i*2.4+phase;
      const outward=across.clone().multiplyScalar(cos(angle));
      outward.y=.78*sin(angle);
      const a=foot.clone().addScaledVector(axis,-r*.91).addScaledVector(outward,r*1.4);
      const b=a.clone().addScaledVector(axis,-r*(.6+1.9*random())).addScaledVector(outward,r*(.9+2*random()));
      const c=b.clone().addScaledVector(axis,-r*(.8+2.5*random())).addScaledVector(outward,r*(.35+random()));
      c.y-=r*(.57+1.41*random());
      const buried=b.y+.38*r<bed(b.x,b.z);
      timber(buried ? [foot,a,b] : [foot,a,b,c],r*(.38+.33*random()),r*(.065+.11*random()),4);
    }
    // A broken fork and two knots interrupt each of the smaller stems.
    for(let i=0;i<3;i++){
      const j=2+3*i,base=path[j],a=phase+2.41*i;
      const length=r*(i===0 ? 5.2+2.7*random() : 1.65+2.6*random());
      const outward=across.clone().multiplyScalar((i===0 ? -side : 1)*(.54+.44*abs(cos(a))));
      outward.y=i===0 ? .47 : .83*sin(a);
      if(i===2)outward.multiplyScalar(-1);
      const fork=[base];
      const steps=i ? 2 : 5;
      for(let k=1;k<=steps;k++) {
        const u=k/steps;
        const p=base.clone().addScaledVector(axis,length*u*(.29+.51*u+.112*sin(8*u+a)))
          .addScaledVector(outward,length*u*(1-.28*u+.094*cos(9*u+a)));
        p.y+=length*((i ? .075 : .106)*sin(PI*u)-(i ? .065 : .25)*u*u)+r*.23*sin(6*u+a);
        fork.push(p);
      }
      timber(fork,r*(i===0 ? .54 : .4),r*(i===0 ? .09 : .14),low||i ? 4 : 5);
      if(!i){
        const joint=fork[2],twig=joint.clone().addScaledVector(axis,.23*length);
        twig.y+=length*.115;
        const tip=twig.clone().addScaledVector(outward,.14*length).addScaledVector(axis,.24*length);
        timber([joint,twig,tip],r*.22,r*.061,4);
      }
    }
  }
  if(!vertices.length)return;
  const wood=new THREE.Mesh(geometry(vertices,indices,data,base),material);
  wood.castShadow=wood.receiveShadow=true;
  wood.name='Driftwood and broken roots';
  group.add(wood);
}

// A glaciated wall has a broad scree apron and near-vertical upper ribs.
// Sculpt each massif from irregular rings. Warping the radii coherently in
// height preserves long buttresses. Cuts and ledges interrupt the top.
function makeMassifs(group, material, low) {
  const vertices=[],indices=[],data=[],tiles=[];

  // Small wind-pruned pines root on benches of the upper granite.
  // Use the existing mantle and fog, tucked into the same tile indices.
  function ledgePines(first,seed){
    const random=rand(seed);
    const a=new THREE.Vector3(),b=a.clone(),c=a.clone(),normal=a.clone();
    function load(point,i){return point.fromArray(vertices,3*indices[i]);}
    const stop=indices.length;
    for(let i=first;i<stop;i+=3){
      load(a,i);load(b,i+1);load(c,i+2);
      const x=(a.x+b.x+c.x)/3,y=(a.y+b.y+c.y)/3,z=(a.z+b.z+c.z)/3;
      if(y-level(z)<52||noise(x*.053,z*.065)<.19)continue;
      normal.crossVectors(b.sub(a),c.sub(a));
      if(normal.y<.67*normal.length())continue;
      const count=normal.y*(low?.010:.036)-random();
      for(let j=0;j<count;j++){
        const u=random(),v=random();
        const point=a.clone().addScaledVector(b,u+v<1?u:1-u).addScaledVector(c,u+v<1?v:1-v);
        const h=1.4+random()*2.35,r=.17+.19*h;
        const tip=vertices.length/3,rotate=random()*TAU;
        vertices.push(point.x+.12*h,point.y+h,point.z+.13);
        data.push(0,-1.93,.93,0);
        for(let k=0;k<3;k++){
          const angle=rotate+k*TAU/3;
          vertices.push(point.x+r*cos(angle),point.y-.56,point.z+r*sin(angle));
          data.push(0,-1.86,.49,0);
          indices.push(tip,tip+1+(k+1)%3,tip+1+k);
        }
      }
    }
  }

  // A wall centred at x, z with radii rx, rz and height h, m, above a foot
  // 14 m below the river.
  function massif(x,z,rx,rz,h,angle,cap,segments,rows,snow,cut,fin=0) {
    const foot=level(z)-14;
    const start=vertices.length/3;
    const firstIndex=indices.length;
    const sa=sin(angle),ca=cos(angle);
    const n=low?Math.ceil(segments*.75):segments;
    const m=low?Math.ceil(rows*.75):rows;
    for(let j=0;j<=m;j++) {
      const t=1-pow(1-j/m,1.33);
      const shoulder=pow(max(.000001,1-pow(t,cap)),1/cap);
      const crag=1-.31*smooth(0,.45,t)-.11*t;
      const r=shoulder*crag;
      for(let i=0;i<n;i++) {
        const a=i/n*TAU;
        const u=cos(a),v=sin(a);
        const col=.55*noise(u*5.1+x+t*.4,v*5+z+t*.34)+.27*noise(u*13+z+t,v*16+x+t);
        const block=noise(u*8.3+x+2*t,v*8.2+z+6*t);
        const ripple=noise(u*21+x+4*t,v*22+z+17*t);
        const grooves=pow(1.-abs(noise(u*8.35+z+t*.78,v*7.7+x+t*.28)),4);
        const erosion=1-smooth(.56,1,t);
        const finWidth=abs(fin);
        const w=r*(1+(.247*col+.092*block+.035*ripple-.096*grooves)*(.25+.75*erosion+.54*finWidth));
        let dx=rx*(u*w+t*(.15+.26*fin));
        // A joint truncates the sunward spire. Expose one sheer wall and
        // leave an inclined, frost-shattered roof where the slab broke away.
        if(fin>0)dx=bevel(dx,rx*(.90-.43*t+.042*col),.78);
        const face=cut*(1-.44*t)+col*.117+.019*block-.039*grooves+.20*(1.-smooth(0,.37,t));
        const dz=rz*(bevel(v*w,face,.071)-t*.05);
        const rake=u*w*(.16*sa+.11+.31*fin)+(v*w)*.056;
        const flake=finWidth*w*(.09*col-.062*grooves)*t;
        let wy=foot+(h+14)*(t+((block*.025+ripple*.011)*erosion+rake+flake)*smooth(0,.28,t));
        if(fin>0) {
          const cleft=1.-smooth(.3,1.48,abs(dx-rx*.32-.19*dz));
          const crest=foot+14+h-4.8+.21*dx-.28*dz+1.4*noise(dx*.21,dz*.19)-4.2*cleft;
          wy=bevel(wy,crest,.56);
        }
        const wx=x+dx*ca+dz*sa;
        const wz=z-dx*sa+dz*ca;
        // Partial detachments open fissures below the hanging shoulders.
        const strike=wx*.045+wz*.012-wy*.005;
        const shelf=noise(strike,wz*.051+wy*.013);
        const split=1-smooth(.014,.22,abs(shelf));
        const relief=smooth(.19,.58,t)*(1-smooth(.84,1,t));
        const band=1-smooth(.03,.22,abs(noise(wx*.024+wy*.003,wy*.053+wz*.021)));
        const gorge=split*(.28+.72*relief);
        wy+=relief*(1.86*shelf-1.07*band)+smooth(.74,.985,t)*(.63*noise(wx*.61,wz*.61)-1.24*split);
        const step=relief*(1.37*band+1.35*shelf-3.43*gorge);
        vertices.push(wx+step*(u*ca+v*sa),wy,wz+step*(v*ca-u*sa));
        const talus=.64+.36*smooth(.08,.77,t);
        data.push(snow,col+block*.47+.17*shelf,
          talus*(1.+.48*col-.54*grooves)*(1.-.61*gorge-.18*band*relief),block);
        if(j>0){
          const k=start+j*n+i, next=start+j*n+(i+1)%n;
          indices.push(k-n,k,next-n,next-n,k,next);
        }
      }
    }
    for(let i=1;i<n-1;i++)indices.push(start+m*n,start+m*n+i+1,start+m*n+i);
    // Only the temporally filtered view resolves these distant tips in a pan.
    if(!low&&h>70)ledgePines(firstIndex,x*7+z*31);
    if(fin) {
      const tile=tiles.at(-1);
      for(let i=firstIndex;i<indices.length;i++)tile.push(indices[i]);
    }else{
      const tile=indices.slice(firstIndex);
      orderTerrainGrid(tile,n,n*m);
      tiles.push(tile);
    }
  }

  // Granite walls line both sides of the valley, one every 120-210 m.
  // Each stands clear of the river along its whole length, with an
  // occasional jointed fin stepping down from a taller wall.
  const pick=rand(9127);
  for(const side of [-1,1]) {
    for(let z=-360+120*pick();z<560;z+=120+90*pick()) {
      const rx=55+65*pick(), rz=70+60*pick(), reach=max(rx,rz);
      // The river may swing toward the wall within its footprint.
      let swing=0;
      for(let q=-reach;q<=reach;q+=10)swing=max(swing,side*(center(z+q)-center(z)));
      const x=center(z)+side*(reach+45+50*pick()+swing);
      const h=45+55*pick(), angle=(pick()-.5)*1.2-side*.6;
      massif(x,z,rx,rz,h,angle,1.8+2.8*pick(),48+(30*pick()|0),16+(12*pick()|0),
        pick()<.3?.04+.1*pick():0,.2+.4*pick());
      if(h>80&&pick()<.5)massif(x-side*.55*rx,z+(pick()-.5)*rz,.4*rx,.6*rz,.8*h,angle+.2,
        2.5+1.5*pick(),40,15,.06,.3,side*.85);
    }
  }
  drawTiles(group,geometry(vertices,indices,data),tiles,material,'Glacial trough and granite walls');
}

// The far crest rings the eye. It moves with the camera across the valley
// and keeps its height above the river, so it stays on the horizon.
function makeSkyline(group,material,low) {
  const vertices=[],indices=[],data=[];
  // More samples along the exposed ridgeline, fewer on the hidden talus.
  const cols=low?444:684, rows=low?12:15;
  const sectors=Array.from({length:12},()=>[]);
  for(let j=0;j<=rows;j++) {
    const t=j/rows;
    for(let i=0;i<cols;i++) {
      const a=TAU*i/cols;
      const u=sin(a),v=-cos(a);
      // Two ridgelines. Sharp ridges inherit a common drainage direction
      // through the upper slopes. Shorter wavelengths break up the snowline.
      const x=u*8+.25*t,z=v*8+t*.38;
      const ridge=.67*noise(x*.55,z*.55)+.28*noise(x*1.38,z*1.38)+.12*noise(x*3.23,z*3.23);
      const buttress=noise(x*1.83+t,z*1.83-t*1.12);
      const valley=noise(x*5+2*t,z*5-2*t);
      const scale=.86+.27*v*v;
      const slope=1-smooth(.49,1,t);
      // A low pass opens behind the nearer granite fins. Keep the higher
      // shoulder offset from their crowns so they read as separate ridges.
      const basin=smooth(.52,.95,v);
      const moraine=basin*(12*noise(x*2.8,z*1.83)+3.35*noise(x*6.8,z*3.5)
        -11-27*Math.exp(-((u+.115)**2)*49)-7*Math.exp(-((u+.25)**2)*55)
        +32*Math.exp(-((u+.452)**2)*68));
      // Let the same fissures cut the crest and darken the recessed faces below.
      const slot=1-smooth(.03,.31,abs(noise(x*2.44-t*.31,z*2.66-t*.61)));
      const eroded=smooth(.24,.89,t);
      const spur=eroded*(4.26*noise(x*4.7,z*4.3)-7.92*slot+3.7*buttress);
      const crest=2.47*noise(x*11.7,z*13.2)*smooth(.78,.98,t);
      const h=83+45*ridge+(14*buttress+7*valley)*slope+2.21*noise(x*7,z*7)+moraine+spur+crest;
      const y=-18+scale*t*(62+h)*(.79+.21*v*v)*(1.-.28*smooth(.54,1.,v));
      // Spread the talus over the lower slope and steepen the upper
      // wall. The extra run vanishes at both the foot and the crest.
      const radius=1.+t*(.88+ridge*.068+.58*(1.-t))
        +(.085*buttress+.043*valley)*slope;
      vertices.push(251*radius*u,y,291*radius*v);
      data.push(1,ridge+valley*.32,(.8+.18*ridge)*(1.-.39*eroded*slot),buttress+valley*.67);
      if(j>0) {
        const p=j*cols+i,q=j*cols+(i+1)%cols;
        indices.push(p-cols,q-cols,p,q-cols,q,p);
        sectors[Math.floor(12*i/cols)].push(p-cols,q-cols,p,q-cols,q,p);
      }
    }
  }
  for(const sector of sectors)orderTerrainGrid(sector,cols/sectors.length);
  const ring=new THREE.Group();
  ring.name='Sierra crest';
  drawTiles(ring,geometry(vertices,indices,data),sectors,material,'Sierra crest and snowfields');
  installSpanCulling(ring);
  group.add(ring);
  return ring;
}

export function makeLandscapeChunk(group,sim,low,base,rocks) {
  const bed=makeBed(sim,low,base,rocks);
  drawTiles(group,bed.geo,bed.tiles.values(),'bed','Channel bed and riparian terraces',true,null,bed.layout);
  const sample=terrainSampler(bed.geo);
  makeBoulders(group,'boulder',low,sample,base,rocks);
  makeDriftwood(group,'wood',sample,low,base);
  return sample;
}

export function createLandscape(ctx) {
  const {scene,sim,params,low,sunDepth,camera}=ctx;
  const group=new THREE.Group();
  group.name='Sierra bathymetry and geology';
  const maps=loadMaps(low,ctx.assets);
  if(sunDepth)maps.sunlightDepth=sunDepth;
  maps.valleyFloor=valleyFloor;
  maps.riverOrigin=ctx.origin;
  maps.rainState={value:new THREE.Vector4(0,0,0,0)};
  const shower=rainWetness(maps.rainState.value);
  const coating=low?null:rockFilm(sim,maps);
  const materials={};
  for(const kind of ['bed','boulder','wood'])materials[kind]=stratifiedMaterial(maps,kind,low);
  const alpine=stratifiedMaterial(maps,'peak',low);
  const walls=new THREE.Group();
  makeMassifs(walls,alpine,low);
  installSpanCulling(walls);
  group.add(walls);
  const crest=makeSkyline(group,alpine,low);
  installSpanCulling(group);
  scene.add(group);
  function follow(){
    if(!camera)return;
    const {x,z}=camera.position;
    valleyFloor.value=level(z);
    walls.position.set(x,valleyFloor.value,z);
    crest.position.set(x,valleyFloor.value,z+30);
  }
  follow();
  return {group,maps,materials,
    resetSurge(){coating?.reset();shower.reset();},
    update(dt,time=maps.rainState.value.y+dt) {
      shower.update(dt,time,params.storm,ctx.study?.active||ctx.tour?.active);
      coating?.update(time);
      follow();
    }
  };
}
