'use strict';

/**
 * Måledata valideres før de brukes til læring eller styring. Romtemperaturen er prøvd i
 * avvik.test.js; her er utetemperatur og vind fra egne målere, og ovnenes effektmåling.
 * Det som ikke kan stemme, er ikke en måling — og det sies ikke mer enn målingene gir grunnlag for.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Motor } = require('../lib/motor');
const { MotorKobling } = require('../kobling/motor');
const { somTekst } = require('../lib/diagnose');
const { ferdigLaert } = require('../lib/rommodell');
const { Spotpriser } = require('../lib/spotpris');
const { Vaer } = require('../lib/vaer');

const TIME = 3600000;
const MIN = 60000;
const oslo = (...a) => kal.osloTilUtc(...a);
const STUE = { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 2, profil: 'fellesrom', dag: 22, natt: 19 };
const laertStue = () => ({ modeller: { rom: { stue: ferdigLaert({ r: 3.0, k: 0.05 }) } } });
// Romføleren vipper en tidel fra minutt til minutt, slik en føler som lever gjør: testene her handler ikke om den.
const maaling = (ms, ekstra = {}) => ({ stue: { temp: 19.6 + (Math.floor(ms / MIN) % 2) / 10, settpunkt: 19, effektW: 0, levende: true, steg: 0.5, min: 5, maks: 30, ...ekstra } });
/** Et varsel som følger `temp(ms)` time for time, hentet `hentet`. */
const vaer = (fra, temp, hentet = fra, vind = 2) => new Vaer(Array.from({ length: 72 }, (_, n) => ({ ms: fra + n * TIME, temp: typeof temp === 'function' ? temp(fra + n * TIME) : temp, vind, sky: 100 })), hentet);
const tick = (m, ms, ekstra) => m.tick({ ms, kalk: null, spot: new Spotpriser(), vaer: new Vaer([], 0), uteMaalt: null, totalW: 800, timeKwh: 0.1, maalinger: maaling(ms), ...ekstra });
const avvik = (b) => b.avvik.map((a) => [a.id, a.grad]);
const meldt = (b) => b.hendelser.filter((h) => h.type.startsWith('avvik') || h.type === 'ute_sprang').map((h) => [h.type, h.id || null, h.grad || null]);

// ----------------------------------------------------------------------
//  Utetemperatur fra egen måler
// ----------------------------------------------------------------------
for (const feil of [85, -127, 99.9, -70]) {
  test(`utemåler som viser ${feil} °C brukes ikke: varselet gjelder, ingenting læres av verdien, og det sies fra`, () => {
    const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
    const start = oslo(2026, 1, 14, 1, 0);
    const v = vaer(start - TIME, -8);
    // Først en måler som virker: den brukes, og avviket mot varselet læres.
    const god = tick(m, start, { vaer: v, uteMaalt: -6.5 });
    assert.deepEqual([god.ute, god.ute_kilde, god.ute_lest], [-6.5, 'maaler', -6.5]);
    assert.deepEqual(god.avvik, []);
    const laert = JSON.stringify(m.t.varselavvik);

    const hendt = [];
    let b;
    for (let n = 1; n <= 40; n++) { b = tick(m, start + n * MIN, { vaer: v, uteMaalt: feil }); for (const h of meldt(b)) hendt.push([n, ...h]); }
    assert.deepEqual([b.ute, b.ute_kilde, b.ute_lest], [-8, 'varsel', feil], 'varselet brukes, og det måleren viser står ved siden av');
    assert.ok(b.soner[0].plan, 'det planlegges videre på varselet');
    assert.deepEqual(avvik(b), [['utemaaler_urimelig', 'varsel']]);
    assert.match(b.avvik[0].tekst, /Værvarselet brukes i stedet\./);
    assert.deepEqual(hendt, [[11, 'avvik', 'utemaaler_urimelig', 'varsel']], 'sagt én gang, når det har vart i ti minutter');
    assert.equal(JSON.stringify(m.t.varselavvik), laert, 'feilverdien er ikke lært som avvik mot varselet');
    assert.equal(b.varselavvik, null);

    // Uten varsel finnes det ingen utetemperatur: da hviler planen, som når måleren mangler.
    const uten = tick(m, start + 41 * MIN, { uteMaalt: feil });
    assert.deepEqual([uten.ute, uten.ute_kilde], [null, null]);
    assert.deepEqual(avvik(uten).sort(), [['ute_mangler', 'varsel'], ['utemaaler_urimelig', 'varsel']]);
    assert.match(uten.avvik.find((a) => a.id === 'utemaaler_urimelig').tekst, /heller ikke noe værvarsel/);
    assert.equal(uten.soner[0].plan, null);

    const tilbake = tick(m, start + 42 * MIN, { vaer: v, uteMaalt: -7 });
    assert.deepEqual([tilbake.ute, tilbake.ute_kilde], [-7, 'maaler']);
    assert.deepEqual(avvik(tilbake), []);
    assert.deepEqual(tilbake.hendelser.filter((h) => h.type === 'avvik_over').map((h) => h.id), ['utemaaler_urimelig']);
  });
}

