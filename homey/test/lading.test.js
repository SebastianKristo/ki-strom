'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Lading, trinnKw, velgTrinn } = require('../lib/lading');
const { Lys } = require('../lib/lys');

const MIN = 60000;
const NAA = kal.osloTilUtc(2026, 11, 23, 20, 0);
const KOBLET = { bryter: { enhet: 'lader', kap: 'onoff' }, strom: { enhet: 'lader', kap: 'target_current' }, trinn: [5, 10, 16, 18] };
const lag = (innst = {}, tilstand = {}) => new Lading(tilstand, { ...KOBLET, ...innst });

// ----------------------------------------------------------------------
//  Lading
// ----------------------------------------------------------------------
test('trinnets effekt: enfase, trefase på 230 V og 400 V, og målt verdi', () => {
  assert.equal(trinnKw(16), 3.68);
  assert.equal(trinnKw(16, 3, 230), 6.37);
  assert.equal(trinnKw(16, 3, 400), 11.09);
  assert.equal(trinnKw(16, 1, 230, { 16: 3.5 }), 3.5);
  assert.equal(velgTrinn(4.0, [5, 10, 16, 18], 1, 230), 16);
  assert.equal(velgTrinn(1.0, [5, 10, 16, 18], 1, 230), null);
});

test('starter på høyeste trinn som får plass, og lader ikke uten plass', () => {
  const l = lag();
  const v = l.vurder({ ms: NAA, ledigKw: 4.0, pa: false });
  assert.deepEqual([v.handling, v.trinn, v.kw], ['start', 16, 3.68]);
  assert.equal(l.vurder({ ms: NAA, ledigKw: 1.0, pa: false }).handling, 'av');
  assert.equal(lag({ bryter: null }).vurder({ ms: NAA, ledigKw: 9, pa: false }).handling, 'ingen');
  assert.equal(lag({ automatikk: false }).vurder({ ms: NAA, ledigKw: 9, pa: true, maaltKw: 3 }).handling, 'manuell');
  assert.equal(l.vurder({ ms: NAA, ledigKw: 9, pa: null }).handling, 'utilgjengelig');
  assert.equal(l.vurder({ ms: NAA, ledigKw: 9, pa: false, tilkoblet: false }).handling, 'borte');
});

test('holder trinnet mens plassen er der, går ned når huset trenger effekten, og stopper til slutt', () => {
  const l = lag({}, { satt_trinn: 16, sist_endret: NAA - 20 * MIN });
  // «ledig» er hele plassen bilen kan bruke. 4,0 kW: 16 A (3,68) får fortsatt plass
  assert.equal(l.vurder({ ms: NAA, ledigKw: 4.0, pa: true, maaltKw: 3.68 }).handling, 'hold');
  const ned = l.vurder({ ms: NAA, ledigKw: 2.5, pa: true, maaltKw: 3.68 });
  assert.deepEqual([ned.handling, ned.trinn], ['endre', 10]);
  // ikke engang 5 A (1,15 kW) får plass → stopp
  assert.equal(l.vurder({ ms: NAA, ledigKw: 0.7, pa: true, maaltKw: 3.68 }).handling, 'stopp');
});

test('ned går straks, opp venter på dødbånd og minsteavstand', () => {
  const nylig = lag({}, { satt_trinn: 18, sist_endret: NAA - MIN });
  assert.deepEqual([nylig.vurder({ ms: NAA, ledigKw: 3.9, pa: true, maaltKw: 4.14 }).trinn], [16]);     // rett etter forrige endring
  const l = lag({}, { satt_trinn: 16, sist_endret: NAA - 20 * MIN });
  // 16 → 18 A er bare 0,46 kW: ikke verdt et avbrudd
  const lite = l.vurder({ ms: NAA, ledigKw: 4.2, pa: true, maaltKw: 3.68 });
  assert.deepEqual([lite.handling, lite.trinn], ['hold', 16]);
  const fem = lag({}, { satt_trinn: 5, sist_endret: NAA - 2 * MIN });
  assert.match(fem.vurder({ ms: NAA, ledigKw: 4.0, pa: true, maaltKw: 1.15 }).forklaring, /venter/);
  fem.m.sist_endret = NAA - 6 * MIN;
  assert.deepEqual([fem.vurder({ ms: NAA, ledigKw: 4.0, pa: true, maaltKw: 1.15 }).handling], ['endre']);
});

