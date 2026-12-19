#!/usr/bin/env python3
"""First-run desktop setup wizard for Vibrant Fresh Tracker (stdlib/Tkinter only)."""
import json, os, re, subprocess, sys, tkinter as tk
from pathlib import Path
from tkinter import filedialog, messagebox, ttk
from urllib.parse import urlparse

ROOT=Path(__file__).resolve().parents[1]
ENV_FILE=ROOT/"backend"/".env"
DEFAULT_DATA=Path.home()/"VibrantFreshTrackerData"

def env_read():
    out={}
    if ENV_FILE.exists():
        for line in ENV_FILE.read_text(encoding="utf-8").splitlines():
            line=line.strip()
            if line and not line.startswith("#") and "=" in line:
                k,v=line.split("=",1); out[k.strip()]=v.strip()
    return out

def write_env(values):
    ENV_FILE.parent.mkdir(parents=True,exist_ok=True)
    ENV_FILE.write_text("# Local backend settings; never commit this file.\n"+"".join(f"{k}={v}\n" for k,v in values.items()),encoding="utf-8")
    try: os.chmod(ENV_FILE,0o600)
    except OSError: pass

def origin_from_url(value):
    value=value.strip()
    if not value:raise ValueError("Enter the public HTTPS GitHub Pages site address; leaving it blank would allow any website origin.")
    u=urlparse(value if "://" in value else "https://"+value)
    if u.scheme!="https" or not u.hostname or u.username or u.password or u.query or u.fragment:
        raise ValueError("Use your HTTPS GitHub Pages address, such as https://vibrantfreshfarms-vff.github.io/")
    try:port=u.port
    except ValueError:raise ValueError("The GitHub Pages URL has an invalid port.")
    if port not in (None,443):raise ValueError("GitHub Pages should use its standard HTTPS address without a custom port.")
    return f"https://{u.netloc}".rstrip("/")

def configure_windows_autostart(data_dir, enabled):
    if os.name!="nt":return None
    task="Vibrant Fresh Tracker Backend"
    if not enabled:
        subprocess.run(["schtasks","/Delete","/TN",task,"/F"],capture_output=True,text=True)
        return "Automatic start disabled."
    data_dir=Path(data_dir);data_dir.mkdir(parents=True,exist_ok=True)
    cmd_path=data_dir/"Start-Vibrant-Backend.cmd";vbs_path=data_dir/"Start-Vibrant-Backend.vbs"
    log_path=data_dir/"backend-start.log"
    quote=lambda value:'"'+str(value).replace('"','""')+'"'
    cmd_lines=["@echo off",f"cd /d {quote(ROOT)}",f"{quote(sys.executable)} {quote(ROOT/'backend'/'launch.py')} >> {quote(log_path)} 2>&1",""]
    cmd_path.write_text("\r\n".join(cmd_lines),encoding="utf-8")
    escaped=str(cmd_path).replace('"','""')
    vbs_path.write_text('Set sh = CreateObject("WScript.Shell")\r\nsh.Run Chr(34) & "'+escaped+'" & Chr(34), 0, False\r\n',encoding="utf-8")
    subprocess.run(["schtasks","/Create","/TN",task,"/SC","ONLOGON","/TR",f'wscript.exe "{vbs_path}"',"/F"],check=True,capture_output=True,text=True)
    return str(log_path)

