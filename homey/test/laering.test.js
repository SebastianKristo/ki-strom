'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Simrom, MIN, LAT, LON } = require('./simhus');
const { Rommodeller, innsikt } = require('../lib/rommodell');
const { solposisjon, solmot } = require('../lib/sol');
const { simuler, simulerTreg, forvarmingMinutter } = require('../lib/termisk');
const { planlegg, settpunktNaa } = require('../lib/varmeplan');
const { Motor } = require('../lib/motor');
const { Vaer } = require('../lib/vaer');
const { Spotpriser } = require('../lib/spotpris');
const { kravVed } = require('../lib/program');

const TIME = 3600000;
const naer = (a, b, slakk, hva = '') => assert.ok(Math.abs(a - b) <= slakk, `${hva} ${a} ≠ ${b} (±${slakk})`);

/** La en vanlig termostat (22 °C dag, 18 °C natt) styre et simulert rom, og la modellen se på. */
function laer(sann, dager, valg = {}) {
  const rom = new Simrom(sann, valg);
  const m = new Rommodeller(valg.tilstand || {});
  let ms = Date.UTC(2026, 10, 1);
  for (let n = 0; n < dager * 1440; n++) {
    ms += MIN;
    if (valg.endring && n === valg.endring.etterDager * 1440) Object.assign(rom.sann, valg.endring.sann);
    const v = Simrom.vaer(ms);
    const time = new Date(ms).getUTCHours();
    const aapen = Boolean(valg.lufting) && time === 7 && new Date(ms).getUTCMinutes() < 20;
    const nabo = valg.nabo ? valg.nabo(ms) : null;
    const s = rom.steg(ms, time >= 5 && time < 22 ? 22 : 18, v, aapen, nabo);
    let temp = rom.maalt();
    if (valg.feilmaalinger && n % 997 === 0) temp += 4;          // en måling helt på jordet i ny og ne
    m.observer('rom', { ms, temp, ute: v.ute, u: valg.utenEffekt ? null : s.u, vind: v.vind, sol: s.sol, aapen, effektKw: s.effektW / 1000, nabo: valg.blind ? null : nabo });
    if (valg.hverDag && n % 1440 === 1439) valg.hverDag((n + 1) / 1440, m.modell('rom'));
  }
  return m;
}

// ----------------------------------------------------------------------
//  Sola
// ----------------------------------------------------------------------
test('sola står der den skal over Oslo, og varmer riktig fasade', () => {
  naer(solposisjon(Date.UTC(2026, 5, 21, 11, 17), LAT, LON).hoyde, 53.5, 0.5, 'sommersolverv');
  naer(solposisjon(Date.UTC(2026, 11, 21, 11, 15), LAT, LON).hoyde, 6.7, 0.5, 'vintersolverv');
  naer(solposisjon(Date.UTC(2026, 11, 21, 11, 15), LAT, LON).asimut, 180, 2, 'sør midt på dagen');
  const morgen = solmot(Date.UTC(2026, 2, 21, 6, 0), LAT, LON, 0);
  assert.ok(morgen.ost > 0.3 && morgen.ost > 4 * morgen.vest, JSON.stringify(morgen));
  const kveld = solmot(Date.UTC(2026, 5, 21, 17, 0), LAT, LON, 0);
  assert.ok(kveld.vest > kveld.ost && kveld.vest > kveld.sor);
  assert.deepEqual(solmot(Date.UTC(2026, 11, 21, 0, 0), LAT, LON, 0), { ost: 0, sor: 0, vest: 0 });
  // Overskyet demper, og uten sted regnes det ikke sol
  assert.ok(solmot(Date.UTC(2026, 5, 21, 11, 0), LAT, LON, 100).sor < 0.4 * solmot(Date.UTC(2026, 5, 21, 11, 0), LAT, LON, 0).sor);
  assert.deepEqual(solmot(Date.UTC(2026, 5, 21, 11, 0), undefined, undefined, 0), { ost: 0, sor: 0, vest: 0 });
});

