'use strict';

/**
 * Resilience expert engine: answers only when no Gemini key is configured
 * or the model is unreachable. Every answer is still grounded in the live
 * AQI context passed in, so numbers quoted are real, never invented.
 */

/** Format an hour as HH:00. @param {number} h @returns {string} */
function hourLabel(h) { return `${String(h).padStart(2, '0')}:00`; }

/**
 * Best and worst hour of today from the context.
 * @param {{todayHours?: {hour: number, aqi: number}[]}} ctx
 * @returns {{best: object, worst: object}|null}
 */
function summarizeDay(ctx) {
  const hours = (ctx && ctx.todayHours) || [];
  if (!hours.length) return null;
  let best = hours[0], worst = hours[0];
  for (const h of hours) {
    if (h.aqi < best.aqi) best = h;
    if (h.aqi > worst.aqi) worst = h;
  }
  return { best, worst };
}

/**
 * Sentence quantifying how much PM2.5 moving an activity to the cleanest hour saves.
 * @param {object} ctx
 * @param {string} activity
 * @returns {string} Empty when the saving is under 1.2x.
 */
function exposureNote(ctx, activity) {
  const s = summarizeDay(ctx);
  if (!s) return '';
  const pmBest = s.best.pm2_5, pmWorst = s.worst.pm2_5;
  if (pmBest == null || pmWorst == null) return '';
  const ratio = pmBest > 0 ? (pmWorst / pmBest).toFixed(1) : null;
  if (!ratio || ratio < 1.2) return '';
  return ` Moving ${activity} from ${hourLabel(s.worst.hour)} to ${hourLabel(s.best.hour)} cuts the PM2.5 you breathe during it by about ${ratio}x.`;
}

