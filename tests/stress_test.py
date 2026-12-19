#!/usr/bin/env python3
"""Black-box API and platform smoke/stress tests; stdlib only.
Run: python3 tests/stress_test.py
"""
import concurrent.futures, json, os, socket, sqlite3, subprocess, sys, tempfile, time, urllib.error, urllib.request
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]

def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1",0)); return s.getsockname()[1]

def main():
    # Refuse to start the public API with the built-in development JWT key.
    unsafe_env=os.environ.copy();unsafe_env.pop("SECRET",None)
    unsafe_env.update(PORT=str(free_port()),DB_PATH=str(Path(tempfile.gettempdir())/"vff-unsafe-secret-check.db"))
    refused=subprocess.run([sys.executable,str(ROOT/"backend/server.py")],cwd=ROOT,env=unsafe_env,capture_output=True,text=True,timeout=10)
    assert refused.returncode!=0 and "SECURITY ERROR" in (refused.stdout+refused.stderr)
    # Validate the free-tier D1 schema migration with SQLite's compatible SQL engine.
    schema=sqlite3.connect(":memory:")
    schema.executescript((ROOT/"cloudflare/migrations/0001_initial.sql").read_text())
    tables={r[0] for r in schema.execute("SELECT name FROM sqlite_master WHERE type='table'")}
    assert {"farms","users","user_farms","configs","daily_records","packing_reports","dept_attendance","record_deletions"}.issubset(tables)
    schema.close()
    port=free_port()
    with tempfile.TemporaryDirectory(prefix="vff-test-") as td:
        env=os.environ.copy(); env.update(PORT=str(port),DB_PATH=str(Path(td)/"test.db"),SECRET="test-secret-for-vff-integration-tests-only",ADMIN_USERNAME="admin",ADMIN_PASSWORD="strong-test-password",DEMO_USERS="1",ALLOWED_ORIGINS="https://farm.github.io")
        p=subprocess.Popen([sys.executable,str(ROOT/"backend/server.py")],cwd=ROOT,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
        base=f"http://127.0.0.1:{port}"
        def req(path,method="GET",body=None,token=None,farm=None,origin=None):
            headers={"Content-Type":"application/json"}
            if origin: headers["Origin"]=origin
            if token: headers["Authorization"]="Bearer "+token
            if farm: headers["X-Farm-Id"]=farm
            data=None if body is None else json.dumps(body).encode()
            r=urllib.request.Request(base+path,data=data,headers=headers,method=method)
            try:
                with urllib.request.urlopen(r,timeout=15) as res:
                    raw=res.read()
                    try: body=json.loads(raw or b"{}")
                    except Exception: body=raw
                    return res.status,body
            except urllib.error.HTTPError as e:
                raw=e.read()
                try: body=json.loads(raw or b"{}")
                except Exception: body=raw
                return e.code,body
        try:
            for _ in range(100):
                try:
                    status,health=req("/api/health")
                    if status==200:break
                except Exception:time.sleep(.1)
            else: raise AssertionError("Server did not start")
            dbcheck=sqlite3.connect(env["DB_PATH"])
            assert {"user_polyhouses","sync_changes","schema_meta"}.issubset({r[0] for r in dbcheck.execute("SELECT name FROM sqlite_master WHERE type='table'")})
            dbcheck.close()
            assert req("/")[0]==200
            assert req("/manifest.webmanifest")[0]==200
            assert req("/api/public/farms")[1][0]["code"]=="VFF"
            status,login=req("/api/auth/login","POST",{"username":"admin","password":"strong-test-password","farm_code":"VFF"})
            assert status==200,login
            token=login[1]["token"] if isinstance(login,tuple) else login["token"]
            assert req("/api/daily-records",token=token)[0]==200
            assert req("/api/config",token=token)[0]==200
            # GitHub Pages cross-origin preflight and incremental backend snapshots.
            pre=urllib.request.Request(base+"/api/snapshot",headers={"Origin":"https://farm.github.io","Access-Control-Request-Method":"POST"},method="OPTIONS")
            with urllib.request.urlopen(pre,timeout=5) as response:
                assert response.status==200 and response.headers.get("Access-Control-Allow-Origin")=="https://farm.github.io"
            status,initial=req("/api/snapshot",token=token,origin="https://farm.github.io")
            assert status==200 and initial["full"] is True and initial["config"] is not None and initial["allowed_polyhouses"] is None
            # Admin creates a user restricted to PH1; backend filters reads and rejects forged PH2 writes.
            req("/api/daily-records/sync","POST",[
                {"id":"scope-ph1","date":"2030-01-03","polyhouse":"PH1","updated_at":"2030-01-03T00:00:00Z"},
                {"id":"scope-ph2","date":"2030-01-03","polyhouse":"PH2","updated_at":"2030-01-03T00:00:00Z"}],token)
            assert req("/api/users","POST",{"username":"ph-editor","password":"strong-editor-password","name":"PH Editor","role":"editor","polyhouses":["PH1"]},token=token)[0]==200
            _,ph_login=req("/api/auth/login","POST",{"username":"ph-editor","password":"strong-editor-password","farm_code":"VFF"})
            ph_token=ph_login["token"]
            assert ph_login["allowed_polyhouses"]==["PH1"]
            _,ph_config=req("/api/config",token=ph_token)
            assert ph_config["polyhouses"]==["PH1"] and set(ph_config["targets"])=={"PH1"}
            _,ph_rows=req("/api/daily-records",token=ph_token)
            assert {r["id"] for r in ph_rows}=={"scope-ph1"}
            assert req("/api/daily-records/sync","POST",[{"id":"forbidden-ph2","date":"2030-01-04","polyhouse":"PH2","updated_at":"2030-01-04T00:00:00Z"}],ph_token)[0]==403
            assert req("/api/daily-records/sync","POST",[{"id":"allowed-ph1","date":"2030-01-04","polyhouse":"PH1","updated_at":"2030-01-04T00:00:00Z"}],ph_token)[0]==200
            _,scoped_snap=req("/api/snapshot",token=ph_token)
            assert scoped_snap["allowed_polyhouses"]==["PH1"] and scoped_snap["config"]["polyhouses"]==["PH1"] and all(x["polyhouse"]=="PH1" for x in scoped_snap["records"])
            assert req("/api/users/ph-editor/polyhouses","PUT",{"polyhouses":[]},token=token)[0]==200
            _,revoked_snap=req("/api/snapshot?since="+scoped_snap["server_time"],token=ph_token)
            assert revoked_snap["allowed_polyhouses"]==[] and revoked_snap["records"]==[]
            assert req("/api/daily-records/sync","POST",[{"id":"revoked-write","date":"2030-01-04","polyhouse":"PH1","updated_at":"2030-01-04T01:00:00Z"}],ph_token)[0]==403
            assert req("/api/config","PUT",{"polyhouses":["PH1"]},ph_token)[0]==403
            assert req("/api/config","POST",{"polyhouses":["PH1"]},ph_token)[0]==405
            assert req("/api/farms/farm-vff","PUT",{"name":"Tamper","code":"VFF"},ph_token)[0]==403
            assert req("/api/users","POST",{"username":"no-admin","password":"strong-password-here","role":"viewer"},ph_token)[0]==403
            assert req("/api/users/viewer/polyhouses","PUT",{"polyhouses":["PH1"]},ph_token)[0]==403
            assert req("/api/users/ph-editor/roles","PUT",{"roles":"viewer"},token=token)[0]==200
            assert req("/api/daily-records/sync","POST",[{"id":"old-token-write","date":"2030-01-06","polyhouse":"PH1","updated_at":"2030-01-06T00:00:00Z"}],ph_token)[0]==403
            assert req("/api/users/viewer/polyhouses","PUT",{"polyhouses":["PH2"]},token=token)[0]==200
            _,viewer_login=req("/api/auth/login","POST",{"username":"viewer","password":"farm123","farm_code":"VFF"})
            _,viewer_rows=req("/api/daily-records",token=viewer_login["token"])
            assert {r["id"] for r in viewer_rows}=={"scope-ph2"}
            assert req("/api/daily-records/sync","POST",[{"id":"viewer-write","date":"2030-01-05","polyhouse":"PH2","updated_at":"2030-01-05T00:00:00Z"}],viewer_login["token"])[0]==403
            assert req("/api/daily-records/sync","POST",[{"id":"incremental-check","date":"2030-01-02","polyhouse":"PH2","updated_at":"2030-01-02T00:00:00Z"}],token)[0]==200
            status,delta=req("/api/snapshot?since="+initial["server_time"],token=token)
            assert status==200 and delta["full"] is False and any(x["id"]=="incremental-check" for x in delta["records"])
            req("/api/daily-records/incremental-check","DELETE",token=token)
            status,deleted=req("/api/snapshot?since="+delta["server_time"],token=token)
            assert status==200 and any(x["resource"]=="daily" and x["id"]=="incremental-check" for x in deleted["deleted"])
            # Burst of 50 independently accepted clients (guards against accept-backlog stalls).
            burst_start=time.time()
            with concurrent.futures.ThreadPoolExecutor(max_workers=50) as pool:
                burst=list(pool.map(lambda _:req("/api/daily-records",token=token)[0],range(50)))
            burst_elapsed=time.time()-burst_start
            assert all(code==200 for code in burst),burst
            # Two independent authenticated device sessions see each other's writes.
            _,device_b=req("/api/auth/login","POST",{"username":"admin","password":"strong-test-password","farm_code":"VFF"})
            env_sample={"fertigation":"yes","ec":"1.234","ph":"6.789","readings":{"09:00":{"humidity":72,"temperature":22.5},"12:00":{"humidity":61,"temperature":30.1},"16:00":{"humidity":68,"temperature":25.4}}}
            req("/api/daily-records/sync","POST",[{"id":"device-sync","date":"2030-02-01","polyhouse":"PH1","production":{"Red":100},"environment":env_sample,"updated_at":"2030-02-01T00:00:01Z"}],token)
            _,seen_by_b=req("/api/daily-records?start_date=2030-02-01&end_date=2030-02-01",token=device_b["token"])
            synced=next(x for x in seen_by_b if x["id"]=="device-sync")
            assert synced["production"]["Red"]==100 and synced["environment"]==env_sample
            req("/api/daily-records/sync","POST",[{"id":"device-sync","date":"2030-02-01","polyhouse":"PH1","production":{"Red":125},"updated_at":"2030-02-01T00:00:02Z"}],device_b["token"])
            _,seen_by_a=req("/api/daily-records?start_date=2030-02-01&end_date=2030-02-01",token=token)
            assert next(x for x in seen_by_a if x["id"]=="device-sync")["production"]["Red"]==125
            # Concurrent sync pressure: 10 workers × 50 unique records = 500 writes.
            def batch(w):
                rows=[]
                for i in range(50):
                    ds=f"2030-01-{(i%28)+1:02d}"
                    rows.append({"id":f"stress-{w}-{i}","date":ds,"polyhouse":"PH1","production":{"Red":i+1},"updated_at":f"2030-01-01T00:{w:02d}:{i%60:02d}Z"})
                return req("/api/daily-records/sync","POST",rows,token)[0]
            started=time.time()
            with concurrent.futures.ThreadPoolExecutor(max_workers=10) as pool:
                codes=list(pool.map(batch,range(10)))
            assert all(x==200 for x in codes),codes
            elapsed=time.time()-started
            status,rows=req("/api/daily-records?start_date=2030-01-01&end_date=2030-01-31",token=token)
            assert status==200 and len([r for r in rows if r["id"].startswith("stress-")])==500,len(rows)
            # Last-write-wins: stale payload cannot clobber the latest value.
            req("/api/daily-records/sync","POST",[{"id":"lww","date":"2030-01-01","polyhouse":"PH1","production":{"Red":9},"updated_at":"2030-01-02T00:00:00Z"}],token)
            req("/api/daily-records/sync","POST",[{"id":"lww","date":"2030-01-01","polyhouse":"PH1","production":{"Red":1},"updated_at":"2030-01-01T00:00:00Z"}],token)
            _,found=req("/api/daily-records?start_date=2030-01-01&end_date=2030-01-01",token=token)
            assert next(x for x in found if x["id"]=="lww")["production"]["Red"]==9
            # Read-only role is enforced server-side.
            _,viewer=req("/api/auth/login","POST",{"username":"viewer","password":"farm123","farm_code":"VFF"})
            assert req("/api/daily-records/sync","POST",[],viewer["token"])[0]==403
            # Delete and date filter.
            assert req("/api/daily-records/stress-0-0","DELETE",token=token)[0]==200
            # Multi-farm data isolation.
            _,farm=req("/api/farms","POST",{"name":"Second Farm","code":"SECOND"},token)
            fid=farm["id"]
            req("/api/daily-records/sync","POST",[{"id":"private","date":"2030-01-01","polyhouse":"PH1","production":{"Red":22},"updated_at":"2030-01-01T00:00:00Z"}],token,fid)
            _,other=req("/api/daily-records",token=token,farm="farm-vff")
            assert all(x["id"]!="private" for x in other)
            assert req("/api/users","GET",token=viewer["token"])[0]==403
            assert req("/api/users/supervisor/farms","PUT",{"farm_ids":["farm-vff",fid]},token)[0]==200
            _,supervisor=req("/api/auth/login","POST",{"username":"supervisor","password":"farm123","farm_code":"SECOND"})
            assert req("/api/daily-records",token=supervisor["token"],farm=fid)[0]==200
            assert req("/api/auth/login","POST",{"username":"viewer","password":"farm123","farm_code":"SECOND"})[0]==403
            # Frontend contains viewport-safe layout and offline service-worker registration.
            html=(ROOT/"index.html").read_text()
            assert 'name="viewport"' in html and "serviceWorker.register" in html and "refreshSync" in html
            assert "window.VFF_API_BASE" in html and 'fetch(API_BASE+"/api/public/farms")' in html
            assert "assignedPolyhouses" in html and "data-user-polyhouses" in html and 'if(!isAdmin())return toast("Only admins can change settings")' in html
            assert (ROOT/".github/workflows/deploy-pages.yml").exists() and (ROOT/"backend/setup_wizard.py").exists()
            assert "@media(max-width:640px)" in html and "@media(min-width:700px)" in html and "max-width:1100px" in html
            nav=html.split("function gotoTab(tab,refresh=true){",1)[1].split("document.querySelectorAll(\"#tabNav button\")",1)[0]
            assert "renderAll()" not in nav, "tab navigation must not recursively rebuild every screen"
            assert "saveUiState()" in nav, "tab selection should persist small UI state only"
            assert 'id="fertigation"' in html and 'id="ecValue"' in html and 'id="phValue"' in html
            assert all(f'id="{x}"' in html for x in ["humidity0900","temperature0900","humidity1200","temperature1200","humidity1600","temperature1600"])
            assert '/api/snapshot' in html and 'lastSyncByFarm' in html
            print(f"PASS: D1 migration, new climate fields, incremental multi-device sync, RBAC and tab-render regression; 50-client read burst in {burst_elapsed:.2f}s; 500 writes in {elapsed:.2f}s")
        finally:
            p.terminate()
            try:p.wait(timeout=5)
            except subprocess.TimeoutExpired:p.kill()
            if p.stdout: p.stdout.close()
if __name__=="__main__":main()
