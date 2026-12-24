'use strict';

/**
 * Minstenivå («forrang»): plassen til laveste ladetrinn holdes bare av foran varmen i et tick
 * der vurder() faktisk ville latt bilen lade med den.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Lading } = require('../lib/lading');

const MIN = 60000;
const TIME = 60 * MIN;
const NAA = kal.osloTilUtc(2026, 11, 23, 17, 0);
const LADER = { bryter: { enhet: 'lader', kap: 'onoff' }, strom: { enhet: 'lader', kap: 'target_current' }, effekt: { enhet: 'lader', kap: 'measure_power' } };
const MED_SENSOR = { ...LADER, tilkoblet: { enhet: 'bil', kap: 'alarm_connected' } };
const lader = (h) => h === 'start' || h === 'hold' || h === 'endre';

/**
 * Ett tick slik appen gjør det: forrang først, så vurder med plassen som ble holdt av.
 * `ledigUtenBil` er det motoren har til overs når ingenting er holdt av.
 */
function tick(l, ms, maalt, ledigUtenBil = 0) {
  const f = l.forrang({ ms, ...maalt });
  const v = l.vurder({ ms, ledigKw: ledigUtenBil + f, forrang: f > 0, ...maalt });
  return { f, v };
}

test('batteriet venter på nedre grense: det holdes ikke av plass til en bil som ikke får lade', () => {
  // Minstenivå 80 % = «stopp ved». Bilen har vært full, står på 79 %, og lader igjen først under 70 %.
  const l = new Lading({}, { ...MED_SENSOR, minSoc: 80 });
  assert.equal(l.vurder({ ms: NAA - 5 * TIME, ledigKw: 5, pa: true, maaltKw: 3.6, soc: 80, tilkoblet: true }).handling, 'stopp');
  let holdtAv = 0;
  for (let n = 0; n < 24 * 60; n += 7) {
    const { f, v } = tick(l, NAA + n * MIN, { pa: false, soc: 79, tilkoblet: true, maaltKw: 0 }, 3);
    if (f > 0) holdtAv += 1;
    assert.equal(v.handling, 'av');
    assert.match(v.forklaring, /lader igjen først under 70 %/);
  }
  assert.equal(holdtAv, 0, 'ingen minutter holdt av foran varmen');
  // Ved øvre grense holdes det heller ikke av noe
  assert.equal(l.forrang({ ms: NAA, pa: false, soc: 80, tilkoblet: true }), 0);
  // Under nedre grense lader bilen igjen, og da har den forrang
  const under = tick(l, NAA + 25 * TIME, { pa: false, soc: 69, tilkoblet: true, maaltKw: 0 });
  assert.equal(under.f, 1.38);
  assert.equal(under.v.handling, 'start');
  // Og på vei opp mellom 70 og 80 % står forrangen: nå sier ikke hysteresen nei
  const opp = tick(l, NAA + 26 * TIME, { pa: true, soc: 75, tilkoblet: true, maaltKw: 1.3 });
  assert.equal(opp.f, 1.38);
  assert.ok(lader(opp.v.handling));
  // forrang() rører ikke hysteresen selv: det er vurder() som husker at batteriet har vært fullt
  const ren = new Lading({}, { ...MED_SENSOR, minSoc: 90 });
  assert.equal(ren.forrang({ ms: NAA, pa: false, soc: 85, tilkoblet: true }), 0);
  assert.equal(ren.m.soc_full, false);
});

test('«billigste timer»: utenfor de valgte timene holdes det ikke av plass, i dem har bilen forrang', () => {
  const l = new Lading({}, { ...MED_SENSOR, minSoc: 60 });
  l.billigste(NAA, 3, NAA + 14 * TIME);                                   // kl. 17: «3 billigste timer innen kl. 07»
  // Før timene er valgt (settTimer kjører etter forrang i samme tick) holdes ingenting av
  assert.equal(l.forrang({ ms: NAA, pa: false, soc: 30, tilkoblet: true, maaltKw: 0 }), 0);
  l.settTimer(NAA, l.vindustimer(NAA).map((t, n) => ({ start: t, pris: n >= 9 && n <= 11 ? 0.3 : 1.0 })));   // billigst kl. 02–05
  let holdtAv = 0;
  for (let n = 0; n < 9 * 60; n += 5) {                                    // kl. 17–02
    const { f, v } = tick(l, NAA + n * MIN, { pa: false, soc: 30, tilkoblet: true, maaltKw: 0 }, 1);
    if (f > 0) holdtAv += 1;
    assert.equal(v.handling, 'av');
  }
  assert.equal(holdtAv, 0);
  const iTimen = tick(l, NAA + 9 * TIME + MIN, { pa: false, soc: 30, tilkoblet: true, maaltKw: 0 });
  assert.equal(iTimen.f, 1.38);
  assert.equal(iTimen.v.handling, 'start');
  // Etter de valgte timene: ingenting holdes av, selv om batteriet fortsatt er under minstenivået
  const etter = tick(l, NAA + 12 * TIME + MIN, { pa: false, soc: 50, tilkoblet: true, maaltKw: 0 }, 1);
  assert.equal(etter.f, 0);
  assert.equal(etter.v.handling, 'av');
  // «Lad nå» er ikke noe hinder
  l.ladNaa(NAA + 12 * TIME + 2 * MIN, 2);
  assert.equal(l.forrang({ ms: NAA + 12 * TIME + 2 * MIN, pa: false, soc: 50, tilkoblet: true, maaltKw: 0 }), 1.38);
});

