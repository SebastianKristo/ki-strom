'use strict';

/**
 * Vakta for styringen (lib/motorvakt.js) og temperaturen nødreguleringen setter. Hvordan appen
 * bruker dem — nødregulering, varsel og «virker igjen» — prøves i nodregulering.test.js.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Motorvakt, FEIL_FOR_NOD, FEIL_VARIGHET_MS, HENGER_MS, GJENTA_MS, PROV_IGJEN_MS } = require('../lib/motorvakt');
const { MotorKobling } = require('../kobling/motor');

const MIN = 60000;
const oslo = (...a) => kal.osloTilUtc(...a);
const NEI = { nod: false, forste: false };
const ALT_GJORT = { styrer: true, rom: ['Stue', 'Bad'], feilet: [], pause: [], bereder: 'ingenting', frist: false };

test('noen minutters utfall er ikke nok: nødreguleringen slår inn når styringen ikke har virket på fem minutter', () => {
  const v = new Motorvakt();
  const t0 = oslo(2026, 1, 14, 10, 0);
  assert.equal(v.bilde(), null, 'ingenting å si når alt går bra');
  for (let n = 0; n < 5; n++) assert.deepEqual(v.feilet(t0 + n * MIN, 'Ugyldig tid'), NEI, `minutt ${n}`);
  assert.deepEqual([v.nod, v.bilde().feil, v.bilde().nod, v.bilde().avvik], [false, 5, false, null], 'feilene telles, men det er ikke nødregulering ennå');
  assert.deepEqual(v.feilet(t0 + 5 * MIN, 'Ugyldig tid'), { nod: true, forste: true });
  assert.equal(v.nod, true);
  assert.deepEqual([FEIL_FOR_NOD, FEIL_VARIGHET_MS, GJENTA_MS, PROV_IGJEN_MS], [3, 5 * MIN - 20000, 15 * MIN, 2 * MIN]);
});

test('et tick som kommer noen sekunder for tidlig, utsetter ikke nødreguleringen et helt minutt', () => {
  const v = new Motorvakt();
  const t0 = oslo(2026, 1, 14, 10, 0);
  // Homeys tidtaker er ikke nøyaktig: det sjette ticket kommer 4 min 58 s etter det første.
  for (let n = 0; n < 5; n++) v.feilet(t0 + n * MIN - n * 400, 'x');
  assert.deepEqual(v.feilet(t0 + 5 * MIN - 2000, 'x'), { nod: true, forste: true });
});

test('mange forsøk på kort tid er ikke fem minutter, og to feil med lang tid mellom er ikke nok', () => {
  const t0 = oslo(2026, 1, 14, 10, 0);
  // Ti lagringer i innstillingene på ett minutt gir ti forsøk som feiler.
  const v = new Motorvakt();
  for (let n = 0; n < 10; n++) assert.deepEqual(v.feilet(t0 + n * 5000, 'x'), NEI);
  assert.deepEqual(v.feilet(t0 + 5 * MIN, 'x'), { nod: true, forste: true });
  // To feil, den andre ti minutter etter den første (tickene imellom ble hoppet over): for få.
  const w = new Motorvakt();
  w.feilet(t0, 'x');
  assert.deepEqual(w.feilet(t0 + 10 * MIN, 'x'), NEI);
  assert.deepEqual(w.feilet(t0 + 11 * MIN, 'x'), { nod: true, forste: true });
});

test('et tick som går bra, nullstiller alt — og sier om styringen kom tilbake fra nødregulering', () => {
  const v = new Motorvakt();
  const t0 = oslo(2026, 1, 14, 10, 0);
  for (let n = 0; n < 4; n++) v.feilet(t0 + n * MIN, 'x');
  assert.equal(v.gikkBra(t0 + 4 * MIN), false, 'det var aldri nødregulering');
  assert.equal(v.bilde(), null);
  for (let n = 5; n < 10; n++) assert.deepEqual(v.feilet(t0 + n * MIN, 'x'), NEI, 'tellingen begynte forfra');
  assert.deepEqual(v.feilet(t0 + 10 * MIN, 'x'), { nod: true, forste: true });
  v.nodGjort(ALT_GJORT);
  assert.equal(v.gikkBra(t0 + 11 * MIN), true);
  assert.equal(v.gikkBra(t0 + 12 * MIN), false);
  assert.deepEqual([v.nod, v.feil, v.gjort, v.sagt, v.bilde()], [false, 0, null, null, null]);
});

test('mens feilen varer: gikk nødreguleringen bra, gjentas den hvert kvarter; gikk den ikke bra, prøves den igjen etter to minutter', () => {
  const t0 = oslo(2026, 1, 14, 10, 0);
  const naar = (gjort) => {
    const v = new Motorvakt();
    const ut = [];
    for (let n = 0; n <= 40; n++) {
      const s = v.feilet(t0 + n * MIN, 'x');
      if (s.nod) { ut.push(n); v.nodGjort(gjort); }
    }
    return ut;
  };
  assert.deepEqual(naar(ALT_GJORT), [5, 20, 35]);
  assert.deepEqual(naar({ ...ALT_GJORT, bereder: 'sluppet' }), [5, 20, 35]);
  assert.deepEqual(naar({ ...ALT_GJORT, bereder: 'bedt' }), [5, 20, 35], 'et relé som ikke svarer, bes på nytt hvert kvarter');
  const ofte = [5, 7, 9, 11, 13, 15, 17, 19, 21, 23, 25, 27, 29, 31, 33, 35, 37, 39];
  assert.deepEqual(naar(null), ofte, 'lot seg ikke gjennomføre');
  assert.deepEqual(naar({ ...ALT_GJORT, rom: ['Stue'], feilet: ['Bad'] }), ofte, 'et rom lot seg ikke sette');
  assert.deepEqual(naar({ ...ALT_GJORT, bereder: 'feilet' }), ofte, 'berederen lot seg ikke slå på');
  assert.deepEqual(naar({ ...ALT_GJORT, frist: true }), ofte, 'Homey svarte ikke innen fristen');
  assert.equal(Motorvakt.fullfort(ALT_GJORT), true);
  assert.equal(Motorvakt.fullfort({ styrer: false, rom: [], feilet: [], pause: [], bereder: 'ingenting', frist: false }), true, 'skyggemodus: ingenting å gjøre er også gjort');
  assert.equal(Motorvakt.fullfort(null), false);
});

test('et tick som ikke har kommet tilbake på ti minutter, regnes som tapt — og da har det alt vart lenge nok', () => {
  const t0 = oslo(2026, 1, 14, 10, 0);
  assert.equal(HENGER_MS, 10 * MIN);
  assert.equal(Motorvakt.henger(t0 + 9 * MIN, t0), false);
  assert.equal(Motorvakt.henger(t0 + 10 * MIN, t0), true);
  assert.equal(Motorvakt.henger(t0 + 10 * MIN, undefined), false, 'ingen tick har startet');
  const v = new Motorvakt();
  assert.deepEqual(v.feilet(t0 + 10 * MIN, 'Homey har ikke svart på ti minutter', t0), { nod: true, forste: true });
  v.nodGjort(ALT_GJORT);
  assert.match(v.tekst(), /^Styringen har ikke virket på 10 minutter \(Homey har ikke svart på ti minutter\)\./);
  assert.equal(v.bilde().siden, new Date(t0).toISOString(), 'feilen regnes fra da ticket startet');
});

test('det sies fra én gang — og én gang til når et forsøk som ikke gikk helt, senere er fullført', () => {
  const t0 = oslo(2026, 1, 14, 10, 0);
  const v = new Motorvakt();
  for (let n = 0; n <= 5; n++) v.feilet(t0 + n * MIN, 'Ugyldig tid');
  assert.equal(v.nodGjort(ALT_GJORT), 'Styringen har ikke virket på 5 minutter (Ugyldig tid). Nødregulering: 2 rom er satt til programmets temperatur (dag eller natt etter klokka — uten effektstyring, varmeplan og bortemodus). Elbillader, håndklevarmer og lys er ikke rørt. Appen prøver vanlig styring igjen hvert minutt.');
  assert.equal(v.nodGjort(ALT_GJORT), null, 'gjentakelsene sier ingenting');
  assert.equal(v.nodGjort({ ...ALT_GJORT, rom: ['Stue'], feilet: ['Bad'] }), null, 'heller ikke om noe svikter senere: det står i oversikten');
  assert.match(v.bilde().avvik.tekst, /Fikk ikke satt: Bad\./);

  const w = new Motorvakt();
  for (let n = 0; n <= 5; n++) w.feilet(t0 + n * MIN, 'Ugyldig tid');
  assert.equal(w.nodGjort(null), 'Styringen har ikke virket på 5 minutter (Ugyldig tid). Nødreguleringen lot seg heller ikke gjennomføre. Se etter at termostatene og berederen står slik de skal. Appen prøver igjen.');
  assert.equal(w.nodGjort(null), null);
  assert.equal(w.nodGjort({ ...ALT_GJORT, bereder: 'sluppet' }), 'Styringen virker fortsatt ikke (Ugyldig tid), men nødreguleringen er nå gjennomført. Nødregulering: 2 rom er satt til programmets temperatur (dag eller natt etter klokka — uten effektstyring, varmeplan og bortemodus). Berederen, som appen hadde slått av, er slått på. Elbillader, håndklevarmer og lys er ikke rørt. Appen prøver vanlig styring igjen hvert minutt.');
  assert.equal(w.nodGjort(ALT_GJORT), null);
});

test('det som sies, sier hva som er gjort — og ikke mer', () => {
  const t0 = oslo(2026, 1, 14, 10, 0);
  const tekst = (gjort) => {
    const v = new Motorvakt();
    for (let n = 0; n <= 5; n++) v.feilet(t0 + n * MIN, 'Ugyldig tid');
    return v.nodGjort(gjort);
  };
  const UTEN = { styrer: false, rom: [], feilet: [], pause: [], bereder: 'ingenting', frist: false };
  assert.equal(tekst(UTEN), 'Styringen har ikke virket på 5 minutter (Ugyldig tid). Appen styrer ikke rommene nå (skyggemodus, eller styringen er slått av), så termostatene er ikke rørt. Appen prøver vanlig styring igjen hvert minutt.');
  assert.doesNotMatch(tekst(UTEN), /Elbillader|Berederen|Nødregulering:/);
  assert.match(tekst({ ...UTEN, bereder: 'sluppet' }), /så termostatene er ikke rørt\. Berederen, som appen hadde slått av, er slått på\. Appen prøver/);
  assert.match(tekst({ ...ALT_GJORT, rom: ['Stue'], feilet: ['Bad'], pause: ['Kontor'] }), /Nødregulering: ett rom er satt til programmets temperatur \([^)]+\)\. Fikk ikke satt: Bad\. På pause, og ikke rørt: Kontor\. Elbillader/);
  assert.match(tekst({ ...ALT_GJORT, bereder: 'bedt' }), /Berederens relé svarer ikke\. Appen hadde slått det av, og har bedt det slå seg på — uten å kunne se om det virket\./);
  assert.match(tekst({ ...ALT_GJORT, bereder: 'feilet' }), /Appen hadde slått av berederen og fikk ikke slått den på igjen: slå på releet for hånd\./);
  assert.match(tekst({ ...ALT_GJORT, rom: [], frist: true }), /minutter \(Ugyldig tid\)\. Homey svarte ikke innen fristen, så ikke alt ble gjort\. Appen prøver igjen\. Elbillader/);
  assert.doesNotMatch(tekst({ ...ALT_GJORT, rom: [], frist: true }), /Nødregulering:/, 'ingen rom er satt: da sies det ikke at noen er det');
  // Uten feilmelding blir det ingen tom parentes, og en lang feilmelding kortes.
  const v = new Motorvakt();
  for (let n = 0; n <= 5; n++) v.feilet(t0 + n * MIN, n === 5 ? 'x'.repeat(500) : '');
  assert.equal(v.melding.length, 160);
  const w = new Motorvakt();
  for (let n = 0; n <= 5; n++) w.feilet(t0 + n * MIN, undefined);
  assert.match(w.nodGjort(ALT_GJORT), /^Styringen har ikke virket på 5 minutter \(ukjent feil\)\./);
});

test('bildet til oversikten: et kritisk avvik mens nødreguleringen varer', () => {
  const t0 = oslo(2026, 1, 14, 10, 0);
  const v = new Motorvakt();
  for (let n = 0; n <= 5; n++) v.feilet(t0 + n * MIN, 'Ugyldig tid');
  v.nodGjort(ALT_GJORT);
  const b = v.bilde();
  assert.deepEqual([b.feil, b.nod, b.melding, b.siden, b.nod_siden], [6, true, 'Ugyldig tid', new Date(t0).toISOString(), new Date(t0 + 5 * MIN).toISOString()]);
  assert.deepEqual(b.gjort, ALT_GJORT);
  assert.deepEqual([b.avvik.id, b.avvik.grad, b.avvik.rom, b.avvik.tittel, b.avvik.siden], ['styring_feiler', 'kritisk', null, 'Styringen virker ikke — nødregulering', new Date(t0 + 5 * MIN).toISOString()]);
  assert.equal(b.avvik.tekst, v.tekst());
});

test('nødtemperaturen er programmets: dag eller natt etter klokka, det du holder rommet på — og dagtemperaturen når ingenting annet lar seg regne ut', () => {
  const innst = { dagStart: '06:00', nattStart: '23:00' };
  const stue = { key: 'stue', profil: 'fellesrom', dag: 22, natt: 19 };
  const dag = oslo(2026, 1, 14, 10, 0);
  const natt = oslo(2026, 1, 14, 2, 0);
  assert.equal(MotorKobling.nodtemperatur(stue, dag, innst, null), 22);
  assert.equal(MotorKobling.nodtemperatur(stue, natt, innst, null), 19);
  assert.equal(MotorKobling.nodtemperatur({ key: 'bad', profil: 'konstant', dag: 24, natt: 20 }, natt, innst, null), 24, 'badet holdes varmt hele døgnet');
  assert.equal(MotorKobling.nodtemperatur({ key: 'do', profil: 'sjelden', dag: 20, natt: 18 }, natt, innst, null), 18, 'sjelden brukt: to grader under dagtemperaturen om natten');
  // Et rom som følger en person: personene er ikke kjent her, så det følger klokka som et fellesrom.
  assert.equal(MotorKobling.nodtemperatur({ key: 'barn', profil: 'person:ola', dag: 21, natt: 18 }, dag, innst, null), 21);
  assert.equal(MotorKobling.nodtemperatur({ key: 'barn', profil: 'person:ola', dag: 21, natt: 18 }, natt, innst, null), 18);
  // Det du har bedt om, gjelder også nå: en overstyring som ikke er utløpt, og et hold.
  assert.equal(MotorKobling.nodtemperatur(stue, natt, innst, { temp: 23, tilMs: natt + 60 * MIN }), 23);
  assert.equal(MotorKobling.nodtemperatur(stue, natt, innst, { temp: 23, tilMs: natt - MIN }), 19, 'utløpt');
  assert.equal(MotorKobling.nodtemperatur(stue, natt, innst, { temp: 17, hold: true }), 17);
  // Lagret tilstand som ikke kan stemme, brukes ikke.
  for (const o of [{ temp: 45, hold: true }, { temp: 2, hold: true }, { temp: null, hold: true }, { temp: '23', tilMs: natt + MIN }, { temp: NaN, tilMs: natt + MIN }, { temp: 23 }, 'tull']) {
    assert.equal(MotorKobling.nodtemperatur(stue, natt, innst, o), 19, JSON.stringify(o));
  }
  // Innstillinger som ikke lar seg lese: rommets dagtemperatur, og 21 °C når heller ikke den finnes.
  assert.equal(MotorKobling.nodtemperatur(stue, dag, null, null), 22);
  assert.equal(MotorKobling.nodtemperatur({ key: 'x', dag: 'varm', natt: null }, dag, null, null), 21);
  assert.equal(MotorKobling.nodtemperatur({ key: 'x', dag: 60, natt: 60, profil: 'fellesrom' }, dag, innst, null), 21, 'en dagtemperatur som ikke kan stemme, settes ikke');
  assert.equal(MotorKobling.nodtemperatur({ key: 'x', dag: 22, natt: 2, profil: 'fellesrom' }, natt, innst, null), 22, 'en nattemperatur som ikke kan stemme: dagtemperaturen');
  assert.equal(MotorKobling.nodtemperatur(null, dag, innst, null), 21);
});
