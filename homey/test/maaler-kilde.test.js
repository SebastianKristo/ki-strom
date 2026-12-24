'use strict';

/**
 * Hva forbruket måles fra (kWh-registeret eller effekten), og hva som skjer når det bytter:
 * nullpunktet hører til én kilde og ett register, det huskes over en omstart, og et register
 * som har hvilt mens effekten ble brukt, gjøres opp når det melder seg igjen.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Stromkalkulator } = require('../lib/stromkalkulator');
const { Spotpriser } = require('../lib/spotpris');
const tariffer = require('../lib/tariffer.json');

const TIME = 3600000;
const MIN = 60000;
const oslo = (aar, mnd, dag, time = 0, min = 0, sek = 0) => kal.osloTilUtc(aar, mnd, dag, time, min) + sek * 1000;
const naer = (a, b, slakk = 1e-6, hva = '') => assert.ok(Math.abs(a - b) <= slakk, `${hva} ${a} ≠ ${b}`);
const ny = (tilstand = {}, innst = {}) => new Stromkalkulator(tilstand, { nettselskap: 'elvia', ...innst }, tariffer);
const kopi = (x) => JSON.parse(JSON.stringify(x));

function flatSpot(fra, til, pris) {
  const s = new Spotpriser();
  for (let t = kal.timestart(fra); t < til; t += TIME) s.leggTil([{ start: t, slutt: t + TIME, pris }]);
  return s;
}

// Tilstand slik 0.8.16 lagret den (ingen `maalt`, `hvilende` eller `forrige_dag`), etter 2,5 timer
// med 2 kW fra kl. 08:00 den 24.11.2026: først med kWh-register, så med bare effektmåling.
const SIST_MS = 1795512600000;      // 24.11.2026 kl. 10:30
const GAMMEL_REGISTER = {
  maler: {
    prover: [[1795512480, 50004.933], [1795512540, 50004.967], [1795512600, 50005]],
    timer: {
      '2026-11-24T07:00': { start: 1795503600, slutt: 1795507200, start_kv: 'malt', slutt_kv: 'malt', kwh: 2, kvalitet: 'malt' },
      '2026-11-24T08:00': { start: 1795507200, slutt: 1795510800, start_kv: 'malt', slutt_kv: 'malt', kwh: 2, kvalitet: 'malt' },
    },
    reset: null,
    sist_lukket: 1795510800,
  },
  doegnmaks: { '2026-11-24': { kw: 2, time: 8 } },
  ukestopper: { '2026-11-23': { kw: 2, dato: '2026-11-24' } },
  kroner: {
    strom_kr: 3.125, stromstotte_kr: 0, energiledd_dag_kr: 1.811875, energiledd_natt_kr: 0, avgifter_kr: 0.508125,
    norgespris_kompensasjon_kr: -0.625, norgespris_differanse_kr: -0.625, kwh: 5, kwh_uten_pris: 0,
  },
  kwh_dag: 5,
  kwh_natt: 0,
  dag: { dato: '2026-11-24', energi_kr: 5.445, kwh: 5 },
  syntetisk_kwh: 0,
  maaned: '2026-11',
  sist: { ms: SIST_MS, kwh: 50005 },
  forrige: null,
  sist_effekt: null,
  startet_ms: 1795503600000,
  sist_prove_ms: SIST_MS,
  sist_okning: SIST_MS,
  fall: null,
};
const GAMMEL_EFFEKT = {
  ...kopi(GAMMEL_REGISTER),
  maler: { ...kopi(GAMMEL_REGISTER.maler), prover: [[1795512480, 4.933333], [1795512540, 4.966667], [1795512600, 5]] },
  syntetisk_kwh: 5,
  sist: { ms: SIST_MS, kwh: 5 },
  sist_effekt: { ms: SIST_MS, w: 2000 },
};

test('tilstand lagret av 0.8.16 lastes: nullpunktet står, og regnskapet fortsetter der det slapp', () => {
  assert.equal(SIST_MS, oslo(2026, 11, 24, 10, 30));
  const spot = flatSpot(SIST_MS - 3 * TIME, SIST_MS + 3 * TIME, 0.5);

  // Med kWh-register
  const t = kopi(GAMMEL_REGISTER);
  const k = ny(t);
  assert.equal(t.maalt, null);
  assert.equal(t.hvilende, null);
  assert.equal(t.forrige_dag, null);
  // Hva nullpunktet er målt med leses ut av det som er lagret; hvilket register er ukjent, og da er det det som er valgt
  assert.equal(k.maalerFra('register', 'maaler1|meter_power'), true);
  assert.equal(k.maalerFra('effekt', 'maaler1|meter_power'), false);
  assert.equal(k.settKilde(SIST_MS + MIN, 'register', 'maaler1|meter_power'), false, 'samme kilde: ikke noe bytte');
  assert.deepEqual(t.sist, { ms: SIST_MS, kwh: 50005 });
  assert.deepEqual(t.maalt, { type: 'register', nokkel: 'maaler1|meter_power' });
  k.energi(SIST_MS + MIN, 50005.033, spot, false);
  const s = k.snapshot(SIST_MS + MIN, spot);
  naer(s.maaned.kwh, 5.033, 1e-9);
  naer(s.idag.kwh, 5.033, 1e-9);
  assert.equal(s.forrige_dag, null);
  assert.deepEqual(s.nettleie.topper.map((x) => x.kw), [2]);
  assert.equal(s.nettleie.maalt_fra, '2026-11-24');

  // Med bare effektmåling: nullpunktet er effektsummen, så registeret mates ikke inn mot det
  const e = kopi(GAMMEL_EFFEKT);
  const ke = ny(e);
  assert.equal(ke.maalerFra('effekt', null), true);
  assert.equal(ke.maalerFra('register', 'maaler1|meter_power.exported'), false);
  assert.equal(ke.settKilde(SIST_MS + MIN, 'effekt', 'maaler1|meter_power.exported'), false);
  ke.effekt(SIST_MS + MIN, 2000, spot);
  naer(ke.snapshot(SIST_MS + MIN, spot).maaned.kwh, 5 + 2 / 60, 0.001);
  assert.deepEqual(e.maalt, { type: 'effekt', nokkel: 'maaler1|meter_power.exported' });

  // Helt tom tilstand (ny installasjon): ingenting er målt, og alt kan mates inn
  const tom = ny({});
  assert.equal(tom.maalerFra('register', 'x|meter_power'), true);
  assert.equal(tom.maalerFra('effekt'), true);
});

test('det som måles huskes i tilstanden: etter en omstart i effektmodus mates ikke registeret inn mot effektsummen', () => {
  const NOKKEL = 'maaler1|meter_power.exported';
  const t0 = oslo(2026, 11, 24, 10, 0);
  const tilstand = {};
  let k = ny(tilstand);
  assert.equal(k.settKilde(t0, 'effekt', NOKKEL), false, 'første kilde er ikke et bytte');
  for (let n = 0; n <= 120; n++) k.effekt(t0 + n * MIN, 2000, null);
  naer(k.snapshot(t0 + 120 * MIN, null).maaned.kwh, 4, 1e-6);

  // Omstart: appen leser tilstanden fra lageret
  const lagret = kopi(tilstand);
  k = ny(lagret);
  assert.deepEqual(lagret.maalt, { type: 'effekt', nokkel: NOKKEL });
  assert.equal(k.maalerFra('register', NOKKEL), false, 'registeret (61,5 kWh) skal ikke mates inn');
  assert.equal(k.maalerFra('effekt', NOKKEL), true);
  assert.equal(k.settKilde(t0 + 123 * MIN, 'effekt', NOKKEL), false);
  for (let n = 123; n <= 183; n++) k.effekt(t0 + n * MIN, 2000, null);
  // Tre minutter omstart (under seks minutter) fylles med effekten fra før: 0,1 kWh. Så én time til.
  const s = k.snapshot(t0 + 183 * MIN, null);
  naer(s.maaned.kwh, 4 + 0.1 + 2, 1e-6);
  assert.ok(Math.max(...s.nettleie.topper.map((x) => x.kw)) <= 2.11);
});

test('et annet register enn det nullpunktet hører til gir nytt nullpunkt, ikke forbruk', () => {
  const A = 'maaler1|meter_power';
  const B = 'maaler1|meter_power.imported';
  const t0 = oslo(2026, 11, 24, 10, 0);
  const k = ny();
  assert.equal(k.settKilde(t0, 'register', A), false);
  for (let n = 0; n <= 120; n++) k.energi(t0 + n * MIN, 50000 + (n * 2) / 60, null, false);
  assert.equal(k.maalerFra('register', A), true);
  assert.equal(k.maalerFra('register', null), true, 'ukjent register regnes som det samme');
  assert.equal(k.maalerFra('register', B), false);
  assert.equal(k.settKilde(t0 + 121 * MIN, 'register', A), false);
  // Brukeren velger et annet register i innstillingene. Det står på 60 kWh.
  assert.equal(k.settKilde(t0 + 121 * MIN, 'register', B), true);
  assert.equal(k.t.sist, null);
  assert.equal(k.maalerFra('register', B), true);
  for (let n = 121; n <= 240; n++) k.energi(t0 + n * MIN, 60 + ((n - 121) * 2) / 60, null, false);
  const s = k.snapshot(t0 + 240 * MIN, null);
  naer(s.maaned.kwh, 4 + (119 * 2) / 60, 0.001);
  // Timen byttet skjedde i (12–13) gir ingen topp
  assert.deepEqual(s.nettleie.topper.map((x) => [x.time, x.kw]), [[10, 2]]);
  assert.deepEqual(Object.values(k.t.maler.timer).map((r) => r.kwh), [2, 2, null, 2]);
});

/**
 * Måler med timeregister (ramme kl. hh:00:10), 3 kW jevnt, slik appen mater kalkulatoren:
 * registeret når det endrer seg, ellers en tick i minuttet (kl. hh:mm:40). `rammer` er timene
 * (klokkeslett) det kommer en ramme i; mellom 13:00:40 og 14:00:40 regner appen fra effekten.
 */
