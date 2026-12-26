'use strict'

// Asks MillionVerifier whether a recruiter's own mailbox still exists. Each answer
// can cost a credit, so results are stored and reused, and the recruiters people
// see first are checked first. Without MILLIONVERIFIER_API_KEY this does nothing.

const axios = require('axios')
const { cleanEmail, scrubRecruiterEmails } = require('./recruiterEmailCheck')

const DAY = 24 * 60 * 60 * 1000
const CONCURRENCY = 10
const MAX_PER_RUN = 500
// A dead mailbox stays dead, so 'invalid' and 'reported' are only checked again
// if the address changes (recruiterEmailCheck clears them when it does).
const RECHECK_DAYS = { ok: 90, catch_all: 90, unknown: 30 }

const apiKey = () => String(process.env.MILLIONVERIFIER_API_KEY || '').trim()

// Filter for recruiters that may be shown to people.
const SHOWABLE_EMAIL = { emailStatus: { $ne: 'invalid' }, mailboxStatus: { $nin: ['invalid', 'reported'] } }
const isShowable = (r) => r.emailStatus !== 'invalid' && !['invalid', 'reported'].includes(r.mailboxStatus)

function needsMailboxCheck(recruiter, now = Date.now()) {
  if (!recruiter.mailboxStatus || !recruiter.mailboxCheckedAt) return recruiter.mailboxStatus !== 'reported'
  const days = RECHECK_DAYS[recruiter.mailboxStatus]
  return Boolean(days) && now - new Date(recruiter.mailboxCheckedAt).getTime() > days * DAY
}

// Returns { status } or, when the service itself has a problem, { error }.
async function verifyMailbox(email, { key = apiKey(), http = axios } = {}) {
  if (!key) return { error: 'no_key' }
  try {
    const { data } = await http.get('https://api.millionverifier.com/api/v3/', {
      params: { api: key, email: cleanEmail(email), timeout: 10 },
      timeout: 15000,
    })
    const result = String(data?.result || '')
    if (result === 'ok' || result === 'catch_all' || result === 'unknown') return { status: result }
    if (result === 'invalid' || result === 'disposable') return { status: 'invalid' }
    return { error: String(data?.error || result || 'unexpected answer') }
  } catch (err) {
    // The request URL holds the key, so only the error code is passed on.
    return { error: `request failed (${err.code || err.response?.status || 'unknown'})` }
  }
}

const saveUpdate = (status, now) => ({ $set: { mailboxStatus: status, mailboxCheckedAt: new Date(now) } })

async function verifyRecruiterMailboxes({ Recruiter, limit = MAX_PER_RUN, now = Date.now(), verify = verifyMailbox, alert }) {
  const all = await Recruiter.find({ status: 'active', emailStatus: 'valid', email: { $nin: [null, ''] } })
    .select('email mailboxStatus mailboxCheckedAt score lastSeenAt').lean()
  const time = (v) => (v ? new Date(v).getTime() : 0)
  const due = all.filter((r) => needsMailboxCheck(r, now)).sort((a, b) =>
    Number(Boolean(a.mailboxStatus)) - Number(Boolean(b.mailboxStatus)) ||
    (b.score || 0) - (a.score || 0) || time(b.lastSeenAt) - time(a.lastSeenAt))
  const queue = due.slice(0, limit)

  const counts = { ok: 0, catch_all: 0, unknown: 0, invalid: 0 }
  let next = 0
  let failures = 0
  let stopped = ''
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < queue.length && !stopped) {
      const recruiter = queue[next++]
      const { status, error } = await verify(recruiter.email)
      if (error) {
        failures++
        // Account problems hit every call; a few network blips do not matter.
        if (/credit|apikey|api key|no_key/i.test(error) || failures >= 5) stopped = error
        continue
      }
      counts[status]++
      // Saved one at a time so an interrupted run never pays twice.
      await Recruiter.updateOne({ _id: recruiter._id, email: recruiter.email }, saveUpdate(status, now))
    }
  }))

  const checked = Object.values(counts).reduce((a, b) => a + b, 0)
  if (stopped && stopped !== 'no_key' && alert) {
    await alert('millionverifier', 'Recruiter email checks have stopped', [
      `MillionVerifier answered: ${stopped}.`,
      `${due.length - checked} recruiter emails are waiting to be checked. They are still shown meanwhile.`,
      'Add credits or check the key at https://app.millionverifier.com',
    ])
  }
  return { ...counts, checked, stillDue: due.length - checked, stopped }
}

// The full check: free domain checks first, then paid mailbox checks.
async function runRecruiterEmailChecks(Recruiter) {
  try {
    console.log('[RecruiterEmailCheck]', await scrubRecruiterEmails({ Recruiter }))
    if (!apiKey()) return
    const { acquireLock } = require('./schedulerClaim')
    if (!(await acquireLock('recruiter_mailbox_check', 15 * 60 * 1000))) return
    const { sendAlert } = require('./creditAlerts')
    console.log('[MailboxCheck]', await verifyRecruiterMailboxes({ Recruiter, alert: sendAlert }))
  } catch (err) {
    console.warn('[RecruiterEmailCheck] failed:', err.message)
  }
}

module.exports = { SHOWABLE_EMAIL, isShowable, needsMailboxCheck, verifyMailbox, saveUpdate, verifyRecruiterMailboxes, runRecruiterEmailChecks }
