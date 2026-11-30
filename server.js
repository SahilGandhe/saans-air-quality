'use strict';

/**
 * Saans - Urban Air Quality Assistant
 * Zero-dependency Node server: static hosting + JSON API.
 * APIs proxy genuinely free, keyless public data (Open-Meteo CAMS,
 * BigDataCloud reverse geocode) and Google Gemini for the GenAI assistant.
 *
 * File layout:
 *   1. Constants and MIME table
 *   2. HTTP helpers (headers, JSON replies, body reader, rate limiter, client IP)
 *   3. Pledge store (JSON file with atomic writes)
 *   4. API routes (one small handler per endpoint)
 *   5. Static file serving
 *   6. Server bootstrap
 */

const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');
const { geocode, pincodeFor, reverseGeocode, getAirQuality } = require('./lib/aqi');
const { askGemini } = require('./lib/gemini');
const { expertReply } = require('./lib/expert');
const config = require('./lib/config');
const {
  clampStr, parseCoordinates, sanitizeChatContext, sanitizeChatHistory, summarizePledges,
} = require('./lib/validate');

// ---------------------------------------------------------------------------
// 1. Constants
// ---------------------------------------------------------------------------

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

// Code files (html/js/css) must revalidate on every load so deploys reach
// phones immediately; Last-Modified keeps revalidation cheap (304). Binary
// assets (fonts/images) are content-stable and can cache for an hour.
const LONG_CACHE = new Set(config.LONG_CACHE_EXTENSIONS);

const MSG_RATE_GET = 'Too many requests - please try again in a few minutes.';
const MSG_RATE_CHAT = 'Too many questions for now - please try again in a few minutes.';
const MSG_RATE_PLEDGE = 'Slow down - try again in a few minutes.';

// ---------------------------------------------------------------------------
// 2. HTTP helpers
// ---------------------------------------------------------------------------

/**
 * Attach the security headers (HSTS, CSP, framing, sniffing, referrer and
 * permissions policies) to every response.
 * @param {http.ServerResponse} res
 */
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

/**
 * Send a JSON response that must never be cached.
 * @param {http.ServerResponse} res
 * @param {number} status HTTP status code.
 * @param {object} obj Serialisable payload.
 */
function sendJson(res, status, obj) {
  const body = JSON.stringify(obj);
  res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8', 'Cache-Control': 'no-store' });
  res.end(body);
}

/**
 * Read a request body as UTF-8 text, aborting if it exceeds the byte cap.
 * @param {http.IncomingMessage} req
 * @param {number} [capBytes] Maximum accepted size.
 * @returns {Promise<string>}
 */
