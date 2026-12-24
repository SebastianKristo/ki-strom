'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Motor, sonefarge } = require('../lib/motor');
const { kravVed } = require('../lib/program');
const { Lastprofil, snittfaktor } = require('../lib/profil');
const { ferdigLaert } = require('../lib/rommodell');
const { Stromkalkulator } = require('../lib/stromkalkulator');
const { Spotpriser } = require('../lib/spotpris');
const { Vaer } = require('../lib/vaer');
const tariffer = require('../lib/tariffer.json');

const TIME = 3600000;
const oslo = (...a) => kal.osloTilUtc(...a);
const naer = (a, b, slakk) => assert.ok(Math.abs(a - b) <= slakk, `${a} ≠ ${b}`);

const SONER = [
  { key: 'stue', navn: 'Stue', type: 'panel', prio: 2, nominell: 2.0, profil: 'fellesrom', dag: 22, natt: 19 },
  { key: 'gang', navn: 'Gang', type: 'panel', prio: 4, nominell: 1.0, profil: 'fellesrom', dag: 20, natt: 17 },
  { key: 'bad', navn: 'Bad', type: 'gulv', prio: 1, nominell: 0.7, profil: 'konstant', dag: 24 },
];

function flatSpot(fra, timer, pris) {
  const s = new Spotpriser();
  for (let n = 0; n < timer; n++) s.leggTil([{ start: kal.timestart(fra) + n * TIME, slutt: kal.timestart(fra) + (n + 1) * TIME, pris }]);
  return s;
}

const flattVaer = (fra, temp) => new Vaer(Array.from({ length: 48 }, (_, n) => ({ ms: fra + n * TIME, temp })), fra);

const maaling = (temp, effektW = 0, settpunkt = 20) => ({ temp, settpunkt, effektW, levende: true });

// ----------------------------------------------------------------------
//  Program og profil
// ----------------------------------------------------------------------
test('programmet: dag, natt, konstant, sjelden og overstyring', () => {
  const innst = { dagStart: '06:00', nattStart: '23:00' };
  assert.equal(kravVed(SONER[0], oslo(2026, 11, 23, 12), innst).min, 22);
  assert.equal(kravVed(SONER[0], oslo(2026, 11, 23, 23, 30), innst).min, 19);
  assert.equal(kravVed(SONER[0], oslo(2026, 11, 23, 5, 59), innst).min, 19);
  assert.equal(kravVed(SONER[2], oslo(2026, 11, 23, 3), innst).min, 24);
  assert.equal(kravVed({ profil: 'sjelden', dag: 20 }, oslo(2026, 11, 23, 3), innst).min, 18);
  const o = { temp: 25, tilMs: oslo(2026, 11, 23, 14) };
  assert.deepEqual(kravVed(SONER[0], oslo(2026, 11, 23, 13), innst, o), { min: 25, grunn: 'Manuell overstyring til kl. 14:00', fast: true });
  assert.equal(kravVed(SONER[0], oslo(2026, 11, 23, 14, 1), innst, o).min, 22);
});

test('lastprofilen læres per ukedag og time, og et avvik dør ut jo lenger fram det regnes', () => {
  const p = new Lastprofil({});
  const mandag12 = oslo(2026, 11, 23, 12);
  assert.equal(p.prognose(mandag12, 2.0, 15), 2.0);             // ulært: lasten nå
  for (let n = 0; n < 12; n++) p.laer(mandag12 + n * 300000, 1.0);
  // Snittet over det neste kvarteret ligger nær lasten nå; over tre kvarter nærmere mønsteret.
  const kort = p.prognose(mandag12, 2.0, 15);
  const lang = p.prognose(mandag12, 2.0, 45);
  assert.ok(kort > 1.5 && kort < 2.0, `kort: ${kort}`);
  assert.ok(lang < kort && lang >= 1.0, `lang: ${lang}`);
  // Tirsdag samme time er ikke lært som ukedag, men «hverdag kl. 12» er: mønsteret brukes.
  naer(p.monster(mandag12 + 24 * TIME).kw, 1.0, 1e-9);
  assert.equal(p.monster(oslo(2026, 11, 28, 3)), null);         // lørdag natt: ingenting lært
});

test('prognosen gjelder snittet for resten av timen', () => {
  const p = new Lastprofil({});
  const kl12 = oslo(2026, 11, 23, 12);
  for (let n = 0; n < 12; n++) p.laer(kl12 + n * 300000, 1.0);
  // Samme avvik (huset bruker 2 kW mot vanlig 1): tidlig i timen rekker det å dø ut, sent ikke.
  const tidlig = p.prognose(kl12 + 2 * 60000, 2.0);
  const sent = p.prognose(kl12 + 55 * 60000, 2.0);
  assert.ok(tidlig > 1.0 && tidlig < sent && sent < 2.0, `tidlig ${tidlig}, sent ${sent}`);
  naer(tidlig, 1 + snittfaktor(0.75, 58), 1e-9);
  naer(sent, 1 + snittfaktor(0.75, 5), 1e-9);
  // Et avvik som varer hele veien teller fullt; et som dør ut med en gang, nesten ikke.
  naer(snittfaktor(1, 60), 1, 1e-9);
  assert.ok(snittfaktor(0.2, 60) < 0.2);
});

/** Kjør en profil minutt for minutt, slik motoren gjør. */
function kjorProfil(p, fra, dogn, last) {
  for (let n = 0; n < dogn * 1440; n++) p.observer(fra + n * 60000, last(n));
}

test('forbruksprognosen måler sine egne bom ved timeslutt, og reserven følger dem', () => {
  const jevn = new Lastprofil({});
  const ujevn = new Lastprofil({});
  assert.equal(jevn.reserve(0.35), 0.35);                       // til nok er lært gjelder standarden
  const start = oslo(2026, 11, 23, 0);
  kjorProfil(jevn, start, 7, (n) => 1.0 + 0.05 * Math.sin(n / 7));
  // Et hus der store laster slår inn og ut i tre kvarter om gangen, uten mønster
  kjorProfil(ujevn, start, 7, (n) => 1.0 + ((Math.floor(n / 45) * 7919) % 13 < 3 ? 2.5 : 0));
  assert.ok(jevn.reserve() <= 0.2, `jevn: ${jevn.reserve()}`);
  assert.ok(ujevn.reserve() >= 0.5, `ujevn: ${ujevn.reserve()}`);
  assert.ok(ujevn.reserve() >= 3 * jevn.reserve(), `ujevn ${ujevn.reserve()} mot jevn ${jevn.reserve()}`);
  assert.ok(jevn.treffsikkerhet().feil_kw < 0.1);
  assert.ok(jevn.treffsikkerhet().n > 7 * 24 * 8, 'omtrent ti prognoser i timen blir etterprøvd');
  // Reserven holder seg alltid innenfor de faste grensene
  const vill = new Lastprofil({});
  kjorProfil(vill, start, 3, (n) => ((n * 7919) % 97 < 30 ? 9 : 0));
  assert.ok(vill.reserve() <= 1.5 && vill.reserve() >= 0.15, `vill: ${vill.reserve()}`);
});

test('reserven følger tiden på døgnet: uforutsigbar middagstime, rolig natt', () => {
  const p = new Lastprofil({});
  const start = oslo(2026, 11, 2, 0);
  // Natta er helt jevn. Mellom kl. 16 og 18 slår en stor last inn annenhver dag, på ulike tidspunkt.
  kjorProfil(p, start, 42, (n) => {
    const dag = Math.floor(n / 1440);
    const minutt = n % 1440;
    const fra = 16 * 60 + ((dag * 37) % 90);
    const middag = dag % 2 === 0 && minutt >= fra && minutt < fra + 40;
    return 0.6 + (middag ? 3.0 : 0);
  });
  const natt = p.reserve(0.35, oslo(2026, 12, 14, 3, 10));
  const middag = p.reserve(0.35, oslo(2026, 12, 14, 16, 10));
  assert.ok(natt <= 0.25, `natt: ${natt}`);
  assert.ok(middag >= natt + 0.3, `middag ${middag} mot natt ${natt}`);
  const o = p.oversikt();
  assert.equal(o.length, 24);
  assert.equal(o[3].reserve_kw, natt);
  assert.ok(o[16].feil_kw > o[3].feil_kw);
  naer(o[3].monster_kw, 0.6, 0.02);
});

test('hull i målingene regnes ikke som målt tid, og en halvmålt time gir ingen fasit', () => {
  const p = new Lastprofil({});
  const kl = oslo(2026, 11, 23, 12);
  for (let n = 0; n < 12; n++) p.laer(kl + n * 300000, 1.0);
  // Målinger de første ti minuttene, så er måleren borte til timen er slutt.
  for (let n = 0; n <= 10; n++) p.observer(kl + n * 60000, 1.0);
  assert.ok(p.m._.vent.length >= 2);
  p.observer(kl + 61 * 60000, 5.0);
  assert.equal(p.m._.n, 0, 'ingen prognose ble dømt på ti minutters måling');
  assert.equal(p.m._.vent.length, 1, 'bare den nye timens prognose venter');
  // Samme tick to ganger, og en klokke som stilles tilbake, velter ingenting
  p.observer(kl + 61 * 60000, 5.0);
  p.observer(kl + 30 * 60000, 1.0);
  assert.ok(Number.isFinite(p.prognose(kl + 30 * 60000, 1.0)));
});

