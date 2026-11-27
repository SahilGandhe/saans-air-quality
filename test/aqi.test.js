'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { subIndex, computeIndianAqi, categoryOf } = require('../lib/aqi');

test('CPCB PM2.5 sub-index bands', () => {
  assert.equal(subIndex('pm2_5', 0), 0);
  assert.equal(subIndex('pm2_5', 30), 50);      // top of Good
  assert.equal(subIndex('pm2_5', 60), 100);     // top of Satisfactory
  assert.equal(subIndex('pm2_5', 90), 200);     // top of Moderate
  assert.equal(subIndex('pm2_5', 120), 300);    // top of Poor
  assert.equal(subIndex('pm2_5', 250), 400);    // top of Very Poor
  assert.equal(subIndex('pm2_5', 380), 500);    // top of Severe
});

test('CO converts µg/m³ to mg/m³ before indexing', () => {
  assert.equal(subIndex('carbon_monoxide', 1000), 50);   // 1.0 mg/m³
  assert.equal(subIndex('carbon_monoxide', 2000), 100);  // 2.0 mg/m³
});

test('max sub-index wins and dominant pollutant is reported', () => {
  const r = computeIndianAqi({ pm2_5: 85, pm10: 150, nitrogen_dioxide: 40, sulphur_dioxide: 10, ozone: 60, carbon_monoxide: 900 });
  assert.equal(r.aqi, 183);
  assert.equal(r.dominant, 'pm2_5');
});

test('category boundaries follow CPCB labels', () => {
  assert.equal(categoryOf(50).label, 'Good');
  assert.equal(categoryOf(51).label, 'Satisfactory');
  assert.equal(categoryOf(100).label, 'Satisfactory');
  assert.equal(categoryOf(101).label, 'Moderate');
  assert.equal(categoryOf(201).label, 'Poor');
  assert.equal(categoryOf(301).label, 'Very Poor');
  assert.equal(categoryOf(401).label, 'Severe');
});

test('null/NaN concentrations are skipped, not zeroed', () => {
  const r = computeIndianAqi({ pm2_5: null, pm10: NaN });
  assert.equal(r.aqi, null);
  assert.equal(r.dominant, null);
});
