'use strict';

/**
 * Pure input-validation and sanitising helpers used by the API routes.
 * Nothing here touches the network, the filesystem or global state, which
 * keeps every function trivially unit-testable.
 */

const { LIMITS, PLEDGES } = require('./config');

/**
 * True for real, finite numbers (rejects NaN, Infinity and numeric strings).
 * @param {unknown} v
 * @returns {boolean}
 */
const isNum = v => typeof v === 'number' && Number.isFinite(v);

/**
 * Coerce any value to a string and cut it to at most `n` characters.
 * null/undefined become an empty string.
 * @param {unknown} s
 * @param {number} n Maximum length.
 * @returns {string}
 */
const clampStr = (s, n) => String(s == null ? '' : s).slice(0, n);

/**
 * Read and validate `lat` / `lon` query parameters.
 * @param {URLSearchParams} params
 * @returns {{lat: number, lon: number}|null} Coordinates, or null when invalid.
 */
function parseCoordinates(params) {
  const lat = Number(params.get('lat'));
  const lon = Number(params.get('lon'));
  if (!isNum(lat) || !isNum(lon) || Math.abs(lat) > 90 || Math.abs(lon) > 180) return null;
  return { lat, lon };
}

/**
 * Whitelist and clamp the live-air context the browser sends with a chat
 * message. Unknown fields are dropped, strings are length-capped and numbers
 * are checked, so only well-formed values can reach the AI prompt.
 * @param {unknown} ctx Raw `context` field from the request body.
 * @returns {object} Safe context object.
 */
function sanitizeChatContext(ctx) {
  const c = ctx && typeof ctx === 'object' ? ctx : {};
  return {
    place: clampStr(c.place, LIMITS.place),
    profile: clampStr(c.profile, LIMITS.profile),
    aqi: isNum(c.aqi) ? Math.round(c.aqi) : null,
    category: clampStr(c.category, LIMITS.category),
    dominant: clampStr(c.dominant, LIMITS.dominant),
    dominantLabel: clampStr(c.dominantLabel, LIMITS.dominantLabel),
    pm2_5: isNum(c.pm2_5) ? c.pm2_5 : null,
    pm10: isNum(c.pm10) ? c.pm10 : null,
    todayHours: Array.isArray(c.todayHours)
      ? c.todayHours.filter(h => h && isNum(h.hour) && isNum(h.aqi)).slice(0, LIMITS.chatHours)
          .map(h => ({ hour: Math.round(h.hour), aqi: Math.round(h.aqi), pm2_5: isNum(h.pm2_5) ? h.pm2_5 : null }))
      : [],
    bestWindow: clampStr(c.bestWindow, LIMITS.window),
    worstWindow: clampStr(c.worstWindow, LIMITS.window),
  };
}

/**
 * Normalise chat history to the last N turns with a strict role and capped text.
 * @param {unknown} history Raw `history` field from the request body.
 * @returns {{role: 'assistant'|'user', text: string}[]}
 */
function sanitizeChatHistory(history) {
  if (!Array.isArray(history)) return [];
  return history.slice(-LIMITS.chatHistoryTurns).map(h => ({
    role: h && h.role === 'assistant' ? 'assistant' : 'user',
    text: clampStr(h && h.text, LIMITS.chatHistoryItem),
  }));
}

/**
 * Summarise the pledge store for the community wall.
 * @param {{pledges: {pledgeId: string, city: string, at: string}[]}} store
 * @returns {{total: number, counts: Object<string, number>, recent: object[]}}
 */
function summarizePledges(store) {
  const counts = {};
  for (const p of store.pledges) counts[p.pledgeId] = (counts[p.pledgeId] || 0) + 1;
  return {
    total: store.pledges.length,
    counts,
    recent: store.pledges.slice(-PLEDGES.recentShown).reverse()
      .map(p => ({ pledgeId: p.pledgeId, city: p.city, at: p.at })),
  };
}

module.exports = { isNum, clampStr, parseCoordinates, sanitizeChatContext, sanitizeChatHistory, summarizePledges };
