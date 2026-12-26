'use strict'

// The weekly LinkedIn recruiter searches: one per category, with the search terms
// and results page changing each week so we don't keep paying for the same people.
//
// Cost (Apify actor harvestapi/linkedin-profile-search): about $0.10 a page plus
// $0.01 a profile, so roughly $0.35 a search and $2.45 a week.

const ACTOR_ID = 'harvestapi/linkedin-profile-search'
const PROFILES_PER_SEARCH = 25
const MAX_USD_PER_SEARCH = 0.5
const PAGES = 4
const WEEK_MS = 7 * 24 * 60 * 60 * 1000

// Each list is one week's job titles for that category. The first title is also the search phrase.
const CATEGORIES = {
  product: [['product recruiter', 'product management recruiter'], ['product talent partner', 'product talent acquisition']],
  finance: [['finance recruiter', 'accounting recruiter', 'financial recruiter'], ['finance talent acquisition', 'accounting staffing']],
  legal: [['legal recruiter', 'attorney recruiter'], ['legal talent acquisition', 'compliance recruiter']],
  healthcare: [['healthcare recruiter', 'clinical recruiter'], ['life sciences recruiter', 'pharma recruiter', 'biotech recruiter']],
  sales: [['sales recruiter', 'gtm recruiter'], ['go to market recruiter', 'customer success recruiter']],
  operations: [['operations recruiter', 'supply chain recruiter', 'hr recruiter'], ['logistics recruiter', 'human resources recruiter']],
  business: [['executive recruiter', 'executive search consultant'], ['executive talent partner', 'leadership recruiter']],
}

// Whole weeks since Monday 5 January 1970, so every week starts on a Monday (UTC).
const weekNumber = (now = Date.now()) => Math.floor((now - 4 * 24 * 60 * 60 * 1000) / WEEK_MS)
const weekKey = (now = Date.now()) => `week-${weekNumber(now)}`

// Week 0 is the batch run by hand on 26 December 2026 (first terms, page 1).
const FIRST_WEEK = weekNumber(Date.UTC(2026, 11, 26))

function searchesForWeek(now = Date.now()) {
  const week = Math.max(0, weekNumber(now) - FIRST_WEEK)
  return Object.entries(CATEGORIES).map(([category, variants]) => {
    const titles = variants[week % variants.length]
    return {
      category,
      input: {
        searchQuery: titles[0],
        currentJobTitles: titles,
        excludeCurrentJobTitles: ['employment analyst', 'career coach', 'hr generalist', 'learning and development', 'military recruiter', 'people operations specialist'],
        locations: ['United States'],
        profileLanguages: ['English'],
        profileScraperMode: 'Full + email search',
        maxItems: PROFILES_PER_SEARCH,
        startPage: 1 + (Math.floor(week / variants.length) % PAGES),
        takePages: 1,
      },
    }
  })
}

// Runs every search and returns what was found. One failed search does not lose the others.
async function runSearches({ runSearch, now = Date.now() }) {
  const searches = searchesForWeek(now)
  const settled = await Promise.allSettled(searches.map((s) => runSearch(s.input)))
  const items = []
  const problems = []
  let costUsd = 0
  settled.forEach((result, i) => {
    const { category } = searches[i]
    if (result.status === 'rejected') {
      problems.push(`${category}: ${result.reason?.message || result.reason}`)
      return
    }
    items.push(...result.value.items)
    costUsd += result.value.costUsd || 0
    if (result.value.status !== 'SUCCEEDED') problems.push(`${category}: ended as ${result.value.status}`)
  })
  return { items, problems, costUsd: Math.round(costUsd * 100) / 100 }
}

module.exports = { ACTOR_ID, MAX_USD_PER_SEARCH, CATEGORIES, weekKey, searchesForWeek, runSearches }
