import {extractBookCover,isBookFile} from './BookCover.js';
import {bindingMaterials,prepareBinding} from './Binding.js';
export {extractBookCover,isBookFile};
import {makeLeaf,makeCanvasLeaf} from './PageCurl.js';
import {createFoley} from './Foley.js';
import * as T from './vendor/three.module.min.js';
import { GLTFLoader } from './vendor/GLTFLoader.js';

// renderPage(index) returns a canvas, an image, or a Promise for either. Indices start at 0.
export async function mountBook(host, {count, renderPage, initial=0, single=false,
  flat=false, onChange=()=>{}, onError=console.error, modelURL, bookFile=null, pdfBack=true, pdfPassword, cover=null, coverFit='contain', motion=null,duration=910,startClosed=false,bookmarks=[],volume=.72,muted=false}={}) {
  if (!Number.isInteger(count) || count<1 || typeof renderPage!=='function')
    throw Error('A positive page count and a renderPage callback are required');
  const foley=createFoley({volume,muted});
  let leaf,flatLeaf,renderer,scene,camera,left,right,front,back,shade,view;
  let key,sky,applyBinding,artwork=null,coverVersion=0,side='front';
  let rig={},closed=!!startClosed,closure=Number(closed),coverFrame=0,tagFrame=0,tagMotion=null,lastPair,flatCover;
  const marks=new Set(bookmarks.filter(n=>Number.isInteger(n)&&n>=0&&n<count));
  const clip=(n,a,b)=>Math.max(a,Math.min(b,n));
  const cache=new Map(), baseMaps=new Set();
  const canvas=document.createElement('canvas');
  const signal=new AbortController();
  let current=clip(Math.trunc(initial),0,count-1), size=0, force=single, dead=false;
  let drag=null, turn=null, frame=0, epoch=0, pending=false, mounted=false;
  const reduced=matchMedia('(prefers-reduced-motion: reduce)');
  const moving=()=>motion??!reduced.matches;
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
      elapsed+=Math.min(110,Math.max(0,delta));prev=now;
      return ms?Math.min(1,elapsed/ms):1;
    };
  }
  const listen=(o,n,f)=>o.addEventListener(n,f,{signal:signal.signal});
  try {
    if (flat || !canvas.getContext('webgl2',{alpha:true,antialias:true})) throw Error('2D');
    renderer=new T.WebGLRenderer({canvas,alpha:true,antialias:true});
    const file=await new GLTFLoader().loadAsync(modelURL||new URL('./Folio.glb',import.meta.url).href);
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
    leaf=makeLeaf(front,back);shade=leaf.shadow;scene.add(shade);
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
        const input=extract?await extractBookCover(source,{pdfBack,password:pdfPassword}):source;
        if(dead||version!==coverVersion)return false;
        art=await prepareBinding(input,fit);
      }catch(error){
        if(dead||version!==coverVersion)return false;
        throw error;
      }
    }
    if(dead||version!==coverVersion)return false;
    if(renderer)applyBinding(art);
    else flatCover=art?.front||originalCover;
    artwork=art;
    side='front';
    if(mounted){draw();onChange(state());}
    return true;
  }
  const setCover=(image,fit=coverFit)=>updateCover(image,fit,isBookFile(image));
  const setBookCover=(file,fit=coverFit)=>updateCover(file,fit,true);
  function showCover(value='front'){
    if(dead||!closed||!['front','back','spine'].includes(value))return;
    side=value;draw();onChange(state());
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
    const height=Math.max(.268,span/aspect,.268+Math.sin(c*Math.PI)*.015);
    const width=height*aspect;
    const x=size===1?.082-.009*c:.073*c;
    const tilt=.194-.034*c;
    camera.left=-width/2;camera.right=width/2;camera.top=height/2;camera.bottom=-height/2;
    const theta=side==='front'||closure<.99?0:side==='back'?Math.PI:Math.PI*.5;
    const co=Math.cos(theta),si=Math.sin(theta),center=theta?.0785:x;
    key.position.set(-.32*co-si,co-.32*si,.28);
    sky.position.set(-si,co,0);
    camera.up.set(-si,co,0);
    camera.position.set(center-.034*c*co-.782*si,.018+.782*co-.034*c*si,tilt);
    camera.lookAt(center,.018,-.002-.004*c);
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
      if(turn)k*=Math.max(0,1-u*7);
      k*=Math.max(0,1-c*5);
      r.visible=k>.003;
      if(!r.visible)continue;
      r.position.y=.0197-side*.01155*balance-(i===0?.01745:0);
      r.scale.set(.91,1,k);r.rotation.y=side*.11*Math.sin(Math.PI*k);
      r.rotation.x=.034*Math.sin(Math.PI*k);
    }
    cameraFit();
    renderer.render(scene,camera);
  }
  function drawFlat(){
    if(!lastPair)return;
    const g=view.getContext('2d'),W=view.width,H=view.height;
    g.clearRect(0,0,W,H);
    const c=closure,cos=Math.cos,sin=Math.sin,pi=Math.PI;
    const w=Math.min(H*.634,W/(size===1?1.085:2.14)),h=w*208/148;
    const u=turn?.t||0, f=(1-u)*fraction(current)+u*fraction(turn?.dest??current);
    if(side!=='front'&&c>.5){
      const spine=side==='spine',b=w*(spine?.225:1.048);
      const img=spine?artwork?.spine:artwork?.back;
      g.save();g.translate((W-b)/2,(H-h*1.08)/2);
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
    const hinge=W/2-(size===1?1:c)*w*.52;
    const shown=turn?.imgs||lastPair;
    g.save();g.translate(hinge,H*.504);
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
      const depth=(.008+.027*amount)*h,top=-h*.5-depth/2;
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
      k*=Math.max(0,1-c*6)*Math.max(0,1-u*7);
      if(!k)return;
      const b=w*.079, d=h*.287;
      g.save();g.translate((i?1:-1)*w*.926,-h*.545);
      g.rotate(.066*sin(k*pi));g.scale(1,k);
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
      front.visible=back.visible=shade.visible=false;
    }
    draw();
  }
  function setClosed(value){
    if(dead||pending||turn||drag||!mounted||value===closed&&!coverFrame)return;
    cancelAnimationFrame(coverFrame);
    side='front';closed=value;
    const from=closure,target=Number(value);
    const ms=moving()?1060*Math.abs(from-target):0;
    const advance=clock(ms);
    foley.cover(value,!ms);
    let landed=false;
    const tick=now=>{
      const t=advance(now);
      closure=from+(target-from)*t*t*(3-2*t);
      if(!landed&&t>=.925){landed=true;foley.contact(value,!ms);}
      draw();coverFrame=t<1?requestAnimationFrame(tick):0;
    };
    tick(performance.now());onChange(state());
  }
  function toggleBookmark(index=current){
    if(!Number.isInteger(index)||index<0||index>=count||dead||turn||pending)return;
    const add=!marks.has(index);
    foley.ribbon(add,size===1?0:index<current?-1:index===current?-1:1);
    if(add)marks.add(index);else marks.delete(index);
    cancelAnimationFrame(tagFrame);
    const advance=clock(moving()?(add?600:310):0);
    const animate=now=>{
      const t=advance(now);
      tagMotion=t===1?null:{index,k:add?1-(1-t)**3+.075*Math.sin(t*Math.PI*3)*Math.sin(t*Math.PI):1-t*t};
      draw();tagFrame=t<1?requestAnimationFrame(animate):0;
    };
    animate(performance.now());onChange(state());
  }
  const pair=i=>size===1?[-1,i]:[i,i+1];
  const normalize=i=>Math.floor(clip(Math.trunc(i),0,count-1)/size)*size;
  async function goTo(i){
    if(dead||!Number.isFinite(i))return;
    const token=++epoch;
    foley.cancel();
    cancelAnimationFrame(frame);turn=drag=null;pending=true;
    const dest=normalize(i), ids=pair(dest);
    try{
      const images=await Promise.all(ids.map(page));
      if(dead||token!==epoch)return;
      current=dest;rest(...images);prune(new Set(ids.map(valid)));mounted=true;
      onChange(state());
    }finally{if(token===epoch)pending=false;}
  }
  function resize(){
    if(dead)return;
    const w=host.clientWidth,h=host.clientHeight;
    if((!w||!h)&&mounted)return;
    size=force||w/Math.max(1,h)<1.08?1:2;
    const aspect=renderer?(size===1?.666:1.34):size*.7115;
    const width=Math.max(1,Math.min(w,h*aspect)),height=width/aspect;
    view.style.width=width+'px';view.style.height=height+'px';
    const dpr=Math.min(2,Math.max(1.25,devicePixelRatio||1),(renderer?1800:1560)/Math.max(width,height));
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
        front.visible=back.visible=shade.visible=true;
        if(moving())turnResolution(true);
      }
      return true;
    }finally{if(token===epoch)pending=false;}
  }
  // Run at most one deformation per display refresh. Keep the last pointer sample.
  function settle(commit,velocity=0){
    if(!turn)return;
    const goal=commit?1:0,from=turn.t,dy=turn.grip.dy;
    const dist=Math.abs(goal-from),speed=clip(velocity*Math.sign(goal-from),0,3.5);
    const ms=moving()&&dist>0?Math.max(125,duration*Math.pow(dist,.79)/(1+speed*.28)):0;
    const advance=clock(ms);
    const tangent=clip(speed*ms/1000/Math.max(.001,dist),0,2.3);
    const tick=now=>{
      if(!turn||dead)return;
      const k=advance(now);
      if(k>=1){foley.finish(commit,!ms);goTo(commit?turn.dest:current).catch(onError);return;}
      const smooth=k*k*(3-2*k);
      turn.grip.dy=dy*(1-smooth);
      // Hermite transition preserves finger velocity and settles without overshoot.
      pose(from+(goal-from)*(smooth+tangent*k*(1-k)*(1-k)));
      frame=requestAnimationFrame(tick);
    };
    tick(performance.now());
  }
  function step(dir){if(closed){setClosed(false);return;}if(!drag)start(dir).then(ok=>{if(ok)settle(true);}).catch(onError);}
  function dimensions(){
    const b=view.getBoundingClientRect();
    if(renderer){
      const unit=b.height/(camera.top-camera.bottom);
      return {w:.148*unit,mid:b.left+b.width/2-(size===1?.082*unit:0),cy:b.top+b.height*.54};
    }
    const w=Math.min(b.height*.634,b.width/(size===1?1.085:2.14));
    return {w,mid:b.left+b.width/2-(size===1?w*.52:0),cy:b.top+b.height*.49};
  }
  listen(view,'pointerdown',e=>{
    if(e.button!==0||!e.isPrimary||turn||pending||drag)return;
    foley.unlock();
    if(closed||coverFrame){if(closed)setClosed(false);return;}
    view.setPointerCapture(e.pointerId);
    const {w,mid,cy}=dimensions();
    drag={id:e.pointerId,x:e.clientX,y:e.clientY,t:0,vel:0,stamp:e.timeStamp,w,mid,cy};
  });
  function showGrab(d){
    if(!turn||!moving())return;
    turn.grip.x=d.pinch;turn.grip.y=d.corner;turn.grip.dy=d.dy;
    pose(d.t);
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
    d.t=next;d.dy=clip(dy,-.96,.96);d.stamp=e.timeStamp;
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
          turn.grip={x:d.pinch,y:d.corner,dy:d.dy};turn.t=d.t;
        }
        settle(commit,speed);
      }});
    }else if(e.type==='pointerup')step(d.x<view.getBoundingClientRect().left+view.clientWidth*.5?-1:1);
  }
  listen(view,'pointerup',release);listen(view,'pointercancel',release);
  listen(view,'lostpointercapture',release);
  listen(document,'visibilitychange',()=>{if(document.hidden)foley.quiet();});
  listen(view,'webglcontextrestored',()=>goTo(current).catch(onError));
  function destroy(){
    foley.destroy();dead=true;++epoch;cancelAnimationFrame(coverFrame);cancelAnimationFrame(tagFrame);cancelAnimationFrame(frame);signal.abort();observer.disconnect();
    prune(new Set());view.remove();applyBinding?.(null);artwork=null;flatCover=null;
    scene?.traverse(m=>{if(m.isMesh){m.geometry.dispose();if(![left,right,front,back].includes(m))m.material.map?.dispose();m.material.dispose();}});
    baseMaps.forEach(t=>t?.dispose());renderer?.dispose();
  }
  if(reduced.addEventListener)listen(reduced,'change',()=>{if(mounted&&motion==null)onChange(state());});
  const observer=new ResizeObserver(resize);
  resize();
  try{
    if(cover!=null)await setCover(cover).catch(onError);
    else if(bookFile!=null)await setBookCover(bookFile).catch(onError);
    await goTo(current);
  }catch(e){destroy();throw e;}
  observer.observe(host);
  return {setCover,setBookCover,showCover,setMotion(value){motion=value==null?null:!!value;onChange(state());},setAudio:foley.configure,audioState:foley.settings,open:()=>setClosed(false),close:()=>setClosed(true),toggleBookmark,next:()=>step(1),prev:()=>step(-1),goTo,state,destroy,
    setSingle(value){force=!!value;resize();}};
}