function readBody(req, capBytes = config.MAX_BODY_BYTES) {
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

/**
 * Read a request body and parse it as JSON.
 * @param {http.IncomingMessage} req
 * @returns {Promise<any>} Parsed body; rejects when empty, oversized or malformed.
 */
async function readJsonBody(req) {
  return JSON.parse(await readBody(req));
}

/**
 * Parse the JSON body, or send the 400 reply itself.
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @returns {Promise<any>} Body, or undefined when the reply was already sent.
 */
async function readJsonBodyOrReply(req, res) {
  try { return await readJsonBody(req); }
  catch { sendJson(res, 400, { error: 'invalid body' }); return undefined; }
}

// Tiny fixed-window rate limiter (per key), kept in memory.
const buckets = new Map();

/**
 * Count one hit against `key` and report whether it is still within budget.
 * @param {string} key Bucket identity, e.g. `chat:1.2.3.4`.
 * @param {number} limit Maximum hits per window.
 * @param {number} windowMs Window length in milliseconds.
 * @returns {boolean} True when the request is allowed.
 */
function rateLimit(key, limit, windowMs) {
  const now = Date.now();
  let b = buckets.get(key);
  if (!b || now - b.start > windowMs) { b = { start: now, count: 0 }; buckets.set(key, b); }
  b.count += 1;
  if (buckets.size > config.MAX_RATE_BUCKETS) { // avoid unbounded growth
    for (const [k, v] of buckets) if (now - v.start > windowMs) buckets.delete(k);
  }
  return b.count <= limit;
}

/**
 * Client IP on Railway: the edge OVERWRITES any client-supplied
 * X-Forwarded-For with [real client IP, rotating internal hop] and also sets
 * X-Real-IP. Verified live: the first hop is stable per client and immune to
 * XFF spoofing; the last hop rotates per request and must never be used.
 * @param {http.IncomingMessage} req
 * @returns {string}
 */
function clientIp(req) {
  const max = config.LIMITS.clientIp;
  const real = req.headers['x-real-ip'];
  if (typeof real === 'string' && real.trim()) return real.trim().slice(0, max);
  const fwd = req.headers['x-forwarded-for'];
  if (typeof fwd === 'string' && fwd.length) return fwd.split(',')[0].trim().slice(0, max);
  return req.socket.remoteAddress || 'unknown';
}

/**
 * Apply a named rate-limit policy to a request. When the caller is over
 * budget this sends the 429 reply itself.
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {{bucket: string, limit: number}} policy Entry from config.RATE_LIMITS.
 * @param {string} message Error text for the 429 body.
 * @returns {boolean} True when the request was rejected (handler must stop).
 */
function rejectIfRateLimited(req, res, policy, message) {
  if (rateLimit(`${policy.bucket}:${clientIp(req)}`, policy.limit, config.RATE_WINDOW_MS)) return false;
  sendJson(res, 429, { error: message });
  return true;
}

// ---------------------------------------------------------------------------
// 3. Pledge store (JSON file, atomic writes)
// ---------------------------------------------------------------------------

/**
 * Load pledges. On a fresh deploy the runtime file does not exist yet
 * (ephemeral disk), so fall back to the committed seed: the project team's
 * own pledges. Real pledges append on top and are kept until the next redeploy.
 * @returns {{pledges: object[]}}
 */
function loadPledges() {
  try { return JSON.parse(fs.readFileSync(PLEDGES_FILE, 'utf8')); }
  catch {
    try { return JSON.parse(fs.readFileSync(PLEDGES_SEED_FILE, 'utf8')); }
    catch { return { pledges: [] }; }
  }
}

/**
 * Persist the pledge store atomically (write temp file, then rename).
 * @param {{pledges: object[]}} store
 */
function savePledges(store) {
  fs.mkdirSync(DATA_DIR, { recursive: true });
  const tmp = PLEDGES_FILE + '.tmp';
  fs.writeFileSync(tmp, JSON.stringify(store));
  fs.renameSync(tmp, PLEDGES_FILE);
}

// ---------------------------------------------------------------------------
// 4. API routes, keyed as "METHOD /path"
// ---------------------------------------------------------------------------

/** Liveness probe: also reports which answer engine is active. */
async function handleHealth(req, res) {
  sendJson(res, 200, { ok: true, service: 'saans', time: new Date().toISOString(), ai: process.env.GEMINI_API_KEY ? 'gemini' : 'expert-fallback' });
}

/** City search, India only (filtering happens in lib/aqi). */
async function handleGeocode(req, res, url) {
  if (rejectIfRateLimited(req, res, config.RATE_LIMITS.get, MSG_RATE_GET)) return;
  const q = clampStr(url.searchParams.get('q'), config.LIMITS.geocodeQuery).trim();
  if (q.length < 2) return sendJson(res, 400, { error: 'query too short' });
  const found = await geocode(q);
  sendJson(res, 200, found);
}

/** Pincode for a point; empty string when the source has none. */
async function handlePincode(req, res, url) {
  if (rejectIfRateLimited(req, res, config.RATE_LIMITS.get, MSG_RATE_GET)) return;
  const coords = parseCoordinates(url.searchParams);
  if (!coords) return sendJson(res, 400, { error: 'invalid coordinates' });
  sendJson(res, 200, { pincode: await pincodeFor(coords.lat, coords.lon) });
}

/** Reverse geocode a GPS fix into a place name. */
async function handleReverse(req, res, url) {
  if (rejectIfRateLimited(req, res, config.RATE_LIMITS.get, MSG_RATE_GET)) return;
  const coords = parseCoordinates(url.searchParams);
  if (!coords) return sendJson(res, 400, { error: 'invalid coordinates' });
  const place = await reverseGeocode(coords.lat, coords.lon);
  sendJson(res, 200, place);
}

/** Live pollutants, CPCB AQI, hourly and daily series for a location. */
async function handleAqi(req, res, url) {
  if (rejectIfRateLimited(req, res, config.RATE_LIMITS.get, MSG_RATE_GET)) return;
  const coords = parseCoordinates(url.searchParams);
  if (!coords) return sendJson(res, 400, { error: 'invalid coordinates' });
  const data = await getAirQuality(coords.lat, coords.lon);
  sendJson(res, 200, data);
}

/** Ask Saans: Gemini first, deterministic expert engine as the fallback. */
async function handleChat(req, res) {
  if (rejectIfRateLimited(req, res, config.RATE_LIMITS.chat, MSG_RATE_CHAT)) return;
  const body = await readJsonBodyOrReply(req, res);
  if (body === undefined) return;
  const message = clampStr(body.message, config.LIMITS.chatMessage).trim();
  if (!message) return sendJson(res, 400, { error: 'empty message' });

  const safeCtx = sanitizeChatContext(body.context);
  const history = sanitizeChatHistory(body.history);

  const ai = await askGemini({ message, history, context: safeCtx });
  if (ai) return sendJson(res, 200, { reply: ai, engine: 'gemini' });
  sendJson(res, 200, expertReply(message, safeCtx));
}

/** Community pledge wall totals and the most recent pledges. */
async function handlePledges(req, res) {
  sendJson(res, 200, summarizePledges(loadPledges()));
}

/** Record one pledge (validated type, sanitised city). */
async function handlePledge(req, res) {
  if (rejectIfRateLimited(req, res, config.RATE_LIMITS.pledge, MSG_RATE_PLEDGE)) return;
  const body = await readJsonBodyOrReply(req, res);
  if (body === undefined) return;
  const pledgeId = clampStr(body.pledgeId, config.LIMITS.pledgeId);
  if (!config.PLEDGE_TYPES.includes(pledgeId)) return sendJson(res, 400, { error: 'unknown pledge' });
  const store = loadPledges();
  const entry = {
    id: crypto.randomUUID(),
    pledgeId,
    city: clampStr(body.city, config.LIMITS.pledgeCity).replace(/[<>&"']/g, ''),
    at: new Date().toISOString(),
  };
  store.pledges.push(entry);
  if (store.pledges.length > config.PLEDGES.maxStored) store.pledges = store.pledges.slice(-config.PLEDGES.maxStored);
  savePledges(store);
  sendJson(res, 201, { ok: true });
}

const routes = {
  'GET /api/health': handleHealth,
  'GET /api/geocode': handleGeocode,
  'GET /api/reverse': handleReverse,
  'GET /api/pincode': handlePincode,
  'GET /api/aqi': handleAqi,
  'POST /api/chat': handleChat,
  'GET /api/pledges': handlePledges,
  'POST /api/pledge': handlePledge,
};

// ---------------------------------------------------------------------------
// 5. Static file serving
// ---------------------------------------------------------------------------

/** Plain-text 404 reply. */
function sendNotFound(res) {
  res.writeHead(404);
  res.end('not found');
}

/**
 * Cache-Control value for a file extension.
 * @param {string} ext Lower-case extension including the dot.
 * @returns {string}
 */
function cacheControl(ext) {
  return LONG_CACHE.has(ext) ? 'public, max-age=3600' : 'no-cache';
}

/**
 * Serve a file from /public with path-traversal protection, conditional
 * requests (304) and an SPA fallback to index.html for extension-less paths.
 * @param {http.IncomingMessage} req
 * @param {http.ServerResponse} res
 * @param {string} pathname URL path.
 */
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
          if (e2) return sendNotFound(res);
          res.writeHead(200, { 'Content-Type': MIME['.html'], 'Cache-Control': 'no-cache' });
          res.end(html);
        });
      }
      return sendNotFound(res);
    }
    const ext = path.extname(abs).toLowerCase();
    const lastMod = st.mtime.toUTCString();
    const ims = req.headers['if-modified-since'];
    if (ims && new Date(ims).getTime() >= Math.floor(st.mtime.getTime() / 1000) * 1000) {
      res.writeHead(304, { 'Cache-Control': cacheControl(ext), 'Last-Modified': lastMod });
      return res.end();
    }
    fs.readFile(abs, (err, data) => {
      if (err) return sendNotFound(res);
      res.writeHead(200, {
        'Content-Type': MIME[ext] || 'application/octet-stream',
        'Cache-Control': cacheControl(ext),
        'Last-Modified': lastMod,
      });
      res.end(data);
    });
  });
}

// ---------------------------------------------------------------------------
// 6. Server bootstrap
// ---------------------------------------------------------------------------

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
server.requestTimeout = config.SERVER_TIMEOUTS.request;
server.headersTimeout = config.SERVER_TIMEOUTS.headers;
server.keepAliveTimeout = config.SERVER_TIMEOUTS.keepAlive;

if (require.main === module) {
  server.listen(PORT, () => console.log(`Saans listening on :${PORT}`));
}
module.exports = { server, rateLimit };
