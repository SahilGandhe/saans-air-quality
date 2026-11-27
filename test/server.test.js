'use strict';
const { test, before, after } = require('node:test');
const assert = require('node:assert/strict');
const { server, rateLimit } = require('../server');

let base, handle;
before(async () => {
  await new Promise(res => { handle = server.listen(0, () => res()); });
  base = `http://127.0.0.1:${handle.address().port}`;
});
after(() => handle.close());

test('health endpoint reports service status', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.ok, true);
  assert.equal(data.service, 'saans');
});

test('security headers are set', async () => {
  const res = await fetch(`${base}/api/health`);
  assert.equal(res.headers.get('x-content-type-options'), 'nosniff');
  assert.equal(res.headers.get('x-frame-options'), 'DENY');
  assert.match(res.headers.get('content-security-policy'), /default-src 'self'/);
});

test('static index serves with HTML content type', async () => {
  const res = await fetch(`${base}/`);
  assert.equal(res.status, 200);
  assert.match(res.headers.get('content-type'), /text\/html/);
  const body = await res.text();
  assert.match(body, /Saans/);
});

test('geocode rejects short queries', async () => {
  const res = await fetch(`${base}/api/geocode?q=a`);
  assert.equal(res.status, 400);
});

test('aqi rejects invalid coordinates', async () => {
  const res = await fetch(`${base}/api/aqi?lat=999&lon=0`);
  assert.equal(res.status, 400);
});

test('chat rejects empty message', async () => {
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: '   ' }),
  });
  assert.equal(res.status, 400);
});

test('chat answers through fallback engine without a Gemini key', async () => {
  delete process.env.GEMINI_API_KEY;
  const res = await fetch(`${base}/api/chat`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ message: 'which mask works?', context: { aqi: 250, category: 'Poor' } }),
  });
  assert.equal(res.status, 200);
  const data = await res.json();
  assert.equal(data.engine, 'expert-rules');
  assert.match(data.reply, /N95/);
});

test('pledge validation rejects unknown pledge ids', async () => {
  const res = await fetch(`${base}/api/pledge`, {
    method: 'POST', headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ pledgeId: 'fly-to-moon' }),
  });
  assert.equal(res.status, 400);
});

test('rate limiter trips after the configured limit', () => {
  const key = 'test:' + Math.random();
  for (let i = 0; i < 5; i++) assert.equal(rateLimit(key, 5, 60000), true);
  assert.equal(rateLimit(key, 5, 60000), false);
});

test('path traversal is refused', async () => {
  const res = await fetch(`${base}/../server.js`);
  assert.notEqual(res.status, 200);
  assert.equal(res.headers.get('content-type')?.includes('html') ? (await res.text()).includes('Saans') : true, true);
});
