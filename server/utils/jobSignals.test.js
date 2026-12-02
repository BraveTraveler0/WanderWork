import { describe, expect, it } from 'vitest'
import signals from './jobSignals.js'

const { jobSignals, extractSalaryFromText, formatRange, buildSummary, displayLocation } = signals

describe('jobSignals regions', () => {
  it('reads US-only from ATS location strings', () => {
    expect(jobSignals({ title: 'Counsel', locationTexts: ['Remote - US'] }).remote_scope).toBe('US only')
    expect(jobSignals({ title: 'FRM', locationTexts: ['Remote - USA'] }).remote_scope).toBe('US only')
    expect(jobSignals({ title: 'AE', locationTexts: ['Remote, United States'] }).remote_scope).toBe('US only')
    expect(jobSignals({ title: 'Rep', locationTexts: ['Foster City, CA'] }).remote_scope).toBe('US only')
    expect(jobSignals({ title: 'Psychologist', locationTexts: ['Hawaii'] }).remote_scope).toBe('US only')
  })
  it('keeps several regions', () => {
    expect(jobSignals({ title: 'Engineer', locationTexts: ['Remote Poland', 'Remote Spain'] }).remote_scope).toBe('Spain, Poland')
    expect(jobSignals({ title: 'Fraud Specialist', locationTexts: ['Remote - Canada'] }).remote_scope).toBe('Canada')
    expect(jobSignals({ title: 'AI Engineer (Remote – LATAM & Philippines)', locationTexts: ['Remote'] }).remote_regions).toEqual(['LATAM', 'Philippines'])
  })
  it('finds requirements in the body but not mere mentions', () => {
    expect(jobSignals({ title: 'Writer', locationTexts: ['Remote'], fullText: 'We have offices in the US and Europe. Great team.' }).remote_scope).toBe(null)
    expect(jobSignals({ title: 'Writer', locationTexts: ['Remote'], fullText: 'Candidates must be based in the United States.' }).remote_scope).toBe('US only')
    expect(jobSignals({ title: 'Writer', locationTexts: ['Remote'], fullText: 'This role is open to candidates in Europe only.' }).remote_scope).toBe('Europe')
  })
  it('does not read the pronoun "us" as the US', () => {
    expect(jobSignals({ title: 'Designer', locationTexts: ['Remote'], fullText: 'Join us! Candidates who want to grow with us are welcome.' }).remote_scope).toBe(null)
  })
  it('flags worldwide', () => {
    expect(jobSignals({ title: 'Support', locationTexts: ['Anywhere in the World'] }).remote_scope).toBe('Worldwide')
    expect(jobSignals({ title: 'Support', locationTexts: ['Remote'], fullText: 'You can work from anywhere.' }).remote_scope).toBe('Worldwide')
  })
})

describe('jobSignals time zones', () => {
  const tz = (fullText) => jobSignals({ title: 'X', locationTexts: ['Remote'], fullText }).timezone_req
  it('finds common phrasings', () => {
    expect(tz('You must be able to work US time zones.')).toBe('US time zones')
    expect(tz('Work Hours: 8:00 - 4:30pm (CST) Inside Sales')).toBe('8:00 - 4:30pm (CST)')
    expect(tz('Location: UTC-3 to UTC+2 preferred.')).toBe('UTC-3 to UTC+2')
    expect(tz('At least 4 hours of overlap with EST.')).toMatch(/^4 hours of overlap with EST/)
    expect(tz('Must work Eastern business hours.')).toBe('Eastern business hours')
    expect(tz('A great job with no schedule notes.')).toBe(null)
  })
})

