'use strict';

/**
 * «Lad en del av timen» (valgfritt, av som standard).
 *
 * Timegrensen er en energimengde per klokketime. En lader som bare kan slås av og på (eller
 * der laveste trinn er for stort), får aldri plass som jevn effekt i en trang time — men den
 * kan gå i en del av timen. Testene her prøver regelen i ladelogikken, hva som gjelder når
 * batteriet er under minstenivået, og hele kjeden (hus → motor → lader) time for time.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Lading, STANDARD, MIN_AV_MS, MIN_PAA_MS, DEL_START_MIN, DEL_START_FORRANG_MIN, DEL_SLUTT_MIN, DEL_STOPP_MIN } = require('../lib/lading');
const { Motor } = require('../lib/motor');
const { HusKobling } = require('../kobling/hus');
const { MotorKobling } = require('../kobling/motor');
const { Spotpriser } = require('../lib/spotpris');
const { Vaer } = require('../lib/vaer');

const MIN = 60000;
const TIME = 60 * MIN;
const NAA = kal.osloTilUtc(2026, 11, 23, 17, 0);
const kl = (time, minutt = 0) => kal.osloTilUtc(2026, 11, 23, time, minutt);
// En lader som bare kan slås av og på, 7,4 kW (32 A én fase)
const BRYTER = { bryter: { enhet: 'lader', kap: 'onoff' }, effekt: { enhet: 'lader', kap: 'measure_power' }, fastKw: 7.4 };
const MED_STROM = { bryter: { enhet: 'lader', kap: 'onoff' }, strom: { enhet: 'lader', kap: 'target_current' }, effekt: { enhet: 'lader', kap: 'measure_power' } };
const naer = (a, b, slakk, hva = '') => assert.ok(Math.abs(a - b) <= slakk, `${hva} ${a} ≠ ${b}`);

/**
 * En forenklet time: huset trekker `hus(n)` kW, motoren holder `reserve` i tillegg, og bilen får
 * det som er til overs — regnet som motoren gjør det (tillatt effekt er aldri over timegrensen,
 * og aldri regnet over mindre enn et kvarter). Returnerer forbruket per time og hva laderen gjorde.
 */
function kjor(l, { grense = 5, hus = () => 1.3, reserve = 0.35, minutter = 60, fra = NAA, ladeKw = 7.4 } = {}) {
  let forbrukt = 0;
  let pa = false;
  const timer = [];
  const logg = [];
  for (let n = 0; n < minutter; n++) {
    const ms = fra + n * MIN;
    if (n % 60 === 0 && n) { timer.push(forbrukt); forbrukt = 0; }
    const minutterIgjen = 60 - (n % 60);
    const igjen = grense - forbrukt;
    const tillatt = Math.min(igjen / Math.max(minutterIgjen / 60, 0.25), grense);
    const bilensKw = tillatt - hus(n) - reserve;
    const v = l.vurder({
      ms, ledigKw: Math.max(0, bilensKw), pa, maaltKw: pa ? ladeKw : 0, trangt: hus(n) >= 0.97 * tillatt,
      friKwh: Lading.friKwh({ igjen, tillatt_kw: tillatt }, minutterIgjen, bilensKw), minutterIgjen,
      friNesteKwh: Lading.friNesteKwh({ grense, tillatt_kw: tillatt }, bilensKw),
    });
    if (v.handling === 'start') pa = true;
    if (v.handling === 'stopp') pa = false;
    l.utfort(v, ms);
    logg.push({ n, handling: v.handling, pa, tekst: v.forklaring, okt: Boolean(v.okt) });
    forbrukt += (hus(n) + (pa ? ladeKw : 0)) / 60;
  }
  timer.push(forbrukt);
  return { timer, logg, paa: logg.filter((x) => x.pa).map((x) => x.n) };
}

// ----------------------------------------------------------------------
//  Regnestykket
// ----------------------------------------------------------------------
test('valget er av som standard, og tidene er faste verdier i koden', () => {
  assert.equal(STANDARD.delAvTimen, false);
  assert.deepEqual([DEL_START_MIN, DEL_START_FORRANG_MIN, DEL_SLUTT_MIN, DEL_STOPP_MIN], [10, 5, 1, 2]);
  assert.equal(DEL_START_FORRANG_MIN * 60000, MIN_PAA_MS, 'den korteste økten er minste på-tid');
});

test('minutter igjen av klokketimen', () => {
  assert.equal(Lading.minutterIgjen(kl(17, 0)), 60);
  assert.equal(Lading.minutterIgjen(kl(17, 36)), 24);
  assert.equal(Lading.minutterIgjen(kl(17, 59) + 30000), 0.5);
});

