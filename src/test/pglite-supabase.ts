/**
 * A PGlite database shaped like a Supabase project, for tests: a minimal auth schema (auth.users, auth.uid()
 * from the request JWT claims), the anon/authenticated roles, every migration in supabase/migrations, and
 * optionally a small stand-in for the pgTAP functions our SQL tests use (PGlite has no pgTAP extension).
 *
 * The pgTAP stand-in only implements plan, ok, is, throws_ok, lives_ok, is_empty and finish, with pgTAP's
 * output format. The real proof is `supabase test db` in CI (.github/workflows/ci.yml), which runs the same
 * files against Supabase's Postgres with the real pgTAP extension.
 */
import { PGlite } from "@electric-sql/pglite";
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

export const SUPABASE_DIR = path.resolve(__dirname, "../../supabase");

export const AUTH_SHIM = `
  create schema auth;
  create table auth.users (id uuid primary key, email text, email_confirmed_at timestamptz, raw_user_meta_data jsonb,
    phone text unique, phone_confirmed_at timestamptz, is_anonymous boolean not null default false);
  create function auth.uid() returns uuid language sql stable as $$
    select nullif(coalesce(
      current_setting('request.jwt.claim.sub', true),
      nullif(current_setting('request.jwt.claims', true), '')::jsonb ->> 'sub'
    ), '')::uuid
  $$;
  create role anon nologin;
  create role authenticated nologin;
  grant usage on schema public, auth to anon, authenticated;
  grant execute on function auth.uid() to anon, authenticated;
`;

export const PGTAP_SHIM = `
  create schema if not exists extensions;
  grant usage on schema extensions to public;
  create function extensions._tap(p_ok boolean, p_descr text, p_diag text default null) returns text
  language plpgsql as $$
  declare
    n integer := coalesce(nullif(current_setting('tap.n', true), ''), '0')::integer + 1;
  begin
    perform set_config('tap.n', n::text, true);
    if not p_ok then
      perform set_config('tap.failed', (coalesce(nullif(current_setting('tap.failed', true), ''), '0')::integer + 1)::text, true);
    end if;
    return case when p_ok then 'ok ' else 'not ok ' end || n || ' - ' || coalesce(p_descr, '')
      || case when not p_ok and p_diag is not null then E'\\n# ' || p_diag else '' end;
  end $$;
  create function extensions.plan(p_count integer) returns text language plpgsql as $$
  begin
    perform set_config('tap.plan', p_count::text, true);
    perform set_config('tap.n', '0', true);
    perform set_config('tap.failed', '0', true);
    return '1..' || p_count;
  end $$;
  create function extensions.ok(p_ok boolean, p_descr text) returns text language sql as $$
    select extensions._tap(coalesce(p_ok, false), p_descr)
  $$;
  create function extensions.is(p_have anyelement, p_want anyelement, p_descr text) returns text language sql as $$
    select extensions._tap(p_have is not distinct from p_want, p_descr,
      'have: ' || coalesce(p_have::text, 'NULL') || ', want: ' || coalesce(p_want::text, 'NULL'))
  $$;
  create function extensions.throws_ok(p_sql text, p_code text, p_msg text, p_descr text) returns text
  language plpgsql as $$
  begin
    execute p_sql;
    return extensions._tap(false, p_descr, 'no error was raised');
  exception when others then
    return extensions._tap(sqlstate = p_code and (p_msg is null or sqlerrm = p_msg), p_descr,
      'caught ' || sqlstate || ': ' || sqlerrm);
  end $$;
  create function extensions.lives_ok(p_sql text, p_descr text) returns text language plpgsql as $$
  begin
    execute p_sql;
    return extensions._tap(true, p_descr);
  exception when others then
    return extensions._tap(false, p_descr, 'died ' || sqlstate || ': ' || sqlerrm);
  end $$;
  create function extensions.is_empty(p_sql text, p_descr text) returns text language plpgsql as $$
  declare
    v_count bigint;
  begin
    execute 'select count(*) from (' || p_sql || ') q' into v_count;
    return extensions._tap(v_count = 0, p_descr, v_count || ' row(s) returned');
  end $$;
  create function extensions.finish() returns setof text language plpgsql as $$
  declare
    v_plan integer := coalesce(nullif(current_setting('tap.plan', true), ''), '0')::integer;
    v_n integer := coalesce(nullif(current_setting('tap.n', true), ''), '0')::integer;
    v_failed integer := coalesce(nullif(current_setting('tap.failed', true), ''), '0')::integer;
  begin
    if v_n <> v_plan then
      return next '# Looks like you planned ' || v_plan || ' tests but ran ' || v_n;
    end if;
    if v_failed > 0 then
      return next '# Looks like you failed ' || v_failed || ' test(s) of ' || v_n;
    end if;
  end $$;
`;

export function migrationFiles(): string[] {
  const dir = path.join(SUPABASE_DIR, "migrations");
  return readdirSync(dir)
    .filter((n) => n.endsWith(".sql"))
    .sort()
    .map((n) => path.join(dir, n));
}

/** A fresh database with the auth stand-in and every migration applied, in order. */
export async function supabaseLikeDb({ pgtap = false } = {}): Promise<PGlite> {
  const db = new PGlite();
  await db.exec(AUTH_SHIM);
  for (const f of migrationFiles()) await db.exec(readFileSync(f, "utf8"));
  if (pgtap) {
    await db.exec(PGTAP_SHIM);
    await db.exec("set search_path = public, extensions");
  }
  return db;
}