// ----------------------------------------------------------------------
//  Rommodellen
// ----------------------------------------------------------------------
test('lærer oppvarmingsevne og varmetap på ett døgn, fra en termostat som melder i halve grader', () => {
  const etter = {};
  laer({ r: 3.0, k: 0.10 }, 3, { hverDag: (dag, modell) => { etter[dag] = modell; } });
  assert.equal(etter[1].laert, true);
  naer(etter[1].r, 3.0, 0.3, 'r dag 1');
  naer(etter[1].k, 0.10, 0.012, 'k dag 1');
  naer(etter[3].r, 3.0, 0.12, 'r dag 3');
  naer(etter[3].k, 0.10, 0.005, 'k dag 3');
  // Den forsiktige utgaven er alltid på den sikre siden, og marginen krymper når modellen blir sikker
  assert.ok(etter[1].rSikker < etter[1].r && etter[1].kSikker > etter[1].k);
  assert.ok(etter[1].r - etter[1].rSikker > etter[3].r - etter[3].rSikker);
  assert.ok(etter[3].sikkerhet > 0.9 && etter[3].sikkerhet >= etter[1].sikkerhet);
});

test('lærer vind, hvilken vei vinduene vender, gratisvarme og tapet når det luftes', () => {
  const sann = { r: 2.2, k: 0.07, kv: 0.006, sol: { ost: 0, sor: 1.5, vest: 0.3 }, g: 0.15, d: 0.5, effektKw: 1.2 };
  const m = laer(sann, 21, { lufting: true }).modell('rom');
  naer(m.r, 2.2, 0.15, 'r');
  naer(m.k, 0.07, 0.006, 'k');
  naer(m.kv, 0.006, 0.0015, 'vind');
  naer(m.sol.sor, 1.5, 0.3, 'sol fra sør');
  assert.ok(m.sol.sor > 2.5 * m.sol.vest && m.sol.sor > 5 * m.sol.ost, JSON.stringify(m.sol));
  naer(m.d, 0.5, 0.1, 'lufting');
  const i = innsikt(m, sann.effektKw);
  assert.equal(i.sol_fra, 'sør');
  naer(i.vind_pst_ved_5ms, 43, 12, 'vind i prosent');
  naer(i.tidskonstant_t, 14, 2, 'tidskonstant');
  naer(i.tap_w_per_grad, 1000 * 0.07 * (1.2 / 2.2), 6, 'tap W/°C');
  naer(m.pmaks, 1.2, 0.01, 'ovnens virkelige effekt');
});

test('trege anlegg: finner tregheten i gulvvarme, og lar panelovner være uten', () => {
  const gulv = laer({ r: 1.2, k: 0.04, treghet: 2.5 }, 6).modell('rom');
  assert.equal(gulv.treghet, 2.5);
  naer(gulv.r, 1.2, 0.12, 'r');
  naer(gulv.k, 0.04, 0.004, 'k');
  assert.equal(laer({ r: 3.0, k: 0.10 }, 3).modell('rom').treghet, 0);
});

test('lærer av feil: når rommet endrer seg, oppdages det og læres om på få døgn', () => {
  const forlop = {};
  // Etter ti døgn dobles varmetapet (et vindu byttes mot et dårligere, en dør blir stående åpen mot gangen)
  const m = laer({ r: 3.0, k: 0.08 }, 14, { endring: { etterDager: 10, sann: { k: 0.14 } }, hverDag: (dag, modell) => { forlop[dag] = modell; } });
  naer(forlop[10].k, 0.08, 0.006, 'før endringen');
  assert.equal(forlop[10].omlaeringer, 0);
  assert.ok(m.modell('rom').omlaeringer >= 1, 'endringen skal oppdages');
  naer(forlop[12].k, 0.14, 0.02, 'to døgn etter');
  naer(forlop[14].k, 0.14, 0.01, 'fire døgn etter');
});

test('tåler dårlige data: enkeltmålinger på jordet ødelegger ikke modellen', () => {
  const m = laer({ r: 3.0, k: 0.10 }, 6, { feilmaalinger: true }).modell('rom');
  naer(m.r, 3.0, 0.35, 'r');
  naer(m.k, 0.10, 0.015, 'k');
  assert.equal(m.laert, true);
});

test('uten kjent pådrag læres ingenting, og hull i målingene bryter vinduet', () => {
  const m = laer({ r: 3.0, k: 0.10 }, 2, { utenEffekt: true });
  assert.equal(m.modell('rom').n, 0);
  assert.equal(m.modell('rom').laert, false);
  const hull = new Rommodeller({});
  for (let n = 0; n < 40; n++) hull.observer('rom', { ms: n * 20 * MIN, temp: 20 - n * 0.2, ute: 0, u: 0 });      // måling hvert 20. minutt
  assert.equal(hull.modell('rom').n, 0);
});

