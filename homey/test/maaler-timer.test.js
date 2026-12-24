'use strict';

/**
 * Timer, døgn og måneder når målingene kommer sent: en måler som er borte over et timeskifte,
 * og en måler som melder registeret én gang i timen — like ETTER at timen, dagen eller måneden
 * er over.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const dagslogg = require('../lib/dagslogg');
const { Stromkalkulator } = require('../lib/stromkalkulator');
const { Spotpriser } = require('../lib/spotpris');
const { Timemaler, nokkel } = require('../lib/timemaler');
const tariffer = require('../lib/tariffer.json');

const TIME = 3600000;
const MIN = 60000;
const oslo = (aar, mnd, dag, time = 0, min = 0, sek = 0) => kal.osloTilUtc(aar, mnd, dag, time, min) + sek * 1000;
const naer = (a, b, slakk = 1e-6, hva = '') => assert.ok(Math.abs(a - b) <= slakk, `${hva} ${a} ≠ ${b}`);
const ny = (innst = {}) => new Stromkalkulator({}, { nettselskap: 'elvia', ...innst }, tariffer);

function flatSpot(fra, til, pris) {
  const s = new Spotpriser();
  for (let t = kal.timestart(fra); t < til; t += TIME) s.leggTil([{ start: t, slutt: t + TIME, pris }]);
  return s;
}

test('en time som ble lukket uten en prøve etter seg, regnes på nytt når prøven kommer', () => {
  const m = new Timemaler({});
  const t0 = Date.UTC(2026, 10, 24, 15, 0) / 1000;
  // 7 kW, én prøve i minuttet. Måleren er borte fra 16:56 til 17:06 — over timeskiftet.
  const lukket = [];
  for (let n = 0; n <= 180; n++) {
    const ts = t0 + n * 60;
    if (!(n > 115 && n < 127)) m.prove(ts, 1000 + (7 * n) / 60);
    for (const rad of m.oppdater(ts)) lukket.push([rad.start, rad.kwh, rad.kvalitet, n]);
  }
  assert.deepEqual(lukket, [
    [t0, 7, 'malt', 60],
    [t0 + 3600, null, 'mangler', 125],        // fem minutter uten prøve etter timeskiftet: lukket som ukjent
    [t0 + 3600, 7, 'estimert', 127],          // prøven kom 17:07: timen regnes mellom 16:55 og 17:07
    [t0 + 7200, 7, 'estimert', 180],
  ]);
  assert.deepEqual(m.m.timer[nokkel(t0 + 3600)], { start: t0 + 3600, slutt: t0 + 7200, start_kv: 'malt', slutt_kv: 'estimert', kwh: 7, kvalitet: 'estimert' });
});

test('kommer ikke prøven før hullet er for langt til å regne over, blir timen stående som ukjent', () => {
  const m = new Timemaler({});
  const t0 = Date.UTC(2026, 10, 24, 15, 0) / 1000;
  const lukket = [];
  // Borte fra 16:56 til 20:29 — over tre timer
  for (let n = 0; n <= 360; n++) {
    const ts = t0 + n * 60;
    if (!(n > 115 && n < 330)) m.prove(ts, 1000 + (7 * n) / 60);
    for (const rad of m.oppdater(ts)) lukket.push([(rad.start - t0) / 3600, rad.kwh]);
    // Mens måleren er borte venter timen 16–17 på en prøve; etter tre timer gis den opp
    if (n === 200) assert.equal(m.m.timer[nokkel(t0 + 3600)].venter, true);
    if (n === 310) assert.equal('venter' in m.m.timer[nokkel(t0 + 3600)], false);
  }
  assert.deepEqual(lukket, [[0, 7], [1, null], [2, null], [3, null], [4, null], [5, null]]);
  for (const rad of Object.values(m.m.timer)) assert.equal('venter' in rad, false, JSON.stringify(rad));
  // Tilstand fra før (rader uten «venter») leses som før
  const gammel = new Timemaler(JSON.parse(JSON.stringify(m.m)));
  assert.deepEqual(gammel.oppdater(t0 + 361 * 60), []);
});

test('et kort utfall over timeskiftet koster ikke døgnets høyeste time', () => {
  const start = oslo(2026, 11, 24, 16, 0);
  const spot = flatSpot(start, start + 6 * TIME, 0.5);
  const k = ny();
  let kwh = 50000;
  let sett = kwh;
  // 2 kW, så middag med 7 kW kl. 17–18, så 2 kW. Måleren er taus 17:56–18:06; appen ticker videre.
  for (let t = start; t <= start + 3 * TIME; t += MIN) {
    const time = kal.osloDeler(t - 1).time;
    if (t > start) kwh += (time === 17 ? 7 : 2) / 60;
    const taus = t > oslo(2026, 11, 24, 17, 55) && t < oslo(2026, 11, 24, 18, 7);
    if (!taus) sett = kwh;
    k.energi(t, sett, spot, false);
  }
  const s = k.snapshot(start + 3 * TIME, spot);
  assert.equal(s.nettleie.topper.length, 1);
  assert.equal(s.nettleie.topper[0].time, 17, JSON.stringify(s.nettleie.topper));
  assert.ok(s.nettleie.topper[0].kw > 6.5 && s.nettleie.topper[0].kw <= 7, `døgnmaks ${s.nettleie.topper[0].kw}`);
  naer(s.maaned.kwh, 11, 1e-6);
});

/**
 * Måler med timeregister: rammen kommer kl. hh:00:10 med standen ved timeskiftet, appen
 * ticker kl. hh:mm:05 — altså like FØR rammen. 3 kW jevnt fra kl. 20:00:10.
 */
