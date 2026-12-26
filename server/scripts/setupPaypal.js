// One-time PayPal setup for Wander/Work (routes/paypalRoutes.js): the Pro and
// Premium plans at the prices on the Plans page, and the webhook. Safe to run again.
//
//   PAYPAL_MODE=sandbox PAYPAL_CLIENT_ID=... PAYPAL_CLIENT_SECRET=... API_ORIGIN=https://... node scripts/setupPaypal.js
//
// Without PAYPAL_MODE=sandbox it needs --live. It prints the values for
// the server's environment settings on Render.
const { paypal } = require('../utils/paypal');
const PLANS = [{ name: 'Wander/Work Pro', cents: 1900 }, { name: 'Wander/Work Premium', cents: 4900 }];

const EVENTS = ['CHECKOUT.ORDER.APPROVED', 'PAYMENT.CAPTURE.COMPLETED', 'PAYMENT.SALE.COMPLETED', ...['ACTIVATED', 'UPDATED', 'CANCELLED', 'EXPIRED', 'SUSPENDED', 'PAYMENT.FAILED'].map((e) => `BILLING.SUBSCRIPTION.${e}`)];

async function all(path, field) {
  const found = [];
  for (let page = 1; page <= 50; page++) {
    const data = await paypal('GET', `${path}${path.includes('?') ? '&' : '?'}page_size=20&page=${page}`);
    found.push(...(data[field] || []));
    if ((data[field] || []).length < 20) break;
  }
  return found;
}

async function setup({ apiOrigin }) {
  const product = (await all('/v1/catalogs/products', 'products')).find((p) => p.name === 'Wander/Work')
    || await paypal('POST', '/v1/catalogs/products', { name: 'Wander/Work', type: 'SERVICE', category: 'SOFTWARE' });
  const existing = (await all(`/v1/billing/plans?product_id=${encodeURIComponent(product.id)}`, 'plans')).filter((p) => p.status === 'ACTIVE');
  const ids = [];
  for (const plan of PLANS) {
    const found = existing.find((p) => p.name === plan.name);
    ids.push((found || await paypal('POST', '/v1/billing/plans', {
      product_id: product.id,
      name: plan.name,
      status: 'ACTIVE',
      billing_cycles: [{
        frequency: { interval_unit: 'MONTH', interval_count: 1 }, tenure_type: 'REGULAR', sequence: 1, total_cycles: 0,
        pricing_scheme: { fixed_price: { value: (plan.cents / 100).toFixed(2), currency_code: 'USD' } },
      }],
      payment_preferences: { auto_bill_outstanding: true, payment_failure_threshold: 2 },
    })).id);
  }
  const url = `${apiOrigin}/paypal/webhook`;
  const hook = ((await paypal('GET', '/v1/notifications/webhooks')).webhooks || []).find((w) => w.url === url)
    || await paypal('POST', '/v1/notifications/webhooks', { url, event_types: EVENTS.map((name) => ({ name })) });
  return { PAYPAL_PRO_PLAN_ID: ids[0], PAYPAL_PREMIUM_PLAN_ID: ids[1], PAYPAL_WEBHOOK_ID: hook.id };
}

async function main() {
  const has = (name) => String(process.env[name] || '').trim();
  if (!has('PAYPAL_CLIENT_ID') || !has('PAYPAL_CLIENT_SECRET')) throw new Error('Set PAYPAL_CLIENT_ID and PAYPAL_CLIENT_SECRET first.');
  if (has('PAYPAL_MODE').toLowerCase() !== 'sandbox' && !process.argv.includes('--live')) throw new Error('This would create real plans. Set PAYPAL_MODE=sandbox to test, or add --live.');
  const apiOrigin = has('API_ORIGIN').replace(/\/+$/, '');
  if (!/^https:\/\/[^/]+$/.test(apiOrigin)) throw new Error('Set API_ORIGIN to an https:// address.');
  const values = await setup({ apiOrigin });
  console.log('Save these in the environment settings on Render, with the two PayPal keys (and PAYPAL_MODE if testing):\n');
  for (const [name, value] of Object.entries(values)) console.log(`${name}=${value}`);
}

if (require.main === module) main().catch((err) => { console.error(err.message || err); process.exitCode = 1; });
module.exports = { setup };