test('det forrige læringssystemet er utgangspunkt for rom som alt var lært', () => {
  const m = new Rommodeller({}, { soner: { stue: { k: 0.05, rate_max: 2.0, n: 30 } } });
  naer(m.modell('stue').k, 0.05, 1e-9);
  naer(m.modell('stue').r, 2.0, 1e-9);
  assert.equal(m.modell('stue').laert, false);       // men det må bekreftes av nye målinger
  m.glem('stue');
  assert.equal(m.modell('stue').n, 0);
});

// ----------------------------------------------------------------------
//  Planleggeren med vind, sol og treghet
// ----------------------------------------------------------------------
test('vind og sol flytter varmebehovet, og tregheten forsinker oppvarmingen', () => {
  const modell = { r: 2.0, k: 0.05 };
  const stille = forvarmingMinutter(modell, 18, 22, -5);
  const vind = forvarmingMinutter(modell, 18, 22, -5, { k: 0.05 + 0.004 * 5, gevinst: 0 });
  // I storm klarer ikke ovnen spranget i det hele tatt
  assert.equal(forvarmingMinutter(modell, 18, 22, -5, { k: 0.05 + 0.004 * 10, gevinst: 0 }), null);
  const sol = forvarmingMinutter(modell, 18, 22, -5, { k: 0.05, gevinst: 0.8 });
  assert.ok(vind > stille * 1.3 && sol < stille * 0.75, `${stille} ${vind} ${sol}`);
  assert.equal(forvarmingMinutter({ ...modell, treghet: 2.5 }, 18, 22, -5), stille + 150);
  // Tregt anlegg: etter én time med fullt pådrag fra kaldt gulv har lite av varmen nådd rommet
  const rask = simuler(20, 0, 1, modell);
  const treg = simulerTreg(20, 0, 1, 0, { ...modell, treghet: 2.5 });
  assert.ok(treg.T < rask - 0.8 && treg.ueff > 0.3 && treg.ueff < 0.35, JSON.stringify(treg));
  // Med varmt gulv (ueff = 1) er de like
  naer(simulerTreg(20, 0, 1, 1, { ...modell, treghet: 2.5 }).T, rask, 1e-9);
});

test('planen for et tregt rom starter i tide, og lar seg ikke lure av små endringer per time', () => {
  // 0,6 °C/t netto ved fullt pådrag: avrunding til nærmeste kvarte grad ville sett ut som stillstand
  const modell = { r: 1.3, k: 0.028, treghet: 2.5 };
  const timer = Array.from({ length: 24 }, (_, h) => ({ ute: -5, pris: 1, min: h >= 9 ? 22 : 18, maks: 23 }));
  const plan = planlegg({ start: 19, modell, effektKw: 1, timer, ueff: 0 });
  assert.ok(plan.timer[9].til >= 21.6, `ved kravet: ${plan.timer[9].til}`);
  assert.ok(plan.timer.slice(0, 9).filter((t) => t.u >= 0.75).length >= 6, 'må varme det meste av natta');
  // Planen vil varme: settpunktet må ligge over der rommet er, ellers slår termostaten av
  const kald = planlegg({ start: 20.4, modell: { r: 0.6, k: 0.03 }, effektKw: 1, timer: [{ ute: -10, pris: 1, min: 22, maks: 23 }] });
  assert.equal(kald.timer[0].u, 1);
  assert.ok(kald.timer[0].til < 20.4, 'modellen tror rommet faller selv med ovnen på');
  assert.ok(settpunktNaa(kald) >= 22);
});

