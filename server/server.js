require("dotenv").config({ path: require("path").join(__dirname, ".env") });
const express = require("express");
const cors = require("cors");
const compression = require("compression");
const helmet = require("helmet");
const rateLimit = require("express-rate-limit");
const mongoose = require('mongoose'); // Add this import
const connectDB = require("./config/dbConn");
const path = require('path');
// Import Airtable sync scheduler
const { initScheduledSync } = require('./airtable-scheduler');
const { scheduleRecruiterCompanyPairing } = require('./services/recruiterCompanyPairingService');
const { backfillCandidateResumeFields } = require('./controllers/JobSeeker/jobSeekerController');
const syncRoutes = require('./routes/sync');

// Import schedules. Side-effect-only legacy schedules are loaded only by the
// designated scheduler leader below.
const { initJobDigestSchedule } = require('./schedules/jobDigestJob');
const { initAdminWeeklyDigest } = require('./schedules/adminWeeklyDigest');
const { initRemoteJobsImport } = require('./schedules/remoteJobsImport');
const { initCapitalWatchImport } = require('./schedules/capitalWatchImport');
const { initCapitalWatchDeadlines } = require('./schedules/capitalWatchDeadlines');
const { initSeoHealthCheck } = require('./schedules/seoHealthCheck');
const { initReengagementSchedule } = require('./schedules/reengagementJob');

const app = express();
const PORT = process.env.PORT || 8000;
const isProduction = process.env.NODE_ENV === 'production' || !!process.env.RENDER;
const runsScheduledJobs = process.env.RUN_SCHEDULED_JOBS !== 'false';

app.set('trust proxy', 1);

// An error nobody caught in an async route or job: log it instead of letting it
// stop the whole server (and every app it serves).
process.on('unhandledRejection', (reason) => {
  console.error('[server] Unhandled promise rejection:', reason?.stack || reason);
});

app.use(compression());
app.use(helmet({
  crossOriginResourcePolicy: { policy: 'cross-origin' },
  contentSecurityPolicy: false,
}));

// Connection check middleware
const checkConnection = async (req, res, next) => {
    if (mongoose.connection.readyState !== 1) {
        try {
            await mongoose.connect(process.env.DATABASE_URI);
        } catch (err) {
            return res.status(500).json({ message: 'Database connection not available' });
        }
    }
    next();
};

// Stripe webhook must receive the raw body before express.json() parses it
app.use('/stripe/webhook', express.raw({ type: 'application/json' }));
app.use('/paypal/webhook', express.raw({ type: 'application/json' }));

// Extension routes must be mounted BEFORE global CORS. Content scripts call from ATS origins
// (boards.greenhouse.io, jobs.lever.co, etc.) which are not in allowedOrigins. The global CORS
// middleware would reject their OPTIONS preflights before our route-level wildcard CORS runs.
// Moving extension routes first lets them handle their own CORS with no interference.
app.use('/extension', require('./routes/extensionRoutes'));

const defaultAllowedOrigins = [
  'https://wanderwork.io',
  'https://www.wanderwork.io',
  'https://wanderwork.onrender.com',
  'https://wanderwork-backend-server.onrender.com',
  'https://aoncreative.io',
  'https://www.aoncreative.io',
  'https://aoncreativev.onrender.com',
  // Capacitor's native WebView origins — Android serves the app from
  // https://localhost and iOS from capacitor://localhost, both with no
  // port, so they don't match the /^https?:\/\/localhost:\d+$/ dev-server
  // regex below. Without these, every API call from the native mobile
  // app gets rejected by CORS.
  'https://localhost',
  'capacitor://localhost',
];
const configuredAllowedOrigins = String(process.env.ALLOWED_ORIGINS || process.env.CORS_ORIGINS || '')
  .split(',')
  .map((origin) => origin.trim())
  .filter(Boolean);
const allowedOrigins = new Set([...defaultAllowedOrigins, ...configuredAllowedOrigins]);

