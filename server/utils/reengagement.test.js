import { describe, expect, it } from 'vitest'
import job from '../schedules/reengagementJob.js'
import links from './emailLinks.js'
import tpl from './reengagementEmail.js'

const { planFor } = job
const DAY = 864e5
const NOW = Date.UTC(2026, 11, 14, 16)
const ago = (days) => NOW - days * DAY
const sent = (step, daysAgo) => ({ step, status: 'sent', sentAt: new Date(ago(daysAgo)) })

describe('re-engagement plan', () => {
  it('sends nothing on sign-up day', () => {
    expect(planFor({ signupAt: ago(0.5), history: [], now: NOW }).action).toBe('none')
  })
  it('sends day 1 the next day, even if they were just active', () => {
    const p = planFor({ signupAt: ago(1.2), lastSeenAt: ago(0.1), history: [], now: NOW })
    expect(p).toMatchObject({ action: 'send', step: 'd1', template: null })
  })
  it('skips a later step for someone active in the last 3 days', () => {
    const p = planFor({ signupAt: ago(3.5), lastSeenAt: ago(1), history: [sent('d1', 2.5)], now: NOW })
    expect(p).toMatchObject({ action: 'skip_active', step: 'd3' })
  })
  it('sends only the latest due step and skips older ones', () => {
    const p = planFor({ signupAt: ago(15), history: [], now: NOW })
    expect(p).toMatchObject({ action: 'send', step: 'd14', skip: ['d1', 'd3', 'd7'] })
  })
  it('waits 2 days between emails', () => {
    const p = planFor({ signupAt: ago(7.2), history: [sent('d1', 6), sent('d3', 1)], now: NOW })
    expect(p.action).toBe('wait')
  })
  it('enrolls old sign-ups in win-back, then stops when they come back', () => {
    const first = planFor({ signupAt: ago(120), history: [], now: NOW })
    expect(first).toMatchObject({ action: 'send', step: 'wb1', template: 'whatsNew', enroll: true })
    const history = [{ step: 'wb_start', status: 'enrolled', at: new Date(ago(6)) }, sent('wb1', 6)]
    expect(planFor({ signupAt: ago(120), history, now: NOW })).toMatchObject({ action: 'send', step: 'wb2' })
    expect(planFor({ signupAt: ago(120), lastSeenAt: ago(2), history, now: NOW }).action).toBe('stop')
  })
  it('is finished after the whole win-back series', () => {
    const history = [{ step: 'wb_start', at: new Date(ago(20)) }, sent('wb1', 20), sent('wb2', 15), sent('wb3', 8)]
    expect(planFor({ signupAt: ago(120), lastSeenAt: ago(1), history, now: NOW }).action).toBe('none')
  })
})

describe('email links', () => {
  it('tags only our own links', () => {
    expect(links.track('https://www.wanderwork.io/?signin=1', 'c', 'x')).toBe('https://www.wanderwork.io/?signin=1&utm_source=email&utm_medium=email&utm_campaign=c&utm_content=x')
    expect(links.track('https://boards.greenhouse.io/acme/1', 'c')).toBe('https://boards.greenhouse.io/acme/1')
  })
  it('signs and verifies unsubscribe links', () => {
    process.env.EMAIL_LINK_SECRET = 'test-secret'
    const u = new URL(links.unsubscribeUrl('Person@Example.com', 'product'))
    const q = Object.fromEntries(u.searchParams)
    expect(links.verifyUnsubscribe(q.e, q.k, q.s)).toBe('person@example.com')
    expect(links.verifyUnsubscribe(q.e, 'all', q.s)).toBeNull()
  })
})

describe('templates', () => {
  const job1 = { _id: 'abc', title: 'Product Designer', company: 'Acme', location: ['Remote'] }
  const ctx = { email: 'a@b.co', firstName: 'Sam', complete: true, jobs: [job1], newJobs: 1794, totalJobs: 11760 }
  it('renders every template with real numbers and no em dashes', () => {
    process.env.EMAIL_LINK_SECRET = 'test-secret'
    for (const name of Object.keys(tpl.TEMPLATES)) {
      const m = tpl.reengagementEmail(name, ctx)
      expect(m.subject.length).toBeGreaterThan(5)
      expect(m.html).toContain('utm_campaign=')
      expect(m.html).toContain('/email/unsubscribe')
      expect(m.subject + m.html).not.toContain('—')
    }
  })
})
