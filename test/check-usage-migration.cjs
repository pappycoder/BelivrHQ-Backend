/** Verify forward migration and backfill on an EMPTY disposable local database. */
const { Pool } = require('pg');
const { readFileSync, readdirSync } = require('node:fs');
const path = require('node:path');
const assert = require('node:assert/strict');
const target = new URL(process.env.TEST_DATABASE_URL || '');
if (!['127.0.0.1', 'localhost'].includes(target.hostname) || !/test/.test(target.pathname))
  throw Error('Use an isolated local test database');
(async () => {
  const pool = new Pool({ connectionString: target.href, max: 1 });
  try {
    assert.equal(
      Number(
        (await pool.query("SELECT count(*) n FROM pg_tables WHERE schemaname='public'")).rows[0].n,
      ),
      0,
      'The migration check requires an empty database',
    );
    await pool.query(
      'CREATE TABLE _prisma_migrations (id varchar(36) PRIMARY KEY,checksum varchar(64) NOT NULL,finished_at timestamptz,migration_name varchar(255) NOT NULL,logs text,rolled_back_at timestamptz,started_at timestamptz NOT NULL DEFAULT now(),applied_steps_count integer NOT NULL DEFAULT 0)',
    );
    const dir = path.join(__dirname, '../prisma/migrations');
    const migrations = readdirSync(dir)
      .filter((n) => /^\d/.test(n))
      .sort();
    for (const name of migrations) {
      if (name === '20261213090000_church_usage_limits') {
        await pool.query(
          "INSERT INTO churches(id,name,updated_at) VALUES('usage-backfill','Synthetic church',now()); INSERT INTO platform_subscriptions(church_id,plan,cycle,paid_until,period_started_at) VALUES('usage-backfill','network','annual',now()+interval '1 year','2026-01-31 09:00:00'); INSERT INTO members(id,church_id,first_name,last_name,archived_at,updated_at) SELECT 'backfill-'||n,'usage-backfill','Grace','Adeyemi',CASE WHEN n<=20 THEN now() ELSE NULL END,now() FROM generate_series(1,120)n; INSERT INTO media_assets(id,church_id,filename,url,mime_type,size_bytes,folder) VALUES('backfill-storage','usage-backfill','logo.webp','https://example.test/logo','image/webp',100000000,'churches'); INSERT INTO forms(id,church_id,title,updated_at) VALUES('backfill-form','usage-backfill','Welcome',now()); INSERT INTO form_submissions(id,church_id,form_id,data) SELECT 'backfill-submission-'||n,'usage-backfill','backfill-form','{}'::jsonb FROM generate_series(1,4)n;",
        );
      }
      const sql = readFileSync(path.join(dir, name, 'migration.sql'), 'utf8');
      await pool.query(sql);
      await pool.query(
        'INSERT INTO _prisma_migrations(id,checksum,migration_name,finished_at,applied_steps_count) VALUES($1,$2,$3,now(),1)',
        [
          require('node:crypto').randomUUID(),
          require('node:crypto').createHash('sha256').update(sql).digest('hex'),
          name,
        ],
      );
    }
    const count = async (key) =>
      Number(
        (await pool.query("SELECT belivrhq_usage_count('usage-backfill',$1) n", [key])).rows[0].n,
      );
    assert.equal(await count('members'), 120);
    assert.equal(await count('storage'), 100000000);
    assert.equal(await count('form_submissions'), 4);
    await pool.query(
      "UPDATE platform_subscriptions SET plan='essentials' WHERE church_id='usage-backfill'",
    );
    await assert.rejects(
      pool.query(
        "INSERT INTO members(id,church_id,first_name,last_name,updated_at) VALUES('over-limit','usage-backfill','Grace','Adeyemi',now())",
      ),
      /PLAN_LIMIT_REACHED:members/,
    );
    await pool.query("UPDATE members SET archived_at=NULL WHERE id='backfill-1'");
    assert.equal(await count('members'), 120);
    console.log(
      `${migrations.length} migrations passed; archived records, storage and monthly backfill verified; over-limit data retained and new entry blocked.`,
    );
  } finally {
    await pool.end();
  }
})().catch((error) => {
  console.error(error.message);
  process.exitCode = 1;
});