// ----------------------------------------------------------------------
//  Hele motoren mot et simulert hus
// ----------------------------------------------------------------------
/** Motoren (eller en vanlig termostat med samme program) styrer et simulert rom i noen døgn. */
function lukketSloyfe({ sann, type, dager, styrt }) {
  const start = kal.osloTilUtc(2026, 11, 2, 0);
  const sone = { key: 'rom', navn: 'Rom', type, prio: 3, nominell: sann.effektKw, profil: 'fellesrom', dag: 22, natt: 18 };
  const innst = { soner: [sone], skygge: false, dagStart: '06:00', nattStart: '23:00' };
  const m = new Motor({}, innst);
  const rom = new Simrom(sann, { start: 21 });
  const spot = new Spotpriser();
  const pris = (ms) => { const h = kal.osloDeler(ms).time; return (h >= 7 && h < 10) || (h >= 17 && h < 21) ? 2.2 : h < 5 ? 0.3 : 0.9; };
  for (let h = 0; h < (dager + 3) * 24; h++) spot.leggTil([{ start: start + h * TIME, slutt: start + (h + 1) * TIME, pris: pris(start + h * TIME) }]);
  const kalk = { takForIdag: () => null, marginalpris: (ms, s) => s.snitt(ms, ms + TIME) + 0.5 };
  let sp = 22; let ms = start; let kroner = 0; let forKaldt = 0; let verst = 0; let sistKwh = 0;
  for (let n = 0; n < dager * 1440; n++) {
    ms += MIN;
    const v = Simrom.vaer(ms);
    const krav = kravVed(sone, ms, innst).min;
    if (!styrt) sp = krav;
    const s = rom.steg(ms, sp, v);
    kroner += (rom.kwh - sistKwh) * kalk.marginalpris(kal.timestart(ms), spot);
    sistKwh = rom.kwh;
    if (styrt) {
      // Varselet er ikke fasit: det bommer litt, mer jo lenger fram
      const punkter = Array.from({ length: 50 }, (_, h) => { const x = Simrom.vaer(ms + (h - 1) * TIME); return { ms: ms + (h - 1) * TIME, temp: x.ute + (h > 1 ? 0.8 * Math.sin(h) : 0), vind: x.vind, sky: x.sky }; });
      const b = m.tick({
        ms, kalk, spot, vaer: new Vaer(punkter, ms), uteMaalt: v.ute, totalW: 600 + s.effektW, timeKwh: 0.5, sted: { lat: LAT, lon: LON },
        maalinger: { rom: { temp: rom.maalt(), settpunkt: sp, effektW: s.effektW, levende: true } },
      });
      if (b.soner[0].settpunkt !== null) sp = b.soner[0].settpunkt;
    }
    // Første døgn er innkjøring; komforten måles på dagtid etterpå
    if (n >= 1440 && krav >= 22) { if (rom.T < krav - 0.7) forKaldt += 1; verst = Math.max(verst, krav - rom.T); }
  }
  return { kroner, forKaldt, verst, modell: styrt ? m.modeller.modell('rom') : null, treff: m.t.treff.rom };
}

test('panelovn i lukket sløyfe: varmt til morgenen hver dag, og billigere enn en vanlig termostat', () => {
  const sann = { r: 4.0, k: 0.08, kv: 0.003, sol: { ost: 0, sor: 1.0, vest: 0.2 }, g: 0.1, effektKw: 1.5 };
  const ki = lukketSloyfe({ sann, type: 'panel', dager: 5, styrt: true });
  const vanlig = lukketSloyfe({ sann, type: 'panel', dager: 5, styrt: false });
  assert.equal(ki.forKaldt, 0, `minutter for kaldt: ${ki.forKaldt}, verst ${ki.verst.toFixed(2)}`);
  assert.ok(vanlig.forKaldt > 200, 'en termostat uten forvarming er kald hver morgen');
  assert.ok(ki.kroner < vanlig.kroner, `${ki.kroner.toFixed(1)} mot ${vanlig.kroner.toFixed(1)}`);
  assert.equal(ki.modell.laert, true);
  naer(ki.modell.r, 4.0, 0.4, 'r');
  naer(ki.modell.k, 0.08, 0.01, 'k');
  assert.equal(ki.treff.sene, 0);
});

test('gulvvarme i lukket sløyfe: tregheten læres, rommet er varmt i tide, og det koster klart mindre', () => {
  const sann = { r: 1.6, k: 0.03, treghet: 2.5, effektKw: 1.0 };
  const ki = lukketSloyfe({ sann, type: 'gulv', dager: 5, styrt: true });
  const vanlig = lukketSloyfe({ sann, type: 'gulv', dager: 5, styrt: false });
  assert.ok(ki.forKaldt <= 90 && ki.verst < 1.5, `minutter for kaldt: ${ki.forKaldt}, verst ${ki.verst.toFixed(2)}`);
  assert.ok(vanlig.forKaldt > 1000, `vanlig: ${vanlig.forKaldt}`);
  assert.ok(ki.kroner < 0.92 * vanlig.kroner, `${ki.kroner.toFixed(1)} mot ${vanlig.kroner.toFixed(1)}`);
  assert.equal(ki.modell.treghet, 2.5);
});

