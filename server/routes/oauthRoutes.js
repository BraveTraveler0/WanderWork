const express = require('express');
const router = express.Router();
const User = require('../models/User');
const Candidates = require('../models/JobSeeker/jobSeeker.Candidate');
const jwtUtils = require('../utils/jwtUtils');
const bcrypt = require('bcrypt');
const crypto = require('crypto');
const { sendWelcomeEmail } = require('../utils/welcomeEmail');
const { reportConversion, readAttribution } = require('../utils/marketGenius');
const { safePublicUrl, getPublicAppUrl, getPublicServerUrl } = require('../utils/publicUrls');
const appleSignIn = require('../utils/appleSignIn');
const { isGeneratedLinkedInUrl } = require('../utils/linkedinUrl');

const normalizeBaseUrl = (value, fallback = '') => String(value || fallback).trim().replace(/\/+$/, '');

const APP_URL = getPublicAppUrl();
const SERVER_URL = getPublicServerUrl();

function getRequestBaseUrl(req) {
  const host = String(req.get('host') || req.get('x-forwarded-host') || '').split(',')[0].trim();
  if (!host) return SERVER_URL;

  const forwardedProto = String(req.get('x-forwarded-proto') || '').split(',')[0].trim();
  const isLocalHost = /^localhost(?::|$)|^127\.0\.0\.1(?::|$)/i.test(host);
  const protocol = forwardedProto || (isLocalHost ? 'http' : 'https');

  return `${protocol}://${host}`.replace(/\/+$/, '');
}

function getLinkedInCallbackUrl(req) {
  const explicitCallback = safePublicUrl(process.env.LINKEDIN_CALLBACK_URL, '');
  if (explicitCallback) return explicitCallback;
  return `${SERVER_URL}/oauth/linkedin/callback`;
}

// The mobile app opens OAuth in the system browser (required by Google/Apple/
// LinkedIn policy for embedded WebViews) and can't receive an https redirect
// back into itself, so it asks for the app's custom-scheme deep link instead.
const MOBILE_DEEP_LINK_BASE = 'io.wanderwork.app://oauth-callback';

const normalizeEmail = (email) => String(email || '').trim().toLowerCase();

// The web client ID is the historical default; the iOS/Android client IDs are
// only present once the mobile app's native Google sign-in has been set up in
// Google Cloud Console (see WanderworkMobile README). Accepting all of them as
// valid audiences lets one endpoint serve both the web app and the mobile app.
const GOOGLE_AUDIENCES = [
  process.env.GOOGLE_CLIENT_ID,
  process.env.GOOGLE_IOS_CLIENT_ID,
  process.env.GOOGLE_ANDROID_CLIENT_ID,
].filter(Boolean);

async function resolveGoogleIdentity({ credential, accessToken }) {
  if (credential && GOOGLE_AUDIENCES.length) {
    const { OAuth2Client } = require('google-auth-library');
    const client = new OAuth2Client();
    const ticket = await client.verifyIdToken({ idToken: credential, audience: GOOGLE_AUDIENCES });
    const payload = ticket.getPayload();
    return {
      email: normalizeEmail(payload.email),
      name: payload.name || '',
      picture: payload.picture || '',
    };
  }

  if (accessToken) {
    const response = await fetch('https://www.googleapis.com/oauth2/v3/userinfo', {
      headers: { Authorization: `Bearer ${accessToken}` },
    });
    if (!response.ok) throw new Error('Invalid Google access token');
    const payload = await response.json();
    return {
      email: normalizeEmail(payload.email),
      name: payload.name || '',
      picture: payload.picture || '',
    };
  }

  throw new Error('Google credential is required');
}