app.use(cors({
  origin(origin, callback) {
    if (!origin) return callback(null, true);
    if (allowedOrigins.has(origin) || /^https?:\/\/localhost:\d+$/i.test(origin) || /^https?:\/\/127\.0\.0\.1:\d+$/i.test(origin) || /^chrome-extension:\/\//.test(origin)) {
      return callback(null, true);
    }
    return callback(new Error('Not allowed by CORS'));
  },
  allowedHeaders: ["Content-Type", "Authorization", "Accept", "x-extension-key", "x-admin-key", "x-capitalwatch-key"],
  methods: ["GET", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
}));
app.use(express.json({ limit: '25mb' }));

const authLimiter = rateLimit({
  windowMs: 15 * 60 * 1000,
  limit: 60,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many requests. Please try again later.' },
});
app.use(['/auth/login', '/auth/signup', '/auth/forgotPassword', '/auth/resetPassword', '/oauth/google', '/account-deletion/request'], authLimiter);

const apiLimiter = rateLimit({
  windowMs: 60 * 1000,
  limit: 120,
  standardHeaders: true,
  legacyHeaders: false,
  skip: (req) => req.path === '/health',
  message: { message: 'Too many requests. Please try again shortly.' },
});
app.use('/jobseeker', apiLimiter);
app.use('/recruiter', apiLimiter);

// Tight rate limit for abuse-prone unauthenticated endpoints
const claimLimiter = rateLimit({
  windowMs: 60 * 60 * 1000,
  limit: 10,
  standardHeaders: true,
  legacyHeaders: false,
  message: { message: 'Too many attempts. Please try again later.' },
});
app.use('/jobseeker/claim-weekly-token', claimLimiter);
app.use('/stripe/redeem-code', claimLimiter);

// UTF-8 Header Middleware
app.use((req, res, next) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  next();
});


// Health check (before DB middleware so Render's check always passes)
app.get('/health', (req, res) => res.json({ status: 'ok' }))

// SEO routes — sitemaps and feeds (need DB, but use their own error handling)
app.use('/', require('./routes/seoRoutes'));

// Each page names its own address as canonical so Google does not treat the
// frontend-proxied copy and this server's copy as duplicates.
const staticPage = (path, title, bodyHtml) => `<!DOCTYPE html>
<html lang="en">
<head>
<meta charset="UTF-8"/>
<meta name="viewport" content="width=device-width,initial-scale=1"/>
<title>${title} — Wander/Work</title>
<meta name="robots" content="index, follow"/>
<link rel="canonical" href="https://www.wanderwork.io${path}"/>
<style>
*{box-sizing:border-box;margin:0;padding:0}
body{font-family:system-ui,-apple-system,sans-serif;background:#f9fafb;color:#333;padding:40px 20px;line-height:1.7}
.wrap{max-width:780px;margin:0 auto;background:#fff;border-radius:16px;padding:40px 48px;box-shadow:0 4px 24px rgba(0,0,0,.07)}
h1{font-size:28px;font-weight:800;color:#306770;margin-bottom:6px}
.meta{font-size:13px;color:#888;margin-bottom:32px}
h2{font-size:17px;font-weight:700;color:#306770;margin:28px 0 8px}
p{margin-bottom:12px;font-size:14px;color:#555}
ul{margin:0 0 14px 22px;font-size:14px;color:#555}
li{margin-bottom:5px}
a{color:#306770}
.brand{font-size:13px;color:#306770;letter-spacing:3px;font-weight:700;margin-bottom:24px;display:block}
footer{margin-top:40px;padding-top:20px;border-top:1px solid #eee;font-size:12px;color:#aaa}
</style>
</head>
<body>
<div class="wrap">
<span class="brand">WANDER/WORK</span>
${bodyHtml}
<footer>&copy; 2026 Wander/Work. All rights reserved.</footer>
</div>
</body>
</html>`;

