'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Bereder } = require('../lib/vvb');
const { Spotpriser } = require('../lib/spotpris');

const MIN = 60000;
const TIME = 3600000;
const oslo = (...a) => kal.osloTilUtc(...a);

/** Forutsetningene for lastflytting, slik eieren bekrefter dem i innstillingene. */
const BEKREFTET = { termostatC: 75, fastMontert: true, utfallSikring: 'auto_paa' };

/**
 * En bereder med relé som gjør det styringen ber om. Forutsetningene for lastflytting er
 * bekreftet, og berederen ble sist sett ferdig oppvarmet for et døgn siden — uten det står
 * releet bare på (se testene for vernet nederst).
 */
function oppsett(start, innst = {}, tilstand = {}) {
  const s = { ms: start, bryter: false, effekt: 0, kall: [], hendelser: [], kontekst: {}, spot: new Spotpriser() };
  // Releet har stått av siden forrige oppvarming var ferdig, slik det gjør når appen flytter oppvarmingen.
  s.b = new Bereder({ siste_syklus: start - 86400000, bekreftet_ms: start - 86400000, av_siden: start - 86400000 + 5 * MIN, ...tilstand },
    { bryter: { enhet: 'vvb', kap: 'onoff' }, effekt: { enhet: 'vvb', kap: 'measure_power' }, metningMinutter: 8, ...BEKREFTET, ...innst });
  s.tick = () => {
    const r = s.b.tick({ ms: s.ms, bryter: s.bryter, effektW: s.effekt, spot: s.spot, kontekst: s.kontekst });
    if (r.paa !== null) { s.kall.push(r.paa ? 'paa' : 'av'); s.bryter = r.paa; }
    s.hendelser.push(...r.hendelser.map((h) => h.type));
    return r;
  };
  s.minutter = (n) => { let r; for (let i = 0; i < n; i++) { s.ms += MIN; r = s.tick(); } return r; };
  return s;
}

test('varmer i vinduet, slår av når termostaten kobler ut, og er ferdig for natta', () => {
  const s = oppsett(oslo(2026, 11, 23, 22, 30));
  s.tick();
  assert.equal(s.bryter, true);
  s.effekt = 2000;
  s.minutter(90);
  assert.equal(s.b.m.var_aktiv, true);
  s.effekt = 3;
  const r = s.minutter(9);
  assert.equal(s.bryter, false);
  assert.ok(s.hendelser.includes('mettet'));
  assert.equal(r.bilde.legionella_ok, true);
  s.minutter(120);
  assert.deepEqual(s.kall, ['paa', 'av'], 'skal ikke slå på igjen samme natt');
  assert.equal(s.b.bilde(s.ms, false, 0, {}).status, 'Ferdig for i natt');
});

test('slås ikke av midt i oppvarmingen selv om vinduet stenger og måleren glipper', () => {
  const s = oppsett(oslo(2026, 11, 24, 4, 40));
  s.tick();
  s.effekt = 2000;
  s.minutter(30);                       // forbi kl. 05
  for (const glipp of [0, null]) {
    s.effekt = glipp; s.minutter(1);
    s.effekt = 2000; s.minutter(1);
  }
  assert.deepEqual(s.kall, ['paa']);
  s.effekt = 3;
  s.minutter(10);
  assert.equal(s.bryter, false);
  assert.ok(s.b.timerSidenBekreftet(s.ms) < 0.2, 'termostaten koblet ut etter vinduet: det teller som en full oppvarming');
});

test('utenfor vinduet uten strømtrekk slås releet av etter en stund', () => {
  const s = oppsett(oslo(2026, 11, 23, 12));
  s.bryter = true;
  s.minutter(5);
  assert.equal(s.bryter, true, 'får først en sjanse til å vise at den varmer');
  s.minutter(8);
  assert.equal(s.bryter, false);
});

test('noen slår den på midt på dagen: den får varme ferdig', () => {
  const s = oppsett(oslo(2026, 11, 23, 12));
  s.minutter(2);
  s.bryter = true; s.effekt = 2000;
  const r0 = s.minutter(90);
  // Loggen sier at det ikke var appen som slo den på
  assert.deepEqual(r0.bilde.logg.map((h) => [h.paa, h.grunn]), [[true, 'slått på av noe annet enn appen — får varme ferdig']]);
  assert.deepEqual(s.kall, []);
  s.effekt = 3; s.minutter(9);
  assert.deepEqual(s.kall, ['av']);
  assert.ok(s.hendelser.includes('mettet'));
});

