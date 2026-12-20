import * as THREE from 'three';
import { createAnimatronicFoxHeadModel, createAnimatronicFoxHeadLookDevLights, createAnimatronicFoxHeadEnvironment } from '../src/createObjectModel';
(window as any).run = (yaw:number,pitch:number,zoom:number,tx=0,ty=0)=>{
  const c=document.getElementById('c') as HTMLCanvasElement;
  const r=new THREE.WebGLRenderer({canvas:c,antialias:true,preserveDrawingBuffer:true});
  r.setSize(736,736); r.setClearColor(0xffffff); r.toneMapping=THREE.ACESFilmicToneMapping; r.shadowMap.enabled=true;
  const s=new THREE.Scene(); s.background=new THREE.Color(0xffffff);
  s.environment=createAnimatronicFoxHeadEnvironment(r); r.shadowMap.enabled=true; const m=createAnimatronicFoxHeadModel(); s.add(m);
  const l:any=createAnimatronicFoxHeadLookDevLights('reference'); s.add(l);
  const b=new THREE.Box3().setFromObject(m); const ctr=b.getCenter(new THREE.Vector3()); const sz=b.getSize(new THREE.Vector3()).length();
  const cam=new THREE.PerspectiveCamera(30,1,0.1,100);
  const d=sz*1.3/zoom, y=yaw*Math.PI/180, p=pitch*Math.PI/180;
  const t=ctr.clone().add(new THREE.Vector3(tx,ty,0));
  cam.position.set(t.x+d*Math.sin(y)*Math.cos(p),t.y+d*Math.sin(p),t.z+d*Math.cos(y)*Math.cos(p)); cam.lookAt(t);
  r.render(s,cam); return {size:b.getSize(new THREE.Vector3()).toArray(), lightsType:typeof l};
};
