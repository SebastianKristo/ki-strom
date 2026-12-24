'use strict';

/**
 * Driftstall: komfort og stabilitet, målt i det som faktisk skjer. Bare observasjon.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Driftstall, DOGN_HUSKES } = require('../lib/driftstall');

const MIN = 60000;
const oslo = (...a) => kal.osloTilUtc(...a);
const rom = (over = {}) => ({ key: 'stue', temp: 22, krav: 22, mal: 22, handling: 'normal', styrt: true, ...over });

/** Kjør `minutter` minutter fra `fra` med samme verdier. `lag(n)` kan gi verdier per minutt. */
function kjor(d, fra, minutter, verdier) {
  for (let n = 0; n <= minutter; n++) d.tick({ ms: fra + n * MIN, styrer: true, harMaaler: true, ...(typeof verdier === 'function' ? verdier(n) : verdier) });
}

test('komfort: tid og grader under kravet, og bare det som er et virkelig avvik', () => {
  const d = new Driftstall({});
  const start = oslo(2026, 11, 10, 7, 0);
  // En time 1,5 °C under kravet, så en time 0,5 °C under, så en time på kravet
  kjor(d, start, 60, { soner: [rom({ temp: 20.5 })] });
  kjor(d, start + 61 * MIN, 59, { soner: [rom({ temp: 21.5 })] });
  kjor(d, start + 121 * MIN, 59, { soner: [rom({ temp: 22.1 })] });
  const r = d.m.dager['2026-11-10'].rom.stue;
  assert.equal(r.m, 180);
  assert.equal(r.k, 60, 'bare timen mer enn 1 °C under kravet');
  assert.equal(r.a, 1.5 * 60 + 0.5 * 60);
  assert.equal(r.v, 0);
  const s = d.sum(start + 180 * MIN, 1).rom[0];
  assert.deepEqual(s, { key: 'stue', maalt_timer: 3, snitt_under: 0.67, for_kaldt_min: 60, for_varmt_min: 0, maks_over: 0.1, uten_temp_min: 0 });
  // Lufting, pause og manuell styring er villet: ikke et avvik. Rom appen ikke styrer, føres ikke.
  const v = new Driftstall({});
  kjor(v, start, 30, { soner: [rom({ temp: 15, handling: 'lufting' }), rom({ key: 'bad', temp: 15, handling: 'pause' }), rom({ key: 'gang', temp: 15, handling: 'manuell' }), rom({ key: 'bod', temp: 5, styrt: false })] });
  const dag = v.m.dager['2026-11-10'];
  assert.deepEqual(dag.rom.stue, { m: 0, a: 0, k: 0, v: 0, o: 0, u: 0 });
  assert.deepEqual(dag.rom.bad, { m: 0, a: 0, k: 0, v: 0, o: 0, u: 0 });
  assert.deepEqual(dag.rom.gang, { m: 0, a: 0, k: 0, v: 0, o: 0, u: 0 });
  assert.equal(dag.rom.bod, undefined);
  // Uten temperatur er det ingenting å måle: det føres som tid uten måling
  const u = new Driftstall({});
  kjor(u, start, 20, { soner: [rom({ temp: null })] });
  assert.deepEqual(u.m.dager['2026-11-10'].rom.stue, { m: 0, a: 0, k: 0, v: 0, o: 0, u: 20 });
});

test('oversving: varmere enn målet teller, men ikke at rommet er varmt rett etter nattsenkingen', () => {
  const d = new Driftstall({});
  const kveld = oslo(2026, 11, 10, 21, 0);
  // Dag: mål 22, rommet holder 22. Kl. 22 faller kravet til 19; rommet er fortsatt 21,8 en time etter.
  kjor(d, kveld, 60, { soner: [rom({ temp: 22 })] });
  kjor(d, kveld + 61 * MIN, 59, { soner: [rom({ temp: 21.8, krav: 19, mal: 19 })] });
  assert.equal(d.m.dager['2026-11-10'].rom.stue.v, 0, 'rommet kjøler seg ned: ikke et oversving');
  assert.equal(d.m.dager['2026-11-10'].rom.stue.o, 0.3, 'største avstand over det (langsomt fallende) målet');
  // Et virkelig oversving: målet er 22, gulvvarmen drar rommet til 24
  const o = new Driftstall({});
  const morgen = oslo(2026, 11, 11, 6, 0);
  kjor(o, morgen, 30, { soner: [rom({ temp: 22 })] });
  kjor(o, morgen + 31 * MIN, 45, (n) => ({ soner: [rom({ temp: n < 20 ? 23.2 : 24 })] }));
  const r = o.m.dager['2026-11-11'].rom.stue;
  assert.equal(r.v, 26, 'minuttene mer enn 1,5 °C over målet');
  assert.equal(r.o, 2);
  assert.equal(r.k, 0);
  // Planen kan legge målet over kravet (forvarming): da måles oversving mot målet, og «for kaldt» mot kravet
  const f = new Driftstall({});
  kjor(f, morgen, 60, { soner: [rom({ temp: 22.6, krav: 21, mal: 23 })] });
  assert.deepEqual(f.m.dager['2026-11-11'].rom.stue, { m: 60, a: 0, k: 0, v: 0, o: 0, u: 0 });
});