test('et rom er ikke lært før tallene er til å stole på, og teksten sier hvorfor', () => {
  const { innsiktTekst, ferdigLaert } = require('../lib/rommodell');
  // Lært og sikkert
  const god = new Rommodeller({ rom: { r: ferdigLaert({ r: 2.0, k: 0.05 }) } }).modell('r');
  assert.equal(god.laert, true);
  assert.match(innsiktTekst(god, 1), /^Lært \(\d+ % sikker\)/);
  // Varmetapet klemt mot nedre grense (tidskonstant 200 timer): modellen har ikke funnet rommet
  const klemt = new Rommodeller({ rom: { r: ferdigLaert({ r: 1.43, k: 0.005 }) } }).modell('r');
  assert.deepEqual([klemt.laert, klemt.mangler], [false, 'usikker']);
  assert.match(innsiktTekst(klemt, 1), /for usikre til å planlegge etter/);
  // Mange vinduer, men stor usikkerhet (etter gjentatt omlæring)
  const tilstand = ferdigLaert({ r: 1.4, k: 0.05 });
  for (const k of tilstand.kand) { k.P[0] = 4; k.P[Math.sqrt(k.P.length) + 1] = 0.64; }
  tilstand.s2 = 0.5;
  const usikker = new Rommodeller({ rom: { r: tilstand } }).modell('r');
  assert.equal(usikker.laert, false);
  assert.ok(usikker.sikkerhet < 0.3);
  // Bare sett rommet kjøle seg ned, aldri ovnen varme
  const ensidig = new Rommodeller({ rom: { r: { ...ferdigLaert({ r: 2.0, k: 0.05 }), n: 537, nVarm: 1 } } }).modell('r');
  assert.equal(ensidig.mangler, 'ensidig');
  assert.match(innsiktTekst(ensidig, 1), /537 målevinduer, men har nesten ikke sett ovnen varme/);
  // Treffer for dårlig
  const bommer = new Rommodeller({ rom: { r: { ...ferdigLaert({ r: 2.0, k: 0.05 }), s2: 1.2 } } }).modell('r');
  assert.equal(bommer.mangler, 'bommer');
  assert.match(innsiktTekst(bommer, 1), /varme appen ikke ser/);
  // For få vinduer: som før
  assert.match(innsiktTekst(new Rommodeller({ rom: { r: { ...ferdigLaert({ r: 2.0, k: 0.05 }), n: 5 } } }).modell('r'), 1), /5 av 12 målevinduer/);
});

// ----------------------------------------------------------------------
//  Naborom, døgnprofil og treff tre timer fram
// ----------------------------------------------------------------------
test('varme fra naborom læres, og modellen treffer bedre tre timer fram enn uten', () => {
  // Rommet får mye varme fra resten av huset, som er varmt om dagen og kjølig om natta.
  const sann = { r: 2.2, k: 0.03, kn: 0.12 };
  const nabo = (ms) => 21 + 3 * Math.sin((2 * Math.PI * (ms / TIME - 15)) / 24);
  const med = laer(sann, 10, { nabo, opplosning: 0.1 }).modell('rom');
  const uten = laer(sann, 10, { nabo, opplosning: 0.1, blind: true }).modell('rom');
  naer(med.kn, 0.12, 0.04, 'kn');
  naer(med.k, 0.03, 0.02, 'k');
  assert.ok(med.feil3 !== null && med.feil3 < 0.6, `feil3 med: ${med.feil3}`);
  assert.ok(med.feil3 < uten.feil3 * 0.8, `med ${med.feil3}, uten ${uten.feil3}`);
  assert.equal(med.laert, true, med.mangler);
});

test('gratisvarme som følger døgnet læres per tidsrom', () => {
  // Kveldene er varme (folk, matlaging), nettene uten tilskudd.
  const m = laer({ r: 2.2, k: 0.06, blokk: [0, 0, 0.1, 0.7] }, 12, { opplosning: 0.1 }).modell('rom');
  assert.ok(m.blokk[3] > 0.35 && m.blokk[3] > m.blokk[1] + 0.25, JSON.stringify(m.blokk));
  naer(m.r, 2.2, 0.5, 'r');
  assert.equal(m.laert, true, m.mangler);
});

