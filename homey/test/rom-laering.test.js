'use strict';

/**
 * Det rommodellen ikke skal lære av — og det den skal.
 *
 *  - En termostat som ikke svarer, gir ikke målinger.
 *  - Én måling på jordet er ikke ovnens effekt, og et anslag som står for høyt, må kunne falle.
 *  - Varmen i et gulv forsvinner ikke av at pådraget er ukjent en stund.
 *  - En kveld med fyr i peisen er ikke et nytt rom. Et rom som virkelig endrer seg, er det.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Simrom, MIN } = require('./simhus');
const { Rommodeller } = require('../lib/rommodell');
const { Motor } = require('../lib/motor');
const { Vaer } = require('../lib/vaer');
const { Spotpriser } = require('../lib/spotpris');

const TIME = 3600000;
const DOGN = 1440;
const naer = (a, b, slakk, hva = '') => assert.ok(Math.abs(a - b) <= slakk, `${hva} ${a} ≠ ${b} (±${slakk})`);
const kopi = (v) => JSON.parse(JSON.stringify(v));

/**
 * Et simulert rom med vanlig termostat (22 om dagen, 18 om natta), minutt for minutt, mens
 * modellen ser på. `valg.hvert(n, ms, sim)` kalles før hvert minutt og kan endre rommet;
 * `valg.maaling(o, n, s)` kan endre det modellen får se (null: ingen måling det minuttet).
 */
function kjor(sim, m, fraMs, fraN, minutter, valg = {}) {
  let ms = fraMs;
  for (let n = fraN; n < fraN + minutter; n++) {
    ms += MIN;
    if (valg.hvert) valg.hvert(n, ms, sim);
    const v = Simrom.vaer(ms);
    const time = new Date(ms).getUTCHours();
    const settpunkt = time >= 5 && time < 22 ? 22 : 18;
    const s = sim.steg(ms, settpunkt, v);
    if (valg.ekstra) sim.T += valg.ekstra(n) / 60;              // varme modellen ikke ser (°C/t)
    let o = { ms, temp: sim.maalt(), ute: v.ute, u: s.u, vind: v.vind, sol: s.sol, effektKw: s.effektW / 1000, settpunkt };
    if (valg.maaling) o = valg.maaling(o, n, s);
    if (o) m.observer('rom', o);
  }
  return ms;
}

const START = Date.UTC(2026, 10, 1);

