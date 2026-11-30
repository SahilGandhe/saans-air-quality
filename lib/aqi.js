'use strict';

/**
 * Indian National AQI (CPCB) computation from real pollutant concentrations.
 * Data source: Open-Meteo Air Quality API (CAMS global model + European
 * observation assimilation). We compute the official CPCB sub-index per
 * pollutant and take the maximum, exactly as the national standard defines.
 */

// CPCB breakpoints: [concLow, concHigh, aqiLow, aqiHigh]
const BREAKPOINTS = {
  pm2_5: [[0, 30, 0, 50], [31, 60, 51, 100], [61, 90, 101, 200], [91, 120, 201, 300], [121, 250, 301, 400], [251, 380, 401, 500]],
  pm10: [[0, 50, 0, 50], [51, 100, 51, 100], [101, 250, 101, 200], [251, 350, 201, 300], [351, 430, 301, 400], [431, 500, 401, 500]],
  nitrogen_dioxide: [[0, 40, 0, 50], [41, 80, 51, 100], [81, 180, 101, 200], [181, 280, 201, 300], [281, 400, 301, 400], [401, 500, 401, 500]],
  sulphur_dioxide: [[0, 40, 0, 50], [41, 80, 51, 100], [81, 380, 101, 200], [381, 800, 201, 300], [801, 1600, 301, 400], [1601, 2100, 401, 500]],
  ozone: [[0, 50, 0, 50], [51, 100, 51, 100], [101, 168, 101, 200], [169, 208, 201, 300], [209, 748, 301, 400], [749, 1000, 401, 500]],
  carbon_monoxide: [[0, 1.0, 0, 50], [1.1, 2.0, 51, 100], [2.1, 10, 101, 200], [10.1, 17, 201, 300], [17.1, 34, 301, 400], [34.1, 50, 401, 500]],
};

const POLLUTANT_LABELS = {
  pm2_5: 'PM2.5', pm10: 'PM10', nitrogen_dioxide: 'NO₂',
  sulphur_dioxide: 'SO₂', ozone: 'O₃', carbon_monoxide: 'CO',
};

/**
 * CPCB sub-index for one pollutant by linear interpolation inside its band.
 * Above the top band the last band is extrapolated.
 * @param {string} pollutant Key of BREAKPOINTS (CO input is in µg/m³).
 * @param {number|null} conc Concentration.
 * @returns {number|null} Sub-index, or null when the input is missing.
 */
function subIndex(pollutant, conc) {
  if (conc == null || Number.isNaN(conc)) return null;
  const bp = BREAKPOINTS[pollutant];
  if (!bp) return null;
  // CO arrives as µg/m³ from Open-Meteo; CPCB uses mg/m³
  const c = pollutant === 'carbon_monoxide' ? conc / 1000 : conc;
  // Inside a band interpolate; above the top band extrapolate from the last one.
  const [cLo, cHi, aLo, aHi] = bp.find(([lo, hi]) => c >= lo && c <= hi) || bp[bp.length - 1];
  return Math.round(((aHi - aLo) / (cHi - cLo)) * (c - cLo) + aLo);
}

/** CPCB category bands (upper bound inclusive) with label and colour. */
const CATEGORIES = [
  { max: 50, key: 'good', label: 'Good', color: '#22c55e' },
  { max: 100, key: 'satisfactory', label: 'Satisfactory', color: '#84cc16' },
  { max: 200, key: 'moderate', label: 'Moderate', color: '#eab308' },
  { max: 300, key: 'poor', label: 'Poor', color: '#f97316' },
  { max: 400, key: 'very-poor', label: 'Very Poor', color: '#ef4444' },
  { max: 99999, key: 'severe', label: 'Severe', color: '#991b1b' },
];

/**
 * CPCB category for an AQI value.
 * @param {number} aqi
 * @returns {{max: number, key: string, label: string, color: string}}
 */
function categoryOf(aqi) {
  for (const c of CATEGORIES) if (aqi <= c.max) return c;
  return CATEGORIES[CATEGORIES.length - 1];
}

/**
 * Indian AQI for one sample: the maximum sub-index across pollutants.
 * @param {Object<string, number|null>} sample Concentrations keyed by pollutant.
 * @returns {{aqi: number|null, dominant: string|null, subIndices: Object<string, number>}}
 */
function computeIndianAqi(sample) {
  let best = null;
  let dominant = null;
  const subs = {};
  for (const p of Object.keys(BREAKPOINTS)) {
    const s = subIndex(p, sample[p]);
    if (s == null) continue;
    subs[p] = s;
    if (best == null || s > best) { best = s; dominant = p; }
  }
  return { aqi: best, dominant, subIndices: subs };
}

/** In-memory response cache keyed by upstream URL. */
const cache = new Map(); // url -> {at, data}
const CACHE_TTL_MS = 10 * 60 * 1000;
const FETCH_TIMEOUT_MS = 12000;