test('et sprang lufta ute ikke gjør: det måleren viste før brukes til det nye nivået har stått i ti minutter', () => {
  const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
  const start = oslo(2026, 1, 14, 1, 0);
  const v = vaer(start - TIME, -14);
  for (let n = 0; n < 5; n++) tick(m, start + n * MIN, { vaer: v, uteMaalt: -15 });
  // Ett minutt med 0 °C (en føler som hikker): brukes aldri, og blir ikke til noe varsel.
  const hikk = tick(m, start + 5 * MIN, { vaer: v, uteMaalt: 0 });
  assert.deepEqual([hikk.ute, hikk.ute_kilde, hikk.ute_lest], [-15, 'maaler', 0]);
  assert.deepEqual(avvik(hikk), [['utemaaler_sprang', 'mulig_avvik']]);
  const etter = tick(m, start + 6 * MIN, { vaer: v, uteMaalt: -15 });
  assert.deepEqual([etter.ute, avvik(etter), meldt(etter)], [-15, [], []], 'ingenting sagt om et hikk på ett minutt');

  // Måleren flyttes inn i garasjen: +3 °C og blir der. Etter ti minutter gjelder det nye nivået.
  const hendt = [];
  const brukt = [];
  for (let n = 7; n <= 20; n++) { const b = tick(m, start + n * MIN, { vaer: v, uteMaalt: 3 }); brukt.push(b.ute); for (const h of meldt(b)) hendt.push([n, ...h]); }
  assert.deepEqual(brukt.slice(0, 10), Array(10).fill(-15), 'i ti minutter brukes det måleren viste før spranget');
  assert.deepEqual(brukt.slice(10), Array(4).fill(3), 'så gjelder det nye nivået');
  assert.deepEqual(hendt, [[17, 'ute_sprang', null, null]], 'sagt som en hendelse i loggen, ikke som et varsel');

  // En måling som hopper rundt i over en halvtime: da brukes den ikke, og det varsles.
  const hopp = [];
  let b;
  for (let n = 21; n <= 60; n++) { b = tick(m, start + n * MIN, { vaer: v, uteMaalt: n % 2 ? -20 : 25 }); for (const h of meldt(b)) hopp.push([n, ...h]); }
  assert.deepEqual([b.ute, b.ute_kilde], [-14, 'varsel'], 'varselet brukes når måleren ikke henger sammen');
  assert.deepEqual(avvik(b), [['utemaaler_sprang', 'varsel']]);
  assert.deepEqual(hopp, [[51, 'avvik', 'utemaaler_sprang', 'varsel']]);
});

