'use strict';

/**
 * Vernet rundt berederen: faste regler uten læring. Testene her prøver reglene alene, og så
 * hele styringen mot én ufravikelig setning: ingen av-kommando uten at alt er på plass.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const vern = require('../lib/vvbvern');
const { Bereder } = require('../lib/vvb');
const { Spotpriser } = require('../lib/spotpris');

const { GRENSER } = vern;
const MIN = 60000;
const TIME = 3600000;
const oslo = (...a) => kal.osloTilUtc(...a);
const MAALER = { enhet: 'vvb', kap: 'measure_power' };
const ALT = { termostatC: 75, fastMontert: true, utfallSikring: 'auto_paa', effekt: MAALER };

test('grensene er faste: de kan ikke endres mens appen går', () => {
  assert.ok(Object.isFrozen(GRENSER));
  assert.throws(() => { GRENSER.MAKS_TIMER_MELLOM = 500; }, TypeError);
  assert.throws(() => { GRENSER.MIN_TERMOSTAT_C = 40; }, TypeError);
  assert.equal(GRENSER.MIN_TERMOSTAT_C, 70, 'FHI: minst 70 °C på termostaten');
  assert.equal(GRENSER.MAKS_TIMER_MELLOM, 36);
});

test('forutsetningene for lastflytting: alle fire må være bekreftet', () => {
  const alt = vern.forutsetninger(ALT);
  assert.equal(alt.ok, true);
  assert.deepEqual(alt.mangler, []);
  assert.deepEqual(alt.punkter.map((p) => p.id), ['termostat', 'fast', 'maaling', 'utfall']);

  // Hver for seg stopper den lastflyttingen
  const mangler = (endring) => vern.forutsetninger({ ...ALT, ...endring }).punkter.filter((p) => !p.ok).map((p) => p.id);
  assert.deepEqual(mangler({ termostatC: null }), ['termostat']);
  assert.deepEqual(mangler({ fastMontert: false }), ['fast']);
  assert.deepEqual(mangler({ effekt: null }), ['maaling']);
  assert.deepEqual(mangler({ effekt: { enhet: '', kap: 'measure_power' } }), ['maaling']);
  assert.deepEqual(mangler({ utfallSikring: null }), ['utfall']);
  assert.equal(vern.forutsetninger(undefined).mangler.length, 4);
  assert.equal(vern.forutsetninger({}).ok, false);

  // Termostaten: 70 til 95 °C. Under 70 er under FHIs råd; tomt, tekst og tull er ikke oppgitt.
  for (const t of [70, 75, 95, '75']) assert.deepEqual(mangler({ termostatC: t }), [], `${t} °C`);
  for (const t of [69, 69.9, 60, 96, 750, 0, -5, '', 'varm', undefined, NaN]) assert.deepEqual(mangler({ termostatC: t }), ['termostat'], `${t}`);
  assert.match(vern.forutsetninger({ ...ALT, termostatC: 60 }).mangler[0], /oppgitt til 60 °C\. FHI anbefaler minst 70 °C/);
  assert.match(vern.forutsetninger({ ...ALT, termostatC: null }).mangler[0], /ikke oppgitt/);

  // Bekreftelsene må være uttrykkelige: bare `true` og de to kjente valgene teller
  for (const v of ['true', 1, 'ja', null, undefined]) assert.deepEqual(mangler({ fastMontert: v }), ['fast'], `${v}`);
  for (const v of ['ja', true, 'auto', '']) assert.deepEqual(mangler({ utfallSikring: v }), ['utfall'], `${v}`);
});

test('uten sikring i releet mot at Homey faller ut, flyttes ikke oppvarmingen — heller ikke om eieren godtar risikoen', () => {
  // Oppdraget: en Homey-feil skal ikke kunne etterlate berederen avslått. Kan ikke maskinvaren
  // garantere det, skal av/på-styringen ikke aktiveres. Det eneste som dekker det, er at releet
  // slår seg på av seg selv.
  assert.equal(vern.forutsetninger({ ...ALT, utfallSikring: 'auto_paa' }).ok, true);
  for (const v of ['ingen', 'godtatt']) {
    const f = vern.forutsetninger({ ...ALT, utfallSikring: v });
    assert.equal(f.ok, false, `«${v}» gir ikke lov til å slå berederen av`);
    assert.deepEqual(f.punkter.filter((p) => !p.ok).map((p) => p.id), ['utfall']);
    assert.match(f.punkter[3].tekst, /Releet har ingen sikring mot at Homey faller ut\. Da flytter ikke appen oppvarmingen/);
  }
  // … og det er ikke det samme som «ikke avklart»: eieren har svart, og får vite hva svaret betyr
  assert.match(vern.forutsetninger({ ...ALT, utfallSikring: null }).punkter[3].tekst, /ikke avklart/);
  assert.equal(vern.UTFALL.GODTATT, undefined, 'det finnes ikke lenger et valg som heter «godtatt»');
});

test('releet må stå på: uten forutsetninger, ved feil, uten observert oppvarming og etter 36 timer', () => {
  const greit = { tillatt: true, feil: false, timerSidenBekreftet: 10 };
  assert.equal(vern.maaStaaPaa(greit), null);
  assert.equal(vern.maaStaaPaa({ ...greit, timerSidenBekreftet: 36 }), null);
  assert.match(vern.maaStaaPaa({ ...greit, timerSidenBekreftet: 36.01 }), /mer enn 36 timer/);
  assert.match(vern.maaStaaPaa({ ...greit, timerSidenBekreftet: null }), /ingen full oppvarming er observert/);
  assert.match(vern.maaStaaPaa({ ...greit, timerSidenBekreftet: undefined }), /ingen full oppvarming er observert/);
  assert.match(vern.maaStaaPaa({ ...greit, feil: true }), /feil/);
  assert.match(vern.maaStaaPaa({ ...greit, tillatt: false }), /ikke bekreftet/);
});

test('siste ledd før releet: PÅ slipper alltid gjennom, AV bare når alt stemmer', () => {
  const greit = { tillatt: true, feil: false, effektW: 3, terskelW: 150, mettet: false, timerSidenBekreftet: 10, egetSlipp: false };
  const verst = { tillatt: false, feil: true, effektW: null, terskelW: 150, mettet: false, timerSidenBekreftet: null, egetSlipp: false };
  // PÅ og «ikke rør» stoppes aldri, uansett hvor galt alt er
  assert.deepEqual(vern.slippGjennom(true, verst), { paa: true, stoppet: null });
  assert.deepEqual(vern.slippGjennom(null, verst), { paa: null, stoppet: null });

  assert.deepEqual(vern.slippGjennom(false, greit), { paa: false, stoppet: null });
  const nektet = (endring, grunn) => {
    const r = vern.slippGjennom(false, { ...greit, ...endring });
    assert.equal(r.paa, null, JSON.stringify(endring));
    assert.match(r.stoppet, grunn);
  };
  nektet({ tillatt: false }, /ikke bekreftet/);
  nektet({ feil: true }, /feil/);
  nektet({ effektW: null }, /effektmålingen mangler/);
  nektet({ effektW: undefined }, /effektmålingen mangler/);
  nektet({ effektW: 2000 }, /avbrytes ikke/);
  nektet({ effektW: 151 }, /avbrytes ikke/);
  nektet({ timerSidenBekreftet: null }, /ingen bekreftet full oppvarming/);
  nektet({ timerSidenBekreftet: 36.5 }, /ingen bekreftet full oppvarming/);
  // Grensene: nøyaktig 36 timer og nøyaktig terskelen er innenfor
  assert.equal(vern.slippGjennom(false, { ...greit, timerSidenBekreftet: 36 }).paa, false);
  assert.equal(vern.slippGjennom(false, { ...greit, effektW: 150 }).paa, false);
  // Termostaten kobler ut akkurat nå: da er oppvarmingen observert, også om forrige var for lenge siden
  assert.equal(vern.slippGjennom(false, { ...greit, mettet: true, timerSidenBekreftet: null }).paa, false);
  // Appen slapp selv releet på for få minutter siden: det kan tas tilbake selv om elementet har startet
  assert.equal(vern.slippGjennom(false, { ...greit, effektW: 2000, egetSlipp: true }).paa, false);
  // … men ikke forbi de andre reglene
  nektet({ effektW: 2000, egetSlipp: true, timerSidenBekreftet: 40 }, /ingen bekreftet full oppvarming/);
  nektet({ effektW: 2000, egetSlipp: true, tillatt: false }, /ikke bekreftet/);
});

test('alle kombinasjoner: en av-kommando slipper aldri gjennom i strid med reglene', () => {
  let sluppet = 0;
  let antall = 0;
  for (const tillatt of [true, false]) for (const feil of [true, false]) for (const effektW of [null, 0, 150, 151, 2000]) {
    for (const mettet of [true, false]) for (const timer of [null, 0, 35.9, 36, 36.1, 500]) for (const egetSlipp of [true, false]) {
      antall += 1;
      const r = vern.slippGjennom(false, { tillatt, feil, effektW, terskelW: 150, mettet, timerSidenBekreftet: timer, egetSlipp });
      const lov = tillatt && !feil && effektW !== null && (effektW <= 150 || egetSlipp) && (mettet || (timer !== null && timer <= 36));
      assert.equal(r.paa === false, lov, JSON.stringify({ tillatt, feil, effektW, mettet, timer, egetSlipp }));
      assert.equal(r.stoppet === null, lov);
      if (r.paa === false) sluppet += 1;
    }
  }
  assert.equal(antall, 480);
  assert.ok(sluppet > 0 && sluppet < antall / 4, `${sluppet} av ${antall} slapp gjennom`);
});

test('uvanlig kort oppvarming: etter lang hvile, trekk med en gang, og ferdig på få minutter', () => {
  const vanlig = [110, 120, 130];                       // median 120 → grensen er et kvarter
  const k = (endring) => vern.uvanligKort({ minutter: 6, timerAv: 20, ventetMin: 1, varigheter: vanlig, ...endring });
  assert.equal(k({}), true);
  assert.equal(k({ minutter: 14 }), true);
  assert.equal(k({ minutter: 15 }), false);
  // Tanken var varm da releet ble slått på (trekket kom først etter en dusj): kort etterfylling er som ventet
  assert.equal(k({ ventetMin: 11 }), false);
  assert.equal(k({ ventetMin: 300 }), false);
  assert.equal(k({ ventetMin: Infinity }), false);
  // Releet hadde ikke stått av lenge: tanken var ikke kald
  assert.equal(k({ timerAv: 7.9 }), false);
  assert.equal(k({ timerAv: 0 }), false);
  // Berederen har ikke vist hva den pleier å bruke ennå
  assert.equal(k({ varigheter: [120, 120] }), false);
  assert.equal(k({ varigheter: [] }), false);
  assert.equal(k({ varigheter: undefined }), false);
  assert.equal(k({ varigheter: [NaN, -5, 0, 120, 120] }), false, 'bare gyldige varigheter teller');
  // Grensen følger berederen, men er aldri under fem minutter og aldri over et kvarter
  assert.equal(k({ varigheter: [50, 60, 70], minutter: 8 }), true);        // 15 % av 60 = 9
  assert.equal(k({ varigheter: [50, 60, 70], minutter: 9 }), false);
  assert.equal(k({ varigheter: [20, 20, 20], minutter: 4 }), true);        // 15 % av 20 = 3 → fem
  assert.equal(k({ varigheter: [20, 20, 20], minutter: 5 }), false);
  assert.equal(k({ varigheter: [300, 300, 300], minutter: 14 }), true);    // 15 % av 300 = 45 → et kvarter
  assert.equal(k({ varigheter: [300, 300, 300], minutter: 20 }), false);
});

// ------------------------------------------------------------------
//  Styringen sett utenfra
// ------------------------------------------------------------------

/** Et relé som gjør det styringen ber om, og husker hver kommando. */
function anlegg(start, innst = {}, tilstand = {}) {
  const s = { ms: start, bryter: true, effekt: 0, kall: [], hendelser: [], kontekst: {}, spot: new Spotpriser() };
  s.b = new Bereder(tilstand, { bryter: { enhet: 'vvb', kap: 'onoff' }, effekt: MAALER, ...innst });
  s.tick = () => {
    const r = s.b.tick({ ms: s.ms, bryter: s.bryter, effektW: s.effekt, spot: s.spot, kontekst: s.kontekst });
    if (r.paa !== null) { s.kall.push(r.paa ? 'paa' : 'av'); s.bryter = r.paa; }
    s.hendelser.push(...r.hendelser);
    s.siste = r;
    return r;
  };
  s.minutter = (n) => { let r; for (let i = 0; i < n; i++) { s.ms += MIN; r = s.tick(); } return r; };
  s.typer = () => s.hendelser.map((h) => h.type);
  return s;
}

