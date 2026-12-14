'use strict'

// Welcome-back email series. Runs daily at 11am New York time (after the Tuesday
// 10am weekly digest).
//
// New sign-ups (onboarding track), by days since sign-up:
//   day 1   setup (profile unfinished) or firstMatches (profile done)
//   day 3   fastApply      one match + one-click cover letter
//   day 7   weekly         this week's new jobs + matches
//   day 14  stillOpen      matches that are still open today
//   day 30  breakup        "Should I stop sending you jobs?"
// Older sign-ups who never got the onboarding emails (win-back track), by days
// since they were enrolled:
//   day 0   whatsNew,  day 5  weekly,  day 12  breakup
//
// Rules that keep it from being spammy:
// - nobody who turned off tips/reminders (notifications.productEmails false)
// - skip a step if the person used WanderWork in the last 3 days (they're back)
// - win-back stops for good once the person comes back after enrolling
// - at most one of these emails every 2 days, never on a weekly digest day
// - a late sign-up gets only the latest step that is due, never a pile-up
// - every send is claimed per user+step (lifecycle_emails), so two server
//   instances never double-send and a failed send is retried the next day
// Env: REENGAGEMENT_EMAILS=off turns the series off; REENGAGEMENT_MAX_PER_RUN
// caps sends per day (default 50, so a big first wave spreads over a few days
// and protects the sending domain's reputation).

const cron = require('node-cron')
const mongoose = require('mongoose')
const sgMail = require('@sendgrid/mail')
const { reengagementEmail } = require('../utils/reengagementEmail')
const { listUnsubscribeHeaders } = require('../utils/emailLinks')
const { getMatchedJobsForCandidate } = require('./jobDigestJob')

const DAY = 864e5
const ONBOARDING = [
  { step: 'd1', day: 1 },
  { step: 'd3', day: 3 },
  { step: 'd7', day: 7 },
  { step: 'd14', day: 14 },
  { step: 'd30', day: 30 },
]
const WINBACK = [
  { step: 'wb1', day: 0, template: 'whatsNew' },
  { step: 'wb2', day: 5, template: 'weekly' },
  { step: 'wb3', day: 12, template: 'breakup' },
]
const ONBOARDING_TEMPLATE = { d3: 'fastApply', d7: 'weekly', d14: 'stillOpen', d30: 'breakup' }
const WINBACK_AFTER_DAYS = 35
const ACTIVE_WITHIN = 3 * DAY
const MIN_GAP = 2 * DAY - 2 * 3600e3 // "every 2 days", with slack for run-time drift

let running = false

