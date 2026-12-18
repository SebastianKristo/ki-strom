'use strict';

/**
 * Lever strømmåleren? En måler som har falt ut, viser den siste verdien sin til den kommer
 * tilbake. Her prøves reglene for når verdiene ikke lenger er målinger (lib/maalerkilde.js).
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const {
  velgKilde, maalerLiv, tausGrense, tidspunkt, erStromkapabilitet, MAKS_ALDER_MS, MAKS_TAUS_MS,
  ingenUvist, summerUvist, skyldigFra, stilleMaaling, opplosning, MAKS_UVIST_KWH, MIN_SKYLDIG_KWH, MAKS_SUM_MS, STILLE_MS,
} = require('../lib/maalerkilde');

const MIN = 60000;
const TIME = 3600000;
const naa = 500000 * TIME;

test('en måler som er utilgjengelig, eller har tidd for lenge mens den viser forbruk, lever ikke', () => {
  // Meldte for ett minutt siden: lever
  assert.deepEqual(maalerLiv({ tilgjengelig: true, nyestMs: naa - MIN, effekt: 2000, naa }), { lever: true, alderS: 60, grunn: 'ok' });
  // Et kvarter er grensen: 15 min går, 16 min gjør ikke
  assert.equal(MAKS_ALDER_MS, 15 * MIN);
  assert.equal(maalerLiv({ tilgjengelig: true, nyestMs: naa - 15 * MIN, effekt: 2000, naa }).lever, true);
  assert.deepEqual(maalerLiv({ tilgjengelig: true, nyestMs: naa - 16 * MIN, effekt: 2000, naa }), { lever: false, alderS: 960, grunn: 'taus' });
  // Eksport (negativ effekt) er også en verdi som skulle ha endret seg
  assert.equal(maalerLiv({ tilgjengelig: true, nyestMs: naa - 16 * MIN, effekt: -3000, naa }).grunn, 'taus');
  // Homey har merket enheten utilgjengelig: da hjelper det ikke at verdiene er ferske
  assert.deepEqual(maalerLiv({ tilgjengelig: false, nyestMs: naa - MIN, effekt: 2000, naa }), { lever: false, alderS: 60, grunn: 'utilgjengelig' });
  // Ikke lest ennå (appen har nettopp startet)
  assert.deepEqual(maalerLiv({ tilgjengelig: null, nyestMs: null, effekt: null, naa }), { lever: false, alderS: null, grunn: 'ikke_lest' });
});

test('tre ting regnes ikke som taushet: null forbruk, ingen tidspunkter fra Homey, og ingen effektmåling', () => {
  // En hytte som står tom viser 0 W i dagevis — måleren har ikke noe nytt å melde
  assert.deepEqual(maalerLiv({ tilgjengelig: true, nyestMs: naa - 30 * TIME, effekt: 0, naa }), { lever: true, alderS: 108000, grunn: 'ok' });
  assert.equal(maalerLiv({ tilgjengelig: true, nyestMs: naa - 30 * TIME, effekt: 4, naa }).lever, true);
  // Homey oppgir ingen tidspunkter: da kan ikke taushet måles, og måleren regnes som levende
  assert.deepEqual(maalerLiv({ tilgjengelig: true, nyestMs: null, effekt: 2000, naa }), { lever: true, alderS: null, grunn: 'ok' });
  // Bare kWh-register: taushet kan ikke skilles fra et hus som ikke bruker strøm
  assert.equal(maalerLiv({ tilgjengelig: true, nyestMs: naa - 30 * TIME, effekt: null, naa }).lever, true);
});

test('grensen for taushet følger hvor ofte måleren pleier å melde, mellom et kvarter og tre timer', () => {
  assert.equal(tausGrense([]), 15 * MIN);
  assert.equal(tausGrense(undefined), 15 * MIN);
  assert.equal(tausGrense([10000, 2500, 10000]), 15 * MIN);                 // HAN-leser: sekunder mellom meldingene
  assert.equal(tausGrense([15 * MIN, 15 * MIN, 15 * MIN]), 45 * MIN);       // skytjeneste hvert kvarter
  assert.equal(tausGrense([TIME, TIME, TIME]), MAKS_TAUS_MS);               // hver time: tre timer
  assert.equal(tausGrense([5 * TIME, 5 * TIME]), 3 * TIME);                 // aldri over tre timer
  // Ett langt utfall blant oppholdene flytter ikke grensen
  assert.equal(tausGrense([10000, 10000, 14 * TIME, 10000, 10000]), 15 * MIN);
  assert.equal(tausGrense([MIN, 14 * TIME]), 15 * MIN);
  assert.equal(tausGrense([NaN, -5, 0]), 15 * MIN);
  // En måler som melder hvert kvarter lever etter 30 min, men ikke etter 50
  const grenseMs = tausGrense([15 * MIN, 15 * MIN, 15 * MIN]);
  assert.equal(maalerLiv({ tilgjengelig: true, nyestMs: naa - 30 * MIN, effekt: 2000, naa, grenseMs }).lever, true);
  assert.equal(maalerLiv({ tilgjengelig: true, nyestMs: naa - 50 * MIN, effekt: 2000, naa, grenseMs }).grunn, 'taus');
});

test('en måler som ikke lever, måler ingenting: kilden er «ingen» uansett hva den sist viste', () => {
  const felles = { harRegister: true, energi: 1234, energiEndretMs: naa - 10 * MIN, effekt: 6000, naa };
  assert.deepEqual(velgKilde({ ...felles, lever: false }), { kilde: 'ingen', stille: false });
  // … også når registeret har stått stille lenge (det ville ellers gitt «effekt»), og uten register
  assert.deepEqual(velgKilde({ ...felles, energiEndretMs: naa - 5 * TIME, lever: false }), { kilde: 'ingen', stille: false });
  assert.deepEqual(velgKilde({ harRegister: false, energi: null, energiEndretMs: null, effekt: 6000, naa, lever: false }), { kilde: 'ingen', stille: false });
  // En levende måler velges som før — også når `lever` ikke er oppgitt
  assert.deepEqual(velgKilde({ ...felles, lever: true }), { kilde: 'register', stille: false });
  assert.deepEqual(velgKilde(felles), { kilde: 'register', stille: false });
  assert.deepEqual(velgKilde({ ...felles, energiEndretMs: naa - 5 * TIME }), { kilde: 'effekt', stille: true });
});

test('tidspunkt fra Homey tolkes enten det er et Date, en tekst eller millisekunder', () => {
  const ms = Date.parse('2026-11-24T10:00:00.000Z');
  assert.equal(tidspunkt(new Date(ms)), ms);                    // homey-api gir lastUpdated som Date
  assert.equal(tidspunkt('2026-11-24T10:00:00.000Z'), ms);
  assert.equal(tidspunkt(ms), ms);
  for (const tomt of [null, undefined, '', 'tull', NaN, new Date('tull')]) assert.equal(tidspunkt(tomt), null);
});

test('bare kapabiliteter om strømmen teller som livstegn fra måleren', () => {
  for (const id of ['measure_power', 'measure_power.l1', 'meter_power', 'meter_power.imported', 'measure_current.l2', 'measure_voltage']) {
    assert.equal(erStromkapabilitet(id), true, id);
  }
  for (const id of ['measure_temperature', 'measure_battery', 'alarm_generic', 'onoff', 'measure_signal_strength']) {
    assert.equal(erStromkapabilitet(id), false, id);
  }
});

// ----------------------------------------------------------------------
//  Det huset har brukt som registeret ikke har vist
// ----------------------------------------------------------------------
test('effekten summeres siden registeret sist rørte seg: forbruk teller, strøm ut av huset gjør det ikke', () => {
  let u = ingenUvist();
  assert.deepEqual(u, { kwh: 0, hel: true, overMs: null });
  // Ti minutter på 3 kW: 0,5 kWh. Registeret skylder oss forbruk fra summen gikk over 0,02 kWh —
  // 24 sekunder inn i det første minuttet — og det tidspunktet står
  assert.equal(MIN_SKYLDIG_KWH, 0.02);
  for (let n = 0; n < 10; n++) u = summerUvist(u, 3000, naa + n * MIN, naa + (n + 1) * MIN);
  assert.ok(Math.abs(u.kwh - 0.5) < 1e-9, String(u.kwh));
  assert.equal(u.hel, true);
  assert.ok(Math.abs(u.overMs - (naa + 24000)) < 1, String(u.overMs - naa));
  // Solcellene leverer: importregisteret skal stå stille. Det er ikke forbruk, og ingenting er skyldig
  const sol = summerUvist(ingenUvist(), -2000, naa, naa + 5 * MIN);
  assert.deepEqual(sol, { kwh: 0, hel: true, overMs: null });
  // Litt forbruk er også forbruk: 120 W i fem minutter er 0,01 kWh — ennå ikke nok til å være skyldig …
  const litt = summerUvist(ingenUvist(), 120, naa, naa + 5 * MIN);
  assert.ok(Math.abs(litt.kwh - 0.01) < 1e-9);
  assert.equal(litt.overMs, null);
  // … men ti minutter inn er det det, også når lasten er lav
  const mer = summerUvist(litt, 120, naa + 5 * MIN, naa + 11 * MIN);
  assert.ok(Math.abs(mer.overMs - (naa + 10 * MIN)) < 1, String(mer.overMs - naa));
  // Ingen tid gått, eller klokka gikk bakover: uendret
  assert.equal(summerUvist(u, 3000, naa, naa), u);
  assert.equal(summerUvist(u, 3000, naa, naa - MIN), u);
});

test('et register som teller grovt skylder ingenting før effekten har vist mer enn ett steg', () => {
  assert.equal(skyldigFra(null), MIN_SKYLDIG_KWH);
  assert.equal(skyldigFra(0.001), MIN_SKYLDIG_KWH);
  assert.equal(skyldigFra(0.1), 0.1);
  assert.equal(skyldigFra(1), 1);
  // Hele kWh, og 400 W i to timer (0,8 kWh): registeret har ikke rukket et steg, og skylder ingenting
  let grovt = ingenUvist();
  let fint = ingenUvist();
  for (let n = 0; n < 120; n++) {
    grovt = summerUvist(grovt, 400, naa + n * MIN, naa + (n + 1) * MIN, skyldigFra(1));
    fint = summerUvist(fint, 400, naa + n * MIN, naa + (n + 1) * MIN, skyldigFra(0.001));
  }
  assert.ok(Math.abs(grovt.kwh - 0.8) < 1e-9);
  assert.equal(grovt.overMs, null);
  // Et register som teller Wh skulle ha vist det for lengst: skyldig etter tre minutter (0,02 kWh)
  assert.ok(Math.abs(fint.overMs - (naa + 3 * MIN)) < 1, String(fint.overMs - naa));
  // Etter 2,5 time (1 kWh) skylder også det grove registeret et steg
  for (let n = 120; n < 160; n++) grovt = summerUvist(grovt, 400, naa + n * MIN, naa + (n + 1) * MIN, skyldigFra(1));
  assert.ok(Math.abs(grovt.overMs - (naa + 150 * MIN)) < 1000, String((grovt.overMs - naa) / MIN));
});

test('ukjent effekt, eller for lenge mellom to målinger: da mangler det noe i summen', () => {
  const u = summerUvist(ingenUvist(), 0, naa, naa + MIN);
  for (const effekt of [null, undefined, NaN]) {
    assert.deepEqual(summerUvist(u, effekt, naa + MIN, naa + 2 * MIN), { kwh: 0, hel: false, overMs: null }, String(effekt));
  }
  assert.equal(summerUvist(u, 0, naa, naa + MAKS_SUM_MS).hel, true);
  assert.equal(summerUvist(u, 0, naa, naa + MAKS_SUM_MS + 1).hel, false);
  // Det som alt er summert, står — og summen blir ikke hel igjen av seg selv
  const medHull = summerUvist(summerUvist(summerUvist(ingenUvist(), 2000, naa, naa + MIN), null, naa + MIN, naa + 2 * MIN), 2000, naa + 2 * MIN, naa + 3 * MIN);
  assert.ok(Math.abs(medHull.kwh - 2 * (2 / 60)) < 1e-9);
  assert.equal(medHull.hel, false);
  assert.ok(Math.abs(medHull.overMs - (naa + 36000)) < 1, 'tidspunktet registeret begynte å skylde, står også');
});

test('et uendret register er bare en måling av «ingenting brukt» når effekten har vist det hele veien', () => {
  assert.equal(stilleMaaling(ingenUvist()), true);
  assert.equal(stilleMaaling({ kwh: MAKS_UVIST_KWH, hel: true, overMs: null }), true);
  assert.equal(stilleMaaling({ kwh: MAKS_UVIST_KWH + 0.001, hel: true, overMs: naa }), false);
  assert.equal(stilleMaaling({ kwh: 0, hel: false, overMs: null }), false, 'måleren har vært ute, eller viser ingen effekt');
  assert.equal(stilleMaaling(null), false);
  // Et register som teller hele kWh skjuler opptil én kWh mellom stegene uten at noe er galt
  assert.equal(stilleMaaling({ kwh: 0.6, hel: true, overMs: null }, 1), true);
  assert.equal(stilleMaaling({ kwh: 1.2, hel: true, overMs: naa }, 1), false);
  assert.equal(stilleMaaling({ kwh: 0.06, hel: true, overMs: naa }, 0.001), true, 'grensen er aldri under MAKS_UVIST_KWH');
  assert.equal(stilleMaaling({ kwh: 0.6, hel: true, overMs: naa }, 0.001), false);
});

test('registerets oppløsning leses av desimalene i verdien', () => {
  assert.equal(opplosning(50003), 1);
  assert.equal(opplosning(50003.2), 0.1);
  assert.equal(opplosning(50003.25), 0.01);
  assert.equal(opplosning(50003.125), 0.001);
  assert.equal(opplosning(50003.12345), 0.001, 'aldri finere enn tre desimaler');
  assert.equal(opplosning(50003.299999999996), 0.1, 'avrundingsstøy teller ikke som desimaler');
  for (const tomt of [null, undefined, NaN, Infinity]) assert.equal(opplosning(tomt), null);
});

test('registeret «står stille mens huset bruker strøm» først når det har skyldt oss forbruk i to timer', () => {
  const felles = { harRegister: true, energi: 1234, energiEndretMs: naa - 6 * TIME, effekt: 4000, naa };
  // Uten summen avgjør klokka alene: seks timer uten endring, og 4 kW nå
  assert.deepEqual(velgKilde(felles), { kilde: 'effekt', stille: true });
  // Solcellene leverte i seks timer, og forbruket begynte for ti minutter siden: registeret har ikke
  // rukket å vise det (det melder seg kanskje bare én gang i timen). Det er ikke en feil.
  const etterSol = { kwh: 0.67, hel: true, overMs: naa - 10 * MIN };
  assert.deepEqual(velgKilde({ ...felles, uvist: etterSol }), { kilde: 'register', stille: false });
  assert.deepEqual(velgKilde({ ...felles, uvist: { ...etterSol, overMs: naa - STILLE_MS } }), { kilde: 'register', stille: false });
  // Ingenting er skyldig: solcellene leverer fremdeles, eller registeret teller grovere enn det som er brukt
  assert.deepEqual(velgKilde({ ...felles, uvist: { kwh: 0.6, hel: true, overMs: null } }), { kilde: 'register', stille: false });
  // Skyldig i mer enn to timer: da er det registeret som svikter
  assert.deepEqual(velgKilde({ ...felles, uvist: { kwh: 8, hel: true, overMs: naa - STILLE_MS - MIN } }), { kilde: 'effekt', stille: true });
  // … men bare mens huset faktisk bruker strøm nå, og registeret har stått i to timer på klokka
  assert.equal(velgKilde({ ...felles, effekt: 40, uvist: { kwh: 8, hel: true, overMs: naa - 5 * TIME } }).kilde, 'register');
  assert.equal(velgKilde({ ...felles, energiEndretMs: naa - TIME, uvist: { kwh: 8, hel: true, overMs: naa - 5 * TIME } }).kilde, 'register');
  // Et eksportregister, eller et register på null, byttes ut med en gang som før
  assert.deepEqual(velgKilde({ ...felles, eksport: true, uvist: ingenUvist() }), { kilde: 'effekt', stille: true });
  assert.deepEqual(velgKilde({ ...felles, energi: 0, uvist: ingenUvist() }), { kilde: 'effekt', stille: true });
});

test('et register som ikke rører seg oppdages like fort i et hus som bruker lite: to timer etter at det begynte å skylde', () => {
  // 100 W i tre timer. Registeret (som teller Wh) har ikke rørt seg siden `fra`.
  const fra = naa - 3 * TIME;
  let u = ingenUvist();
  for (let n = 0; n < 180; n++) u = summerUvist(u, 100, fra + n * MIN, fra + (n + 1) * MIN, skyldigFra(0.001));
  assert.ok(Math.abs(u.kwh - 0.3) < 1e-9);
  assert.ok(Math.abs(u.overMs - (fra + 12 * MIN)) < 1000, 'skyldig etter 0,02 kWh: tolv minutter');
  const felles = { harRegister: true, energi: 1234.567, energiEndretMs: fra, naa, uvist: u };
  // Under 150 W regnes det fortsatt fra registeret, som før …
  assert.deepEqual(velgKilde({ ...felles, effekt: 100 }), { kilde: 'register', stille: false });
  // … men i det noe slås på, er registeret alt avslørt: det ventes ikke to nye timer med last
  assert.deepEqual(velgKilde({ ...felles, effekt: 2000 }), { kilde: 'effekt', stille: true });
  // To timer og ti minutter etter at registeret sist rørte seg er det for tidlig (skyldig i 1 t 58 min)
  assert.deepEqual(velgKilde({ ...felles, effekt: 2000, naa: fra + 130 * MIN }), { kilde: 'register', stille: false });
  assert.deepEqual(velgKilde({ ...felles, effekt: 2000, naa: fra + 133 * MIN }), { kilde: 'effekt', stille: true });
});
