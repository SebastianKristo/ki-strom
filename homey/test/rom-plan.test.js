'use strict';

/**
 * Planen og det den bygger på: treff-faktoren, kravet inne i en klokketime, bortemodus og
 * sparerapporten.
 *
 * Felles for alt her: læringen skal gjøre planen bedre, aldri dristigere enn det som er lært.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Motor } = require('../lib/motor');
const { ferdigLaert } = require('../lib/rommodell');
const { Spotpriser } = require('../lib/spotpris');
const { Vaer } = require('../lib/vaer');
const { LAT, LON } = require('./simhus');

const TIME = 3600000;
const MIN = 60000;
const oslo = (...a) => kal.osloTilUtc(...a);
const naer = (a, b, slakk, hva = '') => assert.ok(Math.abs(a - b) <= slakk, `${hva} ${a} ≠ ${b} (±${slakk})`);
const flattVaer = (fra, temp, sky = 100) => new Vaer(Array.from({ length: 48 }, (_, n) => ({ ms: fra + n * TIME, temp, vind: 0, sky })), fra);
const STUE = { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 2, profil: 'fellesrom', dag: 22, natt: 19 };

/** Motoren minutt for minutt, med en termostat som gjør det den blir bedt om. `temp(ms, n)` gir romtemperaturen. */
function forlop(m, start, minutter, temp, ute = 0) {
  if (!m.testSp) m.testSp = {};
  let siste;
  for (let n = 0; n < minutter; n++) {
    const ms = start + n * MIN;
    const maalinger = {};
    for (const s of m.soner()) maalinger[s.key] = { temp: temp(ms, n, s), effektW: 0, levende: true, settpunkt: m.testSp[s.key] ?? 20 };
    siste = m.tick({ ms, kalk: null, spot: new Spotpriser(), vaer: flattVaer(ms - TIME, ute), uteMaalt: ute, totalW: 800, timeKwh: 0.3, maalinger });
    for (const p of siste.soner) if (p.settpunkt !== null) m.testSp[p.key] = p.settpunkt;
  }
  return siste;
}

// ----------------------------------------------------------------------
//  Treff-faktoren
// ----------------------------------------------------------------------
test('treff-faktoren går aldri over 1: at rommet var varmt tidlig, gjør ikke ovnen sterkere enn lært', () => {
  const m = new Motor({ modeller: { rom: { stue: ferdigLaert({ r: 3.0, k: 0.05 }) } } }, { soner: [STUE], skygge: false });
  const laert = m.modeller.modell('stue').rSikker;
  // Fem morgener på rad har rommet nådd planens mål (22,5 °C) alt kl. 04:30 — slik det blir når
  // planen varmer i en billig nattetime. Kravet stiger kl. 06:00, og rommet treffer med god margin.
  // Før ble det lest som at ovnen er sterkere enn lært: faktoren steg 5 % per morgen, til 1,15.
  const faktorer = [];
  for (let d = 0; d < 5; d++) {
    forlop(m, oslo(2026, 11, 24 + d, 4, 30), 95, () => 22.4);
    faktorer.push(m.t.treff.stue.faktor);
  }
  assert.ok(m.t.treff.stue.n >= 5, `morgener som ble dømt: ${m.t.treff.stue.n}`);
  assert.deepEqual(faktorer, [1, 1, 1, 1, 1]);
  // Planen regner aldri med en sterkere ovn enn den forsiktige utgaven av det som er lært.
  assert.ok(m.planmodell('stue').r <= laert + 1e-9, `planens r ${m.planmodell('stue').r}, lært ${laert}`);

  // Straffen for å komme for sent virker som før, og trappes ned igjen — men bare til 1.
  forlop(m, oslo(2026, 11, 30, 5, 58), 5, () => 20);
  const straffet = m.t.treff.stue.faktor;
  assert.ok(straffet < 0.9, `faktor etter en sen morgen: ${straffet}`);
  for (let d = 0; d < 6; d++) forlop(m, oslo(2026, 12, 1 + d, 4, 30), 95, () => 22.4);
  assert.equal(m.t.treff.stue.faktor, 1);
});