test('tilstand fra forrige utgave tas over: mønster og varighet beholdes, gammel bom gir reserven', () => {
  const gammel = {
    '0-12': { kw: 1.2, n: 30, v: 0.04 }, 'hverdag-12': { kw: 1.1, n: 90, v: 0.05 }, 't-12': { kw: 1.0, n: 120, v: 0.06 },
    _: { rho: 0.62, feil: 0.4, skjev: 0.05, n: 200, ventende: [{ ms: 1, kw: 1, avvik: 0, monster: 1 }] },
  };
  const p = new Lastprofil(gammel);
  naer(p.monster(oslo(2026, 11, 23, 12)).kw, 1.2, 1e-9);
  assert.equal(p.treffsikkerhet().varighet, 0.62);
  assert.equal(p.treffsikkerhet().feil_kw, 0.4);
  assert.equal(p.reserve(0.35), 0.49);                          // 1,1 × 0,4 + 0,05
  assert.equal(gammel._.ventende, undefined);
  assert.equal(gammel._.feil, undefined);
  assert.equal(gammel._.time.length, 24);
  // Ødelagt tilstand gir standardverdier, ikke en krasj
  const rar = new Lastprofil({ _: { rho: 'x', feil2: null, time: [1, 2], vent: 'nei' } });
  assert.equal(rar.reserve(0.35), 0.35);
  assert.equal(rar.m._.rho, 0.75);
  rar.observer(oslo(2026, 11, 23, 12), 1.0);
});

test('motoren mater prognosen hvert minutt og bruker reserven for timen', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const start = oslo(2026, 11, 23, 0);
  const maalt = { stue: maaling(22.1, 0, 22), gang: maaling(20.2, 0, 20), bad: maaling(24.2, 0, 24) };
  let b;
  for (let n = 0; n < 3 * 1440; n++) b = tick(m, start + n * 60000, maalt, { totalW: 800, timeKwh: 0.1 });
  assert.ok(m.t.profil._.n > 100, `etterprøvd: ${m.t.profil._.n}`);
  naer(b.prognose_uregulert_kw, 0.8, 0.02);
  assert.ok(b.reserve_kw <= 0.2, `jevnt hus: ${b.reserve_kw}`);
  assert.equal(b.prognose_treff.feil_kw, 0);
});

test('fargene følger andelen av tillatt effekt', () => {
  assert.equal(sonefarge(1, 4), 'gronn');
  assert.equal(sonefarge(3.2, 4), 'gul');
  assert.equal(sonefarge(3.6, 4), 'oransje');
  assert.equal(sonefarge(3.9, 4), 'rod');
  assert.equal(sonefarge(4.5, 4), 'kritisk');
  assert.equal(sonefarge(1, 0), 'kritisk');
});

// ----------------------------------------------------------------------
//  Budsjett
// ----------------------------------------------------------------------
function kalkMedTopper(topper) {
  const k = new Stromkalkulator({}, { nettselskap: 'elvia' }, tariffer);
  k.t.maaned = '2026-11';
  topper.forEach((kw, n) => { k.t.doegnmaks[`2026-11-0${n + 1}`] = { kw, time: 17 }; });
  return k;
}

test('grensen forsvarer kapasitetstrinnet, mellom laveste og absolutte grense', () => {
  const m = new Motor({}, { soner: SONER });
  const naa = oslo(2026, 11, 23, 17);            // åtte dager igjen av måneden
  // Trinnet under 5 kW: hver gjenstående dag kan bli blant de tre høyeste, så timen holdes under
  // 5,0 kWh minus 0,3 i reserve — også når toppene så langt er lave.
  for (const topper of [[4.8, 4.1, 3.9], [4.0, 3.0, 2.5], [4.9, 4.9, 4.8]]) {
    const g = m.grense(naa, kalkMedTopper(topper));
    naer(g.kwh, 4.7, 1e-9, topper.join('/'));
    assert.equal(g.type, 'trinn');
    assert.equal(g.terskel_kw, 5);
  }
  // Én dag har alt gått over (5,6): de andre må ligge under. Tre høyeste 5,6 + 4,7 + 4,7 = 15.
  naer(m.grense(naa, kalkMedTopper([5.6, 4.0, 3.0])).kwh, 4.4, 1e-9);
  // Siste dag i måneden: da gjelder det dagen tåler alene — 3·5 − 4,8 − 4,1 = 6,1, minus reserven
  const siste = oslo(2026, 11, 30, 17);
  naer(m.grense(siste, kalkMedTopper([4.8, 4.1, 3.9])).kwh, 5.8, 1e-9);
  assert.equal(m.grense(siste, kalkMedTopper([4.0, 3.0, 2.5])).kwh, 6.0);        // 8,0 → absolutt grense
  assert.equal(m.grense(siste, kalkMedTopper([4.0, 3.0, 2.5])).type, 'absolutt');
  naer(m.grense(siste, kalkMedTopper([4.9, 4.9, 4.8])).kwh, 4.9, 1e-9);
  // Nest siste dag: to dager igjen kan begge bli blant de tre høyeste — 2·L + 4,0 = 15
  naer(m.grense(oslo(2026, 11, 29, 17), kalkMedTopper([4.0, 3.0, 2.5])).kwh, 5.2, 1e-9);
  // ingen kalkulator: absolutt grense
  assert.equal(m.grense(naa, null).kwh, 6.0);
  assert.equal(m.grense(naa, null).type, 'absolutt');
  // ønsket trinn under 5 kW: samme grense, selv om toppene er lave
  const medMaal = new Motor({}, { soner: SONER, maalTrinnKw: 5 });
  naer(medMaal.grense(naa, kalkMedTopper([3, 3, 3])).kwh, 4.7, 1e-9);
  // snittet er 1,9 (trinn 0–2): uten mål forsvares 2 kW → 1,7 kWh → laveste grense 3,0
  const lav = m.grense(naa, kalkMedTopper([1.9, 1.9, 1.9]));
  assert.equal(lav.kwh, 3.0);
  assert.equal(lav.type, 'laveste');
  assert.equal(lav.terskel_kw, 2);
  naer(medMaal.grense(naa, kalkMedTopper([1.9, 1.9, 1.9])).kwh, 4.7, 1e-9);     // med mål 5 kW forsvares 5
  // ønsket trinn under 10 kW: 9,7 kWh tåles, så den absolutte grensen gjelder
  const hoyt = new Motor({}, { soner: SONER, maalTrinnKw: 10 }).grense(naa, kalkMedTopper([3, 3, 3]));
  assert.deepEqual([hoyt.kwh, hoyt.type, hoyt.terskel_kw], [6.0, 'absolutt', 10]);
  // «Laveste grense» satt over den absolutte: den absolutte gjelder likevel
  const omvendt = new Motor({}, { soner: SONER, minTimeKwh: 5, maksTimeKwh: 4 });
  assert.equal(omvendt.grense(naa, kalkMedTopper([1.9, 1.9, 1.9])).kwh, 4);
  // Tomme eller ugyldige grenser gir standardene, ikke NaN
  const tom = new Motor({}, { soner: SONER, minTimeKwh: '', maksTimeKwh: null, reserveToppKwh: 'x' });
  assert.equal(tom.grense(naa, null).kwh, 6.0);
  naer(tom.grense(naa, kalkMedTopper([4.0, 3.0, 2.5])).kwh, 5.0, 1e-9);        // uten reserve: selve trinngrensen
});

test('budsjettet: det som er igjen av timen fordeles på tiden som er igjen', () => {
  const m = new Motor({}, { soner: SONER });
  const b = m.budsjett(oslo(2026, 11, 23, 17, 30), null, 2.0, 4.0);
  assert.equal(b.grense, 6);
  assert.equal(b.igjen, 4);
  assert.equal(b.minutter_igjen, 30);
  assert.equal(b.tillatt_kw, 6);                       // 4 kWh på en halv time = 8 kW, men aldri over den absolutte grensen
  const sent = m.budsjett(oslo(2026, 11, 23, 17, 55), null, 5.5, 4.0);
  naer(sent.tillatt_kw, 0.5 / 0.125, 1e-9);           // helt på slutten regnes det som om det er 7,5 minutter igjen
  const uten = m.budsjett(oslo(2026, 11, 23, 17, 30), null, null, 4.0);
  assert.equal(uten.usikker, true);
  assert.equal(uten.forbrukt, 2);
});

// ----------------------------------------------------------------------
//  Fordeling
// ----------------------------------------------------------------------
function tick(m, ms, maalinger, ekstra = {}) {
  return m.tick({ ms, kalk: null, spot: new Spotpriser(), vaer: flattVaer(ms - TIME, -5), uteMaalt: -5, totalW: 3000, timeKwh: 1.0, maalinger, ...ekstra });
}

test('god plass: alle rom får målet sitt', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const b = tick(m, oslo(2026, 11, 23, 12, 10), { stue: maaling(21, 1800), gang: maaling(19, 900), bad: maaling(24.2, 0) });
  assert.equal(b.status, 'gronn');
  const s = Object.fromEntries(b.soner.map((p) => [p.key, p]));
  assert.equal(s.stue.settpunkt, 22);
  assert.equal(s.gang.settpunkt, 20);
  assert.equal(s.bad.settpunkt, 24);
  assert.equal(s.bad.trenger, false);
  assert.equal(b.styrt_w, 2700);
  naer(b.uregulert_kw, 0.3, 1e-9);
  // gangen står alt på 20 °C, så bare stue og bad skrives
  assert.deepEqual(Motor.skriveliste(b).map((x) => x.key).sort(), ['bad', 'stue']);
});