test('det været faktisk gjør, avvises ikke: jevn endring, fast avvik mot varselet, og en måler som har vært borte', () => {
  const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
  const start = oslo(2026, 1, 14, 1, 0);
  // Varselet faller fra −2 til −14 over tolv timer. Måleren står i en kald grop: seks grader under hele veien.
  const varsel = (ms) => -2 - Math.min(12, (ms - start) / TIME);
  const v = vaer(start - TIME, varsel, start);
  const sett = [];
  for (let n = 0; n <= 12 * 60; n += 1) {
    const ms = start + n * MIN;
    const b = tick(m, ms, { vaer: v, uteMaalt: Math.round((varsel(ms) - 6) * 10) / 10 });
    if (b.avvik.length || b.ute_kilde !== 'maaler') sett.push([n, avvik(b), b.ute_kilde]);
  }
  assert.deepEqual(sett, [], 'en måler som følger været, med fast avvik mot varselet, brukes hele veien');

  // Borte i to timer (batteribytte), og tilbake 15 grader varmere: uten en fersk måling å
  // sammenligne med gjelder det måleren viser.
  const etter = tick(m, start + 14 * TIME, { vaer: v, uteMaalt: -5 });
  assert.deepEqual([etter.ute, etter.ute_kilde, avvik(etter)], [-5, 'maaler', []]);
});

test('utemåler som står helt stille mens varselet flytter seg fem grader: brukes ikke før den viser en ny verdi', () => {
  const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
  const start = oslo(2026, 1, 14, 1, 0);
  // Batteriet dør på −3,0 °C. Varselet går fra −4 til −13 over ni timer, og blir der.
  const varsel = (ms) => -4 - Math.min(9, Math.max(0, (ms - start) / TIME));
  const v = vaer(start - TIME, varsel, start);
  const hendt = [];
  const forste = {};
  let b;
  for (let n = 0; n <= 9 * 60; n++) {
    const ms = start + n * MIN;
    // Varselet hentes på nytt hver time, slik appen gjør.
    if (n % 60 === 0) v.hentetMs = ms;
    b = tick(m, ms, { vaer: v, uteMaalt: -3 });
    for (const h of meldt(b)) hendt.push([n, ...h]);
    if (b.ute_kilde === 'varsel' && forste.n === undefined) Object.assign(forste, { n, ute: b.ute });
  }
  assert.equal(forste.n, 6 * 60, 'etter seks timer helt stille, når varselet har flyttet seg mer enn fem grader');
  assert.ok(Math.abs(forste.ute - (-10)) < 0.01, `varselet (−10) brukes i stedet, fikk ${forste.ute}`);
  assert.deepEqual(hendt, [[360, 'avvik', 'utemaaler_staar', 'varsel']], 'sagt én gang');
  assert.deepEqual(avvik(b), [['utemaaler_staar', 'varsel']]);
  assert.match(b.avvik[0].tekst, /nøyaktig −3,0 °C i 9 timer, mens værvarselet har gått fra −4,0 °C til −13,0 °C/, 'teksten følger varselet så lenge det kan sammenlignes');
  assert.deepEqual([b.ute, b.ute_kilde, b.ute_lest], [-13, 'varsel', -3], 'det regnes videre med varselet, og det måleren viser står ved siden av');

  // Blir varselet for gammelt til å sammenligne med, er måleren like fullt slått fast som stille.
  const gammelt = tick(m, start + 9 * 60 * MIN + 7 * TIME, { vaer: v, uteMaalt: -3 });
  assert.deepEqual(avvik(gammelt).filter(([id]) => id === 'utemaaler_staar'), [['utemaaler_staar', 'varsel']]);
  assert.notEqual(gammelt.ute_kilde, 'maaler');

  // Nytt batteri: måleren viser en ny verdi, og brukes igjen.
  v.hentetMs = start + 17 * TIME;
  const ny = tick(m, start + 17 * TIME, { vaer: v, uteMaalt: -12.4 });
  assert.deepEqual([ny.ute, ny.ute_kilde, avvik(ny)], [-12.4, 'maaler', []]);
  assert.deepEqual(ny.hendelser.filter((h) => h.type === 'avvik_over').map((h) => h.tekst), ['Utemåleren viser nye verdier igjen, og brukes.']);
});