test('en treff-faktor over 1 som ligger lagret fra før, gjelder ikke lenger', () => {
  // Slik en eldre versjon lagret den etter noen morgener med tidlig varme.
  const tilstand = JSON.parse(JSON.stringify({
    modeller: { rom: { stue: ferdigLaert({ r: 3.0, k: 0.05 }) } },
    treff: { stue: { faktor: 1.15, krav: 19, borte: false, varmFra: null, n: 9, sene: 0, laert: true, dato: '2026-11-23' } },
  }));
  const m = new Motor(tilstand, { soner: [STUE], skygge: false });
  const laert = m.modeller.modell('stue').rSikker;
  const ms = oslo(2026, 11, 24, 1, 0);
  // Planen leser faktoren før treffsikkerheten dømmes: den skal være rettet alt der.
  const ut = m.maal(STUE, ms, { temp: 19.5 }, { kalk: null, spot: null, uteTimer: new Array(36).fill(-8), kontekst: {} });
  assert.ok(ut.plan, 'rommet er lært, og planlegges');
  assert.equal(m.t.treff.stue.faktor, 1);
  assert.ok(m.planmodell('stue').r <= laert + 1e-9);
  // … og i et vanlig minutt i motoren.
  tilstand.treff.stue.faktor = 1.15;
  const b = forlop(m, ms, 1, () => 19.5, -8);
  assert.equal(m.t.treff.stue.faktor, 1);
  assert.equal(b.soner[0].modell.treff_faktor, 1);
});

// ----------------------------------------------------------------------
//  Kravet inne i en klokketime
// ----------------------------------------------------------------------
test('dagen begynner kvart over: rommet er varmt ved timeskiftet før, også når neste time er billigere', () => {
  // Timen 06–07 er billig, timen 05–06 dyr. Planen regner i hele timer, og så før bare kravet kl. 07.
  const kalk = { marginalpris: (ms) => { const t = kal.osloDeler(ms).time; return t === 5 ? 3.0 : t === 6 ? 0.4 : 1.0; }, takForIdag: () => null };
  const plan = (dagStart, sone = STUE) => {
    const m = new Motor({ modeller: { rom: { [sone.key]: ferdigLaert({ r: 6.0, k: 0.08 }) } } }, { soner: [sone], skygge: false, dagStart, nattStart: '23:00' });
    const ms = oslo(2026, 11, 24, 3, 5);
    return m.maal(sone, ms, { temp: 19 }, { kalk, spot: null, uteTimer: new Array(36).fill(-5), kontekst: {} }).plan.timer;
  };
  // timer[2] er timen 05–06: «min» er kravet når den slutter, «til» temperaturen planen når da.
  const kvart = plan('06:15');
  assert.equal(kvart[2].min, 22, 'kravet kl. 06:15 gjelder alt ved timeskiftet kl. 06');
  assert.ok(kvart[2].til >= 21.7, `planlagt temperatur kl. 06: ${kvart[2].til}`);
  assert.equal(kvart[1].min, 19, 'timen før er urørt');
  assert.equal(plan('06:45')[2].min, 22);
  // Hele timer er som før: kravet stiger kl. 07, og timen 05–06 kan stå på nattemperatur.
  const hel = plan('07:00');
  assert.equal(hel[2].min, 19);
  assert.equal(hel[3].min, 22);
  assert.ok(hel[3].til >= 21.7);
  // Rom som skal være kjølige om natta, får ikke denne forskyvningen: der er sen oppvarming meningen.
  const soverom = plan('06:15', { ...STUE, key: 'soverom', navn: 'Soverom' });
  assert.equal(soverom[2].min, 19);
});

// ----------------------------------------------------------------------
//  Bortemodus
// ----------------------------------------------------------------------
test('soverom i bortemodus varmes i tide til hjemkomsten, som de andre rommene', () => {
  const ms = oslo(2026, 12, 18, 2, 0);                 // natt, huset er tomt
  const hjem = oslo(2026, 12, 18, 16, 0);
  const uteTimer = new Array(36).fill(-5);
  const vedHjemkomst = (sone, kontekst) => {
    const m = new Motor({ modeller: { rom: { [sone.key]: ferdigLaert({ r: 3.0, k: 0.08 }) } } }, { soner: [sone], skygge: false });
    const start = kontekst.borte ? m.bortetemp(sone, uteTimer) : 18;
    const ut = m.maal(sone, ms, { temp: start }, { kalk: null, spot: null, uteTimer, kontekst });
    return ut.plan.timer[Math.round((hjem - kal.timestart(ms)) / TIME) - 1];      // timen som slutter kl. 16
  };
  const borte = { naaMs: ms, borte: true, hjemkomstMs: hjem, personer: {} };
  const soverom = { key: 'soverom', navn: 'Soverom', type: 'panel', prio: 3, nominell: 1.5, profil: 'fellesrom', dag: 21, natt: 18 };
  const stue = { ...soverom, key: 'stue', navn: 'Stue' };
  const s = vedHjemkomst(soverom, borte);
  assert.equal(s.min, 21);
  // Før åpnet «kjølig natt» for varme bare den siste timen, og soverommet sto på 13 °C ved hjemkomst.
  assert.ok(s.til >= 20.8, `soverommet ved hjemkomst: ${s.til} °C`);
  naer(s.til, vedHjemkomst(stue, borte).til, 0.01, 'som stua');
});

