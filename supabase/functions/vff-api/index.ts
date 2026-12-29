import { createClient } from "npm:@supabase/supabase-js@2";

const SUPABASE_URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const db = createClient(SUPABASE_URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
const FRONTEND_ORIGIN = Deno.env.get("VFF_FRONTEND_ORIGIN") || "https://vibrantfreshfarms-vff.github.io";
const MAX_BODY = 15 * 1024 * 1024;
const DAY_MS = 24 * 60 * 60 * 1000;

type Obj = Record<string, any>;
type Ctx = { authId: string; profile: Obj; farms: Obj[]; farm: Obj; accessHash: string };
class HttpError extends Error { status: number; constructor(status: number, message: string) { super(message); this.status = status; } }

const DEFAULT_CONFIG: Obj = {
  polyhouses: Array.from({ length: 20 }, (_, i) => `PH${i + 1}`),
  departments: ["Packhouse Men", "Packhouse Female", "Maintenance", "Irrigation", "Electrician", "Canteen", "Security Day", "Supervisor", "Store", "MP Men", "MP Women"],
  varieties: ["Red", "Avalanche", "Revival", "Jumeliya", "Gold Strike", "Blonde Beauty", "Rockstar", "Peach Avalanche", "Hot Shot", "Sweet Avalanche", "Karanja", "Purple"],
  pests: ["Thrips", "Mites", "Aphids", "Caterpillar", "Powdery Mildew", "Botrytis"],
  pesticides: ["Abamectin", "Spinosad", "Imidacloprid", "Sulphur", "Mancozeb"], active_crop: "Roses", blueberry_varieties: [],
  store_parties: [], store_catalog: [], store_issue_destinations: ["Packhouse", "Maintenance"], targets: Object.fromEntries(Array.from({ length: 20 }, (_, i) => [`PH${i + 1}`, 900 + ((i * 137) % 700)])),
};
const nowIso = () => new Date().toISOString();
const s = (v: unknown) => String(v ?? "").trim();
const isObj = (v: unknown): v is Obj => !!v && typeof v === "object" && !Array.isArray(v);
const publicFarm = (f: Obj) => ({ id: f.id, code: f.code, name: f.name, accent: f.accent || "leaf", location_name: f.location_name || "", latitude: f.latitude ?? null, longitude: f.longitude ?? null });
const isSuper = (c: Ctx) => Boolean(c.profile.is_superadmin);
const isAdmin = (c: Ctx) => isSuper(c) || c.profile.role === "admin";
const isEditor = (c: Ctx) => isAdmin(c) || c.profile.role === "editor";
const userView = (p: Obj, farmIds: string[]) => ({ username: p.username, name: p.display_name || p.username, role: p.is_superadmin ? "superadmin" : p.role, is_superadmin: !!p.is_superadmin, areas: p.allowed_areas ?? null, polyhouses: p.allowed_polyhouses ?? null, farm_ids: farmIds, force_password_change: !!p.force_password_change });
const areaFor = (r: string) => ({ daily: "ph", packing: "packhouse", dept: "departments", store: "store", agro: "agronomy" } as Record<string, string>)[r] || "";
const PBKDF2_ITERATIONS = 310000, ACCESS_TTL_MS = 15 * 60 * 1000, REFRESH_TTL_MS = 30 * 24 * 60 * 60 * 1000;
const b64url = (bytes: Uint8Array) => { let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary).replace(/=/g, "").split("+").join("-").split("/").join("_"); };
const randomToken = () => { const bytes = crypto.getRandomValues(new Uint8Array(32)); return b64url(bytes); };
async function sha256(value: string) { return b64url(new Uint8Array(await crypto.subtle.digest("SHA-256", new TextEncoder().encode(value)))); }
async function keyedHash(value: string) { const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(SERVICE), { name: "HMAC", hash: "SHA-256" }, false, ["sign"]); return b64url(new Uint8Array(await crypto.subtle.sign("HMAC", key, new TextEncoder().encode(value)))); }
async function passwordHash(password: string, salt: string, iterations = PBKDF2_ITERATIONS) { const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]); const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations }, key, 256); return b64url(new Uint8Array(bits)); }
function constantTimeEqual(a: string, b: string) { if (a.length !== b.length) return false; let diff = 0; for (let i = 0; i < a.length; i++) diff |= a.charCodeAt(i) ^ b.charCodeAt(i); return diff === 0; }
async function savePassword(userId: string, password: string, forceChange = false) { const salt = randomToken(), hash = await passwordHash(password, salt); await checked(db.from("vff_auth_credentials").upsert({ user_id: userId, password_salt: salt, password_hash: hash, iterations: PBKDF2_ITERATIONS, password_changed_at: nowIso() }, { onConflict: "user_id" })); await checked(db.from("vff_profiles").update({ force_password_change: forceChange }).eq("id", userId)); }
async function issueSession(userId: string) { const access = randomToken(), refresh = randomToken(), now = Date.now(), accessExpires = new Date(now + ACCESS_TTL_MS), refreshExpires = new Date(now + REFRESH_TTL_MS); await checked(db.from("vff_sessions").insert({ user_id: userId, access_token_hash: await sha256(access), refresh_token_hash: await sha256(refresh), expires_at: accessExpires.toISOString(), refresh_expires_at: refreshExpires.toISOString() })); return { token: access, refresh_token: refresh, expires_at: Math.floor(accessExpires.getTime() / 1000) }; }

