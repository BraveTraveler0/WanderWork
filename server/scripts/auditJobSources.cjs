'use strict';
// Monthly job-source health check. Read-only: it fetches from every source
// the importers use and reads the jobs collection, but never writes.
//
//   cd server && npm run audit:jobs
//
// Prints what's broken and what to do about it. See JOB_SOURCES_AUDIT.md.
const path = require('path');
require('dotenv').config({ path: path.join(__dirname, '../.env') });
const axios = require('axios');
const mongoose = require('mongoose');
const ats = require('./importAtsJobs.cjs');
const remote = require('./importRemoteJobs.cjs');

const UA = { 'User-Agent': 'WanderWork/1.0 (wanderwork.io)' };
const STALE_HOURS = 48;          // import runs every 6h
const WORKDAY_SAMPLE = 6;        // Workday rate-limits, so only a sample
const EARLY_TARGET_PCT = 5;      // flag if intern/entry share drops below this

const actions = [];
const flag = (msg) => { actions.push(msg); };
const pct = (n, d) => (d ? ((100 * n) / d).toFixed(1) : '0.0');
const age = (d) => (d ? `${Math.round((Date.now() - new Date(d).getTime()) / 36e5)}h ago` : 'never');

async function pool(items, size, fn) {
  const out = [];
  for (let i = 0; i < items.length; i += size) {
    out.push(...await Promise.all(items.slice(i, i + size).map(fn)));
  }
  return out;
}

async function checkDatabase() {
  console.log('\n== 1. Jobs in the database ==');
  const col = mongoose.connection.collection('jobseeker.jobs');
  const total = await col.countDocuments();
  const bySource = await col.aggregate([
    { $group: { _id: '$source', n: { $sum: 1 }, newest: { $max: '$updatedAt' } } },
    { $sort: { n: -1 } },
  ]).toArray();
  console.log(`Total: ${total}`);
  for (const s of bySource) {
    const stale = s.newest && Date.now() - new Date(s.newest).getTime() > STALE_HOURS * 36e5;
    console.log(`  ${String(s._id).padEnd(16)} ${String(s.n).padStart(6)}   last refreshed ${age(s.newest)}${stale ? '   <-- stale' : ''}`);
  }
  // Sources we import on purpose. A stale one is broken; others are leftovers
  // (The Muse, Remotive) that age out under the 90-day purge.
  const ACTIVE = ['Greenhouse', 'Ashby', 'Lever', 'BreezyHR', 'Workday', 'SmartRecruiters', 'Workable', 'WeWorkRemotely'];
  for (const s of bySource) {
    const stale = !s.newest || Date.now() - new Date(s.newest).getTime() > STALE_HOURS * 36e5;
    if (ACTIVE.includes(s._id) && stale) flag(`${s._id} jobs haven't refreshed in ${STALE_HOURS}h+ (last ${age(s.newest)}). Check the import logs on the server.`);
  }

  const titles = await col.find({}, { projection: { title: 1 } }).toArray();
  const earlyRe = ats._earlyCareerTitleRe;
  const seniorRe = /\b(senior|sr\.?|staff|principal|lead|director|head of|vp|vice president|manager)\b/i;
  const early = titles.filter(j => earlyRe.test(j.title || '')).length;
  const senior = titles.filter(j => seniorRe.test(j.title || '')).length;
  console.log(`Intern/entry-level titles: ${early} (${pct(early, total)}%)   Senior/lead/manager titles: ${senior} (${pct(senior, total)}%)`);
  if (Number(pct(early, total)) < EARLY_TARGET_PCT) flag(`Intern/entry share is ${pct(early, total)}% (target ${EARLY_TARGET_PCT}%+). Look for more early-career boards.`);
}

async function checkFeeds() {
  console.log('\n== 2. Feeds (importRemoteJobs.cjs) ==');
  for (const src of remote._sources) {
    try {
      const jobs = await src.fetch();
      console.log(`  ${src.name.padEnd(40)} ${jobs.length} jobs`);
      if (!jobs.length) flag(`Feed "${src.name}" returned 0 jobs. If it stays at 0 next month, turn it off in importRemoteJobs.cjs.`);
    } catch (err) {
      console.log(`  ${src.name.padEnd(40)} FAILED (${err.response?.status || err.message})`);
      flag(`Feed "${src.name}" failed: ${err.response?.status || err.message}.`);
    }
  }
}

