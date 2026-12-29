// Frontend security regression test for online-only access and direct-to-server writes.
// Uses synthetic data and a mocked API; it never contacts the real farm backend.
const {JSDOM,VirtualConsole}=require('jsdom');
const fs=require('fs'),path=require('path'),assert=require('assert');
const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const errors=[],calls=[],confirmMessages=[];let networkDown=false;
const remote={records:[],packing:[],dept:[],store:[],agronomy_instructions:[],config:null};
function makeDom(saved={},backend=false){
 const vc=new VirtualConsole();vc.on('jsdomError',e=>errors.push(e.message));vc.on('error',e=>errors.push(String(e)));
 return new JSDOM(html,{url:'https://tracker.test/',runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
  if(backend){w.VFF_SUPABASE_URL='https://mock-project.supabase.co';w.VFF_SUPABASE_ANON_KEY='test-public-anon-key';}
  w.scrollTo=()=>{};w.HTMLElement.prototype.scrollIntoView=()=>{};w.confirm=message=>{confirmMessages.push(String(message));return true;};w.prompt=()=>null;w.alert=()=>{};w.print=()=>{};w.open=()=>{};w.TextEncoder=global.TextEncoder;w.TextDecoder=global.TextDecoder;
  w.fetch=async(url,init={})=>{const rawPath=new URL(String(url),w.location.href).pathname,marker='/functions/v1/vff-api',p=rawPath.includes(marker)?rawPath.slice(rawPath.indexOf(marker)+marker.length)||'/':rawPath,method=init.method||'GET';calls.push({path:p,method,body:init.body||''});if(!backend||networkDown)throw new TypeError('mock Supabase unreachable');let data={ok:true};
   if(p==='/api/public/farms')data=[{id:'farm-vff',code:'VFF',name:'Synthetic Test Farm'}];
   else if(p==='/api/auth/login')data={token:'synthetic-token',active_farm_id:'farm-vff',user:{username:'tester',name:'Test User',role:'superadmin',is_superadmin:true},farms:[{id:'farm-vff',code:'VFF',name:'Synthetic Test Farm'}],allowed_areas:null,allowed_polyhouses:null};
   else if(p==='/api/snapshot')data={role:'superadmin',allowed_areas:null,allowed_polyhouses:null,...remote,farms:[{id:'farm-vff',code:'VFF',name:'Synthetic Test Farm'}],users:[],server_time:'2031-04-05T00:00:00Z'};
   else if(p==='/api/daily-records/sync'&&method==='POST'){remote.records.push(...JSON.parse(init.body));data={saved:1};}
   else if(p==='/api/packing-reports/sync'&&method==='POST'){remote.packing.push(...JSON.parse(init.body));data={saved:1};}
   else if(p==='/api/department-attendance/sync'&&method==='POST'){remote.dept.push(...JSON.parse(init.body));data={saved:1};}
   else if(p==='/api/store-transactions/sync'&&method==='POST'){remote.store.push(...JSON.parse(init.body));data={saved:1};}
   else if(p==='/api/agronomy-instructions'&&method==='POST'){remote.agronomy_instructions.push(JSON.parse(init.body));data={created:[],count:1};}
   else if(p==='/api/agronomy-instructions')data=remote.agronomy_instructions;
   else if(p==='/api/config'&&method==='PUT'){remote.config=JSON.parse(init.body);data={ok:true};}
   else if(p==='/api/admin/farm-data'&&method==='DELETE'){const deleted=remote.records.length+remote.packing.length+remote.dept.length+remote.store.length+remote.agronomy_instructions.length;for(const key of Object.keys(remote))if(Array.isArray(remote[key]))remote[key]=[];data={deleted,farm:{name:'Synthetic Test Farm'}};}
   return {ok:true,status:200,json:async()=>data};};
  w.URL.createObjectURL=()=> 'blob:synthetic-test';w.URL.revokeObjectURL=()=>{};w.HTMLAnchorElement.prototype.click=function(){};
  for(const [k,v] of Object.entries(saved))w.localStorage.setItem(k,v);
 }});
}
const tick=ms=>new Promise(r=>setTimeout(r,ms));
const click=(d,id)=>{const e=d.getElementById(id);assert(e,`missing #${id}`);e.click();return e;};
const set=(w,d,id,value)=>{const e=d.getElementById(id);assert(e,`missing #${id}`);e.value=value;e.dispatchEvent(new w.Event('input',{bubbles:true}));e.dispatchEvent(new w.Event('change',{bubbles:true}));return e;};
(async()=>{
 const legacy={records:[{id:'legacy-secret-row',date:'2031-01-01',polyhouse:'PH1'}]};
 let dom=makeDom({'vff_rebuild_v1':JSON.stringify(legacy),'vff_sync_queue':JSON.stringify({daily:{legacy:legacy.records[0]}}),'vff_pending_sync':'1'},false),w=dom.window,d=w.document;
 await tick(30);
 assert.equal(d.getElementById('app').style.display,'none','app is not exposed without backend');
 assert.equal(d.getElementById('apiSetupPanel').open,false,'manual server configuration stays collapsed');
 assert.equal(d.getElementById('apiSetupSummary').textContent,'Supabase · setup required','login page uses a compact Supabase settings control');
 assert.equal(d.getElementById('offlineDemoBtn'),null,'offline/demo sign-in removed');
 assert(!Object.keys(w.localStorage).map(k=>w.localStorage.getItem(k)).join(' ').includes('admin123'),'default demo passwords are not stored');
 assert.equal(d.getElementById('legacyDataNotice').hidden,false,'legacy storage is disclosed');
 assert.equal(d.getElementById('exportLegacyData').hidden,false,'legacy data export is offered');
 assert.equal(d.getElementById('exportLegacyData').nextElementSibling.textContent,'Clear legacy local records and queues');
 assert.equal(w.localStorage.getItem('vff_rebuild_v1'),JSON.stringify(legacy),'legacy data retained until user action');
 dom.window.close();
 // Backend-backed successful sign-in, server snapshot, and direct write with no local queue.
 remote.records=[];calls.length=0;networkDown=false;
 dom=makeDom({},true);w=dom.window;d=w.document;await tick(40);
 set(w,d,'loginUser','tester');set(w,d,'loginPass','correct-horse');click(d,'loginBtn');await tick(80);
 assert.equal(d.getElementById('app').style.display,'block','backend login plus server snapshot opens app');
 assert(calls.some(x=>x.path==='/api/auth/login'&&x.method==='POST'),'credentials checked by backend login endpoint');
 assert(calls.some(x=>x.path==='/api/snapshot'),'authorized server snapshot required before app opens');
 assert.equal(w.localStorage.getItem('vff_rebuild_v1'),null,'server records not persisted to local storage');
 assert.equal(w.localStorage.getItem('vff_sync_queue'),null,'no local queued uploads');
 // Direct server write for an online edit.
 const day='2031-04-05';d.querySelector('#tabNav [data-tab="ph"]').click();
 const phCard=d.querySelector('#phChips .ph-section-card');assert(phCard,'polyhouse selector renders');phCard.click();
 set(w,d,'phDate',day);const variety=d.querySelector('#varietyRows select');assert(variety);variety.value='Red';variety.dispatchEvent(new w.Event('change',{bubbles:true}));
 const qty=d.querySelector('#varietyRows input');qty.value='88';qty.dispatchEvent(new w.Event('input',{bubbles:true}));click(d,'saveRecord');await tick(50);
 assert(remote.records.some(x=>x.id===`${day}-PH1`&&x.production.Red===88),'edit reaches backend directly');
 assert(calls.some(x=>x.path==='/api/daily-records/sync'&&x.method==='POST'),'direct backend write endpoint used');
 assert.equal(w.localStorage.getItem('vff_sync_queue'),null,'successful edit never enters local queue');
 assert.equal(w.localStorage.getItem('vff_rebuild_v1'),null,'successful edit never persists farm data locally');
 // Superadmin-only danger zone requires two distinct confirmations and clears the selected farm via API.
 await tick(50);click(d,'settingsBtn');click(d,'tab-settings-data');click(d,'clearFarmData');await tick(60);
 assert.equal(confirmMessages.length,2,'two warning dialogs are required');
 assert(/WARNING 1 OF 2/.test(confirmMessages[0])&&/FINAL WARNING 2 OF 2/.test(confirmMessages[1]),'both dialogs clearly warn before deletion');
 assert(calls.some(x=>x.path==='/api/admin/farm-data'&&x.method==='DELETE'),'clear action calls the protected server endpoint');
 assert.equal(remote.records.length,0,'server operational rows cleared');
 // A disconnect closes the session and a failed backend login cannot fall back to cached credentials.
 networkDown=true;Object.defineProperty(w.navigator,'onLine',{configurable:true,value:false});w.dispatchEvent(new w.Event('offline'));await tick(20);
 assert.equal(d.getElementById('app').style.display,'none','disconnection closes the app');
 set(w,d,'loginUser','admin');set(w,d,'loginPass','admin123');click(d,'loginBtn');await tick(50);
 assert.equal(d.getElementById('app').style.display,'none','unreachable backend fails closed');
 assert(/unreachable|server|sign in/i.test(d.getElementById('loginError').textContent),'explains backend verification failure');
 assert.equal(w.localStorage.getItem('vff_sync_queue'),null,'no offline edits are queued on disconnect');
 // Runtime/accessibility sanity and share-link API configuration remain intact.
 const ids=[...d.querySelectorAll('button,input,select,textarea')].map(e=>e.id).filter(Boolean),duplicates=[...new Set(ids)].filter(id=>d.querySelectorAll(`[id="${id}"]`).length>1);assert.equal(duplicates.length,0,`duplicate IDs: ${duplicates.join(', ')}`);
 dom.window.close();
 const share=makeDom({},false);await tick(20);assert.equal(share.window.localStorage.getItem('vff_supabase_url'),null);assert.equal(share.window.localStorage.getItem('vff_supabase_anon_key'),null);share.window.close();
 assert.equal(errors.length,0,`DOM runtime errors: ${errors.join(' | ')}`);
 console.log(JSON.stringify({result:'PASS',checks:['backend-required sign-in','legacy local data preserved/exportable, not loaded','demo/offline auth removed','server snapshot required','direct server writes','no local record persistence','no offline queue/replay','Superadmin clear requires two warnings','disconnect fails closed'],mockedRequests:calls.length,duplicateControlIds:duplicates.length,syntheticDataOnly:true,jsdomErrors:errors.length},null,2));
 process.exit(0);
})().catch(e=>{console.error(e.stack||e);process.exit(1);});
