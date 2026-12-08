// Stremio addon protocol (no SDK). Public, read-only: /@user/manifest.json etc.
// No catalog and no poster of its own — every link shows directly on the
// original movie/series card in Stremio and Nuvio:
//   stream/movie/tt0111161.json      -> links attached to that movie
//   stream/series/tt0903747:1:2.json -> series links: "all episodes" links on
//                                       every episode, links saved with a
//                                       season + episode only on that episode
// Every card: name = the original title name (from Cinemeta at add time),
// description = the text pasted when adding the link.
// When a title has no link, a card saying "no link added in this title" is
// always shown — there is no setting to turn it off.
const crypto = require('crypto');
const L = require('./_lib');


// Stremio hands behaviorHints videoHash / videoSize / filename to subtitle addons
// (OpenSubtitles etc.) so they can find subtitles for this exact file.
const VIDEO_EXT = /\.(mkv|mp4|avi|webm|mov|m4v|ts|m2ts|wmv|flv|mpe?g)$/i;

// Same rule as when saving: a literal "\n" typed in the description is a line break.
function normDesc(v) {
  return String(v || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\\r\\n|\\n|\\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}

// The description may be several lines (emoji info lines). The file name is the line
// that ends in a video extension (emoji/symbols in front of it are dropped); else the
// name read from the video URL; else a one-line description as it is.
function pickFilename(l) {
  const lines = normDesc(l.desc).split('\n').map(x => x.trim()).filter(Boolean);
  const hit = lines.find(x => VIDEO_EXT.test(x));
  if (hit) return hit.replace(/^[^\p{L}\p{N}]+/u, '');
  if (l.fname) return String(l.fname);
  return lines.length === 1 ? lines[0] : null;
}

function toStream(l) {
  const stream = {
    name: String(l.name || 'Custom Links').trim(),
    description: normDesc(l.desc || l.title || l.url),
    url: l.url
  };
  const hints = {};
  if (Number(l.size) > 0) hints.videoSize = Number(l.size);
  if (/^[a-f0-9]{16}$/.test(String(l.hash || ''))) hints.videoHash = l.hash;
  const fn = pickFilename(l);
  if (fn) hints.filename = fn;
  if (Object.keys(hints).length) stream.behaviorHints = hints;
  return stream;
}

// Every account has a secret install key: /@name/<key>/manifest.json. Once an
// account has a key, URLs without it (or with a wrong one) are refused. Accounts
// that never opened their page yet have no key and keep working the old way.
function keyOk(user, k) {
  if (!user.key) return true;
  try { return crypto.timingSafeEqual(Buffer.from(String(user.key)), Buffer.from(String(k || ''))); }
  catch (_) { return false; }
}

function baseUrl(req) {
  const host = String(req.headers['x-forwarded-host'] || req.headers.host || '').split(',')[0].trim();
  return /^[a-z0-9.-]+(:\d+)?$/i.test(host) ? `https://${host}` : 'https://stremio-custom-links.vercel.app';
}

// The "No links found" card (tapping it opens the user's page) is turned off: titles
// without a link show nothing. Set to true to bring the card back.
const SHOW_NO_LINKS_CARD = false;

function noLinkCard(req, name) {
  return {
    name: 'No links found',
    description: 'Click here to add new links',
    externalUrl: `${baseUrl(req)}/@${name}`
  };
}

module.exports = async (req, res) => {
  if (req.method === 'OPTIONS') return L.send(res, 204, {});
  const q = req.query || Object.fromEntries(new URL(req.url, 'http://x').searchParams);
  const name = L.normName(q.u);
  const route = q.r;

  try {
    const user = await L.getUser(name);
    if (!user) return L.send(res, 404, { error: 'User not found' });
    if (!keyOk(user, q.k)) return L.send(res, 404, { error: 'Not found. This install URL is outdated or wrong: open your page and copy the current one.' });
    const links = user.links || [];

    if (route === 'manifest') {
      return L.send(res, 200, {
        id: `community.custom.links.${name}`,
        version: '5.8.2',
        name: `Custom Links @${name}`,
        description: `Your own video links attached to movies and series by @${name}.`,
        resources: [
          { name: 'stream', types: ['movie', 'series'], idPrefixes: ['tt'] }
        ],
        types: ['movie', 'series'],
        catalogs: [],
        behaviorHints: { configurable: true }
      });
    }
    if (route === 'stream') {
      // id: tt0111161 (movie) or tt0903747:1:2 (series, season 1 episode 2)
      const parts = String(q.id || '').split(':');
      const base = (parts[0] || '').toLowerCase();
      const s = /^\d+$/.test(parts[1] || '') ? Number(parts[1]) : null;
      const e = /^\d+$/.test(parts[2] || '') ? Number(parts[2]) : null;
      let streams = [];
      if (/^tt\d+$/.test(base)) {
        const mine = links.filter(l =>
          String(l.imdb || '').toLowerCase() === base &&
          // links saved for a specific episode only show on that episode
          (!l.se || (s !== null && e !== null && Number(l.se) === s && Number(l.ep) === e)));
        streams = mine.length ? mine.map(toStream) : (SHOW_NO_LINKS_CARD ? [noLinkCard(req, name)] : []);
      }
      return L.send(res, 200, { streams, cacheMaxAge: 0 });
    }
    L.send(res, 404, { error: 'Not found' });
  } catch (e) {
    L.send(res, 500, { error: e.message });
  }
};