function timeregister(k, spot, start, timer, hver = () => {}) {
  let sett = 50000;
  k.energi(start, sett, spot, false);
  for (let n = 1; n <= timer * 60; n++) {
    const tick = start + n * MIN - 5000;      // hh:mm:05
    k.energi(tick, sett, spot, false);
    hver(tick, 'tick');
    if (n % 60 === 0) {
      sett = 50000 + (3 * n) / 60;
      k.energi(start + n * MIN, sett, spot, false);
      hver(start + n * MIN, 'ramme');
    }
  }
}

test('månedens siste time kommer like etter midnatt: den hører til måneden som gikk', () => {
  const start = oslo(2026, 11, 30, 20, 0, 10);
  const spot = flatSpot(start - TIME, start + 8 * TIME, 0.5);
  const k = ny();
  const bilder = {};
  timeregister(k, spot, start, 6, (ms, hva) => {
    if (ms === oslo(2026, 12, 1, 0, 0, 5)) bilder.tick = k.snapshot(ms, spot);
    if (ms === oslo(2026, 12, 1, 0, 0, 10)) bilder.ramme = k.snapshot(ms, spot);
  });
  // Ticket kl. 00:00:05 har rundet måneden: november står med det som er kommet inn (til kl. 23:00:10)
  assert.equal(bilder.tick.maaned.maaned, '2026-12');
  naer(bilder.tick.forrige_maaned.kwh, 9, 1e-6);
  // Rammen kl. 00:00:10 er forbruket 23:00:10–00:00:10. Alt før midnatt er novembers.
  const etter = bilder.ramme;
  naer(etter.forrige_maaned.kwh, 9 + (3 * 3590) / 3600, 0.001, 'november');
  naer(etter.maaned.kwh, (3 * 10) / 3600, 0.001, 'desember');
  naer(etter.forrige_maaned.kwh_dag + etter.forrige_maaned.kwh_natt, etter.forrige_maaned.kwh, 0.002);
  naer(etter.forrige_maaned.strom_kr, (9 + (3 * 3590) / 3600) * 0.5 * 1.25, 0.01, 'kroner følger med');
  // Og resten av natta er desembers
  const slutt = k.snapshot(start + 6 * TIME, spot);
  naer(slutt.forrige_maaned.kwh, 9 + (3 * 3590) / 3600, 0.001);
  naer(slutt.maaned.kwh, 6 + (3 * 10) / 3600, 0.001);
  assert.deepEqual(slutt.forrige_maaned.topper.map((x) => [x.dato, x.time, x.kw]), [['2026-11-30', 20, 3]]);
});