const col = (name) => mongoose.connection.db.collection(name)
const firstWord = (s) => String(s || '').trim().split(/\s+/)[0] || ''
// "ayomide" -> "Ayomide", "MARY-ANN" -> "Mary-Ann"; leaves mixed case like "DeShawn" alone.
const niceName = (s) => {
  const n = String(s || '').trim()
  if (!n || /[^\p{L}'\- ]/u.test(n)) return ''
  return n === n.toLowerCase() || n === n.toUpperCase() ? n.toLowerCase().replace(/(^|[-' ])(\p{L})/gu, (m, a, b) => a + b.toUpperCase()) : n
}

async function claim(userId, step, extra = {}) {
  try {
    await col('lifecycle_emails').insertOne({ _id: `${userId}:${step}`, userId, step, status: 'sending', createdAt: new Date(), ...extra })
    return true
  } catch (err) {
    if (err?.code === 11000) return false
    throw err
  }
}
const mark = (userId, step, status, extra = {}) =>
  col('lifecycle_emails').updateOne({ _id: `${userId}:${step}` }, { $set: { status, ...extra, updatedAt: new Date() } }, { upsert: true })

// Decide what (if anything) one user gets today. Pure apart from the inputs.
function planFor({ signupAt, lastSeenAt, history, now = Date.now() }) {
  const done = new Map(history.map((h) => [h.step, h]))
  const sentTimes = history.filter((h) => h.status === 'sent' && h.sentAt).map((h) => new Date(h.sentAt).getTime())
  const lastSent = sentTimes.length ? Math.max(...sentTimes) : 0
  const seen = lastSeenAt ? new Date(lastSeenAt).getTime() : 0
  const age = (now - signupAt) / DAY
  const onboardingStarted = ONBOARDING.some((s) => done.has(s.step))
  const winbackStart = done.get('wb_start')?.at ? new Date(done.get('wb_start').at).getTime() : null

  if (now - lastSent < MIN_GAP) return { action: 'wait' }

  // Win-back track
  if (winbackStart || (!onboardingStarted && age > WINBACK_AFTER_DAYS)) {
    const start = winbackStart || now
    if (WINBACK.every((s) => done.has(s.step))) return { action: 'none' }
    if (winbackStart && seen > winbackStart) return { action: 'stop', reason: 'came_back' }
    const due = WINBACK.filter((s) => (now - start) / DAY >= s.day && !done.has(s.step))
    if (!due.length) return { action: 'none' }
    return { action: 'send', track: 'winback', step: due[0].step, template: due[0].template, enroll: !winbackStart, skip: [] }
  }

  // Onboarding track: only the latest step that is due; older unsent ones are skipped.
  const due = ONBOARDING.filter((s) => age >= s.day && !done.has(s.step))
  if (!due.length) return { action: 'none' }
  const step = due[due.length - 1]
  const skip = due.slice(0, -1).map((s) => s.step)
  if (now - seen < ACTIVE_WITHIN && step.step !== 'd1') return { action: 'skip_active', step: step.step, skip }
  // Never open with the "should I stop?" email: someone who has heard nothing yet gets "what's new".
  const template = step.step === 'd30' && !sentTimes.length ? 'whatsNew' : (ONBOARDING_TEMPLATE[step.step] || null)
  return { action: 'send', track: 'onboarding', step: step.step, template, skip }
}

async function contextFor(user, stats) {
  const email = String(user.email).toLowerCase()
  const candidate = await col('jobseeker.candidates').findOne(
    { email: { $regex: `^${email.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}$`, $options: 'i' } },
    { projection: { firstName: 1, targetRoles: 1, resume_text: 1, resume: 1 } },
  )
  const complete = !!(candidate && ((candidate.targetRoles || []).length || (candidate.resume_text || '').length > 100))
  let jobs = []
  if (candidate && complete) {
    try { jobs = (await getMatchedJobsForCandidate(candidate._id)).slice(0, 3) } catch { jobs = [] }
  }
  return {
    email,
    firstName: niceName(firstWord(candidate?.firstName) || firstWord(user.displayName)),
    complete,
    jobs,
    newJobs: stats.newJobs,
    totalJobs: stats.totalJobs,
  }
}

async function runReengagement({ dryRun = false, onlyEmail = null, now = Date.now() } = {}) {
  if (process.env.REENGAGEMENT_EMAILS === 'off') return { skipped: 'disabled' }
  if (!dryRun && (!process.env.SENDGRID_API_KEY || process.env.SENDGRID_API_KEY === 'SG.placeholder')) return { skipped: 'no_sendgrid' }
  if (mongoose.connection.readyState !== 1) return { skipped: 'no_db' }
  if (running) return { skipped: 'running' }
  running = true
  const result = { sent: 0, skipped: 0, waited: 0, failed: 0, plans: [] }
  try {
    if (!dryRun) sgMail.setApiKey(process.env.SENDGRID_API_KEY)
    const maxPerRun = Number(process.env.REENGAGEMENT_MAX_PER_RUN) || 50
    const jobsCol = col('jobseeker.jobs')
    const stats = {
      totalJobs: await jobsCol.estimatedDocumentCount(),
      newJobs: await jobsCol.countDocuments({ date_posted: { $gte: new Date(now - 7 * DAY) } }),
    }
    const filter = { email: { $exists: true, $ne: '' }, isAdmin: { $ne: true }, 'notifications.productEmails': { $ne: false } }
    if (onlyEmail) filter.email = onlyEmail
    const users = await col('users').find(filter, { projection: { email: 1, displayName: 1, lastSeenAt: 1 } }).toArray()

    for (const user of users) {
      if (result.sent >= maxPerRun) break
      const userId = String(user._id)
      const history = await col('lifecycle_emails').find({ userId }).toArray()
      // Never on a weekly digest day.
      const digestRecent = await col('job_digest_deliveries').findOne({ email: String(user.email).toLowerCase(), sentAt: { $gte: new Date(now - 20 * 3600e3) } })
      const plan = digestRecent ? { action: 'wait', reason: 'digest_today' } : planFor({ signupAt: user._id.getTimestamp().getTime(), lastSeenAt: user.lastSeenAt, history, now })

      if (plan.action === 'wait') { result.waited++; continue }
      if (plan.action === 'none') continue
      if (plan.action === 'stop') {
        if (!dryRun) for (const s of WINBACK) if (!history.some((h) => h.step === s.step)) await mark(userId, s.step, 'skipped_came_back')
        result.skipped++
        continue
      }
      if (!dryRun) for (const s of plan.skip || []) await mark(userId, s, 'skipped_late')
      if (plan.action === 'skip_active') {
        if (!dryRun) await mark(userId, plan.step, 'skipped_active')
        result.skipped++
        continue
      }

      const ctx = await contextFor(user, stats)
      const template = plan.template || (ctx.complete && ctx.jobs.length ? 'firstMatches' : 'setup')
      const { campaign, ...mail } = reengagementEmail(template, ctx)
      result.plans.push({ email: ctx.email, step: plan.step, template, subject: mail.subject })
      if (dryRun) continue

      if (plan.enroll) await mark(userId, 'wb_start', 'enrolled', { at: new Date(now) })
      if (!(await claim(userId, plan.step, { template, campaign }))) continue
      try {
        await sgMail.send({
          ...mail,
          to: ctx.email,
          headers: listUnsubscribeHeaders(ctx.email, 'product'),
          categories: ['reengagement', campaign],
        })
        await mark(userId, plan.step, 'sent', { sentAt: new Date(), subject: mail.subject })
        result.sent++
      } catch (err) {
        console.warn(`[reengage] send failed for ${ctx.email}: ${err.message}`)
        await col('lifecycle_emails').deleteOne({ _id: `${userId}:${plan.step}` }).catch(() => {})
        result.failed++
      }
      await new Promise((r) => setTimeout(r, 150))
    }
    console.log(`[reengage] ${dryRun ? 'Dry run' : 'Done'}: sent ${result.sent}, skipped ${result.skipped}, waiting ${result.waited}, failed ${result.failed}`)
    return result
  } finally {
    running = false
  }
}

function initReengagementSchedule() {
  cron.schedule('0 11 * * *', () => {
    runReengagement().catch((err) => console.error('[reengage] run failed:', err.message))
  }, { timezone: 'America/New_York' })
  console.log('[reengage] Welcome-back emails scheduled daily at 11 AM America/New_York')
}

module.exports = { initReengagementSchedule, runReengagement, planFor }