test('timens frie energi: det som er igjen, minus det huset ventes å bruke resten av timen og et kvarter til', () => {
  // Grense 5 kWh, hel time igjen. Huset (med reserve) tar 2 kW av de 5 som er tillatt: bilen har 3.
  assert.equal(Lading.friKwh({ igjen: 5, tillatt_kw: 5 }, 60, 3), 2.5);                  // 5 − 2 × (1 + 0,25)
  // 24 minutter igjen, 3,8 kWh igjen: 3,8 − 2 × (0,4 + 0,25)
  assert.equal(Lading.friKwh({ igjen: 3.8, tillatt_kw: 5 }, 24, 3), 2.5);
  // Timen er alt for full: under null, ikke avkortet
  naer(Lading.friKwh({ igjen: 0.3, tillatt_kw: 1.2 }, 10, -0.5), 0.3 - 1.7 * (10 / 60 + 0.25), 0.001);
  // Uten et sikkert timeregnskap er svaret «vet ikke»
  assert.equal(Lading.friKwh({ igjen: 5, tillatt_kw: 5, usikker: true }, 60, 3), null);
  assert.equal(Lading.friKwh(null, 60, 3), null);
  assert.equal(Lading.friKwh({ igjen: 5, tillatt_kw: 5 }, 60, null), null);
  assert.equal(Lading.friKwh({ igjen: NaN, tillatt_kw: 5 }, 60, 3), null);
});

// ----------------------------------------------------------------------
//  Regelen i ladelogikken
// ----------------------------------------------------------------------
test('av som standard: laderen starter aldri, men forklaringen sier hva valget ville gitt', () => {
  const l = new Lading({}, { ...BRYTER });
  const r = kjor(l);
  assert.deepEqual(r.paa, [], 'laderen sto aldri på');
  naer(r.timer[0], 1.3, 0.001, 'bare huset');
  assert.match(r.logg[45].tekst, /Ingen ledig effekt \(3\.4 kW\) — 7\.4 kW trengs\./);
  assert.match(r.logg[45].tekst, /Timen har likevel energi til ca\. \d+ min lading: slå på «Lad en del av timen» i innstillingene/);
});

test('slått på: økten legges sist i timen, varer til timens energi er brukt, og timen holder grensen', () => {
  const l = new Lading({}, { ...BRYTER, delAvTimen: true });
  const r = kjor(l, { minutter: 120 });
  // Tidlig i timen: venter, og sier når økten kommer
  assert.equal(r.logg[0].handling, 'av');
  assert.equal(r.logg[0].okt, true, 'timen har en økt, den kommer senere');
  assert.match(r.logg[0].tekst, /Timen har plass til ca\. 23 min lading: økten starter senere i timen, rundt kl\. 17:35/);
  // Økten starter når den rekker timen ut, og varer nesten dit
  const start = r.logg.find((x) => x.handling === 'start');
  assert.equal(start.n, 34);
  assert.match(start.tekst, /Timen har plass til ca\. 25 min lading på 7\.4 kW — starter en økt/);
  assert.match(r.logg[40].tekst, /Lader en del av timen: timen har plass til ca\. \d+ min til på 7\.4 kW/);
  assert.equal(r.logg[40].okt, true);
  const stopp = r.logg.find((x) => x.handling === 'stopp');
  assert.equal(stopp.n, 59);
  assert.match(stopp.tekst, /Timens plass til lading er brukt/);
  // Én økt i hver time, 25 minutter, og begge timene under grensen med margin
  assert.deepEqual(r.logg.filter((x) => x.handling === 'start').map((x) => x.n), [34, 94]);
  assert.equal(r.paa.length, 50);
  for (const t of r.timer) assert.ok(t > 4.2 && t < 4.6, `timen endte på ${t.toFixed(2)} kWh`);
  // Uten valget hadde bilen ikke fått noe: 2 × 25 min × 7,4 kW = 6,2 kWh til bilen på to timer
  naer(r.timer[0] + r.timer[1] - 2 * 1.3, (50 * 7.4) / 60, 0.01, 'til bilen');
});

test('settes stekeovnen på mens bilen lader, er det bilen som stopper — timen holder', () => {
  const l = new Lading({}, { ...BRYTER, delAvTimen: true });
  // Ti på hel: 3 kW til. Da har bilen ladet i 16 minutter.
  const r = kjor(l, { hus: (n) => (n >= 50 ? 4.3 : 1.3) });
  assert.equal(r.logg.find((x) => x.handling === 'start').n, 34);
  assert.equal(r.logg.find((x) => x.handling === 'stopp').n, 50, 'stoppet i samme minutt');
  assert.ok(r.timer[0] < 5, `timen endte på ${r.timer[0].toFixed(2)} kWh`);
  assert.match(r.logg[55].tekst, /for lite til en økt \(minst 10 min\)/);
});

test('for lite energi til en økt: laderen slås ikke på for noen minutters skyld', () => {
  const l = new Lading({}, { ...BRYTER, delAvTimen: true });
  // Huset tar 3 kW av en grense på 5: det er aldri ti minutters lading igjen.
  const r = kjor(l, { hus: () => 3.0 });
  assert.deepEqual(r.paa, []);
  assert.match(r.logg[50].tekst, /Timen har plass til \d min lading — for lite til en økt \(minst 10 min\)/);
  assert.equal(r.logg[50].okt, false);
});

test('er timen i ferd med å sprekke, startes ingen økt, og en økt som går stoppes med en gang', () => {
  const l = new Lading({}, { ...BRYTER, delAvTimen: true });
  const inn = { ms: kl(17, 40), ledigKw: 3, pa: false, maaltKw: 0, friKwh: 3.0, minutterIgjen: 20 };
  assert.equal(l.vurder({ ...inn, trangt: true }).handling, 'av');
  const v = l.vurder(inn);
  assert.deepEqual([v.handling, v.del, v.okt], ['start', true, true]);
  l.utfort(v, kl(17, 40));
  assert.equal(l.m.del_time, kl(17, 0));
  // Minuttet etter er timen rød: stopp, uten å vente på minste på-tid
  const stopp = l.vurder({ ...inn, ms: kl(17, 41), pa: true, maaltKw: 7.4, friKwh: 2.8, minutterIgjen: 19, trangt: true });
  assert.equal(stopp.handling, 'stopp');
  l.utfort(stopp, kl(17, 41));
  assert.equal(l.m.del_time, null);
});

