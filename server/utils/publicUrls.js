const LOCAL_URL_RE = /^https?:\/\/(?:localhost|127\.0\.0\.1)(?::\d+)?(?:\/|$)/i;

function normalizeBaseUrl(value) {
  return String(value || '').trim().replace(/\/+$/, '');
}

function safePublicUrl(values, fallback) {
  const urls = Array.isArray(values) ? values : [values];
  for (const value of urls) {
    const url = normalizeBaseUrl(value);
    if (!url) continue;
    if (LOCAL_URL_RE.test(url)) continue;
    return url;
  }
  return normalizeBaseUrl(fallback);
}

function getPublicAppUrl() {
  // The site lives on www; the bare domain only redirects there. Upgrade a bare
  // APP_URL so emails and links never send people (or Google) through a redirect.
  return safePublicUrl(process.env.APP_URL, 'https://www.wanderwork.io')
    .replace(/^https?:\/\/wanderwork\.io(?=\/|$)/i, 'https://www.wanderwork.io');
}

function getPublicServerUrl() {
  return safePublicUrl(
    [process.env.PUBLIC_SERVER_URL, process.env.SERVER_URL],
    'https://wanderwork-backend-server.onrender.com'
  );
}

// The Capital Watch dashboard is hosted on the AonCreative site, not wanderwork.io.
function getCapitalWatchUrl() {
  return safePublicUrl(process.env.CAPITAL_WATCH_URL, 'https://aoncreative.io/capitalwatch');
}

module.exports = {
  safePublicUrl,
  getCapitalWatchUrl,
  getPublicAppUrl,
  getPublicServerUrl,
};
