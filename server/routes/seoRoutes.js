'use strict'

const express = require('express')
const mongoose = require('mongoose')
const router = express.Router()
const { resolveBlogImage } = require('../config/blogImages')

const { SITE_URL: APP_URL } = require('../utils/siteUrl')
const { extractSalaryFromText } = require('../utils/jobSignals')
const BACKEND_URL = process.env.BACKEND_URL || 'https://wanderwork-backend-server.onrender.com'

// ─── Helpers ──────────────────────────────────────────────────────────────────

function xmlDate(d) {
  return d ? new Date(d).toISOString() : new Date().toISOString()
}

function escapeXml(str) {
  if (!str) return ''
  return String(str)
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&apos;')
}

function jobSlug(job) {
  const title = String(job.title || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const company = String(job.company || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')
  const id = String(job._id)
  return `${title}-at-${company}-${id}`
}

// ─── IndexNow key verification file ──────────────────────────────────────────
// IndexNow requires hosting a key file at a known URL to prove domain ownership.
// Set INDEXNOW_KEY in .env, then submit https://www.wanderwork.io/feeds/indexnow-{key}.txt to Bing.

router.get('/feeds/indexnow-:key.txt', (req, res) => {
  const key = process.env.INDEXNOW_KEY
  if (!key || req.params.key !== key) return res.status(404).send('Not found')
  res.setHeader('Content-Type', 'text/plain; charset=utf-8')
  res.send(key)
})

// ─── Sitemap index ───────────────────────────────────────────────────────────

router.get('/sitemap.xml', (req, res) => {
  res.setHeader('Content-Type', 'application/xml; charset=utf-8')
  res.setHeader('Cache-Control', 'public, max-age=3600')
  const now = xmlDate(new Date())
  res.send(`<?xml version="1.0" encoding="UTF-8"?>
<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
  <sitemap>
    <loc>${APP_URL}/sitemaps/static.xml</loc>
    <lastmod>${now}</lastmod>
  </sitemap>
  <sitemap>
    <loc>${APP_URL}/sitemaps/jobs-live.xml</loc>
    <lastmod>${now}</lastmod>
  </sitemap>
  <sitemap>
    <loc>${APP_URL}/sitemaps/blog.xml</loc>
    <lastmod>${now}</lastmod>
  </sitemap>
</sitemapindex>`)
})

// ─── Static pages sitemap ─────────────────────────────────────────────────────

router.get('/sitemaps/static.xml', async (req, res) => {
  res.setHeader('Content-Type', 'application/xml; charset=utf-8')
  res.setHeader('Cache-Control', 'public, max-age=86400')
  const now = xmlDate(new Date())

  const staticPages = [
    { url: '/', priority: '1.0', changefreq: 'daily' },
    { url: '/remote-jobs', priority: '1.0', changefreq: 'hourly' },
    { url: '/digital-nomad-jobs', priority: '0.9', changefreq: 'hourly' },
    { url: '/work-from-home-jobs', priority: '0.9', changefreq: 'hourly' },
    { url: '/ai-job-search', priority: '0.8', changefreq: 'weekly' },
    { url: '/resume-cover-letter-ai', priority: '0.8', changefreq: 'weekly' },
    { url: '/about', priority: '0.6', changefreq: 'monthly' },
    { url: '/privacy', priority: '0.3', changefreq: 'monthly' },
    { url: '/support', priority: '0.3', changefreq: 'monthly' },
  ]

  const urls = staticPages.map(p => `  <url>
    <loc>${APP_URL}${p.url}</loc>
    <lastmod>${p.lastmod || now}</lastmod>
    <changefreq>${p.changefreq}</changefreq>
    <priority>${p.priority}</priority>
  </url>`).join('\n')

  res.send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">
${urls}
</urlset>`)
})

// ─── Blog sitemap ─────────────────────────────────────────────────────────────
// Each article carries its real last-edited date and its lead image. If the
// database is not reachable the sitemap still lists the blog home page.

router.get('/sitemaps/blog.xml', async (req, res) => {
  res.setHeader('Content-Type', 'application/xml; charset=utf-8')
  res.setHeader('Cache-Control', 'public, max-age=900')

  let posts = []
  try {
    if (mongoose.connection.readyState === 1) {
      posts = await mongoose.connection.collection('aonverse.blogposts')
        .find({ deletedAt: null }, { projection: { slug: 1, title: 1, image: 1, updatedAt: 1, publishedAt: 1 } })
        .sort({ publishedAt: -1 }).limit(5000).toArray()
    }
  } catch (err) {
    console.error('[SEO] blog sitemap error:', err.message)
  }

  const modified = (post) => new Date(post.updatedAt || post.publishedAt || Date.now()).getTime()
  const newest = posts.length ? Math.max(...posts.map(modified)) : Date.now()

  const urls = posts.map((post) => `  <url>
    <loc>${APP_URL}/blog/${encodeURIComponent(post.slug)}</loc>
    <lastmod>${xmlDate(modified(post))}</lastmod>
    <changefreq>monthly</changefreq>
    <priority>0.7</priority>
    <image:image>
      <image:loc>${escapeXml(resolveBlogImage(post.image, APP_URL).url)}</image:loc>
      <image:title>${escapeXml(post.title)}</image:title>
    </image:image>
  </url>`).join('\n')

  res.send(`<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
  <url>
    <loc>${APP_URL}/blog</loc>
    <lastmod>${xmlDate(newest)}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.8</priority>
  </url>
${urls}
</urlset>`)
})

// ─── Live jobs sitemap ────────────────────────────────────────────────────────

// Last good jobs sitemap. If a later query fails (database blip, cold start,
// a limit like the Dec 2026 sort-memory error), Google still gets the full
// list, not an empty 500, and the daily SEO health check emails the owner.
let lastGoodJobsSitemap = null

router.get('/sitemaps/jobs-live.xml', async (req, res) => {
  try {
    const col = mongoose.connection.collection('jobseeker.jobs')
    // No date filter: purgeJobs already removes stale/low-quality jobs.
    // The sitemap reflects whatever is live in the DB right now. Jobs store
    // date_posted; the old code read datePosted (never set), so every job's
    // lastmod was "now" on every fetch and Google learned to ignore it.
    // Sort in Node, not in Mongo: a database sort over the whole collection
    // holds full job documents in memory and fails past Mongo's 32 MB limit
    // (QueryExceededMemoryLimitNoDiskUseAllowed), which made this sitemap a 500.
    const jobs = (await col.find(
      {},
      { projection: { _id: 1, title: 1, company: 1, date_posted: 1, datePosted: 1 } }
    ).toArray())
      .sort((a, b) => postedDateOf(b) - postedDateOf(a))
      .slice(0, 49000)

    res.setHeader('Content-Type', 'application/xml; charset=utf-8')
    res.setHeader('Cache-Control', 'public, max-age=1800')

    const urls = jobs.map(job => {
      const slug = jobSlug(job)
      const lastmod = xmlDate(postedDateOf(job))
      return `  <url>
    <loc>${APP_URL}/jobs/${slug}</loc>
    <lastmod>${lastmod}</lastmod>
    <changefreq>weekly</changefreq>
    <priority>0.7</priority>
  </url>`
    }).join('\n')

    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"
        xmlns:image="http://www.google.com/schemas/sitemap-image/1.1">
${urls}
</urlset>`
    if (jobs.length) lastGoodJobsSitemap = xml
    res.send(xml)
  } catch (err) {
    console.error('[SEO] jobs sitemap error:', err.message)
    if (lastGoodJobsSitemap) {
      res.setHeader('Content-Type', 'application/xml; charset=utf-8')
      res.setHeader('Cache-Control', 'public, max-age=300')
      return res.send(lastGoodJobsSitemap)
    }
    res.status(500).send('<?xml version="1.0" encoding="UTF-8"?><urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9"/>')
  }
})

// ─── Public job feed (JSON) ───────────────────────────────────────────────────

router.get('/feeds/jobs.json', async (req, res) => {
  try {
    const col = mongoose.connection.collection('jobseeker.jobs')
    const cutoff = new Date(Date.now() - 90 * 24 * 60 * 60 * 1000) // match purge window

    const jobs = await col.find(
      { date_posted: { $gte: cutoff } },
      {
        projection: {
          _id: 1, title: 1, company: 1, url: 1, salary: 1,
          jobType: 1, job_type: 1, date_posted: 1, datePosted: 1, description_short: 1,
          has_recruiter: 1, tags: 1, location: 1,
        },
      }
    ).sort({ date_posted: -1 }).limit(500).toArray()

    const items = jobs.map(job => ({
      id: String(job._id),
      title: job.title,
      company: job.company,
      url: `${APP_URL}/jobs/${jobSlug(job)}`,
      applyUrl: job.url,
      salary: job.salary || null,
      employmentType: job.jobType || null,
      datePosted: postedDateOf(job).toISOString().split("T")[0],
      description: job.description_short || null,
      remote: true,
      location: job.location || null,
      tags: job.tags || [],
    }))

    res.setHeader('Content-Type', 'application/json; charset=utf-8')
    res.setHeader('Cache-Control', 'public, max-age=1800')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.json({ updated: new Date().toISOString(), count: items.length, jobs: items })
  } catch (err) {
    console.error('[SEO] jobs feed error:', err.message)
    res.status(500).json({ error: 'Feed temporarily unavailable' })
  }
})

// ─── Public job feed (XML/RSS) ────────────────────────────────────────────────

router.get('/feeds/jobs.xml', async (req, res) => {
  try {
    const col = mongoose.connection.collection('jobseeker.jobs')
    const cutoff = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000)

    const jobs = await col.find(
      { date_posted: { $gte: cutoff } },
      { projection: { _id: 1, title: 1, company: 1, url: 1, salary: 1, jobType: 1, date_posted: 1, datePosted: 1, description_short: 1 } }
    ).sort({ date_posted: -1 }).limit(500).toArray()

    const items = jobs.map(job => {
      const slug = jobSlug(job)
      const pubDate = postedDateOf(job).toUTCString()
      return `    <item>
      <title>${escapeXml(job.title)}: ${escapeXml(job.company)}</title>
      <link>${APP_URL}/jobs/${slug}</link>
      <guid isPermaLink="true">${APP_URL}/jobs/${slug}</guid>
      <pubDate>${pubDate}</pubDate>
      <description>${escapeXml(job.description_short || '')}</description>
      <category>Remote Jobs</category>
    </item>`
    }).join('\n')

    res.setHeader('Content-Type', 'application/rss+xml; charset=utf-8')
    res.setHeader('Cache-Control', 'public, max-age=1800')
    res.setHeader('Access-Control-Allow-Origin', '*')
    res.send(`<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:atom="http://www.w3.org/2005/Atom">
  <channel>
    <title>WanderWork: Remote Jobs Feed</title>
    <link>${APP_URL}/remote-jobs</link>
    <description>Fresh remote, work-from-home, and digital nomad-friendly jobs updated every 6 hours.</description>
    <language>en-us</language>
    <lastBuildDate>${new Date().toUTCString()}</lastBuildDate>
    <atom:link href="${APP_URL}/feeds/jobs.xml" rel="self" type="application/rss+xml"/>
${items}
  </channel>
</rss>`)
  } catch (err) {
    console.error('[SEO] RSS feed error:', err.message)
    res.status(500).send('<?xml version="1.0"?><rss version="2.0"><channel></channel></rss>')
  }
})

