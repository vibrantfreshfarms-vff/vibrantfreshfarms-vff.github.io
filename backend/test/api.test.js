const { test, afterEach } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const request = require('supertest');
const { createApp } = require('../src/server');

const tempDirs = [];
function testApp() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'vff-api-test-'));
  tempDirs.push(dir);
  return createApp({ dbPath: path.join(dir,'test.sqlite'), jwtSecret: 'this-is-only-a-test-signing-secret-0123456789' });
}
afterEach(() => { for (const dir of tempDirs.splice(0)) fs.rmSync(dir,{recursive:true,force:true}); });
async function setupAdmin(app) {
  await request(app).post('/api/setup/initialize').send({farm:{name:'Vibrant Fresh Farms',code:'VFF'},admin:{username:'farmadmin',name:'Farm Admin',password:'Sufficiently-Long!Seed-Password-26'}});
  const login=await request(app).post('/api/auth/login').send({username:'farmadmin',password:'Sufficiently-Long!Seed-Password-26',farm_code:'VFF'});
  return { token:login.body.token, farmId:login.body.active_farm_id };
}
const authHeader = session => ({Authorization:`Bearer ${session.token}`,'X-Farm-Id':session.farmId});

test('health and one-time setup; admin can authenticate and read an empty snapshot', async () => {
  const app=testApp();
  assert.equal((await request(app).get('/healthz')).status,200);
  assert.deepEqual((await request(app).get('/api/setup/status')).body,{initialized:false,setup_required:true});
  const init=await request(app).post('/api/setup/initialize').send({farm:{name:'Vibrant Fresh Farms',code:'VFF'},admin:{username:'farmadmin',name:'Farm Admin',password:'Sufficiently-Long!Seed-Password-26'}});
  assert.equal(init.status,201,JSON.stringify(init.body));
  assert.equal((await request(app).post('/api/setup/initialize').send({})).status,409);
  const login=await request(app).post('/api/auth/login').send({username:'farmadmin',password:'Sufficiently-Long!Seed-Password-26',farm_code:'VFF'});
  assert.equal(login.status,200,JSON.stringify(login.body));
  const hdr=authHeader({token:login.body.token,farmId:login.body.active_farm_id});
  const snapshot=await request(app).get('/api/snapshot').set(hdr);
  assert.equal(snapshot.status,200);
  assert.equal(snapshot.body.full,true);
  assert.equal(snapshot.body.role,'superadmin');
  assert.equal(snapshot.body.farms[0].code,'VFF');
  app.locals.db.close();
});

test('sync endpoints persist records and store rejects negative stock atomically', async () => {
  const app=testApp(),session=await setupAdmin(app),hdr=authHeader(session);
  const daily=await request(app).post('/api/daily-records/sync').set(hdr).send([{id:'daily-1',date:'2026-12-21',polyhouse:'PH1',entry:{note:'test'}}]);
  assert.equal(daily.status,200,JSON.stringify(daily.body));
  assert.equal((await request(app).get('/api/daily-records').set(hdr)).body[0].id,'daily-1');
  const issue=await request(app).post('/api/store-transactions/sync').set(hdr).send([{id:'issue-1',item:'Gloves',unit:'box',quantity:2,direction:'out'}]);
  assert.equal(issue.status,409);
  const receipt=await request(app).post('/api/store-transactions/sync').set(hdr).send([{id:'in-1',item:'Gloves',unit:'box',quantity:3,direction:'in',bill_no:'BILL-001'}]);
  assert.equal(receipt.status,200);
  assert.equal((await request(app).post('/api/store-transactions/sync').set(hdr).send([{id:'issue-1',item:'Gloves',unit:'box',quantity:2,direction:'out'}])).status,200);
  const del=await request(app).delete('/api/store-transactions/in-1').set(hdr);
  assert.equal(del.status,409,'cannot remove receipt after stock was issued');
  const snap=await request(app).get('/api/snapshot').set(hdr);
  assert.equal(snap.body.store.length,2);
  app.locals.db.close();
});