test('det er målt ladeeffekt som holdes utenfor husets forbruk: en nesten full bil holder ikke av mer', () => {
  const l = lag({}, { satt_trinn: 16, sist_endret: NAA - 20 * MIN });
  assert.equal(l.vurder({ ms: NAA, ledigKw: 4.0, pa: true, maaltKw: 1.1 }).kw, 1.1);
  assert.equal(l.styrtW(true, 1.1), 1100);
  assert.equal(l.styrtW(true, null), 3680);
  assert.equal(l.styrtW(false, null), 0);
});

test('batterinivå med hysterese, og bare om natten', () => {
  const l = lag();
  assert.equal(l.vurder({ ms: NAA, ledigKw: 9, pa: true, maaltKw: 3, soc: 81 }).handling, 'stopp');
  assert.equal(l.vurder({ ms: NAA, ledigKw: 9, pa: false, soc: 75 }).handling, 'av');        // full nok
  assert.equal(l.vurder({ ms: NAA, ledigKw: 9, pa: false, soc: 60 }).handling, 'start');
  assert.equal(l.vurder({ ms: NAA, ledigKw: 9, pa: false, soc: 75 }).handling, 'start');     // på vei opp
  const natt = lag({ kunNatt: true });
  assert.equal(natt.vurder({ ms: NAA, ledigKw: 9, pa: false }).handling, 'av');             // kl. 20
  assert.equal(natt.vurder({ ms: NAA + 3 * 60 * MIN, ledigKw: 9, pa: false }).handling, 'start');
  assert.equal(natt.vurder({ ms: kal.osloTilUtc(2026, 11, 24, 6, 5), ledigKw: 9, pa: true, maaltKw: 3 }).handling, 'stopp');
});

test('trinnets virkelige effekt læres, men ikke når bilen struper selv', () => {
  const l = lag({}, { satt_trinn: 16, sist_endret: NAA - 10 * MIN });
  l.vurder({ ms: NAA, ledigKw: 4, pa: true, maaltKw: 3.5 });
  assert.equal(l.m.kw_maalt[16], 3.5);
  l.vurder({ ms: NAA, ledigKw: 4, pa: true, maaltKw: 1.0 });
  assert.equal(l.m.kw_maalt[16], 3.5);
  l.utfort({ handling: 'endre', trinn: 10 }, NAA);
  assert.deepEqual([l.m.satt_trinn, l.m.sist_endret], [10, NAA]);
  l.utfort({ handling: 'stopp' }, NAA);
  assert.equal(l.m.satt_trinn, null);
});

// ----------------------------------------------------------------------
//  Lys
// ----------------------------------------------------------------------
const INNST = { dagStart: '06:00', nattStart: '23:00' };
const kl = (t, m = 0) => kal.osloTilUtc(2026, 11, 24, t, m);

test('glemt lys: av etter fravær, ikke mens noen er der, og ikke når sensoren har falt ut', () => {
  const regel = { key: 'sov', lys: 'l1', naervaer: { enhet: 's1', kap: 'alarm_motion' }, fravaerMin: 5 };
  const l = new Lys({}, [regel]);
  const kjor = (ms, naervaer, endret) => l.tick({ ms, innst: INNST, lys: { sov: { pa: true, naervaer, naervaerEndretMs: endret } } });
  assert.equal(kjor(kl(14, 0), true, kl(13, 50)).status.sov.status, 'i_bruk');
  assert.equal(kjor(kl(14, 3), false, kl(14, 1)).status.sov.status, 'venter');
  const av = kjor(kl(14, 7), false, kl(14, 1));
  assert.deepEqual(av.handlinger.map((h) => [h.key, h.type]), [['sov', 'av']]);
  assert.deepEqual(kjor(kl(14, 30), null, kl(14, 1)).handlinger, []);
  assert.equal(kjor(kl(14, 30), null, kl(14, 1)).status.sov.status, 'mangler');
  assert.deepEqual(kjor(kl(23, 30), false, kl(20, 0)).handlinger, []);          // utenfor 08–22
});

