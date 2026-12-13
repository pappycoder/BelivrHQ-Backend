import { Pool } from 'pg';
import { randomUUID } from 'crypto';
import catalog from '../../src/billing/usage-catalog.json';

// Real PostgreSQL triggers, not mocked count-and-create calls. e2e-env rejects hosted DBs.
describe('Church-wide retained-record and monthly quotas', () => {
  const pool = new Pool({ connectionString: process.env.DATABASE_URL, max: 5 });
  const ids: string[] = [];
  const columns = new Map<
    string,
    {
      column_name: string;
      data_type: string;
      udt_name: string;
      column_default: string | null;
      is_nullable: string;
    }[]
  >();
  async function church() {
    const id = randomUUID();
    ids.push(id);
    await pool.query('INSERT INTO churches(id,name,updated_at) VALUES($1,$1,now())', [id]);
    await pool.query(
      "INSERT INTO platform_subscriptions(church_id,plan,cycle,paid_until,period_started_at,enterprise_limits) VALUES($1,'enterprise','annual',now()+interval '1 year',date_trunc('month',now()),$2)",
      [id, JSON.stringify(Object.fromEntries(catalog.map((r) => [r.key, -1])))],
    );
    return id;
  }
  async function create(
    table: string,
    churchId: string,
    overrides: Record<string, unknown> = {},
  ): Promise<string> {
    if (!columns.has(table))
      columns.set(
        table,
        (
          await pool.query(
            "SELECT column_name,data_type,udt_name,column_default,is_nullable FROM information_schema.columns WHERE table_schema='public' AND table_name=$1 ORDER BY ordinal_position",
            [table],
          )
        ).rows,
      );
    const cols = columns.get(table)!;
    const data: Record<string, unknown> = { id: randomUUID() };
    if (cols.some((c) => c.column_name === 'church_id')) data.church_id = churchId;
    const fks = (
      await pool.query(
        `SELECT a.attname AS col,ft.relname AS target FROM pg_constraint c JOIN pg_class t ON t.oid=c.conrelid JOIN pg_class ft ON ft.oid=c.confrelid JOIN pg_attribute a ON a.attrelid=t.oid AND a.attnum=c.conkey[1] WHERE c.contype='f' AND t.relname=$1`,
        [table],
      )
    ).rows as { col: string; target: string }[];
    for (const col of cols) {
      const key = col.column_name;
      if (key in data || key in overrides || col.is_nullable === 'YES' || col.column_default)
        continue;
      const fk = fks.find((f) => f.col === key);
      if (fk) {
        data[key] = await create(fk.target, churchId);
        continue;
      }
      if (col.data_type === 'USER-DEFINED')
        data[key] = (
          await pool.query(
            'SELECT enumlabel FROM pg_enum WHERE enumtypid=$1::regtype ORDER BY enumsortorder LIMIT 1',
            ['"' + col.udt_name + '"'],
          )
        ).rows[0].enumlabel;
      else if (col.data_type === 'ARRAY') data[key] = [];
      else if (col.data_type.includes('timestamp') || col.data_type === 'date')
        data[key] = new Date();
      else if (['integer', 'bigint', 'double precision', 'numeric'].includes(col.data_type))
        data[key] = 1;
      else if (col.data_type === 'boolean') data[key] = true;
      else if (col.data_type === 'jsonb') data[key] = '{}';
      else data[key] = randomUUID();
    }
    if (table === 'webhook_deliveries')
      data.subscription_id = await create('webhook_subscriptions', churchId);
    if (table === 'intake_links' || table === 'intake_submissions') data.kind = 'members';
    if (table === 'profiles')
      Object.assign(data, { role: ['secretary'], email: `${data.id}@example.test` });
    if (table === 'tickets') data.price_paid = 1;
    if (table === 'messages')
      Object.assign(data, { channel: 'email', direction: 'outbound', status: 'pending' });
    if (table === 'media_assets') Object.assign(data, { folder: 'churches', size_bytes: 1 });
    Object.assign(data, overrides);
    const keys = Object.keys(data);
    await pool.query(
      `INSERT INTO "${table}"(${keys.map((k) => `"${k}"`).join(',')}) VALUES(${keys.map((_, i) => `$${i + 1}`).join(',')})`,
      keys.map((k) => data[k]),
    );
    return String(data.id);
  }
  async function allowance(churchId: string, key: string, n: number) {
    await pool.query(
      'UPDATE platform_subscriptions SET enterprise_limits=jsonb_set(enterprise_limits,ARRAY[$2]::text[],to_jsonb($3::bigint)) WHERE church_id=$1',
      [churchId, key, n],
    );
  }
  async function used(churchId: string, key: string) {
    return Number(
      (await pool.query('SELECT belivrhq_usage_count($1,$2) n', [churchId, key])).rows[0].n,
    );
  }
  afterAll(async () => {
    await pool.end();
  }); // Synthetic fixtures remain only in the disposable test DB.

  it.each(catalog)('matches the catalogue for $key across all published plans', async (item) => {
    const id = await church();
    for (const plan of ['essentials', 'community', 'network'] as const) {
      await pool.query(
        'UPDATE platform_subscriptions SET plan=$2::"SubscriptionPlan" WHERE church_id=$1',
        [id, plan],
      );
      expect(
        Number(
          (await pool.query('SELECT belivrhq_usage_limit($1,$2) n', [id, item.key])).rows[0].n,
        ),
      ).toBe(item.limits[plan]);
    }
  });
  const metered = catalog.filter(
    (item) =>
      item.kind !== 'per_record' &&
      item.key !== 'attendance' &&
      item.key !== 'giving_transactions' &&
      item.key !== 'sms_sends' &&
      item.key !== 'whatsapp_sends' &&
      item.key !== 'media_entries',
  );
  it.each(metered)('enforces the last slot, including archives, for $key', async (item) => {
    const id = await church();
    // Dependencies are unlimited; isolate the resource under test with an Enterprise agreement.
    await allowance(id, item.key, 1);
    const first = await create(item.table, id);
    expect(await used(id, item.key)).toBe(1);
    await expect(create(item.table, id)).rejects.toThrow(`PLAN_LIMIT_REACHED:${item.key}`);
    const archived = columns.get(item.table)!.some((c) => c.column_name === 'archived_at');
    if (archived) {
      await pool.query(`UPDATE "${item.table}" SET archived_at=now() WHERE id=$1`, [first]);
      expect(await used(id, item.key)).toBe(1);
      await expect(create(item.table, id)).rejects.toThrow(`PLAN_LIMIT_REACHED:${item.key}`);
      await pool.query(`UPDATE "${item.table}" SET archived_at=NULL WHERE id=$1`, [first]);
      expect(await used(id, item.key)).toBe(1);
    }
    if (item.kind === 'monthly') {
      await pool.query(`DELETE FROM "${item.table}" WHERE id=$1`, [first]);
      expect(await used(id, item.key)).toBe(1);
      await expect(create(item.table, id)).rejects.toThrow(`PLAN_LIMIT_REACHED:${item.key}`);
    }
  });
  it('does not consume another email allowance when reading or trashing an existing recipient copy', async () => {
    const id = await church();
    const recipient = await create('email_recipients', id);
    expect(await used(id, 'email_sends')).toBe(1);
    await allowance(id, 'email_sends', 0);
    await pool.query('UPDATE email_recipients SET read_at=now(),deleted_at=now() WHERE id=$1', [
      recipient,
    ]);
    expect(await used(id, 'email_sends')).toBe(1);
  });

  it('Network accepts records beyond all of its previous member, staff and location caps', async () => {
    const id = await church();
    await pool.query("UPDATE platform_subscriptions SET plan='network' WHERE church_id=$1", [id]);
    await pool.query(
      "INSERT INTO members(id,church_id,first_name,last_name,updated_at) SELECT $1||n,$1,'Grace','Adeyemi',now() FROM generate_series(1,1501)n",
      [id],
    );
    for (let n = 0; n < 16; n++) await create('profiles', id);
    for (let n = 0; n < 4; n++) await create('branches', id);
    expect(await used(id, 'members')).toBe(1501);
    expect(await used(id, 'staff')).toBe(16);
    expect(await used(id, 'locations')).toBe(4);
    expect(
      Number((await pool.query("SELECT belivrhq_usage_limit($1,'storage') n", [id])).rows[0].n),
    ).toBe(5000000000);
  });

  it('admits exactly one simultaneous entry at the final slot and isolates churches', async () => {
    const id = await church();
    await allowance(id, 'members', 1);
    const result = await Promise.allSettled([create('members', id), create('members', id)]);
    expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await used(id, 'members')).toBe(1);
    const other = await church();
    await create('members', other);
    expect(await used(other, 'members')).toBe(1);
  });
  it('rolls back an oversized batch entirely', async () => {
    const id = await church();
    await allowance(id, 'members', 1);
    await expect(
      pool.query(
        "INSERT INTO members(id,church_id,first_name,last_name,updated_at) SELECT $1||n,$1,'Grace','Adeyemi',now() FROM generate_series(1,2) n",
        [id],
      ),
    ).rejects.toThrow('PLAN_LIMIT_REACHED:members');
    expect(await used(id, 'members')).toBe(0);
  });
  it('enforces fields per form without blocking unrelated edits at capacity', async () => {
    const id = await church();
    await allowance(id, 'form_fields', 1);
    const form = await create('forms', id, { fields: JSON.stringify([{ key: 'name' }]) });
    await pool.query('UPDATE forms SET title=$2 WHERE id=$1', [form, 'Updated title']);
    await expect(
      pool.query('UPDATE forms SET fields=$2::jsonb WHERE id=$1', [
        form,
        JSON.stringify([{ key: 'name' }, { key: 'phone' }]),
      ]),
    ).rejects.toThrow('PLAN_LIMIT_REACHED:form_fields');
  });
  it('reserves concurrent physical uploads and releases capacity only when reservation is removed', async () => {
    const id = await church();
    await allowance(id, 'storage', 100);
    const reserve = () =>
      pool.query(
        "INSERT INTO church_upload_reservations(id,church_id,bytes,bucket,path,expires_at) VALUES($1,$2,60,'test','test',now()+interval '3 hours')",
        [randomUUID(), id],
      );
    const result = await Promise.allSettled([reserve(), reserve()]);
    expect(result.filter((r) => r.status === 'fulfilled')).toHaveLength(1);
    expect(await used(id, 'storage')).toBe(60);
    await pool.query('DELETE FROM church_upload_reservations WHERE church_id=$1', [id]);
    expect(await used(id, 'storage')).toBe(0);
  });
  it('retains direct upload capacity across publication and deletion until the signed URL expires', async () => {
    const id = await church();
    await allowance(id, 'storage', 100);
    const assetId = randomUUID();
    await pool.query(
      "INSERT INTO church_upload_reservations(id,church_id,bytes,bucket,path,expires_at) VALUES($1,$2,60,'test','test',now()+interval '3 hours')",
      [assetId, id],
    );
    await create('media_assets', id, { id: assetId, size_bytes: 20 });
    expect(await used(id, 'storage')).toBe(60);
    await pool.query('DELETE FROM media_assets WHERE id=$1', [assetId]);
    expect(await used(id, 'storage')).toBe(60);
    await expect(
      pool.query(
        "INSERT INTO church_upload_reservations(id,church_id,bytes,bucket,path,expires_at) VALUES($1,$2,60,'test','test2',now()+interval '3 hours')",
        [randomUUID(), id],
      ),
    ).rejects.toThrow('PLAN_LIMIT_REACHED:storage');
    await create('media_assets', id, { id: assetId, size_bytes: 20 });
    await pool.query('DELETE FROM church_upload_reservations WHERE id=$1', [assetId]);
    expect(await used(id, 'storage')).toBe(20);
  });
  it('does not double count retries, refund monthly deletes, or reset usage on upgrade', async () => {
    const id = await church();
    await allowance(id, 'email_sends', 1);
    const message = await create('messages', id);
    await pool.query("UPDATE messages SET status='sent' WHERE id=$1", [message]);
    expect(await used(id, 'email_sends')).toBe(1);
    await pool.query(
      "UPDATE platform_subscriptions SET plan='network',period_started_at=now() WHERE church_id=$1",
      [id],
    );
    expect(await used(id, 'email_sends')).toBe(1);
    await pool.query('DELETE FROM messages WHERE id=$1', [message]);
    expect(await used(id, 'email_sends')).toBe(1);
  });
  it('clamps monthly windows independently of annual billing and preserves the original anchor', async () => {
    const id = await church();
    await pool.query(
      "INSERT INTO church_usage_anchors(church_id,anchor) VALUES($1,'2026-01-31 09:00:00') ON CONFLICT(church_id) DO UPDATE SET anchor=excluded.anchor",
      [id],
    );
    const period = (
      await pool.query(
        "SELECT start_at AT TIME ZONE 'UTC' AS start_at,end_at AT TIME ZONE 'UTC' AS end_at FROM belivrhq_usage_period($1,'2026-02-28 10:00:00')",
        [id],
      )
    ).rows[0];
    expect(period.start_at.toISOString()).toBe('2026-02-28T09:00:00.000Z');
    expect(period.end_at.toISOString()).toBe('2026-03-31T09:00:00.000Z');
  });
});
