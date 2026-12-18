'use strict';

/**
 * Timegrensen som forsvarer kapasitetstrinnet: en grense som kan holdes hver dag ut måneden.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const fl = require('../lib/fastledd');
const { Stromkalkulator } = require('../lib/stromkalkulator');
const { Motor } = require('../lib/motor');
const tariffer = require('../lib/tariffer.json');
const sim = require('../scripts/simuler-trinn');

const oslo = (...a) => kal.osloTilUtc(...a);
const naer = (a, b, slakk, hva = '') => assert.ok(Math.abs(a - b) <= slakk, `${hva} ${a} ≠ ${b}`);

/** Elvia i november 2026 med gitte døgnmakser fra den 1. og utover. */
function kalk(topper, innst = {}) {
  const k = new Stromkalkulator({}, { nettselskap: 'elvia', ...innst }, tariffer);
  k.t.maaned = '2026-11';
  topper.forEach((kw, n) => { k.t.doegnmaks[`2026-11-${String(n + 1).padStart(2, '0')}`] = { kw, time: 17 }; });
  return k;
}

const snittTreHoyeste = (verdier) => {
  const t = [...verdier].sort((a, b) => b - a).slice(0, 3);
  return t.reduce((s, v) => s + v, 0) / t.length;
};

test('holdbar grense: det hver gjenstående dag kan ende på uten at snittet går over', () => {
  // Tre eller flere dager igjen: ingen kan gå over terskelen når de kjente dagene ligger under
  assert.equal(fl.holdbarGrense(5, [4.8, 4.1, 3.9], 8), 5);
  assert.equal(fl.holdbarGrense(5, [3, 2.5], 28), 5);
  assert.equal(fl.holdbarGrense(5, [], 30), 5);
  // Én dag er alt over: de andre må ligge så mye under at snittet holder
  assert.equal(fl.holdbarGrense(5, [7, 3], 10), 4);              // 7 + 4 + 4 = 15
  assert.equal(fl.holdbarGrense(5, [7, 4.5], 10), 3.5);          // 7 + 4,5 + 3,5 = 15
  assert.equal(fl.holdbarGrense(5, [6, 6], 5), 3);
  // Kjente dager har alt løftet snittet over: ingenting å hente
  assert.equal(fl.holdbarGrense(5, [6, 6, 4], 5), 0);
  // To dager igjen: begge kan bli blant de tre høyeste
  assert.equal(fl.holdbarGrense(5, [4, 3], 2), 5.5);             // 5,5 + 5,5 + 4 = 15
  // Siste dag: det dagen tåler alene
  assert.equal(fl.holdbarGrense(5, [4, 3], 1), 8);
  assert.equal(fl.holdbarGrense(5, [4.8, 4.1, 3.9], 1), 6.1);
  // Færre enn to kjente dager: de som mangler regnes som om de nådde terskelen
  assert.equal(fl.holdbarGrense(5, [], 1), 5);
  assert.equal(fl.holdbarGrense(5, [3], 1), 7);                  // 3 + 5 + 7 = 15
  assert.equal(fl.holdbarGrense(5, [3], 2), 5);
  // Aldri mer enn det dagen tåler alene, og alltid slik at snittet holder
  let fro = 7;
  const tilf = () => { fro = (fro * 1103515245 + 12345) % 2147483648; return fro / 2147483648; };
  for (let n = 0; n < 500; n++) {
    const terskel = [2, 5, 10, 15][Math.floor(tilf() * 4)];
    const kjente = Array.from({ length: Math.floor(tilf() * 5) }, () => Math.round(tilf() * terskel * 1.4 * 10) / 10);
    const dager = 1 + Math.floor(tilf() * 31);
    const l = fl.holdbarGrense(terskel, kjente, dager);
    const medUkjente = kjente.slice();
    while (medUkjente.length < 2) medUkjente.push(terskel);
    const hva = `${terskel} [${kjente}] ${dager} → ${l}`;
    if (l > 0) {
      assert.ok(snittTreHoyeste(medUkjente.concat(Array(dager).fill(l))) <= terskel + 1e-6, hva);
      // … og litt til hadde ikke holdt
      assert.ok(snittTreHoyeste(medUkjente.concat(Array(dager).fill(l + 0.01))) > terskel, `ikke høyest mulig: ${hva}`);
    } else {
      assert.ok(snittTreHoyeste(medUkjente.concat([0])) > terskel - 1e-6, hva);
    }
    assert.ok(l <= fl.holdbarGrense(terskel, kjente, 1) + 1e-9, `flere dager igjen gir aldri høyere grense: ${hva}`);
  }
});

