'use strict';

/**
 * Regnereglene i innstillingssiden (settings/index.html), prøvd uten nettleser.
 *
 * Skriptet i siden lastes i en egen kontekst med et tomt `document`, og funksjonene som ikke
 * rører skjemaet prøves direkte: Norgespris år for år, om nettselskapet er valgt, teksten under
 * prisoversikten, tid i norsk tidssone, og at navn settes inn som tekst og ikke som HTML.
 * Det som trenger et skjema (lagring, henting som svikter, veiviseren) er prøvd i nettleser.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const { MotorKobling } = require('../kobling/motor');

const SIDE = fs.readFileSync(path.join(__dirname, '..', 'settings', 'index.html'), 'utf8');
const SKRIPT = /<script type="text\/javascript">([\s\S]*?)<\/script>/.exec(SIDE)[1];

/** Last skriptet i siden. Det eneste det gjør ved lasting er å melde seg som lytter på dokumentet. */
function lastSide() {
  const kontekst = vm.createContext({ document: { addEventListener() {} }, console });
  vm.runInContext(SKRIPT, kontekst, { filename: 'settings/index.html' });
  // Verdier laget i den andre konteksten sammenlignes som JSON, så de er vanlige objekter her.
  return (uttrykk, ...argumenter) => {
    kontekst.__arg = argumenter;
    const svar = vm.runInContext(`(${uttrykk})(...__arg)`, kontekst);
    return svar === undefined ? undefined : JSON.parse(JSON.stringify(svar));
  };
}
const side = lastSide();

/** Kjør `f` med prosessen stilt til en annen tidssone, slik en telefon i utlandet er. */
function iTidssone(sone, f) {
  const foer = process.env.TZ;
  process.env.TZ = sone;
  try { return f(); } finally { if (foer === undefined) delete process.env.TZ; else process.env.TZ = foer; }
}
const SONER = ['Europe/Oslo', 'UTC', 'America/Los_Angeles', 'Asia/Tokyo', 'Pacific/Auckland'];

// ---------------- Norgespris ----------------

test('Norgespris: avtaleåret er 2026 for hele første periode, deretter kalenderåret', () => {
  assert.equal(side('npAvtaleaar', '2025-10-01'), 2026);
  assert.equal(side('npAvtaleaar', '2026-12-31'), 2026);
  assert.equal(side('npAvtaleaar', '2027-01-01'), 2027);
  assert.equal(side('npAvtaleaar', '2031-05-05'), 2031);
});

test('Norgespris: skjemaet spør om årets avtale, og i desember også om neste års', () => {
  assert.deepEqual(side('npAarene', '2025-12-15'), [], 'første periode har ingen avtale per år');
  assert.deepEqual(side('npAarene', '2026-11-30'), []);
  assert.deepEqual(side('npAarene', '2026-12-01'), [2027]);
  assert.deepEqual(side('npAarene', '2026-12-31'), [2027]);
  assert.deepEqual(side('npAarene', '2027-01-01'), [2027]);
  assert.deepEqual(side('npAarene', '2027-06-15'), [2027]);
  assert.deepEqual(side('npAarene', '2027-12-01'), [2027, 2028], 'året er ikke skrevet inn som 2027: det regnes fra datoen');
  assert.deepEqual(side('npAarene', '2030-12-31'), [2030, 2031]);
});

test('Norgespris: en lagret avtale gjelder bare når datoen finnes og ligger i året', () => {
  assert.equal(side('npGyldig', '2027-01-06', 2027), '2027-01-06');
  assert.equal(side('npGyldig', '2027-01-06T12:00', 2027), '2027-01-06', 'avtaler lagret med klokkeslett leses også');
  assert.equal(side('npGyldig', '2027-12-31', '2027'), '2027-12-31');
  for (const ugyldig of ['2026-12-31', '2028-01-01', '2027-02-30', '2027-13-01', 'ikke en dato', '', null, undefined, true, 2027]) {
    assert.equal(side('npGyldig', ugyldig, 2027), null, `${JSON.stringify(ugyldig)} er ikke en avtale for 2027`);
  }
});

