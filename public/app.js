'use strict';

/* Saans frontend: live AQI state, routing, planner, chat, impact math. */

const $ = sel => document.querySelector(sel);
const $$ = sel => [...document.querySelectorAll(sel)];

const state = {
  place: null,            // {name, region, country, lat, lon}
  aqi: null,              // API payload
  profile: localStorage.getItem('saans-profile') || 'family',
  chatHistory: [],
};

/* ---------------- utils ---------------- */
/** Hour of day (0-23, local) for an ISO timestamp.
 * @param {string} iso */
const fmtHour = iso => new Date(iso).getHours();
/** Zero-pad a number to two digits. @param {number} n */
const pad2 = n => String(n).padStart(2, '0');
/** Format an hour as HH:00. @param {number} h */
const hLabel = h => `${pad2(h)}:00`;

/**
 * Map an AQI value to an HSL hue, clamped to 0-500.
 * @param {number} aqi
 * @returns {number} Hue in degrees.
 */
function aqiHue(aqi) { // 0 -> 150 (green), 500 -> 0 (red)
  return Math.max(0, Math.min(500, aqi)) / 500 * -150 + 150;
}
/** CSS colour for an AQI value. @param {number} aqi @returns {string} */
function aqiColor(aqi) { return `hsl(${aqiHue(aqi)}, 85%, 60%)`; }

/**
 * CPCB category label and plain-language advice for an AQI value.
 * @param {number} aqi
 * @returns {{label: string, advice: string}}
 */
function catInfo(aqi) {
  if (aqi <= 50) return { label: 'Good', advice: 'A genuinely clean-air day. Open the windows, take the walk, let the kids play out.' };
  if (aqi <= 100) return { label: 'Satisfactory', advice: 'Fine for most. Sensitive people (asthma, elders) should keep heavy outdoor exertion short.' };
  if (aqi <= 200) return { label: 'Moderate', advice: 'OK for healthy adults in moderation. Kids, elders and anyone with asthma should avoid long outdoor stretches.' };
  if (aqi <= 300) return { label: 'Poor', advice: 'Cut outdoor time to what is essential. N95 if you must be out long, and keep windows shut till the afternoon dip.' };
  if (aqi <= 400) return { label: 'Very Poor', advice: 'Stay indoors as much as you can. Outdoor exercise moves inside today; N95 is non-negotiable outside.' };
  return { label: 'Severe', advice: 'Health emergency conditions. Nobody should be outside without need. Seal the house, run the purifier, check on elders.' };
}

/**
 * Fetch a same-origin JSON API route.
 * @param {string} path
 * @param {RequestInit} [opts]
 * @returns {Promise<object>} Parsed body.
 * @throws {Error} With a user-friendly message on network or HTTP errors.
 */
async function api(path, opts) {
  let res;
  try {
    res = await fetch(path, opts);
  } catch {
    throw new Error('Network hiccup - check your connection and try again.');
  }
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error || `HTTP ${res.status}`);
  return data;
}

/* ---------------- theming ---------------- */
/**
 * Re-colour the whole UI (CSS hue variable and browser theme colour) from the AQI.
 * @param {number|null} aqi
 */
function applyAqiTheme(aqi) {
  const hue = aqiHue(aqi ?? 80);
  document.documentElement.style.setProperty('--aq-hue', hue.toFixed(0));
  const meta = document.querySelector('meta[name="theme-color"]');
  if (meta) meta.content = `hsl(${hue}, 45%, 8%)`;
}

/* ---------------- particles ---------------- */
/** Ambient particle sky; density and hue follow the live AQI. Honours reduced-motion. */
const particleCtl = (() => {
  const canvas = $('#sky-particles');
  const ctx = canvas.getContext('2d');
  let dots = [], raf = null, density = 0.4, hue = 200;
  const reduced = matchMedia('(prefers-reduced-motion: reduce)').matches;
  function resize() { canvas.width = innerWidth * devicePixelRatio; canvas.height = innerHeight * devicePixelRatio; }
  function seed() {
    const n = reduced ? 0 : Math.round(innerWidth * innerHeight / 26000 * density) + 12;
    dots = Array.from({ length: n }, () => ({
      x: Math.random() * canvas.width, y: Math.random() * canvas.height,
      r: (Math.random() * 2.2 + 0.7) * devicePixelRatio,
      vx: (Math.random() - 0.5) * 0.22 * devicePixelRatio,
      vy: (Math.random() * 0.28 + 0.06) * devicePixelRatio,
      o: Math.random() * 0.5 + 0.15,
    }));
  }
  function frame() {
    ctx.clearRect(0, 0, canvas.width, canvas.height);
    for (const d of dots) {
      d.x += d.vx; d.y += d.vy;
      if (d.y > canvas.height) { d.y = -4; d.x = Math.random() * canvas.width; }
      if (d.x < -4) d.x = canvas.width; if (d.x > canvas.width + 4) d.x = 0;
      ctx.beginPath(); ctx.arc(d.x, d.y, d.r, 0, 7);
      ctx.fillStyle = `hsla(${hue}, 80%, 72%, ${d.o})`;
      ctx.fill();
    }
    raf = requestAnimationFrame(frame);
  }
  addEventListener('resize', () => { resize(); seed(); });
  resize(); seed();
  if (!reduced) frame();
  return { set(aqi) { density = 0.25 + Math.min(500, aqi ?? 60) / 500 * 1.15; hue = aqiHue(aqi ?? 60); seed(); } };
})();

