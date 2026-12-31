-- Schema for the maintenance follow-up SaaS.
-- Privacy: names, mobiles and message text are stored only as AES-256-GCM ciphertext (bytea), encrypted by the
-- application with a per-company key. Mobiles are found through a keyed hash. Row-level security isolates
-- companies: the application role can only see rows of the company set in app.company_id.
-- Roles app_web (the application) and app_definer (owns the few cross-company functions) are created by
-- scripts/migrate before this file runs.

CREATE FUNCTION app_company_id() RETURNS uuid
  LANGUAGE sql STABLE
  AS $$ SELECT nullif(current_setting('app.company_id', true), '')::uuid $$;

CREATE TABLE companies (
  id uuid PRIMARY KEY,
  industry text NOT NULL,
  name text NOT NULL DEFAULT '',
  short_name text NOT NULL DEFAULT '',
  wrapped_key bytea NOT NULL,
  settings jsonb NOT NULL DEFAULT '{}'::jsonb,
  settings_confirmed_at timestamptz,
  first_send_approved_at timestamptz,
  automatic_mode boolean NOT NULL DEFAULT false,
  live_sending boolean NOT NULL DEFAULT false,
  paid_until date,
  paused_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE users (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  username text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE invites (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  token_hash bytea NOT NULL UNIQUE,
  expires_at timestamptz NOT NULL,
  used_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE sessions (
  token_hash bytea PRIMARY KEY,
  user_id uuid NOT NULL REFERENCES users (id) ON DELETE CASCADE,
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  expires_at timestamptz NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE login_attempts (
  username_hash bytea NOT NULL,
  at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX login_attempts_lookup ON login_attempts (username_hash, at);

CREATE TABLE customers (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  phone_hash bytea NOT NULL,
  phone_enc bytea NOT NULL,
  name_enc bytea NOT NULL,
  maintenance_date date NOT NULL,
  date_is_due boolean NOT NULL DEFAULT false,
  due_date date NOT NULL,
  status text NOT NULL DEFAULT 'ready'
    CHECK (status IN ('ready', 'messaged', 'replied', 'booked', 'done', 'later', 'stopped')),
  ai_paused boolean NOT NULL DEFAULT false,
  remind_on date,
  last_inbound_at timestamptz,
  last_message_at timestamptz,
  -- Held by the worker while the assistant answers this customer, so two answers never run at once.
  turn_lease_until timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE (company_id, phone_hash),
  UNIQUE (company_id, id)
);
CREATE INDEX customers_due ON customers (company_id, due_date);

-- People who asked to stop. Kept when a customer is deleted, so re-importing the same list never messages them.
CREATE TABLE suppressions (
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  phone_hash bytea NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, phone_hash)
);

CREATE TABLE messages (
  id uuid PRIMARY KEY,
  seq bigint GENERATED ALWAYS AS IDENTITY,
  company_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  direction text NOT NULL CHECK (direction IN ('in', 'out')),
  author text NOT NULL CHECK (author IN ('customer', 'ai', 'owner', 'system')),
  kind text NOT NULL CHECK (kind IN ('text', 'first', 'followup', 'voice', 'image', 'location', 'other')),
  body_enc bytea NOT NULL,
  status text NOT NULL
    CHECK (status IN ('received', 'queued', 'sending', 'sent', 'delivered', 'read', 'failed', 'cancelled', 'unknown')),
  provider_id text,
  dedupe_key text,
  handled_at timestamptz,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now(),
  sent_at timestamptz,
  FOREIGN KEY (company_id, customer_id) REFERENCES customers (company_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX messages_dedupe ON messages (company_id, dedupe_key) WHERE dedupe_key IS NOT NULL;
CREATE UNIQUE INDEX messages_provider ON messages (company_id, provider_id) WHERE provider_id IS NOT NULL;
CREATE INDEX messages_thread ON messages (company_id, customer_id, seq);

CREATE TABLE visits (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  visit_date date NOT NULL,
  slot text NOT NULL CHECK (slot ~ '^([01][0-9]|2[0-3]):[0-5][0-9]$'),
  status text NOT NULL DEFAULT 'booked' CHECK (status IN ('booked', 'done', 'cancelled', 'no_show')),
  booked_by text NOT NULL CHECK (booked_by IN ('ai', 'owner')),
  moved_count integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers (company_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX visits_one_booked ON visits (company_id, customer_id) WHERE status = 'booked';
CREATE INDEX visits_by_day ON visits (company_id, visit_date, slot);

-- Questions waiting for the owner. At most one open per customer.
CREATE TABLE questions (
  id uuid PRIMARY KEY,
  company_id uuid NOT NULL,
  customer_id uuid NOT NULL,
  reason text NOT NULL
    CHECK (reason IN ('unsure', 'complaint', 'price', 'api_down', 'media', 'guard', 'stopped', 'message', 'other')),
  note_enc bytea,
  answered_at timestamptz,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (company_id, customer_id) REFERENCES customers (company_id, id) ON DELETE CASCADE
);
CREATE UNIQUE INDEX questions_one_open ON questions (company_id, customer_id) WHERE answered_at IS NULL;

CREATE TABLE jobs (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  kind text NOT NULL CHECK (kind IN ('inbound', 'send')),
  ref_id uuid NOT NULL,
  run_at timestamptz NOT NULL DEFAULT now(),
  attempts integer NOT NULL DEFAULT 0,
  locked_at timestamptz,
  locked_by text,
  done_at timestamptz,
  failed_at timestamptz,
  error_code text,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX jobs_ready ON jobs (run_at, id) WHERE done_at IS NULL AND failed_at IS NULL;

-- Cost accounting for the AI: numbers only.
CREATE TABLE ai_calls (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  company_id uuid NOT NULL REFERENCES companies (id) ON DELETE CASCADE,
  model text NOT NULL,
  input_tokens integer NOT NULL DEFAULT 0,
  output_tokens integer NOT NULL DEFAULT 0,
  cache_read_tokens integer NOT NULL DEFAULT 0,
  cache_write_tokens integer NOT NULL DEFAULT 0,
  cost_usd numeric(12, 6) NOT NULL DEFAULT 0,
  outcome text NOT NULL,
  ms integer NOT NULL DEFAULT 0,
  created_at timestamptz NOT NULL DEFAULT now()
);
CREATE INDEX ai_calls_by_company ON ai_calls (company_id, created_at);

CREATE TABLE deleted_companies (
  id uuid PRIMARY KEY,
  deleted_at timestamptz NOT NULL DEFAULT now()
);

-- Whether the background worker is running, and whether it has an AI key. No company data.
CREATE TABLE heartbeats (
  service text PRIMARY KEY,
  ai boolean NOT NULL DEFAULT false,
  seen_at timestamptz NOT NULL DEFAULT now()
);

-- Row-level security: every company table only shows rows of app.company_id.
DO $$
DECLARE
  t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['users', 'invites', 'sessions', 'customers', 'suppressions', 'messages', 'visits',
                           'questions', 'jobs', 'ai_calls'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format('ALTER TABLE %I FORCE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY company_isolation ON %I TO app_web USING (company_id = app_company_id()) WITH CHECK (company_id = app_company_id())', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON %I TO app_web', t);
  END LOOP;
END $$;

ALTER TABLE companies ENABLE ROW LEVEL SECURITY;
ALTER TABLE companies FORCE ROW LEVEL SECURITY;
CREATE POLICY company_isolation ON companies TO app_web
  USING (id = app_company_id()) WITH CHECK (id = app_company_id());
GRANT SELECT, UPDATE, DELETE ON companies TO app_web;

-- No policies and no grants: only the functions below can touch these two.
ALTER TABLE login_attempts ENABLE ROW LEVEL SECURITY;
ALTER TABLE deleted_companies ENABLE ROW LEVEL SECURITY;

GRANT USAGE ON SCHEMA public TO app_web, app_definer;
GRANT SELECT, INSERT, UPDATE ON heartbeats TO app_web;
GRANT SELECT ON users, sessions, invites, companies, login_attempts, jobs TO app_definer;
GRANT INSERT, DELETE ON login_attempts TO app_definer;
GRANT UPDATE ON jobs TO app_definer;
GRANT INSERT ON deleted_companies TO app_definer;

-- The only places that look across companies. None of them returns customer data.
CREATE FUNCTION auth_user_by_username(p_username text)
  RETURNS TABLE (id uuid, company_id uuid, password_hash text)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT u.id, u.company_id, u.password_hash FROM users u WHERE u.username = p_username $$;

CREATE FUNCTION auth_session(p_token_hash bytea)
  RETURNS TABLE (user_id uuid, company_id uuid)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT s.user_id, s.company_id FROM sessions s WHERE s.token_hash = p_token_hash AND s.expires_at > now() $$;

CREATE FUNCTION invite_lookup(p_token_hash bytea)
  RETURNS TABLE (invite_id uuid, company_id uuid)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT i.id, i.company_id FROM invites i
        WHERE i.token_hash = p_token_hash AND i.used_at IS NULL AND i.expires_at > now() $$;

CREATE FUNCTION username_taken(p_username text) RETURNS boolean
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT EXISTS (SELECT 1 FROM users u WHERE u.username = p_username) $$;

CREATE FUNCTION login_failures(p_username_hash bytea, p_window interval) RETURNS integer
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ SELECT count(*)::integer FROM login_attempts a
        WHERE a.username_hash = p_username_hash AND a.at > now() - p_window $$;

CREATE FUNCTION login_failed(p_username_hash bytea) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    DELETE FROM login_attempts WHERE at < now() - interval '1 day';
    INSERT INTO login_attempts (username_hash) VALUES (p_username_hash);
  $$;

CREATE FUNCTION login_succeeded(p_username_hash bytea) RETURNS void
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$ DELETE FROM login_attempts WHERE username_hash = p_username_hash $$;

CREATE FUNCTION jobs_claim(p_worker text, p_limit integer, p_stale interval)
  RETURNS TABLE (id bigint, company_id uuid, kind text, ref_id uuid, attempts integer)
  LANGUAGE sql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
    UPDATE jobs j SET locked_at = now(), locked_by = p_worker, attempts = j.attempts + 1
    WHERE j.id IN (
      SELECT c.id FROM jobs c
      WHERE c.done_at IS NULL AND c.failed_at IS NULL AND c.run_at <= now()
        AND (c.locked_at IS NULL OR c.locked_at < now() - p_stale)
      ORDER BY c.run_at, c.id
      FOR UPDATE SKIP LOCKED
      LIMIT p_limit
    )
    RETURNING j.id, j.company_id, j.kind, j.ref_id, j.attempts
  $$;

CREATE FUNCTION company_deleted(p_company uuid) RETURNS void
  LANGUAGE plpgsql SECURITY DEFINER SET search_path = public, pg_temp
  AS $$
  BEGIN
    -- Only after the company row is really gone.
    IF EXISTS (SELECT 1 FROM companies c WHERE c.id = p_company) THEN
      RAISE EXCEPTION 'company still exists';
    END IF;
    INSERT INTO deleted_companies (id) VALUES (p_company) ON CONFLICT DO NOTHING;
  END $$;

DO $$
DECLARE
  f text;
BEGIN
  FOREACH f IN ARRAY ARRAY[
    'auth_user_by_username(text)', 'auth_session(bytea)', 'invite_lookup(bytea)', 'username_taken(text)',
    'login_failures(bytea, interval)', 'login_failed(bytea)', 'login_succeeded(bytea)',
    'jobs_claim(text, integer, interval)', 'company_deleted(uuid)'] LOOP
    EXECUTE format('ALTER FUNCTION %s OWNER TO app_definer', f);
    EXECUTE format('REVOKE ALL ON FUNCTION %s FROM PUBLIC', f);
    EXECUTE format('GRANT EXECUTE ON FUNCTION %s TO app_web', f);
  END LOOP;
END $$;
