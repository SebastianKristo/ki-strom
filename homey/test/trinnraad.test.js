'use strict';

/**
 * Råd om effekttrinn: regnskapet over senking og «resten», og rådene som bygger på det.
 * Rådene endrer aldri en innstilling selv.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Trinnraad, trinnVed, varighet } = require('../lib/trinnraad');
const { Motor } = require('../lib/motor');
const { Stromkalkulator } = require('../lib/stromkalkulator');
const { Spotpriser } = require('../lib/spotpris');
const tariffer = require('../lib/tariffer.json');

const MIN = 60000;
const oslo = (...a) => kal.osloTilUtc(...a);
// Elvia slik trinnene ligger i katalogen: 0–2: 150, 2–5: 250, 5–10: 420, 10–15: 585 kr.
const TARIFF = { trinn: [[2, 150], [5, 250], [10, 420], [15, 585], [Infinity, 755]], terskelInkludert: true };
const INNST = { maksTimeKwh: 6.0, minTimeKwh: 3.0, reserveToppKwh: 0.3, maalTrinnKw: null };
const TRINN5 = { type: 'trinn', terskel_kw: 5, kwh: 4.7 };

/** Kjør regnskapet minutt for minutt fra `fra` i `minutter`, med samme verdier hele veien. */
function kjor(r, fra, minutter, verdier) {
  for (let n = 0; n <= minutter; n++) r.tick({ ms: fra + n * MIN, styrer: true, grense: TRINN5, ...verdier });
}

/** Legg inn døgnets høyeste time av «resten» for dagene før `ms`. */
function medResten(r, ms, verdier) {
  verdier.forEach((kw, n) => {
    const dato = kal.osloDato(ms - (n + 1) * 86400000);
    r._maaned(dato.slice(0, 7)).ureg[dato] = kw;
  });
}

test('regnskapet: senking føres på grensen som gjaldt, bare mens motoren styrer', () => {
  const r = new Trinnraad({});
  const start = oslo(2026, 11, 10, 17, 0);
  kjor(r, start, 30, { senket: 2 });                                             // 30 min, to rom, trinnet under 5 kW
  kjor(r, start + 31 * MIN, 19, { senket: 1, grense: { type: 'absolutt', terskel_kw: 10, kwh: 6 }, altSenket: true });
  kjor(r, start + 51 * MIN, 9, { senket: 0 });                                    // ingenting senket
  for (let n = 0; n <= 10; n++) r.tick({ ms: start + (61 + n) * MIN, styrer: false, senket: 3, grense: TRINN5 });   // skyggemodus
  const mnd = r.m.mnd['2026-11'];
  assert.equal(mnd.for['5'], 30);
  assert.equal(mnd.for.abs, 20);
  assert.equal(mnd.senket, 50);
  assert.equal(mnd.rom, 80, 'rom-minutter: 30 · 2 + 20 · 1');
  assert.equal(mnd.alt, 20);
  assert.equal(mnd.min, 60, 'bare tiden motoren styrte');
  // Et hull på over tre minutter (appen sto) er ikke tid
  r.tick({ ms: start + 200 * MIN, styrer: true, senket: 1, grense: TRINN5 });
  assert.equal(r.m.mnd['2026-11'].for['5'], 30);
  // Klokka stilt tilbake velter ingenting
  r.tick({ ms: start, styrer: true, senket: 1, grense: TRINN5 });
  r.tick({ ms: start + MIN, styrer: true, senket: 1, grense: TRINN5 });
  assert.equal(r.m.mnd['2026-11'].for['5'], 31);
});