test('user work-area and polyhouse assignments are enforced server-side', async () => {
  const app=testApp(),admin=await setupAdmin(app),ah=authHeader(admin);
  const created=await request(app).post('/api/users').set(ah).send({username:'ph-editor',name:'PH Editor',password:'Sufficiently-Long!Editor-Password-26',role:'editor',areas:['ph'],polyhouses:['PH1']});
  assert.equal(created.status,201,JSON.stringify(created.body));
  const login=await request(app).post('/api/auth/login').send({username:'ph-editor',password:'Sufficiently-Long!Editor-Password-26',farm_code:'VFF'});
  assert.equal(login.status,200);
  const uh=authHeader({token:login.body.token,farmId:login.body.active_farm_id});
  assert.equal((await request(app).get('/api/daily-records').set(uh)).status,200);
  assert.equal((await request(app).get('/api/department-attendance').set(uh)).status,403);
  await request(app).post('/api/agronomy-instructions').set(ah).send({id:'agro-weeding',date:'2026-12-21',polyhouses:['PH1'],women_activity:'Weeding',status:'Planned'});
  await request(app).post('/api/agronomy-instructions').set(ah).send({id:'agro-harvest',date:'2026-12-21',polyhouses:['PH1'],women_activity:'Harvest',status:'Planned'});
  await request(app).post('/api/packing-reports/sync').set(ah).send([{id:'rose-day',date:'2026-12-21',labour_male:17,labour_female:12}]);
  const deptUser=await request(app).post('/api/users').set(ah).send({username:'dept-reader',name:'Dept Reader',password:'Sufficiently-Long!Editor-Password-26',role:'viewer',areas:['departments'],polyhouses:[]});assert.equal(deptUser.status,201);
  const deptLogin=await request(app).post('/api/auth/login').send({username:'dept-reader',password:'Sufficiently-Long!Editor-Password-26',farm_code:'VFF'});
  const deptHdr=authHeader({token:deptLogin.body.token,farmId:deptLogin.body.active_farm_id});
  const rose=await request(app).get('/api/department-attendance/rose-packhouse').set(deptHdr);assert.equal(rose.status,200);assert.deepEqual(rose.body[0],{date:'2026-12-21',men:17,women:12});
  assert.equal((await request(app).get('/api/packing-reports').set(deptHdr)).status,403,'department attendance linkage does not grant access to full packing reports');
  assert.equal((await request(app).post('/api/daily-records/sync').set(uh).send([{id:'allowed',date:'2026-12-21',polyhouse:'PH1',women_activity:{Weeding:100}}])).status,200);
  const completed=(await request(app).get('/api/agronomy-instructions?date=2026-12-21').set(ah)).body;assert.equal(completed.find(x=>x.women_activity==='Weeding').status,'Done','PH activity completion cross-checks and completes the matching Agronomy task');assert.equal(completed.find(x=>x.women_activity==='Harvest').status,'Planned','unmatched Agronomy activities remain pending');
  assert.equal((await request(app).post('/api/daily-records/sync').set(uh).send([{id:'blocked',date:'2026-12-21',polyhouse:'PH2'}])).status,403);
  app.locals.db.close();
});

test('store receipt bill numbers are mandatory and unique per farm', async () => {
  const app=testApp(),admin=await setupAdmin(app),hdr=authHeader(admin);
  const noBill=await request(app).post('/api/store-transactions/sync').set(hdr).send([{id:'receipt-1',item:'Pesticide',unit:'L',quantity:2,direction:'in'}]);
  assert.equal(noBill.status,400);
  const first=await request(app).post('/api/store-transactions/sync').set(hdr).send([{id:'receipt-1',item:'Pesticide',unit:'L',quantity:2,direction:'in',bill_no:'INV-77',receipt_group_id:'group-77'},{id:'receipt-1b',item:'Fertilizer',unit:'kg',quantity:5,direction:'in',bill_no:'INV-77',receipt_group_id:'group-77'}]);
  assert.equal(first.status,200,JSON.stringify(first.body));
  const duplicate=await request(app).post('/api/store-transactions/sync').set(hdr).send([{id:'receipt-2',item:'Other',unit:'box',quantity:1,direction:'in',bill_no:'inv-77'}]);
  assert.equal(duplicate.status,409);
  const forgedGroup=await request(app).post('/api/store-transactions/sync').set(hdr).send([{id:'receipt-forged',item:'Extra',unit:'box',quantity:1,direction:'in',bill_no:'INV-77',receipt_group_id:'group-77'}]);assert.equal(forgedGroup.status,409,'a client cannot reuse an existing receipt-group ID to bypass invoice uniqueness');
  const stockReport=await request(app).get('/api/agronomy/not-in-stock').set(hdr);assert.equal(stockReport.status,200);assert.ok(stockReport.body.items.some(x=>x.name==='Abamectin'));
  app.locals.db.close();
});