// ── LinkedIn OAuth (manual flow, no passport) ────────────────────────────────
if (process.env.LINKEDIN_CLIENT_ID && process.env.LINKEDIN_CLIENT_SECRET) {
  // Step 1: redirect user to LinkedIn authorization page
  router.get('/linkedin', (req, res) => {
    // connect=<id> comes from "Connect LinkedIn" on a signed-in profile. It rides in
    // the state value so the callback can refuse to switch them to another account.
    const connectId = /^[0-9a-f]{24}$/i.test(String(req.query.connect || '')) ? String(req.query.connect).toLowerCase() : '';
    const state = crypto.randomBytes(16).toString('hex') + (connectId ? `.${connectId}` : '');
    const callbackUrl = getLinkedInCallbackUrl(req);
    const params = new URLSearchParams({
      response_type: 'code',
      client_id: process.env.LINKEDIN_CLIENT_ID,
      redirect_uri: callbackUrl,
      state,
      scope: 'openid profile email',
    });

    if (req.session) {
      req.session.linkedinOAuthState = state;
      req.session.linkedinOAuthPlatform = req.query.platform === 'mobile' ? 'mobile' : undefined;
      // The app passes its first-touch attribution on the way out so a new
      // LinkedIn account can still be credited to the ad or post behind it.
      req.session.signupAttribution = readAttribution({
        source: req.query.utm_source, medium: req.query.utm_medium, landing: req.query.landing,
        campaign: req.query.utm_campaign, content: req.query.utm_content,
      });
    }

    // URLSearchParams encodes spaces as +. LinkedIn's OAuth screen is more reliable
    // with %20 for scope separators, so normalize it before redirecting.
    const query = params.toString().replace(/\+/g, '%20');
    res.set('Cache-Control', 'no-store');
    res.redirect(`https://www.linkedin.com/oauth/v2/authorization?${query}`);
  });

  // Step 2: handle LinkedIn callback, exchange code for token, fetch user info
  router.get('/linkedin/callback', async (req, res) => {
    const { code, error, error_description, state } = req.query;
    const appTarget = req.session?.linkedinOAuthPlatform === 'mobile' ? MOBILE_DEEP_LINK_BASE : APP_URL;
    delete req.session?.linkedinOAuthPlatform;

    if (error) {
      if (error === 'invalid_scope' || (String(error_description || '')).toLowerCase().includes('scope')) {
        return res.redirect(`${appTarget}?error=linkedin_scope`);
      }
      return res.redirect(`${appTarget}?login=true&error=linkedin`);
    }

    if (!code) return res.redirect(`${appTarget}?login=true&error=linkedin`);
    if (req.session?.linkedinOAuthState && state !== req.session.linkedinOAuthState) {
      delete req.session.linkedinOAuthState;
      return res.redirect(`${appTarget}?login=true&error=linkedin`);
    }
    if (req.session?.linkedinOAuthState) delete req.session.linkedinOAuthState;

    try {
      const callbackUrl = getLinkedInCallbackUrl(req);
      // Exchange authorization code for access token
      const tokenRes = await fetch('https://www.linkedin.com/oauth/v2/accessToken', {
        method: 'POST',
        headers: { 'Content-Type': 'application/x-www-form-urlencoded' },
        body: new URLSearchParams({
          grant_type: 'authorization_code',
          code,
          redirect_uri: callbackUrl,
          client_id: process.env.LINKEDIN_CLIENT_ID,
          client_secret: process.env.LINKEDIN_CLIENT_SECRET,
        }),
      });

      const tokenData = await tokenRes.json();
      if (!tokenData.access_token) {
        console.error('LinkedIn token exchange failed:', tokenData);
        return res.redirect(`${appTarget}?login=true&error=linkedin`);
      }

      const accessToken = tokenData.access_token;

      // Fetch user info from OIDC endpoint
      const userInfoRes = await fetch('https://api.linkedin.com/v2/userinfo', {
        headers: { Authorization: `Bearer ${accessToken}` },
      });

      if (!userInfoRes.ok) {
        console.error('LinkedIn userinfo failed:', userInfoRes.status);
        return res.redirect(`${appTarget}?login=true&error=linkedin`);
      }

      const userInfo = await userInfoRes.json();
      const email = normalizeEmail(userInfo.email);

      if (!email) return res.redirect(`${appTarget}?login=true&error=linkedin`);

      const linkedinData = {
        firstName: userInfo.given_name || '',
        lastName: userInfo.family_name || '',
        displayName: userInfo.name || '',
        photo: userInfo.picture || '',
      };

      // Find or create User document
      let user = await User.findOne({ email });

      const connectId = String(state || '').split('.')[1] || '';
      if (connectId) {
        const profile = await Candidates.findOne({ email }, '_id').lean();
        const ownIds = [user?._id, profile?._id].filter(Boolean).map(String);
        if (!ownIds.includes(connectId)) return res.redirect(`${appTarget}?error=linkedin_mismatch`);
      }

      const isNewUser = !user;
      if (!user) {
        const randomPass = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
        user = await User.create({
          email,
          displayName: linkedinData.displayName || `${linkedinData.firstName} ${linkedinData.lastName}`.trim(),
          password: randomPass,
          verified: true,
        });
        reportConversion('signup_completed', { email, attribution: req.session?.signupAttribution, method: 'linkedin' });
      }

      if (user.active === false) {
        return res.redirect(`${appTarget}?login=true&error=linkedin`);
      }

      // Upsert Candidate document
      try {
        const existing = await Candidates.findOneAndUpdate(
          { email },
          {
            $setOnInsert: {
              email,
              firstName: linkedinData.firstName || linkedinData.displayName?.split(' ')[0] || email.split('@')[0],
              lastName: linkedinData.lastName || linkedinData.displayName?.split(' ').slice(1).join(' ') || '',
              phone: '',
              location: [],
              targetRoles: [],
              seniority: [],
              skills: [],
              urls: [],
              linkedinConnected: true,
              resume: {},
              status: 'active',
              paidUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
              tokenBalance: 20,
              recruiterContactsLeft: 10,
              recruiterContactsUpdatedAt: new Date(),
              ...(linkedinData.photo ? { profileImage: linkedinData.photo } : {}),
            },
          },
          { upsert: true, new: false }
        );

        if (!existing) {
          setImmediate(() => {
            sendWelcomeEmail({ email, firstName: linkedinData.firstName }).catch(() => {});
          });
        } else {
          const setFields = { linkedinConnected: true };
          if (!existing.firstName && linkedinData.firstName) setFields.firstName = linkedinData.firstName;
          if (!existing.lastName && linkedinData.lastName) setFields.lastName = linkedinData.lastName;
          if (!existing.profileImage && linkedinData.photo) setFields.profileImage = linkedinData.photo;
          // Remove the made-up profile link that earlier sign-ins saved.
          const badLinks = (existing.urls || []).map(u => u.urlAddress).filter(isGeneratedLinkedInUrl);
          await Candidates.updateOne({ email }, {
            $set: setFields,
            ...(badLinks.length ? { $pull: { urls: { urlAddress: { $in: badLinks } } } } : {}),
          });
        }
      } catch (e) {
        console.warn('LinkedIn candidate upsert failed:', e.message);
      }

      const token = jwtUtils.generateToken(user);
      const userData = encodeURIComponent(JSON.stringify({ ...user._doc, password: undefined }));
      // new=1 lets the app report the sign-up to analytics (GA4, Meta).
      res.redirect(`${appTarget}?token=${token}&user=${userData}&source=linkedin${isNewUser ? '&new=1' : ''}`);
    } catch (err) {
      console.error('LinkedIn OAuth error:', err);
      res.redirect(`${appTarget}?login=true&error=linkedin`);
    }
  });
} else {
  router.get('/linkedin', (req, res) => {
    res.status(503).json({ message: 'LinkedIn OAuth is not configured.' });
  });
}

