'use strict';
// Real PostgreSQL contract tests. Explicitly local, disposable data only.
const test = require('node:test'),
  assert = require('node:assert/strict'),
  { Client } = require('pg');
const fixture = require('./fixtures/account-deletion.cjs');
const connection = process.env.ACCOUNT_DELETION_TEST_DATABASE_URL;
if (!connection)
  throw new Error(
    'Set ACCOUNT_DELETION_TEST_DATABASE_URL to a disposable local migrated test database.',
  );
const u = new URL(connection);
if (
  !['localhost', '127.0.0.1', '[::1]'].includes(u.hostname) ||
  !/test/i.test(u.pathname) ||
  (u.searchParams.has('host') && !u.searchParams.get('host').startsWith('/tmp/'))
)
  throw new Error('Only disposable local test databases are allowed.');
async function run(fn) {
  const c = new Client({ connectionString: connection });
  await c.connect();
  try {
    await c.query("BEGIN; SET LOCAL timezone='UTC'");
    await fn(c);
    await c.query('SET CONSTRAINTS ALL IMMEDIATE');
  } finally {
    await c.query('ROLLBACK');
    await c.end();
  }
}
async function preview(c, kind, id) {
  return (await c.query('SELECT public.belivrhq_deletion_preview($1,$2) p', [kind, id])).rows[0].p;
}
async function start(c, kind, id) {
  const p = await preview(c, kind, id);
  return (
    await c.query('SELECT public.belivrhq_deletion_start($1,$2,$3,$4) p', [
      kind,
      id,
      p.digest,
      'synthetic-owner',
    ])
  ).rows[0].p;
}
async function reject(c, sql, args, pattern) {
  await c.query('SAVEPOINT rejection');
  await assert.rejects(c.query(sql, args), pattern);
  await c.query('ROLLBACK TO SAVEPOINT rejection');
}
async function gone(c, f) {
  for (const table of Object.keys(f.rows)) {
    if (table === 'permissions') continue;
    const row = f.rows[table];
    const key =
      table === 'platform_subscriptions'
        ? 'church_id'
        : table === 'subscription_payments'
          ? 'reference'
          : table === 'subscription_alert_keys'
            ? 'key'
            : 'id';
    if (!(key in row)) continue;
    assert.equal(
      (await c.query(`SELECT count(*)::int n FROM "${table}" WHERE "${key}"=$1`, [row[key]]))
        .rows[0].n,
      0,
      table,
    );
  }
  assert.equal(
    (await c.query('SELECT count(*)::int n FROM auth.users WHERE id=$1', [f.user])).rows[0].n,
    0,
  );
}
test('church root cascades all 74 owned fixture tables; another church and globals survive', () =>
  run(async (c) => {
    const a = await fixture(c),
      b = await fixture(c);
    const p = await preview(c, 'church', a.church);
    assert.equal(p.blockers.length, 0);
    assert(p.tables.length >= 77);
    assert(!JSON.stringify(p).includes('never-preview-this'));
    await c.query('DELETE FROM churches WHERE id=$1', [a.church]);
    await gone(c, a);
    assert.equal(
      (await c.query('SELECT count(*)::int n FROM churches WHERE id=$1', [b.church])).rows[0].n,
      1,
    );
    assert.equal(
      (await c.query('SELECT count(*)::int n FROM auth.users WHERE id=$1', [b.user])).rows[0].n,
      1,
    );
    assert.equal(
      (
        await c.query('SELECT count(*)::int n FROM permissions WHERE id=$1', [
          a.rows.permissions.id,
        ])
      ).rows[0].n,
      1,
    );
  }));
test('previously missing Auth row and orphan provider tokens do not block church deletion', () =>
  run(async (c) => {
    const f = await fixture(c);
    await c.query('ALTER TABLE auth.users DISABLE TRIGGER belivrhq_auth_owned_delete');
    await c.query('DELETE FROM auth.users WHERE id=$1', [f.user]);
    await c.query('ALTER TABLE auth.users ENABLE TRIGGER belivrhq_auth_owned_delete');
    assert(
      (await preview(c, 'church', f.church)).tables.some((x) => x.table === 'public.profiles'),
    );
    await c.query('DELETE FROM churches WHERE id=$1', [f.church]);
    await gone(c, f);
    assert.equal(
      (await c.query('SELECT count(*)::int n FROM auth.refresh_tokens WHERE user_id=$1', [f.user]))
        .rows[0].n,
      0,
    );
  }));