/* ---------------- routing ---------------- */
const VIEWS = ['home', 'plan', 'ask', 'indoor', 'impact'];
/** Show the view named in the URL hash, update nav state and redraw its chart. */
function route() {
  const hash = (location.hash.replace('#/', '') || 'home');
  const view = VIEWS.includes(hash) ? hash : 'home';
  for (const v of VIEWS) {
    const el = $(`#view-${v}`);
    if (el) el.hidden = v !== view;
  }
  $$('[data-nav]').forEach(a => {
    if (a.dataset.nav === view) a.setAttribute('aria-current', 'page');
    else a.removeAttribute('aria-current');
  });
  $('#main').focus?.();
  if (view === 'plan') drawPlanChart();
  if (view === 'home') drawTodayChart();
}
addEventListener('hashchange', route);

/* ---------------- location ---------------- */
const modal = $('#location-modal');
/** Open the location picker and focus its search box. */
function openModal() { modal.hidden = false; $('#city-search').focus(); }
/** Close the location picker. */
function closeModal() { modal.hidden = true; }
$('#location-pill').addEventListener('click', openModal);
$('#loc-close').addEventListener('click', closeModal);
modal.addEventListener('click', e => { if (e.target === modal) closeModal(); });
addEventListener('keydown', e => { if (e.key === 'Escape' && !modal.hidden) closeModal(); });

$('#detect-btn').addEventListener('click', () => {
  if (!navigator.geolocation) return alert('Geolocation is not available on this device.');
  $('#detect-btn').textContent = 'Detecting…';
  navigator.geolocation.getCurrentPosition(async pos => {
    try {
      const { latitude: lat, longitude: lon } = pos.coords;
      const place = await api(`/api/reverse?lat=${lat}&lon=${lon}`);
      await setPlace({ ...place, lat, lon });
      closeModal();
    } catch (e) { alert('Could not read this location. Try searching your city instead.'); }
    finally { $('#detect-btn').textContent = 'Use my current location'; }
  }, () => { $('#detect-btn').textContent = 'Use my current location'; alert('Location permission denied. Search your city instead.'); }, { timeout: 10000 });
});

let searchTimer = null;
$('#city-search').addEventListener('input', e => {
  clearTimeout(searchTimer);
  const q = e.target.value.trim();
  if (q.length < 2) { $('#city-results').innerHTML = ''; return; }
  searchTimer = setTimeout(async () => {
    try {
      const { results, notice } = await api(`/api/geocode?q=${encodeURIComponent(q)}`);
      const ul = $('#city-results');
      ul.innerHTML = '';
      ul.scrollTop = 0;
      for (const r of results) {
        const li = document.createElement('li');
        li.setAttribute('role', 'option');
        li.innerHTML = `${escapeHtml(r.name)}<span class="c-region">${escapeHtml([r.district, r.region, r.country].filter(Boolean).join(', '))}</span>`;
        li.addEventListener('click', async () => { await setPlace(r); closeModal(); $('#city-search').value = ''; ul.innerHTML = ''; });
        ul.appendChild(li);
        fillPincode(r, li);
      }
      if (!results.length) ul.innerHTML = `<li>${escapeHtml(notice || 'No matching city found')}</li>`;
    } catch { /* keep old results */ }
  }, 300);
});

/**
 * Look up a place's pincode (shown only when the data source has one).
 * @param {{lat: number, lon: number}} r
 * @returns {Promise<string>}
 */
async function fetchPincode(r) {
  if (/^\d{6}$/.test(r.pincode || '')) return r.pincode;
  try {
    const d = await api(`/api/pincode?lat=${r.lat}&lon=${r.lon}`);
    return /^\d{6}$/.test(d.pincode || '') ? d.pincode : '';
  } catch { return ''; }
}

/**
 * Add the pincode to a search row once it arrives; the row works without it.
 * @param {object} r Search result (gets .pincode when found).
 * @param {HTMLElement} li
 */
async function fillPincode(r, li) {
  const pin = await fetchPincode(r);
  if (!pin) return;
  r.pincode = pin;
  const span = li.querySelector('.c-region');
  if (span) span.textContent += ` \u00b7 PIN ${pin}`;
}

/**
 * Escape text for safe insertion into HTML.
 * @param {unknown} s
 * @returns {string}
 */
