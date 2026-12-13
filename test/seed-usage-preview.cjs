/** Seed only the task-owned fictional church in the pinned local preview database. */
const { Pool } = require('pg');
if (process.env.DATABASE_URL !== 'postgresql://pappy-coder@127.0.0.1:55439/belivrhq_usage_test')
  throw Error('Use the pinned local usage preview database');
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL, max: 1 });
  try {
    await p.query(
      "INSERT INTO churches(id,name,updated_at) VALUES('usage-preview','Grace Community Church',now()) ON CONFLICT DO NOTHING; INSERT INTO platform_subscriptions(church_id,plan,cycle,paid_until,period_started_at) VALUES('usage-preview','network','monthly',now()+interval '1 year',date_trunc('month',now() AT TIME ZONE 'UTC')) ON CONFLICT(church_id) DO UPDATE SET plan='network',paid_until=excluded.paid_until; INSERT INTO members(id,church_id,first_name,last_name,archived_at,updated_at) SELECT 'preview-member-'||n,'usage-preview','Grace','Adeyemi',CASE WHEN n<=20 THEN now() ELSE NULL END,now() FROM generate_series(1,100)n ON CONFLICT DO NOTHING; INSERT INTO media_assets(id,church_id,filename,url,mime_type,size_bytes,folder) VALUES('preview-storage','usage-preview','church-logo.webp','https://example.test/logo','image/webp',85000000,'churches') ON CONFLICT DO NOTHING; UPDATE platform_subscriptions SET plan='essentials' WHERE church_id='usage-preview';",
    );
    console.log('Fictional preview church is ready: 100 members, 20 archived, 85 MB storage.');
  } finally {
    await p.end();
  }
})().catch((e) => {
  console.error(e.message);
  process.exitCode = 1;
});
