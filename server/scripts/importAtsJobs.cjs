'use strict';
const mongoose = require('mongoose');
const { isBlockedCompany } = require('../config/blockedCompanies');
const { jobSignals, extractSalaryFromText, formatRange, buildSummary, remoteLocation, cleanTitle, detectLanguage } = require('../utils/jobSignals');
const { inferMissingRegions } = require('../utils/regionInference');
const { upsertJob, normalizeUrl } = require('../utils/jobUpsert');
const axios = require('axios');
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });

function get(url, opts = {}) {
  return axios.get(url, {
    timeout: 15000,
    headers: { 'User-Agent': 'WanderWork/1.0 (wanderwork.io)' },
    ...opts,
  });
}

function stripHtml(html) {
  if (!html) return '';
  // Entities decoded BEFORE tag-stripping: Greenhouse's content=true API
  // returns doubly-encoded markup (&lt;h2&gt; not <h2>), so stripping tags
  // first finds nothing to strip and the later entity-decode re-creates
  // literal tags that never get removed.
  return String(html)
    .replace(/&amp;/g, '&').replace(/&lt;/g, '<').replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&nbsp;/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/\s{2,}/g, ' ').trim();
}

function generateJobCode(str) {
  let hash = 5381;
  for (let i = 0; i < str.length; i++) hash = ((hash << 5) + hash) ^ str.charCodeAt(i);
  return 'ats_' + (hash >>> 0).toString(36);
}

const REMOTE_RE = /remote|worldwide|anywhere|work.?from.?home|\bwfh\b/i;

// ── Seed lists ────────────────────────────────────────────────────────────────
// Known remote-friendly companies on each ATS. Sitemaps are tried first;
// seeds ensure coverage for platforms whose sitemaps are unavailable.

const SEEDS = {
  // Audit 2026-12-02: removed boards that 404 (Greenhouse udemy, iterable;
  // Lever kraken, secureframe; Ashby graphite) or answer with zero postings
  // because the company moved ATS (Greenhouse masterclass, exabeam, orca,
  // thinkific, melio, pulley, patch; Lever trinet, transcarent, deliverect,
  // whereby; Ashby polytomic, deel, loom, plus the stale Ashby copies of
  // vercel, launchdarkly and mercury, which are live on Greenhouse). Boards
  // that answer but have no remote roles right now are kept.
  // Greenhouse's sitemap 404s (see comment on `lever` below — same underlying
  // issue), so this list was fully revalidated live on 2026-07: of ~277
  // unique seeded companies, only 94 still resolve. Most of the "dead" 66%
  // migrated to Workday, Ashby, or an in-house ATS. Only survivors kept below.
  greenhouse: [
    // Core tech / SaaS
    'stripe', 'airbnb', 'twilio', 'figma', 'hubspotjobs', 'lyft', 'pinterest',
    'mongodb', 'elastic', 'datadog', 'brex', 'checkr', 'lattice', 'airtable',
    'gusto', 'chime', 'carta', 'remote', 'squarespace', 'intercom', 'pagerduty',
    'okta', 'cloudflare', 'fastly', 'asana', 'coinbase', 'instacart',
    'gitlab', 'dropbox', 'robinhood', 'faire', 'mixpanel',
    'contentful', 'algolia', 'netlify', 'tailscale', 'klaviyo', 'affirm',
    'betterment', 'calm', 'duolingo', 'coursera', 'greenhouse',
    // Fintech / payments
    'adyen', 'gocardless', 'tabapay', 'mercury',
    // Infrastructure / DevOps / security
    'honeycomb',
    // Data / AI / ML
    'databricks', 'fivetran', 'labelbox',
    // Product / design / marketing tools
    'pendo', 'customerio', 'braze', 'hootsuite', 'later',
    // E-commerce / logistics
    'narvar', 'aftership',
    // Healthcare / biotech
    'oscar', 'veracyte',
    // Telehealth
    'talkspace', 'betterhelp', 'amwell', 'twochairs',
    // Logistics/ops (moved off Lever)
    'flexport',
    // Education / creator economy
    'khanacademy', 'goguardian', 'udacity',
    // Climate / sustainability
    'watershed',
    // PR, comms & media
    'cision', 'brandwatch', 'voxmedia', 'axios',
    // Finance / accounting / fintech
   
    // Moved here from Lever/Ashby (verified live 2026-11)
    'launchdarkly', 'vercel',
    // UK / Europe / worldwide remote (verified live 2026-11: each board had
    // remote roles open to the UK or Europe that pass the filters below).
    // Europe was ~7% of the feed and most European seeds further down were dead.
    'grafanalabs', 'mozilla', 'canonical', 'monzo', 'lokalise', 'typeform',
    'tines', 'storyblok', 'veriff', 'dataiku', 'bitwarden', 'celonis',
    'payoneer', 'mirakl', 'wikimedia', 'jfrog', 'commercetools', 'jetbrains',
    'neo4j', 'dremio', 'gympass', 'contentstack', 'cockroachlabs', 'wolt',
    'oura', 'seatgeek', 'cleo',
  ],
  // Lever's sitemap (jobs.lever.co/sitemap.xml) 404s as of 2026-07, so unlike
  // Greenhouse/Ashby there's no auto-discovery fallback — this list is the
  // only source and was fully revalidated live (most of the old list had
  // migrated off Lever entirely and 404'd; only slugs confirmed live below).
  lever: [
    'toptal', 'instrument', 'greenlight',
    'ro', 'zoox',
    'lyrahealth', 'includedhealth', 'loadsmart',
    // UK / Europe remote (verified live 2026-11)
    'spotify', 'jobandtalent', 'farfetch', 'contentsquare',
  ],
  // Also revalidated live 2026-07: of 94 unique seeded companies, only 45
  // still resolve (Anthropic, PlanetScale, and Sourcegraph among the dead —
  // moved to Greenhouse/in-house). Only survivors kept below.
  ashby: [
    'linear', 'supabase', 'neon', 'hightouch',
    'airbyte', 'motherduck', 'weaviate', 'pinecone',
    'replit', 'posthog',
    'incident', 'opslevel',
    'merge', 'nango', 'kombo',
    'runway', 'pika', 'krea', 'ideogram', 'resend',
    // Design tools / creative on Ashby
    'miro', 'mural', 'ghost', 'substack',
    // Finance / accounting on Ashby
    'sequoia', 'rho', 'found', 'clearco', 'capchase',
    // Online tutoring / language teaching on Ashby
    'preply', 'cambly', 'multiverse', 'babbel', 'brainly', 'brightwheel',
    // Telehealth on Ashby
    'headway', 'grow-therapy', 'sondermind',
    // Moved here from Greenhouse/Lever (verified live 2026-11)
    'amplitude', 'whoop', 'outschool',
    // UK / Europe / worldwide remote (verified live 2026-11)
    'elevenlabs', 'n8n', 'clickhouse', 'paddle', 'docplanner', 'coder',
    'duck-duck-go', 'oyster', 'sanity', 'qonto', 'pleo', '1password',
    'synthesia', 'zapier', 'vanta', 'snyk', 'improbable', 'gitbook', 'lemonade',
    'mollie', 'cohere', 'sophos', 'camunda', 'poolside', 'runpod', 'percona',
    'plaid', 'tigerdata', 'astronomer', 'socure', 'redis', 'webflow', 'close',
    'helpscout', 'prefect',
  ],
  // Every former seed (Bosch, Visa, Spotify, Klarna...) returned zero postings
  // live 2026-11; SmartRecruiters' API answers an empty list even for made-up
  // names, so the old list was never really verified. Spotify, Adyen and
  // Mollie are covered on Lever/Greenhouse/Ashby. DB discovery still adds any
  // SmartRecruiters board found in stored job URLs.
  smartrecruiters: [],
  // Workable has no sitemap and job URLs (apply.workable.com/j/<shortcode>)
  // don't embed the company slug, so unlike the other ATS providers this list
  // is the *only* discovery mechanism — there's no sitemap/DB fallback to grow
  // it automatically. Each slug below was verified live against Workable's
  // public widget API (fake slugs 404; these all returned real accounts).
  // Checked live 2026-11: 33 of the 34 former seeds (Monzo, Wise, Revolut,
  // Deliveroo, Typeform...) still have a Workable account but zero jobs, as
  // they moved to other ATSs. Monzo, Typeform, Paddle and Cleo are now seeded
  // above on their current boards.
  workable: ['treatwell', 'huggingface'],
  // Recruitee/Breezy/Personio have no public sitemap either, so like Workable
  // these seeds were verified live against each platform's public API before
  // being added (fake/former slugs 404 or redirect to the platform homepage).
  recruitee: ['channable', 'bunq', 'personio'],
  breezy: ['vetsez', '20four7va', 'bettersource', 'urrly', 'drips', 'new-incentives'],
  personio: ['personio', 'deskbird', 'clark'],
};