test('tvungen syklus og boost går til vannet er varmt, og releet klikker ikke', () => {
  const s = oppsett(oslo(2026, 11, 23, 13));
  s.b.m.siste_syklus = s.ms - 10 * TIME;
  s.b.tvingSyklus();
  s.tick();
  assert.equal(s.bryter, true);
  s.effekt = 2000; s.minutter(5);
  s.effekt = 3; s.minutter(10);
  assert.equal(s.bryter, false);
  assert.equal(s.b.m.tvungen, false);
  s.b.boost(s.ms, 120);
  s.minutter(1);
  s.effekt = 2000; s.minutter(20);
  s.effekt = 3; s.minutter(60);
  assert.deepEqual(s.kall, ['paa', 'av', 'paa', 'av']);
  assert.equal(s.b.boostAktiv(s.ms), false);
});

test('taket på 36 timer tvinger oppvarming uansett tid, pris og bortemodus', () => {
  const s = oppsett(oslo(2026, 11, 23, 13));
  s.b.m.bekreftet_ms = s.ms - 35 * TIME;
  s.kontekst = { borte: true, ferie: true, trangt: true };
  s.minutter(30);
  assert.equal(s.bryter, false, '35,5 timer: fortsatt innenfor taket');
  s.minutter(31);
  assert.equal(s.bryter, true);
  assert.equal(s.hendelser.filter((h) => h === 'bereder_tak').length, 1);
  const r = s.minutter(1);
  assert.equal(r.bilde.status, 'Tvungen kjøring');
  assert.equal(r.bilde.tillit, 'ukjent');
  assert.deepEqual(s.b.reservasjon(s.ms, true, 0, s.kontekst), { kw: 2, maa: true }, 'nettopp slått på: plassen holdes av');
  // Tanken var varm fra før, og elementet trekker ikke: da er det termostaten som bestemmer, og
  // det holdes ikke av plass i timevis til en bereder som ikke bruker den
  const venter = s.minutter(15);
  assert.equal(venter.bilde.status, 'På — venter på termostaten');
  assert.deepEqual(s.b.reservasjon(s.ms, true, 0, s.kontekst), { kw: 0, maa: false });
  assert.equal(s.bryter, true);
  // Den varmer til termostaten kobler ut, og først da slås den av igjen
  s.effekt = 2000; s.minutter(120);
  assert.deepEqual(s.b.reservasjon(s.ms, true, 2000, s.kontekst), { kw: 2, maa: true }, 'trekket regnes med mens den varmer');
  s.effekt = 3; const etter = s.minutter(9);
  assert.equal(s.bryter, false);
  assert.equal(etter.bilde.tillit, 'bekreftet');
  assert.equal(s.hendelser.filter((h) => h === 'bereder_tak').length, 1, 'én melding per gang');
});

test('ferie og tomt hus hindrer ikke den daglige oppvarmingen', () => {
  const s = oppsett(oslo(2026, 11, 21, 15));           // lørdag ettermiddag, på ferie
  s.kontekst = { borte: true, ferie: true, hjemkomstMs: oslo(2026, 11, 28, 13) };
  s.minutter(5);
  assert.equal(s.bryter, false, 'utenfor vinduet står den av, som ellers');
  // Hver natt i en uke: på i vinduet, varmer til termostaten kobler ut, av igjen
  for (let natt = 0; natt < 7; natt++) {
    s.ms = oslo(2026, 11, 21 + natt, 22, 0);
    s.minutter(1);
    assert.equal(s.bryter, true, `natt ${natt + 1}: på i vinduet selv om huset står tomt`);
    s.effekt = 2000; s.minutter(40);                    // bare varmetapet å hente inn
    s.effekt = 3; s.minutter(9);
    assert.equal(s.bryter, false);
    assert.ok(s.b.timerSidenBekreftet(s.ms) < 0.1);
  }
  assert.equal(s.hendelser.filter((h) => h === 'mettet').length, 7);
  assert.ok(!s.hendelser.includes('bereder_tak'), 'taket nås aldri når den varmer hver natt');
  // Gamle innstillinger med «hvil på ferie» og dagsgrenser endrer ingenting
  const gammel = oppsett(oslo(2026, 11, 21, 23), { ferieHvil: true, maksDager: 14, intervallDager: 7, legionellaAktiv: false });
  gammel.kontekst = { borte: true, ferie: true };
  gammel.tick();
  assert.equal(gammel.bryter, true);
});