// ----------------------------------------------------------------------
//  En termostat som ikke svarer
// ----------------------------------------------------------------------
test('en termostat som ikke svarer, læres det ikke av — og tiden uten svar regnes ikke inn etterpå', () => {
  const sann = { r: 3.0, k: 0.08, effektKw: 1.5 };
  const sone = { key: 'rom', navn: 'Rom', type: 'panel', prio: 3, nominell: sann.effektKw, profil: 'fellesrom', dag: 22, natt: 18 };
  // Rommet er lært fra før: tre døgn med vanlig termostat.
  const sim = new Simrom(sann, { start: 21 });
  const laert = new Rommodeller({});
  const start = kjor(sim, laert, kal.osloTilUtc(2026, 11, 2, 0), 0, 3 * DOGN);
  const tilstand = { modeller: kopi(laert.m) };
  delete tilstand.modeller.vindu.rom;
  const m = new Motor(tilstand, { soner: [sone], skygge: false, dagStart: '06:00', nattStart: '23:00', planTimer: 12 });
  let sp = 22;
  let ms = start;
  let sist = null;
  const hendelser = [];
  const minutt = (svarer) => {
    ms += MIN;
    const v = Simrom.vaer(ms);
    const s = sim.steg(ms, sp, v);
    // Mens termostaten er borte, står det den sist meldte — slik Homey viser en enhet som har falt ut.
    if (svarer) sist = { temp: sim.maalt(), settpunkt: sp, effektW: s.effektW };
    const b = m.tick({
      ms, kalk: null, spot: new Spotpriser(), uteMaalt: v.ute, totalW: 600 + s.effektW, timeKwh: 0.5,
      vaer: new Vaer(Array.from({ length: 30 }, (_, t) => ({ ms: ms + (t - 1) * TIME, temp: Simrom.vaer(ms + (t - 1) * TIME).ute })), ms),
      maalinger: { rom: { ...sist, levende: svarer } },
    });
    if (svarer && b.soner[0].settpunkt !== null) sp = b.soner[0].settpunkt;
    hendelser.push(...b.hendelser.map((x) => x.type));
  };
  for (let n = 0; n < 3 * 60; n++) minutt(true);
  const foer = m.modeller.modell('rom');
  assert.equal(foer.laert, true);
  naer(foer.r, 3.0, 0.2, 'r før'); naer(foer.k, 0.08, 0.008, 'k før');

  // Tolv timer uten svar. Rommet lever videre; tallene står stille.
  for (let n = 0; n < 12 * 60; n++) minutt(false);
  const under = m.modeller.modell('rom');
  assert.equal(under.n, foer.n, 'ingen målevinduer skal lukkes mens termostaten er borte');
  assert.equal(tilstand.modeller.vindu.rom, undefined, 'det påbegynte vinduet skal være forkastet');
  assert.deepEqual([under.r, under.k, under.g], [foer.r, foer.k, foer.g]);

  // Tilbake igjen: temperaturen har flyttet seg mens vi ikke så. Det spranget er ikke noe ovnen
  // gjorde på ett minutt, og skal ikke inn i et vindu.
  for (let n = 0; n < 6 * 60; n++) minutt(true);
  const etter = m.modeller.modell('rom');
  assert.ok(etter.n > foer.n, 'læringen fortsetter når termostaten svarer igjen');
  naer(etter.r, foer.r, 0.15, 'r etter'); naer(etter.k, foer.k, 0.006, 'k etter');
  assert.equal(etter.laert, true);
  assert.equal(etter.omlaeringer, 0);
  assert.ok(!hendelser.includes('laerer_om'));
});

// ----------------------------------------------------------------------
//  Ovnens effekt
// ----------------------------------------------------------------------
test('én måling på jordet blir ikke ovnens effekt', () => {
  const sim = new Simrom({ r: 3.0, k: 0.08, effektKw: 1.5 });
  const tilstand = {};
  const m = new Rommodeller(tilstand);
  // Døgn tre, mens ovnen går: måleren viser 3000 W i ett minutt (innkobling, noe annet i samme kontakt).
  let topp = null;
  const ms = kjor(sim, m, START, 0, 4 * DOGN, { maaling: (o, n) => {
    if (topp === null && n > 2 * DOGN + 420 && o.effektKw > 1) { topp = n; return { ...o, effektKw: 3.0, u: 3.0 / m.modell('rom').pmaks }; }
    if (topp !== null && n === topp + 1) naer(m.modell('rom').pmaks, 1.5, 0.05, 'rett etter toppen');
    return o;
  } });
  assert.ok(topp !== null);
  naer(m.modell('rom').pmaks, 1.5, 0.05, 'effekten');
  naer(m.modell('rom').r, 3.0, 0.2, 'r');
  assert.ok(ms > START);
});