test('«resten»: døgnets høyeste time føres når timen er målt, og bare når den er ren', () => {
  const r = new Trinnraad({});
  const dag = oslo(2026, 11, 10, 0, 0);
  kjor(r, dag + 17 * 60 * MIN, 60, { uregulertKw: 3.2 });                        // kl. 17–18: 3,2 kW
  kjor(r, dag + 18 * 60 * MIN + MIN, 59, { uregulertKw: 4.4 });                  // kl. 18–19: 4,4 kW
  kjor(r, dag + 19 * 60 * MIN + MIN, 30, { uregulertKw: 9.0 });                  // kl. 19–19.30: for lite målt
  r.tick({ ms: dag + 21 * 60 * MIN, styrer: true, uregulertKw: 1, grense: TRINN5 });   // ny time: forrige gjøres opp
  assert.equal(r.m.mnd['2026-11'].ureg['2026-11-10'], 4.4, 'minuttet fram til kl. 18.00 hører til timen 17–18');
  // Tick som ikke treffer hele minutter: tiden deles ved timeskiftet
  const skjev = new Trinnraad({});
  for (let n = 0; n <= 130; n++) {
    const ms = dag + 17 * 60 * MIN + 20000 + n * MIN;                             // 17.00.20, 17.01.20 …
    skjev.tick({ ms, styrer: true, grense: TRINN5, uregulertKw: ms < dag + 18 * 60 * MIN ? 2 : 5 });
  }
  // Kl. 18–19: 20 sekunder på 5 kW ved skiftet + 59 min 40 s på 5 kW = 5,0. Kl. 17–18 hadde 59 min 40 s på 2 kW.
  assert.equal(skjev.m.mnd['2026-11'].ureg['2026-11-10'], 5);
  assert.equal(skjev.m.time.start, dag + 19 * 60 * MIN);
  assert.equal(skjev.m.time.tid, 10 * MIN + 20000);
  // Har ikke alle styrte rom effektmåling, ligger varme vi kunne senket i «resten»: føres ikke
  const u = new Trinnraad({});
  kjor(u, dag + 17 * 60 * MIN, 60, { uregulertKw: 5.5, rentUregulert: false });
  u.tick({ ms: dag + 19 * 60 * MIN, styrer: true, uregulertKw: 1, grense: TRINN5 });
  assert.deepEqual(u.m.mnd['2026-11'] ? u.m.mnd['2026-11'].ureg : {}, {});
  assert.deepEqual(r.uregulertTopper(dag + 86400000, 30), [{ dato: '2026-11-10', kw: 4.4 }]);
});

test('råd 1: «resten» alene sprenger trinnet — foreslår trinnet over, med prisen', () => {
  const ms = oslo(2026, 11, 20, 12);
  const r = new Trinnraad({});
  medResten(r, ms, [5.4, 5.1, 4.9, 3, 3, 3, 3, 3, 3, 3, 3, 3]);                  // tre høyeste: 5,13 kW
  const [raad] = r.raad({ ms, innst: INNST, tariff: TARIFF, grense: TRINN5 });
  assert.equal(raad.id, 'utenfor_rekkevidde');
  assert.equal(raad.viktig, true);
  assert.deepEqual(raad.forslag, { maalTrinnKw: 10 });
  assert.match(raad.tekst, /5,1 kWh/);
  assert.match(raad.tekst, /12 dager målt/);
  assert.match(raad.tekst, /170 kr mer i måneden/);
  // For få dager målt, eller god avstand til trinnet: ingenting å si
  const faa = new Trinnraad({});
  medResten(faa, ms, [5.4, 5.1, 4.9, 3, 3]);
  assert.deepEqual(faa.raad({ ms, innst: INNST, tariff: TARIFF, grense: TRINN5 }), []);
  const lav = new Trinnraad({});
  medResten(lav, ms, [4.2, 4.0, 3.9, 3, 3, 3, 3, 3, 3, 3, 3, 3]);
  assert.deepEqual(lav.raad({ ms, innst: INNST, tariff: TARIFF, grense: TRINN5 }), []);
  // Eget mål midt i et trinn (7 kW): rådet peker på trinngrensen, som er samme trinn på regningen
  const eget = new Trinnraad({});
  medResten(eget, ms, [7.4, 7.1, 6.9, 3, 3, 3, 3, 3, 3, 3, 3, 3]);
  const [e] = eget.raad({ ms, innst: { ...INNST, maalTrinnKw: 7 }, tariff: TARIFF, grense: { type: 'absolutt', terskel_kw: 7, kwh: 6 } });
  assert.deepEqual(e.forslag, { maalTrinnKw: 10 });
  assert.match(e.tekst, /samme trinn på regningen/);
  // Eldre enn 30 dager teller ikke
  const gammel = new Trinnraad({});
  medResten(gammel, ms - 40 * 86400000, [5.4, 5.1, 4.9, 5, 5, 5, 5, 5, 5, 5, 5, 5]);
  assert.deepEqual(gammel.raad({ ms, innst: INNST, tariff: TARIFF, grense: TRINN5 }), []);
});

