'use strict';

/**
 * Gemini (Google Generative Language API) client.
 * Free-tier key from Google AI Studio. The model receives the live AQI
 * context for the user's exact location, so answers are grounded in
 * current conditions, not generic advice.
 */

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
 * Ask Gemini a question grounded in live air data.
 * Tries the model chain within a shared 12 s budget.
 * @param {{message: string, history: {role: string, text: string}[], context: object}} args
 * @returns {Promise<string|null>} Reply text, or null when no key is set or the model is unavailable (caller falls back to the expert engine).
 */
async function askGemini({ message, history, context }) {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;

  const contents = [];
  for (const h of (history || []).slice(-10)) {
    if (!h || !h.text) continue;
    contents.push({ role: h.role === 'assistant' ? 'model' : 'user', parts: [{ text: String(h.text).slice(0, 4000) }] });
  }
  contents.push({ role: 'user', parts: [{ text: String(message).slice(0, 4000) }] });

  const body = {
    system_instruction: { parts: [{ text: buildSystemInstruction(context) }] },
    contents,
    generationConfig: { temperature: 0.6, maxOutputTokens: 600, topP: 0.9 },
    safetySettings: [
      { category: 'HARM_CATEGORY_DANGEROUS_CONTENT', threshold: 'BLOCK_ONLY_HIGH' },
    ],
  };

  // Model chain: preferred model first, lighter fallback behind it.
  // Free-tier models occasionally return 503 under demand spikes. The whole
  // chain shares a 12s budget: a slow answer feels like a hang, and the
  // built-in expert engine answers instantly, so we never exceed it.
  const chain = process.env.GEMINI_MODEL
    ? [process.env.GEMINI_MODEL]
    : ['gemini-flash-latest', 'gemini-flash-lite-latest'];

  const deadline = Date.now() + 12000;
  for (const model of chain) {
    for (let attempt = 0; attempt < 2; attempt++) {
      const remaining = deadline - Date.now();
      if (remaining < 1200) return null; // not enough budget left: fall back
      const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${key}`;
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), Math.min(10000, remaining));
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
          if (res.status === 503 || res.status === 429) {
            if (deadline - Date.now() < 2500) return null;
            await new Promise(r => setTimeout(r, 800));
            continue; // quick retry, then next model in chain
          }
          break; // other errors: skip to next model
        }
        const data = await res.json();
        const text = data && data.candidates && data.candidates[0] &&
          data.candidates[0].content && data.candidates[0].content.parts &&
          data.candidates[0].content.parts.map(p => p.text || '').join('').trim();
        if (text) return text;
        break; // empty completion: try next model
      } catch (e) {
        console.error('gemini error', model, e.message);
        break;
      } finally {
        clearTimeout(t);
      }
    }
  }
  return null;
}

module.exports = { askGemini, buildSystemInstruction };
