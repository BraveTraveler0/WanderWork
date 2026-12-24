# Releasing the WanderWork Android app (Google Play)

Package: `io.wanderwork.app`. Capacitor 7, builds on Windows with Android
Studio installed (no Mac needed). The iPhone guide is `RELEASING.md`.

## What is already done in the repo

- **Release signing.** `android/app/build.gradle` signs release builds with the
  upload key named in `android/keystore.properties`, or from `CM_KEYSTORE_*`
  environment variables on Codemagic.
- **Upload key.** `android/upload-keystore.jks` was created on Darrien's PC
  (Dec 2026, RSA 4096, valid until 2054). It and `keystore.properties`
  (which holds the password) are gitignored and never committed.
  - Upload key SHA-1: `B6:72:06:CF:A5:6A:83:E8:DA:AE:C8:DB:C1:79:14:6D:19:19:98:C4`
  - Upload key SHA-256: `B7:BC:16:21:64:AB:A5:BB:73:E5:B8:28:59:C4:37:E1:57:5B:BA:6D:E3:76:BD:4E:F3:32:02:3C:CA:00:AF:6A`
- **Android 15/16 edge-to-edge.** `MainActivity.java` keeps the app clear of
  the status bar, gesture bar, camera cutout and keyboard. Tested on an
  Android 16 emulator.
- **Builds with Android Studio's own Java (21).** `android/build.gradle` pins
  every plugin to Java 17 output, so no separate JDK 17 is needed.
- **Store graphics** in `store-assets/play/` (rebuild with
  `node scripts/make-play-assets.mjs`): four 1242x2208 phone screenshots, the
  1024x500 feature graphic and the 512x512 icon.
- **Account deletion** in the app (Settings) and on the web at
  https://www.wanderwork.io/account-deletion (Play requires both).

## Back up the upload key now

Copy `android/upload-keystore.jks` **and** `android/keystore.properties` into
the team password manager (or another safe place outside this PC). If they
are lost, Google can reset the upload key, but that takes days of support
back and forth. Never email them or put them in the repo.

## One-time setup

### 1. Play Console account
- https://play.google.com/console, $25 one-time.
- Register as an **organization** (Aon Technology, needs a D-U-N-S number) if
  possible. A new **personal** account must run a closed test with at least
  12 testers who stay opted in for 14 days before it can publish to
  production. Organization accounts skip that.

### 2. Create the app
Create app > name **WanderWork**, language English (US), **App**, **Free**,
accept the declarations. Leave **Play App Signing** on (default): Google keeps
the real signing key, we only hold the upload key.

### 3. In-app products (same IDs as iOS, from `src/native-iap.ts`)
Monetize > Products:
- Subscriptions: `wanderwork_pro_monthly`, `wanderwork_premium_monthly`
  (one monthly base plan each). Suggested: $19.99 and $49.99.
- In-app products (consumable): `wanderwork_tokens_10` ($3.99),
  `wanderwork_tokens_30` ($9.99), `wanderwork_tokens_100` ($29.99).
Products can only be created after the first build is uploaded (step 6).
Created 2026-12-23 with `node scripts/play-products.mjs <service-account.json>`
(skips ones that exist). The store listing text and images were set with
`scripts/play-listing.mjs`. Needs the account payments profile first.

### 4. RevenueCat
Add an Android app (package `io.wanderwork.app`), upload a Play service
account JSON (RevenueCat's guide walks through it), import the five products
into the same Offering as iOS, and copy the **Android public API key**
(`goog_...`).

### 5. Google sign-in (optional; the button stays hidden until set)
Google Cloud Console > Credentials > Create OAuth client > **Android**:
package `io.wanderwork.app`, SHA-1 = the upload key SHA-1 above. Open the
client's **Advanced settings** and turn on **Enable custom URI scheme** (the
app signs in through `io.wanderwork.app://`). After the first upload, make a
second Android client with the **App signing key SHA-1** from Play Console >
Test and release > App integrity, because Play re-signs the app. Put the
client ID in `.env.local` as `VITE_GOOGLE_ANDROID_CLIENT_ID` and on Render as
`GOOGLE_ANDROID_CLIENT_ID`.

## Every release

```
cd WanderworkMobile
# .env.local needs: VITE_REVENUECAT_ANDROID_API_KEY=goog_xxx (and the Google ID if used)
npm ci
npm run build && npx cap sync android
cd android
set JAVA_HOME=C:\Program Files\Android\Android Studio\jbr
gradlew.bat bundleRelease -PversionCode=2 -PversionName=1.0.1
```
Raise `versionCode` by one for every upload (Play refuses a repeat). The file
to upload is `android/app/build/outputs/bundle/release/app-release.aab`.

