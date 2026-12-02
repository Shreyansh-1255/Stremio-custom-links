// POST /api/links {name, action, ...}  — password only needed when the login
// cookie is missing; on success the server sets a 30-day HttpOnly session
// cookie, so page reloads never ask the password again until Logout clears
// it (or the cookie is gone).
// action: list | add | update | delete | probe | peek | import | key | rotate | logout
// peek {url}: quick look at a video URL (file name + size, nothing is saved); the add form
// uses it to fill in the description
// import {links:[...]}: adds links exported from this page (any account), skipping
// invalid ones and ones that already exist; returns {links, added, duplicates, invalid, overLimit}
// key: returns {key}, the secret part of the install URL (created on first use)
// rotate: makes a new key; the old install URL stops working
// probe {id}: reads the file's size, OpenSubtitles hash and name from the video
// URL with HTTP Range requests and saves them on the link (size / hash / fname),
// so the addon can send videoSize, videoHash and filename to Stremio.
// A link is attached to a movie/series found by searching Cinemeta:
//   { imdb: 'tt0111161', type: 'movie', metaName: 'The Shawshank Redemption',
//     desc: 'The.Shawshank.Redemption.1994.720p.BluRay...mkv', url: 'https://...' }
// Old records ({ id, title, url }) stay listed on the page until they are
// edited (which attaches them) or deleted.
const crypto = require('crypto');
const L = require('./_lib');
const { probe } = require('./_probe');

const MAX_LINKS = 200;
const MAX_DESC = 600;

// Descriptions can be several lines. A typed/pasted literal "\n" (backslash + n, as
// copied from another addon's JSON) becomes a real line break.
function normDesc(v) {
  return String(v || '')
    .replace(/\r\n?/g, '\n')
    .replace(/\\r\\n|\\n|\\r/g, '\n')
    .replace(/[ \t]+\n/g, '\n')
    .replace(/\n{3,}/g, '\n\n')
    .trim();
}
const IMDB_RE = /^tt\d{5,}$/;

// Cleans one link from an export file; null when it is not usable.
function cleanImported(r) {
  if (!r || typeof r !== 'object') return null;
  const imdb = String(r.imdb || '').trim().toLowerCase();
  const type = String(r.type || '').trim().toLowerCase();
  const metaName = String(r.name || r.metaName || '').trim().slice(0, 200);
  const desc = normDesc(r.desc).slice(0, MAX_DESC);
  const url = String(r.url || '').trim().slice(0, 2000);
  let poster = String(r.poster || '').trim().slice(0, 500);
  if (!IMDB_RE.test(imdb) || (type !== 'movie' && type !== 'series') || !metaName || !desc || !L.validUrl(url)) return null;
  if (poster && !L.validUrl(poster)) poster = '';
  let se = null, ep = null;
  const hasSe = r.se !== undefined && r.se !== null && r.se !== '';
  const hasEp = r.ep !== undefined && r.ep !== null && r.ep !== '';
  if (type === 'series' && (hasSe || hasEp)) {
    if (hasSe !== hasEp) return null;
    se = Math.trunc(Number(r.se)); ep = Math.trunc(Number(r.ep));
    if (!Number.isFinite(se) || !Number.isFinite(ep) || se < 1 || ep < 1 || se > 999 || ep > 999) return null;
  }
  const size = Number.isSafeInteger(Number(r.size)) && Number(r.size) > 0 ? Number(r.size) : null;
  const hash = /^[a-f0-9]{16}$/.test(String(r.hash || '')) ? String(r.hash) : null;
  const fname = r.fname ? String(r.fname).slice(0, 250) : null;
  return {
    id: crypto.randomBytes(5).toString('hex'),
    imdb, type, name: metaName, desc, url, poster, se, ep,
    size, hash, fname, perr: null, probed: null,
    added: Date.now()
  };
}

