const express = require('express');
const rateLimit = require('express-rate-limit');
const router = express.Router();
const User = require('../models/User');
const Candidate = require('../models/JobSeeker/jobSeeker.Candidate');
const { requireAuth } = require('../middleware/requireAuth');
const { getPublicAppUrl } = require('../utils/publicUrls');
const { reportConversion } = require('../utils/marketGenius');
const { paypal, paypalKeysReady, approvalUrl, webhookIsGenuine } = require('../utils/paypal');
const { cancelAtPaypal } = require('../utils/paypalPlans');

// Paying with PayPal: token packs (one payment) and the Pro and Premium plans.
// Off, and hidden on the site, until the PAYPAL_ settings in utils/paypal.js are
// set; each plan also needs PAYPAL_PRO_PLAN_ID / PAYPAL_PREMIUM_PLAN_ID (P-...).
// scripts/setupPaypal.js creates the plans and the webhook.
const APP_URL = getPublicAppUrl();
const planIds = () => ({
  pro: String(process.env.PAYPAL_PRO_PLAN_ID || '').trim(),
  premium: String(process.env.PAYPAL_PREMIUM_PLAN_ID || '').trim(),
});
const dollarsFor = (tokens) => (Math.max(50, Math.round((tokens / 3) * 100)) / 100).toFixed(2); // as in stripeRoutes.js

const limiter = rateLimit({ windowMs: 60 * 1000, limit: 15, standardHeaders: true, legacyHeaders: false, message: { message: 'Too many attempts. Please try again in a minute.' } });

const attempt = (label, message, work) => async (req, res) => {
  try {
    if (!paypalKeysReady()) return res.status(503).json({ message: 'PayPal is not available yet.' });
    return await work(req, res);
  } catch (err) {
    console.error(`[PayPal] ${label}:`, err.message);
    return res.status(502).json({ message });
  }
};

router.get('/status', (req, res) => {
  const ready = paypalKeysReady();
  const ids = planIds();
  res.json({ tokens: ready, pro: ready && Boolean(ids.pro), premium: ready && Boolean(ids.premium) });
});

// Body: { tokens }. Returns PayPal's page to pay on.
router.post('/tokens', requireAuth, limiter, attempt('token order', 'PayPal did not open. Please try again.', async (req, res) => {
  const tokens = Number(req.body?.tokens);
  if (!Number.isInteger(tokens) || tokens < 1 || tokens > 1000) return res.status(400).json({ message: 'tokens must be a whole number between 1 and 1000.' });
  const order = await paypal('POST', '/v2/checkout/orders', {
    intent: 'CAPTURE',
    purchase_units: [{
      description: `Wander/Work Tokens (${tokens})`,
      custom_id: `tokens:${tokens}:${req.user._id}`,
      amount: { currency_code: 'USD', value: dollarsFor(tokens) },
    }],
    payment_source: { paypal: { experience_context: {
      brand_name: 'Wander/Work', shipping_preference: 'NO_SHIPPING', user_action: 'PAY_NOW',
      return_url: `${APP_URL}?paypal=tokens`, cancel_url: `${APP_URL}?checkout=cancelled&type=tokens`,
    } } },
  });
  const url = approvalUrl(order);
  if (!url) throw new Error('no approval link');
  return res.json({ url });
}));

