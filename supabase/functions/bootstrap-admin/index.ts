import { createClient } from "https://esm.sh/@supabase/supabase-js@2";

const URL = Deno.env.get("SUPABASE_URL")!;
const SERVICE = Deno.env.get("SUPABASE_SERVICE_ROLE_KEY")!;
const EXPECTED = Deno.env.get("VFF_BOOTSTRAP_TOKEN") || "";
const INITIAL_PASSWORD = Deno.env.get("VFF_INITIAL_ADMIN_PASSWORD") || "";
const PBKDF2_ITERATIONS = 310000;
const db = createClient(URL, SERVICE, { auth: { persistSession: false, autoRefreshToken: false } });
const corsHeaders = { "access-control-allow-origin": "https://vibrantfreshfarms-vff.github.io", "access-control-allow-headers": "authorization, apikey, content-type, x-vff-bootstrap-token", "access-control-allow-methods": "POST, OPTIONS", "content-type": "application/json; charset=utf-8", "cache-control": "no-store" };
const reply = (status: number, body: unknown) => new Response(JSON.stringify(body), { status, headers: corsHeaders });
function constantTimeEqual(a: string, b: string) { if (!a || !b || a.length !== b.length) return false; let x = 0; for (let i = 0; i < a.length; i++) x |= a.charCodeAt(i) ^ b.charCodeAt(i); return x === 0; }
function b64url(bytes: Uint8Array) { let binary = ""; for (const byte of bytes) binary += String.fromCharCode(byte); return btoa(binary).replace(/=/g, "").split("+").join("-").split("/").join("_"); }
function randomValue() { return b64url(crypto.getRandomValues(new Uint8Array(32))); }
async function hashPassword(password: string, salt: string) {
  const key = await crypto.subtle.importKey("raw", new TextEncoder().encode(password), "PBKDF2", false, ["deriveBits"]);
  const bits = await crypto.subtle.deriveBits({ name: "PBKDF2", hash: "SHA-256", salt: new TextEncoder().encode(salt), iterations: PBKDF2_ITERATIONS }, key, 256);
  return b64url(new Uint8Array(bits));
}

Deno.serve(async (req) => {
  if (req.method === "OPTIONS") return new Response(null, { status: 204, headers: corsHeaders });
  if (req.method !== "POST") return reply(405, { detail: "POST required." });
  if (!EXPECTED || !constantTimeEqual(req.headers.get("x-vff-bootstrap-token") || "", EXPECTED)) return reply(404, { detail: "Not found." });
  if (!INITIAL_PASSWORD) return reply(503, { detail: "Set VFF_INITIAL_ADMIN_PASSWORD as a private Supabase Edge Function secret before bootstrapping." });
  if (!req.headers.get("apikey")) return reply(401, { detail: "Supabase public project key required." });

  const { count, error: countError } = await db.from("vff_profiles").select("id", { count: "exact", head: true });
  if (countError) return reply(500, { detail: countError.message });
  if ((count || 0) > 0) return reply(409, { detail: "Bootstrap is disabled because an account already exists." });

  let input: Record<string, unknown> = {};
  try { input = await req.json(); } catch { return reply(400, { detail: "Invalid JSON." }); }
  const farmName = String(input.farm_name || "Vibrant Fresh Farms LLP").trim();
  const farmCode = String(input.farm_code || "VFF").trim().toUpperCase();
  if (!farmName || !/^[A-Z0-9_-]{2,20}$/.test(farmCode)) return reply(400, { detail: "Use a farm name and a 2–20 character farm code." });
  if (INITIAL_PASSWORD.length < 6 || INITIAL_PASSWORD.length > 200) return reply(400, { detail: "The private initial password must be between 6 and 200 characters." });

  let farmId: string | null = null, userId: string | null = null;
  try {
    const farm = await db.from("vff_farms").insert({ code: farmCode, name: farmName, accent: "leaf", location_name: "" }).select("id,code,name,accent,location_name,latitude,longitude").single();
    if (farm.error || !farm.data) throw new Error(farm.error?.message || "Could not create the farm.");
    farmId = farm.data.id;
    const config = await db.from("vff_farm_config").insert({ farm_id: farmId, data_json: {} });
    if (config.error) throw new Error(config.error.message);
    const profile = await db.from("vff_profiles").insert({ username: "admin", display_name: "Farm Superadmin", role: "admin", is_superadmin: true, allowed_areas: null, allowed_polyhouses: null, active: true, force_password_change: true }).select("id").single();
    if (profile.error || !profile.data) throw new Error(profile.error?.message || "Could not create the Superadmin profile.");
    userId = profile.data.id;
    const salt = randomValue(), passwordHash = await hashPassword(INITIAL_PASSWORD, salt);
    const credential = await db.from("vff_auth_credentials").insert({ user_id: userId, password_salt: salt, password_hash: passwordHash, iterations: PBKDF2_ITERATIONS });
    if (credential.error) throw new Error(credential.error.message);
    const link = await db.from("vff_user_farms").insert({ user_id: userId, farm_id: farmId });
    if (link.error) throw new Error(link.error.message);
    return reply(201, { initialized: true, username: "admin", farm: farm.data, message: "Initial Superadmin created. The private password is not returned. Sign in and change it in Accounts after setup." });
  } catch (error) {
    if (userId) await db.from("vff_profiles").delete().eq("id", userId);
    if (farmId) await db.from("vff_farms").delete().eq("id", farmId);
    return reply(500, { detail: error instanceof Error ? error.message : "Bootstrap failed and was rolled back." });
  }
});