// ─── Individual job page (SSR) ───────────────────────────────────────────────

// JSON-LD goes inside a <script> tag, so "<" must not be able to close it.
const jsonLd = (data) => JSON.stringify(data).replace(/</g, '\\u003c')

// Google only reads a salary given as numbers. Turns text such as "$90k - $120k"
// or "$45/hour" into that form, and returns null when no amount can be read.
function salarySchema(salary) {
  const text = String(salary || '')
  const amounts = (text.match(/\d[\d,]*(?:\.\d+)?\s*k?/gi) || [])
    .map((part) => parseFloat(part.replace(/,/g, '')) * (/k$/i.test(part.trim()) ? 1000 : 1))
    .filter((n) => Number.isFinite(n) && n > 0)
  if (!amounts.length || amounts.length > 2) return null
  const unitText = /hour|\/\s*hr|hourly/i.test(text) ? 'HOUR' : /month/i.test(text) ? 'MONTH' : 'YEAR'
  const currency = /€|eur/i.test(text) ? 'EUR' : /£|gbp/i.test(text) ? 'GBP' : 'USD'
  const [min, max] = [Math.min(...amounts), Math.max(...amounts)]
  // A yearly figure this small means the text was not read correctly (for example "60.000").
  if (unitText === 'YEAR' && min < 1000) return null
  // Nor is one this large: two numbers ran together ("$179,300,152").
  if (max > 5000000) return null
  const value = min === max
    ? { '@type': 'QuantitativeValue', value: min, unitText }
    : { '@type': 'QuantitativeValue', minValue: min, maxValue: max, unitText }
  return { '@type': 'MonetaryAmount', currency, value }
}