test('stabilitet: settpunkt, brytere, måler og timer over grensen', () => {
  const d = new Driftstall({});
  const start = oslo(2026, 11, 10, 17, 0);
  // Timen 17–18 ender på 5,2 kWh mot grensen 4,7; timen 18–19 på 4,72 (under terskelen for å telle)
  for (let n = 0; n <= 120; n++) {
    const ms = start + n * MIN;
    const iTimen = n < 60 ? (n / 59) * 5.2 : n < 120 ? ((n - 60) / 59) * 4.72 : 0;
    d.tick({ ms, styrer: n <= 90, harMaaler: !(n >= 30 && n < 40), soner: [rom()], time: { forbrukt: iTimen, grense: 4.7 } });
  }
  d.settpunkt(start, true); d.settpunkt(start + MIN, true); d.settpunkt(start + 2 * MIN, false);
  d.bryter(start, true); d.bryter(start + 5 * MIN, false); d.bryter(start + 6 * MIN, false);
  const s = d.sum(start + 120 * MIN, 1);
  assert.equal(s.timer_over, 1);
  assert.equal(s.maks_over_kwh, 0.5);
  assert.equal(s.uten_maaler_min, 10);
  assert.equal(s.timer, 2);
  assert.equal(s.styrt_andel, 0.75);
  assert.deepEqual([s.settpunkt, s.settpunkt_feilet, s.brytere, s.brytere_feilet], [2, 1, 1, 2]);
  // Uten timeregnskap (måleren mangler) telles ingen time som over
  const u = new Driftstall({});
  for (let n = 0; n <= 120; n++) u.tick({ ms: start + n * MIN, styrer: true, harMaaler: false, soner: [], time: null });
  assert.equal(u.sum(start + 120 * MIN, 1).timer_over, 0);
  assert.equal(u.sum(start + 120 * MIN, 1).uten_maaler_min, 120);
});

test('oversikten summerer i dag, sju døgn og tretti døgn', () => {
  const d = new Driftstall({});
  const naa = oslo(2026, 11, 30, 12, 0);
  for (let dag = 0; dag < 30; dag++) {
    const start = naa - dag * 86400000 - 60 * MIN;
    kjor(d, start, 60, { soner: [rom({ temp: dag < 7 ? 22 : 20.5 })] });        // eldre enn en uke: 1,5 °C for kaldt
    d.settpunkt(start, true);
  }
  const o = d.oversikt(naa);
  assert.equal(o.idag.settpunkt, 1);
  assert.equal(o.idag.dager, 1);
  assert.equal(o.dogn7.settpunkt, 7);
  assert.equal(o.dogn7.rom[0].for_kaldt_min, 0);
  assert.equal(o.dogn30.settpunkt, 30);
  assert.equal(o.dogn30.rom[0].for_kaldt_min, 23 * 60);
  assert.equal(o.dogn30.rom[0].snitt_under, 1.15);                               // 23 av 30 timer · 1,5 °C
  assert.equal(o.dogn30.fra, '2026-11-01');
  assert.deepEqual(new Driftstall({}).oversikt(naa), { idag: null, dogn7: null, dogn30: null });
});