test('glemt lys uten sensor: av etter maks på-tid', () => {
  const l = new Lys({}, [{ key: 'vask', lys: 'l2', maksPaMin: 30 }]);
  const kjor = (ms, pa = true) => l.tick({ ms, innst: INNST, lys: { vask: { pa } } });
  assert.deepEqual(kjor(kl(10, 0)).handlinger, []);
  assert.deepEqual(kjor(kl(10, 29)).handlinger, []);
  assert.equal(kjor(kl(10, 31)).handlinger.length, 1);
  kjor(kl(10, 32), false);
  assert.deepEqual(kjor(kl(10, 40)).handlinger, [], 'klokka starter på nytt når lyset slås på igjen');
  assert.equal(new Lys({}, [{ key: 'x', lys: 'l', aktiv: false }]).tick({ ms: kl(10), innst: INNST, lys: { x: { pa: true } } }).status.x.status, 'av');
});

test('nattdemping: settes én gang ved skiftet, og manuell endring får stå', () => {
  const l = new Lys({}, [{ key: 'gang', lys: 'l3', type: 'demp', nattProsent: 25, dagProsent: 80 }]);
  const kjor = (ms, dim, pa = true, dimbar = true) => l.tick({ ms, innst: INNST, lys: { gang: { pa, dim, dimbar } } });
  assert.deepEqual(kjor(kl(22, 0), 0.5).handlinger, [{ key: 'gang', type: 'dim', verdi: 0.8, grunn: 'dag' }]);
  assert.deepEqual(kjor(kl(22, 5), 0.8).handlinger, []);
  assert.deepEqual(kjor(kl(23, 1), 0.8).handlinger, [{ key: 'gang', type: 'dim', verdi: 0.25, grunn: 'natt' }]);
  const manuell = kjor(kl(23, 30), 0.6);
  assert.deepEqual(manuell.handlinger, []);
  assert.equal(manuell.status.gang.status, 'manuell');
  assert.equal(kjor(kl(6, 1), 0.6).handlinger[0].verdi, 0.8);
  assert.equal(kjor(kl(7, 0), 0.8, true, false).status.gang.status, 'ikke_dimbar');
});

// ----------------------------------------------------------------------
//  Moduser fra Flow: lad nå, pause, billigste timer
// ----------------------------------------------------------------------
const { billigsteTimer } = require('../lib/lading');
const TIME = 3600000;

test('billigste timer: ukjente priser regnes som snittet, og lik pris går til den tidligste', () => {
  const p = [{ start: 0, pris: 1.0 }, { start: 1, pris: 0.4 }, { start: 2, pris: null }, { start: 3, pris: 0.4 }, { start: 4, pris: 2.0 }];
  assert.deepEqual(billigsteTimer(p, 2), [1, 3]);
  assert.deepEqual(billigsteTimer(p, 3), [1, 2, 3]);          // den ukjente regnes som snittet 0,95, under 1,0
  assert.deepEqual(billigsteTimer(p, 9), [0, 1, 2, 3, 4]);
  assert.deepEqual(billigsteTimer([], 3), []);
});