test('et anslag for ovnens effekt som står for høyt, faller — og modellen spår det samme som før', () => {
  // Fem døgn med en ovn på 1,5 kW. Så gjøres tilstanden om til slik en eldre versjon ville hatt den
  // etter én topp på 2,5 kW: effekten sto på 2,5 for godt, pådraget ble regnet som andel av 2,5,
  // og r (oppvarmingen ved «fullt» pådrag) ble lært tilsvarende for høy.
  const sim = new Simrom({ r: 3.0, k: 0.08, effektKw: 1.5 });
  const tilstand = {};
  let m = new Rommodeller(tilstand);
  let ms = kjor(sim, m, START, 0, 5 * DOGN);
  naer(m.modell('rom').r, 3.0, 0.15, 'r etter fem døgn');
  const rom = tilstand.rom.rom;
  const c = 2.5 / rom.pmaks;
  rom.pmaks = 2.5;
  delete rom.pd;
  for (const k of rom.kand) { k.th[0] *= c; k.th[12] *= c; k.ueff /= c; }
  delete tilstand.vindu.rom;
  m = new Rommodeller(kopi(tilstand));
  const gammel = m.modell('rom');
  naer(gammel.r, 5.0, 0.3, 'r slik den gamle versjonen lærte den');
  assert.equal(gammel.pmaks, 2.5);

  // Dagen etter gjelder fortsatt 2,5: ett døgn er for lite til å si at ovnen er svakere.
  ms = kjor(sim, m, ms, 5 * DOGN, DOGN);
  assert.equal(m.modell('rom').pmaks, 2.5);
  // Etter en uke med varme er de gamle døgnene ute, og effekten er det ovnen faktisk trekker.
  const perKw = [];
  for (let d = 0; d < 7; d++) {
    ms = kjor(sim, m, ms, (6 + d) * DOGN, DOGN);
    const x = m.modell('rom');
    perKw.push(x.r / x.pmaks);
  }
  const ny = m.modell('rom');
  naer(ny.pmaks, 1.5, 0.05, 'effekten etter en uke');
  naer(ny.r, 3.0, 0.2, 'r etter en uke');
  // Oppvarmingen per kW er den samme hele veien: det er bare «full effekt» som har fått ny verdi.
  for (const v of perKw) naer(v, 2.0, 0.15, 'r per kW');
  assert.equal(ny.laert, true);
  assert.equal(ny.omlaeringer, 0, 'et nytt anslag for effekten er ikke et nytt rom');

  // Byttes ovnen til en svakere, følger anslaget etter på samme måte.
  sim.sann.effektKw = 1.0; sim.sann.r = 2.0;
  for (let d = 0; d < 8; d++) ms = kjor(sim, m, ms, (13 + d) * DOGN, DOGN);
  naer(m.modell('rom').pmaks, 1.0, 0.04, 'effekten etter bytte av ovn');
});

// ----------------------------------------------------------------------
//  Trege rom uten effektmåling
// ----------------------------------------------------------------------
/** Uten effektmåling vet vi bare hva ovnen gjør når rommet er tydelig under eller over settpunktet. */
const utenEffekt = (o) => ({ ...o, effektKw: null, u: o.settpunkt - o.temp >= 0.6 ? 1 : o.settpunkt - o.temp <= -0.6 ? 0 : null });

test('gulvvarme uten effektmåling: varmen i gulvet blir ikke borte mens pådraget er ukjent', () => {
  const sim = new Simrom({ r: 1.6, k: 0.03, treghet: 2.5 });
  const m = new Rommodeller({});
  kjor(sim, m, START, 0, 14 * DOGN, { maaling: utenEffekt });
  const x = m.modell('rom');
  // Før ble gulvet regnet som kaldt (eller gjennomvarmt) hver gang pådraget ble kjent igjen, og
  // modellen lærte en ovn på to tredeler av styrken og et varmetap på to tredeler av det virkelige.
  naer(x.r, 1.6, 0.2, 'r');
  naer(x.k, 0.03, 0.005, 'k');
  assert.equal(x.treghet, 2.5);
  assert.equal(x.laert, true);
});