describe('pay', () => {
  it('parses ranges from text', () => {
    expect(extractSalaryFromText('USA base pay range per year: $115,000 - $165,000 USD')).toBe('$115,000 – $165,000')
    expect(extractSalaryFromText('Compensation: $120K – $150K')).toBe('$120K – $150K')
    expect(extractSalaryFromText('Pay: $25 - $35 per hour')).toBe('$25 – $35 / hour')
    expect(extractSalaryFromText('No numbers here')).toBe(null)
  })
  it('reads pay written with entities, cents, plain numbers or one labelled figure', () => {
    expect(extractSalaryFromText('yearly salary is: $149,000 &mdash; $198,000 USD About')).toBe('$149,000 – $198,000')
    expect(extractSalaryFromText('Vermont: $144,800.00-$162,900.00. Based in')).toBe('$144,800 – $162,900')
    expect(extractSalaryFromText('pay between $90000 and $120000 per year')).toBe('$90,000 – $120,000 / year')
    expect(extractSalaryFromText('Compensation: Base Salary: $176000 annually Commission')).toBe('$176,000 / year')
    expect(extractSalaryFromText('The salary for this position is $140000, plus bonus')).toBe('$140,000')
    expect(extractSalaryFromText('Over $1B raised (including our $500M Series F)')).toBe(null)
    expect(extractSalaryFromText('Compensation includes a $500M equity pool')).toBe(null)
  })
  it('formats structured ranges', () => {
    expect(formatRange(123000, 168000, 'USD', 'per-year-salary')).toBe('$123,000 – $168,000 / year')
    expect(formatRange(50, 70, 'USD', 'per-hour-wage')).toBe('$50 – $70 / hour')
  })
})