test('dagen som gikk får med seg det som kommer inn like etter midnatt', () => {
  const start = oslo(2026, 11, 24, 20, 0, 10);
  const spot = flatSpot(start - TIME, start + 8 * TIME, 0.5);
  const k = ny();
  const bilder = {};
  timeregister(k, spot, start, 6, (ms) => {
    if (ms === oslo(2026, 11, 24, 23, 59, 5)) bilder.kveld = k.snapshot(ms, spot);
    if (ms === oslo(2026, 11, 25, 0, 0, 5)) bilder.tick = k.snapshot(ms, spot);
    if (ms === oslo(2026, 11, 25, 0, 0, 10)) bilder.ramme = k.snapshot(ms, spot);
  });
  assert.equal(bilder.kveld.forrige_dag, null, 'før midnatt finnes ingen dag før denne');
  naer(bilder.kveld.idag.kwh, 9, 1e-6);
  // Ticket kl. 00:00:05: ny dag, og dagen som gikk står med det som er kommet inn
  assert.equal(bilder.tick.idag.kwh, 0);
  assert.equal(bilder.tick.forrige_dag.dato, '2026-11-24');
  naer(bilder.tick.forrige_dag.kwh, 9, 1e-6);
  // Rammen kl. 00:00:10: timen 23–24 hører til dagen som gikk
  assert.equal(bilder.ramme.forrige_dag.dato, '2026-11-24');
  naer(bilder.ramme.forrige_dag.kwh, 9 + (3 * 3590) / 3600, 0.001);
  naer(bilder.ramme.idag.kwh, (3 * 10) / 3600, 0.001);
  // Kostnaden for dagen som gikk: energien pluss en hel dags del av månedens fastledd
  naer(bilder.ramme.forrige_dag.kostnad_kr, k.t.forrige_dag.energi_kr + bilder.ramme.nettleie.kapasitetsledd / 30, 0.011);
  assert.ok(bilder.ramme.forrige_dag.kostnad_kr > bilder.tick.forrige_dag.kostnad_kr);
  // Dagen står til neste dag er ferdig
  const slutt = k.snapshot(start + 6 * TIME, spot);
  naer(slutt.forrige_dag.kwh, 9 + (3 * 3590) / 3600, 0.001);
  naer(slutt.idag.kwh, 6 + (3 * 10) / 3600, 0.001);
});

test('dagsloggen: en dag som er over kan rettes opp, men aldri ned', () => {
  const logg = [{ dato: '2026-11-23', kwh: 40, kr: 70 }, { dato: '2026-11-24', kwh: 45.99, kr: 80.1 }, { dato: '2026-11-25', kwh: 0.2, kr: 0.5 }];
  assert.equal(dagslogg.rett(logg, '2026-11-24', 53.974, 95.456), true);
  assert.deepEqual(logg[1], { dato: '2026-11-24', kwh: 53.97, kr: 95.46 });
  assert.equal(dagslogg.rett(logg, '2026-11-24', 53.974, 95.456), false, 'samme tall en gang til endrer ingenting');
  assert.equal(dagslogg.rett(logg, '2026-11-24', 12, 20), false, 'tallene for en dag går bare oppover');
  assert.deepEqual(logg[1], { dato: '2026-11-24', kwh: 53.97, kr: 95.46 });
  // Ukjent kostnad lar den gamle stå; ukjent dag legges ikke til; søppel endrer ingenting
  assert.equal(dagslogg.rett(logg, '2026-11-23', 41, null), true);
  assert.deepEqual(logg[0], { dato: '2026-11-23', kwh: 41, kr: 70 });
  assert.equal(dagslogg.rett(logg, '2026-11-20', 30, 50), false);
  assert.equal(dagslogg.rett(logg, null, 30, 50), false);
  assert.equal(dagslogg.rett(logg, '2026-11-24', NaN, 50), false);
  assert.equal(logg.length, 3);
  // Dagens rad føres som før
  assert.equal(dagslogg.oppdater(logg, '2026-11-25', 1.5, 3), false);
  assert.deepEqual(logg[2], { dato: '2026-11-25', kwh: 1.5, kr: 3 });
});