test('post-24-hour mutations require Superadmin; migrated first Admin is promoted', async () => {
  const app=testApp(),superSession=await setupAdmin(app),superHdr=authHeader(superSession);
  app.locals.db.prepare('UPDATE users SET is_superadmin=0').run();
  const upgraded=createApp({db:app.locals.db,jwtSecret:'this-is-only-a-test-signing-secret-0123456789'});
  const promoted=await request(upgraded).post('/api/auth/login').send({username:'farmadmin',password:'Sufficiently-Long!Seed-Password-26',farm_code:'VFF'});
  assert.equal(promoted.body.user.role,'superadmin','first existing Admin is promoted automatically on upgrade');
  const user=await request(app).post('/api/users').set(superHdr).send({username:'regular-admin',name:'Regular Admin',password:'Sufficiently-Long!Editor-Password-26',role:'admin'});
  assert.equal(user.status,201,JSON.stringify(user.body));
  const login=await request(app).post('/api/auth/login').send({username:'regular-admin',password:'Sufficiently-Long!Editor-Password-26',farm_code:'VFF'});
  assert.equal(login.status,200);assert.equal(login.body.user.role,'admin');
  const regularHdr=authHeader({token:login.body.token,farmId:login.body.active_farm_id});
  assert.equal((await request(app).delete('/api/users/farmadmin').set(regularHdr)).status,403,'ordinary Admin cannot delete the Superadmin account');
  assert.equal((await request(app).put('/api/users/farmadmin/farms').set(regularHdr).send({farm_ids:[superSession.farmId]})).status,403,'ordinary Admin cannot alter Superadmin farm access');
  const saved=await request(app).post('/api/daily-records/sync').set(superHdr).send([{id:'aged',date:'2026-12-18',polyhouse:'PH1',production:{Red:5}}]);assert.equal(saved.status,200);
  app.locals.db.prepare('UPDATE records SET updated_at=? WHERE farm_id=? AND resource=? AND item_id=?').run(new Date(Date.now()-25*60*60*1000).toISOString(),superSession.farmId,'daily','aged');
  const blockedEdit=await request(app).post('/api/daily-records/sync').set(regularHdr).send([{id:'aged',date:'2026-12-18',polyhouse:'PH1',production:{Red:7}}]);assert.equal(blockedEdit.status,403);
  const blockedDelete=await request(app).delete('/api/daily-records/aged').set(regularHdr);assert.equal(blockedDelete.status,403);
  const override=await request(app).post('/api/daily-records/sync').set(superHdr).send([{id:'aged',date:'2026-12-18',polyhouse:'PH1',production:{Red:9}}]);assert.equal(override.status,200,JSON.stringify(override.body));
  upgraded.locals.db.close();
});

test('CORS permits only the published GitHub Pages origin', async () => {
  const app=testApp();
  assert.equal((await request(app).get('/healthz').set('Origin','https://vibrantfreshfarms-vff.github.io')).status,200);
  const denied=await request(app).get('/healthz').set('Origin','https://evil.example');
  assert.equal(denied.status,403);
  app.locals.db.close();
});