test('råd 2: de to siste månedene endte over trinnet som forsvares nå', () => {
  const ms = oslo(2026, 12, 2, 12);
  const r = new Trinnraad({});
  kjor(r, oslo(2026, 10, 5, 17), 90, { senket: 1 });                              // 1,5 t senket for trinnet under 5 kW
  kjor(r, oslo(2026, 11, 5, 17), 60, { senket: 1 });
  r.maanedsresultat('2026-10', { snittKw: 6.12, trinn: '5-10 kW', pris: 420 });
  r.maanedsresultat('2026-11', { snittKw: 5.4, trinn: '5-10 kW', pris: 420 });
  assert.deepEqual(r.forgjeves('2026-10', TARIFF), { min: 90, terskel: 5 });
  const [raad] = r.raad({ ms, innst: INNST, tariff: TARIFF, grense: TRINN5 });
  assert.equal(raad.id, 'endte_hoyere');
  assert.equal(raad.viktig, false);
  assert.deepEqual(raad.forslag, { maalTrinnKw: 10 });
  assert.match(raad.tekst, /oktober og november endte på trinnet 5-10 kW \(snitt 6,1 og 5,4 kW\)/);
  assert.match(raad.tekst, /2 t 30 min/);
  assert.match(raad.tekst, /170 kr spart/);
  // Endte den ene måneden under trinnet, er det ikke noe mønster
  r.maanedsresultat('2026-11', { snittKw: 4.6, trinn: '2-5 kW', pris: 250 });
  assert.deepEqual(r.raad({ ms, innst: INNST, tariff: TARIFF, grense: TRINN5 }), []);
  assert.deepEqual(r.forgjeves('2026-11', TARIFF), { min: 0, terskel: null });
  // Forsvares trinnet under 10 kW nå, er det ingenting å si
  r.maanedsresultat('2026-11', { snittKw: 5.4, trinn: '5-10 kW', pris: 420 });
  assert.deepEqual(r.raad({ ms, innst: INNST, tariff: TARIFF, grense: { type: 'absolutt', terskel_kw: 10, kwh: 6 } }), []);
  // En måned uten oppgjør kan ikke brukes
  const en = new Trinnraad({});
  kjor(en, oslo(2026, 11, 5, 17), 60, { senket: 1 });
  en.maanedsresultat('2026-11', { snittKw: 5.4, trinn: '5-10 kW', pris: 420 });
  en.maanedsresultat('2026-10', { snittKw: 6.1, trinn: '5-10 kW', pris: 420 });   // oktober ble aldri ført: ses bort fra
  assert.deepEqual(en.raad({ ms, innst: INNST, tariff: TARIFF, grense: TRINN5 }), []);
});