test('Norgespris: datoen som foreslås er 1. januar til og med 20. januar, ellers dagens dato', () => {
  assert.equal(side('npStandardFra', '2026-12-18', 2027), '2027-01-01', 'bestilt på forhånd');
  assert.equal(side('npStandardFra', '2027-01-05', 2027), '2027-01-01');
  assert.equal(side('npStandardFra', '2027-01-20', 2027), '2027-01-01', 'til og med 20. januar gjelder avtalen fra 1. januar');
  assert.equal(side('npStandardFra', '2027-01-21', 2027), '2027-01-21', 'senere bestillinger gjelder fra dagen de er mottatt');
  assert.equal(side('npStandardFra', '2027-06-03', 2027), '2027-06-03');
  assert.equal(side('npStandardFra', '2027-12-10', 2028), '2028-01-01');
  assert.equal(side('npStandardFra', '2028-01-25', 2028), '2028-01-25');
});

test('Norgespris: varselet gjelder den som hadde Norgespris og mangler avtale for året', () => {
  // (dagens dato, hadde Norgespris i 2026, årene det er lagt inn avtale for)
  const varselAar = (idag, hadde2026, bestilt) => side('(i, h, b) => npVarselAar(i, h, (a) => b.includes(a))', idag, hadde2026, bestilt);
  assert.equal(varselAar('2026-12-18', true, []), 2027);
  assert.equal(varselAar('2026-12-18', false, []), null, 'har ikke hatt Norgespris: ingenting å fornye');
  assert.equal(varselAar('2026-11-30', true, []), null, 'før desember 2026 spørres det ikke');
  assert.equal(varselAar('2026-12-18', true, [2027]), null, 'avtalen for 2027 er lagt inn');
  assert.equal(varselAar('2027-03-01', true, []), 2027, 'varselet står til avtalen er lagt inn');
  assert.equal(varselAar('2027-12-05', true, [2027]), 2028, 'året etter: avtalen for 2028 mangler');
  assert.equal(varselAar('2027-12-05', false, [2027]), 2028);
  assert.equal(varselAar('2027-12-05', false, []), null);
  assert.equal(varselAar('2028-02-01', false, [2028]), null);
});

test('Norgespris: tekstene nevner datoer bare for år der reglene er kunngjort', () => {
  assert.equal(side('npVarsel', 2027), 'Norgespris må bestilles på nytt for 2027 (fra 5. januar). Uten avtale for 2027 regner appen strømstøtte fra 1. januar.');
  assert.equal(side('npVarsel', 2028), 'Norgespris må bestilles på nytt for 2028. Uten avtale for 2028 regner appen strømstøtte fra 1. januar.');
  assert.equal(side('npHjelp', 2027), 'Norgespris må bestilles på nytt for 2027 (Elhub Min side, åpner 5. januar 2027). Bestillinger til og med 20. januar 2027 gjelder fra 1. januar; senere bestillinger gjelder fra dagen de er mottatt.');
  assert.equal(side('npHjelp', 2028), 'Avtalen gjelder fra datoen den er registrert med.');
  assert.equal(side('npDatotekst', '2027-01-06T12:00'), '6. januar 2027');
  assert.equal(side('npDatotekst', '2031-12-24'), '24. desember 2031');
  assert.equal(side('npDatotekst', 'tull'), '');
});

test('siden nevner ikke en sats for Norgespris, og skriver ikke «KI»', () => {
  const synlig = SIDE.replace(/<script[\s\S]*?<\/script>/g, '').replace(/<style[\s\S]*?<\/style>/g, '').replace(/<[^>]+>/g, ' ');
  for (const tekst of [synlig, SKRIPT]) {
    assert.doesNotMatch(tekst, /\b(40|45|50|56[,.]25)\s*øre/, 'satsen hører hjemme i appen, ikke i siden');
    assert.doesNotMatch(tekst, /\bKI\b/);
  }
});

// ---------------- Nettselskap ----------------

test('nettselskapet regnes ikke som valgt bare fordi appen har Elvia som standard', () => {
  assert.equal(side('nettValgt', null), false);
  assert.equal(side('nettValgt', {}), false);
  assert.equal(side('nettValgt', { nettselskap: 'elvia', boligtype: 'bolig' }), false, 'ny installasjon: ingen har valgt');
  assert.equal(side('nettValgt', { nettselskap: 'elvia', maalerEnhet: null }), true, 'Strøm er lagret før, med Elvia');
  assert.equal(side('nettValgt', { nettselskap: 'elvia', maalerEnhet: 'maaler1' }), true);
  assert.equal(side('nettValgt', { nettselskap: 'bkk' }), true);
  assert.equal(side('nettValgt', { nettselskap: null, maalerEnhet: 'maaler1' }), false);
  // Sier appen fra selv, er det det som gjelder.
  assert.equal(side('nettValgt', { nettselskap: 'elvia', nettselskapValgt: true }), true);
  assert.equal(side('nettValgt', { nettselskap: 'bkk', nettselskapValgt: false }), false);
});