function postedDateOf(job) {
  const raw = job.date_posted || job.datePosted
  const given = raw ? new Date(raw) : null
  if (given && !Number.isNaN(given.getTime())) return given
  if (job._id && typeof job._id.getTimestamp === 'function') return job._id.getTimestamp()
  return new Date()
}

// Google's employmentType values. Importers store free text ("Full-time",
// "Internship", "Contract", "Part-Time"...); everything used to be sent as
// FULL_TIME or CONTRACTOR, so internships never showed as internships.
function employmentTypeOf(job) {
  const t = String(job.job_type || job.jobType || '').toLowerCase()
  if (/intern|co-?op/.test(t) || /\b(intern|internship|co-?op)\b/i.test(job.title || '')) return 'INTERN'
  if (/part/.test(t)) return 'PART_TIME'
  if (/contract|freelance|1099/.test(t)) return 'CONTRACTOR'
  if (/temp/.test(t)) return 'TEMPORARY'
  return 'FULL_TIME'
}

const EMPLOYMENT_LABEL = { INTERN: 'Internship', PART_TIME: 'Part-time', CONTRACTOR: 'Contract', TEMPORARY: 'Temporary', FULL_TIME: 'Full-time' }

// Who can apply, from the regions the importers detect. Google requires at
// least one Country on every 100% remote (TELECOMMUTE) posting; leaving the
// field out is the critical "Missing field applicantLocationRequirements"
// error, not "open to anyone". So region labels expand to the countries they
// certainly include (a safe subset: "Europe" can mean the EU, so the UK is
// left out of it), and a job the posting says is open worldwide lists the
// countries most of our applicants are in.
const REGION_NAMES = { US: 'United States', UK: 'United Kingdom' }
const EU_EEA = ['Austria', 'Belgium', 'Bulgaria', 'Croatia', 'Cyprus', 'Czechia', 'Denmark', 'Estonia', 'Finland', 'France', 'Germany', 'Greece', 'Hungary', 'Ireland', 'Italy', 'Latvia', 'Lithuania', 'Luxembourg', 'Malta', 'Netherlands', 'Poland', 'Portugal', 'Romania', 'Slovakia', 'Slovenia', 'Spain', 'Sweden', 'Norway', 'Iceland', 'Switzerland']
const LATAM = ['Mexico', 'Brazil', 'Argentina', 'Colombia', 'Chile', 'Peru', 'Uruguay', 'Costa Rica', 'Ecuador', 'Guatemala', 'Dominican Republic', 'Panama', 'Bolivia', 'Paraguay']
const APAC = ['Australia', 'New Zealand', 'Japan', 'Singapore', 'India', 'Philippines', 'Malaysia', 'Indonesia', 'Vietnam', 'Thailand', 'South Korea']
const REGION_COUNTRIES = {
  Europe: EU_EEA,
  EMEA: [...EU_EEA, 'United Kingdom', 'Israel', 'United Arab Emirates', 'Saudi Arabia', 'Egypt', 'South Africa', 'Nigeria', 'Kenya', 'Morocco'],
  'North America': ['United States', 'Canada'],
  LATAM,
  Americas: ['United States', 'Canada', ...LATAM],
  APAC,
}
const WORLDWIDE = [...new Set(['United States', 'Canada', 'United Kingdom', ...REGION_COUNTRIES.EMEA, ...LATAM, ...APAC, 'Serbia', 'Ukraine', 'Turkey', 'Pakistan', 'Bangladesh'])]
const WORLDWIDE_LABELS = new Set(['Worldwide', 'Global', 'Anywhere'])