app.get('/privacy', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(staticPage('/privacy', 'Privacy Policy', `
<h1>Privacy Policy</h1>
<p class="meta">Effective Date: January 3, 2026 &nbsp;|&nbsp; Last Updated: June 14, 2026</p>

<p>Wander/Work ("we," "our," or "us") operates the Wander/Work platform, including our website, browser extension, and AI-assisted job-search tools (the "Services"). This policy explains what data we collect, how we use it, and your choices.</p>

<h2>What We Collect</h2>
<ul>
<li><strong>Profile data you provide:</strong> name, email, phone, location, LinkedIn, portfolio, GitHub, resume, and professional links.</li>
<li><strong>Account credentials:</strong> your email and hashed password (we never store plain-text passwords).</li>
<li><strong>Extension key:</strong> a unique token stored locally in your browser to authenticate extension requests.</li>
<li><strong>Usage data:</strong> pages visited, features used, and error logs to improve the service.</li>
<li><strong>Payment info:</strong> processed by Stripe or PayPal. We do not store card numbers.</li>
</ul>

<h2>What We Do Not Collect</h2>
<ul>
<li>We do not track your browsing history.</li>
<li>We do not log which job applications you visit or submit outside our platform.</li>
<li>We do not collect keystrokes, mouse movements, or behavioral telemetry.</li>
<li>We collect only what is necessary to provide the service.</li>
</ul>

<h2>How We Use Your Data</h2>
<ul>
<li>To match you with relevant job listings and generate tailored resumes and cover letters.</li>
<li>To autofill job application forms via the browser extension using your saved profile.</li>
<li>To send documents (resume, cover letter) to your email when you request them.</li>
<li>To process payments and manage your subscription.</li>
<li>To improve the platform through aggregated, anonymized analytics.</li>
</ul>

<h2>AI Features</h2>
<p>When you request a resume, cover letter, or recruiter email, we send relevant portions of your profile and the job description to OpenAI's API. This data is processed under OpenAI's API data usage policy, which prohibits using API inputs to train their models by default. We do not sell this data.</p>

<h2>We Do Not Sell Your Data</h2>
<p>We do not sell, rent, or share your personal information with third parties for advertising or marketing. We share data only with service providers (hosting, email delivery, payment processing, AI providers) who are bound by strict confidentiality obligations.</p>

<h2>Data Retention</h2>
<p>Your data is retained while your account is active. You may request deletion at any time by emailing <a href="mailto:support@wanderwork.io">support@wanderwork.io</a>. We delete active profile data within 30 days of a deletion request.</p>

<h2>Your Rights</h2>
<ul>
<li>Access, correct, or delete your personal information at any time.</li>
<li>Export your data in a portable format upon request.</li>
<li>Opt out of marketing emails via the unsubscribe link in any email.</li>
<li>California residents may submit requests under CCPA to <a href="mailto:privacy@wanderwork.io">privacy@wanderwork.io</a>.</li>
</ul>

<h2>Security</h2>
<p>We use TLS encryption in transit, bcrypt password hashing, and JWT authentication with expiration. No transmission method is 100% secure, but we follow industry-standard practices to protect your information.</p>

<h2>Contact</h2>
<p>Questions about this policy? Email us at <a href="mailto:privacy@wanderwork.io">privacy@wanderwork.io</a>, or write to Wander/Work, Inc., a subsidiary of AonCreative Corp, 433 Highland Ave NE, Atlanta, GA 30312.</p>
`));
});