async function checkSeeds() {
  console.log('\n== 3. Seeded company boards (SEEDS in importAtsJobs.cjs) ==');
  for (const [atsName, slugs] of Object.entries(ats._seeds)) {
    if (!slugs.length) continue;
    const results = await pool(slugs, 10, async (slug) => {
      try {
        const { jobs, boardSize } = await ats._fetchers[atsName].fetch(slug, slug);
        return { slug, boardSize, remote: jobs.length };
      } catch (err) {
        return { slug, err: err.response?.status || err.code || err.message };
      }
    });
    const dead = results.filter(r => r.err && r.err !== 'ECONNABORTED');
    const slow = results.filter(r => r.err === 'ECONNABORTED');
    const empty = results.filter(r => !r.err && !r.boardSize);
    const remoteJobs = results.reduce((s, r) => s + (r.remote || 0), 0);
    console.log(`  ${atsName.padEnd(16)} ${results.length} boards, ${remoteJobs} remote jobs, ${dead.length} dead, ${empty.length} empty, ${slow.length} timed out`);
    for (const r of dead) flag(`Remove ${atsName} seed "${r.slug}": board answered ${r.err}.`);
    for (const r of empty) flag(`${atsName} seed "${r.slug}" has zero postings. If it's empty again next month, the company probably moved ATS: remove it.`);
  }
}

async function checkDiscovery() {
  console.log('\n== 4. Discovery sources ==');
  for (const [name, cfg] of Object.entries(ats._sitemapConfigs)) {
    try {
      const res = await axios.get(cfg.url, { timeout: 20000, headers: UA });
      console.log(`  ${name} sitemap: ${res.status} (back online)`);
      flag(`The ${name} sitemap answers again. Set SITEMAPS_LIVE = true in importAtsJobs.cjs.`);
    } catch (err) {
      console.log(`  ${name} sitemap: ${err.response?.status || err.message} (expected while SITEMAPS_LIVE is false)`);
    }
  }

  const { early, broad } = await ats._fetchListBoards();
  const broadTotal = Object.values(broad).reduce((s, set) => s + set.size, 0);
  if (!broadTotal) flag('The SimplifyJobs lists returned no boards. Check EARLY_CAREER_LISTS in importAtsJobs.cjs (the repo may have renamed for the new year, e.g. Summer2027-Internships).');

  const sample = [...early.workday, ...broad.workday].filter((v, i, a) => a.indexOf(v) === i).slice(0, WORKDAY_SAMPLE);
  let ok = 0, found = 0;
  for (const slug of sample) {
    try {
      const { jobs } = await ats._fetchers.workday.fetch(slug, slug);
      ok++; found += jobs.length;
    } catch (err) {
      console.log(`  Workday ${slug}: ${err.response?.status || err.message}`);
    }
  }
  console.log(`  Workday sample: ${ok} of ${sample.length} boards answered, ${found} remote jobs`);
  if (sample.length && ok < sample.length / 2) flag('Most Workday boards failed. Workday may have changed its API or is rate-limiting; check fetchWorkday.');
}

async function main() {
  const started = Date.now();
  console.log(`Job source audit, ${new Date().toISOString().slice(0, 10)}`);
  await mongoose.connect(process.env.DATABASE_URI);
  try {
    await checkDatabase();
  } finally {
    await mongoose.disconnect();
  }
  await checkFeeds();
  await checkSeeds();
  await checkDiscovery();

  console.log(`\n== Needs attention (${actions.length}) ==`);
  if (!actions.length) console.log('  Nothing. All sources look healthy.');
  actions.forEach((a, i) => console.log(`  ${i + 1}. ${a}`));
  console.log(`\nDone in ${Math.round((Date.now() - started) / 1000)}s. Nothing was changed.`);
}

main().catch((err) => { console.error(err); process.exit(1); });