function timeregisterMedHvile(rammer, registerEtter = (sant) => sant) {
  const NOKKEL = 'maaler1|meter_power';
  const start = oslo(2026, 11, 24, 8, 0, 10);
  const k = ny();
  let sett = 50000;
  let fraEffekt = false;
  const hendelser = {};
  k.settKilde(start, 'register', NOKKEL);
  k.energi(start, sett, null, false);
  for (let n = 1; n <= 8 * 60; n++) {
    const ramme = start + n * MIN;                    // hh:mm:10
    const d = kal.osloDeler(ramme);
    if (d.minutt === 0 && rammer.includes(d.time)) {
      sett = registerEtter(50000 + (3 * n) / 60, d.time);
      if (k.maalerFra('register', NOKKEL)) k.energi(ramme, sett, null, false);
    }
    const tick = ramme + 30000;                       // hh:mm:40
    if (d.time === 13 && d.minutt === 0) { hendelser.tilEffekt = k.settKilde(tick, 'effekt', NOKKEL, true); fraEffekt = true; }
    if (d.time === 14 && d.minutt === 0) {
      hendelser.hvilendeFoer = kopi(k.t.hvilende);
      hendelser.tilRegister = k.settKilde(tick, 'register', NOKKEL);
      fraEffekt = false;
    }
    if (fraEffekt) k.effekt(tick, 3000, null); else k.energi(tick, sett, null, false);
    if (d.time === 14 && d.minutt === 0) hendelser.kwhEtterRetur = k.snapshot(tick, null).maaned.kwh;
  }
  return { k, hendelser, s: k.snapshot(start + 8 * 60 * MIN + 30000, null) };
}