test('spotpris: bare de billigste timene fram til fristen, og vinduet når prisene mangler', () => {
  const start = oslo(2026, 11, 23, 22);
  const s = oppsett(start, { folgSpotpris: true, billigsteTimer: 2 });
  // 22: 1,0  23: 0,9  00: 0,3  01: 0,2  02: 0,8  03: 0,7  04: 0,6
  [1.0, 0.9, 0.3, 0.2, 0.8, 0.7, 0.6, 2, 2].forEach((p, n) => s.spot.leggTil([{ start: start + n * TIME, slutt: start + (n + 1) * TIME, pris: p }]));
  s.tick();
  assert.equal(s.bryter, false, 'kl. 22 er ikke blant de billigste');
  assert.deepEqual(s.b.m.billige.map((t) => kal.osloDeler(t).time), [0, 1]);
  s.ms = oslo(2026, 11, 24, 0, 5);
  s.tick();
  assert.equal(s.bryter, true);
  // Norgespris: prisen er lik hele natta, vinduet gjelder
  const n = oppsett(start, { folgSpotpris: true, billigsteTimer: 2 });
  n.spot = s.spot; n.kontekst = { norgespris: true };
  n.tick();
  assert.equal(n.bryter, true);
  // Priskilden nede: vinduet gjelder
  const u = oppsett(start, { folgSpotpris: true });
  u.tick();
  assert.equal(u.bryter, true);
});

test('trang time utsetter starten, men stopper ikke en oppvarming som går', () => {
  const s = oppsett(oslo(2026, 11, 23, 22, 30));
  s.kontekst = { trangt: true };
  s.tick();
  assert.equal(s.bryter, false);
  s.kontekst = {};
  s.tick();
  s.effekt = 2000; s.minutter(3);
  s.kontekst = { trangt: true };
  s.minutter(5);
  assert.equal(s.bryter, true);
  assert.deepEqual(s.b.reservasjon(s.ms, true, 2000, s.kontekst), { kw: 2, maa: true });
});

test('på uten strømtrekk, dødt relé, manuell og alltid på', () => {
  // Bekreftet varm kl. 23 i går kveld: taket på 36 timer nås først kl. 11 i morgen
  const s = oppsett(oslo(2026, 11, 23, 22, 30), {}, { bekreftet_ms: oslo(2026, 11, 22, 23, 0) });
  s.tick();
  s.minutter(60);                        // på, men trekker ingenting: blir stående — termostaten bestemmer
  assert.equal(s.bryter, true);
  assert.equal(s.b.bilde(s.ms, true, 0, {}).status, 'På, trekker ikke strøm');
  s.ms = oslo(2026, 11, 24, 5, 0);
  const morgen = s.minutter(2);
  assert.equal(s.bryter, false, 'slås av når vinduet er slutt');
  // Uten målt strømtrekk er ingenting bekreftet, og morgensjekken sier det som det er
  assert.ok(!s.hendelser.includes('mettet'));
  assert.ok(s.b.timerSidenBekreftet(s.ms) > 30);
  assert.equal(morgen.bilde.klar_til_frist, null);
  assert.match(morgen.bilde.frist_tekst, /uten å trekke strøm.*ikke bekreftet/);
  assert.ok(!s.hendelser.includes('ikke_klar'), 'en varm tank som ikke trenger varme, er ikke en alarm');
  // Kl. 11 er det 36 timer siden sist bekreftede oppvarming: da slås den på og blir stående
  s.ms = oslo(2026, 11, 24, 11, 0); s.minutter(2);
  assert.equal(s.bryter, true);
  assert.equal(s.hendelser.filter((h) => h === 'bereder_tak').length, 1);
  s.minutter(60 * 30);
  assert.equal(s.bryter, true, 'ingen av-kommando før en full oppvarming er sett');
  assert.ok(!s.hendelser.includes('feil'), 'ett døgn uten strømtrekk er ikke nok til å kalle det feil');
  // To døgn på uten strømtrekk: nå er det en feil, og den blir stående på
  const r2 = s.minutter(60 * 20);
  assert.equal(s.hendelser.filter((h) => h === 'feil').length, 1);
  assert.equal(r2.bilde.tillit, 'feil');
  assert.equal(r2.bilde.status, 'Feil');
  assert.equal(s.bryter, true);
  // Elementet trekker igjen: feilen er borte, og etter metning er alt som før
  s.effekt = 2000; s.minutter(100);
  s.effekt = 3; const frisk = s.minutter(9);
  assert.equal(frisk.bilde.tillit, 'bekreftet');
  assert.equal(s.bryter, false);

  // To netter på rad uten strømtrekk, innenfor taket: da sier vi fra — releet måler trolig ikke berederen
  const n = oppsett(oslo(2026, 11, 23, 22, 30), { vinduStart: '22:00', klarInnen: '23:30' }, { bekreftet_ms: oslo(2026, 11, 23, 21, 0) });
  n.minutter(30);
  n.ms = oslo(2026, 11, 23, 23, 30); n.minutter(2);
  assert.equal(n.bryter, false);
  n.b.m.bekreftet_ms = oslo(2026, 11, 24, 21, 0);        // noen kjørte en full oppvarming i mellomtiden
  n.ms = oslo(2026, 11, 24, 22, 30); n.minutter(30);
  n.ms = oslo(2026, 11, 24, 23, 30); n.minutter(2);
  assert.equal(n.hendelser.filter((h) => h === 'ingen_effekt').length, 1);

  // releet svarer ikke: ingenting røres
  const r = s.b.tick({ ms: s.ms, bryter: null, effektW: null, spot: s.spot, kontekst: {} });
  assert.equal(r.paa, null);
  assert.equal(r.bilde.status, 'Svarer ikke');
  // automatikken av: berederen står som den står
  const m = oppsett(oslo(2026, 11, 23, 12), { prisstyring: false });
  m.bryter = true; m.minutter(5);
  assert.deepEqual(m.kall, []);
  // alltid på: slås på og blir stående, også etter metning
  const a = oppsett(oslo(2026, 11, 23, 12), { alltidPa: true });
  a.tick(); a.effekt = 2000; a.minutter(5); a.effekt = 3; a.minutter(15);
  assert.deepEqual(a.kall, ['paa']);
});