test('etter en økt hviler laderen et kvarter, også når timen har plass til en ny', () => {
  const l = new Lading({}, { ...BRYTER, delAvTimen: true });
  l.utfort({ handling: 'stopp' }, kl(17, 59));
  const v = l.vurder({ ms: kl(18, 5), ledigKw: 3, pa: false, maaltKw: 0, friKwh: 7.0, minutterIgjen: 55 });
  assert.equal(v.handling, 'av');
  assert.match(v.forklaring, /Timen har plass til ca\. 56 min lading, men laderen ble slått av kl\. 17:59 og hviler til kl\. 18:14/);
  assert.equal(l.vurder({ ms: kl(17, 59) + MIN_AV_MS, ledigKw: 3, pa: false, maaltKw: 0, friKwh: 7.0, minutterIgjen: 46 }).handling, 'start');
});

test('ny time: økten fortsetter bare hvis den nye timen har plass til en økt derfra', () => {
  const l = new Lading({}, { ...BRYTER, delAvTimen: true });
  l.utfort({ handling: 'start', trinn: 1, del: true }, kl(17, 40));
  // Kl. 18:00 har timen energi til 23 minutter: for tidlig for en økt som skal vare timen ut.
  const v = l.vurder({ ms: kl(18, 0), ledigKw: 3.3, pa: true, maaltKw: 7.4, friKwh: 2.9, minutterIgjen: 60 });
  assert.equal(v.handling, 'stopp');
  assert.match(v.forklaring, /Ny time: økten fra forrige time er over\. Timen har plass til ca\. 23 min lading senere i timen\./);
  // Har den nye timen energi til (nesten) hele timen, står laderen på
  const l2 = new Lading({}, { ...BRYTER, delAvTimen: true });
  l2.utfort({ handling: 'start', trinn: 1, del: true }, kl(17, 40));
  const videre = l2.vurder({ ms: kl(18, 0), ledigKw: 7.0, pa: true, maaltKw: 7.4, friKwh: 7.3, minutterIgjen: 60 });
  assert.equal(videre.handling, 'hold');
  assert.equal(l2.m.del_time, kl(18, 0));
});

test('anslaget for neste time: grensen minus det huset ventes å bruke i en hel time og et kvarter til', () => {
  // Huset ventes å bruke 1,3 kW (tillatt 5, til overs til bilen 3,7): 5 − 1,3 × 1,25 = 3,375 kWh
  assert.equal(Lading.friNesteKwh({ grense: 5, tillatt_kw: 5 }, 3.7), 3.375);
  // Er timen alt for full (bilens andel under null), ventes huset å bruke det som er tillatt og mer til
  assert.equal(Lading.friNesteKwh({ grense: 5, tillatt_kw: 2 }, -1), 1.25);
  assert.equal(Lading.friNesteKwh({ grense: 5, tillatt_kw: 5, usikker: true }, 3.7), null);
  assert.equal(Lading.friNesteKwh(null, 3.7), null);
  // Koblingen sender det med sammen med timens egen energi
  const b = { budsjett: { grense: 5, igjen: 3, tillatt_kw: 5, usikker: false } };
  assert.deepEqual(HusKobling.timensEnergi(kl(17, 30), b, 3.7), { friKwh: 2.025, minutterIgjen: 30, friNesteKwh: 3.375 });
  assert.deepEqual(HusKobling.timensEnergi(kl(17, 30), { budsjett: { ...b.budsjett, usikker: true } }, 3.7), { friKwh: null, minutterIgjen: null, friNesteKwh: null });
});

test('økten stopper ved siste tick før timeskiftet: laderen står ikke på inn i en time det ikke er regnet på', () => {
  const ny = () => { const l = new Lading({}, { ...BRYTER, delAvTimen: true }); l.utfort({ handling: 'start', trinn: 1, del: true }, kl(17, 40)); return l; };
  // To minutter igjen, og timen har energi til åtte: laderen står på
  const inn = { ledigKw: 3, pa: true, maaltKw: 7.4, friKwh: 1.0, friNesteKwh: 2.9 };
  assert.equal(ny().vurder({ ...inn, ms: kl(17, 58), minutterIgjen: 2 }).handling, 'hold');
  // Siste tick i timen: stopp, selv om det er energi igjen — neste time har bare plass til 23 minutter
  const v = ny().vurder({ ...inn, ms: kl(17, 59), minutterIgjen: 1 });
  assert.equal(v.handling, 'stopp');
  assert.match(v.forklaring, /Timen er snart over — økten stopper før timeskiftet og fortsetter når en time har plass\./);
  // Også et halvt minutt før (tickene følger ikke klokka), og når anslaget for neste time mangler
  assert.equal(ny().vurder({ ...inn, ms: kl(17, 59) + 30000, minutterIgjen: 0.5 }).handling, 'stopp');
  assert.equal(ny().vurder({ ...inn, friNesteKwh: null, ms: kl(17, 59), minutterIgjen: 1 }).handling, 'stopp');
  // Har neste time plass til laderen hele veien (59 min på 7,4 kW = 7,28 kWh), går økten rett over
  const l = ny();
  assert.equal(l.vurder({ ...inn, friNesteKwh: 7.3, ms: kl(17, 59), minutterIgjen: 1 }).handling, 'hold');
  assert.equal(l.vurder({ ...inn, friKwh: 7.3, friNesteKwh: 7.3, ms: kl(18, 0), minutterIgjen: 60 }).handling, 'hold');
  // En lader som nettopp er slått på, får stå minste på-tid ut også over timeskiftet
  const fersk = new Lading({}, { ...BRYTER, delAvTimen: true });
  fersk.utfort({ handling: 'start', trinn: 1 }, kl(17, 57));
  const f = fersk.vurder({ ...inn, ms: kl(17, 59), minutterIgjen: 1 });
  assert.equal(f.handling, 'hold');
  assert.match(f.forklaring, /slått på kl\. 17:57 og står på til kl\. 18:02/);
});

