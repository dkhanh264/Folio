import {mountBook} from './Folio.js';

const bytes=async blob=>new Uint8Array(await blob.arrayBuffer());

// Optional PDF example. One PDF.js document serves the binding and all reading pages.
export async function openPdf(host,input,options={}){
  const file=input instanceof Blob?input:new Blob([input]);
  const {pdfPassword:password,pdfBack=true,cover,...readerOptions}=options;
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
    async function render(index,asCover=false){
      const page=await doc.getPage(index+1);
      try{
        const view=page.getViewport({scale:1});
        const maxW=asCover?1400:1080,maxH=asCover?2000:1518;
        const scale=Math.min(maxW/view.width,maxH/view.height);
        const viewport=page.getViewport({scale});
        const canvas=document.createElement('canvas');
        canvas.width=asCover?Math.ceil(viewport.width):maxW;
        canvas.height=asCover?Math.ceil(viewport.height):maxH;
        const dx=(canvas.width-viewport.width)/2,dy=(canvas.height-viewport.height)/2;
        await page.render({canvas,canvasContext:canvas.getContext('2d'),viewport,
          transform:[1,0,0,1,dx,dy],background:'#fff'}).promise;
        return canvas;
      }finally{page.cleanup();}
    }
    async function binding(){
      const front=await render(0,true);
      const back=pdfBack&&doc.numPages>1?await render(doc.numPages-1,true).catch(()=>null):null;
      const meta=await doc.getMetadata().catch(()=>null);
      return {front,back,title:meta?.info?.Title||file.name?.replace(/\.pdf$/i,'')||''};
    }
    const reader=await mountBook(host,{startClosed:true,...readerOptions,
      count:doc.numPages,renderPage:index=>render(index),cover:cover??await binding()});
    let cleanup;
    return {...reader,destroy(){
      if(!cleanup){reader.destroy();cleanup=task.destroy();}
      return cleanup;
    }};
  }catch(error){await task.destroy();throw error;}
}