describe('buildSummary', () => {
  it('starts at the role section after a company blurb', () => {
    const text = 'Acme builds rockets and has 500 employees across the globe and loves coffee. About the Role You will lead our payments team. You will hire engineers.'
    expect(buildSummary(text, 'Payments Lead')).toBe('You will lead our payments team. You will hire engineers.')
  })
  it('drops ATS metadata and hashtags', () => {
    expect(buildSummary('Requisition #: 20523 Functional Area: Inside Sales #LI-Remote We sell safety software.', 'Rep')).not.toMatch(/Requisition|#LI/)
  })
})

describe('displayLocation', () => {
  it('keeps the region detail', () => {
    expect(displayLocation('Remote - US')).toBe('Remote - US')
    expect(displayLocation('Remote')).toBe('Remote')
    expect(displayLocation('Austin, TX 78701')).toBe('Austin, TX')
  })
})

describe('summary and location edge cases', () => {
  it('ignores role words mid-sentence', () => {
    const text = 'Affirm is reinventing credit to make it more honest and friendly, giving consumers the flexibility to buy now and pay later. We encourage you to learn more about the role and our teams. Analysts at Affirm build models.'
    expect(signals.buildSummary(text, 'Analyst')).toMatch(/^Affirm is reinventing credit/)
  })
  it('drops leading punctuation left by a heading', () => {
    expect(signals.buildSummary("Ro is a health company that makes care easy and affordable for everyone. What you'll do: Own and optimize campaigns.", 'Manager')).toBe('Own and optimize campaigns.')
  })
  it('labels a remote job listed under an office city', () => {
    expect(signals.remoteLocation('New York, NY (HQ)', 'US only')).toBe('Remote - US')
    expect(signals.remoteLocation('Remote - Canada', 'Canada')).toBe('Remote - Canada')
  })
})

describe('source quirks', () => {
  it('cleans a full ATS metadata block', () => {
    const raw = 'Requisition #: 20523 Functional Area: Inside Sales Employment Type: Full-Time Work Options: Remote / Work from Home in the US #LI-Remote Work Hours: 8:00 - 4:30pm (CST) Inside Sales Representative (B2B Outbound) About J. J. Keller J. J. Keller is a national leader in safety and compliance solutions.'
    expect(signals.buildSummary(raw, 'Inside Sales Representative (B2B Outbound)')).toBe('J. J. Keller is a national leader in safety and compliance solutions.')
    const sig = signals.jobSignals({ title: 'Sales Representative', locationTexts: ['Flexible / Remote'], fullText: raw })
    expect(sig.remote_scope).toBe('US only')
    expect(sig.timezone_req).toBe('8:00 - 4:30pm (CST)')
  })
  it('drops a leading requisition id', () => {
    expect(signals.buildSummary('Job Requisition ID # 26WD95687 Position Overview The Enterprise Renewal Representative owns renewals.', 'Rep')).toBe('The Enterprise Renewal Representative owns renewals.')
  })
  it('drops the WeWorkRemotely header', () => {
    expect(signals.buildSummary('Headquarters: Long Beach, CA URL: https://crankyconcierge.com/ The Travel Coordinator manages inbound email.', 'Travel Coordinator')).toBe('The Travel Coordinator manages inbound email.')
  })
  it('shows the region when an "anywhere" source is restricted', () => {
    expect(signals.remoteLocation('Anywhere in the World', 'US only')).toBe('Remote - US')
    expect(signals.remoteLocation('Anywhere in the World', 'Worldwide')).toBe('Anywhere in the World')
  })
})

describe('entities', () => {
  it('decodes double-escaped text', () => {
    expect(signals.buildSummary('GTM Strategy &amp;amp; Operations takes product initiatives and ships them.', 'Lead')).toBe('GTM Strategy & Operations takes product initiatives and ships them.')
    expect(signals.decodeEntities('Ops &amp;amp; Sales &lt;b&gt;')).toBe('Ops & Sales <b>')
  })
})

describe('application-instruction preambles and coded titles', () => {
  it('skips how-to-apply text to the role', () => {
    const raw = "APPLICATION INSTRUCTIONS: If you’ve already completed the 20four7VA Recruiting Process, please apply via the Team Portal. Log in using your email. If you're interested, click APPLY TO POSITION. ******************** Title: T-CPT-11612 Technical Executive Assistant Independent Contractor. Overview 20four7VA is seeking offshore independent contractors. A cybersecurity professional is seeking a technically inclined VA."
    const out = signals.buildSummary(raw, 'Technical Executive Assistant')
    expect(out).toMatch(/^20four7VA is seeking offshore independent contractors/)
    expect(out).not.toMatch(/APPLICATION|Portal|\*{3}/)
  })
  it('strips requisition codes from titles', () => {
    expect(signals.cleanTitle('CPT-11414 Financial Services Appointment Setter')).toBe('Financial Services Appointment Setter')
    expect(signals.cleanTitle('T-CPT-11612 Technical Executive Assistant')).toBe('Technical Executive Assistant')
    expect(signals.cleanTitle('[REQ-204] Analyst')).toBe('Analyst')
    expect(signals.cleanTitle('#4411 - Designer')).toBe('Designer')
    expect(signals.cleanTitle('Software Engineer II')).toBe('Software Engineer II')
    expect(signals.cleanTitle('3D Artist')).toBe('3D Artist')
    expect(signals.cleanTitle('401(k) Plan Specialist')).toBe('401(k) Plan Specialist')
  })
})

describe('detectLanguage', () => {
  it('keeps English postings', () => {
    const en = 'We are looking for a Senior Engineer to join our team. You will work with product and design on the core platform, and you should have experience with distributed systems. This is a remote role open to candidates in the UK.'
    expect(signals.detectLanguage(en)).toBe('en')
  })
  it('flags German and French postings', () => {
    const de = 'Wir bei HubSpot laden alle ein, die mit uns wachsen wollen. Du arbeitest mit unseren Kunden in der DACH Region und bist für den Vertrieb verantwortlich. Wir bieten dir ein Team, das dich unterstützt, und eine Kultur, die auf Vertrauen setzt.'
    const fr = 'Nous pensons que le monde a changé. Vous rejoindrez une équipe qui accompagne nos clients en France et vous serez responsable de la croissance du portefeuille. Nous offrons un environnement flexible et une culture de confiance pour les équipes.'
    expect(signals.detectLanguage(de)).toBe('other')
    expect(signals.detectLanguage(fr)).toBe('other')
  })
  it('does not judge very short text', () => {
    expect(signals.detectLanguage('Senior Engineer')).toBe('en')
  })
})

describe('European countries without their own key', () => {
  it('labels them Europe', () => {
    expect(jobSignals({ locationTexts: ['Remote, Austria'] }).remote_regions).toEqual(['Europe'])
    expect(jobSignals({ locationTexts: ['Remote - Luxembourg'] }).remote_scope).toBe('Europe')
  })
})
