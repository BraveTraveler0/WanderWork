import { ArrowLeft, Check, CreditCard, Eye, Files, Upload, WalletCards, X } from 'lucide-react'
import { useEffect, useMemo, useRef, useState, useCallback } from 'react'
import { changePassword, updateUser } from '../api/users'
import { updateJobSeeker, uploadCandidateCoverLetter, uploadCandidateResume, type JobSeekerData } from '../api/jobseeker'
import { createCheckoutSession, openCustomerPortal, type Plan as StripePlan, getPayPalStatus } from '../api/stripe'
import { getExtensionKey, regenerateExtensionKey } from '../api/extension'
import { getNativePlatform, isNative } from '../native'
import { useStorePrices } from './PlansPage'
import { purchaseSubscription, restorePurchases, withNativePurchase, SUBSCRIPTION_PRODUCTS, purchasesEnabled } from '../native-iap'

function renderMarkdown(text: string) {
  const lines = text.split('\n')
  const elements: React.ReactNode[] = []
  let listItems: string[] = []
  let k = 0

  const renderInline = (str: string): React.ReactNode => {
    const parts = str.split(/(\*\*[^*]+\*\*)/)
    return parts.map((part, i) => {
      if (part.startsWith('**') && part.endsWith('**')) {
        return <strong key={i} style={{ color: '#1a1a1a', fontWeight: 700 }}>{part.slice(2, -2)}</strong>
      }
      if (/^[a-zA-Z0-9._%+-]+@[a-zA-Z0-9.-]+\.[a-zA-Z]{2,}$/.test(part.trim())) {
        return <a key={i} href={`mailto:${part.trim()}`} style={{ color: '#306770' }}>{part}</a>
      }
      return part
    })
  }

  const flushList = () => {
    if (!listItems.length) return
    elements.push(
      <ul key={k++} style={{ listStyle: 'none', padding: 0, margin: '0 0 10px 0' }}>
        {listItems.map((item, i) => (
          <li key={i} style={{ display: 'flex', gap: 8, color: '#444', fontSize: 13, lineHeight: '1.6' }}>
            <span style={{ color: '#306770', flexShrink: 0 }}>•</span>
            <span>{renderInline(item)}</span>
          </li>
        ))}
      </ul>
    )
    listItems = []
  }

  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === '---') {
      flushList()
      elements.push(<hr key={k++} style={{ borderColor: '#E5E7EB', borderTopWidth: 1, margin: '14px 0' }} />)
    } else if (trimmed.startsWith('- ')) {
      listItems.push(trimmed.slice(2))
    } else if (trimmed === '') {
      flushList()
    } else {
      flushList()
      const isBold = trimmed.startsWith('**') && trimmed.endsWith('**')
      elements.push(
        <p key={k++} style={{ margin: '0 0 4px 0', fontSize: isBold ? 14 : 13, lineHeight: '1.6', color: isBold ? '#222' : '#444' }}>
          {renderInline(trimmed)}
        </p>
      )
    }
  }
  flushList()
  return elements
}

interface SettingsPageProps {
  onBack: () => void
  currentPage: 'account' | 'personal' | 'payment' | 'upgrade' | 'extension'
  onPageChange: (page: 'account' | 'personal' | 'payment' | 'upgrade' | 'extension') => void
  data?: JobSeekerData
  onCandidateUpdate?: (patch: any) => void
  onDeleteAccount?: () => void
  onSaved?: () => void
}

type DocumentModalState = null | {
  type: 'resume' | 'coverLetter'
  mode: 'current' | 'history'
}

const getDocumentName = (doc: any, fallback = 'Document') => {
  if (!doc) return fallback
  if (typeof doc === 'string') return doc
  return doc.originalname || doc.filename || doc.name || fallback
}