test('en økt startes ikke så sent i timen at den ikke rekker minstetiden før timeskiftet', () => {
  // Åtte minutter igjen, og timen har energi til tretten minutters lading
  const inn = { ms: kl(17, 52), ledigKw: 1.2, pa: false, maaltKw: 0, friKwh: 1.6, minutterIgjen: 8 };
  const v = new Lading({}, { ...BRYTER, delAvTimen: true }).vurder(inn);
  assert.equal(v.handling, 'av');
  assert.match(v.forklaring, /Timen har plass til ca\. 12 min lading, men det er for sent i timen til en økt \(minst 10 min\) — venter på neste time\./);
  assert.notEqual(v.okt, true, 'det kommer ingen økt i denne timen');
  // Elleve minutter igjen rekker akkurat: ti minutter før siste tick
  assert.equal(new Lading({}, { ...BRYTER, delAvTimen: true }).vurder({ ...inn, ms: kl(17, 49), minutterIgjen: 11 }).handling, 'start');
  // Under minstenivået holder fem minutter: da startes den med åtte minutter igjen, men ikke med fire
  const under = new Lading({}, { ...UNDER, delAvTimen: true });
  assert.equal(under.vurder({ ...inn, forrang: true }).handling, 'start');
  const sent = new Lading({}, { ...UNDER, delAvTimen: true }).vurder({ ...inn, forrang: true, ms: kl(17, 56), minutterIgjen: 4 });
  assert.equal(sent.handling, 'av');
  assert.match(sent.forklaring, /for sent i timen til en økt \(minst 5 min\)/);
});

test('huset bruker mindre enn ventet mens bilen lader: energien som blir igjen, tas ikke med over timeskiftet', () => {
  const l = new Lading({}, { ...BRYTER, delAvTimen: true });
  // Fra tjue på hel faller huset fra 0,6 til 0,2 kW. Økten har da energi igjen når timen er omme.
  const r = kjor(l, { minutter: 120, hus: (n) => (n % 60 >= 40 ? 0.2 : 0.6) });
  const stopp = r.logg.filter((x) => x.handling === 'stopp');
  assert.deepEqual(stopp.map((x) => x.n), [59, 119]);
  assert.match(stopp[0].tekst, /Timen er snart over — økten stopper før timeskiftet/);
  assert.ok(!r.paa.includes(60), 'laderen står ikke på i første minutt av den nye timen');
  assert.ok(!r.logg.some((x) => /Ny time: økten fra forrige time er over/.test(x.tekst)));
  for (const t of r.timer) assert.ok(t < 5, `timen endte på ${t.toFixed(2)} kWh`);
});

test('en lader som nesten får plass hele timen, går uten stopp over timeskiftet — uten valget stoppes den fem på hel og hviler et kvarter', () => {
  const oppsett = { ...BRYTER, fastKw: 3.7 };
  const hus = { grense: 5.2, hus: () => 0.8, ladeKw: 3.7, minutter: 180 };
  // Uten valget: fem på hel får ikke 3,7 kW plass som jevn effekt i resten av timen — stopp, og et
  // kvarters hvile inn i neste time (som da ikke blir full, så det skjer annenhver time)
  const uten = kjor(new Lading({}, { ...oppsett }), hus);
  assert.deepEqual(uten.logg.filter((x) => x.handling === 'stopp').map((x) => x.n), [54, 174]);
  assert.deepEqual(uten.logg.filter((x) => x.handling === 'start').map((x) => x.n), [0, 69]);
  // Med valget: det som er igjen av timen rekker, og neste time har plass — laderen står på hele veien
  const med = kjor(new Lading({}, { ...oppsett, delAvTimen: true }), hus);
  assert.equal(med.logg.filter((x) => x.handling === 'stopp').length, 0);
  assert.equal(med.paa.length, 180);
  for (const t of med.timer) naer(t, 4.5, 0.01, 'timen');
  assert.equal(uten.paa.length, 159);
});

test('uten et sikkert timeregnskap (måleren svarer ikke) er alt som før: ingen økt', () => {
  const l = new Lading({}, { ...BRYTER, delAvTimen: true });
  const av = l.vurder({ ms: kl(17, 40), ledigKw: 3, pa: false, maaltKw: 0, friKwh: null, minutterIgjen: null });
  assert.equal(av.handling, 'av');
  assert.doesNotMatch(av.forklaring, /økt|Lad en del av timen/);
  // Og en lader som står på, stoppes når minste på-tid er over — som uten valget
  l.utfort({ handling: 'start', trinn: 1 }, kl(17, 30));
  assert.equal(l.vurder({ ms: kl(17, 40), ledigKw: 3, pa: true, maaltKw: 7.4, friKwh: null, minutterIgjen: null }).handling, 'stopp');
});

