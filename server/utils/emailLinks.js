'use strict'

// Shared helpers for every WanderWork email:
// - track(url, campaign, content): adds UTM tags to links that point at our own
//   site, so Google Analytics credits the visit to the email that sent it.
//   Links to employers' sites are left untouched.
// - unsubscribeUrl / verifyUnsubscribe: signed one-click unsubscribe links (no
//   sign-in needed), required by CAN-SPAM and by Gmail/Yahoo bulk sender rules.
// - listUnsubscribeHeaders: the List-Unsubscribe headers that make Gmail and
//   Apple Mail show their own "Unsubscribe" button (and keep us out of spam).

const crypto = require('crypto')
const { SITE_URL } = require('./siteUrl')
const { getPublicServerUrl } = require('./publicUrls')

const OWN_HOST = /^https?:\/\/(www\.)?wanderwork\.io(\/|$|\?|#)/i

function track(url, campaign, content) {
  if (!url || !OWN_HOST.test(url)) return url
  const [base, hash] = String(url).split('#')
  const params = new URLSearchParams({ utm_source: 'email', utm_medium: 'email', utm_campaign: campaign })
  if (content) params.set('utm_content', content)
  return `${base}${base.includes('?') ? '&' : '?'}${params.toString()}${hash ? `#${hash}` : ''}`
}

// Kinds a person can turn off from an email link.
//   digest:  the weekly job matches email
//   product: the welcome-back / tips series
//   all:     both
const KINDS = ['digest', 'product', 'all']

const secret = () => process.env.EMAIL_LINK_SECRET || process.env.JWT_SECRET || process.env.AUTH_SECRET || ''
const sign = (email, kind) => crypto.createHmac('sha256', secret()).update(`unsub:${String(email).toLowerCase()}:${kind}`).digest('base64url').slice(0, 32)

function unsubscribeUrl(email, kind = 'all') {
  const e = Buffer.from(String(email).toLowerCase()).toString('base64url')
  return `${getPublicServerUrl()}/email/unsubscribe?e=${e}&k=${kind}&s=${sign(email, kind)}`
}

function verifyUnsubscribe(e, kind, s) {
  if (!secret() || !KINDS.includes(kind) || !e || !s) return null
  let email
  try { email = Buffer.from(String(e), 'base64url').toString('utf8').toLowerCase() } catch { return null }
  const expected = Buffer.from(sign(email, kind))
  const given = Buffer.from(String(s))
  if (expected.length !== given.length || !crypto.timingSafeEqual(expected, given)) return null
  return email
}

function listUnsubscribeHeaders(email, kind) {
  return {
    'List-Unsubscribe': `<${unsubscribeUrl(email, kind)}>, <mailto:support@wanderwork.io?subject=unsubscribe>`,
    'List-Unsubscribe-Post': 'List-Unsubscribe=One-Click',
  }
}

module.exports = { track, unsubscribeUrl, verifyUnsubscribe, listUnsubscribeHeaders, SITE_URL }