test('soverom hjemme er fortsatt kjølig hele natta', () => {
  const sone = { key: 'soverom', navn: 'Soverom', type: 'panel', prio: 3, nominell: 1.5, profil: 'fellesrom', dag: 21, natt: 18 };
  const m = new Motor({ modeller: { rom: { soverom: ferdigLaert({ r: 3.0, k: 0.08 }) } } }, { soner: [sone], skygge: false, dagStart: '06:00', nattStart: '23:00' });
  const ms = oslo(2026, 12, 18, 0, 5);
  const t = m.maal(sone, ms, { temp: 18 }, { kalk: null, spot: null, uteTimer: new Array(36).fill(-5), kontekst: {} }).plan.timer;
  // Timene som slutter kl. 01–05 får ikke varme over nattemperaturen.
  for (let h = 0; h < 5; h++) assert.equal(t[h].maks, 18, `timen som slutter kl. ${h + 1}`);
});

test('bortetemperaturen: et lært rom som ikke rekker opp fra noe lavere, holdes like under dagtemperaturen', () => {
  const m = new Motor({ modeller: { rom: { stue: ferdigLaert({ r: 3.0, k: 0.08 }) } } }, { soner: [STUE], skygge: false });
  const kaldt = new Array(36).fill(-20);
  // I vanlig vintervær velges den laveste temperaturen rommet rekker opp fra.
  assert.equal(m.bortetemp(STUE, new Array(36).fill(0)), 12);
  // I −20 klarer ikke ovnen 22 °C fra noe lavere innen fristen. Før falt kravet da til den faste
  // bortetemperaturen (16 °C) — lavest i nettopp det været rommet har vanskeligst for å komme tilbake.
  const svar = {};
  assert.equal(m.bortetemp(STUE, kaldt, null, svar), 21.5);
  assert.equal(svar.rekkerIkke, true);

  // Slik det ser ut i motoren: kravet, og forklaringen som sier hvorfor.
  const ms = oslo(2026, 12, 18, 12, 0);
  // Det holdes oppe bare når dere snart kommer (se testen under).
  const borte = { naaMs: ms, borte: true, hjemkomstMs: ms + 12 * TIME, personer: {} };
  const ut = m.maal(STUE, ms, { temp: 21.6 }, { kalk: null, spot: null, uteTimer: kaldt, kontekst: borte });
  assert.equal(ut.krav, 21.5);
  assert.ok(ut.mal >= 21.5, 'kravet akkurat nå går foran planen');
  // Forklaringen står der også når planen legger seg over kravet og har sin egen å legge til.
  assert.match(ut.grunn, /^Bortemodus — holdes like under dagtemperaturen: .* rekker ikke rommet å varme seg opp fra noe lavere/);
  // Uten varmeplanen står den alene.
  const utenPlan = new Motor({ modeller: { rom: { stue: ferdigLaert({ r: 3.0, k: 0.08 }) } } }, { soner: [STUE], skygge: false, planAktiv: false });
  const enkel = utenPlan.maal(STUE, ms, { temp: 21.6 }, { kalk: null, spot: null, uteTimer: kaldt, kontekst: borte });
  assert.equal(enkel.krav, 21.5);
  assert.equal(enkel.grunn, 'Bortemodus — holdes like under dagtemperaturen: i kulda som er varslet, rekker ikke rommet å varme seg opp fra noe lavere');
  // I vanlig vær står forklaringen som før.
  const mild = utenPlan.maal(STUE, ms, { temp: 21.6 }, { kalk: null, spot: null, uteTimer: new Array(36).fill(0), kontekst: borte });
  assert.equal(mild.krav, 12);
  assert.match(mild.grunn, /^Bortemodus — laveste temperatur rommet rekker å varme seg opp fra/);
  // Fra planlagt hjemkomst gjelder dagtemperaturen, med sin egen forklaring.
  const hjemme = utenPlan.maal(STUE, ms, { temp: 21.6 }, { kalk: null, spot: null, uteTimer: kaldt, kontekst: { ...borte, hjemkomstMs: ms - TIME } });
  assert.equal(hjemme.krav, 22);
  assert.match(hjemme.grunn, /^Hjemkomst/);
});