test('trang time: lavest prioritet senkes, prioritet 1 røres aldri', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  // 5,6 kWh brukt kl. :40 → 0,4 kWh igjen på 20 min = 1,2 kW tillatt
  const b = tick(m, oslo(2026, 11, 23, 17, 40), { stue: maaling(20, 1900), gang: maaling(18, 950), bad: maaling(23, 700) }, { totalW: 5200, timeKwh: 5.6 });
  const s = Object.fromEntries(b.soner.map((p) => [p.key, p]));
  assert.equal(s.bad.handling, 'normal');
  assert.equal(s.bad.settpunkt, 24);
  assert.equal(s.stue.handling, 'senket');
  assert.equal(s.gang.handling, 'senket');
  assert.ok(s.gang.settpunkt < 20 && s.gang.settpunkt >= 18);
  assert.ok(s.stue.settpunkt >= 20, 'panelovner senkes høyst 2 °C');
  assert.match(b.forklaring, /er senket/);
  assert.ok(['rod', 'kritisk', 'oransje'].includes(b.status), b.status);
});

test('gradvis gjenoppvarming: senkede rom slippes ett om gangen', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const maal = { stue: maaling(20, 0), gang: maaling(18, 0), bad: maaling(24.5, 0) };
  tick(m, oslo(2026, 11, 23, 17, 55), maal, { totalW: 5000, timeKwh: 5.8 });
  assert.deepEqual(Object.keys(m.t.senket).sort(), ['gang', 'stue']);
  // ny time: 3,2 kW tillatt etter annet forbruk og reserve — rom til begge (2,0 + 1,0: rom som
  // trenger varme, regnes med det ovnen trekker når den står på), men ikke romslig
  const foer = tick(m, oslo(2026, 11, 23, 18, 1), maal, { totalW: 1000, timeKwh: 1.5 });
  const s1 = Object.fromEntries(foer.soner.map((p) => [p.key, p.handling]));
  assert.equal(s1.stue, 'normal');
  assert.equal(s1.gang, 'senket');
  const etter = tick(m, oslo(2026, 11, 23, 18, 5), maal, { totalW: 1000, timeKwh: 1.5 });
  assert.equal(Object.fromEntries(etter.soner.map((p) => [p.key, p.handling])).gang, 'normal');
});

test('skyggemodus og avslått motor skriver ingenting', () => {
  const maal = { stue: maaling(20, 0), gang: maaling(18, 0), bad: maaling(23, 0) };
  const skygge = tick(new Motor({}, { soner: SONER }), oslo(2026, 11, 23, 12), maal);
  assert.equal(skygge.skygge, true);
  assert.deepEqual(Motor.skriveliste(skygge), []);
  assert.match(skygge.forklaring, /Skyggemodus/);
  const av = tick(new Motor({}, { soner: SONER, aktiv: false, skygge: false }), oslo(2026, 11, 23, 12), maal);
  assert.equal(av.status, 'av');
  assert.deepEqual(Motor.skriveliste(av), []);
});

test('død termostat og manuelt rom røres ikke; settpunkt som alt stemmer skrives ikke', () => {
  const soner = [SONER[0], { ...SONER[1], styrt: false }, SONER[2]];
  const m = new Motor({}, { soner, skygge: false });
  const b = tick(m, oslo(2026, 11, 23, 12), { stue: maaling(21, 0, 22), gang: maaling(18, 0), bad: { temp: null, settpunkt: null, effektW: null, levende: false } }, { totalW: 1500 });
  const s = Object.fromEntries(b.soner.map((p) => [p.key, p]));
  assert.equal(s.gang.handling, 'manuell');
  assert.equal(s.bad.handling, 'utilgjengelig');
  assert.deepEqual(Motor.skriveliste(b), []);          // stua står alt på 22
});

test('overstyring gjelder til tiden er ute', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const naa = oslo(2026, 11, 23, 12);
  m.overstyr('stue', 24.5, 60, naa);
  const maal = { stue: maaling(22, 0), gang: maaling(20, 0), bad: maaling(24, 0) };
  assert.equal(tick(m, naa + 60000, maal, { totalW: 1500 }).soner.find((p) => p.key === 'stue').settpunkt, 24.5);
  assert.equal(tick(m, naa + 61 * 60000, maal, { totalW: 1500 }).soner.find((p) => p.key === 'stue').settpunkt, 22);
  assert.deepEqual(m.t.overstyringer, {});
});

// ----------------------------------------------------------------------
//  Mål: forvarming og varmeplan
// ----------------------------------------------------------------------
test('ulært rom: forvarmingen starter i tide før dagen begynner', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const maal = (temp) => ({ stue: maaling(temp, 0), gang: maaling(17, 0), bad: maaling(24, 0) });
  // Ulært rom regnes forsiktig (lekk standardmodell): fra 19 til 22 °C i −5 tar ca. fire timer.
  const kl1 = tick(m, oslo(2026, 11, 24, 1, 0), maal(19));
  assert.equal(kl1.soner.find((p) => p.key === 'stue').mal, 19);
  const kl5 = tick(m, oslo(2026, 11, 24, 5, 0), maal(19));
  const stue = kl5.soner.find((p) => p.key === 'stue');
  assert.equal(stue.mal, 22);
  assert.match(stue.grunn, /Forvarming/);
});

test('lært rom: varmeplanen lar rommet gli om natten og varmer til morgenen', () => {
  const m = new Motor({ modeller: { rom: { stue: ferdigLaert({ r: 2.0, k: 0.05 }) } } }, { soner: [SONER[0]], skygge: false });
  const kveld = oslo(2026, 11, 23, 23, 5);
  const spot = flatSpot(kveld, 40, 0.8);
  const kalk = new Stromkalkulator({}, { nettselskap: 'elvia', harNorgespris: true }, tariffer);
  const b = m.tick({ ms: kveld, kalk, spot, vaer: flattVaer(kveld - TIME, -5), uteMaalt: -5, totalW: 500, timeKwh: 0.1, maalinger: { stue: maaling(22, 0) } });
  const stue = b.soner[0];
  assert.equal(stue.laert, true);
  assert.equal(stue.mal, 19);
  assert.match(stue.grunn, /gli/);
  assert.ok(stue.plan.length === 24);
  // planen: ingen varme først, og minst 21,5 °C ved timen som slutter kl. 06
  assert.equal(stue.plan[0].u, 0);
  assert.ok(stue.plan[6].til >= 21.5, `kl. 06: ${stue.plan[6].til}`);
  assert.ok(Math.min(...stue.plan.slice(0, 6).map((t) => t.til)) < 21, 'rommet skal falle om natten');
  assert.ok(b.plan_spart_kr > 0);
  // Natt-tariffen er billigere enn dag hos Elvia, så prisen i planen skifter kl. 06
  assert.ok(stue.plan[8].pris > stue.plan[2].pris);
});

test('læringen mates fra målingene og lagres i tilstanden', () => {
  const tilstand = {};
  const m = new Motor(tilstand, { soner: [SONER[0]] });
  let ms = oslo(2026, 11, 23, 1);
  let temp = 22;
  for (let n = 0; n < 12 * 30; n++) {
    tick(m, ms, { stue: maaling(Math.round(temp * 2) / 2, 0) }, { uteMaalt: 0, vaer: flattVaer(ms - TIME, 0) });
    temp -= 0.01 * (temp / 21); ms += 60000;
  }
  // Ovnen står og rommet faller 0,6 °C/t ved ~20 °C over ute: k ≈ 0,029
  const lagret = tilstand.modeller.rom.stue;
  assert.ok(lagret.n >= 5, `vinduer: ${lagret.n}`);
  naer(m.modeller.modell('stue').k, 0.6 / 21, 0.006);
  assert.ok(Object.keys(tilstand.profil).length >= 6);
});

test('lufting uten sensor: et brått fall pauser varmen og læres ikke, til temperaturen snur', () => {
  const tilstand = {};
  const m = new Motor(tilstand, { soner: [SONER[0]], skygge: false });
  const uten = (temp) => ({ ...maaling(temp, 0), aapen: null });
  let ms = oslo(2026, 12, 9, 12);
  let b;
  const gaa = (temp, maalingen = uten) => { b = tick(m, ms, { stue: maalingen(temp) }); ms += 60000; return b; };
  for (let n = 0; n < 15; n++) gaa(21);
  assert.equal(b.soner[0].handling === 'lufting', false);
  // Vinduet åpnes: 21 → 18,9 på seks minutter
  for (const t of [20.7, 20.3, 19.9, 19.5, 19.2, 18.9]) gaa(t);
  assert.equal(b.soner[0].settpunkt, 7, JSON.stringify(b.soner[0]));
  assert.ok(m.testHendelser === undefined);
  assert.equal(tilstand.modeller.vindu.stue, undefined, 'ingen læring mens det luftes');
  // Den faller videre, så snur den: varmen kommer tilbake
  for (const t of [18.7, 18.5, 18.4]) gaa(t);
  assert.equal(b.soner[0].settpunkt, 7);
  gaa(18.5); gaa(18.8);
  assert.notEqual(b.soner[0].settpunkt, 7);
  // En termostat som melder hele grader og bikker én gang, er ikke lufting
  const grov = new Motor({}, { soner: [SONER[0]], skygge: false });
  for (let n = 0; n < 12; n++) b = tick(grov, ms + n * 60000, { stue: uten(n < 6 ? 22 : 21) });
  assert.notEqual(b.soner[0].settpunkt, 7);
  // Et sakte fall (ovnen slo av) er det heller ikke, og rom med sensor bruker sensoren
  const sakte = new Motor({}, { soner: [SONER[0]], skygge: false });
  for (let n = 0; n < 30; n++) b = tick(sakte, ms + n * 60000, { stue: uten(21 - n * 0.05) });
  assert.notEqual(b.soner[0].settpunkt, 7);
  const medSensor = new Motor({}, { soner: [SONER[0]], skygge: false });
  for (let n = 0; n < 10; n++) b = tick(medSensor, ms + n * 60000, { stue: { ...maaling(21 - n * 0.3, 0), aapen: false } });
  assert.notEqual(b.soner[0].settpunkt, 7);
  // Sitter føleren på ovnen, faller målingen like mye hver gang ovnen slår av: det er ikke lufting
  const paaOvn = new Motor({}, { soner: [SONER[0]], skygge: false });
  let hend = [];
  assert.equal(paaOvn._braattFall(SONER[0], ms, { temp: 21 }, hend, 0, 1.6), false);
  for (const [n, t] of [20.6, 20.2, 19.8].entries()) assert.equal(paaOvn._braattFall(SONER[0], ms + (n + 1) * 60000, { temp: t }, hend, 0, 1.6), false);
  // Tredje brå fall på et døgn avvises, og det sies fra én gang
  const ofte = new Motor({}, { soner: [SONER[0]], skygge: false });
  hend = [];
  const fallVed = (start) => [21, 20.6, 20.2, 19.8, 19.4].map((t, n) => ofte._braattFall(SONER[0], start + n * 60000, { temp: t }, hend)).pop();
  assert.equal(fallVed(ms), true);
  assert.equal(fallVed(ms + 3 * TIME), true);
  assert.equal(fallVed(ms + 6 * TIME), false);
  assert.equal(fallVed(ms + 9 * TIME), false);
  assert.deepEqual(hend.map((h) => h.type), ['lufting_antatt', 'lufting_antatt', 'lufting_avvist']);
  assert.equal(fallVed(ms + 40 * TIME), true, 'etter et døgn uten fall gjelder det igjen');
  // Kan slås av
  const av = new Motor({}, { soner: [SONER[0]], skygge: false, luftingUtenSensor: false });
  for (let n = 0; n < 10; n++) b = tick(av, ms + n * 60000, { stue: uten(21 - n * 0.3) });
  assert.notEqual(b.soner[0].settpunkt, 7);
});