test('nyinstallert: releet slås på, og appen later ikke som den vet når vannet sist var varmt', () => {
  const b = new Bereder({}, { bryter: { enhet: 'vvb', kap: 'onoff' } });
  const r = b.tick({ ms: oslo(2026, 11, 23, 14, 30), bryter: false, effektW: 0, spot: new Spotpriser(), kontekst: {} });
  assert.equal(r.paa, true);
  assert.equal(r.bilde.dager_siden_varm, null);
  assert.equal(r.bilde.sist_varm, null);
  assert.equal(r.bilde.tillit, 'ukjent');
  // Med alt bekreftet og ingen historikk: planleggingen antar et døgn, så den første natta varmes det
  const s = oppsett(oslo(2026, 11, 23, 22, 30), {}, { siste_syklus: null, bekreftet_ms: null });
  assert.equal(s.tick().paa, true);
  assert.equal(s.b.m.siste_syklus, oslo(2026, 11, 22, 22, 30));
  assert.equal(s.b.m.bekreftet_ms, null, 'antakelsen er ikke en bekreftelse');
});

test('fristen går foran: varmer selv om timen er trang når det ellers ikke rekker', () => {
  const s = oppsett(oslo(2026, 11, 23, 22, 30));
  s.kontekst = { trangt: true };
  s.minutter(60);
  assert.equal(s.bryter, false, 'tidlig i vinduet venter den når timen er trang');
  s.ms = oslo(2026, 11, 24, 1, 59);        // standard behov 180 min før kl. 05
  s.minutter(2);
  assert.equal(s.bryter, true);
  assert.equal(s.b.bilde(s.ms, true, 0, s.kontekst).status, 'Må rekke fristen');
  assert.deepEqual(s.b.reservasjon(s.ms, true, 0, s.kontekst), { kw: 2, maa: true });
});

test('fristen går foran de billigste timene, og kan slås av', () => {
  const start = oslo(2026, 11, 23, 23, 0);
  const s = oppsett(start, { folgSpotpris: true, billigsteTimer: 1 });
  s.b.m.billige = [oslo(2026, 11, 23, 23, 0)]; s.b.m.billige_ms = Infinity;      // bare én billig time, alt passert kl. 03
  s.ms = oslo(2026, 11, 24, 3, 0);
  assert.equal(s.b.borVarme(s.ms, false, 0, {}), true);
  s.b.settInnstillinger({ ...s.b.i, fristSjekk: false });
  assert.equal(s.b.borVarme(s.ms, false, 0, {}), false);
});

test('behovet læres av berederens egne oppvarminger', () => {
  const s = oppsett(oslo(2026, 11, 23, 22, 30));
  assert.equal(s.b.behovMin(), 180);
  s.tick(); s.effekt = 2000; s.minutter(100); s.effekt = 3; s.minutter(9);
  assert.deepEqual(s.b.m.varigheter, [100]);
  assert.equal(s.b.behovMin(), Math.round(100 * 1.2 + 15));
});