test('et rom som varmes sakte, holdes ikke varmt i et tomt hus — bare det siste døgnet før en kjent hjemkomst', () => {
  // Meldt fra et ekte hus: kjøkkenet (gulvvarme som modellen sa varmes svært sakte) ble satt til 25 °C to
  // døgn før noen var ventet, og badet til 12.
  const kjokken = { key: 'kjokken', navn: 'Kjøkken', type: 'gulv', prio: 3, nominell: 2, profil: 'fellesrom', dag: 25, natt: 19 };
  const m = new Motor({ modeller: { rom: { kjokken: ferdigLaert({ r: 1.0, k: 0.04 }) } } }, { soner: [kjokken], skygge: false });
  const ms = oslo(2026, 12, 25, 13, 28);
  const maal = (hjemkomstMs, naa = ms, innst = {}) => m.maal(kjokken, naa, { temp: 24 }, { kalk: null, spot: null, uteTimer: new Array(36).fill(5), kontekst: { naaMs: naa, borte: true, hjemkomstMs, personer: {}, husinnst: innst } });
  const hjem = oslo(2026, 12, 27, 13);

  const lengeTil = maal(hjem);
  assert.equal(lengeTil.krav, 18, 'den faste bortetemperaturen for gulv');
  assert.match(lengeTil.grunn, /^Bortemodus — fast bortetemperatur\. Rommet varmes sakte opp, så oppvarmingen starter 24 timer før hjemkomst/);
  const ukjent = maal(null);
  assert.equal(ukjent.krav, 18);
  assert.match(ukjent.grunn, /sett hjemkomst, så starter oppvarmingen i tide/);
  // Eierens egne innstillinger gjelder: den faste, og aldri under «laveste bortetemperatur».
  assert.equal(maal(null, ms, { borteTempGulv: 16 }).krav, 16);
  assert.equal(maal(null, ms, { borteTempGulv: 16, borteMinTemp: 17 }).krav, 17);

  // Det siste døgnet holdes det varmt, og fra hjemkomst gjelder dagtemperaturen.
  assert.equal(maal(hjem, hjem - 25 * TIME).krav, 18);
  assert.equal(maal(hjem, hjem - 23 * TIME).krav, 23.5, 'det rommet rekker opp fra');
  assert.equal(maal(hjem, hjem + 5 * MIN).krav, 25);
});

test('bortetemperaturen holder seg innenfor grensene: aldri over dagtemperaturen, aldri under gulvet du har satt', () => {
  // Motoren med «Laveste bortetemperatur» satt i innstillingene.
  const med = (borteMinTemp) => new Motor({ modeller: { rom: { stue: ferdigLaert({ r: 3.0, k: 0.08 }) } } }, { soner: [STUE], skygge: false, borteMinTemp });
  const kaldt = new Array(36).fill(-20);
  const mildt = new Array(36).fill(5);
  // «Laveste bortetemperatur» er gulvet, også når rommet rakk opp fra noe lavere.
  assert.equal(med(17).bortetemp(STUE, mildt), 17);
  // Ligger gulvet over «dagtemperaturen minus en halv», gjelder gulvet …
  assert.equal(med(21.8).bortetemp(STUE, kaldt), 21.8);
  // … men aldri over dagtemperaturen. Før ga et gulv på eller over dagtemperaturen 16 °C.
  assert.equal(med(25).bortetemp(STUE, kaldt), 22);
  assert.equal(med(22).bortetemp(STUE, mildt), 22);
  // Det samme når innstillingene kommer inn med konteksten, slik de gjør i motoren.
  const m = med(12);
  assert.equal(m.bortetemp(STUE, kaldt, { ...m.i, borteMinTemp: 21.8 }), 21.8);
  // Frostsikringen står: et gulv under 5 °C blir 5.
  assert.equal(med(2).bortetemp(STUE, mildt), 5);
  // Et rom som ikke er lært, får ikke noe anslag: da gjelder den faste bortetemperaturen som før.
  const ulaert = new Motor({}, { soner: [STUE], skygge: false });
  assert.equal(ulaert.bortetemp(STUE, kaldt), null);
  const ms = oslo(2026, 12, 18, 12, 0);
  const ut = ulaert.maal(STUE, ms, { temp: 20 }, { kalk: null, spot: null, uteTimer: kaldt, kontekst: { naaMs: ms, borte: true, hjemkomstMs: null, personer: {} } });
  assert.equal(ut.krav, 16);
  assert.equal(ut.grunn, 'Bortemodus');
});