test('Auth deletion keeps church, directory member, attendance and shared history', () =>
  run(async (c) => {
    const f = await fixture(c);
    await c.query('UPDATE visitors SET assigned_to_id=$1 WHERE id=$2', [
      f.rows.profiles.id,
      f.rows.visitors.id,
    ]);
    const p = await preview(c, 'auth_user', f.user);
    assert.equal(p.blockers.length, 0);
    assert(p.tables.some((x) => x.effect === 'detach'));
    await c.query('DELETE FROM auth.users WHERE id=$1', [f.user]);
    for (const t of ['churches', 'members', 'transactions', 'attendance', 'sermons'])
      assert.equal(
        (
          await c.query(`SELECT count(*)::int n FROM ${t} WHERE id=$1`, [
            t === 'churches' ? f.church : f.rows[t].id,
          ])
        ).rows[0].n,
        1,
        t,
      );
    for (const t of [
      'profiles',
      'profile_authenticators',
      'verified_mfa_sessions',
      'notifications',
      'offline_receipts',
      'email_recipients',
      'department_members',
      'cell_group_members',
      'sermon_bookmarks',
    ])
      assert.equal((await c.query(`SELECT count(*)::int n FROM ${t}`)).rows[0].n, 0, t);
    assert.equal(
      (await c.query('SELECT assigned_to_id FROM visitors WHERE id=$1', [f.rows.visitors.id]))
        .rows[0].assigned_to_id,
      null,
    );
    assert.equal(
      (
        await c.query('SELECT uploaded_by_user_id FROM media_assets WHERE id=$1', [
          f.rows.media_assets.id,
        ])
      ).rows[0].uploaded_by_user_id,
      null,
    );
  }));
test('shared identity and another church login are retained', () =>
  run(async (c) => {
    const a = await fixture(c),
      b = await fixture(c);
    await c.query('UPDATE audit_logs SET user_id=$1 WHERE church_id=$2', [a.user, b.church]);
    const ids = (await c.query('SELECT public.belivrhq_church_auth_ids($1) id', [a.church])).rows;
    assert(!ids.some((x) => x.id === a.user));
    await c.query('DELETE FROM churches WHERE id=$1', [a.church]);
    assert.equal(
      (await c.query('SELECT count(*)::int n FROM auth.users WHERE id=$1', [a.user])).rows[0].n,
      1,
    );
  }));
test('cross church incoming references block deletion without changing either account', () =>
  run(async (c) => {
    const a = await fixture(c),
      b = await fixture(c);
    await c.query('UPDATE transactions SET member_id=$1 WHERE id=$2', [
      a.rows.members.id,
      b.rows.transactions.id,
    ]);
    assert((await preview(c, 'church', a.church)).blockers.length > 0);
    await reject(c, 'DELETE FROM churches WHERE id=$1', [a.church], /blockers/);
  }));
test('stale preview cannot start deletion', () =>
  run(async (c) => {
    const f = await fixture(c),
      p = await preview(c, 'church', f.church);
    const priorJobs = (await c.query('SELECT count(*)::int n FROM account_deletions')).rows[0].n;
    await c.query(
      "INSERT INTO members(id,church_id,first_name,last_name,updated_at) VALUES(gen_random_uuid()::text,$1,'New','Record',CURRENT_TIMESTAMP)",
      [f.church],
    );
    await reject(
      c,
      'SELECT belivrhq_deletion_start($1,$2,$3,$4)',
      ['church', f.church, p.digest, 'owner'],
      /preview changed/,
    );
    assert.equal(
      (await c.query('SELECT count(*)::int n FROM account_deletions')).rows[0].n,
      priorJobs,
    );
  }));
test('Storage inventory blocks database deletion; API cleanup must remove physical-object inventory first', () =>
  run(async (c) => {
    const f = await fixture(c);
    await c.query('INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES($1,$2,$3)', [
      'media',
      f.church + '/file.png',
      f.user,
    ]);
    assert.equal((await preview(c, 'church', f.church)).storageObjects, 1);
    await reject(c, 'DELETE FROM churches WHERE id=$1', [f.church], /Storage API/);
    const job = await start(c, 'church', f.church);
    await reject(c, 'SELECT belivrhq_deletion_finish($1)', [job.id], /Storage API/);
    await c.query('DELETE FROM storage.objects WHERE owner_id=$1', [f.user]);
    assert.equal(
      (await c.query('SELECT belivrhq_deletion_finish($1) p', [job.id])).rows[0].p.state,
      'complete',
    );
    await gone(c, f);
  }));
