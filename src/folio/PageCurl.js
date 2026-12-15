import * as T from './vendor/three.module.min.js';

// All distances are in page widths. Coordinates start at the centre of the binding.
const H=208/148, B=H/2, PI=Math.PI;
const clamp=(a,l=0,h=1)=>Math.max(l,Math.min(h,a));
const ease=t=>t*t*(3-2*t);

// Solve s - R sin(s/R) = displacement. After the semicircle the leaf
// runs back along the other face. The map preserves lengths along the paper.
function lengthAtPull(d,r){
  if(d>=PI*r)return (d+PI*r)*.5;
  let a=0,b=PI;
  for(let i=0;i<13;i++){
    const m=(a+b)*.5;
    if(m-Math.sin(m)<d/r)a=m;else b=m;
  }
  return r*(a+b)*.5;
}
export function foldAt(t,grip,tilt=.19){
  const {x,y,dy}=grip;
  const dx=2*x*t;
  const wave=Math.max(0,Math.sin(PI*t));
  const r=Math.min(.135*Math.pow(wave,.72)+.012*Math.min(1,wave*10),.605*x*(1-t));
  if(t<=0||t>=1)return {nx:1,ny:0,k:1-t,r:0,extent:1};
  // A small inward bias makes the gripped corner lead even on a horizontal pull.
  const lift=2*r;
  let angle=clamp(Math.atan2(dy-tilt*lift,dx+.003)+.375*y/B*Math.exp(-3.9*t-11*Math.abs(dy)),-.97,.97);
  let nx,ny,k,extent;
  function position(a){
    nx=Math.cos(a);ny=Math.sin(a);extent=nx+Math.abs(ny)*B;
    const s=lengthAtPull(dx/nx,r);
    const at=nx*x+ny*y-s;
    const travel=ease(clamp(t/(.026+.16*(1-x))));
    k=at+(extent-nx*x-ny*y)*(1-travel);
    return k>=Math.abs(ny)*B;
  }
  // Clamp the axis against the bound edge, not against the viewport.
  if(!position(angle)){
    let a=0,b=1;
    for(let i=0;i<11;i++){
      const m=(a+b)*.5;
      if(position(angle*m))a=m;else b=m;
    }
    position(angle*a);
  }
  return {nx,ny,k,r,extent};
}

