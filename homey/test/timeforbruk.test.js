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

test('timens forbruk overlever en omstart: samme time fortsetter, og hullet fylles med effekten fra før', () => {
  const T = 3600000;
  const foer = new Timeforbruk();
  for (let n = 0; n <= 40; n++) foer.oppdater(10 * T + n * 60000, 3000);       // 40 minutter på 3 kW
  const lagret = JSON.parse(JSON.stringify(foer.tilstand()));
  assert.ok(Math.abs(lagret.kwh - 2.0) < 1e-6);
  // Omstarten tok åtte minutter: de regnes med effekten fra før, og tellingen fortsetter
  const etter = new Timeforbruk(lagret);
  assert.ok(Math.abs(etter.oppdater(10 * T + 48 * 60000, 3000) - 2.4) < 1e-6);
  assert.ok(Math.abs(etter.oppdater(10 * T + 49 * 60000, 3000) - 2.45) < 1e-6);
  // Et vanlig hull på åtte minutter senere summeres ikke
  assert.ok(Math.abs(etter.oppdater(10 * T + 57 * 60000, 3000) - 2.45) < 1e-6);
  // Omstart over et timeskifte: bare det som ligger i den nye timen telles
  for (let n = 41; n <= 55; n++) foer.oppdater(10 * T + n * 60000, 3000);
  const nyTime = new Timeforbruk(JSON.parse(JSON.stringify(foer.tilstand())));
  assert.ok(Math.abs(nyTime.oppdater(11 * T + 2 * 60000, 3000) - 0.1) < 1e-6);
  // Lagret tilstand fra en annen time lenge siden: starter på null
  assert.equal(new Timeforbruk(lagret).oppdater(15 * T + 60000, 3000), 0);
  // Ugyldig lagret tilstand ignoreres
  assert.equal(new Timeforbruk({ time: 'x' }).oppdater(10 * T, 1000), 0);
});
