'use strict';

/**
 * Helligdager i forbruksmønsteret: en helligdag på en hverdag læres og varsles som helg.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Lastprofil } = require('../lib/profil');

const oslo = (...a) => kal.osloTilUtc(...a);

test('en helligdag på en hverdag bruker helgemønsteret og rører ikke ukedagens', () => {
  // 17. mai 2027 er en mandag. 10. mai er en vanlig mandag, 15. mai en lørdag.
  assert.equal(kal.osloDeler(oslo(2027, 5, 17, 12)).ukedag, 0);
  assert.deepEqual(Lastprofil.nokler(oslo(2027, 5, 10, 12)), ['0-12', 'hverdag-12', 't-12']);
  assert.deepEqual(Lastprofil.nokler(oslo(2027, 5, 15, 12)), ['5-12', 'helg-12', 't-12']);
  assert.deepEqual(Lastprofil.nokler(oslo(2027, 5, 17, 12)), ['helg-12', 't-12']);
  // Bevegelige helligdager også: skjærtorsdag 25. mars 2027 og 2. pinsedag 17. mai 2027 (samme dag som grunnlovsdagen)
  assert.deepEqual(Lastprofil.nokler(oslo(2027, 3, 25, 8)), ['helg-8', 't-8']);
  // Første juledag 2026 er en fredag
  assert.deepEqual(Lastprofil.nokler(oslo(2026, 12, 25, 18)), ['helg-18', 't-18']);
  // En helligdag i helgen er en helgedag som før, med sin egen ukedag
  assert.deepEqual(Lastprofil.nokler(oslo(2026, 12, 26, 18)), ['5-18', 'helg-18', 't-18']);

  const p = new Lastprofil({});
  // Ti uker: mandager kl. 12 er huset tomt (0,4 kW), lørdager og søndager lages det lunsj (2,4 kW).
  // Én av de ti mandagene, 29. mars 2027, er 2. påskedag: den hører til helgemønsteret.
  for (let uke = 0; uke < 10; uke++) {
    p.laer(oslo(2027, 3, 1 + uke * 7, 12), 0.4);       // mandager fra 1. mars
    p.laer(oslo(2027, 3, 6 + uke * 7, 12), 2.4);       // lørdager
    p.laer(oslo(2027, 3, 7 + uke * 7, 12), 2.4);       // søndager
  }
  const vanligMandag = p.monster(oslo(2027, 5, 24, 12)).kw;
  const syttende = p.monster(oslo(2027, 5, 17, 12)).kw;
  assert.ok(vanligMandag < 0.6, `vanlig mandag ${vanligMandag}`);
  assert.ok(syttende > 2.2, `17. mai varsles som helg: ${syttende}`);
  // Det som måles på helligdagen, lærer helgemønsteret — ikke mandagens
  const mandagFoer = JSON.stringify(p.m['0-12']);
  const helgFoer = p.m['helg-12'].n;
  p.laer(oslo(2027, 5, 17, 12), 3.0);
  assert.equal(JSON.stringify(p.m['0-12']), mandagFoer);
  assert.equal(p.m['helg-12'].n, helgFoer + 1);
  assert.equal(p.m['hverdag-12'].n, 9, 'heller ikke hverdagsmønsteret (ni vanlige mandager; 2. påskedag telte som helg)');
  assert.equal(p.m['0-12'].n, 9);
});
