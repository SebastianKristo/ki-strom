'use strict';

/**
 * Fordelingen av timens effekt: det rommene faktisk trekker skal telle i timen, rom som alt er
 * varme skal vike først, og bilen skal aldri få lade på effekt som ikke finnes.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Motor } = require('../lib/motor');
const { Spotpriser } = require('../lib/spotpris');
const { Vaer } = require('../lib/vaer');
const { ferdigLaert } = require('../lib/rommodell');

const TIME = 3600000;
const MIN = 60000;
const oslo = (...a) => kal.osloTilUtc(...a);
const naer = (a, b, slakk, hva = '') => assert.ok(Math.abs(a - b) <= slakk, `${hva} ${a} ≠ ${b}`);

const SONER = [
  { key: 'stue', navn: 'Stue', type: 'panel', prio: 2, nominell: 2.0, profil: 'fellesrom', dag: 22, natt: 19 },
  { key: 'gang', navn: 'Gang', type: 'panel', prio: 4, nominell: 1.0, profil: 'fellesrom', dag: 20, natt: 17 },
  { key: 'bad', navn: 'Bad', type: 'gulv', prio: 1, nominell: 0.7, profil: 'konstant', dag: 24 },
];
const flattVaer = (fra, temp) => new Vaer(Array.from({ length: 48 }, (_, n) => ({ ms: fra + n * TIME, temp })), fra);
const maaling = (temp, effektW = 0, settpunkt = 20) => ({ temp, settpunkt, effektW, levende: true });
const tick = (m, ms, maalinger, ekstra = {}) => m.tick({ ms, kalk: null, spot: new Spotpriser(), vaer: flattVaer(ms - TIME, -5), uteMaalt: -5, totalW: 3000, timeKwh: 1.0, maalinger, ...ekstra });
const rom = (b) => Object.fromEntries(b.soner.map((p) => [p.key, p]));

// ----------------------------------------------------------------------
//  Varme rom som trekker strøm
// ----------------------------------------------------------------------
test('et varmt rom som holder temperaturen med målt effekt, teller i timen', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  // Stua er på 22,1 °C (målet er 22) og ovnen trekker 1500 W. Huset ellers: 1500 W.
  const b = tick(m, oslo(2026, 11, 23, 12, 10), { stue: maaling(22.1, 1500, 22), gang: maaling(20.3, 0, 20), bad: maaling(24.2, 0, 24) });
  const s = rom(b);
  assert.equal(s.stue.trenger, false);
  assert.equal(s.stue.handling, 'normal');
  naer(b.uregulert_kw, 1.5, 1e-9, 'uregulert');
  // Forventet effekt er hele huset: 1,5 kW øvrig + 1,5 kW i stua. Før telte stua ingen steder.
  naer(b.forventet_kw, 3.0, 0.01, 'forventet');
  // Ledig: 6 kW tillatt − 1,5 øvrig − 0,35 reserve − 1,5 i stua
  naer(b.ledig_kw, 6 - 1.5 - 0.35 - 1.5, 0.01, 'ledig');
  assert.equal(b.balanse_kw, b.ledig_kw);
});

test('uten effektmåling ligger rommets trekk i det øvrige forbruket og telles ikke to ganger', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const b = tick(m, oslo(2026, 11, 23, 12, 10), {
    stue: { temp: 22.1, settpunkt: 22, effektW: null, levende: true }, gang: maaling(20.3, 0, 20), bad: maaling(24.2, 0, 24),
  });
  naer(b.uregulert_kw, 3.0, 1e-9, 'uregulert');
  naer(b.forventet_kw, 3.0, 0.01, 'forventet');
});

test('trang time: rom som alt er varme senkes, og holdes nede til timen har plass igjen', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const kl = oslo(2026, 11, 23, 17, 40);
  // 5,6 kWh brukt kl. :40 → 1,2 kW tillatt. Stue og gang er varme, men ovnene går.
  const varmt = { stue: maaling(22.1, 1500, 22), gang: maaling(20.1, 900, 20), bad: maaling(24.1, 700, 24) };
  const b = tick(m, kl, varmt, { totalW: 5200, timeKwh: 5.6 });
  const s = rom(b);
  assert.equal(s.bad.handling, 'normal', 'prioritet 1 røres aldri');
  assert.equal(s.stue.handling, 'senket');
  assert.equal(s.gang.handling, 'senket');
  assert.ok(s.stue.settpunkt < 22 && s.stue.settpunkt >= 20, `stue: ${s.stue.settpunkt}`);
  assert.match(s.stue.forklaring, /rommet er varmt/);
  assert.equal(b.alt_senket, true, 'alt som kan senkes er senket, og timen går likevel over');

  // Ovnene slår av når settpunktet senkes. Det glattede trekket fryses, så rommene ikke slippes
  // opp igjen bare fordi de ikke trekker akkurat nå — det ville gitt av og på hele timen.
  const stille = { stue: maaling(22.0, 0, s.stue.settpunkt), gang: maaling(20.0, 0, s.gang.settpunkt), bad: maaling(24.1, 700, 24) };
  for (let n = 1; n <= 15; n++) {
    const neste = rom(tick(m, kl + n * MIN, stille, { totalW: 2800, timeKwh: 5.6 + n * 0.045 }));
    assert.equal(neste.stue.handling, 'senket', `minutt ${n}`);
    assert.equal(neste.gang.handling, 'senket', `minutt ${n}`);
  }
  naer(m.t.trekk.stue.kw, 1.5, 1e-9, 'frosset trekk');

  // Ny time med god plass: rommene får varmen tilbake.
  const ny = rom(tick(m, kl + 25 * MIN, stille, { totalW: 2800, timeKwh: 0.2 }));
  assert.equal(ny.stue.handling, 'normal');
  assert.equal(ny.stue.settpunkt, 22);
});

test('blant like viktige rom viker det som alt er varmt, før det som trenger varme', () => {
  const soner = [
    { key: 'a', navn: 'Kaldt rom', type: 'panel', prio: 3, nominell: 1.0, profil: 'fellesrom', dag: 21, natt: 18 },
    { key: 'b', navn: 'Varmt rom', type: 'panel', prio: 3, nominell: 1.0, profil: 'fellesrom', dag: 21, natt: 18 },
  ];
  const m = new Motor({}, { soner, skygge: false });
  // Kl. 12:30, 5,2 kWh brukt av 6,0: 0,8 kWh igjen på en halv time = 1,6 kW tillatt. Huset
  // ellers trekker ingenting (prognosen blir minst 0,25), reserven er 0,35: 1,0 kW til rommene.
  // Plass til ett rom på 0,9 kW, ikke to.
  const b = tick(m, oslo(2026, 11, 23, 12, 30), { a: maaling(19.5, 900, 21), b: maaling(21.1, 900, 21) }, { totalW: 1800, timeKwh: 5.2 });
  const s = rom(b);
  assert.equal(s.a.handling, 'normal', 'rommet som trenger varme får den');
  assert.equal(s.b.handling, 'senket', 'rommet som alt er varmt viker');
});

test('rom vi ikke styrer teller med det de trekker, men røres ikke', () => {
  const soner = [SONER[0], { ...SONER[1], styrt: false }, SONER[2]];
  const m = new Motor({}, { soner, skygge: false });
  const b = tick(m, oslo(2026, 11, 23, 12, 10), { stue: maaling(22.1, 0, 22), gang: maaling(19, 1000, 21), bad: maaling(24.2, 0, 24) });
  const s = rom(b);
  assert.equal(s.gang.handling, 'manuell');
  assert.equal(s.gang.settpunkt, null);
  naer(b.uregulert_kw, 2.0, 1e-9, 'uregulert');
  naer(b.forventet_kw, 3.0, 0.01, 'forventet');
  naer(b.ledig_kw, 6 - 2.0 - 0.35 - 1.0, 0.01, 'ledig');
});

test('det glattede trekket følger en termostat som slår av og på', () => {
  const m = new Motor({}, { soner: [SONER[0]], skygge: false });
  const kl = oslo(2026, 11, 23, 10);
  // Ovnen på 2 kW går annethvert minutt: snittet er 1 kW.
  for (let n = 0; n < 90; n++) tick(m, kl + n * MIN, { stue: maaling(22.1, n % 2 ? 2000 : 0, 22) }, { totalW: 2500, timeKwh: 0.5 });
  naer(m.t.trekk.stue.kw, 1.0, 0.1, 'snitt');
  // En gammel verdi bygges det ikke videre på
  tick(m, kl + 5 * TIME, { stue: maaling(22.1, 0, 22) }, { totalW: 500, timeKwh: 0.1 });
  assert.equal(m.t.trekk.stue.kw, 0);
  // Mister rommet effektmålingen, glemmes verdien
  tick(m, kl + 5 * TIME + MIN, { stue: { temp: 22.1, settpunkt: 22, effektW: null, levende: true } }, { totalW: 500, timeKwh: 0.1 });
  assert.equal(m.t.trekk.stue, undefined);
});

test('lagret tilstand fra før uten glattet trekk lastes som den er', () => {
  const gammel = { senket: { stue: 1 }, sist_frigitt: 1, profil: {} };
  const m = new Motor(gammel, { soner: SONER, skygge: false });
  assert.deepEqual(m.t.trekk, {});
  assert.deepEqual(m.t.senket, { stue: 1 });
});

// ----------------------------------------------------------------------
//  Bilen foran varmen
// ----------------------------------------------------------------------
const last = (key, prio, effekt, ekstra = {}) => ({
  key, navn: key, type: 'panel', prio, levende: true, styrt: true, temp: 19, mal: 21, krav: 21, grunn: 'Dag',
  avvik: 2, trenger: true, effekt, lufter: false, pause_til: null, ...ekstra,
});
const budsjett = (tillatt) => ({ tillatt_kw: tillatt, igjen: tillatt / 2, grense: 5 });
const KL = oslo(2026, 11, 23, 18, 30);
// Bilen får det som er igjen pluss plassen som ble holdt av til den (som i HusKobling.etterMotor).
const tilBilen = (f) => Math.max(0, f.balanse + f.forrang_kw);

test('bil under minstenivået: varmen senkes, og bilen får plass til laveste trinn', () => {
  const m = new Motor({}, { soner: [], skygge: false });
  // 3,0 tillatt − 1,0 øvrig − 0,35 reserve = 1,65. Rommet tar 0,8; bilen trenger 1,38.
  const f = m.fordel([last('stue', 2, 0.8)], budsjett(3.0), 1.0, KL, 0, 1.38);
  assert.equal(f.plan[0].handling, 'senket');
  assert.equal(f.forrang_kw, 1.38);
  assert.ok(tilBilen(f) >= 1.38, `bilen får ${tilBilen(f)}`);
});

test('timen er full også uten varmen: bilen lader ikke, og ingen rom senkes for dens skyld', () => {
  const m = new Motor({}, { soner: [], skygge: false });
  // 3,0 tillatt − 1,8 øvrig − 0,35 reserve = 0,85. Rommet (0,8) får plass alene.
  // Med bilen: selv med rommet senket er det bare 0,85 − 0,24 = 0,61 kW — under 1,38.
  const f = m.fordel([last('stue', 2, 0.8)], budsjett(3.0), 1.8, KL, 0, 1.38);
  assert.equal(f.plan[0].handling, 'normal', 'rommet beholder varmen');
  assert.equal(f.forrang_kw, 0);
  assert.ok(tilBilen(f) < 1.38, `bilen får ${tilBilen(f)}`);
  assert.deepEqual(m.t.senket, {});
});

test('huset alene bruker mer enn timen tåler: bilen får ingenting selv om et rom er senket', () => {
  const m = new Motor({}, { soner: [], skygge: false });
  // 3,0 tillatt − 2,5 øvrig − 0,35 reserve = 0,15. Rommet senkes uansett. Før ble «ledig»
  // stoppet på null, og bilen fikk lagt til sine 1,38 kW og ladet hele timen.
  const f = m.fordel([last('stue', 2, 1.0)], budsjett(3.0), 2.5, KL, 0, 1.38);
  assert.equal(f.plan[0].handling, 'senket');
  assert.equal(f.forrang_kw, 0);
  assert.equal(f.ledig, 0);
  assert.ok(f.balanse < 0, `balanse ${f.balanse}`);
  assert.equal(tilBilen(f), 0);
});

test('bilen går foran: et viktigere rom som alt hadde fått plass, senkes også når det må til', () => {
  const m = new Motor({}, { soner: [], skygge: false });
  // 3,63 tillatt − 1,0 øvrig − 0,35 reserve − 1,38 til bilen = 0,9.
  // A (0,8) får plass. B (1,0) senkes og tar likevel 0,3 → 0,2 under. Da må A også vike.
  const f = m.fordel([last('a', 2, 0.8), last('b', 3, 1.0)], budsjett(3.63), 1.0, KL, 0, 1.38);
  const p = Object.fromEntries(f.plan.map((x) => [x.key, x]));
  assert.equal(p.b.handling, 'senket');
  assert.equal(p.a.handling, 'senket');
  assert.match(p.a.forklaring, /elbilen er under minstenivået/);
  assert.equal(f.forrang_kw, 1.38);
  assert.ok(tilBilen(f) >= 1.38, `bilen får ${tilBilen(f)}`);
  assert.deepEqual(Object.keys(m.t.senket).sort(), ['a', 'b']);
});

test('prioritet 1 senkes aldri for bilen', () => {
  const m = new Motor({}, { soner: [], skygge: false });
  // 3,0 − 1,0 − 0,35 − 1,38 = 0,27. Badet (prio 1, 0,7 kW) får varmen uansett → 0,43 under.
  const f = m.fordel([last('bad', 1, 0.7)], budsjett(3.0), 1.0, KL, 0, 1.38);
  assert.equal(f.plan[0].handling, 'normal');
  assert.equal(f.forrang_kw, 0, 'ikke plass til bilen når badet skal ha sitt');
  assert.ok(tilBilen(f) < 1.38);
});

test('uten bil under minstenivået er fordelingen som før', () => {
  const m = new Motor({}, { soner: [], skygge: false });
  const f = m.fordel([last('a', 2, 0.8), last('b', 3, 1.0)], budsjett(2.25), 1.0, KL, 0, 0);
  const p = Object.fromEntries(f.plan.map((x) => [x.key, x.handling]));
  assert.deepEqual(p, { a: 'normal', b: 'senket' });
  assert.equal(f.forrang_kw, 0);
  assert.equal(f.ledig, 0);
});

test('motoren melder balansen og plassen til bilen videre', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const kl = oslo(2026, 11, 23, 12, 10);
  const maalt = { stue: maaling(22.1, 0, 22), gang: maaling(20.3, 0, 20), bad: maaling(24.2, 0, 24) };
  const god = tick(m, kl, maalt, { totalW: 1000, timeKwh: 0.2, forrangKw: 1.38 });
  assert.equal(god.forrang_kw, 1.38);
  assert.equal(god.reservert_kw, 1.38);
  naer(god.forventet_kw, 1.0 + 1.38, 0.01, 'forventet med bilen');
  // Huset alene over grensen: ingenting holdes av, og balansen er under null
  const full = tick(new Motor({}, { soner: SONER, skygge: false }), oslo(2026, 11, 23, 12, 40), maalt, { totalW: 5000, timeKwh: 5.6, forrangKw: 1.38 });
  assert.equal(full.forrang_kw, 0);
  assert.ok(full.balanse_kw < 0, `balanse ${full.balanse_kw}`);
  assert.ok(Math.max(0, full.balanse_kw + full.forrang_kw) < 1.38);
});

// ----------------------------------------------------------------------
//  Laveste bortetemperatur
// ----------------------------------------------------------------------
test('«Laveste bortetemperatur» fra husets innstillinger brukes når bortetemperaturen velges', () => {
  const stue = { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 2, profil: 'fellesrom', dag: 22, natt: 19 };
  const m = new Motor({ modeller: { rom: { stue: ferdigLaert({ r: 2.0, k: 0.05 }) } } }, { soner: [stue], skygge: false, forvarmingMaksTimer: 12 });
  const mildt = Array(36).fill(8);
  // Mildt vær: rommet rekker opp fra hva som helst, så det er bunnen som bestemmer.
  assert.equal(m.bortetemp(stue, mildt), 12, 'standard');
  assert.equal(m.bortetemp(stue, mildt, { ...m.i, borteMinTemp: 15 }), 15);
  assert.equal(m.bortetemp(stue, mildt, { ...m.i, borteMinTemp: '' }), 12, 'tomt felt gir standarden');
  // Lavere enn standarden går også, men aldri under frostsikring (5 °C) — og bare så lavt som
  // rommet rekker å varmes opp fra.
  const lavt = m.bortetemp(stue, mildt, { ...m.i, borteMinTemp: 1 });
  assert.ok(lavt >= 5 && lavt < 12, `lavt: ${lavt}`);

  // Hele veien gjennom motoren: husets innstillinger kommer med konteksten.
  const kl = oslo(2026, 11, 21, 12);
  const borte = (borteMinTemp) => m.tick({
    ms: kl, kalk: null, spot: new Spotpriser(), vaer: flattVaer(kl - TIME, 8), uteMaalt: 8, totalW: 500, timeKwh: 0.1,
    maalinger: { stue: maaling(21, 0, 21) },
    kontekst: { borte: true, hjemkomstMs: null, personer: {}, husinnst: { borteAutoTemp: true, borteMinTemp } },
  }).soner[0];
  assert.equal(borte(12).krav, 12);
  assert.equal(borte(16).krav, 16, 'før ble 12 brukt uansett hva som sto i innstillingene');
});
