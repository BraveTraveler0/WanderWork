import { useState, useEffect, useRef, useCallback, lazy } from 'react'
import { Briefcase, Coins, MailPlus, Sparkles, Users, Zap } from 'lucide-react'
import Sidebar from './components/Sidebar'
import RecruiterOutreach from './components/RecruiterOutreach'
import JobFeed from './components/JobFeed'
import StatsPanel from './components/StatsPanel'
import ParticleProfile from './components/ParticleProfile'
import SettingsPage from './components/SettingsPage'
import PrivacyPolicyPage from './components/PrivacyPolicyPage'
import TermsOfServicePage from './components/TermsOfServicePage'
import PlansPage from './components/PlansPage'
import { capturePayPalOrder } from './api/stripe'
import ProfilePage from './components/ProfilePage'
import FinishSetupCard from './components/FinishSetupCard'
import MessagesPage, { getUnseenCount } from './components/MessagesPage'
import ReportBugPage from './components/ReportBugPage'
import JoinTeamPage from './components/JoinTeamPage'
import { API_BASE_URL } from './api/config'

// Guest-only entry points, lazy-loaded so logged-in users (the common case)
// never download them — LandingPage alone pulls in `motion`, used nowhere
// else in the app.
const LoginPage = lazy(() => import('./components/LoginPage'))
const SignupPage = lazy(() => import('./components/SignupPage'))
const ForgotPasswordPage = lazy(() => import('./components/ForgotPasswordPage'))
const LandingPage = lazy(() => import('./landing/LandingPage'))
const SearchLanding = lazy(() => import('./landing/SearchLanding'))
const BlogPage = lazy(() => import('./components/BlogPage'))
import {
  getAllJobSeekerData,
  getJobs,
  getCandidates,
  getApplications,
  getContacts,
  getCandidateJobPairings,
  getContactJobPairings,
  isUnauthorizedError,
  type Candidate,
  type Job,
  type JobSeekerData,
  type Location,
} from './api/jobseeker.ts'
import { deleteAccount } from './api/users'
import { isNewJob } from './utils/jobUtils'
import { trackSignupCompleted } from './utils/signupTracking'

const API_BASE = API_BASE_URL

// A job picked on the landing page ("Customize my application") is kept here
// so it survives sign-up, including OAuth redirects that reload the page.
const PENDING_COVER_LETTER_KEY = 'ww_pending_cover_letter_job'
const PENDING_COVER_LETTER_META_KEY = 'ww_pending_cover_letter_job_meta'
type PendingJobMeta = { title: string; company: string }
const readPendingCoverLetterJob = () => {
  try { return sessionStorage.getItem(PENDING_COVER_LETTER_KEY) } catch { return null }
}
const readPendingCoverLetterMeta = (): PendingJobMeta | null => {
  try { return JSON.parse(sessionStorage.getItem(PENDING_COVER_LETTER_META_KEY) || 'null') } catch { return null }
}
const writePendingCoverLetterJob = (jobId: string | null, meta?: PendingJobMeta) => {
  try {
    if (jobId) sessionStorage.setItem(PENDING_COVER_LETTER_KEY, jobId)
    else sessionStorage.removeItem(PENDING_COVER_LETTER_KEY)
    if (jobId && meta) sessionStorage.setItem(PENDING_COVER_LETTER_META_KEY, JSON.stringify(meta))
    else sessionStorage.removeItem(PENDING_COVER_LETTER_META_KEY)
  } catch { /* storage blocked: the in-memory state still works */ }
}
// Case-insensitive: people type and share /LANDING or /Landing too.
const isLandingPath = (path: string) => {
  const p = path.toLowerCase().replace(/\/+$/, '')
  return p === '/landing' || p.startsWith('/landing/')
}
const isClassicLandingPath = (path: string) => path.toLowerCase().startsWith('/landing/classic')

// Send /LANDING, /Landing/ etc. to the one canonical lowercase URL, keeping
// the query (ad parameters) and hash.
if (typeof window !== 'undefined' && isLandingPath(window.location.pathname)) {
  const canonical = window.location.pathname.toLowerCase().replace(/\/+$/, '')
  if (canonical !== window.location.pathname) {
    window.history.replaceState(window.history.state, '', `${canonical}${window.location.search}${window.location.hash}`)
  }
}

const NON_ENGLISH_CHARS = /[äöüßéèêëàâçñïîùûœæøåãõ]/i
const NON_ENGLISH_WORDS = /\b(und|oder|mit|für|auf|bei|wir|sind|haben|wird|eine|nicht|aber|mehr|auch|nach|wenn|noch|kann|muss|über|unter|durch|statt|unsere|unser|bewirb|stellenangebot|et|pour|avec|dans|sur|les|une|qui|par|notre|vous|nous|leur|des|offre|emploi|poste|empresa|trabajo|para|que|del|los|nuestro|con|desde|puesto|vaga|vagas|nosso|nossa|com|cargo|em|uma|och|eller|med|för|på|vid|är|har|bli|en|ett|og|til|av|er|som|vi|kan|dit|het|een|van|der|bij|zijn|naar|deze|wordt|worden|onze|per|con|nel|della|delle|lavoro|siamo|cerchiamo|offerta)\b/i
const isLikelyEnglish = (text: string) => {
  if (!text) return true
  if (NON_ENGLISH_CHARS.test(text)) return false
  if (NON_ENGLISH_WORDS.test(text)) return false
  return true
}

const getObjectIdDate = (id: unknown): Date | null => {
  if (typeof id === 'string' && /^[0-9a-f]{24}$/i.test(id)) {
    return new Date(parseInt(id.substring(0, 8), 16) * 1000)
  }
  return null
}


// Drops the profile copy saved in this browser, so the next person to sign in
// here never sees someone else's details or resume. The server has the real copy.
const clearStoredProfile = () => {
  localStorage.removeItem('wanderworkProfile')
  localStorage.removeItem('wanderHireProfile')
}

const getMigratedStorageItem = (key: string, oldKeys: string[] = []) => {
  if (typeof window === 'undefined') return null
  const current = localStorage.getItem(key)
  if (current !== null) return current
  for (const oldKey of oldKeys) {
    const oldValue = localStorage.getItem(oldKey)
    if (oldValue !== null) {
      localStorage.setItem(key, oldValue)
      return oldValue
    }
  }
  return null
}

const getInitials = (name: string) => {
  return name
    .split(' ')
    .filter(Boolean)
    .slice(0, 2)
    .map((part) => part[0]?.toUpperCase() ?? '')
    .join('')
}

const asText = (value: unknown, fallback = ''): string => {
  if (typeof value === 'string') return value
  if (value == null) return fallback
  if (typeof value === 'number' || typeof value === 'boolean') return String(value)
  return fallback
}

const asTextList = (value: unknown): string[] => {
  if (Array.isArray(value)) return value.map((item) => asText(item).trim()).filter(Boolean)
  if (typeof value === 'string') return value.split(',').map((item) => item.trim()).filter(Boolean)
  return []
}

const asArray = (value: unknown): any[] => Array.isArray(value) ? value : []

const WELCOME_MODAL_VERSION = 'beta-welcome-tokens-v1'

const getWelcomeStorageKey = (user: any) => {
  const identifier = user?._id || user?.id || user?.email || user?.displayName || 'guest'
  return `wanderworkWelcomeSeen:${WELCOME_MODAL_VERSION}:${String(identifier).toLowerCase()}`
}

// Seed data (mirrors seed-backend.js) to keep UI populated if backend is empty
const seedJobs: Job[] = [
  {
    _id: 'seed-wh001',
    job_code: 'WH001',
    title: 'Senior Full Stack Developer',
    company: 'TechCorp',
    salary: '$120k-$160k',
    location: [{ city: 'San Francisco', state: 'CA', postalCode: '94102', country: 'USA' }],
    url: 'https://example.com/jobs/1',
    jobType: 'Full-time',
    datePosted: new Date(Date.now() - 2 * 24 * 60 * 60 * 1000).toISOString(),
    shortDescription: 'Build scalable web applications with React, Node.js, and PostgreSQL.',
    tags: ['React', 'Node.js', 'TypeScript', 'PostgreSQL', 'AWS']
  },
  {
    _id: 'seed-wh002',
    job_code: 'WH002',
    title: 'Product Designer',
    company: 'DesignHub',
    salary: '$100k-$140k',
    location: [{ city: 'New York', state: 'NY', postalCode: '10001', country: 'USA' }],
    url: 'https://example.com/jobs/2',
    jobType: 'Full-time',
    datePosted: new Date(Date.now() - 5 * 24 * 60 * 60 * 1000).toISOString(),
    shortDescription: 'Create beautiful, user-centered designs for our mobile and web products.',
    tags: ['Figma', 'UI/UX', 'Prototyping', 'User Research']
  },
  {
    _id: 'seed-wh003',
    job_code: 'WH003',
    title: 'DevOps Engineer',
    company: 'CloudSystems',
    salary: '$130k-$170k',
    location: [{ city: 'Austin', state: 'TX', postalCode: '73301', country: 'USA' }],
    url: 'https://example.com/jobs/3',
    jobType: 'Full-time',
    datePosted: new Date(Date.now() - 1 * 24 * 60 * 60 * 1000).toISOString(),
    shortDescription: 'Manage cloud infrastructure and CI/CD pipelines for a high-traffic platform.',
    tags: ['Kubernetes', 'Docker', 'AWS', 'Terraform', 'CI/CD']
  }
]

const JOB_BOARDS = new Set([
  'linkedin', 'indeed', 'glassdoor', 'monster', 'ziprecruiter', 'wellfound', 'angellist',
  'greenhouse', 'lever', 'workday', 'ashby', 'smartrecruiters', 'jobvite', 'icims',
  'bamboohr', 'recruitee', 'workable', 'personio', 'teamtailor', 'jobs', 'careers',
  'remote', 'remoteok', 'weworkremotely', 'builtin', 'dice', 'simplyhired',
])

const isUnknownCompany = (value?: unknown) => {
  if (!value) return true
  const v = asText(value).trim().toLowerCase()
  if (/^(unknown|n\/a|na|none|null|undefined|\-|tbd)$/i.test(v)) return true
  // Treat job board names stored as company by scrapers as unknown
  if (JOB_BOARDS.has(v)) return true
  return false
}

const inferCompanyFromUrl = (url: string) => {
  if (!url) return ''
  try {
    const parsed = new URL(url)
    const host = parsed.hostname.replace(/^www\./i, '')
    const parts = host.split('.').filter(Boolean)
    if (parts.length === 0) return ''
    const root = parts.length >= 2 ? parts[parts.length - 2] : parts[0]
    const blocked = new Set([
      'greenhouse', 'lever', 'workday', 'myworkdayjobs', 'ashbyhq', 'ashby', 'smartrecruiters',
      'applytojob', 'jobvite', 'icims', 'jazz', 'recruitee', 'bamboohr', 'indeed', 'linkedin',
      'glassdoor', 'monster', 'ziprecruiter', 'wellfound', 'angellist', 'careers', 'jobs',
      'workable', 'personio', 'teamtailor'
    ])
    if (blocked.has(root.toLowerCase())) return ''
    return root
      .split('-')
      .filter(Boolean)
      .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
      .join(' ')
  } catch {
    return ''
  }
}

