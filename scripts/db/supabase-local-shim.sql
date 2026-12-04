-- Supabase-compatible bootstrap for an EMPTY local/CI PostgreSQL 17 cluster.
--
-- Purpose: let the reviewed clean-start manifest (supabase/clean-start/
-- manifest.json) replay from scratch on ephemeral Postgres without Docker,
-- Supabase CLI, or a paid plan, while still exercising the real migrations.
--
-- This file only creates the platform objects Supabase provides out of the
-- box (roles, auth schema, storage schema, realtime schema). It contains no
-- application schema. Application tables come exclusively from the manifest
-- steps, exactly as on a disposable Supabase test project.
--
-- Deliberately NOT provided here: pg_cron, pg_net, vault (the manifest
-- excludes the two scheduling migrations that need them).

-- ---------------------------------------------------------------------------
-- Roles (Supabase standard names/attributes)
-- ---------------------------------------------------------------------------
do $$
begin
  if not exists (select 1 from pg_roles where rolname = 'anon') then
    create role anon nologin nosuperuser nocreatedb nocreaterole noreplication;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticated') then
    create role authenticated nologin nosuperuser nocreatedb nocreaterole noreplication;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'service_role') then
    -- Supabase service_role bypasses RLS (documented behaviour of the
    -- service-role key); browser JWT roles never receive this attribute.
    create role service_role nologin nosuperuser nocreatedb nocreaterole noreplication bypassrls;
  end if;
  if not exists (select 1 from pg_roles where rolname = 'authenticator') then
    create role authenticator login nosuperuser nocreatedb nocreaterole noreplication;
  end if;
end
$$;

-- ---------------------------------------------------------------------------
-- auth schema (GoTrue's tables that migrations reference)
-- ---------------------------------------------------------------------------
create schema if not exists auth;

create extension if not exists citext;

create table if not exists auth.users (
  id uuid primary key,
  instance_id uuid,
  aud text,
  role text,
  email citext,
  encrypted_password text,
  email_confirmed_at timestamptz,
  invited_at timestamptz,
  confirmation_token text,
  confirmation_sent_at timestamptz,
  recovery_token text,
  recovery_sent_at timestamptz,
  email_change_token_new text,
  email_change text,
  email_change_sent_at timestamptz,
  last_sign_in_at timestamptz,
  raw_app_meta_data jsonb,
  raw_user_meta_data jsonb,
  is_super_admin boolean,
  created_at timestamptz,
  updated_at timestamptz,
  phone text,
  phone_confirmed_at timestamptz,
  phone_change text default '',
  phone_change_token text default '',
  phone_change_sent_at timestamptz,
  email_change_token_current text default '',
  email_change_confirm_status smallint default 0,
  banned_until timestamptz,
  reauthentication_token text default '',
  reauthentication_sent_at timestamptz,
  is_sso_user boolean not null default false,
  deleted_at timestamptz,
  is_anonymous boolean not null default false
);

create table if not exists auth.identities (
  provider_id text not null,
  user_id uuid not null references auth.users (id) on delete cascade,
  identity_data jsonb not null,
  provider text not null,
  last_sign_in_at timestamptz,
  created_at timestamptz,
  updated_at timestamptz,
  email text,
  id uuid primary key default gen_random_uuid()
);

create table if not exists auth.refresh_tokens (
  id uuid primary key default gen_random_uuid(),
  session_id uuid,
  user_id text,
  token text,
  provider text,
  revoked boolean,
  created_at timestamptz,
  updated_at timestamptz,
  billing_id text
);

-- Supabase auth.uid(): subject claim of the request JWT, if any.
create or replace function auth.uid()
returns uuid
language sql
stable
as $$
  select (nullif(coalesce(current_setting('request.jwt.claims', true), ''), '')::jsonb ->> 'sub')::uuid
$$;

create or replace function auth.role()
returns text
language sql
stable
as $$
  select nullif(coalesce(current_setting('request.jwt.claims', true), ''), '')::jsonb ->> 'role'
$$;

create or replace function auth.jwt()
returns jsonb
language sql
stable
as $$
  select nullif(coalesce(current_setting('request.jwt.claims', true), ''), '')::jsonb
$$;

grant usage on schema auth to anon, authenticated, service_role;
grant execute on function auth.uid() to public;
grant execute on function auth.role() to public;
grant execute on function auth.jwt() to public;

-- ---------------------------------------------------------------------------
-- storage schema (buckets + objects used by migrations and policies)
-- ---------------------------------------------------------------------------
create schema if not exists storage;

create table if not exists storage.buckets (
  id text primary key,
  name text not null,
  owner uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  public boolean default false,
  avif_autodetect boolean default false,
  file_size_limit bigint,
  allowed_mime_types text[],
  download_token_expiration interval default interval '1 hour'
);

create table if not exists storage.objects (
  id uuid primary key default gen_random_uuid(),
  bucket_id text references storage.buckets (id),
  name text,
  owner uuid,
  created_at timestamptz default now(),
  updated_at timestamptz default now(),
  last_accessed_at timestamptz,
  path_tokens text[] generated always as (string_to_array(name, '/', '')) stored,
  version text,
  etag text,
  mime_type text,
  metadata jsonb,
  user_metadata jsonb,
  unique (bucket_id, name)
);

-- Supabase storage.foldername(): leading path segments of an object key.
create or replace function storage.foldername(name text)
returns text[]
language sql
immutable
as $$
  select (string_to_array(name, '/'))[1 : array_length(string_to_array(name, '/'), 1) - 1]
$$;

alter table storage.objects enable row level security;
alter table storage.buckets enable row level security;

grant usage on schema storage to anon, authenticated, service_role;
grant select on storage.buckets to anon, authenticated, service_role;
grant all on storage.objects to postgres;

-- ---------------------------------------------------------------------------
-- extensions schema (audit migration relocates pg_stat_statements here)
-- ---------------------------------------------------------------------------
create schema if not exists extensions;
create extension if not exists pg_stat_statements with schema extensions;

-- Supabase's platform publication for Realtime change capture.
-- (CREATE PUBLICATION has no IF NOT EXISTS; the shim runs on an empty database.)
create publication supabase_realtime;

-- ---------------------------------------------------------------------------
-- realtime schema (Realtime broadcast topic policies live here)
-- ---------------------------------------------------------------------------
create schema if not exists realtime;

create table if not exists realtime.messages (
  topic text not null,
  extension text not null,
  payload jsonb,
  event text,
  private boolean default false,
  inserted_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);

alter table realtime.messages enable row level security;

-- Supabase Realtime exposes the current broadcast topic as a GUC set by the
-- realtime service before evaluating policies.
create or replace function realtime.topic()
returns text
language sql
stable
as $$
  select nullif(current_setting('realtime.topic', true), '')
$$;

grant usage on schema realtime to anon, authenticated, service_role;
grant execute on function realtime.topic() to public;