test('tilstanden er begrenset og tåler feil, hull i tid og en klokke som ikke er stilt', () => {
  const d = new Driftstall({});
  const start = oslo(2026, 1, 1, 12, 0);
  for (let dag = 0; dag < 50; dag++) kjor(d, start + dag * 86400000, 2, { soner: [rom()] });
  const dager = Object.keys(d.m.dager).sort();
  assert.equal(dager.length, DOGN_HUSKES);
  assert.equal(dager[dager.length - 1], '2026-02-19');
  // Et hull på over tre minutter (appen sto) er ikke tid
  const h = new Driftstall({});
  h.tick({ ms: start, soner: [rom({ temp: 15 })] });
  h.tick({ ms: start + 30 * MIN, soner: [rom({ temp: 15 })] });
  assert.equal(h.m.dager['2026-01-01'], undefined);
  h.tick({ ms: start + 31 * MIN, soner: [rom({ temp: 15 })] });
  assert.equal(h.m.dager['2026-01-01'].rom.stue.k, 1);
  // Klokka stilt tilbake: ingen negativ tid
  h.tick({ ms: start, soner: [rom({ temp: 15 })] });
  assert.equal(h.m.dager['2026-01-01'].rom.stue.k, 1);
  // 1970 rett etter oppstart: føres ikke, heller ikke settpunkt og brytere
  d.tick({ ms: 5 * MIN, soner: [rom()] });
  d.tick({ ms: 6 * MIN, soner: [rom()] });
  d.settpunkt(6 * MIN, true); d.bryter(6 * MIN, false);
  assert.equal(d.m.dager['1970-01-01'], undefined);
  // En dag eldre enn alt som huskes velter ingenting
  d.settpunkt(oslo(2024, 5, 5, 12), true);
  assert.equal(Object.keys(d.m.dager).length, DOGN_HUSKES);
  // Ødelagt tilstand gir tomt regnskap
  const feil = new Driftstall({ dager: 'x', ref: [], time: { start: 'y' }, sist: 'z' });
  kjor(feil, start, 2, { soner: [rom({ temp: 15 })] });
  assert.equal(feil.m.dager['2026-01-01'].rom.stue.k, 2);
  const delvis = new Driftstall({ dager: { '2026-01-01': { mi: 5 }, '2025-12-31': null } });
  kjor(delvis, start, 2, { soner: [rom()] });
  delvis.settpunkt(start, false);
  assert.equal(delvis.m.dager['2026-01-01'].sf, 1);
  assert.equal(delvis.sum(start + 2 * MIN, 7).settpunkt_feilet, 1);
  // Rom som er fjernet, etterlater ikke noe «mål» å måle mot
  kjor(feil, start + 10 * MIN, 2, { soner: [] });
  assert.deepEqual(feil.m.ref, {});
});

// ----------------------------------------------------------------------
//  Koblet til Homey (etterlignede enheter)
// ----------------------------------------------------------------------
const { MotorKobling } = require('../kobling/motor');

function kobling() {
  const lager = { motor: { soner: [{ key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 1.5, profil: 'fellesrom', dag: 22, natt: 19, termostater: ['ovn'] }], skygge: false } };
  const k = new MotorKobling({ homey: { settings: { get: (n) => lager[n], set: (n, v) => { lager[n] = JSON.parse(JSON.stringify(v)); } } }, log() {} });
  return { k, lager };
}

test('skriving til termostaten telles, og et forsøk som feilet prøves igjen etter to minutter', async () => {
  const { k, lager } = kobling();
  const naa = oslo(2026, 11, 10, 17, 0);
  const skrevet = [];
  let svarer = false;
  const enheter = {
    ovn: {
      id: 'ovn', name: 'Ovn', available: true,
      capabilitiesObj: { target_temperature: { value: 22, min: 5, max: 30 } },
      async setCapabilityValue({ value }) { if (!svarer) throw new Error('svarer ikke'); skrevet.push(value); },
    },
  };
  k.bilde = { aktiv: true, skygge: false, soner: [{ key: 'stue', settpunkt: 20.5, settpunkt_naa: 22 }] };
  await k._skriv(enheter, naa);
  await k._skriv(enheter, naa + MIN);            // ett minutt etter: for tidlig
  assert.deepEqual(k.drift.sum(naa + MIN, 1).settpunkt_feilet, 1);
  svarer = true;
  await k._skriv(enheter, naa + 2 * MIN);        // to minutter etter feilen: prøves igjen
  assert.deepEqual(skrevet, [20.5]);
  await k._skriv(enheter, naa + 3 * MIN);        // skrevet og bekreftet: ikke på nytt før det har gått ti minutter
  await k._skriv(enheter, naa + 11 * MIN);
  assert.deepEqual(skrevet, [20.5]);
  await k._skriv(enheter, naa + 12 * MIN);
  assert.deepEqual(skrevet, [20.5, 20.5]);
  const s = k.drift.sum(naa + 12 * MIN, 1);
  assert.deepEqual([s.settpunkt, s.settpunkt_feilet], [2, 1]);
  // I skyggemodus skrives og telles ingenting
  k.bilde.skygge = true;
  await k._skriv(enheter, naa + 30 * MIN);
  assert.equal(k.drift.sum(naa + 30 * MIN, 1).settpunkt, 2);
  // Tellingene lagres for seg, og bare når alt lagres eller det har gått en halvtime
  k.lagre();
  assert.equal(lager.motor_drift, undefined);
  k.lagre(true);
  assert.equal(lager.motor_drift.dager['2026-11-10'].sk, 2);
  // … og leses inn igjen ved omstart
  const igjen = new MotorKobling({ homey: { settings: { get: (n) => lager[n], set() {} } }, log() {} });
  assert.equal(igjen.drift.sum(naa + 30 * MIN, 1).settpunkt, 2);
});