// ── Sitemap discovery ─────────────────────────────────────────────────────────

const SITEMAP_CONFIGS = {
  greenhouse: {
    url: 'https://boards.greenhouse.io/sitemap.xml',
    extract: url => {
      if (url.includes('/jobs/')) return null; // skip individual job pages
      const m = url.match(/boards\.greenhouse\.io\/([a-z0-9_-]+)/i);
      return m ? m[1].toLowerCase() : null;
    },
  },
  lever: {
    url: 'https://jobs.lever.co/sitemap.xml',
    extract: url => {
      // UUID in URL = individual job, not company board
      if (/[0-9a-f]{8}-[0-9a-f]{4}/i.test(url)) return null;
      const m = url.match(/jobs\.lever\.co\/([a-z0-9_-]+)/i);
      return m ? m[1].toLowerCase() : null;
    },
  },
  ashby: {
    url: 'https://jobs.ashbyhq.com/sitemap.xml',
    extract: url => {
      if (/[0-9a-f]{8}-[0-9a-f]{4}/i.test(url)) return null;
      const m = url.match(/jobs\.ashbyhq\.com\/([a-z0-9_-]+)/i);
      return m ? m[1].toLowerCase() : null;
    },
  },
};

async function fetchSitemapSlugs(atsName) {
  const cfg = SITEMAP_CONFIGS[atsName];
  if (!cfg) return new Set();
  try {
    const res = await get(cfg.url, { timeout: 20000 });
    const xml = String(res.data);
    const locs = [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].trim());

    // Handle sitemap index (points to sub-sitemaps) — no cap, fetch all
    if (xml.includes('<sitemapindex')) {
      const subSlugs = new Set();
      // Fetch sub-sitemaps in parallel batches of 20
      for (let i = 0; i < locs.length; i += 20) {
        const batch = locs.slice(i, i + 20);
        await Promise.all(batch.map(async subUrl => {
          try {
            const sub = await get(subUrl, { timeout: 15000 });
            const subLocs = [...String(sub.data).matchAll(/<loc>([^<]+)<\/loc>/g)].map(m => m[1].trim());
            for (const u of subLocs) { const s = cfg.extract(u); if (s) subSlugs.add(s); }
          } catch {}
        }));
      }
      return subSlugs;
    }

    const slugs = new Set();
    for (const u of locs) { const s = cfg.extract(u); if (s) slugs.add(s); }
    return slugs;
  } catch (e) {
    console.warn(`[importAtsJobs] ${atsName} sitemap failed: ${e.message}`);
    return new Set();
  }
}

// ── DB discovery ──────────────────────────────────────────────────────────────

const DISCOVER_RES = {
  greenhouse:      /boards\.greenhouse\.io\/([a-z0-9_-]+)/i,
  lever:           /jobs\.lever\.co\/([a-z0-9_-]+)/i,
  ashby:           /jobs\.ashbyhq\.com\/([a-z0-9_-]+)/i,
  smartrecruiters: /jobs\.smartrecruiters\.com\/([A-Za-z0-9_-]+)/i,
  recruitee:       /([a-z0-9_-]+)\.recruitee\.com/i,
  breezy:          /([a-z0-9_-]+)\.breezy\.hr/i,
  personio:        /([a-z0-9_-]+)\.jobs\.personio\.(?:de|com)/i,
};

// Workday boards need three parts to address (tenant, data center, site), so
// the board key is "tenant|wd5|Site". The locale segment is optional.
const WORKDAY_URL_RE = /\/\/([a-z0-9-]+)\.(wd\d+)\.myworkdayjobs\.com\/(?:[a-z]{2}-[a-z]{2}\/)?([A-Za-z0-9_-]+)/i;
function workdayKey(url) {
  const m = String(url || '').match(WORKDAY_URL_RE);
  return m ? `${m[1].toLowerCase()}|${m[2].toLowerCase()}|${m[3]}` : null;
}

function emptySlugSets() {
  return Object.fromEntries([...Object.keys(DISCOVER_RES), 'workday'].map(a => [a, new Set()]));
}

