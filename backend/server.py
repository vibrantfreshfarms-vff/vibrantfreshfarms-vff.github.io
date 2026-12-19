#!/usr/bin/env python3
"""
Vibrant Fresh Farms — Fresh Tracker Backend (zero-dependency)
=============================================================
Python 3 stdlib only: ThreadingHTTPServer + SQLite + scrypt + HMAC-JWT.
Serves the PWA frontend AND the REST API from one process, so a single
free deploy (Render / Railway / Fly.io / any VPS / Docker) is all you need.
Multi-device sync: SQLite is the single source of truth; every device
pulls on load and pushes via /sync endpoints (last-write-wins by updated_at).

API (compatible with the original Expo app):
  POST   /api/auth/login
  GET    /api/public/farms
  GET/POST /api/farms            PUT/DELETE /api/farms/{id}
  GET/PUT  /api/config
  GET    /api/daily-records?start_date&end_date&polyhouse
  POST   /api/daily-records/sync          DELETE /api/daily-records/{id}
  GET    /api/packing-reports?start_date&end_date
  POST   /api/packing-reports/sync        DELETE /api/packing-reports/{id}
  GET    /api/department-attendance?start_date&end_date
  POST   /api/department-attendance/sync  DELETE /api/department-attendance/{id}
  GET/POST /api/users                     DELETE /api/users/{username}
  PUT    /api/users/{username}/farms | /roles | /polyhouses
  GET    /api/health
Auth: Authorization: Bearer <jwt>  +  X-Farm-Id: <farm_id> (data scoping)
Roles: admin (all) / editor (write) / viewer (read-only)
Env: PORT (default 8000), DB_PATH (default ./vibrant.db), SECRET (jwt secret)
"""
import base64, hashlib, hmac, json, os, re, sqlite3, threading, time, uuid, secrets
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
from urllib.parse import urlparse, parse_qs, unquote

PORT = int(os.environ.get("PORT", "8000"))
HOST = os.environ.get("HOST", "0.0.0.0")
DB_PATH = os.environ.get("DB_PATH", os.path.join(os.path.dirname(os.path.abspath(__file__)), "vibrant.db"))
ALLOWED_ORIGINS = {x.strip().rstrip("/") for x in os.environ.get("ALLOWED_ORIGINS", "*").split(",") if x.strip()}
SECRET = os.environ.get("SECRET", "vibrant-fresh-dev-secret-change-in-prod")
ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))  # project root (frontend lives here)
_lock = threading.Lock()
_login_attempts = {}

POLYHOUSES = [f"PH{i+1}" for i in range(20)]
VARIETIES = ["Red","Avalanche","Revival","Jumeliya","Gold Strike","Blonde Beauty","Rockstar","Peach Avalanche","Hot Shot","Sweet Avalanche","Karanja","Purple"]
DEPARTMENTS = ["Packhouse Men","Packhouse Female","Maintenance","Irrigation","Electrician","Canteen","Security Day","Supervisor","Store","MP Men","MP Women"]
DEFAULT_CONFIG = {"polyhouses": POLYHOUSES, "departments": DEPARTMENTS, "varieties": VARIETIES,
    "pests": ["Thrips","Mites","Aphids","Caterpillar","Powdery Mildew","Botrytis"],
    "pesticides": ["Abamectin","Spinosad","Imidacloprid","Sulphur","Mancozeb"],
    "targets": {ph: 900 + ((i*137) % 700) for i, ph in enumerate(POLYHOUSES)}}

# ---------- DB ----------
def db():
    # WAL and indexes are initialized once; avoid per-request PRAGMA writes because
    # those contend with readers under burst traffic. SQLite's connect timeout
    # handles short writer contention without stalling the whole request pool.
    c = sqlite3.connect(DB_PATH, timeout=5, check_same_thread=False)
    c.row_factory = sqlite3.Row
    return c

def allowed_polyhouses(c, username, farm_id, role):
    if role == "admin": return None
    row=c.execute("SELECT data FROM configs WHERE farm_id=?",(farm_id,)).fetchone()
    configured=set(json.loads(row[0]).get("polyhouses",[])) if row else set(POLYHOUSES)
    assigned={r[0] for r in c.execute("SELECT polyhouse FROM user_polyhouses WHERE username=? AND farm_id=?",(username,farm_id)).fetchall()}
    return configured & assigned

def config_for_user(c,farm_id,user,allowed=None):
    row=c.execute("SELECT data FROM configs WHERE farm_id=?",(farm_id,)).fetchone()
    config=json.loads(row[0]) if row else json.loads(json.dumps(DEFAULT_CONFIG))
    if user.get("role")!="admin":
        visible=allowed if allowed is not None else allowed_polyhouses(c,user["sub"],farm_id,user.get("role"))
        visible=set(visible or [])
        config["polyhouses"]=[ph for ph in config.get("polyhouses",[]) if ph in visible]
        config["targets"]={ph:value for ph,value in config.get("targets",{}).items() if ph in visible}
    return config

