import { useRef, useState } from 'react'
import { updateJobSeeker, uploadCandidateResume } from '../api/jobseeker'

// Shown above the job feed to signed-in people whose profile has no target role
// and no resume yet. Data from Dec 2026: about half of sign-ups (mostly Google,
// Apple and LinkedIn sign-ins, which skip the sign-up form) never added a role,
// so they never got matches. One role is enough to start matching; the resume
// sharpens matches and unlocks cover letters.

const DISMISS_KEY = 'ww_setup_card_dismissed_until'
const DISMISS_DAYS = 3

function hasResume(c: any): boolean {
  if (!c) return false
  if (typeof c.resume_text === 'string' && c.resume_text.length > 100) return true
  if (typeof c.resumeLink === 'string' && c.resumeLink) return true
  if (typeof c.resume === 'string' && c.resume) return true
  return !!(c.resume?.url || c.resume?.urlAddress)
}

const roleList = (c: any): string[] => (Array.isArray(c?.targetRoles) ? c.targetRoles.filter((r: unknown) => typeof r === 'string' && r.trim()) : [])

export function needsSetup(candidate: any): boolean {
  return !!candidate && (!roleList(candidate).length || !hasResume(candidate))
}

interface Props {
  candidate: any
  onCandidateUpdate: (patch: any) => void
  onSaved: () => void
}

export default function FinishSetupCard({ candidate, onCandidateUpdate, onSaved }: Props) {
  const [dismissed, setDismissed] = useState(() => {
    try { return Number(localStorage.getItem(DISMISS_KEY) || 0) > Date.now() } catch { return false }
  })
  const [role, setRole] = useState('')
  const [saving, setSaving] = useState(false)
  const [uploading, setUploading] = useState(false)
  const [message, setMessage] = useState<string | null>(null)
  const fileRef = useRef<HTMLInputElement>(null)

  const roles = roleList(candidate)
  const resume = hasResume(candidate)
  if (dismissed || !candidate || (roles.length && resume)) return null

  const stepsDone = 1 + (roles.length ? 1 : 0) + (resume ? 1 : 0)

  const dismiss = () => {
    try { localStorage.setItem(DISMISS_KEY, String(Date.now() + DISMISS_DAYS * 864e5)) } catch { /* private mode */ }
    setDismissed(true)
  }

  const saveRole = async () => {
    const value = role.trim()
    if (!value || !candidate?._id) return
    setSaving(true)
    setMessage(null)
    try {
      await updateJobSeeker({ Candidates: [{ _id: candidate._id, targetRoles: [value] }] })
      onCandidateUpdate({ targetRoles: [value] })
      onSaved()
      setMessage('Saved. Your matches are updating now.')
    } catch {
      setMessage('Could not save that. Please try again.')
    } finally {
      setSaving(false)
    }
  }

  const uploadResume = async (file: File | null) => {
    if (!file || !candidate?.email) return
    setUploading(true)
    setMessage(null)
    try {
      const result = await uploadCandidateResume(candidate.email, file)
      if (result?.candidate) onCandidateUpdate(result.candidate)
      onSaved()
      setMessage('Resume added. Your matches and cover letters now use it.')
    } catch (e: any) {
      setMessage(e?.message || 'Upload failed. Please try a PDF or DOCX.')
    } finally {
      setUploading(false)
      if (fileRef.current) fileRef.current.value = ''
    }
  }

  const step = (done: boolean, label: string) => (
    <li style={{ display: 'flex', alignItems: 'center', gap: 8, fontSize: 13, color: done ? '#6b7280' : '#111827', fontWeight: done ? 500 : 700, textDecoration: done ? 'line-through' : 'none' }}>
      <span style={{ width: 18, height: 18, borderRadius: 9, display: 'inline-flex', alignItems: 'center', justifyContent: 'center', fontSize: 11, color: '#fff', background: done ? '#306770' : '#d1d5db' }}>{done ? '✓' : ''}</span>
      {label}
    </li>
  )

  return (
    <div style={{ background: '#fff', border: '1px solid #C8DDE0', borderRadius: 14, padding: '16px 18px', marginBottom: 12, fontFamily: 'Manrope' }} role="region" aria-label="Finish setting up your profile">
      <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'flex-start', gap: 12 }}>
        <div>
          <div style={{ fontSize: 15, fontWeight: 800, color: '#111827' }}>You're {stepsDone} of 3 steps from better matches</div>
          <div style={{ fontSize: 13, color: '#4b5563', marginTop: 2 }}>Takes about a minute. We match every live remote job against your profile.</div>
        </div>
        <button onClick={dismiss} aria-label="Hide for now" style={{ background: 'none', border: 'none', color: '#9ca3af', fontSize: 18, cursor: 'pointer', lineHeight: 1 }}>×</button>
      </div>

      <div style={{ height: 6, background: '#E5EEF0', borderRadius: 3, margin: '12px 0' }}>
        <div style={{ width: `${(stepsDone / 3) * 100}%`, height: '100%', background: '#306770', borderRadius: 3, transition: 'width .3s' }} />
      </div>

      <ul style={{ listStyle: 'none', padding: 0, margin: '0 0 12px', display: 'grid', gap: 6 }}>
        {step(true, 'Create your account')}
        {step(!!roles.length, roles.length ? `Target role: ${roles[0]}` : 'Add the role you want')}
        {step(resume, 'Upload your resume (unlocks one-click cover letters)')}
      </ul>

      <div style={{ display: 'flex', flexWrap: 'wrap', gap: 8 }}>
        {!roles.length && (
          <form onSubmit={(e) => { e.preventDefault(); void saveRole() }} style={{ display: 'flex', gap: 8, flex: '1 1 280px' }}>
            <input
              value={role}
              onChange={(e) => setRole(e.target.value)}
              placeholder="e.g. Product Designer, Account Executive"
              aria-label="The role you want"
              style={{ flex: 1, minWidth: 0, border: '1px solid #d1d5db', borderRadius: 10, padding: '9px 12px', fontSize: 14, fontFamily: 'Manrope' }}
            />
            <button type="submit" disabled={saving || !role.trim()} style={{ background: '#306770', color: '#fff', border: 'none', borderRadius: 10, padding: '9px 16px', fontWeight: 800, fontSize: 13, cursor: 'pointer', opacity: saving || !role.trim() ? 0.6 : 1 }}>
              {saving ? 'Saving...' : 'Save role'}
            </button>
          </form>
        )}
        {!resume && (
          <>
            <input ref={fileRef} type="file" accept=".pdf,.doc,.docx" hidden onChange={(e) => void uploadResume(e.target.files?.[0] || null)} />
            <button onClick={() => fileRef.current?.click()} disabled={uploading} style={{ background: roles.length ? '#306770' : '#fff', color: roles.length ? '#fff' : '#306770', border: '1.5px solid #306770', borderRadius: 10, padding: '9px 16px', fontWeight: 800, fontSize: 13, cursor: 'pointer' }}>
              {uploading ? 'Reading your resume...' : 'Upload resume'}
            </button>
          </>
        )}
      </div>
      {message && <div style={{ marginTop: 10, fontSize: 13, color: '#306770', fontWeight: 600 }}>{message}</div>}
    </div>
  )
}
