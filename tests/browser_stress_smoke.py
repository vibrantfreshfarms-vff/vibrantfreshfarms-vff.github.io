import json
from playwright.sync_api import sync_playwright

errors=[]
api_calls=[]
with sync_playwright() as p:
    browser=p.chromium.launch(headless=True)
    context=browser.new_context(viewport={"width":390,"height":844},accept_downloads=True)
    page=context.new_page()
    page.add_init_script("window.VFF_API_BASE='https://mock-api.test'; window.confirm=()=>true; window.alert=()=>{};")
    page.on('pageerror', lambda e: errors.append(str(e)))
    def mock(route):
        req=route.request; path=req.url.split('mock-api.test')[-1].split('?')[0]; method=req.method; api_calls.append((path,method))
        body={}
        if path=='/api/public/farms': body=[{"id":"farm-vff","code":"VFF","name":"Synthetic Test Farm"}]
        elif path=='/api/auth/login': body={"token":"synthetic-token","active_farm_id":"farm-vff","user":{"username":"stress","name":"Stress Test","role":"superadmin","is_superadmin":True},"farms":[{"id":"farm-vff","code":"VFF","name":"Synthetic Test Farm"}],"allowed_areas":None,"allowed_polyhouses":None}
        elif path=='/api/snapshot': body={"role":"superadmin","allowed_areas":None,"allowed_polyhouses":None,"records":[],"packing":[],"dept":[],"store":[],"rose_packhouse_attendance":[],"config":None,"farms":[{"id":"farm-vff","code":"VFF","name":"Synthetic Test Farm"}],"users":[],"full":True,"server_time":"2026-12-21T00:00:00Z"}
        elif path=='/api/agronomy-instructions': body=[]
        elif path=='/api/agronomy/not-in-stock': body={"farm":"Synthetic Test Farm","generated_at":"2026-12-21T00:00:00Z","items":[{"name":"Abamectin","balance":0}]}
        elif path=='/api/config': body={}
        elif path=='/api/farms': body=[{"id":"farm-vff","code":"VFF","name":"Synthetic Test Farm"}]
        elif path=='/api/users': body=[]
        elif path.endswith('/sync') or method in ('PUT','DELETE'): body={"ok":True,"saved":1}
        else: body={"ok":True}
        route.fulfill(status=200,content_type='application/json',body=json.dumps(body))
    page.route('https://mock-api.test/**',mock)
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
    print(json.dumps({"result":"PASS","widths":results,"feature_checks":["no PH equal split","PH filter/import/template","PH workbook template download and Excel import","mandatory receipt bill","two-line Store receipt and recent movement edit controls","Rose report-linked attendance","Agronomy out-of-stock report"],"page_errors":errors},indent=2))
    browser.close()
