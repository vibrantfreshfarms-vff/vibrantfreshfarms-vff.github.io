require('dotenv').config();
const express = require('express');
const cors = require('cors');
const helmet = require('helmet');
const { rateLimit } = require('express-rate-limit');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const path = require('node:path');
const fs = require('node:fs');
const { openDb, DEFAULT_CONFIG, now, publicFarm, parseJson, makeId } = require('./db');

const PORT = Number(process.env.PORT || 3000);
const HOST = process.env.HOST || '127.0.0.1';
const JWT_SECRET = process.env.JWT_SECRET || '';
const DB_PATH = process.env.DB_PATH || path.resolve(__dirname, '..', 'data', 'vff-tracker.sqlite');
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || 'https://vibrantfreshfarms-vff.github.io')
  .split(',').map(x => x.trim()).filter(Boolean);
const TOKEN_TTL = process.env.TOKEN_TTL || '12h';

function createApp(options = {}) {
  const db = options.db || openDb(options.dbPath || DB_PATH);
  const superadminColumn = db.prepare('PRAGMA table_info(users)').all().some(c => c.name === 'is_superadmin');
  if (superadminColumn && !db.prepare('SELECT 1 FROM users WHERE is_superadmin=1 LIMIT 1').get()) {
    const firstAdmin = db.prepare("SELECT id FROM users WHERE role='admin' ORDER BY created_at,id LIMIT 1").get();
    if (firstAdmin) db.prepare('UPDATE users SET is_superadmin=1 WHERE id=?').run(firstAdmin.id);
  }
  const secret = options.jwtSecret || JWT_SECRET || 'test-secret-only-do-not-deploy';
  const app = express();
  app.disable('x-powered-by');
  app.set('trust proxy', false); // Tailscale terminates the public TLS hop; do not trust arbitrary proxy headers.
  app.use(helmet({ contentSecurityPolicy: false, crossOriginResourcePolicy: { policy: 'cross-origin' } }));
  app.use(cors({
    origin(origin, done) {
      if (!origin || ALLOWED_ORIGINS.includes(origin) || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin)) return done(null, true);
      return done(new Error('Origin not allowed by API CORS policy'));
    },
    methods: ['GET','POST','PUT','PATCH','DELETE','OPTIONS'],
    allowedHeaders: ['Content-Type','Authorization','X-Farm-Id'],
    maxAge: 600
  }));
  app.use(express.json({ limit: '15mb', strict: true }));
  app.use((req, res, next) => { res.setHeader('Cache-Control', 'no-store'); next(); });

  const loginLimiter = rateLimit({ windowMs: 15 * 60 * 1000, limit: 30, standardHeaders: 'draft-8', legacyHeaders: false,
    message: { detail: 'Too many sign-in attempts. Wait 15 minutes and try again.' } });
  const stmt = {
    farmByCode: db.prepare('SELECT * FROM farms WHERE code = ? COLLATE NOCASE'),
    farmById: db.prepare('SELECT * FROM farms WHERE id = ?'),
    userByName: db.prepare('SELECT * FROM users WHERE username = ? COLLATE NOCASE AND active = 1'),
    userById: db.prepare('SELECT * FROM users WHERE id = ? AND active = 1'),
    userFarms: db.prepare('SELECT f.* FROM farms f JOIN user_farms uf ON uf.farm_id=f.id WHERE uf.user_id=? ORDER BY f.name'),
    allFarms: db.prepare('SELECT * FROM farms ORDER BY name'),
    configByFarm: db.prepare('SELECT data_json FROM farm_config WHERE farm_id=?'),
    records: db.prepare('SELECT item_id,data_json,updated_at,deleted_at FROM records WHERE farm_id=? AND resource=? ORDER BY updated_at,item_id'),
    record: db.prepare('SELECT * FROM records WHERE farm_id=? AND resource=? AND item_id=?'),
    userRows: db.prepare('SELECT * FROM users ORDER BY username')
  };
  const hasAnyUser = () => Boolean(db.prepare('SELECT 1 FROM users LIMIT 1').get());
  const userFarmIds = userId => stmt.userFarms.all(userId).map(f => f.id);
  const userView = user => ({
    username: user.username, name: user.name, role: user.is_superadmin ? 'superadmin' : user.role, is_superadmin: !!user.is_superadmin,
    areas: parseJson(user.areas_json, null), polyhouses: parseJson(user.polyhouses_json, null),
    farm_ids: userFarmIds(user.id)
  });
  function auth(req, res, next) {
    const token = String(req.get('authorization') || '').replace(/^Bearer\s+/i, '');
    if (!token) return res.status(401).json({ detail: 'Sign in required.' });
    try {
      const payload = jwt.verify(token, secret);
      const user = stmt.userById.get(payload.sub);
      if (!user) return res.status(401).json({ detail: 'This account is no longer active. Sign in again.' });
      const wantedFarm = String(req.get('X-Farm-Id') || payload.farmId || '');
      const farms = stmt.userFarms.all(user.id);
      const farm = farms.find(f => f.id === wantedFarm) || null;
      if (!farm) return res.status(403).json({ detail: 'Farm access denied.' });
      req.ctx = { user, isSuperadmin: !!user.is_superadmin, farm, farms, areas: parseJson(user.areas_json, null), polyhouses: parseJson(user.polyhouses_json, null) };
      return next();
    } catch (error) {
      return res.status(401).json({ detail: 'Session expired or invalid. Sign in again.' });
    }
  }
  function admin(req, res, next) {
    if (!['admin','superadmin'].includes(req.ctx.user.role) && !req.ctx.isSuperadmin) return res.status(403).json({ detail: 'Admin access required.' });
    next();
  }
  function areaAccess(area) {
    return (req, res, next) => {
      const { user, areas } = req.ctx;
      if (user.role === 'admin' || user.is_superadmin || areas === null || !Array.isArray(areas) || areas.includes(area) || areas.includes('reports')) return next();
      return res.status(403).json({ detail: `Access to ${area} is not assigned to this account.` });
    };
  }
  function canEdit(req, res, next) {
    if (!['admin','editor','superadmin'].includes(req.ctx.user.role) && !req.ctx.isSuperadmin) return res.status(403).json({ detail: 'This account is read-only.' });
    next();
  }
  function recordVisible(ctx, resource, row) {
    if (ctx.user.role === 'admin' || ctx.isSuperadmin) return true;
    const areas = ctx.areas;
    if (Array.isArray(areas) && !areas.includes(({daily:'ph',packing:'packhouse',dept:'departments',store:'store',agro:'agronomy'})[resource]) && !areas.includes('reports')) return false;
    const poly = row?.polyhouse;
    if (poly && Array.isArray(ctx.polyhouses) && !ctx.polyhouses.includes(String(poly))) return false;
    return true;
  }
  function getRows(farmId, resource, ctx, includeDeleted = false) {
    return stmt.records.all(farmId, resource).flatMap(row => {
      if (row.deleted_at && !includeDeleted) return [];
      const data = parseJson(row.data_json, {});
      if (!recordVisible(ctx, resource, data)) return [];
      return [{ ...data, id: data.id ?? row.item_id, record_updated_at: row.updated_at }];
    });
  }
  function getRoseAttendance(farmId) {
    return stmt.records.all(farmId, 'packing').filter(r => !r.deleted_at).map(r => { const p=parseJson(r.data_json,{}); return { date:p.date, men:Number(p.labour_male||0), women:Number(p.labour_female||0) }; });
  }
  function getDeptRows(ctx) {
    const rows = getRows(ctx.farm.id, 'dept', ctx), config = configForFarm(ctx.farm.id);
    const packingByDate = new Map(stmt.records.all(ctx.farm.id, 'packing').filter(r => !r.deleted_at).map(r => [parseJson(r.data_json, {}).date, parseJson(r.data_json, {})]));
    return rows.map(row => {
      const packing = packingByDate.get(row.date), departments = { ...(row.departments || {}) };
      for (const dep of config.departments || []) {
        if (/^packhouse\s+men$/i.test(dep)) departments[dep] = Number(packing?.labour_male || 0);
        if (/^packhouse\s+(women|female)$/i.test(dep)) departments[dep] = Number(packing?.labour_female || 0);
      }
      return { ...row, departments, rose_packhouse_attendance: { men: Number(packing?.labour_male || 0), women: Number(packing?.labour_female || 0), report_present: !!packing } };
    });
  }

  function completeMatchingAgro(farmId, daily, ctx) {
    const actions = daily?.women_activity || {}, spray = daily?.spray || {};
    const activityNames = Object.keys(actions).filter(name => Number(actions[name]) >= 100).map(name => name.trim().toLowerCase());
    const at = now();
    const rows = stmt.records.all(farmId, 'agro');
    for (const record of rows) {
      if (record.deleted_at) continue;
      const task = parseJson(record.data_json, {});
      if (task.date !== daily.date || String(task.polyhouse || '') !== String(daily.polyhouse || '') || ['Done','Cancelled'].includes(String(task.status || '').trim())) continue;
      const stamp = Date.parse(record.updated_at || '');
      if (Number.isFinite(stamp) && Date.now() - stamp > 24*60*60*1000 && !ctx.isSuperadmin) continue;
      const activityMatch = task.women_activity && activityNames.includes(String(task.women_activity).trim().toLowerCase());
      const targetMatches = !task.pest_target || String(task.pest_target).trim().toLowerCase() === String(spray.pest_name || '').trim().toLowerCase();
      const pesticideMatches = !task.pesticide || String(task.pesticide).trim().toLowerCase() === String(spray.pesticide_used || '').trim().toLowerCase();
      const sprayMatch = Boolean(spray.pesticide_used && (task.pesticide || task.pest_target) && targetMatches && pesticideMatches && Number(spray.dosage_ml || 0) > 0);
      if (!activityMatch && !sprayMatch) continue;
      const updated = { ...task, status: 'Done', completed_at: at, completed_by: ctx.user.username, updated_at: at };
      db.prepare('UPDATE records SET data_json=?,updated_at=? WHERE farm_id=? AND resource=? AND item_id=?').run(JSON.stringify(updated), at, farmId, 'agro', record.item_id);
    }
  }

  function itemKey(resource, item) {
    const value = item && (item.id ?? item.date);
    return value == null || String(value).trim() === '' ? '' : String(value).slice(0, 200);
  }
  function upsertRecord(farmId, resource, item, ctx) {
    if (!item || typeof item !== 'object' || Array.isArray(item)) throw Object.assign(new Error('Each synced item must be an object.'), { status: 400 });
    const key = itemKey(resource, item);
    if (!key) throw Object.assign(new Error('Each item needs a stable id or date.'), { status: 400 });
    const data = { ...item, id: item.id ?? key };
    delete data.record_updated_at;
    const prior = stmt.record.get(farmId, resource, key);
    if (prior) {
      const priorData = parseJson(prior.data_json, {});
      if (ctx && !recordVisible(ctx, resource, priorData)) throw Object.assign(new Error('Access to this record is not assigned to this account.'), { status: 403 });
      const modifiedAt = Date.parse(prior.updated_at || priorData.updated_at || '');
      if (ctx && Number.isFinite(modifiedAt) && Date.now() - modifiedAt > 24*60*60*1000 && !ctx.isSuperadmin) throw Object.assign(new Error('Records older than 24 hours can only be changed by a Superadmin.'), { status: 403 });
    }
    db.prepare(`INSERT INTO records(farm_id,resource,item_id,data_json,updated_at,deleted_at)
      VALUES(?,?,?,?,?,NULL) ON CONFLICT(farm_id,resource,item_id)
      DO UPDATE SET data_json=excluded.data_json, updated_at=excluded.updated_at, deleted_at=NULL`)
      .run(farmId, resource, key, JSON.stringify(data), now());
    return data;
  }
  function storeBalance(farmId, item, unit, excludingId) {
    let sum = 0;
    const rows = stmt.records.all(farmId, 'store');
    for (const row of rows) {
      if (row.deleted_at || row.item_id === excludingId) continue;
      const t = parseJson(row.data_json, {});
      if (String(t.item || '').trim().toLowerCase() === String(item || '').trim().toLowerCase() && String(t.unit || '').trim().toLowerCase() === String(unit || '').trim().toLowerCase()) {
        sum += (t.direction === 'in' ? 1 : -1) * Number(t.quantity || 0);
      }
    }
    return sum;
  }
  function storeUpsert(farmId, item, ctx, newReceiptGroups = new Set()) {
    if (!item || !item.id || !item.item || !item.unit || !Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0 || !['in','out'].includes(item.direction)) {
      throw Object.assign(new Error('Store transaction needs id, item, unit, positive quantity, and direction (in/out).'), { status: 400 });
    }
    if (item.direction === 'in') {
      const bill = String(item.bill_no || '').trim(), group = String(item.receipt_group_id || '').trim();
      if (!bill) throw Object.assign(new Error('Bill number is required for store receipts.'), { status: 400 });
      const priorRow = stmt.record.get(farmId, 'store', String(item.id));
      const priorData = priorRow ? parseJson(priorRow.data_json, {}) : null;
      const groupRows = group ? stmt.records.all(farmId, 'store').filter(row => String(parseJson(row.data_json, {}).receipt_group_id || '') === group) : [];
      if (groupRows.length && !newReceiptGroups.has(group) && (!priorRow || String(priorData.receipt_group_id || '') !== group)) {
        throw Object.assign(new Error('A receipt group cannot be reused to add a new movement.'), { status: 409 });
      }
      const duplicate = stmt.records.all(farmId, 'store').find(row => row.item_id !== String(item.id) && (() => {
        const x = parseJson(row.data_json, {});
        return x.direction === 'in' && String(x.bill_no || '').trim().toLocaleLowerCase() === bill.toLocaleLowerCase() && (!group || String(x.receipt_group_id || '') !== group);
      })());
      if (duplicate) throw Object.assign(new Error('This receipt bill number has already been used in this farm.'), { status: 409 });
    }
    const key = String(item.id);
    const balance = storeBalance(farmId, item.item, item.unit, key);
    const next = balance + (item.direction === 'in' ? 1 : -1) * Number(item.quantity);
    if (next < -1e-8) throw Object.assign(new Error(`Not enough ${item.item} stock. Current balance is ${Math.max(0,balance)} ${item.unit}.`), { status: 409 });
    return upsertRecord(farmId, 'store', item, ctx);
  }
  function configForFarm(farmId) {
    const current = { ...DEFAULT_CONFIG, ...parseJson(stmt.configByFarm.get(farmId)?.data_json, DEFAULT_CONFIG) };
    const catalog = Array.isArray(current.store_catalog) ? current.store_catalog : [];
    let changed = false;
    for (const name of (Array.isArray(current.pesticides) ? current.pesticides : [])) if (!catalog.some(x => String(x.name || '').trim().toLocaleLowerCase() === String(name).trim().toLocaleLowerCase())) { catalog.push({ name: String(name), unit: '' }); changed = true; }
    if (changed || !Array.isArray(current.store_catalog)) {
      current.store_catalog = catalog;
      db.prepare('INSERT INTO farm_config(farm_id,data_json,updated_at) VALUES(?,?,?) ON CONFLICT(farm_id) DO UPDATE SET data_json=excluded.data_json,updated_at=excluded.updated_at').run(farmId, JSON.stringify(current), now());
    }
    return current;
  }
  function listedFarm(ctx) { return publicFarm(ctx.farm); }

  app.get('/healthz', (req, res) => res.json({ ok: true, service: 'vff-tracker-api', time: now() }));
  app.get('/api/setup/status', (req, res) => res.json({ initialized: hasAnyUser(), setup_required: !hasAnyUser() }));
  app.post('/api/setup/initialize', loginLimiter, async (req, res, next) => {
    try {
      if (hasAnyUser()) return res.status(409).json({ detail: 'Initial setup is already complete.' });
      const { admin: a = {}, farm: f = {} } = req.body || {};
      const username = String(a.username || '').trim();
      const password = String(a.password || '');
      const name = String(a.name || username).trim();
      const farmName = String(f.name || '').trim();
      const farmCode = String(f.code || '').trim().toUpperCase();
      if (!/^[A-Za-z0-9_.-]{3,40}$/.test(username)) return res.status(400).json({ detail: 'Admin username must be 3–40 letters, numbers, dots, dashes, or underscores.' });
      if (password.length < 14) return res.status(400).json({ detail: 'Choose an initial admin password with at least 14 characters.' });
      if (password.length > 200) return res.status(400).json({ detail: 'Password is too long.' });
      if (!farmName || !/^[A-Z0-9_-]{2,20}$/.test(farmCode)) return res.status(400).json({ detail: 'Enter a farm name and a 2–20 character farm code (letters, numbers, hyphen, underscore).' });
      const tx = db.transaction(() => {
        if (hasAnyUser()) throw Object.assign(new Error('Initial setup is already complete.'), { status: 409 });
        const farmId = makeId(), userId = makeId(), at = now();
        db.prepare('INSERT INTO farms(id,code,name,accent,location_name,latitude,longitude,created_at) VALUES(?,?,?,?,?,?,?,?)')
          .run(farmId, farmCode, farmName, 'leaf', '', null, null, at);
        db.prepare('INSERT INTO farm_config(farm_id,data_json,updated_at) VALUES(?,?,?)').run(farmId, JSON.stringify(DEFAULT_CONFIG), at);
        const hash = bcrypt.hashSync(password, 12);
        db.prepare('INSERT INTO users(id,username,name,password_hash,role,areas_json,polyhouses_json,active,created_at,is_superadmin) VALUES(?,?,?,?,?,?,?,?,?,1)')
          .run(userId, username, name, hash, 'admin', null, null, 1, at);
        db.prepare('INSERT INTO user_farms(user_id,farm_id) VALUES(?,?)').run(userId, farmId);
        return { farmId, userId };
      });
      tx();
      res.status(201).json({ initialized: true, message: 'Initial admin and farm created. Sign in through the frontend.' });
    } catch (error) { next(error); }
  });

  app.get('/api/public/farms', (req, res) => res.json(stmt.allFarms.all().map(publicFarm)));
  app.post('/api/auth/login', loginLimiter, async (req, res) => {
    const username = String(req.body?.username || '').trim();
    const password = String(req.body?.password || '');
    const code = String(req.body?.farm_code || '').trim();
    const user = stmt.userByName.get(username);
    const farm = stmt.farmByCode.get(code);
    if (!user || !farm || !bcrypt.compareSync(password, user.password_hash)) return res.status(401).json({ detail: 'Farm, username, or password is incorrect.' });
    const farms = stmt.userFarms.all(user.id);
    if (!farms.some(x => x.id === farm.id)) return res.status(403).json({ detail: 'Farm access denied for this account.' });
    const token = jwt.sign({ sub: user.id, farmId: farm.id }, secret, { expiresIn: TOKEN_TTL, issuer: 'vff-tracker-api', audience: 'vff-tracker-frontend' });
    res.json({ token, active_farm_id: farm.id, user: userView(user), farms: farms.map(publicFarm), allowed_areas: parseJson(user.areas_json, null), allowed_polyhouses: parseJson(user.polyhouses_json, null) });
  });

  app.use('/api', auth);

  app.get('/api/snapshot', (req, res) => {
    const { user, farm, farms } = req.ctx;
    const resources = ['daily','packing','dept','store'];
    const out = { role: user.is_superadmin ? 'superadmin' : user.role, allowed_areas: parseJson(user.areas_json, null), allowed_polyhouses: parseJson(user.polyhouses_json, null),
      records: getRows(farm.id,'daily',req.ctx), packing: getRows(farm.id,'packing',req.ctx), dept: getDeptRows(req.ctx), store: getRows(farm.id,'store',req.ctx),
      config: configForFarm(farm.id), farms: farms.map(publicFarm), users: (user.role === 'admin' || user.is_superadmin) ? stmt.userRows.all().map(userView) : [],
      rose_packhouse_attendance: (user.role === 'admin' || user.is_superadmin || !Array.isArray(parseJson(user.areas_json,null)) || parseJson(user.areas_json,[]).includes('departments') || parseJson(user.areas_json,[]).includes('reports')) ? getRoseAttendance(farm.id) : [],
      deleted: resources.flatMap(resource => stmt.records.all(farm.id, resource).filter(r => r.deleted_at && recordVisible(req.ctx,resource,parseJson(r.data_json,{}))).map(r => ({ resource, id: r.item_id }))),
      full: true, server_time: now() };
    res.json(out);
  });

  // Permanently clear operational rows for the currently selected farm only.
  // Accounts, farm membership, farm profile, and configuration are intentionally retained.
  app.delete('/api/admin/farm-data', admin, (req, res) => {
    if (!req.ctx.isSuperadmin) return res.status(403).json({ detail: 'Only a Superadmin may clear operational records.' });
    try {
      const clear = db.transaction(() => {
        const byResource = db.prepare('SELECT resource, COUNT(*) AS count FROM records WHERE farm_id=? GROUP BY resource').all(req.ctx.farm.id);
        const result = db.prepare('DELETE FROM records WHERE farm_id=?').run(req.ctx.farm.id);
        return { deleted: result.changes, by_resource: Object.fromEntries(byResource.map(row => [row.resource, row.count])) };
      });
      res.json({ farm: publicFarm(req.ctx.farm), ...clear() });
    } catch (error) {
      res.status(500).json({ detail: 'Could not clear this farm’s operational data.' });
    }
  });

  app.get('/api/department-attendance/rose-packhouse', areaAccess('departments'), (req,res) => {
    const date=String(req.query.date||'');
    res.json(getRoseAttendance(req.ctx.farm.id).filter(x=>!date||x.date===date));
  });

  const resourceSpecs = [
    { path:'daily-records', key:'daily', area:'ph' },
    { path:'packing-reports', key:'packing', area:'packhouse' },
    { path:'department-attendance', key:'dept', area:'departments' }
  ];
  for (const spec of resourceSpecs) {
    const base = `/api/${spec.path}`;
    app.get(base, areaAccess(spec.area), (req,res) => res.json(spec.key === 'dept' ? getDeptRows(req.ctx) : getRows(req.ctx.farm.id,spec.key,req.ctx)));
    app.post(`${base}/sync`, areaAccess(spec.area), canEdit, (req,res) => {
      const list = Array.isArray(req.body) ? req.body : [];
      if (list.length > 500) return res.status(413).json({ detail: 'Too many records in one sync batch.' });
      try {
        const tx = db.transaction(() => list.map(item => {
          if (!req.ctx.isSuperadmin && req.ctx.user.role !== 'admin' && spec.key === 'daily' && Array.isArray(req.ctx.polyhouses) && (!item.polyhouse || !req.ctx.polyhouses.includes(String(item.polyhouse)))) throw Object.assign(new Error('Polyhouse access denied.'), { status: 403 });
          const saved = upsertRecord(req.ctx.farm.id, spec.key, item, req.ctx);
          if (spec.key === 'daily') completeMatchingAgro(req.ctx.farm.id, saved, req.ctx);
          return saved;
        }));
        res.json({ saved: tx().length, ok: true });
      } catch (error) { res.status(error.status || 400).json({ detail: error.message }); }
    });
    app.delete(`${base}/:id`, areaAccess(spec.area), canEdit, (req,res) => deleteRecord(req,res,spec.key,req.params.id));
  }

  function deleteRecord(req,res,resource,id) {
    const row = stmt.record.get(req.ctx.farm.id, resource, String(id));
    if (!row || row.deleted_at) return res.json({ ok: true, deleted: false });
    const data = parseJson(row.data_json, {});
    if (!recordVisible(req.ctx, resource, data)) return res.status(403).json({ detail: 'Access to this record is not assigned to this account.' });
    const modifiedAt = Date.parse(row.updated_at || data.updated_at || '');
    if (Number.isFinite(modifiedAt) && Date.now() - modifiedAt > 24*60*60*1000 && !req.ctx.isSuperadmin) return res.status(403).json({ detail: 'Records older than 24 hours can only be deleted by a Superadmin.' });
    if (resource === 'store') {
      const balance = storeBalance(req.ctx.farm.id, data.item, data.unit, String(id));
      const after = balance + (data.direction === 'in' ? 0 : Number(data.quantity || 0));
      if (after < -1e-8) return res.status(409).json({ detail: 'This receipt cannot be removed because some of its stock has already been issued.' });
    }
    db.prepare('UPDATE records SET deleted_at=?,updated_at=? WHERE farm_id=? AND resource=? AND item_id=?').run(now(),now(),req.ctx.farm.id,resource,String(id));
    res.json({ ok: true, deleted: true });
  }

  app.get('/api/store-transactions', areaAccess('store'), (req,res) => res.json(getRows(req.ctx.farm.id,'store',req.ctx)));
  app.post('/api/store-transactions/sync', areaAccess('store'), canEdit, (req,res) => {
    const list = Array.isArray(req.body) ? req.body : [];
    if (list.length > 100) return res.status(413).json({ detail: 'Too many stock movements in one sync batch.' });
    try {
      const initialGroups=new Set(stmt.records.all(req.ctx.farm.id,'store').map(r=>String(parseJson(r.data_json,{}).receipt_group_id||'').trim()).filter(Boolean));
      const newGroups=new Set(list.map(x=>String(x?.receipt_group_id||'').trim()).filter(g=>g&&!initialGroups.has(g)));
      const tx = db.transaction(() => list.map(item => storeUpsert(req.ctx.farm.id,item,req.ctx,newGroups)));
      res.json({ saved: tx().length, ok: true });
    } catch (error) { res.status(error.status || 400).json({ detail: error.message }); }
  });
  app.delete('/api/store-transactions/:id', areaAccess('store'), canEdit, (req,res) => deleteRecord(req,res,'store',req.params.id));

  app.get('/api/config', (req,res) => {
    res.json(configForFarm(req.ctx.farm.id));
  });
  app.put('/api/config', admin, (req,res) => {
    if (!req.body || typeof req.body !== 'object' || Array.isArray(req.body)) return res.status(400).json({ detail: 'Config must be a JSON object.' });
    const merged = { ...DEFAULT_CONFIG, ...req.body };
    const storeCatalog = Array.isArray(merged.store_catalog) ? merged.store_catalog : [];
    for (const pesticide of (Array.isArray(merged.pesticides) ? merged.pesticides : [])) if (!storeCatalog.some(x => String(x.name||'').trim().toLowerCase() === String(pesticide).trim().toLowerCase())) storeCatalog.push({ name: String(pesticide).trim(), unit: '' });
    merged.store_catalog = storeCatalog;
    db.prepare(`INSERT INTO farm_config(farm_id,data_json,updated_at) VALUES(?,?,?) ON CONFLICT(farm_id) DO UPDATE SET data_json=excluded.data_json,updated_at=excluded.updated_at`)
      .run(req.ctx.farm.id,JSON.stringify(merged),now());
    res.json(merged);
  });

  app.get('/api/agronomy/not-in-stock', areaAccess('agronomy'), (req,res) => {
    const cfg = configForFarm(req.ctx.farm.id), balances = new Map();
    for (const row of stmt.records.all(req.ctx.farm.id, 'store')) {
      if (row.deleted_at) continue;
      const t = parseJson(row.data_json, {}), key = String(t.item||'').trim().toLowerCase();
      if (!key) continue;
      balances.set(key, (balances.get(key)||0) + (t.direction==='in'?1:-1)*Number(t.quantity||0));
    }
    const items = [...new Map((cfg.pesticides||[]).map(name=>[String(name).trim().toLowerCase(),String(name).trim()])).values()].map(name=>({name,balance:balances.get(name.toLowerCase())||0})).filter(x=>x.balance<=0);
    res.json({ generated_at: now(), farm: req.ctx.farm.name, items });
  });

  app.get('/api/agronomy-instructions', areaAccess('agronomy'), (req,res) => {
    const rows = getRows(req.ctx.farm.id,'agro',req.ctx);
    const { date, from, to } = req.query;
    res.json(rows.filter(x => (!date || x.date === date) && (!from || String(x.date || '') >= String(from)) && (!to || String(x.date || '') <= String(to))));
  });
  app.post('/api/agronomy-instructions', areaAccess('agronomy'), canEdit, (req,res) => {
    const body = req.body || {};
    const polyhouses = Array.isArray(body.polyhouses) ? body.polyhouses : [body.polyhouse].filter(Boolean);
    if (!body.id || !body.date || !polyhouses.length) return res.status(400).json({ detail: 'Agronomy instruction needs a stable id, date, and at least one polyhouse.' });
    if (!req.ctx.isSuperadmin && req.ctx.user.role !== 'admin' && Array.isArray(req.ctx.polyhouses) && polyhouses.some(ph => !req.ctx.polyhouses.includes(String(ph)))) return res.status(403).json({ detail: 'Polyhouse access denied.' });
    const created = [];
    const tx = db.transaction(() => {
      for (const ph of [...new Set(polyhouses.map(String))]) {
        const row = { ...body, id: polyhouses.length === 1 ? String(body.id) : `${body.id}:${ph}`, polyhouse: ph, updated_at: body.updated_at || now() };
        delete row.polyhouses;
        created.push(upsertRecord(req.ctx.farm.id,'agro',row,req.ctx));
      }
    });
    tx();
    res.status(201).json({ created, count: created.length });
  });
  app.put('/api/agronomy-instructions/:id', areaAccess('agronomy'), canEdit, (req,res) => {
    const prior = stmt.record.get(req.ctx.farm.id,'agro',String(req.params.id));
    if (!prior || prior.deleted_at) return res.status(404).json({ detail: 'Agronomy instruction not found.' });
    const old = parseJson(prior.data_json,{});
    if (!req.ctx.isSuperadmin && req.ctx.user.role !== 'admin' && Array.isArray(req.ctx.polyhouses) && !req.ctx.polyhouses.includes(String(old.polyhouse))) return res.status(403).json({ detail: 'Polyhouse access denied.' });
    const saved = upsertRecord(req.ctx.farm.id,'agro',{ ...old, ...req.body, id:String(req.params.id), updated_at:now() },req.ctx);
    res.json(saved);
  });
  app.delete('/api/agronomy-instructions/:id', areaAccess('agronomy'), canEdit, (req,res) => deleteRecord(req,res,'agro',req.params.id));

  app.get('/api/farms', (req,res) => res.json(req.ctx.farms.map(publicFarm)));
  app.post('/api/farms', admin, (req,res) => {
    const { name, code } = req.body || {};
    const n = String(name || '').trim(), c = String(code || '').trim().toUpperCase();
    if (!n || !/^[A-Z0-9_-]{2,20}$/.test(c)) return res.status(400).json({ detail: 'Enter a farm name and a 2–20 character code.' });
    if (stmt.farmByCode.get(c)) return res.status(409).json({ detail: 'Farm code is already in use.' });
    const id = makeId(), at=now();
    try {
      const tx = db.transaction(() => {
        db.prepare('INSERT INTO farms(id,code,name,accent,location_name,latitude,longitude,created_at) VALUES(?,?,?,?,?,?,?,?)').run(id,c,n,req.body.accent||'leaf',String(req.body.location_name||''),req.body.latitude??null,req.body.longitude??null,at);
        db.prepare('INSERT INTO farm_config(farm_id,data_json,updated_at) VALUES(?,?,?)').run(id,JSON.stringify(DEFAULT_CONFIG),at);
        db.prepare('INSERT INTO user_farms(user_id,farm_id) VALUES(?,?)').run(req.ctx.user.id,id);
      }); tx();
      res.status(201).json(publicFarm(stmt.farmById.get(id)));
    } catch (error) { res.status(400).json({ detail: error.message }); }
  });
  app.put('/api/farms/:id', admin, (req,res) => {
    const prior = stmt.farmById.get(String(req.params.id));
    if (!prior) return res.status(404).json({ detail: 'Farm not found.' });
    const body=req.body||{}, name=String(body.name??prior.name).trim(), code=String(body.code??prior.code).trim().toUpperCase();
    if (!name || !/^[A-Z0-9_-]{2,20}$/.test(code)) return res.status(400).json({ detail: 'Enter a farm name and valid farm code.' });
    try {
      db.prepare('UPDATE farms SET name=?,code=?,accent=?,location_name=?,latitude=?,longitude=? WHERE id=?')
        .run(name,code,body.accent??prior.accent,String(body.location_name??prior.location_name??''),body.latitude===undefined?prior.latitude:body.latitude,body.longitude===undefined?prior.longitude:body.longitude,prior.id);
      res.json(publicFarm(stmt.farmById.get(prior.id)));
    } catch (error) { res.status(409).json({ detail: 'That farm code is already in use.' }); }
  });

  app.get('/api/users', admin, (req,res) => res.json(stmt.userRows.all().map(userView)));
  app.post('/api/users', admin, (req,res) => {
    const b=req.body||{}, username=String(b.username||'').trim(), password=String(b.password||''), name=String(b.name||username).trim(), role=String(b.role||'editor');
    if (!/^[A-Za-z0-9_.-]{3,40}$/.test(username)) return res.status(400).json({ detail: 'Username must be 3–40 letters, numbers, dots, dashes, or underscores.' });
    if (password.length < 12 || password.length > 200) return res.status(400).json({ detail: 'Use a password between 12 and 200 characters.' });
    if (!['admin','editor','viewer'].includes(role)) return res.status(400).json({ detail: 'Role must be admin, editor, or viewer.' });
    if (stmt.userByName.get(username)) return res.status(409).json({ detail: 'Username already exists.' });
    const id=makeId(), areas=role==='admin'?null:(Array.isArray(b.areas)?b.areas:[]), polys=role==='admin'?null:(Array.isArray(b.polyhouses)?b.polyhouses:[]);
    try {
      const tx=db.transaction(()=>{
        db.prepare('INSERT INTO users(id,username,name,password_hash,role,areas_json,polyhouses_json,active,created_at) VALUES(?,?,?,?,?,?,?,?,?)').run(id,username,name,bcrypt.hashSync(password,12),role,areas===null?null:JSON.stringify(areas),polys===null?null:JSON.stringify(polys),1,now());
        const chosen=Array.isArray(b.farm_ids)?b.farm_ids:[req.ctx.farm.id];
        for(const farmId of chosen){if(!stmt.farmById.get(String(farmId)))throw new Error('Unknown farm');db.prepare('INSERT INTO user_farms(user_id,farm_id) VALUES(?,?)').run(id,String(farmId));}
      }); tx();
      res.status(201).json(userView(stmt.userById.get(id)));
    } catch (error) { res.status(400).json({ detail: error.message.includes('UNIQUE')?'Username already exists.':error.message }); }
  });
  app.put('/api/users/:username/roles', admin, (req,res) => updateUser(req,res,(u,b) => {
    if (u.is_superadmin) throw Object.assign(new Error('Superadmin role cannot be changed here.'),{status:403});
    const role=String(b.roles||''); if(!['admin','editor','viewer'].includes(role))throw Object.assign(new Error('Role must be admin, editor, or viewer.'),{status:400});
    db.prepare('UPDATE users SET role=?,areas_json=?,polyhouses_json=? WHERE id=?').run(role,role==='admin'?null:(u.areas_json||'[]'),role==='admin'?null:(u.polyhouses_json||'[]'),u.id);
  }));
  app.put('/api/users/:username/areas', admin, (req,res) => updateUser(req,res,(u,b) => {if(u.is_superadmin&&!req.ctx.isSuperadmin)throw Object.assign(new Error('Only a Superadmin may change this account.'),{status:403});return db.prepare('UPDATE users SET areas_json=? WHERE id=?').run(JSON.stringify(Array.isArray(b.areas)?b.areas:[]),u.id);}));
  app.put('/api/users/:username/polyhouses', admin, (req,res) => updateUser(req,res,(u,b) => {if(u.is_superadmin&&!req.ctx.isSuperadmin)throw Object.assign(new Error('Only a Superadmin may change this account.'),{status:403});return db.prepare('UPDATE users SET polyhouses_json=? WHERE id=?').run(JSON.stringify(Array.isArray(b.polyhouses)?b.polyhouses:[]),u.id);}));
  app.put('/api/users/:username/farms', admin, (req,res) => updateUser(req,res,(u,b) => {
    if(u.is_superadmin&&!req.ctx.isSuperadmin)throw Object.assign(new Error('Only a Superadmin may change this account.'),{status:403});
    const ids=Array.isArray(b.farm_ids)?b.farm_ids:[];
    if (!ids.length) throw Object.assign(new Error('Assign this user to at least one farm.'),{status:400});
    const tx=db.transaction(()=>{db.prepare('DELETE FROM user_farms WHERE user_id=?').run(u.id);for(const id of ids){if(!stmt.farmById.get(String(id)))throw new Error('Unknown farm');db.prepare('INSERT INTO user_farms(user_id,farm_id) VALUES(?,?)').run(u.id,String(id));}}); tx();
  }));
  function updateUser(req,res,fn) {
    const u=stmt.userByName.get(String(req.params.username));
    if(!u)return res.status(404).json({detail:'User not found.'});
    try{fn(u,req.body||{});res.json(userView(stmt.userById.get(u.id)));}catch(error){res.status(error.status||400).json({detail:error.message});}
  }
  app.delete('/api/users/:username', admin, (req,res) => {
    const u=stmt.userByName.get(String(req.params.username));
    if(!u)return res.json({ok:true,deleted:false});
    if(u.is_superadmin)return res.status(403).json({detail:'The Superadmin account cannot be deleted.'});
    if(u.id===req.ctx.user.id)return res.status(400).json({detail:'You cannot delete the account currently in use.'});
    db.prepare('DELETE FROM users WHERE id=?').run(u.id);res.json({ok:true,deleted:true});
  });

  // Weather is intentionally optional. No third-party API key is bundled in this public frontend package.
  app.get('/api/weather/locations', areaAccess('reports'), (req,res) => res.status(503).json({ detail: 'Weather location search is not configured. Core farm logging and sync are available.' }));
  app.get('/api/public/weather', (req,res) => res.status(503).json({ detail: 'Weather provider is not configured on this server.' }));

  app.use((req,res) => res.status(404).json({ detail: 'API route not found.' }));
  app.use((error,req,res,next) => {
    if (res.headersSent) return next(error);
    if (error.message === 'Origin not allowed by API CORS policy') return res.status(403).json({ detail: 'Website origin is not allowed by API CORS policy.' });
    if (error.type === 'entity.too.large') return res.status(413).json({ detail: 'Request is too large.' });
    if (error instanceof SyntaxError && 'body' in error) return res.status(400).json({ detail: 'Invalid JSON request.' });
    console.error(`[${new Date().toISOString()}] ${req.method} ${req.path}:`, error.message);
    res.status(error.status || 500).json({ detail: error.status && error.status < 500 ? error.message : 'Server error. Check the local backend log.' });
  });

  app.locals.db = db;
  app.locals.ready = fs.existsSync(DB_PATH) || !options.dbPath;
  return app;
}

if (require.main === module) {
  if (JWT_SECRET.length < 32) {
    console.error('JWT_SECRET must be configured with at least 32 characters in backend/.env. Run the guided Windows installer or use the setup guide.');
    process.exit(1);
  }
  const app = createApp();
  const server = app.listen(PORT, HOST, () => console.log(`VFF Tracker API listening on http://${HOST}:${PORT}`));
  const stop = () => server.close(() => { try { app.locals.db.close(); } finally { process.exit(0); } });
  process.on('SIGINT', stop); process.on('SIGTERM', stop);
}

module.exports = { createApp };
