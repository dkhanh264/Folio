import {samples} from './FoleyBank.js';

// The same mix runs in a live WebView and in an OfflineAudioContext for Blender.
export function createFoley({volume=.72, muted=false, context=null, random=Math.random}={}){
  let ctx=context, bus, gone=false, unavailable=false, sheet=null, previous=-1;
  const buffers=new Map(),voices=new Set();
  const clamp=x=>Math.max(0,Math.min(1,x));
  volume=Number.isFinite(volume)?clamp(volume):.72;
  const level=()=>muted?0:volume*.84;
  function build(){
    bus=ctx.createGain();bus.gain.value=level();bus.connect(ctx.destination);
    // Very short, quiet reflections from the desk and nearby walls.
    for(const [ms,amount] of [[.014,.079],[.033,.044],[.056,.021]]){
      const delay=ctx.createDelay(.1),trim=ctx.createGain(),dull=ctx.createBiquadFilter();
      delay.delayTime.value=ms;trim.gain.value=amount;dull.frequency.value=3900;
      bus.connect(delay).connect(dull).connect(trim).connect(ctx.destination);
    }
  }
  function unlock(){
    if(gone||unavailable||!level())return;
    try{
      if(!ctx){
        const Audio=globalThis.AudioContext||globalThis.webkitAudioContext;
        if(!Audio){unavailable=true;return;}
        ctx=new Audio({latencyHint:'interactive'});
      }
      if(!bus)build();
      if(!context&&ctx.state!=='running')ctx.resume().catch(()=>{});
    }catch{unavailable=true;}
  }
  function buffer(key){
    if(buffers.has(key))return buffers.get(key);
    const text=atob(samples[key]);
    const b=ctx.createBuffer(1,text.length/2,24000),v=b.getChannelData(0);
    for(let i=0;i<v.length;i++){
      const u=text.charCodeAt(2*i)+256*text.charCodeAt(2*i+1);
      v[i]=(u>=32768?u-65536:u)/32768;
    }
    buffers.set(key,b);return b;
  }
  function stop(group){
    if(!bus)return;
    const now=ctx.currentTime;
    for(const v of voices){
      if(group&&group!==v.group)continue;
      v.gain.gain.cancelScheduledValues(now);
      v.gain.gain.setTargetAtTime(0,now,.006);
      v.src.stop(now+.035);
    }
  }
  function sound(group,key,vol,rate=1,x=0,end=x,wait=0){
    if(!bus||gone||unavailable||!level()||(!context&&ctx.state!=='running'&&ctx.currentTime>0))return;
    const t=ctx.currentTime+wait,src=ctx.createBufferSource(),gain=ctx.createGain();
    src.buffer=buffer(key);src.playbackRate.value=rate*(.967+random()*.066);
    gain.gain.value=vol*(.94+.12*random());
    src.connect(gain);
    if(ctx.createStereoPanner){
      const pan=ctx.createStereoPanner();
      pan.pan.setValueAtTime(x,t);
      pan.pan.linearRampToValueAtTime(end,t+src.buffer.duration/src.playbackRate.value);
      gain.connect(pan).connect(bus);
    }else gain.connect(bus);
    const v={group,src,gain};voices.add(v);
    src.onended=()=>{voices.delete(v);src.disconnect();gain.disconnect();};
    src.start(t);
  }
  function cover(close,instant=false){
    unlock();stop('case');
    const side=close?-.29:.29;
    sound('case',close?'fibre':'hinge',close?.12:.20,close?.74:.82,side);
    if(!instant){
      sound('case','leather',.115,close?.82:.72,side,-side,.045);
      sound('case','fibre',.071,.83,0,-side,.29);
    }
  }
  function contact(close,instant=false){
    const side=close?.22:-.26;
    const delay=instant?.105:0;
    sound('case',close?'close':'board',close?.72:.43,close?.88:.8,side,side,delay);
    sound('case',close?'board':'flick',close?.23:.095,close?.69:.85,side*.64,0,delay+.012);
  }
  function ribbon(add,side=0){
    unlock();stop('tag');
    sound('tag',add?'satin':'swish',add?.174:.132,add?1.12:1.3,side*.34,side*.23);
    sound('tag','fibre',add?.036:.047,add?1.19:1.05,side*.27,side*.34,.02);
    if(add)sound('tag','tap',.084,.98,side*.27,side*.27,.214);
  }
  function begin(dir){
    if(!context&&ctx?.state!=='running')unlock();
    const variant=previous<0?Math.floor(random()*3):(previous+1+Math.floor(random()*2))%3;
    previous=variant;
    sheet={dir,variant,pos:0,last:ctx?.currentTime||0,lastRub:-1,travel:0,bent:false,lifted:false};
  }
  function move(t,dragging=false){
    const a=sheet;if(!a)return;
    const delta=t-a.pos,now=ctx?.currentTime||0;
    const speed=clamp(Math.abs(delta)/Math.max(.016,now-a.last)/2.2);
    const x=(1-2*t)*a.dir*.35;
    a.travel+=Math.abs(delta);a.last=now;a.pos=t;
    if(!a.lifted&&t>.012){
      sound('paper','flick',.095+.08*speed,.82+.19*speed,.32*a.dir,x);
      a.lifted=true;a.lastRub=now;
    }
    if(!a.bent&&t>=.285){
      a.bent=true;a.lastRub=now;
      sound('paper',['turnA','turnB','turnC'][a.variant],[.59,.48,.49][a.variant],
        [.935,.93,.775][a.variant]*(.88+.17*speed),a.dir*.24,-a.dir*.34);
      if(a.variant===2)sound('paper','fibre',.162,.81,0,-.28*a.dir,.145);
      sound('paper','satin',.092,.89,.2*a.dir,-.32*a.dir,.012);
    }else if(dragging&&a.travel>.038&&now-a.lastRub>.131&&Math.abs(delta)>.001){
      sound('paper',random()<.5?'fibre':'flick',.044+.082*speed,.75+.4*speed,x,x-.06*a.dir);
      a.lastRub=now;a.travel=0;
    }
  }
  function finish(commit,instant=false){
    const a=sheet;if(!a)return;
    sheet=null;
    if(commit){
      if(!a.bent)sound('paper',['turnA','turnB','turnC'][a.variant],.42,1.07,.29*a.dir,-.29*a.dir);
      sound('paper','tap',a.variant===0?.145:.225,.78,-.32*a.dir,-.28*a.dir,instant?.278:0);
    }else if(a.lifted){
      stop('paper');
      sound('paper','fibre',.097,1.08,0,.27*a.dir);
    }
  }
  function settings(){return {muted,volume};}
  function configure(options){
    if(Number.isFinite(options.volume))volume=clamp(options.volume);
    if(typeof options.muted==='boolean')muted=options.muted;
    if(!level())stop();
    if(bus)bus.gain.setTargetAtTime(level(),ctx.currentTime,.012);
    return settings();
  }
  return {unlock,cover,contact,ribbon,begin,move,finish,configure,settings,
    cancel(){if(sheet)stop('paper');sheet=null;},
    quiet(){stop();},
    destroy(){gone=true;stop();buffers.clear();if(ctx&&!context)ctx.close().catch(()=>{});}
  };
}