test('unexpired signed upload authorizations block cleanup, expose UTC wait, and can resume', () =>
  run(async (c) => {
    const f = await fixture(c);
    await c.query(
      "UPDATE church_upload_reservations SET expires_at=CURRENT_TIMESTAMP+interval '1 hour' WHERE church_id=$1",
      [f.church],
    );
    const p = await preview(c, 'church', f.church);
    assert.match(p.waitUntil, /\+00:00$|Z$/);
    const job = await start(c, 'church', f.church);
    await reject(c, 'SELECT belivrhq_deletion_finish($1)', [job.id], /expire/);
    await c.query(
      "UPDATE church_upload_reservations SET expires_at=CURRENT_TIMESTAMP-interval '1 hour' WHERE church_id=$1",
      [f.church],
    );
    await c.query('SELECT belivrhq_deletion_finish($1)', [job.id]);
    await gone(c, f);
  }));
test('bounded batches and snapshots survive profile deletion; finalization is repeatable', () =>
  run(async (c) => {
    const f = await fixture(c);
    await c.query(
      `INSERT INTO notifications(id,church_id,profile_id,title,body,type) SELECT gen_random_uuid()::text,$1,$2,'Synthetic','Fixture','info' FROM generate_series(1,1100)`,
      [f.church, f.rows.profiles.id],
    );
    const job = await start(c, 'church', f.church);
    await reject(c, 'SELECT belivrhq_deletion_finish($1)', [job.id], /bounded batches/);
    let finished = false;
    for (let n = 0; n < 130; n++) {
      const p = await preview(c, 'church', f.church);
      if (p.tables.reduce((a, x) => a + x.count, 0) <= 1000) {
        await c.query('SELECT belivrhq_deletion_finish($1)', [job.id]);
        finished = true;
        break;
      }
      const b = (await c.query('SELECT belivrhq_deletion_batch($1) p', [job.id])).rows[0].p;
      assert(b.deletedThisBatch <= 1000);
    }
    assert(finished);
    await gone(c, f);
    assert.equal(
      (await c.query('SELECT belivrhq_deletion_finish($1) p', [job.id])).rows[0].p.state,
      'complete',
    );
  }));
test('authenticated clients cannot preview or invoke destructive functions', () =>
  run(async (c) => {
    for (const fn of [
      'belivrhq_deletion_preview(text,text,boolean)',
      'belivrhq_deletion_start(text,text,text,text)',
      'belivrhq_deletion_finish(text)',
      'belivrhq_delete_personal_records(text)',
    ])
      assert.equal(
        (
          await c.query('SELECT has_function_privilege($1,$2,$3) allowed', [
            'authenticated',
            'public.' + fn,
            'EXECUTE',
          ])
        ).rows[0].allowed,
        false,
      );
  }));
test('completed Auth tombstone prevents old JWT Storage access', () =>
  run(async (c) => {
    const f = await fixture(c);
    await c.query('DELETE FROM auth.users WHERE id=$1', [f.user]);
    await c.query('SELECT set_config($1,$2,true)', ['request.jwt.claim.sub', f.user]);
    assert.equal(
      (await c.query('SELECT belivrhq_storage_deletion_fenced() blocked')).rows[0].blocked,
      true,
    );
    await reject(
      c,
      'INSERT INTO profiles(id,church_id,user_id,first_name,last_name,email,role) VALUES(gen_random_uuid()::text,$1,$2,$3,$4,$5,ARRAY[]::text[])',
      [f.church, f.user, 'Late', 'Write', 'late@example.invalid'],
      /permanently deleted/,
    );
  }));
test('deleting Auth first through the normal trigger still permits later church deletion', () =>
  run(async (c) => {
    const f = await fixture(c);
    await c.query('DELETE FROM auth.users WHERE id=$1', [f.user]);
    await c.query('DELETE FROM churches WHERE id=$1', [f.church]);
    await gone(c, f);
  }));
test('a started account rejects new writes outside its approved cleanup context', () =>
  run(async (c) => {
    const f = await fixture(c);
    const job = await start(c, 'church', f.church);
    await c.query("SELECT set_config('belivrhq.deletion_job','',true)");
    await reject(
      c,
      'UPDATE churches SET name=$1 WHERE id=$2',
      ['Unexpected write', f.church],
      /permanently deleted/,
    );
    await reject(
      c,
      'UPDATE profiles SET first_name=$1 WHERE user_id=$2',
      ['Unexpected write', f.user],
      /permanently deleted/,
    );
    await c.query('SELECT belivrhq_deletion_finish($1)', [job.id]);
    await gone(c, f);
  }));