test('uten bekreftede forutsetninger står releet på, og appen slår det aldri av', () => {
  // Relé og effektmåling er valgt, og «Appen styrer berederen» står på — men ingenting er bekreftet
  const s = anlegg(oslo(2026, 11, 23, 12, 0));
  s.bryter = false;
  s.tick();
  assert.deepEqual(s.kall, ['paa'], 'et relé som står av, slås på');
  // En uke med alt som ellers ville slått den av: vindu som stenger, trang time, tomt hus, ferie, metning
  for (let dogn = 0; dogn < 7; dogn++) {
    s.kontekst = { trangt: dogn % 2 === 0, borte: dogn >= 3, ferie: dogn >= 5 };
    s.effekt = 0; s.minutter(600);
    s.effekt = 2000; s.minutter(120);
    s.effekt = 3; s.minutter(720);
  }
  assert.deepEqual(s.kall, ['paa']);
  assert.equal(s.typer().filter((t) => t === 'mettet').length, 7, 'termostaten kobler ut som før — det er den som styrer');
  // Det sies fra én gang, og statusen forklarer hva som mangler
  const varsel = s.hendelser.filter((h) => h.type === 'forutsetninger');
  assert.equal(varsel.length, 1);
  assert.equal(varsel[0].varsle, true);
  assert.match(varsel[0].tekst, /står nå på hele tiden/);
  const b = s.siste.bilde;
  assert.equal(b.status, 'Varm');
  assert.match(b.forklaring, /Appen flytter ikke oppvarmingen før dette er på plass/);
  assert.equal(b.lastflytting.tillatt, false);
  assert.equal(b.lastflytting.aktiv, false);
  assert.equal(b.lastflytting.mangler.length, 3);
  // Termostaten er ikke oppgitt, så appen sier «anslått», ikke «bekreftet»
  assert.equal(b.tillit, 'anslatt');
  assert.equal(b.legionella_ok, false);
  // Den holder ikke av effekt til en bereder som bare står på; det den trekker, regnes med
  assert.deepEqual(s.b.reservasjon(s.ms, true, 3, s.kontekst), { kw: 0, maa: false });
  s.effekt = 2000; s.minutter(2);
  assert.deepEqual(s.b.reservasjon(s.ms, true, 2000, s.kontekst), { kw: 2, maa: true });
  assert.equal(s.siste.bilde.status, 'Varmer');
  // Boost, tvungen kjøring og avbrutt overstyring endrer ikke det: den står på
  s.b.boost(s.ms, 30); s.b.tvingSyklus(); s.minutter(40);
  s.b.staaPaa(s.ms, 1); s.minutter(5); s.b.avbrytBoost(s.ms);
  s.effekt = 3; s.minutter(90);
  assert.deepEqual(s.kall, ['paa']);
});

