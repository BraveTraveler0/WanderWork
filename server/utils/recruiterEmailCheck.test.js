import { describe, expect, it } from 'vitest'
import check from './recruiterEmailCheck.js'

const { checkRecruiterEmail, needsCheck, scrubRecruiterEmails } = check
const fail = (code) => { throw Object.assign(new Error(code), { code }) }
const resolver = {
  async resolveMx(d) {
    if (d === 'good.com') return [{ exchange: 'mx.good.com', priority: 1 }]
    if (d === 'nullmx.com') return [{ exchange: '', priority: 0 }]
    if (d === 'slow.com') fail('ETIMEOUT')
    if (d === 'aonly.com' || d === 'empty.com') fail('ENODATA')
    fail('ENOTFOUND')
  },
  async resolve4(d) { return d === 'aonly.com' ? ['1.2.3.4'] : fail('ENODATA') },
  async resolve6() { return fail('ENODATA') },
}
const fakeModel = (rows) => {
  const writes = []
  return { writes, find: () => ({ select: () => ({ lean: async () => rows }) }), bulkWrite: async (w) => writes.push(...w) }
}

describe('recruiter email check', () => {
  it.each([
    ['Ann@Good.com ', 'valid'], ['ann@aonly.com', 'valid'], ['ann@gone.com', 'invalid'],
    ['ann@nullmx.com', 'invalid'], ['ann@empty.com', 'invalid'], ['ann@slow.com', 'unknown'],
    ['not an email', 'invalid'], ['no-reply@good.com', 'invalid'], ['', 'invalid'],
  ])('%s is %s', async (email, expected) => {
    expect(await checkRecruiterEmail(email, resolver)).toBe(expected)
  })
  it('rechecks changed and week-old addresses only', () => {
    const now = Date.now()
    const row = { email: 'Ann@good.com', emailChecked: 'ann@good.com', emailCheckedAt: new Date(now - 864e5) }
    expect(needsCheck(row, now)).toBe(false)
    expect(needsCheck({ ...row, email: 'new@good.com' }, now)).toBe(true)
    expect(needsCheck({ ...row, emailCheckedAt: new Date(now - 8 * 864e5) }, now)).toBe(true)
  })
  it('saves definite results and leaves unknown ones alone', async () => {
    const model = fakeModel([{ _id: 1, email: 'a@good.com' }, { _id: 2, email: 'b@gone.com' }, { _id: 3, email: 'c@slow.com' }])
    expect(await scrubRecruiterEmails({ Recruiter: model, resolver })).toMatchObject({ valid: 1, invalid: 1, unknown: 1, saved: true })
    expect(model.writes.map((w) => [w.updateOne.filter._id, w.updateOne.update.$set.emailStatus])).toEqual([[1, 'valid'], [2, 'invalid']])
  })
  it('clears old mailbox results when the address changed', async () => {
    const model = fakeModel([{ _id: 1, email: 'new@good.com', emailChecked: 'old@good.com' }, { _id: 2, email: 'a@good.com', emailChecked: 'a@good.com' }])
    await scrubRecruiterEmails({ Recruiter: model, resolver })
    expect(model.writes.map((w) => Boolean(w.updateOne.update.$unset))).toEqual([true, false])
  })
  it('saves nothing when most of a batch fails', async () => {
    const model = fakeModel(Array.from({ length: 25 }, (_, i) => ({ _id: i, email: `a@gone${i}.com` })))
    expect((await scrubRecruiterEmails({ Recruiter: model, resolver })).saved).toBe(false)
    expect(model.writes).toEqual([])
  })
})
