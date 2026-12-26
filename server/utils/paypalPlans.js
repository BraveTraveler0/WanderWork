const { paypal } = require('./paypal');

async function cancelAtPaypal(subscriptionId, reason) {
  const path = `/v1/billing/subscriptions/${encodeURIComponent(subscriptionId)}`;
  try {
    await paypal('POST', `${path}/cancel`, { reason });
  } catch (err) {
    // Already stopped is what was wanted; anything else is a real failure.
    if (err.paypalStatus === 404) return;
    const now = err.paypalStatus === 422 ? await paypal('GET', path).catch(() => null) : null;
    if (!['CANCELLED', 'EXPIRED'].includes(now?.status)) throw err;
  }
}

// Before an account is deleted, so PayPal stops charging for it.
async function cancelPaypalPlanOf(user) {
  if (user?.paypalSubscriptionId && !user.planExpiresAt) await cancelAtPaypal(user.paypalSubscriptionId, 'Account deleted');
}

// A cancelled PayPal plan stays on until the time already paid for is over.
async function endExpiredPaypalPlans() {
  const User = require('../models/User');
  await User.updateMany(
    { paypalSubscriptionId: { $ne: null }, planExpiresAt: { $ne: null, $lte: new Date() } },
    { $set: { plan: 'starter', paypalSubscriptionId: null, paypalPaidUntil: null } },
  );
}
function schedulePaypalPlanEndings() {
  const run = () => endExpiredPaypalPlans().catch((err) => console.error('[PayPal] ending plans:', err.message));
  setTimeout(run, 60 * 1000).unref();
  setInterval(run, 60 * 60 * 1000).unref();
}

module.exports = { cancelAtPaypal, cancelPaypalPlanOf, endExpiredPaypalPlans, schedulePaypalPlanEndings };