test('hver forutsetning for seg: mangler én, står releet på', () => {
  for (const mangler of [{ termostatC: 65 }, { fastMontert: false }, { utfallSikring: null }, { effekt: null }]) {
    const s = anlegg(oslo(2026, 11, 23, 12, 0), { ...ALT, ...mangler }, { bekreftet_ms: oslo(2026, 11, 23, 2, 0), siste_syklus: oslo(2026, 11, 23, 2, 0) });
    if (mangler.effekt === null) s.effekt = null;
    s.minutter(60 * 30);
    assert.deepEqual(s.kall, [], JSON.stringify(mangler));
    assert.equal(s.b.flytter(), false);
  }
  // Med alle fire på plass flytter appen oppvarmingen: utenfor vinduet uten strømtrekk slås den av
  const s = anlegg(oslo(2026, 11, 23, 12, 0), ALT, { bekreftet_ms: oslo(2026, 11, 23, 2, 0), siste_syklus: oslo(2026, 11, 23, 2, 0) });
  s.minutter(20);
  assert.deepEqual(s.kall, ['av']);
  assert.equal(s.b.flytter(), true);
  // Trekkes en bekreftelse tilbake mens releet er av, slås det på igjen med en gang
  s.b.settInnstillinger({ ...s.b.i, fastMontert: false });
  s.minutter(1);
  assert.deepEqual(s.kall, ['av', 'paa']);
  assert.match(s.b.m.logg.at(-1).grunn, /ikke bekreftet/);
});

