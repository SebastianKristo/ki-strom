'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Sparing } = require('../lib/sparing');

const MIN = 60000;
const naer = (a, b, slakk = 0.011) => assert.ok(Math.abs(a - b) <= slakk, `${a} ≠ ${b}`);

test('sparerapporten: romvarme mot komforttemperatur, bereder mot døgnets snittpris', () => {
  const tilstand = {};
  const s = new Sparing(tilstand);
  let ms = Date.UTC(2026, 11, 1, 0, 0);
  // To timer: rommet bruker 0,5 kW der det ville brukt 0,8 kW på komforttemperatur, til 2 kr/kWh.
  // Berederen trekker 2 kW til 2 kr mens døgnsnittet er 3 kr.
  for (let n = 0; n <= 120; n++) { s.tick({ ms, maaned: '2026-12', pris: 2, dagsnitt: 3, rom: [{ faktiskKw: 0.5, refKw: 0.8 }], berederKw: 2 }); ms += MIN; }
  const d = s.maaned('2026-12');
  naer(d.rom_kr, 0.3 * 2 * 2);
  naer(d.bereder_kr, 2 * 2 * 1);
  naer(d.kr, 1.2 + 4);
  naer(d.rom_kwh_spart, 0.6, 0.05);
  // En dyr time der rommet henter seg inn igjen: sparingen kan gå ned
  for (let n = 0; n < 60; n++) { s.tick({ ms, maaned: '2026-12', pris: 4, dagsnitt: 3, rom: [{ faktiskKw: 1, refKw: 0.8 }], berederKw: 0 }); ms += MIN; }
  naer(s.maaned('2026-12').rom_kr, 1.2 - 0.2 * 4);
  // Et hull i målingene (appen var nede) regnes ikke som tid
  ms += 3 * 3600000;
  s.tick({ ms, maaned: '2026-12', pris: 2, dagsnitt: 3, rom: [{ faktiskKw: 0, refKw: 5 }] });
  naer(s.maaned('2026-12').rom_kr, 0.4);
  // Uten pris føres ingenting; rom uten tall hoppes over
  s.tick({ ms: ms + MIN, maaned: '2026-12', pris: null, rom: [{ faktiskKw: 0, refKw: 5 }] });
  s.tick({ ms: ms + 2 * MIN, maaned: '2026-12', pris: 2, rom: [{ faktiskKw: null, refKw: 5 }] });
  naer(s.maaned('2026-12').rom_kr, 0.4);
  // Ny måned starter på null, og den forrige følger med i bildet
  s.tick({ ms: ms + 3 * MIN, maaned: '2027-01', pris: 2, dagsnitt: 2, rom: [{ faktiskKw: 0, refKw: 1 }] });
  const b = s.bilde('2027-01', '2026-12', { med: 1, totalt: 3 });
  naer(b.kr, 2 / 60);
  assert.equal(b.forrige.maaned, '2026-12');
  assert.deepEqual([b.rom_med, b.rom_totalt], [1, 3]);
  // Tilstanden er det som lagres
  assert.ok(new Sparing(JSON.parse(JSON.stringify(tilstand))).maaned('2026-12').kr > 0);
  assert.equal(new Sparing({}).bilde('2026-12', '2026-11').kr, 0);
});
