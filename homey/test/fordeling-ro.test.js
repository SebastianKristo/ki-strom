'use strict';

/**
 * Fordelingen etter omleggingen: senkede rom regnes med det de faktisk trekker, senkinger går
 * dypt nok til å virke, settpunkt og mål står i ro, og det timen har til gode, kan brukes.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { Motor } = require('../lib/motor');
const { Spotpriser } = require('../lib/spotpris');
const { Vaer } = require('../lib/vaer');
const kal = require('../lib/kalender');

const MIN = 60000;
const TIME = 3600000;
const oslo = (aar, mnd, dag, time = 0, minutt = 0) => kal.osloTilUtc(aar, mnd, dag, time, minutt);
const SONER = [
  { key: 'stue', navn: 'Stue', type: 'panel', prio: 2, nominell: 2.0, profil: 'fellesrom', dag: 22, natt: 19 },
  { key: 'gang', navn: 'Gang', type: 'panel', prio: 4, nominell: 1.0, profil: 'fellesrom', dag: 20, natt: 17 },
  { key: 'bad', navn: 'Bad', type: 'gulv', prio: 1, nominell: 0.7, profil: 'konstant', dag: 24 },
];
const maaling = (temp, effektW = 0, settpunkt = 20) => ({ temp, settpunkt, effektW, levende: true });
const flattVaer = (fra, temp) => new Vaer(Array.from({ length: 48 }, (_, n) => ({ ms: fra + n * TIME, temp })), fra);
const tick = (m, ms, maalinger, ekstra = {}) => m.tick({ ms, kalk: null, spot: new Spotpriser(), vaer: flattVaer(ms - TIME, -5), uteMaalt: -5, totalW: 3000, timeKwh: 1.0, maalinger, ...ekstra });
const rom = (b) => Object.fromEntries(b.soner.map((p) => [p.key, p]));
/** Termostatene står på det appen sist ba om (ellers leses forskjellen som at noen har skrudd på dem). */
const som = (b, temp, effektW) => Object.fromEntries(b.soner.map((p) => [p.key, maaling(temp[p.key], effektW[p.key] || 0, p.settpunkt)]));

test('F1: rom som står kaldere enn det de er senket til, regnes med full effekt i timens prognose', () => {
  // Etter et strømbrudd: alle rom er langt under målet, alle ovnene går, og timen er trang.
  const m = new Motor({}, { soner: SONER, skygge: false });
  const maal = { stue: maaling(17, 2000, 22), gang: maaling(14, 1000, 20), bad: maaling(21, 700, 24) };
  const b = tick(m, oslo(2026, 1, 13, 12, 1), maal, { totalW: 6200, timeKwh: 0.08 });
  const r = rom(b);
  assert.equal(r.gang.handling, 'senket');
  assert.equal(r.gang.settpunkt, 18, 'senket så dypt rommet kan senkes (2 °C) — ovnen varmer det opp dit');
  assert.equal(r.gang.trekk_kw, 1, 'rommet er 4 °C under det senkede settpunktet: ovnen går for fullt');
  // Huset trekker 6,2 kW, og det kommer det til å fortsette med. Før ble gangen regnet til null.
  assert.ok(b.forventet_time_kwh > 6.1, `prognosen ${b.forventet_time_kwh} skal vise det huset faktisk trekker`);
  assert.ok(b.forventet_kw >= 6.2);
  assert.equal(b.status, 'rod');
});

test('et senket rom som er varmere enn det senkede settpunktet, regnes lavt — men ikke til null', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  // Timen er nesten brukt opp: stua (22,1 °C, mål 22, ovnen på) må vike
  const b = tick(m, oslo(2026, 1, 13, 12, 40), { stue: maaling(22.1, 2000, 22), gang: maaling(20.2, 0, 20), bad: maaling(24.2, 0, 24) }, { totalW: 5000, timeKwh: 5.2 });
  const r = rom(b);
  assert.equal(r.stue.handling, 'senket');
  assert.ok(r.stue.settpunkt <= 21.5, 'under romtemperaturen, så termostaten slår av');
  assert.equal(r.stue.trekk_kw, 0.3, '15 % av ovnens 2 kW: rommet kjølner, og ovnen kommer igjen');
});

test('en senking går dypt nok til at termostaten slår av, når det er innenfor det rommet kan senkes', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  // Gangen er 1,1 °C under målet og må vike. En halv grads senking ville latt ovnen stå på.
  const b = tick(m, oslo(2026, 1, 13, 12, 10), { stue: maaling(20.5, 2000, 22), gang: maaling(18.9, 1000, 20), bad: maaling(24.2, 0, 24) }, { totalW: 5500, timeKwh: 1.5 });
  const r = rom(b);
  assert.equal(r.gang.handling, 'senket');
  assert.equal(r.gang.settpunkt, 18, 'settpunktet er under romtemperaturen (18,9)');
});

