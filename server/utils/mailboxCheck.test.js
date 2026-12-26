import { describe, expect, it } from 'vitest'
import mailbox from './mailboxCheck.js'

const { needsMailboxCheck, verifyMailbox, verifyRecruiterMailboxes } = mailbox
const DAY = 864e5
const answer = (data) => ({ get: async () => ({ data }) })
const model = (rows) => {
  const saved = []
  return {
    saved,
    find: () => ({ select: () => ({ lean: async () => rows }) }),
    updateOne: async (filter, update) => saved.push([filter._id, update.$set.mailboxStatus]),
  }
}

describe('mailbox check', () => {
  it.each([['ok', 'ok'], ['catch_all', 'catch_all'], ['unknown', 'unknown'], ['invalid', 'invalid'], ['disposable', 'invalid']])(
    'maps %s to %s', async (result, status) => {
      expect(await verifyMailbox('a@b.com', { key: 'k', http: answer({ result }) })).toEqual({ status })
    })
  it('never treats a service problem as a dead mailbox', async () => {
    const http = answer({ result: 'error', error: 'Insufficient credits' })
    expect(await verifyMailbox('a@b.com', { key: 'k', http })).toEqual({ error: 'Insufficient credits' })
    expect((await verifyMailbox('a@b.com', { key: 'k', http: answer({ result: 'unverified' }) })).status).toBeUndefined()
    expect(await verifyMailbox('a@b.com', { key: '' })).toEqual({ error: 'no_key' })
  })
  it('only pays again when a result is old', () => {
    const now = Date.now()
    const row = (mailboxStatus, days) => ({ mailboxStatus, mailboxCheckedAt: new Date(now - days * DAY) })
    expect(needsMailboxCheck({}, now)).toBe(true)
    expect(needsMailboxCheck(row('ok', 80), now)).toBe(false)
    expect(needsMailboxCheck(row('ok', 91), now)).toBe(true)
    expect(needsMailboxCheck(row('invalid', 900), now)).toBe(false)
    expect(needsMailboxCheck(row('reported', 900), now)).toBe(false)
  })
  it('checks top recruiters first within the limit', async () => {
    const m = model([{ _id: 'low', email: 'l@x.com', score: 1 }, { _id: 'top', email: 't@x.com', score: 100 }])
    const r = await verifyRecruiterMailboxes({ Recruiter: m, limit: 1, verify: async () => ({ status: 'ok' }) })
    expect(m.saved).toEqual([['top', 'ok']])
    expect(r).toMatchObject({ checked: 1, stillDue: 1 })
  })
  it('stops and alerts when credits run out', async () => {
    const m = model(Array.from({ length: 100 }, (_, i) => ({ _id: i, email: `a${i}@x.com` })))
    let calls = 0
    const alerts = []
    const r = await verifyRecruiterMailboxes({ Recruiter: m, verify: async () => { calls++; return { error: 'Insufficient credits' } }, alert: async (...a) => alerts.push(a) })
    expect(calls).toBeLessThanOrEqual(10)
    expect(m.saved).toEqual([])
    expect(alerts).toHaveLength(1)
    expect(r.stopped).toBe('Insufficient credits')
  })
})
