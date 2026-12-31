// RLS & GRANT assertion suite for the ephemeral local/CI replay.
//
// Runs as four principal contexts against the fully replayed schema:
//   anon, authenticated (JWT simulated via request.jwt.claims), service_role,
//   and freeborn_runtime (the Next.js API's privileged connection).
//
// Focus: the We-Met/date-outcome surface (server-only privacy contract) plus
// the member-visible chat/match read paths, and the standing grant contracts
// (zero anon table grants; authenticated privileges only where a member
// policy exists; server-only tables unreachable from browser roles).
//
// Supabase changed default GRANT/REVOKE behaviour on 2026-10-30; these
// assertions pin the resulting contract so a privileges drift fails loudly.

import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

const NOTES = [];

async function expectError(client, sql, codes, label) {
  // Expected refusals abort the transaction; isolate each probe with a
  // savepoint so later assertions in the same context stay usable.
  await client.query("savepoint probe");
  try {
    await client.query(sql);
  } catch (error) {
    await client.query("rollback to savepoint probe");
    if (codes.includes(error.code)) {
      NOTES.push(`${label}: refused with ${error.code}`);
      return;
    }
    throw new Error(`${label}: expected ${codes.join("|")}, got ${error.code ?? "?"}: ${error.message}`);
  }
  await client.query("rollback to savepoint probe");
  throw new Error(`${label}: expected refusal, but the statement succeeded`);
}

async function expectOk(client, sql, label) {
  try {
    return await client.query(sql);
  } catch (error) {
    throw new Error(`${label}: ${error.code ?? ""} ${error.message}`);
  }
}

// Runs `fn` inside a rolled-back transaction under a role + simulated JWT.
async function asContext(client, { role, sub, topic }, fn) {
  await client.query("begin");
  try {
    if (role) await client.query(`set local role ${role}`);
    if (sub !== undefined) {
      const claims = JSON.stringify({ sub, role: role ?? "authenticated" });
      await client.query("select set_config('request.jwt.claims', $1, true)", [claims]);
    }
    if (topic !== undefined) {
      await client.query("select set_config('realtime.topic', $1, true)", [topic]);
    }
    return await fn();
  } finally {
    await client.query("rollback");
  }
}