test('råd 3: den absolutte grensen senker varmen selv om trinnet tåler mer', () => {
  const ms = oslo(2026, 11, 20, 12);
  const abs10 = { type: 'absolutt', terskel_kw: 10, kwh: 6 };
  const r = new Trinnraad({});
  kjor(r, oslo(2026, 11, 10, 15), 200, { senket: 2, grense: abs10 });
  const [raad] = r.raad({ ms, innst: INNST, tariff: TARIFF, grense: abs10 });
  assert.equal(raad.id, 'absolutt_lav');
  assert.equal(raad.forslag, null, 'appen kjenner ikke hovedsikringen og foreslår ikke et tall selv');
  assert.match(raad.tekst, /6,0 kWh per time/);
  assert.match(raad.tekst, /3 t 20 min/);
  assert.match(raad.tekst, /9,7 kWh/);
  assert.match(raad.tekst, /hovedsikringen/);
  // Trinnet under 5 kW tåler 4,7: da er ikke 6,0 «for lavt»
  const r5 = new Trinnraad({});
  kjor(r5, oslo(2026, 11, 10, 15), 200, { senket: 2, grense: { type: 'absolutt', terskel_kw: 5, kwh: 6 } });
  assert.deepEqual(r5.raad({ ms, innst: INNST, tariff: TARIFF, grense: { type: 'absolutt', terskel_kw: 5, kwh: 6 } }), []);
  // Under tre timer i måneden er ikke verdt å si fra om
  const lite = new Trinnraad({});
  kjor(lite, oslo(2026, 11, 10, 15), 100, { senket: 2, grense: abs10 });
  assert.deepEqual(lite.raad({ ms, innst: INNST, tariff: TARIFF, grense: abs10 }), []);
});

test('råd 4: bilen står under minstenivået uten å få plass', () => {
  const ms = oslo(2026, 11, 20, 12);
  const r = new Trinnraad({});
  kjor(r, oslo(2026, 11, 10, 22), 150, { bilVenter: true, forventetKwh: 4.1 });
  const [raad] = r.raad({ ms, innst: INNST, tariff: TARIFF, grense: TRINN5 });
  assert.equal(raad.id, 'bil_venter');
  assert.equal(raad.viktig, true);
  assert.match(raad.tekst, /2 t 30 min/);
  assert.match(raad.tekst, /Grensen var da 4,7 kWh i snitt, og huset lå an til 4,1 kWh uten bilen/);
  assert.match(raad.tekst, /trinnet under 5 kW/);
  assert.match(raad.tekst, /170 kr mer i måneden/);
  assert.deepEqual(raad.forslag, { maalTrinnKw: 10 });
  // Var det den absolutte grensen, foreslås ikke noe tall
  const abs = new Trinnraad({});
  kjor(abs, oslo(2026, 11, 10, 22), 150, { bilVenter: true, forventetKwh: 5.8, grense: { type: 'absolutt', terskel_kw: null, kwh: 6 } });
  const [a] = abs.raad({ ms, innst: INNST, tariff: null, grense: { type: 'absolutt', terskel_kw: null, kwh: 6 } });
  assert.equal(a.id, 'bil_venter');
  assert.equal(a.forslag, null);
  assert.match(a.tekst, /absolutte grensen/);
  // Under to timer: ikke noe råd
  const kort = new Trinnraad({});
  kjor(kort, oslo(2026, 11, 10, 22), 60, { bilVenter: true, forventetKwh: 4.1 });
  assert.deepEqual(kort.raad({ ms, innst: INNST, tariff: TARIFF, grense: TRINN5 }), []);
});