// ----------------------------------------------------------------------
//  Sparerapporten
// ----------------------------------------------------------------------
/** En time i motoren med faste målinger. Gir regnskapet for måneden: {ref_kwh, rom_kwh, …}. */
function timeMedSparing(soner, modeller, ms, maalinger, { ute, sky }) {
  const tilstand = { modeller: { rom: modeller } };
  const m = new Motor(tilstand, { soner, skygge: false, planAktiv: false });
  const kalk = { marginalpris: () => 2, takForIdag: () => null };
  for (let n = 0; n <= 60; n++) {
    const t = ms + n * MIN;
    m.tick({ ms: t, kalk, spot: new Spotpriser(), vaer: flattVaer(t - TIME, ute, sky), uteMaalt: ute, totalW: 2000, timeKwh: 0.5, sted: { lat: LAT, lon: LON }, maalinger });
  }
  return Object.values(tilstand.sparing.mnd)[0];
}

test('sparerapporten: sol som varmer et rom som står på komforttemperatur, er ikke sparing', () => {
  // Stue mot sør, klarvær midt på dagen i mars. Sola alene holder rommet på 22 °C; ovnen står.
  // Appen har ikke senket noe, så det er ingenting spart.
  const modell = ferdigLaert({ r: 2.0, k: 0.05, sol: { sor: 2.0 } });
  const ms = oslo(2026, 3, 20, 12, 0);
  const sol = timeMedSparing([STUE], { stue: modell }, ms, { stue: { temp: 22, settpunkt: 22, effektW: 0, levende: true } }, { ute: 5, sky: 0 });
  // Før ble sola regnet inn i referansen med forsiktig margin, og resten ført som sparing: 0,12 kWh denne timen.
  naer(sol.ref_kwh, 0, 0.02, 'referansen i sol');
  assert.equal(sol.rom_kwh, 0);
  // Uten sol er referansen det som skal til for å holde 22 °C: 0,05 · 17 / 2,0 = 0,425 av 2 kW.
  const skyet = timeMedSparing([STUE], { stue: modell }, ms, { stue: { temp: 22, settpunkt: 22, effektW: 0, levende: true } }, { ute: 5, sky: 100 });
  assert.ok(skyet.ref_kwh > 0.5 && skyet.ref_kwh <= 0.85 + 0.01, `referansen i overskyet vær: ${skyet.ref_kwh}`);
});

test('sparerapporten: et senket naborom gjør ikke referansen for dette rommet større', () => {
  // To rom som utveksler varme. Gangen er senket til 18 °C og ovnen der står; stua holdes på 22.
  // Referansen er huset uten styring: begge rom på sin dagtemperatur, og da går det ingen varme
  // mellom dem. Hvert rom trenger 0,05 · 22 / 2,0 = 0,55 av 2 kW.
  const soner = [STUE, { ...STUE, key: 'gang', navn: 'Gang' }];
  const modeller = { stue: ferdigLaert({ r: 2.0, k: 0.05, kn: 0.1 }), gang: ferdigLaert({ r: 2.0, k: 0.05, kn: 0.1 }) };
  const ms = oslo(2026, 12, 9, 12, 0);
  const a = timeMedSparing(soner, modeller, ms, {
    stue: { temp: 22, settpunkt: 22, effektW: 2000, levende: true },
    gang: { temp: 18, settpunkt: 18, effektW: 0, levende: true },
  }, { ute: 0, sky: 100 });
  // Før ble stuas referanse regnet med gangen på 18 °C (0,75 av 2 kW): det stua taper til den
  // senkede gangen, ble da regnet som noe den ville brukt uansett — og senkingen ført to ganger.
  naer(a.ref_kwh, 2 * 0.55 * 2, 0.03, 'referansen for de to rommene');
  naer(a.rom_kwh, 2.0, 0.01, 'målt forbruk');
});
