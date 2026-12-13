/** Local fictional registration demo. No environment files or real providers are used. */
const http = require('node:http');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
if (
  !/^postgresql:\/\/[^@]+@127\.0\.0\.1:55439\/belivrhq_usage_verified_test$/.test(
    process.env.DATABASE_URL || '',
  )
)
  throw Error('Use only the isolated localhost test database');
require('ts-node').register({
  project: path.join(__dirname, '../tsconfig.json'),
  transpileOnly: true,
  compilerOptions: { module: 'commonjs' },
});
const { PrismaService } = require('../src/prisma/prisma.service');
const { ConfigService } = require('@nestjs/config');
const { BillingService } = require('../src/billing/billing.service');
const { UsageService } = require('../src/billing/usage.service');
const { AutomaticRenewalService } = require('../src/billing/automatic-renewal.service');
const {
  registerVisualSession,
} = require('../../BelivrHQ-Web/test/fixtures/register-visual-session.ts');
const { mockBotChallenges } = require('../../BelivrHQ-Web/test/fixtures/bot-protection.ts');
const prisma = new PrismaService(),
  usage = new UsageService(prisma),
  handlers = [];
const ctx = {
  addInitScript: async () => {},
  addCookies: async () => {},
  route: async (pattern, handler) => handlers.push({ pattern, handler }),
};
let church,
  authenticated = false,
  counter = 5000,
  lastRef;
const quotes = new Map(),
  verified = new Map();