app.get('/support', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(staticPage('/support', 'Support', `
<h1>Support</h1>
<p class="meta">We're here to help.</p>

<h2>Get Help</h2>
<p>For questions, issues, or feedback about Wander/Work or the Wander/Work Autofill extension, reach out to us:</p>
<ul>
<li>Email: <a href="mailto:support@wanderwork.io">support@wanderwork.io</a></li>
</ul>

<h2>Report a Bug</h2>
<p>Found something broken? Email us at <a href="mailto:support@wanderwork.io">support@wanderwork.io</a> with a description of what happened and we'll look into it promptly.</p>

<h2>Extension Issues</h2>
<ul>
<li><strong>Can't connect:</strong> Make sure you have a Pro or Premium Wander/Work account and are using the correct extension key from your Settings page.</li>
<li><strong>Autofill not working:</strong> The extension supports Greenhouse, Lever, Ashby, Workday, SmartRecruiters, Workable, and Jobvite. Other job boards may not be supported yet.</li>
<li><strong>Key not found:</strong> Log in to wanderwork.io, go to Settings, and copy your extension key from the Extension section.</li>
</ul>

<h2>Response Time</h2>
<p>We typically respond within 1 to 2 business days.</p>
`));
});

app.get('/about', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(staticPage('/about', 'About WanderWork', `
<h1>About WanderWork</h1>
<p class="meta">Remote job board and AI job search platform</p>

<h2>What We Do</h2>
<p>WanderWork helps remote job seekers find the right role and apply more effectively. We aggregate remote, work-from-home, and digital nomad-friendly jobs from verified sources, then provide AI tools to tailor resumes, generate cover letters, and find the right recruiter contact — all in one place.</p>

<h2>Who We're For</h2>
<ul>
<li>Remote job seekers who want curated listings, not a firehose</li>
<li>Digital nomads who need location-flexible, async-friendly work</li>
<li>Career changers breaking into remote work for the first time</li>
<li>Anyone who wants AI-assisted help applying, not just browsing</li>
</ul>

<h2>How Jobs Are Sourced</h2>
<p>Jobs are imported every 6 hours directly from ATS platforms: Greenhouse, Lever, Ashby, SmartRecruiters, and Workable. Remotive and The Muse fill in categories — like writing, PR, and social media marketing — that tech-company ATS boards rarely post. All jobs are verified as remote before import. Stale or low-quality listings are purged automatically.</p>

<h2>How Remote Status Is Verified</h2>
<p>Remote tags are assigned based on job content, location field values, and ATS metadata. Every job is tagged as worldwide, US-only, Europe timezone, LATAM timezone, hybrid, or async-friendly. Tags are set automatically and reviewed against content.</p>

<h2>AI Tools</h2>
<ul>
<li><strong>Resume customization:</strong> Generates a tailored resume optimized for a specific job posting's requirements and ATS keywords.</li>
<li><strong>Cover letter generation:</strong> Writes a targeted cover letter per application — not a generic template.</li>
<li><strong>Recruiter outreach:</strong> Identifies the likely hiring contact and drafts a personalized email. You review and send.</li>
<li><strong>AI job matching:</strong> Scores and ranks every job against your full profile. Powered by OpenAI embeddings.</li>
</ul>

<h2>What Makes Us Different</h2>
<p>Most job boards show you jobs. WanderWork shows you whether a job is actually travel-friendly, then helps you apply for it. Every listing includes real remote restrictions, salary transparency when available, and direct links to the original ATS posting.</p>

<h2>Data and Privacy</h2>
<p>We do not sell your data. Resume content is processed by OpenAI's API under API usage terms that prohibit training on inputs by default. We store only what is needed to provide the service. See our <a href="/privacy">Privacy Policy</a> for details.</p>

<h2>How to Report a Fake Job</h2>
<p>If you find a job that appears to be fake, misleading, or no longer active, report it to <a href="mailto:support@wanderwork.io">support@wanderwork.io</a>. We investigate and remove confirmed fake listings within 24 hours.</p>

<h2>Contact</h2>
<ul>
<li>General: <a href="mailto:support@wanderwork.io">support@wanderwork.io</a></li>
<li>Privacy: <a href="mailto:privacy@wanderwork.io">privacy@wanderwork.io</a></li>
<li>Website: <a href="https://www.wanderwork.io">wanderwork.io</a></li>
</ul>
`));
});