// Returns { known, earlyTagged }. Jobs imported from a board we only scan for
// early-career roles carry discovered_via 'early_career'; those boards must
// not count as "known", or the next cycle would import every senior role
// from them too.
async function discoverSlugsFromDb(col) {
  const known = emptySlugSets();
  const earlyTagged = emptySlugSets();
  const jobs = await col.find(
    { $or: [
      { apply_url: { $regex: 'greenhouse\\.io|lever\\.co|ashbyhq\\.com|smartrecruiters\\.com|recruitee\\.com|breezy\\.hr|jobs\\.personio\\.', $options: 'i' } },
      { url:       { $regex: 'greenhouse\\.io|lever\\.co|ashbyhq\\.com|smartrecruiters\\.com|recruitee\\.com|breezy\\.hr|jobs\\.personio\\.', $options: 'i' } },
      { ats: 'workday' },
    ]},
    { projection: { apply_url: 1, url: 1, ats: 1, ats_slug: 1, discovered_via: 1 } }
  ).toArray();

  for (const job of jobs) {
    const target = job.discovered_via === 'early_career' ? earlyTagged : known;
    if (job.ats === 'workday') {
      if (job.ats_slug) target.workday.add(job.ats_slug);
      continue;
    }
    if (job.ats && job.ats_slug && target[job.ats]) { target[job.ats].add(job.ats_slug); continue; }
    const u = String(job.apply_url || job.url || '');
    for (const [ats, re] of Object.entries(DISCOVER_RES)) {
      const m = u.match(re);
      if (m?.[1]) target[ats].add(m[1].toLowerCase());
    }
  }
  return { known, earlyTagged };
}

// ── Early-career discovery ────────────────────────────────────────────────────
//
// Intern and entry-level roles were ~2.5% of the pool (2026-12 count: 135 of
// 5,287), because the boards we rotate through are mostly companies hiring
// senior remote staff. SimplifyJobs keeps public lists of open internship and
// new-grad postings. Only the company boards are taken from them (which
// companies have an open remote intern/new-grad role on an ATS we read); the
// jobs themselves are still fetched from each company's own board, the same
// as every other ATS job. Those boards run right after the seeds every cycle
// instead of waiting for the random rotation, so their early-career roles
// arrive and get pruned on time.
//
// The same lists also name every company hiring interns or new grads in any
// location (about 1,500 boards, 600 of them on Workday). Since the ATS
// sitemaps went dark, discovery had shrunk to the ~230 seeds, so those boards
// join the normal rotation and contribute all of their remote roles.
const EARLY_CAREER_LISTS = [
  'https://raw.githubusercontent.com/SimplifyJobs/Summer2026-Internships/dev/.github/scripts/listings.json',
  'https://raw.githubusercontent.com/SimplifyJobs/New-Grad-Positions/dev/.github/scripts/listings.json',
];
// Boards found only through these lists (not seeded, not in a sitemap, not
// already in the DB) keep just their early-career roles, matched on the title.
// Otherwise a big board like Anthropic's adds hundreds of senior roles for a
// handful of internships and the mix doesn't move.
const EARLY_CAREER_TITLE_RE = /\b(intern|interns|internship|co-?op|junior|jr\.?|entry[\s-]?level|apprentice(?:ship)?|trainee|new[\s-]?grad(?:uate)?|recent[\s-]?grad(?:uate)?|university[\s-]?grad(?:uate)?|graduate[\s-]?(?:program|programme|engineer|analyst|scheme)|early[\s-]?career|campus|fellowship|summer\s+20\d\d)\b/i;
// Greenhouse embed links put "embed" where the board slug goes.
const NOT_A_SLUG = new Set(['embed', 'job_app', 'jobs']);

// Company display names for Workday boards, from the lists. Workday's own
// hiringOrganization is a legal entity ("02 CACI, INC.-FEDERAL").
const WORKDAY_NAMES = new Map();

// Returns { early, broad }: per-ATS board sets with an active remote
// intern/new-grad role, and with any active intern/new-grad role at all.
async function fetchListBoards() {
  const early = emptySlugSets();
  const broad = emptySlugSets();
  let remoteListings = 0;
  for (const listUrl of EARLY_CAREER_LISTS) {
    try {
      const res = await get(listUrl, { timeout: 60000, maxContentLength: 64 * 1024 * 1024 });
      const rows = Array.isArray(res.data) ? res.data : [];
      for (const row of rows) {
        if (!row?.active || row.is_visible === false) continue;
        const isRemote = (row.locations || []).some(l => /remote/i.test(String(l)));
        const u = String(row.url || '');
        const hits = [];
        const wd = workdayKey(u);
        if (wd) {
          hits.push(['workday', wd]);
          if (row.company_name && !WORKDAY_NAMES.has(wd)) WORKDAY_NAMES.set(wd, String(row.company_name).trim());
        }
        for (const [ats, re] of Object.entries(DISCOVER_RES)) {
          const slug = u.match(re)?.[1]?.toLowerCase();
          if (slug && !NOT_A_SLUG.has(slug)) hits.push([ats, slug]);
        }
        for (const [ats, slug] of hits) {
          broad[ats].add(slug);
          if (isRemote) { early[ats].add(slug); remoteListings++; }
        }
      }
    } catch (e) {
      console.warn(`[importAtsJobs] early-career list failed (${listUrl.split('/')[4]}): ${e.message}`);
    }
  }
  const fmt = sets => Object.entries(sets).filter(([, s]) => s.size).map(([a, s]) => `${a} ${s.size}`).join(', ') || 'none';
  console.log(`[importAtsJobs] Early-career boards from ${remoteListings} remote intern/new-grad listings: ${fmt(early)}`);
  console.log(`[importAtsJobs] Boards hiring interns/new grads anywhere: ${fmt(broad)}`);
  return { early, broad };
}

// Greenhouse, Lever and Ashby sitemaps all 404 (rechecked 2026-12-02), so
// each cycle spent three requests learning nothing. Flip this back on if they
// return; fetchSitemapSlugs still works against a live sitemap.
const SITEMAPS_LIVE = false;

