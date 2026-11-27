# Saans — Urban Air Quality Assistant

**PromptWars Virtual · Challenge 06 (Google for Developers × Hack2Skill "Build with AI")**

Saans (साँस, "breath") is a GenAI-powered assistant that helps families and communities navigate severe winter smog and urban air pollution. It suggests low-emission daily routines, indoor air-quality hacks and sustainable alternatives tailored to the user's location and lifestyle — and every suggestion explains the **direct impact** of the choice, in numbers.

## What it does

- **Live Indian AQI dashboard** — real pollutant concentrations (PM2.5, PM10, NO₂, SO₂, O₃, CO) converted to the official **CPCB National AQI** with per-pollutant sub-indices and the dominant pollutant. The whole UI (theme, particles, gauge) breathes with the live AQI.
- **Plan My Day** — fits daily activities (walks, runs, kids' play, commutes) into the day's cleanest air windows from the real hourly forecast, and quantifies the PM2.5 you *don't* inhale with each shift.
- **Ask Saans (GenAI)** — a Google Gemini assistant grounded in the user's live air context (location, AQI, hourly curve, household profile). Falls back to a built-in expert rules engine (still live-data-grounded) if the model is unreachable.
- **Indoor Air Hacks** — ventilation timing computed from the day's actual curve, DIY purifier guide, cooking/mask/sealing guidance, each with its quantified impact.
- **Impact & Community** — commute-swap calculator (CO₂ and PM2.5 avoided per year) and a live community pledge wall.

## Data sources (all genuine, no simulated data)

| Data | Source | Cost |
|---|---|---|
| Pollutant concentrations & forecasts | Open-Meteo Air Quality API (CAMS satellite/model data) | Free, keyless |
| City search / reverse geocode | Open-Meteo Geocoding · BigDataCloud | Free, keyless |
| Assistant | Google Gemini 2.0 Flash (AI Studio free tier) | Free |

## Architecture

Zero-dependency Node.js (built-in `http`, `fetch`) — no build step, tiny footprint (<1 MB repo).

```
server.js          HTTP server: static hosting, JSON API, security headers, rate limiting
lib/aqi.js         CPCB Indian AQI computation + Open-Meteo integration (10-min cache)
lib/gemini.js      Gemini client; system prompt carries live AQI context
lib/expert.js      Resilience rules engine (live-data answers when no key/outage)
public/            index.html, styles.css, app.js — responsive, accessible SPA
test/              node:test unit + API tests (19 assertions)
```

### API

| Endpoint | Purpose |
|---|---|
| `GET /api/aqi?lat&lon` | Current + 7-day hourly Indian AQI |
| `GET /api/geocode?q` | City search |
| `GET /api/reverse?lat&lon` | Reverse geocode |
| `POST /api/chat` | GenAI assistant `{message, history, context}` |
| `GET/POST /api/pledge(s)` | Community pledge wall |

## Security

- Strict CSP, `X-Frame-Options: DENY`, `nosniff`, referrer & permissions policies
- Per-IP rate limits on chat and pledge writes; 32 KB body cap
- All user input length-capped and sanitized server-side; Gemini key lives only in server env
- No inline scripts/styles beyond CSP allowances; no third-party JS

## Accessibility

Semantic landmarks, ARIA tabs/radiogroups/listboxes, keyboard-operable modals and tabs, `prefers-reduced-motion` support, canvas charts paired with text alternatives, WCAG-checked contrast on the dynamic theme.

## Run locally

```bash
node server.js          # http://localhost:3000
GEMINI_API_KEY=… node server.js   # enables the Gemini assistant
npm test                # 19 unit + API tests
```

## Deploy

Railway/Render: build command — none; start command `node server.js`; env `GEMINI_API_KEY` (optional, enables full GenAI answers).

---

© 2026 Sahil Gandhe · Built for PromptWars Virtual Challenge 06 — "Urban Air Quality Assistant"