const getDocumentUrl = (doc: any) => {
  if (!doc) return ''
  if (typeof doc === 'string' && /^https?:\/\//i.test(doc)) return doc
  return doc.url || doc.link || doc.href || ''
}

const getSavedJson = <T,>(key: string, fallback: T): T => {
  try {
    const saved = localStorage.getItem(key)
    if (!saved) return fallback
    return JSON.parse(saved)
  } catch {
    localStorage.removeItem(key)
    return fallback
  }
}

const SettingsPage = ({ onBack, currentPage, onPageChange, data, onCandidateUpdate, onDeleteAccount, onSaved }: SettingsPageProps) => {
  const candidate = Array.isArray(data?.Candidates) ? data!.Candidates[0] : undefined
  const [profile, setProfile] = useState<any>(() => {
    return getSavedJson('wanderworkProfile', {
      fullName: 'John Doe',
      email: 'john@example.com',
      phone: '+1 (555) 123-4567',
      location: 'New York, NY',
      resume: null,
      coverLetter: null,
    })
  })

  const [userId] = useState(() => localStorage.getItem('wanderworkUserId') || '')
  const [savedProvider, setPaymentProvider] = useState<'stripe' | 'paypal'>(() => {
    const saved = localStorage.getItem('wanderworkPaymentProvider')
    return saved === 'paypal' ? 'paypal' : 'stripe'
  })
  // PayPal is only offered once the server says it works.
  const [paypalReady, setPaypalReady] = useState(false)
  useEffect(() => { getPayPalStatus().then((s) => setPaypalReady(s.tokens || s.pro || s.premium)) }, [])
  const paymentProvider = paypalReady ? savedProvider : 'stripe'
  const [passwordForm, setPasswordForm] = useState({ current: '', next: '', confirm: '' })
  const [passwordStatus, setPasswordStatus] = useState<{ type: 'success' | 'error', message: string } | null>(null)
  const [notifications, setNotifications] = useState<{ jobAlerts: boolean; weeklyDigest: boolean }>(() => {
    return getSavedJson('wanderworkNotifications', { jobAlerts: true, weeklyDigest: true })
  })
  const [upgradeLoading, setUpgradeLoading] = useState<StripePlan | null>(null)
  // App Store prices in the phone app, so the plan cards match what Apple charges.
  const storePrices = useStorePrices()
  const [upgradeSuccess, setUpgradeSuccess] = useState<string | null>(null)
  const [restoring, setRestoring] = useState(false)
  const [extKey, setExtKey] = useState<string | null>(null)
  const [extKeyLoading, setExtKeyLoading] = useState(false)
  const [extKeyError, setExtKeyError] = useState<string | null>(null)
  const [extKeyCopied, setExtKeyCopied] = useState(false)

  const loadExtKey = async () => {
    setExtKeyLoading(true); setExtKeyError(null)
    try { setExtKey(await getExtensionKey()) }
    catch (e: any) { setExtKeyError(e?.message || 'Failed to load key') }
    finally { setExtKeyLoading(false) }
  }

  const handleRegenKey = async () => {
    setExtKeyLoading(true); setExtKeyError(null)
    try { setExtKey(await regenerateExtensionKey()) }
    catch (e: any) { setExtKeyError(e?.message || 'Failed to regenerate key') }
    finally { setExtKeyLoading(false) }
  }

  const copyExtKey = () => {
    if (!extKey) return
    navigator.clipboard.writeText(extKey).then(() => {
      setExtKeyCopied(true)
      setTimeout(() => setExtKeyCopied(false), 2000)
    })
  }

  const handleUpgrade = async (plan: StripePlan) => {
    setUpgradeLoading(plan)
    setUpgradeSuccess(null)
    try {
      // App Store/Play Store require native in-app purchase for
      // subscriptions bought inside the app — Stripe checkout can't be
      // shown on native builds.
      if (isNative) {
        await withNativePurchase(async () => {
          await purchaseSubscription(plan)
          setUpgradeSuccess('Subscription active! It may take a moment to reflect in your account.')
        }, (message) => showAlert('Checkout Failed', message))
        return
      }
      const url = await createCheckoutSession(plan, profile.email)
      window.location.href = url
    } catch (err: any) {
      await showAlert('Checkout Failed', err?.message || 'Could not start checkout. Please try again.')
    } finally {
      setUpgradeLoading(null)
    }
  }

  const handleRestorePurchases = async () => {
    setRestoring(true)
    await withNativePurchase(async () => {
      await restorePurchases()
      setUpgradeSuccess('Purchases restored! It may take a moment to reflect in your account.')
    }, (message) => showAlert('Restore Failed', message), 'Could not restore purchases. Please try again.')
    setRestoring(false)
  }

  const handleNotificationChange = (key: 'jobAlerts' | 'weeklyDigest', value: boolean) => {
    const next = { ...notifications, [key]: value }
    setNotifications(next)
    localStorage.setItem('wanderworkNotifications', JSON.stringify(next))
    if (userId) {
      updateUser(userId, { notifications: next }).catch(e => console.warn('Failed to save notification prefs', e))
    }
  }

  const resumeFileRef = useRef<HTMLInputElement>(null)
  const coverLetterFileRef = useRef<HTMLInputElement>(null)
  const saveDebounceRef = useRef<number | null>(null)
  const [documentModal, setDocumentModal] = useState<DocumentModalState>(null)

  type SiteModal = null | {
    title: string
    message: string
    type: 'alert' | 'confirm'
    onConfirm?: () => void
    onCancel?: () => void
  }
  const [siteModal, setSiteModal] = useState<SiteModal>(null)
  const showAlert = (title: string, message: string) =>
    new Promise<void>(resolve =>
      setSiteModal({ title, message, type: 'alert', onConfirm: () => { setSiteModal(null); resolve() } })
    )
  const showConfirm = (title: string, message: string) =>
    new Promise<boolean>(resolve =>
      setSiteModal({
        title, message, type: 'confirm',
        onConfirm: () => { setSiteModal(null); resolve(true) },
        onCancel: () => { setSiteModal(null); resolve(false) },
      })
    )

  const locationInputRef = useRef<HTMLInputElement>(null)
  const [locationSuggestions, setLocationSuggestions] = useState<string[]>([])
  const locationDebounce = useRef<ReturnType<typeof setTimeout> | null>(null)

  const fetchLocationSuggestions = useCallback(async (query: string) => {
    if (query.length < 2) { setLocationSuggestions([]); return }
    try {
      const res = await fetch(
        `https://nominatim.openstreetmap.org/search?q=${encodeURIComponent(query)}&featuretype=city&addressdetails=1&limit=5&format=json`,
        { headers: { 'Accept-Language': 'en' } }
      )
      const data = await res.json()
      const seen = new Set<string>()
      const suggestions: string[] = []
      for (const place of data) {
        const city = place.address?.city || place.address?.town || place.address?.village || place.address?.municipality || ''
        const state = place.address?.state_code || place.address?.state || ''
        const country = place.address?.country_code?.toUpperCase() || ''
        const label = city && state ? `${city}, ${state}` : city && country ? `${city}, ${country}` : place.display_name?.split(',')[0] || ''
        if (label && !seen.has(label)) { seen.add(label); suggestions.push(label) }
      }
      setLocationSuggestions(suggestions)
    } catch { setLocationSuggestions([]) }
  }, [])

  useEffect(() => {
    if (!candidate) return
    const nextProfile = {
      fullName: `${candidate.firstName || ''} ${candidate.lastName || ''}`.trim() || profile.fullName,
      email: candidate.email || profile.email,
      phone: candidate.phone || profile.phone,
      location: candidate.location?.[0]?.locationName || candidate.location?.[0]?.city || profile.location,
      resume: candidate.resume || candidate.resumeLink || profile.resume,
      coverLetter: candidate.coverLetter || candidate.coverLetterLink || profile.coverLetter,
    }
    setProfile(nextProfile)
    localStorage.setItem('wanderworkProfile', JSON.stringify(nextProfile))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [candidate?._id])

  const buildCandidatePatch = (field: string, value: string) => {
    if (field === 'fullName') {
      const parts = value.trim().split(/\s+/).filter(Boolean)
      return {
        firstName: parts[0] || '',
        lastName: parts.slice(1).join(' ') || ''
      }
    }
    if (field === 'location') {
      const parts = value.split(',').map((s: string) => s.trim())
      const city = parts[0] || value
      const state = parts[1] || ''
      return { location: [{ locationName: value, city, state }] }
    }
    if (field === 'email' || field === 'phone') {
      return { [field]: value }
    }
    return null
  }

  const handleProfileChange = (field: string, value: string) => {
    const updated = { ...profile, [field]: value }
    setProfile(updated)
    localStorage.setItem('wanderworkProfile', JSON.stringify(updated))

    const candidatePatch = buildCandidatePatch(field, value)
    if (userId || (candidate?._id && candidatePatch)) {
      if (saveDebounceRef.current) {
        clearTimeout(saveDebounceRef.current)
      }
      // @ts-ignore
      saveDebounceRef.current = window.setTimeout(async () => {
        try {
          if (userId) {
            await updateUser(userId, { [field]: value })
          }
          if (candidate?._id && candidatePatch) {
            const patch = { _id: candidate._id, ...candidatePatch }
            await updateJobSeeker({ Candidates: [patch] })
            onCandidateUpdate?.(candidatePatch)
            onSaved?.()
          }
        } catch (e) {
          console.warn('Failed to update profile field on server', field, e)
        }
      }, 600)
    }
  }

  const handleFileUpload = async (type: 'resume' | 'coverLetter', file: File | null) => {
    if (!file) return

    if (type === 'resume') {
      const hasResume = !!(profile.resume || profile.resumeLink)
      const confirmed = await showConfirm(
        'Upload Resume',
        hasResume
          ? 'Re-uploading your resume costs 3 credits and may change your job matches. Continue?'
          : 'Upload your resume to unlock personalized job matches. Your first upload is free. Continue?'
      )
      if (!confirmed) {
        if (resumeFileRef.current) resumeFileRef.current.value = ''
        return
      }

      try {
        const result = await uploadCandidateResume(profile.email, file)
        const nextResume = result?.candidate?.resume || result?.candidate?.resumeLink || file.name
        const updated = { ...profile, resume: nextResume }
        setProfile(updated)
        localStorage.setItem('wanderworkProfile', JSON.stringify(updated))
        if (result?.candidate) onCandidateUpdate?.(result.candidate)
        onSaved?.()
      } catch (err: any) {
        console.warn('Resume upload failed', err)
        await showAlert('Upload Failed', err?.message || 'Resume upload failed. Please try again.')
        if (resumeFileRef.current) resumeFileRef.current.value = ''
        return
      }
      return
    }

    if (type === 'coverLetter') {
      try {
        const result = await uploadCandidateCoverLetter(profile.email, file)
        const nextCoverLetter = result?.candidate?.coverLetter || result?.candidate?.coverLetterLink || file.name
        const updated = { ...profile, coverLetter: nextCoverLetter }
        setProfile(updated)
        localStorage.setItem('wanderworkProfile', JSON.stringify(updated))
        if (result?.candidate) onCandidateUpdate?.(result.candidate)
      } catch (err) {
        console.warn('Cover letter upload failed', err)
        alert('Cover letter upload failed. Please try again.')
        if (coverLetterFileRef.current) coverLetterFileRef.current.value = ''
      }
      return
    }

    const updated = { ...profile, [type]: file.name }
    setProfile(updated)
    localStorage.setItem('wanderworkProfile', JSON.stringify(updated))
  }

  const handleChangePassword = async () => {
    setPasswordStatus(null)
    if (!passwordForm.current) {
      setPasswordStatus({ type: 'error', message: 'Enter your current password.' })
      return
    }
    if (passwordForm.next.length < 8) {
      setPasswordStatus({ type: 'error', message: 'New password must be at least 8 characters.' })
      return
    }
    if (passwordForm.next !== passwordForm.confirm) {
      setPasswordStatus({ type: 'error', message: 'New password and confirmation do not match.' })
      return
    }
    try {
      await changePassword(passwordForm.current, passwordForm.next)
      setPasswordStatus({ type: 'success', message: 'Password updated.' })
      setPasswordForm({ current: '', next: '', confirm: '' })
    } catch (err: any) {
      setPasswordStatus({ type: 'error', message: err?.message || 'Failed to update password.' })
    }
  }

  const handleResetPasswordLink = () => {
    setPasswordStatus({ type: 'success', message: `Password reset link sent to ${profile.email}.` })
  }

  const handlePaymentProviderChange = async (provider: 'stripe' | 'paypal') => {
    setPaymentProvider(provider)
    localStorage.setItem('wanderworkPaymentProvider', provider)
    if (userId) {
      try {
        await updateUser(userId, { paymentProvider: provider })
      } catch (e) {
        console.warn('Failed to update payment provider on server', e)
      }
    }
  }

  const documentVariants = useMemo(() => {
    const applications = Array.isArray(data?.Applications) ? [...data!.Applications] : []
    return applications
      .filter((application: any) => {
        if (!candidate?._id) return true
        const candidateId = typeof application.candidateId === 'object' ? application.candidateId?._id : application.candidateId
        return !candidateId || String(candidateId) === String(candidate._id)
      })
      .sort((a: any, b: any) => new Date(b.preparedAt || 0).getTime() - new Date(a.preparedAt || 0).getTime())
  }, [candidate?._id, data?.Applications])

  const resumeVariants = documentVariants
    .filter((application: any) => application.resume && (typeof application.resume !== 'object' || application.resume.content || application.resume.url || application.resume.filename))
    .slice(0, 3)

  const coverLetterVariants = documentVariants
    .filter((application: any) => Boolean(application.coverLetter))
    .slice(0, 3)

  const getVariants = (type: 'resume' | 'coverLetter') => type === 'resume' ? resumeVariants : coverLetterVariants
  const getCurrentDocument = (type: 'resume' | 'coverLetter') => type === 'resume'
    ? (profile.resume || candidate?.resume || candidate?.resumeLink)
    : (profile.coverLetter || candidate?.coverLetter || candidate?.coverLetterLink)

  const openCurrentDocument = (type: 'resume' | 'coverLetter') => {
    const current = getCurrentDocument(type)
    const url = getDocumentUrl(current)
    if (url) {
      window.open(url, '_blank', 'noopener,noreferrer')
      return
    }
    setDocumentModal({ type, mode: 'current' })
  }

  return (
    <div className="min-h-screen" style={{ background: 'linear-gradient(145.48deg, #FFFFFF 1.38%, #F4F4F4 99.61%)' }}>
      <div className="max-w-[1460px] mx-auto p-4 sm:p-6">
        {/* Header */}
        <header className="sticky top-0 z-50 safe-area-top flex items-center justify-between mb-6 sm:mb-8 py-4 -mt-4" style={{ background: 'linear-gradient(145.48deg, #FFFFFF 1.38%, #F4F4F4 99.61%)' }}>
          <div className="flex items-center gap-3">
            <button
              onClick={onBack}
              className="p-2 hover:bg-gray-100 rounded-lg transition-colors"
            >
              <ArrowLeft size={24} style={{ color: '#306770' }} />
            </button>
            <h1 className="font-bold text-[24px]" style={{ color: '#306770', fontFamily: 'Manrope' }}>
              Settings
            </h1>
          </div>
        </header>

        <div className="flex flex-col lg:flex-row gap-6">
          {/* Sidebar Navigation */}
          <div className="lg:w-[200px] flex-shrink-0">
            <div className="bg-white rounded-[15px] p-4" style={{ boxShadow: '0px 4px 6px -1px rgba(0,0,0,0.05)' }}>
              <nav className="flex flex-col gap-2">
                <button
                  onClick={() => onPageChange('personal')}
                  className="px-4 py-2 rounded-[10px] text-left text-[14px] transition-colors"
                  style={{
                    background: currentPage === 'personal' ? '#30677010' : 'transparent',
                    color: '#306770',
                    fontWeight: currentPage === 'personal' ? '600' : '400'
                  }}
                >
                  Personal
                </button>
                <button
                  onClick={() => onPageChange('account')}
                  className="px-4 py-2 rounded-[10px] text-left text-[14px] transition-colors"
                  style={{
                    background: currentPage === 'account' ? '#30677010' : 'transparent',
                    color: '#306770',
                    fontWeight: currentPage === 'account' ? '600' : '400'
                  }}
                >
                  Account Settings
                </button>
                {/* Payment and upgrade tabs are hidden in an app build that can't sell yet (no store key). */}
                {purchasesEnabled && <>
                <button
                  onClick={() => onPageChange('payment')}
                  className="px-4 py-2 rounded-[10px] text-left text-[14px] transition-colors"
                  style={{
                    background: currentPage === 'payment' ? '#30677010' : 'transparent',
                    color: '#306770',
                    fontWeight: currentPage === 'payment' ? '600' : '400'
                  }}
                >
                  Payment Methods
                </button>
                <button
                  onClick={() => onPageChange('upgrade')}
                  className="px-4 py-2 rounded-[10px] text-left text-[14px] transition-colors"
                  style={{
                    background: currentPage === 'upgrade' ? '#30677010' : 'transparent',
                    color: '#306770',
                    fontWeight: currentPage === 'upgrade' ? '600' : '400'
                  }}
                >
                  Upgrade Plan
                </button>
                </>}
                {/* The Chrome extension is a desktop tool, so the phone app doesn't offer it. */}
                {!isNative && <button
                  onClick={() => { onPageChange('extension'); if (!extKey) loadExtKey() }}
                  className="px-4 py-2 rounded-[10px] text-left text-[14px] transition-colors"
                  style={{
                    background: currentPage === 'extension' ? '#30677010' : 'transparent',
                    color: '#306770',
                    fontWeight: currentPage === 'extension' ? '600' : '400'
                  }}
                >
                  Extension
                </button>}
              </nav>
            </div>
          </div>

          {/* Content Area */}
          <div className="flex-1">
            {currentPage === 'personal' && (
              <div className="bg-white rounded-[15px] p-6 sm:p-8" style={{ boxShadow: '0px 4px 6px -1px rgba(0,0,0,0.05)' }}>
                <h2 className="text-[24px] font-semibold mb-6" style={{ color: '#306770' }}>Personal Information</h2>

                <div className="flex flex-col gap-6">
                  <div>
                    <label className="block text-[12px] mb-2" style={{ color: '#787878' }}>Full Name</label>
                    <input
                      type="text"
                      value={profile.fullName}
                      onChange={(e) => handleProfileChange('fullName', e.target.value)}
                      className="w-full px-4 py-2 rounded-[10px] border text-[14px]"
                      style={{ borderColor: '#DCDCDC', color: '#306770' }}
                    />
                  </div>

                  <div>
                    <label className="block text-[12px] mb-2" style={{ color: '#787878' }}>Email</label>
                    <input
                      type="email"
                      value={profile.email}
                      onChange={(e) => handleProfileChange('email', e.target.value)}
                      className="w-full px-4 py-2 rounded-[10px] border text-[14px]"
                      style={{ borderColor: '#DCDCDC', color: '#306770' }}
                    />
                  </div>

                  <div>
                    <label className="block text-[12px] mb-2" style={{ color: '#787878' }}>Phone</label>
                    <input
                      type="tel"
                      value={profile.phone}
                      onChange={(e) => handleProfileChange('phone', e.target.value)}
                      className="w-full px-4 py-2 rounded-[10px] border text-[14px]"
                      style={{ borderColor: '#DCDCDC', color: '#306770' }}
                    />
                  </div>

                  <div style={{ position: 'relative' }}>
                    <label className="block text-[12px] mb-2" style={{ color: '#787878' }}>Location</label>
                    <input
                      ref={locationInputRef}
                      type="text"
                      value={profile.location}
                      onChange={(e) => {
                        handleProfileChange('location', e.target.value)
                        if (locationDebounce.current) clearTimeout(locationDebounce.current)
                        locationDebounce.current = setTimeout(() => fetchLocationSuggestions(e.target.value), 350)
                      }}
                      onBlur={() => setTimeout(() => setLocationSuggestions([]), 150)}
                      className="w-full px-4 py-2 rounded-[10px] border text-[14px]"
                      style={{ borderColor: '#DCDCDC', color: '#306770' }}
                      placeholder="Atlanta, GA"
                      autoComplete="off"
                    />
                    {locationSuggestions.length > 0 && (
                      <ul style={{
                        position: 'absolute', top: '100%', left: 0, right: 0, zIndex: 50,
                        background: '#fff', border: '1px solid #DCDCDC', borderRadius: 10,
                        marginTop: 4, padding: '4px 0', boxShadow: '0 4px 16px rgba(0,0,0,0.10)',
                        listStyle: 'none',
                      }}>
                        {locationSuggestions.map((s, i) => (
                          <li
                            key={i}
                            onMouseDown={() => { handleProfileChange('location', s); setLocationSuggestions([]) }}
                            style={{ padding: '8px 14px', fontSize: 13, color: '#306770', cursor: 'pointer' }}
                            onMouseEnter={(e) => (e.currentTarget.style.background = '#f0f7f8')}
                            onMouseLeave={(e) => (e.currentTarget.style.background = 'transparent')}
                          >
                            {s}
                          </li>
                        ))}
                      </ul>
                    )}
                  </div>

                  <div className="border-t" style={{ borderColor: '#DCDCDC', paddingTop: '24px' }}>
                    <h3 className="text-[16px] font-semibold mb-4" style={{ color: '#306770' }}>Documents</h3>

                    <div className="flex flex-col gap-4">
                      <div>
                        <label className="block text-[12px] mb-2" style={{ color: '#787878' }}>Resume</label>
                        <div className="flex gap-2">
                          <button
                            onClick={() => resumeFileRef.current?.click()}
                            className="flex items-center gap-2 px-4 py-2 rounded-[10px] border flex-1 transition-colors"
                            style={{ borderColor: '#306770', color: '#306770', background: 'white' }}
                          >
                            <Upload size={16} />
                            <span className="text-[12px] truncate">{profile.resume ? `Resume: ${getDocumentName(profile.resume)}` : 'Upload Resume'}</span>
                          </button>
                          <button
                            type="button"
                            title="View current resume"
                            aria-label="View current resume"
                            onClick={() => openCurrentDocument('resume')}
                            disabled={!getCurrentDocument('resume')}
                            className="w-10 h-10 rounded-[10px] border flex items-center justify-center transition-colors disabled:opacity-40"
                            style={{ borderColor: '#306770', color: '#306770', background: 'white' }}
                          >
                            <Eye size={16} />
                          </button>
                          {resumeVariants.length > 0 && (
                            <button
                              type="button"
                              title="View resume history"
                              aria-label="View resume history"
                              onClick={() => setDocumentModal({ type: 'resume', mode: 'history' })}
                              className="w-10 h-10 rounded-[10px] border flex items-center justify-center transition-colors"
                              style={{ borderColor: '#306770', color: '#306770', background: 'white' }}
                            >
                              <Files size={16} />
                            </button>
                          )}
                        </div>
                        <input
                          ref={resumeFileRef}
                          type="file"
                          accept=".pdf,.doc,.docx"
                          onChange={(e) => handleFileUpload('resume', e.target.files?.[0] || null)}
                          style={{ display: 'none' }}
                        />
                      </div>

                      <div>
                        <label className="block text-[12px] mb-2" style={{ color: '#787878' }}>Cover Letter</label>
                        <div className="flex gap-2">
                          <button
                            onClick={() => coverLetterFileRef.current?.click()}
                            className="flex items-center gap-2 px-4 py-2 rounded-[10px] border flex-1 transition-colors"
                            style={{ borderColor: '#306770', color: '#306770', background: 'white' }}
                          >
                            <Upload size={16} />
                            <span className="text-[12px] truncate">{profile.coverLetter ? `Letter: ${getDocumentName(profile.coverLetter)}` : 'Upload Cover Letter'}</span>
                          </button>
                          <button
                            type="button"
                            title="View current cover letter"
                            aria-label="View current cover letter"
                            onClick={() => openCurrentDocument('coverLetter')}
                            disabled={!getCurrentDocument('coverLetter')}
                            className="w-10 h-10 rounded-[10px] border flex items-center justify-center transition-colors disabled:opacity-40"
                            style={{ borderColor: '#306770', color: '#306770', background: 'white' }}
                          >
                            <Eye size={16} />
                          </button>
                          {coverLetterVariants.length > 0 && (
                            <button
                              type="button"
                              title="View cover letter history"
                              aria-label="View cover letter history"
                              onClick={() => setDocumentModal({ type: 'coverLetter', mode: 'history' })}
                              className="w-10 h-10 rounded-[10px] border flex items-center justify-center transition-colors"
                              style={{ borderColor: '#306770', color: '#306770', background: 'white' }}
                            >
                              <Files size={16} />
                            </button>
                          )}
                        </div>
                        <input
                          ref={coverLetterFileRef}
                          type="file"
                          accept=".pdf,.doc,.docx"
                          onChange={(e) => handleFileUpload('coverLetter', e.target.files?.[0] || null)}
                          style={{ display: 'none' }}
                        />
                      </div>
                    </div>
                  </div>
                </div>
              </div>
            )}

            {currentPage === 'account' && (
              <div className="bg-white rounded-[15px] p-6 sm:p-8" style={{ boxShadow: '0px 4px 6px -1px rgba(0,0,0,0.05)' }}>
                <h2 className="text-[24px] font-semibold mb-6" style={{ color: '#306770' }}>Account Settings</h2>

                <div className="flex flex-col gap-6">
                  <div>
                    <h3 className="text-[16px] font-semibold mb-4" style={{ color: '#306770' }}>Email & Password</h3>

                    {passwordStatus && (
                      <div
                        className={`mb-4 px-4 py-3 rounded-[10px] text-[13px] ${passwordStatus.type === 'success' ? 'bg-green-50 text-green-700' : 'bg-red-50 text-red-700'}`}
                        style={{ border: '1px solid #DCDCDC' }}
                      >
                        {passwordStatus.message}
                      </div>
                    )}

                    <div className="flex flex-col gap-0">

                      {/* Step 1 — Verify current password */}
                      <div className="rounded-[14px] p-5 mb-4" style={{ background: '#f9fafb', border: '1px solid #EBEBEB' }}>
                        <p className="text-[11px] font-semibold uppercase tracking-widest mb-3" style={{ color: '#306770', letterSpacing: '1.5px' }}>Current Password</p>
                        <div className="flex flex-col gap-2">
                          <label className="text-[12px]" style={{ color: '#9ca3af' }}>Enter your current password to make changes</label>
                          <input
                            type="password"
                            value={passwordForm.current}
                            onChange={(e) => setPasswordForm({ ...passwordForm, current: e.target.value })}
                            placeholder="••••••••"
                            className="w-full px-4 py-3 rounded-[10px] border text-[14px] bg-white"
                            style={{ borderColor: '#DCDCDC', color: '#1f2937', outline: 'none' }}
                            autoComplete="current-password"
                          />
                        </div>
                      </div>

                      {/* Step 2 — Set new password */}
                      <div className="rounded-[14px] p-5" style={{ background: '#f9fafb', border: '1px solid #EBEBEB' }}>
                        <p className="text-[11px] font-semibold uppercase tracking-widest mb-3" style={{ color: '#306770', letterSpacing: '1.5px' }}>New Password</p>
                        <div className="flex flex-col gap-3">
                          <div className="flex flex-col gap-1.5">
                            <label className="text-[12px]" style={{ color: '#9ca3af' }}>New password</label>
                            <input
                              type="password"
                              value={passwordForm.next}
                              onChange={(e) => setPasswordForm({ ...passwordForm, next: e.target.value })}
                              placeholder="Min. 8 characters"
                              className="w-full px-4 py-3 rounded-[10px] border text-[14px] bg-white"
                              style={{ borderColor: '#DCDCDC', color: '#1f2937', outline: 'none' }}
                              autoComplete="new-password"
                            />
                          </div>
                          <div className="flex flex-col gap-1.5">
                            <label className="text-[12px]" style={{ color: '#9ca3af' }}>Confirm new password</label>
                            <input
                              type="password"
                              value={passwordForm.confirm}
                              onChange={(e) => setPasswordForm({ ...passwordForm, confirm: e.target.value })}
                              placeholder="Re-enter new password"
                              className="w-full px-4 py-3 rounded-[10px] border text-[14px] bg-white"
                              style={{ borderColor: '#DCDCDC', color: '#1f2937', outline: 'none' }}
                              autoComplete="new-password"
                            />
                          </div>
                        </div>
                      </div>

                      {/* Actions */}
                      <div className="flex items-center gap-3 mt-4">
                        <button
                          onClick={handleChangePassword}
                          className="px-6 py-2.5 rounded-[10px] text-[13px] font-semibold transition-colors"
                          style={{ background: '#306770', color: 'white', border: 'none' }}
                          onMouseEnter={e => (e.currentTarget.style.background = '#245460')}
                          onMouseLeave={e => (e.currentTarget.style.background = '#306770')}
                        >
                          Update Password
                        </button>
                        <button
                          onClick={handleResetPasswordLink}
                          className="text-[13px] transition-colors"
                          style={{ color: '#306770', background: 'none', border: 'none', cursor: 'pointer' }}
                        >
                          Send reset link instead
                        </button>
                      </div>
                    </div>
                  </div>

                  <div className="border-t" style={{ borderColor: '#DCDCDC', paddingTop: '24px' }}>
                    <h3 className="text-[16px] font-semibold mb-4" style={{ color: '#306770' }}>Notifications</h3>
                    <div className="flex flex-col gap-3">
                      <label className="flex items-center gap-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={notifications.jobAlerts}
                          onChange={e => handleNotificationChange('jobAlerts', e.target.checked)}
                          className="w-4 h-4"
                        />
                        <span className="text-[14px]" style={{ color: '#787878' }}>Email notifications for new jobs</span>
                      </label>
                      <label className="flex items-center gap-3 cursor-pointer">
                        <input
                          type="checkbox"
                          checked={notifications.weeklyDigest}
                          onChange={e => handleNotificationChange('weeklyDigest', e.target.checked)}
                          className="w-4 h-4"
                        />
                        <span className="text-[14px]" style={{ color: '#787878' }}>Weekly job digest</span>
                      </label>
                    </div>
                  </div>

                  <div className="border-t" style={{ borderColor: '#DCDCDC', paddingTop: '24px' }}>
                    <h3 className="text-[16px] font-semibold mb-4 text-red-600">Danger Zone</h3>
                    <button
                      className="px-4 py-2 rounded-[10px] border text-red-600 transition-colors"
                      style={{ borderColor: '#ff6b6b', background: '#ffe0e0' }}
                      onClick={() => {
                        if (window.confirm('Permanently delete your account? This cannot be undone.')) {
                          onDeleteAccount?.()
                        }
                      }}
                    >
                      Delete Account
                    </button>
                  </div>
                </div>
              </div>
            )}

            {currentPage === 'payment' && purchasesEnabled && (
              <div className="bg-white rounded-[15px] p-6 sm:p-8" style={{ boxShadow: '0px 4px 6px -1px rgba(0,0,0,0.05)' }}>
                <h2 className="text-[24px] font-semibold mb-6" style={{ color: '#306770' }}>Payment Methods</h2>

                <div className="flex flex-col gap-6">
                  {/* In the phone app, subscriptions are billed by Apple or Google only (App Store rule 3.1.1). */}
                  {isNative && (
                    <p className="text-[14px]" style={{ color: '#787878' }}>
                      Subscriptions bought in this app are billed to your {getNativePlatform() === 'ios' ? 'Apple ID' : 'Google Play account'}.
                      You can change or cancel your plan in your {getNativePlatform() === 'ios' ? 'App Store account settings' : 'Google Play subscriptions'}.
                    </p>
                  )}
                  {!isNative && <>
                  <div>
                    <h3 className="text-[16px] font-semibold mb-4" style={{ color: '#306770' }}>Payment Provider</h3>
                    <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                      <button
                        type="button"
                        onClick={() => handlePaymentProviderChange('stripe')}
                        className="flex items-center justify-between gap-3 rounded-[12px] border p-4 text-left transition-colors"
                        style={{
                          borderColor: paymentProvider === 'stripe' ? '#306770' : '#DCDCDC',
                          background: paymentProvider === 'stripe' ? '#30677010' : 'white',
                          color: '#306770'
                        }}
                      >
                        <span className="flex items-center gap-3 min-w-0">
                          <CreditCard size={18} />
                          <span className="flex flex-col min-w-0">
                            <span className="text-[14px] font-semibold">Stripe</span>
                            <span className="text-[12px] truncate" style={{ color: '#787878' }}>Cards and saved payment methods</span>
                          </span>
                        </span>
                        {paymentProvider === 'stripe' && <Check size={18} />}
                      </button>

                      {paypalReady && (
                      <button
                        type="button"
                        onClick={() => handlePaymentProviderChange('paypal')}
                        className="flex items-center justify-between gap-3 rounded-[12px] border p-4 text-left transition-colors"
                        style={{
                          borderColor: paymentProvider === 'paypal' ? '#306770' : '#DCDCDC',
                          background: paymentProvider === 'paypal' ? '#30677010' : 'white',
                          color: '#306770'
                        }}
                      >
                        <span className="flex items-center gap-3 min-w-0">
                          <WalletCards size={18} />
                          <span className="flex flex-col min-w-0">
                            <span className="text-[14px] font-semibold">PayPal</span>
                            <span className="text-[12px] truncate" style={{ color: '#787878' }}>Pay with your PayPal account</span>
                          </span>
                        </span>
                        {paymentProvider === 'paypal' && <Check size={18} />}
                      </button>
                      )}
                    </div>
                  </div>

                  {/* We don't store card details. Stripe (or PayPal) keeps them, so this
                      points to the real place to see, add or remove them. */}
                  <div className="border rounded-[10px] p-4" style={{ borderColor: '#DCDCDC' }}>
                    <p className="text-[14px] font-semibold" style={{ color: '#306770' }}>
                      {paymentProvider === 'stripe' ? 'Your saved cards' : 'PayPal'}
                    </p>
                    <p className="text-[12px] mt-1" style={{ color: '#787878' }}>
                      {paymentProvider === 'stripe'
                        ? 'Cards are stored securely by Stripe, not by WanderWork. Use the button below to see, add or remove them.'
                        : `You pay with your PayPal account${profile.email ? ` (${profile.email})` : ''}. Manage it on PayPal.`}
                    </p>
                  </div>
                  </>}

                  <button
                    className="px-4 py-2 rounded-[10px] border transition-colors"
                    style={{ borderColor: '#306770', color: '#306770', background: 'white' }}
                    onClick={() => {
                      // Native subscriptions are billed and managed entirely
                      // by Apple/Google — there's no Stripe/PayPal "payment
                      // method" to add, so this deep-links to the OS's own
                      // subscription settings instead.
                      if (isNative) {
                        window.open(
                          getNativePlatform() === 'ios'
                            ? 'itms-apps://apps.apple.com/account/subscriptions'
                            : 'https://play.google.com/store/account/subscriptions',
                          '_blank'
                        )
                        return
                      }
                      if (paymentProvider === 'stripe') {
                        openCustomerPortal(profile.email).catch(() =>
                          window.open('https://billing.stripe.com/p/login/7sY28s8860Dgg4ufHo3Ru00', '_blank', 'noopener,noreferrer')
                        )
                      } else {
                        window.open('https://www.paypal.com/signin', '_blank', 'noopener,noreferrer')
                      }
                    }}
                  >
                    {isNative ? 'Manage Subscription' : (paymentProvider === 'stripe' ? 'Manage cards in Stripe' : 'Open PayPal')}
                  </button>

                  {!isNative && <div className="border-t" style={{ borderColor: '#DCDCDC', paddingTop: '24px' }}>
                    <h3 className="text-[16px] font-semibold mb-4" style={{ color: '#306770' }}>Billing Address</h3>
                    <input
                      type="text"
                      placeholder="Your billing address"
                      className="w-full px-4 py-2 rounded-[10px] border text-[14px]"
                      style={{ borderColor: '#DCDCDC', color: '#787878' }}
                    />
                  </div>}
                </div>
              </div>
            )}

            {currentPage === 'upgrade' && purchasesEnabled && (
              <div className="bg-white rounded-[15px] p-6 sm:p-8" style={{ boxShadow: '0px 4px 6px -1px rgba(0,0,0,0.05)' }}>
                <h2 className="text-[24px] font-semibold mb-2" style={{ color: '#306770' }}>Upgrade Your Plan</h2>
                <p className="text-[14px] mb-6" style={{ color: '#787878' }}>Currently on <strong>Starter</strong> plan</p>

                {upgradeSuccess && (
                  <div className="mb-6 px-4 py-3 rounded-[10px] text-[13px] bg-green-50 text-green-700" style={{ border: '1px solid #DCDCDC' }}>
                    {upgradeSuccess}
                  </div>
                )}

                <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
                  {/* Starter — current plan */}
                  <div className="border-2 rounded-[18px] p-6 flex flex-col" style={{ borderColor: '#306770', borderStyle: 'dashed' }}>
                    <div className="flex items-center justify-between mb-2">
                      <h3 className="text-[18px] font-semibold" style={{ color: '#306770' }}>Starter</h3>
                      <span className="px-2 py-1 rounded-[8px] text-[10px] font-semibold" style={{ color: '#306770', background: '#30677015', border: '1px solid #306770' }}>Current Plan</span>
                    </div>
                    <p className="text-[24px] font-bold mb-4" style={{ color: '#306770' }}>$0<span style={{ fontSize: '14px', fontWeight: 'normal' }}>/mo</span></p>
                    <ul className="flex flex-col gap-2 mb-6 text-[12px] flex-1" style={{ color: '#787878' }}>
                      <li>✓ Daily job matches</li>
                      <li>✓ 10 tokens/month</li>
                      <li>✓ Basic resume upload</li>
                      <li>✓ Job bookmarks</li>
                    </ul>
                    <button disabled className="w-full px-4 py-2 rounded-[10px] text-[12px]" style={{ border: '1px solid #DCDCDC', color: '#AAAAAA', background: '#F9F9F9', cursor: 'not-allowed' }}>
                      Your Current Plan
                    </button>
                  </div>

                  {/* Pro — premium gradient */}
                  <div className="rounded-[18px] overflow-hidden flex flex-col" style={{ boxShadow: '0 16px 48px rgba(17,46,51,0.15)' }}>
                    <div style={{ background: 'linear-gradient(135deg, #112e33 0%, #1e5560 55%, #306770 100%)', padding: '22px 24px 20px', position: 'relative', overflow: 'hidden' }}>
                      <div style={{ position: 'absolute', top: -20, right: -20, width: 72, height: 72, borderRadius: '50%', background: 'rgba(255,255,255,0.05)' }} />
                      <h3 className="text-[18px] font-bold mb-1 relative" style={{ color: '#fff', fontFamily: 'Manrope' }}>Pro</h3>
                      <p className="text-[26px] font-bold relative" style={{ color: '#fff', fontFamily: 'Manrope', lineHeight: 1 }}>{storePrices[SUBSCRIPTION_PRODUCTS.pro] || '$19'}<span style={{ fontSize: '13px', fontWeight: 'normal', color: 'rgba(180,215,220,0.7)', marginLeft: 3 }}>/mo</span></p>
                    </div>
                    <div className="flex flex-col flex-1 p-6 bg-white">
                      <ul className="flex flex-col gap-2 mb-5 text-[12px] flex-1" style={{ color: '#4B6A73' }}>
                        <li className="flex items-center gap-2"><span style={{ color: '#63B08D' }}>✓</span> Unlimited job matches</li>
                        <li className="flex items-center gap-2"><span style={{ color: '#63B08D' }}>✓</span> 100 tokens/month</li>
                        <li className="flex items-center gap-2"><span style={{ color: '#63B08D' }}>✓</span> 20 recruiter emails/day</li>
                        <li className="flex items-center gap-2"><span style={{ color: '#63B08D' }}>✓</span> Resume optimization</li>
                      </ul>
                      <button
                        className="w-full px-4 py-2.5 rounded-[10px] text-[13px] font-semibold transition-all"
                        style={{ background: 'linear-gradient(135deg, #112e33 0%, #306770 100%)', color: 'white', border: 'none', opacity: upgradeLoading === 'pro' ? 0.6 : 1, fontFamily: 'Manrope' }}
                        disabled={!!upgradeLoading}
                        onClick={() => handleUpgrade('pro')}
                      >
                        {upgradeLoading === 'pro' ? (isNative ? 'Purchasing...' : 'Redirecting...') : 'Upgrade to Pro'}
                      </button>
                    </div>
                  </div>

                  {/* Premium — premium gradient */}
                  <div className="rounded-[18px] overflow-hidden flex flex-col" style={{ boxShadow: '0 16px 48px rgba(17,46,51,0.18)' }}>
                    <div style={{ background: 'linear-gradient(135deg, #112e33 0%, #1e5560 55%, #306770 100%)', padding: '22px 24px 20px', position: 'relative', overflow: 'hidden' }}>
                      <div style={{ position: 'absolute', top: -20, right: -20, width: 72, height: 72, borderRadius: '50%', background: 'rgba(255,255,255,0.05)' }} />
                      <div style={{ background: 'rgba(255,255,255,0.13)', color: '#9ecfd6', fontSize: 9.5, fontWeight: 700, padding: '2px 9px', borderRadius: 20, letterSpacing: '0.6px', marginBottom: 8, width: 'fit-content', position: 'relative' }}>
                        POPULAR
                      </div>
                      <h3 className="text-[18px] font-bold mb-1 relative" style={{ color: '#fff', fontFamily: 'Manrope' }}>Premium</h3>
                      <p className="text-[26px] font-bold relative" style={{ color: '#fff', fontFamily: 'Manrope', lineHeight: 1 }}>{storePrices[SUBSCRIPTION_PRODUCTS.premium] || '$49'}<span style={{ fontSize: '13px', fontWeight: 'normal', color: 'rgba(180,215,220,0.7)', marginLeft: 3 }}>/mo</span></p>
                    </div>
                    <div className="flex flex-col flex-1 p-6 bg-white">
                      <ul className="flex flex-col gap-2 mb-5 text-[12px] flex-1" style={{ color: '#4B6A73' }}>
                        <li className="flex items-center gap-2"><span style={{ color: '#63B08D' }}>✓</span> Everything in Pro</li>
                        <li className="flex items-center gap-2"><span style={{ color: '#63B08D' }}>✓</span> 200 tokens/month</li>
                        <li className="flex items-center gap-2"><span style={{ color: '#63B08D' }}>✓</span> 30 recruiter emails/day</li>
                        <li className="flex items-center gap-2"><span style={{ color: '#63B08D' }}>✓</span> Career coach access</li>
                        <li className="flex items-center gap-2"><span style={{ color: '#63B08D' }}>✓</span> Interview prep</li>
                      </ul>
                      <button
                        className="w-full px-4 py-2.5 rounded-[10px] text-[13px] font-semibold transition-all"
                        style={{ background: 'linear-gradient(135deg, #112e33 0%, #306770 100%)', color: 'white', border: 'none', opacity: upgradeLoading === 'premium' ? 0.6 : 1, fontFamily: 'Manrope' }}
                        disabled={!!upgradeLoading}
                        onClick={() => handleUpgrade('premium')}
                      >
                        {upgradeLoading === 'premium' ? (isNative ? 'Purchasing...' : 'Redirecting...') : 'Upgrade to Premium'}
                      </button>
                    </div>
                  </div>
                </div>

                {isNative && (
                  <div className="text-center mt-6">
                    <button
                      onClick={handleRestorePurchases}
                      disabled={restoring}
                      className="text-[13px]"
                      style={{ color: '#306770', textDecoration: 'underline', background: 'none', border: 'none', cursor: restoring ? 'not-allowed' : 'pointer', opacity: restoring ? 0.6 : 1 }}
                    >
                      {restoring ? 'Restoring…' : 'Restore Purchases'}
                    </button>
                  </div>
                )}
              </div>
            )}

            {currentPage === 'extension' && (
              <div className="bg-white rounded-[15px] p-6 sm:p-8 flex flex-col gap-6" style={{ boxShadow: '0px 4px 6px -1px rgba(0,0,0,0.05)' }}>
                <div>
                  <h2 className="text-[24px] font-semibold mb-1" style={{ color: '#306770' }}>Autofill Extension</h2>
                  <p className="text-[14px]" style={{ color: '#787878' }}>
                    Install the Wander/Work Chrome extension to autofill job applications on Greenhouse, Lever, Ashby, Workday, and more.
                  </p>
                </div>

                <div className="border rounded-[12px] p-5 flex flex-col gap-4" style={{ borderColor: '#E8EFF0' }}>
                  <h3 className="text-[15px] font-semibold" style={{ color: '#306770' }}>Your Extension Key</h3>
                  <p className="text-[13px]" style={{ color: '#787878' }}>
                    Paste this key into the extension popup to connect your account. Keep it private.
                  </p>

                  {extKey ? (
                    <div className="flex gap-2">
                      <div className="flex-1 px-4 py-3 rounded-[10px] text-[13px] select-all font-mono truncate" style={{ background: '#f4f8f9', border: '1.5px solid #D1D9DB', color: '#306770' }}>
                        {extKey}
                      </div>
                      <button
                        onClick={copyExtKey}
                        className="px-4 py-2 rounded-[10px] text-[13px] font-semibold transition-colors"
                        style={{ background: extKeyCopied ? '#27ae60' : '#306770', color: 'white', minWidth: 70 }}
                      >
                        {extKeyCopied ? 'Copied!' : 'Copy'}
                      </button>
                    </div>
                  ) : extKeyError ? (
                    <button
                      onClick={() => onPageChange('upgrade')}
                      className="px-4 py-3 rounded-[10px] text-[14px] font-semibold text-white transition-colors"
                      style={{ background: '#306770' }}
                    >
                      Upgrade to Premium to use Autofill
                    </button>
                  ) : (
                    <button
                      onClick={loadExtKey}
                      disabled={extKeyLoading}
                      className="px-4 py-3 rounded-[10px] text-[14px] font-semibold text-white transition-colors"
                      style={{ background: extKeyLoading ? '#a0b8bc' : '#306770' }}
                    >
                      {extKeyLoading ? 'Loading...' : 'Show My Key'}
                    </button>
                  )}

                  {extKey && (
                    <button
                      onClick={handleRegenKey}
                      disabled={extKeyLoading}
                      className="text-[12px] text-left"
                      style={{ color: '#787878', textDecoration: 'underline', background: 'none', border: 'none', cursor: 'pointer' }}
                    >
                      Regenerate key (invalidates the old one)
                    </button>
                  )}
                </div>

                <div className="border rounded-[12px] p-5 flex flex-col gap-3" style={{ borderColor: '#E8EFF0' }}>
                  <h3 className="text-[15px] font-semibold" style={{ color: '#306770' }}>Supported Sites</h3>
                  <div className="flex flex-wrap gap-2">
                    {['Greenhouse', 'Lever', 'Ashby', 'Workday', 'SmartRecruiters', 'Workable', 'Jobvite'].map(site => (
                      <span key={site} className="px-3 py-1 rounded-full text-[12px]" style={{ background: '#f0f7f8', color: '#306770', border: '1px solid #C8DDE0' }}>{site}</span>
                    ))}
                  </div>
                </div>

                <div className="border rounded-[12px] p-5 flex flex-col gap-2" style={{ borderColor: '#E8EFF0' }}>
                  <h3 className="text-[15px] font-semibold mb-1" style={{ color: '#306770' }}>How to Install</h3>
                  <a
                    href="https://chromewebstore.google.com/detail/wanderwork-autofill/iddgmiajobadogdnjdmhfdecbfkfhjfi"
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center justify-center gap-2 rounded-[10px] py-2.5 text-[13px] font-semibold text-white transition-colors"
                    style={{ background: '#306770', textDecoration: 'none', marginBottom: 6 }}
                  >
                    Add to Chrome. It&apos;s Free.
                  </a>
                  {[
                    'Click "Add to Chrome" above to install the extension',
                    'Click the extension icon and paste your key above',
                    'Open any job application on a supported site',
                    'Click the teal Autofill button to fill the form instantly',
                  ].map((step, i) => (
                    <div key={i} className="flex gap-3 items-start text-[13px]" style={{ color: '#444' }}>
                      <span className="w-5 h-5 rounded-full flex items-center justify-center text-[11px] font-bold flex-shrink-0 mt-0.5" style={{ background: '#306770', color: 'white' }}>{i + 1}</span>
                      <span>{step}</span>
                    </div>
                  ))}
                </div>
              </div>
            )}
          </div>
        </div>
      </div>
      {siteModal && (
        <div className="fixed inset-0 z-[90] flex items-center justify-center px-4" style={{ background: 'rgba(0,0,0,0.45)', backdropFilter: 'blur(6px)' }}>
          <div style={{ background: 'white', borderRadius: 20, padding: '32px 32px 28px', maxWidth: 420, width: '100%', boxShadow: '0 24px 80px rgba(0,0,0,0.18)', fontFamily: 'Manrope, sans-serif' }}>
            <h3 style={{ fontSize: 18, fontWeight: 700, color: '#306770', marginBottom: 12 }}>{siteModal.title}</h3>
            <p style={{ fontSize: 14, color: '#787878', lineHeight: 1.65, marginBottom: 28 }}>{siteModal.message}</p>
            <div style={{ display: 'flex', gap: 12, justifyContent: 'flex-end' }}>
              {siteModal.type === 'confirm' && (
                <button
                  onClick={siteModal.onCancel}
                  style={{ padding: '10px 22px', borderRadius: 10, border: '1.5px solid #DCDCDC', background: 'white', color: '#787878', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'Manrope, sans-serif' }}
                >
                  Cancel
                </button>
              )}
              <button
                onClick={siteModal.onConfirm}
                style={{ padding: '10px 22px', borderRadius: 10, border: 'none', background: '#306770', color: 'white', fontSize: 13, fontWeight: 600, cursor: 'pointer', fontFamily: 'Manrope, sans-serif' }}
              >
                {siteModal.type === 'confirm' ? 'Continue' : 'OK'}
              </button>
            </div>
          </div>
        </div>
      )}
      {documentModal && (
        <div className="fixed inset-0 z-[80] flex items-center justify-center px-4" style={{ background: 'rgba(48,103,112,0.18)', backdropFilter: 'blur(4px)' }} onClick={() => setDocumentModal(null)}>
          <div
            className="bg-white rounded-[18px] w-full max-w-[720px] max-h-[82vh] overflow-hidden shadow-[0_30px_90px_rgba(0,0,0,0.16)]"
            style={{ fontFamily: 'Manrope' }}
            onClick={(e) => e.stopPropagation()}
          >
            <div className="flex items-center justify-between px-6 py-4 border-b" style={{ borderColor: '#DCDCDC' }}>
              <h3 className="text-[18px] font-semibold" style={{ color: '#306770' }}>
                {documentModal.type === 'resume' ? 'Resume' : 'Cover Letter'}
              </h3>
              <button
                type="button"
                aria-label="Close"
                className="w-9 h-9 rounded-full flex items-center justify-center"
                style={{ color: '#787878' }}
                onClick={() => setDocumentModal(null)}
              >
                <X size={18} />
              </button>
            </div>

            <div className="p-6 overflow-y-auto max-h-[calc(82vh-74px)]">
              {(() => {
                const current = getCurrentDocument(documentModal.type)
                const currentUrl = getDocumentUrl(current)
                const variants = documentModal.mode === 'history' ? getVariants(documentModal.type) : []

                return (
                  <div className="flex flex-col gap-4">
                    <div className="border rounded-[12px] p-4" style={{ borderColor: '#DCDCDC' }}>
                      <p className="text-[12px] mb-2" style={{ color: '#787878' }}>Uploaded</p>
                      <div className="flex items-center justify-between gap-3">
                        <p className="text-[14px] truncate" style={{ color: '#306770' }}>{current ? getDocumentName(current, 'Uploaded document') : 'No uploaded document'}</p>
                        {currentUrl && (
                          <a
                            href={currentUrl}
                            target="_blank"
                            rel="noreferrer"
                            className="text-[12px] px-3 py-2 rounded-[8px] border whitespace-nowrap"
                            style={{ borderColor: '#306770', color: '#306770' }}
                          >
                            Open
                          </a>
                        )}
                      </div>
                      {!currentUrl && typeof current === 'string' && (
                        <div className="mt-3 max-h-[220px] overflow-y-auto">{renderMarkdown(current)}</div>
                      )}
                    </div>

                    {variants.map((application: any, index: number) => {
                      const generated = documentModal.type === 'resume' ? application.resume : application.coverLetter
                      const generatedContent = typeof generated === 'object' ? generated.content : generated
                      const generatedUrl = getDocumentUrl(generated)
                      const title = application.jobTitle || generated?.jobTitle || 'Generated variation'
                      const company = application.company || generated?.company || ''
                      return (
                        <div key={application._id || index} className="border rounded-[12px] p-4" style={{ borderColor: '#DCDCDC' }}>
                          <div className="flex items-start justify-between gap-3 mb-3">
                            <div>
                              <p className="text-[14px]" style={{ color: '#306770' }}>{title}{company ? ` at ${company}` : ''}</p>
                              <p className="text-[11px]" style={{ color: '#787878' }}>{application.preparedAt ? new Date(application.preparedAt).toLocaleDateString() : 'Generated'}</p>
                            </div>
                            {generatedUrl && (
                              <a
                                href={generatedUrl}
                                target="_blank"
                                rel="noreferrer"
                                className="text-[12px] px-3 py-2 rounded-[8px] border whitespace-nowrap"
                                style={{ borderColor: '#306770', color: '#306770' }}
                              >
                                Open
                              </a>
                            )}
                          </div>
                          {generatedContent && (
                            <div className="max-h-[260px] overflow-y-auto">{renderMarkdown(generatedContent)}</div>
                          )}
                        </div>
                      )
                    })}
                  </div>
                )
              })()}
            </div>
          </div>
        </div>
      )}
    </div>
  )
}

export default SettingsPage