test('et vanlig rom dømmes som lært på treffet tre timer fram, også med grov termostat', () => {
  const m = laer({ r: 2.0, k: 0.05 }, 6).modell('rom');
  assert.ok(m.feil3 !== null && m.feil3 < 0.6, `feil3: ${m.feil3}`);
  assert.equal(m.laert, true);
});

test('det rommet har lært i forrige versjon av modellen, beholdes', () => {
  const { VERSJON } = require('../lib/rommodell');
  const ny = laer({ r: 2.0, k: 0.05 }, 4);
  // Lag tilstanden slik versjon 2 lagret den: åtte ledd.
  const gammel = JSON.parse(JSON.stringify(ny.m.rom.rom));
  gammel.v = 2;
  for (const k of gammel.kand) {
    const P = [];
    for (let i = 0; i < 8; i++) for (let j = 0; j < 8; j++) P.push(k.P[i * 12 + j]);
    k.P = P; k.th = k.th.slice(0, 8);
  }
  const m = new Rommodeller({ rom: { rom: gammel }, vindu: { rom: { sum: {} } } });
  const etter = m.modell('rom');
  assert.equal(m.m.rom.rom.v, VERSJON);
  naer(etter.r, ny.modell('rom').r, 0.001);
  naer(etter.k, ny.modell('rom').k, 0.0001);
  assert.equal(etter.n, ny.modell('rom').n);
  assert.deepEqual([etter.kn, etter.blokk], [0, [0, 0, 0, 0]]);
  // Et fast tap som lå i «annet» med varmetapet på nedre grense, flyttes til varmetapet
  const klemt = JSON.parse(JSON.stringify(gammel));
  klemt.v = 3;
  for (const k of klemt.kand) { k.th[1] = 0.03; k.th[6] = -0.5; }
  klemt.siste = [{ diff: 22 }, { diff: 22 }];
  const flyttet = new Rommodeller({ rom: { rom: klemt } }).modell('rom');
  naer(flyttet.g, -0.1, 1e-9);
  naer(flyttet.k, 0.003 + 0.4 / 22, 0.0002);
  naer(flyttet.k * 22 - flyttet.g, 0.003 * 22 + 0.5, 0.001, 'samme tap ved 22 °C forskjell');
  // … og den lærer videre uten å snuble
  m.observer('rom', { ms: 1e12, temp: 20, ute: 0, u: 0, nabo: 21 });
  m.observer('rom', { ms: 1e12 + 60000, temp: 20, ute: 0, u: 0, nabo: 21 });
});

test('føler i selve ovnen: spranget når ovnen slår inn og ut læres, og forstyrrer ikke resten', () => {
  const m = laer({ r: 2.2, k: 0.05, foler: 3 }, 6, { opplosning: 0.1 }).modell('rom');
  naer(m.foler, 3, 0.8, 'føler');
  naer(m.r, 2.2, 0.5, 'r');
  naer(m.k, 0.05, 0.012, 'k');
  assert.equal(m.laert, true, m.mangler);
  // Et rom uten slik føler får ikke noe påstått
  assert.ok(laer({ r: 2.2, k: 0.05 }, 6, { opplosning: 0.1 }).modell('rom').foler < 0.3);
});

test('treffer modellen godt tre timer fram, er rommet lært selv om varmetapet er lite', () => {
  const { ferdigLaert } = require('../lib/rommodell');
  // Tungt rom med gulvvarme: varmetapet ligger nær nedre grense
  const tungt = { ...ferdigLaert({ r: 0.53, k: 0.004, treghet: 0.75 }), f3: 0.47 ** 2, n3: 40 };
  const m = new Rommodeller({ rom: { r: tungt } }).modell('r');
  assert.deepEqual([m.laert, m.mangler], [true, null]);
  assert.ok(m.sikkerhet >= 0.5, `sikkerhet ${m.sikkerhet}`);
  // Uten dokumentert treff er det samme rommet fortsatt usikkert
  assert.equal(new Rommodeller({ rom: { r: { ...tungt, n3: 2 } } }).modell('r').mangler, 'usikker');
  assert.equal(new Rommodeller({ rom: { r: { ...tungt, f3: 0.8 ** 2 } } }).modell('r').mangler, 'usikker');
});