app.get('/terms', (req, res) => {
  res.setHeader('Content-Type', 'text/html; charset=utf-8');
  res.send(staticPage('/terms', 'Terms of Service', `
<h1>Terms of Service</h1>
<p class="meta">Last Updated: January 3, 2026</p>

<h2>1. Agreement to Terms</h2>
<p>By accessing and using Wander/Work, you accept and agree to be bound by these terms. If you do not agree, please do not use this service.</p>

<h2>2. Use License</h2>
<p>Permission is granted to use this platform for personal, non-commercial job-search purposes. You may not modify, copy for commercial use, reverse engineer, or redistribute platform materials.</p>

<h2>3. Disclaimer</h2>
<p>The materials on Wander/Work are provided "as is." Wander/Work makes no warranties, expressed or implied, including warranties of merchantability, fitness for a particular purpose, or non-infringement of intellectual property rights.</p>

<h2>4. Limitations</h2>
<p>Wander/Work shall not be liable for any damages arising from use or inability to use the platform, even if notified of the possibility of such damage.</p>

<h2>5. Accuracy of Materials</h2>
<p>Job listings and other materials may contain errors. Wander/Work does not warrant accuracy, completeness, or currency of any listing. Job availability and details are sourced from third-party ATS platforms and may change without notice.</p>

<h2>6. Links</h2>
<p>Wander/Work is not responsible for the contents of any third-party sites linked from this platform. Use of linked websites is at your own risk.</p>

<h2>7. AI-Generated Content</h2>
<p>Resumes, cover letters, and recruiter messages generated by Wander/Work's AI tools are provided as drafts for your review. You are responsible for verifying the accuracy of all AI-generated content before submitting it to employers.</p>

<h2>8. Modifications</h2>
<p>Wander/Work may revise these terms at any time without notice. Continued use of the service constitutes acceptance of the revised terms.</p>

<h2>9. Governing Law</h2>
<p>These terms are governed by the laws of California. You submit to the exclusive jurisdiction of courts in California for any disputes arising under these terms.</p>

<h2>10. Contact</h2>
<p>Questions about these terms? Email <a href="mailto:support@wanderwork.io">support@wanderwork.io</a>, or write to Wander/Work, Inc., a subsidiary of AonCreative Corp, 433 Highland Ave NE, Atlanta, GA 30312.</p>
`));
});

app.use(checkConnection);
app.use('/uploads', express.static(path.join(__dirname, 'uploads'), {
  setHeaders: (res, filePath) => {
    if (filePath.endsWith('.pdf')) {
      res.setHeader('Content-Type', 'application/pdf');
      res.setHeader('Content-Disposition', 'inline');
    } else if (filePath.endsWith('.docx')) {
      res.setHeader('Content-Type', 'application/vnd.openxmlformats-officedocument.wordprocessingml.document');
    } else if (filePath.endsWith('.doc')) {
      res.setHeader('Content-Type', 'application/msword');
    }
  }
}));

// Passport session (used by LinkedIn OAuth redirect flow)
const passport = require('passport');
const session = require('express-session');
app.use(session({
  name: 'ww.oauth.sid',
  secret: process.env.SESSION_SECRET || process.env.JWT_SECRET || require('crypto').randomBytes(64).toString('hex'),
  resave: false,
  saveUninitialized: false,
  cookie: {
    secure: isProduction,
    httpOnly: true,
    sameSite: 'lax',
    maxAge: 10 * 60 * 1000,
  }, // 10-min session for OAuth only
}));
app.use(passport.initialize());
app.use(passport.session());

