# Saans — Urban Air Quality Assistant

**PromptWars Virtual · Challenge 06 (Google for Developers × Hack2Skill "Build with AI")**

Saans (साँस, "breath") is a GenAI-powered assistant that helps families and communities navigate severe winter smog and urban air pollution. It suggests low-emission daily routines, indoor air-quality hacks and sustainable alternatives tailored to the user's location and lifestyle — and every suggestion explains the **direct impact** of the choice, in numbers.

## Chosen vertical

**Urban Air Quality Assistant**, for families and communities in Indian cities during severe winter smog. The persona is a household deciding, hour by hour, when and how to step outside: parents with kids, elderly relatives, people with asthma, outdoor workers and fitness enthusiasts.

## Approach and logic

1. **Measure**: pull hourly pollutant concentrations for the user's exact place and convert them to India's official CPCB National AQI (sub-index per pollutant, the maximum wins, and the dominant pollutant is reported).
2. **Decide from context**: the same hourly curve plus the household profile drives every decision. Best and worst hours come from the next 24 hours. Plan My Day scores each activity against the PM2.5 at its scheduled hour versus the cleanest available hour, and moves it to the cleanest slot that avoids clashes.
3. **Explain with numbers**: every suggestion states its direct impact (micrograms of PM2.5 avoided, kg of CO2 saved).
4. **Reason with AI, safely**: Ask Saans sends the live context (AQI, pollutants, hourly curve, household profile) to Google Gemini. If the model is unavailable, a deterministic expert engine answers from the same live data, so the app never dead-ends.

## How it works

The browser app (vanilla JS, no build step) calls a small zero-dependency Node.js server. The server fetches and caches live air-quality data, computes the CPCB AQI, serves the JSON API and relays chat requests to Gemini with the API key kept server-side. See Architecture and API below.

## Assumptions

- Concentrations come from the Open-Meteo CAMS model (satellite and model based), so values can differ from a nearby ground sensor.
- AQI is computed with CPCB breakpoints from the pollutant concentrations as returned, using the hourly values as the closest available short-term average.
- Plan My Day shifts only the activities the user picks. Fixed commitments such as school or office hours are never moved.
- Exposure savings are estimates based on the hourly PM2.5 curve, not personal medical advice.
- The community pledge wall is a lightweight in-memory counter, not an account system.

## Brand identity

Official brand assets live in `public/brand/`:

- `mark.svg` - the Saans mark: a woman's profile exhaling breath waves, layered teal gradients
- `mark-tile.svg` - the mark in mint on the official deep-teal tile
- `logo-dark.svg` / `logo-light.svg` - full lockups for dark and light backgrounds
- `icon-192.png`, `icon-512.png`, `icon-512-maskable.png`, `apple-touch-icon.png` - app icons
- `og-cover.png` - 1200x630 social share card

Palette: layered teals `#8ACCA9 -> #1B5959` (breath mint to deep teal), tile `#1B5959`, mint `#8FE3C0`, base `#0B1220`, text `#F2F6FF` / muted `#8FA3C8`. Tagline: **Breathe easy. Live smart.** Typeface: Outfit (self-hosted, no CDN).

## Features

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
| Assistant | Google Gemini Flash (`gemini-flash-latest`, AI Studio free tier) | Free |

## Architecture

Zero-dependency Node.js (built-in `http`, `fetch`) — no build step, tiny footprint (<1 MB repo).

```
server.js          HTTP server: one small handler per API route, static hosting, security headers, rate limiting
lib/config.js      All tunables in one place: rate limits, input caps, timeouts, pledge types
lib/validate.js    Pure input validation and sanitising helpers (unit tested)
lib/aqi.js         CPCB Indian AQI computation + Open-Meteo integration (10-min cache)
lib/gemini.js      Gemini client; system prompt carries live AQI context
lib/expert.js      Resilience rules engine (live-data answers when no key/outage)
public/            index.html, styles.css, app.js — responsive, accessible SPA
test/              node:test unit + API tests (26 tests)
```

### API

| Endpoint | Purpose |
|---|---|
| `GET /api/aqi?lat&lon` | Current + 7-day hourly Indian AQI |
| `GET /api/geocode?q` | City search |
| `GET /api/reverse?lat&lon` | Reverse geocode |
| `POST /api/chat` | GenAI assistant `{message, history, context}` |
| `GET/POST /api/pledge(s)` | Community pledge wall |

