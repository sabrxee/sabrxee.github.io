const {chromium}=require('playwright');
(async()=>{const b=await chromium.launch({args:['--use-gl=swiftshader','--enable-unsafe-swiftshader']});const p=await b.newPage({viewport:{width:736,height:736}});
p.on('pageerror',e=>console.log('ERR',e.message));p.on('console',m=>m.type()=='error'&&console.log('C',m.text()));
await p.goto('http://localhost:8765/index.html');
const views={front:[0,0,1],threeq:[-20,5,1],side:[-90,0,1],top:[0,80,1],back:[180,0,1],close_face:[-20,5,2.2,0.2,0],close_mouth:[-20,0,2.2,0,-0.4]};
for(const [n,v] of Object.entries(views)){const r=await p.evaluate(a=>window.run(...a),v);await p.locator('#c').screenshot({path:`v_${n}.png`});console.log(n,JSON.stringify(r));}
await b.close();})();