test('lad nå går forbi «bare om natten», og pause stopper til klokkeslettet', () => {
  const l = lag({ kunNatt: true });
  const inn = { ms: NAA, ledigKw: 4, pa: false };
  assert.equal(l.vurder(inn).handling, 'av');                 // kl. 20: utenfor nattvinduet
  l.ladNaa(NAA, 1);
  assert.equal(l.vurder(inn).handling, 'start');
  assert.equal(l.vurder({ ...inn, ledigKw: 0.2 }).handling, 'av', 'effektgrensen gjelder fortsatt');
  assert.equal(l.vurder({ ...inn, ms: NAA + TIME + MIN }).handling, 'av', 'etter en time er det natt-regelen igjen');

  const p = lag();
  p.pauseTil(NAA + 90 * MIN);
  const v = p.vurder({ ms: NAA, ledigKw: 4, pa: true });
  assert.equal(v.handling, 'stopp');
  assert.match(v.forklaring, /pauset til kl\. 21:30/);
  assert.equal(p.vurder({ ms: NAA + 91 * MIN, ledigKw: 4, pa: false }).handling, 'start');
});

test('billigste timer innen en frist: lader bare i de valgte timene, og avsluttes når bilen trekkes ut', () => {
  const l = lag();
  l.billigste(NAA + 10 * MIN, 2, NAA + 10 * TIME);            // kl. 20:10 → innen kl. 06
  const vindu = l.vindustimer(NAA + 10 * MIN);
  assert.equal(vindu.length, 10);
  assert.equal(vindu[0], NAA);
  // Billigst kl. 01 og kl. 03
  l.settTimer(NAA + 10 * MIN, vindu.map((t, n) => ({ start: t, pris: n === 5 || n === 7 ? 0.3 : 1.0 })));
  const v = l.vurder({ ms: NAA + 10 * MIN, ledigKw: 4, pa: false });
  assert.equal(v.handling, 'av');
  assert.match(v.forklaring, /2 billigste timene innen kl\. 06:00 — neste kl\. 01:00/);
  assert.equal(l.vurder({ ms: NAA + 5 * TIME + MIN, ledigKw: 4, pa: false }).handling, 'start');
  assert.equal(l.vurder({ ms: NAA + 6 * TIME + MIN, ledigKw: 4, pa: true }).handling, 'stopp');
  assert.equal(l.vurder({ ms: NAA + 7 * TIME + MIN, ledigKw: 4, pa: false }).handling, 'start');
  // Etter fristen er det vanlig automatikk igjen
  assert.equal(l.vurder({ ms: NAA + 10 * TIME + MIN, ledigKw: 4, pa: false }).handling, 'start');
  assert.equal(l.modus(NAA + 10 * TIME + MIN), null);
  // Bilen trekkes ut: modusen er over
  const u = lag();
  u.billigste(NAA, 2, NAA + 10 * TIME);
  u.vurder({ ms: NAA, ledigKw: 4, pa: false, tilkoblet: true });
  assert.equal(u.modus(NAA).type, 'billigst');
  u.vurder({ ms: NAA + MIN, ledigKw: 4, pa: false, tilkoblet: false });
  assert.equal(u.modus(NAA + MIN), null);
  u.vanlig();
});

