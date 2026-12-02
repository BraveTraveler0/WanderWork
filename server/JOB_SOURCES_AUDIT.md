# Monthly job source audit

Job sources break quietly. An API shuts down or a company moves to a new hiring system, and the importer keeps running with nothing to show for it. The Muse returned zero jobs for weeks before anyone noticed. Run this check once a month.

## Run it

```
cd server
npm run audit:jobs
```

It takes about 3 minutes and changes nothing. It reads the jobs database and fetches from every source the importers use. It needs `DATABASE_URI` in `server/.env`.

The report has four sections and ends with a **Needs attention** list. If that list says "Nothing," you're done.

## What each flag means

| Flag | What to do |
|---|---|
| A source "hasn't refreshed in 48h+" | The import itself is failing for that source. Check the server logs for `[importAtsJobs]` or `[importRemoteJobs]` errors. |
| A feed "returned 0 jobs" or "failed" | Open the feed's URL in a browser. If it's gone, comment it out in `SOURCES` in `scripts/importRemoteJobs.cjs` with a dated note, the way The Muse is. Don't delete the code. |
| "Remove seed X: board answered 404" | Delete the slug from `SEEDS` in `scripts/importAtsJobs.cjs` and add it to the dated audit note above the list. |
| Seed "has zero postings" | Usually the company moved to another hiring system. If it's flagged two months in a row, remove it, and search for the company's new board so you can add it back. |
| A sitemap "answers again" | Set `SITEMAPS_LIVE = true` in `scripts/importAtsJobs.cjs`. |
| "The SimplifyJobs lists returned no boards" | The lists' GitHub repos are named by year (`Summer2026-Internships`). When a new season starts, update `EARLY_CAREER_LISTS` to the new repo name. |
| "Most Workday boards failed" | Workday changed its API or is blocking us. Look at `fetchWorkday`. |
| "Intern/entry share is X%" | Early-career roles are below 5% of the pool. Look for more companies with remote internship or new-grad programs and add their boards to `SEEDS`. |

"Timed out" boards aren't flagged. Big boards are sometimes slow. If the same one times out every month, check it by hand.

## Track the numbers

Write these down each month so trends are visible:

| Month | Total jobs | Intern/entry % | Senior % | Needs-attention items |
|---|---|---|---|---|
| 2026-12 | 5,287 | 0.9% | 58.2% | 1 (intern/entry share) |
