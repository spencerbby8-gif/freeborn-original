// Ephemeral local/CI clean replay — the Docker-free sibling of clean-replay.mjs.
//
// Replays the reviewed clean-start manifest (supabase/clean-start/manifest.json)
// from an empty local PostgreSQL 17 database, then runs the same post-replay
// catalog/security contract verification plus the RLS & grant assertion suite
// (scripts/db/rls-assert.mjs). No Supabase project, paid plan, or Docker is
// required: scripts/db/supabase-local-shim.sql supplies only the platform
// objects Supabase provides out of the box.
//
// Target: FREEBORN_LOCAL_DB_URL (default local ephemeral database).
// The target database is DROPPED and recreated on every run, and dropped
// again on success unless --keep is passed. Never point this at a shared or
// production database: it refuses URLs that do not look local.

import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import pg from "pg";
import { runRlsAssertions } from "./rls-assert.mjs";

const { Client } = pg;
const root = process.cwd();
const manifest = JSON.parse(readFileSync(join(root, "supabase/clean-start/manifest.json"), "utf8"));
const keep = process.argv.includes("--keep");
const dbName = process.env.FREEBORN_LOCAL_DB_NAME ?? "freeborn_verify";
const targetUrl =
  process.env.FREEBORN_LOCAL_DB_URL ??
  `postgresql://postgres:postgres@127.0.0.1:5432/${dbName}`;
const maintenanceUrl = targetUrl.replace(/\/[^/?]+(\?|$)/, "/postgres$1");

const sha256 = (value) => createHash("sha256").update(value).digest("hex");
const fail = (message) => {
  throw new Error(message);
};

// The ephemeral runner only ever touches loopback/local targets.
{
  const parsed = new URL(targetUrl);
  const host = parsed.hostname;
  const localHosts = new Set(["127.0.0.1", "localhost", "::1"]);
  if (!localHosts.has(host)) fail(`refusing non-local database host: ${host}`);
}

const applied = [];
let target;
try {
  // 1. Recreate the ephemeral database from empty.
  const maintenance = new Client({ connectionString: maintenanceUrl });
  await maintenance.connect();
  await maintenance.query(
    "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()",
    [dbName],
  );
  await maintenance.query(`drop database if exists ${dbName}`);
  await maintenance.query(`create database ${dbName}`);
  await maintenance.end();

  // 2. Shim + baseline grants (identical to clean-replay.mjs baseline).
  target = new Client({ connectionString: targetUrl });
  await target.connect();
  const shim = readFileSync(join(root, "scripts/db/supabase-local-shim.sql"), "utf8");
  await target.query(shim);
  await target.query("grant usage on schema public to anon, authenticated, service_role");
  await target.query(
    "alter default privileges for role postgres in schema public grant all on tables to anon, authenticated, service_role",
  );
  await target.query(
    "alter default privileges for role postgres in schema public grant all on sequences to anon, authenticated, service_role",
  );
  await target.query(
    "alter default privileges for role postgres in schema public grant all on functions to anon, authenticated, service_role",
  );
  await target.query(`create schema if not exists supabase_migrations;
    create table if not exists supabase_migrations.schema_migrations (
      version text primary key, name text, statements text[], rollback text[],
      created_at timestamptz not null default now()
    )`);
  await target.query("truncate table supabase_migrations.schema_migrations");

  // 3. Replay every manifest step with hash verification.
  for (const [index, step] of manifest.steps.entries()) {
    const bytes = readFileSync(join(root, step.path));
    if (sha256(bytes) !== step.sha256) fail(`input hash mismatch: ${step.path}`);
    const sql = bytes.toString("utf8");
    try {
      await target.query(sql);
    } catch (error) {
      fail(`step ${index + 1}/${manifest.steps.length} ${step.name} (${step.path}) failed: ${error.message}`);
    }
    await target.query("insert into supabase_migrations.schema_migrations(version,name) values($1,$2)", [
      step.version,
      step.name,
    ]);
    applied.push(step.version);
    console.log(`applied ${index + 1}/${manifest.steps.length} ${step.name}`);
  }

  // 4. Same post-replay catalog/security contract as clean-replay.mjs.
  const verification = await target.query(`select
    (select count(*)::int from pg_tables where schemaname='public') as tables,
    (select count(*)::int from information_schema.columns col join pg_class t on t.relname=col.table_name join pg_namespace ns on ns.oid=t.relnamespace and ns.nspname=col.table_schema where col.table_schema='public' and t.relkind='r') as columns,
    (select count(*)::int from pg_indexes where schemaname='public') as indexes,
    (select count(*)::int from pg_constraint c join pg_class t on t.oid=c.conrelid join pg_namespace n on n.oid=t.relnamespace where n.nspname='public' and c.contype='c') as checks,
    (select count(*)::int from pg_class c join pg_namespace n on n.oid=c.relnamespace where n.nspname='public' and c.relkind='r' and c.relrowsecurity and c.relforcerowsecurity) as rls_enabled_forced,
    (select count(*)::int from information_schema.table_privileges where table_schema='public' and grantee='anon') as anon_grants,
    (select count(*)::int from supabase_migrations.schema_migrations) as migrations,
    (select count(*)::int from auth.users) as auth_users,
    (select count(*)::int from storage.objects) as storage_objects`);
  const actual = verification.rows[0];
  const expected = {
    tables: manifest.expected.publicTables,
    columns: manifest.expected.publicColumns,
    indexes: manifest.expected.publicIndexes,
    checks: manifest.expected.publicChecks,
    rls_enabled_forced: manifest.expected.publicTables,
    anon_grants: 0,
    migrations: manifest.steps.length,
    auth_users: 0,
    storage_objects: 0,
  };
  for (const [key, value] of Object.entries(expected)) {
    if (actual[key] !== value) fail(`post-replay verification ${key}=${actual[key]}, expected ${value}`);
  }
  console.log(JSON.stringify({ status: "replay-pass", applied: applied.length, catalog: actual }, null, 2));

  // 5. RLS & grant assertions (anon / authenticated / service_role / runtime).
  const rls = await runRlsAssertions(target);
  console.log(JSON.stringify({ status: "rls-pass", assertions: rls.assertions, notes: rls.notes }, null, 2));

  console.log(JSON.stringify({ status: "pass", mode: "local-ephemeral", database: dbName, steps: applied.length }, null, 2));
} catch (error) {
  console.error(
    JSON.stringify(
      { status: "fail", applied: applied.length, error: error instanceof Error ? error.message.slice(0, 500) : "unknown" },
      null,
      2,
    ),
  );
  process.exitCode = 1;
} finally {
  await target?.end().catch(() => undefined);
  if (process.exitCode !== 1 && !keep) {
    const cleanup = new Client({ connectionString: maintenanceUrl });
    try {
      await cleanup.connect();
      await cleanup.query(
        "select pg_terminate_backend(pid) from pg_stat_activity where datname = $1 and pid <> pg_backend_pid()",
        [dbName],
      );
      await cleanup.query(`drop database if exists ${dbName}`);
      await cleanup.end();
      console.log(`dropped ephemeral database ${dbName}`);
    } catch (error) {
      console.error(`cleanup note: ${error.message}`);
    }
  }
}