Upload it from the command line (draft release on Internal testing) with the
Play service account the Aonverse apps use (Release manager on this app too):
```
node scripts/play-upload.mjs <path-to>/play-service-account.json io.wanderwork.app android/app/build/outputs/bundle/release/app-release.aab internal
```
Run it with only the first two arguments to just check access. Versions 1
and 2 were uploaded this way on 2026-12-23. `minSdkVersion` is 24 because
Play's automatic protection refuses bundles below Android 7.0. Play also
requires Play Billing Library 8+, which is why the app is on Capacitor 7 and
`@revenuecat/purchases-capacitor` 11 (Billing 8.0.0); RevenueCat 9 (the last
for Capacitor 6) shipped Billing 7 and Play refused it.

Upload it to **Internal testing** first, install from the Play link on a real
phone, and check: sign up, sign in, the job feed, opening a job, Apply (opens
the browser), a test purchase with a license tester account (Setup > License
testing) and Restore purchases, and account deletion. Then promote the same
build to Closed testing or Production.

## Store listing (Grow > Store presence > Main store listing)

- **App name:** WanderWork
- **Short description (80 max):** Remote jobs matched to you, checked for where you can actually work from.
- **Full description:**
  ```
  WanderWork finds remote jobs you can do from anywhere, and helps you land them.

  Every listing is checked for the details job boards bury: where you're allowed to work from, time zones, who can apply, and pay when it's shared. No more getting halfway through an application to find out it's US only.

  Tell WanderWork what you do and where you want to be, and it matches you with roles that fit. Open any job to see a clear summary, then apply on the company's own site.

  Stand out with tailored cover letters and recruiter outreach written from your profile, using tokens included with your account.

  WanderWork is free to start. Pro and Premium are monthly subscriptions that renew automatically until cancelled in Google Play.
  ```
- **App icon:** `store-assets/play/icon-512.png`
- **Feature graphic:** `store-assets/play/feature-graphic.png`
- **Phone screenshots:** `store-assets/play/phone-1.png` to `phone-4.png`, in order
- **Category:** Business. **Tags:** Job search, Productivity.
- **Contact email:** support@wanderwork.io. **Website:** https://www.wanderwork.io

## App content (Policy > App content)

- **Privacy policy:** https://www.wanderwork.io/privacy
- **App access:** "All or some functionality is restricted". Give the review
  account email and password (same account used for Apple review, with a
  filled-in profile so it has matches). Keep the password out of the repo.
- **Ads:** No ads.
- **Content rating:** questionnaire category "Utility, Productivity,
  Communication or Other". No violence, sexual content, profanity, drugs or
  gambling; no user-to-user communication or sharing; no location sharing;
  purchases of digital goods: yes. Expected rating: Everyone / PEGI 3.
- **Target audience:** 18 and over (it's a job search app).
- **News app:** No. **Government app:** No. **Financial features:** None.
  **Health:** No.
- **Data safety:**
  - Data is encrypted in transit: Yes. Users can request deletion: Yes
    (in-app Settings and https://www.wanderwork.io/account-deletion).
  - Collected, not shared with third parties for their own use:
    - Personal info: Name, Email address, Phone number (optional), Other info
      (resume, work history, target roles). Purpose: App functionality,
      Account management. Required except phone.
    - Financial info: Purchase history. Purpose: App functionality (via
      Google Play Billing and RevenueCat).
    - App activity: App interactions (jobs saved or dismissed). Purpose: App
      functionality, Analytics.
    - Files and docs: Files and docs (uploaded resume). Purpose: App
      functionality. Optional.
    - Personal info: User IDs (the account ID RevenueCat ties purchases to).
      Purpose: App functionality, Account management. Required.
    - Device or other IDs: **Required**. Purposes: App functionality, and
      Fraud prevention, security, and compliance. The RevenueCat SDK sends a
      device identifier with every purchase. Play rejected an Aonverse build
      on 2026-12-10 because this row was missing, so do not leave it out.
  - Not collected: location, contacts, photos, messages, health, advertising
    ID.
  - Third parties that process data for us (service providers, not "sharing"
    under Play's rules): RevenueCat (purchases), OpenAI/OpenRouter (writing
    cover letters from the user's resume), SendGrid (email).
- **Account deletion URL:** https://www.wanderwork.io/account-deletion