const inferCompanyFromDescription = (description: string, jobTitle?: string) => {
  if (!description) return ''
  const text = description.replace(/\s+/g, ' ').trim()
  if (!text) return ''

  const normalizeCandidate = (value: string) => {
    const cleaned = value.replace(/^[\"'“”‘’]+|[\"'“”‘’,.;:]+$/g, '').replace(/\s+/g, ' ').trim()
    if (!cleaned) return ''
    if (/^(the|our|we|you|your|this|that|these|those)$/i.test(cleaned)) return ''
    if (/^(company|team|role|position)$/i.test(cleaned)) return ''
    return cleaned
  }

  const splitWords = (value: string) => value.toLowerCase().split(/[^a-z0-9]+/).filter(Boolean)
  const titleWords = new Set(splitWords(jobTitle || ''))
  const roleWords = new Set([
    'senior', 'lead', 'principal', 'engineer', 'developer', 'designer', 'manager', 'director',
    'analyst', 'product', 'marketing', 'sales', 'ux', 'ui', 'full', 'stack', 'front', 'back',
    'software', 'data', 'business', 'project', 'brand', 'role', 'position'
  ])

  const isLikelyCompany = (value: string) => {
    const cleaned = normalizeCandidate(value)
    if (!cleaned) return false
    const words = splitWords(cleaned)
    if (!words.length) return false
    if (words.every((word) => titleWords.has(word))) return false
    if (words.every((word) => roleWords.has(word))) return false
    if (words.length === 1 && words[0].length < 3 && !/^[A-Z]{2,}$/.test(cleaned)) return false
    return true
  }

  const patterns = [
    /(?:^|[.!?\n]\s*)(?:at|with|join)\s+([A-Z][\w&.'-]+(?:\s+[A-Z][\w&.'-]+){0,4})/,
    /(?:^|[.!?\n]\s*)(?:company|company overview|about)\s*[:\-]?\s*([A-Z][\w&.'-]+(?:\s+[A-Z][\w&.'-]+){0,4})/,
    /\b([A-Z][\w&.'-]+(?:\s+[A-Z][\w&.'-]+){0,4})\s+(?:is|are|was|were)\s+(?:a|an|the)\b/,
    /\b([A-Z]{2,}(?:\s+[A-Z]{2,}){0,3})\b/
  ]

  for (const pattern of patterns) {
    const match = text.match(pattern)
    if (match?.[1]) {
      const candidate = normalizeCandidate(match[1])
      if (candidate && isLikelyCompany(candidate)) return candidate
    }
  }

  const candidateCounts = new Map<string, number>()
  const capsPattern = /\b([A-Z][a-z0-9&.'-]+(?:\s+[A-Z][a-z0-9&.'-]+){0,3})\b/g
  let found = capsPattern.exec(text)
  while (found) {
    const candidate = normalizeCandidate(found[1])
    if (candidate && isLikelyCompany(candidate)) {
      candidateCounts.set(candidate, (candidateCounts.get(candidate) || 0) + 1)
    }
    found = capsPattern.exec(text)
  }

  let best = ''
  let bestCount = 0
  for (const [candidate, count] of candidateCounts.entries()) {
    if (count > bestCount) {
      best = candidate
      bestCount = count
    }
  }

  return best
}

const cleanCompanyName = (raw: unknown): string => {
  // Strip junk patterns like "Oriient About Oriient", "Acme Inc About Acme Inc"
  let s = asText(raw, 'Unknown').trim()
  // Remove trailing "About <anything>" suffixes
  s = s.replace(/\s+About\s+.+$/i, '').trim()
  // Remove leading "About <Company>" prefixes
  s = s.replace(/^About\s+/i, '').trim()
  // Remove "@ CompanyName" suffixes in job titles that leaked into company field
  s = s.replace(/\s*@\s*.+$/, '').trim()
  return s
}

const inferCompanyName = (company: unknown, description: string, url: string, title?: string) => {
  if (!isUnknownCompany(company)) return cleanCompanyName(company)
  const fromDescription = inferCompanyFromDescription(description, title)
  if (fromDescription) return cleanCompanyName(fromDescription)
  const fromUrl = inferCompanyFromUrl(url)
  if (fromUrl) return fromUrl
  return asText(company, 'Unknown').trim() || 'Unknown'
}

const cleanLocationString = (raw: string): string => {
  // If it looks like a sentence/description rather than a real location, fall back to Remote
  const descriptionLike = /\b(we|our|the company|globally|across|worldwide|seeking|hiring|looking|team|opportunity)\b/i
  if (descriptionLike.test(raw) && raw.length > 40) return 'Remote'
  // Strip "About X" or trailing company names that leaked in
  let s = raw.replace(/\s*-\s*(Remote|Hybrid|On-site)$/i, (_, type) => ` - ${type}`).trim()
  // If it's very long and contains a dash followed by Remote, keep just "Remote"
  if (/^\s*remote\s*$/i.test(s)) return 'Remote'
  return s
}

// Fix Wellfound job URLs that are missing a numeric ID — those URLs always 404 in the browser.
// Wellfound's current format is /company/[slug]/jobs/[numeric-id]-[title-slug].
// When the stored URL has no numeric prefix (e.g. /jobs/machine-learning-engineer), fall back
// to the company's jobs listing page which is always a working URL.
function normalizeJobUrl(url: string | undefined): string {
  if (!url) return ''
  try {
    const u = new URL(url)
    if (!u.hostname.includes('wellfound.com')) return url
    const match = u.pathname.match(/^\/company\/([^/]+)\/jobs\/([^/]+)$/)
    if (match) {
      const jobSlug = match[2]
      // If the job slug starts with a numeric ID the URL is current-format and should work
      if (/^\d/.test(jobSlug)) return url
      // No numeric ID — fall back to the company's jobs page
      return `https://wellfound.com/company/${match[1]}/jobs`
    }
  } catch { /* invalid URL, return as-is */ }
  return url
}

