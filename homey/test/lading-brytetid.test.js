'use strict';

/**
 * Minste på- og av-tid for laderen: den slås ikke av og på i takt med stekeovnen.
 *  - etter at appen har slått den av, hviler den i et kvarter før den slås på igjen
 *  - etter at appen har slått den på, står den i minst fem minutter (på laveste trinn) før den
 *    stoppes fordi plassen i timen er brukt opp — unntatt når timen er i ferd med å sprekke
 *  - alle andre stopp (fullt batteri, pause, nattvindu, valgte timer) skjer med en gang, som før
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Lading, STANDARD, MIN_AV_MS, MIN_PAA_MS } = require('../lib/lading');

const MIN = 60000;
const TIME = 60 * MIN;
const NAA = kal.osloTilUtc(2026, 11, 23, 17, 0);
const LADER = { bryter: { enhet: 'lader', kap: 'onoff' }, strom: { enhet: 'lader', kap: 'target_current' }, effekt: { enhet: 'lader', kap: 'measure_power' } };

/** Start laderen slik appen gjør det: vurder, og bokfør at det ble utført. */
function start(l, ms = NAA, ledigKw = 4.0, ekstra = {}) {
  const v = l.vurder({ ms, ledigKw, pa: false, maaltKw: 0, ...ekstra });
  assert.equal(v.handling, 'start');
  l.utfort(v, ms);
  return v;
}

test('tidene er faste verdier i koden, ikke innstillinger: fem minutter på, et kvarter av', () => {
  assert.equal(MIN_PAA_MS, 5 * MIN);
  assert.equal(MIN_AV_MS, 15 * MIN);
  assert.deepEqual(Object.keys(STANDARD).filter((k) => /minP|minAv|brytetid/i.test(k)), []);
});

test('minste på-tid: en lader appen nettopp har slått på, går ned til laveste trinn og stoppes først etter fem minutter', () => {
  const l = new Lading({}, LADER);
  assert.equal(start(l).trinn, 16);

  // Minuttet etter settes kokeplata på: ikke engang 6 A (1,38 kW) får plass.
  const ned = l.vurder({ ms: NAA + MIN, ledigKw: 0.5, pa: true, maaltKw: 3.68 });
  assert.deepEqual([ned.handling, ned.trinn, ned.kw], ['endre', 6, 1.38], 'ned til laveste trinn, ikke av');
  assert.equal(l.m.sist_startet, NAA, 'starten er bokført');
  assert.match(ned.forklaring, /slått på kl\. 17:00 og står på laveste trinn til kl\. 17:05/);
  l.utfort(ned, NAA + MIN);

  for (const m of [2, 3, 4]) {
    const v = l.vurder({ ms: NAA + m * MIN, ledigKw: 0.5, pa: true, maaltKw: 1.38 });
    assert.deepEqual([v.handling, v.trinn, v.kw], ['hold', 6, 1.38], `${m} minutter etter start`);
  }
  // Fem minutter etter start er tiden ute: nå stoppes den.
  const stopp = l.vurder({ ms: NAA + 5 * MIN, ledigKw: 0.5, pa: true, maaltKw: 1.38 });
  assert.equal(stopp.handling, 'stopp');
  l.utfort(stopp, NAA + 5 * MIN);
  assert.deepEqual([l.m.sist_stoppet, l.m.sist_startet, l.m.satt_trinn], [NAA + 5 * MIN, null, null]);
});