test('rommene regnes på nytt én gang i døgnet, om natta, ett rom per minutt', () => {
  const historikk = {};
  const m = new Motor({}, { soner: SONER.slice(0, 2) }, historikk);
  const kalt = [];
  m.modeller.regnOm = (key) => { kalt.push(key); return { feil3: 0.21, ledd: ['nabo'], rader: 300, dogn: 9 }; };
  const maal = { stue: maaling(21, 0), gang: maaling(19, 0) };
  // Før klokka tre skjer ingenting
  tick(m, oslo(2026, 12, 9, 2, 50), maal);
  assert.deepEqual(kalt, []);
  const b1 = tick(m, oslo(2026, 12, 9, 3, 0), maal);
  assert.deepEqual(kalt, ['stue']);
  assert.match(b1.hendelser.find((h) => h.type === 'omregnet').tekst, /Stue: regnet på nytt fra 300 målevinduer over 9 døgn\. Treffer 0,21 °C tre timer fram, med varme fra naborom/);
  tick(m, oslo(2026, 12, 9, 3, 1), maal);
  tick(m, oslo(2026, 12, 9, 3, 2), maal);
  tick(m, oslo(2026, 12, 9, 15, 0), maal);
  assert.deepEqual(kalt, ['stue', 'gang']);
  // Neste natt igjen
  tick(m, oslo(2026, 12, 10, 3, 0), maal);
  assert.equal(kalt.length, 3);
  // Uten historikk (eldre oppsett, tester) regnes ingenting om
  const uten = new Motor({}, { soner: SONER.slice(0, 1) });
  uten.modeller.regnOm = () => { throw new Error('skal ikke kalles'); };
  tick(uten, oslo(2026, 12, 9, 4, 0), maal);
});

test('sparerapporten føres for lærte rom med effektmåling når motoren styrer', () => {
  const tilstand = { modeller: { rom: { stue: ferdigLaert({ r: 2.0, k: 0.05 }) } } };
  const m = new Motor(tilstand, { soner: [SONER[0]], skygge: false });
  const kalk = { marginalpris: () => 2, takForIdag: () => null };
  let ms = oslo(2026, 12, 9, 2);
  let b;
  // Natt: rommet er senket og ovnen står. Komforttemperaturen (22 °C ved 0 ute) ville krevd 0,55 av 2 kW.
  for (let n = 0; n <= 60; n++) { b = tick(m, ms, { stue: maaling(20, 0) }, { uteMaalt: 0, vaer: flattVaer(ms - TIME, 0), kalk }); ms += 60000; }
  naer(b.spart.rom_kr, 0.55 * 2 * 2, 0.05);
  assert.deepEqual([b.spart.maaned, b.spart.rom_med, b.spart.rom_totalt], ['2026-12', 1, 1]);
  // I skyggemodus styrer ikke appen, og da er det ingenting å ta æren for
  const skygge = new Motor({ modeller: { rom: { stue: ferdigLaert({ r: 2.0, k: 0.05 }) } } }, { soner: [SONER[0]], skygge: true });
  for (let n = 0; n <= 10; n++) b = tick(skygge, ms + n * 60000, { stue: maaling(20, 0) }, { uteMaalt: 0, vaer: flattVaer(ms - TIME, 0), kalk });
  assert.equal(b.spart.kr, 0);
});

test('planen regner med varme fra naborom og døgnprofilen', () => {
  const m = new Motor({}, { soner: [SONER[0]] });
  const modell = { k: 0.03, kv: 0, g: 0, kn: 0.1, blokk: [0, 0, 0, 0.4], sol: { ost: 0, sor: 0, vest: 0 } };
  const kveld = oslo(2026, 12, 9, 20);
  const v = m.vilkaar(modell, null, { ms: kveld, nabo: 22, ute: 0 });
  naer(v.k, 0.13, 1e-9);
  naer(v.gevinst, 0.4 + 0.1 * 22, 1e-9);
  // Uten kjent nabotemperatur brukes bare rommets egne tall
  assert.deepEqual(m.vilkaar(modell, null, { ms: oslo(2026, 12, 9, 3) }), { k: 0.03, gevinst: 0 });
});

test('bytte av temperaturføler er ikke et temperaturfall: målevinduet starter på nytt', () => {
  const kjor = (bytt) => {
    const tilstand = {};
    const m = new Motor(tilstand, { soner: [SONER[0]] });
    let ms = oslo(2026, 11, 23, 1);
    for (let n = 0; n < 6 * 60; n++) {
      // Rommet står helt stille. Etter tre timer leses det fra en føler som viser 2,5 °C mindre.
      const ny = bytt && n >= 180;
      tick(m, ms, { stue: { ...maaling(ny ? 21 : 23.5, 0), tempKilde: ny ? 'a+b' : 'a' } }, { uteMaalt: 0, vaer: flattVaer(ms - TIME, 0) });
      ms += 60000;
    }
    return (tilstand.modeller.rom.stue.siste || []).map((v) => v.y);
  };
  assert.ok(kjor(true).every((y) => y === 0), `lært fall: ${kjor(true)}`);
  assert.ok(kjor(false).length >= 2);
});

// ----------------------------------------------------------------------
//  Korrigering, treffsikkerhet, lufting og kapasitet i planen
// ----------------------------------------------------------------------
/** Kjør motoren minutt for minutt med en termostat som gjør det den blir bedt om. */
function forlop(m, start, minutter, hver) {
  if (!m.testSp) m.testSp = {};          // termostatenes settpunkt lever videre mellom kallene
  const sp = m.testSp;
  let siste;
  for (let n = 0; n < minutter; n++) {
    const ms = start + n * 60000;
    const inn = hver(ms, n, sp) || {};
    const maalinger = {};
    // Noen stiller på veggen: termostaten står der til vi ber om noe annet
    for (const [key, v] of Object.entries(inn.maalinger || {})) if (v.settpunkt !== undefined) sp[key] = v.settpunkt;
    for (const s of m.soner()) maalinger[s.key] = { temp: 21, effektW: 0, levende: true, ...(inn.maalinger || {})[s.key], settpunkt: ((inn.maalinger || {})[s.key] || {}).settpunkt ?? sp[s.key] ?? 20 };
    siste = m.tick({ ms, kalk: null, spot: new Spotpriser(), vaer: flattVaer(ms - TIME, 0), uteMaalt: 0, totalW: 800, timeKwh: 0.3, ...inn, maalinger });
    for (const p of siste.soner) if (p.settpunkt !== null && !(inn.laas || {})[p.key]) sp[p.key] = p.settpunkt;
    m.testHendelser = (m.testHendelser || []).concat(siste.hendelser.map((h) => h.type));
  }
  return siste;
}

test('skrur du på termostaten selv, holdes det — og vårt eget settpunkt regnes ikke som en justering', () => {
  const m = new Motor({}, { soner: [SONER[0]], skygge: false, holdTilSkifte: false, korreksjonTimer: 3 });
  const start = oslo(2026, 11, 23, 12);
  // Ti minutter der termostaten følger oss: ingen justering oppdaget
  let b = forlop(m, start, 10, () => ({}));
  assert.equal(b.soner[0].settpunkt, 22);
  assert.deepEqual(m.t.overstyringer, {});
  // Så setter noen 24 °C på veggen
  b = forlop(m, start + 10 * 60000, 3, () => ({ maalinger: { stue: { settpunkt: 24 } }, laas: { stue: true } }));
  assert.equal(b.soner[0].settpunkt, 24);
  assert.match(b.soner[0].grunn, /Manuell overstyring til kl\. 15:1\d/);
  assert.equal(m.t.justering.stue.logg.length, 1);
  assert.deepEqual([m.t.justering.stue.logg[0].delta, m.t.justering.stue.logg[0].periode], [2, 'dag']);
  // Etter tre timer er programmet tilbake
  b = forlop(m, start + 4 * TIME, 2, () => ({}));
  assert.equal(b.soner[0].settpunkt, 22);
});