test('får laderen plass som jevn effekt, er det ingen økt: den lader som før', () => {
  const l = new Lading({}, { ...BRYTER, delAvTimen: true });
  const v = l.vurder({ ms: kl(17, 5), ledigKw: 8, pa: false, maaltKw: 0, friKwh: 8.5, minutterIgjen: 55 });
  assert.deepEqual([v.handling, v.del, v.okt], ['start', undefined, undefined]);
  l.utfort(v, kl(17, 5));
  assert.equal(l.m.del_time, null);
  assert.equal(l.vurder({ ms: kl(17, 6), ledigKw: 8, pa: true, maaltKw: 7.4, friKwh: 8.3, minutterIgjen: 54 }).handling, 'hold');
});

test('lader med ladestrøm: økten går på laveste trinn, og en lader som står høyere, tas ned dit', () => {
  // Én fase 230 V: 6 A = 1,38 kW. Bare 0,9 kW er ledig som jevn effekt.
  const l = new Lading({}, { ...MED_STROM, delAvTimen: true });
  const v = l.vurder({ ms: kl(17, 30), ledigKw: 0.9, pa: false, maaltKw: 0, friKwh: 0.8, minutterIgjen: 30 });
  assert.deepEqual([v.handling, v.trinn, v.kw, v.del], ['start', 6, 1.38, true]);
  assert.match(v.forklaring, /Timen har plass til ca\. 34 min lading på 6 A — starter en økt/);
  // Sto den på 16 A da plassen forsvant, går den ned til 6 A og lader timens energi ut
  const l2 = new Lading({}, { ...MED_STROM, delAvTimen: true });
  l2.utfort({ handling: 'start', trinn: 16 }, kl(17, 0));
  const ned = l2.vurder({ ms: kl(17, 40), ledigKw: 0.5, pa: true, maaltKw: 3.68, friKwh: 0.6, minutterIgjen: 20 });
  assert.deepEqual([ned.handling, ned.trinn, ned.okt], ['endre', 6, true]);
  assert.match(ned.forklaring, /Lader en del av timen/);
  l2.utfort(ned, kl(17, 40));
  assert.equal(l2.vurder({ ms: kl(17, 41), ledigKw: 0.5, pa: true, maaltKw: 1.38, friKwh: 0.58, minutterIgjen: 19 }).handling, 'hold');
});

test('lagret tilstand fra før valget fantes lastes som den er', () => {
  const gammel = { satt_trinn: 1, sist_endret: NAA - TIME, soc_full: false, kw_maalt: { 1: 7.2 }, modus: null, forrang_hviler_til: null };
  const l = new Lading(gammel, { ...BRYTER, delAvTimen: true });
  assert.deepEqual([l.m.del_time, l.m.forrang_tom_ms, l.m.forrang_sett_ms], [null, 0, null]);
  assert.equal(l.kwFor(1), 7.2, 'det lærte står');
  // En lader som står på fra før (uten at vi vet om det var en økt), lader timens energi ut
  const v = l.vurder({ ms: kl(17, 40), ledigKw: 3, pa: true, maaltKw: 7.2, friKwh: 2.0, minutterIgjen: 20 });
  assert.deepEqual([v.handling, v.okt], ['hold', true]);
});

// ----------------------------------------------------------------------
//  Under minstenivået
// ----------------------------------------------------------------------
const UNDER = { ...BRYTER, soc: { enhet: 'bil', kap: 'measure_battery' }, tilkoblet: { enhet: 'bil', kap: 'alarm_connected' }, minSoc: 60 };

test('under minstenivået er også en kort økt verdt det: fem minutter holder, ellers ti', () => {
  // Timen har energi til sju minutter på 7,4 kW (0,86 kWh), og det er sju minutter igjen av den.
  const inn = { ms: kl(17, 53), ledigKw: 1.2, pa: false, maaltKw: 0, friKwh: 0.87, minutterIgjen: 7 };
  const vanlig = new Lading({}, { ...UNDER, delAvTimen: true }).vurder(inn);
  assert.equal(vanlig.handling, 'av');
  assert.match(vanlig.forklaring, /Timen har plass til 7 min lading — for lite til en økt \(minst 10 min\)/);
  const under = new Lading({}, { ...UNDER, delAvTimen: true }).vurder({ ...inn, forrang: true });
  assert.deepEqual([under.handling, under.del], ['start', true]);
  assert.match(under.forklaring, /Timen har plass til ca\. 7 min lading på 7\.4 kW — starter en økt\. Batteriet er under 60 %, så også korte økter tas med\./);
  // Varmen viker ikke for en økt: teksten skal ikke si at bilen går foran
  assert.doesNotMatch(under.forklaring, /foran varmen/);
  // Under fem minutter er det ikke verdt en start, heller ikke da
  const kort = new Lading({}, { ...UNDER, delAvTimen: true }).vurder({ ...inn, friKwh: 0.5, forrang: true });
  assert.equal(kort.handling, 'av');
  assert.match(kort.forklaring, /for lite til en økt \(minst 5 min\)/);
});

