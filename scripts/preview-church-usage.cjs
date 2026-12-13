/** Local synthetic preview only. Never imports application environment files. */
const http = require('node:http');
const path = require('node:path');
if (
  !/^postgresql:\/\/[^@]+@127\.0\.0\.1:55439\/belivrhq_usage_test$/.test(
    process.env.DATABASE_URL || '',
  )
)
  throw Error('Use the isolated usage test database');
require('ts-node').register({
  project: path.join(__dirname, '../tsconfig.json'),
  transpileOnly: true,
  compilerOptions: { module: 'commonjs' },
});
const { PrismaService } = require('../src/prisma/prisma.service');
const { UsageService } = require('../src/billing/usage.service');
const { PLAN_CAPACITIES, SUBSCRIPTION_PLANS, planFeatures } = require('../src/billing/plans');
const {
  registerVisualSession,
} = require('../../BelivrHQ-Web/test/fixtures/register-visual-session.ts');
const prisma = new PrismaService();
const usage = new UsageService(prisma);
const church = 'usage-preview';
const handlers = [];
const ctx = {
  addInitScript: async () => {},
  addCookies: async () => {},
  route: async (pattern, handler) => handlers.push({ pattern, handler }),
};
function match(pattern, url) {
  return new RegExp(
    '^' +
      pattern
        .replace(/[.+?^${}()|[\]\\]/g, '\\$&')
        .replaceAll('**', '\0')
        .replaceAll('*', '[^/]*')
        .replaceAll('\0', '.*') +
      '$',
  ).test(url);
}
function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
(async () => {
  await registerVisualSession(ctx);
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1:3108');
      if (u.pathname === '/__preview') {
        res.writeHead(200, {
          'Content-Type': 'text/html; charset=utf-8',
          'Cache-Control': 'no-store',
        });
        return res.end(
          '<!doctype html><html><head><title>BelivrHQ local quota simulation</title><style>body{margin:0;font:14px system-ui;background:#f5f7fb;color:#16221f}header{padding:14px 22px;display:flex;align-items:center;gap:14px;flex-wrap:wrap;border-bottom:1px solid #dce3e0}a,button{color:#176e5c;background:white;border:1px solid #ccd9d4;border-radius:7px;padding:9px 13px;text-decoration:none;cursor:pointer}strong{margin-right:auto}iframe{width:100%;height:calc(100vh - 105px);border:0}#result{margin:0;padding:10px 22px;min-height:20px}</style></head><body><header><strong>LOCAL SIMULATION · Fictional church</strong><a target="usage" href="/__preview/plan?plan=essentials">Essentials</a><a target="usage" href="/__preview/plan?plan=community">Community</a><a target="usage" href="/__preview/plan?plan=network">Network</a><button id="add">Try adding a member</button></header><p id="result" role="status">Switch plans to compare allowances. The church has 100 retained members, including 20 archived.</p><iframe name="usage" title="Total Usage preview" src="/settings/usage"></iframe><script>document.getElementById(\'add\').onclick=async()=>{const r=await fetch(\'/api/backend/preview/member\',{method:\'POST\'});const d=await r.json();document.getElementById(\'result\').textContent=d.success?\'Member added. Usage updated.\':d.error.message;if(d.success)document.querySelector(\'iframe\').src=\'/settings/usage\';};</script></body></html>',
        );
      }
      if (u.pathname === '/__preview/plan') {
        const plan = u.searchParams.get('plan');
        if (!['essentials', 'community', 'network'].includes(plan))
          return json(res, 400, { error: 'Invalid preview plan' });
        await prisma.$executeRaw`UPDATE platform_subscriptions SET plan=${plan}::"SubscriptionPlan" WHERE church_id=${church}`;
        res.writeHead(302, { Location: '/settings/usage' });
        return res.end();
      }
      if (u.pathname === '/api/backend/billing/usage')
        return json(res, 200, { success: true, data: await usage.status(church) });
      if (u.pathname === '/api/backend/billing/subscription') {
        const data = await usage.status(church);
        const current = data.resources;
        return json(res, 200, {
          success: true,
          data: {
            baseCurrency: 'USD',
            gatewayCurrencies: {},
            catalog: Object.entries(SUBSCRIPTION_PLANS).map(([id, p]) => ({
              id,
              ...p,
              limits: PLAN_CAPACITIES[id],
            })),
            limits: PLAN_CAPACITIES[data.plan],
            features: planFeatures(data.plan),
            usage: Object.fromEntries(
              ['members', 'staff', 'locations'].map((key) => [
                key,
                current.find((r) => r.key === key).used,
              ]),
            ),
            payments: [],
            subscription: { plan: data.plan, cycle: 'monthly', paid_until: '2027-01-01T00:00:00Z' },
            active: true,
            gateways: [],
            latestPayment: null,
          },
        });
      }
      if (u.pathname === '/api/backend/preview/member' && req.method === 'POST') {
        try {
          await prisma.$executeRaw`INSERT INTO members(id,church_id,first_name,last_name,updated_at) VALUES(${require('crypto').randomUUID()},${church},'Grace','Adeyemi',now())`;
          return json(res, 200, { success: true });
        } catch (e) {
          const error = require('../src/billing/plan-errors').subscriptionError(e);
          return json(res, error?.status || 500, { success: false, error });
        }
      }
      if (u.pathname.startsWith('/api/') || u.pathname === '/sw.js') {
        if (!['GET', 'HEAD'].includes(req.method))
          return json(res, 403, {
            success: false,
            error: { code: 'LOCAL_PREVIEW_ONLY', message: 'This preview uses fictional records.' },
          });
        const url = 'http://127.0.0.1:3107' + req.url;
        let done = false;
        async function run(i) {
          for (; i >= 0; i--) {
            const entry = handlers[i];
            if (!match(entry.pattern, url)) continue;
            const route = {
              request: () => ({
                url: () => url,
                method: () => req.method,
                postDataJSON: () => null,
                headers: () => req.headers,
              }),
              fulfill: async (o) => {
                done = true;
                if (o.json) return json(res, o.status || 200, o.json);
                res.writeHead(o.status || 200, { 'Content-Type': o.contentType || 'text/plain' });
                res.end(o.body || '');
              },
              fallback: () => run(i - 1),
              abort: async () => {
                done = true;
                res.writeHead(204);
                res.end();
              },
            };
            await entry.handler(route);
            return;
          }
        }
        await run(handlers.length - 1);
        if (!done)
          json(
            res,
            200,
            u.pathname === '/api/session' ? { hasSession: true } : { success: true, data: [] },
          );
        return;
      }
      const upstream = http.request(
        {
          hostname: '127.0.0.1',
          port: 3107,
          path: req.url,
          method: req.method,
          headers: {
            ...req.headers,
            host: '127.0.0.1:3107',
            cookie: 'belivrhq_token=local-synthetic-preview',
          },
        },
        (up) => {
          res.writeHead(up.statusCode, {
            ...up.headers,
            'set-cookie': 'belivrhq_token=local-synthetic-preview; Path=/; SameSite=Lax',
          });
          up.pipe(res);
        },
      );
      upstream.on('error', () => {
        res.writeHead(502);
        res.end('Local preview unavailable');
      });
      req.pipe(upstream);
    } catch (e) {
      console.error(e.message);
      json(res, 500, { error: 'Local preview failed' });
    }
  });
  server.on('upgrade', (req, socket, head) => {
    const upstream = require('node:net').connect(3107, '127.0.0.1', () => {
      upstream.write(
        `${req.method} ${req.url} HTTP/1.1\r\n` +
          Object.entries({ ...req.headers, host: '127.0.0.1:3107' })
            .map(([k, v]) => `${k}: ${v}`)
            .join('\r\n') +
          '\r\n\r\n',
      );
      if (head.length) upstream.write(head);
      socket.pipe(upstream).pipe(socket);
    });
    upstream.on('error', () => socket.destroy());
    socket.on('error', () => upstream.destroy());
  });
  server.listen(3108, '127.0.0.1', () =>
    console.log('Synthetic Total Usage preview: http://127.0.0.1:3108/__preview'),
  );
})();