test('user batches preserve membership snapshots after profile cleanup and keep shared records', () =>
  run(async (c) => {
    const f = await fixture(c);
    await c.query(
      `INSERT INTO notifications(id,church_id,profile_id,title,body,type) SELECT gen_random_uuid()::text,$1,$2,'Synthetic','Fixture','info' FROM generate_series(1,1100)`,
      [f.church, f.rows.profiles.id],
    );
    const job = await start(c, 'auth_user', f.user);
    let ended = false;
    for (let i = 0; i < 50; i++) {
      const p = await preview(c, 'auth_user', f.user);
      if (p.tables.reduce((a, x) => a + x.count, 0) <= 1000) {
        await c.query('SELECT belivrhq_deletion_finish($1)', [job.id]);
        ended = true;
        break;
      }
      const b = (await c.query('SELECT belivrhq_deletion_batch($1) p', [job.id])).rows[0].p;
      assert((b.deletedThisBatch ?? b.detachedThisBatch) <= 1000);
    }
    assert(ended);
    assert.equal(
      (await c.query('SELECT count(*)::int n FROM members WHERE id=$1', [f.rows.members.id]))
        .rows[0].n,
      1,
    );
  }));
test('owner identity files in a shared church are blockers for user deletion', () =>
  run(async (c) => {
    const f = await fixture(c);
    await c.query('INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES($1,$2,$3)', [
      'media',
      f.church + '/shared.png',
      f.user,
    ]);
    assert((await preview(c, 'auth_user', f.user)).blockers.length > 0);
    await reject(c, 'DELETE FROM auth.users WHERE id=$1', [f.user], /blockers/);
  }));
test('every affected table exposes bounded primary-key identifiers without private content', () =>
  run(async (c) => {
    const f = await fixture(c);
    const p = await preview(c, 'church', f.church);
    for (const t of p.tables) {
      const rows = (
        await c.query('SELECT belivrhq_deletion_records($1,$2,$3,$4) r', [
          'church',
          f.church,
          t.table,
          0,
        ])
      ).rows[0].r;
      assert(rows.length > 0 && rows.length <= 100, t.table);
      assert(!JSON.stringify(rows).includes('never-preview-this'));
    }
    await reject(
      c,
      'SELECT belivrhq_deletion_records($1,$2,$3,$4)',
      ['church', f.church, 'public.permissions', 0],
      /Choose a table/,
    );
  }));
test('an in-flight authenticated Storage write completes before freeze; later uploads are fenced', async () => {
  const owner = new Client({ connectionString: connection }),
    writer = new Client({ connectionString: connection });
  await owner.connect();
  await writer.connect();
  try {
    const f = await fixture(owner);
    const p = await preview(owner, 'church', f.church);
    await writer.query('BEGIN; SET LOCAL ROLE authenticated');
    await writer.query('SELECT set_config($1,$2,true)', ['request.jwt.claim.sub', f.user]);
    await writer.query('INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES($1,$2,$3)', [
      'media',
      'profiles/' + f.church + '/in-flight.png',
      f.user,
    ]);
    await owner.query("BEGIN;SET LOCAL lock_timeout='150ms'");
    await assert.rejects(
      owner.query('SELECT belivrhq_deletion_start($1,$2,$3,$4)', [
        'church',
        f.church,
        p.digest,
        'owner',
      ]),
      /lock timeout/,
    );
    await owner.query('ROLLBACK');
    await writer.query('COMMIT');
    const job = await start(owner, 'church', f.church);
    await writer.query('BEGIN; SET LOCAL ROLE authenticated');
    await writer.query('SELECT set_config($1,$2,true)', ['request.jwt.claim.sub', f.user]);
    await assert.rejects(
      writer.query('INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES($1,$2,$3)', [
        'media',
        'profiles/' + f.church + '/late.png',
        f.user,
      ]),
      /row-level security/,
    );
    await writer.query('ROLLBACK');
    await owner.query('DELETE FROM storage.objects WHERE owner_id=$1', [f.user]);
    await owner.query('SELECT belivrhq_deletion_finish($1)', [job.id]);
    await gone(owner, f);
  } finally {
    await writer.query('ROLLBACK').catch(() => {});
    await owner.query('ROLLBACK').catch(() => {});
    await writer.end();
    await owner.end();
  }
});
test('legacy owner attribution cannot delete unregistered files in another church namespace', () =>
  run(async (c) => {
    const a = await fixture(c),
      b = await fixture(c);
    await c.query('INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES($1,$2,$3)', [
      'media',
      'profiles/' + b.church + '/legacy.png',
      a.user,
    ]);
    assert((await preview(c, 'church', a.church)).blockers.length > 0);
    await reject(c, 'DELETE FROM churches WHERE id=$1', [a.church], /blockers/);
  }));