// Takes the payment once the buyer has approved it and adds the tokens. Safe to
// call any number of times: PayPal takes one payment, and each payment is added once.
async function settleTokenOrder(orderId, onlyUserId) {
  const path = `/v2/checkout/orders/${encodeURIComponent(orderId)}`;
  let order = await paypal('GET', path);
  const read = () => {
    const unit = order.purchase_units?.[0] || {};
    const [, tokens, userId] = /^tokens:(\d{1,4}):([a-f\d]{24})$/i.exec(unit.custom_id || '') || [];
    return { unit, tokens: Number(tokens), userId };
  };
  const { tokens, userId } = read();
  if (!userId || (onlyUserId && userId !== String(onlyUserId))) return { status: 'not_found' };
  // Find who gets the tokens before taking any money.
  const user = await User.findById(userId).select('email').lean();
  const email = String(user?.email || '').toLowerCase();
  const candidate = email && await Candidate.findOne({ email }).sort({ createdAt: -1 }).select('_id').lean();
  if (!candidate) {
    if (order.status === 'COMPLETED') console.error(`[PayPal] order ${orderId} was paid but its account is gone. Refund it in PayPal.`);
    return { status: 'not_found' };
  }
  if (order.status === 'APPROVED') {
    try {
      await paypal('POST', `${path}/capture`, {}, { requestId: `capture-${orderId}` });
    } catch (err) {
      if (err.issue !== 'ORDER_ALREADY_CAPTURED') throw err;
    }
    order = await paypal('GET', path);
  }
  const payment = read().unit.payments?.captures?.[0];
  if (!payment) return { status: 'unpaid' };
  if (payment.status === 'PENDING') return { status: 'pending' };
  if (payment.status !== 'COMPLETED' || payment.amount?.currency_code !== 'USD' || payment.amount?.value !== dollarsFor(tokens)) return { status: 'unpaid' };
  if (await Candidate.exists({ email, paypalPayments: payment.id })) return { status: 'added', tokens };
  const added = await Candidate.updateOne({ _id: candidate._id, paypalPayments: { $ne: payment.id } }, { $inc: { tokenBalance: tokens }, $push: { paypalPayments: payment.id } });
  if (!added.matchedCount && !(await Candidate.exists({ email, paypalPayments: payment.id }))) throw new Error(`tokens for order ${orderId} were not added`);
  return { status: 'added', tokens };
}

// The buyer is back from PayPal. Body: { orderId }
router.post('/capture', requireAuth, limiter, attempt('capture', 'We could not confirm the payment yet. If PayPal charged you, your tokens will be added automatically.', async (req, res) => {
  const orderId = String(req.body?.orderId || '');
  if (!/^[A-Z0-9]{1,36}$/i.test(orderId)) return res.status(400).json({ message: 'orderId is required.' });
  const result = await settleTokenOrder(orderId, req.user._id);
  if (result.status === 'not_found') return res.status(404).json({ message: 'Payment not found.' });
  return res.json(result);
}));

// Body: { plan: 'pro' | 'premium' }
router.post('/subscribe', requireAuth, limiter, attempt('subscription', 'PayPal did not open. Please try again.', async (req, res) => {
  const plan = req.body?.plan;
  if (!['pro', 'premium'].includes(plan) || !planIds()[plan]) return res.status(400).json({ message: 'That plan is not available with PayPal.' });
  const user = await User.findById(req.user._id).select('plan').lean();
  if (user?.plan && user.plan !== 'starter') return res.status(409).json({ message: 'You already have a plan. Cancel it first, then choose a new one when it ends.' });
  const created = await paypal('POST', '/v1/billing/subscriptions', {
    plan_id: planIds()[plan],
    custom_id: String(req.user._id),
    application_context: {
      brand_name: 'Wander/Work', shipping_preference: 'NO_SHIPPING', user_action: 'SUBSCRIBE_NOW',
      return_url: `${APP_URL}?checkout=success&plan=${plan}`, cancel_url: `${APP_URL}?checkout=cancelled`,
    },
  });
  const url = approvalUrl(created);
  if (!url) throw new Error('no approval link');
  return res.json({ url });
}));

