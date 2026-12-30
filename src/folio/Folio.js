import {extractBookCover,isBookFile} from './BookCover.js';
import {bindingMaterials,prepareBinding} from './Binding.js';
export {extractBookCover,isBookFile,prepareBinding};
import {makeLeaf,makeCanvasLeaf} from './PageCurl.js';
import {createFoley} from './Foley.js';
import * as T from './vendor/three.module.min.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';

const DEFAULT_MODEL_URL=new URL('./Folio.glb',import.meta.url).href;
const modelBuffers=new Map();
function loadModelBuffer(url){
  let p=modelBuffers.get(url);
  if(!p){
    p=fetch(url).then(res=>{
      if(!res.ok)throw Error('Failed to load model: '+res.status);
      return res.arrayBuffer();
    }).catch(err=>{
      if(modelBuffers.get(url)===p)modelBuffers.delete(url);
      throw err;
    });
    modelBuffers.set(url,p);
  }
  return p;
}
export function preloadModel(modelURL=DEFAULT_MODEL_URL){
  return loadModelBuffer(modelURL).then(()=>undefined,()=>undefined);
}
function yieldToPaint(){
  if(typeof requestAnimationFrame==='function'&&(typeof document==='undefined'||document.visibilityState!=='hidden')){
    return new Promise(resolve=>{
      let done=false,rafId=0;
      const timerId=setTimeout(()=>{if(done)return;done=true;if(rafId)cancelAnimationFrame(rafId);resolve();},34);
      rafId=requestAnimationFrame(()=>{if(done)return;done=true;clearTimeout(timerId);resolve();});
    });
  }
  return new Promise(resolve=>setTimeout(resolve,0));
}

