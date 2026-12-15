// Extract only artwork, locally. Never insert EPUB markup in the reader DOM.
const bytes=async blob=>new Uint8Array(await blob.arrayBuffer());
const utf8=new TextDecoder();
const pageBlob=canvas=>new Promise((resolve,reject)=>canvas.toBlob(b=>b?resolve(b):reject(Error('Failed to encode cover')),'image/jpeg',.94));
export function isBookFile(file){
  return file instanceof Blob&&(/\.(epub|pdf)$/i.test(file.name||'')||/^application\/(pdf|epub\+zip)$/i.test(file.type));
}
export async function extractBookCover(input,{pdfBack=true,password}={}){
  if(!input)throw TypeError('Expected EPUB or PDF');
  const file=input instanceof Blob?input:new Blob([input]);
  const head=utf8.decode(await bytes(file.slice(0,1024)));
  const fallback=(file.name||'').replace(/\.(pdf|epub)$/i,'');
  const art=head.startsWith('PK')?await epub(file):
    head.includes('%PDF-')?await pdf(file,pdfBack,password):null;
  if(!art?.front)throw Error('No readable EPUB or PDF cover');
  art.title=art.title?.trim()||fallback;
  return art;
}

async function pdf(file,pdfBack,password){
  const lib=await import('./vendor/pdf.min.mjs');
  lib.GlobalWorkerOptions.workerSrc=new URL('./vendor/pdf.worker.min.mjs',import.meta.url).href;
  class Resources{
    async fetch({filename}){
      const bank=(await import('./vendor/PdfAssets.js')).default;
      if(!Object.hasOwn(bank,filename))throw Error('Unknown PDF resource');
      return Uint8Array.from(atob(bank[filename]),c=>c.charCodeAt(0));
    }
  }
  // Range reads avoid moving or detaching the application's original byte buffer.
  const chunk=262144;
  const range=new lib.PDFDataRangeTransport(file.size,await bytes(file.slice(0,chunk)));
  let aborted=false;
  range.abort=()=>{aborted=true;};
  range.requestDataRange=async(begin,end)=>{
    try{
      const data=await bytes(file.slice(begin,end));
      if(!aborted)range.onDataRange(begin,data);
    }catch{await task.destroy();}
  };
  const task=lib.getDocument({range,password,rangeChunkSize:chunk,disableAutoFetch:true,disableStream:true,
    useWorkerFetch:false,BinaryDataFactory:Resources,isEvalSupported:false,enableXfa:false,
    useSystemFonts:true,maxImageSize:40000000,canvasMaxAreaInBytes:32000000});
  try{
    const doc=await task.promise;
    async function render(n){
      const page=await doc.getPage(n);
      const base=page.getViewport({scale:1});
      const viewport=page.getViewport({scale:Math.min(1800/base.height,1800/base.width)});
      const canvas=document.createElement('canvas');
      canvas.width=Math.max(1,Math.round(viewport.width));
      canvas.height=Math.max(1,Math.round(viewport.height));
      try{
        await page.render({canvas,canvasContext:canvas.getContext('2d'),viewport,background:'#ffffff'}).promise;
        return await pageBlob(canvas);
      }finally{page.cleanup();canvas.width=canvas.height=1;}
    }
    const front=await render(1);
    const back=pdfBack&&doc.numPages>1?await render(doc.numPages).catch(()=>null):null;
    const meta=await doc.getMetadata().catch(()=>null);
    return {front,back,title:meta?.info?.Title||''};
  }finally{await task.destroy();}
}

