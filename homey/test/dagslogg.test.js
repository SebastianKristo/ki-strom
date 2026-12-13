'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { oppdater, DAGER } = require('../lib/dagslogg');

test('dagsloggen: dagens rad erstattes, nye dager legges til, og bare de siste ukene beholdes', () => {
  const logg = [];
  assert.equal(oppdater(logg, '2026-12-01', 3.2, 4.1), true);
  assert.equal(oppdater(logg, '2026-12-01', 7.456, 9.999), false);
  assert.deepEqual(logg, [{ dato: '2026-12-01', kwh: 7.46, kr: 10 }]);
  // En omstart som nullstiller dagen visker ikke ut det som er ført
  oppdater(logg, '2026-12-01', 0.4, 0.5);
  assert.equal(logg[0].kwh, 7.46);
  assert.equal(oppdater(logg, '2026-12-02', 1, null), true);
  assert.equal(logg[1].kr, null);
  // Eldre dato enn den siste, eller manglende tall: ingenting skjer
  assert.equal(oppdater(logg, '2026-11-30', 5, 5), false);
  assert.equal(oppdater(logg, '2026-12-03', null, 5), false);
  assert.equal(logg.length, 2);
  for (let n = 0; n < 60; n++) oppdater(logg, `2027-01-${String(n + 1).padStart(3, '0')}`, n, n);
  assert.equal(logg.length, DAGER);
});