test('råd 5 og 6: et eget mål som ikke kan holdes, og et som står høyere enn huset trenger', () => {
  const ms = oslo(2026, 11, 28, 12);
  const r = new Trinnraad({});
  const [lavt] = r.raad({ ms, innst: { ...INNST, maalTrinnKw: 2 }, tariff: TARIFF, grense: { type: 'laveste', terskel_kw: 2, kwh: 3 } });
  assert.equal(lavt.id, 'maal_under_gulv');
  assert.match(lavt.tekst, /under 2 kW/);
  assert.match(lavt.tekst, /«Laveste grense» er 3,0 kWh/);
  assert.deepEqual(r.raad({ ms, innst: { ...INNST, maalTrinnKw: 5 }, tariff: TARIFF, grense: TRINN5 }), []);
  // Uten eget mål er laveste grense på månedens første dag ikke noe å si fra om
  assert.deepEqual(r.raad({ ms, innst: INNST, tariff: TARIFF, grense: { type: 'laveste', terskel_kw: 2, kwh: 3 } }), []);

  // Mål 10 kW, men ingen time over 4,2 kWh på 25 dager: trinnet under 5 kW kan trolig holdes
  const dager = (n, kw) => Array.from({ length: n }, (_, d) => ({ dato: kal.osloDato(ms - (d + 1) * 86400000), kw: typeof kw === 'function' ? kw(d) : kw }));
  const mal10 = { type: 'absolutt', terskel_kw: 10, kwh: 6 };
  const [hoyt] = r.raad({ ms, innst: { ...INNST, maalTrinnKw: 10 }, tariff: TARIFF, grense: mal10, topper: dager(25, (d) => (d === 3 ? 4.2 : 3.5)) });
  assert.equal(hoyt.id, 'lavere_trinn_mulig');
  assert.deepEqual(hoyt.forslag, { maalTrinnKw: null });
  assert.match(hoyt.tekst, /4,2 kWh/);
  assert.match(hoyt.tekst, /170 kr lavere/);
  // Én time på 4,9 er for nær: ikke noe råd. Heller ikke med for få dager, eller topper fra før appen målte.
  assert.deepEqual(r.raad({ ms, innst: { ...INNST, maalTrinnKw: 10 }, tariff: TARIFF, grense: mal10, topper: dager(25, (d) => (d === 3 ? 4.9 : 3.5)) }), []);
  assert.deepEqual(r.raad({ ms, innst: { ...INNST, maalTrinnKw: 10 }, tariff: TARIFF, grense: mal10, topper: dager(12, 3.5) }), []);
  assert.deepEqual(r.raad({ ms, innst: { ...INNST, maalTrinnKw: 10 }, tariff: TARIFF, grense: mal10, topper: dager(19, 3.5).concat([{ dato: '2026-11-00 (1)', kw: 3 }]) }), []);
  // … men en topp fra før appen målte, er like fullt en topp: 4,9 kW der stopper rådet
  assert.deepEqual(r.raad({ ms, innst: { ...INNST, maalTrinnKw: 10 }, tariff: TARIFF, grense: mal10, topper: dager(25, 3.5).concat([{ dato: '2026-11-00 (1)', kw: 4.9 }]) }), []);
  assert.equal(r.raad({ ms, innst: { ...INNST, maalTrinnKw: 10 }, tariff: TARIFF, grense: mal10, topper: dager(25, 3.5).concat([{ dato: '2026-11-00 (1)', kw: 4.1 }]) })[0].id, 'lavere_trinn_mulig');
});