function applicantLocations(job) {
  const regions = (Array.isArray(job.remote_regions) ? job.remote_regions : []).filter(Boolean)
  const worldwide = job.remote_scope === 'Worldwide' || regions.some(r => WORLDWIDE_LABELS.has(r))
  const names = worldwide
    ? WORLDWIDE
    : regions.flatMap(r => REGION_COUNTRIES[r] || [REGION_NAMES[r] || r])
  const countries = [...new Set(names)]
  // No stated location at all: there is no country we could honestly name.
  if (!countries.length) return null
  const list = countries.map(name => ({ '@type': 'Country', name }))
  return list.length === 1 ? list[0] : list
}

// Full posting text, stored for jobs that come straight from the employer's
// own ATS. Pages used to show only the ~400-character summary (about 140
// words a page), which is what "Crawled, currently not indexed" usually means.
function fullDescriptionOf(job) {
  const text = String(job.description_full || '').trim()
  return text.length > String(job.description_short || '').length + 200 ? text : ''
}

// The stored text has its line breaks collapsed, so it is split back into
// short paragraphs of about three sentences for reading.
function paragraphsHtml(text) {
  const sentences = text.match(/[^.!?]+[.!?]+(?:["')\]]+)?|[^.!?]+$/g) || [text]
  const paras = []
  for (let i = 0; i < sentences.length; i += 3) paras.push(sentences.slice(i, i + 3).join(' ').trim())
  return paras.filter(Boolean).map(p => `<p>${escapeXml(p)}</p>`).join('\n')
}

function jobPageHtml(job) {
  const title = escapeXml(job.title || 'Job')
  const company = escapeXml(job.company || '')
  const description = escapeXml(job.description_short || '')
  // The stored salary when it reads as a real amount; otherwise the pay range
  // the full posting states (older imports missed ranges written with HTML
  // entities, cents or no commas). Junk such as "$8" is not shown.
  const salaryText = [job.salary, extractSalaryFromText(job.description_full)].find((s) => salarySchema(s)) || null
  const salary = salaryText ? escapeXml(salaryText) : null
  const employmentType = employmentTypeOf(job)
  const jobType = EMPLOYMENT_LABEL[employmentType]
  const fullDescription = fullDescriptionOf(job)
  const applyUrl = job.url || APP_URL
  // Google requires datePosted on every JobPosting. When the source gave no date (or an
  // unreadable one), use the time we added the job, which the ObjectId always carries.
  const posted = postedDateOf(job)
  const datePosted = posted.toISOString().split('T')[0]
  // A job stays listed while its board still shows it (purgeJobs removes it a
  // week after it disappears), so it is valid 30 days past the last time we
  // saw it. Counting from the posted date marked every live job older than a
  // month as expired.
  const lastSeen = new Date(job.last_seen_at || job.updatedAt || posted)
  const validThrough = new Date(Math.max(lastSeen.getTime(), posted.getTime()) + 30 * 24 * 60 * 60 * 1000).toISOString()
  const applicantLocationRequirements = applicantLocations(job)
  const slug = jobSlug(job)
  const canonicalUrl = `${APP_URL}/jobs/${slug}`
  const tags = Array.isArray(job.tags) ? job.tags.slice(0, 8) : []

  const baseSalary = salarySchema(salaryText)

  // JobPosting JSON-LD
  const schema = {
    '@context': 'https://schema.org',
    '@type': 'JobPosting',
    '@id': `${canonicalUrl}#job`,
    title: job.title || '',
    description: fullDescription ? paragraphsHtml(fullDescription) : (job.description_short || ''),
    datePosted,
    validThrough,
    employmentType,
    hiringOrganization: {
      '@type': 'Organization',
      name: job.company || '',
      ...(job.company_url ? { sameAs: job.company_url } : {}),
    },
    identifier: {
      '@type': 'PropertyValue',
      name: job.company || '',
      value: String(job._id),
    },
    jobLocationType: 'TELECOMMUTE',
    applicantLocationRequirements,
    url: canonicalUrl,
    directApply: Boolean(job.ats_direct),
    ...(baseSalary ? { baseSalary } : {}),
  }

  const breadcrumbSchema = {
    '@context': 'https://schema.org',
    '@type': 'BreadcrumbList',
    itemListElement: [
      { '@type': 'ListItem', position: 1, name: 'Remote Jobs', item: `${APP_URL}/remote-jobs` },
      { '@type': 'ListItem', position: 2, name: `${job.title} at ${job.company}`, item: canonicalUrl },
    ],
  }

  const metaDesc = `Apply for ${job.title} at ${job.company}. ${salaryText ? `Salary: ${salaryText}. ` : ''}Remote position${datePosted ? ` posted ${datePosted}` : ''}. View full job details and generate a tailored resume and cover letter.`
  const tagPills = tags.map(t => `<span class="tag">${escapeXml(String(t))}</span>`).join('')

  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>${title} at ${company}: Remote Job | WanderWork</title>
  <meta name="description" content="${escapeXml(metaDesc)}"/>
  <meta name="robots" content="index, follow"/>
  <link rel="canonical" href="${canonicalUrl}"/>
  <meta property="og:type" content="website"/>
  <meta property="og:title" content="${title} at ${company} | WanderWork"/>
  <meta property="og:description" content="${escapeXml(metaDesc)}"/>
  <meta property="og:url" content="${canonicalUrl}"/>
  <meta property="og:site_name" content="WanderWork"/>
  <meta name="twitter:card" content="summary"/>
  <meta name="twitter:title" content="${title} at ${company} | WanderWork"/>
  <meta name="twitter:description" content="${escapeXml(metaDesc)}"/>
  ${applicantLocationRequirements ? `<script type="application/ld+json">${jsonLd(schema)}</script>` : ''}
  <script type="application/ld+json">${jsonLd(breadcrumbSchema)}</script>
  <style>
    *{box-sizing:border-box;margin:0;padding:0}
    body{font-family:system-ui,-apple-system,sans-serif;background:#f4f6f7;color:#1f2937;line-height:1.6}
    .wrap{max-width:760px;margin:0 auto;padding:32px 20px 64px}
    .brand{display:block;font-size:13px;font-weight:700;letter-spacing:3px;color:#306770;margin-bottom:24px;text-decoration:none}
    .card{background:#fff;border-radius:20px;padding:40px;box-shadow:0 4px 24px rgba(0,0,0,.07);margin-bottom:20px}
    .breadcrumb{font-size:12px;color:#9ca3af;margin-bottom:20px}
    .breadcrumb a{color:#306770;text-decoration:none}
    .breadcrumb span{margin:0 6px}
    .badge{display:inline-block;background:#f0f7f8;color:#306770;font-size:11px;font-weight:700;letter-spacing:.8px;text-transform:uppercase;padding:4px 10px;border-radius:6px;margin-bottom:16px}
    h1{font-size:26px;font-weight:800;color:#1f2937;margin-bottom:6px;line-height:1.25}
    .company{font-size:16px;color:#4b6a73;font-weight:600;margin-bottom:20px}
    .meta-row{display:flex;flex-wrap:wrap;gap:12px;margin-bottom:24px}
    .meta-pill{background:#f0f7f8;color:#306770;font-size:12px;font-weight:600;padding:5px 12px;border-radius:20px}
    .salary{background:#e6f4f1;color:#1e5560}
    .section-label{font-size:11px;font-weight:700;color:#306770;text-transform:uppercase;letter-spacing:1px;margin-bottom:10px}
    .description{font-size:14px;color:#4b5563;line-height:1.75}
    .description p{margin-bottom:12px}
    .tags{display:flex;flex-wrap:wrap;gap:8px;margin-top:16px}
    .tag{background:#f9fafb;border:1px solid #e5e7eb;color:#6b7280;font-size:12px;padding:3px 10px;border-radius:6px}
    .cta{display:inline-block;background:linear-gradient(135deg,#112e33 0%,#1e5560 55%,#306770 100%);color:#fff;font-size:15px;font-weight:700;text-decoration:none;padding:14px 32px;border-radius:12px;letter-spacing:.3px}
    .cta-row{display:flex;align-items:center;gap:16px;flex-wrap:wrap}
    .cta-secondary{font-size:13px;color:#306770;text-decoration:none;font-weight:600}
    .related-label{font-size:13px;font-weight:700;color:#1f2937;margin-bottom:12px}
    .related-link{display:block;font-size:13px;color:#306770;text-decoration:none;padding:8px 0;border-bottom:1px solid #f0f0f0}
    .related-link:last-child{border-bottom:none}
    footer{margin-top:40px;text-align:center;font-size:12px;color:#9ca3af}
    footer a{color:#306770;text-decoration:none}
  </style>
</head>
<body>
<div class="wrap">
  <a href="${APP_URL}" class="brand">WANDER/WORK</a>

  <p class="breadcrumb">
    <a href="${APP_URL}">Home</a><span>›</span>
    <a href="${APP_URL}/remote-jobs">Remote Jobs</a><span>›</span>
    ${title} at ${company}
  </p>

  <div class="card">
    <span class="badge">Remote Job</span>
    <h1>${title}</h1>
    <p class="company">${company}</p>

    <div class="meta-row">
      <span class="meta-pill">${job.remote_scope ? `Remote (${escapeXml(job.remote_scope)})` : 'Remote'}</span>
      ${salary ? `<span class="meta-pill salary">${salary}</span>` : ''}
      ${jobType ? `<span class="meta-pill">${escapeXml(jobType)}</span>` : ''}
      ${datePosted ? `<span class="meta-pill">Posted ${datePosted}</span>` : ''}
    </div>

    ${description ? `
    <p class="section-label">About the Role</p>
    <div class="description">${description}</div>
    ` : ''}

    ${fullDescription ? `
    <p class="section-label" style="margin-top:24px">Full Job Description</p>
    <div class="description">${paragraphsHtml(fullDescription)}</div>
    ` : ''}

    ${tagPills ? `<div class="tags">${tagPills}</div>` : ''}

    <div style="margin-top:28px;" class="cta-row">
      <a href="${escapeXml(applyUrl)}" class="cta" target="_blank" rel="noopener noreferrer">Apply Now</a>
      <a href="${APP_URL}?signup=true" class="cta-secondary">Get AI resume help →</a>
    </div>
  </div>

  <div class="card">
    <p class="related-label">More Remote Jobs</p>
    <a href="${APP_URL}/remote-jobs" class="related-link">Browse all remote jobs →</a>
    <a href="${APP_URL}/digital-nomad-jobs" class="related-link">Digital nomad jobs →</a>
    <a href="${APP_URL}/work-from-home-jobs" class="related-link">Work from home jobs →</a>
    <a href="${APP_URL}/blog" class="related-link">Remote work and job search guides →</a>
    <a href="${APP_URL}?signup=true" class="related-link">Get AI-matched jobs for your profile →</a>
  </div>

  <footer>
    <p><a href="${APP_URL}">WanderWork</a> &nbsp;·&nbsp; <a href="${APP_URL}/about">About</a> &nbsp;·&nbsp; <a href="${APP_URL}/privacy">Privacy</a> &nbsp;·&nbsp; <a href="${APP_URL}/terms">Terms</a></p>
    <p style="margin-top:8px">Remote job data updated every 6 hours.</p>
  </footer>
</div>
</body>
</html>`
}

router.get('/jobs/:slug', async (req, res) => {
  try {
    const { slug } = req.params
    const idMatch = slug.match(/[0-9a-f]{24}$/i)
    if (!idMatch) return res.status(404).send(jobNotFoundHtml())

    const col = mongoose.connection.collection('jobseeker.jobs')
    const { ObjectId } = require('mongodb')

    let job
    try {
      job = await col.findOne({ _id: new ObjectId(idMatch[0]) })
    } catch {
      return res.status(404).send(jobNotFoundHtml())
    }

    // A well-formed job URL whose job is gone was a real listing that closed:
    // 410 tells Google it is gone for good, so it drops out faster than a 404.
    if (!job) return res.status(410).send(jobNotFoundHtml())

    res.setHeader('Content-Type', 'text/html; charset=utf-8')
    res.setHeader('Cache-Control', 'public, max-age=3600, stale-while-revalidate=86400')
    res.send(jobPageHtml(job))
  } catch (err) {
    console.error('[SEO] job page error:', err.message)
    res.status(500).send(jobNotFoundHtml())
  }
})

function jobNotFoundHtml() {
  return `<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>Job Not Found | WanderWork</title>
  <meta name="robots" content="noindex"/>
  <style>body{font-family:system-ui,sans-serif;background:#f4f6f7;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px}
  .box{background:#fff;border-radius:20px;padding:48px;text-align:center;max-width:480px;box-shadow:0 4px 24px rgba(0,0,0,.07)}
  h1{color:#306770;font-size:22px;font-weight:800;margin-bottom:12px}p{color:#6b7280;font-size:14px;margin-bottom:24px}
  a{display:inline-block;background:#306770;color:#fff;padding:12px 28px;border-radius:10px;text-decoration:none;font-weight:700;font-size:14px}</style>
</head>
<body>
<div class="box">
  <h1>WANDER/WORK</h1>
  <p>This job listing has expired or been removed. Browse our latest remote jobs below.</p>
  <a href="${APP_URL}/remote-jobs">Browse Remote Jobs</a>
</div>
</body>
</html>`
}

// ─── Server-rendered job landing pages ───────────────────────────────────────
// /remote-jobs, /digital-nomad-jobs and /work-from-home-jobs used to send an
// empty app shell; Google only saw jobs after running JavaScript, and the pages
// carried no links to individual jobs. Vercel now rewrites them here: we take
// the live app shell (so the React app still loads exactly as before), set the
// page's title, description and canonical, and put a real list of jobs inside
// #root. React's createRoot replaces that list when the app starts, so people
// and crawlers get the same content (no cloaking), and people see jobs sooner.

const LANDING_PAGES = {
  'remote-jobs': {
    title: 'Remote Jobs: Fresh Remote Job Listings | WanderWork',
    description: 'Browse fresh remote jobs from companies hiring on Greenhouse, Lever, Ashby, Workday and more. Every listing checked for where you can work from. Updated every 6 hours.',
    h1: 'Remote jobs',
    intro: (n) => `${n.toLocaleString('en-US')} live remote jobs from companies hiring now. Each listing is checked for where you are allowed to work from, so you can skip the ones that are not open to you.`,
    filter: {},
  },
  'digital-nomad-jobs': {
    title: 'Digital Nomad Jobs: Remote Work & Travel-Friendly Roles | WanderWork',
    description: 'Remote jobs you can do from anywhere in the world. Location-independent roles for digital nomads, checked for worldwide eligibility. Updated every 6 hours.',
    h1: 'Digital nomad jobs you can do from anywhere',
    intro: (n) => `${n.toLocaleString('en-US')} remote roles open to people working from anywhere in the world. We check every listing for country and time zone limits, so these are jobs a digital nomad can actually take.`,
    filter: { remote_scope: 'Worldwide' },
  },
  'work-from-home-jobs': {
    title: 'Work From Home Jobs: Remote Roles | WanderWork',
    description: 'Work from home jobs open to applicants in the US and Canada, from companies hiring remotely right now. Updated every 6 hours.',
    h1: 'Work from home jobs',
    intro: (n) => `${n.toLocaleString('en-US')} work from home jobs open to people in the US and Canada. Full time and part time remote roles, with pay shown when the company shares it.`,
    filter: { remote_scope: { $in: ['US only', 'US, Canada', 'Canada'] } },
  },
}
const LANDING_LIST_SIZE = 60
const LANDING_TTL_MS = 10 * 60 * 1000
const SHELL_TTL_MS = 10 * 60 * 1000
const landingCache = new Map()
let shellCache = { html: null, at: 0 }

// The deployed app shell, fetched from the site root (which Vercel serves as the
// static index.html, never rewritten here, so there is no loop).
async function appShell() {
  if (shellCache.html && Date.now() - shellCache.at < SHELL_TTL_MS) return shellCache.html
  try {
    const r = await fetch(`${APP_URL}/`, { headers: { 'User-Agent': 'WanderWorkPrerender/1.0' }, signal: AbortSignal.timeout(8000) })
    const html = await r.text()
    if (r.ok && html.includes('<div id="root">')) shellCache = { html, at: Date.now() }
  } catch (err) {
    console.warn('[SEO] app shell fetch failed:', err.message)
  }
  return shellCache.html
}

const escAttr = (s) => escapeXml(s)

function landingListHtml(key, page, jobs, total) {
  const items = jobs.map((job) => {
    const url = `${APP_URL}/jobs/${jobSlug(job)}`
    const where = job.remote_scope ? `Remote (${escapeXml(job.remote_scope)})` : 'Remote'
    const posted = postedDateOf(job).toISOString().slice(0, 10)
    return `<li style="padding:14px 0;border-bottom:1px solid #e5eaeb"><a href="${url}" style="color:#111827;font-weight:700;font-size:16px;text-decoration:none">${escapeXml(job.title)}</a><div style="color:#4b5563;font-size:14px;margin-top:2px">${escapeXml(job.company)} · ${where} · <time datetime="${posted}">${posted}</time></div></li>`
  }).join('')
  const others = Object.entries(LANDING_PAGES).filter(([k]) => k !== key)
    .map(([k, p]) => `<a href="${APP_URL}/${k}" style="color:#306770;font-weight:700;margin-right:16px">${escapeXml(p.h1)}</a>`).join('')
  return `<main id="prerendered-jobs" style="max-width:860px;margin:0 auto;padding:32px 20px;font-family:Manrope,system-ui,sans-serif;background:#F9FAFB">
<p style="font-weight:800;letter-spacing:2px;color:#306770;margin:0 0 20px">WANDER/WORK</p>
<h1 style="font-size:30px;color:#111827;margin:0 0 10px">${escapeXml(page.h1)}</h1>
<p style="color:#4b5563;font-size:16px;line-height:1.6;margin:0 0 20px">${escapeXml(page.intro(total))}</p>
<ul style="list-style:none;padding:0;margin:0">${items}</ul>
<nav style="margin-top:24px;font-size:14px">${others}<a href="${APP_URL}/blog" style="color:#306770;font-weight:700">Remote work blog</a></nav>
</main>`
}

function landingJsonLd(key, page, jobs) {
  return jsonLd({
    '@context': 'https://schema.org',
    '@type': 'CollectionPage',
    name: page.h1,
    url: `${APP_URL}/${key}`,
    description: page.description,
    mainEntity: {
      '@type': 'ItemList',
      numberOfItems: jobs.length,
      itemListElement: jobs.map((job, i) => ({ '@type': 'ListItem', position: i + 1, url: `${APP_URL}/jobs/${jobSlug(job)}`, name: `${job.title} at ${job.company}` })),
    },
  })
}

async function renderLanding(key) {
  const page = LANDING_PAGES[key]
  const col = mongoose.connection.collection('jobseeker.jobs')
  const projection = { _id: 1, title: 1, company: 1, remote_scope: 1, date_posted: 1, datePosted: 1 }
  // Uses the date_posted index; a small sorted page, never a full-collection sort.
  const [jobs, total] = await Promise.all([
    col.find({ ...page.filter, title: { $nin: [null, ''] }, company: { $nin: [null, ''] } }, { projection }).sort({ date_posted: -1 }).limit(LANDING_LIST_SIZE).toArray(),
    Object.keys(page.filter).length ? col.countDocuments(page.filter) : col.estimatedDocumentCount(),
  ])
  const canonical = `${APP_URL}/${key}`
  const list = landingListHtml(key, page, jobs, total)
  const ld = `<script type="application/ld+json">${landingJsonLd(key, page, jobs)}</script>`
  const shell = await appShell()

  if (!shell) {
    // No shell available (site unreachable from here): still serve a complete page.
    return `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${escapeXml(page.title)}</title><meta name="description" content="${escAttr(page.description)}"/><link rel="canonical" href="${canonical}"/>${ld}</head>
<body style="margin:0;background:#F9FAFB">${list}<p style="text-align:center;font-family:system-ui"><a href="${APP_URL}/">Open WanderWork</a></p></body></html>`
  }

  let html = shell
    .replace(/<title>[\s\S]*?<\/title>/, `<title>${escapeXml(page.title)}</title>`)
    .replace(/<meta name="description" content="[^"]*"\s*\/?>/, `<meta name="description" content="${escAttr(page.description)}" />`)
    .replace(/<meta property="og:url" content="[^"]*"\s*\/?>/, `<meta property="og:url" content="${canonical}" />`)
    .replace(/<meta property="og:title" content="[^"]*"\s*\/?>/, `<meta property="og:title" content="${escAttr(page.title)}" />`)
    .replace(/<link rel="canonical"[^>]*>/g, '')
    .replace('</head>', `<link rel="canonical" href="${canonical}" />\n${ld}\n</head>`)
  const rootStart = html.indexOf('<div id="root">')
  const rootEnd = html.indexOf('<style>@keyframes ww-spin')
  if (rootStart !== -1 && rootEnd > rootStart) {
    html = `${html.slice(0, rootStart)}<div id="root">${list}</div>\n    ${html.slice(rootEnd)}`
  } else {
    html = html.replace('<div id="root">', `<div id="root">${list}`)
  }
  return html
}

router.get('/seo/landing/:page', async (req, res) => {
  const key = req.params.page
  if (!LANDING_PAGES[key]) return res.status(404).send(jobNotFoundHtml())
  res.setHeader('Content-Type', 'text/html; charset=utf-8')
  res.setHeader('Cache-Control', 'public, max-age=300, s-maxage=600, stale-while-revalidate=3600')
  const cached = landingCache.get(key)
  if (cached && Date.now() - cached.at < LANDING_TTL_MS) return res.send(cached.html)
  try {
    const html = await renderLanding(key)
    landingCache.set(key, { html, at: Date.now() })
    res.send(html)
  } catch (err) {
    console.error('[SEO] landing page error:', err.message)
    if (cached) return res.send(cached.html)
    // Last resort: the plain app shell, which is what this URL served before.
    const shell = await appShell()
    if (shell) return res.send(shell)
    res.status(503).send(jobNotFoundHtml())
  }
})

module.exports = router