export function makeLeaf(front,back){
  const cols=96, rows=52;
  const grid=new T.PlaneGeometry(1,1,cols,rows);
  const uv=grid.attributes.uv;
  // glTF UVs are top-down. Opposite windings expose the corresponding printed side.
  for(let i=0;i<uv.count;i++)uv.setY(i,1-uv.getY(i));
  const other=grid.clone(),index=other.index.array;
  for(let i=0;i<index.length;i+=3){const a=index[i];index[i]=index[i+2];index[i+2]=a;}
  for(let i=0;i<uv.count;i++)other.attributes.uv.setX(i,1-uv.getX(i));
  const pos=grid.attributes.position;
  pos.setUsage(T.DynamicDrawUsage);
  other.setAttribute('position',pos);
  const colors=new T.BufferAttribute(new Float32Array(uv.count*3),3).setUsage(T.DynamicDrawUsage);
  for(const [mesh,geo] of [[front,grid],[back,other]]){
    mesh.geometry.dispose();mesh.geometry=geo;
    mesh.morphTargetInfluences=undefined;mesh.morphTargetDictionary=undefined;
    geo.setAttribute('color',colors);mesh.material.vertexColors=true;
    geo.attributes.normal.setUsage(T.DynamicDrawUsage);
  }
  const axis=new T.Vector4(),light=new T.Vector4();
  const shadow=new T.Mesh(new T.PlaneGeometry(.296,.208),new T.ShaderMaterial({
    transparent:true,depthWrite:false,uniforms:{axis:{value:axis},light:{value:light}},
    vertexShader:'varying vec2 v;void main(){v=uv;gl_Position=projectionMatrix*modelViewMatrix*vec4(position,1.0);}',
    fragmentShader:`varying vec2 v;uniform vec4 axis,light;
    void main(){
      vec2 xy=vec2((2.*v.x-1.)*light.x+light.y,(.5-v.y)*1.405405);
      float q=dot(axis.xy,xy)-axis.z;
      float w=max(.008,axis.w);
      float under=exp(-abs(q-w)*1.8/w);
      vec2 original=xy+axis.xy*(3.141593*w-2.*q);
      vec2 over=max(abs(original-vec2(.5,0.))-vec2(.50,.7027),vec2(0.));
      float falloff=exp(-length(over)*4./w)*smoothstep(w*1.1,w*2.,2.*w-q);
      gl_FragColor=vec4(.095,.045,.012,light.z*(.27*under+.19*falloff));
    }`
  }));
  shadow.rotation.x=-PI/2;shadow.position.y=.0326;
  const normal=grid.attributes.normal,opposite=other.attributes.normal;
  function update(turn,balance,one){
    const {t,dir,grip}=turn;
    const {nx,ny,k,r}=foldAt(t,grip,.226),offset=one&&dir<0?1:0;
    axis.set(nx,ny,k,r);light.set(dir,offset,clamp(12*r),0);
    for(let i=0;i<uv.count;i++){
      const u=uv.getX(i),v=(uv.getY(i)-.5)*H;
      const s=nx*u+ny*v-k;
      let d=0,lift=0;
      if(s>0){
        if(s>=PI*r){d=2*s-PI*r;lift=2*r;}
        else{const a=s/r;d=s-r*Math.sin(a);lift=r*(1-Math.cos(a));}
      }
      const x=offset+dir*(u-nx*d),y=v-ny*d,dist=Math.min(1,Math.abs(x));
      // Keep clearance above both page stacks even when their thicknesses differ.
      const crown=3.6*(1-Math.exp(-14*dist))*(1-Math.pow(dist,1.3));
      const rise=(x<0?1:-1)*balance*11.6*(1-Math.exp(-6*dist));
      const z=.01726+.001*(crown+rise)+.148*lift;
      pos.setXYZ(i,x*.148,z,y*.148);
      const c=1-(.39*Math.exp(-32*dist)+.085*Math.exp(-8*dist))*Math.max(0,1-14*lift)-.045*u*u;
      colors.setXYZ(i,c,c*c*.08+c*.92,c*c*.21+c*.79);
    }
    pos.needsUpdate=colors.needsUpdate=true;
    grid.computeVertexNormals();
    for(let i=0;i<normal.array.length;i++)opposite.array[i]=-normal.array[i];
    opposite.needsUpdate=true;
  }
  return {shadow,update};
}

