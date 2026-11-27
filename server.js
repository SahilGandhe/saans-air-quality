'use strict';

/**
 * Saans - Urban Air Quality Assistant
 * Zero-dependency Node server: static hosting + JSON API.
 * APIs proxy genuinely free, keyless public data (Open-Meteo CAMS,
 * BigDataCloud reverse geocode) and Google Gemini for the GenAI assistant.
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { geocode, reverseGeocode, getAirQuality } = require('./lib/aqi');
const { askGemini } = require('./lib/gemini');
const { expertReply } = require('./lib/expert');

const PORT = process.env.PORT || 3000;
const PUBLIC_DIR = path.join(__dirname, 'public');
const DATA_DIR = path.join(__dirname, 'data');
const PLEDGES_FILE = path.join(DATA_DIR, 'pledges.json');
const PLEDGES_SEED_FILE = path.join(DATA_DIR, 'pledges.seed.json');

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.webmanifest': 'application/manifest+json',
};

function securityHeaders(res) {
  res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
  res.setHeader('X-Content-Type-Options', 'nosniff');
  res.setHeader('X-Frame-Options', 'DENY');
  res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
  res.setHeader('Permissions-Policy', 'geolocation=(self), camera=(), microphone=()');
  // style-src keeps 'unsafe-inline' because the AQI theme sets CSS variables
  // via el.style; script-src stays strict 'self' (no inline scripts, no eval).
  res.setHeader('Content-Security-Policy',
    "default-src 'self'; img-src 'self' data:; style-src 'self' 'unsafe-inline'; script-src 'self'; connect-src 'self'; font-src 'self'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; object-src 'none'");
}

function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

function readBody(req, capBytes = 32 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', c => {
      size += c.length;
      if (size > capBytes) { reject(new Error('payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

// --- tiny fixed-window rate limiter (per IP) ---
const buckets = new Map();
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now - b.start > windowMs) { b = { start: now, count: 0 }; buckets.set(key, b); }
  b.count += 1;
  if (buckets.size > 5000) { // avoid unbounded growth
    for (const [k, v] of buckets) if (now - v.start > windowMs) buckets.delete(k);
  }
  return b.count <= limit;
}

const isNum = v => typeof v === 'number' && Number.isFinite(v);
const clampStr = (s, n) => String(s == null ? '' : s).slice(0, n);

// Client IP: Railway's edge proxy APPENDS the true client IP as the last
// X-Forwarded-For hop. Earlier hops are client-controlled and spoofable, so
// never trust the first hop for rate limiting.
function clientIp(req) {
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) {
    const hops = fwd.split(',').map(h => h.trim()).filter(Boolean);
    if (hops.length) return hops[hops.length - 1].slice(0, 64);
  }
  return req.socket.remoteAddress || 'unknown';
}

// --- pledges store (JSON file, atomic writes) ---
// On a fresh deploy the runtime file does not exist yet (ephemeral disk), so
// fall back to the committed seed: the project team's own pledges. Real
// pledges append on top and are kept until the next redeploy.
function loadPledges() {
  try { return JSON.parse(fs.readFileSync(PLEDGES_FILE, 'utf8')); }
  catch {
    try { return JSON.parse(fs.readFileSync(PLEDGES_SEED_FILE, 'utf8')); }
    catch { return { pledges: [] }; }
  }
}
function savePledges(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = PLEDGES_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(store));
  fs.renameSync(tmp, PLEDGES_FILE);
}

const PLEDGE_TYPES = ['no-burn', 'metro-over-car', 'carpool', 'walk-short-trips', 'plant-drive', 'no-firecrackers'];

const routes = {
  async 'GET /api/health'(req, res) {
    // TEMP DEBUG: hashed ip-derivation probe (removed after rate-limit fix)
    const fwd = req.headers['x-forwarded-for'];
    const hash = crypto.createHash('sha256').update(clientIp(req)).digest('hex').slice(0, 10);
    sendJson(res, 200, { ok: true, service: 'saans', time: new Date().toISOString(), ai: process.env.GEMINI_API_KEY ? 'gemini' : 'expert-fallback',
      dbg: {
        hopHashes: typeof fwd === 'string' ? fwd.split(',').map(h => crypto.createHash('sha256').update(h.trim()).digest('hex').slice(0, 10)) : [],
        headerKeys: Object.keys(req.headers).sort(),
      } });
  },

  async 'GET /api/geocode'(req, res, url) {
    if (!rateLimit(`get:${clientIp(req)}`, 120, 10 * 60 * 1000)) {
      return sendJson(res, 429, { error: 'Too many requests - please try again in a few minutes.' });
    }
    const q = clampStr(url.searchParams.get('q'), 60).trim();
    if (q.length < 2) return sendJson(res, 400, { error: 'query too short' });
    const results = await geocode(q);
    sendJson(res, 200, { results });
  },

  async 'GET /api/reverse'(req, res, url) {
    if (!rateLimit(`get:${clientIp(req)}`, 120, 10 * 60 * 1000)) {
      return sendJson(res, 429, { error: 'Too many requests - please try again in a few minutes.' });
    }
    const lat = Number(url.searchParams.get('lat'));
    const lon = Number(url.searchParams.get('lon'));
    if (!isNum(lat) || !isNum(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      return sendJson(res, 400, { error: 'invalid coordinates' });
    }
    const place = await reverseGeocode(lat, lon);
    sendJson(res, 200, place);
  },

  async 'GET /api/aqi'(req, res, url) {
    if (!rateLimit(`get:${clientIp(req)}`, 120, 10 * 60 * 1000)) {
      return sendJson(res, 429, { error: 'Too many requests - please try again in a few minutes.' });
    }
    const lat = Number(url.searchParams.get('lat'));
    const lon = Number(url.searchParams.get('lon'));
    if (!isNum(lat) || !isNum(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) {
      return sendJson(res, 400, { error: 'invalid coordinates' });
    }
    const data = await getAirQuality(lat, lon);
    sendJson(res, 200, data);
  },

  async 'POST /api/chat'(req, res) {
    if (!rateLimit(`chat:${clientIp(req)}`, 20, 10 * 60 * 1000)) {
      return sendJson(res, 429, { error: 'Too many questions for now - please try again in a few minutes.' });
    }
    let body;
    try { body = JSON.parse(await readBody(req)); }
    catch { return sendJson(res, 400, { error: 'invalid body' }); }
    const message = clampStr(body.message, 1000).trim();
    if (!message) return sendJson(res, 400, { error: 'empty message' });

    const ctx = body.context && typeof body.context === 'object' ? body.context : {};
    const safeCtx = {
      place: clampStr(ctx.place, 80),
      profile: clampStr(ctx.profile, 40),
      aqi: isNum(ctx.aqi) ? Math.round(ctx.aqi) : null,
      category: clampStr(ctx.category, 20),
      dominant: clampStr(ctx.dominant, 20),
      dominantLabel: clampStr(ctx.dominantLabel, 10),
      pm2_5: isNum(ctx.pm2_5) ? ctx.pm2_5 : null,
      pm10: isNum(ctx.pm10) ? ctx.pm10 : null,
      todayHours: Array.isArray(ctx.todayHours)
        ? ctx.todayHours.filter(h => h && isNum(h.hour) && isNum(h.aqi)).slice(0, 24)
            .map(h => ({ hour: Math.round(h.hour), aqi: Math.round(h.aqi), pm2_5: isNum(h.pm2_5) ? h.pm2_5 : null }))
        : [],
      bestWindow: clampStr(ctx.bestWindow, 40),
      worstWindow: clampStr(ctx.worstWindow, 40),
    };
    const history = Array.isArray(body.history)
      ? body.history.slice(-10).map(h => ({ role: h && h.role === 'assistant' ? 'assistant' : 'user', text: clampStr(h && h.text, 1000) }))
      : [];

    const ai = await askGemini({ message, history, context: safeCtx });
    if (ai) return sendJson(res, 200, { reply: ai, engine: 'gemini' });
    const fallback = expertReply(message, safeCtx);
    sendJson(res, 200, fallback);
  },

  async 'GET /api/pledges'(req, res) {
    const store = loadPledges();
    const counts = {};
    for (const p of store.pledges) counts[p.pledgeId] = (counts[p.pledgeId] || 0) + 1;
    sendJson(res, 200, {
      total: store.pledges.length,
      counts,
      recent: store.pledges.slice(-12).reverse().map(p => ({ pledgeId: p.pledgeId, city: p.city, at: p.at })),
    });
  },

  async 'POST /api/pledge'(req, res) {
    if (!rateLimit(`pledge:${clientIp(req)}`, 10, 10 * 60 * 1000)) {
      return sendJson(res, 429, { error: 'Slow down - try again in a few minutes.' });
    }
    let body;
    try { body = JSON.parse(await readBody(req)); }
    catch { return sendJson(res, 400, { error: 'invalid body' }); }
    const pledgeId = clampStr(body.pledgeId, 40);
    if (!PLEDGE_TYPES.includes(pledgeId)) return sendJson(res, 400, { error: 'unknown pledge' });
    const store = loadPledges();
    const entry = {
      id: crypto.randomUUID(),
      pledgeId,
      city: clampStr(body.city, 60).replace(/[<>&"']/g, ''),
      at: new Date().toISOString(),
    };
    store.pledges.push(entry);
    if (store.pledges.length > 10000) store.pledges = store.pledges.slice(-10000);
    savePledges(store);
    sendJson(res, 201, { ok: true });
  },
};

// Code files (html/js/css) must revalidate on every load so deploys reach
// phones immediately; Last-Modified keeps revalidation cheap (304). Binary
// assets (fonts/images) are content-stable and can cache for an hour.
const LONG_CACHE = new Set(['.woff2', '.png', '.jpg', '.webp', '.svg', '.ico', '.webmanifest']);
function cacheControl(ext) {
  return LONG_CACHE.has(ext) ? 'public, max-age=3600' : 'no-cache';
}

function serveStatic(req, res, pathname) {
  let filePath = pathname === '/' ? '/index.html' : pathname;
  filePath = path.normalize(filePath).replace(/^(\.\.[/\\])+/, '');
  const abs = path.join(PUBLIC_DIR, filePath);
  if (!abs.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('forbidden'); }
  fs.stat(abs, (stErr, st) => {
    if (stErr || !st.isFile()) {
      // SPA fallback: unknown non-file paths render the app shell
      if (!path.extname(abs)) {
        return fs.readFile(path.join(PUBLIC_DIR, 'index.html'), (e2, html) => {
          if (e2) { res.writeHead(404); return res.end('not found'); }
          res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
          res.end(html);
        });
      }
      res.writeHead(404); return res.end('not found');
    }
    const ext = path.extname(abs).toLowerCase();
    const lastMod = st.mtime.toUTCString();
    const ims = req.headers['if-modified-since'];
    if (ims && new Date(ims).getTime() >= Math.floor(st.mtime.getTime() / 1000) * 1000) {
      res.writeHead(304, { 'Cache-Control': cacheControl(ext), 'Last-Modified': lastMod });
      return res.end();
    }
    fs.readFile(abs, (err, data) => {
      if (err) { res.writeHead(404); return res.end('not found'); }
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': cacheControl(ext),
        'Last-Modified': lastMod,
      });
      res.end(data);
    });
  });
}

const server = http.createServer(async (req, res) => {
  securityHeaders(res);
  const url = new URL(req.url, `http://${req.headers.host || 'localhost'}`);
  const key = `${req.method} ${url.pathname}`;
  try {
    if (routes[key]) return await routes[key](req, res, url);
    if (req.method === 'GET') return serveStatic(req, res, url.pathname);
    sendJson(res, 405, { error: 'method not allowed' });
  } catch (e) {
    console.error('route error', key, e.message);
    if (!res.headersSent) sendJson(res, 502, { error: 'Upstream data hiccup - please retry in a moment.' });
  }
});

// Slow-connection abuse protection: drop requests that stall.
server.requestTimeout = 30_000;
server.headersTimeout = 10_000;
server.keepAliveTimeout = 65_000;

if (require.main === module) {
  server.listen(PORT, () => console.log(`Saans listening on :${PORT}`));
}
module.exports = { server, rateLimit };