function escapeHtml(s) { return String(s ?? '').replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' }[c])); }

/**
 * Set the active place, persist it and load its air quality.
 * @param {{name: string, region: string, country: string, lat: number, lon: number}} place
 */
async function setPlace(place) {
  state.place = place;
  localStorage.setItem('saans-place', JSON.stringify(place));
  setPill(place);
  if (!place.pincode) {
    const wanted = place;
    fetchPincode(place).then(pin => {
      if (!pin || state.place !== wanted) return;
      wanted.pincode = pin;
      localStorage.setItem('saans-place', JSON.stringify(wanted));
      setPill(wanted);
    });
  }
  await refreshAqi();
}

/** Render the location pill: "Name, State" plus the pincode when known. @param {object} place */
function setPill(place) {
  $('#location-name').textContent = place.region && place.region !== place.name ? `${place.name}, ${place.region}` : place.name;
  $('#location-pin').textContent = place.pincode ? `PIN ${place.pincode}` : '';
}

/* ---------------- AQI load + render ---------------- */
const AQI_CACHE_KEY = 'saans-aqi-cache';

/** Store the last good AQI payload so the app can show it if a refresh fails. @param {object} data */
function saveAqiCache(data) {
  try { localStorage.setItem(AQI_CACHE_KEY, JSON.stringify({ place: state.place, data, at: Date.now() })); } catch { /* full/blocked */ }
}

/**
 * Read the cached AQI payload if it is for (roughly) the current place.
 * @returns {{place: object, data: object, at: number}|null}
 */
function readAqiCache() {
  try {
    const c = JSON.parse(localStorage.getItem(AQI_CACHE_KEY) || 'null');
    if (c && c.data && c.place && state.place &&
        Math.abs(c.place.lat - state.place.lat) < 0.5 && Math.abs(c.place.lon - state.place.lon) < 0.5) return c;
  } catch { /* ignore */ }
  return null;
}

/** Append a "Retry now" button that re-runs refreshAqi. @param {HTMLElement} el */
function addRetryButton(el) {
  const b = document.createElement('button');
  b.type = 'button';
  b.className = 'retry-btn';
  b.textContent = 'Retry now';
  b.addEventListener('click', () => { b.disabled = true; b.textContent = 'Retrying…'; refreshAqi(); });
  el.appendChild(b);
}

/**
 * Load live AQI for the active place with up to 3 tries, falling back to the
 * cached payload (clearly labelled) and a retry button when all tries fail.
 */
async function refreshAqi() {
  if (!state.place) return;
  const MAX_TRIES = 3;
  for (let attempt = 1; attempt <= MAX_TRIES; attempt++) {
    try {
      const data = await api(`/api/aqi?lat=${state.place.lat}&lon=${state.place.lon}`);
      state.aqi = data;
      saveAqiCache(data);
      renderAll();
      return;
    } catch (e) {
      if (attempt < MAX_TRIES) {
        $('#aqi-summary').textContent = `Live data hiccup - retrying (${attempt} of ${MAX_TRIES - 1})…`;
        await new Promise(r => setTimeout(r, 1200 * attempt));
        continue;
      }
      const cached = readAqiCache();
      if (cached) {
        state.aqi = cached.data;
        renderAll();
        const when = new Date(cached.at).toLocaleString([], { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
        const el = $('#aqi-summary');
        el.textContent = `Live refresh failed - showing last known air from ${when}. `;
        addRetryButton(el);
      } else {
        const el = $('#aqi-summary');
        el.textContent = 'Could not load live air data right now. ';
        addRetryButton(el);
      }
    }
  }
}

/** Index in the hourly series closest to now. @returns {number} */
function currentHourIndex() {
  if (!state.aqi?.hourly?.length) return 0;
  const now = Date.now();
  let best = 0, bestD = Infinity;
  state.aqi.hourly.forEach((h, i) => {
    const d = Math.abs(new Date(h.time).getTime() - now);
    if (d < bestD) { bestD = d; best = i; }
  });
  return best;
}

/** Today's hourly AQI and PM2.5 as {hour, aqi, pm2_5}. @returns {object[]} */
function todayHours() {
  if (!state.aqi?.hourly) return [];
  const today = state.aqi.hourly[0]?.time?.slice(0, 10);
  return state.aqi.hourly.filter(h => h.time.slice(0, 10) === today)
    .map(h => ({ hour: fmtHour(h.time), aqi: h.aqi, pm2_5: h.pm2_5 }));
}

/** Best (lowest AQI) and worst (highest AQI) hour of today. @returns {{best?: object, worst?: object}} */
function windows() {
  const hours = todayHours();
  if (!hours.length) return {};
  let best = hours[0], worst = hours[0];
  for (const h of hours) { if (h.aqi < best.aqi) best = h; if (h.aqi > worst.aqi) worst = h; }
  return { best, worst };
}

/** Render every live-data view (gauge, pollutants, forecast, advice, ventilation) from state.aqi. */
function renderAll() {
  const c = state.aqi?.current;
  if (!c || c.aqi == null) return;
  applyAqiTheme(c.aqi);
  particleCtl.set(c.aqi);

  // gauge
  const cat = catInfo(c.aqi);
  const fill = $('#gauge-fill');
  const frac = Math.min(500, c.aqi) / 500;
  fill.style.strokeDashoffset = (578 * (1 - frac)).toFixed(0);
  fill.style.stroke = `hsl(${aqiHue(c.aqi)}, 85%, 58%)`;
  $('#aqi-number').textContent = c.aqi;
  $('#aqi-category').textContent = cat.label;
  $('#aqi-summary').textContent = cat.advice;
  $('#aqi-dominant').textContent = c.dominantLabel ? `Dominant pollutant: ${c.dominantLabel}.` : '';
  $('#aqi-updated').textContent = c.time ? `Updated ${new Date(c.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';

  // profile advice
  renderProfileAdvice(c.aqi, cat);

  // windows chips
  const { best, worst } = windows();
  if (best) $('#chip-best').textContent = `Best ${hLabel(best.hour)} (AQI ${best.aqi})`;
  if (worst) $('#chip-worst').textContent = `Worst ${hLabel(worst.hour)} (AQI ${worst.aqi})`;
  $('#today-note').textContent = best && worst
    ? `Today swings between AQI ${best.aqi} (${hLabel(best.hour)}) and ${worst.aqi} (${hLabel(worst.hour)}). Winter inversions trap pollution near the ground at night and early morning - the afternoon sun breaks it up.`
    : '';

  // pollutants
  const pg = $('#pollutant-grid');
  pg.innerHTML = '';
  for (const [key, p] of Object.entries(c.pollutants)) {
    if (p.value == null) continue;
    const val = key === 'carbon_monoxide' ? (p.value / 1000).toFixed(1) + ' <small>mg/m³</small>' : `${Math.round(p.value)} <small>µg/m³</small>`;
    const sub = p.subIndex ?? 0;
    const tile = document.createElement('div');
    tile.className = 'pollutant-tile';
    tile.innerHTML = `
      <div class="pollutant-name">${p.label}${key === state.aqi.current.dominant ? ' <span class="main-tag">main</span>' : ''}</div>
      <div class="pollutant-value">${val}</div>
      <div class="pollutant-bar"><i style="width:${Math.min(100, sub / 5)}%;background:${aqiColor(sub)}"></i></div>`;
    pg.appendChild(tile);
  }
  $('#pollutant-updated').textContent = c.time ? `as of ${new Date(c.time).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' })}` : '';

  // week
  const wr = $('#week-row');
  wr.innerHTML = '';
  for (const d of state.aqi.daily || []) {
    const el = document.createElement('div');
    el.className = 'day-card';
    const name = new Date(d.date + 'T12:00:00').toLocaleDateString([], { weekday: 'short' });
    el.innerHTML = `
      <div class="day-name">${name}</div>
      <div class="day-aqi" style="color:${aqiColor(d.avgAqi)}">${d.avgAqi}</div>
      <div class="day-cat" style="color:${aqiColor(d.avgAqi)}">${d.category.label}</div>
      <div class="day-range">low ${d.minAqi} · high ${d.maxAqi}</div>`;
    wr.appendChild(el);
  }

  // ventilation advice
  renderVent();
  renderPledges();
  drawTodayChart();
  drawPlanChart();
}

/* ---------------- profiles ---------------- */
const PROFILES = [
  { id: 'family', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="9" cy="7" r="3"/><path d="M3.5 20c.3-3.3 2.6-5 5.5-5s5.2 1.7 5.5 5"/><circle cx="17.5" cy="9.5" r="2"/><path d="M14.8 20c.2-2.5 1.3-3.8 2.7-3.8s2.5 1.3 2.7 3.8"/></svg>', label: 'Family with kids' },
  { id: 'elderly', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="10" cy="5" r="2.5"/><path d="M10 8.5V15l-2.5 5.5"/><path d="M10 8.5c2 0 3.2 1.3 3.7 3.2"/><path d="M10 11.5h3.6"/><path d="M17.5 8.8c1 0 1.6.7 1.6 1.7v7"/></svg>', label: 'Elderly at home' },
  { id: 'asthma', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M12 4v4.5"/><path d="M8.2 9.3c.4-.4 1-.4 1.4.1.3.4.4 1 .4 1.6v6c0 1.5-1 2.5-2.4 2.5-1.6 0-2.6-1.6-2.6-3.9 0-2.8 1.4-5.3 3.2-6.3z"/><path d="M15.8 9.3c-.4-.4-1-.4-1.4.1-.3.4-.4 1-.4 1.6v6c0 1.5 1 2.5 2.4 2.5 1.6 0 2.6-1.6 2.6-3.9 0-2.8-1.4-5.3-3.2-6.3z"/></svg>', label: 'Asthma / respiratory' },
  { id: 'outdoor-worker', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M5 15a7 7 0 0 1 14 0"/><path d="M10 8.3V12"/><path d="M14 8.3V12"/><path d="M3.5 15h17"/><path d="M4.5 18h15"/></svg>', label: 'Outdoor worker' },
  { id: 'fitness', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="15" cy="5" r="2"/><path d="M8.5 20l2.5-4.5-2-3 3.5-3.5 3 2.5 3 .5"/><path d="M12.5 9 9 8l-2.5 3"/><path d="M11 15.5 7 16l-1.5 4"/></svg>', label: 'Fitness enthusiast' },
  { id: 'general', icon: '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="7.5" r="3"/><path d="M6 20c.5-3.6 2.9-5.5 6-5.5s5.5 1.9 6 5.5"/></svg>', label: 'Just me' },
];
const PROFILE_LABELS = Object.fromEntries(PROFILES.map(p => [p.id, p.label]));

/**
 * Advice text for the selected household profile at the current AQI.
 * @param {number} aqi
 * @param {{label: string}} cat
 * @returns {string}
 */
function profileAdviceText(aqi, cat) {
  const p = state.profile;
  const bad = aqi > 200, severe = aqi > 300;
  switch (p) {
    case 'family': return severe ? 'Kids indoors all day. Their faster breathing means a bigger dose per kilo than yours - no outdoor play, and a kids\' N95 for any unavoidable trip.' : bad ? 'Keep kids\' outdoor play under an hour, in today\'s cleanest window only. Watch for coughing or rubbing eyes - that is the signal to come in.' : 'Good day for the park. The one habit to keep: check AQI before the school run all winter.';
    case 'elderly': return severe ? 'Elders stay indoors today, full stop. PM2.5 strains the heart as much as the lungs - keep medicines on schedule and the purifier in their room.' : bad ? 'Move the morning walk to a corridor or terrace-with-purifier day. Their bedroom gets the purifier first - 8 night hours is the biggest win.' : 'A comfortable day for the morning walk. Keep the evening one short if the curve rises after sunset.';
    case 'asthma': return severe ? 'Rescue inhaler within reach all day. No outdoor time without an N95, and pre-medicate before unavoidable trips if your doctor has advised it.' : bad ? 'Keep outdoor exertion light and short. N95 outside - cloth masks do not filter the particles that trigger attacks.' : 'Manageable day. Still keep the inhaler on you - winter air turns fast after sunset.';
    case 'outdoor-worker': return severe ? 'Your exposure is the highest of anyone today. N95 on for the full shift, take breaks indoors or in a vehicle with recirculated air, and hydrate - it helps clearance.' : bad ? 'N95 through the workday and pace heavy physical tasks into the cleanest hours (check the Plan tab).' : 'Workable air today. Keep a mask handy for dusty tasks regardless.';
    case 'fitness': return severe ? 'Training moves indoors today - a treadmill or bodyweight session, same workout, fraction of the dose. Your lungs pull 10-20x more air under load.' : bad ? 'Cut intensity and duration outdoors, or shift to the day\'s cleanest window (see Plan My Day). Never run in an N95 - it restricts airflow under load.' : 'Green light for the outdoor session. Afternoon is cleaner than dawn in winter - inversion keeps mornings smoky.';
    default: return cat.advice;
  }
}

/** Render the household profile picker (radio group). */
function renderProfiles() {
  const grid = $('#profile-grid');
  grid.innerHTML = '';
  for (const p of PROFILES) {
    const b = document.createElement('button');
    b.className = 'profile-opt'; b.type = 'button';
    b.setAttribute('role', 'radio');
    b.setAttribute('aria-checked', String(state.profile === p.id));
    b.innerHTML = `<span aria-hidden="true">${p.icon}</span> ${p.label}`;
    b.addEventListener('click', () => {
      state.profile = p.id;
      localStorage.setItem('saans-profile', p.id);
      renderProfiles();
      if (state.aqi?.current) renderProfileAdvice(state.aqi.current.aqi, catInfo(state.aqi.current.aqi));
    });
    grid.appendChild(b);
  }
}
/** Render the advice box for the selected household profile. */
function renderProfileAdvice(aqi, cat) {
  renderProfiles();
  $('#profile-advice').textContent = profileAdviceText(aqi, cat);
}

/* ---------------- charts ---------------- */
/**
 * Size a canvas for the device pixel ratio.
 * @param {HTMLCanvasElement} canvas
 * @param {number} heightCss Height in CSS pixels.
 * @returns {{ctx: CanvasRenderingContext2D, w: number, h: number}}
 */
function setupCanvas(canvas, heightCss) {
  const dpr = devicePixelRatio || 1;
  const w = canvas.clientWidth, h = heightCss;
  canvas.width = w * dpr; canvas.height = h * dpr;
  canvas.style.height = h + 'px';
  const ctx = canvas.getContext('2d');
  ctx.scale(dpr, dpr);
  return { ctx, w, h };
}

/**
 * Draw the AQI line/area chart with best and worst markers.
 * @param {HTMLCanvasElement} canvas
 * @param {{hour: number, aqi: number}[]} points
 * @param {{nowIndex?: number}} [opts]
 */
function drawChart(canvas, points, opts = {}) {
  if (!canvas || !points.length) return;
  const { ctx, w, h } = setupCanvas(canvas, Number(canvas.getAttribute('height')) || 120);
  ctx.clearRect(0, 0, w, h);
  const padL = 34, padR = 8, padT = 12, padB = 20;
  const cw = w - padL - padR, ch = h - padT - padB;
  const maxA = Math.max(120, ...points.map(p => p.aqi)) * 1.12;

  // AQI band tint lines
  ctx.font = '10px Outfit, system-ui, sans-serif';
  for (const lvl of [100, 200, 300, 400]) {
    if (lvl > maxA) continue;
    const y = padT + ch - (lvl / maxA) * ch;
    ctx.strokeStyle = 'rgba(148,178,255,0.12)';
    ctx.setLineDash([4, 5]);
    ctx.beginPath(); ctx.moveTo(padL, y); ctx.lineTo(w - padR, y); ctx.stroke();
    ctx.setLineDash([]);
    ctx.fillStyle = 'rgba(148,178,255,0.45)';
    ctx.fillText(String(lvl), 6, y + 3);
  }

  const x = i => padL + (i / (points.length - 1)) * cw;
  const y = v => padT + ch - (v / maxA) * ch;

  // area fill
  const grad = ctx.createLinearGradient(0, padT, 0, h - padB);
  const hue = aqiHue(points[opts.nowIndex ?? Math.floor(points.length / 2)]?.aqi ?? 100);
  grad.addColorStop(0, `hsla(${hue}, 85%, 60%, 0.35)`);
  grad.addColorStop(1, `hsla(${hue}, 85%, 60%, 0.02)`);
  ctx.beginPath();
  points.forEach((p, i) => i ? ctx.lineTo(x(i), y(p.aqi)) : ctx.moveTo(x(i), y(p.aqi)));
  ctx.lineTo(x(points.length - 1), h - padB); ctx.lineTo(x(0), h - padB); ctx.closePath();
  ctx.fillStyle = grad; ctx.fill();

  // line, colored per-point via segments
  for (let i = 1; i < points.length; i++) {
    ctx.beginPath();
    ctx.moveTo(x(i - 1), y(points[i - 1].aqi));
    ctx.lineTo(x(i), y(points[i].aqi));
    ctx.strokeStyle = aqiColor(points[i].aqi);
    ctx.lineWidth = 2.4; ctx.lineCap = 'round';
    ctx.stroke();
  }

  // hour ticks (every 3-4 h)
  ctx.fillStyle = 'rgba(148,178,255,0.55)';
  const step = Math.ceil(points.length / 6);
  points.forEach((p, i) => {
    if (i % step) return;
    ctx.fillText(hLabel(p.hour), x(i) - 10, h - 6);
  });

  // now marker
  if (opts.nowIndex != null && points[opts.nowIndex]) {
    const nx = x(opts.nowIndex);
    ctx.strokeStyle = 'rgba(232,238,251,0.85)'; ctx.lineWidth = 1.4;
    ctx.beginPath(); ctx.moveTo(nx, padT); ctx.lineTo(nx, h - padB); ctx.stroke();
    const p = points[opts.nowIndex];
    ctx.beginPath(); ctx.arc(nx, y(p.aqi), 4.4, 0, 7);
    ctx.fillStyle = aqiColor(p.aqi); ctx.fill();
    ctx.strokeStyle = '#0b1220'; ctx.lineWidth = 2; ctx.stroke();
    ctx.fillStyle = '#e8eefb'; ctx.font = 'bold 11px Outfit, system-ui, sans-serif';
    ctx.fillText(`now · ${p.aqi}`, Math.min(nx + 7, w - 62), y(p.aqi) - 8);
  }
}

/** Draw the next-24-hours chart on the home view. */
function drawTodayChart() {
  if (!state.aqi?.hourly || $('#view-home').hidden) return;
  const idx = currentHourIndex();
  const pts = state.aqi.hourly.slice(idx, idx + 24).map(h => ({ hour: fmtHour(h.time), aqi: h.aqi }));
  drawChart($('#today-chart'), pts, { nowIndex: 0 });
}

/** Draw today's curve on the planner view. */
function drawPlanChart() {
  if (!state.aqi?.hourly || $('#view-plan').hidden) return;
  const pts = todayHours().map(h => ({ hour: h.hour, aqi: h.aqi }));
  if (!pts.length) return;
  drawChart($('#plan-chart'), pts, { nowIndex: pts.findIndex(p => p.hour === new Date().getHours()) });
}

/* ---------------- day planner ---------------- */
/** Plannable activities: duration (hr), allowed hour window, effort level, usual start hour. */
const ACTIVITIES = [
  { id: 'morning-walk', name: 'Morning walk', dur: 1, window: [5, 10], effort: 'walk', usual: 7 },
  { id: 'run', name: 'Run / outdoor workout', dur: 1, window: [5, 11], effort: 'jog', usual: 6 },
  { id: 'cycle', name: 'Cycling', dur: 1, window: [6, 19], effort: 'cycle', usual: 8 },
  { id: 'kids-play', name: 'Kids\' outdoor play', dur: 1, window: [12, 19], effort: 'kids', usual: 17 },
  { id: 'errands', name: 'Errands on foot', dur: 1, window: [9, 20], effort: 'walk', usual: 11 },
  { id: 'evening-stroll', name: 'Evening stroll', dur: 1, window: [16, 21], effort: 'walk', usual: 18 },
  { id: 'commute', name: 'Two-wheeler commute', dur: 1, window: [7, 20], effort: 'commute', usual: 9 },
  { id: 'gardening', name: 'Gardening / terrace time', dur: 1, window: [7, 17], effort: 'walk', usual: 8 },
];
/** Breathing rate by effort level, in m³ of air per hour. */
const VENT_RATE = { rest: 0.5, walk: 1.1, jog: 1.9, cycle: 2.2, kids: 0.9, commute: 0.6 }; // m³ of air per hour

/** Render the activity toggle buttons for Plan My Day. */
function renderActivities() {
  const grid = $('#activity-grid');
  grid.innerHTML = '';
  for (const a of ACTIVITIES) {
    const b = document.createElement('button');
    b.type = 'button'; b.className = 'activity-opt'; b.setAttribute('aria-pressed', 'false');
    b.innerHTML = `<span class="a-name">${a.name}</span><span class="a-meta">~${a.dur} hr · usually around ${hLabel(a.usual)}</span>`;
    b.addEventListener('click', () => b.setAttribute('aria-pressed', b.getAttribute('aria-pressed') === 'true' ? 'false' : 'true'));
    b.dataset.id = a.id;
    grid.appendChild(b);
  }
}

/**
 * Build the low-exposure schedule: move each selected activity to its cleanest
 * free hour, avoid clashes, and quantify the PM2.5 avoided.
 */
function buildPlan() {
  const hours = todayHours();
  if (!hours.length) { alert('Live data is still loading - try again in a moment.'); return; }
  const byHour = Object.fromEntries(hours.map(h => [h.hour, h]));
  const chosen = ACTIVITIES.filter(a => $(`.activity-opt[data-id="${a.id}"]`)?.getAttribute('aria-pressed') === 'true');
  const list = $('#plan-list');
  list.innerHTML = '';
  if (!chosen.length) { $('#plan-result-card').hidden = true; return; }

  let totalSaved = 0, totalBase = 0;
  const items = [];
  const takenHours = new Set();
  for (const a of chosen) {
    // cleanest hour in the activity's window, avoiding hours another activity already took
    let bestH = null, fallback = null;
    for (let h = a.window[0]; h <= a.window[1]; h++) {
      const d = byHour[h];
      if (!d) continue;
      if (!fallback || d.aqi < fallback.aqi) fallback = { hour: h, ...d };
      if (takenHours.has(h)) continue;
      if (!bestH || d.aqi < bestH.aqi) bestH = { hour: h, ...d };
    }
    if (!bestH) bestH = fallback;
    if (!bestH) continue;
    takenHours.add(bestH.hour);
    const usualD = byHour[a.usual];
    const rate = VENT_RATE[a.effort] * a.dur;
    const pmBest = bestH.pm2_5 ?? null;
    const pmUsual = usualD?.pm2_5 ?? null;
    let saved = null, usualAqi = usualD?.aqi;
    if (pmBest != null && pmUsual != null) {
      const inhaledBest = pmBest * rate;
      const inhaledUsual = pmUsual * rate;
      saved = Math.max(0, inhaledUsual - inhaledBest);
      totalSaved += saved; totalBase += inhaledUsual;
    }
    items.push({ a, bestH, usualAqi, saved, pmBest, pmUsual });
  }
  items.sort((x, y) => x.bestH.hour - y.bestH.hour);

  for (const it of items) {
    const li = document.createElement('li');
    li.className = 'plan-item';
    const clash = it.bestH.hour !== it.a.usual && it.usualAqi != null && it.bestH.aqi > it.usualAqi;
    const moveLine = it.bestH.hour === it.a.usual
      ? `Your usual ${hLabel(it.a.usual)} is already today's cleanest slot for this - keep it.`
      : clash
        ? `Your usual ${hLabel(it.a.usual)} clashes with another pick, so this moves to the next cleanest slot (AQI ${it.bestH.aqi}).`
        : `Shifted from your usual ${hLabel(it.a.usual)} (AQI ${it.usualAqi ?? '?'}) to ${hLabel(it.bestH.hour)} (AQI ${it.bestH.aqi}).`;
    const impact = clash
      ? ''
      : it.saved != null && it.saved > 0.5
        ? `You breathe in about <strong>${it.saved.toFixed(0)} µg less PM2.5</strong> with this one move.`
        : 'Exposure stays low either way today.';
    li.innerHTML = `
      <div class="plan-time">${hLabel(it.bestH.hour)}</div>
      <div><h3>${it.a.name}</h3><p>${moveLine} ${impact}</p></div>`;
    list.appendChild(li);
  }

  const pct = totalBase > 0 ? Math.round(totalSaved / totalBase * 100) : 0;
  $('#plan-savings').textContent = pct > 2 ? `≈ ${pct}% less PM2.5 inhaled today` : 'Exposure already near minimum';
  $('#plan-city').textContent = state.place?.name || 'your city';
  $('#plan-result-card').hidden = false;
  $('#plan-result-card').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}
$('#build-day').addEventListener('click', () => {
  if (!document.querySelector('.activity-opt[aria-pressed="true"]')) {
    alert('Pick at least one activity first, then build your day.');
    return;
  }
  buildPlan();
});

/* ---------------- chat ---------------- */
const QUICK = [
  'Is it safe to jog at 7 AM today?',
  'How do I protect my kids today?',
  'When should I open the windows?',
  'Which mask actually works?',
  'Low-emission alternatives for my commute',
];

/** Render the one-tap suggested questions for Ask Saans. */
function renderQuickPrompts() {
  const wrap = $('#quick-prompts');
  wrap.innerHTML = '';
  for (const q of QUICK) {
    const b = document.createElement('button');
    b.type = 'button'; b.textContent = q;
    b.addEventListener('click', () => { $('#chat-input').value = q; $('#chat-form').requestSubmit(); });
    wrap.appendChild(b);
  }
}

/**
 * Live-air context sent with each chat message (matches the server whitelist).
 * @returns {object}
 */
function chatCtx() {
  const c = state.aqi?.current || {};
  const { best, worst } = windows();
  return {
    place: state.place ? [state.place.name, state.place.region, state.place.country].filter(Boolean).join(', ') : '',
    profile: PROFILE_LABELS[state.profile] || 'General',
    aqi: c.aqi ?? null,
    category: c.category?.label || '',
    dominant: c.dominant || '',
    dominantLabel: c.dominantLabel || '',
    pm2_5: c.pollutants?.pm2_5?.value ?? null,
    pm10: c.pollutants?.pm10?.value ?? null,
    todayHours: todayHours(),
    bestWindow: best ? `${hLabel(best.hour)} (AQI ${best.aqi})` : '',
    worstWindow: worst ? `${hLabel(worst.hour)} (AQI ${worst.aqi})` : '',
  };
}

/** Minimal safe markdown (bold, bullets, line breaks) for chat replies. @param {string} t @returns {string} */
function mdLite(t) {
  return escapeHtml(t)
    .replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>')
    .replace(/^\* /gm, '\u2022 ')
    .replace(/\n/g, '<br>');
}
/**
 * Append a chat bubble.
 * @param {string} text
 * @param {string} who CSS role classes, e.g. 'user', 'bot', 'bot typing'.
 * @returns {HTMLElement}
 */
function addMsg(text, who) {
  const div = document.createElement('div');
  div.className = `msg ${who}`;
  if (who.includes('bot') && !who.includes('typing')) div.innerHTML = mdLite(text);
  else div.textContent = text;
  $('#chat-thread').appendChild(div);
  $('#chat-thread').scrollTop = $('#chat-thread').scrollHeight;
  return div;
}

$('#chat-form').addEventListener('submit', async e => {
  e.preventDefault();
  const input = $('#chat-input');
  const text = input.value.trim();
  if (!text) return;
  input.value = '';
  addMsg(text, 'user');
  state.chatHistory.push({ role: 'user', text });
  const typing = addMsg('Reading today\'s air…', 'bot typing');
  const slowTimer = setTimeout(() => {
    if (typing.isConnected) typing.textContent = 'Still thinking - tuning this to your live air…';
  }, 8000);
  $('#chat-send').disabled = true;
  try {
    const data = await api('/api/chat', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ message: text, history: state.chatHistory.slice(-10), context: chatCtx() }),
    });
    typing.remove();
    addMsg(data.reply, 'bot');
    state.chatHistory.push({ role: 'assistant', text: data.reply });
    const chip = $('#engine-chip');
    chip.textContent = data.engine === 'gemini' ? 'Gemini AI' : 'On-device expert';
    chip.title = data.engine === 'gemini'
      ? 'Answered by Google Gemini, grounded in your live air data'
      : 'Answered by the built-in rules engine (live data, no external AI call)';
  } catch (err) {
    typing.remove();
    addMsg(err.message || 'The assistant hiccuped - please retry.', 'bot');
  } finally {
    clearTimeout(slowTimer);
    $('#chat-send').disabled = false;
    $('#chat-input').focus();
  }
});

/* ---------------- ventilation ---------------- */
/** Render the best time to open windows and the 24-hour ventilation bar. */
function renderVent() {
  const { best, worst } = windows();
  if (!best || !worst) return;
  $('#vent-advice').innerHTML = `Open windows <strong>${hLabel(best.hour)} for 15-20 min</strong> (outdoor AQI ~${best.aqi}, today's cleanest). Keep them sealed around <strong>${hLabel(worst.hour)}</strong> (~${worst.aqi}) - that is when opening up imports the smog.`;
  const hours = todayHours();
  const bar = $('#vent-bar');
  bar.innerHTML = '';
  for (const h of hours) {
    const seg = document.createElement('div');
    seg.className = 'vent-seg';
    seg.style.background = aqiColor(h.aqi);
    seg.title = `${hLabel(h.hour)} · AQI ${h.aqi}`;
    bar.appendChild(seg);
  }
}

/* ---------------- impact calculator ---------------- */
const MODES = {
  car: { label: 'Petrol car (solo)', co2: 0.192, pm: 0.0046 },
  twowheeler: { label: 'Two-wheeler', co2: 0.084, pm: 0.0030 },
  auto: { label: 'CNG auto', co2: 0.105, pm: 0.0012 },
  bus: { label: 'Bus', co2: 0.089, pm: 0.0020 },
  metro: { label: 'Metro', co2: 0.033, pm: 0.0005 },
  cyclewalk: { label: 'Cycle / walk', co2: 0, pm: 0 },
};

/** Fill the commute-calculator mode dropdowns (default car to metro). */
function renderModeSelects() {
  for (const sel of [$('#calc-from'), $('#calc-to')]) {
    sel.innerHTML = '';
    for (const [k, m] of Object.entries(MODES)) {
      const o = document.createElement('option');
      o.value = k; o.textContent = m.label;
      sel.appendChild(o);
    }
  }
  $('#calc-from').value = 'car';
  $('#calc-to').value = 'metro';
}

/** Compute and render yearly CO2 and PM2.5 saved by swapping commute modes. */
function calcImpact() {
  const km = Math.min(500, Math.max(0, Number($('#calc-km').value) || 0));
  const from = MODES[$('#calc-from').value], to = MODES[$('#calc-to').value];
  const box = $('#calc-result');
  if (!km || !from || !to || from === to) { box.innerHTML = '<p class="calc-line">Pick two different modes and a distance.</p>'; return; }
  const dCo2Day = (from.co2 - to.co2) * km;
  const dPmYear = (from.pm - to.pm) * km * 230;
  const co2Year = dCo2Day * 230;
  const trees = co2Year / 21;
  const dir = dCo2Day >= 0;
  box.innerHTML = dir ? `
    <p class="calc-hero">${co2Year.toFixed(0)} kg CO₂ kept out of the air every year</p>
    <p class="calc-line">That is the yearly carbon appetite of about <strong>${trees < 1 ? 'half a tree' : trees.toFixed(1) + ' trees'}</strong> - plus <strong>${dPmYear.toFixed(0)} g of PM2.5</strong> never emitted into the street your neighbours breathe on.</p>
    <p class="calc-line">Per day: ${dCo2Day.toFixed(2)} kg CO₂ saved over ${km} km, ${from.label.toLowerCase()} → ${to.label.toLowerCase()}.</p>
  ` : `<p class="calc-line">That swap goes the wrong way - ${from.label} is already cleaner than ${to.label}. Try flipping the direction.</p>`;
}
['calc-km', 'calc-from', 'calc-to'].forEach(id => $('#' + id).addEventListener('input', calcImpact));

/* ---------------- pledges ---------------- */
const PLEDGES = [
  { id: 'no-burn', title: 'No waste burning', sub: 'Not leaves, not garbage, not "just this once".' },
  { id: 'metro-over-car', title: 'Metro over car', sub: 'One regular car trip moves to the metro or bus.' },
  { id: 'carpool', title: 'Carpool a seat', sub: 'Every shared seat halves that ride\'s emissions.' },
  { id: 'walk-short-trips', title: 'Walk trips under 2 km', sub: 'Cold engines pollute most on short hops.' },
  { id: 'plant-drive', title: 'Join a planting drive', sub: 'For shade and dust capture - not a PM cure.' },
  { id: 'no-firecrackers', title: 'No firecrackers', sub: 'Lights, not smoke, this festive season.' },
];

/** Load and render the community pledge wall. */
async function renderPledges() {
  let data;
  try { data = await api('/api/pledges'); } catch { return; }
  const grid = $('#pledge-grid');
  grid.innerHTML = '';
  const mine = JSON.parse(localStorage.getItem('saans-pledges') || '[]');
  for (const p of PLEDGES) {
    const count = data.counts?.[p.id] || 0;
    const did = mine.includes(p.id);
    const card = document.createElement('div');
    card.className = 'pledge-card';
    card.innerHTML = `
      <h3>${p.title}</h3>
      <p class="p-sub">${p.sub}</p>
      <p><span class="p-count">${count}</span> <span class="p-sub">pledged</span></p>`;
    const btn = document.createElement('button');
    btn.type = 'button';
    if (did) { btn.textContent = 'Pledged ✓'; btn.className = 'pledged'; btn.disabled = true; }
    else {
      btn.textContent = 'I pledge this';
      btn.className = 'btn-primary';
      btn.addEventListener('click', async () => {
        btn.disabled = true; btn.textContent = 'Adding…';
        try {
          await api('/api/pledge', {
            method: 'POST', headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ pledgeId: p.id, city: state.place?.name || '' }),
          });
          mine.push(p.id);
          localStorage.setItem('saans-pledges', JSON.stringify(mine));
        } catch { /* optimistic UI regardless */ }
        renderPledges();
      });
    }
    card.appendChild(btn);
    grid.appendChild(card);
  }
  $('#pledge-total').textContent = data.total > 0
    ? `${data.total} ${data.total === 1 ? 'person has' : 'people have'} pledged cleaner air so far.`
    : 'Be the first to pledge - your street is watching.';
}

/* ---------------- boot ---------------- */
/** App start: render static parts, restore the saved place and schedule 10-minute refreshes. */
async function boot() {
  renderProfiles();
  renderActivities();
  renderQuickPrompts();
  renderModeSelects();
  calcImpact();
  route();

  const saved = localStorage.getItem('saans-place');
  if (saved) {
    try { await setPlace(JSON.parse(saved)); } catch { /* fall through to default */ }
  }
  if (!state.place) {
    await setPlace({ name: 'New Delhi', region: 'Delhi', country: 'India', lat: 28.6139, lon: 77.2090 });
    openModal(); // invite a real location on first visit
  }
  setInterval(refreshAqi, 10 * 60 * 1000);
}
document.addEventListener('DOMContentLoaded', boot);
