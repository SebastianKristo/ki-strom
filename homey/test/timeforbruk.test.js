'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Timeforbruk } = require('../lib/timeforbruk');

const MIN = 60000;
const TIME = 3600000;

test('timens forbruk summeres fra effekten, nullstilles ved timeskiftet og tåler hull', () => {
  const t = new Timeforbruk();
  const kl7 = 500000 * TIME;
  assert.equal(t.oppdater(kl7, 6800), 0);
  for (let n = 1; n <= 35; n++) t.oppdater(kl7 + n * MIN, 6800);
  assert.ok(Math.abs(t.kwh - 6.8 * (35 / 60)) < 1e-9, `35 minutter på 6,8 kW: ${t.kwh}`);
  // Timeskiftet: bare det som ligger etter kl. 08 teller i den nye timen
  for (let n = 36; n <= 59; n++) t.oppdater(kl7 + n * MIN, 6800);
  assert.ok(Math.abs(t.oppdater(kl7 + 60 * MIN + 30000, 2000) - 6.8 * (0.5 / 60)) < 1e-9);
  assert.ok(Math.abs(t.oppdater(kl7 + 61 * MIN + 30000, 2000) - (6.8 * (0.5 / 60) + 2.0 / 60)) < 1e-9);
  // Et hull på et kvarter summeres ikke
  const foer = t.kwh;
  assert.equal(t.oppdater(kl7 + 80 * MIN, 2000), foer);
  // Uten effekt og uten noe summert: ukjent
  assert.equal(new Timeforbruk().oppdater(kl7, null), null);
});