// ---------------- Prisoversikten ----------------

test('teksten under prisoversikten sier strømstøtte bare når prisen har strømstøtte i seg', () => {
  assert.equal(side('prisnote', { har_norgespris: false, norgespris_aktiv: false }, true, false), 'Det én kWh til koster, med nettleie og strømstøtte · i dag');
  assert.equal(side('prisnote', { har_norgespris: true, norgespris_aktiv: true }, true, true), 'Det én kWh til koster, med nettleie og Norgespris · i dag og i morgen');
  assert.equal(side('prisnote', { har_norgespris: true, norgespris_aktiv: false }, true, false), 'Det én kWh til koster, med nettleie (Norgespris-taket for måneden er nådd) · i dag');
  assert.equal(side('prisnote', null, true, true), 'Det én kWh til koster, med nettleie og strømstøtte · i dag og i morgen');
  assert.equal(side('prisnote', { har_norgespris: true, norgespris_aktiv: true }, false, false), 'Ingen priser ennå.');
});

// ---------------- Tid ----------------

test('klokkeslett og datoer vises i norsk tid, uansett hvilken tidssone telefonen står i', () => {
  const vinter = Date.UTC(2026, 11, 18, 10, 20);     // 11:20 i Norge
  const sommer = Date.UTC(2027, 6, 1, 10, 20);       // 12:20 i Norge
  const nyttaar = Date.UTC(2026, 11, 31, 23, 30);    // 00:30 1. januar i Norge
  for (const sone of SONER) {
    iTidssone(sone, () => {
      const s = lastSide();
      assert.match(s('klokkeslett', vinter), /^11[:.]20$/, sone);
      assert.match(s('klokkeslett', sommer), /^12[:.]20$/, sone);
      assert.match(s('datoOgKlokke', vinter), /^18\. des\.?,? (kl\. )?11[:.]20$/, sone);
      assert.equal(s('norskDato', vinter), '2026-12-18', sone);
      assert.equal(s('norskDato', nyttaar), '2027-01-01', `${sone}: avtaleåret skifter ved norsk midnatt`);
      assert.equal(s('norskDato', Date.UTC(2027, 5, 30, 22, 30)), '2027-07-01', sone);
    });
  }
});

test('et tidspunkt skrevet i skjemaet leses som norsk tid, også over sommertidsskiftene', () => {
  for (const sone of SONER) {
    iTidssone(sone, () => {
      const s = lastSide();
      assert.equal(s('fraNorskTid', '2026-12-18T11:20'), Date.UTC(2026, 11, 18, 10, 20), sone);
      assert.equal(s('fraNorskTid', '2027-07-01T12:20'), Date.UTC(2027, 6, 1, 10, 20), sone);
      // Sommertid begynner 28. mars 2027 kl. 02:00 og slutter 31. oktober 2027 kl. 03:00.
      assert.equal(s('fraNorskTid', '2027-03-28T01:30'), Date.UTC(2027, 2, 28, 0, 30), sone);
      assert.equal(s('fraNorskTid', '2027-03-28T03:30'), Date.UTC(2027, 2, 28, 1, 30), sone);
      assert.equal(s('fraNorskTid', '2027-10-31T01:00'), Date.UTC(2027, 9, 30, 23, 0), sone);
      assert.equal(s('fraNorskTid', '2027-10-31T04:00'), Date.UTC(2027, 9, 31, 3, 0), sone);
      // Det som leses, vises igjen som det ble skrevet.
      for (const skrevet of ['2026-12-24T16:00', '2027-06-21T08:15', '2027-03-28T12:00', '2027-10-31T12:00']) {
        const ms = s('fraNorskTid', skrevet);
        assert.equal(s('norskDato', ms), skrevet.slice(0, 10), `${sone}: ${skrevet}`);
        assert.match(s('klokkeslett', ms), new RegExp(`^${skrevet.slice(11, 13)}[:.]${skrevet.slice(14, 16)}$`), `${sone}: ${skrevet}`);
      }
      assert.equal(s('fraNorskTid', ''), null);
      assert.equal(s('fraNorskTid', '2027-01-01'), null, 'uten klokkeslett er det ikke et tidspunkt');
      assert.equal(s('fraNorskTid', null), null);
    });
  }
});