test('en bil som ikke er hjemme oppdages også når laderen stoppes og startes ofte: tiden uten trekk legges sammen', () => {
  // Ingen «tilkoblet»-sensor, bare effektmåler. Laderen står på ti minutter i hver time, og bilen trekker ingenting.
  const uten = { ...BRYTER, soc: { enhet: 'bil', kap: 'measure_battery' }, minSoc: 60, delAvTimen: true };
  const l = new Lading({}, uten);
  let hvilte = null;
  for (let t = 0; t < 3 && hvilte === null; t++) {
    l.utfort({ handling: 'start', trinn: 1, del: true }, kl(17 + t, 49));
    for (let n = 49; n < 60; n++) {
      const f = l.forrang({ ms: kl(17 + t, n), pa: true, soc: 40, tilkoblet: null, maaltKw: 0 });
      if (f === 0 && hvilte === null) hvilte = kl(17 + t, n);
    }
    l.utfort({ handling: 'stopp' }, kl(18 + t, 0));
    if (hvilte === null) assert.equal(l.forrang({ ms: kl(18 + t, 20), pa: false, soc: 40, tilkoblet: null, maaltKw: 0 }), 7.4);
  }
  assert.equal(hvilte, kl(18, 54), 'etter et kvarter på i alt uten at bilen trakk noe');
  assert.equal(l.m.forrang_hviler_til, kl(18, 54) + 2 * TIME);
  assert.equal(l.forrang({ ms: kl(19, 30), pa: false, soc: 40, tilkoblet: null, maaltKw: 0 }), 0, 'det holdes ikke av plass til en bil som er ute og kjører');
  // En bil som lader, nullstiller tellingen
  const l2 = new Lading({}, uten);
  for (let t = 0; t < 6; t++) {
    l2.utfort({ handling: 'start', trinn: 1, del: true }, kl(17 + t, 49));
    for (let n = 49; n < 60; n++) assert.equal(l2.forrang({ ms: kl(17 + t, n), pa: true, soc: 40, tilkoblet: null, maaltKw: n === 49 ? 0 : 7.3 }), 7.4);
    l2.utfort({ handling: 'stopp' }, kl(18 + t, 0));
  }
  assert.equal(l2.m.forrang_hviler_til, null);
  // Et hull i målingene (appen var nede) telles ikke som tid uten trekk
  const l3 = new Lading({}, uten);
  l3.utfort({ handling: 'start', trinn: 1 }, kl(17, 0));
  l3.forrang({ ms: kl(17, 1), pa: true, soc: 40, tilkoblet: null, maaltKw: 0 });
  l3.forrang({ ms: kl(17, 2), pa: true, soc: 40, tilkoblet: null, maaltKw: 0 });
  l3.forrang({ ms: kl(17, 12), pa: true, soc: 40, tilkoblet: null, maaltKw: 0 });
  assert.equal(l3.m.forrang_tom_ms, MIN, 'ti minutters hull er ikke lagt til');
});

// --- Motorens fordeling ---
const last = (key, prio, effekt, ekstra = {}) => ({
  key, navn: key, type: 'panel', prio, levende: true, styrt: true, temp: 19, mal: 21, krav: 21, grunn: 'Dag',
  avvik: 2, trenger: true, effekt, lufter: false, pause_til: null, ...ekstra,
});
const budsjett = (tillatt) => ({ tillatt_kw: tillatt, igjen: tillatt / 2, grense: 5 });

test('fordelingen: varmen viker ikke for en lader som ikke får plass som jevn effekt', () => {
  const m = new Motor({}, { soner: [], skygge: false });
  // 5,0 tillatt − 1,0 øvrig − 0,35 reserve = 3,65: ikke plass til 7,4 kW uansett hva som senkes.
  const f = m.fordel([last('stue', 2, 0.8), last('bad', 1, 0.7)], budsjett(5.0), 1.0, kl(18, 30), 0, 7.4);
  assert.deepEqual(f.plan.map((x) => x.handling), ['normal', 'normal']);
  assert.equal(f.forrang_kw, 0);
  assert.deepEqual(m.t.senket, {});
  // Det som er til overs (3,65 − 0,7 − 0,8), er det bilen kan lade en del av timen med
  naer(f.balanse, 2.15, 0.001, 'til overs');
});

test('fordelingen: et rom som viker for bilen, sier at det er derfor', () => {
  const m = new Motor({}, { soner: [], skygge: false });
  // 3,0 − 1,0 − 0,35 = 1,65. Laveste trinn (1,38) får plass hvis stua (0,8) viker.
  const f = m.fordel([last('stue', 2, 0.8)], budsjett(3.0), 1.0, kl(18, 30), 0, 1.38);
  assert.equal(f.forrang_kw, 1.38);
  assert.equal(f.plan[0].handling, 'senket');
  assert.match(f.plan[0].forklaring, /^Senket \d\.\d °C — elbilen er under minstenivået og går foran varmen$/);
  // Et rom som måtte ned uansett (timen er for full også uten bilen), sier det som før.
  // 3,34 − 1,0 − 0,35 = 1,99: uten bilen får stua (1,0) plass, gangen (1,0) ikke.
  const full = new Motor({}, { soner: [], skygge: false }).fordel([last('stue', 2, 1.0), last('gang', 3, 1.0)], budsjett(3.34), 1.0, kl(18, 30), 0, 1.38);
  const p = Object.fromEntries(full.plan.map((x) => [x.key, x]));
  assert.equal(full.forrang_kw, 1.38);
  assert.match(p.gang.forklaring, /timen har .* kWh igjen/, 'gangen hadde ikke fått plass uten bilen heller');
  assert.match(p.stue.forklaring, /elbilen er under minstenivået/);
});