test('en manuell endring holdes til programmet skifter — ikke bare noen timer', () => {
  const m = new Motor({}, { soner: [SONER[0]], skygge: false });
  const start = oslo(2026, 11, 23, 12);
  forlop(m, start, 10, () => ({}));
  let b = forlop(m, start + 10 * 60000, 3, () => ({ maalinger: { stue: { settpunkt: 24 } }, laas: { stue: true } }));
  assert.match(b.soner[0].grunn, /Manuell overstyring til kl\. 23:00/);
  assert.match(m.t.logg.map((h) => h.tekst).join(' '), /holdes til kl\. 23:00, da programmet skifter/);
  // Ti timer senere står den fortsatt der du satte den
  b = forlop(m, oslo(2026, 11, 23, 22, 30), 3, () => ({}));
  assert.equal(b.soner[0].settpunkt, 24);
  // Ved nattsenkingen er programmet tilbake
  b = forlop(m, oslo(2026, 11, 23, 23, 1), 3, () => ({}));
  assert.equal(b.soner[0].settpunkt, 19);
  assert.deepEqual(m.t.overstyringer, {});
});

test('manuell endring like før skiftet holdes minst en halv time', () => {
  const m = new Motor({}, { soner: [SONER[0]], skygge: false });
  const start = oslo(2026, 11, 23, 22, 40);
  forlop(m, start, 10, () => ({}));
  const b = forlop(m, start + 10 * 60000, 3, () => ({ maalinger: { stue: { settpunkt: 24 } }, laas: { stue: true } }));
  assert.match(b.soner[0].grunn, /Manuell overstyring til kl\. 23:20/);
});

test('trang time under manuell endring: rommet senkes, og kommer tilbake til det du satte', () => {
  const m = new Motor({}, { soner: [SONER[0]], skygge: false });
  const start = oslo(2026, 11, 23, 12);
  forlop(m, start, 10, () => ({}));
  forlop(m, start + 10 * 60000, 3, () => ({ maalinger: { stue: { settpunkt: 24 } }, laas: { stue: true } }));
  // Timen er nesten brukt opp: rommet senkes selv om du satte det opp
  let b = forlop(m, oslo(2026, 11, 23, 17, 40), 5, () => ({ maalinger: { stue: { temp: 21, effektW: 1900 } }, totalW: 5200, timeKwh: 5.6 }));
  assert.equal(b.soner[0].handling, 'senket');
  assert.ok(b.soner[0].settpunkt < 24);
  // Ny time med god plass: tilbake til 24, ikke til programmets 22
  b = forlop(m, oslo(2026, 11, 23, 18, 1), 10, () => ({ maalinger: { stue: { temp: 21, effektW: 0 } }, totalW: 1000, timeKwh: 0.1 }));
  assert.equal(b.soner[0].handling, 'normal');
  assert.equal(b.soner[0].settpunkt, 24);
  assert.equal(m.testHendelser.filter((h) => h === 'manuell').length, 1, 'senkingen er ikke en ny justering');
});

test('gjentatte justeringer læres: tre like på to dager blir en fast justering, som kan glemmes', () => {
  const m = new Motor({}, { soner: [SONER[0]], skygge: false, holdTilSkifte: false, korreksjonTimer: 1 });
  for (const [dag, time] of [[23, 12], [23, 18], [24, 12]]) {
    const start = oslo(2026, 11, dag, time);
    forlop(m, start, 6, () => ({}));
    forlop(m, start + 6 * 60000, 2, () => ({ maalinger: { stue: { settpunkt: 23 } }, laas: { stue: true } }));
    forlop(m, start + 90 * 60000, 5, () => ({}));
  }
  assert.deepEqual(m.testHendelser.filter((h) => h !== 'manuell'), ['laert_justering']);
  assert.equal(m.testHendelser.filter((h) => h === 'manuell').length, 3);
  assert.equal(m.t.justering.stue.dag, 1);
  assert.equal(m.t.justering.stue.natt, 0);
  const b = forlop(m, oslo(2026, 11, 25, 12), 3, () => ({}));
  assert.equal(b.soner[0].krav, 23);
  assert.match(b.soner[0].grunn, /lært av dine justeringer/);
  assert.equal(b.soner[0].justering, 1);
  // Om natten gjelder den ikke, og den kan slås av eller glemmes
  assert.equal(forlop(m, oslo(2026, 11, 26, 2), 2, () => ({})).soner[0].krav, 19);
  m.glemJusteringer('stue');
  assert.equal(forlop(m, oslo(2026, 11, 26, 12), 2, () => ({})).soner[0].krav, 22);
});

test('i skyggemodus regnes ingenting som en justering', () => {
  const m = new Motor({}, { soner: [SONER[0]], skygge: true });
  const start = oslo(2026, 11, 23, 12);
  forlop(m, start, 6, () => ({ maalinger: { stue: { settpunkt: 20 } }, laas: { stue: true } }));
  forlop(m, start + 6 * 60000, 3, () => ({ maalinger: { stue: { settpunkt: 24 } }, laas: { stue: true } }));
  assert.deepEqual(m.t.overstyringer, {});
  assert.deepEqual(m.t.justering, {});
});

test('lærer av å komme for sent: neste gang regnes ovnen som svakere, men ikke når noen kom uventet hjem', () => {
  const sone = { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 2, profil: 'fellesrom', dag: 22, natt: 19 };
  const m = new Motor({ modeller: { rom: { stue: ferdigLaert({ r: 3.0, k: 0.05 }) } } }, { soner: [sone], skygge: false });
  // Kl. 05:58–06:02 med rommet på 20 °C: kravet stiger til 22 på et tidspunkt klokka kunne forutsi
  const b = forlop(m, oslo(2026, 11, 24, 5, 58), 5, () => ({ maalinger: { stue: { temp: 20 } } }));
  assert.ok(m.t.treff.stue.faktor < 0.9, `faktor: ${m.t.treff.stue.faktor}`);
  assert.equal(m.t.treff.stue.sene, 1);
  assert.ok(m.planmodell('stue').r < 0.9 * 3.0);
  assert.equal(b.soner[0].modell.treff_faktor, m.t.treff.stue.faktor);
  // Neste morgen er rommet varmt i tide: straffen trappes ned
  forlop(m, oslo(2026, 11, 25, 5, 58), 5, () => ({ maalinger: { stue: { temp: 22 } } }));
  assert.ok(m.t.treff.stue.faktor > 0.87);

  // Et rom som følger en person: hen kommer uventet hjem midt på dagen. Det er ikke modellens feil.
  const rom = { ...sone, key: 'soverom', profil: 'person:sebastian' };
  const m2 = new Motor({ modeller: { rom: { soverom: ferdigLaert({ r: 3.0, k: 0.05 }) } } }, { soner: [rom], skygge: false });
  const person = (hjemme) => ({ naaMs: 0, personer: { sebastian: { navn: 'Sebastian', type: 'voksen', hjemme } } });
  const t0 = oslo(2026, 11, 24, 13);
  forlop(m2, t0, 4, (ms) => ({ maalinger: { soverom: { temp: 20 } }, kontekst: { ...person(false), naaMs: ms } }));
  forlop(m2, t0 + 4 * 60000, 4, (ms) => ({ maalinger: { soverom: { temp: 20 } }, kontekst: { ...person(true), naaMs: ms } }));
  assert.equal(m2.t.treff.soverom.faktor, 1);
  assert.equal(m2.t.treff.soverom.sene, 0);
});

test('åpent vindu: varmen pauses etter noen minutter og kommer tilbake når det lukkes', () => {
  const m = new Motor({}, { soner: [SONER[0]], skygge: false, vinduPauseMin: 3, vinduTemp: 7 });
  const start = oslo(2026, 11, 23, 12);
  const aapen = (er) => () => ({ maalinger: { stue: { temp: 20, aapen: er } } });
  assert.equal(forlop(m, start, 2, aapen(true)).soner[0].settpunkt, 22);          // kort lufting: ingenting skjer
  const b = forlop(m, start + 2 * 60000, 3, aapen(true));
  assert.equal(b.soner[0].handling, 'lufting');
  assert.equal(b.soner[0].settpunkt, 7);
  assert.match(b.soner[0].forklaring, /åpen/);
  assert.equal(forlop(m, start + 5 * 60000, 1, aapen(false)).soner[0].settpunkt, 22);
  // En sensor som alt har stått som åpen i et døgn (henger, eller ble nettopp lagt til rommet): varmen slås aldri av
  const m2 = new Motor({}, { soner: SONER.slice(0, 1), skygge: false });
  const gammel = forlop(m2, start, 6, () => ({ maalinger: { stue: { temp: 20, aapen: true, aapenSiden: start - 23 * 3600000 } } }));
  assert.equal(gammel.soner[0].settpunkt, 22);
  assert.equal(gammel.soner[0].lufter, false);
  assert.match(gammel.soner[0].grunn, /sjekk sensoren/);
  // En sensor som henger på «åpen» får ikke la rommet stå kaldt
  const henger = forlop(m, start + 10 * 60000, 95, aapen(true));
  assert.equal(henger.soner[0].settpunkt, 22);
  assert.match(henger.soner[0].grunn, /sjekk sensoren/);
});

