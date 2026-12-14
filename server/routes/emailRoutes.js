'use strict'

// One-click unsubscribe from WanderWork emails. GET is the link in the email
// footer; POST is what Gmail and Apple Mail send for their built-in
// "Unsubscribe" button (List-Unsubscribe-Post). Neither needs a sign-in.

const express = require('express')
const User = require('../models/User')
const { verifyUnsubscribe } = require('../utils/emailLinks')
const { SITE_URL } = require('../utils/siteUrl')

const router = express.Router()

const LABEL = {
  digest: 'the weekly job matches email',
  product: 'tips and reminder emails',
  all: 'all WanderWork emails except account and security notices',
}

async function apply(email, kind) {
  const set = {}
  if (kind === 'digest' || kind === 'all') set['notifications.weeklyDigest'] = false
  if (kind === 'product' || kind === 'all') set['notifications.productEmails'] = false
  await User.collection.updateOne({ email }, { $set: set })
}

const page = (body) => `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"/><meta name="viewport" content="width=device-width,initial-scale=1"/>
<meta name="robots" content="noindex"/><title>Email preferences | WanderWork</title>
<style>body{font-family:Manrope,system-ui,sans-serif;background:#f4f6f7;display:flex;align-items:center;justify-content:center;min-height:100vh;margin:0;padding:20px}
.box{background:#fff;border-radius:20px;padding:40px;text-align:center;max-width:460px;box-shadow:0 4px 24px rgba(0,0,0,.07)}
h1{color:#306770;font-size:20px;margin:0 0 12px}p{color:#4b5563;font-size:14px;line-height:1.6;margin:0 0 20px}
a{display:inline-block;background:#306770;color:#fff;padding:12px 26px;border-radius:10px;text-decoration:none;font-weight:700;font-size:14px}</style></head>
<body><div class="box">${body}</div></body></html>`

router.get('/unsubscribe', async (req, res) => {
  const { e, k, s } = req.query
  const email = verifyUnsubscribe(e, k, s)
  if (!email) return res.status(400).send(page('<h1>Link not valid</h1><p>This unsubscribe link is broken or expired. Reply to any of our emails with "unsubscribe" and we will take care of it.</p>'))
  try {
    await apply(email, k)
    res.send(page(`<h1>You're unsubscribed</h1><p>You will no longer get ${LABEL[k]}. You can turn emails back on any time in Settings.</p><a href="${SITE_URL}">Back to WanderWork</a>`))
  } catch (err) {
    console.error('[email] unsubscribe failed:', err.message)
    res.status(500).send(page('<h1>Something went wrong</h1><p>Please try the link again in a minute.</p>'))
  }
})

router.post('/unsubscribe', express.urlencoded({ extended: false }), async (req, res) => {
  const { e, k, s } = req.query
  const email = verifyUnsubscribe(e, k, s)
  if (!email) return res.status(400).send('invalid')
  try { await apply(email, k); res.send('ok') } catch { res.status(500).send('error') }
})

module.exports = router
