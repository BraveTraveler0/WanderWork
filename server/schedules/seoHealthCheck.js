'use strict'

// Daily check of what Google sees, from the outside, through the real domain.
// In Dec 2026 the jobs sitemap silently returned 500 with no URLs for days and
// nobody knew until Search Console filled with errors. This job catches that
// class of problem within a day and emails the owner (via sendAlert, at most
// once a day across both server instances).
//
// Checks:
// - sitemap index, robots.txt and every child sitemap answer 200 with URLs in them
// - the jobs sitemap lists a sane number of jobs
// - a sample of job pages from the sitemap answer 200, are indexable and
//   carry a www canonical
// - a closed job answers 410/404 (never 200, never 5xx)
// - the bare domain redirects to www in one permanent hop
//
// Env (optional): SEO_HEALTH_MIN_JOBS (default 500).

const cron = require('node-cron')
const axios = require('axios')
const { SITE_URL } = require('../utils/siteUrl')
const { sendAlert, checkOpenAIAccess } = require('../utils/creditAlerts')

// Daily 9am EST = 14:00 UTC
const SCHEDULE = '0 14 * * *'
const UA = 'Mozilla/5.0 (compatible; WanderWorkHealthCheck/1.0)'
const BARE_URL = SITE_URL.replace('://www.', '://')

const get = (url, opts = {}) => axios.get(url, {
  timeout: 60000,
  maxRedirects: 0,
  validateStatus: () => true,
  headers: { 'User-Agent': UA },
  responseType: 'text',
  transformResponse: (d) => d,
  ...opts,
})

const locs = (xml) => (String(xml || '').match(/<loc>[^<]+<\/loc>/g) || []).map((l) => l.slice(5, -6))