// Finds or creates the WanderWork account and job-seeker profile for a verified
// Google or Apple identity, then returns what the app needs to sign in.
// existingUser: an account already matched another way (Apple's stable id).
async function completeSocialSignIn({ email, name, picture, method, attribution, existingUser = null }) {
  let user = existingUser || await User.findOne({ email });
  const isNewUser = !user;
  if (!user) {
    const randomPass = await bcrypt.hash(crypto.randomBytes(24).toString('hex'), 10);
    user = await User.create({
      email,
      displayName: name || email.split('@')[0],
      password: randomPass,
      verified: true,
    });
    reportConversion('signup_completed', { email, attribution, method });
  }

  if (user.active === false) {
    const err = new Error('Account is disabled');
    err.status = 403;
    throw err;
  }

  const profileEmail = user.email;
  const nameParts = (name || '').trim().split(' ').filter(Boolean);
  const existingCandidate = await Candidates.findOneAndUpdate(
    { email: profileEmail },
    {
      $setOnInsert: {
        email: profileEmail,
        firstName: nameParts[0] || profileEmail.split('@')[0],
        lastName: nameParts.slice(1).join(' ') || '',
        phone: '',
        location: [],
        targetRoles: [],
        seniority: [],
        skills: [],
        urls: [],
        resume: {},
        status: 'active',
        paidUntil: new Date(Date.now() + 30 * 24 * 60 * 60 * 1000),
        tokenBalance: 20,
        recruiterContactsLeft: 10,
        recruiterContactsUpdatedAt: new Date(),
        ...(picture ? { profileImage: picture } : {}),
      },
    },
    { upsert: true, new: false }
  ).catch((e) => { console.warn('Candidate upsert failed:', e.message); return null; });

  if (picture && existingCandidate && !existingCandidate.profileImage) {
    Candidates.updateOne({ email: profileEmail }, { $set: { profileImage: picture } }).catch(() => {});
  }

  if (!existingCandidate) {
    setImmediate(() => {
      sendWelcomeEmail({ email: profileEmail, firstName: nameParts[0] || profileEmail.split('@')[0] }).catch(() => {});
    });
  }

  const token = jwtUtils.generateToken(user);
  const doc = user._doc || user;
  return { user: { ...doc, password: undefined, appleRefreshToken: undefined }, token, isNewUser };
}