test('minste på-tid gjelder ikke når timen er i ferd med å sprekke: da stoppes laderen med en gang', () => {
  const l = new Lading({}, LADER);
  start(l);
  const v = l.vurder({ ms: NAA + MIN, ledigKw: 0.5, pa: true, maaltKw: 3.68, trangt: true });
  assert.equal(v.handling, 'stopp');
  assert.match(v.forklaring, /stopper ladingen/);
  // Også midt i ventetiden, etter at den alt er gått ned til laveste trinn
  const m = new Lading({}, LADER);
  start(m);
  m.utfort(m.vurder({ ms: NAA + MIN, ledigKw: 0.5, pa: true, maaltKw: 3.68 }), NAA + MIN);
  assert.equal(m.vurder({ ms: NAA + 2 * MIN, ledigKw: 0.5, pa: true, maaltKw: 1.38 }).handling, 'hold');
  assert.equal(m.vurder({ ms: NAA + 2 * MIN, ledigKw: 0.5, pa: true, maaltKw: 1.38, trangt: true }).handling, 'stopp');
});

test('minste på-tid: tar ikke laderen imot det laveste trinnet, stoppes den som før — den står ikke tiden ut på et høyt trinn', () => {
  const l = new Lading({}, LADER);
  assert.equal(start(l).trinn, 16);
  const ned = l.vurder({ ms: NAA + MIN, ledigKw: 0.5, pa: true, maaltKw: 3.68 });
  assert.deepEqual([ned.handling, ned.trinn], ['endre', 6]);
  // Spørres det en gang til i samme minutt, er svaret det samme
  assert.equal(l.vurder({ ms: NAA + MIN, ledigKw: 0.5, pa: true, maaltKw: 3.68 }).handling, 'endre');
  // Appen fikk ikke satt ladestrømmen, så utfort() kalles ikke. Minuttet etter står laderen fortsatt på 16 A: av.
  const stopp = l.vurder({ ms: NAA + 2 * MIN, ledigKw: 0.5, pa: true, maaltKw: 3.68 });
  assert.equal(stopp.handling, 'stopp');
  assert.match(stopp.forklaring, /stopper ladingen/);
  // Lot heller ikke bryteren seg skrive, prøves stoppen igjen — ikke det laveste trinnet
  assert.equal(l.vurder({ ms: NAA + 3 * MIN, ledigKw: 0.5, pa: true, maaltKw: 3.68 }).handling, 'stopp');
  l.utfort(stopp, NAA + 3 * MIN);
  assert.equal(l.m.ned_bedt, null);
  // Neste økt begynner uten merket: da bes det ned til laveste trinn igjen, og når det går, står den tiden ut
  const neste = NAA + 30 * MIN;
  start(l, neste);
  const igjen = l.vurder({ ms: neste + MIN, ledigKw: 0.5, pa: true, maaltKw: 3.68 });
  assert.deepEqual([igjen.handling, igjen.trinn], ['endre', 6]);
  l.utfort(igjen, neste + MIN);
  assert.equal(l.m.ned_bedt, null);
  assert.equal(l.vurder({ ms: neste + 2 * MIN, ledigKw: 0.5, pa: true, maaltKw: 1.38 }).handling, 'hold');
  assert.equal(l.vurder({ ms: neste + 4 * MIN, ledigKw: 0.5, pa: true, maaltKw: 1.38 }).handling, 'hold');
});

test('minste av-tid: etter en stopp hviler laderen i et kvarter før den slås på igjen', () => {
  const l = new Lading({}, LADER);
  start(l);
  const stopp = l.vurder({ ms: NAA + 6 * MIN, ledigKw: 0.5, pa: true, maaltKw: 3.68 });
  assert.equal(stopp.handling, 'stopp');
  l.utfort(stopp, NAA + 6 * MIN);

  // Plassen er tilbake minuttet etter — men laderen får hvile.
  const venter = l.vurder({ ms: NAA + 7 * MIN, ledigKw: 4.0, pa: false, maaltKw: 0 });
  assert.deepEqual([venter.handling, venter.trinn, venter.kw], ['av', null, 0]);
  assert.match(venter.forklaring, /slått av kl\. 17:06 og hviler til kl\. 17:21/);
  assert.equal(l.vurder({ ms: NAA + 20 * MIN, ledigKw: 4.0, pa: false, maaltKw: 0 }).handling, 'av');
  const igjen = l.vurder({ ms: NAA + 21 * MIN, ledigKw: 4.0, pa: false, maaltKw: 0 });
  assert.deepEqual([igjen.handling, igjen.trinn], ['start', 16]);
});