## Code structure and conventions

- **Small, named units**: each API endpoint is its own documented handler in `server.js`, registered in one route table (`"METHOD /path"`). Request parsing, rate limiting and JSON replies are separate helpers.
- **Validation is pure and tested**: coordinate parsing, chat-context whitelisting and pledge summaries live in `lib/validate.js` with no I/O, so they are covered by unit tests.
- **No magic numbers**: limits, caps and timeouts are named constants in `lib/config.js`.
- **Documented**: every function in `server.js`, `lib/` and `public/app.js` has a JSDoc comment; files start with a header describing their role.
- **Tooling**: `.editorconfig` and `eslint.config.js` define the style (2 spaces, LF, single quotes, strict mode). The app itself keeps zero runtime or build dependencies.
- **Resilience by design**: the AI layer always has a deterministic fallback, and data fetching has timeouts and a short cache.

## Security

- Strict CSP (`default-src 'self'`, `frame-ancestors 'none'`, `object-src 'none'`), `X-Frame-Options: DENY`, `nosniff`, referrer & permissions policies
- Per-IP rate limits (X-Forwarded-For aware) on all API routes: 120/10min reads, 20/10min chat, 10/10min pledges
- 32 KB request body cap; 30s request / 10s header timeouts against slow-connection abuse
- All user input length-capped, type-checked and sanitized server-side; Gemini key lives only in server env, never in the repo or the client
- No inline scripts, no third-party JS, zero npm dependencies (auditable, no supply-chain surface)

### Security audit (Nov 27, 2026)

Scope: frontend, Node API server, data layer, configuration and deployment. Method: manual review plus adversarial smoke tests (path traversal, malformed/oversized bodies, XSS payloads, rate-limit and header checks). No system is ever 100% secure; findings below are what this review verified.

| Severity | Area | Finding | Status |
|---|---|---|---|
| High | XSS | External strings (geocoder place names) injected via `innerHTML` | Fixed: HTML-escaped at insertion; chat renders via `textContent` only |
| High | Rate limiting | Behind Railway's proxy all clients shared one socket IP, making limits global | Fixed: limits key on first `X-Forwarded-For` hop |
| Medium | Rate limiting | Data-proxy GET routes were unlimited (upstream abuse vector) | Fixed: 120 req/10 min per IP |
| Medium | Headers | CSP lacked `frame-ancestors` / `object-src` | Fixed: added |
| Medium | DoS | No request/header timeouts (slow-loris class) | Fixed: 30s request, 10s headers |
| Low | Error leakage | Verified: upstream failures return a generic 502 with no stack or key material | Pass |
| Low | Path traversal | Verified: normalized paths confined to `public/`; traversal attempts return 404 | Pass |
| Low | Secrets | Verified: no keys in code or git history; `.env` ignored; key only in host env | Pass |
| Low | Injection | No SQL/NoSQL (no database); pledge store is a JSON file with atomic writes, values sanitized | Pass |
| Low | Dependencies | Zero npm dependencies - no third-party packages to audit | Pass |

Known accepted risks: CSP keeps `style-src 'unsafe-inline'` because the AQI theme engine sets CSS variables through `el.style`; script-src remains strict `'self'`. Rate limits are per-IP and can be bypassed with rotating IPs; sufficient for this app's abuse profile.

## Accessibility

Semantic landmarks, ARIA tabs/radiogroups/listboxes, keyboard-operable modals and tabs, `prefers-reduced-motion` support, canvas charts paired with text alternatives, WCAG-checked contrast on the dynamic theme.

## Run locally

```bash
node server.js          # http://localhost:3000
GEMINI_API_KEY=… node server.js   # enables the Gemini assistant
npm test                # 26 unit + API tests
npm run lint            # ESLint via npx (no install needed in the app)
npm run check           # syntax check of server and frontend
```

## Deploy

Railway/Render: build command — none; start command `node server.js`; env `GEMINI_API_KEY` (optional, enables full GenAI answers).

---

© 2026 Sahil Gandhe · Built for PromptWars Virtual Challenge 06 — "Urban Air Quality Assistant"
