#!/usr/bin/env python3
"""Black-box API and platform smoke/stress tests; stdlib only.
Run: python3 tests/stress_test.py
"""
import concurrent.futures, json, os, socket, subprocess, sys, tempfile, time, urllib.error, urllib.request
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]

def free_port():
    with socket.socket() as s:
        s.bind(("127.0.0.1",0)); return s.getsockname()[1]

def main():
    port=free_port()
    with tempfile.TemporaryDirectory(prefix="vff-test-") as td:
        env=os.environ.copy(); env.update(PORT=str(port),DB_PATH=str(Path(td)/"test.db"),SECRET="test-secret",ADMIN_USERNAME="admin",ADMIN_PASSWORD="strong-test-password",DEMO_USERS="1")
        p=subprocess.Popen([sys.executable,str(ROOT/"backend/server.py")],cwd=ROOT,env=env,stdout=subprocess.PIPE,stderr=subprocess.STDOUT,text=True)
        base=f"http://127.0.0.1:{port}"
        def req(path,method="GET",body=None,token=None,farm=None):
            headers={"Content-Type":"application/json"}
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
            assert req("/")[0]==200
            assert req("/manifest.webmanifest")[0]==200
            assert req("/api/public/farms")[1][0]["code"]=="VFF"
            status,login=req("/api/auth/login","POST",{"username":"admin","password":"strong-test-password","farm_code":"VFF"})
            assert status==200,login
            token=login[1]["token"] if isinstance(login,tuple) else login["token"]
            assert req("/api/daily-records",token=token)[0]==200
            assert req("/api/config",token=token)[0]==200
            # Burst of 50 independently accepted clients (guards against accept-backlog stalls).
            burst_start=time.time()
            with concurrent.futures.ThreadPoolExecutor(max_workers=50) as pool:
                burst=list(pool.map(lambda _:req("/api/daily-records",token=token)[0],range(50)))
            burst_elapsed=time.time()-burst_start
            assert all(code==200 for code in burst),burst
            # Two independent authenticated device sessions see each other's writes.
            _,device_b=req("/api/auth/login","POST",{"username":"admin","password":"strong-test-password","farm_code":"VFF"})
            req("/api/daily-records/sync","POST",[{"id":"device-sync","date":"2030-02-01","polyhouse":"PH1","production":{"Red":100},"updated_at":"2030-02-01T00:00:01Z"}],token)
            _,seen_by_b=req("/api/daily-records?start_date=2030-02-01&end_date=2030-02-01",token=device_b["token"])
            assert next(x for x in seen_by_b if x["id"]=="device-sync")["production"]["Red"]==100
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
            assert "@media(max-width:640px)" in html and "@media(min-width:700px)" in html and "max-width:1100px" in html
            nav=html.split("function gotoTab(tab,refresh=true){",1)[1].split("document.querySelectorAll(\"#tabNav button\")",1)[0]
            assert "renderAll()" not in nav, "tab navigation must not recursively rebuild every screen"
            assert "saveUiState()" in nav, "tab selection should persist small UI state only"
            print(f"PASS: tab navigation avoids recursive full renders; mobile/tablet/desktop breakpoints, PWA, two-device sync, auth/RBAC, farm isolation; 50-client read burst in {burst_elapsed:.2f}s; 500 writes in {elapsed:.2f}s")
        finally:
            p.terminate()
            try:p.wait(timeout=5)
            except subprocess.TimeoutExpired:p.kill()
            if p.stdout: p.stdout.close()
if __name__=="__main__":main()
