import * as T from './vendor/three.module.min.js';
function canvas(w,h){
  const c=document.createElement('canvas');c.width=w;c.height=h;return c;
}
function palette(image){
  const g=canvas(24,32).getContext('2d');
  g.drawImage(image,0,0,24,32);
  const data=g.getImageData(0,0,24,32).data;
  let total=0,color=[0,0,0];
  for(let i=0;i<data.length;i+=4){
    const rgb=data.subarray(i,i+3);
    const w=data[i+3]/255*(1+(Math.max(...rgb)-Math.min(...rgb))/42);
    for(let k=0;k<3;k++)color[k]+=rgb[k]*w;
    total+=w;
  }
  return '#'+color.map(v=>Math.round(v/(total||1)*.74+10).toString(16).padStart(2,'0')).join('');
}
function bindingPanel(color,spine,title){
  const c=canvas(spine?224:784,1120),g=c.getContext('2d'),w=c.width;
  g.fillStyle=color;g.fillRect(0,0,w,1120);
  const shade=g.createLinearGradient(0,0,w,0);
  shade.addColorStop(0,'#0005');shade.addColorStop(.24,'#fff1');shade.addColorStop(.75,'#0001');shade.addColorStop(1,'#0005');
  g.fillStyle=shade;g.fillRect(0,0,w,1120);
  g.strokeStyle=g.fillStyle='#f8d991';
  g.translate(w/2,560);
  if(spine){
    g.rotate(Math.PI/2);
    g.textAlign='center';g.textBaseline='middle';
    g.font='bold 51px Georgia, serif';
    if(title)g.fillText(title.slice(0,90),0,0,595);
    for(const x of [-407,407]){
      g.save();g.translate(x,0);g.rotate(Math.PI/4);g.fillRect(-13,-13,26,26);g.restore();
    }
  }else{
    for(const m of [30,39])g.strokeRect(-w/2+m,-560+m,w-2*m,1120-2*m);
    for(let i=0;i<4;i++){
      g.beginPath();g.arc(0,0,74+i*3,0,Math.PI*2);if(i%2===0)g.stroke();
      for(const s of [-1,1]){
        g.beginPath();g.moveTo(0,s*61);g.lineTo(13,0);g.lineTo(-13,0);g.closePath();g.fill();
      }
      g.rotate(Math.PI/4);
    }
    g.fillStyle=color;g.beginPath();g.arc(0,0,13,0,Math.PI*2);g.fill();
  }
  return c;
}
// Snapshot caller-owned images so a Blob URL can be released immediately after decoding.
async function prepareCover(source,fit){
  if(fit!=='contain'&&fit!=='cover')throw TypeError('Expected contain or cover');
  let image=source,temporary;
  try{
    if(source instanceof Blob||typeof source==='string'||source instanceof URL){
      const url=source instanceof Blob?(temporary=URL.createObjectURL(source)):new URL(source,document.baseURI).href;
      image=new Image();
      if(/^https?:/i.test(url)&&new URL(url).origin!==location.origin)image.crossOrigin='anonymous';
      image.src=url;
    }
    if(image instanceof HTMLImageElement)await image.decode();
    const w=image.naturalWidth||image.width,h=image.naturalHeight||image.height;
    if(!w||!h)throw Error('Invalid cover image');
    const canvas=document.createElement('canvas');
    const width=canvas.width=1120,height=canvas.height=1600;
    const g=canvas.getContext('2d');
    const scale=(fit==='cover'?Math.max:Math.min)(width/w,height/h);
    const color=palette(image);
    g.fillStyle=color;g.fillRect(0,0,width,height);
    g.imageSmoothingQuality='high';
    g.drawImage(image,(width-w*scale)/2,(height-h*scale)/2,w*scale,h*scale);
    // Reject a tainted source before replacing the displayed texture.
    g.getImageData(0,0,1,1);
    return {canvas,color};
  }finally{
    if(temporary)URL.revokeObjectURL(temporary);
  }
}
export async function prepareBinding(source,fit){
  const art=source?.front?source:{front:source};
  const {canvas:front,color}=await prepareCover(art.front,fit);
  const back=art.back?(await prepareCover(art.back,fit)).canvas:bindingPanel(color,false);
  const spine=bindingPanel(color,true,String(art.title||'').trim());
  return {front,back,spine,color};
}
export function bindingMaterials(scene,renderer){
  const targets={'Engraved calfskin':'front','Back binding':'back','Spine leather':'spine','Worn calfskin':'color'};
  const mats=new Map();
  scene.traverse(n=>{
    const m=n.material;
    if(n.isMesh&&targets[m.name])mats.set(m,{map:m.map,color:m.color.clone(),slot:targets[m.name]});
  });
  function apply(art){
    for(const [m,base] of mats){
      if(m.map&&m.map!==base.map)m.map.dispose();
      m.color.copy(base.color);m.map=base.map;
      if(art){
        if(base.slot==='color'){
          m.map=null;
          m.color.set(art.color);
        }else{
          const tex=new T.CanvasTexture(art[base.slot]);
          tex.colorSpace=T.SRGBColorSpace;tex.flipY=false;
          tex.anisotropy=Math.min(4,renderer.capabilities.getMaxAnisotropy());
          m.map=tex;m.color.set(0xffffff);
        }
      }
      m.needsUpdate=true;
    }
  }
  return apply;
}