class Wizard:
    def __init__(self,root):
        self.root=root; root.title("Vibrant Fresh Tracker · Backend Setup"); root.geometry("650x820"); root.minsize(560,700)
        self.vars={}
        saved=env_read()
        self.add_title()
        box=ttk.Frame(root,padding=20);box.pack(fill="both",expand=True)
        self.section(box,"1 · Farm and first administrator")
        self.field(box,"Farm name","farm_name","Vibrant Fresh Farms LLP")
        self.field(box,"Farm code (2–20 letters/numbers/dash)","farm_code","VFF")
        self.field(box,"Admin display name","admin_name","Farm Admin")
        self.field(box,"Admin username","admin_username","admin")
        self.field(box,"Admin password (12+ characters)","admin_password","",show="•")
        self.field(box,"Confirm admin password","confirm_password","",show="•")
        self.section(box,"2 · Data and GitHub Pages")
        row=ttk.Frame(box);row.pack(fill="x",pady=3)
        ttk.Label(row,text="Data folder (outside the GitHub repo)",width=35).pack(side="left")
        self.vars["data_dir"]=tk.StringVar(value=saved.get("DB_PATH",str(DEFAULT_DATA/"vibrant.db")))
        ttk.Entry(row,textvariable=self.vars["data_dir"]).pack(side="left",fill="x",expand=True)
        ttk.Button(row,text="Browse…",command=self.browse).pack(side="left",padx=5)
        self.field(box,"GitHub Pages site URL (HTTPS)","pages_url","")
        ttk.Label(box,text="Use the exact Pages address, e.g. https://vibrantfreshfarms-vff.github.io/ for a user site. The backend will accept browser API calls only from this site.",wraplength=590).pack(anchor="w",pady=(2,10))
        self.section(box,"3 · Tailscale Funnel for worldwide access")
        ttk.Label(box,text="Tailscale Funnel gives this laptop a stable HTTPS address without buying a domain or opening router ports. Install Tailscale, sign in, then use the launch button below. First-time Funnel activation asks for approval in your browser.",wraplength=590).pack(anchor="w",pady=(0,8))
        self.auto_start=tk.BooleanVar(value=True)
        if os.name=="nt":ttk.Checkbutton(box,text="Start the backend automatically when this Windows user signs in",variable=self.auto_start).pack(anchor="w",pady=(0,8))
        links=ttk.Frame(box);links.pack(fill="x",pady=(0,10))
        ttk.Button(links,text="Open Tailscale downloads",command=lambda:__import__('webbrowser').open("https://tailscale.com/download")).pack(side="left")
        ttk.Button(links,text="Open GitHub Pages setup help",command=lambda:__import__('webbrowser').open("https://docs.github.com/pages/getting-started-with-github-pages/creating-a-github-pages-site")).pack(side="left",padx=8)
        self.status=tk.StringVar(value="Ready. Save creates the local database and admin account; credentials are hashed into SQLite.")
        ttk.Label(box,textvariable=self.status,wraplength=590,foreground="#315c24").pack(fill="x",pady=8)
        actions=ttk.Frame(box);actions.pack(fill="x",pady=(8,0))
        ttk.Button(actions,text="Save setup & create database",command=self.save).pack(side="left",fill="x",expand=True)
        ttk.Button(actions,text="Launch backend + Funnel",command=self.launch).pack(side="left",fill="x",expand=True,padx=(8,0))
        self.add_footer()
        # if configured, allow repeat launch without asking for admin credentials
        if ENV_FILE.exists(): self.status.set("Existing backend settings found. Saving again will not overwrite an existing database.")

    def add_title(self):
        frame=ttk.Frame(self.root,padding=(22,18,22,8));frame.pack(fill="x")
        ttk.Label(frame,text="🌿 Vibrant Fresh Tracker",font=("Segoe UI",18,"bold")).pack(anchor="w")
        ttk.Label(frame,text="Backend setup wizard · runs locally on this laptop",font=("Segoe UI",10)).pack(anchor="w")
    def add_footer(self):
        ttk.Label(self.root,text="Your database and signing key stay on this computer. Do not upload backend/.env or the data folder to GitHub.",wraplength=600,padding=14).pack(fill="x")
    def section(self,parent,text): ttk.Label(parent,text=text,font=("Segoe UI",11,"bold")).pack(anchor="w",pady=(10,3))
    def field(self,parent,label,key,default,show=None):
        row=ttk.Frame(parent);row.pack(fill="x",pady=3)
        ttk.Label(row,text=label,width=36).pack(side="left")
        v=tk.StringVar(value=default);self.vars[key]=v
        ttk.Entry(row,textvariable=v,show=show).pack(side="left",fill="x",expand=True)
    def browse(self):
        current=Path(self.vars["data_dir"].get()).expanduser()
        start=current.parent if current.suffix else current
        d=filedialog.askdirectory(title="Choose a private data folder",initialdir=str(start if start.exists() else DEFAULT_DATA))
        if d:self.vars["data_dir"].set(str(Path(d)/"vibrant.db"))
    def save(self):
        try:
            farm=self.vars["farm_name"].get().strip(); code=self.vars["farm_code"].get().strip().upper()
            username=self.vars["admin_username"].get().strip(); name=self.vars["admin_name"].get().strip() or username
            pw=self.vars["admin_password"].get(); confirm=self.vars["confirm_password"].get()
            if not farm:raise ValueError("Enter a farm name.")
            if not re.fullmatch(r"[A-Z0-9-]{2,20}",code):raise ValueError("Farm code must be 2–20 letters, numbers, or dashes.")
            if not re.fullmatch(r"[A-Za-z0-9_.-]{3,40}",username):raise ValueError("Admin username must be 3–40 letters, numbers, dots, dashes, or underscores.")
            db_path=Path(self.vars["data_dir"].get()).expanduser().resolve()
            db_path.parent.mkdir(parents=True,exist_ok=True)
            pages_origin=origin_from_url(self.vars["pages_url"].get())
            saved=env_read()
            env={"PORT":"8000","HOST":"127.0.0.1","DB_PATH":str(db_path),"SECRET":saved.get("SECRET") or __import__('secrets').token_urlsafe(48),"ALLOWED_ORIGINS":pages_origin}
            db_exists=db_path.exists() and db_path.stat().st_size>0
            if not db_exists:
                if len(pw)<12:raise ValueError("Choose an admin password with at least 12 characters.")
                if pw!=confirm:raise ValueError("Admin passwords do not match.")
                init_env=os.environ.copy();init_env.update(env,ADMIN_USERNAME=username,ADMIN_PASSWORD=pw,ADMIN_NAME=name,INITIAL_FARM_NAME=farm,INITIAL_FARM_CODE=code,DEMO_DATA="0",DEMO_USERS="0")
                code_py="import sys;sys.path.insert(0,sys.argv[1]);import server;server.init_db()"
                result=subprocess.run([sys.executable,"-c",code_py,str(ROOT/"backend")],cwd=ROOT,env=init_env,capture_output=True,text=True)
                if result.returncode:raise RuntimeError((result.stderr or result.stdout or "Database initialization failed")[-1200:])
            else:
                messagebox.showinfo("Existing data kept","A database already exists at this path. The wizard did not replace its accounts, farm, or records. Use Settings in the app to manage users.")
            write_env(env)
            auto_note=""
            if os.name=="nt":
                try:
                    log_path=configure_windows_autostart(db_path.parent,self.auto_start.get())
                    auto_note=(chr(10)*2+"Automatic start is configured for future Windows sign-ins. Log: "+str(log_path)) if self.auto_start.get() else chr(10)*2+"Automatic start is off; use Start-Windows.bat each run."
                except Exception as e:
                    auto_note="\n\nAutomatic start could not be configured: "+str(e)
            self.vars["admin_password"].set("");self.vars["confirm_password"].set("")
            self.status.set(f"Setup saved. Database: {db_path}. Next: install/sign in to Tailscale, then click Launch backend + Funnel.")
            messagebox.showinfo("Setup complete","Local backend is configured. The admin password was hashed into the database and is not stored in the setup file."+chr(10)*2+"Next, install Tailscale and sign in on this laptop. Click Launch backend + Funnel once to finish first-time approval and get the URL."+auto_note)
        except Exception as e: messagebox.showerror("Setup not completed",str(e))
    def launch(self):
        if not ENV_FILE.exists():
            messagebox.showwarning("Save setup first","Complete and save the first setup step before launching.");return
        try:
            if os.name=="nt":
                subprocess.Popen([sys.executable,str(ROOT/"backend"/"launch.py")],cwd=ROOT,creationflags=getattr(subprocess,"CREATE_NEW_CONSOLE",0))
            else:
                subprocess.Popen([sys.executable,str(ROOT/"backend"/"launch.py")],cwd=ROOT,start_new_session=True)
            self.status.set("Backend launcher opened. Check its window for the HTTPS Funnel address. Add that URL to GitHub Actions variable VFF_API_BASE, then redeploy Pages.")
        except Exception as e:messagebox.showerror("Could not launch",str(e))

if __name__=="__main__":
    root=tk.Tk();Wizard(root);root.mainloop()