test('bilen er ikke hjemme og ladestrømmen endres ofte: forrangen går likevel til hvile etter et kvarter', () => {
  // Ingen «tilkoblet»-sensor, gammelt batterinivå (30 %), og ledig effekt som svinger så trinnet stadig endres.
  const l = new Lading({}, { ...LADER, minSoc: 60 });
  let pa = false;
  let holdtAv = 0;
  let endringer = 0;
  let forsteHvile = null;
  for (let n = 0; n < 6 * 60; n++) {
    const ms = NAA + n * MIN;
    const { f, v } = tick(l, ms, { pa, soc: 30, tilkoblet: null, maaltKw: 0 }, Math.floor(n / 9) % 2 ? 0.7 : 2.3);
    if (v.handling === 'start') pa = true;
    if (v.handling === 'stopp') pa = false;
    if (v.handling === 'endre') endringer += 1;
    l.utfort(v, ms);
    if (f > 0) holdtAv += 1;
    if (forsteHvile === null && l.m.forrang_hviler_til) forsteHvile = n;
  }
  assert.ok(endringer > 0, 'trinnet ble endret underveis — det var det som før nullstilte klokka');
  assert.equal(forsteHvile, 15, 'et kvarter etter at laderen ble slått på');
  assert.ok(holdtAv <= 60, `holdt av i ${holdtAv} av 360 minutter`);
  assert.ok(holdtAv >= 15);
});

test('bilen plugges i med lavt batteri mens laderen står på fra forrige økt: forrang med en gang, ikke to timers hvile', () => {
  const l = new Lading({}, { ...MED_SENSOR, minSoc: 60 });
  const morgen = NAA - 9 * TIME;
  // I morges: startet med forrang (50 %), og så kjørte bilen mens laderen sto på
  const start = tick(l, morgen, { pa: false, soc: 50, tilkoblet: true, maaltKw: 0 });
  assert.equal(start.v.handling, 'start');
  l.utfort(start.v, morgen);
  const ute = tick(l, morgen + 30 * MIN, { pa: true, soc: 52, tilkoblet: false, maaltKw: 0 });
  assert.equal(ute.f, 0);
  assert.equal(ute.v.handling, 'borte');
  // Kl. 17 plugges den i med 20 %. Første minutt trekker den ingenting ennå.
  const inn = tick(l, NAA, { pa: true, soc: 20, tilkoblet: true, maaltKw: 0 });
  assert.equal(inn.f, 1.38, 'forrang i det bilen er tilbake');
  assert.equal(l.m.forrang_hviler_til, null);
  assert.ok(lader(inn.v.handling));
  assert.equal(tick(l, NAA + 5 * MIN, { pa: true, soc: 20, tilkoblet: true, maaltKw: 1.3 }).f, 1.38);
  // Også uten at forrang() ble spurt mens bilen var borte (bare vurder): ingen gammel klokke
  const m = new Lading({}, { ...MED_SENSOR, minSoc: 60 });
  m.utfort(m.vurder({ ms: morgen, ledigKw: 4, pa: false, soc: 50, tilkoblet: true, maaltKw: 0 }), morgen);
  m.vurder({ ms: morgen + 30 * MIN, ledigKw: 4, pa: true, soc: 52, tilkoblet: false, maaltKw: 0 });
  assert.equal(m.forrang({ ms: NAA, pa: true, soc: 20, tilkoblet: true, maaltKw: 0 }), 1.38);
  // Trekker den fortsatt ingenting et kvarter etter innplugging, hviler forrangen — som før
  const stille = new Lading({}, { ...MED_SENSOR, minSoc: 60 });
  assert.equal(stille.forrang({ ms: NAA, pa: true, soc: 20, tilkoblet: true, maaltKw: 0 }), 1.38);
  assert.equal(stille.forrang({ ms: NAA + 14 * MIN, pa: true, soc: 20, tilkoblet: true, maaltKw: 0 }), 1.38);
  assert.equal(stille.forrang({ ms: NAA + 15 * MIN, pa: true, soc: 20, tilkoblet: true, maaltKw: 0 }), 0);
  assert.equal(stille.m.forrang_hviler_til, NAA + 15 * MIN + 2 * TIME);
  // Trekkes bilen ut og settes i igjen, begynner det på nytt uten den gamle hvilen
  assert.equal(stille.forrang({ ms: NAA + 20 * MIN, pa: true, soc: 20, tilkoblet: false, maaltKw: 0 }), 0);
  assert.equal(stille.forrang({ ms: NAA + 21 * MIN, pa: true, soc: 20, tilkoblet: true, maaltKw: 0 }), 1.38);
});

test('forrangen hviler, men bilen lader likevel: da er hvilen over', () => {
  const l = new Lading({}, { ...LADER, minSoc: 60 });
  const start = tick(l, NAA, { pa: false, soc: 40, tilkoblet: null, maaltKw: 0 });
  l.utfort(start.v, NAA);
  assert.equal(l.forrang({ ms: NAA + 16 * MIN, pa: true, soc: 40, maaltKw: 0 }), 0, 'ingen strøm et kvarter etter start: hvile');
  assert.equal(l.forrang({ ms: NAA + 17 * MIN, pa: true, soc: 40, maaltKw: 0.4 }), 0, 'litt strøm er ikke nok til å avbryte hvilen');
  assert.equal(l.forrang({ ms: NAA + 18 * MIN, pa: false, soc: 40, maaltKw: 1.3 }), 0, 'en måling uten at laderen står på teller ikke');
  assert.equal(l.forrang({ ms: NAA + 20 * MIN, pa: true, soc: 40, maaltKw: 1.3 }), 1.38, 'bilen lader: forrangen er tilbake');
  assert.equal(l.m.forrang_hviler_til, null);
});