test('det trege pådraget følger med gjennom tiden pådraget er ukjent, og begynner forfra etter et hull', () => {
  const tilstand = {};
  const m = new Rommodeller(tilstand);
  const treg = () => tilstand.rom.rom.kand[2].ueff;           // kandidaten med 2,5 timers treghet
  let ms = START;
  const obs = (minutter, temp, u, settpunkt = 22) => { for (let n = 0; n < minutter; n++) { ms += MIN; m.observer('rom', { ms, temp, ute: 0, u, settpunkt }); } };
  // To timer med full varme (rommet er kaldt): gulvet er varmt.
  obs(120, 20, 1);
  naer(treg(), 1, 1e-9, 'etter to timer med varme');
  // Fire timer på settpunktet, pådraget ukjent. Termostaten holder temperaturen: pådraget er det
  // modellen mener skal til (startmodellen: 0,08 · 22 / 2,8 ≈ 0,63), og gulvet går dit — langsomt.
  obs(240, 22, null);
  const holder = 0.08 * 22 / 2.8;
  naer(treg(), holder + (1 - holder) * Math.exp(-4 / 2.5), 0.02, 'etter fire timer på settpunktet');
  assert.equal(tilstand.vindu.rom, undefined, 'det læres ingenting mens pådraget er ukjent');
  assert.equal(m.modell('rom').n, 0);
  // Over settpunktet står termostaten av: gulvet kjølner.
  const foer = treg();
  obs(150, 22.5, null);
  naer(treg(), foer * Math.exp(-2.5 / 2.5), 0.02, 'etter to og en halv time over settpunktet');
  // Under settpunktet står den på.
  const lav = treg();
  obs(60, 21.5, null);
  naer(treg(), 1 + (lav - 1) * Math.exp(-1 / 2.5), 0.02, 'etter en time under settpunktet');
  // Pådraget blir kjent igjen (rommet er senket, ovnen står): vinduet begynner med gulvet slik det er.
  const varmt = treg();
  obs(1, 22, 0, 18);
  naer(treg(), varmt, 1e-9, 'første måling med kjent pådrag');
  obs(30, 22, 0, 18);
  naer(treg(), varmt * Math.exp(-0.5 / 2.5), 0.02, 'en halv time senere');
  // Etter et hull i målingene vet vi ikke hva ovnen har gjort: da begynner det forfra, som før.
  ms += 3 * TIME;
  obs(1, 21, 0, 18);
  assert.equal(treg(), 0);
  // … og uten kjent pådrag etter et hull er holdepådraget det beste anslaget.
  ms += 3 * TIME;
  obs(1, 22, null);
  naer(treg(), holder, 0.01, 'ukjent pådrag etter et hull');
});

// ----------------------------------------------------------------------
//  Forbigående avvik og varige endringer
// ----------------------------------------------------------------------
const peiskveld = (n) => (n >= 10 * DOGN + 18 * 60 && n < 10 * DOGN + 21 * 60 ? 1.5 : 0);

test('en kveld med fyr i peisen er ikke et nytt rom: ingenting læres på nytt, og omregningen har alle vinduene', () => {
  const sim = new Simrom({ r: 3.0, k: 0.08 });
  const tilstand = {};
  const h = {};
  const m = new Rommodeller(tilstand, null, h);
  let ms = kjor(sim, m, START, 0, 10 * DOGN + 18 * 60, { ekstra: peiskveld });
  const foer = m.modell('rom');
  assert.equal(foer.laert, true);
  // Peisen brenner fra 18 til 21 og varmer rommet 1,5 °C i timen — varme modellen ikke ser.
  ms = kjor(sim, m, ms, 10 * DOGN + 18 * 60, 3 * 60, { ekstra: peiskveld });
  const rom = tilstand.rom.rom;
  assert.equal(rom.omlaeringer, 0, 'ikke lært på nytt mens peisen brenner');
  assert.ok(rom.avvik && rom.skygge, 'men modellen har merket at den bommer, og følger med');
  // Dagen etter er alt som før.
  ms = kjor(sim, m, ms, 10 * DOGN + 21 * 60, 27 * 60, { ekstra: peiskveld });
  assert.equal(rom.omlaeringer, 0, 'ikke lært på nytt dagen etter');
  assert.equal(rom.omlaertMs, undefined);
  assert.equal(rom.avvik, undefined);
  assert.equal(rom.skygge, undefined);
  const etter = m.modell('rom');
  naer(etter.r, foer.r, 0.15, 'r'); naer(etter.k, foer.k, 0.008, 'k');
  // Den nattlige omregningen regner på alle vinduene — ikke bare de få etter peiskvelden.
  const svar = m.regnOm('rom', ms);
  assert.ok(svar && !svar.avvist, JSON.stringify(svar));
  assert.ok(svar.rader >= 300, `vinduer i omregningen: ${svar.rader}`);
  naer(m.modell('rom').r, 3.0, 0.15, 'r etter omregning'); naer(m.modell('rom').k, 0.08, 0.006, 'k etter omregning');
});

