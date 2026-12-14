'use strict'

// Welcome-back email templates. Each one has a single goal and one main button,
// a subject that earns the open (personal, specific, curiosity or a number),
// and preheader text that finishes the thought. Techniques used, by email:
//   setup        endowed progress ("1 of 3 done"), smallest next step, 60-second promise
//   firstMatches payoff first: show real matches, not a pitch
//   fastApply    quick win: one concrete job and one-click cover letter
//   weekly       scale and freshness: real counts from this week
//   stillOpen    loss aversion: real matches that are still open today
//   whatsNew     win-back for older sign-ups: what changed since they left
//   breakup      "should I stop?" check-in; the classic last email that wins back
//                quiet subscribers and cleans the list of the ones who left
// Every number in these emails comes from the database at send time. Nothing is
// invented. No em dashes in copy (house style).

const { track, unsubscribeUrl } = require('./emailLinks')
const { SITE_URL } = require('./siteUrl')

const FROM = { name: 'Alice at Wander/Work', email: process.env.EMAIL_FROM || 'support@wanderwork.io' }
const BRAND = '#306770'
const FONT = "Manrope,Inter,'Segoe UI',Roboto,Helvetica,Arial,sans-serif"

const esc = (s) => String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;')
const fmt = (n) => Number(n || 0).toLocaleString('en-US')
// Subject lines read best short: "Therapeutic Specialist, Vision Care – Manitoba..." -> "Therapeutic Specialist".
const shortTitle = (t) => {
  const core = String(t || '').split(/\s[–\-|(]\s?|,|\(/)[0].trim()
  return core.length > 42 ? core.slice(0, 40).replace(/\s+\S*$/, '') + '...' : core
}

function jobLocation(job) {
  const loc = job.location
  if (Array.isArray(loc)) {
    const parts = loc.map((l) => (typeof l === 'string' ? l : [l?.city, l?.state, l?.country].filter(Boolean).join(', '))).filter(Boolean)
    return parts.slice(0, 2).join(' / ') || 'Remote'
  }
  return loc || 'Remote'
}

function jobRows(jobs, campaign) {
  return jobs.map((job, i) => {
    const id = job._id ? String(job._id) : ''
    const coverLetter = track(`${SITE_URL}/?signin=1&coverletter=1${id ? `&jobId=${id}` : ''}`, campaign, `job_${i + 1}_cover_letter`)
    const view = track(`${SITE_URL}/?signin=1`, campaign, `job_${i + 1}`)
    return `
    <tr><td style="padding:0 0 12px 0;">
      <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="border:1px solid #e2eaeb;border-radius:12px;">
        <tr><td style="padding:16px 18px;font-family:${FONT};">
          <a href="${view}" style="color:#111827;font-size:16px;font-weight:800;text-decoration:none;">${esc(job.title)}</a>
          <div style="color:#4b5563;font-size:13px;margin-top:4px;">${esc(job.company)} &middot; ${esc(jobLocation(job))}</div>
          <div style="margin-top:10px;"><a href="${coverLetter}" style="color:${BRAND};font-size:13px;font-weight:800;text-decoration:none;">Write my cover letter &rarr;</a></div>
        </td></tr>
      </table>
    </td></tr>`
  }).join('')
}

function button(label, href) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:8px 0 4px 0;"><tr><td style="border-radius:10px;background:${BRAND};">
    <a href="${href}" style="display:inline-block;padding:14px 28px;font-family:${FONT};font-size:15px;font-weight:800;color:#ffffff;text-decoration:none;border-radius:10px;">${esc(label)}</a>
  </td></tr></table>`
}

function checklist(items) {
  return `<table role="presentation" cellpadding="0" cellspacing="0" border="0" style="margin:4px 0 18px 0;">${items.map(([done, text]) => `
    <tr><td style="padding:4px 10px 4px 0;font-size:16px;color:${done ? BRAND : '#9ca3af'};font-family:${FONT};">${done ? '&#10003;' : '&#9675;'}</td>
    <td style="padding:4px 0;font-size:15px;color:${done ? '#6b7280' : '#111827'};font-family:${FONT};${done ? 'text-decoration:line-through;' : 'font-weight:700;'}">${esc(text)}</td></tr>`).join('')}</table>`
}

const p = (html) => `<p style="margin:0 0 16px 0;font-family:${FONT};font-size:15px;line-height:1.65;color:#374151;">${html}</p>`

function layout({ preheader, body, email, campaign }) {
  const unsub = unsubscribeUrl(email, 'product')
  const unsubAll = unsubscribeUrl(email, 'all')
  return `<!doctype html><html lang="en"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width,initial-scale=1">
<meta name="x-apple-disable-message-reformatting"><title>WanderWork</title></head>
<body style="margin:0;padding:0;background:#f4f6f7;">
<div style="display:none;max-height:0;overflow:hidden;opacity:0;">${esc(preheader)}&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;&#847;&zwnj;&nbsp;</div>
<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="background:#f4f6f7;"><tr><td align="center" style="padding:28px 12px;">
  <table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0" style="max-width:560px;">
    <tr><td style="padding:0 4px 16px 4px;font-family:${FONT};font-size:16px;font-weight:800;letter-spacing:2px;">
      <a href="${track(SITE_URL, campaign, 'logo')}" style="color:#111827;text-decoration:none;">WANDER<span style="opacity:.5;">/</span>WORK</a>
    </td></tr>
    <tr><td style="background:#ffffff;border-radius:16px;padding:32px 28px;">${body}</td></tr>
    <tr><td style="padding:18px 8px;font-family:${FONT};font-size:12px;line-height:1.6;color:#6b7280;">
      You're getting this because you signed up at wanderwork.io.<br>
      <a href="${unsub}" style="color:#6b7280;">Stop tips and reminders</a> &middot; <a href="${unsubAll}" style="color:#6b7280;">Unsubscribe from all emails</a><br>
      Wander/Work &middot; Remote jobs you can take anywhere
    </td></tr>
  </table>
</td></tr></table></body></html>`
}

const signoff = p('Alice<br><span style="color:#6b7280;font-size:13px;">WanderWork</span>')

// ctx: { email, firstName, complete, jobs, newJobs, totalJobs }
const TEMPLATES = {
  setup(ctx) {
    const hi = ctx.firstName ? `Hi ${esc(ctx.firstName)},` : 'Hi there,'
    const c = 'reengage_setup'
    return {
      subject: ctx.firstName ? `${ctx.firstName}, you're one step from your job matches` : `You're one step from your job matches`,
      preheader: 'Tell us the role you want and we start matching you with remote jobs today.',
      campaign: c,
      body: [
        p(`${hi}`),
        p(`Your WanderWork account is set up. There's one thing left before we can match you with jobs: tell us what you do.`),
        checklist([[true, 'Create your account'], [false, 'Add the role you want'], [false, 'Upload your resume (optional, makes matches sharper)']]),
        p(`It takes about a minute. Then we check <strong>${fmt(ctx.totalJobs)} live remote jobs</strong> against your profile and flag the ones you can actually do from where you live.`),
        button('Finish my profile', track(`${SITE_URL}/?setup=1`, c, 'cta')),
        p(`<span style="font-size:13px;color:#6b7280;">P.S. Adding your resume also unlocks tailored cover letters in one click.</span>`),
        signoff,
      ].join(''),
    }
  },

  firstMatches(ctx) {
    const c = 'reengage_first_matches'
    return {
      subject: `Your first ${ctx.jobs.length} job matches are in`,
      preheader: `${shortTitle(ctx.jobs[0]?.title)} at ${ctx.jobs[0]?.company} is at the top of your list.`,
      campaign: c,
      body: [
        p(ctx.firstName ? `Hi ${esc(ctx.firstName)},` : 'Hi there,'),
        p(`We matched your profile against every live remote job on WanderWork. These are the strongest fits right now:`),
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${jobRows(ctx.jobs, c)}</table>`,
        button('See all my matches', track(`${SITE_URL}/?signin=1`, c, 'cta')),
        signoff,
      ].join(''),
    }
  },

  fastApply(ctx) {
    const c = 'reengage_fast_apply'
    const top = ctx.jobs[0]
    if (!top) return TEMPLATES.setup(ctx)
    const cl = track(`${SITE_URL}/?signin=1&coverletter=1&jobId=${top._id}`, c, 'cta')
    return {
      subject: `Apply to ${shortTitle(top.title)} in 60 seconds`,
      preheader: `A cover letter written for ${top.company}, from your own profile, in one click.`,
      campaign: c,
      body: [
        p(ctx.firstName ? `Hi ${esc(ctx.firstName)},` : 'Hi there,'),
        p(`Writing a cover letter for every job is the part most people put off. So we do the first draft for you.`),
        p(`<strong>${esc(top.title)}</strong> at <strong>${esc(top.company)}</strong> is one of your top matches. Here's how fast you can apply:`),
        checklist([[false, 'Open the job'], [false, 'Tap "Write my cover letter"'], [false, 'Review it and apply on the company site']]),
        button(`Write my ${top.company} cover letter`, cl),
        p(`<span style="font-size:13px;color:#6b7280;">It's written from your resume and the job post, so it sounds like you, not a template.</span>`),
        signoff,
      ].join(''),
    }
  },

  weekly(ctx) {
    const c = 'reengage_weekly'
    const has = ctx.jobs.length > 0
    return {
      subject: has ? `${fmt(ctx.newJobs)} new remote jobs this week. A few look like you.` : `${fmt(ctx.newJobs)} new remote jobs landed this week`,
      preheader: has ? `Including ${shortTitle(ctx.jobs[0].title)} at ${ctx.jobs[0].company}.` : 'Tell us the role you want and we will pick out the ones that fit.',
      campaign: c,
      body: [
        p(ctx.firstName ? `Hi ${esc(ctx.firstName)},` : 'Hi there,'),
        p(`This week we added <strong>${fmt(ctx.newJobs)} new remote jobs</strong> from companies hiring on Greenhouse, Lever, Ashby, Workday and more. Each one is checked for where you're allowed to work from, so you don't find out it's US-only halfway through applying.`),
        has
          ? p('Here are the ones that match you best:') + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${jobRows(ctx.jobs, c)}</table>` + button("See this week's matches", track(`${SITE_URL}/?signin=1`, c, 'cta'))
          : p('Add the role you want and we will pick out the ones that fit you.') + button('Show me my matches', track(`${SITE_URL}/?setup=1`, c, 'cta')),
        signoff,
      ].join(''),
    }
  },

  stillOpen(ctx) {
    const c = 'reengage_still_open'
    if (!ctx.jobs.length) return TEMPLATES.weekly(ctx)
    return {
      subject: ctx.firstName ? `${ctx.firstName}, these matches are still open (for now)` : 'Your matches are still open (for now)',
      preheader: 'Remote roles draw applicants from everywhere. Early applications get read first.',
      campaign: c,
      body: [
        p(ctx.firstName ? `Hi ${esc(ctx.firstName)},` : 'Hi there,'),
        p(`Remote jobs draw applicants from everywhere, so they tend to fill fast. The roles below were matched to you and are <strong>still taking applications today</strong>:`),
        `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${jobRows(ctx.jobs, c)}</table>`,
        button("Apply while they're open", track(`${SITE_URL}/?signin=1`, c, 'cta')),
        signoff,
      ].join(''),
    }
  },

  whatsNew(ctx) {
    const c = 'reengage_whats_new'
    return {
      subject: ctx.firstName ? `${ctx.firstName}, a lot has changed at WanderWork` : 'A lot has changed at WanderWork since you signed up',
      preheader: `${fmt(ctx.totalJobs)} live remote jobs, location checks and one-click cover letters.`,
      campaign: c,
      body: [
        p(ctx.firstName ? `Hi ${esc(ctx.firstName)},` : 'Hi there,'),
        p(`It's been a while since you signed up, and WanderWork has grown a lot since then:`),
        checklist([
          [false, `${fmt(ctx.totalJobs)} live remote jobs, ${fmt(ctx.newJobs)} of them added this week`],
          [false, "Every job checked for where you're allowed to work from"],
          [false, 'Tailored cover letters in one click'],
          [false, 'Your best matches in your inbox every Tuesday'],
        ]).replace(/&#9675;/g, '&#9733;').replace(/color:#9ca3af/g, `color:${BRAND}`),
        ctx.jobs.length
          ? p('A few that match you right now:') + `<table role="presentation" width="100%" cellpadding="0" cellspacing="0" border="0">${jobRows(ctx.jobs, c)}</table>` + button('See all my matches', track(`${SITE_URL}/?signin=1`, c, 'cta'))
          : p('Tell us the role you want (about a minute) and we will start matching you.') + button('Finish my profile', track(`${SITE_URL}/?setup=1`, c, 'cta')),
        signoff,
      ].join(''),
    }
  },

  breakup(ctx) {
    const c = 'reengage_breakup'
    return {
      subject: 'Should I stop sending you jobs?',
      preheader: "One click to keep your matches coming, or one click and we'll leave you alone.",
      campaign: c,
      body: [
        p(ctx.firstName ? `Hi ${esc(ctx.firstName)},` : 'Hi there,'),
        p(`I haven't seen you on WanderWork in a while, so I wanted to check in instead of filling up your inbox.`),
        p(`If you're still looking for remote work, click below and we'll keep your matches coming. There are <strong>${fmt(ctx.newJobs)} new remote jobs</strong> from this week waiting to be sorted for you.`),
        button('Yes, keep me posted', track(`${SITE_URL}/?signin=1`, c, 'cta')),
        p(`If you've found something, congratulations. You can <a href="${unsubscribeUrl(ctx.email, 'product')}" style="color:${BRAND};">stop these emails here</a> and we won't send another reminder.`),
        p('Either way, thanks for giving us a try.'),
        signoff,
      ].join(''),
    }
  },
}

function reengagementEmail(template, ctx) {
  const t = (TEMPLATES[template] || TEMPLATES.weekly)(ctx)
  return {
    from: FROM,
    subject: t.subject,
    html: layout({ preheader: t.preheader, body: t.body, email: ctx.email, campaign: t.campaign }),
    campaign: t.campaign,
  }
}

module.exports = { reengagementEmail, TEMPLATES }