test('F9: et rom som nettopp er senket, slippes ikke opp igjen før det har stått i tre minutter', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const start = oslo(2026, 1, 13, 12, 20);
  const temp = { stue: 21.5, gang: 19.5, bad: 24.2 };
  let b = tick(m, start, { stue: maaling(21.5, 2000, 22), gang: maaling(19.5, 1000, 20), bad: maaling(24.2, 0, 24) }, { totalW: 5200, timeKwh: 3.8 });
  assert.equal(rom(b).gang.handling, 'senket');
  assert.equal(rom(b).stue.handling, 'senket');
  // Minuttet etter er det god plass igjen (en kjele ble slått av, og ovnene har slått av)
  b = tick(m, start + MIN, som(b, temp, {}), { totalW: 500, timeKwh: 3.82 });
  assert.equal(rom(b).gang.handling, 'senket');
  assert.match(rom(b).gang.forklaring, /Nettopp senket/);
  b = tick(m, start + 2 * MIN, som(b, temp, {}), { totalW: 500, timeKwh: 3.83 });
  assert.equal(rom(b).gang.handling, 'senket');
  b = tick(m, start + 3 * MIN, som(b, temp, {}), { totalW: 500, timeKwh: 3.84 });
  assert.equal(rom(b).stue.handling, 'normal', 'etter tre minutter slippes det viktigste rommet opp');
});

test('F9: ingen rom slippes opp de siste minuttene av timen — den nye timen avgjør', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const temp = { stue: 21.5, gang: 19.5, bad: 24.2 };
  let b = tick(m, oslo(2026, 1, 13, 12, 45), { stue: maaling(21.5, 2000, 22), gang: maaling(19.5, 1000, 20), bad: maaling(24.2, 0, 24) }, { totalW: 5200, timeKwh: 5.2 });
  assert.equal(rom(b).gang.handling, 'senket');
  assert.equal(rom(b).stue.handling, 'senket');
  b = tick(m, oslo(2026, 1, 13, 12, 54), som(b, temp, {}), { totalW: 800, timeKwh: 5.3 });
  assert.equal(rom(b).gang.handling, 'senket');
  assert.match(rom(b).gang.forklaring, /Timen er snart over/);
  assert.equal(rom(b).stue.handling, 'senket');
  // Ved timeskiftet gjelder ingen av ventetidene
  b = tick(m, oslo(2026, 1, 13, 13, 0), som(b, temp, {}), { totalW: 800, timeKwh: 0 });
  assert.equal(rom(b).gang.handling, 'normal');
  assert.equal(rom(b).stue.handling, 'normal');
});

test('F9: et rom som nettopp er sluppet opp, og bare mangler litt, tas av reserven i stedet for å senkes igjen', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const t0 = oslo(2026, 1, 13, 12, 10);
  const temp = { stue: 22.3, gang: 19.5, bad: 24.2 };
  let b = tick(m, t0, { stue: maaling(22.3, 0, 22), gang: maaling(19.5, 1000, 20), bad: maaling(24.2, 0, 24) }, { totalW: 6000, timeKwh: 1.0 });
  assert.equal(rom(b).gang.handling, 'senket');
  b = tick(m, t0 + 4 * MIN, som(b, temp, {}), { totalW: 1000, timeKwh: 1.2 });
  assert.equal(rom(b).gang.handling, 'normal');
  // Minuttet etter mangler det 0,2 kW på at gangen får plass: det er mindre enn reserven
  b = tick(m, t0 + 5 * MIN, som(b, temp, { gang: 1000 }), { totalW: 5850, timeKwh: 1.25 });
  assert.equal(rom(b).gang.handling, 'normal');
  assert.match(rom(b).gang.forklaring, /nettopp sluppet opp/);
  // Mangler det mer enn reserven, senkes det likevel med en gang
  b = tick(m, t0 + 6 * MIN, som(b, temp, { gang: 1000 }), { totalW: 6500, timeKwh: 1.35 });
  assert.equal(rom(b).gang.handling, 'senket');
});