test('minste av-tid gjelder uansett hvorfor appen stoppet — også «lad nå» venter hviletiden ut', () => {
  const l = new Lading({}, { ...LADER, soc: { enhet: 'bil', kap: 'measure_battery' } });
  start(l, NAA, 4.0, { soc: 60 });
  // Batteriet er fullt: stopp med en gang, selv om laderen nettopp ble slått på.
  const full = l.vurder({ ms: NAA + 2 * MIN, ledigKw: 4.0, pa: true, maaltKw: 3.68, soc: 80 });
  assert.equal(full.handling, 'stopp');
  l.utfort(full, NAA + 2 * MIN);
  l.ladNaa(NAA + 3 * MIN, 3);
  const venter = l.vurder({ ms: NAA + 3 * MIN, ledigKw: 4.0, pa: false, maaltKw: 0, soc: 79 });
  assert.equal(venter.handling, 'av');
  assert.match(venter.forklaring, /hviler til kl\. 17:17/);
  assert.equal(l.vurder({ ms: NAA + 16 * MIN, ledigKw: 4.0, pa: false, maaltKw: 0, soc: 79 }).handling, 'av');
  assert.equal(l.vurder({ ms: NAA + 17 * MIN, ledigKw: 4.0, pa: false, maaltKw: 0, soc: 79 }).handling, 'start');
});

test('mens laderen hviler etter en stopp, holdes det ikke av plass til den foran varmen', () => {
  const l = new Lading({}, { ...LADER, tilkoblet: { enhet: 'bil', kap: 'alarm_connected' }, minSoc: 60 });
  const maalt = { pa: false, soc: 30, tilkoblet: true, maaltKw: 0 };
  assert.equal(l.forrang({ ms: NAA, ...maalt }), 1.38);
  l.utfort({ handling: 'stopp', trinn: null }, NAA);
  assert.equal(l.forrang({ ms: NAA + MIN, ...maalt }), 0);
  assert.equal(l.forrang({ ms: NAA + 14 * MIN, ...maalt }), 0);
  assert.equal(l.forrang({ ms: NAA + 15 * MIN, ...maalt }), 1.38);
});

test('andre stopp enn plassen i timen skjer med en gang, også rett etter at laderen ble slått på', () => {
  // Fullt batteri
  const full = new Lading({}, { ...LADER, soc: { enhet: 'bil', kap: 'measure_battery' } });
  start(full, NAA, 4.0, { soc: 60 });
  assert.equal(full.vurder({ ms: NAA + MIN, ledigKw: 0.5, pa: true, maaltKw: 3.68, soc: 80 }).handling, 'stopp');
  // Pause fra en Flow
  const pause = new Lading({}, LADER);
  start(pause);
  pause.pauseTil(NAA + TIME);
  const p = pause.vurder({ ms: NAA + MIN, ledigKw: 4.0, pa: true, maaltKw: 3.68 });
  assert.equal(p.handling, 'stopp');
  assert.match(p.forklaring, /pauset til kl\. 18:00/);
  // Nattvinduet er over
  const natt = new Lading({}, { ...LADER, kunNatt: true });
  const morgen = kal.osloTilUtc(2026, 11, 24, 5, 58);
  start(natt, morgen);
  const n = natt.vurder({ ms: morgen + 2 * MIN, ledigKw: 4.0, pa: true, maaltKw: 3.68 });
  assert.equal(n.handling, 'stopp');
  assert.match(n.forklaring, /Nattvinduet/);
  // «Billigste timer»: den valgte timen er over
  const billig = new Lading({}, LADER);
  billig.billigste(NAA + 55 * MIN, 1, NAA + 6 * TIME);
  billig.settTimer(NAA + 55 * MIN, [{ start: NAA, pris: 0.1 }, { start: NAA + TIME, pris: 0.9 }, { start: NAA + 2 * TIME, pris: 0.9 }]);
  start(billig, NAA + 58 * MIN);
  assert.equal(billig.vurder({ ms: NAA + TIME, ledigKw: 4.0, pa: true, maaltKw: 3.68 }).handling, 'stopp');
  // Bilen er trukket ut: laderen røres ikke
  const ute = new Lading({}, { ...LADER, tilkoblet: { enhet: 'bil', kap: 'alarm_connected' } });
  start(ute, NAA, 4.0, { tilkoblet: true });
  assert.equal(ute.vurder({ ms: NAA + MIN, ledigKw: 0.5, pa: true, maaltKw: 0, tilkoblet: false }).handling, 'borte');
});