def init_db():
    with _lock:
        c = db()
        c.execute("PRAGMA journal_mode=WAL")
        c.executescript("""
        CREATE TABLE IF NOT EXISTS users(username TEXT PRIMARY KEY, password_hash TEXT, name TEXT, role TEXT DEFAULT 'viewer');
        CREATE TABLE IF NOT EXISTS farms(id TEXT PRIMARY KEY, name TEXT, code TEXT UNIQUE, accent TEXT DEFAULT 'leaf', logo TEXT DEFAULT '');
        CREATE TABLE IF NOT EXISTS user_farms(username TEXT, farm_id TEXT, PRIMARY KEY(username,farm_id));
        CREATE TABLE IF NOT EXISTS user_polyhouses(username TEXT, farm_id TEXT, polyhouse TEXT, PRIMARY KEY(username,farm_id,polyhouse));
        CREATE TABLE IF NOT EXISTS schema_meta(key TEXT PRIMARY KEY, value TEXT);
        CREATE TABLE IF NOT EXISTS configs(farm_id TEXT PRIMARY KEY, data TEXT);
        CREATE TABLE IF NOT EXISTS daily_records(farm_id TEXT, id TEXT, date TEXT, polyhouse TEXT, data TEXT, updated_at TEXT, PRIMARY KEY(farm_id,id));
        CREATE TABLE IF NOT EXISTS packing_reports(farm_id TEXT, id TEXT, date TEXT, data TEXT, updated_at TEXT, PRIMARY KEY(farm_id,id));
        CREATE TABLE IF NOT EXISTS dept_attendance(farm_id TEXT, id TEXT, date TEXT, data TEXT, updated_at TEXT, PRIMARY KEY(farm_id,id));
        CREATE TABLE IF NOT EXISTS record_deletions(farm_id TEXT, resource TEXT, record_id TEXT, deleted_at TEXT, PRIMARY KEY(farm_id,resource,record_id));
        CREATE TABLE IF NOT EXISTS config_sync(farm_id TEXT PRIMARY KEY, updated_at TEXT);
        CREATE TABLE IF NOT EXISTS sync_changes(seq INTEGER PRIMARY KEY AUTOINCREMENT, farm_id TEXT NOT NULL, resource TEXT NOT NULL, record_id TEXT NOT NULL, deleted INTEGER NOT NULL DEFAULT 0, polyhouse TEXT NOT NULL DEFAULT '');
        CREATE INDEX IF NOT EXISTS idx_sync_changes_farm_seq ON sync_changes(farm_id,seq);
        CREATE INDEX IF NOT EXISTS idx_dr_date ON daily_records(farm_id,date);
        CREATE INDEX IF NOT EXISTS idx_pr_date ON packing_reports(farm_id,date);
        CREATE INDEX IF NOT EXISTS idx_da_date ON dept_attendance(farm_id,date);
        """)
        if "polyhouse" not in {r[1] for r in c.execute("PRAGMA table_info(sync_changes)").fetchall()}:
            c.execute("ALTER TABLE sync_changes ADD COLUMN polyhouse TEXT NOT NULL DEFAULT ''")
        if c.execute("SELECT COUNT(*) FROM users").fetchone()[0] == 0:
            seed(c)
        # One-time migration is least-privilege: existing non-admin users start with
        # no PH access until an admin explicitly assigns their allowed areas.
        migrated=c.execute("SELECT value FROM schema_meta WHERE key='ph_assignments_initialized'").fetchone()
        if not migrated:
            c.execute("INSERT OR REPLACE INTO schema_meta(key,value) VALUES('ph_assignments_initialized','1')")
        c.commit(); c.close()

def hash_pw(pw):
    salt = os.urandom(16)
    h = hashlib.scrypt(pw.encode(), salt=salt, n=2**14, r=8, p=1)
    return base64.b64encode(salt).decode() + "$" + base64.b64encode(h).decode()

def check_pw(pw, stored):
    try:
        salt_b64, hash_b64 = stored.split("$")
        salt = base64.b64decode(salt_b64); expected = base64.b64decode(hash_b64)
        h = hashlib.scrypt(pw.encode(), salt=salt, n=2**14, r=8, p=1)
        return hmac.compare_digest(h, expected)
    except Exception:
        return False

def utc_now():
    from datetime import datetime, timezone
    return datetime.now(timezone.utc).isoformat(timespec="milliseconds").replace("+00:00", "Z")


