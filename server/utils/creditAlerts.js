'use strict'

// Emails the owner when a paid service is running low or has run out, so the AI and the
// weekly scrape don't quietly stop. Each kind of alert goes out at most once a day, even
// with two server instances.
//
// - OpenRouter and Apify: balances are read once a day (checkCredits, from the daily
//   Capital Watch job).
// - OpenAI has no balance API, so the alert fires the moment a request is refused for
//   quota or billing (noteAIError, called from utils/aiChat.js).
//
// Env (all optional): CREDIT_ALERT_EMAIL, OPENROUTER_MIN_USD (default 3), APIFY_MIN_USD (default 10).

const axios = require('axios')
const mongoose = require('mongoose')

const ALERT_TO = () => process.env.CREDIT_ALERT_EMAIL || 'darrienccarter@gmail.com'
const minUsd = (name, fallback) => {
  const n = Number(process.env[name])
  return Number.isFinite(n) && n >= 0 ? n : fallback
}
const usd = (n) => `$${Number(n).toFixed(2)}`
const today = () => new Date().toISOString().slice(0, 10)

async function sendAlert(kind, subject, lines) {
  // Needs the database (for the once-a-day claim) and SendGrid.
  if (mongoose.connection.readyState !== 1 || !process.env.SENDGRID_API_KEY) return false
  const { claimPeriod } = require('./schedulerClaim')
  if (!(await claimPeriod(`credit_alert_${kind}`, today()).catch(() => false))) return false
  try {
    const sgMail = require('@sendgrid/mail')
    sgMail.setApiKey(process.env.SENDGRID_API_KEY)
    const { FROM_EMAIL } = require('./capitalWatchEmail')
    const text = `${lines.join('\n\n')}\n\nThis alert is sent at most once a day.`
    await sgMail.send({
      to: ALERT_TO(),
      from: FROM_EMAIL,
      subject,
      text,
      html: `<div style="font-family:Arial,sans-serif;font-size:14px;line-height:1.6">${lines.map((l) => `<p>${l.replace(/&/g, '&amp;').replace(/</g, '&lt;')}</p>`).join('')}<p style="color:#888;font-size:12px">This alert is sent at most once a day.</p></div>`,
    })
    console.log(`[credits] Alert sent: ${subject}`)
    return true
  } catch (err) {
    console.error('[credits] Alert email failed:', err.message)
    return false
  }
}

// Called by aiChat when a provider refuses a request. Only billing and quota problems alert.
function noteAIError(err, provider) {
  const status = err?.response?.status
  const apiError = err?.response?.data?.error || {}
  const code = String(apiError.code || apiError.type || '')
  const message = String(apiError.message || err?.message || '')
  const outOfCredit = provider === 'openai'
    ? /insufficient_quota|billing_hard_limit|billing_not_active|quota/i.test(`${code} ${message}`)
    : status === 402 || /insufficient credits|credit/i.test(message)
  if (!outOfCredit) {
    if (provider === 'openai') noteOpenAIFailure(err, status, code, message)
    return
  }
  const name = provider === 'openai' ? 'OpenAI' : 'OpenRouter'
  const where = provider === 'openai' ? 'https://platform.openai.com/settings/organization/billing' : 'https://openrouter.ai/settings/credits'
  sendAlert(`${provider}_empty`, `${name} is out of credits`, [
    `${name} just refused a request because the account is out of credits or over its limit (${message.slice(0, 200)}).`,
    provider === 'openai'
      ? 'Requests are falling back to OpenRouter for now, which works but can be slower and lower quality.'
      : 'Background AI work and the OpenAI backup path will fail until it is topped up.',
    `Add credits here: ${where}`,
  ]).catch(() => {})
}

// ─── OpenAI access and refusals ──────────────────────────────────────────────
// Beyond running out of credit, OpenAI can stop working because the key is wrong,
// revoked or the account is blocked (alert at once), because it is down, timing
// out or rate limiting us (alert only when it keeps happening, not for one blip),
// or because it refuses requests on content grounds (alert when several pile up).
// Each kind emails at most once a day (sendAlert).