module.exports = async (req, res) => {
  if (req.method === 'OPTIONS') return L.send(res, 204, {});
  if (req.method !== 'POST') return L.send(res, 405, { error: 'Method not allowed' });

  try {
    const b = L.parseBody(req);
    const name = L.normName(b.name);
    const user = await L.getUser(name);
    if (!user) return L.send(res, 404, { error: 'User not found' });

    // --- auth: valid session cookie first, password only as fallback ---
    const cookies = L.parseCookies(req.headers.cookie);
    let token = cookies[L.COOKIE] || null;
    const sessName = await L.getSession(token);
    let authed = !!(sessName && sessName === name);

    if (!authed) {
      token = null; // cookie was missing or belonged to another account
      const password = String(b.password || '');
      if (!password) return L.send(res, 401, { error: 'Login required' }); // a probe, not a wrong attempt: don't count it
      const rl = `rl:login:${name}:${L.ipOf(req)}`;
      if (await L.hits(rl) >= 10) {
        return L.send(res, 429, { error: 'Too many wrong attempts. Try again in 15 minutes.' });
      }
      if (!L.checkPassword(password, user)) {
        await L.hit(rl, 900);
        return L.send(res, 401, { error: 'Wrong password' });
      }
      token = await L.createSession(name); // 30-day login from now on
      res.setHeader('Set-Cookie', L.sessionCookie(token));
      authed = true;
    }

    const links = user.links || [];
    const action = b.action;

    if (action === 'logout') {
      await L.deleteSession(token);
      res.setHeader('Set-Cookie', L.clearSessionCookie());
      return L.send(res, 200, { ok: true });
    }

    if (action === 'key' || action === 'rotate') {
      if (action === 'rotate' || !user.key) {
        user.key = crypto.randomBytes(16).toString('hex'); // 32 hex characters
        await L.saveUser(name, user);
      }
      return L.send(res, 200, { key: user.key });
    }

    if (action === 'list') return L.send(res, 200, links);

    if (action === 'peek') {
      const url = String(b.url || '').trim().slice(0, 2000);
      if (!L.validUrl(url)) return L.send(res, 400, { error: 'Enter a valid http(s) link' });
      if (await L.hit(`rl:probe:${name}`, 3600) > 300) return L.send(res, 429, { error: 'Too many file checks. Try again in an hour.' });
      const info = await probe(url, { headOnly: true });
      return L.send(res, 200, { size: info.size || null, fname: info.fname || null, error: info.error || null });
    }

    if (action === 'probe') {
      const item = links.find(l => l.id === b.id);
      if (!item) return L.send(res, 404, { error: 'Link not found' });
      if (await L.hit(`rl:probe:${name}`, 3600) > 300) return L.send(res, 429, { error: 'Too many file checks. Try again in an hour.' });
      const info = await probe(item.url); // slow part: never throws
      // re-read the account so links added/edited meanwhile are not overwritten
      const fresh = (await L.getUser(name)) || user;
      const cur = (fresh.links || []).find(l => l.id === b.id);
      if (cur && cur.url === item.url) {
        cur.size = info.size || null;
        cur.hash = info.hash || null;
        cur.fname = info.fname || null;
        cur.perr = info.error || null;
        cur.probed = Date.now();
        await L.saveUser(name, fresh);
      }
      return L.send(res, 200, fresh.links || []);
    }

    if (action === 'import') {
      if (!Array.isArray(b.links)) return L.send(res, 400, { error: 'No links to import' });
      const seen = new Set(links.map(l => [l.imdb, l.se, l.ep, l.url].join('|')));
      let added = 0, duplicates = 0, invalid = 0, overLimit = 0;
      for (const raw of b.links.slice(0, 1000)) {
        const rec = cleanImported(raw);
        if (!rec) { invalid++; continue; }
        const k = [rec.imdb, rec.se, rec.ep, rec.url].join('|');
        if (seen.has(k)) { duplicates++; continue; }
        if (links.length >= MAX_LINKS) { overLimit++; continue; }
        seen.add(k); links.push(rec); added++;
      }
      if (b.links.length > 1000) invalid += b.links.length - 1000;
      user.links = links;
      await L.saveUser(name, user);
      return L.send(res, 200, { links, added, duplicates, invalid, overLimit });
    }

    if (action === 'add' || action === 'update') {
      const desc = normDesc(b.desc).slice(0, MAX_DESC);
      const url = String(b.url || '').trim().slice(0, 2000);
      const imdb = String(b.imdb || '').trim().toLowerCase();
      const type = String(b.type || '').trim().toLowerCase();
      const metaName = String(b.metaName || '').trim().slice(0, 200);
      const poster = String(b.poster || '').trim().slice(0, 500);

      if (!IMDB_RE.test(imdb)) return L.send(res, 400, { error: 'Search the movie or series by name and select it first' });
      if (type !== 'movie' && type !== 'series') return L.send(res, 400, { error: 'Invalid title type' });
      if (!metaName) return L.send(res, 400, { error: 'Title name missing — search again and select it' });
      if (!desc) return L.send(res, 400, { error: 'Description is required' });
      if (!L.validUrl(url)) return L.send(res, 400, { error: 'Link must start with http:// or https://' });

      // A series link covers every episode, unless a season + episode is given.
      let se = null, ep = null;
      if (type === 'series') {
        const hasSe = b.se !== undefined && b.se !== null && b.se !== '';
        const hasEp = b.ep !== undefined && b.ep !== null && b.ep !== '';
        if (hasSe !== hasEp) return L.send(res, 400, { error: 'Season and episode are both needed for an episode-specific link' });
        if (hasSe) {
          se = Math.trunc(Number(b.se));
          ep = Math.trunc(Number(b.ep));
          if (!Number.isFinite(se) || !Number.isFinite(ep) || se < 1 || ep < 1 || se > 999 || ep > 999) {
            return L.send(res, 400, { error: 'Season and episode must be numbers from 1 to 999' });
          }
        }
      }

      const record = {
        id: action === 'add' ? crypto.randomBytes(5).toString('hex') : null,
        imdb, type, name: metaName, desc, url, poster, se, ep,
        size: null, hash: null, fname: null, perr: null, probed: null,
        added: Date.now()
      };

      if (action === 'add') {
        if (links.length >= MAX_LINKS) return L.send(res, 400, { error: `Limit of ${MAX_LINKS} links reached` });
        links.push(record);
      } else {
        const item = links.find(l => l.id === b.id);
        if (!item) return L.send(res, 404, { error: 'Link not found' });
        record.id = item.id;
        record.added = item.added;
        if (item.url === url) { // same video link: keep the file info already read
          record.size = item.size || null; record.hash = item.hash || null; record.fname = item.fname || null;
          record.perr = item.perr || null; record.probed = item.probed || null;
        }
        links[links.indexOf(item)] = record;
      }
    } else if (action === 'delete') {
      user.links = links.filter(l => l.id !== b.id);
      await L.saveUser(name, user);
      return L.send(res, 200, user.links);
    } else {
      return L.send(res, 400, { error: 'Unknown action' });
    }

    user.links = links;
    await L.saveUser(name, user);
    L.send(res, 200, links);
  } catch (e) {
    L.send(res, 500, { error: e.message });
  }
};