// ── Google token verify (used by frontend @react-oauth/google) ───────────────
router.post('/google', async (req, res) => {
  const { credential, accessToken, attribution } = req.body || {};

  try {
    if (!credential && !accessToken) return res.status(400).json({ message: 'Google credential is required' });

    const googleIdentity = await resolveGoogleIdentity({ credential, accessToken });
    if (!googleIdentity.email) return res.status(400).json({ message: 'Could not verify Google identity' });

    res.json(await completeSocialSignIn({
      email: googleIdentity.email,
      name: googleIdentity.name,
      picture: googleIdentity.picture,
      method: 'google',
      attribution,
    }));
  } catch (err) {
    if (err.status === 403) return res.status(403).json({ message: err.message });
    console.error('Google OAuth error:', err);
    if (/Invalid Google|Token used too|Wrong recipient|audience|Wrong number of segments|signature|Invalid token/i.test(String(err?.message))) {
      return res.status(401).json({ message: 'Google sign-in could not be verified. Please try again.' });
    }
    res.status(500).json({ message: 'Server Error' });
  }
});

// ── Sign in with Apple (iOS app) ─────────────────────────────────────────────
// The app sends Apple's identity token (proves who they are), the one-time
// authorization code (traded for a refresh token we revoke if they delete their
// account), and their name, which Apple only shares the first time.
router.post('/apple', async (req, res) => {
  const { identityToken, authorizationCode, givenName, familyName, attribution } = req.body || {};
  try {
    if (!identityToken) return res.status(400).json({ message: 'Apple identity token is required' });
    const apple = await appleSignIn.verifyIdentityToken(identityToken);

    // Apple's id is stable even when the person hides their email or changes it.
    const byAppleId = await User.findOne({ appleId: apple.sub });
    const email = byAppleId?.email || apple.email;
    if (!email) {
      return res.status(400).json({ message: "Apple didn't share an email address. In Settings, remove WanderWork from Sign in with Apple and try again." });
    }
    // Only link to an existing account by email when Apple has verified that email.
    if (!byAppleId && !apple.emailVerified) {
      return res.status(400).json({ message: 'Your Apple email address is not verified. Please sign in another way.' });
    }

    const name = [givenName, familyName].map((v) => String(v || '').trim()).filter(Boolean).join(' ').slice(0, 80);
    const result = await completeSocialSignIn({ email, name, method: 'apple', attribution, existingUser: byAppleId });

    const refreshToken = await appleSignIn.exchangeCode(authorizationCode);
    await User.updateOne(
      { _id: result.user._id },
      { $set: { appleId: apple.sub, ...(refreshToken ? { appleRefreshToken: refreshToken } : {}) } }
    );
    res.json(result);
  } catch (err) {
    if (err.status === 403) return res.status(403).json({ message: err.message });
    if (err.code === 11000) return res.status(409).json({ message: 'This Apple ID is already linked to another WanderWork account.' });
    if (/Invalid Apple|jwt|audience|issuer|signature/i.test(String(err?.message))) {
      return res.status(401).json({ message: 'Apple sign-in could not be verified. Please try again.' });
    }
    console.error('Apple sign-in error:', err);
    res.status(500).json({ message: 'Server Error' });
  }
});

module.exports = router;
