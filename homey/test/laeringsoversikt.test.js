'use strict';

/**
 * Læringsoversikten: setter sammen det som er lært, og sier ingenting den ikke har grunnlag for.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { laeringsoversikt, blokk, MIN_ETTERPROVD } = require('../lib/laeringsoversikt');
const { Lastprofil } = require('../lib/profil');
const { Varselavvik } = require('../lib/vaer');
const { Driftstall } = require('../lib/driftstall');
const { MotorKobling } = require('../kobling/motor');

const MIN = 60000;
const TIME = 60 * MIN;
const oslo = (...a) => kal.osloTilUtc(...a);

const tomLaert = () => ({
  forbruk: new Lastprofil({}).oversikt(0.35),
  prognose: new Lastprofil({}).treffsikkerhet(),
  varselavvik: new Varselavvik({}).oversikt(),
  trinn: [],
  raad: [],
});

const rom = (ekstra) => ({
  key: 'stue', navn: 'Stue', styrt: true, laert: true, mangler: null, vinduer: 140, varme_vinduer: 40, kalde_vinduer: 50,
  feil3: 0.3, sikkerhet: 0.82, omlaeringer: 0, feil_naa: 0.1, feil_vanlig: 0.1,
  vind_pst_ved_5ms: 2, sol_fra: null, sol_c_per_t: 0, tekst: 'Lært.',
  justering: { dag: 0, natt: 0 }, treff: { n: 0, sene: 0, faktor: 1 },
  ...ekstra,
});

test('blokk finner den sammenhengende perioden med høyest og lavest snitt, også over midnatt', () => {
  const v = Array.from({ length: 24 }, (_, t) => (t === 23 || t === 0 || t === 1 ? 5 : t >= 10 && t <= 12 ? 0.1 : 1));
  assert.deepEqual(blokk((t) => v[t], 3, true), { fra: 23, snitt: 5 });
  assert.equal(blokk((t) => v[t], 3, false).fra, 10);
  // Timer uten verdi bryter blokka; uten noen hel blokk blir svaret null
  assert.equal(blokk((t) => (t % 2 ? 1 : null), 2, true), null);
});

test('ny installasjon: ingenting er lært, og ingenting påstås', () => {
  const o = laeringsoversikt({ ms: oslo(2026, 12, 18, 12), idag: '2026-12-18', motor: { aktiv: true, skygge: true }, laert: tomLaert(), treff: { dogn1: null, dogn7: null, dogn30: null }, perDogn: [], rom: [], drift: null, vaner: null });
  assert.equal(o.datagrunnlag.forbruk_maalinger, 0);
  assert.match(o.datagrunnlag.tekst[0], /ikke målt ennå/);
  assert.deepEqual(o.bruksmonstre, []);
  assert.deepEqual(o.vaermonstre, []);
  assert.deepEqual(o.forslag, []);
  assert.deepEqual(o.rom, { gode: [], trenger_data: [], pause: [] });
  assert.equal(o.prognose.mot_enkle, null);
  assert.equal(o.prognose.utvikling, null);
  assert.match(o.prognose.tekst[0], new RegExp(`For få prognoser er etterprøvd.*0 av ${MIN_ETTERPROVD}`));
  assert.deepEqual(o.paa_vent.map((p) => p.id), ['skygge', 'reserve_standard', 'ingen_rom']);
  assert.equal(o.drift, null);
});

test('rommene sorteres i gode modeller, rom som trenger data, og modeller som ikke brukes', () => {
  const liste = [
    rom({}),
    rom({ key: 'bad', navn: 'Bad', feil_naa: 0.05, feil_vanlig: 0.1 }),
    rom({ key: 'gang', navn: 'Gang', laert: false, mangler: 'faa', vinduer: 5, varme_vinduer: 1, kalde_vinduer: 2, feil3: null, sikkerhet: 0.1 }),
    rom({ key: 'kontor', navn: 'Kontor', laert: false, mangler: 'ensidig', vinduer: 30, varme_vinduer: 1, kalde_vinduer: 20, feil3: null, sikkerhet: 0.2 }),
    rom({ key: 'sov', navn: 'Soverom', laert: false, mangler: 'bommer', vinduer: 80, feil3: 1.4, sikkerhet: 0.3 }),
    rom({ key: 'loft', navn: 'Loft', laert: false, mangler: 'usikker', vinduer: 50, feil3: null, sikkerhet: 0.2 }),
  ];
  const o = laeringsoversikt({ ms: oslo(2026, 12, 18, 12), idag: '2026-12-18', motor: { aktiv: true, skygge: false }, laert: tomLaert(), treff: {}, perDogn: [], rom: liste, drift: null, vaner: null });
  assert.deepEqual(o.rom.gode.map((r) => r.key), ['stue', 'bad']);
  assert.deepEqual(o.rom.trenger_data.map((r) => [r.key, r.hvorfor]), [['gang', 'faa'], ['kontor', 'ensidig']]);
  assert.deepEqual(o.rom.pause.map((r) => [r.key, r.hvorfor]), [['sov', 'bommer'], ['loft', 'usikker']]);
  assert.equal(o.rom.gode[0].kort, 'Stue: 82 % sikker etter 140 målevinduer, bommer 0,3 °C tre timer fram.');
  assert.equal(o.rom.gode[0].presisjon.retning, 'uendret');
  assert.equal(o.rom.gode[1].presisjon.retning, 'bedre');
  assert.match(o.rom.gode[1].kort, /treffer bedre nå enn den pleier/);
  assert.equal(o.rom.trenger_data[0].kort, 'Gang: har 5 av 12 målevinduer.');
  assert.match(o.rom.trenger_data[1].kort, /nesten ingen der ovnen varmer/);
  assert.match(o.rom.pause[0].kort, /Soverom: modellen brukes ikke til planlegging \(bommer for mye — 1,4 °C tre timer fram\)\. Rommet følger programmet\./);
  // Modeller som ikke brukes, står også under «på vent»; skyggemodus nevnes ikke når den er av
  assert.deepEqual(o.paa_vent.map((p) => p.id), ['rom_sov', 'rom_loft', 'reserve_standard']);
  // Forslaget om effektmåling gjelder rommet der appen ikke ser ovnen varme
  assert.deepEqual(o.forslag.map((f) => f.id), ['maaling_kontor']);
  assert.equal(o.datagrunnlag.romvinduer, 140 + 140 + 5 + 30 + 80 + 50);
});

test('forbruksprognosen: tallene i teksten er de samme som i etterprøvingen, og de enkle reglene får rett når de er best', () => {
  const laert = tomLaert();
  laert.prognose = { feil_kw: 0.34, skjevhet_kw: 0.12, varighet: 0.75, n: 2000 };
  const t7 = { n: 1840, feil_kw: 0.34, snittbom_kw: 0.21, som_naa: { n: 1840, feil_kw: 0.45, snittbom_kw: 0.27 }, monster: { n: 1800, feil_kw: 0.47, snittbom_kw: 0.31 }, dogn: 7 };
  const t30 = { n: 7000, feil_kw: 0.36, snittbom_kw: 0.22, som_naa: { n: 7000, feil_kw: 0.48, snittbom_kw: 0.28 }, monster: { n: 6900, feil_kw: 0.5, snittbom_kw: 0.33 }, dogn: 30 };
  // Fjorten døgn: de sju første bommet 0,5 kW, de sju siste 0,3 kW
  const dato = (n) => new Date(Date.UTC(2026, 11, 18 - n, 12)).toISOString().slice(0, 10);
  const perDogn = Array.from({ length: 14 }, (_, n) => ({ dato: dato(13 - n), n: 260, feil_kw: n < 7 ? 0.5 : 0.3, som_naa_kw: 0.45, monster_kw: 0.47 }));
  const inn = { ms: oslo(2026, 12, 18, 12), idag: '2026-12-18', motor: { aktiv: true, skygge: false }, laert, treff: { dogn1: null, dogn7: t7, dogn30: t30 }, perDogn, rom: [], drift: null, vaner: null };
  const o = laeringsoversikt(inn);
  assert.equal(o.prognose.tekst[0], 'Siste 7 døgn bommet prognosen for snittforbruket resten av timen med 0,34 kW (kvadratisk snitt; 0,21 kW i vanlig snitt) over 1 840 etterprøvde prognoser.');
  // Mot de enkle reglene brukes den lengste perioden: 1 − 0,36 / 0,48 = 25 %
  assert.deepEqual(o.prognose.mot_enkle, { dogn: 30, n: 7000, app_kw: 0.36, som_naa_kw: 0.48, monster_kw: 0.5, bedre_enn_som_naa_pst: 25 });
  assert.match(o.prognose.tekst[1], /«huset fortsetter som nå» ville bommet med 0,48 kW og «huset følger mønsteret» med 0,50 kW\. Det lærte treffer 25 % bedre enn «som nå»\./);
  assert.deepEqual(o.prognose.utvikling, { retning: 'bedre', foer_kw: 0.5, naa_kw: 0.3, endring_pst: -40 });
  assert.match(o.prognose.tekst[2], /Presisjonen er blitt bedre: 0,50 kW for 8–14 døgn siden, 0,30 kW de siste 7\./);
  assert.match(o.prognose.tekst[3], /bruker oftere mer enn varslet enn mindre \(0,12 kW i snitt\)/);
  // «Det tar omtrent 36 minutter»: ln 0,5 / ln 0,75 · 15
  assert.match(o.bruksmonstre.find((b) => b.id === 'varighet').tekst, /halvert etter omtrent 36 minutter/);

  // Når «som nå» treffer best, sies det rett ut
  const daarlig = laeringsoversikt({ ...inn, treff: { dogn1: null, dogn7: { ...t7, feil_kw: 0.5 }, dogn30: { ...t30, feil_kw: 0.6 } }, perDogn: perDogn.map((d, n) => ({ ...d, feil_kw: n < 7 ? 0.3 : 0.5 })) });
  assert.equal(daarlig.prognose.mot_enkle.bedre_enn_som_naa_pst, -25);
  assert.match(daarlig.prognose.tekst[1], /Det lærte treffer foreløpig 25 % dårligere enn «som nå» \(0,60 kW\)\./);
  assert.equal(daarlig.prognose.utvikling.retning, 'daarligere');

  // For få prognoser bak en periode: ingen sammenligning og ingen utvikling
  const tynn = laeringsoversikt({ ...inn, treff: { dogn1: null, dogn7: { ...t7, n: 20, som_naa: { ...t7.som_naa, n: 20 } }, dogn30: null }, perDogn: perDogn.slice(10) });
  assert.equal(tynn.prognose.mot_enkle, null);
  assert.equal(tynn.prognose.utvikling, null);
  assert.match(tynn.prognose.tekst[0], /For få prognoser er etterprøvd.*20 av 60/);
});

test('bruksmønstre og værmønstre hentes ut av det som faktisk er lært — og bare når det er målt nok', () => {
  // Fire uker: 0,4 kW om natta, 0,8 kW om dagen, middag kl. 17–19 på 2,6 kW.
  // Lørdag og søndag i tillegg 2,0 kW kl. 10–12 (mot 0,8 på hverdager).
  const p = new Lastprofil({});
  const fra = oslo(2026, 10, 5, 0);
  const last = (ms) => {
    const d = kal.osloDeler(ms);
    if (d.time >= 17 && d.time < 20) return 2.6;
    if (d.ukedag >= 5 && d.time >= 10 && d.time < 13) return 2.0;
    return d.time >= 7 && d.time < 23 ? 0.8 : 0.4;
  };
  for (let n = 0; n <= 28 * 24 * 60; n++) p.observer(fra + n * MIN, last(fra + n * MIN));
  const naa = fra + 28 * 24 * TIME;
  const avvik = new Varselavvik({});
  // Måleren viser 2 °C mer enn varselet kl. 13–15, og 1 °C mindre kl. 03–05
  for (let dag = 0; dag < 40; dag++) {
    for (let time = 0; time < 24; time++) {
      const ms = oslo(2026, 10, 1 + dag, time, 5);
      avvik.laer(ms, 5 + (time >= 13 && time < 16 ? 2 : time >= 3 && time < 6 ? -1 : 0), 5);
    }
  }
  const laert = { forbruk: p.oversikt(0.35), prognose: p.treffsikkerhet(), varselavvik: avvik.oversikt(), trinn: [], raad: [] };
  const liste = [
    rom({ vind_pst_ved_5ms: 14, sol_fra: 'sør', sol_c_per_t: 0.4, justering: { dag: 0.5, natt: 0 }, treff: { n: 8, sene: 2, faktor: 0.85 } }),
    // Et rom som ikke er lært: det som står om vind og sol i modellen, er ikke til å stole på
    rom({ key: 'gang', navn: 'Gang', laert: false, mangler: 'faa', vinduer: 4, vind_pst_ved_5ms: 40, sol_fra: 'vest', sol_c_per_t: 1 }),
  ];
  const vaner = { bilde: { morgen: [{ nokkel: 'hverdag', tid: '06:40', n: 20 }, { nokkel: 'helg', tid: '08:30', n: 2 }], ankomst: [{ nokkel: '6', tid: '13:20', n: 4 }, { nokkel: '4', tid: '18:00', n: 1 }], avreise: [] }, forslag: [{ type: 'dagstart', verdi: '06:10', tekst: 'Huset våkner vanligvis kl. 06:40 …' }] };
  const o = laeringsoversikt({ ms: naa, idag: kal.osloDato(naa), motor: { aktiv: true, skygge: false }, laert, treff: { dogn1: p.treff(naa, 1), dogn7: p.treff(naa, 7), dogn30: p.treff(naa, 30) }, perDogn: p.treffPerDogn(), rom: liste, drift: null, vaner });

  const tekst = Object.fromEntries(o.bruksmonstre.map((b) => [b.id, b.tekst]));
  assert.match(tekst.dognrytme, /bruker huset mest kl\. 17–20 \(2,6 kW i snitt\) og minst kl\. (23–02|0\d–0\d) \(0,4 kW\)/);
  assert.match(tekst.helg_mer, /I helgene \(og på helligdager\) bruker huset mer kl\. 10–13 enn på hverdager: 2,0 mot 0,8 kW\./);
  assert.equal(tekst.helg_mindre, undefined);
  assert.equal(tekst.morgen, 'Huset våkner vanligvis kl. 06:40 på hverdager (første gang forbruket løfter seg over nattnivået).');
  assert.equal(tekst.hjemkomst, 'Etter lengre turer kommer dere vanligvis hjem søndag kl. 13:20 (4 ganger).');
  assert.match(tekst.justering_stue, /Stue: dere har justert termostaten selv.*\(\+0,5 °C om dagen\)/);
  assert.match(tekst.forvarming_stue, /Stue: rommet var for kaldt 2 av 8 ganger kravet steg\. Appen regner derfor med 85 % av lært oppvarmingsfart og starter tidligere\./);
  assert.equal(tekst.justering_gang, undefined);

  const vaer = Object.fromEntries(o.vaermonstre.map((b) => [b.id, b.tekst]));
  assert.equal(vaer.ute_varmere, 'Egen utemåler viser i snitt 2,0 °C mer enn værvarselet kl. 13–16. Varmeplanen regner med det.');
  assert.equal(vaer.ute_kaldere, 'Egen utemåler viser i snitt 1,0 °C mindre enn værvarselet kl. 03–06. Varmeplanen regner med det.');
  assert.equal(vaer.vind_stue, 'Stue taper 14 % mer varme når det blåser 5 m/s.');
  assert.equal(vaer.sol_stue, 'Stue får mest solvarme fra sør: opptil 0,4 °C i timen i full sol.');
  assert.equal(vaer.vind_gang, undefined);
  assert.equal(vaer.sol_gang, undefined);
  assert.deepEqual(o.forslag.map((f) => f.id), ['vane_dagstart']);
  assert.deepEqual(o.forslag[0].forslag, { dagstart: '06:10' });

  // Datagrunnlaget er tellingene selv: 28 døgn med femminutterssnitt
  assert.ok(Math.abs(o.datagrunnlag.forbruk_maalt_dogn - 28) < 0.2, `målt ${o.datagrunnlag.forbruk_maalt_dogn} døgn`);
  assert.equal(o.datagrunnlag.prognoser_etterprovd, p.treffsikkerhet().n);
  assert.equal(o.datagrunnlag.vaerobservasjoner, 40 * 24);

  // Etter bare to døgn er det for lite: ingen døgnrytme, ingen helgeforskjell, ingen værmønstre
  const kort = new Lastprofil({});
  for (let n = 0; n <= 2 * 24 * 60; n++) kort.observer(fra + n * MIN, last(fra + n * MIN));
  const lite = new Varselavvik({});
  for (let time = 0; time < 24; time++) lite.laer(oslo(2026, 10, 1, time, 5), 9, 5);
  const o2 = laeringsoversikt({ ms: fra + 2 * 24 * TIME, idag: kal.osloDato(fra + 2 * 24 * TIME), motor: { aktiv: true, skygge: false }, laert: { forbruk: kort.oversikt(0.35), prognose: kort.treffsikkerhet(), varselavvik: lite.oversikt(), trinn: [], raad: [] }, treff: {}, perDogn: kort.treffPerDogn(), rom: [], drift: null, vaner: null });
  assert.deepEqual(o2.bruksmonstre.map((b) => b.id).filter((id) => id !== 'varighet'), []);
  assert.deepEqual(o2.vaermonstre, []);
  assert.ok(o2.paa_vent.some((v) => v.id === 'varselavvik_delvis'));
});

test('driftstallene gir klartekst og forslag: måler som faller ut, termostater som ikke svarer, rom som er for kalde', () => {
  const d = new Driftstall({});
  const fra = oslo(2026, 12, 12, 0);
  // Seks døgn: stua følger kravet, soverommet ligger 1,5 °C under i fire timer hvert døgn.
  // Måleren mangler 10 % av tiden, og én time i døgnet ender over grensen.
  for (let n = 0; n <= 6 * 24 * 60; n++) {
    const ms = fra + n * MIN;
    const t = kal.osloDeler(ms);
    d.tick({
      ms, styrer: true, harMaaler: n % 10 !== 0,
      soner: [
        { key: 'stue', temp: 21, krav: 21, mal: 21, handling: 'normal', styrt: true },
        { key: 'sov', temp: t.time < 4 ? 16.5 : 18, krav: 18, mal: 18, handling: 'normal', styrt: true },
        { key: 'bod', temp: null, krav: 10, mal: 10, handling: 'normal', styrt: true },
      ],
      time: { forbrukt: t.time === 18 ? 5.4 : 3, grense: 5 },
    });
    if (n % 30 === 0) d.settpunkt(ms, n % 120 !== 0);
  }
  const naa = fra + 6 * 24 * TIME;
  const liste = [rom({}), rom({ key: 'sov', navn: 'Soverom' }), rom({ key: 'bod', navn: 'Bod' })];
  const o = laeringsoversikt({ ms: naa, idag: kal.osloDato(naa), motor: { aktiv: true, skygge: false }, laert: tomLaert(), treff: {}, perDogn: [], rom: liste, drift: d.oversikt(naa), vaner: null });
  const id = o.forslag.map((f) => f.id);
  assert.deepEqual(id, ['maaler_ute', 'skriving_feiler', 'for_kaldt_sov', 'uten_temp_bod', 'timer_over']);
  const f = Object.fromEntries(o.forslag.map((x) => [x.id, x]));
  assert.equal(f.maaler_ute.viktig, true);
  assert.match(f.maaler_ute.tekst, /Strømmåleren manglet 14,4 timer de siste 7 døgnene \(10 % av tiden\)/);
  // 289 forsøk (hvert 30. minutt i seks døgn), hvert fjerde feilet: 73
  assert.match(f.skriving_feiler.tekst, /^73 av 289 forsøk på å stille en termostat feilet/);
  assert.match(f.for_kaldt_sov.tekst, /Soverom lå mer enn 1 °C under ønsket temperatur i 24,0 timer de siste 7 døgnene/);
  assert.match(f.uten_temp_bod.tekst, /Bod manglet temperaturmåling i 144,0 timer/);
  assert.match(f.timer_over.tekst, /^6 timer endte over timens grense de siste 7 døgnene \(mest 0,40 kWh over\)/);
  // Klarteksten bruker de samme tallene
  assert.match(o.drift.tekst[0], /Siste 7 døgn \(7 med data\): appen har fulgt med i 144 timer og styrte 100 % av tiden\./);
  assert.match(o.drift.tekst.join(' '), /Kaldest i forhold til ønsket: Soverom, 1 440 minutter mer enn 1 °C under\./);
  assert.match(o.drift.tekst.join(' '), /6 timer endte over timens grense \(mest 0,40 kWh over\)\./);
  assert.equal(o.datagrunnlag.drift_dogn, 7);
});

test('gjennom koblingen: oversikten kan hentes før noe er lært, og å hente den endrer ingenting', () => {
  const lager = { motor: { soner: [{ key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 1.5, profil: 'fellesrom', dag: 22, natt: 19, termostater: ['ovn'] }], skygge: false } };
  const k = new MotorKobling({ homey: { settings: { get: (n) => lager[n], set: (n, v) => { lager[n] = JSON.parse(JSON.stringify(v)); } } }, log() {} });
  const naa = oslo(2026, 12, 18, 12);
  const foerste = k.laering(naa);
  assert.deepEqual(foerste.rom.trenger_data.map((r) => r.key), ['stue']);
  assert.equal(foerste.datagrunnlag.rom, 1);
  assert.ok(Array.isArray(foerste.timer) && foerste.timer.length === 24);
  const foer = JSON.stringify([k.motor.t, k.driftTilstand]);
  const igjen = k.laering(naa);
  assert.equal(JSON.stringify([k.motor.t, k.driftTilstand]), foer, 'tilstanden er urørt');
  assert.deepEqual(igjen, foerste);
  assert.equal(JSON.stringify(lager.motor_tilstand), undefined, 'ingenting er lagret');
});