test('en modus satt før bilen er plugget i, står og venter på den — den er over først når bilen trekkes ut', () => {
  const kl18 = kal.osloTilUtc(2026, 11, 23, 18, 0);
  const l = lag({ tilkoblet: { enhet: 'bil', kap: 'alarm_connected' } });
  // Fast flow kl. 18: «lad i de 4 billigste timene innen kl. 07». Bilen er ikke hjemme ennå.
  l.billigste(kl18, 4, kl18 + 13 * TIME);
  l.settTimer(kl18, l.vindustimer(kl18).map((t, n) => ({ start: t, pris: n >= 8 && n <= 11 ? 0.2 : 1.5 })));   // billigst kl. 02–06
  assert.equal(l.vurder({ ms: kl18 + MIN, ledigKw: 4, pa: false, soc: 40, tilkoblet: false }).handling, 'borte');
  assert.equal(l.modus(kl18 + MIN).type, 'billigst', 'modusen står selv om bilen ikke er plugget i');
  // Kl. 19 plugges bilen i: den venter på de billige timene i stedet for å lade i den dyre
  const v = l.vurder({ ms: kl18 + 60 * MIN, ledigKw: 4, pa: false, soc: 40, tilkoblet: true });
  assert.equal(v.handling, 'av');
  assert.match(v.forklaring, /4 billigste timene innen kl\. 07:00 — neste kl\. 02:00/);
  assert.equal(l.vurder({ ms: kl18 + 8 * TIME + MIN, ledigKw: 4, pa: false, soc: 40, tilkoblet: true }).handling, 'start');
  // Så trekkes den ut: da er modusen over
  assert.equal(l.vurder({ ms: kl18 + 9 * TIME, ledigKw: 4, pa: true, soc: 60, tilkoblet: false }).handling, 'borte');
  assert.equal(l.modus(kl18 + 9 * TIME), null);

  // «Lad nå» før innplugging gjelder når bilen kommer; pause står uansett
  const naa = lag({ kunNatt: true });
  naa.ladNaa(NAA, 12);
  naa.vurder({ ms: NAA, ledigKw: 4, pa: false, tilkoblet: false });
  assert.equal(naa.modus(NAA).type, 'naa');
  assert.equal(naa.vurder({ ms: NAA + 30 * MIN, ledigKw: 4, pa: false, tilkoblet: true }).handling, 'start');
  naa.vurder({ ms: NAA + 40 * MIN, ledigKw: 4, pa: true, tilkoblet: false });
  assert.equal(naa.modus(NAA + 40 * MIN), null, 'trukket ut: «lad nå» er over');
  const p = lag();
  p.vurder({ ms: NAA - MIN, ledigKw: 4, pa: false, tilkoblet: true });
  p.pauseTil(NAA + TIME);
  p.vurder({ ms: NAA, ledigKw: 4, pa: false, tilkoblet: false });
  assert.equal(p.modus(NAA).type, 'pause', 'en pause står selv om bilen trekkes ut');
  // Sensoren faller ut et øyeblikk (ukjent) mellom tilkoblet og frakoblet: fortsatt en frakobling
  const s = lag();
  s.billigste(NAA, 2, NAA + 10 * TIME);
  s.vurder({ ms: NAA, ledigKw: 4, pa: false, tilkoblet: true });
  s.vurder({ ms: NAA + MIN, ledigKw: 4, pa: false, tilkoblet: null });
  assert.equal(s.modus(NAA + MIN).type, 'billigst');
  s.vurder({ ms: NAA + 2 * MIN, ledigKw: 4, pa: false, tilkoblet: false });
  assert.equal(s.modus(NAA + 2 * MIN), null);
  // Lagret tilstand fra 0.8.16 kjenner ikke forrige svar fra sensoren: frakoblet i første tick avslutter ikke modusen
  const gammel = lag({}, JSON.parse(JSON.stringify({ satt_trinn: null, sist_endret: null, soc_full: false, kw_maalt: {}, modus: { type: 'naa', tilMs: NAA + 5 * TIME }, forrang_hviler_til: null })));
  gammel.vurder({ ms: NAA, ledigKw: 4, pa: false, tilkoblet: false });
  assert.equal(gammel.modus(NAA).type, 'naa');
});