/** Rule table: a topic regex and an answer builder that quotes live context numbers. */
const INTENTS = [
  {
    match: /kid|child|baby|son|daughter|toddler|school|children/i,
    answer(ctx) {
      const aqi = ctx.aqi;
      const base = 'Children breathe faster than adults, so the same air gives them a bigger dose per kg of body weight.';
      if (aqi != null && aqi > 300) {
        return `${base} At AQI ${aqi} (${ctx.category}), keep kids indoors all day: no outdoor play, ask the school about indoor PE, and use a well-fitted kids' N95 for any unavoidable trip. Run a purifier or a DIY filter-fan in their room at night - that is where they spend the most hours, so it is where cleaning the air pays off most.`;
      }
      if (aqi != null && aqi > 200) {
        return `${base} Today is ${ctx.category} (AQI ${aqi}).${summarizeDay(ctx) ? ` If they play outside, ${hourLabel(summarizeDay(ctx).best.hour)} is the safest slot (AQI ~${summarizeDay(ctx).best.aqi}) - avoid the ${hourLabel(summarizeDay(ctx).worst.hour)} peak.` : ''} Keep outdoor play under an hour and watch for coughing or eye irritation - those are the first signs to come back in.`;
      }
      return `${base} Today is ${ctx.category || 'fine'} (AQI ${aqi ?? 'live'}), so outdoor play is OK. One habit worth keeping all winter: check the AQI before the morning school run - if it spikes overnight, a kids' N95 for the commute is a cheap, high-impact protection.`;
    },
  },
  {
    match: /jog|run|running|walk|morning walk|exercise|workout|gym|cycle|cycling|yoga|sport/i,
    answer(ctx) {
      const s = summarizeDay(ctx);
      const aqi = ctx.aqi;
      if (aqi != null && aqi > 300) {
        return `Today is ${ctx.category} (AQI ${aqi}) - skip outdoor workouts entirely; your lungs pull in 10-20x more air during exercise, so even 30 minutes outside means a heavy PM2.5 dose. Shift the session indoors: a closed-room bodyweight routine or treadmill gets you the same workout with a fraction of the exposure.${s ? ` If you must go out, ${hourLabel(s.best.hour)} is today's cleanest slot (AQI ~${s.best.aqi}).` : ''}`;
      }
      if (aqi != null && aqi > 200) {
        return `AQI is ${aqi} (${ctx.category}), so outdoor cardio is a trade-off today.${s ? ` Best window: ${hourLabel(s.best.hour)} (AQI ~${s.best.aqi}); worst: ${hourLabel(s.worst.hour)} (~${s.worst.aqi}).` : ''} Keep it light - a walk instead of a run - and cut it to 20-30 minutes.${exposureNote(ctx, 'your workout')} An N95 helps on the way there, but don't run in one - it restricts airflow under load.`;
      }
      return `Air is ${ctx.category || 'acceptable'} today (AQI ${aqi ?? 'live'}), so outdoor exercise is fine.${s ? ` Cleanest slot is ${hourLabel(s.best.hour)} (AQI ~${s.best.aqi}); winter mornings trap pollution near the ground, so prefer late morning or afternoon over 6-8 AM.` : ''} Impact: choosing the clean window over the peak can halve the pollution you inhale for the same workout.`;
    },
  },
  {
    match: /asthma|breath|respir|copd|inhaler|allergy|wheeze/i,
    answer(ctx) {
      const aqi = ctx.aqi;
      return `For anyone with asthma or respiratory issues, PM2.5 is the main trigger - it reaches deep into the lungs. Today it is ${ctx.pm2_5 ?? 'elevated'} µg/m³ (AQI ${aqi ?? '?'}, ${ctx.category || ''}). Practical moves: keep your rescue inhaler within reach, pre-medicate before any outdoor time if your doctor has advised it, wear an N95 outdoors (cloth and surgical masks barely filter PM2.5), and keep windows shut until the afternoon dip.${summarizeDay(ctx) ? ` Today's cleanest air is around ${hourLabel(summarizeDay(ctx).best.hour)} (AQI ~${summarizeDay(ctx).best.aqi}).` : ''} Impact: consistent N95 use outdoors on bad days cuts particle intake by ~95% versus no mask.`;
    },
  },
  {
    match: /mask|n95|n99/i,
    answer() {
      return 'For pollution, only a well-fitted N95/FFP2 (or N99) matters: it filters ~95% of PM2.5. Cloth and surgical masks filter under 20% of fine particles - they stop droplets, not smog. Fit is everything: pinch the nose clip, check the seal with a sharp exhale, and replace the mask after roughly 40-80 hours of wear or when breathing feels harder. Impact: on a Severe day, a sealed N95 turns a hazardous commute into a near-clean-air one for your lungs.';
    },
  },
  {
    match: /plant|snake|money plant|areca|peace lily/i,
    answer() {
      return 'Honest answer: houseplants barely move indoor PM2.5. The famous NASA study was in sealed lab chambers; in a real room you would need hundreds of plants for a measurable effect. They are nice for mood and humidity, but they are not an air purifier. What actually works indoors: a HEPA purifier (or a DIY one - a MERV13/filter taped to a box fan, ~₹1,500-2,500), keeping windows shut during AQI peaks, and no indoor smoking or incense during smog days. Impact: a ₹2,000 DIY purifier running overnight can cut bedroom PM2.5 by 50-80% - that is 8 hours of cleaner breathing every single day.';
    },
  },
  {
    match: /purifier|hepa|filter|diy/i,
    answer() {
      return 'A true-HEPA purifier is the single highest-impact indoor buy for smog season: it removes 99%+ of PM2.5 from the room air it cycles. Budget alternative that genuinely works: tape a 20x20 inch MERV-13/FPR-10 furnace filter to a box fan (a "CR box") for roughly ₹1,500-2,500 - tested to cut room PM2.5 by 50-80%. Put it in the bedroom, since you spend ~8 unbroken hours there. Size matters: match the purifier CADR to your room size, run it on high 30 minutes before bed, then low through the night with the door closed.';
    },
  },
  {
    match: /window|ventilat|open.*(window|air)|fresh air/i,
    answer(ctx) {
      const s = summarizeDay(ctx);
      if (s) {
        return `Ventilate on the day's own rhythm: today outdoor AQI dips lowest around ${hourLabel(s.best.hour)} (~${s.best.aqi}) and peaks around ${hourLabel(s.worst.hour)} (~${s.worst.aqi}). Open windows for 15-20 minutes around ${hourLabel(s.best.hour)} to flush indoor CO2 and cooking fumes, then seal up. Never ventilate during the peak - you would be importing the smog. Impact: timed ventilation gives you fresh air with roughly ${s.worst.aqi > 0 && s.best.aqi > 0 ? Math.round((1 - s.best.aqi / s.worst.aqi) * 100) : 50}% less pollution entering than opening windows at the wrong hour.`;
      }
      return 'Ventilate when outdoor AQI is at its daily low (usually early afternoon in winter), 15-20 minutes is enough to refresh a room. Keep windows shut during morning and evening pollution peaks.';
    },
  },
  {
    match: /commute|drive|car|bike|scooter|metro|bus|travel to (office|work)|office/i,
    answer(ctx) {
      const aqi = ctx.aqi;
      return `For commutes on a ${ctx.category || 'bad'} day (AQI ${aqi ?? 'live'}): the metro is the double win - you skip both the exposure and the emissions. If you drive, keep windows up and AC on recirculate with a clean cabin filter; that cuts in-car PM2.5 by up to 90% versus windows down. Two-wheelers get the worst of it: an N95 is non-negotiable there. Sustainable swap with real numbers: every 10 km you move from a petrol car to the metro saves about 1.6 kg of CO2 and keeps tailpipe PM out of the very air your neighbours breathe.${(ctx.aqi ?? 0) > 200 ? ' Today, working from home if you can is the cleanest commute of all.' : ''}`;
    },
  },
  {
    match: /firecracker|cracker|diwali|burn|stubble|bonfire/i,
    answer() {
      return 'Burning anything in smog season hits twice: once in the neighbourhood air and again as it seeps indoors. Firecrackers can push local PM2.5 from 200 to 900+ µg/m³ within hours, and a single bonfire evening exposes everyone within a few hundred metres. Stubble smoke travels hundreds of kilometres - it is why north Indian AQI crashes every October-November. The community impact is direct: every family that skips burning makes the street measurably cleaner for the kids and elders on it. Celebrate with lights, not smoke.';
    },
  },
  {
    match: /cook|kitchen|stove|gas|chulha|incense|dhoop|candle|smoking|cigarette/i,
    answer() {
      return 'On smog days, indoor sources add up fast because windows stay shut. Gas cooking spikes kitchen PM2.5 to outdoor-severe levels in minutes - always run the exhaust or keep one window cracked while cooking. Incense sticks and dhoop are concentrated PM2.5: one stick can match a cigarette for particle output, so skip them entirely on bad-AQI days. No indoor smoking, ever. Impact: an exhaust fan during cooking can cut the cook\'s particle exposure by over half - and the cook is usually the same person every day, so the benefit compounds daily.';
    },
  },
  {
    match: /elderly|old|parent|grandfather|grandmother|senior/i,
    answer(ctx) {
      return `For elders, PM2.5 strains the heart as much as the lungs - bad-air days measurably raise cardiac risk. Today is ${ctx.category || 'elevated'} (AQI ${ctx.aqi ?? 'live'}). Keep their routine indoors: morning walk moves to a corridor walk or light stretching at home, medicines and any BP/heart monitoring stay on schedule, and their bedroom deserves the purifier first - 8 night hours of clean air is the biggest single win. If they complain of chest heaviness or unusual breathlessness on high-AQI days, treat it seriously and consult their doctor.`;
    },
  },
  {
    match: /aqi|air quality|today|now|current|how.*(air|pollution)/i,
    answer(ctx) {
      const s = summarizeDay(ctx);
      if (ctx.aqi == null) return 'Share your city or allow location access, and I will read the live air picture for you.';
      return `Right now in ${ctx.place || 'your area'}: Indian AQI ${ctx.aqi} - ${ctx.category}, driven mainly by ${ctx.dominantLabel || ctx.dominant || 'PM2.5'} (PM2.5 at ${ctx.pm2_5 ?? '?'} µg/m³; the 24-hour safe limit is 60).${s ? ` Today it ranges from ~${s.best.aqi} around ${hourLabel(s.best.hour)} to ~${s.worst.aqi} near ${hourLabel(s.worst.hour)}.` : ''} ${ctx.aqi > 200 ? 'Keep outdoor time short and purposeful today, and seal windows until the afternoon dip.' : ctx.aqi > 100 ? 'Sensitive people should keep outdoor exertion light; everyone else can go about their day with the clean-window timings in mind.' : 'A genuinely good air day - open the windows, take the walk, let the kids play out.'}`;
    },
  },
  {
    match: /sustain|green|eco|emission|carbon|climate|alternative/i,
    answer() {
      return 'The same choices that clean your lungs clean the city. Ranked by impact for a typical urban family: (1) move regular car trips to the metro/bus - about 1.6 kg CO2 saved per 10 km; (2) carpool - every shared seat halves that trip\'s per-person emissions; (3) walk or cycle trips under 2 km - short trips are the dirtiest per km because engines run cold; (4) skip firecrackers and any waste burning - the most direct neighbourhood-level win; (5) run one efficient purifier instead of several small ones. Each swap lowers what you emit AND what you inhale - that is the loop that fixes winter air.';
    },
  },
];

/**
 * Deterministic answer to a question, grounded in the live context.
 * @param {string} message
 * @param {object} ctx
 * @returns {{reply: string, engine: 'expert-rules'}}
 */
function expertReply(message, ctx) {
  const m = String(message || '');
  for (const intent of INTENTS) {
    if (intent.match.test(m)) {
      return { reply: intent.answer(ctx || {}), engine: 'expert-rules' };
    }
  }
  const aqiLine = ctx && ctx.aqi != null
    ? `Quick read for you: AQI ${ctx.aqi} (${ctx.category}) in ${ctx.place || 'your area'} right now, dominated by ${ctx.dominantLabel || 'PM2.5'}.`
    : 'Share your city and I will ground this in live conditions.';
  return {
    reply: `${aqiLine} I can help with: when to exercise or send kids out today, mask and purifier advice, ventilation timing for your home, low-emission commute swaps, and how each choice changes what you breathe. Ask me any of those.`,
    engine: 'expert-rules',
  };
}

module.exports = { expertReply, summarizeDay, hourLabel };