test('registeret hviler mens effekten brukes: når det melder seg igjen, føres det som manglet — ikke mer', () => {
  // Rammene kl. 12 og 13 gikk tapt. Fra 13:00:40 regnes det fra effekten; rammen kl. 14 viser alt.
  const { k, hendelser, s } = timeregisterMedHvile([9, 10, 11, 14, 15, 16]);
  assert.equal(hendelser.tilEffekt, true);
  assert.deepEqual(
    { ...hendelser.hvilendeFoer, bokfort: Math.round(hendelser.hvilendeFoer.bokfort * 1000) / 1000 },
    { ms: oslo(2026, 11, 24, 11, 0, 10), kwh: 50009, nokkel: 'maaler1|meter_power', bytte_ms: oslo(2026, 11, 24, 13, 0, 40), bokfort: 2.95 },
  );
  assert.equal(hendelser.tilRegister, true);
  // 9 kWh til rammen kl. 11, 2,95 fra effekten, og resten av det registeret har telt: 18 i alt
  naer(hendelser.kwhEtterRetur, 18, 1e-6, 'etter at registeret er tilbake');
  assert.equal(k.t.hvilende, null);
  naer(s.maaned.kwh, 24, 1e-6, 'hele dagen');
  // Det som ble hentet inn er forbruk, ikke en topp: ingen time over de 3 kW huset brukte
  assert.ok(Math.max(...s.nettleie.topper.map((x) => x.kw)) <= 3.001, JSON.stringify(s.nettleie.topper));
});