test('oppvarmingstiden er tiden elementet gikk, ikke tiden releet sto på', () => {
  // Releet slås på kl. 22, men tanken er varm. Først når noen dusjer kl. 04:35 ber termostaten
  // om varme. Elementet går i 40 minutter. Det er 40 minutter som læres — ikke de 6,5 timene
  // releet sto og ventet, som ville fått appen til å starte neste natt i panikk.
  const s = oppsett(oslo(2026, 11, 23, 22, 0));
  s.tick();
  assert.equal(s.bryter, true);
  s.ms = oslo(2026, 11, 24, 4, 34); s.tick();
  s.effekt = 2000; s.minutter(40);
  assert.equal(s.bryter, true, 'vinduet er slutt, men en oppvarming avbrytes ikke');
  s.effekt = 3; s.minutter(9);
  assert.equal(s.bryter, false);
  assert.deepEqual(s.b.m.varigheter, [40]);
  assert.equal(s.b.m.siste_min, 40);
  assert.ok(s.b.behovMin() < 100, `behov: ${s.b.behovMin()}`);
  // Etterfylling like etter en full oppvarming læres ikke: releet hadde ikke stått av i timevis
  s.b.boost(s.ms, 60); s.minutter(1);
  s.effekt = 2000; s.minutter(12); s.effekt = 3; s.minutter(9);
  assert.deepEqual(s.b.m.varigheter, [40]);
});

test('morgensjekken: varm til fristen gir ingen alarm, kald gir varsel én gang', () => {
  const varm = oppsett(oslo(2026, 11, 23, 22, 30));
  varm.tick(); varm.effekt = 2000; varm.minutter(90); varm.effekt = 3; varm.minutter(9);
  varm.ms = oslo(2026, 11, 24, 4, 59);
  const r = varm.minutter(2);
  assert.equal(r.bilde.klar_til_frist, true);
  assert.ok(!varm.hendelser.includes('ikke_klar'));
  assert.match(r.bilde.frist_tekst, /Vannet var varmt kl\. 00:0\d/);

  const kald = oppsett(oslo(2026, 11, 24, 4, 50));
  kald.tick(); kald.effekt = 2000;
  const r2 = kald.minutter(30);
  assert.equal(r2.bilde.klar_til_frist, false);
  assert.equal(kald.hendelser.filter((h) => h === 'ikke_klar').length, 1);
  assert.match(r2.bilde.frist_tekst, /varmer fortsatt/);
});

test('morgensjekken alarmerer ikke når huset står tomt eller releet mangler effektmåling', () => {
  const borte = oppsett(oslo(2026, 11, 24, 4, 50));
  borte.kontekst = { borte: true, ferie: true };
  assert.equal(borte.minutter(20).bilde.klar_til_frist, null);
  const uten = oppsett(oslo(2026, 11, 24, 4, 50));
  uten.effekt = null;
  const r = uten.minutter(20);
  assert.equal(r.bilde.klar_til_frist, null);
  assert.match(r.bilde.frist_tekst, /ingen effektmåling/);
  assert.ok(!borte.hendelser.includes('ikke_klar') && !uten.hendelser.includes('ikke_klar'));
});

test('appen sier hva den har sett: bekreftet, anslått, ukjent eller feil — aldri «legionellasikret»', () => {
  // Bekreftet: termostaten er sett koble ut nylig, og termostaten er oppgitt til minst 70 °C
  const s = oppsett(oslo(2026, 11, 24, 12, 0));
  let b = s.tick().bilde;
  assert.equal(b.tillit, 'bekreftet');
  assert.equal(b.legionella_ok, true);
  assert.match(b.tillit_tekst, /Termostaten koblet ut for 24 timer siden.*oppgitt til 75 °C/);
  assert.match(b.legionella_tekst, /^Bekreftet oppvarmet: /);
  // Anslått: termostaten koblet ut, men innstillingen er ikke oppgitt eller står for lavt
  for (const termostatC of [null, 60]) {
    const a = oppsett(oslo(2026, 11, 24, 12, 0), { termostatC });
    b = a.tick().bilde;
    assert.equal(b.tillit, 'anslatt');
    assert.equal(b.legionella_ok, false);
    assert.match(b.tillit_tekst, /FHI anbefaler minst 70 °C/);
  }
  // Ukjent: ingen observert oppvarming, for lenge siden, eller ingen effektmåling
  assert.equal(oppsett(oslo(2026, 11, 24, 12, 0), {}, { bekreftet_ms: null }).tick().bilde.tillit, 'ukjent');
  assert.equal(oppsett(oslo(2026, 11, 24, 12, 0), {}, { bekreftet_ms: oslo(2026, 11, 22, 12, 0) }).tick().bilde.tillit, 'ukjent');
  const uten = oppsett(oslo(2026, 11, 24, 12, 0), { effekt: null });
  b = uten.tick().bilde;
  assert.equal(b.tillit, 'ukjent');
  assert.match(b.tillit_tekst, /ingen effektmåling/);
  // Ingen tekst lover mer enn appen vet
  for (const bilde of [s.tick().bilde, uten.tick().bilde]) {
    assert.doesNotMatch(JSON.stringify(bilde), /legionellasik|[Ss]ikret/);
  }
});