test('bilen trekkes ut mens laderen står på: neste økt begynner uten gammel på-tid', () => {
  const l = new Lading({}, { ...LADER, tilkoblet: { enhet: 'bil', kap: 'alarm_connected' } });
  start(l, NAA, 4.0, { tilkoblet: true });
  assert.equal(l.vurder({ ms: NAA + MIN, ledigKw: 4.0, pa: true, maaltKw: 0, tilkoblet: false }).handling, 'borte');
  assert.deepEqual([l.m.sist_startet, l.m.satt_trinn], [null, null]);
  // Bilen settes i igjen to minutter senere, laderen står fortsatt på, og det er ikke plass: stopp som før
  assert.equal(l.vurder({ ms: NAA + 3 * MIN, ledigKw: 0.5, pa: true, maaltKw: 0, tilkoblet: true }).handling, 'stopp');
});

test('lagret tilstand fra 0.8.16 lastes: de nye feltene blir «vet ikke»', () => {
  const lagret = { satt_trinn: 16, sist_endret: NAA - 20 * MIN, soc_full: false, kw_maalt: { 16: 3.5 }, modus: null, forrang_hviler_til: null };
  const l = new Lading(lagret, LADER);
  assert.deepEqual([l.m.sist_startet, l.m.sist_stoppet, l.m.forrang_paa_siden, l.m.var_tilkoblet, l.m.ned_bedt], [null, null, null, null, null]);
  assert.deepEqual([l.m.satt_trinn, l.m.sist_endret, l.m.kw_maalt[16]], [16, NAA - 20 * MIN, 3.5], 'det som var lagret, står');
  // Tilstanden tåler en runde gjennom JSON (slik Homey lagrer den)
  const igjen = new Lading(JSON.parse(JSON.stringify(l.m)), LADER);
  assert.deepEqual(igjen.m, l.m);
});

test('en lader appen ikke selv slo på, og tilstand fra 0.8.16, behandles som før: ingen ventetid', () => {
  const gammel = new Lading({ satt_trinn: 16, sist_endret: NAA - 20 * MIN, soc_full: false, kw_maalt: {}, modus: null, forrang_hviler_til: null }, LADER);
  assert.equal(gammel.vurder({ ms: NAA, ledigKw: 0.5, pa: true, maaltKw: 3.68 }).handling, 'stopp');
  const gammelAv = new Lading({ satt_trinn: null, sist_endret: NAA - MIN }, LADER);
  assert.equal(gammelAv.vurder({ ms: NAA, ledigKw: 4.0, pa: false }).handling, 'start', 'sist_endret alene gir ingen hviletid');
  // Slått på for hånd
  assert.equal(new Lading({}, LADER).vurder({ ms: NAA, ledigKw: 0.5, pa: true, maaltKw: 2 }).handling, 'stopp');
  // En gammel start (fem minutter siden), en gammel stopp (et kvarter siden) og en klokke som har gått bakover gir ingen ventetid
  assert.equal(new Lading({ satt_trinn: 6, sist_startet: NAA - 5 * MIN }, LADER).vurder({ ms: NAA, ledigKw: 0.5, pa: true }).handling, 'stopp');
  assert.equal(new Lading({ satt_trinn: 6, sist_startet: NAA + 3 * MIN }, LADER).vurder({ ms: NAA, ledigKw: 0.5, pa: true }).handling, 'stopp');
  assert.equal(new Lading({ sist_stoppet: NAA - 15 * MIN }, LADER).vurder({ ms: NAA, ledigKw: 4.0, pa: false }).handling, 'start');
  assert.equal(new Lading({ sist_stoppet: NAA + 3 * MIN }, LADER).vurder({ ms: NAA, ledigKw: 4.0, pa: false }).handling, 'start');
});