const OPENAI_HELP = 'Check the key and account here: https://platform.openai.com/api-keys and https://platform.openai.com/settings/organization/general. Status page: https://status.openai.com'
const OUTAGE_WINDOW_MS = 10 * 60 * 1000
const OUTAGE_THRESHOLD = 5
const REFUSAL_WINDOW_MS = 60 * 60 * 1000
const REFUSAL_THRESHOLD = 3
let outageFailures = []
let refusals = []

const recent = (list, windowMs) => list.filter((t) => Date.now() - t.at < windowMs)

function noteOpenAIFailure(err, status, code, message) {
  // A caller cancelling its own request (user left the page) is not an OpenAI problem.
  if (err?.code === 'ERR_CANCELED' || err?.name === 'CanceledError' || err?.name === 'AbortError') return
  const detail = `${status || err?.code || 'no response'} ${code} ${message}`.trim().slice(0, 300)

  // Hard failures: every call will fail until someone fixes it.
  if (status === 401 || status === 403 || /invalid_api_key|account_deactivated|unsupported_country|organization.*(disabled|deactivated)/i.test(`${code} ${message}`)) {
    sendAlert('openai_access', 'OpenAI is rejecting WanderWork (API key or account problem)', [
      `OpenAI refused a request with: ${detail}`,
      'This usually means the OPENAI_API_KEY on Render is wrong, revoked or expired, or the OpenAI account or project was disabled. Every OpenAI call will fail until it is fixed. Requests fall back to OpenRouter for now, which is slower and lower quality.',
      OPENAI_HELP,
    ]).catch(() => {})
    return
  }
  if (status === 404 || /model_not_found|does not exist/i.test(`${code} ${message}`)) {
    sendAlert('openai_model', 'OpenAI model is unavailable to WanderWork', [
      `OpenAI says the requested model is not available: ${detail}`,
      'The model was probably retired or the project lost access to it. Update the model name in the code.',
    ]).catch(() => {})
    return
  }

  // Soft failures: outages, timeouts, rate limits. Only alert when they keep coming.
  const transient = !status || status === 429 || status >= 500 || /timeout|ECONNRESET|ENOTFOUND|EAI_AGAIN|ECONNREFUSED|socket hang up/i.test(`${err?.code} ${message}`)
  if (!transient) return
  outageFailures = recent(outageFailures, OUTAGE_WINDOW_MS)
  outageFailures.push({ at: Date.now(), detail })
  if (outageFailures.length >= OUTAGE_THRESHOLD) {
    const sample = outageFailures.slice(-3).map((f) => f.detail)
    sendAlert('openai_down', `OpenAI keeps failing for WanderWork (${outageFailures.length} errors in 10 minutes)`, [
      `OpenAI failed ${outageFailures.length} times in the last 10 minutes with no successful call in between.`,
      `Latest errors: ${sample.join(' | ')}`,
      'Rate limit (429) means the account tier is too low for the traffic; timeouts or 5xx usually mean an OpenAI outage. Requests fall back to OpenRouter meanwhile.',
      OPENAI_HELP,
    ]).catch(() => {})
    outageFailures = []
  }
}

// aiChat calls this after every successful OpenAI answer: one success means it is not down.
function noteOpenAISuccess() {
  outageFailures = []
}

// aiChat calls this when OpenAI answers but declines the request (refusal or content filter).
function noteOpenAIRefusal(reason) {
  refusals = recent(refusals, REFUSAL_WINDOW_MS)
  refusals.push({ at: Date.now(), detail: String(reason || '').slice(0, 200) })
  if (refusals.length >= REFUSAL_THRESHOLD) {
    sendAlert('openai_refusing', `OpenAI is refusing WanderWork requests (${refusals.length} in the last hour)`, [
      `OpenAI declined ${refusals.length} requests in the last hour (refusal or content filter).`,
      `Latest: ${refusals.slice(-3).map((r) => r.detail || 'no reason given').join(' | ')}`,
      'Users asking for resumes or cover letters may be getting empty or fallback answers. Check the server logs on Render for "[aiChat] OpenAI refused" to see which feature is affected.',
    ]).catch(() => {})
    refusals = []
  }
}