test('hvert råd sies fra om én gang i måneden, og tilstanden holder seg liten og tåler feil', () => {
  const r = new Trinnraad({});
  const raad = [{ id: 'a' }, { id: 'b' }];
  assert.deepEqual(r.nye(raad, oslo(2026, 11, 3, 12)).map((x) => x.id), ['a', 'b']);
  assert.deepEqual(r.nye(raad, oslo(2026, 11, 20, 12)), []);
  assert.deepEqual(r.nye(raad, oslo(2026, 12, 1, 12)).map((x) => x.id), ['a', 'b']);
  // Høyst 14 måneder huskes, og døgnets høyeste time av «resten» bare for de to siste
  const lang = new Trinnraad({});
  for (let n = 0; n < 20; n++) {
    const maaned = new Date(Date.UTC(2025, n, 1)).toISOString().slice(0, 7);
    lang._maaned(maaned).ureg[`${maaned}-05`] = 3;
  }
  const mnd = Object.keys(lang.m.mnd).sort();
  assert.equal(mnd.length, 14);
  assert.equal(mnd[13], '2026-08');
  assert.deepEqual(mnd.filter((k) => Object.keys(lang.m.mnd[k].ureg).length), ['2026-07', '2026-08']);
  // En klokke som ikke er stilt (1970 rett etter oppstart) føres ikke og velter ingenting, heller ikke med fullt minne
  lang.tick({ ms: 5 * MIN, styrer: true, senket: 1, grense: TRINN5 });
  lang.tick({ ms: 6 * MIN, styrer: true, senket: 1, grense: TRINN5 });
  assert.equal(lang.m.mnd['1970-01'], undefined);
  assert.equal(lang.m.sist, null, 'en ustilt klokke setter heller ikke «sist»');
  // En måned eldre enn alt som huskes: skrives ikke inn, men gir et brukbart svar
  const gammel = lang._maaned('2021-03');
  assert.equal(gammel.min, 0);
  assert.equal(lang.m.mnd['2021-03'], undefined);
  assert.equal(Object.keys(lang.m.mnd).length, 14);
  // Ødelagt tilstand gir tomt regnskap, ikke en krasj
  const feil = new Trinnraad({ mnd: 'x', meldt: [], time: { start: 'y' }, sist: 'z' });
  feil.tick({ ms: oslo(2026, 11, 3, 12), styrer: true, senket: 1, grense: TRINN5 });
  feil.tick({ ms: oslo(2026, 11, 3, 12, 1), styrer: true, senket: 1, grense: TRINN5 });
  assert.equal(feil.m.mnd['2026-11'].for['5'], 1);
  const delvis = new Trinnraad({ mnd: { '2026-11': { min: 5 }, '2026-10': null } });
  delvis.tick({ ms: oslo(2026, 11, 3, 12), styrer: true, senket: 1, grense: TRINN5, bilVenter: true });
  delvis.tick({ ms: oslo(2026, 11, 3, 12, 1), styrer: true, senket: 1, grense: TRINN5, bilVenter: true });
  assert.equal(delvis.m.mnd['2026-11'].bil.min, 1);
  assert.deepEqual(delvis.raad({ ms: oslo(2026, 11, 3, 12), innst: INNST, tariff: TARIFF, grense: TRINN5 }), []);
  assert.equal(varighet(45), '45 minutter');
  assert.equal(varighet(62), '1 time');
  assert.equal(varighet(150), '2 t 30 min');
  assert.equal(varighet(840), '14 timer');
  assert.deepEqual(trinnVed(TARIFF, 5), { grense: 5, pris: 250, over: { grense: 10, pris: 420 }, under: { grense: 2, pris: 150 } });
  // Oversikten til læringssiden
  const o = new Trinnraad({});
  kjor(o, oslo(2026, 10, 5, 17), 90, { senket: 1 });
  o.maanedsresultat('2026-10', { snittKw: 6.12, trinn: '5-10 kW', pris: 420 });
  assert.deepEqual(o.oversikt(TARIFF)[0], {
    maaned: '2026-10', styrt_timer: 1.5, senket_timer: 1.5, rom_timer: 1.5, alt_senket_timer: 0, senket_for: { under_5_kw: 1.5 },
    bil_ventet_timer: 0, resten_topp_kw: null, resultat: { snitt_kw: 6.12, trinn: '5-10 kW', pris: 420 }, forgjeves_timer: 1.5,
  });
});

// ----------------------------------------------------------------------
//  I motoren
// ----------------------------------------------------------------------
const STUE = { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 2.0, profil: 'fellesrom', dag: 22, natt: 19 };

test('motoren fører regnskapet og viser rådene, men endrer ingen innstilling', () => {
  // Den absolutte grensen er 3,0 kWh, og timen er nesten full: stua senkes.
  const m = new Motor({}, { soner: [STUE], skygge: false, maksTimeKwh: 3.0 });
  const start = oslo(2026, 11, 10, 17, 30);
  let b;
  for (let n = 0; n <= 10; n++) {
    b = m.tick({ ms: start + n * MIN, kalk: null, spot: new Spotpriser(), vaer: null, uteMaalt: -5, totalW: 5000, timeKwh: 2.9, maalinger: { stue: { temp: 19, settpunkt: 22, effektW: 1500, levende: true } } });
  }
  assert.equal(b.soner[0].handling, 'senket');
  const mnd = m.t.raad.mnd['2026-11'];
  assert.equal(mnd.for.abs, 10, 'ti minutter senket av den absolutte grensen');
  assert.equal(mnd.rom, 10);
  assert.deepEqual(b.raad, [], 'ti minutter er ikke noe å gi råd om');
  // I skyggemodus senkes ingenting på ordentlig, og ingenting føres
  const skygge = new Motor({}, { soner: [STUE], skygge: true, maksTimeKwh: 3.0 });
  for (let n = 0; n <= 10; n++) skygge.tick({ ms: start + n * MIN, kalk: null, spot: new Spotpriser(), vaer: null, uteMaalt: -5, totalW: 5000, timeKwh: 2.9, maalinger: { stue: { temp: 19, settpunkt: 22, effektW: 1500, levende: true } } });
  assert.equal(skygge.t.raad.mnd['2026-11'], undefined);
});