test('lader med bare av/på: holdes på i fem minutter og hviler i et kvarter', () => {
  const l = new Lading({}, { bryter: { enhet: 'bil', kap: 'onoff' }, fastKw: 3.7 });
  const v = l.vurder({ ms: NAA, ledigKw: 4.0, pa: false });
  assert.deepEqual([v.handling, v.kw], ['start', 3.7]);
  l.utfort(v, NAA);
  // Kan ikke gå ned et trinn: står på tiden ut
  const hold = l.vurder({ ms: NAA + MIN, ledigKw: 2.5, pa: true });
  assert.deepEqual([hold.handling, hold.kw], ['hold', 3.7]);
  assert.match(hold.forklaring, /slått på kl\. 17:00 og står på til kl\. 17:05/);
  assert.equal(l.vurder({ ms: NAA + MIN, ledigKw: 2.5, pa: true, trangt: true }).handling, 'stopp');
  const stopp = l.vurder({ ms: NAA + 5 * MIN, ledigKw: 2.5, pa: true });
  assert.equal(stopp.handling, 'stopp');
  l.utfort(stopp, NAA + 5 * MIN);
  assert.equal(l.vurder({ ms: NAA + 6 * MIN, ledigKw: 4.0, pa: false }).handling, 'av');
  assert.equal(l.vurder({ ms: NAA + 19 * MIN, ledigKw: 4.0, pa: false }).handling, 'av');
  assert.equal(l.vurder({ ms: NAA + 20 * MIN, ledigKw: 4.0, pa: false }).handling, 'start');
});

test('en kveld der plassen i timen kommer og går hvert minutt: laderen slås ikke av og på i takt med den', () => {
  const l = new Lading({}, LADER);
  let pa = false;
  let satt = 0;
  let sistPaa = null;
  let sistAv = null;
  const paaTider = [];
  const avTider = [];
  let strombytter = 0;
  for (let m = 0; m < 180; m++) {
    const ms = NAA + m * MIN;
    // Stekeovnens termostat: annethvert minutt er det plass til 8 A (2,0 kW), annethvert til ingenting.
    const ledigKw = m % 2 === 0 ? 2.0 : 0.5;
    const v = l.vurder({ ms, ledigKw, pa, maaltKw: pa ? l.kwFor(satt) : 0 });
    if (v.handling === 'start') {
      if (sistAv !== null) avTider.push((ms - sistAv) / MIN);
      pa = true; satt = v.trinn; sistPaa = ms;
    } else if (v.handling === 'stopp') {
      paaTider.push((ms - sistPaa) / MIN);
      pa = false; satt = 0; sistAv = ms;
    } else if (v.handling === 'endre') {
      satt = v.trinn; strombytter++;
    }
    l.utfort(v, ms);
  }
  const starter = avTider.length + 1;
  assert.ok(starter >= 6, `bilen får fortsatt lade (${starter} starter på tre timer)`);
  assert.ok(starter <= 9, `høyst tre starter i timen, var ${starter}`);
  assert.ok(Math.min(...paaTider) >= 5, `korteste tid på var ${Math.min(...paaTider)} minutter`);
  assert.ok(Math.min(...avTider) >= 15, `korteste hvile var ${Math.min(...avTider)} minutter`);
  assert.ok(strombytter <= starter, `ladestrømmen endres høyst én gang per økt, var ${strombytter}`);
});
