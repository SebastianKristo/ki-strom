'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { funn, dekning, somTekst } = require('../lib/diagnose');
const { Rommodeller, ferdigLaert } = require('../lib/rommodell');

const NAA = Date.UTC(2026, 11, 9, 10);
const termostat = (id, ekstra = {}) => ({ id, navn: id, rolle: 'termostat', klasse: 'thermostat', tilgjengelig: true,
  kap: { target_temperature: { verdi: 22, min: 5, maks: 30, steg: 0.5 }, measure_temperature: { verdi: 20, oppdatert: NAA - 600000 }, ...ekstra } });
const rom = (over = {}) => {
  const t = termostat('Stue ovn');
  return { sone: { key: 'stue', navn: 'Stue', type: 'panel', nominell: 1, aapning: [{ enhet: 'v' }] }, termostater: [t], maalere: [],
    tempkilde: { enhet: t, kap: 'measure_temperature' }, maaling: { temp: 20, settpunkt: 22, effektW: null },
    modell: { laert: false, mangler: 'ensidig', n: 586, nVarm: 40, nKald: 1, r: 2, k: 0.08, feil: 0.3, sikkerhet: 0.2 },
    raa: { kandidater: [], siste: [], omlaeringer: 0 }, tid: { dag: 1, i: { varmer: 10, staar: 5, ukjent: 85 }, forrige: null }, ...over };
};
const tekster = (r) => funn(r, NAA).map((f) => f.tekst).join('\n');

