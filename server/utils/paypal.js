// A small client for PayPal's REST API. PayPal is a direct connection because
// Stripe only offers PayPal to businesses in Europe.
//
//   PAYPAL_CLIENT_ID, PAYPAL_CLIENT_SECRET   the PayPal app's keys
//   PAYPAL_WEBHOOK_ID                        its webhook
//   PAYPAL_MODE                              "sandbox" while testing; live otherwise
const setting = (name) => String(process.env[name] || '').trim();
const base = () => (setting('PAYPAL_MODE').toLowerCase() === 'sandbox' ? 'https://api-m.sandbox.paypal.com' : 'https://api-m.paypal.com');
const paypalKeysReady = () => Boolean(setting('PAYPAL_CLIENT_ID') && setting('PAYPAL_CLIENT_SECRET') && setting('PAYPAL_WEBHOOK_ID'));

let token = { key: '', value: '', until: 0 };
async function accessToken() {
  const id = setting('PAYPAL_CLIENT_ID');
  const secret = setting('PAYPAL_CLIENT_SECRET');
  const key = `${base()}|${id}|${secret}`;
  if (token.key === key && Date.now() < token.until) return token.value;
  const res = await fetch(`${base()}/v1/oauth2/token`, {
    method: 'POST',
    headers: { Authorization: `Basic ${Buffer.from(`${id}:${secret}`).toString('base64')}`, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: 'grant_type=client_credentials',
    signal: AbortSignal.timeout(20000),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok || !data.access_token) throw new Error(`PayPal sign-in failed (${res.status}): ${data.error || 'no token'}`);
  token = { key, value: data.access_token, until: Date.now() + Math.max(0, (Number(data.expires_in) || 0) - 120) * 1000 };
  return token.value;
}

// body: an object, or a string that is already JSON. requestId makes a repeat
// of the same request return the first answer instead of doing it twice.
async function paypal(method, path, body, { requestId } = {}) {
  const res = await fetch(`${base()}${path}`, {
    method,
    headers: {
      Authorization: `Bearer ${await accessToken()}`, 'Content-Type': 'application/json', Prefer: 'return=representation',
      ...(requestId ? { 'PayPal-Request-Id': requestId } : {}),
    },
    body: body === undefined ? undefined : typeof body === 'string' ? body : JSON.stringify(body),
    signal: AbortSignal.timeout(20000),
  });
  const text = await res.text();
  let data = {};
  try { data = text ? JSON.parse(text) : {}; } catch { /* an error page, not JSON */ }
  if (!res.ok) {
    const err = new Error(`PayPal ${method} ${path.split('?')[0]} failed (${res.status}): ${data.details?.[0]?.issue || data.name || 'unknown'}`);
    err.paypalStatus = res.status;
    err.issue = data.details?.[0]?.issue || data.name || '';
    throw err;
  }
  return data;
}

// Where to send the buyer to approve.
const approvalUrl = (created) => created.links?.find((l) => ['approve', 'payer-action'].includes(l.rel))?.href || '';

// Asks PayPal whether it really sent this webhook. The event goes back exactly
// as it arrived: re-writing the JSON would break the signature.
async function webhookIsGenuine(rawBody, headers) {
  const h = (name) => String(headers[`paypal-${name}`] || '');
  if (!paypalKeysReady() || !rawBody?.length || !h('transmission-sig')) return false;
  const raw = rawBody.toString('utf8');
  try { JSON.parse(raw); } catch { return false; }
  const envelope = JSON.stringify({
    auth_algo: h('auth-algo'), cert_url: h('cert-url'), transmission_id: h('transmission-id'),
    transmission_sig: h('transmission-sig'), transmission_time: h('transmission-time'), webhook_id: setting('PAYPAL_WEBHOOK_ID'),
  });
  try {
    const answer = await paypal('POST', '/v1/notifications/verify-webhook-signature', `${envelope.slice(0, -1)},"webhook_event":${raw}}`);
    return answer.verification_status === 'SUCCESS';
  } catch (err) {
    if (err.paypalStatus >= 400 && err.paypalStatus < 500 && ![401, 403, 429].includes(err.paypalStatus)) return false; // a malformed forgery
    throw err; // PayPal is unreachable or our keys are wrong: let it retry
  }
}

module.exports = { paypal, paypalKeysReady, approvalUrl, webhookIsGenuine };