test('en oppvarming som er startet, avsluttes bare av berederens egen termostat', () => {
  const s = oppsett(oslo(2026, 11, 23, 22, 0), { metningMinutter: 12 });
  s.tick();
  assert.equal(s.bryter, true);
  // Berederen gjør selv timen trang, og effektmålingen fra releet henger noen minutter etter.
  // Før førte det til av og på i ring; nå blir den stående.
  s.kontekst = { trangt: true };
  s.minutter(4);
  assert.deepEqual(s.kall, ['paa']);
  s.effekt = 2000;
  s.minutter(120);
  // Termostaten tar en kort pause, og måleren faller ut et øyeblikk: fortsatt på
  s.effekt = 0; s.minutter(6);
  s.effekt = null; s.minutter(3);
  s.effekt = 2000;
  // Vinduet stenger kl. 05 mens den fortsatt varmer
  s.ms = oslo(2026, 11, 24, 5, 0); s.minutter(11);
  assert.deepEqual(s.kall, ['paa']);
  assert.equal(s.b.bilde(s.ms, true, 2000, s.kontekst).status, 'Varmer');
  // Like etter kl. 05:11 kobler termostaten ut. Releet venter tolv minutter før det slår av.
  s.effekt = 0;
  s.minutter(11);
  assert.deepEqual(s.kall, ['paa']);
  assert.equal(s.b.bilde(s.ms, true, 0, s.kontekst).status, 'Venter på termostaten');
  const r = s.minutter(2);
  assert.deepEqual(s.kall, ['paa', 'av']);
  assert.equal(kal.osloDeler(s.ms).minutt, 24);          // 05:24 — tolv minutter etter første måling uten strømtrekk
  assert.equal(s.hendelser.filter((h) => h === 'mettet').length, 1);
  // Loggen viser hva som skjedde og hvorfor
  assert.deepEqual(r.bilde.logg.map((h) => [h.paa, h.grunn.replace(/\d+ min/, 'N min')]), [[true, 'i vinduet'], [false, 'termostaten koblet ut etter N min oppvarming']]);
  // Og den slår seg ikke på igjen etterpå
  s.minutter(120);
  assert.deepEqual(s.kall, ['paa', 'av']);
});

test('trang time utsetter bare starten', () => {
  const s = oppsett(oslo(2026, 11, 23, 22, 0));
  s.kontekst = { trangt: true };
  s.minutter(20);
  assert.deepEqual(s.kall, []);
  assert.match(s.b.avgjor(s.ms, false, 0, s.kontekst).grunn, /venter med å starte/);
  s.kontekst = {};
  s.minutter(1);
  assert.deepEqual(s.kall, ['paa']);
});

test('tomt hus på helgetur: berederen står på hele tiden, og dens egen termostat styrer', () => {
  // Fredag kl. 15 drar siste person. Berederen er av, og vinduet åpner ikke før kl. 22.
  const s = oppsett(oslo(2026, 11, 27, 15, 0), { metningMinutter: 12 });
  s.minutter(5);
  assert.deepEqual(s.kall, []);
  s.kontekst = { borte: true, hjemkomstMs: oslo(2026, 11, 29, 13) };
  s.minutter(1);
  assert.deepEqual(s.kall, ['paa']);
  // Den varmer opp, termostaten kobler ut — og releet blir stående
  s.effekt = 2000; s.minutter(90);
  s.effekt = 0; s.minutter(30);
  assert.deepEqual(s.kall, ['paa']);
  assert.equal(s.hendelser.filter((h) => h === 'mettet').length, 1);
  assert.equal(s.b.bilde(s.ms, true, 0, s.kontekst).status, 'På (tomt hus)');
  // Gjennom lørdag: termostaten henter inn varmetapet et par ganger. Fortsatt på, uansett pris, vindu og trang time.
  s.kontekst.trangt = true;
  for (let n = 0; n < 3; n++) {
    s.effekt = 0; s.minutter(600);
    s.effekt = 2000; s.minutter(25);
    s.effekt = 0; s.minutter(15);
  }
  assert.deepEqual(s.kall, ['paa']);
  assert.equal(s.hendelser.filter((h) => h === 'mettet').length, 4, 'hver gang termostaten kobler ut, er en full oppvarming observert');
  assert.ok(s.b.dagerSiden(s.ms) < 0.05);
  // Lange «oppvarminger» mens den bare sto på, skal ikke lære planleggingen at berederen er treg
  assert.ok(s.b.behovMin() < 200, `behov: ${s.b.behovMin()}`);
  // Søndag kommer dere hjem: vannet er varmt, og releet slås av som vanlig når termostaten har koblet ut
  s.kontekst = {};
  s.minutter(2);
  assert.deepEqual(s.kall, ['paa', 'av']);
});

