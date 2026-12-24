'use strict';

/**
 * Etterprøvingen av forbruksprognosen per døgn, mot de to enkle reglene
 * «huset fortsetter som nå» og «huset følger mønsteret».
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Lastprofil } = require('../lib/profil');

const MIN = 60000;
const TIME = 60 * MIN;
const oslo = (...a) => kal.osloTilUtc(...a);
const naer = (a, b, slakk) => assert.ok(Math.abs(a - b) <= slakk, `${a} ≠ ${b}`);

/** Én måling i minuttet fra `fra` i `minutter` minutter; `last(ms)` gir kW. */
function kjor(p, fra, minutter, last) {
  for (let n = 0; n <= minutter; n++) p.observer(fra + n * MIN, last(fra + n * MIN));
}

test('helt jevn last: ingen bom, og de enkle reglene bommer heller ikke', () => {
  const p = new Lastprofil({});
  const fra = oslo(2026, 11, 2, 0);
  kjor(p, fra, 3 * 24 * 60, () => 1.2);
  const t = p.treff(fra + 3 * 24 * TIME, 7);
  assert.ok(t.n > 100, `etterprøvde prognoser: ${t.n}`);
  assert.equal(t.feil_kw, 0);
  assert.equal(t.snittbom_kw, 0);
  assert.equal(t.som_naa.feil_kw, 0);
  assert.equal(t.som_naa.n, t.n);
  // Mønsteret finnes ikke de aller første lukene, så regelen har litt færre prognoser å bli målt på
  assert.ok(t.monster.n > 0 && t.monster.n <= t.n);
  assert.equal(t.monster.feil_kw, 0);
  assert.ok(t.dogn >= 3 && t.dogn <= 4, `døgn med etterprøving: ${t.dogn}`);
});

test('et sprang midt i timen: «som nå» bommer med hele spranget, og tallet er regnet riktig', () => {
  const p = new Lastprofil({});
  const fra = oslo(2026, 11, 2, 12);
  // 0,5 kW fram til 12:20, deretter 2,5 kW ut timen.
  kjor(p, fra, 60, (ms) => (ms < fra + 20 * MIN ? 0.5 : 2.5));
  const dag = p.m._.dag['2026-11-02'];
  assert.ok(Array.isArray(dag) && dag.length === 9);
  // Prognosene fra 12:00, 12:05, 12:10 og 12:15 ble laget mens huset trakk 0,5 kW. Fasiten deres
  // er snittet fra de ble laget og ut timen. Fra 12:20 er lasten 2,5 kW, og «som nå» treffer.
  // Bom for «som nå» = fasit − 0,5:
  const fasit = (minFraStart) => {
    // Lasten mellom to målinger regnes som snittet av dem, så overgangen 12:19→12:20 teller 1,5 kW.
    const foer = Math.max(0, 19 - minFraStart) * 0.5;
    const overgang = minFraStart <= 19 ? 1.5 : 0;
    const etter = 40 * 2.5;
    return (foer + overgang + etter) / (60 - minFraStart);
  };
  const bommer = [0, 5, 10, 15].map((m) => fasit(m) - 0.5);
  const kvadrat = bommer.reduce((s, b) => s + b * b, 0);
  const t = p.treff(fra + 61 * MIN, 1);
  // Elleve prognoser i timen (12:00 … 12:50); de sju fra 12:20 bommer ikke med «som nå».
  assert.equal(t.som_naa.n, 11);
  naer(t.som_naa.feil_kw, Math.sqrt(kvadrat / 11), 0.002);
  naer(t.som_naa.snittbom_kw, bommer.reduce((s, b) => s + b, 0) / 11, 0.002);
  // Appens egne prognoser er ført for de samme elleve tidspunktene. (Bommen er en annen: fra
  // 12:05 lener prognosen seg på det første femminutterssnittet den har lært.)
  assert.equal(t.n, 11);
  assert.ok(t.feil_kw > 0);
});

