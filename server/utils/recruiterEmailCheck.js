'use strict'

// Free checks on recruiter emails, done before anyone is shown them: is it a real
// address, and does its domain accept mail? This cannot tell whether one person's
// mailbox still exists at a working company; that needs a paid verification service.

const dns = require('dns').promises

const RECHECK_MS = 7 * 24 * 60 * 60 * 1000
const CONCURRENCY = 20
// If this share of a decent-sized batch looks dead, suspect our DNS, not the data.
const MAX_INVALID_SHARE = 0.3
const MIN_BATCH_FOR_SHARE = 20

const SYNTAX = /^[^\s@,;<>()"]+@(?:[a-z0-9](?:[a-z0-9-]*[a-z0-9])?\.)+[a-z][a-z0-9-]*[a-z0-9]$/i
const NO_REPLY = /^(?:no|do-?not)[-_.]?reply@/i
const NO_RECORDS = new Set(['ENOTFOUND', 'ENODATA'])

const cleanEmail = (value) => String(value || '').trim().toLowerCase()

// 'valid', 'invalid', or 'unknown' when DNS did not give a definite answer.
async function checkDomain(domain, resolver) {
  try {
    const records = await resolver.resolveMx(domain)
    // A single empty exchange ("null MX") means the domain refuses all mail.
    return records.some((r) => r.exchange && r.exchange !== '.') ? 'valid' : 'invalid'
  } catch (err) {
    if (err.code === 'ENOTFOUND') return 'invalid'
    if (err.code !== 'ENODATA') return 'unknown'
  }
  // No MX records: mail falls back to the domain's own address, if it has one.
  let unsure = false
  for (const lookup of ['resolve4', 'resolve6']) {
    try {
      if ((await resolver[lookup](domain)).length) return 'valid'
    } catch (err) {
      if (!NO_RECORDS.has(err.code)) unsure = true
    }
  }
  return unsure ? 'unknown' : 'invalid'
}

async function checkRecruiterEmail(value, resolver = dns) {
  const email = cleanEmail(value)
  if (!SYNTAX.test(email) || NO_REPLY.test(email)) return 'invalid'
  return checkDomain(email.split('@')[1], resolver)
}

function needsCheck(recruiter, now = Date.now()) {
  if (recruiter.emailChecked !== cleanEmail(recruiter.email)) return true
  const checkedAt = recruiter.emailCheckedAt ? new Date(recruiter.emailCheckedAt).getTime() : 0
  return now - checkedAt > RECHECK_MS
}

// Checks new, changed and week-old addresses and records the result. Nothing is
// deleted: invalid ones are only left out of what people see.
async function scrubRecruiterEmails({ Recruiter, resolver = dns, now = Date.now() }) {
  const recruiters = (await Recruiter.find({ email: { $nin: [null, ''] } })
    .select('email emailChecked emailCheckedAt').lean()).filter((r) => needsCheck(r, now))

  const domainResults = new Map()
  const checkOnce = (domain) => {
    if (!domainResults.has(domain)) domainResults.set(domain, checkDomain(domain, resolver))
    return domainResults.get(domain)
  }

  const results = []
  let next = 0
  await Promise.all(Array.from({ length: CONCURRENCY }, async () => {
    while (next < recruiters.length) {
      const recruiter = recruiters[next++]
      const email = cleanEmail(recruiter.email)
      const status = !SYNTAX.test(email) || NO_REPLY.test(email) ? 'invalid' : await checkOnce(email.split('@')[1])
      results.push({ _id: recruiter._id, rawEmail: recruiter.email, email, status, changed: Boolean(recruiter.emailChecked) && recruiter.emailChecked !== email })
    }
  }))

  const count = (status) => results.filter((r) => r.status === status).length
  const summary = { checked: results.length, valid: count('valid'), invalid: count('invalid'), unknown: count('unknown') }

  if (results.length >= MIN_BATCH_FOR_SHARE && summary.invalid / results.length > MAX_INVALID_SHARE) {
    console.warn('[RecruiterEmailCheck] Too many failures at once, results not saved:', summary)
    return { ...summary, saved: false }
  }

  // An unknown result keeps the last status and is tried again on the next run.
  const writes = results.filter((r) => r.status !== 'unknown').map((r) => ({
    updateOne: {
      filter: { _id: r._id, email: r.rawEmail },
      update: {
        $set: { emailStatus: r.status, emailChecked: r.email, emailCheckedAt: new Date(now) },
        // A new address starts fresh: old mailbox results were about the old one.
        ...(r.changed ? { $unset: { mailboxStatus: 1, mailboxCheckedAt: 1, emailReports: 1 } } : {}),
      },
    },
  }))
  if (writes.length) await Recruiter.bulkWrite(writes, { ordered: false })
  return { ...summary, saved: true }
}

module.exports = { cleanEmail, checkRecruiterEmail, needsCheck, scrubRecruiterEmails }