test('valget for tomt hus: «som ellers» følger vinduet, og det gamle «slå av» gjør det samme', () => {
  for (const borteModus of ['vindu', 'hvil']) {
    const vindu = oppsett(oslo(2026, 11, 27, 15, 0), { borteModus });
    vindu.kontekst = { borte: true };
    vindu.minutter(5);
    assert.deepEqual(vindu.kall, []);
    vindu.ms = oslo(2026, 11, 27, 22, 0); vindu.minutter(1);
    assert.deepEqual(vindu.kall, ['paa'], `${borteModus}: varmer i vinduet selv om huset er tomt`);
  }
  // Gamle innstillinger med «borteSparing» lagret endrer ikke det nye standardvalget
  const gammel = oppsett(oslo(2026, 11, 27, 15, 0), { borteSparing: true });
  gammel.kontekst = { borte: true };
  gammel.minutter(1);
  assert.deepEqual(gammel.kall, ['paa']);
});

test('overstyring: står på i ti timer uansett vindu, slås ikke av ved metning, og automatikken tar over etterpå', () => {
  const s = oppsett(oslo(2026, 11, 24, 8, 0));
  s.tick();
  assert.equal(s.bryter, false, 'utenfor vinduet står den av');
  s.b.staaPaa(s.ms, 10);
  let r = s.tick();
  assert.equal(s.bryter, true);
  assert.match(r.bilde.forklaring, /står på til kl\. 18:00/);
  assert.ok(r.bilde.overstyrt_til);
  s.effekt = 2000;
  s.minutter(120);
  s.effekt = 3;
  r = s.minutter(30);
  assert.equal(s.bryter, true, 'termostaten har koblet ut, men releet står på');
  assert.equal(r.bilde.status, 'Overstyrt på');
  assert.ok(s.hendelser.includes('mettet'));
  assert.deepEqual(s.b.m.varigheter, [], 'overstyrte oppvarminger læres ikke');
  // Noen dusjer: termostaten slår inn igjen av seg selv.
  s.effekt = 2000;
  s.minutter(40);
  assert.equal(s.b.m.var_aktiv, true);
  s.effekt = 3;
  s.minutter(60 * 6);
  assert.equal(s.bryter, true);
  r = s.minutter(51);
  assert.equal(s.bryter, false, 'etter ti timer slår automatikken av');
  assert.equal(r.bilde.overstyrt_til, null);
});

test('overstyring til et klokkeslett: neste gang klokka er 06:00, også gjennom bortemodus med hvile', () => {
  const s = oppsett(oslo(2026, 11, 24, 7, 30), { borteModus: 'hvil' });
  s.kontekst = { borte: true };
  s.tick();
  assert.equal(s.bryter, false);
  const til = s.b.staaPaaTil(s.ms, '06:00');
  assert.equal(til, oslo(2026, 11, 25, 6, 0), 'kl. 06 er passert i dag: i morgen');
  s.tick();
  assert.equal(s.bryter, true);
  assert.throws(() => s.b.staaPaaTil(s.ms, 'snart'));
  assert.throws(() => s.b.staaPaa(s.ms, 0));
  assert.equal(s.b.reservasjon(s.ms, true, 0, s.kontekst).maa, true, 'overstyringen går foran varmen');
  assert.equal(s.b.staaPaaTil(oslo(2026, 11, 24, 3, 0), '6.00'), oslo(2026, 11, 24, 6, 0));
});

test('overstyring som løper ut midt i en oppvarming: den får gå ferdig', () => {
  const s = oppsett(oslo(2026, 11, 24, 9, 0));
  s.b.staaPaa(s.ms, 1);
  s.tick();
  s.effekt = 2000;
  s.minutter(90);
  assert.equal(s.bryter, true, 'varmer fortsatt etter at overstyringen er over');
  s.effekt = 3;
  s.minutter(9);
  assert.equal(s.bryter, false);
});