// Canvas uses the same cylinder as WebGL. Rotate the print into the fold's
// coordinate system once, then project only the strips that lie on the bend.
export function makeCanvasLeaf(){
  const tex=document.createElement('canvas'),p=tex.getContext('2d');
  return (g,w,h,turn,f,one)=>{
    const {dir,t,grip,imgs}=turn;
    const {nx,ny,k,r,extent}=foldAt(t,grip,.18);
    const angle=Math.atan2(ny,nx),off=one&&dir<0?1:0;
    const start=one||dir>0?1-f:f;
    const y0=-(.004+.0135*(start+(1-2*start)*t))*h;
    const side=Math.ceil(w*1.735),scale=Math.min(1,960/side),dim=Math.ceil(side*scale),unit=w*scale;
    if(tex.width!==dim)tex.width=tex.height=dim;
    const qmin=-B*Math.abs(ny),bmin=-B*nx-Math.max(0,ny);
    g.save();
    if(one){g.beginPath();g.rect(0,-h*.55,1.05*w,h*1.1);g.clip();}
    g.translate(off*w,y0);g.scale(dir,1);g.rotate(angle);
    function texture(reverse){
      p.setTransform(1,0,0,1,0,0);p.clearRect(0,0,dim,dim);
      p.setTransform(unit,0,0,unit,-qmin*unit,-bmin*unit);
      p.rotate(-angle);
      const mirrored=reverse!==(dir<0);
      p.save();
      if(mirrored){p.translate(1,0);p.scale(-1,1);}
      p.drawImage(imgs[mirrored?3:2].img,0,-B,1,H);
      p.restore();
      const inner=one&&dir<0?1:0;
      const seam=p.createLinearGradient(inner,0,inner?1-.112:.112,0);
      seam.addColorStop(0,'#3f1c046b');seam.addColorStop(1,'#4b290100');
      p.fillStyle=seam;p.fillRect(0,-B,1,H);
    }
    const project=s=>{
      const a=r?Math.min(PI,s/r):PI;
      const z=r*(1-Math.cos(a)),q=k+r*Math.sin(a)-Math.max(0,s-PI*r);
      return [(q-.18*z*ny)*w,(bmin-.18*z*nx)*w];
    };
    function strip(a,b){
      const [x1,y1]=project(a),[x2,y2]=project(b),dx=x2-x1;
      if(Math.abs(dx)<.04)return;
      const sx=(k+a-qmin)*unit,sw=(b-a)*unit;
      g.save();g.translate(x1,y1);g.transform(Math.sign(dx),(y2-y1)/Math.abs(dx),0,1,0,0);
      g.drawImage(tex,sx,0,sw,dim,0,0,Math.abs(dx)+.76,dim/scale);
      g.restore();
    }
    // A soft cast shadow follows the outside of the bend.
    if(r>.001){
      g.save();g.rotate(-angle);g.beginPath();g.rect(one?0:-w,-h*.50,one?w:2*w,h);g.clip();g.rotate(angle);
      const grad=g.createLinearGradient((k-r)*w,0,(k+2.6*r)*w,0);
      grad.addColorStop(0,'#32160400');grad.addColorStop(.56,'#32160459');grad.addColorStop(1,'#32160400');
      g.fillStyle=grad;g.fillRect((k-r)*w,-2*h,3.6*r*w,4*h);g.restore();
    }
    texture(false);
    if(k>qmin)g.drawImage(tex,0,0,(k-qmin)*unit,dim,qmin*w,bmin*w,(k-qmin)*w+.6,dim/scale);
    const max=extent-k,split=(PI/2-Math.atan(.18*ny))*r;
    for(let face=0;face<2;face++){
      const a=face?split:0,b=Math.min(max,face?PI*r:split);
      if(face&&max>split)texture(true);
      const count=Math.max(2,Math.ceil(Math.min(18,(b-a)*w/5)));
      if(b>a)for(let j=0;j<count;j++)strip(a+(b-a)*j/count,a+(b-a)*(j+1)/count);
      if(face&&max>PI*r)strip(PI*r,max);
    }
    // Narrow specular highlight and diffuse shade, clipped to the page silhouette.
    if(r>.002){
      const left=k*w,right=project(Math.min(max,split))[0];
      if(right>left+.01){
        const grad=g.createLinearGradient(left,0,right,0);
        grad.addColorStop(0,'#4a1e0000');grad.addColorStop(.46,'#fff6c944');grad.addColorStop(1,'#45160178');
        g.save();g.beginPath();
        for(let j=0;j<=24;j++){
          const q=k+(right/w-k)*j/24;
          const y=ny>0?Math.min((nx*q)/ny,(B-ny*q)/nx):ny<0?Math.min((nx*q-1)/ny,(B-ny*q)/nx):B;
          g.lineTo(q*w,y*w);
        }
        for(let j=24;j>=0;j--){
          const q=k+(right/w-k)*j/24;
          const y=ny>0?Math.max((nx*q-1)/ny,(-B-ny*q)/nx):ny<0?Math.max(nx*q/ny,(-B-ny*q)/nx):-B;
          g.lineTo(q*w,y*w);
        }
        g.clip();g.fillStyle=grad;g.fillRect(left,-2*h,right-left,4*h);g.restore();
      }
    }
    g.restore();
  };
}