test('oppgradering: et oppsett fra før vernet beholder alt, men slutter å slå av til det er bekreftet', () => {
  // Slik ligger det lagret fra 0.8.16: appen styrer, har lært varigheter, og har slått releet av for dagen
  const gammelTilstand = {
    siste_syklus: oslo(2026, 12, 18, 1, 40), har_trukket: true, startet: oslo(2026, 12, 17, 22, 0), tvungen: false, boost_til: null,
    under_siden: null, var_aktiv: false, var_mettet: false, siste_bryter: false, kritisk: false, billige: [],
    syklus: false, uten_effekt: 0, logg: [], varigheter: [205, 198, 220], morgen: null,
  };
  const gamleInnst = { prisstyring: true, vinduStart: '22:00', klarInnen: '05:00', legionellaAktiv: true, intervallDager: 7, maksDager: 10, ferieHvil: true, borteModus: 'hvil', klarForAnkomstTimer: 3 };
  const s = anlegg(oslo(2026, 12, 18, 14, 0), gamleInnst, gammelTilstand);
  s.bryter = false;
  // Den lærte historikken er med videre, og siste metning regnes som observert
  assert.deepEqual(s.b.m.varigheter, [205, 198, 220]);
  assert.equal(s.b.m.bekreftet_ms, oslo(2026, 12, 18, 1, 40));
  assert.equal(s.b.i.vinduStart, '22:00');
  s.tick();
  assert.deepEqual(s.kall, ['paa'], 'releet slås på ved første tick etter oppgraderingen');
  assert.equal(s.hendelser.filter((h) => h.type === 'forutsetninger' && h.varsle).length, 1);
  s.minutter(60 * 48);
  assert.deepEqual(s.kall, ['paa']);
  assert.equal(s.hendelser.filter((h) => h.type === 'forutsetninger').length, 1, 'det varsles bare én gang');
  // Eieren bekrefter forutsetningene: fra da av flyttes oppvarmingen som før
  s.b.settInnstillinger({ ...s.b.i, ...ALT });
  s.effekt = 2000; s.minutter(30); s.effekt = 3; s.minutter(13);
  assert.deepEqual(s.kall, ['paa', 'av']);
  assert.equal(s.siste.bilde.tillit, 'bekreftet');

  // Uten lærte varigheter er den gamle «sist varm» bare en antakelse (nyinstallert): ikke bekreftet
  const ny = new Bereder({ siste_syklus: oslo(2026, 12, 17, 14, 0), varigheter: [] }, { bryter: { enhet: 'vvb' }, effekt: MAALER });
  assert.equal(ny.m.bekreftet_ms, null);
});