// Route definitions
const routes = {
  '/users': './routes/userRoutes',
  '/auth': './routes/authenticationRoutes',
  '/stripe': './routes/stripeRoutes',
  '/paypal': './routes/paypalRoutes',
  '/jobseeker': './routes/JobSeeker/jobSeekerRoute',
  '/recruiter': './routes/JobSeeker/recruiterRoute',
  '/sync': './routes/sync',
  '/tally': './routes/tallyWebhook',
  '/oauth': './routes/oauthRoutes',
  '/capitalwatch': './routes/capitalWatchRoutes',
  '/account-deletion': './routes/accountDeletionRoutes',
  '/revenuecat': './routes/revenueCatWebhook',
  '/blog': './routes/blogRoutes',
  '/email': './routes/emailRoutes',
  '/': './routes/blogPublicRoutes',
};

// Register routes
Object.entries(routes).forEach(([path, route]) => {
  app.use(path, require(route));
});

if (runsScheduledJobs) {
  initScheduledSync();
  initJobDigestSchedule();
  initAdminWeeklyDigest();
  require('./utils/paypalPlans').schedulePaypalPlanEndings();
  if (process.env.ENABLE_RECRUITER_COMPANY_PAIRING_SCHEDULE !== 'false') {
    scheduleRecruiterCompanyPairing({
      intervalMs: Number(process.env.RECRUITER_COMPANY_PAIR_INTERVAL_MS) || undefined,
    });
  }
} else {
  console.log('[Scheduler] Disabled on this service; running in API-only mode.');
}

app.use((req, res) => {
  res.status(404).send(`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="UTF-8"/>
  <meta name="viewport" content="width=device-width,initial-scale=1"/>
  <title>Not Found | WanderWork</title>
  <meta name="robots" content="noindex"/>
  <style>body{font-family:system-ui,sans-serif;background:#f4f6f7;display:flex;align-items:center;justify-content:center;min-height:100vh;padding:20px}
  .box{background:#fff;border-radius:20px;padding:48px;text-align:center;max-width:480px;box-shadow:0 4px 24px rgba(0,0,0,.07)}
  h1{color:#306770;font-size:22px;font-weight:800;margin-bottom:12px}p{color:#6b7280;font-size:14px;margin-bottom:24px}
  a{display:inline-block;background:#306770;color:#fff;padding:12px 28px;border-radius:10px;text-decoration:none;font-weight:700;font-size:14px}</style>
</head>
<body>
<div class="box">
  <h1>WANDER/WORK</h1>
  <p>The page you requested was not found. Browse our latest remote jobs below.</p>
  <a href="${process.env.APP_URL || 'https://www.wanderwork.io'}">Browse Remote Jobs</a>
</div>
</body>
</html>`);
});

// Graceful shutdown handling
const gracefulShutdown = async () => {
  console.log('Initiating graceful shutdown...');

  if (server) {
    server.close(() => {
      console.log('HTTP server closed');
      process.exit(0);
    });
  } else {
    process.exit(0);
  }
};

process.on('SIGTERM', gracefulShutdown);
process.on('SIGINT', gracefulShutdown);

// Start server function
const startServer = async () => {
  try {
    await connectDB();
    if (runsScheduledJobs) {
      backfillCandidateResumeFields(); // fire-and-forget: extract work_experience/education from resume_text
      // The startup import already purges and re-pairs; do not run duplicate
      // full-collection passes immediately before it.
      initRemoteJobsImport();
      initCapitalWatchImport(); // weekly grant/funding-opportunity scrape
      initCapitalWatchDeadlines(); // daily deadline check (2 weeks / 1 week / final days)
      initSeoHealthCheck(); // daily sitemap/job page check, emails the owner on problems
      initReengagementSchedule(); // daily welcome-back email series (utils/reengagementEmail.js)
    }

    const server = app.listen(PORT, () => {
      console.log(`Server running on port ${PORT}`);
    });
    
    return server;
  } catch (err) {
    console.error('Failed to start server:', err);
    process.exit(1);
  }
};

// Initialize server
let server;
startServer().then(s => {
  server = s;
}).catch(err => {
  console.error('Failed to start server:', err);
  process.exit(1);
});




