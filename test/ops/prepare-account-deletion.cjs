'use strict';
// Bootstrap an EMPTY disposable local database; never resets a database.
const fs = require('node:fs'),
  path = require('node:path'),
  { Client } = require('pg');
const raw = process.env.ACCOUNT_DELETION_TEST_DATABASE_URL;
if (!raw)
  throw new Error(
    'Set ACCOUNT_DELETION_TEST_DATABASE_URL to an empty disposable local test database.',
  );
const url = new URL(raw);
if (
  !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
  !/test/i.test(url.pathname) ||
  (url.searchParams.has('host') &&
    !/^\/tmp\/belivrhq-account-delete-pg/.test(url.searchParams.get('host')))
)
  throw new Error('Only disposable local test databases are allowed.');
(async () => {
  const c = new Client({ connectionString: raw });
  await c.connect();
  try {
    const existing = await c.query(
      "SELECT count(*)::int n FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname IN ('public','auth','storage') AND c.relkind IN ('r','p')",
    );
    if (existing.rows[0].n) throw new Error('Database must be empty. Nothing was removed.');
    await c.query(`DO $$ BEGIN IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='anon') THEN CREATE ROLE anon NOLOGIN;END IF; IF NOT EXISTS(SELECT FROM pg_roles WHERE rolname='authenticated') THEN CREATE ROLE authenticated NOLOGIN;END IF;END $$;
 CREATE SCHEMA auth;CREATE SCHEMA storage;
 CREATE TABLE auth.users(id uuid PRIMARY KEY,email text,created_at timestamptz DEFAULT now(),updated_at timestamptz DEFAULT now());
 CREATE TABLE auth.sessions(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE);
 CREATE TABLE auth.refresh_tokens(id bigint PRIMARY KEY,user_id text,session_id uuid REFERENCES auth.sessions(id) ON DELETE CASCADE,token text);
 CREATE TABLE auth.identities(id uuid PRIMARY KEY,user_id uuid REFERENCES auth.users(id) ON DELETE CASCADE,secret_token text);
 CREATE TABLE storage.objects(id uuid PRIMARY KEY DEFAULT gen_random_uuid(),bucket_id text NOT NULL,name text NOT NULL,owner_id text,metadata jsonb DEFAULT '{}');
 ALTER TABLE storage.objects ENABLE ROW LEVEL SECURITY;CREATE POLICY fixture_storage ON storage.objects FOR ALL TO authenticated USING(true) WITH CHECK(true);
 GRANT USAGE ON SCHEMA storage TO authenticated;GRANT ALL ON storage.objects TO authenticated;
 CREATE TABLE public._prisma_migrations(id text PRIMARY KEY);`);
    const directory = path.resolve(__dirname, '../../prisma/migrations');
    for (const name of fs.readdirSync(directory).sort()) {
      const file = path.join(directory, name, 'migration.sql');
      if (fs.existsSync(file)) await c.query(fs.readFileSync(file, 'utf8'));
    }
    console.log(
      'Applied all migrations with synthetic Auth/Storage schema fixtures. No provider calls.',
    );
  } finally {
    await c.end();
  }
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