test('F9: målet for et rom står i ro — ett hakk må stå et kvarter, et fall på mer må stå tre minutter', () => {
  const m = new Motor({}, {});
  const t0 = oslo(2026, 1, 13, 12, 5);
  const med = (mal, ekstra = {}) => ({ krav: 22, mal, overstyrt: false, plan: {}, ...ekstra });
  assert.equal(m._roligMaal('stue', t0, med(23)), 23);
  assert.equal(m._roligMaal('stue', t0 + MIN, med(22.5)), 23, 'ett hakk ned: venter');
  assert.equal(m._roligMaal('stue', t0 + 2 * MIN, med(23)), 23);
  assert.equal(m._roligMaal('stue', t0 + 3 * MIN, med(22.5)), 23, 'ventetiden begynner på nytt');
  assert.equal(m._roligMaal('stue', t0 + 17 * MIN, med(22.5)), 23);
  assert.equal(m._roligMaal('stue', t0 + 18 * MIN, med(22.5)), 22.5, 'har stått et kvarter');
  assert.equal(m._roligMaal('stue', t0 + 19 * MIN, med(21)), 22.5, 'fall på mer enn ett hakk: venter tre minutter');
  assert.equal(m._roligMaal('stue', t0 + 22 * MIN, med(21)), 21);
  assert.equal(m._roligMaal('stue', t0 + 23 * MIN, med(22.5)), 22.5, 'stiger mer enn ett hakk (forvarming): med en gang');
  assert.equal(m._roligMaal('stue', t0 + 24 * MIN, med(22, { krav: 21 })), 22, 'kravet er endret: med en gang');
  assert.equal(m._roligMaal('stue', t0 + 25 * MIN, med(22.5, { krav: 21, plan: null })), 22.5, 'planen falt bort: med en gang');
  assert.equal(m._roligMaal('stue', t0 + 26 * MIN, med(22, { krav: 21, plan: null })), 22.5);
  assert.equal(m._roligMaal('stue', oslo(2026, 1, 13, 13, 0), med(22, { krav: 21, plan: null })), 22, 'ny time: med en gang');
});

test('det timen har til gode, kan brukes: tillatt effekt kan gå over trinngrensen, men aldri over den absolutte', () => {
  const m = new Motor({}, { soner: SONER, maalTrinnKw: 5 });
  const kalk = { takForIdag: () => 5 };
  const halv = m.budsjett(oslo(2026, 1, 13, 12, 30), kalk, 1.9, 3.0);
  assert.equal(halv.grense, 4.7);
  assert.equal(halv.tillatt_kw, 5.6, '2,8 kWh igjen på en halv time');
  const mer = m.budsjett(oslo(2026, 1, 13, 12, 30), kalk, 1.0, 3.0);
  assert.equal(mer.tillatt_kw, 6, '3,7 kWh på en halv time er 7,4 kW, men den absolutte grensen er 6');
  const start = m.budsjett(oslo(2026, 1, 13, 12, 0), kalk, 0, 3.0);
  assert.equal(start.tillatt_kw, 4.7, 'ved timens start er det grensen selv');
});

test('går timen over fordi kalde rom ikke kan senkes mer, viker et viktigere rom som alt har kravet sitt', () => {
  // Gangen er 4 °C under målet: den kan senkes 2 °C, men er kaldere enn det, så ovnen går
  // uansett. Stua er viktigere og fikk plass da turen kom til den — men den er varm nok.
  const inn = { totalW: 4000, timeKwh: 4.2 };
  const varm = new Motor({}, { soner: SONER, skygge: false });
  const a = rom(tick(varm, oslo(2026, 1, 13, 12, 30), { stue: maaling(22.1, 2000, 22), gang: maaling(16, 1000, 20), bad: maaling(24.2, 0, 24) }, inn));
  assert.equal(a.gang.handling, 'senket');
  assert.equal(a.gang.trekk_kw, 1, 'gangen trekker fullt selv om den er senket');
  assert.equal(a.stue.handling, 'senket');
  assert.equal(a.stue.settpunkt, 21.5, 'så dypt at termostaten slår av');
  assert.match(a.stue.forklaring, /rommet har det det skal ha/);
  // Er stua selv under kravet sitt, røres den ikke: komfort går foran grensen.
  const kald = new Motor({}, { soner: SONER, skygge: false });
  const b = rom(tick(kald, oslo(2026, 1, 13, 12, 30), { stue: maaling(21.0, 2000, 22), gang: maaling(16, 1000, 20), bad: maaling(24.2, 0, 24) }, inn));
  assert.equal(b.gang.handling, 'senket');
  assert.equal(b.stue.handling, 'normal');
  // Badet (prioritet 1) senkes aldri, heller ikke når det er varmt og timen er over.
  const bad = new Motor({}, { soner: SONER, skygge: false });
  const c = rom(tick(bad, oslo(2026, 1, 13, 12, 30), { stue: maaling(21.0, 2000, 22), gang: maaling(16, 1000, 20), bad: maaling(24.6, 700, 24) }, { totalW: 4700, timeKwh: 4.2 }));
  assert.equal(c.bad.handling, 'normal');
});