test('stille i stabilt vær er ikke en feil: mulig avvik etter et døgn, måleren brukes — og skjerpes det til varsel, sies det på nytt', () => {
  const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
  const start = oslo(2026, 1, 14, 1, 0);
  // Tåke og 1 °C i halvannet døgn; så slår været om til −6.
  const varsel = (ms) => (ms - start < 36 * TIME ? 1.2 : Math.max(-6, 1.2 - (ms - start - 36 * TIME) / TIME * 2));
  const v = vaer(start - TIME, varsel, start);
  const hendt = [];
  const kilder = new Set();
  let b;
  const til = (timer) => {
    for (let n = (b ? b.n + 1 : 0); n <= timer * 60; n++) {
      const ms = start + n * MIN;
      if (n % 60 === 0) v.hentetMs = ms;
      b = tick(m, ms, { vaer: v, uteMaalt: 1 });
      b.n = n;
      kilder.add(b.ute_kilde);
      for (const h of meldt(b)) hendt.push([Math.floor(n / 60), ...h]);
    }
  };
  til(23);
  assert.deepEqual([avvik(b), hendt], [[], []], 'ingenting å si om en måler som står stille i stabilt vær i 23 timer');
  til(35);
  assert.deepEqual(avvik(b), [['utemaaler_staar', 'mulig_avvik']]);
  assert.match(b.avvik[0].tekst, /ikke grunnlag for å si hvilket\. Den brukes fortsatt/);
  assert.deepEqual([...kilder], ['maaler'], 'måleren brukes hele veien');
  assert.deepEqual(hendt, [[24, 'avvik', 'utemaaler_staar', 'mulig_avvik']]);
  // Været slår om, og måleren står der fortsatt: nå er det grunnlag for et varsel.
  til(42);
  assert.deepEqual(avvik(b), [['utemaaler_staar', 'varsel']]);
  assert.equal(b.ute_kilde, 'varsel');
  assert.deepEqual(hendt, [[24, 'avvik', 'utemaaler_staar', 'mulig_avvik'], [38, 'avvik', 'utemaaler_staar', 'varsel']], 'varselet sies selv om det mulige avviket alt var sagt');
});

test('etter et opphold i målingene vet vi ikke hva måleren viste imens: tellingen begynner forfra — men en måler som alt er slått fast som stille, er det fortsatt', () => {
  const start = oslo(2026, 1, 14, 1, 0);
  const varsel = (ms) => -4 - Math.min(9, Math.max(0, (ms - start) / TIME));
  // Appen er stoppet i åtte timer. Måleren viser det samme før og etter, og varselet har falt åtte grader.
  {
    const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
    const v = vaer(start - TIME, varsel, start);
    for (let n = 0; n < 10; n++) tick(m, start + n * MIN, { vaer: v, uteMaalt: -3 });
    v.hentetMs = start + 8 * TIME;
    const sett = [];
    for (let n = 0; n < 5 * 60; n++) { const b = tick(m, start + 8 * TIME + n * MIN, { vaer: v, uteMaalt: -3 }); if (b.avvik.length) sett.push([n, avvik(b)]); if (n % 60 === 0) v.hentetMs = start + 8 * TIME + n * MIN; }
    assert.deepEqual(sett, [], 'fem timer etter omstarten er det ikke grunnlag for å si at måleren står');
  }
  // Måleren er slått fast som stille. Så stoppes appen en time. Den viser det samme etterpå: brukes fortsatt ikke.
  {
    const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
    const v = vaer(start - TIME, varsel, start);
    let b;
    for (let n = 0; n <= 7 * 60; n++) { if (n % 60 === 0) v.hentetMs = start + n * MIN; b = tick(m, start + n * MIN, { vaer: v, uteMaalt: -3 }); }
    assert.deepEqual(avvik(b), [['utemaaler_staar', 'varsel']]);
    v.hentetMs = start + 8 * TIME;
    // Tilstanden lagres og leses inn igjen, som ved en omstart.
    const m2 = new Motor(JSON.parse(JSON.stringify(m.t)), { soner: [STUE], skygge: false });
    const etter = tick(m2, start + 8 * TIME, { vaer: v, uteMaalt: -3 });
    assert.deepEqual([avvik(etter), etter.ute_kilde], [[['utemaaler_staar', 'varsel']], 'varsel']);
    assert.match(etter.avvik[0].tekst, /nøyaktig −3,0 °C i 8 timer/, 'tiden regnes fra den sist endret seg, ikke fra omstarten');
    assert.deepEqual(meldt(etter), [], 'og det sies ikke en gang til');
  }
});