// Transform backend job data to component format
const buildRemoteLocationPrefix = (rawLocation: unknown, normalizedLocation: string): string | null => {
  const rawText = typeof rawLocation === 'string'
    ? rawLocation
    : Array.isArray(rawLocation)
      ? rawLocation
          .map((loc: any) => [loc?.city, loc?.state].filter(Boolean).join(', '))
          .filter(Boolean)
          .join(' / ')
      : ''

  const text = rawText.trim()
  if (!text) return null

  const isRemoteLike = /\b(remote|work from home|wfh|virtual|online)\b/i.test(text)
  if (!isRemoteLike && !/^remote$/i.test(normalizedLocation)) return null

  const cleanedText = text
    .replace(/^(?:remote|work from home|wfh|virtual|online)\b[\s\-/,:]*/i, '')
    .trim()

  const onlyMatch = cleanedText.match(/([A-Za-z0-9][A-Za-z0-9 .,'-]+?)\s+only\b/i)
  if (!onlyMatch) return null

  const qualifier = onlyMatch[1].trim().replace(/^[\-/]\s*/, '').trim()
  if (!qualifier || /^(remote|work from home|wfh|virtual|online)$/i.test(qualifier)) return null

  return `Remote — ${qualifier}`
}

function transformJob(job: Job, index: number) {
  const locationString = (() => {
    const locVal: any = (job as any).location
    if (Array.isArray(locVal)) {
      const parts = locVal
        .map((loc: Location) => [loc?.city, loc?.state].filter(Boolean).join(', '))
        .filter(Boolean)
      if (parts.length) return parts.join(' / ')
    }
    if (typeof locVal === 'string') return cleanLocationString(locVal)
    return 'Remote'
  })()

  const rawDate = (job as any).datePosted || (job as any).postedAt || (job as any).postedDate || (job as any).date_posted || null

  // Try parsing the date - handle various formats
  let parsedDate = null
  if (rawDate) {
    parsedDate = new Date(rawDate)
    if (isNaN(parsedDate.getTime()) && typeof rawDate === 'string') {
      parsedDate = new Date(rawDate + 'Z')
    }
    if (isNaN(parsedDate.getTime()) && !isNaN(Number(rawDate))) {
      parsedDate = new Date(Number(rawDate))
    }
  }
  if (parsedDate && isNaN(parsedDate.getTime())) parsedDate = null

  // Fallback: extract creation timestamp from MongoDB ObjectId (first 4 bytes = unix seconds)
  const objectIdDate = getObjectIdDate((job as any)._id)

  const dateStr = parsedDate ? parsedDate.toISOString() : (objectIdDate?.toISOString() ?? null)

  const description = (() => {
    const isDateLike = (value: string) => {
      // simple ISO-ish check to avoid using dates as descriptions
      return /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/.test(value)
    }

    const stripHtml = (html: string) => {
      const tmp = document.createElement('div')
      tmp.innerHTML = html
      return tmp.textContent || tmp.innerText || ''
    }

    const normalizeString = (value: string) => {
      const trimmed = value.trim()
      const plain = trimmed.includes('<') ? stripHtml(trimmed) : trimmed
      return plain.trim()
    }

    const stripDescriptionMeta = (value: string) => {
      let cleaned = value
      cleaned = cleaned.replace(/updated description\s*:/gi, '')
      cleaned = cleaned.replace(/\bcompany\s*name\s*:\s*[^.\n\r]*/gi, '')
      cleaned = cleaned.replace(/\bcompany\s*:\s*[^.\n\r]*/gi, '')
      cleaned = cleaned.replace(/\bname\s*:\s*/gi, '')
      cleaned = cleaned.replace(/\bsalary\s*:\s*[^.\n\r]*/gi, '')
      cleaned = cleaned.replace(/\bcompensation\s*:\s*[^.\n\r]*/gi, '')
      cleaned = cleaned.replace(/\bbenefits\s*:\s*[^.\n\r]*/gi, '')
      cleaned = cleaned.replace(/\bpay\s*:\s*[^.\n\r]*/gi, '')
      cleaned = cleaned.replace(/\s{2,}/g, ' ').trim()
      return cleaned
    }

    const isMetaOnly = (value: string) => {
      const lower = value.toLowerCase()
      const hasMeta = lower.includes('company name') || lower.includes('salary') || lower.includes('compensation') || lower.includes('benefits') || lower.includes('pay')
      return hasMeta && value.length < 80
    }

    const candidates = [
      (job as any).description,
      (job as any).shortDescription,
      (job as any).description_short,
      (job as any).descriptionShort,
      (job as any).description_text,
      (job as any).descriptionText,
      (job as any)['Job Description'],
      (job as any).jobDescription,
      (job as any).summary,
    ]
    for (const candidate of candidates) {
      if (!candidate) continue
      if (typeof candidate === 'string') {
        const normalized = normalizeString(candidate)
        const cleaned = stripDescriptionMeta(normalized)
        if (cleaned && !isDateLike(cleaned) && !isMetaOnly(cleaned)) return cleaned
      } else if (Array.isArray(candidate)) {
        const joined = candidate.filter(Boolean).join(' ')
        const normalized = normalizeString(joined)
        const cleaned = stripDescriptionMeta(normalized)
        if (cleaned && !isDateLike(cleaned) && !isMetaOnly(cleaned)) return cleaned
      } else if (typeof candidate === 'object') {
        const values = Object.values(candidate).filter((v) => typeof v === 'string') as string[]
        const combined = normalizeString(values.join(' '))
        const cleaned = stripDescriptionMeta(combined)
        if (cleaned && !isDateLike(cleaned) && !isMetaOnly(cleaned)) return cleaned
      }
    }

    // Generic sniff: find the first non-trivial string field on the job
    const excludedKeys = new Set([
      '_id', 'title', 'company', 'salary', 'location', 'job_code', 'code', 'jobType', 'type', 'url',
      'datePosted', 'postedAt', 'preparedAt', 'createdAt', 'updatedAt'
    ])
    for (const [key, value] of Object.entries(job as any)) {
      if (excludedKeys.has(key)) continue
      if (typeof value === 'string') {
        const normalized = normalizeString(value)
        if (normalized.length >= 20 && !normalized.startsWith('http') && !isDateLike(normalized)) return normalized
      }
      if (Array.isArray(value)) {
        const normalized = normalizeString(value.filter(Boolean).join(' '))
        if (normalized.length >= 20 && !isDateLike(normalized)) return normalized
      }
      if (value && typeof value === 'object') {
        const normalized = normalizeString(Object.values(value).filter((v) => typeof v === 'string').join(' '))
        if (normalized.length >= 20 && !isDateLike(normalized)) return normalized
      }
    }

    return 'No description available'
  })()

  const remoteLocationPrefix = buildRemoteLocationPrefix((job as any).location, locationString)
  const descriptionWithRemoteNote = remoteLocationPrefix ? `${remoteLocationPrefix}\n\n${description}` : description

  const jobTitle = asText((job as any).title, 'Untitled')
  const inferredCompany = inferCompanyName((job as any).company, descriptionWithRemoteNote, asText((job as any).url), jobTitle)

  return {
    id: index + 1,
    backendId: job._id,
    title: jobTitle,
    company: inferredCompany,
    description: descriptionWithRemoteNote,
    location: locationString,
    skills: (job as any).tags || (job as any).skills || [],
    hasNewBadge: isNewJob({ postedAt: dateStr }),
    interested: false,
    showCoverLetter: false,
    postedAt: dateStr,
    salary: (job as any).salary,
    url: normalizeJobUrl((job as any).url),
    apply_url: (job as any).apply_url || (job as any).applyUrl || null,
    company_url: (job as any).company_url || null,
    jobType: (job as any).jobType || (job as any).job_type || (job as any).type,
    job_code: (job as any).job_code || (job as any).code,
    rawDate: dateStr, // Use the parsed dateStr instead of original rawDate
  }
}

function App() {
  const [selectedJobId, setSelectedJobId] = useState<number | null>(null)
  const [selectedJobRecord, setSelectedJobRecord] = useState<any | null>(null)
  const [data, setData] = useState<JobSeekerData | null>(null)
  const [transformedJobs, setTransformedJobs] = useState<any[]>([])
  const [publicJobs, setPublicJobs] = useState<any[]>([])
  const [publicJobsLoading, setPublicJobsLoading] = useState(true)
  const [liveNewJobsCount, setLiveNewJobsCount] = useState<number | null>(null)
  const [loading, setLoading] = useState(true)
  const [topVisibleJobId, setTopVisibleJobId] = useState<number | null>(null)
  const [topVisibleJobRecord, setTopVisibleJobRecord] = useState<any | null>(null)
  const [error, setError] = useState<string | null>(null)
  const [showNewOnly, setShowNewOnly] = useState(false)
  const [currentPage, setCurrentPage] = useState<'dashboard' | 'settings' | 'privacy' | 'terms' | 'plans' | 'profile' | 'accountsettings' | 'personal' | 'payment' | 'upgrade' | 'messages' | 'reportbug' | 'jointeam' | 'blog'>(() => {
    const path = window.location.pathname
    if (path === '/privacy') return 'privacy'
    if (path === '/terms') return 'terms'
    if (path === '/bug-report' || path === '/report-bug') return 'reportbug'
    if (/^\/(aonverse\/)?blog(\/|$)/.test(path)) return 'blog'
    return 'dashboard'
  })
  const [unseenAppCount, setUnseenAppCount] = useState(0)
  const [settingsTab, setSettingsTab] = useState<'account' | 'personal' | 'payment' | 'upgrade' | 'extension'>('personal')
  const [pendingCoverLetterJobId, setPendingCoverLetterJobId] = useState<string | null>(readPendingCoverLetterJob)
  const [autoOpenCoverLetterJobId, setAutoOpenCoverLetterJobId] = useState<number | null>(null)
  const [showMenu, setShowMenu] = useState(false)
  const [hamburgerHovered, setHamburgerHovered] = useState(false)
  const [logoText, setLogoText] = useState('')
  useEffect(() => {
    const FULL = 'WANDER/WORK'
    let i = 0
    const timer = setInterval(() => {
      i++
      setLogoText(FULL.slice(0, i))
      if (i >= FULL.length) clearInterval(timer)
    }, 75)
    return () => clearInterval(timer)
  }, [])

  const [oauthError, setOauthError] = useState<string | null>(null)
  const [tokenClaimNotice, setTokenClaimNotice] = useState<{ text: string; success: boolean } | null>(null)
  const [showWelcomeModal, setShowWelcomeModal] = useState(false)

  // Handle OAuth callbacks (LinkedIn redirect, etc.)
  useEffect(() => {
    const params = new URLSearchParams(window.location.search)
    const oauthToken = params.get('token')
    const oauthUser = params.get('user')
    const oauthErr = params.get('error')
    const claimToken = params.get('claimToken')
    const claimEmail = params.get('claimEmail')

    if (claimToken && claimEmail) {
      window.history.replaceState({}, '', window.location.pathname)
      fetch(`${API_BASE}/jobseeker/claim-weekly-token`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ email: claimEmail, token: claimToken }),
      })
        .then((r) => r.json())
        .then((data) => {
          if (data.success) {
            const plural = data.tokensAdded > 1
            setTokenClaimNotice({ text: `+${data.tokensAdded} free token${plural ? 's' : ''} added to your account!`, success: true })
          } else {
            setTokenClaimNotice({ text: data.error || 'Token claim failed.', success: false })
          }
          setTimeout(() => setTokenClaimNotice(null), 8000)
        })
        .catch(() => {
          setTokenClaimNotice({ text: 'Something went wrong claiming your token. Please try again.', success: false })
          setTimeout(() => setTokenClaimNotice(null), 6000)
        })
    } else if (oauthToken && oauthUser) {
      try {
        const userData = JSON.parse(decodeURIComponent(oauthUser))
        // The LinkedIn callback marks brand-new accounts so the sign-up counts.
        if (params.get('source') === 'linkedin' && params.get('new') === '1') trackSignupCompleted('linkedin')
        clearStoredProfile()
        const previousUser = getMigratedStorageItem('wanderworkUser', ['wanderHireUser'])
        if (previousUser && !previousUser.includes(`"${userData.email}"`)) {
          localStorage.removeItem('wanderworkProfileImage')
          setProfileImage(null)
        }
        localStorage.setItem('wanderworkToken', oauthToken)
        localStorage.setItem('wanderworkUser', JSON.stringify(userData))
        setToken(oauthToken)
        setUser(userData)
        setShowLogin(false)
        window.history.replaceState({}, '', window.location.pathname)
      } catch (e) {
        console.warn('OAuth callback parse error', e)
      }
    } else if (oauthErr === 'linkedin_scope') {
      setOauthError('LinkedIn connection failed. Please enable "Sign In with LinkedIn using OpenID Connect" in your LinkedIn developer app, then try again.')
      window.history.replaceState({}, '', window.location.pathname)
      setTimeout(() => setOauthError(null), 10000)
    } else if (oauthErr === 'linkedin_mismatch') {
      setOauthError('That LinkedIn account uses a different email than your Wander/Work account, so it was not connected. You are still signed in to your own account.')
      window.history.replaceState({}, '', window.location.pathname)
      setTimeout(() => setOauthError(null), 10000)
    } else if (oauthErr === 'linkedin') {
      setOauthError('LinkedIn sign-in failed. Please try again.')
      window.history.replaceState({}, '', window.location.pathname)
      setTimeout(() => setOauthError(null), 6000)
    } else if (params.get('paypal') === 'tokens' && params.get('token')) {
      // Back from PayPal with an approved order: this is what takes the payment.
      const orderId = params.get('token')!
      window.history.replaceState({}, '', window.location.pathname)
      setTokenClaimNotice({ text: 'Confirming your PayPal payment…', success: true })
      capturePayPalOrder(orderId)
        .then((r) => setTokenClaimNotice(
          r.status === 'added' ? { text: `${r.tokens} tokens added to your account! Refresh to see your new balance.`, success: true }
            : r.status === 'pending' ? { text: 'PayPal is still processing your payment. Your tokens will be added when it clears.', success: true }
              : { text: 'PayPal did not complete the payment, so no tokens were added.', success: false }))
        .catch((err) => setTokenClaimNotice({ text: err?.message || 'We could not confirm the payment.', success: false }))
        .finally(() => setTimeout(() => setTokenClaimNotice(null), 10000))
    } else if (params.get('checkout') === 'success') {
      const plan = params.get('plan')
      const type = params.get('type')
      window.history.replaceState({}, '', window.location.pathname)
      if (type === 'tokens') {
        const qty = params.get('tokens')
        setTokenClaimNotice({ text: qty ? `${qty} tokens added to your account!` : 'Tokens added to your account!', success: true })
      } else if (plan) {
        const planLabel = plan === 'pro' ? 'Pro' : plan === 'premium' ? 'Premium' : plan
        setTokenClaimNotice({ text: `You're now on Wander/Work ${planLabel}. Welcome!`, success: true })
      } else {
        setTokenClaimNotice({ text: 'Payment successful. Your account has been upgraded!', success: true })
      }
      setTimeout(() => setTokenClaimNotice(null), 8000)
    } else if (params.get('checkout') === 'cancelled') {
      window.history.replaceState({}, '', window.location.pathname)
    } else if (params.get('upgrade') === '1') {
      setCurrentPage('plans')
      window.history.replaceState({}, '', window.location.pathname)
    } else if (params.get('coverletter') === '1') {
      setCurrentPage('dashboard')
      const jobId = params.get('jobId')
      if (jobId) setPendingCoverLetterJobId(jobId)
      window.history.replaceState({}, '', window.location.pathname)
    }
  }, [])
  const [showRecruiterNavModal, setShowRecruiterNavModal] = useState(false)
  const [showAutoApplyPopover, setShowAutoApplyPopover] = useState(false)
  const autoApplyBtnRef = useRef<HTMLButtonElement>(null)
  const [profileImage, setProfileImage] = useState<string | null>(() => {
    return getMigratedStorageItem('wanderworkProfileImage', ['wanderHireProfileImage'])
  })
    const [_user, setUser] = useState<any | null>(() => {
      const stored = getMigratedStorageItem('wanderworkUser', ['wanderHireUser'])
      if (!stored) return null
      try {
        return JSON.parse(stored)
      } catch (e) {
        console.warn('Invalid wanderworkUser in localStorage, clearing')
        localStorage.removeItem('wanderworkUser')
        return null
      }
    })
  const [_token, setToken] = useState<string | null>(() => {
    return getMigratedStorageItem('wanderworkToken', ['wanderHireToken'])
  })

  useEffect(() => {
    if (!_token || !_user) {
      setShowWelcomeModal(false)
      return
    }
    const key = getWelcomeStorageKey(_user)
    setShowWelcomeModal(localStorage.getItem(key) !== 'true')
  }, [_token, _user])


  const dismissWelcomeModal = () => {
    if (_user) localStorage.setItem(getWelcomeStorageKey(_user), 'true')
    setShowWelcomeModal(false)
  }

  useEffect(() => {
    if (!showAutoApplyPopover) return
    const handler = (e: MouseEvent) => {
      const anchor = autoApplyBtnRef.current?.closest('[data-auto-apply-anchor]')
      if (!anchor || !anchor.contains(e.target as Node)) {
        setShowAutoApplyPopover(false)
      }
    }
    document.addEventListener('mousedown', handler)
    return () => document.removeEventListener('mousedown', handler)
  }, [showAutoApplyPopover])

  useEffect(() => {
    if (!showWelcomeModal) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === 'Escape') dismissWelcomeModal()
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [showWelcomeModal, _user])

  const pendingJobFetchRef = useRef<string | null>(null)
  const authFromLandingRef = useRef(false)
  useEffect(() => {
    if (!pendingCoverLetterJobId || !transformedJobs.length) return
    const match = transformedJobs.find((j: any) => j.backendId === pendingCoverLetterJobId || j.backendId?.toString() === pendingCoverLetterJobId)
    if (match) {
      setSelectedJobId(match.id)
      setAutoOpenCoverLetterJobId(match.id)
      setPendingCoverLetterJobId(null)
      writePendingCoverLetterJob(null)
      return
    }
    // A job chosen on the public landing page may not be in this user's feed
    // yet. Fetch it once and add it to the top so the cover letter can open.
    if (loading || !_token || pendingJobFetchRef.current === pendingCoverLetterJobId) return
    pendingJobFetchRef.current = pendingCoverLetterJobId
    fetch(`${API_BASE}/jobseeker/job/${encodeURIComponent(pendingCoverLetterJobId)}`)
      .then((r) => (r.ok ? r.json() : null))
      .then((job) => {
        if (!job?._id) { setPendingCoverLetterJobId(null); writePendingCoverLetterJob(null); return }
        setTransformedJobs((prev) => {
          if (prev.some((j: any) => String(j.backendId) === String(job._id))) return prev
          const nextId = prev.reduce((max: number, j: any) => Math.max(max, Number(j.id) || 0), 0) + 1
          return [{ ...transformJob(job as Job, nextId - 1), id: nextId }, ...prev]
        })
      })
      .catch(() => {})
  }, [pendingCoverLetterJobId, transformedJobs, loading, _token])

  useEffect(() => {
    if (!_user?.email) { setUnseenAppCount(0); return }
    const fetchCount = () => {
      fetch(`${API_BASE}/jobseeker/application?email=${encodeURIComponent(_user.email)}`)
        .then(r => r.json())
        .then((apps: any[]) => { if (Array.isArray(apps)) setUnseenAppCount(getUnseenCount(apps)) })
        .catch(() => {})
    }
    fetchCount()
    const interval = setInterval(fetchCount, 30000)
    return () => clearInterval(interval)
  }, [_user?.email])

  type Page = 'dashboard' | 'settings' | 'privacy' | 'terms' | 'plans' | 'profile' | 'accountsettings' | 'personal' | 'payment' | 'upgrade' | 'messages' | 'reportbug' | 'jointeam' | 'blog'
  const PAGE_URLS: Partial<Record<Page, string>> = { privacy: '/privacy', terms: '/terms', reportbug: '/bug-report', blog: '/blog/admin' }
  const navigateTo = (page: Page) => {
    const url = PAGE_URLS[page] ?? '/'
    window.history.pushState({ wanderPage: page }, '', url)
    setCurrentPage(page)
  }
  const navigateBack = () => {
    window.history.pushState({ wanderPage: 'dashboard' }, '', '/')
    setCurrentPage('dashboard')
  }

  const clearLocalAuth = () => {
    localStorage.removeItem('wanderworkToken')
    localStorage.removeItem('wanderworkUser')
    localStorage.removeItem('wanderworkProfileImage')
    clearStoredProfile()
    setUser(null)
    setToken(null)
    setData(null)
    setSelectedJobId(null)
    setSelectedJobRecord(null)
    setTopVisibleJobId(null)
    setTopVisibleJobRecord(null)
    setProfileImage(null)
  }

  const handleDeleteAccount = async () => {
    try { await deleteAccount() } catch { /* account may already be gone */ }
    clearLocalAuth()
    setCurrentPage('dashboard')
  }

  const [showLogin, setShowLogin] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    const params = new URLSearchParams(window.location.search)
    if (params.get('login') === 'true') return true
    // Email links (?signin=1, ?setup=1) open sign-in only for people who are signed out.
    return (params.get('signin') === '1' || params.get('setup') === '1') && !getMigratedStorageItem('wanderworkToken', ['wanderHireToken'])
  })
  const [showSignup, setShowSignup] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    return new URLSearchParams(window.location.search).get('signup') === 'true'
  })
  const [showPlans, setShowPlans] = useState(false)
  const [showForgotPassword, setShowForgotPassword] = useState(false)
  const [showLandingPage, setShowLandingPage] = useState<boolean>(() => {
    if (typeof window === 'undefined') return false
    return isLandingPath(window.location.pathname)
  })

  useEffect(() => {
    if (pendingCoverLetterJobId && !_token) {
      setShowLogin(true)
    }
  }, [pendingCoverLetterJobId, _token])

  // Push a history entry when navigating to auth screens so the browser back button
  // returns to the landing page instead of potentially bypassing auth.
  useEffect(() => {
    // Skip when the caller already pushed an auth entry (the landing pages do),
    // or Back would need two presses to leave the auth screen.
    if ((showLogin || showSignup) && !(window.history.state as any)?.wanderAuth) {
      window.history.pushState({ wanderAuth: true }, '')
    }
  }, [showLogin, showSignup])

  // SEO: update document title and robots meta based on current page/auth state.
  // Private pages (dashboard when authenticated, settings, auth screens) get noindex
  // so Google doesn't waste crawl budget on login walls or personal data views.
  useEffect(() => {
    const path = window.location.pathname
    const isPublicJobPage = path === '/remote-jobs' || path === '/digital-nomad-jobs' || path === '/work-from-home-jobs' || path === '/ai-job-search' || path === '/resume-cover-letter-ai'
    const publicTitle = (() => {
      if (path === '/digital-nomad-jobs') return 'Digital Nomad Jobs: Remote Work & Travel-Friendly Roles | WanderWork'
      if (path === '/work-from-home-jobs') return 'Work From Home Jobs: Remote Roles | WanderWork'
      if (path === '/ai-job-search') return 'AI Job Search: Remote Job Matching | WanderWork'
      if (path === '/resume-cover-letter-ai') return 'AI Resume Builder & Cover Letter Generator | WanderWork'
      return 'Remote Jobs: Fresh Remote Job Listings | WanderWork'
    })()
    const PAGE_META: Partial<Record<string, { title: string; noindex?: boolean }>> = {
      dashboard:      { title: 'Dashboard | WanderWork', noindex: !!_token },
      settings:       { title: 'Settings | WanderWork', noindex: true },
      profile:        { title: 'My Profile | WanderWork', noindex: true },
      messages:       { title: 'Messages | WanderWork', noindex: true },
      accountsettings:{ title: 'Account Settings | WanderWork', noindex: true },
      personal:       { title: 'Personal Info | WanderWork', noindex: true },
      payment:        { title: 'Billing | WanderWork', noindex: true },
      upgrade:        { title: 'Upgrade | WanderWork', noindex: true },
      reportbug:      { title: 'Report a Bug | WanderWork', noindex: true },
      jointeam:       { title: 'Join the Team | WanderWork', noindex: true },
      plans:          { title: 'Plans & Pricing | WanderWork', noindex: false },
      privacy:        { title: 'Privacy Policy | WanderWork', noindex: false },
      terms:          { title: 'Terms of Service | WanderWork', noindex: false },
      // Admin view of the blog. The public, indexable pages are rendered by the server.
      blog:           { title: 'Blog Admin | WanderWork', noindex: true },
    }

    const effectivePage = showLandingPage ? '__landing__' : showLogin || showSignup ? '__auth__' : currentPage
    // The SPA fallback answers every path with 200, so an address the app does
    // not know (a typo, an old link) would look like a duplicate of the home page.
    // Those get noindex and no self-canonical so Google drops them.
    const isKnownPath = path === '/' || isPublicJobPage || isLandingPath(path) ||
      path === '/privacy' || path === '/terms' || path === '/bug-report' || path === '/report-bug' ||
      /^\/(aonverse\/)?blog(\/|$)/.test(path)
    const meta = !isKnownPath
      ? { title: 'Page Not Found | WanderWork', noindex: true }
      : effectivePage === '__landing__'
      ? { title: 'Remote Jobs and Tailored Applications | WanderWork', noindex: false }
      : effectivePage === '__auth__'
      ? { title: 'WanderWork: Remote Jobs & AI Job Search', noindex: true }
      : isPublicJobPage
      ? { title: publicTitle, noindex: false }
      : (PAGE_META[effectivePage] ?? { title: 'WanderWork: Remote Jobs & AI Job Search', noindex: false })

    document.title = meta.title

    let robotsTag = document.querySelector<HTMLMetaElement>('meta[name="robots"]')
    if (!robotsTag) {
      robotsTag = document.createElement('meta')
      robotsTag.name = 'robots'
      document.head.appendChild(robotsTag)
    }
    robotsTag.content = meta.noindex ? 'noindex, nofollow' : 'index, follow'

    let canonicalTag = document.querySelector<HTMLLinkElement>('link[rel="canonical"]')
    if (!canonicalTag) {
      canonicalTag = document.createElement('link')
      canonicalTag.rel = 'canonical'
      document.head.appendChild(canonicalTag)
    }
    // Unknown paths point at the home page rather than at themselves.
    canonicalTag.href = `https://www.wanderwork.io${!isKnownPath || path === '/' ? '/' : path}`
  }, [currentPage, showLogin, showSignup, showLandingPage])

  useEffect(() => {
    // Job cards are the primary content. On a cold backend, job-stats can take
    // much longer than the curated feed, so do not make both database-heavy
    // requests compete during first paint.
    const primaryFeedLoading = _token ? loading : publicJobsLoading
    if (primaryFeedLoading) return

    const controller = new AbortController()
    fetch(`${API_BASE}/jobseeker/job-stats`, { signal: controller.signal })
      .then((response) => {
        if (!response.ok) throw new Error('job-stats not available')
        return response.json()
      })
      .then((stats) => {
        if (Number.isFinite(stats?.newJobs)) setLiveNewJobsCount(stats.newJobs)
      })
      .catch((statsError) => {
        if (statsError?.name !== 'AbortError') console.warn('Could not load live job count', statsError)
      })

    return () => controller.abort()
  }, [_token, loading, publicJobsLoading])

  useEffect(() => {
    // The landing page fetches its own feed; loading this one too would make
    // two large requests compete on a phone's first paint.
    if (_token || showLandingPage) return
    const JUNK_SALARY = /^(not listed|unlisted|competitive|tbd|negotiable|n\/a|see below|varies|open|flexible)$/i
    const EXCLUDE_SRC = /indeed|linkedin/i
    const THIRTY_DAYS_AGO = Date.now() - 30 * 24 * 60 * 60 * 1000
    const mapJobs = (raw: any[]) => raw.map((j: any, i: number) => {
      const postedAt = j.date_posted || j.datePosted || j.postedAt || null
      const parsedDate = postedAt ? new Date(postedAt) : null
      const validParsedDate = parsedDate && !Number.isNaN(parsedDate.getTime()) ? parsedDate : null
      const objectIdDate = !validParsedDate ? getObjectIdDate(j._id) : null
      const effectiveDate = validParsedDate || objectIdDate
      return {
        id: i + 1,
        backendId: j._id,
        title: j.title || j.positionName || 'Untitled',
        company: j.company || 'Unknown',
        description: j.description_short || j.shortDescription || '',
        location: typeof j.location === 'string' ? j.location : 'Remote',
        salary: j.salary || 'Not Listed',
        url: j.url || '',
        apply_url: j.apply_url || j.applyUrl || null,
        company_url: j.company_url || null,
        jobType: j.job_type || j.jobType || '',
        source: j.source || '',
        skills: j.tags || j.skills || [],
        hasNewBadge: isNewJob(j),
        interested: false,
        showCoverLetter: false,
        postedAt: effectiveDate?.toISOString() || null,
      }
    })
    // Try the curated endpoint first; fall back to full list with client-side filtering
    fetch(`${API_BASE}/jobseeker/featured-jobs`)
      .then(async r => {
        if (!r.ok) throw new Error('featured-jobs not available')
        return r.json()
      })
      .then(data => {
        const jobs = (Array.isArray(data) ? data : (data?.Jobs || data?.jobs || []))
          .filter((j: any) => {
            const t = String(j.title || ''); const d = String(j.description_short || j.shortDescription || j.description || '')
            return isLikelyEnglish(t) && isLikelyEnglish(d)
          })
        setPublicJobs(mapJobs(jobs))
      })
      .catch(() =>
        fetch(`${API_BASE}/jobseeker/job`)
          .then(r => r.json())
          .then(data => {
            const all: any[] = Array.isArray(data) ? data : (data?.Jobs || data?.jobs || [])
            const filtered = all
              .filter(j => {
                const src = String(j.source || '').toLowerCase()
                if (EXCLUDE_SRC.test(src)) return false
                const raw = j.date_posted || j.datePosted || j.postedAt
                if (raw) {
                  const ts = new Date(raw).getTime()
                  if (!Number.isNaN(ts) && ts < THIRTY_DAYS_AGO) return false
                }
                const title = String(j.title || j.positionName || '').trim()
                const company = String(j.company || '').trim()
                const descText = String(j.description_short || j.shortDescription || j.description || '')
                if (!isLikelyEnglish(title) || !isLikelyEnglish(descText)) return false
                return title && title !== 'Untitled' && company && company !== 'Unknown' && (j.url || j.apply_url)
              })
              .map(j => {
                const salary = String(j.salary || '')
                const hasSalary = salary && !JUNK_SALARY.test(salary) && /\d/.test(salary)
                const desc = String(j.description_short || j.shortDescription || '')
                let score = 0
                if (hasSalary) score += 3
                if (desc.length >= 250) score += 3
                else if (desc.length >= 80) score += 2
                else if (desc.length >= 20) score += 1
                score += Math.random() * 0.5
                return { j, score }
              })
              .sort((a, b) => b.score - a.score)
              .map(({ j }) => j)
            setPublicJobs(mapJobs(filtered))
          })
          .catch(() => {})
      )
      .finally(() => setPublicJobsLoading(false))
  }, [_token, showLandingPage])

  useEffect(() => {
    const handlePopState = (e: PopStateEvent) => {
      setShowLogin(false)
      setShowSignup(false)
      setShowForgotPassword(false)
      if (!_token) setShowPlans(false)
      setShowLandingPage(isLandingPath(window.location.pathname))
      const page = (e.state as any)?.wanderPage
      if (page) {
        setCurrentPage(page)
      } else {
        const path = window.location.pathname
        if (path === '/privacy') setCurrentPage('privacy')
        else if (path === '/terms') setCurrentPage('terms')
        else if (path === '/bug-report' || path === '/report-bug') setCurrentPage('reportbug')
        else if (/^\/(aonverse\/)?blog(\/|$)/.test(path)) setCurrentPage('blog')
        else setCurrentPage('dashboard')
      }
    }
    window.addEventListener('popstate', handlePopState)
    return () => window.removeEventListener('popstate', handlePopState)
  }, [_token])

  const buildFallbackCandidate = (): Candidate => {
    const storedProfileRaw = getMigratedStorageItem('wanderworkProfile', ['wanderHireProfile'])
    let storedProfile: any = null
    if (storedProfileRaw) {
      try {
        storedProfile = JSON.parse(storedProfileRaw)
      } catch {
        storedProfile = null
      }
    }

    const storedUserRaw = getMigratedStorageItem('wanderworkUser', ['wanderHireUser'])
    let storedUser: any = _user
    if (!storedUser && storedUserRaw) {
      try {
        storedUser = JSON.parse(storedUserRaw)
      } catch {
        storedUser = null
      }
    }

    const displayName =
      storedUser?.displayName ||
      storedProfile?.fullName ||
      storedProfile?.name ||
      storedUser?.email ||
      storedProfile?.email ||
      'Wanderwork Member'
    const nameParts = String(displayName || '').trim().split(' ')
    const firstName = storedProfile?.firstName || storedUser?.firstName || nameParts[0] || 'Wanderwork'
    const lastName = storedProfile?.lastName || storedUser?.lastName || nameParts.slice(1).join(' ') || 'Member'
    const resumeUrl = typeof storedProfile?.resume === 'string'
      ? storedProfile.resume
      : storedProfile?.resume?.url || storedProfile?.resumeLink || ''
    return {
      _id: storedUser?._id || storedUser?.id || 'local-profile',
      email: storedUser?.email || storedProfile?.email || '',
      firstName,
      lastName,
      phone: storedProfile?.phone || '',
      location: storedProfile?.location
        ? [{ locationName: storedProfile.location, city: storedProfile.location }]
        : [{ locationName: 'New York, NY', city: 'New York', state: 'NY' }],
      targetRoles: storedProfile?.title ? [storedProfile.title] : [],
      seniority: [],
      skills: storedProfile?.skills ? String(storedProfile.skills).split(',').map((s: string) => s.trim()).filter(Boolean) : [],
      urls: storedProfile ? [
        storedProfile.linkedin ? { urlName: 'LinkedIn', urlAddress: storedProfile.linkedin } : null,
        storedProfile.portfolio ? { urlName: 'Portfolio', urlAddress: storedProfile.portfolio } : null,
        storedProfile.github ? { urlName: 'GitHub', urlAddress: storedProfile.github } : null,
        storedProfile.calendly ? { urlName: 'Calendly', urlAddress: storedProfile.calendly } : null
      ].filter(Boolean) : [],
      resume: storedProfile?.resume || {},
      resumeLink: resumeUrl,
      status: 'active',
      paidUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000).toISOString()
    }
  }
  const handleCandidateUpdate = (patch: any) => {
    if (!patch || typeof patch !== 'object') return
    setData((prev) => {
      const base = prev ?? {
        Applications: [],
        Contacts: [],
        CandidateJobPairing: [],
        ContactJobPairing: [],
        Jobs: seedJobs,
        Candidates: [],
      }
      const baseCandidate = (base.Candidates && base.Candidates[0]) || buildFallbackCandidate() || {}
      const updated = { ...baseCandidate, ...patch }
      const restCandidates = Array.isArray(base.Candidates) ? base.Candidates.slice(1) : []
      return { ...base, Candidates: [updated, ...restCandidates] }
    })
  }

  const refreshPairings = async () => {
    try {
      const pairings = await getCandidateJobPairings()
      if (Array.isArray(pairings)) {
        setData((prev) => prev ? { ...prev, CandidateJobPairing: pairings } : prev)
      }
    } catch (_) {}
  }

  const searchJobsFromDatabase = useCallback(async (query: string) => {
    const results = await getJobs({ query, limit: 200 })
    return results.map((job, index) => transformJob(job as Job, 50000 + index))
  }, [])

  // Defensive default to avoid null data usage
  const fallbackCandidate = buildFallbackCandidate()
  const safeDataBase: JobSeekerData = (data ?? {
    Applications: [],
    Contacts: [],
    CandidateJobPairing: [],
    ContactJobPairing: [],
    Jobs: seedJobs,
    Candidates: [],
  }) as JobSeekerData
  const safeCandidates = safeDataBase.Candidates?.length
    ? safeDataBase.Candidates
    : (fallbackCandidate ? [fallbackCandidate] : [])
  const safeData: JobSeekerData = {
    ...safeDataBase,
    Candidates: safeCandidates
  }

  // Mock jobs with varied data
  const mockJobs = [
    {
      id: 1,
      title: 'Full Stack Developer',
      company: 'Delta',
      description: 'Build scalable web applications with modern technologies. We\'re looking for experienced full stack developers to join our innovative team.',
      location: 'Atlanta, GA',
      skills: ['React', 'Node.js', 'TypeScript', 'PostgreSQL'],
      hasNewBadge: true,
      interested: true,
      showCoverLetter: true,
      postedAt: new Date().toISOString(),
    },
    {
      id: 2,
      title: 'Product Designer',
      company: 'Coca - Cola',
      description: 'Stand out with AI-optimized resumes and personalized job matches. Create experiences that impact millions.',
      location: 'New York, NY',
      skills: ['UX Design', 'Art Direction', 'Marketing'],
      hasNewBadge: true,
      interested: false,
      showCoverLetter: false,
      postedAt: new Date(Date.now() - 3 * 24 * 60 * 60 * 1000).toISOString(),
    },
    {
      id: 3,
      title: 'Product Owner',
      company: 'Mitsubishi',
      description: 'Lead product strategy and development for our next-generation automotive technology platform.',
      location: 'Los Angeles, CA',
      skills: ['Product Strategy', 'Agile', 'Data Analysis'],
      hasNewBadge: true,
      interested: true,
      showCoverLetter: false,
      postedAt: new Date(Date.now() - 12 * 24 * 60 * 60 * 1000).toISOString(),
    },
    {
      id: 4,
      title: 'UX/UI Designer',
      company: 'Adobe',
      description: 'Join our design team to create innovative digital experiences used by millions worldwide. Shape the future of design.',
      location: 'San Francisco, CA',
      skills: ['Figma', 'User Research', 'Prototyping'],
      hasNewBadge: true,
      interested: false,
      showCoverLetter: false,
      postedAt: new Date(Date.now() - 15 * 24 * 60 * 60 * 1000).toISOString(),
    }
  ]

  useEffect(() => {
    // Public visitors use the curated public feed below. Do not call private
    // dashboard endpoints without a session token (it only creates 401s and
    // can leave the UI on placeholder data).
    if (!_token) {
      setLoading(false)
      setData(null)
      setTransformedJobs([])
      return
    }

    const controller = new AbortController()

    const useJobs = (payload: {
      jobs: Job[]
      candidates: any[]
      applications?: any[]
      contacts?: any[]
      cjPairings?: any[]
      contactPairings?: any[]
    }) => {
      const jobsMapped = payload.jobs.map((job, index) => transformJob(job as Job, index))
      setTransformedJobs(jobsMapped.length > 0 ? jobsMapped : mockJobs)
      setData({
        Applications: payload.applications || [],
        Contacts: payload.contacts || [],
        CandidateJobPairing: payload.cjPairings || [],
        ContactJobPairing: payload.contactPairings || [],
        Jobs: payload.jobs,
        Candidates: payload.candidates,
      })
      // Auto-select first job on tablet and desktop (md = 768px+)
      if (jobsMapped.length > 0 && window.innerWidth >= 768) {
        setSelectedJobId((current) => current ?? jobsMapped[0].id)
      }
    }

    const fetchData = async () => {
      setLoading(true)
      setError(null)
      
      try {
        // Preferred: single aggregate call
        try {
          const result = await getAllJobSeekerData({ signal: controller.signal })
          const sourceJobs = result?.Jobs?.length ? result.Jobs : seedJobs
          let sourceCandidates = result?.Candidates?.length ? result.Candidates : []

          // Narrow to the logged-in user's candidate when we have multiple
          if (_user?.email && sourceCandidates.length > 1) {
            const match = sourceCandidates.find((c: any) => (c.email || '').toLowerCase() === (_user.email || '').toLowerCase())
            if (match) sourceCandidates = [match]
          }

          // Logged-in user has no candidate record — account was deleted server-side
          if (_user && sourceCandidates.length === 0) {
            clearLocalAuth()
            setLoading(false)
            return
          }

          if (sourceCandidates.length === 0) {
            const fallbackCandidate = buildFallbackCandidate()
            if (fallbackCandidate) sourceCandidates = [fallbackCandidate]
          }

          setData({
            ...(result || {}),
            Jobs: sourceJobs,
            Candidates: sourceCandidates,
          } as JobSeekerData)
          useJobs({
            jobs: sourceJobs,
            candidates: sourceCandidates,
            applications: result?.Applications,
            contacts: result?.Contacts,
            cjPairings: result?.CandidateJobPairing,
            contactPairings: result?.ContactJobPairing,
          })
          return
        } catch (aggregateErr) {
          if (controller.signal.aborted) return
          // 401 = token expired or account deleted — clear auth and show the
          // public job feed. fetchJson preserves the status separately from
          // the server's human-readable message.
          if (isUnauthorizedError(aggregateErr)) {
            clearLocalAuth()
            setLoading(false)
            return
          }
          console.warn('Aggregate fetch failed, trying split endpoints:', aggregateErr)
        }

        // Fallback: parallel endpoint calls
        try {
          const [jobs, candidates, applications, contacts, cjPairings, contactPairings] = await Promise.all([
            getJobs({ signal: controller.signal }),
            getCandidates({ signal: controller.signal }),
            getApplications({ signal: controller.signal }),
            getContacts({ signal: controller.signal }),
            getCandidateJobPairings({ signal: controller.signal }),
            getContactJobPairings({ signal: controller.signal }),
          ])

          let sourceCandidates = candidates?.length ? candidates : []

          if (_user?.email && sourceCandidates.length > 1) {
            const match = sourceCandidates.find((c: any) => (c.email || '').toLowerCase() === (_user.email || '').toLowerCase())
            if (match) sourceCandidates = [match]
          }

          if (sourceCandidates.length === 0) {
            const fallbackCandidate = buildFallbackCandidate()
            if (fallbackCandidate) {
              sourceCandidates = [fallbackCandidate]
            }
          }

          const merged: JobSeekerData = {
            Jobs: jobs?.length ? jobs : seedJobs,
            Candidates: sourceCandidates,
            Applications: applications || [],
            Contacts: contacts || [],
            CandidateJobPairing: cjPairings || [],
            ContactJobPairing: contactPairings || [],
          }
          setData(merged)
          useJobs({
            jobs: merged.Jobs,
            candidates: merged.Candidates,
            applications: merged.Applications,
            contacts: merged.Contacts,
            cjPairings: merged.CandidateJobPairing,
            contactPairings: merged.ContactJobPairing,
          })
          return
        } catch (endpointErr) {
          if (controller.signal.aborted) return
          if (isUnauthorizedError(endpointErr)) {
            clearLocalAuth()
            setLoading(false)
            return
          }
          console.warn('Endpoint fetch failed, using seeds:', endpointErr)
        }

        // Final fallback: seeds + mock
        const fallbackCandidate = buildFallbackCandidate()
        const fallbackCandidates = fallbackCandidate ? [fallbackCandidate] : []
        setData({
          Jobs: seedJobs,
          Candidates: fallbackCandidates,
          Applications: [],
          Contacts: [],
          CandidateJobPairing: [],
          ContactJobPairing: [],
        })
        useJobs({
          jobs: seedJobs,
          candidates: fallbackCandidates,
          applications: [],
          contacts: [],
          cjPairings: [],
          contactPairings: [],
        })
      } catch (err) {
        if (controller.signal.aborted) return
        console.error('Failed to fetch data:', err)
        setError(err instanceof Error ? err.message : 'Failed to load data')
        setTransformedJobs(mockJobs)
      } finally {
        setLoading(false)
      }
    }

    fetchData()

    // A tab left open across a backend update (e.g. the nightly job-matching
    // run) never refetches on its own, so the dashboard can sit stuck on an
    // empty/stale match list indefinitely. Refresh when the user comes back
    // to the tab, throttled so quick tab-switching doesn't spam the API.
    let lastFetchAt = Date.now()
    const handleVisibility = () => {
      if (document.visibilityState !== 'visible') return
      if (Date.now() - lastFetchAt < 2 * 60 * 1000) return
      lastFetchAt = Date.now()
      fetchData()
    }
    document.addEventListener('visibilitychange', handleVisibility)

    return () => {
      controller.abort()
      document.removeEventListener('visibilitychange', handleVisibility)
    }
  }, [_token, _user])

  const displayedJobId = selectedJobId ?? topVisibleJobId ?? (_token ? (transformedJobs[0]?.id ?? null) : (publicJobs[0]?.id ?? null))
  const handleSelectJob = useCallback((id: number | null, job?: any) => {
    setSelectedJobId(id)
    setSelectedJobRecord(id === null ? null : (job ?? null))
  }, [])
  const handleTopJobChange = useCallback((id: number | null, job?: any) => {
    setTopVisibleJobId(id)
    setTopVisibleJobRecord(id === null ? null : (job ?? null))
  }, [])

  // Menu dropdown component
  const menuItems = [
    { label: 'My Profile',      action: () => { setCurrentPage('profile'); setShowMenu(false) } },
    { label: 'Messages',        action: () => { setCurrentPage('messages'); setUnseenAppCount(0); setShowMenu(false) } },
    { label: 'Settings',        action: () => { setCurrentPage('settings'); setSettingsTab('personal'); setShowMenu(false) } },
    { label: 'Upgrade',         action: () => { setCurrentPage('plans'); setShowMenu(false) } },
    { label: 'Report a Bug',    action: () => { navigateTo('reportbug'); setShowMenu(false) } },
    { label: 'Join Our Team!',  action: () => { setCurrentPage('jointeam'); setShowMenu(false) } },
    { label: 'Sign Out',        action: () => {
      clearLocalAuth()
      setShowLogin(false)
      setShowMenu(false)
    }},
  ]

  const MenuDropdown = () => (
    <div
      className="absolute top-full right-0 mt-2 w-[210px] rounded-[14px] z-40 overflow-hidden"
      style={{
        background: 'rgba(255,255,255,0.90)',
        backdropFilter: 'blur(20px) saturate(160%)',
        WebkitBackdropFilter: 'blur(20px) saturate(160%)',
        border: '1px solid rgba(210,220,224,0.7)',
        boxShadow: '0 8px 32px rgba(48,103,112,0.13), 0 2px 8px rgba(0,0,0,0.07)',
      }}
    >
      {menuItems.map((item, i) => (
        <button
          key={item.label}
          onClick={item.action}
          className="w-full text-left px-5 py-[11px] text-[13px] font-medium group transition-all duration-200"
          style={{
            color: '#306770',
            fontFamily: 'Manrope',
            borderTop: i > 0 ? '1px solid rgba(220,220,220,0.35)' : 'none',
            background: 'transparent',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
          }}
          onMouseEnter={(e) => {
            e.currentTarget.style.background = 'rgba(48,103,112,0.06)'
            const span = e.currentTarget.querySelector('span') as HTMLElement | null
            if (span) span.style.transform = 'translateX(5px)'
          }}
          onMouseLeave={(e) => {
            e.currentTarget.style.background = 'transparent'
            const span = e.currentTarget.querySelector('span') as HTMLElement | null
            if (span) span.style.transform = 'translateX(0)'
          }}
        >
          <span style={{ transition: 'transform 0.22s cubic-bezier(0.34,1.56,0.64,1)', display: 'inline-block' }}>
            {item.label}
          </span>
        </button>
      ))}
    </div>
  )

  const landingAuthHandlers = {
    // Auth screens opened from a landing page go back to it with browser history,
    // so the landing URL, filters and scroll position come back too.
    back: (close: () => void) => {
      if (authFromLandingRef.current && (window.history.state as any)?.wanderAuth) {
        authFromLandingRef.current = false
        window.history.back()
      } else {
        close()
      }
    },
  }

  // Search-first landing page at /landing. The earlier marketing page is kept
  // at /landing/classic. Both show regardless of auth state.
  if (showLandingPage && !isClassicLandingPath(window.location.pathname)) {
    return (
      <SearchLanding
        isAuthenticated={!!_token}
        onAuthenticated={(userData, authToken) => {
          clearStoredProfile()
          setUser(userData)
          setToken(authToken)
          setShowLandingPage(false)
          setCurrentPage('dashboard')
          window.history.pushState({}, '', '/')
        }}
        onSignIn={() => {
          authFromLandingRef.current = true
          writePendingCoverLetterJob(null)
          setPendingCoverLetterJobId(null)
          setShowLandingPage(false)
          setShowLogin(true)
          window.history.pushState({ wanderAuth: true }, '', '/?login=true')
        }}
        onSignUp={() => {
          authFromLandingRef.current = true
          writePendingCoverLetterJob(null)
          setPendingCoverLetterJobId(null)
          setShowLandingPage(false)
          setShowSignup(true)
          window.history.pushState({ wanderAuth: true }, '', '/?signup=true')
        }}
        onCustomize={(job) => {
          writePendingCoverLetterJob(job.id, { title: job.title, company: job.company })
          pendingJobFetchRef.current = null
          setPendingCoverLetterJobId(job.id)
          setShowLandingPage(false)
          setCurrentPage('dashboard')
          if (_token) {
            window.history.pushState({}, '', '/')
          } else {
            authFromLandingRef.current = true
            setShowSignup(true)
            window.history.pushState({ wanderAuth: true }, '', '/?signup=true')
          }
        }}
        onOpenDashboard={() => {
          setShowLandingPage(false)
          setCurrentPage('dashboard')
          window.history.pushState({}, '', '/')
        }}
      />
    )
  }

  if (showLandingPage) {
    return (
      <LandingPage
        onSignIn={() => {
          setShowLandingPage(false)
          setShowLogin(true)
          window.history.pushState({ wanderAuth: true }, '', '/?login=true')
        }}
        onSignUp={() => {
          setShowLandingPage(false)
          setShowSignup(true)
          window.history.pushState({ wanderAuth: true }, '', '/?signup=true')
        }}
      />
    )
  }

  // Plans page accessible to unauthenticated users
  if (!_token && showPlans && !showLogin && !showSignup) {
    return (
      <PlansPage
        onBack={() => setShowPlans(false)}
        onSignUp={() => { setShowPlans(false); setShowSignup(true) }}
        onSignIn={() => { setShowPlans(false); setShowLogin(true) }}
      />
    )
  }

  if (showSignup) {
    return <SignupPage
      onSignup={(userData, authToken) => {
        clearStoredProfile()
        setUser(userData)
        setToken(authToken)
        setShowSignup(false)
        setShowLogin(false)
        if (window.location.search.includes('signup=true')) {
          window.history.replaceState({}, '', window.location.pathname)
        }
      }}
      onSignIn={() => { setShowSignup(false); setShowLogin(true) }}
      onBackToLanding={() => landingAuthHandlers.back(() => setShowSignup(false))}
      pendingJob={pendingCoverLetterJobId ? readPendingCoverLetterMeta() : null}
    />
  }

  // Show login / forgot-password pages
  if (showLogin) {
    if (showForgotPassword) {
      return <ForgotPasswordPage onBack={() => setShowForgotPassword(false)} />
    }
    return <LoginPage
      onLogin={(userData, authToken) => {
        clearStoredProfile()
        setUser(userData)
        setToken(authToken)
        setShowLogin(false)
        // The blog's Sign In link passes ?next= so the visitor lands back on the blog.
        const next = new URLSearchParams(window.location.search).get('next') || ''
        if (/^\/blog(\/[\w\-./%]*)?$/.test(next)) {
          window.location.assign(next)
          return
        }
        if (window.location.search.includes('login=true')) {
          window.history.replaceState({}, '', window.location.pathname)
        }
      }}
      onForgotPassword={() => setShowForgotPassword(true)}
      onBackToLanding={() => landingAuthHandlers.back(() => setShowLogin(false))}
      onCreateAccount={() => { setShowLogin(false); setShowSignup(true) }}
    />
  }

  // Render different pages
  if (currentPage === 'settings') {
    return <SettingsPage onBack={() => setCurrentPage('dashboard')} currentPage={settingsTab} onPageChange={setSettingsTab} data={safeData} onCandidateUpdate={handleCandidateUpdate} onDeleteAccount={handleDeleteAccount} onSaved={refreshPairings} />
  }

  if (currentPage === 'reportbug') {
    return <ReportBugPage onBack={navigateBack} userEmail={_user?.email} />
  }

  if (currentPage === 'jointeam') {
    return <JoinTeamPage onBack={() => setCurrentPage('dashboard')} />
  }

  if (currentPage === 'privacy') {
    return <PrivacyPolicyPage onBack={navigateBack} />
  }

  if (currentPage === 'terms') {
    return <TermsOfServicePage onBack={navigateBack} />
  }

  if (currentPage === 'blog') {
    return <BlogPage onBack={navigateBack} />
  }

  if (currentPage === 'plans') {
    return <PlansPage onBack={() => setCurrentPage('dashboard')} userEmail={_user?.email} />
  }

  if (currentPage === 'profile') {
    const backendCandidate = safeData?.Candidates?.[0] as any
    const localFallback = buildFallbackCandidate() as any
    const storedImage = localStorage.getItem('wanderworkProfileImage')
    const backendTargetRoles = asTextList(backendCandidate?.targetRoles)
    const backendSkills = asTextList(backendCandidate?.skills)
    const backendLocation = asArray(backendCandidate?.location)
    const backendUrls = asArray(backendCandidate?.urls)
    const profileCandidate = backendCandidate ? {
      ...backendCandidate,
      targetRoles: backendTargetRoles.length ? backendTargetRoles : (localFallback?.targetRoles || []),
      skills: backendSkills.length ? backendSkills : (localFallback?.skills || []),
      location: backendLocation.length ? backendLocation : (localFallback?.location || []),
      urls: backendUrls.length ? backendUrls : (localFallback?.urls || []),
      phone: backendCandidate.phone || localFallback?.phone || '',
      profileImage: backendCandidate.profileImage || storedImage || undefined,
    } : (localFallback || (_user ? {
        _id: _user._id || _user.id || '',
        firstName: (_user.displayName || _user.email || '').split(' ')[0] || '',
        lastName: (_user.displayName || '').split(' ').slice(1).join(' ') || '',
        email: _user.email || '',
        phone: '', location: [], targetRoles: [], seniority: [],
        skills: [], urls: [], resume: {}, status: 'active',
        paidUntil: new Date(Date.now() + 30 * 86400000).toISOString(),
      } : null))
    return <ProfilePage candidate={profileCandidate} onBack={() => setCurrentPage('dashboard')} onCandidateUpdate={handleCandidateUpdate} onSaved={refreshPairings} />
  }

  return (
    <div className="min-h-screen" style={{ background: 'linear-gradient(145.48deg, #F9FAFB 0%, #F0F2F5 100%)', backgroundAttachment: 'fixed' }}>
      {oauthError && (
        <div style={{ position: 'fixed', top: 20, left: '50%', transform: 'translateX(-50%)', zIndex: 9999, maxWidth: 480, width: 'calc(100% - 40px)', background: '#1A1A2E', color: '#fff', borderRadius: 12, padding: '14px 20px', fontSize: 13, fontFamily: 'Manrope', lineHeight: 1.5, boxShadow: '0 8px 32px rgba(0,0,0,0.18)', display: 'flex', alignItems: 'flex-start', gap: 10 }}>
          <span style={{ color: '#F87171', flexShrink: 0, marginTop: 1 }}>!</span>
          <span>{oauthError}</span>
          <button onClick={() => setOauthError(null)} style={{ marginLeft: 'auto', background: 'none', border: 'none', color: '#aaa', cursor: 'pointer', padding: 0, flexShrink: 0, fontSize: 16, lineHeight: 1 }}>x</button>
        </div>
      )}
      {tokenClaimNotice && (
        <div style={{ position: 'fixed', top: 20, left: '50%', transform: 'translateX(-50%)', zIndex: 9999, maxWidth: 480, width: 'calc(100% - 40px)', background: tokenClaimNotice.success ? '#306770' : '#1A1A2E', color: '#fff', borderRadius: 12, padding: '14px 20px', fontSize: 13, fontFamily: 'Manrope', lineHeight: 1.5, boxShadow: '0 8px 32px rgba(0,0,0,0.18)', display: 'flex', alignItems: 'center', gap: 10 }}>
          <span style={{ flexShrink: 0, fontSize: 18 }}>{tokenClaimNotice.success ? '✨' : '!'}</span>
          <span>{tokenClaimNotice.text}</span>
          <button onClick={() => setTokenClaimNotice(null)} style={{ marginLeft: 'auto', background: 'none', border: 'none', color: '#fff', cursor: 'pointer', padding: 0, flexShrink: 0, fontSize: 18, lineHeight: 1, opacity: 0.7 }}>x</button>
        </div>
      )}
      {showWelcomeModal && _token && (
        <WelcomeModal onClose={dismissWelcomeModal} />
      )}

      {/* Full-width sticky header */}
      <div className="sticky top-0 z-50 w-full" style={{ background: 'rgba(249,250,251,0.82)', backdropFilter: 'blur(16px) saturate(180%)', WebkitBackdropFilter: 'blur(16px) saturate(180%)', borderBottom: '1px solid rgba(220,224,230,0.8)' }}>
        <header className="max-w-[1460px] mx-auto px-4 sm:px-6 flex items-center justify-between py-4">
          <h1
            onClick={() => navigateBack()}
            className="font-bold text-[16px] sm:text-[24px] tracking-[1.6px] sm:tracking-[3.6px] shrink-0 cursor-pointer"
            style={{ color: '#306770', fontFamily: 'Manrope', background: 'none', border: 'none', padding: 0 }}
            onMouseEnter={e => (e.currentTarget.style.opacity = '0.7')}
            onMouseLeave={e => (e.currentTarget.style.opacity = '1')}
          >
            {logoText.length <= 6 ? logoText : 'WANDER'}
            {logoText.length >= 7 && <span style={{ opacity: 0.45 }}>/</span>}
            {logoText.length > 7 ? logoText.slice(7) : ''}
          </h1>
          <div className="flex items-center gap-2 sm:gap-4 shrink-0">
            {!_token ? (
              <>
                <button
                  onClick={() => setShowLogin(true)}
                  style={{ fontSize: 13, fontWeight: 600, padding: '8px 12px', borderRadius: 10, color: '#306770', background: 'transparent', border: '2px solid #306770', cursor: 'pointer', fontFamily: 'Manrope', whiteSpace: 'nowrap' }}
                >
                  Sign In
                </button>
                <button
                  onClick={() => setShowSignup(true)}
                  style={{ fontSize: 13, fontWeight: 600, padding: '8px 12px', borderRadius: 10, color: 'white', background: '#306770', border: 'none', cursor: 'pointer', fontFamily: 'Manrope', whiteSpace: 'nowrap' }}
                >
                  Sign Up
                </button>
              </>
            ) : (
              <>
                {/* Auto Apply — active button, coming soon label only inside the drawer */}
                <div className="relative" data-auto-apply-anchor>
                  <button
                    ref={autoApplyBtnRef}
                    onClick={() => setShowAutoApplyPopover(p => !p)}
                    className="flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] text-[12px] font-medium transition-all duration-200"
                    style={{ border: '1px solid #C8DEDE', color: '#306770', background: 'transparent', cursor: 'pointer' }}
                    onMouseEnter={(e) => { e.currentTarget.style.background = '#EEF6F7' }}
                    onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
                    title="Auto Apply"
                  >
                    <Zap size={13} />
                    <span className="hidden sm:inline">Auto Apply</span>
                  </button>
                  {showAutoApplyPopover && (
                    <div
                      className="absolute right-0 z-50 mt-2 rounded-2xl overflow-hidden"
                      style={{ width: 308, top: '100%', background: '#fff', border: '1px solid rgba(48,103,112,0.1)', boxShadow: '0 24px 64px rgba(48,103,112,0.18), 0 4px 16px rgba(0,0,0,0.06)' }}
                    >
                      {/* Hero */}
                      <div style={{ background: 'linear-gradient(135deg, #112e33 0%, #1e5560 55%, #306770 100%)', padding: '20px 20px 18px', position: 'relative', overflow: 'hidden' }}>
                        <div style={{ position: 'absolute', top: -24, right: -24, width: 90, height: 90, borderRadius: '50%', background: 'rgba(255,255,255,0.05)' }} />
                        <div style={{ position: 'absolute', bottom: -14, left: 30, width: 60, height: 60, borderRadius: '50%', background: 'rgba(255,255,255,0.04)' }} />
                        <div className="flex items-center gap-2" style={{ marginBottom: 10, position: 'relative' }}>
                          <div style={{ background: 'rgba(255,255,255,0.14)', borderRadius: 8, padding: '5px 6px', display: 'flex' }}>
                            <Zap size={15} color="#fff" fill="#fff" />
                          </div>
                          <span style={{ color: '#fff', fontWeight: 800, fontSize: 15, letterSpacing: '-0.3px', fontFamily: 'Manrope, sans-serif' }}>Auto Apply</span>
                        </div>
                        <p style={{ color: 'rgba(180,215,220,0.88)', fontSize: 12, margin: 0, lineHeight: 1.6, position: 'relative' }}>
                          Apply to jobs in seconds with your Wanderwork profile. No retyping, no tab switching.
                        </p>
                      </div>

                      {/* Features */}
                      <div style={{ padding: '16px 18px 4px' }}>
                        {([
                          { icon: <Zap size={12} />, bg: '#EEF6F7', color: '#306770', label: 'One-click autofill on Greenhouse, Lever, Ashby and more' },
                          { icon: <Sparkles size={12} />, bg: '#F3EEFF', color: '#7B5EA7', label: 'AI tailors your resume and cover letter per job' },
                          { icon: <Briefcase size={12} />, bg: '#FFF4EE', color: '#B06A1A', label: 'Track every application automatically as you go' },
                        ] as { icon: React.ReactNode; bg: string; color: string; label: string }[]).map((f, i) => (
                          <div key={i} style={{ display: 'flex', alignItems: 'flex-start', gap: 10, marginBottom: 11 }}>
                            <div style={{ background: f.bg, color: f.color, borderRadius: 7, padding: '5px 6px', display: 'flex', flexShrink: 0, marginTop: 1 }}>
                              {f.icon}
                            </div>
                            <p style={{ fontSize: 12, color: '#4a4a4a', margin: 0, lineHeight: 1.55 }}>{f.label}</p>
                          </div>
                        ))}
                      </div>

                      {/* CTA */}
                      <div style={{ padding: '4px 18px 18px' }}>
                        <div style={{ borderTop: '1px solid #F0F2F4', paddingTop: 14 }}>
                          <a
                            href="https://chromewebstore.google.com/detail/wanderwork-autofill/iddgmiajobadogdnjdmhfdecbfkfhjfi"
                            target="_blank"
                            rel="noopener noreferrer"
                            style={{ display: 'block', width: '100%', padding: '10px 0', background: 'linear-gradient(135deg, #1a3d42, #306770)', color: '#fff', border: 'none', borderRadius: 9, fontSize: 12, fontWeight: 700, cursor: 'pointer', letterSpacing: '0.2px', fontFamily: 'Manrope, sans-serif', textAlign: 'center', textDecoration: 'none' }}
                          >
                            Get the Chrome Extension
                          </a>
                          <p style={{ textAlign: 'center', fontSize: 11, color: '#b0b8bb', margin: '8px 0 0', fontFamily: 'Manrope, sans-serif' }}>Free on the Chrome Web Store</p>
                        </div>
                      </div>
                    </div>
                  )}
                </div>

                <button
                  onClick={() => setShowRecruiterNavModal(true)}
                  className="flex items-center gap-1.5 px-3 py-1.5 rounded-[8px] text-[12px] font-medium transition-all duration-200"
                  style={{ border: '1px solid #C8DEDE', color: '#306770' }}
                  onMouseEnter={(e) => { e.currentTarget.style.background = '#EEF6F7' }}
                  onMouseLeave={(e) => { e.currentTarget.style.background = 'transparent' }}
                  title="Contact Recruiters"
                >
                  <Users size={13} />
                  <span className="hidden sm:inline">Contact Recruiters</span>
                </button>
                <button
                  className="relative"
                  onClick={() => { setCurrentPage('messages'); setUnseenAppCount(0) }}
                  style={{ background: 'none', border: 'none', padding: 0, cursor: 'pointer' }}
                  title="Messages"
                >
                  <div className="w-[31px] h-[31px] rounded-full overflow-hidden flex items-center justify-center text-[11px] font-semibold" style={{ background: '#EEF6F7', color: '#306770', fontFamily: 'Manrope' }}>
                    {profileImage ? (
                      <img src={profileImage} alt="Profile" className="w-full h-full object-cover" />
                    ) : (
                      getInitials(`${safeData.Candidates[0]?.firstName || ''} ${safeData.Candidates[0]?.lastName || ''}`.trim() || _user?.displayName || _user?.email || 'User')
                    )}
                  </div>
                  {unseenAppCount > 0 && (
                    <span className="absolute -top-1 -right-1 w-[15px] h-[15px] rounded-full flex items-center justify-center text-[8px] font-bold text-white pointer-events-none" style={{ background: '#36BF8F', fontFamily: 'Manrope' }}>
                      {unseenAppCount > 9 ? '9+' : unseenAppCount}
                    </span>
                  )}
                </button>
                <div className="relative">
                  <button
                    onClick={() => setShowMenu(!showMenu)}
                    onMouseEnter={() => setHamburgerHovered(true)}
                    onMouseLeave={() => setHamburgerHovered(false)}
                    className="p-2 rounded-full transition-all duration-300 hover:bg-[#306770]/10"
                  >
                    <svg width="16" height="13" viewBox="0 0 50 42" fill="none">
                      <rect width="50" height="6" rx="3" fill={hamburgerHovered || showMenu ? '#306770' : '#AAAAAA'} style={{ transition: 'fill 0.3s ease' }}/>
                      <rect y="18" width="50" height="6" rx="3" fill={hamburgerHovered || showMenu ? '#306770' : '#AAAAAA'} style={{ transition: 'fill 0.3s ease' }}/>
                      <rect y="36" width="50" height="6" rx="3" fill={hamburgerHovered || showMenu ? '#306770' : '#AAAAAA'} style={{ transition: 'fill 0.3s ease' }}/>
                    </svg>
                  </button>
                  {showMenu && <MenuDropdown />}
                </div>
              </>
            )}
          </div>
        </header>
      </div>

      {showRecruiterNavModal && safeData?.Candidates?.[0]?._id && (
        <RecruiterOutreach
          candidateId={safeData.Candidates[0]._id}
          currentTokens={safeData.Candidates[0]?.tokenBalance ?? safeData.Candidates[0]?.creditsBalance ?? 0}
          dailyLimit={safeData.Candidates[0]?.recruiterContactsLeft ?? 10}
          onClose={() => setShowRecruiterNavModal(false)}
          onTokensChanged={() => {}}
        />
      )}

      <div className="max-w-[1460px] mx-auto p-4 sm:p-6 md:h-[calc(100vh-65px)] md:overflow-hidden md:flex md:flex-col">
        {/* Main Content */}
        {error && (
          <div className="p-4 rounded-lg bg-red-100 text-red-700 mb-4">
            Error loading data: {error}. Using fallback data.
          </div>
        )}
        
        {currentPage === 'messages' ? (
          <MessagesPage
            onBack={() => setCurrentPage('dashboard')}
            email={_user?.email || safeData.Candidates[0]?.email || ''}
            onGoToProfile={() => setCurrentPage('profile')}
            inline
          />
        ) : loading ? (
          <div className="flex flex-col items-center justify-center py-20 gap-4">
            <div
              className="animate-spin"
              style={{
                width: 48,
                height: 48,
                borderRadius: '50%',
                border: '4px solid #C8DDE0',
                borderTopColor: '#1e5560',
              }}
            />
            <p style={{ color: '#787878', fontFamily: 'Manrope', fontSize: 14 }}>Putting in Work</p>
          </div>
        ) : (
          <div className="flex flex-col md:flex-row gap-4 md:gap-3 xl:gap-5 md:flex-1 md:min-h-0">

            {/* Left panel: profile sidebar (auth) or particle sign-up panel (guest) */}
            {_token
              ? <Sidebar data={safeData} onProfileImageChange={setProfileImage} onCandidateUpdate={handleCandidateUpdate} />
              : <div className="hidden xl:flex xl:flex-col xl:w-[300px] 2xl:w-[320px] shrink-0 xl:h-full xl:min-h-0 xl:overflow-y-auto no-scrollbar">
                  <ParticleProfile onSignIn={() => setShowLogin(true)} onSignUp={() => setShowSignup(true)} />
                </div>
            }

            {/* Job Feed */}
            <div className="flex-1 md:flex-[1.65] xl:flex-[1.8] min-h-[60vh] md:min-h-0 md:overflow-hidden">
              <div className={selectedJobId !== null ? 'hidden md:flex md:flex-col h-full' : 'flex flex-col h-full'}>
                {_token && !loading && (data?.Candidates?.[0] as any)?._id && (
                  <FinishSetupCard candidate={data?.Candidates?.[0]} onCandidateUpdate={handleCandidateUpdate} onSaved={refreshPairings} />
                )}
                <div className="flex-1 min-h-0">
                <JobFeed
                  onSelectJob={handleSelectJob}
                  selectedJobId={selectedJobId}
                  data={safeData}
                  jobs={_token ? transformedJobs : publicJobs}
                  showNewOnly={showNewOnly}
                  onToggleNewFilter={() => setShowNewOnly((v) => !v)}
                  loading={_token ? loading : publicJobsLoading}
                  isAuthenticated={!!_token}
                  onSearchJobs={searchJobsFromDatabase}
                  onSignIn={() => setShowLogin(true)}
                  onSignUp={() => setShowSignup(true)}
                  onTopJobChange={handleTopJobChange}
                  onRecruiterContactsClick={() => setShowRecruiterNavModal(true)}
                  onBuyCredits={() => setCurrentPage('plans')}
                />
                </div>
              </div>

              {/* Mobile-only: full-screen job details with back button */}
              {selectedJobId !== null && (
                <div className="md:hidden flex flex-col" style={{ background: 'linear-gradient(145.48deg, #F9FAFB 0%, #F0F2F5 100%)' }}>
                  <div className="flex items-center gap-3 p-4 border-b" style={{ borderColor: '#DCDCDC' }}>
                    <button onClick={() => setSelectedJobId(null)} className="p-2 hover:bg-gray-100 rounded-lg transition-colors">
                      <svg width="24" height="24" viewBox="0 0 24 24" fill="none" stroke="#306770" strokeWidth="2">
                        <path d="M19 12H5M12 19l-7-7 7-7" />
                      </svg>
                    </button>
                    <h2 className="text-[18px] font-bold" style={{ color: '#306770', fontFamily: 'Manrope' }}>Job Details</h2>
                  </div>
                  <div className="p-4 pb-24">
                    <StatsPanel
                      jobId={selectedJobId}
                      selectedJob={selectedJobRecord}
                      onClose={() => setSelectedJobId(null)}
                      data={safeData}
                      jobs={_token ? transformedJobs : publicJobs}
                      newJobsCount={liveNewJobsCount}
                      onNewJobsClick={() => setShowNewOnly(true)}
                      onRecruiterContactsClick={() => setShowRecruiterNavModal(true)}
                      isAuthenticated={!!_token}
                      onSignUp={() => setShowSignup(true)}
                      autoOpenCoverLetterJobId={autoOpenCoverLetterJobId}
                      onAutoOpenCoverLetterHandled={() => setAutoOpenCoverLetterJobId(null)}
                    />
                  </div>
                </div>
              )}
            </div>

            {/* Right: Stats Panel */}
            <div id="stats-panel" className="hidden md:flex md:flex-col md:w-[320px] lg:w-[480px] xl:w-[520px] 2xl:w-[600px] md:shrink-0 md:h-full md:min-h-0 md:overflow-y-auto no-scrollbar md:pl-2 xl:pl-3">
              {displayedJobId !== null && (
                <StatsPanel
                  jobId={displayedJobId}
                  selectedJob={selectedJobId !== null ? selectedJobRecord : topVisibleJobRecord}
                  onClose={() => setSelectedJobId(null)}
                  data={safeData}
                  jobs={_token ? transformedJobs : publicJobs}
                  newJobsCount={liveNewJobsCount}
                  onNewJobsClick={() => setShowNewOnly(true)}
                  onRecruiterContactsClick={() => setShowRecruiterNavModal(true)}
                  isAuthenticated={!!_token}
                  onSignUp={() => setShowSignup(true)}
                  autoOpenCoverLetterJobId={autoOpenCoverLetterJobId}
                  onAutoOpenCoverLetterHandled={() => setAutoOpenCoverLetterJobId(null)}
                />
              )}
            </div>

          </div>
        )}
        {/* Footer */}
        <footer className="mt-10 border-t pt-6 md:hidden" style={{ borderColor: '#DCDCDC' }}>
          <div className="flex flex-col sm:flex-row items-center justify-between gap-3 text-[12px] sm:text-[13px]" style={{ color: '#787878', fontFamily: 'Manrope' }}>
            <div className="flex items-center gap-2">
              <span style={{ color: '#306770', letterSpacing: '3px' }}>WANDER<span style={{ opacity: 0.45 }}>/</span>WORK</span>
              <span className="hidden sm:inline" aria-hidden="true">•</span>
              <span>Designing better job matches</span>
            </div>
            <div className="flex items-center gap-4">
              <button onClick={() => navigateTo('privacy')} className="transition-colors hover:text-black">Privacy</button>
              <button onClick={() => navigateTo('terms')} className="transition-colors hover:text-black">Terms</button>
              <a href="/blog" className="transition-colors hover:text-black">Blog</a>
              <button className="transition-colors hover:text-black">Support</button>
            </div>
          </div>
        </footer>
      </div>
    </div>
  )
}