// renderPage(index) returns a canvas, an image, or a Promise for either. Indices start at 0.
export async function mountBook(host, {count, renderPage, initial=0, single=false, pageAspect=null, onCenterTap,
  flat=false, onChange=()=>{}, onError=console.error, modelURL, bookFile=null, pdfBack=true, pdfPassword, cover=null, coverFit='contain', motion=null,duration=720,startClosed=false,bookmarks=[],volume=.72,muted=false}={}) {
  if (!Number.isInteger(count) || count<1 || typeof renderPage!=='function')
    throw Error('A positive page count and a renderPage callback are required');
  const foley=createFoley({volume,muted});
  let leaf,flatLeaf,renderer,scene,camera,left,right,front,back,view;
  let key,sky,applyBinding,artwork=null,coverVersion=0,side='front';
  let rig={},closed=!!startClosed,closure=Number(closed),coverFrame=0,coverAngle=0,spinFrame=0,tagFrame=0,tagMotion=null,lastPair,flatCover;
  const marks=new Set(bookmarks.filter(n=>Number.isInteger(n)&&n>=0&&n<count));
  const clip=(n,a,b)=>Math.max(a,Math.min(b,n));
  const smoothstep=v=>{const x=clip(v,0,1);return x*x*(3-2*x);};
  function bezier(x1,y1,x2,y2){
    const cx=3*x1,bx=3*(x2-x1)-cx,ax=1-cx-bx;
    const cy=3*y1,by=3*(y2-y1)-cy,ay=1-cy-by;
    const sx=t=>((ax*t+bx)*t+cx)*t;
    const dx=t=>(3*ax*t+2*bx)*t+cx;
    const sy=t=>((ay*t+by)*t+cy)*t;
    return x=>{
      if(x<=0)return 0;if(x>=1)return 1;
      let t=x;
      for(let i=0;i<4;i++){
        const d=dx(t);if(Math.abs(d)<1e-5)break;
        t=clip(t-(sx(t)-x)/d,0,1);
      }
      return sy(t);
    };
  }
  const paperEase=bezier(.26,.04,.18,1);
  const coverOpenEase=bezier(.16,.14,.16,1);
  const coverCloseEase=bezier(.42,0,.24,1);
  const orbitEase=bezier(.22,1,.36,1);
  const angleForSide=s=>s==='back'?Math.PI:s==='spine'?Math.PI*.5:0;
  const cache=new Map(), baseMaps=new Set();
  const canvas=document.createElement('canvas');
  const signal=new AbortController();
  let current=clip(Math.trunc(initial),0,count-1), size=0, force=single, dead=false;
  let drag=null, turn=null, frame=0, epoch=0, pending=false, mounted=false, queuedDir=0, settleAccel=null, prefetchTimer=0, resizeRaf=0;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const moving=()=>motion ?? !reduced.matches;
  let displayDpr=1,slowFrames=0,measuredFrames=0;
  // Use a lighter drawing buffer during the turn only if frame delivery is slow.
  function turnResolution(active){
    if(!renderer)return;
    const slow=measuredFrames>=4&&slowFrames/measuredFrames>.4;
    const dpr=active&&slow?Math.min(displayDpr,Math.max(.78,880/Math.max(view.clientWidth,view.clientHeight))):displayDpr;
    if(Math.abs(renderer.getPixelRatio()-dpr)>.01)renderer.setPixelRatio(dpr);
  }
  // Limit frame jumps on a slow GPU or while a shader is compiling.
  function clock(ms){
    let prev=performance.now(),elapsed=0;
    return now=>{
      const delta=now-prev;
      if(renderer&&delta>=6&&delta<750){
        measuredFrames=measuredFrames*.94+1;slowFrames=slowFrames*.94+Number(delta>38);
      }
      elapsed+=Math.min(56,Math.max(0,delta));prev=now;
      return ms?Math.min(1,elapsed/ms):1;
    };
  }
  const listen=(o,n,f)=>o.addEventListener(n,f,{signal:signal.signal});
  try {
    if (flat || !canvas.getContext('webgl2',{alpha:true,antialias:true})) throw Error('2D');
    renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true});
    const buffer=await loadModelBuffer(modelURL||DEFAULT_MODEL_URL);
    const file=await new Promise((resolve,reject)=>new GLTFLoader().parse(buffer,'',resolve,reject));
    scene=file.scene;
    applyBinding=bindingMaterials(scene,renderer);
    [left,right,front,back]=['PageLeft','PageRight','LeafFront','LeafBack'].map(n=>scene.getObjectByName(n));
    for(const m of [left,right,front,back]){
      baseMaps.add(m.material.map);
      m.material.roughness=1;
      m.material.side=T.FrontSide;
      m.frustumCulled=false;
    }
    const part=name=>scene.getObjectByName(name.replace('.',''))||scene.getObjectByProperty('name',name);
    rig={pivot:part('CoverPivot'),spine:part('Spine'),l:part('Deckle.L'),r:part('Deckle.R'),tagL:part('Ribbon.L'),tagR:part('Ribbon.R')};
    if(Object.values(rig).some(m=>!m))throw Error('Missing Folio binding');
    camera=new T.OrthographicCamera(-1,1,1,-1,.01,3);
    sky=new T.HemisphereLight(0xfffefb,0xd4b994,1.87);scene.add(sky);
    key=new T.DirectionalLight(0xfffcf6,1.57);
    key.position.set(-.32,1,.28);scene.add(key);
    // A single small shadow map for the board moving over the right leaf.
    // Freeze it at rest so a regular page turn does not need a shadow pass.
    if(pageAspect){
      renderer.shadowMap.enabled=true;
      renderer.shadowMap.type=T.PCFShadowMap;
      key.castShadow=true;
      key.shadow.autoUpdate=false;
      key.shadow.needsUpdate=true;
      key.shadow.radius=5;
      key.shadow.bias=-.0004;
      key.shadow.mapSize.set(512,512);
      Object.assign(key.shadow.camera,{left:-.21,right:.21,bottom:-.18,top:.18,near:.6,far:1.5});
      key.shadow.camera.updateProjectionMatrix();
      rig.pivot.traverse(m=>{if(m.isMesh)m.castShadow=true;});
      right.receiveShadow=true;
    }
    leaf=makeLeaf(front,back);
    for(const tag of [rig.tagL,rig.tagR]){
      const shadow=new T.Mesh(tag.geometry,new T.MeshBasicMaterial({transparent:true,color:0x361602,opacity:.27,depthWrite:false,side:T.DoubleSide}));
      shadow.position.set(.0007,-.00084,.0008);shadow.scale.set(1.09,1,1.011);tag.add(shadow);
    }
    view=canvas;
  }catch(err){
    renderer?.dispose();renderer=null;
    if(err.message!=='2D')onError(err);
    flatLeaf=makeCanvasLeaf();view=document.createElement('canvas');
    flatCover=new Image();flatCover.src=new URL('./cover.jpg',import.meta.url).href;
    try{await flatCover.decode();}catch(e){closed=false;closure=0;onError(e);}
  }
  const originalCover=flatCover;
  async function updateCover(source,fit,extract){
    if(dead)return false;
    const version=++coverVersion;
    let art=null;
    if(source!=null){
      try{
        if(source?._prepared){
          art=source;
        }else{
          const input=extract?await extractBookCover(source,{pdfBack,password:pdfPassword}):source;
          if(dead||version!==coverVersion)return false;
          art=await prepareBinding(input,fit);
        }
      }catch(error){
        if(dead||version!==coverVersion)return false;
        throw error;
      }
    }
    if(dead||version!==coverVersion)return false;
    if(renderer)applyBinding(art);
    else flatCover=art?.front||originalCover;
    artwork=art;
    side='front';coverAngle=0;
    if(mounted){draw();onChange(state());}
    return true;
  }
  const setCover=(image,fit=coverFit)=>updateCover(image,fit,isBookFile(image));
  const setBookCover=(file,fit=coverFit)=>updateCover(file,fit,true);
  function spinCoverTo(targetAngle,onDone){
    cancelAnimationFrame(spinFrame);spinFrame=0;
    const from=coverAngle,diff=Math.abs(targetAngle-from);
    if(!moving()||diff<.002){coverAngle=targetAngle;draw();onDone?.();return;}
    const ms=Math.max(260,Math.round(480*diff/Math.PI));
    const advance=clock(ms);
    foley.cover(false,true);
    const tick=now=>{
      if(dead)return;
      const t=advance(now);
      coverAngle=from+(targetAngle-from)*orbitEase(t);
      draw();
      if(t<1)spinFrame=requestAnimationFrame(tick);
      else{spinFrame=0;coverAngle=targetAngle;onDone?.();}
    };
    tick(performance.now());
  }
  function showCover(value='front'){
    if(dead||!closed||!['front','back','spine'].includes(value))return;
    side=value;onChange(state());
    spinCoverTo(angleForSide(value));
  }
  view.className='folio-view';
  Object.assign(view.style,{display:'block',touchAction:'pinch-zoom',maxWidth:'100%',maxHeight:'100%'});
  host.append(view);
  const blank=document.createElement('canvas');blank.width=32;blank.height=45;
  const bg=blank.getContext('2d');const parchment=bg.createRadialGradient(16,23,1,16,23,26);
  parchment.addColorStop(0,'#f7ebd1');parchment.addColorStop(.72,'#f5e6c5');parchment.addColorStop(1,'#dec69c');
  bg.fillStyle=parchment;bg.fillRect(0,0,32,45);
  const valid=i=>i>=0&&i<count?i:-1;
  const prune=keep=>{
    for(const [i,p] of cache)if(!keep.has(i)){cache.delete(i);p.then(v=>v.tex?.dispose(),()=>{});}
  };
  function page(i){
    i=valid(i);
    if(!cache.has(i)){
      const p=Promise.resolve().then(()=>i<0?blank:renderPage(i)).then(img=>{
        if(!img?.width||!img?.height)throw Error('Invalid page '+i);
        const v={img};
        if(renderer){
          v.tex=new T.Texture(img);
          v.tex.flipY=false;v.tex.colorSpace=T.SRGBColorSpace;v.tex.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());
          v.tex.needsUpdate=true;
        }
        return v;
      }).catch(err=>{if(cache.get(i)===p)cache.delete(i);throw err;});
      cache.set(i,p);
    }
    return cache.get(i);
  }
  // Progress is the normalized position of the visible spread, including both endpoints.
  const fraction=i=>count<=size?.5:clip(i/(Math.floor((count-1)/size)*size),0,1);
  const state=()=>({index:current,count,size,closed,coverSide:side,motion:moving(),bookmarks:[...marks].sort((a,b)=>a-b),
    progress:fraction(current),canPrev:!closed&&current>0,canNext:!closed&&current+size<count,mode:renderer?'3d':'2d'});
  function cameraFit(){
    const c=closure;
    const span=size===1?.168+.042*c:.337-.16*c*c*c;
    const aspect=view.width/view.height;
    // The page rises towards the viewer. Reserve space above it during the turn.
    const fit=pageAspect ? 1-c : 0;
    const full=Math.max(.268,span/aspect,.268+Math.sin(c*Math.PI)*.015);
    const height=full*(1-fit)+(size===1?.208:.233)*fit;
    const width=full*aspect*(1-fit)+(size===1?.148:.326)*fit;
    // Match the shelf's straight-on board when closed. Let the camera
    // follow the hinge as the left stack comes to rest on the desk.
    const desk=Boolean(pageAspect);
    const openCenter=size===1?.074:0;
    const x=desk?openCenter+(.0785-openCenter)*c*(2-c):size===1?.082-.009*c:.073*c;
    const theta=closure<.99?0:coverAngle;
    const orbitTilt=desk?.042*Math.sin(theta):0;
    // Face the closed board head-on, then settle square to a single page.
    const deskTilt=size===1?.002*fit+.114*Math.sin(Math.PI*c):.114*fit;
    const tilt=desk?deskTilt+orbitTilt:.194-.034*c;
    camera.left=-width/2;camera.right=width/2;camera.top=height/2;camera.bottom=-height/2;
    const co=Math.cos(theta),si=Math.sin(theta),center=theta?.0785:x;
    key.position.set(-.32*co-si,co-.32*si,.28);
    sky.position.set(-si,co,0);
    camera.up.set(0,0,-1);
    const sway=desk||theta>.001?0:.034*c;
    camera.position.set(center-sway*co-.782*si,.018+.782*co-sway*si,tilt);
    camera.lookAt(center,.018,desk?0:-.002-.004*c+.002*fit);
    camera.updateProjectionMatrix();
  }
  function stack(mesh,b,press){
    mesh.morphTargetInfluences[0]=Math.max(0,b);
    mesh.morphTargetInfluences[1]=Math.max(0,-b);
    mesh.morphTargetInfluences[2]=press;
  }
  function draw(){
    if(dead)return;
    if(!renderer){drawFlat();return;}
    const u=turn?turn.t:0, c=closure, angle=Math.PI*c;
    const progress=turn?fraction(current)*(1-u)+fraction(turn.dest)*u:fraction(current);
    const balance=2*progress-1;
    rig.pivot.rotation.z=-angle;
    if(key.castShadow){
      key.shadow.intensity=Math.min(.85, c*4);
      if(c>0)key.shadow.needsUpdate=true;
    }
    rig.spine.rotation.z=-angle/2;rig.spine.scale.x=.01+.99*Math.sin(angle/2);
    for(const mesh of [left,rig.l])stack(mesh,balance,c);
    for(const mesh of [right,rig.r])stack(mesh,-balance,c);
    // Show only the right-hand leaf on narrow screens when the book is fully open.
    rig.pivot.visible=size===2||c>0;
    left.visible=true;
    if(turn)leaf.update(turn,balance,size===1);
    const slots=pair(current);
    for(const [i,r] of [rig.tagL,rig.tagR].entries()){
      const pageIndex=slots[i], side=i===0?-1:1;
      let k=marks.has(pageIndex)?1:0;
      if(tagMotion?.index===pageIndex)k=tagMotion.k;
      if(turn)k*=smoothstep(1-u*5.5);
      k*=smoothstep(1-c*4.5);
      r.visible=k>.003;
      if(!r.visible)continue;
      if(r.userData.baseX===undefined)r.userData.baseX=r.position.x;
      r.position.x=r.userData.baseX+side*.0065;
      r.position.y=.0197-side*.01155*balance-(i===0?.01745:0);
      r.scale.set(.68,1,k*.76);r.rotation.y=side*.08*Math.sin(Math.PI*k);
      r.rotation.x=.028*Math.sin(Math.PI*k);
    }
    cameraFit();
    renderer.render(scene,camera);
  }
  function drawFlat(){
    if(!lastPair)return;
    const g=view.getContext('2d'),W=view.width,H=view.height;
    g.clearRect(0,0,W,H);
    const c=closure,cos=Math.cos,sin=Math.sin,pi=Math.PI;
    const singlePage=pageAspect && size===1 && c===0;
    const desk=pageAspect&&size===2&&side==='front';
    const w=singlePage?W:desk?H*(.634-.088*c):Math.min(H*.634,W/(size===1?1.085:2.14)),h=singlePage?H:w*208/148;
    const u=turn?.t||0, f=(1-u)*fraction(current)+u*fraction(turn?.dest??current);
    const theta=c<.99?0:coverAngle;
    if(theta>Math.PI*.25&&c>.5){
      const spine=theta<Math.PI*.75;
      const baseAngle=spine?Math.PI*.5:Math.PI;
      const squash=Math.max(.18,Math.abs(cos(theta-baseAngle)));
      const b=w*(spine?.225:1.048);
      const img=spine?artwork?.spine:artwork?.back;
      g.save();g.translate(W/2,(H-h*1.08)/2);g.scale(squash,1);g.translate(-b/2,0);
      g.fillStyle=artwork?.color||'#59241b';g.fillRect(0,0,b,h*1.08);
      if(img)g.drawImage(img,0,0,b,h*1.08);
      if(spine){
        g.fillStyle='#d2a664';
        for(const k of [.07,.2,.8,.93])g.fillRect(0,k*h*1.08,b,2);
      }else{
        g.fillStyle='rgba(0,0,0,.25)';g.fillRect(b*.971,0,b*.02,h*1.08);
      }
      g.restore();return;
    }
    const hinge=singlePage?0:W/2-(size===1?1:desk?c*(2-c):c)*w*.52;
    const shown=turn?.imgs||lastPair;
    g.save();g.translate(hinge,H*(singlePage?.5:.504));
    function rect(col,x,y,b,d){
      g.fillStyle=col;g.fillRect(x,y,b,d);
    }
    function shade(x,b,y,d,a,z){
      const grad=g.createLinearGradient(x,0,x+b,0);
      grad.addColorStop(0,a);grad.addColorStop(1,z);rect(grad,x,y,b,d);
    }
    // A rigid board rotates about the seam. Each stack is drawn from the cloth up.
    function half(side,stretch,img,amount,lift){
      if(stretch<.002)return;
      g.save();g.transform(side*stretch,-lift*.072,0,1,0,0);
      const depth=singlePage?0:(.008+.027*amount)*h,top=-h*.5-depth/2;
      rect(artwork?.color||'#52251b',0,-h*.534,w*1.048,h*1.073);
      rect('#b08a50',0,-h*.52,w*1.028,h*1.04);
      rect(artwork?.color||'#632d20',0,-h*.517,w*1.022,h*1.034);
      rect('#ae8958',0,top,w,h+depth);
      for(let i=0;i<depth;i+=2)rect(i%4?'#ccb183':'#dfc696',0,top+h+i,w,1.1);
      g.save();
      if(side<0){g.translate(w,0);g.scale(-1,1);}
      g.drawImage(img,0,top,w,h);g.restore();
      shade(0,w*.112,top,h,'#3f1c046b','#4b290100');
      if(lift)rect('rgba(52,25,3,'+lift*.22+')',0,top,w,h);
      g.restore();
    }
    const a=c*pi,lean=sin(a);
    half(1,1,shown[1].img,1-f,0);
    if(size===2&&c<.5)half(-1,cos(a),shown[0].img,f,lean);
    if(c>.5&&flatCover?.width){
      const width=-cos(a)*w*1.048;
      g.save();g.transform(1,-lean*.072*w/width,0,1,0,0);
      rect(artwork?.color||'#392014',-w*.038,-h*.532,width+w*.044,h*1.08);
      g.drawImage(flatCover,0,-h*.54,width,h*1.08);
      shade(-.036*w,.051*w,-h*.534,h*1.068,artwork?'#0006':'#3b170efa','#63261200');
      if(lean)rect('rgba(30,10,0,'+lean*.22+')',0,-h*.54,width,h*1.08);
      g.restore();
    }
    if(c>0&&c<1)shade(0,w*.97,-h*.505,h*1.01,'rgba(36,12,0,'+lean*.32+')','#37180b00');
    if(turn)flatLeaf(g,w,h,turn,f,size===1);
    pair(current).forEach((n,i)=>{
      let k=tagMotion?.index===n?tagMotion.k:marks.has(n)?1:0;
      k*=smoothstep(1-c*4.5)*smoothstep(1-u*5.5);
      if(k<=.003)return;
      const b=w*.068, d=h*.235;
      g.save();g.translate((i?1:-1)*w*.955,-h*.545);
      g.rotate(.052*sin(k*pi));g.scale(1,k);
      g.beginPath();g.moveTo(-b/2,0);g.lineTo(b/2,0);g.lineTo(b/2,d);g.lineTo(0,d-b*.43);g.lineTo(-b/2,d);g.closePath();
      g.fillStyle='#a31218';g.shadowColor='#3517077a';g.shadowBlur=4;g.shadowOffsetX=2;g.fill();g.shadowBlur=0;
      g.strokeStyle='#dcab5d';g.lineWidth=1.4;g.stroke();
      g.fillStyle='#f8d483';g.translate(0,d*.71);g.rotate(pi*.25);g.fillRect(-b*.125,-b*.125,b*.25,b*.25);
      g.restore();
    });
    g.restore();
  }
  function rest(a,b){
    lastPair=[a,b];
    turnResolution(false);
    if(renderer){
      left.material.map=a.tex;right.material.map=b.tex;
      front.visible=back.visible=false;
    }
    draw();
  }
  function animateClosure(value){
    cancelAnimationFrame(coverFrame);
    side='front';closed=value;
    const from=closure,target=Number(value);
    const ms=moving()?(value?740:680)*Math.abs(from-target):0;
    const easeFn=value?coverCloseEase:coverOpenEase;
    foley.cover(value,!ms);
    if(!ms){
      closure=target;foley.contact(value,true);draw();
      if(!value)prefetch();
      onChange(state());
      return;
    }
    const advance=clock(ms);
    let landed=false;
    const tick=now=>{
      if(dead)return;
      const t=advance(now);
      closure=from+(target-from)*easeFn(t);
      if(!landed&&t>=.90){landed=true;foley.contact(value,false);}
      draw();coverFrame=t<1?requestAnimationFrame(tick):0;
      if(t>=1&&!value)prefetch();
    };
    coverFrame=requestAnimationFrame(tick);onChange(state());
  }
  function setClosed(value){
    if(dead||pending||turn||drag||!mounted||value===closed&&!coverFrame&&!spinFrame)return;
    queuedDir=0;
    if(!value&&coverAngle>.005){
      side='front';onChange(state());
      spinCoverTo(0,()=>animateClosure(false));
      return;
    }
    if(value&&spinFrame){cancelAnimationFrame(spinFrame);spinFrame=0;}
    animateClosure(value);
  }
  function toggleBookmark(index=current){
    if(!Number.isInteger(index)||index<0||index>=count||dead||turn||pending)return;
    const add=!marks.has(index);
    foley.ribbon(add,size===1?0:index<current?-1:index===current?-1:1);
    if(add)marks.add(index);else marks.delete(index);
    cancelAnimationFrame(tagFrame);
    const advance=clock(moving()?(add?540:280):0);
    const norm=1/(1-Math.exp(-6.8)*Math.cos(Math.PI*2.25));
    const animate=now=>{
      if(dead)return;
      const t=advance(now);
      tagMotion=t===1?null:{index,k:add?(1-Math.exp(-6.8*t)*Math.cos(t*Math.PI*2.25))*norm:Math.pow(1-t,2.2)};
      draw();tagFrame=t<1?requestAnimationFrame(animate):0;
    };
    animate(performance.now());onChange(state());
  }
  const pair=i=>size===1?[-1,i]:[i,i+1];
  const windowIds=center=>{
    const keep=new Set();
    for(const delta of [-size,0,size]){
      const base=center+delta;
      if(base<0||base>=count)continue;
      for(const id of pair(base)){const v=valid(id);if(v>=0)keep.add(v);}
    }
    return keep;
  };
  function prefetch(){
    clearTimeout(prefetchTimer);
    if(dead||closed||turn||drag||coverFrame)return;
    const token=epoch;
    prefetchTimer=setTimeout(()=>{
      if(dead||token!==epoch||closed||turn||drag||coverFrame)return;
      for(const delta of [size,-size]){
        const base=current+delta;
        if(base<0||base>=count)continue;
        for(const id of pair(base)){const v=valid(id);if(v>=0)page(v).catch(()=>{});}
      }
    },50);
  }
  const normalize=i=>Math.floor(clip(Math.trunc(i),0,count-1)/size)*size;
  async function goTo(i){
    if(dead||!Number.isFinite(i))return;
    const token=++epoch;
    queuedDir=0;settleAccel=null;clearTimeout(prefetchTimer);
    foley.cancel();
    cancelAnimationFrame(frame);turn=drag=null;pending=true;
    const dest=normalize(i), ids=pair(dest);
    try{
      const images=await Promise.all(ids.map(page));
      if(dead||token!==epoch)return;
      current=dest;rest(...images);prune(windowIds(current));mounted=true;
      onChange(state());prefetch();
    }finally{if(token===epoch)pending=false;}
  }
  let lastW=0,lastH=0,lastForce=force;
  function resize(){
    if(dead)return;
    const w=host.clientWidth,h=host.clientHeight;
    if((!w||!h)&&mounted)return;
    if(mounted&&Math.abs(w-lastW)<1&&Math.abs(h-lastH)<1&&force===lastForce)return;
    lastW=w;lastH=h;lastForce=force;
    size=force||(pageAspect?w<768:w/Math.max(1,h)<1.08)?1:2;
    const aspect=pageAspect?(size===1?pageAspect:1.4):renderer?(size===1?.666:1.34):size*.7115;
    const width=Math.max(1,Math.min(w,h*aspect)),height=width/aspect;
    view.style.width=width+'px';view.style.height=height+'px';
    const maxDpr=(pageAspect&&w<768)?1.5:2;
    const dpr=Math.min(maxDpr,Math.max(1.25,devicePixelRatio||1),(renderer?1800:1560)/Math.max(width,height));
    if(renderer){
      displayDpr=dpr;renderer.setPixelRatio(dpr);renderer.setSize(width,height,false);
      cameraFit();
    }else{view.width=width*dpr;view.height=height*dpr;}
    if(mounted)goTo(current).catch(onError);
  }
  function pose(t){
    if(!turn)return;
    turn.t=clip(t,0,1);
    foley.move(turn.t,!!drag);
    draw();
  }
  async function start(dir){
    if(dead||pending||turn||!mounted||closed||coverFrame)return false;
    const dest=current+dir*size;
    if(dest<0||dest>=count)return false;
    foley.unlock();
    const token=++epoch;
    pending=true;
    const ids=size===1?(dir===1?[-1,dest,current,-1]:[-1,dest,-1,current]):
      [Math.min(current,dest),Math.max(current,dest)+1,Math.min(current,dest)+1,Math.max(current,dest)];
    try{
      const imgs=await Promise.all(ids.map(page));
      if(dead||token!==epoch)return false;
      turn={dir,dest,t:0,imgs,grip:{x:1,y:.47,dy:0}};
      foley.begin(dir);
      if(renderer){
        [left,right,front,back].forEach((m,i)=>{m.material.map=imgs[i].tex;});
        front.visible=back.visible=true;
        if(moving())turnResolution(true);
      }
      return true;
    }finally{if(token===epoch)pending=false;}
  }
  function finishTurn(commit,instant){
    if(!turn)return;
    const finished=turn;
    const imgs=finished.imgs;
    const pairImgs=commit
      ?(size===1?[imgs[0],imgs[1]]:finished.dir>0?[imgs[3],imgs[1]]:[imgs[0],imgs[2]])
      :(size===1?[imgs[0],finished.dir>0?imgs[2]:imgs[3]]:finished.dir>0?[imgs[0],imgs[2]]:[imgs[3],imgs[1]]);
    if(commit)current=finished.dest;
    turn=null;settleAccel=null;
    rest(...pairImgs);prune(windowIds(current));
    foley.finish(commit,instant);
    onChange(state());
    if(queuedDir!==0){
      const nextDir=queuedDir;queuedDir=0;
      step(nextDir);
    }else prefetch();
  }
  // Run at most one deformation per display refresh. Keep the last pointer sample.
  function settle(commit,velocity=0,hadDrag=false){
    if(!turn)return;
    let from=turn.t,dy=turn.grip.dy;
    const goal=commit?1:0;
    const dist=Math.abs(goal-from),speed=clip(velocity*Math.sign(goal-from),0,3.5);
    let ms=moving()&&dist>0?Math.max(125,duration*Math.pow(dist,.79)/(1+speed*.28)):0;
    let advance=clock(ms);
    let tangent=speed>.05?clip(speed*ms/1000/Math.max(.001,dist),0,2.3):0;
    let accelerated=false;
    settleAccel=()=>{
      if(accelerated||!turn||!moving())return;
      accelerated=true;
      from=turn.t;dy=turn.grip.dy;
      ms=125;tangent=0;
      advance=clock(ms);
    };
    const tick=now=>{
      if(!turn||dead)return;
      const k=advance(now);
      if(k>=1){pose(goal);finishTurn(commit,!ms);return;}
      const base=speed>.05?k*k*(3-2*k):paperEase(k);
      if(hadDrag){
        turn.grip.dy=dy*(1-k*k*(3-2*k));
      }else{
        turn.grip.dy=dy*(1-k)-.095*Math.sin(Math.PI*k);
      }
      // Hermite transition preserves finger velocity and settles without overshoot.
      pose(from+(goal-from)*clip(base+tangent*k*(1-k)*(1-k),0,1));
      frame=requestAnimationFrame(tick);
    };
    tick(performance.now());
  }
  function step(dir){
    if(closed){setClosed(false);return;}
    if(drag)return;
    if(turn||pending){queuedDir=dir;settleAccel?.();return;}
    start(dir).then(ok=>{
      if(ok){settle(true,0,false);if(queuedDir!==0)settleAccel?.();}
      else queuedDir=0;
    }).catch(onError);
  }
  function dimensions(){
    const b=view.getBoundingClientRect();
    if(renderer){
      const unit=b.width/(camera.right-camera.left);
      return {w:.148*unit,mid:b.left+b.width/2-(size===1?(pageAspect?.074:.082)*unit:0),cy:b.top+b.height*.54};
    }
    if(pageAspect&&size===1)return {w:b.width,mid:b.left,cy:b.top+b.height*.5};
    const w=Math.min(b.height*.634,b.width/(size===1?1.085:2.14));
    return {w,mid:b.left+b.width/2-(size===1?w*.52:0),cy:b.top+b.height*.49};
  }
  listen(view,'pointerdown',e=>{
    if(e.button!==0||!e.isPrimary||turn||pending||drag)return;
    queuedDir=0;
    foley.unlock();
    if(closed||coverFrame||spinFrame){if(closed)setClosed(false);return;}
    view.setPointerCapture(e.pointerId);
    const {w,mid,cy}=dimensions();
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,t:0,dy:0,vel:0,stamp:e.timeStamp,w,mid,cy};
  });
  function showGrab(d){
    if(!turn||!moving())return;
    turn.grip.x=d.pinch;turn.grip.y=d.corner;turn.grip.dy=d.dy;
    const gap=d.t-turn.t;
    if(turn.t===0&&Math.abs(gap)>.02){
      pose(turn.t+gap*.45);
      queueGrab(d);
    }else if(Math.abs(gap)>.004&&turn.t>0&&d.easingIn){
      const next=turn.t+gap*.45;
      if(Math.abs(d.t-next)<=.004){d.easingIn=false;pose(d.t);}
      else{pose(next);queueGrab(d);}
    }else{
      d.easingIn=false;
      pose(d.t);
    }
  }
  function queueGrab(d){
    if(d.raf||!turn||!moving())return;
    d.raf=requestAnimationFrame(()=>{d.raf=0;if(drag===d)showGrab(d);});
  }
  function sample(d,e){
    const dx=(d.x-e.clientX)*d.dir/d.w;
    const dy=(d.y-e.clientY)/d.w;
    // A mostly vertical tug at an outer corner can lift it before the hand travels sideways.
    const pull=Math.max(0,dx,Math.min(.16,dy*d.corner*.57));
    const next=clip(pull/(2*d.pinch),0,1);
    const dt=Math.max(1,e.timeStamp-d.stamp);
    const alpha=1-Math.exp(-dt/44);
    d.vel+=(clip((next-d.t)*1000/dt,-5,5)-d.vel)*alpha;
    d.dy+=(clip(dy,-.96,.96)-d.dy)*alpha;
    d.t=next;d.stamp=e.timeStamp;
  }
  listen(view,'pointermove',e=>{
    const d=drag;if(!d||e.pointerId!==d.id)return;
    if(!d.dir){
      const dx=d.x-e.clientX,dy=d.y-e.clientY;
      if(Math.hypot(dx,dy)<4)return;
      const u=(d.x-d.mid)/d.w;
      d.corner=clip((d.y-d.cy)/d.w,-.7027,.7027);
      const edge=size===1?u>.5?1:-1:Math.sign(u);
      const outer=(size===1?Math.abs(u-.5)>.28:Math.abs(u)>.78);
      if(Math.abs(dx)<4&&(!outer||Math.abs(d.corner)<.37))return;
      d.dir=outer&&Math.abs(d.corner)>.37?edge:Math.sign(dx);
      d.pinch=clip(size===1&&d.dir<0?1-u:d.dir*u,.67,1);
      d.easingIn=true;
      d.ready=start(d.dir).catch(err=>{onError(err);return false;});
      d.ready.then(ok=>{if(ok&&drag===d)queueGrab(d);});
    }
    sample(d,e);queueGrab(d);
  });
  function release(e){
    const d=drag;if(!d||e.pointerId!==d.id)return;
    foley.unlock();drag=null;
    if(d.raf)cancelAnimationFrame(d.raf);
    if(d.ready){
      if(e.type==='pointerup')sample(d,e);
      const speed=d.vel;
      const commit=e.type==='pointerup'&&d.t>.04&&
        (d.t>.62||speed>-.42&&(d.t>.16||speed>.66&&d.t>.073));
      d.ready.then(ok=>{if(ok&&turn){
        if(moving()&&turn.t!==d.t){
          turn.grip={x:d.pinch,y:d.corner,dy:d.dy};
        }
        settle(commit,speed,true);
      }});
    }else if(e.type==='pointerup'){
      const x=(d.x-view.getBoundingClientRect().left)/view.clientWidth;
      if(onCenterTap && x>.34 && x<.66)onCenterTap();
      else step(x<.5?-1:1);
    }
  }
  listen(view,'pointerup',release);listen(view,'pointercancel',release);
  listen(view,'lostpointercapture',release);
  listen(document,'visibilitychange',()=>{if(document.hidden)foley.quiet();});
  listen(view,'webglcontextrestored',()=>goTo(current).catch(onError));
  function destroy(){
    foley.destroy();dead=true;++epoch;clearTimeout(prefetchTimer);cancelAnimationFrame(resizeRaf);cancelAnimationFrame(coverFrame);cancelAnimationFrame(spinFrame);cancelAnimationFrame(tagFrame);cancelAnimationFrame(frame);signal.abort();observer.disconnect();
    prune(new Set());view.remove();applyBinding?.(null);artwork=null;flatCover=null;
    scene?.traverse(m=>{if(m.isMesh){m.geometry.dispose();if(![left,right,front,back].includes(m))m.material.map?.dispose();m.material.dispose();}});
    key?.shadow.dispose();
    baseMaps.forEach(t=>t?.dispose());renderer?.dispose();
  }
  if(reduced.addEventListener)listen(reduced,'change',()=>{if(mounted&&motion==null)onChange(state());});
  const observer=new ResizeObserver(()=>{
    if(!resizeRaf)resizeRaf=requestAnimationFrame(()=>{resizeRaf=0;resize();});
  });
  resize();
  try{
    if(renderer)await yieldToPaint();
    if(dead)throw Error('Destroyed');
    if(cover!=null)await setCover(cover).catch(onError);
    else if(bookFile!=null)await setBookCover(bookFile).catch(onError);
    await yieldToPaint();
    if(dead)throw Error('Destroyed');
    await goTo(current);
  }catch(e){destroy();throw e;}
  observer.observe(host);
  return {setCover,setBookCover,showCover,setMotion(value){motion=value==null?null:!!value;onChange(state());},setAudio:foley.configure,audioState:foley.settings,open:()=>setClosed(false),close:()=>setClosed(true),toggleBookmark,next:()=>step(1),prev:()=>step(-1),goTo,state,destroy,
    setSingle(value){force=!!value;resize();}};
}