test('planen unngår timer der huset pleier å bruke mye', () => {
  const sone = { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 2, profil: 'fellesrom', dag: 22, natt: 19 };
  const lag = (kapasitetIPlan) => {
    const m = new Motor({ modeller: { rom: { stue: ferdigLaert({ r: 3.0, k: 0.06 }) } } }, { soner: [sone], skygge: false, kapasitetIPlan, maksTimeKwh: 5, planOppGrader: 1.5 });
    // Huset bruker 4 kW kl. 17 hver dag (middag), ellers lite
    for (let dag = 9; dag < 23; dag++) for (let n = 0; n < 288; n++) { const ms = oslo(2026, 11, dag, 0) + n * 300000; m.profil.laer(ms, kal.osloDeler(ms).time === 17 ? 4.0 : 0.6); }
    const ms = oslo(2026, 11, 23, 13, 0);
    const b = m.tick({ ms, kalk: null, spot: flatSpot(ms, 40, 1), vaer: flattVaer(ms - TIME, -8), uteMaalt: -8, totalW: 600, timeKwh: 0, maalinger: { stue: maaling(22.2, 0, 22) } });
    return b.soner[0].plan;
  };
  const med = lag(true);
  const uten = lag(false);
  // Time 4 i planen er kl. 17–18
  assert.ok(med[4].pris > uten[4].pris + 0.5, `påslag: ${med[4].pris} mot ${uten[4].pris}`);
  assert.ok(med[4].u < uten[4].u || med[4].u === 0, `pådrag kl. 17: ${med[4].u} mot ${uten[4].u}`);
  assert.ok(med[3].til > uten[3].til, 'rommet varmes litt ekstra før middagstimen');
  assert.ok(Math.min(...med.slice(0, 8).map((t) => t.til)) >= 21.5, 'uten at det blir kaldt');
});

test('en termostat som runder av eller melder sent, regnes ikke som en justering', () => {
  // Hele grader: vi ber om 21,5 og den melder 22 — fem minutter senere
  const m = new Motor({}, { soner: [{ ...SONER[0], dag: 21.5 }], skygge: false });
  const start = oslo(2026, 11, 23, 12);
  forlop(m, start, 8, () => ({ maalinger: { stue: { settpunkt: 20, steg: 1 } }, laas: { stue: true } }));
  forlop(m, start + 8 * 60000, 4, () => ({ maalinger: { stue: { settpunkt: 22, steg: 1 } }, laas: { stue: true } }));
  assert.deepEqual(m.t.overstyringer, {});
  // Men 24 °C er noe annet enn det vi ba om
  forlop(m, start + 12 * 60000, 2, () => ({ maalinger: { stue: { settpunkt: 24, steg: 1 } }, laas: { stue: true } }));
  assert.equal(m.t.overstyringer.stue.temp, 24);

  // Treg termostat: kl. 23 ber vi om 19, men den melder først dagens 22 (som den fikk tidligere) og så 19
  const m2 = new Motor({}, { soner: [SONER[0]], skygge: false });
  const kveld = oslo(2026, 11, 23, 22, 50);
  forlop(m2, kveld, 14, () => ({ maalinger: { stue: { settpunkt: 21 } }, laas: { stue: true } }));          // har ikke fått med seg noe ennå
  forlop(m2, kveld + 14 * 60000, 3, () => ({ maalinger: { stue: { settpunkt: 22 } }, laas: { stue: true } }));   // dagens, forsinket
  assert.deepEqual(m2.t.overstyringer, {});
});

// ----------------------------------------------------------------------
//  Funn fra gjennomgangen
// ----------------------------------------------------------------------
test('omstart: det termostaten står på etter et strømbrudd, regnes ikke som en justering', () => {
  const tilstand = {};
  const m = new Motor(tilstand, { soner: [SONER[0]], skygge: false });
  const start = oslo(2026, 11, 23, 12);
  forlop(m, start, 10, () => ({}));
  const lagret = JSON.parse(JSON.stringify(tilstand));          // sist lagret: termostaten sto på 22
  // Etter lagringen åpnes et vindu og appen skriver 7. Så går strømmen, og den starter igjen seks minutter senere.
  const m2 = new Motor(lagret, { soner: [SONER[0]], skygge: false });
  m2.testSp = { stue: 7 };
  const b = forlop(m2, start + 16 * 60000, 5, () => ({}));
  assert.deepEqual(m2.t.overstyringer, {});
  assert.deepEqual(m2.t.justering, {});
  assert.equal(b.soner[0].settpunkt, 22);
});

test('justeringer under forvarming eller senking holdes, men læres ikke', () => {
  const sone = { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 2, profil: 'fellesrom', dag: 22, natt: 19 };
  const m = new Motor({}, { soner: [sone], skygge: false, holdTilSkifte: false, korreksjonTimer: 1 });
  for (const dag of [24, 25, 26]) {
    // Kl. 05: appen forvarmer mot 22 (kravet er fortsatt 19). Du skrur ned til 21.
    const start = oslo(2026, 11, dag, 5, 0);
    forlop(m, start, 6, () => ({ maalinger: { stue: { temp: 19 } } }));
    assert.equal(m.testSp.stue, 22);
    forlop(m, start + 6 * 60000, 2, () => ({ maalinger: { stue: { temp: 19, settpunkt: 21 } }, laas: { stue: true } }));
    assert.equal(m.t.overstyringer.stue.temp, 21);
  }
  assert.deepEqual(m.t.justering, {});
});

test('en lært justering læres bort igjen ved å stille tilbake til programmet', () => {
  const m = new Motor({ justering: { stue: { dag: 2, natt: 0, logg: [] } } }, { soner: [SONER[0]], skygge: false, holdTilSkifte: false, korreksjonTimer: 1 });
  for (const [dag, time] of [[23, 12], [23, 18], [24, 12]]) {
    const start = oslo(2026, 11, dag, time);
    forlop(m, start, 6, () => ({}));
    assert.equal(m.testSp.stue, 24);
    forlop(m, start + 6 * 60000, 2, () => ({ maalinger: { stue: { settpunkt: 22 } }, laas: { stue: true } }));
    forlop(m, start + 90 * 60000, 5, () => ({}));
  }
  assert.equal(m.t.justering.stue.dag, 0);
  assert.equal(forlop(m, oslo(2026, 11, 25, 12), 3, () => ({})).soner[0].settpunkt, 22);
});

test('en lav treff-faktor blir ikke stående: den prøves på nytt i kulde og trappes ned over tid', () => {
  const sone = { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 2, profil: 'fellesrom', dag: 22, natt: 19 };
  const m = new Motor({ modeller: { rom: { stue: ferdigLaert({ r: 3.0, k: 0.07 }) } }, treff: { stue: { faktor: 0.7, krav: null, borte: false, varmFra: null, n: 4, sene: 4, laert: true } } }, { soner: [sone], skygge: false });
  const kaldt = { uteMaalt: -8, vaer: flattVaer(oslo(2026, 11, 24, 0), -8) };
  // Med straffen regnet inn «klarer ikke» ovnen 19 → 22 i −8. Det skal likevel telle når rommet er varmt i tide.
  forlop(m, oslo(2026, 11, 24, 5, 58), 5, () => ({ ...kaldt, maalinger: { stue: { temp: 22 } } }));
  assert.ok(m.t.treff.stue.faktor > 0.72, `etter en god morgen: ${m.t.treff.stue.faktor}`);
  // Og uten at noe prøves, trappes den ned et lite steg per døgn
  const foer = m.t.treff.stue.faktor;
  forlop(m, oslo(2026, 11, 25, 12), 2, () => kaldt);
  assert.ok(m.t.treff.stue.faktor > foer);
});

test('termostat med høyere minimum: det den klemmer til, er ikke en justering', () => {
  const m = new Motor({}, { soner: [{ ...SONER[0], type: 'varmepumpe' }], skygge: false, vinduPauseMin: 3 });
  const start = oslo(2026, 11, 23, 12);
  forlop(m, start, 6, () => ({ maalinger: { stue: { min: 16, maks: 30 } } }));
  // Vinduet åpnes: appen ber om 7, varmepumpa tar 16 — og melder det først fem minutter senere
  forlop(m, start + 6 * 60000, 8, () => ({ maalinger: { stue: { aapen: true, settpunkt: 22, min: 16, maks: 30 } }, laas: { stue: true } }));
  forlop(m, start + 14 * 60000, 3, () => ({ maalinger: { stue: { aapen: true, settpunkt: 16, min: 16, maks: 30 } }, laas: { stue: true } }));
  assert.deepEqual(m.t.overstyringer, {});
});

// ----------------------------------------------------------------------
//  Kjølig natt og egne nivåer per termostat
// ----------------------------------------------------------------------
test('soverom: kjølig hele natten — oppvarmingen starter først en time før dagen, lært eller ikke', () => {
  const sone = { key: 'sebastian_soverom', navn: 'Sebastian soverom', type: 'panel', prio: 3, nominell: 1, profil: 'fellesrom', dag: 22, natt: 17 };
  const kjor = (m, ms, temp) => m.tick({ ms, kalk: null, spot: flatSpot(ms, 40, 1), vaer: flattVaer(ms - TIME, -5), uteMaalt: -5, totalW: 500, timeKwh: 0.1, maalinger: { [sone.key]: maaling(temp, 0, 17) } }).soner[0];
  // Ulært: med standardmodellen ville 17 → 22 i −5 startet flere timer før kl. 06
  const ulaert = new Motor({}, { soner: [sone], skygge: false });
  assert.equal(kjor(ulaert, oslo(2026, 12, 2, 2, 0), 17).settpunkt, 17);
  assert.equal(kjor(ulaert, oslo(2026, 12, 2, 4, 30), 17).settpunkt, 17);
  assert.equal(kjor(ulaert, oslo(2026, 12, 2, 5, 5), 17).settpunkt, 22);
  // Lært, tregt rom: planen ville gjerne holdt varmen gjennom natta. Det får den ikke.
  const laert = new Motor({ modeller: { rom: { [sone.key]: ferdigLaert({ r: 1.5, k: 0.05 }) } } }, { soner: [sone], skygge: false });
  for (const [time, minutt] of [[23, 30], [1, 0], [3, 0], [4, 30]]) {
    const p = kjor(laert, oslo(2026, 12, time === 23 ? 1 : 2, time, minutt), 17.5);
    assert.equal(p.settpunkt, 17, `kl. ${time}:${minutt}: ${p.settpunkt} (${p.grunn})`);
  }
  assert.ok(kjor(laert, oslo(2026, 12, 2, 5, 10), 17).settpunkt >= 21.5);
  // Samme rom uten «kjølig natt»: da starter oppvarmingen i tide
  const vanlig = new Motor({ modeller: { rom: { [sone.key]: ferdigLaert({ r: 1.5, k: 0.05 }) } } }, { soner: [{ ...sone, kjoligNatt: false }], skygge: false });
  assert.ok(kjor(vanlig, oslo(2026, 12, 2, 3, 0), 17).settpunkt > 17);
  // Et kjølig rom kommer for sent med vilje: det teller ikke som en bom, og ovnen «straffes» ikke
  const m3 = new Motor({ modeller: { rom: { [sone.key]: ferdigLaert({ r: 1.5, k: 0.05 }) } } }, { soner: [sone], skygge: false });
  forlop(m3, oslo(2026, 12, 2, 5, 58), 5, () => ({ uteMaalt: -5, maalinger: { [sone.key]: { temp: 18.7 } } }));
  assert.equal(m3.t.treff[sone.key].faktor, 1);
  assert.ok(!(m3.testHendelser || []).includes('for_sent'));
  // Stua er ikke et soverom, og får det bare hvis du velger det
  assert.equal(ulaert.kjoligNatt(SONER[0]), false);
  assert.equal(ulaert.kjoligNatt({ ...SONER[0], kjoligNatt: true }), true);
});