test('motoren: et eget mål under «Laveste grense» gir råd og én melding — målet står urørt', () => {
  const kalk = new Stromkalkulator({}, { nettselskap: 'elvia' }, tariffer);
  kalk.t.maaned = '2026-11';
  const innst = { soner: [STUE], skygge: false, maalTrinnKw: 2, minTimeKwh: 3.0 };
  const m = new Motor({}, innst);
  const start = oslo(2026, 11, 3, 12, 0);
  const tick = (n) => m.tick({ ms: start + n * MIN, kalk, spot: new Spotpriser(), vaer: null, uteMaalt: 0, totalW: 800, timeKwh: 0.1, maalinger: { stue: { temp: 22.5, settpunkt: 22, effektW: 0, levende: true } } });
  const b = tick(0);
  assert.equal(b.budsjett.grense_type, 'laveste');
  assert.equal(b.budsjett.terskel_kw, 2);
  assert.deepEqual(b.raad.map((r) => r.id), ['maal_under_gulv']);
  assert.deepEqual(b.hendelser.filter((h) => h.type === 'raad').map((h) => h.id), ['maal_under_gulv']);
  assert.match(b.hendelser.find((h) => h.type === 'raad').tekst, /^Råd: Målet kan ikke holdes/);
  // Samme råd meldes ikke igjen, og innstillingen er ikke rørt
  for (let n = 1; n <= 12; n++) assert.deepEqual(tick(n).hendelser.filter((h) => h.type === 'raad'), []);
  assert.equal(m.i.maalTrinnKw, 2);
  assert.equal(innst.maalTrinnKw, 2);
  assert.equal(tick(13).raad.length, 1, 'rådet står så lenge det gjelder');
  // Læringsoversikten samler det som er lært
  const l = m.laert(kalk);
  assert.equal(l.forbruk.length, 24);
  assert.equal(l.varselavvik.length, 24);
  assert.equal(l.raad.length, 1);
  assert.ok(Array.isArray(l.trinn));
});

