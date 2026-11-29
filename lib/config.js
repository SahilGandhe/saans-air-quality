'use strict';

/**
 * Central, named configuration for the Saans server.
 * Every tunable number lives here with its unit in the name, so behaviour
 * can be reviewed (and changed) in one place instead of being scattered
 * through the request handlers.
 */

const MINUTE_MS = 60 * 1000;

/** Rate-limit window shared by all API buckets. */
const RATE_WINDOW_MS = 10 * MINUTE_MS;

/**
 * Per-IP request budgets inside RATE_WINDOW_MS.
 * `get` is shared by the read-only data routes (geocode, reverse, aqi).
 */
const RATE_LIMITS = Object.freeze({
  get: { limit: 120, bucket: 'get' },
  chat: { limit: 20, bucket: 'chat' },
  pledge: { limit: 10, bucket: 'pledge' },
});

/** Upper bound on tracked rate-limit keys before stale ones are swept. */
const MAX_RATE_BUCKETS = 5000;

/** Largest accepted JSON request body, in bytes. */
const MAX_BODY_BYTES = 32 * 1024;

/** Input length caps (characters) applied before data reaches any upstream. */
const LIMITS = Object.freeze({
  geocodeQuery: 60,
  chatMessage: 1000,
  chatHistoryItem: 1000,
  chatHistoryTurns: 10,
  chatHours: 24,
  place: 80,
  profile: 40,
  category: 20,
  dominant: 20,
  dominantLabel: 10,
  window: 40,
  pledgeId: 40,
  pledgeCity: 60,
  clientIp: 64,
});

/** Pledge wall: maximum entries retained and entries returned as "recent". */
const PLEDGES = Object.freeze({ maxStored: 10000, recentShown: 12 });

/** Pledge categories the API accepts. */
const PLEDGE_TYPES = Object.freeze([
  'no-burn', 'metro-over-car', 'carpool', 'walk-short-trips', 'plant-drive', 'no-firecrackers',
]);

/** Browser cache policy: code revalidates every load, binary assets cache 1 hour. */
const LONG_CACHE_EXTENSIONS = Object.freeze(['.woff2', '.png', '.jpg', '.webp', '.svg', '.ico', '.webmanifest']);

/** Slow-connection protection for the HTTP server, in milliseconds. */
const SERVER_TIMEOUTS = Object.freeze({ request: 30_000, headers: 10_000, keepAlive: 65_000 });

/** Gemini client: model chain, time budget (ms) and input caps. */
const GEMINI = Object.freeze({
  models: ['gemini-flash-latest', 'gemini-flash-lite-latest'],
  budgetMs: 12_000,
  callTimeoutMs: 10_000,
  minAttemptMs: 1200,
  minRetryMs: 2500,
  retryDelayMs: 800,
  historyTurns: 10,
  textCapChars: 4000,
});

module.exports = {
  RATE_WINDOW_MS,
  RATE_LIMITS,
  MAX_RATE_BUCKETS,
  MAX_BODY_BYTES,
  LIMITS,
  PLEDGES,
  PLEDGE_TYPES,
  LONG_CACHE_EXTENSIONS,
  SERVER_TIMEOUTS,
  GEMINI,
};