test('nyinstallert med alt bekreftet: står på til den første fulle oppvarmingen er sett', () => {
  const s = anlegg(oslo(2026, 11, 23, 12, 0), ALT);
  s.minutter(60 * 20);
  assert.deepEqual(s.kall, [], 'ingen av-kommando før appen har sett termostaten koble ut');
  assert.equal(s.siste.bilde.status, 'Venter på første oppvarming');
  assert.equal(s.siste.bilde.tillit, 'ukjent');
  assert.match(s.siste.bilde.tillit_tekst, /Ingen full oppvarming er observert/);
  // Meldingen om taket er ikke et varsel: dette er vernet som virker som det skal
  const tak = s.hendelser.filter((h) => h.type === 'bereder_tak');
  assert.equal(tak.length, 1);
  assert.equal(tak[0].varsle, false);
  // Og den holder ikke av effekt i timevis til en tank som ikke trekker noe
  assert.deepEqual(s.b.reservasjon(s.ms, true, 0, s.kontekst), { kw: 0, maa: false });
  s.effekt = 2000; s.minutter(45); s.effekt = 3; s.minutter(13);
  assert.deepEqual(s.kall, ['av']);
  assert.equal(s.siste.bilde.tillit, 'bekreftet');
  assert.equal(s.b.m.tvungen, false);
});