test('med et lært mønster treffer prognosen bedre enn «som nå» når et avvik dør ut', () => {
  const p = new Lastprofil({});
  const fra = oslo(2026, 10, 5, 0);
  // Fire uker: 0,6 kW hele døgnet, bortsett fra en topp på 3 kW de ti første minuttene av
  // timen 17–18 hver dag. Ved 17:05 ligger huset langt over snittet for resten av timen.
  const last = (ms) => {
    const d = kal.osloDeler(ms);
    return d.time === 17 && d.minutt < 10 ? 3 : 0.6;
  };
  kjor(p, fra, 28 * 24 * 60, last);
  const slutt = fra + 28 * 24 * TIME;
  const uke = p.treff(slutt, 7);
  assert.ok(uke.n > 1000);
  assert.ok(uke.feil_kw < uke.som_naa.feil_kw, `appen ${uke.feil_kw} mot «som nå» ${uke.som_naa.feil_kw}`);
  // Perioder: 1 døgn er en del av 7, som er en del av 30
  const ett = p.treff(slutt, 1);
  const tretti = p.treff(slutt, 30);
  assert.ok(ett.n < uke.n && uke.n < tretti.n);
  assert.ok(tretti.dogn <= 30);
  // Døgn for døgn, eldst først, og bare døgn med etterprøving
  const rekke = p.treffPerDogn();
  assert.equal(rekke.length, 28);
  assert.deepEqual(rekke.map((d) => d.dato), [...rekke.map((d) => d.dato)].sort());
  assert.ok(rekke.every((d) => d.n > 0 && Number.isFinite(d.feil_kw) && Number.isFinite(d.som_naa_kw)));
  // De første døgnene bommer mer enn de siste: mønsteret er lært underveis
  assert.ok(rekke[rekke.length - 1].feil_kw <= rekke[0].feil_kw, `${rekke[0].feil_kw} → ${rekke[rekke.length - 1].feil_kw}`);
});

test('etterprøvingen er avgrenset til 35 døgn, og tåler ødelagt tilstand og en klokke som ikke er stilt', () => {
  const p = new Lastprofil({});
  const fra = oslo(2026, 9, 1, 0);
  kjor(p, fra, 40 * 24 * 60, () => 0.8);
  assert.equal(Object.keys(p.m._.dag).length, 35);
  assert.equal(p.treffPerDogn().length, 35);
  // Ingenting er etterprøvd i en periode uten data
  assert.equal(p.treff(oslo(2027, 6, 1, 12), 7), null);

  // Ødelagt lagret tilstand ryddes bort uten at resten går tapt
  const lagret = JSON.parse(JSON.stringify(p.m));
  lagret._.dag['2026-10-01'] = 'tull';
  lagret._.dag['2026-10-02'] = [1, 2, 3];
  lagret._.dag['2026-10-03'] = [1, 2, 3, 4, 5, 6, 7, 8, null];
  const igjen = new Lastprofil(lagret);
  assert.equal(Object.keys(igjen.m._.dag).length, 32);
  assert.ok(igjen.treff(fra + 40 * 24 * TIME, 30).n > 0);
  const rar = new Lastprofil({ _: { dag: [1, 2] } });
  assert.deepEqual(rar.m._.dag, {});
  assert.equal(rar.treff(fra, 7), null);
  assert.deepEqual(rar.treffPerDogn(), []);

  // Klokka er ikke stilt (1970): ingenting føres på et døgn som ikke finnes
  const ustilt = new Lastprofil({});
  kjor(ustilt, 5 * TIME, 3 * 60, () => 1);
  assert.deepEqual(ustilt.m._.dag, {});
  assert.ok(ustilt.m._.n > 0, 'reserven læres likevel');
});

test('prognoser som ventet da appen ble oppgradert, mangler «som nå» og teller bare for appen', () => {
  const fra = oslo(2026, 11, 2, 12);
  const gammel = { _: { vent: [{ fra, slutt: fra + TIME, kw: 1, monster: null, avvik: 0, sum: 0, tid: 0 }], sist: { ms: fra, kw: 1 }, akk: { luke: Math.floor(fra / (5 * MIN)), ms: fra, sum: 0, tid: 0 } } };
  const p = new Lastprofil(gammel);
  for (let n = 1; n <= 60; n++) p.observer(fra + n * MIN, 1);
  const rad = p.m._.dag['2026-11-02'];
  // Den gamle prognosen (uten `naa`) + de ti som ble laget etter oppgraderingen (12:05 … 12:50)
  assert.equal(rad[0], 11);
  assert.equal(rad[3], 10);
});
