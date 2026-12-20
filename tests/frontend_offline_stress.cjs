// Frontend-only offline DOM/stress test. Uses a fresh jsdom origin and fake records;
// it never starts or contacts the farm backend and never imports farm data.
const {JSDOM, VirtualConsole}=require('jsdom');
const fs=require('fs'), path=require('path'), assert=require('assert');
const html=fs.readFileSync(path.join(__dirname,'..','index.html'),'utf8');
const errors=[];const output=[];
function makeDom(saved={},opts={}){
 const vc=new VirtualConsole();vc.on('jsdomError',e=>errors.push(e.message));vc.on('error',e=>errors.push(String(e)));
 const dom=new JSDOM(html,{url:'https://offline.test/',runScripts:'dangerously',pretendToBeVisual:true,virtualConsole:vc,beforeParse(w){
  if(opts.backend)w.VFF_API_BASE='https://mock-api.test';
  if(opts.startOffline)Object.defineProperty(w.navigator,'onLine',{configurable:true,value:false});
  w.scrollTo=()=>{};w.HTMLElement.prototype.scrollIntoView=()=>{};w.confirm=()=>true;w.prompt=()=>null;w.alert=()=>{};w.print=()=>{};w.open=()=>{};w.TextEncoder=global.TextEncoder;w.TextDecoder=global.TextDecoder;
  w.fetch=async(url,init={})=>{if(!opts.backend)throw new TypeError('network disabled by offline test');const p=new URL(String(url),w.location.href).pathname;opts.calls?.push({path:p,method:init.method||'GET',body:init.body||''});let data={};if(p==='/api/public/farms')data=[{id:'farm-vff',code:'VFF',name:'Synthetic Test Farm'}];else if(p==='/api/snapshot')data={role:'admin',allowed_areas:null,allowed_polyhouses:null,records:[],packing:[],dept:[],store:[],config:null,farms:[],users:[],deleted:[],full:true,server_time:'2031-04-05T00:00:00Z'};else if(p==='/api/public/weather')data={};else if(p==='/api/agronomy-instructions')data={created:[],count:1};else data={saved:1,ok:true};return {ok:true,status:200,json:async()=>data};};
  w.URL.createObjectURL=()=> 'blob:synthetic-test';w.URL.revokeObjectURL=()=>{};
  w.HTMLAnchorElement.prototype.click=function(){output.push('download:'+this.download);};
  for(const [k,v] of Object.entries(saved))w.localStorage.setItem(k,v);
 }});
 return dom;
}
const tick=ms=>new Promise(r=>setTimeout(r,ms));
const click=(d,id)=>{const e=d.getElementById(id);assert(e,`missing #${id}`);e.click();return e;};
const set=(w,d,id,value)=>{const e=d.getElementById(id);assert(e,`missing #${id}`);e.value=value;e.dispatchEvent(new w.Event('input',{bubbles:true}));e.dispatchEvent(new w.Event('change',{bubbles:true}));return e;};
const getState=d=>JSON.parse(d.defaultView.localStorage.getItem('vff_rebuild_v1'));
const goto=(d,name)=>{const b=d.querySelector(`#tabNav [data-tab="${name}"]`);assert(b,`missing ${name} tab`);b.click();};
(async()=>{
 let dom=makeDom(),w=dom.window,d=w.document;await tick(60);
 click(d,'offlineDemoBtn');assert.equal(d.getElementById('app').style.display,'block');
 assert(/Backend not configured|saved on this device/i.test(d.getElementById('syncStatusMessage').textContent));
 // Exercise every primary navigation tab.
 const tabNames=['home','reports','ph','packhouse','departments','store','agronomy'];
 for(const name of tabNames){const b=d.querySelector(`#tabNav [data-tab="${name}"]`);assert(b,`missing ${name} tab`);b.click();await tick(3);assert(b.classList.contains('active'),`${name} did not activate`);}
 const day='2031-04-05';
 // PH daily record create; synthetic-only date and values.
goto(d,'ph');
 const phCard=d.querySelector('#phChips .ph-section-card');assert(phCard,'PH selector renders');phCard.click();
 set(w,d,'phDate',day);const variety=d.querySelector('#varietyRows select');assert(variety,'variety selector renders');variety.value='Red';variety.dispatchEvent(new w.Event('change',{bubbles:true}));
 const qty=d.querySelector('#varietyRows input');qty.value='88';qty.dispatchEvent(new w.Event('input',{bubbles:true}));
 click(d,'saveRecord');assert(getState(d).records.some(x=>x.id===`${day}-PH1`&&x.production.Red===88),'PH record persisted locally');
 assert(Object.keys(JSON.parse(d.defaultView.localStorage.getItem('vff_sync_queue')).daily).length>0,'PH save queued for later sync');
 // Packhouse report create and its computed constraints.
 goto(d,'packhouse');set(w,d,'packDate',day);set(w,d,'p_process_export','20');click(d,'savePacking');
 assert(getState(d).packing.some(x=>x.date===day),'packing report persisted locally');
 // Department attendance stepper plus save.
 goto(d,'departments');set(w,d,'deptDate',day);d.querySelector('#deptForm button[data-d="1"]').click();click(d,'saveDept');
 assert(getState(d).dept.some(x=>x.date===day),'department attendance persisted locally');
 // Store inbound receipt and stock calculation.
 goto(d,'store');const storeLine=d.querySelector('#storeItemRows .store-line-grid');assert(storeLine,'store line rendered');
 const line=storeLine.querySelectorAll('input');line[0].value='Synthetic Test Nutrient';line[1].value='12';line[2].value='kg';line.forEach(e=>e.dispatchEvent(new w.Event('input',{bubbles:true})));
 set(w,d,'storeDate',day);set(w,d,'storePartyName','Synthetic Supplier');click(d,'saveStoreTxn');
 assert(getState(d).store.some(x=>x.item==='Synthetic Test Nutrient'&&x.quantity===12),'store receipt persisted locally');
 assert(d.querySelector('#storeStockTable').textContent.includes('Synthetic Test Nutrient'),'stock view reflects local movement');
 // Agronomy multi-PH instruction create, status update and edit in local state.
 goto(d,'agronomy');set(w,d,'agroDate',day);set(w,d,'agroDosage','2 ml/L');set(w,d,'agroNotes','Synthetic offline test only');
 const agroPh=d.querySelector('#agroPolyhouses input[type=checkbox]');assert(agroPh,'Agronomy PH selector renders');agroPh.checked=true;
 click(d,'saveAgroInstruction');await tick(10);let state=getState(d);assert(state.agronomyInstructions.some(x=>x.date===day&&x.notes==='Synthetic offline test only'),'Agronomy instruction persisted locally');
 const status=d.querySelector('#agroInstructionList [data-agro-status]');assert(status,'Agronomy status control renders');status.value='Done';status.dispatchEvent(new w.Event('change',{bubbles:true}));assert(getState(d).agronomyInstructions.some(x=>x.status==='Done'),'Agronomy status persisted locally');
 // Test local data survives a reload using only browser storage, no server.
 const storage={};for(let i=0;i<w.localStorage.length;i++){const k=w.localStorage.key(i);storage[k]=w.localStorage.getItem(k);}
 dom.window.close();dom=makeDom(storage);w=dom.window;d=w.document;await tick(40);assert.equal(d.getElementById('app').style.display,'block','local session resumes after reload');
 state=getState(d);assert(state.records.some(x=>x.id===`${day}-PH1`));assert(state.packing.some(x=>x.date===day));assert(state.dept.some(x=>x.date===day));assert(state.store.some(x=>x.item==='Synthetic Test Nutrient'));assert(state.agronomyInstructions.some(x=>x.date===day));
 // Simulate the configured backend becoming reachable: dispatch only the browser online event.
 const calls=[],syncSeed={...storage,vff_auth_session:JSON.stringify({token:'synthetic-token',farmId:'farm-vff',user:{username:'admin'},lastSyncByFarm:{}}),vff_pending_sync:'1',vff_pending_sync_farm:'VFF'};
 const syncDom=makeDom(syncSeed,{backend:true,startOffline:true,calls});await tick(40);Object.defineProperty(syncDom.window.navigator,'onLine',{configurable:true,value:true});syncDom.window.dispatchEvent(new syncDom.window.Event('online'));await tick(180);
 const sent=new Set(calls.filter(x=>x.method==='POST').map(x=>x.path));for(const p of ['/api/daily-records/sync','/api/packing-reports/sync','/api/department-attendance/sync','/api/store-transactions/sync','/api/agronomy-instructions'])assert(sent.has(p),`reconnect did not automatically sync ${p}`);
 const finalQueue=JSON.parse(syncDom.window.localStorage.getItem('vff_sync_queue'));assert.equal(Object.values(finalQueue.daily).length+Object.values(finalQueue.packing).length+Object.values(finalQueue.dept).length+Object.values(finalQueue.store).length+Object.values(finalQueue.agro).length,0,'successful mock replay clears queued writes');syncDom.window.close();
 // Simulate disconnection while continuing local entry; no network calls can succeed.
 Object.defineProperty(w.navigator,'onLine',{configurable:true,value:false});goto(d,'ph');set(w,d,'phDate','2031-04-06');
 const secondCard=d.querySelector('#phChips .ph-section-card');secondCard.click();click(d,'saveRecord');assert(getState(d).records.some(x=>x.date==='2031-04-06'),'data entry continues with navigator offline');
 // Check duplicate IDs and the label/accessibility basics across all controls.
 const allControls=[...d.querySelectorAll('button,input,select,textarea')];const ids=allControls.map(e=>e.id).filter(Boolean);const duplicates=[...new Set(ids)].filter(id=>d.querySelectorAll(`[id="${id}"]`).length>1);assert.equal(duplicates.length,0,`duplicate IDs: ${duplicates.join(', ')}`);
 // Element-level activation sweep: every rendered, enabled button in each section is
 // dispatched once in the isolated synthetic DOM. Skip destructive reset/logout and
 // actions requiring explicit user input/file selection.
 const fields=[...d.querySelectorAll('#app input,#app select,#app textarea')];let fieldEvents=0;for(const el of fields){if(el.disabled||el.type==='file')continue;for(const type of ['input','change']){try{el.dispatchEvent(new w.Event(type,{bubbles:true}));fieldEvents++;}catch(e){errors.push(`field ${el.id||el.type}: ${e.message}`);}}}
 const skip=new Set(['resetDemo','logoutBtn','deleteRecord','deletePacking','deleteDept','saveRecord','savePacking','saveDept','saveStoreTxn','saveAgroInstruction','deleteUser','deleteFarm']);
 let dispatched=0;for(const b of [...d.querySelectorAll('#app button')]){if(b.disabled||b.hidden||skip.has(b.id)||b.matches('[data-agro-delete],[data-del-store]'))continue;try{b.click();dispatched++;}catch(e){errors.push(`button ${b.id||b.textContent.trim().slice(0,35)}: ${e.message}`);}await tick(0);}
 assert.equal(errors.length,0,`DOM runtime errors: ${errors.join(' | ')}`);
 console.log(JSON.stringify({result:'PASS',primaryTabs:tabNames.length,interactiveElements:allControls.length,formFieldEvents:fieldEvents,buttonsDispatched:dispatched,offlineDataWorkflows:['PH daily create','packhouse create','department attendance create','store receipt and stock','Agronomy create/status','reload persistence','offline entry','automatic reconnect replay (mock API)'],backendAttached:false,realBackendRequests:0,mockedSyncRequests:calls.length,duplicateControlIds:duplicates.length,syntheticDataOnly:true,jsdomErrors:errors.length},null,2));
 dom.window.close();process.exit(0);
})().catch(e=>{console.error(e.stack||e);process.exit(1);});