test('skyggemodus og styring av: appen ser på, men sender ingen kommandoer', () => {
  const s = anlegg(oslo(2026, 11, 23, 12, 0), ALT, { bekreftet_ms: oslo(2026, 11, 23, 2, 0), siste_syklus: oslo(2026, 11, 23, 2, 0) });
  s.kontekst = { kanStyre: false };
  s.minutter(60 * 12);                                  // gjennom vinduet kl. 22
  s.bryter = false; s.minutter(60 * 12);
  s.b.boost(s.ms, 60); s.b.tvingSyklus(); s.b.staaPaa(s.ms, 2);
  s.minutter(60);
  assert.deepEqual(s.kall, []);
  assert.equal(s.siste.paa, null);
  assert.equal(s.siste.bilde.styrer, false);
  assert.match(s.siste.bilde.forklaring, /Appen rører ikke releet nå/);
  assert.ok(!s.typer().includes('forutsetninger') && !s.typer().includes('bereder_tak'));
  // Ingen effekt holdes av til en bereder appen ikke slår på
  assert.deepEqual(s.b.reservasjon(s.ms, false, 0, s.kontekst), { kw: 0, maa: false });
});

test('releet står av i halvannet døgn: eieren får vite det, også når appen ikke styrer', () => {
  for (const [innst, kontekst, tekst] of [
    [{ prisstyring: false }, {}, /Appen styrer den ikke nå/],
    [ALT, { kanStyre: false }, /Appen styrer den ikke nå/],
  ]) {
    const s = anlegg(oslo(2026, 11, 23, 12, 0), innst, { bekreftet_ms: oslo(2026, 11, 23, 2, 0), siste_syklus: oslo(2026, 11, 23, 2, 0) });
    s.kontekst = kontekst;
    s.bryter = false;
    s.minutter(60 * 35);
    assert.ok(!s.typer().includes('bereder_av'));
    s.minutter(61);
    const varsel = s.hendelser.filter((h) => h.type === 'bereder_av');
    assert.equal(varsel.length, 1);
    assert.equal(varsel[0].varsle, true);
    assert.match(varsel[0].tekst, /avslått i 36 timer/);
    assert.match(varsel[0].tekst, tekst);
    s.minutter(60 * 48);
    assert.equal(s.hendelser.filter((h) => h.type === 'bereder_av').length, 1, 'ett varsel per gang den står av');
    assert.deepEqual(s.kall, [], 'appen tvinger den ikke på når den ikke styrer');
    // Slås den på og av igjen, begynner tellingen på nytt
    s.bryter = true; s.minutter(5); s.bryter = false; s.minutter(60 * 37);
    assert.equal(s.hendelser.filter((h) => h.type === 'bereder_av').length, 2);
  }
});

test('feil som oppdages: element som trekker i 14 timer, og relé som ikke svarer', () => {
  const s = anlegg(oslo(2026, 11, 23, 22, 0), ALT, { bekreftet_ms: oslo(2026, 11, 23, 2, 0), siste_syklus: oslo(2026, 11, 23, 2, 0) });
  s.effekt = 2000;
  s.minutter(60 * 13 + 58);
  assert.ok(!s.typer().includes('feil'));
  s.minutter(5);
  const feil = s.hendelser.filter((h) => h.type === 'feil');
  assert.equal(feil.length, 1);
  assert.match(feil[0].tekst, /trukket strøm i 14 timer uten at termostaten har koblet ut/);
  assert.equal(s.siste.bilde.tillit, 'feil');
  assert.deepEqual(s.kall, [], 'en oppvarming avbrytes ikke — heller ikke nå');
  s.minutter(60 * 5);
  assert.equal(s.hendelser.filter((h) => h.type === 'feil').length, 1);
  // Termostaten kobler ut til slutt: feilen er over
  s.effekt = 3; s.minutter(13);
  assert.equal(s.siste.bilde.tillit, 'bekreftet');

  // Releet svarer ikke: etter en time sies det fra, én gang, og ingenting røres
  const r = anlegg(oslo(2026, 11, 23, 12, 0), ALT, { bekreftet_ms: oslo(2026, 11, 23, 2, 0), siste_syklus: oslo(2026, 11, 23, 2, 0) });
  r.bryter = null; r.effekt = null;
  r.minutter(59);
  assert.ok(!r.typer().includes('feil'));
  r.minutter(120);
  assert.equal(r.hendelser.filter((h) => h.type === 'feil').length, 1);
  assert.match(r.hendelser.find((h) => h.type === 'feil').tekst, /ikke svart på en time/);
  assert.equal(r.siste.bilde.tillit, 'ukjent');
  assert.deepEqual(r.kall, []);
  r.bryter = true; r.effekt = 0; r.minutter(2);
  r.bryter = null; r.minutter(61);
  assert.equal(r.hendelser.filter((h) => h.type === 'feil').length, 2, 'svarer det igjen og faller ut på nytt, varsles det på nytt');
});