// Copies a plan's present state from PayPal: webhooks can come late or twice.
async function syncPlan(subscriptionId) {
  const sub = await paypal('GET', `/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}`);
  const plan = Object.entries(planIds()).find(([, id]) => id && id === sub.plan_id)?.[0];
  if (!plan || !/^[a-f\d]{24}$/i.test(sub.custom_id || '')) return; // not one of ours
  const user = await User.findById(sub.custom_id);
  if (!user) {
    if (sub.status === 'ACTIVE') await cancelAtPaypal(sub.id, 'The account was deleted');
    return;
  }
  const same = user.paypalSubscriptionId === sub.id;
  if (sub.status === 'ACTIVE') {
    if (!same && user.plan !== 'starter') {
      await cancelAtPaypal(sub.id, 'This account already has a plan');
      console.error(`[PayPal] subscription ${sub.id} was a second plan for user ${user._id}. It was cancelled; refund its first payment in PayPal.`);
      return;
    }
    const next = sub.billing_info?.next_billing_time ? new Date(sub.billing_info.next_billing_time) : user.paypalPaidUntil;
    // Matching on the old id lets only one of two simultaneous webhooks count as the first.
    const started = await User.findOneAndUpdate(
      { _id: user._id, paypalSubscriptionId: { $ne: sub.id } },
      { $set: { plan, paypalSubscriptionId: sub.id, paypalPaidUntil: next, planExpiresAt: null, paymentProvider: 'paypal' } },
    );
    if (!started) {
      await User.updateOne({ _id: user._id, paypalSubscriptionId: sub.id }, { $set: { plan, paypalPaidUntil: next, planExpiresAt: null } });
      return;
    }
    reportConversion('paid_plan_started', { email: user.email, method: 'paypal' });
    try {
      const sgMail = require('@sendgrid/mail');
      const { proWelcomeEmail, premiumWelcomeEmail } = require('../utils/mail.templates');
      sgMail.setApiKey(process.env.SENDGRID_API_KEY);
      await sgMail.send({ to: user.email, ...(plan === 'pro' ? proWelcomeEmail(user.displayName) : premiumWelcomeEmail(user.displayName)) });
    } catch (err) {
      console.warn('[PayPal] welcome email failed:', err.message);
    }
    return;
  }
  if (!same) return;
  if (['CANCELLED', 'EXPIRED'].includes(sub.status) && !user.planExpiresAt) {
    // Paid time is kept; utils/paypalPlans.js ends the plan on this date.
    await User.updateOne({ _id: user._id, paypalSubscriptionId: sub.id }, { $set: { planExpiresAt: user.plan !== 'starter' && user.paypalPaidUntil > new Date() ? user.paypalPaidUntil : new Date() } });
  } else if (sub.status === 'SUSPENDED') {
    await User.updateOne({ _id: user._id, paypalSubscriptionId: sub.id }, { $set: { plan: 'starter' } }); // unpaid
  }
}

// Called by PayPal. server.js leaves this body raw so the signature can be checked.
router.post('/webhook', async (req, res) => {
  if (!paypalKeysReady()) return res.status(503).send('not configured');
  try {
    if (!Buffer.isBuffer(req.body) || !(await webhookIsGenuine(req.body, req.headers))) return res.status(400).send('invalid signature');
    const event = JSON.parse(req.body.toString('utf8'));
    const type = String(event.event_type || '');
    const resource = event.resource || {};
    if (type === 'CHECKOUT.ORDER.APPROVED' && resource.id) await settleTokenOrder(String(resource.id));
    else if (type === 'PAYMENT.CAPTURE.COMPLETED' && resource.supplementary_data?.related_ids?.order_id) await settleTokenOrder(String(resource.supplementary_data.related_ids.order_id));
    else if (type.startsWith('BILLING.SUBSCRIPTION.') && resource.id) await syncPlan(String(resource.id));
    else if (type === 'PAYMENT.SALE.COMPLETED' && resource.billing_agreement_id) await syncPlan(String(resource.billing_agreement_id));
    return res.json({ received: true });
  } catch (err) {
    console.error('[PayPal] webhook:', err.message);
    return res.status(500).send('try again'); // PayPal sends it again later
  }
});

module.exports = router;