function response(data: unknown, status = 200, req?: Request) {
  const origin = req?.headers.get("origin") || "";
  const allowOrigin = origin === FRONTEND_ORIGIN || /^https?:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/.test(origin) ? origin : FRONTEND_ORIGIN;
  return new Response(JSON.stringify(data), { status, headers: { "content-type": "application/json; charset=utf-8", "cache-control": "no-store", "access-control-allow-origin": allowOrigin, "access-control-allow-headers": "authorization, apikey, content-type, x-farm-id", "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS", "vary": "origin" } });
}
function fail(req: Request, status: number, detail: string) { return response({ detail }, status, req); }
async function bodyOf(req: Request): Promise<any> {
  const raw = await req.text();
  if (raw.length > MAX_BODY) throw new HttpError(413, "Request is too large.");
  if (!raw) return {};
  try { return JSON.parse(raw); } catch { throw new HttpError(400, "Invalid JSON request."); }
}
async function checked<T>(query: PromiseLike<{ data: T | null; error: any }>): Promise<T> {
  const { data, error } = await query;
  if (error) throw new HttpError(500, error.message || "Supabase database request failed.");
  return data as T;
}
async function allRecords(farmId: string, resource?: string, includeDeleted = false): Promise<Obj[]> {
  const out: Obj[] = [];
  for (let start = 0; ; start += 1000) {
    let q = db.from("vff_records").select("*").eq("farm_id", farmId).order("updated_at", { ascending: true }).order("item_id", { ascending: true }).range(start, start + 999);
    if (resource) q = q.eq("resource", resource);
    if (!includeDeleted) q = q.is("deleted_at", null);
    const page = await checked<Obj[]>(q);
    out.push(...page);
    if (page.length < 1000) break;
  }
  return out;
}
async function farmsForUser(userId: string): Promise<Obj[]> {
  const memberships = await checked<Obj[]>(db.from("vff_user_farms").select("farm_id").eq("user_id", userId));
  if (!memberships.length) return [];
  return await checked<Obj[]>(db.from("vff_farms").select("*").in("id", memberships.map(x => x.farm_id)).order("name"));
}
async function context(req: Request): Promise<Ctx> {
  const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
  if (!token) throw new HttpError(401, "Sign in required.");
  const accessHash = await sha256(token);
  const session = await checked<Obj>(db.from("vff_sessions").select("user_id,expires_at").eq("access_token_hash", accessHash).gt("expires_at", nowIso()).maybeSingle());
  if (!session) throw new HttpError(401, "Session expired or invalid. Sign in again.");
  const profile = await checked<Obj>(db.from("vff_profiles").select("*").eq("id", session.user_id).maybeSingle());
  if (!profile || !profile.active) throw new HttpError(401, "This account is inactive. Contact a Superadmin.");
  const farms = await farmsForUser(session.user_id);
  const wanted = req.headers.get("x-farm-id") || "";
  const farm = farms.find(x => x.id === wanted) || (farms.length === 1 ? farms[0] : null);
  if (!farm) throw new HttpError(403, "Farm access denied. Select a farm assigned to this account.");
  return { authId: session.user_id, profile, farms, farm, accessHash };
}
function requireAdmin(c: Ctx) { if (!isAdmin(c)) throw new HttpError(403, "Admin access required."); }
function requireSuper(c: Ctx) { if (!isSuper(c)) throw new HttpError(403, "Only a Superadmin may perform this action."); }
function requireEditor(c: Ctx) { if (!isEditor(c)) throw new HttpError(403, "This account is read-only."); }
function requireArea(c: Ctx, area: string) {
  const areas = c.profile.allowed_areas;
  if (isAdmin(c) || areas == null || !Array.isArray(areas) || areas.includes(area) || areas.includes("reports")) return;
  throw new HttpError(403, `Access to ${area} is not assigned to this account.`);
}
function visible(c: Ctx, resource: string, data: Obj) {
  if (isAdmin(c)) return true;
  const areas = c.profile.allowed_areas;
  if (Array.isArray(areas) && !areas.includes(areaFor(resource)) && !areas.includes("reports")) return false;
  const phs = c.profile.allowed_polyhouses;
  return !data.polyhouse || !Array.isArray(phs) || phs.includes(String(data.polyhouse));
}
async function getRows(c: Ctx, resource: string, includeDeleted = false): Promise<Obj[]> {
  const rows = await allRecords(c.farm.id, resource, includeDeleted);
  return rows.filter(r => visible(c, resource, r.data_json || {})).map(r => ({ ...(r.data_json || {}), id: r.data_json?.id ?? r.item_id, record_updated_at: r.updated_at }));
}
async function getConfig(farmId: string): Promise<Obj> {
  const row = await checked<Obj>(db.from("vff_farm_config").select("data_json").eq("farm_id", farmId).maybeSingle());
  const config = { ...DEFAULT_CONFIG, ...(isObj(row?.data_json) ? row.data_json : {}) };
  const catalog = Array.isArray(config.store_catalog) ? config.store_catalog : [];
  for (const name of (Array.isArray(config.pesticides) ? config.pesticides : [])) if (!catalog.some((x: Obj) => s(x.name).toLowerCase() === s(name).toLowerCase())) catalog.push({ name: s(name), unit: "" });
  config.store_catalog = catalog;
  return config;
}
async function farmUsers(): Promise<Obj[]> {
  const profiles = await checked<Obj[]>(db.from("vff_profiles").select("*").eq("active", true).order("username"));
  const links = await checked<Obj[]>(db.from("vff_user_farms").select("user_id,farm_id"));
  return profiles.map(p => userView(p, links.filter(x => x.user_id === p.id).map(x => x.farm_id)));
}
async function recordRow(farmId: string, resource: string, id: string): Promise<Obj | null> {
  return await checked<Obj>(db.from("vff_records").select("*").eq("farm_id", farmId).eq("resource", resource).eq("item_id", id).maybeSingle());
}
function itemKey(item: Obj) { const x = item.id ?? item.date; return x == null ? "" : String(x).trim().slice(0, 200); }
async function upsertBatch(c: Ctx, resource: string, items: any[]): Promise<Obj[]> {
  if (!Array.isArray(items)) throw new HttpError(400, "Sync body must be an array.");
  const max = resource === "store" ? 100 : 500;
  if (items.length > max) throw new HttpError(413, `Too many ${resource} records in one sync batch.`);
  const ids = items.map(x => isObj(x) ? itemKey(x) : "");
  if (items.some((x, i) => !isObj(x) || !ids[i])) throw new HttpError(400, "Each item must be an object with a stable id or date.");
  const uniqueIds = [...new Set(ids)];
  if (uniqueIds.length !== ids.length) throw new HttpError(400, "A sync batch cannot contain duplicate record IDs.");
  const existing = uniqueIds.length ? await checked<Obj[]>(db.from("vff_records").select("*").eq("farm_id", c.farm.id).eq("resource", resource).in("item_id", uniqueIds)) : [];
  const byId = new Map(existing.map(x => [x.item_id, x]));
  const timestamp = Date.now();
  const rows: Obj[] = [];
  for (const [i, item] of items.entries()) {
    const id = ids[i], previous = byId.get(id), oldData = previous?.data_json || {};
    if (previous && !visible(c, resource, oldData)) throw new HttpError(403, "Access to this record is not assigned to this account.");
    if (previous && timestamp - Date.parse(previous.updated_at || oldData.updated_at || 0) > DAY_MS && !isSuper(c)) throw new HttpError(403, "Records older than 24 hours can only be changed by a Superadmin.");
    if (resource === "daily" && !isAdmin(c) && Array.isArray(c.profile.allowed_polyhouses) && !c.profile.allowed_polyhouses.includes(String(item.polyhouse || ""))) throw new HttpError(403, "Polyhouse access denied.");
    const data = { ...item, id: item.id ?? id };
    delete data.record_updated_at;
    rows.push({ farm_id: c.farm.id, resource, item_id: id, data_json: data, created_at: previous?.created_at || nowIso(), updated_at: nowIso(), deleted_at: null });
  }
  if (resource === "store") await validateStoreBatch(c.farm.id, items, byId);
  if (rows.length) await checked<Obj[]>(db.from("vff_records").upsert(rows, { onConflict: "farm_id,resource,item_id" }).select("item_id"));
  if (resource === "daily") for (const item of rows.map(x => x.data_json)) await completeMatchingAgro(c, item);
  return rows.map(x => x.data_json);
}
async function storeBalance(farmId: string, item: string, unit: string, excluding = "") {
  const rows = await allRecords(farmId, "store");
  return rows.reduce((sum, row) => {
    if (row.item_id === excluding) return sum;
    const d = row.data_json || {};
    if (s(d.item).toLowerCase() !== s(item).toLowerCase() || s(d.unit).toLowerCase() !== s(unit).toLowerCase()) return sum;
    return sum + (d.direction === "in" ? 1 : -1) * Number(d.quantity || 0);
  }, 0);
}
async function validateStoreBatch(farmId: string, items: Obj[], existingById: Map<string, Obj>) {
  const oldRows = await allRecords(farmId, "store");
  const existingGroups = new Set(oldRows.map(r => s(r.data_json?.receipt_group_id)).filter(Boolean));
  const newGroups = new Set(items.map(x => s(x.receipt_group_id)).filter(x => x && !existingGroups.has(x)));
  const staged = new Map(oldRows.map(r => [r.item_id, r.data_json]));
  const balances = new Map<string, number>();
  const keyOf = (item: unknown, unit: unknown) => `${s(item).toLowerCase()}\u0000${s(unit).toLowerCase()}`;
  for (const row of oldRows) { const d=row.data_json||{}, key=keyOf(d.item,d.unit); balances.set(key,(balances.get(key)||0)+(d.direction==="in"?1:-1)*Number(d.quantity||0)); }
  for (const item of items) {
    if (!item.id || !item.item || !item.unit || !Number.isFinite(Number(item.quantity)) || Number(item.quantity) <= 0 || !["in", "out"].includes(item.direction)) throw new HttpError(400, "Store transaction needs id, item, unit, positive quantity, and direction (in/out).");
    const id = String(item.id), prior = existingById.get(id)?.data_json;
    if (prior) { const oldKey=keyOf(prior.item,prior.unit); balances.set(oldKey,(balances.get(oldKey)||0)-(prior.direction==="in"?1:-1)*Number(prior.quantity||0)); }
    staged.delete(id);
    if (item.direction === "in") {
      const bill = s(item.bill_no).toLowerCase(), group = s(item.receipt_group_id);
      if (!bill) throw new HttpError(400, "Bill number is required for store receipts.");
      if (group && existingGroups.has(group) && !newGroups.has(group) && s(prior?.receipt_group_id) !== group) throw new HttpError(409, "A receipt group cannot be reused to add a new movement.");
      if ([...staged.entries()].some(([otherId,d])=>otherId!==id&&d?.direction==="in"&&s(d.bill_no).toLowerCase()===bill&&(!group||s(d.receipt_group_id)!==group))) throw new HttpError(409, "This receipt bill number has already been used in this farm.");
    }
    const key=keyOf(item.item,item.unit),base=balances.get(key)||0,next=base+(item.direction==="in"?1:-1)*Number(item.quantity);
    if(next < -1e-8)throw new HttpError(409,`Not enough ${item.item} stock. Current balance is ${Math.max(0,base)} ${item.unit}.`);
    balances.set(key,next);staged.set(id,item);
  }
}
async function completeMatchingAgro(c: Ctx, daily: Obj) {
  const rows = await allRecords(c.farm.id, "agro");
  const actions = daily.women_activity || {}, activityNames = Object.keys(actions).filter(k => Number(actions[k]) >= 100).map(x => x.trim().toLowerCase()), spray = daily.spray || {};
  for (const row of rows) {
    const task = row.data_json || {};
    if (task.date !== daily.date || String(task.polyhouse || "") !== String(daily.polyhouse || "") || ["Done", "Cancelled"].includes(String(task.status || "").trim())) continue;
    if (Date.now() - Date.parse(row.updated_at || 0) > DAY_MS && !isSuper(c)) continue;
    const activityMatch = task.women_activity && activityNames.includes(String(task.women_activity).trim().toLowerCase());
    const target = !task.pest_target || s(task.pest_target).toLowerCase() === s(spray.pest_name).toLowerCase();
    const product = !task.pesticide || s(task.pesticide).toLowerCase() === s(spray.pesticide_used).toLowerCase();
    const sprayMatch = Boolean(spray.pesticide_used && (task.pesticide || task.pest_target) && target && product && Number(spray.dosage_ml || 0) > 0);
    if (activityMatch || sprayMatch) await checked(db.from("vff_records").update({ data_json: { ...task, status: "Done", completed_at: nowIso(), completed_by: c.profile.username, updated_at: nowIso() }, updated_at: nowIso() }).eq("farm_id", c.farm.id).eq("resource", "agro").eq("item_id", row.item_id));
  }
}
async function deleteRecord(c: Ctx, resource: string, id: string) {
  const row = await recordRow(c.farm.id, resource, id);
  if (!row || row.deleted_at) return { ok: true, deleted: false };
  if (!visible(c, resource, row.data_json || {})) throw new HttpError(403, "Access to this record is not assigned to this account.");
  if (Date.now() - Date.parse(row.updated_at || 0) > DAY_MS && !isSuper(c)) throw new HttpError(403, "Records older than 24 hours can only be deleted by a Superadmin.");
  if (resource === "store") {
    const d = row.data_json || {}, balance = await storeBalance(c.farm.id, d.item, d.unit, id);
    const after = balance + (d.direction === "in" ? 0 : Number(d.quantity || 0));
    if (after < -1e-8) throw new HttpError(409, "This receipt cannot be removed because some of its stock has already been issued.");
  }
  await checked(db.from("vff_records").update({ deleted_at: nowIso(), updated_at: nowIso() }).eq("farm_id", c.farm.id).eq("resource", resource).eq("item_id", id));
  return { ok: true, deleted: true };
}
async function setConfig(farmId: string, config: Obj) {
  if (!isObj(config)) throw new HttpError(400, "Config must be a JSON object.");
  const merged = { ...DEFAULT_CONFIG, ...config };
  const catalog = Array.isArray(merged.store_catalog) ? merged.store_catalog : [];
  for (const name of (Array.isArray(merged.pesticides) ? merged.pesticides : [])) if (!catalog.some((x: Obj) => s(x.name).toLowerCase() === s(name).toLowerCase())) catalog.push({ name: s(name), unit: "" });
  merged.store_catalog = catalog;
  await checked(db.from("vff_farm_config").upsert({ farm_id: farmId, data_json: merged, updated_at: nowIso() }, { onConflict: "farm_id" }));
  return merged;
}
async function deptRows(c: Ctx) {
  const [depts, packings, config] = await Promise.all([getRows(c, "dept"), getRows(c, "packing"), getConfig(c.farm.id)]);
  const byDate = new Map(packings.map(x => [x.date, x]));
  return depts.map(row => {
    const p = byDate.get(row.date), departments = { ...(row.departments || {}) };
    for (const dep of config.departments || []) {
      if (/^packhouse\s+men$/i.test(dep)) departments[dep] = Number(p?.labour_male || 0);
      if (/^packhouse\s+(women|female)$/i.test(dep)) departments[dep] = Number(p?.labour_female || 0);
    }
    return { ...row, departments, rose_packhouse_attendance: { men: Number(p?.labour_male || 0), women: Number(p?.labour_female || 0), report_present: !!p } };
  });
}
async function createUser(c: Ctx, b: Obj) {
  requireAdmin(c);
  const username = s(b.username).toLowerCase(), password = String(b.password || ""), name = s(b.name || username), role = s(b.role || "editor");
  if (!/^[a-zA-Z0-9_.-]{3,40}$/.test(username)) throw new HttpError(400, "Username must be 3–40 letters, numbers, dots, dashes, or underscores.");
  if (password.length < 12 || password.length > 200) throw new HttpError(400, "Use a password between 12 and 200 characters.");
  if (!["admin", "editor", "viewer"].includes(role)) throw new HttpError(400, "Role must be admin, editor, or viewer.");
  const existing = await checked<Obj>(db.from("vff_profiles").select("id").eq("username", username).maybeSingle());
  if (existing) throw new HttpError(409, "Username already exists.");
  const chosen = Array.isArray(b.farm_ids) ? [...new Set(b.farm_ids)] : [c.farm.id];
  if (!chosen.length) throw new HttpError(400, "Assign this user to at least one farm.");
  const known = await checked<Obj[]>(db.from("vff_farms").select("id").in("id", chosen));
  if (known.length !== chosen.length) throw new HttpError(400, "One or more selected farms are invalid.");
  const areas = role === "admin" ? null : (Array.isArray(b.areas) ? b.areas : []), polyhouses = role === "admin" ? null : (Array.isArray(b.polyhouses) ? b.polyhouses : []);
  const inserted = await checked<Obj>(db.from("vff_profiles").insert({ username, display_name: name, role, is_superadmin: false, allowed_areas: areas, allowed_polyhouses: polyhouses }).select("*").single());
  try {
    await savePassword(inserted.id, password);
    await checked(db.from("vff_user_farms").insert(chosen.map(farm_id => ({ user_id: inserted.id, farm_id }))));
  } catch (e) {
    await db.from("vff_profiles").delete().eq("id", inserted.id);
    throw e;
  }
  return userView(inserted, chosen);
}
async function listUsers() { return await farmUsers(); }
async function changeUser(c: Ctx, username: string, action: string, b: Obj) {
  requireAdmin(c);
  const p = await checked<Obj>(db.from("vff_profiles").select("*").eq("username", username.toLowerCase()).maybeSingle());
  if (!p) throw new HttpError(404, "User not found.");
  if (action === "password") {
    requireSuper(c);
    const password = String(b.password || "");
    if (password.length < 12 || password.length > 200) throw new HttpError(400, "Use a password between 12 and 200 characters.");
    await savePassword(p.id, password, false);
    await checked(db.from("vff_sessions").delete().eq("user_id", p.id).neq("access_token_hash", c.accessHash));
    return { ok: true, updated: true };
  }
  if (p.is_superadmin && !isSuper(c)) throw new HttpError(403, "Only a Superadmin may change this account.");
  if (action === "roles") {
    if (p.is_superadmin) throw new HttpError(403, "Superadmin role cannot be changed here.");
    const role = s(b.roles);
    if (!["admin", "editor", "viewer"].includes(role)) throw new HttpError(400, "Role must be admin, editor, or viewer.");
    const patch = role === "admin" ? { role, allowed_areas: null, allowed_polyhouses: null } : { role };
    await checked(db.from("vff_profiles").update(patch).eq("id", p.id));
  } else if (action === "areas") {
    await checked(db.from("vff_profiles").update({ allowed_areas: Array.isArray(b.areas) ? b.areas : [] }).eq("id", p.id));
  } else if (action === "polyhouses") {
    await checked(db.from("vff_profiles").update({ allowed_polyhouses: Array.isArray(b.polyhouses) ? b.polyhouses : [] }).eq("id", p.id));
  } else if (action === "farms") {
    const ids = Array.isArray(b.farm_ids) ? [...new Set(b.farm_ids)] : [];
    if (!ids.length) throw new HttpError(400, "Assign this user to at least one farm.");
    const known = await checked<Obj[]>(db.from("vff_farms").select("id").in("id", ids));
    if (known.length !== ids.length) throw new HttpError(400, "One or more selected farms are invalid.");
    await checked(db.from("vff_user_farms").delete().eq("user_id", p.id));
    await checked(db.from("vff_user_farms").insert(ids.map(farm_id => ({ user_id: p.id, farm_id }))));
  }
  const updated = await checked<Obj>(db.from("vff_profiles").select("*").eq("id", p.id).single());
  const memberships = await checked<Obj[]>(db.from("vff_user_farms").select("farm_id").eq("user_id", p.id));
  return userView(updated, memberships.map(x => x.farm_id));
}
async function createFarm(c: Ctx, b: Obj) {
  requireAdmin(c);
  const name = s(b.name), code = s(b.code).toUpperCase();
  if (!name || !/^[A-Z0-9_-]{2,20}$/.test(code)) throw new HttpError(400, "Enter a farm name and a 2–20 character code.");
  const dup = await checked<Obj>(db.from("vff_farms").select("id").eq("code", code).maybeSingle());
  if (dup) throw new HttpError(409, "Farm code is already in use.");
  const f = await checked<Obj>(db.from("vff_farms").insert({ name, code, accent: b.accent || "leaf", location_name: s(b.location_name), latitude: b.latitude ?? null, longitude: b.longitude ?? null }).select("*").single());
  await checked(db.from("vff_farm_config").insert({ farm_id: f.id, data_json: DEFAULT_CONFIG }));
  await checked(db.from("vff_user_farms").insert({ user_id: c.authId, farm_id: f.id }));
  return publicFarm(f);
}
async function updateFarm(c: Ctx, id: string, b: Obj) {
  requireAdmin(c);
  const old = await checked<Obj>(db.from("vff_farms").select("*").eq("id", id).maybeSingle());
  if (!old) throw new HttpError(404, "Farm not found.");
  const name = s(b.name ?? old.name), code = s(b.code ?? old.code).toUpperCase();
  if (!name || !/^[A-Z0-9_-]{2,20}$/.test(code)) throw new HttpError(400, "Enter a farm name and valid farm code.");
  const upd = await db.from("vff_farms").update({ name, code, accent: b.accent ?? old.accent, location_name: b.location_name ?? old.location_name, latitude: b.latitude === undefined ? old.latitude : b.latitude, longitude: b.longitude === undefined ? old.longitude : b.longitude }).eq("id", id).select("*").single();
  if (upd.error) throw new HttpError(409, "That farm code is already in use.");
  return publicFarm(upd.data);
}

