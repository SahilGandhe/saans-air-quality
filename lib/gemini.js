'use strict';

/**
 * Gemini (Google Generative Language API) client.
 * Free-tier key from Google AI Studio. The model receives the live AQI
 * context for the user's exact location, so answers are grounded in
 * current conditions, not generic advice.
 */

const { GEMINI } = require('./config');

/**
 * Build the Gemini system prompt from the live air context.
 * @param {object} ctx Sanitised context (place, profile, aqi, hourly data, windows).
 * @returns {string}
 */
function buildSystemInstruction(ctx) {
  const c = ctx || {};
  const lines = [
    'You are Saans, a warm, practical AI air-quality companion for Indian families and communities, built to help people through severe winter smog and urban air pollution.',
    'You give: (1) low-emission daily routine suggestions, (2) indoor air quality hacks, (3) sustainable alternatives tailored to the person\'s location and lifestyle.',
    'CRITICAL: for every suggestion, briefly explain the DIRECT IMPACT of the choice - what changes for their health, exposure, or emissions. Use the live data below.',
    'Keep answers tight: 2-5 short sentences or a compact bullet list. Plain language, no jargon. Be specific with times and numbers from the data.',
    'Never invent AQI numbers - only use the live data provided. If asked something unrelated to air quality, health in pollution, or sustainable routines, gently steer back.',
    'When outdoor air is severe, always prioritize vulnerable people (children, elderly, asthma/respiratory, pregnant).',
  ];
  if (c.place) lines.push(`USER LOCATION: ${c.place}`);
  if (c.profile) lines.push(`USER LIFESTYLE PROFILE: ${c.profile}`);
  if (c.aqi != null) {
    lines.push(`LIVE AIR DATA NOW: Indian AQI ${c.aqi} (${c.category || 'unknown category'}), dominant pollutant ${c.dominant || 'unknown'}. PM2.5 ${c.pm2_5 ?? '?'} µg/m³, PM10 ${c.pm10 ?? '?'} µg/m³.`);
  }
  if (Array.isArray(c.todayHours) && c.todayHours.length) {
    lines.push(`TODAY'S HOURLY AQI (local time): ${c.todayHours.map(h => `${h.hour}:00=${h.aqi}`).join(', ')}`);
  }
  if (c.bestWindow) lines.push(`BEST OUTDOOR WINDOW TODAY: ${c.bestWindow}`);
  if (c.worstWindow) lines.push(`WORST OUTDOOR WINDOW TODAY: ${c.worstWindow}`);
  return lines.join('\n');
}

/**
 * Request payload: capped history, the question and the grounded system prompt.
 * @param {string} message
 * @param {{role: string, text: string}[]} history
 * @param {object} context
 * @returns {object}
 */
function buildRequestBody(message, history, context) {
  const turn = (role, text) => ({ role, parts: [{ text: String(text).slice(0, GEMINI.textCapChars) }] });
  const contents = (history || []).slice(-GEMINI.historyTurns)
    .filter(h => h && h.text)
    .map(h => turn(h.role === 'assistant' ? 'model' : 'user', h.text));
  contents.push(turn('user', message));
  return {
    system_instruction: { parts: [{ text: buildSystemInstruction(context) }] },
    contents,
    generationConfig: { temperature: 0.6, maxOutputTokens: 600, topP: 0.9 },
    safetySettings: [{ category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_ONLY_HIGH' }],
  };
}

/**
 * One generateContent call with its own timeout.
 * @param {string} model
 * @param {string} key API key.
 * @param {object} body Request payload.
 * @param {number} timeoutMs
 * @returns {Promise<{text?: string, retry?: boolean}>} `text` on success,
 *   `retry` for 503/429 (worth another try), empty when this model should be skipped.
 */
async function callModel(model, key, body, timeoutMs) {
  const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
  const ctrl = new AbortController();
  const timer = setTimeout(() => ctrl.abort(), timeoutMs);
  try {
    const res = await fetch(url, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      signal: ctrl.signal,
    });
    if (!res.ok) {
      const errText = await res.text().catch(() => '');
      console.error('gemini upstream', model, res.status, errText.slice(0, 200));
      return { retry: res.status === 503 || res.status === 429 };
    }
    const data = await res.json();
    const parts = data && data.candidates && data.candidates[0] &&
      data.candidates[0].content && data.candidates[0].content.parts;
    return { text: parts ? parts.map(p => p.text || '').join('').trim() : '' };
  } catch (e) {
    console.error('gemini error', model, e.message);
    return {};
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Ask Gemini a question grounded in live air data.
 * Free-tier models occasionally return 503 under demand spikes, so a
 * preferred model and a lighter fallback share one time budget: a slow
 * answer feels like a hang, and the expert engine answers instantly.
 * @param {{message: string, history: {role: string, text: string}[], context: object}} args
 * @returns {Promise<string|null>} Reply text, or null when no key is set or the model is unavailable (caller falls back to the expert engine).
 */
async function askGemini({ message, history, context }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;

  const body = buildRequestBody(message, history, context);
  const chain = process.env.GEMINI_MODEL ? [process.env.GEMINI_MODEL] : GEMINI.models;
  const deadline = Date.now() + GEMINI.budgetMs;

  for (const model of chain) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining < GEMINI.minAttemptMs) return null; // not enough budget left: fall back
      const result = await callModel(model, key, body, Math.min(GEMINI.callTimeoutMs, remaining));
      if (result.text) return result.text;
      if (!result.retry) break; // other errors or empty completion: next model
      if (deadline - Date.now() < GEMINI.minRetryMs) return null;
      await new Promise(r => setTimeout(r, GEMINI.retryDelayMs));
    }
  }
  return null;
}

module.exports = { askGemini, buildSystemInstruction };