async function discoverAllSlugs(col) {
  console.log('[importAtsJobs] Discovering slugs from seeds, DB and early-career lists...');
  const noSitemap = async () => new Set();
  const [db, ghSitemap, leverSitemap, ashbySitemap, lists] = await Promise.all([
    discoverSlugsFromDb(col),
    SITEMAPS_LIVE ? fetchSitemapSlugs('greenhouse') : noSitemap(),
    SITEMAPS_LIVE ? fetchSitemapSlugs('lever') : noSitemap(),
    SITEMAPS_LIVE ? fetchSitemapSlugs('ashby') : noSitemap(),
    fetchListBoards(),
  ]);
  if (SITEMAPS_LIVE) console.log(`[importAtsJobs] Sitemap slugs: Greenhouse ${ghSitemap.size}, Lever ${leverSitemap.size}, Ashby ${ashbySitemap.size}`);

  const sitemaps = { greenhouse: ghSitemap, lever: leverSitemap, ashby: ashbySitemap };
  const atsNames = [...Object.keys(DISCOVER_RES), 'workday'];

  // Every-cycle early-career boards: remote intern/new-grad on the lists now,
  // or tagged that way from an earlier cycle (so they still get pruned).
  const earlyCareer = Object.fromEntries(atsNames.map(a => [a, new Set([...lists.early[a], ...db.earlyTagged[a]])]));
  const earlyOnly = Object.fromEntries(atsNames.map(a => [a, new Set(
    [...earlyCareer[a]].filter(s => !(SEEDS[a] || []).includes(s) && !db.known[a].has(s) && !sitemaps[a]?.has(s))
  )]));

  const pool = a => new Set([
    ...(sitemaps[a] || []), ...(SEEDS[a] || []), ...db.known[a], ...earlyCareer[a], ...lists.broad[a],
  ]);
  return {
    slugsByAts: {
      greenhouse:      pool('greenhouse'),
      lever:           pool('lever'),
      ashby:           pool('ashby'),
      smartrecruiters: pool('smartrecruiters'),
      recruitee:       pool('recruitee'),
      breezy:          pool('breezy'),
      personio:        pool('personio'),
      workday:         pool('workday'),
      // Seed-only: no sitemap, and job URLs don't embed the slug so DB discovery can't grow it.
      workable:        new Set(SEEDS.workable),
    },
    earlyCareer,
    earlyOnly,
  };
}

// ── Company name resolution ───────────────────────────────────────────────────

async function resolveCompanyName(col, urlFragment, slug) {
  try {
    const existing = await col.findOne(
      { $or: [{ apply_url: { $regex: urlFragment, $options: 'i' } }, { url: { $regex: urlFragment, $options: 'i' } }] },
      { projection: { company: 1 } }
    );
    if (existing?.company && existing.company !== 'Unknown') return existing.company;
  } catch {}
  return slug.replace(/[-_]/g, ' ').replace(/\b\w/g, c => c.toUpperCase());
}

// ── ATS fetchers ──────────────────────────────────────────────────────────────
//
// Each fetcher returns { jobs, boardSize }: the remote jobs to store, and how
// many postings the board returned in total. boardSize > 0 proves the board
// answered, so stored jobs missing from `jobs` (closed, or no longer remote)
// can be pruned even when a company has no remote openings left.

// Hybrid and on-site roles are not remote, even when a location also says
// "remote" ("Hybrid - Remote eligible", "Remote or on-site in Austin").
const NOT_REMOTE_RE = /\bhybrid\b|\bon-?site\b|\bin[- ]office\b|\boffice[- ]based\b/i;

function isRemoteText(text) {
  const t = String(text || '');
  return REMOTE_RE.test(t) && !NOT_REMOTE_RE.test(t);
}

function inferJobType(title, fallback) {
  const t = String(title || '');
  if (/\bintern(ship)?\b|\bco-?op\b/i.test(t)) return 'Internship';
  if (/\bcontract(or)?\b|\bfreelance\b|\b1099\b|\btemporary\b|\btemp\b/i.test(t)) return 'Contract';
  if (/\bpart[- ]time\b/i.test(t)) return 'Part-time';
  return fallback || 'Full-time';
}

// Adds who-can-apply, time zone, pay, job type and a role-first summary,
// computed from every location field and the FULL posting text.
function finalizeJob(rawJob, { locationTexts = [], fullText = '', salary = null }) {
  const job = { ...rawJob, title: cleanTitle(rawJob.title) };
  const locs = locationTexts.filter(Boolean);
  const signals = jobSignals({ title: job.title, locationTexts: locs, fullText });
  return {
    ...job,
    location: remoteLocation(locs.find(l => /remote/i.test(l)) || locs[0], signals.remote_scope),
    ...signals,
    salary: salary || extractSalaryFromText(fullText) || job.salary || 'Not Listed',
    job_type: inferJobType(job.title, job.job_type),
    description_short: buildSummary(fullText, job.title) || `${job.title} at ${job.company}.`,
    desc_source: fullText,
    // Every fetcher used to hardcode 'en'. The feed is English-only, so
    // non-English postings are dropped in importAtsJobs (and pruned if stored).
    lang: detectLanguage(`${job.title} ${fullText}`),
  };
}

async function fetchGreenhouse(slug, company) {
  const res = await get(`https://boards.greenhouse.io/v1/boards/${slug}/jobs?content=true`);
  const all = res.data?.jobs || [];
  const now = Date.now();
  const jobs = all
    .map(j => ({ j, text: stripHtml(j.content || '') }))
    .filter(({ j, text }) => {
      const loc = j.location?.name || '';
      // No location at all: only keep it if the posting itself says remote.
      return loc ? isRemoteText(loc) : isRemoteText(text.slice(0, 3000));
    })
    // Skip postings whose application deadline has passed.
    .filter(({ j }) => !j.application_deadline || new Date(j.application_deadline).getTime() >= now)
    .map(({ j, text }) => finalizeJob({
      title: stripHtml(j.title),
      company,
      url: j.absolute_url,
      apply_url: j.absolute_url,
      job_type: 'Full-time',
      // first_published is when the job went live. updated_at changes on any
      // edit, which made months-old postings look new and dodge the 90-day purge.
      date_posted: new Date(j.first_published || j.updated_at || Date.now()),
      lang: 'en',
      source: 'Greenhouse',
      ats: 'greenhouse',
      ats_direct: true,
      tags: (j.departments || []).map(d => d.name).filter(Boolean).slice(0, 3),
    }, {
      locationTexts: [j.location?.name, ...(j.offices || []).map(o => o.name)],
      fullText: text,
    }));
  return { jobs, boardSize: all.length };
}