def seed(c):
    farm_id = "farm-vff"
    farm_name = os.environ.get("INITIAL_FARM_NAME", "Vibrant Fresh Farms LLP")
    farm_code = os.environ.get("INITIAL_FARM_CODE", "VFF").strip().upper()
    c.execute("INSERT OR IGNORE INTO farms VALUES(?,?,?, 'leaf','')", (farm_id, farm_name, farm_code))
    admin_user = os.environ.get("ADMIN_USERNAME", "admin")
    admin_password = os.environ.get("ADMIN_PASSWORD")
    if not admin_password:
        admin_password = secrets.token_urlsafe(18)
        print(f"\nOne-time admin password for {admin_user}: {admin_password}\n", flush=True)
    users = [(admin_user,admin_password,os.environ.get("ADMIN_NAME","Farm Admin"),"admin")]
    if os.environ.get("DEMO_USERS", "0") == "1":
        users += [("supervisor","farm123","Supervisor","editor"),("viewer","farm123","Viewer","viewer")]
    for u, p, n, r in users:
        c.execute("INSERT OR IGNORE INTO users VALUES(?,?,?,?)", (u, hash_pw(p), n, r))
        c.execute("INSERT OR IGNORE INTO user_farms VALUES(?,?)", (u, farm_id))
    c.execute("INSERT OR IGNORE INTO configs VALUES(?,?)", (farm_id, json.dumps(DEFAULT_CONFIG)))
    c.execute("INSERT OR IGNORE INTO config_sync VALUES(?,?)", (farm_id, utc_now()))
    # Demo records are opt-in only; a fresh production backend starts with clean tables.
    if os.environ.get("DEMO_DATA", "0") == "1":
        import random
        rnd = random.Random(42)
        from datetime import date, timedelta
        today = date.today()
        for d in range(6, -1, -1):
            dt = today - timedelta(days=d); ds = dt.isoformat()
            logged = 14 if d == 0 else rnd.randint(11, 16)
            for i in range(logged):
                ph = f"PH{i+1}"; prod = {}
                for _ in range(rnd.randint(1, 3)):
                    prod[rnd.choice(VARIETIES)] = rnd.randint(120, 650)
                rec = {"id": f"{ds}-{ph}", "date": ds, "polyhouse": ph, "production": prod,
                       "men_attendance": rnd.randint(2, 9), "women_attendance": rnd.randint(3, 12),
                       "men_activity": {"Hosing": rnd.randint(0,100), "Drenching": rnd.randint(0,100)},
                       "women_activity": {"Disbudding": rnd.randint(0,100), "Weeding": rnd.randint(0,100), "Cutting": rnd.randint(0,100), "Bending": rnd.randint(0,100)},
                       "spray": {"pest_name": "", "pesticide_used": ""},
                       "environment": {"fertigation": rnd.choice(["yes","no"]), "ec": f"{rnd.uniform(1.0,1.8):.3f}", "ph": f"{rnd.uniform(6.0,7.5):.3f}", "readings": {"09:00": {"humidity": rnd.randint(60,90), "temperature": rnd.randint(180,260)/10}, "12:00": {"humidity": rnd.randint(45,80), "temperature": rnd.randint(240,330)/10}, "16:00": {"humidity": rnd.randint(50,85), "temperature": rnd.randint(210,290)/10}}},
                       "updated_at": utc_now()}
                c.execute("INSERT OR IGNORE INTO daily_records VALUES(?,?,?,?,?,?)", (farm_id, rec["id"], ds, ph, json.dumps(rec), rec["updated_at"]))
            pe, pl = rnd.randint(1800,3200), rnd.randint(400,900)
            pack = {"id": ds, "date": ds, "process_export": pe, "process_local": pl, "waste_flowers": rnd.randint(20,120),
                    "process_above_40cm": rnd.randint(55,85), "process_below_40cm": rnd.randint(15,45),
                    "dispatch_export": pe-rnd.randint(100,400), "dispatch_local": pl-rnd.randint(50,200),
                    "closing_export": rnd.randint(80,300), "closing_local": rnd.randint(20,120),
                    "total_production": pe+pl, "unprocess_stock": rnd.randint(0,150), "labour_male": rnd.randint(8,16), "labour_female": rnd.randint(10,22),
                    "waste_reasons": {"Transit Breakage": rnd.randint(0,40), "Drooping": rnd.randint(0,30)}, "updated_at": utc_now()}
            c.execute("INSERT OR IGNORE INTO packing_reports VALUES(?,?,?,?,?)", (farm_id, ds, ds, json.dumps(pack), pack["updated_at"]))
            deps = {dep: rnd.randint(1,14) for dep in DEPARTMENTS}
            da = {"id": ds, "date": ds, "departments": deps, "updated_at": utc_now()}
            c.execute("INSERT OR IGNORE INTO dept_attendance VALUES(?,?,?,?,?)", (farm_id, ds, ds, json.dumps(da), da["updated_at"]))

# ---------- JWT (HMAC-SHA256, stdlib) ----------
def b64u(b): return base64.urlsafe_b64encode(b).rstrip(b"=").decode()
def make_token(username, role):
    hdr = b64u(json.dumps({"alg":"HS256","typ":"JWT"}).encode())
    payload = b64u(json.dumps({"sub": username, "role": role, "exp": int(time.time()) + 7*24*3600}).encode())
    sig = b64u(hmac.new(SECRET.encode(), f"{hdr}.{payload}".encode(), hashlib.sha256).digest())
    return f"{hdr}.{payload}.{sig}"
def verify_token(tok):
    try:
        hdr, payload, sig = tok.split(".")
        expected = b64u(hmac.new(SECRET.encode(), f"{hdr}.{payload}".encode(), hashlib.sha256).digest())
        if not hmac.compare_digest(sig, expected): return None
        data = json.loads(base64.urlsafe_b64decode(payload + "=" * (-len(payload) % 4)))
        if data.get("exp", 0) < time.time(): return None
        return data
    except Exception:
        return None