test('kalkulatoren: trinnet som forsvares, det dagen tåler, og det som holder måneden ut', () => {
  const tidlig = oslo(2026, 11, 3, 17);
  const k = kalk([3.0, 2.5]);
  assert.equal(k.forsvartTerskel(tidlig), 5);
  // I dag alene: 3·5 − 3,0 − 2,5 = 9,5. Hver dag ut måneden: 5,0.
  naer(k.takForIdag(tidlig), 9.5, 1e-9);
  assert.equal(k.holdbartTak(tidlig), 5);
  // Første dag i måneden kjenner vi ingen dager: snittet er 0, så laveste trinn (under 2 kW) står for tur
  const forste = kalk([]);
  const morgen = oslo(2026, 11, 1, 8);
  assert.deepEqual([forste.forsvartTerskel(morgen), forste.takForIdag(morgen), forste.holdbartTak(morgen)], [2, 2, 2]);
  // Siste dag i måneden er de to like
  const siste = oslo(2026, 11, 30, 17);
  naer(k.holdbartTak(siste), k.takForIdag(siste), 1e-9);
  // Ønsket trinn («hold snittet under 10 kW») forsvares i stedet, så lenge det kan nås
  assert.equal(k.forsvartTerskel(tidlig, 10), 10);
  assert.equal(k.holdbartTak(tidlig, 10), 10);
  // Er snittet alt over det ønskede, gjelder neste trinn over snittet
  const over = kalk([6.0, 5.5, 5.2]);
  assert.equal(over.forsvartTerskel(tidlig, 5), 10);
  // Dagens egen topp teller ikke som «andre dager»
  const idag = kalk([3.0, 2.5, 4.9]);                        // den 3. er i dag
  assert.equal(idag.holdbartTak(tidlig), 5);
  // Selskap uten trinn (egendefinert uten egne trinn): ingenting å forsvare
  const uten = new Stromkalkulator({}, { nettselskap: 'custom' }, tariffer);
  assert.equal(uten.forsvartTerskel(tidlig), null);
  assert.equal(uten.holdbartTak(tidlig), null);
  assert.equal(uten.takForIdag(tidlig), null);
});

test('motoren bruker ikke opp slakken tidlig i måneden', () => {
  const m = new Motor({}, { soner: [] });
  // Den 3. med lave topper: før ble timen sluppet til den absolutte grensen (6,0); nå 4,7.
  const tredje = m.grense(oslo(2026, 11, 3, 17), kalk([3.0, 2.5]));
  naer(tredje.kwh, 4.7, 1e-9);
  assert.equal(tredje.type, 'trinn');
  assert.match(tredje.grunn, /trinnet under 5 kW/);
  // Følger huset grensen hver dag, holder trinnet seg hele måneden — med samme grense hver dag.
  const topper = [];
  const grenser = [];
  for (let dag = 1; dag <= 30; dag++) {
    const g = m.grense(oslo(2026, 11, dag, 17), kalk(topper));
    grenser.push(g.kwh);
    topper.push(g.kwh);                                      // dagens høyeste time havner akkurat på grensen
  }
  assert.equal(grenser[0], 3.0, 'den 1. er ingenting kjent: laveste grense til første time over 2 kWh');
  assert.ok(grenser.slice(1, 28).every((g) => Math.abs(g - 4.7) < 1e-9), grenser.join(' '));
  assert.ok(grenser[28] > 4.7 && grenser[29] > 4.7, 'de to siste dagene kan slakken brukes');
  assert.ok(snittTreHoyeste(topper) < 5, `snittet ${snittTreHoyeste(topper)}`);
  // Budsjettet sier hvilken grense som gjelder
  const b = m.budsjett(oslo(2026, 11, 3, 17, 30), kalk([3.0, 2.5]), 1.0, 2.0);
  assert.equal(b.grense_type, 'trinn');
  assert.equal(b.terskel_kw, 5);
});

test('den gamle regelen: to romslige dager, og så laveste grense resten av måneden', () => {
  // Gammel regel: dagen får det den tåler alene (takForIdag). Huset følger grensen hver dag.
  const topper = [];
  const grenser = [];
  for (let dag = 1; dag <= 30; dag++) {
    const tak = kalk(topper).takForIdag(oslo(2026, 11, dag, 17));
    const g = Math.min(6.0, Math.max(3.0, tak - 0.3));
    grenser.push(Math.round(g * 100) / 100);
    topper.push(g);
  }
  assert.deepEqual(grenser.slice(0, 4), [3, 6, 5.7, 3]);
  assert.equal(grenser.slice(3).filter((g) => g === 3).length, 27, 'laveste grense i 27 dager');
  // Med den nye regelen ligger de samme dagene på 4,7 (testen over).
});

test('simulert: i et hus på vippen holder den nye grensen trinnet oftere', () => {
  const hus = { navn: 'lite', tap: 0.07, ovner: 4, bruk: 0.9, bilDager: 0 };
  let gammel = 0;
  let ny = 0;
  const antall = 40;
  for (let n = 0; n < antall; n++) {
    if (sim.maaned('gammel', hus, 3, 500 + n * 31).grunnlag < 5) gammel += 1;
    if (sim.maaned('ny', hus, 3, 500 + n * 31).grunnlag < 5) ny += 1;
  }
  assert.ok(ny > gammel, `ny ${ny} av ${antall}, gammel ${gammel}`);
});
