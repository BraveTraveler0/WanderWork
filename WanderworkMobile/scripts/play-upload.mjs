// Usage: node play-upload.mjs <service-account.json> <package> [aab] [track]
// Without an aab: opens and deletes an edit (access check only).
// With an aab: uploads it, puts it on the track as a draft release, commits.
import fs from 'node:fs'
import crypto from 'node:crypto'

const [saPath, pkg, aab, track = 'internal'] = process.argv.slice(2)
const sa = JSON.parse(fs.readFileSync(saPath, 'utf8'))

async function token() {
  const now = Math.floor(Date.now() / 1000)
  const b64 = (o) => Buffer.from(JSON.stringify(o)).toString('base64url')
  const unsigned = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({
    iss: sa.client_email, scope: 'https://www.googleapis.com/auth/androidpublisher',
    aud: 'https://oauth2.googleapis.com/token', iat: now, exp: now + 3600,
  })}`
  const sig = crypto.sign('RSA-SHA256', Buffer.from(unsigned), sa.private_key).toString('base64url')
  const r = await fetch('https://oauth2.googleapis.com/token', {
    method: 'POST', headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ grant_type: 'urn:ietf:params:oauth:grant-type:jwt-bearer', assertion: `${unsigned}.${sig}` }),
  })
  const j = await r.json()
  if (!j.access_token) throw new Error('auth failed: ' + JSON.stringify(j))
  return j.access_token
}

const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${pkg}`
const t = await token()
const H = { authorization: `Bearer ${t}` }
async function call(url, opts = {}) {
  const r = await fetch(url, { ...opts, headers: { ...H, ...(opts.headers || {}) } })
  const text = await r.text()
  if (!r.ok) throw new Error(`${r.status} ${url.replace(base, '')}: ${text.slice(0, 600)}`)
  return text ? JSON.parse(text) : {}
}

const edit = await call(`${base}/edits`, { method: 'POST' })
console.log('edit opened', edit.id)
if (!aab) {
  await call(`${base}/edits/${edit.id}`, { method: 'DELETE' })
  console.log('access OK, edit discarded')
  process.exit(0)
}
const up = await call(`https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${pkg}/edits/${edit.id}/bundles?uploadType=media`, {
  method: 'POST', headers: { 'content-type': 'application/octet-stream' }, body: fs.readFileSync(aab),
})
console.log('uploaded versionCode', up.versionCode)
await call(`${base}/edits/${edit.id}/tracks/${track}`, {
  method: 'PUT', headers: { 'content-type': 'application/json' },
  body: JSON.stringify({ track, releases: [{ name: String(up.versionCode), versionCodes: [String(up.versionCode)], status: 'draft' }] }),
})
console.log('track set', track)
const done = await call(`${base}/edits/${edit.id}:commit`, { method: 'POST' })
console.log('committed', done.id)