test('one statement deletes multiple complete account scopes without authorizing another church', () =>
  run(async (c) => {
    const a = await fixture(c),
      b = await fixture(c),
      other = await fixture(c);
    await c.query('DELETE FROM churches WHERE id=ANY($1)', [[a.church, b.church]]);
    await gone(c, a);
    await gone(c, b);
    const state = (
      await c.query(
        'SELECT belivrhq_deletion_church_context($1) a,belivrhq_deletion_church_context($2) b,belivrhq_deletion_church_context($3) other',
        [a.church, b.church, other.church],
      )
    ).rows[0];
    assert.deepEqual(state, { a: true, b: true, other: false });
    assert.equal(
      (await c.query('SELECT count(*)::int n FROM churches WHERE id=$1', [other.church])).rows[0].n,
      1,
    );
  }));

test('deletion freeze disables member card schedules as well as subscription mandates', () =>
  run(async (c) => {
    const f = await fixture(c);
    await c.query('UPDATE recurring_giving SET is_active=true WHERE church_id=$1', [f.church]);
    await start(c, 'church', f.church);
    assert.equal(
      (
        await c.query(
          'SELECT count(*)::int n FROM recurring_giving WHERE church_id=$1 AND is_active',
          [f.church],
        )
      ).rows[0].n,
      0,
    );
  }));

test('routine deletes preserve paid tickets and tier history; scoped account erasure still cascades', () =>
  run(async (c) => {
    const f = await fixture(c),
      other = await fixture(c);
    const event = f.rows.events.id,
      tier = f.rows.event_ticket_tiers.id;
    for (const fields of [
      'price_paid=5',
      "price_paid=0,transaction_id='payment'",
      "transaction_id=NULL,payment_reference='paid-reference'",
    ]) {
      await c.query(`UPDATE tickets SET ${fields} WHERE event_id=$1`, [event]);
      await reject(c, 'DELETE FROM events WHERE id=$1', [event], /paid tickets/);
      await reject(c, 'DELETE FROM event_ticket_tiers WHERE id=$1', [tier], /paid tickets/);
    }
    const job = await start(c, 'church', other.church);
    await reject(c, 'DELETE FROM events WHERE id=$1', [event], /paid tickets/);
    await c.query("SELECT set_config('belivrhq.deletion_job','',true)");
    await reject(c, 'DELETE FROM events WHERE id=$1', [event], /paid tickets/);
    await c.query('DELETE FROM churches WHERE id=$1', [f.church]);
    await gone(c, f);
    assert(job.id);
  }));

test('foreign UUID folder cannot claim or block the victim namespace, including legacy unrecorded uploads', () =>
  run(async (c) => {
    const attacker = await fixture(c),
      victim = await fixture(c);
    for (const recorded of [true, false]) {
      const path = `${victim.church}/${attacker.church}/${recorded ? 'recorded' : 'orphan'}.png`;
      if (recorded)
        await c.query(
          'UPDATE media_assets SET storage_bucket=$1,storage_path=$2 WHERE church_id=$3',
          ['media', path, attacker.church],
        );
      await c.query('INSERT INTO storage.objects(bucket_id,name,owner_id) VALUES($1,$2,$3)', [
        'media',
        path,
        attacker.user,
      ]);
    }
    const p = await preview(c, 'church', victim.church);
    assert.equal(p.storageObjects, 0);
    assert.deepEqual(p.blockers, []);
    const job = await start(c, 'church', victim.church);
    await c.query('SELECT belivrhq_deletion_finish($1)', [job.id]);
    assert.equal(
      (
        await c.query('SELECT count(*)::int n FROM storage.objects WHERE owner_id=$1', [
          attacker.user,
        ])
      ).rows[0].n,
      2,
    );
    assert.equal((await preview(c, 'church', attacker.church)).storageObjects, 2);
  }));
