const { randomUUID } = require('crypto');
module.exports = async function fixture(c) {
  const cols = (
    await c.query(
      `SELECT table_name,column_name,data_type,udt_name,column_default,is_nullable FROM information_schema.columns WHERE table_schema='public' ORDER BY ordinal_position`,
    )
  ).rows;
  const fks = (
    await c.query(
      `SELECT k.conrelid::regclass::text AS child,k.confrelid::regclass::text AS parent,ca.attname AS ck,pa.attname AS pk FROM pg_constraint k JOIN pg_attribute ca ON ca.attrelid=k.conrelid AND ca.attnum=k.conkey[1] JOIN pg_attribute pa ON pa.attrelid=k.confrelid AND pa.attnum=k.confkey[1] WHERE k.contype='f' AND k.connamespace='public'::regnamespace AND array_length(k.conkey,1)=1`,
    )
  ).rows.map((r) => ({
    ...r,
    child: r.child.replace('public.', ''),
    parent: r.parent.replace('public.', ''),
  }));
  const enums = (
    await c.query(
      `SELECT t.typname,array_agg(e.enumlabel::text ORDER BY e.enumsortorder) AS labels FROM pg_type t JOIN pg_enum e ON e.enumtypid=t.oid GROUP BY t.typname`,
    )
  ).rows;
  const values = Object.fromEntries(enums.map((x) => [x.typname, x.labels]));
  const rootId = randomUUID(),
    userId = randomUUID(),
    rows = {},
    busy = new Set();
  await c.query('INSERT INTO auth.users(id,email) VALUES($1,$2)', [
    userId,
    userId + '@example.invalid',
  ]);
  async function seed(table) {
    if (rows[table]) return rows[table];
    if (busy.has(table)) throw new Error('cycle ' + table);
    busy.add(table);
    let row = {};
    const columns = cols.filter((x) => x.table_name === table);
    for (const col of columns) {
      const k = col.column_name;
      let v;
      const special = {
        'company_email_notifications.kind': 'welcome',
        'integration_accounts.provider': 'resend',
        'integration_channels.channel': 'email',
        'integration_channels.mode': 'disabled',
        'subscription_payments.currency': 'USD',
        'billing_mandates.currency': 'USD',
        'intake_links.kind': 'members',
        'intake_submissions.kind': 'members',
      };
      if (table + '.' + k in special) {
        row[k] = special[table + '.' + k];
        continue;
      }
      if (k === 'church_id') v = rootId;
      else if (k === 'user_id') v = userId;
      else if (table === 'churches' && k === 'id') v = rootId;
      else if (table === 'platform_subscriptions' && k === 'plan') v = 'network';
      else if (table === 'platform_subscriptions' && k === 'paid_until') v = new Date('2030-01-01');
      else if (table === 'subscription_payments' && k === 'status') v = 'success';
      else if (table === 'subscription_payments' && k === 'checkout_closed_at') v = new Date();
      else if (table === 'church_upload_reservations' && k === 'expires_at')
        v = new Date('2020-01-01');
      else if (['attendance', 'attendance_sessions'].includes(table) && k === 'service_id')
        v = (await seed('services')).id;
      else if (k === 'member_id') v = (await seed('members')).id;
      else if (col.is_nullable === 'YES') continue;
      else {
        const fk = fks.find((x) => x.child === table && x.ck === k);
        if (fk) {
          v = (await seed(fk.parent))[fk.pk];
        } else if (col.column_default !== null) continue;
        else if (col.udt_name in values) v = values[col.udt_name][0];
        else if (col.data_type === 'ARRAY') v = [];
        else if (['json', 'jsonb'].includes(col.data_type)) v = JSON.stringify({});
        else if (col.data_type.includes('timestamp') || col.data_type === 'date') v = new Date();
        else if (col.data_type === 'boolean') v = false;
        else if (
          ['integer', 'bigint', 'smallint', 'numeric', 'double precision', 'real'].includes(
            col.data_type,
          )
        )
          v = 1;
        else v = randomUUID();
      }
      row[k] = v;
    }
    const keys = Object.keys(row);
    try {
      const result = await c.query(
        `INSERT INTO public."${table}"(${keys.map((x) => '"' + x + '"').join(',')}) VALUES(${keys.map((_, i) => '$' + (i + 1)).join(',')}) RETURNING *`,
        Object.values(row),
      );
      rows[table] = result.rows[0];
    } catch (e) {
      throw new Error(table + ': ' + e.message);
    }
    busy.delete(table);
    return rows[table];
  }
  await seed('churches');
  await seed('platform_subscriptions');
  const scope = (
    await c.query(`SELECT public.belivrhq_deletion_scope('church',$1) AS scope`, [rootId])
  ).rows[0].scope;
  for (const name of Object.keys(scope).sort())
    if (name.startsWith('public.') && name !== 'public.churches') await seed(name.slice(7));
  // Include the one-to-one personal membership links and optional actor references.
  await c.query('UPDATE profiles SET member_id=$1 WHERE user_id=$2', [rows.members.id, userId]);
  for (const table of ['sermon_bookmarks', 'department_members', 'cell_group_members'])
    if (rows[table])
      await c.query(`UPDATE ${table} SET member_id=$1 WHERE id=$2`, [
        rows.members.id,
        rows[table].id,
      ]);
  await c.query('UPDATE media_assets SET uploaded_by_user_id=$1 WHERE church_id=$2', [
    userId,
    rootId,
  ]);
  await c.query('UPDATE audit_logs SET user_id=$1 WHERE church_id=$2', [userId, rootId]);
  await c.query('INSERT INTO auth.sessions(id,user_id) VALUES($1,$2)', [randomUUID(), userId]);
  await c.query('INSERT INTO auth.identities(id,user_id,secret_token) VALUES($1,$2,$3)', [
    randomUUID(),
    userId,
    'never-preview-this',
  ]);
  await c.query('INSERT INTO auth.refresh_tokens(id,user_id,token) VALUES($1,$2,$3)', [
    Date.now(),
    userId,
    'never-preview-this',
  ]);
  return { church: rootId, user: userId, rows, seed, scope };
};
