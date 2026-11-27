'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const { expertReply } = require('../lib/expert');

const ctx = {
  aqi: 287, category: 'Poor', place: 'Delhi', pm2_5: 112, pm10: 198,
  dominant: 'pm2_5', dominantLabel: 'PM2.5',
  todayHours: [
    { hour: 6, aqi: 310, pm2_5: 130 },
    { hour: 14, aqi: 180, pm2_5: 60 },
    { hour: 21, aqi: 290, pm2_5: 110 },
  ],
};

test('exercise intent uses live best/worst windows', () => {
  const { reply } = expertReply('can I go running this morning?', ctx);
  assert.match(reply, /14:00/);
  assert.match(reply, /06:00/);
  assert.match(reply, /287/);
});

test('mask intent explains N95 filtration', () => {
  const { reply } = expertReply('which mask should I buy', ctx);
  assert.match(reply, /N95/);
  assert.match(reply, /95%/);
});

test('unknown questions steer back without inventing data', () => {
  const { reply } = expertReply('tell me a joke about cricket', ctx);
  assert.match(reply, /287/);            // grounds in live AQI
  assert.match(reply, /I can help with/i);
});

test('every answer quotes only numbers from context', () => {
  const { reply } = expertReply('how is the air today', ctx);
  assert.match(reply, /112/);            // PM2.5 from ctx
  assert.doesNotMatch(reply, /AQI 500/); // no invented spike
});