export async function runRlsAssertions(client) {
  let assertions = 0;
  const pass = (message) => {
    assertions += 1;
    NOTES.push(`ok: ${message}`);
  };

  // --- Synthetic fixtures (server context; triggers provision mirrors) -----
  const ids = {
    a: "11111111-1111-4111-8111-111111111111",
    b: "22222222-2222-4222-8222-222222222222",
    c: "33333333-3333-4333-8333-333333333333",
    match: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
    userMatch: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
  };
  const low = [ids.a, ids.b, ids.c].sort();
  const [userA, userB, userC] = low;

  await expectOk(
    client,
    `insert into auth.users (id, email, email_confirmed_at, raw_user_meta_data, created_at, updated_at)
     values
       ('${ids.a}', 'wemmet-a@example.test', now(), '{"full_name":"Wemmet A"}', now(), now()),
       ('${ids.b}', 'wemmet-b@example.test', now(), '{"full_name":"Wemmet B"}', now(), now()),
       ('${ids.c}', 'wemmet-c@example.test', now(), '{"full_name":"Wemmet C"}', now(), now())
     on conflict (id) do nothing`,
    "seed auth users",
  );
  pass("seeded three synthetic members (auth.users triggers provisioned mirrors)");

  // Preview-room match (matches/messages) + discovery match (user_matches)
  // + a date outcome already reported by A (server-written).
  await expectOk(
    client,
    `insert into public.matches (id, user_a, user_b, initiated_by, status, created_at)
     values ('${ids.match}', '${userA}', '${userB}', '${userA}', 'active', now())`,
    "seed preview-room match",
  );
  await expectOk(
    client,
    `insert into public.messages (match_id, sender_id, body, created_at)
     values ('${ids.match}', '${userA}', 'synthetic seed message', now())`,
    "seed preview-room message",
  );
  await expectOk(
    client,
    `insert into public.user_matches (id, user_a, user_b, initiated_by, status, created_at)
     values ('${ids.userMatch}', '${userA}', '${userB}', '${userA}', 'active', now())`,
    "seed discovery match",
  );
  await expectOk(
    client,
    `insert into public.match_messages (match_id, sender_id, body, created_at)
     values ('${ids.userMatch}', '${userA}', 'synthetic seed match message', now())`,
    "seed discovery match message",
  );
  await expectOk(
    client,
    `insert into public.date_outcomes (match_id, reporter_id, want_again, reported_at, updated_at)
     values ('${ids.match}', '${ids.a}', true, now(), now())`,
    "seed date outcome (server write)",
  );
  pass("seeded match/message/fixture rows in server context");

  // --- Grant contracts ------------------------------------------------------
  {
    const r = await expectOk(
      client,
      `select
         has_table_privilege('anon', 'public.date_outcomes', 'select') as anon_outcome_select,
         has_table_privilege('anon', 'public.matches', 'select') as anon_matches_select,
         has_table_privilege('authenticated', 'public.date_outcomes', 'select') as auth_outcome_select,
         has_table_privilege('authenticated', 'public.date_outcomes', 'insert') as auth_outcome_insert,
         has_table_privilege('authenticated', 'public.user_matches', 'select') as auth_user_matches_select,
         has_table_privilege('service_role', 'public.date_outcomes', 'select') as svc_outcome_select,
         has_table_privilege('freeborn_runtime', 'public.date_outcomes', 'select') as rt_outcome_select,
         has_table_privilege('freeborn_runtime', 'public.date_outcomes', 'insert') as rt_outcome_insert,
         has_table_privilege('freeborn_runtime', 'public.matches', 'select') as rt_matches_select,
         has_table_privilege('freeborn_runtime', 'public.messages', 'insert') as rt_messages_insert,
         has_function_privilege('anon', 'public.profile_is_public(uuid)', 'execute') as anon_profile_fn,
         has_function_privilege('authenticated', 'public.profile_is_public(uuid)', 'execute') as auth_profile_fn`,
      "grant matrix",
    );
    const g = r.rows[0];
    const expect = [
      [g.anon_outcome_select, false, "anon cannot select date_outcomes"],
      [g.anon_matches_select, false, "anon cannot select matches"],
      [g.auth_outcome_select, false, "authenticated cannot select date_outcomes"],
      [g.auth_outcome_insert, false, "authenticated cannot insert date_outcomes"],
      [g.auth_user_matches_select, true, "authenticated can select user_matches (policy-backed)"],
      [g.svc_outcome_select, true, "service_role holds the server grant on date_outcomes"],
      [g.rt_outcome_select, true, "freeborn_runtime can select date_outcomes"],
      [g.rt_outcome_insert, true, "freeborn_runtime can insert date_outcomes"],
      [g.rt_matches_select, true, "freeborn_runtime can select matches"],
      [g.rt_messages_insert, true, "freeborn_runtime can insert messages"],
      [g.anon_profile_fn, false, "anon cannot execute profile_is_public"],
      [g.auth_profile_fn, false, "authenticated cannot probe other accounts through profile_is_public"],
    ];
    for (const [value, want, label] of expect) {
      if (value !== want) throw new Error(`grant assertion failed: ${label} (got ${value})`);
      pass(label);
    }
  }

  /* The server connects as freeborn_runtime and no default privilege covers new
     objects. Derive what the source actually queries so a migration that forgets
     a grant fails here instead of as a 500 in front of a member. */
  {
    const sources = readdirSync("src", { recursive: true })
      .filter((file) => /\.tsx?$/.test(file))
      .map((file) => readFileSync(join("src", file), "utf8"))
      .join("\n");
    const referenced = new Set();
    /* A declared table counts only if something outside the schema imports it. */
    const schema = readFileSync("src/db/schema.ts", "utf8");
    const consumers = sources.replace(schema, "");
    for (const m of schema.matchAll(/export const (\w+) = pg(?:Table|View)\(\s*"([a-z_]+)"/g))
      if (new RegExp(`\\b${m[1]}\\b`).test(consumers)) referenced.add(m[2]);
    for (const m of sources.matchAll(/(?:from|join|into|update)\s+public\.([a-z_]+)\b(?!\()/gi)) referenced.add(m[1]);
    const r = await expectOk(
      client,
      `select c.relname from pg_class c
       where c.relnamespace = 'public'::regnamespace and c.relkind in ('r','p','v')
         and c.relname in (${[...referenced].map((name) => `'${name}'`).join(",")})
         and (not has_table_privilege('freeborn_runtime', c.oid, 'select')
           or (c.relkind <> 'v' and c.relrowsecurity and not exists (
             select 1 from pg_policies p where p.schemaname = 'public' and p.tablename = c.relname
               and p.permissive = 'PERMISSIVE' and ('freeborn_runtime' = any (p.roles) or 'public' = any (p.roles)))))`,
      "runtime relation grants",
    );
    if (r.rows.length) throw new Error(`freeborn_runtime cannot read: ${r.rows.map((row) => row.relname).join(", ")}`);
    pass(`freeborn_runtime can read all ${referenced.size} relations referenced by src/`);

    const called = [...new Set([...sources.matchAll(/freeborn_private\.([a-z_]+)\(/g)].map((m) => m[1]))];
    const fns = await expectOk(
      client,
      `select p.proname from pg_proc p
       where p.pronamespace = 'freeborn_private'::regnamespace
         and p.proname in (${called.map((name) => `'${name}'`).join(",")})
         and not (has_schema_privilege('freeborn_runtime', p.pronamespace, 'usage')
           and has_function_privilege('freeborn_runtime', p.oid, 'execute'))`,
      "runtime function grants",
    );
    if (fns.rows.length) throw new Error(`freeborn_runtime cannot execute: ${fns.rows.map((row) => row.proname).join(", ")}`);
    pass(`freeborn_runtime can execute all ${called.length} freeborn_private functions called by src/`);
  }

  // Zero anon table privileges across every public table (live check).
  {
    const r = await expectOk(
      client,
      `select count(*)::int as leaks from pg_tables t
       join pg_namespace n on n.oid = t.schemaname::regnamespace
       where t.schemaname = 'public'
         and has_table_privilege('anon', n.nspname || '.' || t.tablename, 'select')`,
      "anon leak scan",
    );
    if (r.rows[0].leaks !== 0) throw new Error(`anon holds select on ${r.rows[0].leaks} public table(s)`);
    pass("zero anon table grants across all public tables");
  }

  // Authenticated table privileges must be policy-backed (mirror of the
  // clean-replay contract, re-checked live after the full manifest).
  {
    const r = await expectOk(
      client,
      `select count(*)::int as unbacked
       from information_schema.table_privileges tp
       where tp.table_schema = 'public'
         and tp.grantee = 'authenticated'
         and tp.is_grantable = 'YES'
         and not exists (
           select 1 from pg_policies p
           where p.schemaname = 'public'
             and p.tablename = tp.table_name
             and (p.cmd = 'ALL' or p.cmd = tp.privilege_type)
             and (p.roles @> array['authenticated']::name[] or p.roles @> array['public']::name[])
         )`,
      "authenticated policy-backing scan",
    );
    if (r.rows[0].unbacked !== 0) {
      throw new Error(`${r.rows[0].unbacked} authenticated table privilege(s) lack a matching member RLS policy`);
    }
    pass("every authenticated table privilege is backed by a member RLS policy");
  }

  // --- date_outcomes privacy contract (We Met) -----------------------------
  await asContext(client, { role: "anon" }, async () => {
    await expectError(
      client,
      `select * from public.date_outcomes`,
      ["42501"],
      "anon select date_outcomes",
    );
    await expectError(
      client,
      `insert into public.date_outcomes (match_id, reporter_id) values ('${ids.match}', '${ids.c}')`,
      ["42501"],
      "anon insert date_outcomes",
    );
  });
  pass("anon is refused date_outcomes read and write");

  await asContext(client, { role: "authenticated", sub: ids.a }, async () => {
    await expectError(
      client,
      `select * from public.date_outcomes where match_id = '${ids.match}'`,
      ["42501"],
      "authenticated select date_outcomes",
    );
    await expectError(
      client,
      `insert into public.date_outcomes (match_id, reporter_id, want_again) values ('${ids.match}', '${ids.a}', false)`,
      ["42501"],
      "authenticated insert date_outcomes",
    );
  });
  pass("even the reporter's own browser role cannot read or write date_outcomes");

  // Server roles: service_role (bypass) and freeborn_runtime (policy) reach
  // the table; the unique pair, met-only CHECK, and window CHECK all hold.
  await asContext(client, { role: "service_role" }, async () => {
    const seen = await expectOk(
      client,
      `select count(*)::int as n from public.date_outcomes where match_id = '${ids.match}'`,
      "service_role select date_outcomes",
    );
    if (seen.rows[0].n !== 1) throw new Error(`service_role sees ${seen.rows[0].n} outcome rows, expected 1`);
    await expectError(
      client,
      `insert into public.date_outcomes (match_id, reporter_id, want_again)
       values ('${ids.match}', '${ids.a}', true)`,
      ["23505"],
      "duplicate (match, reporter) insert",
    );
    await expectError(
      client,
      `insert into public.date_outcomes (match_id, reporter_id, met)
       values ('${ids.match}', '${ids.c}', false)`,
      ["23514"],
      "met=false insert (fail-closed CHECK)",
    );
    await expectError(
      client,
      `insert into public.date_outcomes (match_id, reporter_id, reported_at, updated_at)
       values ('${ids.match}', '${ids.c}', now(), now() - interval '1 second')`,
      ["23514"],
      "reported_at/updated_at window CHECK",
    );
  });
  pass("service_role read path works; unique pair + met-only + window CHECKs enforced");

  await asContext(client, { role: "freeborn_runtime" }, async () => {
    const seen = await expectOk(
      client,
      `select count(*)::int as n from public.date_outcomes`,
      "runtime select date_outcomes",
    );
    if (seen.rows[0].n < 1) throw new Error("freeborn_runtime cannot read seeded outcome");
    // The second member's private report is a separate owned row.
    await expectOk(
      client,
      `insert into public.date_outcomes (match_id, reporter_id, want_again, reported_at, updated_at)
       values ('${ids.match}', '${ids.b}', false, now(), now())`,
      "runtime insert second reporter row",
    );
    const both = await expectOk(
      client,
      `select count(*)::int as n, count(distinct reporter_id)::int as reporters
       from public.date_outcomes where match_id = '${ids.match}'`,
      "runtime count both reporters",
    );
    if (both.rows[0].n !== 2 || both.rows[0].reporters !== 2) {
      throw new Error("expected two reporter-owned rows for the same match");
    }
    const runtimeMatches = await expectOk(
      client,
      `select count(*)::int as n from public.matches where id = '${ids.match}'`,
      "runtime select matches",
    );
    if (runtimeMatches.rows[0].n !== 1) throw new Error("freeborn_runtime cannot read the preview-room match");
    await expectOk(
      client,
      `insert into public.messages (match_id, sender_id, body, created_at)
       values ('${ids.match}', '${ids.b}', 'runtime-authored message', now())`,
      "runtime insert message",
    );
  });
  pass("freeborn_runtime (API connection) reads matches/outcomes and writes messages");

  // --- member-visible read paths ------------------------------------------
  await asContext(client, { role: "authenticated", sub: userA }, async () => {
    const matches = await expectOk(
      client,
      `select count(*)::int as n from public.user_matches where id = '${ids.userMatch}'`,
      "member A user_matches read",
    );
    if (matches.rows[0].n !== 1) throw new Error("member A cannot see own discovery match");
    const msgs = await expectOk(
      client,
      `select count(*)::int as n from public.match_messages where match_id = '${ids.userMatch}'`,
      "member A match_messages read",
    );
    if (msgs.rows[0].n !== 1) throw new Error("participant A cannot read own match messages");
    // Preview-room matches/messages are API-only surfaces: browser roles are
    // refused at the GRANT layer (no member grant exists), not just by RLS.
    await expectError(
      client,
      `select count(*) from public.matches where id = '${ids.match}'`,
      ["42501"],
      "member A preview-room matches read",
    );
    await expectError(
      client,
      `select count(*) from public.messages where match_id = '${ids.match}'`,
      ["42501"],
      "member A preview-room messages read",
    );
    // Non-participant spoof: sender_id must be the caller.
    await expectError(
      client,
      `insert into public.match_messages (match_id, sender_id, body, created_at)
       values ('${ids.userMatch}', '${ids.c}', 'spoofed sender', now())`,
      ["42501"],
      "member A spoofed match_messages sender",
    );
    // Sending as self inside an active match is authorized.
    await expectOk(
      client,
      `insert into public.match_messages (match_id, sender_id, body, created_at)
       values ('${ids.userMatch}', '${userA}', 'member A message', now())`,
      "member A legit match_messages insert",
    );
  });
  pass("participant reads/edits own discovery chat; spoofed sender refused; preview-room stays API-only");

  await asContext(client, { role: "authenticated", sub: userC }, async () => {
    const matches = await expectOk(
      client,
      `select count(*)::int as n from public.user_matches`,
      "outsider user_matches read",
    );
    if (matches.rows[0].n !== 0) throw new Error("outsider can see other members' discovery matches");
    const msgs = await expectOk(
      client,
      `select count(*)::int as n from public.match_messages`,
      "outsider match_messages read",
    );
    if (msgs.rows[0].n !== 0) throw new Error("outsider can read other members' match messages");
  });
  pass("non-participant member sees zero foreign matches and zero foreign messages");

  return { assertions, notes: NOTES };
}
