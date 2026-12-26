import { describe, expect, it } from 'vitest'
import linkedin from './linkedinUrl.js'

const { isGeneratedLinkedInUrl, withoutGeneratedLinkedIn } = linkedin
const at = (slug) => `https://www.linkedin.com/in/${slug}`

describe('generated LinkedIn links', () => {
  it('spots links built from a sign-in id', () => {
    expect(isGeneratedLinkedInUrl(at('782bbtaQ_x'))).toBe(true)
  })
  it('keeps real profile addresses', () => {
    for (const slug of ['jane-doe', 'janedoe123', 'JaneDoe', 'jane-doe-1a2b3c4d']) {
      expect(isGeneratedLinkedInUrl(at(slug))).toBe(false)
    }
  })
  it('drops only the generated link from a list', () => {
    const keep = { urlName: 'Portfolio', urlAddress: 'https://example.com' }
    expect(withoutGeneratedLinkedIn([keep, { urlName: 'LinkedIn', urlAddress: at('Ab3dEf6hIj') }])).toEqual([keep])
    expect(withoutGeneratedLinkedIn(undefined)).toEqual([])
  })
})