// Read the central directory and just the selected files. Bound both compressed and decoded sizes.
async function zip(file){
  const tail=await bytes(file.slice(Math.max(0,file.size-65557)));
  const view=a=>new DataView(a.buffer,a.byteOffset,a.length);
  let d=view(tail),i=tail.length-22;
  while(i>=0&&(d.getUint32(i,true)!==0x06054b50||i+22+d.getUint16(i+20,true)!==tail.length))i--;
  if(i<0)throw Error('Invalid EPUB directory');
  const start=d.getUint32(i+16,true),len=d.getUint32(i+12,true),count=d.getUint16(i+10,true);
  if(len>16777216||start+len>file.size||count===65535)throw Error('Unsupported EPUB directory');
  const entries=new Map(),dir=await bytes(file.slice(start,start+len));
  d=view(dir);
  for(let n=0,p=0;n<count;n++){
    if(d.getUint32(p,true)!==0x02014b50)throw Error('Invalid EPUB entry');
    const l=d.getUint16(p+28,true);
    const name=utf8.decode(dir.subarray(p+46,p+46+l));
    entries.set(name,{flags:d.getUint16(p+8,true),method:d.getUint16(p+10,true),
      packed:d.getUint32(p+20,true),size:d.getUint32(p+24,true),offset:d.getUint32(p+42,true)});
    p+=46+l+d.getUint16(p+30,true)+d.getUint16(p+32,true);
  }
  return async (name,limit=4194304)=>{
    const entry=entries.get(name);
    if(!entry)throw Error('Missing EPUB resource');
    const {flags,method,packed,size,offset}=entry;
    if(flags&1||![0,8].includes(method)||size>limit||packed>limit+65536)throw Error('Unsupported EPUB entry');
    const head=view(await bytes(file.slice(offset,offset+30)));
    if(head.getUint32(0,true)!==0x04034b50)throw Error('Invalid local entry');
    const pos=offset+30+head.getUint16(26,true)+head.getUint16(28,true);
    if(pos+packed>start)throw Error('Invalid EPUB size');
    const src=file.slice(pos,pos+packed);
    if(method===0&&size===packed)return src;
    if(method!==8)throw Error('Invalid stored size');
    const reader=src.stream().pipeThrough(new DecompressionStream('deflate-raw')).getReader();
    const parts=[];
    let total=0;
    while(true){
      const {done,value}=await reader.read();
      if(done)break;
      total+=value.length;
      if(total>size){await reader.cancel();throw Error('EPUB size mismatch');}
      parts.push(value);
    }
    if(total!==size)throw Error('Incomplete EPUB entry');
    return new Blob(parts);
  };
}
function path(base,ref){
  if(!ref||/^[a-z]+:|^\/\//i.test(ref))return '';
  const parts=ref.startsWith('/')?[]:base.split('/').slice(0,-1);
  let rel=ref.split(/[?#]/)[0];
  try{rel=decodeURIComponent(rel);}catch{}
  for(const item of rel.split('/')){
    if(item==='..'){if(!parts.length)return '';parts.pop();}
    else if(item&&item!=='.')parts.push(item);
  }
  return parts.join('/');
}
const nodes=(doc,name)=>Array.from(doc.getElementsByTagNameNS('*',name));
const attr=(el,k)=>el?.getAttribute(k)||'';
async function epub(file){
  const read=await zip(file);
  async function xml(name){
    const text=await (await read(name)).text();
    if(/<!ENTITY/i.test(text))throw Error('Unsupported entity');
    const doc=new DOMParser().parseFromString(text,'application/xml');
    if(nodes(doc,'parsererror').length)throw Error('Malformed EPUB XML');
    return doc;
  }
  const container=await xml('META-INF/container.xml');
  const roots=nodes(container,'rootfile');
  const opf=path('',attr(roots.find(el=>attr(el,'media-type')==='application/oebps-package+xml')||roots[0],'full-path'));
  const doc=await xml(opf);
  const title=nodes(doc,'title')[0]?.textContent;
  const items=nodes(doc,'item').map(el=>({id:attr(el,'id'),name:path(opf,attr(el,'href')),
    mime:attr(el,'media-type'),props:attr(el,'properties').split(/\s+/)}));
  const ids=new Map(items.map(i=>[i.id,i])),files=new Map(items.map(i=>[i.name,i]));
  const references=nodes(doc,'reference');
  const guide=rx=>path(opf,attr(references.find(el=>rx.test(attr(el,'type'))),'href'));
  const meta=rx=>ids.get(attr(nodes(doc,'meta').find(el=>rx.test(attr(el,'name'))),'content'))?.name;
  const backRE=/(?:back[-_ ]?cover|cover[-_ ]?back|rear[-_ ]?cover|bia[-_ ]?sau)/i;
  const named=(rx,front=false)=>items.filter(i=>rx.test(i.id+' '+i.name.split('/').pop())&&(!front||!backRE.test(i.id+' '+i.name))).map(i=>i.name);
  async function image(name,depth=0){
    if(!name||depth>2)return null;
    const mime=files.get(name)?.mime||'';
    if(/html|xml/.test(mime)&&!mime.startsWith('image/')||/\.(?:x?html?|xml)$/i.test(name)){
      const html=await xml(name);
      const img=nodes(html,'img')[0]||nodes(html,'image')[0]||nodes(html,'object')[0];
      return image(path(name,attr(img,'src')||attr(img,'href')||attr(img,'xlink:href')||attr(img,'data')),depth+1);
    }
    const type=mime.startsWith('image/')?mime:({jpg:'image/jpeg',jpeg:'image/jpeg',png:'image/png',webp:'image/webp',gif:'image/gif',svg:'image/svg+xml',avif:'image/avif'})[name.split('.').pop().toLowerCase()];
    if(!type)return null;
    const raw=await read(name,25165824);
    if(type==='image/svg+xml'){
      const svg=await xml(name);
      const ref=nodes(svg,'image')[0];
      if(ref&&!attr(ref,'href').startsWith('data:')&&!attr(ref,'xlink:href').startsWith('data:'))
        return image(path(name,attr(ref,'href')||attr(ref,'xlink:href')),depth+1);
    }
    const blob=raw.slice(0,raw.size,type);
    const img=new Image(),url=URL.createObjectURL(blob);
    try{img.src=url;await img.decode();return blob;}finally{URL.revokeObjectURL(url);}
  }
  async function find(candidates){
    for(const name of [...new Set(candidates.filter(Boolean))].slice(0,12)){
      const result=await image(name).catch(()=>null);
      if(result)return result;
    }
    return null;
  }
  const first=ids.get(attr(nodes(doc,'itemref')[0],'idref'))?.name;
  const front=await find([items.find(i=>i.props.includes('cover-image'))?.name,meta(/^cover$/i),
    guide(/^cover$/i),...named(/cover|frontispiece|bia[-_ ]?truoc/i,true),first]);
  const back=await find([guide(backRE),meta(backRE),...named(backRE)]);
  return {front,back,title};
}
