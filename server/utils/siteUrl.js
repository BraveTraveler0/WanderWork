'use strict'

// The address Google should index. Vercel serves the site on www and
// redirects wanderwork.io to it (308), so every URL we hand to search engines
// (sitemaps, canonical tags, JobPosting data, Indexing API and IndexNow) must
// use www. Pointing them at the bare domain made every job URL a redirect,
// which Search Console reported as "Page with redirect" and left thousands of
// jobs "Discovered, currently not indexed". If the Vercel primary domain is
// ever switched to the bare domain, change this one value (and the frontend
// copies listed in the commit that added this file).
const SITE_URL = 'https://www.wanderwork.io'
const SITE_HOST = 'www.wanderwork.io'

module.exports = { SITE_URL, SITE_HOST }