test('et avvik sies én gang per grad det når: skjerpes det, sies det på nytt — mildnes det, ikke', () => {
  const m = new Motor({}, { soner: [] });
  const hendelser = [];
  const si = (ms, grad) => m._avvik([], hendelser, ms, { id: 'x', grad, tittel: 'Tittel', tekst: 'Tekst.' });
  si(0, 'mulig_avvik'); si(MIN, 'mulig_avvik');
  si(2 * MIN, 'varsel'); si(3 * MIN, 'varsel');
  si(4 * MIN, 'mulig_avvik'); si(5 * MIN, 'varsel');
  si(6 * MIN, 'kritisk');
  assert.deepEqual(hendelser.map((h) => h.grad), ['mulig_avvik', 'varsel', 'kritisk']);
  // Lagret av en versjon som ikke husket graden: da sies ingenting på nytt.
  m.t.avvik.gammel = { siden: 0, meldt: 0 };
  const foer = hendelser.length;
  m._avvik([], hendelser, 7 * MIN, { id: 'gammel', grad: 'varsel', tittel: 'T', tekst: 'T.' });
  assert.equal(hendelser.length, foer);
});

// ----------------------------------------------------------------------
//  Vind fra egen måler
// ----------------------------------------------------------------------
test('vindmåler som viser noe som ikke kan være vind, brukes ikke: da gjelder værvarselet', () => {
  const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
  const start = oslo(2026, 1, 14, 1, 0);
  const v = vaer(start - TIME, -8, start, 4);
  const god = tick(m, start, { vaer: v, uteMaalt: -8, vindMaalt: 12 });
  assert.deepEqual([god.vind, avvik(god)], [12, []]);
  for (const [n, feil] of [[1, -3], [2, 250], [3, 75.1]]) {
    const b = tick(m, start + n * MIN, { vaer: v, uteMaalt: -8, vindMaalt: feil });
    assert.equal(b.vind, 4, `${feil} m/s brukes ikke: varselet sier 4`);
    assert.deepEqual(avvik(b), [['vindmaaler_urimelig', 'mulig_avvik']]);
  }
  const stille = tick(m, start + 4 * MIN, { vaer: v, uteMaalt: -8, vindMaalt: 0 });
  assert.deepEqual([stille.vind, avvik(stille)], [0, []], 'vindstille er en måling');
});