test('uvanlig kort oppvarming teller ikke som bekreftet, og to på rad gir varsel', () => {
  const forrige = oslo(2026, 11, 23, 1, 0);
  const s = anlegg(oslo(2026, 11, 23, 21, 59), ALT, { bekreftet_ms: forrige, siste_syklus: forrige, varigheter: [110, 120, 130], av_siden: forrige });
  s.bryter = false;
  for (let natt = 0; natt < 2; natt++) {
    s.ms = oslo(2026, 11, 23 + natt, 22, 0) - MIN;
    s.minutter(1);
    assert.equal(s.bryter, true, `natt ${natt + 1}: på i vinduet`);
    // Elementet trekker med en gang, men stopper etter seks minutter
    s.effekt = 2000; s.minutter(6);
    s.effekt = 0; s.minutter(13);
    assert.equal(s.b.m.siste_kort, true);
    assert.equal(s.b.m.bekreftet_ms, forrige, 'den korte oppvarmingen flytter ikke «sist bekreftet»');
    assert.equal(s.siste.bilde.tillit, natt === 0 ? 'anslatt' : 'ukjent');
  }
  assert.match(s.hendelser.filter((h) => h.type === 'mettet')[0].tekst, /uvanlig kort/);
  const varsel = s.hendelser.filter((h) => h.type === 'kort_oppvarming');
  assert.equal(varsel.length, 1);
  assert.equal(varsel[0].varsle, true);
  assert.deepEqual(s.b.m.varigheter, [110, 120, 130], 'korte oppvarminger læres ikke');
  // Taket slår inn av seg selv: 36 timer etter forrige bekreftede står releet på til termostaten har koblet ut
  assert.equal(s.bryter, true);
  assert.ok(s.typer().includes('bereder_tak'));
  s.effekt = 2000; s.minutter(125); s.effekt = 0; s.minutter(13);
  assert.equal(s.siste.bilde.tillit, 'bekreftet');
  assert.equal(s.b.m.korte, 0);
});

test('et relé appen selv slapp på, kan den ta tilbake — ellers avbrytes aldri en oppvarming', () => {
  const s = anlegg(oslo(2026, 11, 23, 12, 0), ALT, { bekreftet_ms: oslo(2026, 11, 23, 2, 0), siste_syklus: oslo(2026, 11, 23, 2, 0) });
  s.minutter(20);
  assert.deepEqual(s.kall, ['av']);
  assert.equal(s.b.maaSlippes(false), true, 'appen slo av: den har ansvaret for at releet kommer på igjen');
  // Appen stopper og slipper releet på. Elementet starter. To minutter senere er appen tilbake.
  s.b.sluppet(s.ms, 'appen stopper');
  assert.equal(s.b.maaSlippes(false), false);
  s.bryter = true; s.effekt = 2000;
  s.minutter(2);
  assert.deepEqual(s.kall, ['av', 'av'], 'tar tilbake releet den selv slapp, og følger planen videre');
  // Slås den på av noen andre, er det en oppvarming som får gå ferdig
  s.minutter(30);
  s.bryter = true; s.effekt = 2000; s.minutter(60);
  assert.deepEqual(s.kall, ['av', 'av']);
  assert.match(s.siste.bilde.forklaring, /Slås ikke av før berederens egen termostat har koblet ut/);
  // Og et slipp som er eldre enn et kvarter, gir ingen rett til å avbryte
  const t = anlegg(oslo(2026, 11, 23, 12, 0), ALT, { bekreftet_ms: oslo(2026, 11, 23, 2, 0), siste_syklus: oslo(2026, 11, 23, 2, 0), siste_bryter: false });
  t.b.sluppet(t.ms - 16 * MIN, 'appen stopper');
  t.effekt = 2000; t.minutter(30);
  assert.deepEqual(t.kall, []);
});