// ---------------- Tekst og tall ----------------

test('navn settes inn som tekst: tegn som betyr noe i HTML skrives om', () => {
  assert.equal(side('tekst', '<img src=x onerror="a()">'), '&lt;img src=x onerror=&quot;a()&quot;&gt;');
  assert.equal(side('tekst', "Kari & Ola's rom"), 'Kari &amp; Ola&#39;s rom');
  assert.equal(side('tekst', null), '');
  assert.equal(side('tekst', undefined), '');
  assert.equal(side('tekst', 0), '0');
  assert.equal(side('tekst', 'Stue'), 'Stue');
});

test('tall vises med komma, og det som ikke er et tall vises som strek', () => {
  assert.equal(side('komma', 1.234), '1,23');
  assert.equal(side('komma', 21, 1), '21,0');
  assert.equal(side('komma', 5.5, 0), '6');
  for (const ikkeTall of [null, undefined, 'x', NaN]) assert.equal(side('komma', ikkeTall), '–');
});

// ---------------- Skjemaet og appen er enige ----------------

test('skjemaet og appen har samme grenser for romtemperatur', () => {
  const [min, maks] = side('() => [ROMTEMP_MIN, ROMTEMP_MAKS]');
  assert.deepEqual([min, maks], [5, 35]);
  const lager = {};
  const app = { homey: { settings: { get: (k) => lager[k], set: (k, v) => { lager[k] = JSON.parse(JSON.stringify(v)); } } }, log() {}, error(e) { throw e; } };
  const kobling = new MotorKobling(app);
  const rom = (dag, natt) => ({ key: 'stue', navn: 'Stue', dag, natt, termostater: ['ovn'] });
  // Grensene skjemaet slipper gjennom, lagres urørt …
  let svar = kobling.settInnstillinger({ soner: [rom(min, maks)] });
  assert.equal(svar.rettet, undefined);
  assert.deepEqual([lager.motor.soner[0].dag, lager.motor.soner[0].natt], [min, maks]);
  // … og det første skjemaet avviser, lagres heller ikke av appen.
  svar = kobling.settInnstillinger({ soner: [rom(min - 0.5, maks + 0.5)] });
  assert.deepEqual(svar.rettet.map((r) => r.felt).sort(), ['dag', 'natt']);
  assert.deepEqual([lager.motor.soner[0].dag, lager.motor.soner[0].natt], [min, maks], 'de forrige verdiene står');
});

test('feltene skjemaet setter grenser på, har de samme grensene i siden', () => {
  // Dag og natt i hvert rom tegnes av skriptet: grensene skal komme fra de samme to tallene.
  assert.match(SKRIPT, /data-f="dag"[^>]*min="\$\{ROMTEMP_MIN\}"[^>]*max="\$\{ROMTEMP_MAKS\}"/);
  assert.match(SKRIPT, /data-f="natt"[^>]*min="\$\{ROMTEMP_MIN\}"[^>]*max="\$\{ROMTEMP_MAKS\}"/);
});

// ---------------- Siden henger sammen ----------------

test('hvert felt skriptet slår opp med fast navn, finnes i siden', () => {
  const html = SIDE.replace(/<script type="text\/javascript">[\s\S]*?<\/script>/, '');
  const finnes = new Set([...html.matchAll(/\sid="([^"$]+)"/g)].map((m) => m[1]));
  // Felt som skriptet selv tegner (veiviseren, rommene, Norgespris per år)
  const tegnet = new Set([...SKRIPT.matchAll(/\sid="([^"$]+)"/g)].map((m) => m[1]));
  const brukt = new Set([...SKRIPT.matchAll(/\bel\('([^']+)'\)/g)].map((m) => m[1]));
  assert.ok(brukt.size > 100, `fant bare ${brukt.size} oppslag: mønsteret treffer ikke lenger`);
  const mangler = [...brukt].filter((id) => !finnes.has(id) && !tegnet.has(id));
  assert.deepEqual(mangler, [], 'skriptet slår opp felt som ikke finnes');
});

test('ingen id står to ganger i siden', () => {
  const html = SIDE.replace(/<script type="text\/javascript">[\s\S]*?<\/script>/, '');
  const sett = new Map();
  for (const m of html.matchAll(/\sid="([^"$]+)"/g)) sett.set(m[1], (sett.get(m[1]) || 0) + 1);
  assert.deepEqual([...sett].filter(([, n]) => n > 1).map(([id]) => id), []);
});