// Daily: a free call (list models) proves the key works even on a quiet day.
async function checkOpenAIAccess() {
  if (!process.env.OPENAI_API_KEY) {
    await sendAlert('openai_missing', 'OpenAI is not configured on the WanderWork server', [
      'OPENAI_API_KEY is not set on the server, so OpenAI is never used. Resumes, cover letters and recruiter emails run on the OpenRouter backup only.',
      'Add the key in Render: wanderwork-backend-server > Environment > OPENAI_API_KEY.',
    ])
    return false
  }
  try {
    await axios.get('https://api.openai.com/v1/models', {
      headers: { Authorization: `Bearer ${process.env.OPENAI_API_KEY}` }, timeout: 20000,
    })
    return true
  } catch (err) {
    const status = err?.response?.status
    const apiError = err?.response?.data?.error || {}
    const detail = `${status || err.code || 'no response'} ${apiError.code || ''} ${apiError.message || err.message}`.trim().slice(0, 300)
    await sendAlert('openai_daily', 'Daily check: OpenAI is not reachable from WanderWork', [
      `The daily OpenAI check failed: ${detail}`,
      status === 401 || status === 403 ? 'The API key is wrong, revoked or the account is disabled.' : 'OpenAI may be down, or the server cannot reach it.',
      OPENAI_HELP,
    ])
    return false
  }
}

// Daily balance check for the services that report one.
async function checkCredits() {
  const results = {}
  results.openaiReachable = await checkOpenAIAccess().catch(() => false)
  if (process.env.OPENROUTER_API_KEY) {
    try {
      const { data } = await axios.get('https://openrouter.ai/api/v1/credits', {
        headers: { Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}` }, timeout: 15000,
      })
      const left = Number(data?.data?.total_credits) - Number(data?.data?.total_usage)
      results.openrouter = left
      const min = minUsd('OPENROUTER_MIN_USD', 3)
      if (Number.isFinite(left) && left < min) {
        await sendAlert('openrouter_low', `OpenRouter credits are low: ${usd(left)} left`, [
          `OpenRouter has ${usd(left)} of credit left (alert level ${usd(min)}).`,
          'It runs the background AI work (cheap models first) and is the backup when OpenAI fails.',
          'Add credits here: https://openrouter.ai/settings/credits',
        ])
      }
    } catch (err) {
      console.warn('[credits] OpenRouter balance check failed:', err.message)
    }
  }
  if (process.env.APIFY_TOKEN) {
    try {
      const { data } = await axios.get('https://api.apify.com/v2/users/me/limits', {
        headers: { Authorization: `Bearer ${process.env.APIFY_TOKEN}` }, timeout: 15000,
      })
      const used = Number(data?.data?.current?.monthlyUsageUsd)
      const cap = Number(data?.data?.limits?.maxMonthlyUsageUsd)
      const left = cap - used
      results.apify = left
      const min = minUsd('APIFY_MIN_USD', 10)
      if (Number.isFinite(left) && left < min) {
        await sendAlert('apify_low', `Apify is near its monthly limit: ${usd(left)} left`, [
          `Apify has used ${usd(used)} of its ${usd(cap)} monthly limit, leaving ${usd(left)} (alert level ${usd(min)}).`,
          `The weekly Capital Watch scrape stops when the limit is reached. The cycle resets on ${String(data?.data?.monthlyUsageCycle?.endAt || '').slice(0, 10) || 'the next billing date'}.`,
          'Raise the limit or add credit here: https://console.apify.com/billing',
        ])
      }
    } catch (err) {
      console.warn('[credits] Apify balance check failed:', err.message)
    }
  }
  return results
}

module.exports = { checkCredits, checkOpenAIAccess, noteAIError, noteOpenAISuccess, noteOpenAIRefusal, sendAlert }
