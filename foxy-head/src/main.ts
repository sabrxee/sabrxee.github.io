import * as THREE from 'three';
import { createFoxyHeadModel, createFoxyHeadLookDevLights, createFoxyHeadEnvironment, configureFoxyHeadRenderer } from './createObjectModel';
const W=736,H=1000;
const r=new THREE.WebGLRenderer({antialias:true,preserveDrawingBuffer:true});
r.setSize(W,H);r.setPixelRatio(1);configureFoxyHeadRenderer(r);document.body.style.margin='0';document.body.appendChild(r.domElement);
const scene=new THREE.Scene();scene.background=new THREE.Color('#ece9e0');
const g=createFoxyHeadModel();scene.add(g);
try{const l:any=createFoxyHeadLookDevLights(scene as any);if(l&&l.isObject3D)scene.add(l);}catch(e){console.warn(e)}
try{scene.environment=createFoxyHeadEnvironment(r)}catch(e){}
const cam=new THREE.PerspectiveCamera(30,W/H,.1,200);
const box=new THREE.Box3().setFromObject(g);const c=box.getCenter(new THREE.Vector3());const sz=box.getSize(new THREE.Vector3());
(window as any).__box=[sz.x,sz.y,sz.z];
async function setCamera(s:any){const az=(s.azimuthDegrees??0)*Math.PI/180,el=(s.elevationDegrees??0)*Math.PI/180;
 const d=(s.distance??Math.max(sz.x,sz.y,sz.z)*2.4);const t=s.target?new THREE.Vector3(...s.target):c;
 cam.fov=s.fov??30;cam.position.set(t.x+d*Math.sin(az)*Math.cos(el),t.y+d*Math.sin(el),t.z+d*Math.cos(az)*Math.cos(el));cam.lookAt(t);cam.updateProjectionMatrix();
 if(s.fit){const rb=s.fit;for(let it=0;it<6;it++){cam.updateMatrixWorld(true);const v=new THREE.Vector3();let x0=1e9,x1=-1e9,y0=1e9,y1=-1e9;
  g.updateMatrixWorld(true);g.traverse((o:any)=>{if(o.isMesh&&o.visible){const pa=o.geometry.attributes.position;for(let i=0;i<pa.count;i+=3){v.fromBufferAttribute(pa,i).applyMatrix4(o.matrixWorld).project(cam);x0=Math.min(x0,v.x);x1=Math.max(x1,v.x);y0=Math.min(y0,v.y);y1=Math.max(y1,v.y);}}});
  const px0=(x0+1)/2*W,px1=(x1+1)/2*W,py0=(1-y1)/2*H,py1=(1-y0)/2*H;
  const k=((px1-px0)/(rb[2]-rb[0])+(py1-py0)/(rb[3]-rb[1]))/2;
  const dx=((rb[0]+rb[2])/2-(px0+px1)/2)/W*2,dy=-(((rb[1]+rb[3])/2)-(py0+py1)/2)/H*2;
  const dist=cam.position.distanceTo(t)*k;const right=new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld,0),up=new THREE.Vector3().setFromMatrixColumn(cam.matrixWorld,1);
  const hh=Math.tan(cam.fov*Math.PI/360)*cam.position.distanceTo(t);
  t.addScaledVector(right,-dx*hh*cam.aspect*1).addScaledVector(up,-dy*hh);
  const dir=cam.position.clone().sub(t).normalize();cam.position.copy(t).addScaledVector(dir,dist);cam.lookAt(t);cam.updateProjectionMatrix();}}
 r.render(scene,cam);}
(window as any).__IMG2THREEJS_CAPTURE__={setCamera,capturePass:async()=>({ok:true})};
setCamera({azimuthDegrees:40,elevationDegrees:18});
(window as any).__IMG2THREEJS_READY__=true;
