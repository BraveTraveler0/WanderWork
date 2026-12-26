/**
 * Syncs recruiter data into MongoDB.
 * Airtable remains supported, but n8n can post normalized recruiter leads here directly.
 */
const Recruiter = require('../models/JobSeeker/jobSeeker.Recruiter')
const { scrubRecruiterEmails } = require('../utils/recruiterEmailCheck')
const RecruiterContact = require('../models/JobSeeker/jobSeeker.RecruiterContact')
const RecruiterJobPairing = require('../models/JobSeeker/jobSeeker.RecruiterJobPairing')

const VALID_SPECIALTIES = new Set(['tech', 'creative', 'product', 'data', 'sales', 'operations', 'finance', 'business', 'healthcare', 'legal', 'general'])

const SPECIALTY_RULES = [
  { specialty: 'tech', patterns: [/software/i, /engineer/i, /developer/i, /\bIT\b/, /devops/i, /cloud/i, /cybersecurity/i, /fullstack/i, /full.stack/i, /front.end/i, /back.end/i, /platform/i, /infrastructure/i, /\bsre\b/i, /machine learning/i, /\bml\b/i, /semiconductor/i, /quantum/i, /robotics/i, /blockchain/i, /web3/i, /embedded/i, /firmware/i] },
  { specialty: 'creative', patterns: [/creative/i, /design/i, /\bux\b/i, /\bui\b/i, /brand/i, /art direct/i, /copywriter/i, /content (creator|strategist)/i, /advertising/i, /marketing/i, /motion/i, /animation/i, /graphic/i, /visual design/i, /social media/i, /\bseo\b/i, /media buyer/i] },
  { specialty: 'product', patterns: [/product manager/i, /product owner/i, /product recruit/i, /product lead/i, /product design/i, /product strategy/i, /program manager/i, /project manager/i, /scrum master/i] },
  { specialty: 'data', patterns: [/data scien/i, /data engineer/i, /data analyst/i, /business intelligence/i, /\bBI\b/i, /analytics.*recruit/i, /\bLLM\b/i, /generative ai/i, /\bgenai\b/i] },
  { specialty: 'sales', patterns: [/\bsales\b/i, /account executive/i, /account manager/i, /business development/i, /go.to.market/i, /\bgtm\b/i, /revenue/i, /\bsdr\b/i, /\bbdr\b/i, /customer success/i, /partnerships/i] },
  { specialty: 'operations', patterns: [/operat/i, /supply chain/i, /logistics/i, /procurement/i, /chief of staff/i, /\bhr\b/i, /human resource/i, /people ops/i, /talent ops/i, /executive assistant/i] },
  { specialty: 'finance', patterns: [/finance/i, /accounting/i, /\bcpa\b/i, /\bcfo\b/i, /investment/i, /private equity/i, /\bvc\b/i, /venture/i, /banking/i, /financial.*recruit/i] },
  { specialty: 'business', patterns: [/executive search/i, /c-suite/i, /\bceo\b/i, /\bcoo\b/i, /chief.*officer/i, /board.*recruit/i, /leadership.*search/i] },
  { specialty: 'healthcare', patterns: [/medical/i, /health/i, /clinical/i, /nurs/i, /pharma/i, /biotech/i, /physician/i, /dental/i, /hospital/i, /life science/i, /therapeutics/i] },
  { specialty: 'legal', patterns: [/legal/i, /attorney/i, /\blaw\b/i, /compliance/i, /paralegal/i] },
]

const COMPANY_HINTS = [
  { specialty: 'creative', pattern: /music|audio|sound|studio|creative|art\b|design|brand|media|fashion|film|photo|publishing|record|entertainment/i },
  { specialty: 'tech', pattern: /tech|software|systems|digital|cloud|data|cyber|platform|saas|fintech|edtech/i },
  { specialty: 'healthcare', pattern: /health|medical|pharma|clinic|hospital|dental|biotech|life science|therapeutics/i },
  { specialty: 'legal', pattern: /law|legal|attorney|counsel/i },
  { specialty: 'finance', pattern: /capital|equity|ventures|fund|asset|wealth|financial/i },
]

function safeStr(value) {
  if (value === null || value === undefined) return ''
  return String(value).trim()
}

