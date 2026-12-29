import json
import datetime
from playwright.sync_api import sync_playwright

errors=[]
api_calls=[]
today=datetime.date.today()
stress_agro_rows=[{"id":f"stress-agro-{i}","date":(today-datetime.timedelta(days=i%365)).isoformat(),"polyhouse":f"PH{i%20+1}","status":"Planned","pesticide":"Abamectin","pest_target":"Thrips","notes":"Synthetic load check","updated_at":datetime.datetime.now(datetime.timezone.utc).isoformat()} for i in range(500)]
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True)
    context=browser.new_context(viewport={"width":390,"height":844},accept_downloads=True)
    page=context.new_page()
    page.add_init_script("window.VFF_SUPABASE_URL='https://mock-project.supabase.co'; window.VFF_SUPABASE_ANON_KEY='test-public-anon-key'; window.confirm=()=>true; window.alert=()=>{};")
    page.on('pageerror', lambda e: errors.append(str(e)))
    def mock(route):
        req=route.request; path=req.url.split('/vff-api')[-1].split('?')[0]; method=req.method; api_calls.append((path,method))
        body={}
        if path=='/api/public/farms': body=[{"id":"farm-vff","code":"VFF","name":"Synthetic Test Farm"}]
        elif path=='/api/auth/login': body={"token":"synthetic-token","refresh_token":"synthetic-refresh","expires_at":1893456000,"active_farm_id":"farm-vff","user":{"username":"stress","name":"Stress Test","role":"superadmin","is_superadmin":True},"farms":[{"id":"farm-vff","code":"VFF","name":"Synthetic Test Farm"}],"allowed_areas":None,"allowed_polyhouses":None}
        elif path=='/api/snapshot': body={"role":"superadmin","allowed_areas":None,"allowed_polyhouses":None,"records":[],"packing":[],"dept":[],"store":[],"rose_packhouse_attendance":[],"config":None,"farms":[{"id":"farm-vff","code":"VFF","name":"Synthetic Test Farm"}],"users":[],"full":True,"server_time":"2026-12-21T00:00:00Z"}
        elif path=='/api/agronomy-instructions': body=stress_agro_rows
        elif path=='/api/agronomy/not-in-stock': body={"farm":"Synthetic Test Farm","generated_at":"2026-12-21T00:00:00Z","items":[{"name":"Abamectin","balance":0}]}
        elif path=='/api/config': body={}
        elif path=='/api/farms': body=[{"id":"farm-vff","code":"VFF","name":"Synthetic Test Farm"}]
        elif path=='/api/users': body=[]
        elif path.endswith('/sync') or method in ('PUT','DELETE'): body={"ok":True,"saved":1}
        else: body={"ok":True}
        route.fulfill(status=200,content_type='application/json',body=json.dumps(body))
    page.route('https://mock-project.supabase.co/functions/v1/vff-api/**',mock)
    page.goto('http://127.0.0.1:8765/index.html',wait_until='domcontentloaded')
    page.locator('#loginUser').fill('stress');page.locator('#loginPass').fill('synthetic-password');page.locator('#loginBtn').click()
    page.wait_for_function("document.querySelector('#app').style.display !== 'none'",timeout=15000)
    page.wait_for_timeout(400)
    widths=[320,360,375,390,430,768,1024,1366]
    results=[]
    for width in widths:
        page.set_viewport_size({"width":width,"height":844})
        for tab in ['home','ph','packhouse','departments','store','agronomy','settings']:
            page.evaluate("tab=>gotoTab(tab,false)",tab);page.wait_for_timeout(50)
            dims=page.evaluate("({w:innerWidth,doc:document.documentElement.scrollWidth,body:document.body.scrollWidth})")
            if dims['doc']>width or dims['body']>width: errors.append(f"overflow {width}px {tab}: {dims}")
        results.append({"width":width,"max_scroll_width":page.evaluate('Math.max(document.documentElement.scrollWidth,document.body.scrollWidth)')})
    page.set_viewport_size({"width":812,"height":375})
    for tab in ['home','ph','departments','store','agronomy']:
        page.evaluate("tab=>gotoTab(tab,false)",tab);page.wait_for_timeout(30)
        dims=page.evaluate("({w:innerWidth,doc:document.documentElement.scrollWidth,body:document.body.scrollWidth})")
        if dims['doc']>812 or dims['body']>812: errors.append(f"landscape overflow {tab}: {dims}")
    page.set_viewport_size({"width":390,"height":844})
    stress=page.evaluate('''() => {
      const day=i=>shiftDate(todayKey(),-i);
      S.records=Array.from({length:1200},(_,i)=>({id:`stress-day-${i}`,date:day(i%365),polyhouse:`PH${i%20+1}`,production:{Red:80+(i%120),Avalanche:i%35},men_attendance:i%18,women_attendance:i%22,men_activity:{Hosing:1},women_activity:{Weeding:1},spray:{}}));
      S.packing=Array.from({length:600},(_,i)=>({date:day(i%365),process_export:i%80,process_local:i%45,dispatch_export:i%60,dispatch_local:i%30,closing_export:i%20,closing_local:i%10,labour_male:i%40,labour_female:i%55}));
      S.dept=Array.from({length:600},(_,i)=>({date:day(i%365),departments:{Maintenance:i%20,Security:i%15}}));
      S.store=Array.from({length:1200},(_,i)=>({id:`stress-store-${i}`,date:day(i%365),direction:"in",item:`Synthetic input ${i%40}`,unit:i%2?"kg":"box",quantity:1+(i%9),bill_no:`STRESS-${i}`,record_updated_at:new Date().toISOString()}));
      S.ui.date=todayKey();
      for(const id of ["phListFrom","phListTo","packListFrom","packListTo","deptListFrom","deptListTo","storeExportFrom","storeExportTo","agroFilterFrom","agroFilterTo"]){const el=document.getElementById(id);if(el)el.value="";}
      renderAll();
      return {daily:S.records.length,packing:S.packing.length,department:S.dept.length,store:S.store.length};
    }''')
    assert stress=={"daily":1200,"packing":600,"department":600,"store":1200},f"unexpected synthetic load: {stress}"
    stress_rows={}
    for tab,selector in [('ph','#phList .list-item'),('packhouse','#packList .list-item'),('departments','#deptList .list-item'),('store','#storeLedger .list-item')]:
        page.evaluate("tab=>gotoTab(tab,false)",tab);page.wait_for_timeout(120)
        stress_rows[tab]=page.locator(selector).count()
        dims=page.evaluate("({w:innerWidth,doc:document.documentElement.scrollWidth,body:document.body.scrollWidth})")
        if dims['doc']>390 or dims['body']>390: errors.append(f"high-volume overflow {tab}: {dims}")
    page.evaluate("gotoTab('agronomy',true)");page.wait_for_timeout(800)
    stress_rows['agronomy']=page.locator('#agroInstructionList .agro-instruction').count()
    assert stress_rows['ph']>=1000 and stress_rows['packhouse']>=500 and stress_rows['departments']>=500 and stress_rows['store']==500,f"high-volume render truncated unexpectedly: {stress_rows}"
    page.evaluate('''() => { S.records=[];S.packing=[];S.dept=[];S.store=[];S.agronomyInstructions=[];agroInstructions=[];renderAll(); }''')
    stress_agro_rows.clear()
    page.wait_for_timeout(150)
    page.set_viewport_size({"width":390,"height":844})
    page.evaluate("gotoTab('ph',false)")
    assert 'equal split' not in page.locator('#phSelectorCard').inner_text().lower()
    assert page.locator('#phMovementFilter').count()==1
    assert page.locator('#phImportTemplate').count()==1 and page.locator('#phImportFile').count()==1
    with page.expect_download() as download_info: page.locator('#phImportTemplate').click()
    template=download_info.value; template_path='/tmp/vff-ph-import-template.xlsx'; template.save_as(template_path)
    page.locator('#phImportFile').set_input_files(template_path); page.wait_for_timeout(700)
    assert ('/api/daily-records/sync','POST') in api_calls, 'downloaded Excel template should parse and import as live records'
    page.wait_for_timeout(2200) # allow the transient import toast to expire before keyboard entry
    page.evaluate("gotoTab('store',false)")
    assert page.locator('#storeBillNo').get_attribute('required') is not None
    page.locator('#storeBillNo').fill('TEST-RECEIPT-1');page.locator('#storePartyName').fill('Synthetic Supplier')
    rows=page.locator('#storeItemRows .store-line-grid');rows.nth(0).locator('[data-store-field=item]').click();rows.nth(0).locator('[data-store-field=item]').fill('Fertilizer');rows.nth(0).locator('[data-store-field=quantity]').click();rows.nth(0).locator('[data-store-field=quantity]').fill('3');rows.nth(0).locator('[data-store-field=unit]').click();rows.nth(0).locator('[data-store-field=unit]').fill('kg')
    page.locator('#addStoreItemRow').click();rows=page.locator('#storeItemRows .store-line-grid');rows.nth(1).locator('[data-store-field=item]').click();rows.nth(1).locator('[data-store-field=item]').fill('Gloves');rows.nth(1).locator('[data-store-field=quantity]').click();rows.nth(1).locator('[data-store-field=quantity]').fill('4');rows.nth(1).locator('[data-store-field=unit]').click();rows.nth(1).locator('[data-store-field=unit]').fill('box')
    assert len(page.evaluate('storeDraftRows'))==2 and page.evaluate('storeDraftRows[0].item')=='Fertilizer', 'real input events update both receipt lines'
    page.locator('#saveStoreTxn').click();page.wait_for_timeout(300)
    assert ('/api/store-transactions/sync','POST') in api_calls, 'receipt item lines are sent together as one batch'
    assert page.locator('#storeLedger [data-edit-store]').count()==2, 'recent stock movements render edit controls'
    page.evaluate("gotoTab('departments',false)")
    assert 'Rose packing report' in page.locator('#deptForm').inner_text()
    page.evaluate("gotoTab('agronomy',true)")
    page.wait_for_timeout(200)
    assert 'Abamectin' in page.locator('#agroStockReport').inner_text()
    if errors: raise AssertionError('\n'.join(errors))
    print(json.dumps({"result":"PASS","widths":results,"high_volume_counts":stress,"rendered_list_rows":stress_rows,"feature_checks":["high-volume synthetic records across PH/packing/departments/store/agronomy","no PH equal split","PH filter/import/template","PH workbook template download and Excel import","mandatory receipt bill","two-line Store receipt and recent movement edit controls","Rose report-linked attendance","Agronomy out-of-stock report"],"page_errors":errors},indent=2))
    browser.close()