test('et register som våkner uten å ha telt videre, eller viser noe urimelig, gir ikke forbruk', () => {
  // Registeret sto stille på ordentlig (feil register): det teller videre derfra — effekten har ført alt
  const stille = timeregisterMedHvile([9, 10, 11, 14, 15, 16], (sant, time) => (time >= 14 ? 50009 + (time - 13) * 0.05 : sant));
  naer(stille.hendelser.kwhEtterRetur, 9 + 2.95, 1e-6);
  assert.equal(stille.k.t.hvilende, null);
  naer(stille.s.maaned.kwh, 9 + 2.95 + 0.1, 1e-6);
  // Måleren er byttet mens registeret hvilte: lavere stand, ingenting å hente
  const byttet = timeregisterMedHvile([9, 10, 11, 14, 15, 16], (sant, time) => (time >= 14 ? 12 + (time - 14) * 3 : sant));
  naer(byttet.hendelser.kwhEtterRetur, 9 + 2.95, 1e-6);
  naer(byttet.s.maaned.kwh, 9 + 2.95 + 6, 1e-6);
  // Et sprang ingen måler kan ha levert på to timer (5000 kWh) føres ikke
  const sprang = timeregisterMedHvile([9, 10, 11, 14, 15, 16], (sant, time) => (time >= 14 ? sant + 5000 : sant));
  naer(sprang.hendelser.kwhEtterRetur, 9 + 2.95, 1e-6);
  assert.equal(sprang.k.t.hvilende, null);
  naer(sprang.s.maaned.kwh, 9 + 2.95 + 6, 1e-6);
});

test('standen som hviler gjelder bare det registeret den ble tatt fra, og et register på null hviler ikke', () => {
  const NOKKEL = 'maaler1|meter_power';
  const t0 = oslo(2026, 11, 24, 10, 0);
  const k = ny();
  k.settKilde(t0, 'register', NOKKEL);
  k.energi(t0, 700, null, false);
  k.energi(t0 + MIN, 700.05, null, false);
  assert.equal(k.settKilde(t0 + 2 * MIN, 'effekt', NOKKEL, true), true);
  assert.equal(k.t.hvilende.kwh, 700.05);
  // Et annet register velges mens det første hviler: standen kastes
  k.settKilde(t0 + 3 * MIN, 'effekt', 'maaler1|meter_power.imported', false);
  assert.equal(k.t.hvilende, null);

  const nullregister = ny();
  nullregister.settKilde(t0, 'register', NOKKEL);
  nullregister.energi(t0, 0, null, false);
  assert.equal(nullregister.settKilde(t0 + MIN, 'effekt', NOKKEL, true), true);
  assert.equal(nullregister.t.hvilende, null);
});