test('admin clear-data endpoint removes only operational records in the active farm', async () => {
  const app=testApp(),admin=await setupAdmin(app),hdr=authHeader(admin);
  const otherFarm=await request(app).post('/api/farms').set(hdr).send({name:'Second Test Farm',code:'VFF2'});
  assert.equal(otherFarm.status,201,JSON.stringify(otherFarm.body));
  const otherHdr={...hdr,'X-Farm-Id':otherFarm.body.id};
  const editor=await request(app).post('/api/users').set(hdr).send({username:'clear-test-editor',name:'Editor',password:'Sufficiently-Long!Editor-Password-26',role:'editor',areas:['ph'],polyhouses:['PH1']});
  assert.equal(editor.status,201);
  const editorLogin=await request(app).post('/api/auth/login').send({username:'clear-test-editor',password:'Sufficiently-Long!Editor-Password-26',farm_code:'VFF'});
  const editorHdr=authHeader({token:editorLogin.body.token,farmId:editorLogin.body.active_farm_id});
  assert.equal((await request(app).delete('/api/admin/farm-data')).status,401,'requires authentication');
  assert.equal((await request(app).delete('/api/admin/farm-data').set(editorHdr)).status,403,'editors cannot clear records');
  const regularAdmin=await request(app).post('/api/users').set(hdr).send({username:'regular-clear-admin',name:'Regular Admin',password:'Sufficiently-Long!Editor-Password-26',role:'admin'});assert.equal(regularAdmin.status,201);
  const regularLogin=await request(app).post('/api/auth/login').send({username:'regular-clear-admin',password:'Sufficiently-Long!Editor-Password-26',farm_code:'VFF'});
  assert.equal((await request(app).delete('/api/admin/farm-data').set(authHeader({token:regularLogin.body.token,farmId:regularLogin.body.active_farm_id}))).status,403,'non-Superadmin admins cannot bypass the global 24-hour deletion rule');

  for (const [route,row] of [
    ['/api/daily-records/sync',{id:'clear-daily',date:'2031-01-01',polyhouse:'PH1'}],
    ['/api/packing-reports/sync',{id:'clear-pack',date:'2031-01-01'}],
    ['/api/department-attendance/sync',{id:'clear-dept',date:'2031-01-01'}]
  ]) assert.equal((await request(app).post(route).set(hdr).send([row])).status,200);
  assert.equal((await request(app).post('/api/store-transactions/sync').set(hdr).send([{id:'clear-store',item:'Gloves',unit:'box',quantity:5,direction:'in',bill_no:'CLEAR-001'}])).status,200);
  assert.equal((await request(app).post('/api/agronomy-instructions').set(hdr).send({id:'clear-agro',date:'2031-01-01',polyhouses:['PH1'],pest_target:'Synthetic test'})).status,201);
  assert.equal((await request(app).post('/api/daily-records/sync').set(otherHdr).send([{id:'keep-other-farm',date:'2031-01-02',polyhouse:'PH1'}])).status,200);

  const cleared=await request(app).delete('/api/admin/farm-data').set(hdr);
  assert.equal(cleared.status,200,JSON.stringify(cleared.body));
  assert.equal(cleared.body.deleted,5);
  assert.equal(cleared.body.farm.id,admin.farmId);
  const snapshot=await request(app).get('/api/snapshot').set(hdr);
  assert.deepEqual(snapshot.body.records,[]);
  assert.deepEqual(snapshot.body.packing,[]);
  assert.deepEqual(snapshot.body.dept,[]);
  assert.deepEqual(snapshot.body.store,[]);
  const defaults=require('../src/db').DEFAULT_CONFIG,expectedConfig={...defaults,store_catalog:defaults.pesticides.map(name=>({name,unit:''}))};
  assert.deepEqual(snapshot.body.config,expectedConfig,'farm settings are retained and pesticide names are in the Store catalogue');
  assert.equal((await request(app).get('/api/agronomy-instructions').set(hdr)).body.length,0);
  assert.equal((await request(app).get('/api/users').set(hdr)).body.some(user=>user.username==='clear-test-editor'),true,'accounts are retained');
  assert.equal((await request(app).get('/api/daily-records').set(otherHdr)).body[0].id,'keep-other-farm','other farm data is retained');
  app.locals.db.close();
});
