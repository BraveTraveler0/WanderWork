'use strict'

// LinkedIn sign-in only gives us an internal member id ("sub"), never the
// person's public profile address. We used to save linkedin.com/in/<sub> as if it
// were one, which can open a stranger's profile (or nothing at all). Those ids are
// 10 characters with capitals; LinkedIn's own public addresses are lowercase.
const GENERATED_LINK = /^https:\/\/www\.linkedin\.com\/in\/(?=[^/]*[A-Z])[A-Za-z0-9_-]{10}$/

function isGeneratedLinkedInUrl(value) {
  return GENERATED_LINK.test(String(value || '').trim())
}

function withoutGeneratedLinkedIn(urls) {
  return (Array.isArray(urls) ? urls : []).filter((u) => !isGeneratedLinkedInUrl(u?.urlAddress))
}

module.exports = { isGeneratedLinkedInUrl, withoutGeneratedLinkedIn }