// Open-Meteo's geocoder mislabels this Telangana village as Andhra Pradesh.
// Bind the correction to its precise geocoder point so nearby names and the
// separate Maharashtra Sirgapur result stay distinct.
const PLACE_CORRECTIONS = [
  { name: 'Sirgapur', region: 'Telangana', district: 'Nirmal', pincode: '504306', lat: 19.08793, lon: 78.2823, radius: 0.003 },
];

/** Correct known upstream administrative-label errors by a tight coordinate match. */
function correctKnownPlace(place) {
  const correction = PLACE_CORRECTIONS.find((item) =>
    Math.abs(place.lat - item.lat) <= item.radius && Math.abs(place.lon - item.lon) <= item.radius);
  return correction ? { ...place, name: correction.name, region: correction.region, district: correction.district, pincode: correction.pincode } : place;
}

/**
 * GET JSON from an upstream API with a 12 s timeout (FETCH_TIMEOUT_MS) and a 10-minute cache.
 * @param {string} url
 * @returns {Promise<any>}
 * @throws {Error} On a non-2xx upstream status or timeout.
 */
async function fetchJson(url) {
  const hit = cache.get(url);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.data;
  const ctrl = new AbortController();
  const t = setTimeout(() => ctrl.abort(), FETCH_TIMEOUT_MS);
  try {
    const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'saans-aqi-assistant/1.0' } });
    if (!res.ok) throw new Error(`upstream ${res.status}`);
    const data = await res.json();
    cache.set(url, { at: Date.now(), data });
    return data;
  } finally {
    clearTimeout(t);
  }
}

/**
 * Search Indian cities by name (India only, ranked by population).
 * @param {string} query
 * @returns {Promise<{name: string, region: string, country: string, lat: number, lon: number, population: number}[]>}
 */
async function geocode(query) {
  // India only: the app is built around Indian AQI per CPCB, so search
  // returns Indian matches exclusively. The upstream API has no country
  // filter (country_code is ignored), so filtering is done here: fetch a
  // wide candidate list, keep country India, rank by population.
  const url = `https://geocoding-api.open-meteo.com/v1/search?name=${encodeURIComponent(query)}&count=25&language=en&format=json`;
  const data = await fetchJson(url);
  const ADMIN_SEATS = new Set(['PPLC', 'PPLA', 'PPLA2', 'PPLA3', 'PPLA4']);
  const fold = (t) => String(t || '').normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase().trim();
  const wanted = fold(query);
  const seen = new Map();
  let foreign = false;
  for (const r of data.results || []) {
    if (r.country !== 'India') { foreign = true; continue; }
    const fc = r.feature_code || '';
    if (!fc.startsWith('PPL')) continue; // drop airports, stations, other non-settlements
    const pop = r.population || 0;
    const exact = fold(r.name) === wanted;
    // Drop zero/tiny-population hamlets, but keep administrative seats
    // (district/tehsil HQs) and exact name matches: a user who types a
    // village name in full must get that village, not a fuzzy neighbour.
    if (pop < 1000 && !ADMIN_SEATS.has(fc) && !exact) continue;
    const place = correctKnownPlace({
      name: r.name,
      region: r.admin1 || '',
      district: r.admin2 || '',
      country: 'India',
      lat: r.latitude,
      lon: r.longitude,
      population: pop,
      exact,
      weak: pop < 1000 && !ADMIN_SEATS.has(fc),
    });
    const key = `${fold(place.name)}|${fold(place.region)}|${fold(place.district)}`;
    const prev = seen.get(key);
    if (!prev || place.population > prev.population) seen.set(key, place);
  }
  let list = [...seen.values()];
  // Unpopulated exact matches only fill in when no real city matches.
  if (list.some((p) => !p.weak)) list = list.filter((p) => !p.weak);
  const results = list
    .sort((a, b) => (b.exact - a.exact) || (b.population - a.population))
    .slice(0, 6)
    .map(({ exact, weak, ...p }) => p);
  const out = { results };
  if (!results.length && foreign) out.notice = 'Saans covers Indian cities only.';
  return out;
}

/** Pincode cache and a one-at-a-time queue (Nominatim allows 1 request per second). */
const pinCache = new Map(); // "lat,lon" -> pincode string ('' when unknown)
let pinQueue = Promise.resolve();
const PIN_GAP_MS = 1100;

/**
 * Look up the 6-digit Indian pincode for a point (OpenStreetMap Nominatim).
 * Returns '' when the source has no pincode for that spot, which is common
 * for small villages. Requests run one at a time, 1.1 s apart, and are cached.
 * @param {number} lat
 * @param {number} lon
 * @returns {Promise<string>}
 */