# ---------- HTTP ----------
MIME = {".html":"text/html",".js":"text/javascript",".css":"text/css",".json":"application/json",".webmanifest":"application/manifest+json",".png":"image/png",".svg":"image/svg+xml",".ico":"image/x-icon"}
class Handler(BaseHTTPRequestHandler):
    server_version = "VibrantBackend/1.0"
    def log_message(self, fmt, *args): pass  # quiet; use /api/health for checks
    def _json(self, code, obj):
        body = json.dumps(obj).encode()
        self.send_response(code)
        self.send_header("Content-Type", "application/json")
        origin = self.headers.get("Origin", "").rstrip("/")
        if "*" in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", "*")
        elif origin and origin in ALLOWED_ORIGINS:
            self.send_header("Access-Control-Allow-Origin", origin)
            self.send_header("Vary", "Origin")
        self.send_header("Access-Control-Allow-Headers", "Content-Type, Authorization, X-Farm-Id")
        self.send_header("Access-Control-Allow-Methods", "GET, POST, PUT, DELETE, OPTIONS")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers(); self.wfile.write(body)
    def _body(self):
        n = int(self.headers.get("Content-Length") or 0)
        if n == 0: return {}
        try: return json.loads(self.rfile.read(n).decode() or "{}")
        except Exception: return {}
    def _auth(self):
        h = self.headers.get("Authorization", "")
        if not h.startswith("Bearer "): return None
        return verify_token(h[7:])
    def _farm(self, user):
        fid = self.headers.get("X-Farm-Id")
        c = db()
        try:
            if fid:
                allowed=c.execute("SELECT 1 FROM user_farms WHERE username=? AND farm_id=?", (user["sub"], fid)).fetchone()
                return fid if allowed else None
            row = c.execute("SELECT farm_id FROM user_farms WHERE username=? LIMIT 1", (user["sub"],)).fetchone()
            return row[0] if row else None
        finally: c.close()
    def _require(self, write=False, admin=False):
        user = self._auth()
        if not user: self._json(401, {"detail": "Not authenticated"}); return None
        # Roles are read live so a demoted/deleted account cannot keep old privileges
        # using a previously issued seven-day token.
        c=db();current=c.execute("SELECT role FROM users WHERE username=?",(user.get("sub"),)).fetchone();c.close()
        if not current:self._json(401,{"detail":"Account is no longer active"});return None
        user["role"]=current["role"]
        if write and user.get("role") == "viewer": self._json(403, {"detail": "Read-only role"}); return None
        if admin and user.get("role") != "admin": self._json(403, {"detail": "Admin role required"}); return None
        return user
    def do_OPTIONS(self): self._json(200, {})
    def do_GET(self): self._route("GET")
    def do_POST(self): self._route("POST")
    def do_PUT(self): self._route("PUT")
    def do_DELETE(self): self._route("DELETE")

    def _route(self, method):
        u = urlparse(self.path); path = u.path.rstrip("/") or "/"; q = parse_qs(u.query)
        def qp(k): return q.get(k, [None])[0]
        try:
            # ---- health ----
            if path == "/api/health":
                c = db(); n = c.execute("SELECT COUNT(*) FROM daily_records").fetchone()[0]; c.close()
                return self._json(200, {"status": "ok", "records": n, "time": int(time.time())})
            # ---- login ----
            if path == "/api/auth/login" and method == "POST":
                peer=self.client_address[0]; now=time.monotonic()
                recent=[t for t in _login_attempts.get(peer,[]) if now-t<60]
                if len(recent)>=10: return self._json(429, {"detail": "Too many sign-in attempts. Wait a minute and try again."})
                b = self._body(); c = db()
                row = c.execute("SELECT * FROM users WHERE username=?", (str(b.get("username","")).strip(),)).fetchone()
                if not row or not check_pw(str(b.get("password","")), row["password_hash"]):
                    recent.append(now); _login_attempts[peer]=recent; c.close(); return self._json(401, {"detail": "Incorrect username or password"})
                _login_attempts.pop(peer,None)
                farms = [dict(r) for r in c.execute("SELECT f.* FROM farms f JOIN user_farms uf ON uf.farm_id=f.id WHERE uf.username=?", (row["username"],)).fetchall()]
                active = farms[0]["id"] if farms else None
                if b.get("farm_code"):
                    m = [f for f in farms if f["code"].lower() == str(b["farm_code"]).lower()]
                    if not m:
                        c.close(); return self._json(403, {"detail": "This account does not have access to that farm"})
                    active = m[0]["id"]
                ph_access=allowed_polyhouses(c,row["username"],active,row["role"]) if active else (None if row["role"]=="admin" else set())
                c.close()
                return self._json(200, {"token": make_token(row["username"], row["role"]),
                    "user": {"username": row["username"], "name": row["name"], "role": row["role"]},
                    "farms": farms, "active_farm_id": active,"allowed_polyhouses":None if ph_access is None else sorted(ph_access)})
            if path == "/api/public/farms" and method == "GET":
                c = db(); rows = [dict(r) for r in c.execute("SELECT id,name,code FROM farms").fetchall()]; c.close()
                return self._json(200, rows)
            # ---- incremental multi-device snapshot ----
            if path == "/api/snapshot" and method == "GET":
                user = self._require()
                if not user: return
                fid = self._farm(user)
                if not fid: return self._json(403, {"detail": "Farm access denied"})
                raw_since = qp("since")
                try: cursor = max(0, int(raw_since)) if raw_since not in (None, "") else None
                except ValueError: cursor = None
                full = cursor is None
                c = db()
                c.execute("BEGIN")  # Keep the snapshot and its sequence watermark from one consistent DB view.
                allowed=allowed_polyhouses(c,user["sub"],fid,user.get("role"))
                if full:
                    changed = None
                else:
                    events=c.execute("SELECT resource,record_id,deleted,seq,polyhouse FROM sync_changes WHERE farm_id=? AND seq>? ORDER BY seq", (fid, cursor)).fetchall()
                    latest={(r["resource"],r["record_id"]):r for r in events}
                    changed=list(latest.values())
                def load_rows(table, resource, ids=None):
                    if ids is not None and not ids:return []
                    where="farm_id=?"; args=[fid]
                    if resource=="daily" and allowed is not None:
                        if not allowed:return []
                        phs=sorted(allowed);where+=" AND polyhouse IN ("+",".join("?" for _ in phs)+")";args.extend(phs)
                    if ids is not None:
                        where+=" AND id IN ("+",".join("?" for _ in ids)+")";args.extend(ids)
                    rows=c.execute(f"SELECT data FROM {table} WHERE {where}",args).fetchall()
                    return [json.loads(r[0]) for r in rows]
                deleted=[]
                if full:
                    records=load_rows("daily_records","daily")
                    packing=load_rows("packing_reports","packing")
                    dept=load_rows("dept_attendance","dept")
                else:
                    groups={"daily":[],"packing":[],"dept":[]}
                    for row in changed:
                        resource=row["resource"]
                        if resource not in groups: continue
                        if resource=="daily" and allowed is not None and row["polyhouse"] not in allowed: continue
                        if row["deleted"]: deleted.append({"resource":resource,"id":row["record_id"]})
                        else: groups[resource].append(row["record_id"])
                    records=load_rows("daily_records","daily",groups["daily"])
                    packing=load_rows("packing_reports","packing",groups["packing"])
                    dept=load_rows("dept_attendance","dept",groups["dept"])
                    # A missing current row after an upsert event is treated as a deletion to heal stale clients.
                    for resource,rows,ids in (("daily",records,groups["daily"]),("packing",packing,groups["packing"]),("dept",dept,groups["dept"])):
                        found={str(x.get("id") or x.get("date")) for x in rows}
                        for rid in ids:
                            if str(rid) not in found and not any(d["resource"]==resource and d["id"]==rid for d in deleted): deleted.append({"resource":resource,"id":rid})
                farms=[dict(r) for r in c.execute("SELECT f.* FROM farms f JOIN user_farms uf ON uf.farm_id=f.id WHERE uf.username=?", (user["sub"],)).fetchall()]
                users=[]
                if user.get("role")=="admin":
                    for r in c.execute("SELECT username,name,role FROM users").fetchall():
                        assigned=[x[0] for x in c.execute("SELECT farm_id FROM user_farms WHERE username=?",(r["username"],)).fetchall()]
                        ph_access=[x[0] for x in c.execute("SELECT polyhouse FROM user_polyhouses WHERE username=? AND farm_id=? ORDER BY polyhouse",(r["username"],fid)).fetchall()]
                        users.append({"username":r["username"],"name":r["name"],"role":r["role"],"farm_ids":assigned,"polyhouses":ph_access})
                config=config_for_user(c,fid,user,allowed)
                server_time=str(c.execute("SELECT COALESCE(MAX(seq),0) FROM sync_changes WHERE farm_id=?",(fid,)).fetchone()[0])
                c.close()
                return self._json(200,{"records":records,"packing":packing,"dept":dept,"config":config,"farms":farms,"users":users,"deleted":deleted,"full":full,"server_time":server_time,"allowed_polyhouses":None if allowed is None else sorted(allowed),"role":user.get("role")})
            # ---- farms ----
            if path == "/api/farms" and method == "GET":
                user = self._require()
                if not user: return
                c = db(); rows = [dict(r) for r in c.execute("SELECT f.* FROM farms f JOIN user_farms uf ON uf.farm_id=f.id WHERE uf.username=?", (user["sub"],)).fetchall()]; c.close()
                return self._json(200, rows)
            if path == "/api/farms" and method == "POST":
                user = self._require(write=True, admin=True)
                if not user: return
                b = self._body(); name=str(b.get("name","Farm")).strip(); code=str(b.get("code","FARM")).strip().upper(); fid = "farm-" + uuid.uuid4().hex[:8]
                if not name or not re.fullmatch(r"[A-Z0-9-]{2,20}",code): return self._json(400, {"detail": "Farm name and a 2–20 character alphanumeric code are required"})
                c = db()
                try: c.execute("INSERT INTO farms VALUES(?,?,?, 'leaf','')", (fid, name, code))
                except sqlite3.IntegrityError: c.close(); return self._json(400, {"detail": "Farm code already exists"})
                c.execute("INSERT INTO user_farms VALUES(?,?)", (user["sub"], fid))
                c.execute("INSERT OR IGNORE INTO configs VALUES(?,?)", (fid, json.dumps(DEFAULT_CONFIG)))
                c.commit(); c.close(); return self._json(200, {"id": fid, "name": b.get("name"), "code": b.get("code")})
            m = re.match(r"^/api/farms/([^/]+)$", path)
            if m and method in ("PUT", "DELETE"):
                user = self._require(write=True, admin=True)
                if not user: return
                fid = unquote(m.group(1)); c = db()
                if not c.execute("SELECT 1 FROM user_farms WHERE username=? AND farm_id=?", (user["sub"], fid)).fetchone():
                    c.close(); return self._json(403, {"detail": "Farm access denied"})
                if method == "DELETE":
                    if fid == "farm-vff": c.close(); return self._json(400, {"detail": "The initial farm cannot be deleted"})
                    for t in ("daily_records","packing_reports","dept_attendance","configs","user_farms","user_polyhouses","sync_changes","record_deletions","config_sync"): 
                        c.execute(f"DELETE FROM {t} WHERE farm_id=?", (fid,))
                    c.execute("DELETE FROM farms WHERE id=?", (fid,)); c.commit(); c.close()
                    return self._json(200, {"ok": True})
                b = self._body(); name=str(b.get("name","")).strip(); code=str(b.get("code","")).strip().upper()
                if not name or not re.fullmatch(r"[A-Z0-9-]{2,20}",code): c.close(); return self._json(400, {"detail": "Farm name and a 2–20 character alphanumeric code are required"})
                try: c.execute("UPDATE farms SET name=?, code=?, accent=? WHERE id=?", (name, code, b.get("accent","leaf"), fid))
                except sqlite3.IntegrityError: c.close(); return self._json(400, {"detail": "Farm code already exists"})
                c.commit(); c.close(); return self._json(200, {"ok": True})
            # ---- config ----
            if path == "/api/config":
                if method not in ("GET","PUT"):return self._json(405,{"detail":"Method not allowed"})
                user = self._require(write=(method == "PUT"), admin=(method == "PUT"))
                if not user: return
                fid = self._farm(user)
                if not fid: return self._json(403, {"detail": "Farm access denied"})
                c = db()
                if method == "GET":
                    result=config_for_user(c,fid,user);c.close()
                    return self._json(200,result)
                c.execute("INSERT OR REPLACE INTO configs VALUES(?,?)", (fid, json.dumps(self._body())))
                c.execute("INSERT OR REPLACE INTO config_sync VALUES(?,?)", (fid, utc_now()))
                c.execute("INSERT INTO sync_changes(farm_id,resource,record_id,deleted) VALUES(?,?,?,0)",(fid,"config","config"))
                c.commit(); c.close()
                return self._json(200, {"ok": True})
            # ---- generic record resources ----
            RES = {"/api/daily-records": ("daily_records", "polyhouse"),
                   "/api/packing-reports": ("packing_reports", None),
                   "/api/department-attendance": ("dept_attendance", None)}
            for base, (table, extra) in RES.items():
                if path == base and method == "GET":
                    user = self._require()
                    if not user: return
                    fid = self._farm(user)
                    if not fid: return self._json(403, {"detail": "Farm access denied"})
                    c = db()
                    sql = f"SELECT data FROM {table} WHERE farm_id=?"; args = [fid]
                    if table=="daily_records" and user.get("role")!="admin":
                        allowed=allowed_polyhouses(c,user["sub"],fid,user.get("role"))
                        if not allowed:c.close();return self._json(200,[])
                        sql += " AND polyhouse IN ("+",".join("?" for _ in allowed)+")";args.extend(sorted(allowed))
                    if qp("start_date"): sql += " AND date>=?"; args.append(qp("start_date"))
                    if qp("end_date"): sql += " AND date<=?"; args.append(qp("end_date"))
                    if extra and qp("polyhouse"): sql += " AND polyhouse=?"; args.append(qp("polyhouse"))
                    rows = [json.loads(r[0]) for r in c.execute(sql, args).fetchall()]; c.close()
                    return self._json(200, rows)
                if path == base + "/sync" and method == "POST":
                    user = self._require(write=True)
                    if not user: return
                    fid = self._farm(user); items = self._body()
                    if not fid: return self._json(403, {"detail": "Farm access denied"})
                    if not isinstance(items, list): return self._json(400, {"detail": "Expected a list"})
                    c = db(); saved = 0
                    with _lock:
                        if table=="daily_records" and user.get("role")!="admin":
                            allowed=allowed_polyhouses(c,user["sub"],fid,user.get("role"))
                            if not allowed or any(str(it.get("polyhouse","")) not in allowed for it in items):
                                c.close();return self._json(403,{"detail":"You can only edit records for your assigned polyhouses"})
                        for it in items:
                            rid = str(it.get("id") or it.get("date") or uuid.uuid4().hex)
                            it["id"] = rid
                            existing = c.execute(f"SELECT updated_at FROM {table} WHERE farm_id=? AND id=?", (fid, rid)).fetchone()
                            if existing and str(it.get("updated_at","")) < str(existing[0]):
                                continue  # last-write-wins: skip stale write
                            if table == "daily_records":
                                c.execute("INSERT OR REPLACE INTO daily_records VALUES(?,?,?,?,?,?)", (fid, rid, it.get("date",""), it.get("polyhouse",""), json.dumps(it), it.get("updated_at","")))
                            else:
                                c.execute(f"INSERT OR REPLACE INTO {table} VALUES(?,?,?,?,?)", (fid, rid, it.get("date",""), json.dumps(it), it.get("updated_at","")))
                            resource={"daily_records":"daily","packing_reports":"packing","dept_attendance":"dept"}[table]
                            event_ph=str(it.get("polyhouse", "")) if table=="daily_records" else ""
                            c.execute("INSERT INTO sync_changes(farm_id,resource,record_id,deleted,polyhouse) VALUES(?,?,?,0,?)",(fid,resource,rid,event_ph))
                            saved += 1
                        c.commit()
                    c.close(); return self._json(200, {"saved": saved})
                mm = re.match(r"^" + re.escape(base) + r"/([^/]+)$", path)
                if mm and method == "DELETE":
                    user = self._require(write=True)
                    if not user: return
                    fid = self._farm(user)
                    if not fid: return self._json(403, {"detail": "Farm access denied"})
                    c = db(); rid=unquote(mm.group(1))
                    resource={"daily_records":"daily","packing_reports":"packing","dept_attendance":"dept"}[table]
                    event_ph=""
                    if table=="daily_records":
                        old=c.execute("SELECT polyhouse FROM daily_records WHERE farm_id=? AND id=?",(fid,rid)).fetchone()
                        event_ph=old[0] if old else ""
                        if user.get("role")!="admin" and old:
                            allowed=allowed_polyhouses(c,user["sub"],fid,user.get("role"))
                            if event_ph not in allowed:c.close();return self._json(404,{"detail":"Record not found"})
                    c.execute(f"DELETE FROM {table} WHERE farm_id=? AND id=?", (fid, rid))
                    c.execute("INSERT INTO sync_changes(farm_id,resource,record_id,deleted,polyhouse) VALUES(?,?,?,1,?)",(fid,resource,rid,event_ph))
                    c.commit(); c.close()
                    return self._json(200, {"ok": True})
            # ---- users ----
            if path == "/api/users" and method == "GET":
                user = self._require(admin=True)
                if not user: return
                c = db(); rows=[]; active_farm=self._farm(user)
                for r in c.execute("SELECT username,name,role FROM users").fetchall():
                    farms=[x[0] for x in c.execute("SELECT farm_id FROM user_farms WHERE username=?",(r["username"],)).fetchall()]
                    ph_access=[x[0] for x in c.execute("SELECT polyhouse FROM user_polyhouses WHERE username=? AND farm_id=? ORDER BY polyhouse",(r["username"],active_farm)).fetchall()] if active_farm else []
                    rows.append({"username":r["username"],"name":r["name"],"role":r["role"],"farm_ids":farms,"polyhouses":ph_access})
                c.close(); return self._json(200, rows)
            if path == "/api/users" and method == "POST":
                user = self._require(write=True, admin=True)
                if not user: return
                b = self._body(); uname=str(b.get("username","")).strip(); password=str(b.get("password","")); role=str(b.get("role","viewer"))
                if not re.fullmatch(r"[A-Za-z0-9_.-]{3,40}", uname): return self._json(400, {"detail": "Username must be 3–40 letters, numbers, dots, dashes or underscores"})
                if len(password)<8: return self._json(400, {"detail": "Password must be at least 8 characters"})
                if role not in ("admin","editor","viewer"): return self._json(400, {"detail": "Invalid role"})
                farm_id=self._farm(user)
                if not farm_id: return self._json(403, {"detail": "Farm access denied"})
                c = db()
                cfg=c.execute("SELECT data FROM configs WHERE farm_id=?",(farm_id,)).fetchone()
                configured=set(json.loads(cfg[0]).get("polyhouses",[])) if cfg else set(POLYHOUSES)
                requested=set(map(str,b.get("polyhouses",[]))) if isinstance(b.get("polyhouses",[]),list) else set()
                if not requested.issubset(configured):c.close();return self._json(400,{"detail":"One or more selected polyhouses are not configured for this farm"})
                try: c.execute("INSERT INTO users VALUES(?,?,?,?)", (uname, hash_pw(password), str(b.get("name",uname)), role))
                except sqlite3.IntegrityError: c.close(); return self._json(400, {"detail": "User exists"})
                c.execute("INSERT OR IGNORE INTO user_farms VALUES(?,?)", (uname, farm_id))
                if role!="admin":
                    for ph in requested:c.execute("INSERT INTO user_polyhouses(username,farm_id,polyhouse) VALUES(?,?,?)",(uname,farm_id,ph))
                c.commit(); c.close()
                return self._json(200, {"ok": True})
            mm = re.match(r"^/api/users/([^/]+)(?:/(farms|roles|polyhouses))?$", path)
            if mm:
                uname = unquote(mm.group(1)); sub = mm.group(2)
                if method == "DELETE" and not sub:
                    user = self._require(write=True, admin=True)
                    if not user: return
                    c = db(); c.execute("DELETE FROM users WHERE username=?", (uname,)); c.execute("DELETE FROM user_farms WHERE username=?", (uname,)); c.execute("DELETE FROM user_polyhouses WHERE username=?",(uname,)); c.commit(); c.close()
                    return self._json(200, {"ok": True})
                if method == "PUT" and sub == "farms":
                    user = self._require(write=True, admin=True)
                    if not user: return
                    b = self._body(); c = db(); allowed={r[0] for r in c.execute("SELECT farm_id FROM user_farms WHERE username=?", (user["sub"],)).fetchall()}
                    requested=set(map(str,b.get("farm_ids", [])))
                    if not requested.issubset(allowed): c.close(); return self._json(403, {"detail": "You can assign only farms you administer"})
                    previous={r[0] for r in c.execute("SELECT farm_id FROM user_farms WHERE username=?",(uname,)).fetchall()}
                    for removed in previous-requested:c.execute("DELETE FROM user_polyhouses WHERE username=? AND farm_id=?",(uname,removed))
                    c.execute("DELETE FROM user_farms WHERE username=?", (uname,))
                    for farm in requested: c.execute("INSERT OR IGNORE INTO user_farms VALUES(?,?)", (uname, farm))
                    c.commit(); c.close(); return self._json(200, {"ok": True})
                if method == "PUT" and sub == "roles":
                    user = self._require(write=True, admin=True)
                    if not user: return
                    b = self._body(); role=str(b.get("roles","viewer"))
                    if role not in ("admin","editor","viewer"): return self._json(400, {"detail": "Invalid role"})
                    c = db(); c.execute("UPDATE users SET role=? WHERE username=?", (role, uname)); c.commit(); c.close()
                    return self._json(200, {"ok": True})
                if method == "PUT" and sub == "polyhouses":
                    user = self._require(write=True, admin=True)
                    if not user: return
                    farm_id=self._farm(user)
                    if not farm_id:return self._json(403,{"detail":"Farm access denied"})
                    b=self._body(); requested=b.get("polyhouses",[])
                    if not isinstance(requested,list):return self._json(400,{"detail":"Expected a list of polyhouses"})
                    requested=set(map(str,requested));c=db()
                    member=c.execute("SELECT 1 FROM user_farms WHERE username=? AND farm_id=?",(uname,farm_id)).fetchone()
                    if not member:c.close();return self._json(400,{"detail":"Assign this user to the active farm first"})
                    cfg=c.execute("SELECT data FROM configs WHERE farm_id=?",(farm_id,)).fetchone()
                    configured=set(json.loads(cfg[0]).get("polyhouses",[])) if cfg else set(POLYHOUSES)
                    if not requested.issubset(configured):c.close();return self._json(400,{"detail":"One or more selected polyhouses are not configured for this farm"})
                    with _lock:
                        c.execute("DELETE FROM user_polyhouses WHERE username=? AND farm_id=?",(uname,farm_id))
                        for ph in requested:c.execute("INSERT INTO user_polyhouses(username,farm_id,polyhouse) VALUES(?,?,?)",(uname,farm_id,ph))
                        c.commit()
                    c.close();return self._json(200,{"ok":True,"polyhouses":sorted(requested)})
            # ---- static frontend ----
            if method == "GET" and not path.startswith("/api/"):
                rel = "index.html" if path in ("/", "/index.html") else path.lstrip("/")
                fp = os.path.realpath(os.path.join(ROOT, rel))
                if os.path.commonpath([ROOT, fp]) != ROOT or not os.path.isfile(fp):
                    return self._json(404, {"detail": "Not found"})
                ext = os.path.splitext(fp)[1].lower()
                data = open(fp, "rb").read()
                self.send_response(200)
                self.send_header("Content-Type", MIME.get(ext, "application/octet-stream"))
                self.send_header("Cache-Control", "no-cache")
                self.send_header("Content-Length", str(len(data)))
                self.end_headers(); self.wfile.write(data); return
            return self._json(404, {"detail": "Not found"})
        except Exception as e:
            return self._json(500, {"detail": f"Server error: {e}"})

class FreshTrackerHTTPServer(ThreadingHTTPServer):
    # Default listen backlog is only 5; increase it so short bursts of phone
    # reconnects/polling do not queue behind the kernel accept backlog.
    request_queue_size = 128
    daemon_threads = True
    block_on_close = False

if __name__ == "__main__":
    if len(SECRET) < 32 or SECRET == "vibrant-fresh-dev-secret-change-in-prod":
        raise SystemExit("SECURITY ERROR: set SECRET to a unique random value of at least 32 characters before starting the backend.")
    init_db()
    print(f"Vibrant Fresh Tracker backend on http://{HOST}:{PORT}  (DB: {DB_PATH})")
    FreshTrackerHTTPServer((HOST, PORT), Handler).serve_forever()