test('tilfeldige døgn: ingen av-kommando bryter reglene, uansett hva som skjer', () => {
  // Et lite, fast tilfeldighetstall, så en feil kan kjøres på nytt
  let frø = 20261218;
  const tilf = () => { frø = (frø * 1664525 + 1013904223) >>> 0; return frø / 4294967296; };
  const valg = (liste) => liste[Math.floor(tilf() * liste.length)];
  let avKommandoer = 0;
  let ticks = 0;
  for (let runde = 0; runde < 60; runde++) {
    const innst = {
      termostatC: valg([75, 75, 75, 70, 65, null]), fastMontert: valg([true, true, true, false]), utfallSikring: valg(['auto_paa', 'auto_paa', 'ingen', 'godtatt', null]),
      effekt: valg([MAALER, MAALER, MAALER, null]), prisstyring: valg([true, true, true, false]), alltidPa: valg([false, false, false, true]),
      folgSpotpris: valg([true, false]), borteModus: valg(['paa', 'vindu', 'hvil']), fristSjekk: valg([true, false]),
    };
    const start = oslo(2026, 11, 2 + (runde % 20), Math.floor(tilf() * 24), 0);
    const tilstand = valg([{}, { bekreftet_ms: start - 5 * TIME, siste_syklus: start - 5 * TIME }, { bekreftet_ms: start - 50 * TIME, siste_syklus: start - 50 * TIME, varigheter: [100, 120, 140] }]);
    const s = anlegg(start, innst, { ...tilstand });
    s.bryter = valg([true, false]);
    for (let n = 0; n < 60 * 24 * 4; n++) {
      // Noe skjer av og til: måleren faller ut, noen slår av eller på, huset tømmes, timen blir trang
      const kast = tilf();
      if (kast < 0.002) s.bryter = valg([true, false, null]);
      else if (kast < 0.004) s.kontekst = { borte: valg([true, false]), ferie: valg([true, false]), trangt: valg([true, false]), norgespris: valg([true, false]), kanStyre: valg([true, true, true, false]) };
      else if (kast < 0.005) s.b.boost(s.ms, 60);
      else if (kast < 0.006) s.b.tvingSyklus();
      else if (kast < 0.007) s.b.staaPaa(s.ms, valg([0.5, 2, 10]));
      else if (kast < 0.008) s.b.avbrytBoost(s.ms);
      else if (kast < 0.0085) s.b.sluppet(s.ms, 'prøve');
      // Berederen: trekker strøm i perioder når releet står på, ellers ingenting. Av og til mangler målingen.
      if (innst.effekt === null) s.effekt = null;
      else if (s.bryter !== true) s.effekt = 0;
      else if (tilf() < 0.004) s.effekt = valg([2000, 2000, 0, 3, null]);
      if (s.bryter === null) s.bryter = tilf() < 0.05 ? true : null;

      const foer = { bryter: s.bryter, effekt: s.effekt, bekreftet: s.b.m.bekreftet_ms, kritisk: s.b.m.kritisk, eget: s.b.egetSlipp(s.ms + MIN), varMettet: s.b.m.var_mettet };
      s.ms += MIN;
      const r = s.tick();
      ticks += 1;
      if (r.paa !== false) continue;
      avKommandoer += 1;
      const hva = JSON.stringify({ runde, n, innst, foer, grunn: s.b.m.logg.at(-1) });
      // Reglene, skrevet opp på nytt her — uavhengig av koden som håndhever dem:
      assert.equal(s.kontekst.kanStyre === false, false, `av-kommando i skyggemodus: ${hva}`);
      assert.equal(vern.forutsetninger(s.b.i).ok, true, `av uten bekreftede forutsetninger: ${hva}`);
      assert.equal(innst.alltidPa, false, `av med «alltid på»: ${hva}`);
      assert.notEqual(foer.effekt, null, `av uten effektmåling: ${hva}`);
      assert.ok(foer.effekt <= 150 || foer.eget, `av mens elementet trekker strøm: ${hva}`);
      assert.equal(s.b.m.kritisk, false, `av med feil på berederen: ${hva}`);
      // Enten kobler termostaten ut nå (da er `bekreftet_ms` eller `siste_syklus` satt i dette ticket),
      // eller så er forrige bekreftede oppvarming høyst 36 timer gammel
      const mettetNaa = s.b.m.siste_syklus === s.ms;
      const timer = s.b.m.bekreftet_ms === null ? null : (s.ms - s.b.m.bekreftet_ms) / TIME;
      assert.ok(mettetNaa || s.b.m.var_mettet || (timer !== null && timer <= 36), `av uten bekreftet oppvarming siste 36 timer (${timer}): ${hva}`);
    }
  }
  assert.ok(ticks > 300000);
  assert.ok(avKommandoer > 50, `bare ${avKommandoer} av-kommandoer — prøven treffer ikke styringen`);
});