async function fetchLever(slug, company) {
  // Lever's postings API has no remote filter (a `remote=true` param is
  // silently ignored), so every on-site and hybrid role used to be imported.
  // workplaceType is the authoritative signal.
  const res = await get(`https://api.lever.co/v0/postings/${slug}?mode=json`);
  const all = Array.isArray(res.data) ? res.data : [];
  const jobs = all
    .filter(j => j.workplaceType === 'remote'
      || ((!j.workplaceType || j.workplaceType === 'unspecified') && isRemoteText(j.categories?.location)))
    .map(j => {
      const sr = j.salaryRange;
      const fullText = [
        j.descriptionPlain,
        ...(j.lists || []).map(l => `${l.text}: ${stripHtml(l.content)}`),
        j.additionalPlain,
        j.salaryDescriptionPlain,
      ].filter(Boolean).join(' ').replace(/\s+/g, ' ');
      return finalizeJob({
        title: stripHtml(j.text),
        company,
        url: j.hostedUrl,
        apply_url: j.applyUrl || j.hostedUrl,
        job_type: j.categories?.commitment || 'Full-time',
        date_posted: j.createdAt ? new Date(j.createdAt) : new Date(),
        lang: 'en',
        source: 'Lever',
        ats: 'lever',
        ats_direct: true,
        tags: j.categories?.team ? [j.categories.team] : [],
      }, {
        locationTexts: [j.categories?.location, ...(j.categories?.allLocations || []), j.country],
        fullText,
        salary: sr ? formatRange(sr.min, sr.max, sr.currency, sr.interval) : null,
      });
    });
  return { jobs, boardSize: all.length };
}

async function fetchAshby(slug, company) {
  const res = await get(`https://api.ashbyhq.com/posting-api/job-board/${slug}?includeCompensation=true`);
  const org = res.data?.organization?.name || company;
  // Ashby's response field is `jobs` (verified live 2026-07). Its isRemote
  // flag is also true for hybrid roles, so workplaceType decides.
  const all = res.data?.jobs || [];
  const jobs = all
    .filter(j => j.isListed !== false)
    .filter(j => j.workplaceType ? j.workplaceType === 'Remote' : (j.isRemote && !NOT_REMOTE_RE.test(j.location || '')))
    .map(j => {
      const pay = j.compensation?.compensationTierSummary || j.compensation?.scrapeableCompensationSalarySummary;
      return finalizeJob({
        title: stripHtml(j.title),
        company: org,
        url: j.jobUrl || j.applyUrl || `https://jobs.ashbyhq.com/${slug}/${j.id}`,
        apply_url: j.applyUrl || j.jobUrl || `https://jobs.ashbyhq.com/${slug}/${j.id}`,
        job_type: j.employmentType === 'PartTime' ? 'Part-time' : j.employmentType === 'Contract' ? 'Contract' : j.employmentType === 'Intern' ? 'Internship' : 'Full-time',
        date_posted: j.publishedAt ? new Date(j.publishedAt) : new Date(),
        lang: 'en',
        source: 'Ashby',
        ats: 'ashby',
        ats_direct: true,
        tags: j.department ? [j.department] : [],
      }, {
        locationTexts: [j.location, ...(j.secondaryLocations || []).map(s => s.location), j.address?.postalAddress?.addressCountry],
        fullText: j.descriptionPlain ? String(j.descriptionPlain).replace(/\s+/g, ' ') : stripHtml(j.descriptionHtml || ''),
        salary: pay ? String(pay).split('•')[0].trim() : null,
      });
    });
  return { jobs, boardSize: all.length };
}

// Workable's own `telecommuting` flag is the remote signal. Some companies
// also mark traveling/field roles as telecommuting, so an empty `city` (i.e.
// not tied to one office) is used as the stronger "actually remote" signal —
// when a city is present we keep it as the location instead of mislabeling
// the job "Remote".
async function fetchWorkable(slug, company) {
  const res = await get(`https://apply.workable.com/api/v1/widget/accounts/${slug}?details=true`);
  const org = res.data?.name || company;
  const all = res.data?.jobs || [];
  const jobs = all
    .filter(j => j.telecommuting)
    .map(j => {
      const loc = j.locations?.[0] || {};
      const where = loc.city ? [loc.city, loc.country].filter(Boolean).join(', ') : ['Remote', loc.country].filter(Boolean).join(' - ');
      return finalizeJob({
        title: stripHtml(j.title),
        company: org,
        url: j.url,
        apply_url: j.application_url || j.url,
        job_type: j.employment_type || 'Full-time',
        date_posted: j.published_on ? new Date(j.published_on) : new Date(),
        lang: 'en',
        source: 'Workable',
        ats: 'workable',
        ats_direct: true,
        tags: j.department ? [j.department] : [],
      }, {
        locationTexts: [where, ...(j.locations || []).slice(1).map(l => [l.city, l.country].filter(Boolean).join(', '))],
        fullText: stripHtml(j.description || ''),
      });
    });
  return { jobs, boardSize: all.length };
}

async function fetchSmartRecruiters(slug, company) {
  // The list endpoint has no description; the per-posting detail call is one
  // request per job, so only location-based signals are used here.
  const res = await get(`https://api.smartrecruiters.com/v1/companies/${slug}/postings?limit=100`);
  const all = res.data?.content || [];
  const jobs = all
    .filter(j => (j.location?.remote && !j.location?.hybrid) || isRemoteText(j.location?.city || ''))
    .map(j => finalizeJob({
      title: stripHtml(j.name),
      company: j.company?.name || company,
      url: j.ref || `https://jobs.smartrecruiters.com/${slug}/${j.id}`,
      apply_url: j.ref || `https://jobs.smartrecruiters.com/${slug}/${j.id}`,
      job_type: j.typeOfEmployment?.label || 'Full-time',
      date_posted: j.releasedDate ? new Date(j.releasedDate) : new Date(),
      lang: 'en',
      source: 'SmartRecruiters',
      ats: 'smartrecruiters',
      ats_direct: true,
      tags: j.department?.label ? [j.department.label] : [],
    }, {
      locationTexts: [['Remote', j.location?.country?.toUpperCase?.() === 'US' ? 'United States' : j.location?.country].filter(Boolean).join(' - '), [j.location?.city, j.location?.region].filter(Boolean).join(', ')],
      fullText: `${j.name} at ${j.company?.name || company}.`,
    }));
  return { jobs, boardSize: all.length };
}

