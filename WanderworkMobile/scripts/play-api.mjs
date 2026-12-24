// Small Google Play Developer API helper: auth with a service account JSON.
import fs from 'node:fs'
import crypto from 'node:crypto'

export async function playClient(saPath, pkg) {
  const sa = JSON.parse(fs.readFileSync(saPath, 'utf8'))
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
  const tok = (await r.json()).access_token
  if (!tok) throw new Error('auth failed')
  const base = `https://androidpublisher.googleapis.com/androidpublisher/v3/applications/${pkg}`
  const upBase = `https://androidpublisher.googleapis.com/upload/androidpublisher/v3/applications/${pkg}`
  async function call(method, url, body, contentType = 'application/json') {
    const full = url.startsWith('http') ? url : base + url
    const res = await fetch(full, {
      method,
      headers: { authorization: `Bearer ${tok}`, ...(body !== undefined ? { 'content-type': contentType } : {}) },
      body: body === undefined ? undefined : (contentType === 'application/json' ? JSON.stringify(body) : body),
    })
    const text = await res.text()
    if (!res.ok) {
      let msg = text
      try { msg = JSON.parse(text).error.message } catch {}
      throw new Error(`${res.status} ${method} ${full.replace(base, '').replace(upBase, '[upload]')}: ${msg}`)
    }
    return text ? JSON.parse(text) : {}
  }
  return { call, base, upBase }
}