function WelcomeModal({ onClose }: { onClose: () => void }) {
  const features = [
    {
      icon: <Briefcase size={18} />,
      title: 'Matched jobs',
      text: 'We compare your profile and resume to remote roles so the dashboard shows jobs that fit your skills.',
    },
    {
      icon: <Coins size={18} />,
      title: 'Tokens',
      text: 'Tokens power services like tailored resumes, cover letters, and recruiter outreach. Each request shows its cost before you use it.',
    },
    {
      icon: <MailPlus size={18} />,
      title: 'Contact a recruiter',
      text: 'This connects you with recruiters in your field and helps draft a targeted message using your profile.',
    },
  ]

  return (
    <div
      className="fixed inset-0 z-[100] flex items-center justify-center bg-black/50 p-4 backdrop-blur-sm"
      onClick={onClose}
      role="dialog"
      aria-modal="true"
      aria-labelledby="wanderwork-welcome-title"
    >
      <div className="w-full max-w-[560px] rounded-2xl bg-white p-6 shadow-2xl sm:p-8" style={{ fontFamily: 'Manrope' }}>
        <div className="mb-5 flex h-12 w-12 items-center justify-center rounded-2xl bg-[#EEF6F7] text-[#306770]">
          <Sparkles size={24} />
        </div>
        <p className="mb-2 text-xs font-bold uppercase tracking-[0.18em] text-[#306770]">Welcome to Wander/Work</p>
        <h2 id="wanderwork-welcome-title" className="text-2xl font-bold leading-tight text-[#1A1A2E] sm:text-3xl">
          You're in. Let's get started.
        </h2>
        <p className="mt-3 text-base font-semibold leading-7 text-[#306770]">
          Here is 20 tokens to get you started.
        </p>
        <div className="mt-6 grid gap-3">
          {features.map((feature) => (
            <div key={feature.title} className="flex gap-3 rounded-xl border border-[#C8DEDE] bg-[#F7FBFB] p-4">
              <div className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-white text-[#306770]">
                {feature.icon}
              </div>
              <div>
                <h3 className="text-sm font-bold text-[#1A1A2E]">{feature.title}</h3>
                <p className="mt-1 text-sm leading-6 text-[#5f6878]">{feature.text}</p>
              </div>
            </div>
          ))}
        </div>
        <button
          type="button"
          onClick={onClose}
          className="mt-7 w-full rounded-xl bg-[#306770] px-5 py-3 text-base font-bold text-white shadow-lg transition hover:bg-[#245460]"
        >
          Get Started
        </button>
        <p className="mt-3 text-center text-xs font-medium text-[#7b8494]">Click anywhere to close.</p>
      </div>
    </div>
  )
}

export default App