test('ovn uten effektmåling: sier det, og hvor lite av tiden appen vet noe', () => {
  const t = tekster(rom());
  assert.match(t, /ingen effektmåling/);
  assert.match(t, /vet det bare 15 % av tiden/);
  assert.match(t, /Effektmåler for ovnen/);
  assert.match(t, /nesten ikke sett rommet kjøle seg ned med ovnen av \(1 av 586/);
  assert.deepEqual(dekning(rom().tid), { maalt: 0, antatt: 0.15, ukjent: 0.85, uten_temp: 0, varmer: 0.1, staar: 0.05 });
});

test('termostat som ikke svarer kommer først, og gammel temperatur varsles', () => {
  const t = termostat('Bad', { measure_temperature: { verdi: 24, oppdatert: NAA - 7 * 3600000 } });
  t.tilgjengelig = false; t.utilgjengelig = 'Offline';
  const f = funn(rom({ termostater: [t], tempkilde: { enhet: t, kap: 'measure_temperature' } }), NAA);
  assert.equal(f[0].alvor, 'feil');
  assert.match(f[0].tekst, /Bad svarer ikke i Homey \(«Offline»\)/);
  assert.match(f.map((x) => x.tekst).join('\n'), /ikke oppdatert på 7 timer/);
});

test('måler som ikke måler ovnen, måler for mye, eller bare en del av varmen', () => {
  const plugg = { id: 'p', navn: 'Plugg', tilgjengelig: true, kap: { measure_power: { verdi: 3, oppdatert: NAA - 60000 } } };
  const dod = tekster(rom({ maalere: [plugg], maaling: { temp: 19, settpunkt: 22, effektW: 3 }, tid: { dag: 1, i: { maalt: 100 } } }));
  assert.match(dod, /ber om 22 °C og rommet er 19 °C, men måleren viser 3 W/);
  assert.doesNotMatch(dod, /ingen effektmåling/);
  assert.match(tekster(rom({ maalere: [plugg], raa: { pmaks_kw: 3.4, siste: [], kandidater: [] } })), /opptil 3,4 kW, men ovnen er satt til 1 kW/);
  const gulv = termostat('Gulv', { measure_power: { verdi: 300, oppdatert: NAA } });
  const begge = rom({ termostater: [termostat('Panel'), gulv], maalere: [gulv] });
  assert.match(tekster(begge), /Bare 1 av 2 varmekilder i rommet måles \(Panel måles ikke\)/);
});

test('termostater som er uenige, måler som henger, og termostater som er borte', () => {
  const fyr = termostat('Stue Oljefyr', { measure_temperature: { verdi: 23.4, oppdatert: NAA } });
  const panel = termostat('Stue Panelovn', { measure_temperature: { verdi: 20.4, oppdatert: NAA } });
  const t = tekster(rom({ termostater: [fyr, panel], tempkilde: { enhet: fyr, kap: 'measure_temperature' } }));
  assert.match(t, /måler forskjellig: Stue Oljefyr 23,4 °C, Stue Panelovn 20,4 °C\. Appen bruker Stue Oljefyr/);
  const adax = { ...termostat('Panelovn', { measure_power: { verdi: 800, oppdatert: Date.UTC(2026, 2, 25) } }), henger: true };
  const h = tekster(rom({ termostater: [adax], maalere: [adax], tempkilde: { enhet: adax, kap: 'measure_temperature' } }));
  assert.match(h, /Panelovn viser 800 W, men verdien har ikke endret seg siden 25\. mar/);
  assert.match(h, /appen ser bort fra den/);
  const av = { ...termostat('Fyr', { measure_power: { verdi: 0, oppdatert: NAA - 48 * 3600000 } }), henger: false };
  assert.doesNotMatch(tekster(rom({ termostater: [av], maalere: [av] })), /ikke meldt|ikke endret/);
  const borte = funn(rom({ termostater: [], tempkilde: null }), NAA);
  assert.equal(borte.length, 1);
  assert.match(borte[0].tekst, /Hent rom fra Homey-sonene/);
});

test('effekt fra telleren, valgt måler foran en som henger, og dørsensor som står som åpen', () => {
  const adax = { ...termostat('Panelovn', { measure_power: { verdi: 800, oppdatert: Date.UTC(2026, 2, 25) }, meter_power: { verdi: 4.7, oppdatert: NAA } }), henger: true, fra_teller_w: 230 };
  const dor = { id: 'd', navn: 'Verandadør', kontakt: 'alarm_contact', tilgjengelig: true, kap: { alarm_contact: { verdi: true, oppdatert: NAA - 23 * 3600000 } } };
  const t = tekster(rom({ termostater: [adax], maalere: [adax], kontakter: [dor], tempkilde: { enhet: adax, kap: 'measure_temperature' }, tid: { i: { maalt: 10 } } }));
  assert.match(t, /regner effekten fra ovnens kWh-teller i stedet \(230 W nå\)/);
  assert.match(t, /Verandadør har stått som åpen siden 8\. des/);
  const taus = { id: 'c', navn: 'Soverom Dør', kontakt: 'alarm_contact', tilgjengelig: true, kap: { alarm_contact: { verdi: false, oppdatert: NAA - 21 * 86400000 }, measure_battery: { verdi: 100, oppdatert: NAA - 20 * 86400000 } } };
  const vindu = { ...taus, navn: 'Soveromsvindu' };
  assert.match(tekster(rom({ termostater: [adax], kontakter: [taus] })), /Soverom Dør har ikke meldt noe siden 19\. nov.*20 døgn/);
  assert.doesNotMatch(tekster(rom({ termostater: [adax], kontakter: [vindu] })), /ikke meldt noe/);
  assert.doesNotMatch(t, /ingen effektmåling/);
  // Med en valgt stikkontakt brukes den, og det sies ikke at den måler feil selv om den viser null akkurat nå
  const plugg = { id: 'p', navn: 'Stikkontakt', tilgjengelig: true, henger: false, kap: { measure_power: { verdi: 0.6, oppdatert: NAA } } };
  const v = tekster(rom({ termostater: [{ ...adax, erstattet: true, fra_teller_w: null }], maalere: [{ ...adax, erstattet: true, fra_teller_w: null }, plugg], tid: { i: { maalt: 10 } } }));
  assert.match(v, /bruker måleren du har valgt for rommet/);
  assert.doesNotMatch(v, /neppe|ingen effektmåling|kWh-teller/);
});

test('modellen: bommer, tall på grensen, og ovn som ikke ser ut til å virke', () => {
  assert.match(tekster(rom({ modell: { laert: false, mangler: 'bommer', n: 553, nVarm: 50, nKald: 50, feil: 1.096 } })), /bommer 1,1 °C i timen/);
  const raa = { valgt_treghet_t: 0, kandidater: [{ treghet_t: 0, paa_grense: ['r'], usikkerhet: { r: 0.4 } }], omlaeringer: 4,
    siste: [0, 1, 2, 3, 4, 5].map((n) => ({ ms: NAA - n * 3600000, t: 1, y: n % 2 ? 0.3 : 0.31, u: n % 2 ? 1 : 0, diff: 20, e: 0.1 })) };
  const t = tekster(rom({ modell: { laert: false, mangler: 'usikker', n: 173, nVarm: 30, nKald: 30, r: 0.05, k: 0.08, feil: 0.3 }, raa }));
  assert.match(t, /ovnens virkning har stoppet på en grense/);
  assert.match(t, /steg ikke temperaturen raskere med ovnen på/);
  assert.match(t, /lært rommet på nytt 4 ganger/);
  assert.match(tekster(rom({ modell: { laert: true, n: 300, sikkerhet: 0.92, feil: 0.12 } })), /Rommet er lært \(92 % sikker\)/);
});

test('rommodellen tar vare på de siste vinduene, og rapporten kan leses', () => {
  const m = new Rommodeller({});
  let temp = 18;
  for (let n = 0; n < 60 * 30; n++) {
    const paa = Math.floor(n / 240) % 2 === 0;
    temp += (paa ? 2.0 : 0) / 60 - 0.06 * (temp - 0) / 60;
    m.observer('stue', { ms: NAA + n * 60000, temp: Math.round(temp * 2) / 2, ute: 0, u: paa ? 1 : 0, vind: 0, effektKw: paa ? 1 : 0 });
  }
  const raa = m.diagnose('stue');
  assert.ok(raa.siste.length > 5 && raa.siste.length <= 16);
  assert.equal(raa.kandidater.length, 3);
  assert.ok(raa.siste.every((v) => Number.isFinite(v.y) && Number.isFinite(v.e) && v.u >= 0));
  const r = { ...rom({ modell: m.modell('stue'), raa }), key: 'stue', navn: 'Stue', enheter: [termostat('Stue ovn')] };
  r.funn = funn(r, NAA);
  const tekst = somTekst({ versjon: '0.6.6', ms: NAA, rom: [r], motor: { status: 'gronn' }, strom: { nettselskap: 'Elvia' }, bereder: null, logg: [{ ms: NAA, tekst: 'Stue: test' }] });
  assert.match(tekst, /^Strømstyrer 0\.6\.6 — diagnose/);
  assert.match(tekst, /== Stue ==/);
  assert.match(tekst, /Siste vinduer/);
  assert.match(tekst, /Enhet \[termostat\] Stue ovn/);
  assert.match(tekst, /target_temperature = 22 \(min 5, maks 30, steg 0.5\)/);
  assert.ok(ferdigLaert);
});

test('diagnosen sier om huset regnes som tomt, og hva appen vil med hvert rom og hvorfor — uten navn på personer', () => {
  const rom = { navn: 'Bad', funn: [], sone: { type: 'gulv', nominell: 0.6, dag: 24, natt: 24, profil: 'konstant', prio: 2 }, maaling: { temp: 18.2, settpunkt: 12, effektW: 0 },
    modell: { n: 0, nVarm: 0, nKald: 0, laert: true, sikkerhet: 0.8 }, raa: {}, enheter: [], tid: null, valg: { settpunkt: 12, handling: 'normal', forklaring: 'Bortemodus — laveste temperatur. Rommet er på måltemperatur', grunn: 'Bortemodus — laveste temperatur' } };
  const d = { versjon: '1', ms: NAA, rom: [rom], hus: { modus: 'Borte', borte: true, borte_siden: new Date(NAA).toISOString(), hjemkomst: null, hjemme: 0, ute: 3, ukjent: 1 } };
  const tekst = somTekst(d);
  assert.match(tekst, /Appen vil: 12 °C — Bortemodus — laveste temperatur\. Rommet er på måltemperatur\n/);
  assert.match(tekst, /== Hus ==\nBorte \(bortemodus er på\)\. Hjemme: 0, ute: 3, ukjent: 1\.\nTomt siden .+\nIngen hjemkomst er satt\./);
});