test('termostatene i et rom kan ligge på hvert sitt nivå, og det regnes ikke som en justering', async () => {
  const { MotorKobling } = require('../kobling/motor');
  const skrevet = [];
  const termostat = (id, verdi) => ({ id, name: id, available: true, capabilities: ['target_temperature', 'measure_temperature'],
    capabilitiesObj: { target_temperature: { value: verdi, min: 5, max: 30, step: 0.5 }, measure_temperature: { value: 21 } },
    async setCapabilityValue({ value }) { skrevet.push([id, value]); this.capabilitiesObj.target_temperature.value = value; } });
  const enheter = { panel: termostat('panel', 20), gulv: termostat('gulv', 20) };
  const sone = { key: 'kjokken', navn: 'Kjøkken', type: 'panel', prio: 3, nominell: 1.5, profil: 'fellesrom', dag: 22, natt: 19, termostater: ['panel', 'gulv'], forskyvning: { gulv: 2 } };
  const lager = { motor: { soner: [sone], skygge: false } };
  const k = new MotorKobling({ homey: { settings: { get: (n) => lager[n], set: (n, v) => { lager[n] = v; } } }, log() {} });
  const les = () => k.maalinger(enheter).kjokken;
  assert.equal(les().settpunkt, 20);
  k.bilde = { aktiv: true, skygge: false, soner: [{ key: 'kjokken', settpunkt: 22, settpunkt_naa: 20 }] };
  await k._skriv(enheter, oslo(2026, 12, 2, 12));
  assert.deepEqual(skrevet, [['panel', 22], ['gulv', 24]]);
  // Rommets settpunkt leses uten forskyvningen, så motoren ser det den ba om
  assert.equal(les().settpunkt, 22);
  // Grensene til termostaten gjelder fortsatt
  k.bilde.soner[0] = { key: 'kjokken', settpunkt: 29.5, settpunkt_naa: 22 };
  await k._skriv(enheter, oslo(2026, 12, 2, 13));
  assert.deepEqual(skrevet.slice(2), [['panel', 29.5], ['gulv', 30]]);
});

test('effekten i et rom kan måles av en egen måler, for eksempel stikkontakten ovnen står i', () => {
  const { MotorKobling } = require('../kobling/motor');
  const enheter = {
    ovn: { id: 'ovn', available: true, capabilities: ['target_temperature', 'measure_temperature'], capabilitiesObj: { target_temperature: { value: 21 }, measure_temperature: { value: 20 } } },
    gulv: { id: 'gulv', available: true, capabilities: ['target_temperature', 'measure_power'], capabilitiesObj: { target_temperature: { value: 21 }, measure_power: { value: 300 } } },
    plugg: { id: 'plugg', available: true, capabilities: ['onoff', 'measure_power'], capabilitiesObj: { measure_power: { value: 950 } } },
  };
  const lager = { motor: { soner: [], skygge: false } };
  const k = new MotorKobling({ homey: { settings: { get: (n) => lager[n], set: (n, v) => { lager[n] = v; } } }, log() {} });
  const les = (sone) => { k.settInnstillinger({ soner: [{ key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 1, profil: 'fellesrom', dag: 22, natt: 19, ...sone }] }); return k.maalinger(enheter).stue.effektW; };
  assert.equal(les({ termostater: ['ovn'] }), null, 'uten måler vet vi ikke');
  assert.equal(les({ termostater: ['ovn'], effektmaalere: [{ enhet: 'plugg', kap: 'measure_power' }] }), 950);
  // Sammen med en termostat som måler selv: summen, og samme enhet telles bare én gang
  const begge = { termostater: ['ovn', 'gulv'], effekt: [{ enhet: 'gulv', kap: 'measure_power' }] };
  assert.equal(les({ ...begge, effektmaalere: [{ enhet: 'plugg' }, { enhet: 'gulv' }] }), 1250);
  // En måler som er borte, teller ikke
  assert.equal(les({ termostater: ['ovn'], effektmaalere: [{ enhet: 'finnesikke' }] }), null);
});

test('effektmåling som har hengt seg opp ses bort fra, og romtemperaturen kan velges', () => {
  const { MotorKobling } = require('../kobling/motor');
  const naa = oslo(2026, 12, 9, 10);
  const siden = (timer) => new Date(naa - timer * 3600000).toISOString();
  const enheter = {
    // Ovnen melder 800 W, men verdien er ni måneder gammel
    adax: { id: 'adax', available: true, capabilitiesObj: { target_temperature: { value: 22 }, measure_temperature: { value: 21.4 }, measure_power: { value: 800, lastUpdated: siden(6200) } } },
    plugg: { id: 'plugg', available: true, capabilitiesObj: { measure_power: { value: 0.5, lastUpdated: siden(0.01) } } },
    // En ovn som står av, melder heller ikke noe nytt: 0 W er fortsatt en måling
    fyr: { id: 'fyr', available: true, capabilitiesObj: { target_temperature: { value: 22 }, measure_temperature: { value: 23.4 }, measure_power: { value: 0, lastUpdated: siden(48) } } },
    panel: { id: 'panel', available: true, capabilitiesObj: { target_temperature: { value: 22 }, measure_temperature: { value: 20.4 }, measure_power: { value: 1024, lastUpdated: siden(0.01) } } },
    foler: { id: 'foler', available: true, capabilitiesObj: { measure_temperature: { value: 21.2 } } },
  };
  const lager = { motor: { soner: [], skygge: false } };
  const k = new MotorKobling({ homey: { settings: { get: (n) => lager[n], set: (n, v) => { lager[n] = v; } } }, log() {} });
  const les = (sone) => { k.settInnstillinger({ soner: [{ key: 'rom', navn: 'Rom', type: 'panel', prio: 3, nominell: 1, profil: 'fellesrom', dag: 22, natt: 19, ...sone }] }); return k.maalinger(enheter, naa).rom; };
  const egen = [{ enhet: 'adax', kap: 'measure_power' }];
  assert.equal(les({ termostater: ['adax'], effekt: egen }).effektW, null, 'bare en måling som henger: ingen måling');
  assert.equal(les({ termostater: ['adax'], effekt: egen, effektmaalere: [{ enhet: 'plugg', kap: 'measure_power' }] }).effektW, 0.5);
  const stue = { termostater: ['fyr', 'panel'], effekt: [{ enhet: 'fyr', kap: 'measure_power' }, { enhet: 'panel', kap: 'measure_power' }] };
  assert.equal(les(stue).effektW, 1024);
  // Temperaturen: første termostat hvis ikke annet er valgt, ellers valget
  assert.equal(les(stue).temp, 23.4);
  assert.equal(les(stue).tempKilde, 'fyr');
  assert.equal(les({ ...stue, temp: { enhet: 'snitt', kap: 'measure_temperature' } }).tempKilde, 'fyr+panel');
  assert.equal(les({ ...stue, temp: { enhet: 'panel', kap: 'measure_temperature' } }).temp, 20.4);
  assert.equal(les({ ...stue, temp: { enhet: 'snitt', kap: 'measure_temperature' } }).temp, 21.9);
  assert.equal(les({ ...stue, temp: { enhet: 'foler', kap: 'measure_temperature' } }).temp, 21.2);
  assert.equal(les({ ...stue, temp: { enhet: 'borte', kap: 'measure_temperature' } }).temp, 23.4, 'føleren finnes ikke: første termostat');
});