function firstNonEmpty(...values) {
  for (const value of values) {
    const text = safeStr(value)
    if (text) return text
  }
  return ''
}

function cleanEmail(email) {
  const value = safeStr(email).toLowerCase()
  if (!value) return ''
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value) ? value : ''
}

function cleanUrl(url) {
  let value = safeStr(url)
  if (!value) return ''
  if (!/^https?:\/\//i.test(value)) value = `https://${value}`
  return value.replace(/\/+$/, '')
}

function normalizeTags(tags) {
  if (Array.isArray(tags)) {
    return [...new Set(tags.map(safeStr).filter(Boolean))]
  }
  return [...new Set(
    safeStr(tags)
      .split(',')
      .map((tag) => tag.trim())
      .filter(Boolean)
  )]
}

function parseDate(value) {
  if (!value) return null
  const date = new Date(value)
  return Number.isNaN(date.getTime()) ? null : date
}

function parseScore(value) {
  const score = Number(value)
  return Number.isFinite(score) ? score : 0
}

function compactDoc(doc) {
  return Object.fromEntries(
    Object.entries(doc).filter(([, value]) => {
      if (value === undefined || value === null || value === '') return false
      if (Array.isArray(value) && value.length === 0) return false
      return true
    })
  )
}

function classifySpecialty(jobTitle = '', company = '', tags = '') {
  const title = safeStr(jobTitle)
  const companyText = safeStr(company)
  const tagText = safeStr(tags)
  const titleLower = title.toLowerCase()

  // Explicit recruiter title signals should beat broad n8n niche tags.
  if (/\b(data|analytics|machine learning|ml|ai|genai|llm)\b/i.test(title)) return 'data'
  if (/\b(technical|engineering|engineer|software|developer|it|cloud|cyber|infrastructure|devops|sre)\b/i.test(title)) return 'tech'
  if (/\b(product recruiter|product talent|product acquisition|product hiring)\b/i.test(titleLower)) return 'product'
  if (/\b(sales|gtm|revenue|account executive|customer success|partnerships)\b/i.test(title)) return 'sales'
  if (/\b(finance|accounting|cpa|cfo|investment|banking|private equity|venture capital)\b/i.test(title)) return 'finance'
  if (/\b(operations|supply chain|logistics|procurement|people ops|talent ops|hr)\b/i.test(title)) return 'operations'
  if (/\b(healthcare|medical|clinical|nursing|pharma|biotech|life science)\b/i.test(title)) return 'healthcare'
  if (/\b(legal|attorney|counsel|compliance|paralegal)\b/i.test(title)) return 'legal'

  const text = `${title} ${companyText}`
  const scoreMap = new Map(SPECIALTY_RULES.map(({ specialty }) => [specialty, 0]))
  for (const { specialty, patterns } of SPECIALTY_RULES) {
    scoreMap.set(specialty, patterns.reduce((n, p) => n + (p.test(text) ? 1 : 0), scoreMap.get(specialty) || 0))
  }

  // n8n tags are helpful, but broad target-niche tags should not override
  // an explicit title/company signal.
  if (/\bDesign\b/.test(tagText)) scoreMap.set('creative', (scoreMap.get('creative') || 0) + 2)
  if (/\bFrontEnd\b/.test(tagText)) scoreMap.set('tech', (scoreMap.get('tech') || 0) + 2)
  if (/\bAI\b/.test(tagText)) scoreMap.set('data', (scoreMap.get('data') || 0) + 2)

  const scores = [...scoreMap.entries()].map(([specialty, score]) => ({
    specialty,
    score,
  })).filter((s) => s.score > 0).sort((a, b) => b.score - a.score)

  if (!scores.length) return 'general'
  if (scores.length === 1 || scores[0].score > scores[1].score) return scores[0].specialty
  for (const { specialty, pattern } of COMPANY_HINTS) {
    if (pattern.test(companyText)) return specialty
  }
  return scores[0].specialty
}

function normalizeRecruiterPayload(record = {}, options = {}) {
  const tags = normalizeTags(firstNonEmpty(record.tags, record.Tags))
  const firstName = firstNonEmpty(record.firstName, record.first_name, record.First_Name)
  const lastName = firstNonEmpty(record.lastName, record.last_name, record.Last_Name)
  const name = firstNonEmpty(
    record.name,
    record.recruiter_name,
    record.fullName,
    record.full_name,
    [firstName, lastName].filter(Boolean).join(' '),
    'Unknown'
  )
  const email = cleanEmail(firstNonEmpty(record.email, record.contactable_email, record.work_email))
  const personalEmail = cleanEmail(firstNonEmpty(record.personalEmail, record.personal_email, record.personalEmailAddress))
  const linkedinUrl = cleanUrl(firstNonEmpty(record.linkedinUrl, record.linkedin_url, record.linkedin, record.profile_url))
  const jobTitle = firstNonEmpty(record.jobTitle, record.job_title, record.position, record.headline)
  const company = firstNonEmpty(record.company, record.company_name, record.companyName)
  const headline = firstNonEmpty(record.headline, record['Attachment Summary'])
  const city = firstNonEmpty(record.city, record.City)
  const state = firstNonEmpty(record.state, record.State)
  const country = firstNonEmpty(record.country, record.Country).toUpperCase()
  const location = firstNonEmpty(record.location, record.Location, [city, state, country].filter(Boolean).join(', '))
  const explicitSpecialty = safeStr(record.specialty).toLowerCase()

  return compactDoc({
    airtableId: firstNonEmpty(record.airtableId, record.airtable_id),
    leadKey: firstNonEmpty(record.leadKey, record.lead_key, record.Lead_Key),
    firstName,
    lastName,
    name,
    email: email || personalEmail,
    personalEmail,
    mobileNumber: firstNonEmpty(record.mobileNumber, record.mobile_number, record.phone),
    linkedinUrl,
    publicIdentifier: firstNonEmpty(record.publicIdentifier, record.public_identifier),
    jobTitle,
    company,
    companyWebsite: cleanUrl(firstNonEmpty(record.companyWebsite, record.company_website)),
    companyDomain: firstNonEmpty(record.companyDomain, record.company_domain),
    companyLinkedin: cleanUrl(firstNonEmpty(record.companyLinkedin, record.company_linkedin)),
    location,
    city,
    state,
    country,
    source: firstNonEmpty(record.source, options.source, 'n8n'),
    sourceRunId: firstNonEmpty(record.run_id, record.sourceRunId),
    headline,
    industry: firstNonEmpty(record.industry),
    tags,
    contactMethod: firstNonEmpty(record.contactMethod, record.contact_method),
    specialty: VALID_SPECIALTIES.has(explicitSpecialty) ? explicitSpecialty : classifySpecialty([jobTitle, headline].filter(Boolean).join(' '), company, tags.join(',')),
    emailTemplate: firstNonEmpty(record.emailTemplate, record.email_template, record.attachmentDraft, record['Attachment Draft']),
    status: 'active',
    score: parseScore(record.score),
    lastSeenAt: parseDate(firstNonEmpty(record.lastSeenAt, record.last_seen_at)),
  })
}

function buildRecruiterLookup(doc) {
  const candidates = []
  if (doc.airtableId) candidates.push({ airtableId: doc.airtableId })
  if (doc.leadKey) candidates.push({ leadKey: doc.leadKey })
  if (doc.email) candidates.push({ email: doc.email })
  if (doc.linkedinUrl) candidates.push({ linkedinUrl: doc.linkedinUrl })
  if (doc.name && doc.company) candidates.push({ name: doc.name, company: doc.company })

  if (!candidates.length) return null
  return candidates.length === 1 ? candidates[0] : { $or: candidates }
}

function buildDuplicateLookup(doc) {
  const candidates = []
  if (doc.leadKey) candidates.push({ leadKey: doc.leadKey })
  if (doc.email) candidates.push({ email: doc.email })
  if (doc.linkedinUrl) candidates.push({ linkedinUrl: doc.linkedinUrl })
  if (!candidates.length) return null
  return candidates.length === 1 ? candidates[0] : { $or: candidates }
}

function mergeRecruiterData(primary, duplicate) {
  const merged = { ...primary }
  const stringFields = [
    'airtableId',
    'leadKey',
    'firstName',
    'lastName',
    'name',
    'email',
    'personalEmail',
    'mobileNumber',
    'linkedinUrl',
    'publicIdentifier',
    'jobTitle',
    'company',
    'companyWebsite',
    'companyDomain',
    'companyLinkedin',
    'location',
    'city',
    'state',
    'country',
    'source',
    'sourceRunId',
    'headline',
    'industry',
    'contactMethod',
    'emailTemplate',
    'status',
  ]

  for (const field of stringFields) {
    if (!safeStr(merged[field]) && safeStr(duplicate[field])) merged[field] = duplicate[field]
  }

  const primaryTags = Array.isArray(primary.tags) ? primary.tags : []
  const duplicateTags = Array.isArray(duplicate.tags) ? duplicate.tags : []
  merged.tags = [...new Set([...primaryTags, ...duplicateTags].map(safeStr).filter(Boolean))]
  merged.score = Math.max(Number(primary.score) || 0, Number(duplicate.score) || 0)

  if ((!merged.specialty || merged.specialty === 'general') && duplicate.specialty && duplicate.specialty !== 'general') {
    merged.specialty = duplicate.specialty
  }

  const primarySeen = primary.lastSeenAt ? new Date(primary.lastSeenAt).getTime() : 0
  const duplicateSeen = duplicate.lastSeenAt ? new Date(duplicate.lastSeenAt).getTime() : 0
  if (duplicateSeen > primarySeen) merged.lastSeenAt = duplicate.lastSeenAt

  return compactDoc(merged)
}

async function mergeDuplicateRecruitersForDoc(doc) {
  const lookup = buildDuplicateLookup(doc)
  if (!lookup) return 0

  const matches = await Recruiter.find(lookup).lean()
  if (matches.length <= 1) return 0

  const sorted = matches.sort((a, b) => {
    const sourceScore = Number(Boolean(b.sourceRunId)) - Number(Boolean(a.sourceRunId))
    if (sourceScore) return sourceScore
    const updated = new Date(b.updatedAt || 0).getTime() - new Date(a.updatedAt || 0).getTime()
    if (updated) return updated
    return (Number(b.score) || 0) - (Number(a.score) || 0)
  })

  let primary = sorted[0]
  const duplicates = sorted.slice(1)
  for (const duplicate of duplicates) {
    primary = mergeRecruiterData(primary, duplicate)
  }

  const duplicateIds = duplicates.map((duplicate) => duplicate._id)
  const { _id, __v, createdAt, updatedAt, ...updateDoc } = primary
  await Recruiter.updateOne({ _id: primary._id }, { $set: updateDoc })
  await Promise.all([
    RecruiterContact.updateMany({ recruiterId: { $in: duplicateIds } }, { $set: { recruiterId: primary._id } }),
    RecruiterJobPairing.updateMany({ recruiterId: { $in: duplicateIds } }, { $set: { recruiterId: primary._id } }),
  ])
  await Recruiter.deleteMany({ _id: { $in: duplicateIds } })

  return duplicateIds.length
}

async function dedupeRecruiters() {
  const recruiters = await Recruiter.find({}).lean()
  let groupsMerged = 0
  let duplicatesRemoved = 0

  for (const recruiter of recruiters) {
    const removed = await mergeDuplicateRecruitersForDoc(recruiter)
    if (removed > 0) {
      groupsMerged++
      duplicatesRemoved += removed
    }
  }

  return { groupsMerged, duplicatesRemoved, totalChecked: recruiters.length }
}

async function reclassifyRecruiterSpecialties() {
  const recruiters = await Recruiter.find({}).select('_id jobTitle company headline tags specialty').lean()
  let updated = 0

  for (const recruiter of recruiters) {
    const tags = Array.isArray(recruiter.tags) ? recruiter.tags.join(',') : ''
    const nextSpecialty = classifySpecialty(
      [recruiter.jobTitle, recruiter.headline].filter(Boolean).join(' '),
      recruiter.company,
      tags
    )
    if (nextSpecialty && nextSpecialty !== recruiter.specialty) {
      await Recruiter.updateOne({ _id: recruiter._id }, { $set: { specialty: nextSpecialty } })
      updated++
    }
  }

  return { updated, totalChecked: recruiters.length }
}

async function fetchAllRecruiters() {
  const token = process.env.AIRTABLE_TOKEN
  const baseId = process.env.AIRTABLE_BASE_ID
  const table = process.env.AIRTABLE_RECRUITERS_TABLE_ID

  if (!token || !baseId || !table) {
    throw new Error('AIRTABLE_TOKEN, AIRTABLE_BASE_ID, and AIRTABLE_RECRUITERS_TABLE_ID are required')
  }

  const records = []
  let offset = null
  const base = `https://api.airtable.com/v0/${baseId}/${table}`

  do {
    const params = new URLSearchParams({ pageSize: '100' })
    if (offset) params.append('offset', offset)
    const res = await fetch(`${base}?${params}`, { headers: { Authorization: `Bearer ${token}` } })
    if (!res.ok) throw new Error(`Airtable recruiter fetch error ${res.status}: ${await res.text()}`)
    const body = await res.json()
    records.push(...body.records)
    offset = body.offset || null
  } while (offset)

  return records
}

function transformRecord(record) {
  const f = record.fields || {}
  const emailTemplate = (() => {
    const s = f['Attachment Draft']
    if (!s) return null
    if (typeof s === 'string') return s
    if (s?.state === 'generated' && s?.value) return s.value
    return null
  })()
  return normalizeRecruiterPayload({
    airtableId:  record.id,
    leadKey:     f.Lead_Key || null,
    firstName:   f.First_Name || null,
    lastName:    f.Last_Name  || null,
    name:        f.recruiter_name || `${f.First_Name || ''} ${f.Last_Name || ''}`.trim() || 'Unknown',
    email:       f.email || null,
    linkedinUrl: f.linkedin_url || null,
    jobTitle:    f.job_title || null,
    company:     f.company_name || null,
    location:    f.Location || null,
    source:      f.source || null,
    headline:    f['Attachment Summary'] || null,
    specialty:   classifySpecialty(f.job_title, f.company_name, f.tags || ''),
    emailTemplate,
    score:       typeof f.score === 'number' ? f.score : 0,
    lastSeenAt:  f.last_seen_at ? new Date(f.last_seen_at) : null,
  }, { source: 'airtable' })
}

// Check freshly imported addresses before anyone can be shown them.
async function scrubAfterImport() {
  await scrubRecruiterEmails({ Recruiter })
    .then((r) => console.log('[RecruiterEmailCheck]', r))
    .catch((e) => console.warn('[RecruiterEmailCheck] failed:', e.message))
}

async function syncRecruiters() {
  console.log('[RecruiterSync] Fetching from Airtable…')
  const records = await fetchAllRecruiters()
  console.log(`[RecruiterSync] ${records.length} records fetched`)

  let upserted = 0, skipped = 0
  for (const record of records) {
    try {
      await Recruiter.findOneAndUpdate(
        { airtableId: record.id },
        { $set: transformRecord(record) },
        { upsert: true, new: true }
      )
      upserted++
    } catch (e) {
      console.warn(`[RecruiterSync] Skipped ${record.id}: ${e.message}`)
      skipped++
    }
  }

  await scrubAfterImport()
  console.log(`[RecruiterSync] Done — upserted: ${upserted}, skipped: ${skipped}`)
  return { upserted, skipped, total: records.length }
}

async function upsertRecruiters(records) {
  let upserted = 0, skipped = 0, duplicatesRemoved = 0
  for (const record of records) {
    const doc = normalizeRecruiterPayload(record)
    const lookup = buildRecruiterLookup(doc)
    if (!lookup) {
      skipped++
      continue
    }
    try {
      const saved = await Recruiter.findOneAndUpdate(
        lookup,
        { $set: doc },
        { upsert: true, new: true, setDefaultsOnInsert: true }
      )
      duplicatesRemoved += await mergeDuplicateRecruitersForDoc(saved.toObject ? saved.toObject() : saved)
      upserted++
    } catch (e) {
      console.warn(`[upsertRecruiters] Skipped ${doc.leadKey || doc.email || doc.linkedinUrl || doc.name}: ${e.message}`)
      skipped++
    }
  }
  await scrubAfterImport()
  console.log(`[upsertRecruiters] Done — upserted: ${upserted}, skipped: ${skipped}`)
  return { upserted, skipped, duplicatesRemoved, total: records.length }
}

module.exports = {
  syncRecruiters,
  upsertRecruiters,
  dedupeRecruiters,
  reclassifyRecruiterSpecialties,
  normalizeRecruiterPayload,
  classifySpecialty,
}