async function fetchRecruitee(slug, company) {
  const res = await get(`https://${slug}.recruitee.com/api/offers/`);
  const all = res.data?.offers || [];
  const jobs = all
    .filter(j => (j.remote === true && !j.hybrid) || isRemoteText([j.city, j.state_name].filter(Boolean).join(' ')))
    .map(j => finalizeJob({
      title: stripHtml(j.title),
      company: j.company_name || company,
      url: j.careers_url,
      apply_url: j.careers_apply_url || j.careers_url,
      job_type: j.employment_type_code || 'Full-time',
      date_posted: j.published_at ? new Date(j.published_at) : new Date(),
      lang: 'en',
      source: 'Recruitee',
      ats: 'recruitee',
      ats_direct: true,
      tags: j.department ? [j.department] : [],
    }, {
      locationTexts: [j.remote ? ['Remote', j.country].filter(Boolean).join(' - ') : [j.city, j.country].filter(Boolean).join(', '), j.location],
      fullText: stripHtml(`${j.description || ''} ${j.requirements || ''}`),
    }));
  return { jobs, boardSize: all.length };
}

async function fetchBreezy(slug, company) {
  const res = await get(`https://${slug}.breezy.hr/json?verbose=true`, {
    maxRedirects: 0,
    validateStatus: s => s === 200,
  });
  const all = Array.isArray(res.data) ? res.data : [];
  const jobs = all
    .filter(j => j.location?.is_remote || isRemoteText(j.location?.name || ''))
    .map(j => finalizeJob({
      title: stripHtml(j.name),
      company: j.company?.name || company,
      url: j.url,
      apply_url: j.url,
      job_type: j.type?.name || 'Full-time',
      salary: j.salary ? stripHtml(j.salary) : null,
      date_posted: j.published_date ? new Date(j.published_date) : new Date(),
      lang: 'en',
      source: 'BreezyHR',
      ats: 'breezy',
      ats_direct: true,
      tags: j.department ? [j.department] : [],
    }, {
      locationTexts: [j.location?.name, j.location?.country?.name, ...(j.locations || []).map(l => l.name)],
      fullText: stripHtml(j.description || ''),
      salary: j.salary ? stripHtml(j.salary) : null,
    }));
  return { jobs, boardSize: all.length };
}