test('et rom som virkelig endrer seg, læres på nytt — når bommen har vart et halvt døgn', () => {
  // Etter ti døgn øker varmetapet fra 0,08 til 0,14 (en dør blir stående åpen mot en kald gang).
  const endring = (n, ms, sim) => { if (n === 10 * DOGN) sim.sann.k = 0.14; };
  const lop = (omstart) => {
    const sim = new Simrom({ r: 3.0, k: 0.08 });
    const tilstand = {};
    const h = {};
    let m = new Rommodeller(tilstand, null, h);
    let ms = kjor(sim, m, START, 0, 10 * DOGN + 6 * 60, { hvert: endring });
    const rom = () => m.m.rom.rom;
    // Seks timer etter: modellen bommer, men det er for tidlig å si at rommet er et annet.
    assert.equal(rom().omlaeringer, 0);
    assert.ok(rom().avvik && rom().skygge, 'avviket følges');
    assert.ok(rom().avvik.ms - (START + 10 * DOGN * MIN) < 3 * TIME, 'avviket begynte kort tid etter endringen');
    const begynte = rom().avvik.ms;
    // Midt i avviket startes appen på nytt: det som følges, ligger i den lagrede tilstanden.
    if (omstart) m = new Rommodeller(kopi(tilstand), null, kopi(h));
    ms = kjor(sim, m, ms, 10 * DOGN + 6 * 60, 18 * 60, { hvert: endring });
    assert.equal(rom().omlaeringer, 1, 'lært på nytt innen et døgn');
    assert.equal(rom().omlaertMs, begynte, 'vinduene fra avviket begynte, er det nye rommet');
    assert.equal(rom().avvik, undefined);
    assert.equal(rom().skygge, undefined);
    ms = kjor(sim, m, ms, 11 * DOGN, 5 * DOGN, { hvert: endring });
    return { m, ms, rom: rom() };
  };
  const a = lop(false);
  naer(a.m.modell('rom').k, 0.14, 0.015, 'k seks døgn etter');
  assert.equal(a.m.modell('rom').laert, true);
  assert.equal(a.rom.omlaeringer, 1);
  const tall = kopi(a.rom.kand.map((k) => k.th));
  // Omregningen bruker bare vinduene etter endringen, og finner de riktige tallene.
  const svar = a.m.regnOm('rom', a.ms);
  assert.ok(svar && !svar.avvist, JSON.stringify(svar));
  naer(a.m.modell('rom').k, 0.14, 0.012, 'k etter omregning'); naer(a.m.modell('rom').r, 3.0, 0.3, 'r etter omregning');
  // Omstarten midt i avviket endrer ingenting.
  const b = lop(true);
  assert.deepEqual(b.rom.kand.map((k) => k.th), tall);
});

test('et avvik som ble liggende i den lagrede tilstanden, tas ikke opp igjen flere døgn senere', () => {
  const sim = new Simrom({ r: 3.0, k: 0.08 });
  const tilstand = {};
  const m = new Rommodeller(tilstand);
  // Peisen har brent i to og en halv time: et avvik følges.
  let ms = kjor(sim, m, START, 0, 10 * DOGN + 20 * 60 + 30, { ekstra: peiskveld });
  const rom = tilstand.rom.rom;
  assert.equal(rom.omlaeringer, 0);
  assert.ok(rom.avvik && rom.skygge);
  // Så blir det stille i tre døgn (appen er av), og avviket står som om det nesten var varig.
  rom.avvik.t = 11.9;
  ms += 3 * 24 * TIME;
  sim.T = 21;
  kjor(sim, m, ms, 13 * DOGN + 20 * 60 + 30, DOGN);
  assert.equal(rom.omlaeringer, 0);
  assert.equal(rom.avvik, undefined);
  assert.equal(rom.skygge, undefined);
});