test('motoren: forrige måneds oppgjør føres inn, og «resten» bare når alle styrte rom har måling', () => {
  const m = new Motor({}, { soner: [STUE, { ...STUE, key: 'bad', navn: 'Bad' }], skygge: false });
  const start = oslo(2026, 11, 10, 17, 0);
  const maal = (bad) => ({ stue: { temp: 22.5, settpunkt: 22, effektW: 0, levende: true }, bad });
  const forrige = { maaned: '2026-10', snitt_topp_kw: 6.1, kapasitetstrinn: '5-10 kW', kapasitetsledd: 420 };
  // Oktober er aldri ført i regnskapet (appen styrte ikke da): oppgjøret alene lager ingen måned
  for (let n = 0; n <= 125; n++) m.tick({ ms: start + n * MIN, kalk: null, spot: new Spotpriser(), vaer: null, uteMaalt: 0, totalW: 3000, timeKwh: 0.5, maalinger: maal({ temp: 24.5, settpunkt: 24, effektW: 0, levende: true }), forrigeMaaned: forrige });
  assert.equal(m.t.raad.mnd['2026-10'], undefined);
  assert.equal(m.t.raad.mnd['2026-11'].ureg['2026-11-10'], 3, 'alle rom målt: «resten» er 3,0 kW');
  // Badet uten effektmåling: varmen der ligger i «resten», som da ikke føres
  const u = new Motor({}, { soner: [STUE, { ...STUE, key: 'bad', navn: 'Bad' }], skygge: false });
  for (let n = 0; n <= 125; n++) u.tick({ ms: start + n * MIN, kalk: null, spot: new Spotpriser(), vaer: null, uteMaalt: 0, totalW: 3000, timeKwh: 0.5, maalinger: maal({ temp: 24.5, settpunkt: 24, effektW: null, levende: true }) });
  assert.deepEqual(u.t.raad.mnd['2026-11'].ureg, {});
  // Et rom som styres manuelt, trenger ikke måling: det er uansett ikke vårt å senke
  const man = new Motor({}, { soner: [STUE, { ...STUE, key: 'bad', navn: 'Bad', styrt: false }], skygge: false });
  for (let n = 0; n <= 125; n++) man.tick({ ms: start + n * MIN, kalk: null, spot: new Spotpriser(), vaer: null, uteMaalt: 0, totalW: 3000, timeKwh: 0.5, maalinger: maal({ temp: 24.5, settpunkt: 24, effektW: null, levende: true }) });
  assert.equal(man.t.raad.mnd['2026-11'].ureg['2026-11-10'], 3);
  // En bereder appen styrer uten effektmåling, ligger også i «resten»: føres ikke
  const vvb = new Motor({}, { soner: [STUE], skygge: false });
  for (let n = 0; n <= 125; n++) vvb.tick({ ms: start + n * MIN, kalk: null, spot: new Spotpriser(), vaer: null, uteMaalt: 0, totalW: 3000, timeKwh: 0.5, maalinger: maal(), rentAnnet: false });
  assert.deepEqual(vvb.t.raad.mnd['2026-11'].ureg, {});
  // Uten måler finnes ingen «rest» å føre
  const blind = new Motor({}, { soner: [STUE], skygge: false });
  for (let n = 0; n <= 125; n++) blind.tick({ ms: start + n * MIN, kalk: null, spot: new Spotpriser(), vaer: null, uteMaalt: 0, totalW: null, timeKwh: null, maalinger: maal() });
  assert.deepEqual(blind.t.raad.mnd['2026-11'].ureg, {});
});

test('huskoblingen sier fra når berederen styres uten effektmåling', async () => {
  const { HusKobling } = require('../kobling/hus');
  const lag = (vvb) => {
    const lager = { hus: { vvb } };
    const enheter = {
      rele: { id: 'rele', name: 'Bereder', available: true, capabilitiesObj: { onoff: { value: true }, measure_power: { value: 2000 } }, async setCapabilityValue() {} },
    };
    const app = {
      homey: { settings: { get: (k) => lager[k], set: (k, v) => { lager[k] = JSON.parse(JSON.stringify(v)); } }, notifications: { createNotification: async () => {} } },
      motor: { innstillinger: () => ({ aktiv: true, skygge: true, dagStart: '06:00' }), bilde: null },
      spot: new Spotpriser(), bilde: null,
      utloser: new Proxy({}, { get: () => ({ trigger: async () => {} }) }),
      log() {}, error(e) { throw e instanceof Error ? e : new Error(String(e)); },
      api: async () => ({ users: { getUsers: async () => ({}) }, logic: { getVariables: async () => ({}) }, devices: { getDevices: async () => enheter } }),
    };
    return { kobling: new HusKobling(app), enheter };
  };
  const naa = oslo(2026, 11, 10, 17, 0);
  const med = lag({ bryter: { enhet: 'rele', kap: 'onoff' }, effekt: { enhet: 'rele', kap: 'measure_power' } });
  const a = await med.kobling.tick(naa, med.enheter, 'gronn');
  assert.equal(a.rentAnnet, true);
  assert.equal(a.annetStyrtW, 2000);
  const uten = lag({ bryter: { enhet: 'rele', kap: 'onoff' } });
  const b = await uten.kobling.tick(naa, uten.enheter, 'gronn');
  assert.equal(b.rentAnnet, false, 'berederens trekk ligger i husets øvrige forbruk');
  assert.equal(b.annetStyrtW, 0);
  const ingen = lag({});
  assert.equal((await ingen.kobling.tick(naa, ingen.enheter, 'gronn')).rentAnnet, true, 'ingen bereder satt opp: ingenting umålt');
});