async function runSeoHealthCheck() {
  const problems = []
  const minJobs = Number(process.env.SEO_HEALTH_MIN_JOBS) || 500

  // robots.txt
  try {
    const r = await get(`${SITE_URL}/robots.txt`)
    if (r.status !== 200) problems.push(`robots.txt answered ${r.status}.`)
    else if (!r.data.includes(`Sitemap: ${SITE_URL}/sitemap.xml`)) problems.push(`robots.txt does not point at ${SITE_URL}/sitemap.xml.`)
  } catch (e) { problems.push(`robots.txt could not be fetched: ${e.message}`) }

  // Sitemap index and children
  let jobUrls = []
  try {
    const idx = await get(`${SITE_URL}/sitemap.xml`)
    const children = idx.status === 200 ? locs(idx.data) : []
    if (idx.status !== 200) problems.push(`sitemap.xml answered ${idx.status}.`)
    else if (!children.length) problems.push('sitemap.xml lists no sitemaps.')
    for (const child of children) {
      if (!child.startsWith(`${SITE_URL}/`)) problems.push(`sitemap.xml lists a non-www sitemap: ${child}`)
      const r = await get(child)
      const urls = r.status === 200 ? locs(r.data) : []
      if (r.status !== 200) problems.push(`${child} answered ${r.status} (Google gets no URLs from it).`)
      else if (!urls.length) problems.push(`${child} has no URLs in it.`)
      const offHost = urls.filter((u) => !u.startsWith(`${SITE_URL}/`))
      if (offHost.length) problems.push(`${child} has ${offHost.length} non-www URLs, e.g. ${offHost[0]}`)
      if (child.endsWith('/jobs-live.xml')) {
        jobUrls = urls
        if (r.status === 200 && urls.length < minJobs) problems.push(`${child} lists only ${urls.length} jobs (expected at least ${minJobs}).`)
        // Google reads at most 50,000 URLs per sitemap; the route caps at 49,000.
        if (urls.length >= 45000) problems.push(`${child} has ${urls.length} jobs, close to the 49,000 cap. Split it into numbered pages so new jobs are not left out.`)
      }
    }
  } catch (e) { problems.push(`Sitemaps could not be fetched: ${e.message}`) }

  // Sample of live job pages
  const sample = jobUrls.length ? [0, Math.floor(jobUrls.length / 2), jobUrls.length - 1].map((i) => jobUrls[i]) : []
  for (const url of [...new Set(sample)]) {
    try {
      const r = await get(url)
      if (r.status !== 200) { problems.push(`Job page from the sitemap answered ${r.status}: ${url}`); continue }
      if (/name="robots"[^>]*noindex/i.test(r.data)) problems.push(`Job page is noindex: ${url}`)
      if (!r.data.includes(`rel="canonical" href="${url}"`)) problems.push(`Job page canonical is missing or not its own www URL: ${url}`)
      // A job whose posting states no location carries no JobPosting data on
      // purpose (Google requires a country on remote postings); its pill reads
      // just "Remote". Any job that names a location must have the data, with
      // applicantLocationRequirements in it.
      const statesLocation = r.data.includes('class="meta-pill">Remote (')
      if (statesLocation && !r.data.includes('"JobPosting"')) problems.push(`Job page has no JobPosting data: ${url}`)
      if (r.data.includes('"JobPosting"') && !r.data.includes('"applicantLocationRequirements"')) problems.push(`Job page JobPosting is missing applicantLocationRequirements: ${url}`)
    } catch (e) { problems.push(`Job page could not be fetched (${e.message}): ${url}`) }
  }

  // Job landing pages must arrive with real job links in the HTML (server-rendered),
  // not just the empty app shell.
  for (const p of ['remote-jobs', 'digital-nomad-jobs', 'work-from-home-jobs']) {
    try {
      const r = await get(`${SITE_URL}/${p}`)
      const links = (String(r.data).match(/href="[^"]*\/jobs\//g) || []).length
      if (r.status !== 200) problems.push(`/${p} answered ${r.status}.`)
      else if (links < 10) problems.push(`/${p} has only ${links} job links in its HTML (server rendering may be broken).`)
      else if (!String(r.data).includes(`rel="canonical" href="${SITE_URL}/${p}"`)) problems.push(`/${p} is missing its canonical tag.`)
    } catch (e) { problems.push(`/${p} could not be fetched: ${e.message}`) }
  }

  // A closed job must say so, not 200 (soft 404) or 5xx
  try {
    const r = await get(`${SITE_URL}/jobs/health-check-closed-job-000000000000000000000000`)
    if (r.status !== 410 && r.status !== 404) problems.push(`A closed job URL answered ${r.status} (expected 410).`)
  } catch (e) { problems.push(`Closed job check failed: ${e.message}`) }

  // Bare domain must 301/308 straight to www
  try {
    const r = await get(`${BARE_URL}/remote-jobs`)
    const loc = r.headers.location || ''
    if (![301, 308].includes(r.status) || !loc.startsWith(SITE_URL)) problems.push(`${BARE_URL}/remote-jobs answered ${r.status} -> ${loc || 'no redirect'} (expected a permanent redirect to ${SITE_URL}).`)
  } catch (e) { problems.push(`Bare domain check failed: ${e.message}`) }

  if (problems.length) {
    console.error('[seo-health] Problems found:\n  ' + problems.join('\n  '))
    await sendAlert('seo_health', `WanderWork SEO check: ${problems.length} problem${problems.length === 1 ? '' : 's'} found`, [
      'The daily search engine health check found problems that will show up as errors in Google Search Console if left alone:',
      ...problems.map((p) => `• ${p}`),
      'Search Console: https://search.google.com/search-console',
    ])
  } else {
    console.log(`[seo-health] OK (${jobUrls.length} jobs in sitemap)`)
  }
  return problems
}

function initSeoHealthCheck() {
  cron.schedule(SCHEDULE, () => { runSeoHealthCheck().catch((e) => console.error('[seo-health] run failed:', e.message)) }, { timezone: 'UTC' })
  // Second daily OpenAI key check, independent of the Capital Watch job (alerts dedupe per day).
  cron.schedule(SCHEDULE, () => { checkOpenAIAccess().catch((e) => console.error('[openai-check] run failed:', e.message)) }, { timezone: 'UTC' })
  console.log('[seo-health] Daily SEO health check scheduled (14:00 UTC)')
}

module.exports = { initSeoHealthCheck, runSeoHealthCheck }
