#!/usr/bin/env python3
"""Run the local API and expose it with the user's stable Tailscale Funnel URL."""
import json, os, re, shutil, subprocess, sys, time, urllib.request
from backup import create_backup
from pathlib import Path
ROOT=Path(__file__).resolve().parents[1]
ENV_FILE=ROOT/"backend"/".env"

def read_env():
    values={}
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            line=line.strip()
            if line and not line.startswith("#") and "=" in line:
                k,v=line.split("=",1);values[k.strip()]=v.strip()
    return values

def find_tailscale():
    found=shutil.which("tailscale")
    if found:return found
    if os.name=="nt":
        for path in (Path(os.environ.get("ProgramFiles","C:/Program Files"))/"Tailscale"/"tailscale.exe",Path(os.environ.get("ProgramFiles(x86)","C:/Program Files (x86)"))/"Tailscale"/"tailscale.exe"):
            if path.exists():return str(path)
    for path in (Path("/usr/local/bin/tailscale"),Path("/opt/homebrew/bin/tailscale"),Path("/Applications/Tailscale.app/Contents/MacOS/Tailscale")):
        if path.exists():return str(path)
    return None

def main():
    if not ENV_FILE.exists():
        print("Setup file missing. Run setup_wizard.py first.");return 2
    env=os.environ.copy();env.update(read_env());env["PYTHONUNBUFFERED"]="1"
    port=env.get("PORT","8000")
    try:
        backup=create_backup(env.get("DB_PATH",ROOT/"backend"/"vibrant.db"))
        if backup:print("Startup backup created: "+str(backup))
    except Exception as e:print("Backup warning: "+str(e))
    server=subprocess.Popen([sys.executable,str(ROOT/"backend"/"server.py")],cwd=ROOT,env=env)
    try:
        healthy=False
        for _ in range(100):
            if server.poll() is not None:raise RuntimeError("Backend stopped during startup.")
            try:
                with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/health",timeout=1) as r:
                    healthy=r.status==200
                if healthy:break
            except Exception:time.sleep(.2)
        if not healthy:raise RuntimeError("Backend health check failed; check port 8000 is free.")
        print("Backend is healthy on the laptop. The database stays on its disk.")
        ts=find_tailscale()
        if not ts:
            raise RuntimeError("Tailscale CLI was not found. Install Tailscale, sign in, then run this launcher again: https://tailscale.com/download")
        print("Starting public HTTPS Funnel. On first run, approve Funnel in the browser if prompted.")
        result=subprocess.run([ts,"funnel","--bg",port],capture_output=True,text=True,timeout=90)
        output=(result.stdout+"\n"+result.stderr).strip()
        if output:print(output)
        if result.returncode:
            raise RuntimeError("Tailscale Funnel did not start. Sign in to Tailscale, enable HTTPS/MagicDNS and Funnel in its admin approval page, then run this launcher again. See https://tailscale.com/kb/1223/funnel")
        status=subprocess.run([ts,"funnel","status"],capture_output=True,text=True,timeout=20)
        status_text=(status.stdout+"\n"+status.stderr).strip()
        match=re.search(r"https://[a-zA-Z0-9.-]+\.ts\.net",status_text)
        if match:
            url=match.group(0).rstrip("/")
            (ROOT/"public-api-url.txt").write_text(url+"\n",encoding="utf-8")
            print("\nPUBLIC API BASE URL: "+url)
            print("Set GitHub repository variable VFF_API_BASE to exactly that URL, then run Deploy Fresh Tracker frontend to GitHub Pages.")
            print("This URL contains no secret. The admin password, signing key, and database are not sent to GitHub.")
        else:
            print("Could not detect the URL automatically. Run 'tailscale funnel status' to see it.")
            if status_text:print(status_text)
        print("\nKeep this window open while the backend is in use. Press Ctrl+C to stop it. Laptop shutdown also stops access.")
        while server.poll() is None:time.sleep(1)
        return int(server.returncode or 0)
    except KeyboardInterrupt:
        print("\nStopping backend and public Funnel…")
        return 0
    except Exception as e:
        print("\nSETUP/START ERROR: "+str(e))
        return 1
    finally:
        if server.poll() is None:
            server.terminate()
            try:server.wait(timeout=8)
            except subprocess.TimeoutExpired:server.kill()
        ts=find_tailscale()
        if ts:
            try:subprocess.run([ts,"funnel",env.get("PORT","8000"),"off"],capture_output=True,timeout=10)
            except Exception:pass

if __name__=="__main__":sys.exit(main())
