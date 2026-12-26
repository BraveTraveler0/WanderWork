import { describe, expect, it } from 'vitest'
import searches from './recruiterSearches.js'
import sync from '../services/recruiterSyncService.js'

const { CATEGORIES, searchesForWeek, weekKey, runSearches } = searches
const { classifySpecialty } = sync
const WEEK = 7 * 864e5
const MONDAY = Date.UTC(2026, 11, 28, 6)

describe('weekly recruiter searches', () => {
  it('covers every category once a week, 25 people each', () => {
    const list = searchesForWeek(MONDAY)
    expect(list.map((s) => s.category)).toEqual(Object.keys(CATEGORIES))
    expect(list.every((s) => s.input.maxItems === 25 && s.input.takePages === 1)).toBe(true)
  })
  it('does not repeat a search for 8 weeks', () => {
    const seen = new Set()
    for (let w = 0; w < 8; w++) {
      const { input } = searchesForWeek(MONDAY + w * WEEK)[0]
      seen.add(`${input.searchQuery} ${input.startPage}`)
    }
    expect(seen.size).toBe(8)
  })
  it('continues from the first batch, best results first', () => {
    const first = (w) => searchesForWeek(MONDAY + w * WEEK)[0].input
    expect([first(0).searchQuery, first(0).startPage]).toEqual(['product talent partner', 1])
    expect([first(1).searchQuery, first(1).startPage]).toEqual(['product recruiter', 2])
  })
  it('keeps one key from Monday to Sunday', () => {
    expect(weekKey(MONDAY + 6 * 864e5)).toBe(weekKey(MONDAY))
    expect(weekKey(MONDAY + WEEK)).not.toBe(weekKey(MONDAY))
    expect(weekKey(MONDAY - 864e5)).not.toBe(weekKey(MONDAY))
  })
  it('keeps good results when some searches fail', async () => {
    let n = 0
    const r = await runSearches({ now: MONDAY, runSearch: async () => {
      n++
      if (n === 1) throw new Error('boom')
      return { status: n === 2 ? 'TIMED-OUT' : 'SUCCEEDED', items: [n], costUsd: 0.35 }
    } })
    expect(r.items).toHaveLength(6)
    expect(r.problems).toEqual(['product: boom', 'finance: ended as TIMED-OUT'])
    expect(r.costUsd).toBe(2.1)
  })
})

describe('recruiter categories', () => {
  it.each([
    ['Staff Recruiter | Product Management', 'product'],
    ['Technical Recruiter, Product Management', 'product'],
    ['Senior Product Recruiter', 'product'],
    ['President and Executive Recruiter', 'business'],
    ['Executive Search Consultant', 'business'],
    ['Executive Recruiter - Finance & Accounting', 'finance'],
    ['Executive Sales Recruiter', 'sales'],
    ['Senior Technical Recruiter', 'tech'],
  ])('%s is %s', (title, expected) => {
    expect(classifySpecialty(title, 'Creative Design Studio', 'Design,AI')).toBe(expected)
  })
})
