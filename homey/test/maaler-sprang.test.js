'use strict';

/**
 * Måleren når den ikke oppfører seg: sprang i telleren, en måler som faller ut midt i timen,
 * og et hus som leverer strøm til nettet (F2, F3 og F6).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Motor } = require('../lib/motor');
const { Stromkalkulator, urimeligSprang } = require('../lib/stromkalkulator');
const { Timemaler } = require('../lib/timemaler');
const { Spotpriser } = require('../lib/spotpris');
const { Vaer } = require('../lib/vaer');
const tariffer = require('../lib/tariffer.json');

const MIN = 60000;
const TIME = 3600000;
const oslo = (aar, mnd, dag, time = 0, minutt = 0) => kal.osloTilUtc(aar, mnd, dag, time, minutt);
const naer = (a, b, slakk = 1e-6, hva = '') => assert.ok(Math.abs(a - b) <= slakk, `${hva} ${a} ≠ ${b}`);
const SONER = [
  { key: 'stue', navn: 'Stue', type: 'panel', prio: 2, nominell: 2.0, profil: 'fellesrom', dag: 22, natt: 19 },
  { key: 'gang', navn: 'Gang', type: 'panel', prio: 4, nominell: 1.0, profil: 'fellesrom', dag: 20, natt: 17 },
  { key: 'bad', navn: 'Bad', type: 'gulv', prio: 1, nominell: 0.7, profil: 'konstant', dag: 24 },
];
const maaling = (temp, effektW = 0, settpunkt = 20) => ({ temp, settpunkt, effektW, levende: true });
const flattVaer = (fra, temp) => new Vaer(Array.from({ length: 48 }, (_, n) => ({ ms: fra + n * TIME, temp })), fra);
const tick = (m, ms, maalinger, ekstra = {}) => m.tick({ ms, kalk: null, spot: new Spotpriser(), vaer: flattVaer(ms - TIME, -5), uteMaalt: -5, totalW: 3000, timeKwh: 1.0, maalinger, ...ekstra });
const rom = (b) => Object.fromEntries(b.soner.map((p) => [p.key, p]));
const som = (b, temp, effektW) => Object.fromEntries(b.soner.map((p) => [p.key, maaling(temp[p.key], effektW[p.key] || 0, p.settpunkt)]));

// ----------------------------------------------------------------------
//  F3: sprang i telleren
// ----------------------------------------------------------------------
test('hva som er et sprang: mer enn huset kan ha brukt på tiden som er gått', () => {
  assert.equal(urimeligSprang(150, 24), false, '150 kWh etter et døgn uten kontakt er forbruk');
  assert.equal(urimeligSprang(150, 1 / 60), true, '150 kWh på ett minutt er det ikke');
  assert.equal(urimeligSprang(50, 1 / 60), true, '50 kWh på ett minutt (3000 kW) er det heller ikke — før ble det ført');
  assert.equal(urimeligSprang(1, 1 / 60), false, 'en teller som melder i hele kWh, hopper 1 kWh om gangen');
  assert.equal(urimeligSprang(40, 1), false, '40 kWh på en time kan et stort anlegg ha brukt');
});

test('F3: et sprang på 50 kWh på ett minutt føres ikke som forbruk, og timen det ligger i får ingen topp', () => {
  const k = new Stromkalkulator({}, { nettselskap: 'elvia' }, tariffer);
  const start = oslo(2026, 1, 13, 7, 0);
  let kwh = 51000;
  for (let n = 0; n <= 20; n++) { k.energi(start + n * MIN, kwh, null); kwh += 0.05; }   // 3 kW
  kwh += 50;
  for (let n = 21; n <= 130; n++) { k.energi(start + n * MIN, kwh, null); kwh += 0.05; }
  const s = k.snapshot(start + 130 * MIN, null);
  naer(s.maaned.kwh, 130 * 0.05, 0.11, 'månedens forbruk');
  assert.ok(s.maaned.kwh < 7, 'de 50 kWh er ikke ført');
  assert.ok(!(s.topper || []).some((t) => t.kw > 10), 'ingen topp på 50 kW');
  assert.ok((s.idag.maks_time_kwh ?? 0) < 10);
});

test('F3: «hittil i timen» viser ikke spranget — delen før og delen etter regnes hver for seg', () => {
  const m = new Timemaler();
  const start = oslo(2026, 1, 13, 7, 0) / 1000;
  m.prove(start, 51000);
  m.prove(start + 600, 51000.5);
  m.prove(start + 1200, 51001.0);
  // Telleren hopper 5000 kWh (kalkulatoren merker spranget og setter bruddet)
  m.m.reset = start + 1260;
  m.prove(start + 1260, 56001.05);
  m.prove(start + 1800, 56001.5);
  const [kwh, kvalitet] = m.forelopig(start + 1800, 56001.5);
  naer(kwh, 1.0 + 0.45, 1e-9, 'timen hittil');
  assert.equal(kvalitet, 'forelopig_delvis');
  // En teller som er nullstilt (ny måler) i timen: det samme
  const n = new Timemaler();
  n.prove(start, 51000);
  n.prove(start + 1200, 51001.0);
  n.prove(start + 1260, 0.05);          // prove() merker selv at telleren gikk ned
  n.prove(start + 1800, 0.5);
  naer(n.forelopig(start + 1800, 0.5)[0], 1.0 + 0.45, 1e-9, 'nullstilt');
  // Timen etter bruddet regnes som vanlig
  n.prove(start + 3600, 2.0);
  n.prove(start + 4200, 2.4);
  const [neste, kv] = n.forelopig(start + 4200, 2.4);
  naer(neste, 0.4, 1e-9, 'neste time');
  assert.equal(kv, 'forelopig');
});

test('F3: et timeforbruk som ikke kan stemme, brukes ikke av styringen', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const ms = oslo(2026, 1, 13, 7, 21);
  const b = tick(m, ms, { stue: maaling(21, 2000, 22), gang: maaling(19, 1000, 20), bad: maaling(24.2, 0, 24) }, { totalW: 4000, timeKwh: 5001.975 });
  assert.equal(b.budsjett.usikker, true);
  assert.match(b.budsjett.ukjent, /kan ikke stemme/);
  naer(b.budsjett.forbrukt, 4.0 * (21 / 60), 1e-3, 'anslått fra effekten');
  assert.ok(b.budsjett.tillatt_kw > 0, 'ikke minus femten tusen kilowatt');
  assert.match(b.forklaring, /timen er anslått til/i);
  assert.deepEqual(b.avvik.map((a) => [a.id, a.grad]), [['time_ukjent', 'varsel']]);
});

// ----------------------------------------------------------------------
//  F2: måleren faller ut midt i timen
// ----------------------------------------------------------------------
test('F2: faller måleren ut, regnes timen videre med det huset trakk sist — og ingen rom slippes opp', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const t0 = oslo(2026, 1, 13, 7, 20);
  const temp = { stue: 21.5, gang: 19.5, bad: 24.2 };
  // Trang time: 5,4 kW, og gangen senkes
  let b = tick(m, t0, { stue: maaling(21.5, 2000, 22), gang: maaling(19.5, 1000, 20), bad: maaling(24.2, 0, 24) }, { totalW: 5400, timeKwh: 2.6 });
  assert.equal(rom(b).gang.handling, 'senket');
  assert.equal(b.budsjett.usikker, false);
  // Måleren blir stille. Effekten er borte, og «hittil i timen» står på det den sist viste.
  const hendt = [];
  for (let n = 1; n <= 30; n++) {
    b = tick(m, t0 + n * MIN, som(b, temp, { stue: 2000 }), { totalW: null, timeKwh: 2.6, maalerTaus: true });
    hendt.push(...b.hendelser.filter((h) => h.type === 'avvik').map((h) => [n, h.id]));
    assert.equal(b.budsjett.usikker, true);
    assert.equal(rom(b).gang.handling, 'senket', `minutt ${n}: gangen slippes ikke opp på et anslag`);
  }
  // Etter en halvtime har huset brukt minst det det trakk sist i en halvtime til
  assert.ok(b.budsjett.forbrukt >= 2.6 + 5.4 * 0.5 - 0.01, `anslaget ${b.budsjett.forbrukt} følger det huset trakk`);
  assert.match(b.forklaring, /timen er anslått til/);
  assert.match(b.forklaring, /Obs: Timens forbruk er usikkert/);
  assert.deepEqual(hendt, [[11, 'time_ukjent']], 'sagt fra én gang, når måleren har vært stille i ti minutter');
  // Ny time, måleren fortsatt borte: anslaget begynner på null og vokser
  b = tick(m, oslo(2026, 1, 13, 8, 12), som(b, temp, { stue: 2000 }), { totalW: null, timeKwh: null, maalerTaus: true });
  naer(b.budsjett.forbrukt, 5.4 * 0.2, 0.01, 'tolv minutter inn i ny time');
  // Etter anslaget er det plass til gangen nå — men den slippes ikke opp på et anslag
  assert.equal(rom(b).gang.handling, 'senket');
  assert.match(rom(b).gang.forklaring, /Timens forbruk er usikkert/);
  // Måleren er tilbake: tallene brukes igjen, og det sies fra
  b = tick(m, oslo(2026, 1, 13, 8, 13), som(b, temp, { stue: 2000 }), { totalW: 3000, timeKwh: 0.7 });
  assert.equal(b.budsjett.usikker, false);
  assert.equal(b.budsjett.forbrukt, 0.7);
  assert.deepEqual(b.hendelser.filter((h) => h.type === 'avvik_over').map((h) => h.id), ['time_ukjent']);
});

// ----------------------------------------------------------------------
//  F6: huset leverer strøm til nettet
// ----------------------------------------------------------------------
test('F6: når huset leverer strøm, er timens forbruk fra nettet null — ikke negativt', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const b = m.budsjett(oslo(2026, 4, 13, 12, 20), null, null, -5.5);
  assert.equal(b.forbrukt, 0);
  assert.equal(b.usikker, true);
  assert.equal(m.budsjett(oslo(2026, 4, 13, 12, 20), null, -0.4, -5.5).forbrukt, 0, 'heller ikke et negativt tall fra måleren');
  const bilde = tick(m, oslo(2026, 4, 13, 12, 20), { stue: maaling(22.5, 0, 22), gang: maaling(20.5, 0, 20), bad: maaling(24.2, 0, 24) }, { totalW: -5500, timeKwh: null });
  assert.ok(bilde.forventet_time_kwh >= 0, `timen ligger an til ${bilde.forventet_time_kwh}`);
  assert.equal(bilde.uregulert_kw, 0);
});