test('negativ effekt er strøm ut av huset: forbruket fra nettet er null, ikke den forrige positive verdien', () => {
  const t0 = oslo(2026, 6, 15, 10, 0);
  const k = ny();
  // Skyer foran sola: annethvert minutt 2 kW inn, annethvert 2 kW ut, i to timer
  for (let n = 0; n <= 120; n++) k.effekt(t0 + n * MIN, n % 2 === 0 ? 2000 : -2000, null);
  naer(k.snapshot(t0 + 120 * MIN, null).maaned.kwh, 2, 1e-6, 'halve tiden på 2 kW');
  // Så ren eksport i fire timer: ingenting bokføres, og timene lukkes med 0 kWh — ikke «mangler»
  for (let n = 121; n <= 360; n++) k.effekt(t0 + n * MIN, -3000, null);
  naer(k.snapshot(t0 + 360 * MIN, null).maaned.kwh, 2 + 2 / 60, 0.001);
  assert.deepEqual(
    Object.values(k.t.maler.timer).map((r) => [kal.osloDeler(r.start * 1000).time, r.kwh]),
    [[10, 1.0167], [11, 1], [12, 0.0167], [13, 0], [14, 0]],
  );
});

test('et register som står stille er bare en måling når den som kaller vet at huset står stille', () => {
  const start = oslo(2026, 11, 24, 8, 0);
  const spot = flatSpot(start, start + 24 * TIME, 0.5);
  // 2 kW jevnt. Måleren er taus i 100 minutter fra 12:10, og appen ticker videre med verdien den
  // sist så. Appen vet ikke at huset står stille (effekten viser 2 kW), så det er ikke en måling.
  const k = ny();
  let sett = 50000;
  for (let t = start; t <= start + 12 * TIME; t += MIN) {
    const taus = t >= start + 250 * MIN && t < start + 350 * MIN;
    if (!taus) sett = 50000 + (2 * (t - start)) / TIME;
    k.energi(t, sett, spot, false);
  }
  const timer = Object.values(k.t.maler.timer);
  assert.equal(timer.length, 12);
  for (const rad of timer) naer(rad.kwh, 2, 0.001, `timen ${new Date(rad.start * 1000).toISOString()}`);
  const s = k.snapshot(start + 12 * TIME, spot);
  assert.deepEqual(s.nettleie.topper.map((x) => x.kw), [2]);
  naer(s.maaned.kwh, 24, 1e-6);

  // Et hus som virkelig står stille (appen ser at effekten er nær null): da er det uendrede
  // registeret en måling, og timene lukkes med 0 kWh.
  const rolig = ny();
  for (let t = start; t <= start + 6 * TIME; t += MIN) rolig.energi(t, 50000 + Math.min(2, (2 * (t - start)) / TIME), spot, true);
  assert.deepEqual(Object.values(rolig.t.maler.timer).map((r) => r.kwh), [2, 0, 0, 0, 0]);
  // Vet vi det ikke (ingen effektmåling), er timene ukjente — ikke null
  const ukjent = ny();
  for (let t = start; t <= start + 6 * TIME; t += MIN) ukjent.energi(t, 50000 + Math.min(2, (2 * (t - start)) / TIME), spot, false);
  assert.deepEqual(Object.values(ukjent.t.maler.timer).map((r) => r.kwh), [2, null, null, null, null]);
});