async function handle(req: Request): Promise<Response> {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: { "access-control-allow-origin": req.headers.get("origin") || FRONTEND_ORIGIN, "access-control-allow-headers": "authorization, apikey, content-type, x-farm-id", "access-control-allow-methods": "GET, POST, PUT, PATCH, DELETE, OPTIONS", "vary": "origin" } });
  if (new URL(req.url).pathname.endsWith("/__diag")) {
    const rp = new URL(req.url).pathname;
    const mk = "/functions/v1/vff-api";
    const ix = rp.indexOf(mk);
    return response({ raw_pathname: rp, marker_index: ix, computed_path: ix >= 0 ? (rp.slice(ix + mk.length) || "/") : rp, method: req.method }, 200, req);
  }
  const marker = "/functions/v1/vff-api";
  const pathname = new URL(req.url).pathname;
  const pos = pathname.indexOf(marker);
  const path = pos >= 0 ? (pathname.slice(pos + marker.length) || "/") : pathname;
  const url = new URL(req.url), method = req.method.toUpperCase();
  const body = ["POST", "PUT", "PATCH", "DELETE"].includes(method) ? await bodyOf(req) : {};
  const b = isObj(body) ? body : {};
  if (path === "/healthz" && method === "GET") return response({ ok: true, service: "vff-supabase-edge-api", time: nowIso() }, 200, req);
  if (path === "/api/setup/status" && method === "GET") {
    const { count, error } = await db.from("vff_profiles").select("id", { count: "exact", head: true });
    if (error) throw new HttpError(500, error.message);
    return response({ initialized: (count || 0) > 0, setup_required: (count || 0) === 0 }, 200, req);
  }
  if (path === "/api/setup/initialize" && method === "POST") throw new HttpError(403, "Use the one-time protected bootstrap-admin function for initial setup.");
  if (path === "/api/public/farms" && method === "GET") {
    const farms = await checked<Obj[]>(db.from("vff_farms").select("*").order("name"));
    return response(farms.map(publicFarm), 200, req);
  }
  if (path === "/api/public/weather" && method === "GET") return fail(req, 503, "Weather provider is not configured on this Supabase setup.");
  if (path === "/api/auth/login" && method === "POST") {
    const username = s(b.username).toLowerCase(), password = String(b.password || ""), farmCode = s(b.farm_code).toUpperCase();
    if (!/^[A-Za-z0-9_.-]{3,40}$/.test(username) || !password || password.length > 200) throw new HttpError(400, "Enter a valid username and password.");
    const clientIp = req.headers.get("cf-connecting-ip") || (req.headers.get("x-forwarded-for") || "unknown").split(",")[0].trim();
    const userBucket = await keyedHash(`username:${username}`), ipBucket = await keyedHash(`ip:${clientIp || "unknown"}`), buckets = [userBucket, ipBucket];
    for (const bucket of buckets) {
      const allowed = await checked<boolean>(db.rpc("vff_auth_login_allowed", { p_bucket_hash: bucket }));
      if (!allowed) throw new HttpError(429, "Too many sign-in attempts. Wait 15 minutes and try again.");
    }
    const p = await checked<Obj>(db.from("vff_profiles").select("*").eq("username", username).maybeSingle());
    const credential = p ? await checked<Obj>(db.from("vff_auth_credentials").select("password_salt,password_hash,iterations").eq("user_id", p.id).maybeSingle()) : null;
    const salt = credential?.password_salt || "VFF-invalid-account-salt";
    const iterations = Number(credential?.iterations) >= PBKDF2_ITERATIONS && Number(credential?.iterations) <= 1000000 ? Number(credential?.iterations) : PBKDF2_ITERATIONS;
    const candidate = await passwordHash(password, salt, iterations);
    const valid = !!(p && credential && p.active && constantTimeEqual(candidate, String(credential?.password_hash || "")));
    if (!valid) {
      for (const bucket of buckets) await checked(db.rpc("vff_auth_login_fail", { p_bucket_hash: bucket }));
      throw new HttpError(401, "Farm, username, or password is incorrect.");
    }
    for (const bucket of buckets) await checked(db.rpc("vff_auth_login_success", { p_bucket_hash: bucket }));
    const farms = await farmsForUser(p.id), farm = farms.find(x => x.code.toUpperCase() === farmCode);
    if (!farm) throw new HttpError(403, "Farm access denied for this account.");
    const session = await issueSession(p.id);
    return response({ ...session, active_farm_id: farm.id, user: userView(p, farms.map(x => x.id)), farms: farms.map(publicFarm), allowed_areas: p.allowed_areas ?? null, allowed_polyhouses: p.allowed_polyhouses ?? null }, 200, req);
  }
  if (path === "/api/auth/refresh" && method === "POST") {
    const refresh = String(b.refresh_token || "");
    if (!refresh) throw new HttpError(401, "Session expired. Sign in again.");
    const refreshHash = await sha256(refresh);
    const session = await checked<Obj>(db.from("vff_sessions").select("id,user_id").eq("refresh_token_hash", refreshHash).gt("refresh_expires_at", nowIso()).maybeSingle());
    if (!session) throw new HttpError(401, "Session expired. Sign in again.");
    await checked(db.from("vff_sessions").delete().eq("id", session.id));
    return response(await issueSession(session.user_id), 200, req);
  }
  if (path === "/api/auth/logout" && method === "POST") {
    const token = (req.headers.get("authorization") || "").replace(/^Bearer\s+/i, "").trim();
    if (token) await checked(db.from("vff_sessions").delete().eq("access_token_hash", await sha256(token)));
    return response({ ok: true }, 200, req);
  }

  const c = await context(req);
  if (path === "/api/snapshot" && method === "GET") {
    const [records, packing, dept, store, agro, config, users, allRows] = await Promise.all([
      getRows(c, "daily"), getRows(c, "packing"), deptRows(c), getRows(c, "store"), getRows(c, "agro"), getConfig(c.farm.id), isAdmin(c) ? listUsers() : Promise.resolve([]), allRecords(c.farm.id, undefined, true),
    ]);
    const farms = c.farms.map(publicFarm), rose = packing.map(x => ({ date: x.date, men: Number(x.labour_male || 0), women: Number(x.labour_female || 0) }));
    const deleted = allRows.filter(r => r.deleted_at && visible(c, r.resource, r.data_json || {})).map(r => ({ resource: r.resource, id: r.item_id }));
    return response({ role: c.profile.is_superadmin ? "superadmin" : c.profile.role, allowed_areas: c.profile.allowed_areas ?? null, allowed_polyhouses: c.profile.allowed_polyhouses ?? null, records, packing, dept, store, rose_packhouse_attendance: rose, config, farms, users, agronomy: agro, deleted, full: true, server_time: nowIso() }, 200, req);
  }
  if (path === "/api/admin/farm-data" && method === "DELETE") {
    requireSuper(c);
    const rows = await allRecords(c.farm.id, undefined, true);
    const counts: Obj = {};
    for (const row of rows) counts[row.resource] = (counts[row.resource] || 0) + 1;
    await checked(db.from("vff_records").delete().eq("farm_id", c.farm.id));
    return response({ farm: publicFarm(c.farm), deleted: rows.length, by_resource: counts }, 200, req);
  }
  if (path === "/api/department-attendance/rose-packhouse" && method === "GET") {
    requireArea(c, "departments");
    const packing = await getRows(c, "packing"), date = url.searchParams.get("date") || "";
    return response(packing.filter(x => !date || x.date === date).map(x => ({ date: x.date, men: Number(x.labour_male || 0), women: Number(x.labour_female || 0) })), 200, req);
  }

  const specs: Record<string, { resource: string; area: string }> = {
    "/api/daily-records": { resource: "daily", area: "ph" },
    "/api/packing-reports": { resource: "packing", area: "packhouse" },
    "/api/department-attendance": { resource: "dept", area: "departments" },
    "/api/store-transactions": { resource: "store", area: "store" },
  };
  for (const [base, spec] of Object.entries(specs)) {
    if (path === base && method === "GET") { requireArea(c, spec.area); return response(spec.resource === "dept" ? await deptRows(c) : await getRows(c, spec.resource), 200, req); }
    if (path === `${base}/sync` && method === "POST") { requireArea(c, spec.area); requireEditor(c); const items = Array.isArray(body) ? body : []; const saved = await upsertBatch(c, spec.resource, items); return response({ ok: true, saved: saved.length }, 200, req); }
    const delId = path.startsWith(`${base}/`) ? path.slice(base.length + 1) : "";
    if (delId && !delId.includes("/") && method === "DELETE") { requireArea(c, spec.area); requireEditor(c); return response(await deleteRecord(c, spec.resource, decodeURIComponent(delId)), 200, req); }
  }
  if (path === "/api/config" && method === "GET") return response(await getConfig(c.farm.id), 200, req);
  if (path === "/api/config" && method === "PUT") { requireAdmin(c); return response(await setConfig(c.farm.id, b), 200, req); }
  if (path === "/api/agronomy/not-in-stock" && method === "GET") {
    requireArea(c, "agronomy"); const config = await getConfig(c.farm.id), stock = await allRecords(c.farm.id, "store");
    const balances = new Map<string, number>();
    for (const row of stock) { const d = row.data_json || {}, key = s(d.item).toLowerCase(); if (key) balances.set(key, (balances.get(key) || 0) + (d.direction === "in" ? 1 : -1) * Number(d.quantity || 0)); }
    const pesticideNames = Array.isArray(config.pesticides) ? (config.pesticides as unknown[]).map(s) : [];
    const items = [...new Map(pesticideNames.map(n => [n.toLowerCase(), n])).values()].map(name => ({ name, balance: balances.get(name.toLowerCase()) || 0 })).filter(x => x.balance <= 0);
    return response({ generated_at: nowIso(), farm: c.farm.name, items }, 200, req);
  }
  if (path === "/api/agronomy-instructions" && method === "GET") {
    requireArea(c, "agronomy"); let rows = await getRows(c, "agro");
    const date = url.searchParams.get("date"), from = url.searchParams.get("from"), to = url.searchParams.get("to");
    rows = rows.filter(x => (!date || x.date === date) && (!from || String(x.date || "") >= from) && (!to || String(x.date || "") <= to));
    return response(rows, 200, req);
  }
  if (path === "/api/agronomy-instructions" && method === "POST") {
    requireArea(c, "agronomy"); requireEditor(c);
    const polyhouses = Array.isArray(b.polyhouses) ? b.polyhouses : (b.polyhouse ? [b.polyhouse] : []);
    if (!b.id || !b.date || !polyhouses.length) throw new HttpError(400, "Agronomy instruction needs a stable id, date, and at least one polyhouse.");
    if (!isAdmin(c) && Array.isArray(c.profile.allowed_polyhouses) && polyhouses.some((ph: string) => !c.profile.allowed_polyhouses.includes(String(ph)))) throw new HttpError(403, "Polyhouse access denied.");
    const rows = [...new Set(polyhouses.map(String))].map(ph => { const d: Obj = { ...b, id: polyhouses.length === 1 ? String(b.id) : `${b.id}:${ph}`, polyhouse: ph, updated_at: b.updated_at || nowIso() }; delete d.polyhouses; return { farm_id: c.farm.id, resource: "agro", item_id: d.id, data_json: d, created_at: nowIso(), updated_at: nowIso(), deleted_at: null }; });
    await checked(db.from("vff_records").upsert(rows, { onConflict: "farm_id,resource,item_id" }));
    return response({ created: rows.map(x => x.data_json), count: rows.length }, 201, req);
  }
  const agroMatch = path.match(/^\/api\/agronomy-instructions\/([^/]+)$/);
  if (agroMatch && method === "PUT") {
    requireArea(c, "agronomy"); requireEditor(c);
    const id = decodeURIComponent(agroMatch[1]), prior = await recordRow(c.farm.id, "agro", id);
    if (!prior || prior.deleted_at) throw new HttpError(404, "Agronomy instruction not found.");
    if (!isAdmin(c) && Array.isArray(c.profile.allowed_polyhouses) && !c.profile.allowed_polyhouses.includes(String(prior.data_json?.polyhouse))) throw new HttpError(403, "Polyhouse access denied.");
    const saved = await upsertBatch(c, "agro", [{ ...prior.data_json, ...b, id, updated_at: nowIso() }]);
    return response(saved[0], 200, req);
  }
  if (agroMatch && method === "DELETE") { requireArea(c, "agronomy"); requireEditor(c); return response(await deleteRecord(c, "agro", decodeURIComponent(agroMatch[1])), 200, req); }

  if (path === "/api/farms" && method === "GET") return response(c.farms.map(publicFarm), 200, req);
  if (path === "/api/farms" && method === "POST") return response(await createFarm(c, b), 201, req);
  const farmMatch = path.match(/^\/api\/farms\/([^/]+)$/);
  if (farmMatch && method === "PUT") return response(await updateFarm(c, decodeURIComponent(farmMatch[1]), b), 200, req);

  if (path === "/api/users" && method === "GET") { requireAdmin(c); return response(await listUsers(), 200, req); }
  if (path === "/api/users" && method === "POST") return response(await createUser(c, b), 201, req);
  const userMatch = path.match(/^\/api\/users\/([^/]+)\/(roles|areas|polyhouses|farms|password)$/);
  if (userMatch && method === "PUT") return response(await changeUser(c, decodeURIComponent(userMatch[1]), userMatch[2], b), 200, req);
  const userDelete = path.match(/^\/api\/users\/([^/]+)$/);
  if (userDelete && method === "DELETE") {
    requireAdmin(c); const p = await checked<Obj>(db.from("vff_profiles").select("*").eq("username", decodeURIComponent(userDelete[1]).toLowerCase()).maybeSingle());
    if (!p) return response({ ok: true, deleted: false }, 200, req);
    if (p.is_superadmin) throw new HttpError(403, "The Superadmin account cannot be deleted.");
    if (p.id === c.authId) throw new HttpError(400, "You cannot delete the account currently in use.");
    await checked(db.from("vff_profiles").delete().eq("id", p.id));
    return response({ ok: true, deleted: true }, 200, req);
  }
  if (path === "/api/weather/locations" && method === "GET") return fail(req, 503, "Weather location search is not configured. Farm records and syncing are available.");
  throw new HttpError(404, "API route not found.");
}

Deno.serve(async (req) => {
  try { return await handle(req); }
  catch (e) {
    const error = e instanceof HttpError ? e : new HttpError(500, e instanceof Error ? e.message : "Supabase Edge API error.");
    return fail(req, error.status, error.message);
  }
});