// ----------------------------------------------------------------------
//  Ovnenes effektmåling
// ----------------------------------------------------------------------
test('effektmåling ovnene i rommet ikke kan trekke, er ikke en måling: resten av huset regnes ikke til null', () => {
  const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
  const start = oslo(2026, 1, 14, 1, 0);
  const v = vaer(start - TIME, -8);
  const inn = (effektW, n) => tick(m, start + n * MIN, { vaer: v, uteMaalt: -8, totalW: 3000, maalinger: maaling(start + n * MIN, { effektW }) });
  const god = inn(1500, 0);
  assert.deepEqual([god.styrt_w, god.uregulert_kw, god.soner[0].effekt_w, avvik(god)], [1500, 1.5, 1500, []]);

  for (const [n, feil] of [[1, 65535], [2, 1500000], [3, -800]]) {
    const b = inn(feil, n);
    assert.equal(b.styrt_w, 0, `${feil} W telles ikke som det rommet trekker`);
    assert.equal(b.uregulert_kw, 3, 'resten av huset er det måleren viser — ikke null');
    assert.equal(b.soner[0].effekt_w, null, 'rommet regnes som uten effektmåling');
    assert.deepEqual(avvik(b), [['effekt_urimelig:stue', 'mulig_avvik']]);
    assert.match(b.avvik[0].tittel, new RegExp(`Stue: effektmåleren viser ${feil} W`));
  }
  assert.ok(m.modeller.modell('stue').pmaks < 5, 'feilverdiene er ikke lært som ovnens effekt');

  // Noen watt under null er støy fra en måler i ro: det er null, og ingenting å si fra om.
  const stoy = inn(-12, 4);
  assert.deepEqual([stoy.styrt_w, stoy.soner[0].effekt_w, avvik(stoy)], [0, 0, []]);
});

// ----------------------------------------------------------------------
//  Diagnosen viser det samme
// ----------------------------------------------------------------------
test('diagnosen viser avvikene og hvor utetemperaturen kommer fra akkurat nå', async () => {
  const start = oslo(2026, 1, 14, 1, 0);
  const lager = { motor: { soner: [], skygge: true, ute: { enhet: 'ute', kap: 'measure_temperature' } } };
  const enheter = { ute: { id: 'ute', name: 'Utemåler', available: true, capabilitiesObj: { measure_temperature: { value: 85 } } } };
  const app = {
    homey: {
      settings: { get: (n) => lager[n], set: (n, v) => { lager[n] = v; } },
      notifications: { createNotification: async () => {} },
      geolocation: { getLatitude: () => 60.7, getLongitude: () => 10.7 },
    },
    manifest: { version: '0.0.0' },
    log() {},
    error(e) { throw e; },
    siste: { effekt: 800 },
    bilde: null,
    spot: new Spotpriser(),
    utloser: {},
    api: async () => ({ devices: { getDevices: async () => enheter } }),
    hus: {
      tick: async () => ({ kontekst: {}, reservertKw: 0, forrangKw: 0, annetStyrtW: 0, rentAnnet: true, berederW: null, vaner: null }),
      etterMotor: async () => {},
      bilde: null,
    },
  };
  const k = new MotorKobling(app);
  k.vaer = vaer(start - TIME, -8);
  await k.tick(start);
  const d = await k.diagnose(start);
  assert.equal(d.motor.utekilde, 'værvarsel — egen sensor brukes ikke nå');
  assert.equal(d.motor.ute_lest, 85);
  assert.deepEqual(d.avvik.map((a) => [a.grad, a.tittel]), [['varsel', 'Utemåleren viser 85,0 °C']]);
  assert.match(d.tekst, /== Avvik ==\n⚠ Utemåleren viser 85,0 °C \(varsel, siden /);

  // Uten avvik er det ingen slik overskrift, og en måler som virker står som kilden.
  enheter.ute.capabilitiesObj.measure_temperature.value = -7.5;
  await k.tick(start + MIN);
  const d2 = await k.diagnose(start + MIN);
  assert.equal(d2.motor.utekilde, 'egen sensor');
  assert.doesNotMatch(d2.tekst, /== Avvik ==/);
  assert.doesNotMatch(somTekst({ versjon: '0', ms: start, rom: [], motor: { ute_lest: undefined } }), /ute_lest|== Avvik ==/);
});