// Personio only exposes an XML export (no JSON API), and unlike the other
// ATS providers doesn't put company jobs behind a single "offers" array —
// each <position> block's description is split across several <jobDescription>
// sections (e.g. "Your mission", "Your profile") that get concatenated below.
function extractXmlTag(block, tag) {
  const m = block.match(new RegExp(`<${tag}>([\\s\\S]*?)</${tag}>`));
  return m ? m[1].trim() : '';
}
function decodeXmlEntities(str) {
  return String(str)
    .replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&')
    .replace(/&quot;/g, '"').replace(/&#39;/g, "'");
}

async function fetchPersonio(slug, company) {
  const res = await get(`https://${slug}.jobs.personio.de/xml`, {
    maxRedirects: 0,
    validateStatus: s => s === 200,
  });
  const xml = String(res.data);
  const blocks = [...xml.matchAll(/<position>([\s\S]*?)<\/position>/g)].map(m => m[1]);
  const jobs = blocks.flatMap(block => {
    const id = extractXmlTag(block, 'id');
    const office = decodeXmlEntities(extractXmlTag(block, 'office'));
    // A job's primary office can be "Hybrid - Paris" while its
    // <additionalOffices> lists a remote option — checking only `office`
    // wrongly excludes those, so both get tested for the remote signal.
    const additionalOffices = decodeXmlEntities(extractXmlTag(block, 'additionalOffices'));
    const title = decodeXmlEntities(extractXmlTag(block, 'name'));
    const department = decodeXmlEntities(extractXmlTag(block, 'department'));
    const employmentType = extractXmlTag(block, 'employmentType');
    const createdAt = extractXmlTag(block, 'createdAt');
    const remoteOffice = [office, ...additionalOffices.split(/<\/?office>|,/)].map(s => stripHtml(s)).find(s => REMOTE_RE.test(s));
    if (!title || !id || !remoteOffice) return [];
    const descParts = [...block.matchAll(/<value>([\s\S]*?)<\/value>/g)]
      .map(m => stripHtml(decodeXmlEntities(m[1])));
    return [finalizeJob({
      title: stripHtml(title),
      company,
      url: `https://${slug}.jobs.personio.de/job/${id}`,
      apply_url: `https://${slug}.jobs.personio.de/job/${id}`,
      job_type: employmentType === 'part-time' ? 'Part-time' : employmentType === 'intern' ? 'Internship' : employmentType === 'freelance' ? 'Contract' : 'Full-time',
      date_posted: createdAt ? new Date(createdAt) : new Date(),
      lang: 'en',
      source: 'Personio',
      ats: 'personio',
      ats_direct: true,
      tags: department ? [department] : [],
    }, {
      // Personio boards are mostly European companies; the office name
      // ("Remote Germany") usually carries the country.
      locationTexts: [remoteOffice, office],
      fullText: descParts.join(' ') || `${title}, ${department}`,
    })];
  });
  return { jobs, boardSize: blocks.length };
}

// Workday: every tenant serves the same public JSON API its own careers site
// uses. The list endpoint has no remote filter, so the search asks for
// "remote" (a loose text match that also returns on-site roles) and each
// candidate's detail is checked: remoteType when the tenant sets it, else the
// location text. Big tenants have thousands of postings, so listing and
// detail lookups are capped per board.
//
// Workday rate-limits by caller across all tenants (429s came back fast when
// a test hit a dozen boards at once), so boards run two at a time, details
// two at a time with a short pause, and a 429 waits and retries.
const WORKDAY_MAX_LIST = 200;    // postings scanned per board (10 pages)
const WORKDAY_MAX_DETAILS = 40;  // detail lookups per board
const WORKDAY_DETAIL_CONCURRENCY = 2;
const WORKDAY_PAUSE_MS = 400;

async function workdayRequest(fn) {
  for (const wait of [0, 5000, 15000]) {
    if (wait) await new Promise(r => setTimeout(r, wait));
    try {
      return await fn();
    } catch (err) {
      if (err.response?.status !== 429) throw err;
    }
  }
  throw new Error('Workday rate limit (429) after retries');
}

function workdayPostedDate(info) {
  if (info.startDate && !Number.isNaN(Date.parse(info.startDate))) return new Date(info.startDate);
  const posted = String(info.postedOn || '');
  if (/today/i.test(posted)) return new Date();
  if (/yesterday/i.test(posted)) return new Date(Date.now() - 864e5);
  const days = posted.match(/(\d+)\+?\s+days?/i);
  return days ? new Date(Date.now() - Number(days[1]) * 864e5) : new Date();
}

function workdayIsRemote(info) {
  const type = String(info.remoteType || '');
  if (type) return /remote/i.test(type) && !/hybrid|on-?site/i.test(type);
  return isRemoteText([info.location, ...(info.additionalLocations || [])].filter(Boolean).join(' / '));
}

async function fetchWorkday(slug, company) {
  const [tenant, dc, site] = String(slug).split('|');
  if (!tenant || !dc || !site) return { jobs: [], boardSize: 0 };
  const host = `https://${tenant}.${dc}.myworkdayjobs.com`;
  const api = `${host}/wday/cxs/${tenant}/${site}`;
  const headers = { 'User-Agent': 'WanderWork/1.0 (wanderwork.io)', 'Content-Type': 'application/json', Accept: 'application/json' };

  const postings = [];
  let total = 0;
  for (let offset = 0; offset < WORKDAY_MAX_LIST; offset += 20) {
    const res = await workdayRequest(() => axios.post(`${api}/jobs`, { appliedFacets: {}, limit: 20, offset, searchText: 'remote' }, { timeout: 20000, headers }));
    // Workday only reports the total on the first page.
    if (offset === 0) total = Number(res.data?.total) || 0;
    const page = res.data?.jobPostings || [];
    postings.push(...page);
    if (page.length < 20 || postings.length >= total) break;
    await new Promise(r => setTimeout(r, WORKDAY_PAUSE_MS));
  }

  // "2 Locations" hides the list, so it needs the detail check too.
  const candidates = postings.filter(p => p.externalPath
    && (REMOTE_RE.test(p.locationsText || '') || /^\d+\s+locations$/i.test(String(p.locationsText || '').trim())));
  const checked = candidates.slice(0, WORKDAY_MAX_DETAILS);
  const name = WORKDAY_NAMES.get(slug) || (company && !company.includes('|') ? company : null);

  let detailFailures = 0;
  const jobs = [];
  for (let i = 0; i < checked.length; i += WORKDAY_DETAIL_CONCURRENCY) {
    const batch = checked.slice(i, i + WORKDAY_DETAIL_CONCURRENCY);
    const details = await Promise.all(batch.map(p => workdayRequest(() => axios.get(`${api}${p.externalPath}`, { timeout: 20000, headers }))
      .then(r => r.data).catch(() => { detailFailures++; return null; })));
    await new Promise(r => setTimeout(r, WORKDAY_PAUSE_MS));
    for (const d of details) {
      const info = d?.jobPostingInfo;
      if (!info?.title || info.canApply === false || !workdayIsRemote(info)) continue;
      const url = info.externalUrl || `${host}/${site}/job/${info.jobPostingId}`;
      const orgName = String(d.hiringOrganization?.name || '').replace(/^\d+\s+/, '').trim();
      const fullText = stripHtml(info.jobDescription || '');
      jobs.push(finalizeJob({
        title: stripHtml(info.title),
        company: name || orgName || tenant.replace(/\b\w/g, c => c.toUpperCase()),
        url,
        apply_url: url,
        job_type: /part/i.test(info.timeType || '') ? 'Part-time' : 'Full-time',
        date_posted: workdayPostedDate(info),
        lang: 'en',
        source: 'Workday',
        ats: 'workday',
        ats_direct: true,
        tags: [],
      }, {
        locationTexts: [info.location, ...(info.additionalLocations || []), info.country?.descriptor].filter(Boolean),
        fullText,
      }));
    }
  }

  // Only prune when this cycle saw every search result and every detail
  // loaded; a capped or partial scan can't prove a stored job closed.
  const complete = postings.length >= total && checked.length === candidates.length && detailFailures === 0;
  return { jobs, boardSize: complete ? total : 0 };
}

const ATS_FETCHERS = {
  greenhouse:      { fetch: fetchGreenhouse,      urlFragment: s => `greenhouse.io/${s}` },
  lever:           { fetch: fetchLever,           urlFragment: s => `lever.co/${s}` },
  ashby:           { fetch: fetchAshby,           urlFragment: s => `ashbyhq.com/${s}` },
  smartrecruiters: { fetch: fetchSmartRecruiters, urlFragment: s => `smartrecruiters.com/${s}` },
  recruitee:       { fetch: fetchRecruitee,       urlFragment: s => `${s}.recruitee.com` },
  breezy:          { fetch: fetchBreezy,          urlFragment: s => `${s}.breezy.hr` },
  personio:        { fetch: fetchPersonio,        urlFragment: s => `${s}.jobs.personio.` },
  // Workable job URLs (apply.workable.com/j/<shortcode>) don't contain the slug,
  // so a real urlFragment here would match every Workable job in the DB and return
  // an unrelated company's name. fetchWorkable resolves the name from the API
  // response itself, so this fragment is deliberately unmatchable.
  workable:        { fetch: fetchWorkable,        urlFragment: s => `workable.com/__unused__/${s}` },
  workday:         { fetch: fetchWorkday,         urlFragment: s => `${String(s).split('|')[0]}\\.${String(s).split('|')[1]}\\.myworkdayjobs\\.com` },
};

// ── Main ──────────────────────────────────────────────────────────────────────

// Max companies to attempt per ATS per import cycle.
// Seeds always run; remaining slots are filled from sitemap discovery in random order
// so the full catalogue rotates across every few import cycles.
const PER_CYCLE_CAP = {
  greenhouse:      600,
  lever:           200,
  // Raised from 150 when the early-career lists added ~350 Ashby boards
  // (one cheap request each).
  ashby:           400,
  smartrecruiters: 80,
  workable:        SEEDS.workable.length,
  recruitee:       200,
  breezy:          200,
  personio:        200,
  // Up to ~50 paced requests per board, so the ~600 boards rotate 60 at a
  // time (about 10 minutes per cycle).
  workday:         60,
};

const CONCURRENCY = 12; // parallel company fetches per batch
// Workday throttles across tenants; see fetchWorkday.
const CONCURRENCY_BY_ATS = { workday: 2 };

// Max AI region lookups per import cycle (shared across all boards). Jobs past
// the budget are labeled on later cycles; answers are cached per posting.
const REGION_AI_BUDGET = 400;

async function upsertJobs(col, jobs, regionBudget) {
  let added = 0, updated = 0, errors = 0;
  try {
    const r = await inferMissingRegions(col, jobs, { maxCalls: regionBudget.remaining });
    regionBudget.remaining = Math.max(0, regionBudget.remaining - r.inferred - r.failed);
    for (const k of Object.keys(regionBudget.stats)) regionBudget.stats[k] += r[k] || 0;
  } catch (err) {
    console.warn(`[importAtsJobs] region inference failed: ${err.message}`);
  }
  await Promise.all(jobs.map(async job => {
    try {
      if (!job.title || !job.url) return;
      if (isBlockedCompany(job.company, job.url)) return;
      const r = await upsertJob(col, job, generateJobCode(normalizeUrl(job.url)));
      if (r.upsertedCount) added++; else updated++;
    } catch (err) {
      errors++;
      if (errors <= 3) console.warn(`[importAtsJobs] upsert failed: ${err.message}`);
    }
  }));
  return { added, updated, errors };
}

// A board that fetched cleanly is the source of truth for that company: any job
// we stored from it that is no longer among its remote listings was closed by
// the employer or is not remote (on-site and hybrid roles imported before the
// Lever/Ashby filters were fixed). Only runs when the board returned postings,
// so an empty or odd API response can never wipe a company's listings.
async function pruneClosedJobs(col, atsName, slug, liveJobs, boardSize) {
  if (!boardSize) return [];
  const live = liveJobs.map(j => normalizeUrl(j.url));
  const filter = { ats: atsName, ats_slug: slug, url_normalized: { $nin: live } };
  const closed = await col.find(filter, { projection: { _id: 1, title: 1, company: 1 } }).toArray();
  if (closed.length) await col.deleteMany({ _id: { $in: closed.map(j => j._id) } });
  return closed;
}

async function importAtsJobs() {
  const col = mongoose.connection.collection('jobseeker.jobs');
  const { slugsByAts, earlyCareer, earlyOnly } = await discoverAllSlugs(col);

  let totalNew = 0, totalUpdated = 0, totalErrors = 0, totalNonEnglish = 0;
  const removedJobs = [];
  const regionBudget = { remaining: REGION_AI_BUDGET, stats: { candidates: 0, cached: 0, inferred: 0, labeled: 0, failed: 0, deferred: 0 } };

  for (const [atsName, slugSet] of Object.entries(slugsByAts)) {
    const seeds = new Set(SEEDS[atsName] || []);
    const allSlugs = [...slugSet];
    const cap = PER_CYCLE_CAP[atsName] || 200;

    // Seeds first, then boards with open remote intern/new-grad roles, then
    // shuffle the rest and fill up to cap
    const early = earlyCareer?.[atsName] || new Set();
    const seedSlugs = allSlugs.filter(s => seeds.has(s));
    const earlySlugs = allSlugs.filter(s => !seeds.has(s) && early.has(s));
    const otherSlugs = allSlugs.filter(s => !seeds.has(s) && !early.has(s)).sort(() => Math.random() - 0.5);
    const slugs = [...new Set([...seedSlugs, ...earlySlugs, ...otherSlugs])].slice(0, cap);

    if (!slugs.length) continue;
    console.log(`[importAtsJobs] ${atsName}: ${allSlugs.length} discovered → processing ${slugs.length} this cycle`);
    const { fetch, urlFragment } = ATS_FETCHERS[atsName];

    // Process in parallel batches
    const concurrency = CONCURRENCY_BY_ATS[atsName] || CONCURRENCY;
    for (let i = 0; i < slugs.length; i += concurrency) {
      const batch = slugs.slice(i, i + concurrency);
      const batchResults = await Promise.all(batch.map(async slug => {
        try {
          const company = await resolveCompanyName(col, urlFragment(slug), slug);
          const seenAt = new Date();
          // ats_slug ties each job to its board for pruning; last_seen_at marks
          // it as still listed so feeds can leave out jobs no longer seen.
          const { jobs: fetched, boardSize } = await fetch(slug, company);
          const keepAll = !earlyOnly?.[atsName]?.has(slug);
          const inEnglish = fetched.filter(j => j.lang === 'en');
          totalNonEnglish += fetched.length - inEnglish.length;
          const english = keepAll ? inEnglish : inEnglish.filter(j => EARLY_CAREER_TITLE_RE.test(j.title || ''));
          // discovered_via keeps early-career-only boards from counting as
          // fully known on the next cycle (see discoverSlugsFromDb).
          const jobs = english.filter(j => j.url).map(j => ({
            ...j, ats_slug: slug, last_seen_at: seenAt, discovered_via: keepAll ? 'board' : 'early_career',
          }));
          if (jobs.length) console.log(`  ${atsName}/${slug}: ${jobs.length} remote of ${boardSize} jobs`);
          try {
            const closed = await pruneClosedJobs(col, atsName, slug, jobs, boardSize);
            if (closed.length) {
              removedJobs.push(...closed);
              console.log(`  ${atsName}/${slug}: removed ${closed.length} closed jobs`);
            }
          } catch (pruneErr) {
            console.warn(`  ${atsName}/${slug} prune failed: ${pruneErr.message}`);
          }
          return jobs;
        } catch (err) {
          if (err.response?.status !== 404) {
            console.warn(`  ${atsName}/${slug} failed: ${err.message}`);
          }
          totalErrors++;
          return [];
        }
      }));

      const allJobs = batchResults.flat();
      if (allJobs.length) {
        const { added, updated, errors } = await upsertJobs(col, allJobs, regionBudget);
        totalNew += added; totalUpdated += updated; totalErrors += errors;
      }

      // Small pause between batches to avoid rate limiting
      if (i + concurrency < slugs.length) await new Promise(r => setTimeout(r, 150));
    }
  }

  const rs = regionBudget.stats;
  console.log(`[importAtsJobs] Regions via AI: ${rs.inferred} checked (${rs.labeled} labeled), ${rs.cached} cached, ${rs.deferred} deferred to next cycle, ${rs.failed} failed`);
  console.log(`[importAtsJobs] Done. new=${totalNew} updated=${totalUpdated} removed=${removedJobs.length} skipped_non_english=${totalNonEnglish} errors=${totalErrors}`);
  return { totalNew, totalUpdated, totalErrors, removedJobs };
}

if (require.main === module) {
  mongoose.connect(process.env.DATABASE_URI)
    .then(() => importAtsJobs())
    .then(r => { console.log('Done', r); mongoose.disconnect(); })
    .catch(err => { console.error(err); process.exit(1); });
}

module.exports = {
  importAtsJobs, _fetchers: ATS_FETCHERS, _seeds: SEEDS,
  // For scripts/auditJobSources.cjs (read-only health check).
  _fetchListBoards: fetchListBoards, _sitemapConfigs: SITEMAP_CONFIGS, _earlyCareerTitleRe: EARLY_CAREER_TITLE_RE,
};
