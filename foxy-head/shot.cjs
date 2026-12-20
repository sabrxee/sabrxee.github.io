const {chromium}=require('playwright');
(async()=>{const b=await chromium.launch({args:['--use-gl=swiftshader','--enable-unsafe-swiftshader']});const p=await b.newPage({viewport:{width:736,height:1000}});
p.on('console',m=>console.log('C:',m.text()));p.on('pageerror',e=>console.log('E:',e.message));
await p.goto('http://localhost:8765/index.html');await p.waitForFunction('window.__IMG2THREEJS_READY__',null,{timeout:30000});
console.log(await p.evaluate('window.__box'));
const views=JSON.parse(process.argv[2]);
for(const [n,s] of Object.entries(views)){await p.evaluate(s=>window.__IMG2THREEJS_CAPTURE__.setCamera(s),s);await p.screenshot({path:'renders/'+n+'.png'});}
await b.close()})();