const config = new ConfigService({
  WEB_URL: 'http://127.0.0.1:3110',
  NODE_ENV: 'test',
  SUBSCRIPTION_AUTORENEW_ENABLED: 'true',
  FLUTTERWAVE_NOAUTH_APPROVED: 'true',
  INTEGRATIONS_ENCRYPTION_KEY: 'ab'.repeat(32),
});
const provider = {
  name: 'flutterwave',
  isConfigured: () => true,
  initializeTransaction: async (email, amount, ref) => ({
    authorizationUrl: `https://checkout.flutterwave.com/local-fictional?reference=${ref}`,
    reference: ref,
  }),
  verifyTransaction: async (ref) => verified.get(ref),
  refundVerification: async () => ({ id: String(++counter), state: 'completed' }),
  verificationRefundStatus: async () => ({ status: 'completed', amount: 1, tx_id: counter }),
  chargeSavedCard: async (input) => {
    verified.set(input.reference, {
      ...input,
      customerEmail: input.email,
      status: 'success',
      channel: 'card',
      paidAt: new Date().toISOString(),
      providerTransactionId: String(++counter),
    });
  },
};
const pricing = {
  exchange: async (currency) => ({
    rate: currency === 'NGN' ? 1500 : 1,
    updatedAt: new Date().toISOString(),
  }),
  assertGatewayCurrency: () => {},
  gatewayCurrencies: () => ['USD', 'NGN'],
  saveQuote: async (_church, value) => {
    const key = 'BHQQUOTE_' + randomUUID().replaceAll('-', '');
    quotes.set(key, value);
    return key;
  },
  getQuote: async (_church, key) => quotes.get(key),
};
const billing = new BillingService(prisma, config, {}, provider, pricing, {
  enqueueSubscription: async () => undefined,
  dispatch: async () => {},
});
const worker = new AutomaticRenewalService(prisma, config, provider, billing);
function json(res, status, data) {
  res.writeHead(status, { 'Content-Type': 'application/json', 'Cache-Control': 'no-store' });
  res.end(JSON.stringify(data));
}
function html(res, body) {
  res.writeHead(200, { 'Content-Type': 'text/html; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}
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
async function reset() {
  church = randomUUID();
  authenticated = false;
  lastRef = null;
  await prisma.church.create({
    data: { id: church, name: 'Grace Community Church', email: 'grace@example.test' },
  });
  await prisma.platformSubscription.create({
    data: { church_id: church, plan: 'essentials', cycle: 'monthly' },
  });
}
const style =
  '<style>body{font:16px system-ui;background:#f7f8f7;color:#17231f;margin:0}header{padding:12px 20px;display:flex;gap:10px;align-items:center;flex-wrap:wrap;border-bottom:1px solid #ccd9d4}a,button{padding:9px 12px;border:1px solid #cad7d1;border-radius:7px;background:white;color:#166955;cursor:pointer;text-decoration:none}main{max-width:560px;margin:8vh auto;padding:32px;background:white;border:1px solid #dae2dd;border-radius:18px}iframe{width:100%;height:calc(100vh - 92px);border:0}small{display:block;margin-top:10px}</style>';
(async () => {
  await reset();
  await registerVisualSession(ctx);
  await mockBotChallenges(ctx);
  const server = http.createServer(async (req, res) => {
    try {
      const u = new URL(req.url, 'http://127.0.0.1:3110');
      let body = {};
      if (!['GET', 'HEAD'].includes(req.method)) {
        let raw = '';
        for await (const chunk of req) {
          raw += chunk;
          if (raw.length > 100000) throw Error('Body too large');
        }
        body = raw ? JSON.parse(raw) : {};
      }
      if (u.pathname === '/__demo')
        return html(
          res,
          '<!doctype html><title>BelivrHQ registration local simulation</title>' +
            style +
            '<header><strong>LOCAL SIMULATION · Fictional cards · No real payments</strong><a href="/__demo/reset" target="demo">New registration</a><a href="/__demo/checkout" target="demo">Card checkout</a><a href="/__demo/card" target="demo">Simulate card setup</a><a href="/__demo/billing" target="demo">Admin billing</a><button id="renew">Simulate renewal due</button></header><iframe name="demo" title="Registration and billing preview" src="/register"></iframe><script>document.querySelector("#renew").onclick=async()=>{const r=await fetch("/__demo/renew",{method:"POST"});if(r.ok)document.querySelector("iframe").src="/__demo/billing";else alert((await r.json()).error.message);};</script>',
        );
      if (u.pathname === '/__demo/reset') {
        await reset();
        res.writeHead(302, { Location: '/register' });
        return res.end();
      }
      if (u.pathname === '/__demo/checkout') {
        authenticated = false;
        res.writeHead(302, { Location: '/subscription' });
        return res.end();
      }
      if (u.pathname === '/__demo/billing') {
        authenticated = true;
        res.writeHead(302, { Location: '/settings/billing' });
        return res.end();
      }
      if (u.pathname === '/__demo/card') {
        let ref = u.searchParams.get('reference') || lastRef;
        if (!ref) {
          const dto = {
            plan: 'essentials',
            cycle: 'monthly',
            currency: 'USD',
            gateway: 'flutterwave',
            autoRenew: true,
            recurringConsentVersion: '2026-12-13',
          };
          const quote = await billing.quote(church, dto);
          const checkout = await billing.checkout(church, 'grace@example.test', {
            ...dto,
            quoteId: quote.quoteId,
            callbackOrigin: 'http://127.0.0.1:3110',
          });
          ref = checkout.reference;
          lastRef = ref;
        }
        const payment = await prisma.subscriptionPayment.findUniqueOrThrow({
          where: { reference: ref },
        });
        if (payment.church_id !== church) throw Error('Wrong demo church');
        return html(
          res,
          '<!doctype html><title>Simulated card verification</title>' +
            style +
            `<main><h1>Simulated Flutterwave card verification</h1><p>LOCAL TEST ONLY · No real card details or payments.</p><p>Amount: <b>${payment.currency} ${payment.amount}</b></p><p>Fictional card: Visa •••• 4242 · 12/30</p><p>${payment.intent === 'card_verification' ? 'This verification amount is fully refunded. Your one free Essentials month starts after verification.' : 'This payment starts your selected paid subscription.'}</p><button id="verify">Simulate verified test card</button><small role="status"></small></main><script>document.querySelector('#verify').onclick=async()=>{const r=await fetch('/__demo/verify',{method:'POST',headers:{'Content-Type':'application/json'},body:JSON.stringify({reference:'${ref}'})});if(r.ok)location.href='/subscription?tx_ref=${ref}&payment_window=1';else document.querySelector('small').textContent=(await r.json()).error.message;};</script>`,
        );
      }
      if (u.pathname === '/__demo/verify' && req.method === 'POST') {
        const p = await prisma.subscriptionPayment.findUniqueOrThrow({
          where: { reference: body.reference },
        });
        if (p.church_id !== church) throw Error('Wrong demo church');
        verified.set(p.reference, {
          reference: p.reference,
          currency: p.currency,
          amount: p.amount,
          status: 'success',
          channel: 'card',
          customerEmail: p.billing_email,
          paidAt: new Date().toISOString(),
          providerTransactionId: String(++counter),
          card: { token: 'fictional-' + church, brand: 'VISA', last4: '4242', expiry: '12/30' },
        });
        return json(res, 200, { success: true, data: await billing.verify(church, p.reference) });
      }
      if (u.pathname === '/__demo/renew' && req.method === 'POST') {
        const m = await prisma.billingMandate.findUnique({ where: { church_id: church } });
        if (!m?.enabled)
          return json(res, 409, {
            error: { message: 'Automatic renewal is off. No payment was dispatched.' },
          });
        const due = new Date(Date.now() - 1000);
        const s = await prisma.platformSubscription.findUniqueOrThrow({
          where: { church_id: church },
        });
        const grants = s.access_grants.grants.map((g) => ({ ...g, end: due.toISOString() }));
        await prisma.platformSubscription.update({
          where: { church_id: church },
          data: { paid_until: due, access_grants: { grants } },
        });
        await prisma.billingMandate.update({
          where: { church_id: church },
          data: { next_charge_at: due },
        });
        await worker.charge(church);
        return json(res, 200, { success: true, data: await billing.status(church) });
      }
      if (u.pathname === '/api/backend/auth/session')
        return json(res, 200, {
          success: true,
          data: { userId: 'user-a', email: 'grace@example.test' },
        });
      if (u.pathname === '/api/backend/pricing/subscriptions') {
        const currency = u.searchParams.get('currency') || 'USD';
        const rate = currency === 'NGN' ? 1500 : 1;
        const { SUBSCRIPTION_PLANS } = require('../src/billing/plans');
        return json(res, 200, {
          success: true,
          data: {
            currency,
            rateUpdatedAt: new Date().toISOString(),
            plans: Object.entries(SUBSCRIPTION_PLANS).map(([id, p]) => ({
              id,
              monthly: p.monthly * rate,
              annual: p.annual * rate,
            })),
          },
        });
      }
      if (u.pathname === '/api/session') return json(res, 200, { hasSession: authenticated });
      if (u.pathname === '/api/registration-checkout') return json(res, 200, { success: true });
      if (u.pathname === '/api/backend/auth/register') {
        await prisma.church.update({
          where: { id: church },
          data: { name: body.churchName || 'Grace Community Church' },
        });
        return json(res, 201, {
          success: true,
          data: {
            userId: 'fictional-user',
            profileId: 'fictional-profile',
            email: body.email,
            churchId: church,
            churchName: body.churchName,
            role: 'church_admin',
            sessionEstablished: false,
          },
        });
      }
      const route = u.pathname
        .replace('/api/backend/billing/registration/', '/billing/')
        .replace('/api/backend/billing/', '/billing/');
      if (route.startsWith('/billing/')) {
        let data;
        if (route === '/billing/subscription')
          data = {
            ...(await billing.status(church)),
            ...(authenticated ? {} : { registrationChurchId: church }),
          };
        else if (route === '/billing/usage') data = await usage.status(church);
        else if (route === '/billing/quote') data = await billing.quote(church, body);
        else if (route === '/billing/checkout') {
          data = await billing.checkout(church, 'grace@example.test', {
            ...body,
            callbackOrigin: 'http://127.0.0.1:3110',
          });
          lastRef = data.reference;
        } else if (route === '/billing/verify') data = await billing.verify(church, body.reference);
        else if (route === '/billing/renewal/cancel')
          data = await billing.cancelAutomaticRenewal(church, 'fictional-admin');
        else if (route === '/billing/checkout/close')
          data = await billing.closeCheckout(church, body.reference);
        else return json(res, 404, { error: { message: 'Local demo route unavailable' } });
        return json(res, 200, { success: true, data });
      }
      if (u.pathname.startsWith('/api/') || u.pathname === '/sw.js') {
        let done = false;
        const url = 'http://127.0.0.1:3109' + req.url;
        async function run(i) {
          for (; i >= 0; i--) {
            const entry = handlers[i];
            if (!match(entry.pattern, url)) continue;
            await entry.handler({
              request: () => ({
                url: () => url,
                method: () => req.method,
                postDataJSON: () => body,
                headers: () => req.headers,
              }),
              fulfill: async (o) => {
                done = true;
                if (o.json) return json(res, o.status || 200, o.json);
                res.writeHead(o.status || 200, {
                  'Content-Type': o.contentType || 'text/plain',
                  ...o.headers,
                });
                res.end(o.body || '');
              },
              fallback: () => run(i - 1),
              abort: async () => {
                done = true;
                res.writeHead(204);
                res.end();
              },
            });
            return;
          }
        }
        if (['GET', 'HEAD'].includes(req.method)) await run(handlers.length - 1);
        if (!done)
          return json(res, 403, {
            success: false,
            error: { message: 'This local simulation blocks unlisted API actions.' },
          });
        return;
      }
      const up = http.request(
        {
          hostname: '127.0.0.1',
          port: 3109,
          path: req.url,
          method: req.method,
          headers: {
            ...req.headers,
            host: '127.0.0.1:3109',
            cookie: authenticated ? 'belivrhq_token=local-synthetic-preview' : '',
          },
        },
        (r) => {
          res.writeHead(r.statusCode, {
            ...r.headers,
            'set-cookie': `belivrhq_token=${authenticated ? 'local-synthetic-preview' : ''}; Path=/; SameSite=Lax`,
          });
          r.pipe(res);
        },
      );
      up.on('error', () => {
        res.writeHead(502);
        res.end('Local app unavailable');
      });
      up.end();
    } catch (e) {
      json(res, e.getStatus?.() || 500, { success: false, error: { message: e.message } });
    }
  });
  server.on('upgrade', (req, socket, head) => {
    const up = require('node:net').connect(3109, '127.0.0.1', () => {
      up.write(
        `${req.method} ${req.url} HTTP/1.1\r\n` +
          Object.entries({ ...req.headers, host: '127.0.0.1:3109' })
            .map(([k, v]) => `${k}: ${v}`)
            .join('\r\n') +
          '\r\n\r\n',
      );
      if (head.length) up.write(head);
      socket.pipe(up).pipe(socket);
    });
    up.on('error', () => socket.destroy());
    socket.on('error', () => up.destroy());
  });
  server.listen(3110, '127.0.0.1', () =>
    console.log('Local fictional registration: http://127.0.0.1:3110/__demo'),
  );
})();