// ----------------------------------------------------------------------
//  Minstenivå: bilen går foran varmen. Og ladere med bare av/på.
// ----------------------------------------------------------------------
test('minstenivå: under 60 % holdes laveste trinn av foran varmen, over er det som før', () => {
  const l = lag({ minSoc: 60, effekt: { enhet: 'lader', kap: 'measure_power' } });
  assert.equal(l.forrang({ ms: NAA, pa: false, soc: 40 }), 1.15);            // 5 A
  assert.equal(l.forrang({ ms: NAA, pa: false, soc: 60 }), 0);
  assert.equal(l.forrang({ ms: NAA, pa: false, soc: null }), 0, 'uten batterinivå vet vi ikke');
  assert.equal(l.forrang({ ms: NAA, pa: false, soc: 40, tilkoblet: false }), 0);
  assert.equal(l.forrang({ ms: NAA, pa: null, soc: 40 }), 0);
  assert.equal(lag({ minSoc: 0 }).forrang({ ms: NAA, pa: false, soc: 10, tilkoblet: true }), 0, 'av som standard');
  assert.equal(lag({ minSoc: 60 }).forrang({ ms: NAA, pa: false, soc: 10 }), 0, 'verken tilkoblet-sensor eller effektmåling');
  assert.equal(lag({ minSoc: 60 }).forrang({ ms: NAA, pa: false, soc: 10, tilkoblet: true }), 1.15);
  // Forrangen går forbi «bare om natten», og teksten sier hvorfor
  const natt = lag({ minSoc: 60, kunNatt: true });
  assert.equal(natt.vurder({ ms: NAA, ledigKw: 2, pa: false, soc: 40 }).handling, 'av');
  const v = natt.vurder({ ms: NAA, ledigKw: 2, pa: false, soc: 40, forrang: true });
  assert.equal(v.handling, 'start');
  assert.match(v.forklaring, /under 60 %, så bilen går foran varmen/);
  // Pause fra Flow gjelder også under minstenivået
  const p = lag({ minSoc: 60 });
  p.pauseTil(NAA + TIME);
  assert.equal(p.forrang({ ms: NAA, pa: false, soc: 10, tilkoblet: true }), 0);
});

test('minstenivå: trekker ikke bilen strøm et kvarter etter start, hviler forrangen i to timer', () => {
  const l = lag({ minSoc: 60, effekt: { enhet: 'lader', kap: 'measure_power' } });
  const v = l.vurder({ ms: NAA, ledigKw: 2, pa: false, soc: 40, forrang: true });
  l.utfort(v, NAA);
  assert.ok(l.forrang({ ms: NAA + 10 * MIN, pa: true, soc: 40, maaltKw: 0 }) > 0, 'for tidlig å si');
  assert.ok(l.forrang({ ms: NAA + 16 * MIN, pa: true, soc: 40, maaltKw: 1.1 }) > 0, 'lader: forrangen står');
  assert.equal(l.forrang({ ms: NAA + 17 * MIN, pa: true, soc: 40, maaltKw: 0 }), 0);
  assert.equal(l.forrang({ ms: NAA + 60 * MIN, pa: false, soc: 40, maaltKw: 0 }), 0, 'hviler');
  assert.ok(l.forrang({ ms: NAA + 140 * MIN, pa: false, soc: 40, maaltKw: 0 }) > 0, 'prøver igjen etter to timer');
});

test('lader med bare av/på: ett trinn med fast effekt, som læres når den er målt', () => {
  const l = new Lading({}, { bryter: { enhet: 'bil', kap: 'onoff' }, fastKw: 2.3 });
  assert.equal(l.konfigurert(), true);
  assert.equal(l.bareBryter(), true);
  assert.equal(l.vurder({ ms: NAA, ledigKw: 2.0, pa: false }).handling, 'av');
  const v = l.vurder({ ms: NAA, ledigKw: 2.5, pa: false });
  assert.deepEqual([v.handling, v.kw], ['start', 2.3]);
  assert.match(v.forklaring, /starter på 2,3 kW|starter på 2\.3 kW/);
  l.utfort(v, NAA);
  assert.equal(l.vurder({ ms: NAA + 5 * MIN, ledigKw: 4, pa: true, maaltKw: 3.1 }).handling, 'hold');
  assert.equal(l.kwFor(1), 3.1, 'den målte effekten brukes videre');
  assert.equal(l.vurder({ ms: NAA + 6 * MIN, ledigKw: 2.5, pa: true, maaltKw: 3.1 }).handling, 'stopp');
  // Slått på for hånd: tas over uten å skrive noe
  const h = new Lading({}, { bryter: { enhet: 'bil', kap: 'onoff' }, fastKw: 2.3 });
  assert.equal(h.vurder({ ms: NAA, ledigKw: 3, pa: true }).handling, 'hold');
  assert.equal(h.m.satt_trinn, 1);
});