function pincodeFor(lat, lon) {
  const key = `${lat.toFixed(3)},${lon.toFixed(3)}`;
  if (pinCache.has(key)) return Promise.resolve(pinCache.get(key));
  const job = pinQueue.then(async () => {
    if (pinCache.has(key)) return pinCache.get(key);
    let pin = '';
    let ok = false;
    try {
      const url = `https://nominatim.openstreetmap.org/reverse?lat=${lat}&lon=${lon}&format=jsonv2&zoom=14&addressdetails=1`;
      const ctrl = new AbortController();
      const t = setTimeout(() => ctrl.abort(), 6000);
      try {
        const res = await fetch(url, { signal: ctrl.signal, headers: { 'User-Agent': 'saans-aqi-assistant/1.0' } });
        if (res.ok) {
          const d = await res.json();
          const raw = String((d.address && d.address.postcode) || '').replace(/\s/g, '');
          if (/^[1-9]\d{5}$/.test(raw)) pin = raw;
          ok = true;
        }
      } finally { clearTimeout(t); }
    } catch { /* unknown pincode is fine */ }
    if (ok) {
      if (pinCache.size > 2000) pinCache.clear();
      pinCache.set(key, pin);
    }
    await new Promise((r) => setTimeout(r, PIN_GAP_MS));
    return pin;
  });
  pinQueue = job.catch(() => {});
  return job;
}

/**
 * Turn coordinates into a place name.
 * @param {number} lat
 * @param {number} lon
 * @returns {Promise<{name: string, region: string, country: string}>}
 */
async function reverseGeocode(lat, lon) {
  const url = `https://api.bigdatacloud.net/data/reverse-geocode-client?latitude=${lat}&longitude=${lon}&localityLanguage=en`;
  const d = await fetchJson(url);
  return {
    name: d.city || d.locality || d.principalSubdivision || 'Your location',
    region: d.principalSubdivision || '',
    country: d.countryName || '',
  };
}

/**
 * Current conditions: Indian AQI, dominant pollutant and per-pollutant values.
 * @param {object} cur `current` block of the upstream response.
 * @returns {object}
 */
function buildCurrent(cur) {
  const calc = computeIndianAqi(cur);
  return {
    aqi: calc.aqi,
    usAqi: cur.us_aqi ?? null,
    category: calc.aqi != null ? categoryOf(calc.aqi) : null,
    dominant: calc.dominant,
    dominantLabel: calc.dominant ? POLLUTANT_LABELS[calc.dominant] : null,
    time: cur.time,
    pollutants: Object.fromEntries(Object.keys(BREAKPOINTS).map(p => [p, {
      value: cur[p] ?? null,
      label: POLLUTANT_LABELS[p],
      subIndex: calc.subIndices[p] ?? null,
      unit: 'µg/m³',
    }])),
  };
}

/**
 * Hourly AQI series (hours with no computable AQI are dropped).
 * @param {object} h `hourly` block of the upstream response (parallel arrays).
 * @returns {{time: string, aqi: number, pm2_5: number|null, pm10: number|null}[]}
 */
function buildHourly(h) {
  return (h.time || []).map((time, i) => {
    const sample = {};
    for (const p of Object.keys(BREAKPOINTS)) sample[p] = h[p] ? h[p][i] : null;
    return { time, aqi: computeIndianAqi(sample).aqi, pm2_5: sample.pm2_5, pm10: sample.pm10 };
  }).filter(x => x.aqi != null);
}

/**
 * Per-day average, peak and low AQI from the hourly series.
 * @param {{time: string, aqi: number}[]} hourly
 * @returns {object[]}
 */
function buildDaily(hourly) {
  const byDay = new Map();
  for (const x of hourly) {
    const day = x.time.slice(0, 10);
    if (!byDay.has(day)) byDay.set(day, []);
    byDay.get(day).push(x);
  }
  return [...byDay.entries()].map(([date, xs]) => {
    const peak = xs.reduce((a, b) => (b.aqi > a.aqi ? b : a));
    const low = xs.reduce((a, b) => (b.aqi < a.aqi ? b : a));
    const avg = Math.round(xs.reduce((sum, x) => sum + x.aqi, 0) / xs.length);
    return {
      date, avgAqi: avg, maxAqi: peak.aqi, maxAt: peak.time,
      minAqi: low.aqi, minAt: low.time, category: categoryOf(avg),
    };
  });
}

/**
 * Live air quality for a location: current pollutants with CPCB AQI, a
 * 7-day hourly AQI series and per-day aggregates.
 * @param {number} lat
 * @param {number} lon
 * @returns {Promise<{timezone: string, current: object, hourly: object[], daily: object[]}>}
 */
async function getAirQuality(lat, lon) {
  const params = [
    `latitude=${lat}`, `longitude=${lon}`,
    'current=pm2_5,pm10,nitrogen_dioxide,ozone,sulphur_dioxide,carbon_monoxide,us_aqi,european_aqi',
    'hourly=pm2_5,pm10,nitrogen_dioxide,ozone,sulphur_dioxide,carbon_monoxide',
    'forecast_days=7', 'timezone=auto',
  ].join('&');
  const data = await fetchJson(`https://air-quality-api.open-meteo.com/v1/air-quality?${params}`);
  const hourly = buildHourly(data.hourly || {});
  return { timezone: data.timezone, current: buildCurrent(data.current || {}), hourly, daily: buildDaily(hourly) };
}

module.exports = { geocode, pincodeFor, reverseGeocode, getAirQuality, computeIndianAqi, categoryOf, subIndex, POLLUTANT_LABELS, CATEGORIES, correctKnownPlace };