// ----------------------------------------------------------------------
//  Hele kjeden: hus → motor → lader, minutt for minutt
// ----------------------------------------------------------------------
function lagApp(lading, soc) {
  const lager = { hus: { lading } };
  const skrevet = [];
  const enhet = (id, kap) => ({
    id, name: id, available: true,
    capabilitiesObj: Object.fromEntries(Object.entries(kap).map(([k, v]) => [k, { value: v }])),
    async setCapabilityValue({ capabilityId, value }) { skrevet.push([id, capabilityId, value]); this.capabilitiesObj[capabilityId].value = value; },
  });
  const enheter = { lader: enhet('lader', { onoff: false, measure_power: 0 }), bil: enhet('bil', { measure_battery: soc, alarm_connected: true }) };
  const app = {
    enheter, skrevet, lager,
    homey: { settings: { get: (k) => lager[k], set: (k, v) => { lager[k] = JSON.parse(JSON.stringify(v)); } }, notifications: { createNotification: async () => {} } },
    motor: { innstillinger: () => ({ aktiv: true, skygge: false, dagStart: '06:00', planOppGrader: 1.0 }), bilde: null },
    spot: new Spotpriser(), bilde: null,
    utloser: new Proxy({}, { get: () => ({ trigger: async () => {} }) }),
    log() {}, error(e) { throw e instanceof Error ? e : new Error(String(e)); },
    api: async () => ({ users: { getUsers: async () => ({}) }, logic: { getVariables: async () => ({}) }, devices: { getDevices: async () => enheter, getDevice: async ({ id }) => enheter[id] } }),
  };
  app.hus = new HusKobling(app);
  return app;
}

/**
 * Tre timer i et hus med en grense på 5 kWh: 1 kW øvrig forbruk, en stue (2 kW når settpunktet
 * står over temperaturen), et bad med prioritet 1, og en lader på 7,4 kW som bare kan slås av og på.
 * `stueTemp` 20,5 = stua trenger varme hele tiden; 22,5 = stua er varm.
 */
async function treTimer({ delAvTimen, soc, stueTemp = 20.5 }) {
  const fastKw = 7.4;
  const app = lagApp({ ...UNDER, delAvTimen }, soc);
  const motor = new Motor({}, {
    soner: [
      { key: 'stue', navn: 'Stue', type: 'panel', prio: 2, nominell: 2.0, profil: 'konstant', dag: 22 },
      { key: 'bad', navn: 'Bad', type: 'gulv', prio: 1, nominell: 0.7, profil: 'konstant', dag: 24 },
    ],
    skygge: false, maksTimeKwh: 5,
  });
  const vaer = new Vaer(Array.from({ length: 48 }, (_, n) => ({ ms: NAA - TIME + n * TIME, temp: -5 })), NAA - TIME);
  const temp = { stue: stueTemp, bad: 24.2 };
  const sp = { stue: 22, bad: 24 };
  const ut = { timer: [], rod: 0, ladeMin: 0, senketMin: 0, bilder: [] };
  let kwh = 0;
  for (let n = 0; n < 180; n++) {
    const ms = NAA + n * MIN;
    if (n % 60 === 0 && n) { ut.timer.push(kwh); kwh = 0; }
    const lader = app.enheter.lader.capabilitiesObj;
    const stueW = sp.stue > temp.stue ? 2000 : 0;
    const ladeW = lader.onoff.value ? fastKw * 1000 : 0;
    lader.measure_power.value = ladeW;
    const h = await app.hus.tick(ms, app.enheter, app.motor.bilde ? app.motor.bilde.status : 'gronn');
    const b = motor.tick({
      ms, kalk: null, spot: app.spot, vaer, uteMaalt: -5, totalW: 1000 + stueW + ladeW, timeKwh: kwh,
      maalinger: { stue: { temp: temp.stue, settpunkt: sp.stue, effektW: stueW, levende: true }, bad: { temp: temp.bad, settpunkt: sp.bad, effektW: 0, levende: true } },
      kontekst: h.kontekst, reservertKw: h.reservertKw, forrangKw: h.forrangKw, annetStyrtW: h.annetStyrtW, rentAnnet: h.rentAnnet,
    });
    app.motor.bilde = b;
    for (const s of b.soner) if (s.settpunkt !== null && s.settpunkt !== undefined) sp[s.key] = s.settpunkt;
    await app.hus.etterMotor(ms, app.enheter, b);
    const stue = b.soner.find((s) => s.key === 'stue');
    if (b.status === 'rod' || b.status === 'kritisk') ut.rod += 1;
    if (lader.onoff.value) ut.ladeMin += 1;
    if (stue.handling === 'senket') ut.senketMin += 1;
    ut.bilder.push({ n, b, stue, lading: app.hus.bilde.lading });
    kwh += (1000 + (sp.stue > temp.stue ? 2000 : 0) + (lader.onoff.value ? fastKw * 1000 : 0)) / 60000;
  }
  ut.timer.push(kwh);
  ut.skrevet = app.skrevet;
  return ut;
}

