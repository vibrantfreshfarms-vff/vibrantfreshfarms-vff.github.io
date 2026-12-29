-- VFF Tracker Supabase schema. Run once in Supabase SQL Editor.
-- App credentials are stored only as salted PBKDF2 hashes. The browser calls
-- Edge Functions; never put service-role or bootstrap secrets in public files.

create extension if not exists pgcrypto;

create table if not exists public.vff_farms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  name text not null,
  accent text not null default 'leaf',
  location_name text not null default '',
  latitude double precision,
  longitude double precision,
  created_at timestamptz not null default now(),
  constraint vff_farms_code_format check (code = upper(code) and code ~ '^[A-Z0-9_-]{2,20}$')
);

create table if not exists public.vff_profiles (
  id uuid primary key default gen_random_uuid(),
  username text not null unique,
  display_name text not null default '',
  role text not null default 'viewer' check (role in ('admin','editor','viewer')),
  is_superadmin boolean not null default false,
  allowed_areas jsonb,
  allowed_polyhouses jsonb,
  active boolean not null default true,
  force_password_change boolean not null default false,
  created_at timestamptz not null default now(),
  constraint vff_profiles_username_format check (username ~ '^[A-Za-z0-9_.-]{3,40}$')
);
create unique index if not exists vff_profiles_username_ci_uq on public.vff_profiles (lower(username));

-- These are app-local credentials, not Supabase Auth identities. Plaintext is
-- never stored. The Edge Function performs PBKDF2 verification and session minting.
create table if not exists public.vff_auth_credentials (
  user_id uuid primary key references public.vff_profiles(id) on delete cascade,
  password_salt text not null,
  password_hash text not null,
  iterations integer not null check (iterations >= 310000),
  password_changed_at timestamptz not null default now()
);

-- Opaque random session tokens are stored by SHA-256 digest only.
create table if not exists public.vff_sessions (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.vff_profiles(id) on delete cascade,
  access_token_hash text not null unique,
  refresh_token_hash text not null unique,
  expires_at timestamptz not null,
  refresh_expires_at timestamptz not null,
  created_at timestamptz not null default now()
);
create index if not exists vff_sessions_user_idx on public.vff_sessions (user_id);
create index if not exists vff_sessions_expiry_idx on public.vff_sessions (refresh_expires_at);

-- Rate-limit keys are HMACs generated inside the Edge Function; no raw IP or
-- username is stored in this table. Five failures in a 15-minute window lock
-- that key for 15 minutes. Both username and source-address buckets are checked.
create table if not exists public.vff_login_throttles (
  bucket_hash text primary key,
  window_started_at timestamptz not null,
  failure_count integer not null default 0,
  blocked_until timestamptz
);

create or replace function public.vff_auth_login_allowed(p_bucket_hash text)
returns boolean
language sql
security definer
set search_path = ''
as $$
  select not exists (
    select 1 from public.vff_login_throttles
    where bucket_hash = p_bucket_hash and blocked_until > now()
  );
$$;

create or replace function public.vff_auth_login_fail(p_bucket_hash text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  v_now timestamptz := now();
begin
  delete from public.vff_login_throttles where window_started_at < v_now - interval '1 day';
  insert into public.vff_login_throttles as existing (bucket_hash, window_started_at, failure_count, blocked_until)
  values (p_bucket_hash, v_now, 1, null)
  on conflict (bucket_hash) do update set
    window_started_at = case when existing.window_started_at < v_now - interval '15 minutes' then v_now else existing.window_started_at end,
    failure_count = case when existing.window_started_at < v_now - interval '15 minutes' then 1 else existing.failure_count + 1 end,
    blocked_until = case
      when (case when existing.window_started_at < v_now - interval '15 minutes' then 1 else existing.failure_count + 1 end) >= 5 then v_now + interval '15 minutes'
      else null
    end;
end;
$$;

create or replace function public.vff_auth_login_success(p_bucket_hash text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  delete from public.vff_login_throttles where bucket_hash = p_bucket_hash;
end;
$$;

create table if not exists public.vff_user_farms (
  user_id uuid not null references public.vff_profiles(id) on delete cascade,
  farm_id uuid not null references public.vff_farms(id) on delete cascade,
  created_at timestamptz not null default now(),
  primary key (user_id, farm_id)
);

create table if not exists public.vff_farm_config (
  farm_id uuid primary key references public.vff_farms(id) on delete cascade,
  data_json jsonb not null default '{}'::jsonb,
  updated_at timestamptz not null default now()
);

create table if not exists public.vff_records (
  farm_id uuid not null references public.vff_farms(id) on delete cascade,
  resource text not null check (resource in ('daily','packing','dept','store','agro')),
  item_id text not null check (length(item_id) between 1 and 200),
  data_json jsonb not null check (jsonb_typeof(data_json) = 'object'),
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now(),
  deleted_at timestamptz,
  primary key (farm_id, resource, item_id)
);

create index if not exists vff_records_farm_resource_updated_idx
  on public.vff_records (farm_id, resource, updated_at desc);
create index if not exists vff_records_data_date_idx
  on public.vff_records (farm_id, resource, (data_json->>'date'));
create index if not exists vff_user_farms_farm_idx
  on public.vff_user_farms (farm_id, user_id);

-- All tables are service-role-only. The Edge Functions validate app sessions
-- and enforce role/farm/area/polyhouse permissions for every protected route.
alter table public.vff_farms enable row level security;
alter table public.vff_profiles enable row level security;
alter table public.vff_auth_credentials enable row level security;
alter table public.vff_sessions enable row level security;
alter table public.vff_login_throttles enable row level security;
alter table public.vff_user_farms enable row level security;
alter table public.vff_farm_config enable row level security;
alter table public.vff_records enable row level security;

revoke all on public.vff_farms, public.vff_profiles, public.vff_auth_credentials,
  public.vff_sessions, public.vff_login_throttles, public.vff_user_farms,
  public.vff_farm_config, public.vff_records from public, anon, authenticated;
grant all on public.vff_farms, public.vff_profiles, public.vff_auth_credentials,
  public.vff_sessions, public.vff_login_throttles, public.vff_user_farms,
  public.vff_farm_config, public.vff_records to service_role;

revoke all on function public.vff_auth_login_allowed(text) from public, anon, authenticated;
revoke all on function public.vff_auth_login_fail(text) from public, anon, authenticated;
revoke all on function public.vff_auth_login_success(text) from public, anon, authenticated;
grant execute on function public.vff_auth_login_allowed(text) to service_role;
grant execute on function public.vff_auth_login_fail(text) to service_role;
grant execute on function public.vff_auth_login_success(text) to service_role;
