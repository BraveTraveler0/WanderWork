// Creates WanderWork's Play subscriptions (monthly base plan, active) and token
// packs, priced in USD and converted by Google for every other region.
// Skips anything that already exists.
import { playClient } from './play-api.mjs'

const [saPath] = process.argv.slice(2)
const pkg = 'io.wanderwork.app'
const { call } = await playClient(saPath, pkg)
const REGIONS_VERSION = '2026/01'

const money = (usd) => {
  const [u, c = '0'] = usd.split('.')
  return { currencyCode: 'USD', units: u, nanos: Number(c.padEnd(2, '0')) * 10_000_000 }
}

async function convert(usd) {
  return call('POST', '/pricing:convertRegionPrices', { price: money(usd) })
}

const subs = [
  { id: 'wanderwork_pro_monthly', title: 'WanderWork Pro', usd: '19.99', benefits: ['More job matches', 'More tailored applications', 'Recruiter outreach'] },
  { id: 'wanderwork_premium_monthly', title: 'WanderWork Premium', usd: '49.99', benefits: ['Everything in Pro', 'Autofill applications', 'The most tokens each month'] },
]

const existingSubs = new Set(((await call('GET', '/subscriptions')).subscriptions || []).map((s) => s.productId))
for (const s of subs) {
  if (existingSubs.has(s.id)) { console.log('exists', s.id); continue }
  const conv = await convert(s.usd)
  const regionalConfigs = Object.values(conv.convertedRegionPrices).map((r) => ({
    regionCode: r.regionCode, newSubscriberAvailability: true, price: r.price,
  }))
  await call('POST', `/subscriptions?productId=${s.id}&regionsVersion.version=${encodeURIComponent(REGIONS_VERSION)}`, {
    packageName: pkg,
    productId: s.id,
    listings: [{ languageCode: 'en-US', title: s.title, benefits: s.benefits }],
    basePlans: [{
      basePlanId: 'monthly',
      autoRenewingBasePlanType: { billingPeriodDuration: 'P1M', resubscribeState: 'RESUBSCRIBE_STATE_ACTIVE', legacyCompatible: true },
      regionalConfigs,
      otherRegionsConfig: {
        usdPrice: conv.convertedOtherRegionsPrice.usdPrice,
        eurPrice: conv.convertedOtherRegionsPrice.eurPrice,
        newSubscriberAvailability: true,
      },
    }],
  })
  await call('POST', `/subscriptions/${s.id}/basePlans/monthly:activate`, { packageName: pkg, productId: s.id, basePlanId: 'monthly' })
  console.log('created + activated', s.id, `$${s.usd}/mo`, regionalConfigs.length, 'regions')
}

const packs = [
  { id: 'wanderwork_tokens_10', title: '10 Tokens', usd: '3.99' },
  { id: 'wanderwork_tokens_30', title: '30 Tokens', usd: '9.99' },
  { id: 'wanderwork_tokens_100', title: '100 Tokens', usd: '29.99' },
]
const existingPacks = new Set(((await call('GET', '/oneTimeProducts')).oneTimeProducts || []).map((p) => p.productId))
for (const p of packs) {
  if (existingPacks.has(p.id)) { console.log('exists', p.id); continue }
  const conv = await convert(p.usd)
  const regionalPricingAndAvailabilityConfigs = Object.values(conv.convertedRegionPrices).map((r) => ({
    regionCode: r.regionCode, price: r.price, availability: 'AVAILABLE',
  }))
  await call('POST', '/oneTimeProducts:batchUpdate', { requests: [{
    allowMissing: true,
    updateMask: 'listings,purchaseOptions',
    regionsVersion: { version: REGIONS_VERSION },
    oneTimeProduct: {
    packageName: pkg,
    productId: p.id,
    listings: [{ languageCode: 'en-US', title: p.title, description: `${p.title} for tailored applications and recruiter outreach in WanderWork.` }],
    purchaseOptions: [{
      purchaseOptionId: 'default',
      buyOption: { legacyCompatible: true, multiQuantityEnabled: false },
      regionalPricingAndAvailabilityConfigs,
      newRegionsConfig: {
        usdPrice: conv.convertedOtherRegionsPrice.usdPrice,
        eurPrice: conv.convertedOtherRegionsPrice.eurPrice,
        availability: 'AVAILABLE',
      },
    }],
    },
  }] })
  await call('POST', `/oneTimeProducts/${p.id}/purchaseOptions:batchUpdateStates`, {
    requests: [{ activatePurchaseOptionRequest: { packageName: pkg, productId: p.id, purchaseOptionId: 'default' } }],
  })
  console.log('created + activated', p.id, `$${p.usd}`)
}