test('hele kjeden: bilen lader en del av hver time, ingen time går over, og «timen ligger an til» regner med bilen', async () => {
  const r = await treTimer({ delAvTimen: true, soc: 70, stueTemp: 22.5 });
  for (const t of r.timer) assert.ok(t > 4.0 && t < 5.0, `timen endte på ${t.toFixed(2)} kWh av 5`);
  assert.equal(r.rod, 0, 'timen var aldri rød');
  assert.equal(r.senketMin, 0, 'ingen rom ble senket');
  assert.ok(r.ladeMin >= 75 && r.ladeMin <= 90, `bilen ladet ${r.ladeMin} minutter på tre timer`);
  // Én start og én stopp i timen — laderen slås ikke av og på i utide
  assert.deepEqual(r.skrevet.map((s) => s[2]), [true, false, true, false, true, false]);
  // Det som vises underveis: husets tall for seg, og timen med ladingen
  const tidlig = r.bilder[5];
  assert.match(tidlig.lading.forklaring, /økten starter senere i timen, rundt kl\. 17:3\d/);
  assert.equal(tidlig.lading.okt, true);
  assert.equal(tidlig.b.forventet_time_hus_kwh, 1);
  assert.match(tidlig.b.forklaring, /God margin: timen ligger an til 1 kWh av 5\. Med ladingen av bilen: ca\. 4\.\d+ kWh\./);
  naer(tidlig.b.forventet_time_kwh, r.timer[0], 0.15, 'anslaget fem over hel');
  naer(r.bilder[45].b.forventet_time_kwh, r.timer[0], 0.15, 'anslaget kvart på');
  assert.match(r.bilder[45].lading.forklaring, /Lader en del av timen/);
  assert.equal(r.bilder[45].b.lading_kw, 7.4);
});

test('hele kjeden, valget av: bilen lader ikke — som før', async () => {
  const r = await treTimer({ delAvTimen: false, soc: 70, stueTemp: 22.5 });
  assert.equal(r.ladeMin, 0);
  assert.deepEqual(r.skrevet, []);
  for (const t of r.timer) naer(t, 1.0, 0.001, 'bare huset');
  assert.match(r.bilder[5].lading.forklaring, /slå på «Lad en del av timen» i innstillingene/);
  assert.equal(r.bilder[5].b.forventet_time_kwh, r.bilder[5].b.forventet_time_hus_kwh);
  assert.doesNotMatch(r.bilder[5].b.forklaring, /Med ladingen/);
});

test('hele kjeden, bil under minstenivået i et trangt hus: varmen viker ikke, og bilen får de korte øktene som er til overs', async () => {
  // Stua trekker 2 kW hele tiden. Da er det bare seks–sju minutters lading til overs i en time på 5 kWh.
  const under = await treTimer({ delAvTimen: true, soc: 40 });
  assert.equal(under.senketMin, 0, 'stua ble ikke senket for bilens skyld');
  assert.equal(under.rod, 0);
  for (const t of under.timer) assert.ok(t > 3.0 && t < 5.0, `timen endte på ${t.toFixed(2)} kWh av 5`);
  assert.ok(under.ladeMin >= 12 && under.ladeMin <= 24, `bilen ladet ${under.ladeMin} minutter på tre timer`);
  assert.match(under.bilder[5].lading.forklaring, /Huset bruker for mye uten varmen akkurat nå|økten starter senere i timen/);
  // Over minstenivået er så korte økter ikke verdt en start
  const over = await treTimer({ delAvTimen: true, soc: 70 });
  assert.equal(over.ladeMin, 0);
  assert.match(over.bilder[50].lading.forklaring, /for lite til en økt \(minst 10 min\)/);
});

// ----------------------------------------------------------------------
//  Reservasjoner (Flow: «hold av plass til en last») regnes mot husets time
// ----------------------------------------------------------------------
test('en reservasjon er klar når husets time holder — bilen som lader, viker for lasten', () => {
  const lager = { motor: { soner: [], skygge: false } };
  const ny = () => new MotorKobling({ homey: { settings: { get: (n) => lager[n], set: (n, v) => { lager[n] = v; } } }, log() {} });
  const t0 = kl(18, 10);
  const klar = (bilde) => {
    const k = ny();
    k.reservasjoner.be('Tørketrommel', 2000, 90, t0);
    const felles = { aktiv: true, skygge: false, budsjett: { grense: 5 }, uregulert_kw: 1, forklaring: '' };
    k.reservasjoner.kw(t0, 1);                  // motoren har regnet lasten inn i timen
    k.bilde = { ...felles, ...bilde };
    k._reservasjonerEtterTick(t0);
    return k.bilde.reservasjoner[0].klar;
  };
  // Med bilen ligger timen an til 5,4 kWh, men huset alene (med lasten) til 4,6: klar
  assert.equal(klar({ forventet_time_kwh: 5.4, forventet_time_hus_kwh: 4.6 }), true);
  // Huset alene går over: ikke klar
  assert.equal(klar({ forventet_time_kwh: 5.4, forventet_time_hus_kwh: 5.4 }), false);
  // Uten lader finnes bare det ene tallet
  assert.equal(klar({ forventet_time_kwh: 4.6 }), true);
  assert.equal(klar({ forventet_time_kwh: 5.4 }), false);
});