test('avbryt fjerner overstyringen, og med automatikken av slås releet av når tiden er ute', () => {
  const s = oppsett(oslo(2026, 11, 24, 9, 0));
  s.b.staaPaa(s.ms, 5);
  s.tick();
  s.minutter(20);
  assert.equal(s.bryter, true);
  s.b.avbrytBoost(s.ms);
  s.minutter(1);
  assert.equal(s.bryter, false);

  const m = oppsett(oslo(2026, 11, 24, 9, 0), { prisstyring: false });
  m.b.staaPaa(m.ms, 1);
  m.tick();
  assert.equal(m.bryter, true);
  m.effekt = 2000;
  m.minutter(75);
  assert.equal(m.bryter, true, 'midt i en oppvarming: venter på termostaten');
  m.effekt = 3;
  m.minutter(15);
  assert.equal(m.bryter, false);
  assert.match(m.b.m.logg.at(-1).grunn, /overstyringen er over/);
});

// ----------------------------------------------------------------------
//  Klokkeskift
// ----------------------------------------------------------------------
test('fristen og vinduet følger klokka nettene den stilles — et døgn er da 23 eller 25 timer, ikke 24', () => {
  // Natt til søndag 28. mars 2027 stilles klokka fram. Før ble «kl. 06:00 i morgen» regnet som
  // 24 timer etter kl. 06:00 i dag, og havnet kl. 07:00: berederen trodde den hadde en time mer.
  const vaar = oppsett(oslo(2027, 3, 27, 22, 0), { klarInnen: '06:00', vinduStart: '22:00' });
  const lordagKveld = oslo(2027, 3, 27, 22, 30);
  assert.equal(oslo(2027, 3, 28, 6, 0) - oslo(2027, 3, 27, 6, 0), 23 * TIME, 'forutsetning: døgnet er 23 timer');
  assert.equal(vaar.b.fristEtter(lordagKveld), oslo(2027, 3, 28, 6, 0));
  assert.equal(vaar.b.staaPaaTil(lordagKveld, '06:00'), oslo(2027, 3, 28, 6, 0));
  // Søndag morgen: vinduet åpnet kl. 22:00 lørdag — ikke kl. 21:00. Det som ble ferdig kl. 21:30, var før vinduet.
  vaar.b.m.siste_syklus = oslo(2027, 3, 27, 21, 30);
  assert.equal(vaar.b.ferdigIVinduet(oslo(2027, 3, 28, 5, 0)), false);
  vaar.b.m.siste_syklus = oslo(2027, 3, 27, 22, 30);
  assert.equal(vaar.b.ferdigIVinduet(oslo(2027, 3, 28, 5, 0)), true);

  // Natt til søndag 25. oktober 2026 stilles den tilbake. Før havnet fristen kl. 05:00.
  const host = oppsett(oslo(2026, 10, 24, 22, 0), { klarInnen: '06:00', vinduStart: '22:00' });
  const kveld = oslo(2026, 10, 24, 22, 30);
  assert.equal(oslo(2026, 10, 25, 6, 0) - oslo(2026, 10, 24, 6, 0), 25 * TIME, 'forutsetning: døgnet er 25 timer');
  assert.equal(host.b.fristEtter(kveld), oslo(2026, 10, 25, 6, 0));
  assert.equal(host.b.staaPaaTil(kveld, '06:00'), oslo(2026, 10, 25, 6, 0));
  host.b.m.siste_syklus = oslo(2026, 10, 24, 22, 30);
  assert.equal(host.b.ferdigIVinduet(oslo(2026, 10, 25, 5, 0)), true);
  host.b.m.siste_syklus = oslo(2026, 10, 24, 21, 30);
  assert.equal(host.b.ferdigIVinduet(oslo(2026, 10, 25, 5, 0)), false);

  // En vanlig natt er som før, også over et månedsskifte og et årsskifte.
  const vanlig = oppsett(oslo(2026, 12, 31, 22, 0), { klarInnen: '06:00', vinduStart: '22:00' });
  assert.equal(vanlig.b.fristEtter(oslo(2026, 12, 31, 23, 0)), oslo(2027, 1, 1, 6, 0));
  assert.equal(vanlig.b.fristEtter(oslo(2027, 1, 1, 5, 0)), oslo(2027, 1, 1, 6, 0));
  vanlig.b.m.siste_syklus = oslo(2026, 12, 31, 23, 0);
  assert.equal(vanlig.b.ferdigIVinduet(oslo(2027, 1, 1, 4, 0)), true);
});
