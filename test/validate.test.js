'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  isNum, clampStr, parseCoordinates, sanitizeChatContext, sanitizeChatHistory, summarizePledges,
} = require('../lib/validate');

test('isNum accepts only finite numbers', () => {
  assert.equal(isNum(0), true);
  assert.equal(isNum(-12.5), true);
  assert.equal(isNum(NaN), false);
  assert.equal(isNum(Infinity), false);
  assert.equal(isNum('5'), false);
  assert.equal(isNum(null), false);
});

test('clampStr coerces and truncates', () => {
  assert.equal(clampStr('abcdef', 3), 'abc');
  assert.equal(clampStr(null, 5), '');
  assert.equal(clampStr(undefined, 5), '');
  assert.equal(clampStr(12345, 2), '12');
});

test('parseCoordinates validates ranges and numbers', () => {
  assert.deepEqual(parseCoordinates(new URLSearchParams('lat=28.6&lon=77.2')), { lat: 28.6, lon: 77.2 });
  assert.equal(parseCoordinates(new URLSearchParams('lat=91&lon=10')), null);
  assert.equal(parseCoordinates(new URLSearchParams('lat=10&lon=-181')), null);
  assert.equal(parseCoordinates(new URLSearchParams('lat=abc&lon=10')), null);
});

test('sanitizeChatContext drops unknown fields, clamps strings and checks numbers', () => {
  const ctx = sanitizeChatContext({
    place: 'x'.repeat(200), aqi: 305.6, pm2_5: 'bad', evil: '<script>',
    todayHours: [{ hour: 7.2, aqi: 180.4, pm2_5: 90 }, { hour: 'x', aqi: 1 }, null],
  });
  assert.equal(ctx.place.length, 80);
  assert.equal(ctx.aqi, 306);
  assert.equal(ctx.pm2_5, null);
  assert.equal('evil' in ctx, false);
  assert.deepEqual(ctx.todayHours, [{ hour: 7, aqi: 180, pm2_5: 90 }]);
});

test('sanitizeChatContext tolerates junk input', () => {
  assert.equal(sanitizeChatContext(null).aqi, null);
  assert.deepEqual(sanitizeChatContext('nope').todayHours, []);
});

test('sanitizeChatHistory keeps the last 10 turns with strict roles', () => {
  const raw = Array.from({ length: 15 }, (_, i) => ({ role: i % 2 ? 'assistant' : 'root', text: `m${i}` }));
  const out = sanitizeChatHistory(raw);
  assert.equal(out.length, 10);
  assert.ok(out.every(h => h.role === 'assistant' || h.role === 'user'));
  assert.equal(out[0].text, 'm5');
  assert.deepEqual(sanitizeChatHistory('x'), []);
});

test('summarizePledges counts per type and lists newest first', () => {
  const store = { pledges: [
    { pledgeId: 'carpool', city: 'A', at: '1' },
    { pledgeId: 'carpool', city: 'B', at: '2' },
    { pledgeId: 'no-burn', city: 'C', at: '3' },
  ] };
  const s = summarizePledges(store);
  assert.equal(s.total, 3);
  assert.deepEqual(s.counts, { carpool: 2, 'no-burn': 1 });
  assert.deepEqual(s.recent.map(r => r.city), ['C', 'B', 'A']);
});