test('henger effektmålingen, regnes effekten fra ovnens kWh-teller', () => {
  const { MotorKobling } = require('../kobling/motor');
  const start = oslo(2026, 12, 9, 10);
  const adax = { id: 'adax', available: true, capabilitiesObj: { target_temperature: { value: 22 }, measure_temperature: { value: 21.4 },
    measure_power: { value: 800, lastUpdated: new Date(start - 6200 * 3600000).toISOString() }, meter_power: { value: 4.592, lastUpdated: new Date(start).toISOString() } } };
  const enheter = { adax };
  const lager = { motor: { soner: [{ key: 'rom', navn: 'Rom', type: 'panel', prio: 3, nominell: 1, profil: 'fellesrom', dag: 22, natt: 19, termostater: ['adax'], effekt: [{ enhet: 'adax', kap: 'measure_power' }] }], skygge: false } };
  const k = new MotorKobling({ homey: { settings: { get: (n) => lager[n], set: (n, v) => { lager[n] = v; } } }, log() {} });
  const les = (min) => k.maalinger(enheter, start + min * 60000).rom.effektW;
  const teller = (min, kwh) => { adax.capabilitiesObj.meter_power = { value: kwh, lastUpdated: new Date(start + min * 60000).toISOString() }; };
  assert.equal(les(0), null, 'første avlesning: vet ikke ennå');
  assert.equal(les(5), null);
  teller(30, 4.707);                       // 0,115 kWh på en halvtime = 230 W
  assert.equal(les(30), 230);
  assert.equal(les(45), 230, 'holdes til telleren melder igjen');
  teller(60, 5.107);                       // full effekt i en halvtime
  assert.equal(les(60), 800);
  assert.equal(les(60 + 80), 0, 'telleren står stille lenge: ovnen står');
  teller(170, 5.117);
  assert.equal(les(170), Math.round(0.01 * 3.6e9 / (110 * 60000)));
  // Samme verdi meldt på nytt: ingenting brukt
  teller(175, 5.117);
  assert.equal(les(175), 0);
  // Har du valgt en måler for rommet, gjelder den alene: telleren ville talt ovnen dobbelt
  enheter.plugg = { id: 'plugg', available: true, capabilitiesObj: { measure_power: { value: 240, lastUpdated: new Date(start).toISOString() } } };
  teller(200, 5.317);
  lager.motor.soner[0].effektmaalere = [{ enhet: 'plugg', kap: 'measure_power' }];
  assert.equal(les(200), 240);
  delete lager.motor.soner[0].effektmaalere;
  // En teller som aldri endrer seg, er en ovn som står
  const k2 = new MotorKobling({ homey: { settings: { get: (n) => lager[n], set: (n, v) => { lager[n] = v; } } }, log() {} });
  adax.capabilitiesObj.meter_power = { value: 5.117, lastUpdated: new Date(start).toISOString() };
  assert.equal(k2.maalinger(enheter, start).rom.effektW, null);
  assert.equal(k2.maalinger(enheter, start + 50 * 60000).rom.effektW, 0);
});

test('termostat som faller tilbake til en gammel verdi: ikke en justering — vår verdi settes igjen', () => {
  const sone = { key: 'soverom', navn: 'Soverom', type: 'panel', prio: 3, nominell: 1, profil: 'fellesrom', dag: 22, natt: 17, kjoligNatt: false };
  const m = new Motor({}, { soner: [sone], skygge: false });
  // Natt: vi ber om 17, termostaten følger. Kl. 06 ber vi om 22, den følger.
  forlop(m, oslo(2026, 12, 4, 23, 30), 10, () => ({ maalinger: { soverom: { temp: 17 } } }));
  assert.equal(m.testSp.soverom, 17);
  forlop(m, oslo(2026, 12, 5, 6, 0), 10, () => ({ maalinger: { soverom: { temp: 17 } } }));
  assert.equal(m.testSp.soverom, 22);
  // Kl. 09:49 går termostaten tilbake til 17 av seg selv (eget program, eller en sky som henger etter)
  const b = forlop(m, oslo(2026, 12, 5, 9, 49), 3, (ms, n) => (n === 0 ? { maalinger: { soverom: { temp: 20, settpunkt: 17 } } } : { maalinger: { soverom: { temp: 20 } } }));
  assert.deepEqual(m.t.overstyringer, {}, 'ingen manuell overstyring');
  assert.equal(b.soner[0].settpunkt, 22);
  assert.equal(m.testSp.soverom, 22, 'satt tilbake til det vi ba om');
  assert.deepEqual(m.testHendelser.filter((h) => h !== 'laerer_om' && h !== 'for_sent'), ['tilbakefall']);
  assert.deepEqual(m.t.justering, {});
  // En verdi vi aldri har bedt om, er fortsatt deg
  forlop(m, oslo(2026, 12, 5, 11, 0), 5, () => ({ maalinger: { soverom: { temp: 21 } } }));
  forlop(m, oslo(2026, 12, 5, 11, 5), 2, () => ({ maalinger: { soverom: { temp: 21, settpunkt: 24 } }, laas: { soverom: true } }));
  assert.equal(m.t.overstyringer.soverom.temp, 24);
  // Og med «hold det jeg setter selv» slått av, holdes ingenting
  const av = new Motor({}, { soner: [sone], skygge: false, holdManuelle: false });
  forlop(av, oslo(2026, 12, 5, 11, 0), 6, () => ({ maalinger: { soverom: { temp: 21 } } }));
  forlop(av, oslo(2026, 12, 5, 11, 6), 3, (ms, n) => (n === 0 ? { maalinger: { soverom: { temp: 21, settpunkt: 24 } } } : { maalinger: { soverom: { temp: 21 } } }));
  assert.deepEqual(av.t.overstyringer, {});
  assert.equal(av.testSp.soverom, 22);
});

// ----------------------------------------------------------------------
//  Hold inntil videre, og «alt er senket»
// ----------------------------------------------------------------------
test('hold inntil videre: går over programmet til det fjernes, og følger det du setter selv', () => {
  const innst = { dagStart: '06:00', nattStart: '23:00' };
  const m = new Motor({}, { aktiv: true, soner: SONER });
  const start = oslo(2026, 11, 23, 12);
  m.hold('stue', 23.5, start);
  const o = m.t.overstyringer.stue;
  assert.deepEqual(kravVed(SONER[0], start, innst, o), { min: 23.5, grunn: 'Holdes på 23,5 °C inntil videre', fast: true });
  // Natt tre døgn senere: fortsatt holdt
  assert.equal(kravVed(SONER[0], oslo(2026, 11, 26, 3), innst, m._overstyring('stue', oslo(2026, 11, 26, 3))).min, 23.5);
  // Du skrur på termostaten: holdet flytter seg dit, og blir ikke til et hold til neste skifte
  const h = m._manuellEndring(SONER[0], oslo(2026, 11, 26, 4), 21, 19);
  assert.match(h[0].tekst, /inntil videre/);
  assert.equal(m.t.overstyringer.stue.hold, true);
  assert.equal(m.t.overstyringer.stue.temp, 21);
  m.fjernOverstyring('stue');
  assert.equal(kravVed(SONER[0], oslo(2026, 11, 26, 12), innst, m._overstyring('stue', oslo(2026, 11, 26, 12))).min, 22);
});

test('alt er senket og timen går likevel over: sies fra én gang per klokketime', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const maalt = { stue: maaling(20, 1900), gang: maaling(18, 950), bad: maaling(23, 700) };
  const kl = oslo(2026, 11, 23, 17, 40);
  const b = tick(m, kl, maalt, { totalW: 5200, timeKwh: 5.6 });
  assert.equal(b.alt_senket, true);
  const h = b.hendelser.filter((x) => x.type === 'alt_senket');
  assert.equal(h.length, 1);
  assert.ok(h[0].forventet_kwh > h[0].grense_kwh, JSON.stringify(h[0]));
  assert.ok(h[0].over_kw > 0);
  // Samme time: ikke en gang til
  const b2 = tick(m, kl + 5 * 60000, maalt, { totalW: 5200, timeKwh: 5.9 });
  assert.equal(b2.hendelser.filter((x) => x.type === 'alt_senket').length, 0);
  // God plass: ingenting å si fra om
  const m2 = new Motor({}, { soner: SONER, skygge: false });
  const rolig = tick(m2, kl, maalt);
  assert.equal(rolig.alt_senket, false);
  assert.equal(rolig.hendelser.filter((x) => x.type === 'alt_senket').length, 0);
});

test('reservert effekt gjør at varmen viker', () => {
  const maalt = { stue: maaling(20, 0), gang: maaling(18, 0), bad: maaling(23, 700) };
  const kl = oslo(2026, 11, 23, 17, 20);
  const uten = tick(new Motor({}, { soner: SONER, skygge: false }), kl, maalt, { totalW: 1500, timeKwh: 0.5 });
  const med = tick(new Motor({}, { soner: SONER, skygge: false }), kl, maalt, { totalW: 1500, timeKwh: 0.5, reservertKw: 4 });
  const antall = (b) => b.soner.filter((p) => p.handling === 'senket').length;
  assert.equal(antall(uten), 0);
  assert.ok(antall(med) > 0, 'med 4 kW holdt av må noe senkes');
  assert.equal(med.reservert_kw, 4);
});

test('pause fra Flow: rommet står på frostsikring til tiden er ute eller det gjenopptas', () => {
  const m = new Motor({}, { soner: SONER, skygge: false });
  const kl = oslo(2026, 11, 23, 12);
  const maalt = { stue: maaling(20, 1500), gang: maaling(19, 0), bad: maaling(24, 0) };
  m.pause('stue', 30, kl);
  const b = tick(m, kl, maalt);
  const stue = b.soner.find((p) => p.key === 'stue');
  assert.equal(stue.handling, 'pause');
  assert.equal(stue.settpunkt, 7);
  assert.match(stue.forklaring, /pauset fra en Flow til kl\. 12:30/);
  assert.equal(b.soner.find((p) => p.key === 'gang').handling, 'normal');
  // Etter en halv time er rommet tilbake
  assert.notEqual(tick(m, kl + 31 * 60000, maalt).soner.find((p) => p.key === 'stue').handling, 'pause');
  // Gjenoppta før tiden
  m.pause('stue', 120, kl + 40 * 60000);
  m.gjenoppta('stue');
  assert.notEqual(tick(m, kl + 41 * 60000, maalt).soner.find((p) => p.key === 'stue').handling, 'pause');
});
