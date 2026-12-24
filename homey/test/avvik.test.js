'use strict';

/**
 * Avvik: data som mangler eller ikke kan stemme. Appen planlegger ikke på antatte tall, går over
 * til en tryggere og enklere måte å styre på, og sier fra — med en grad som ikke er sterkere enn
 * målingene gir grunnlag for.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Motor, UTE_UKJENT_C } = require('../lib/motor');
const { MotorKobling } = require('../kobling/motor');
const { ferdigLaert } = require('../lib/rommodell');
const { forvarmingMinutter } = require('../lib/termisk');
const { Spotpriser } = require('../lib/spotpris');
const { Vaer } = require('../lib/vaer');

const TIME = 3600000;
const MIN = 60000;
const oslo = (...a) => kal.osloTilUtc(...a);
const flattVaer = (fra, temp) => new Vaer(Array.from({ length: 48 }, (_, n) => ({ ms: fra + n * TIME, temp, vind: 0, sky: 100 })), fra);
const STUE = { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 2, profil: 'fellesrom', dag: 22, natt: 19 };
const laertStue = () => ({ modeller: { rom: { stue: ferdigLaert({ r: 3.0, k: 0.05 }) } } });
const maaling = (temp, settpunkt = 19) => ({ stue: { temp, settpunkt, effektW: 0, levende: true, steg: 0.5, min: 5, maks: 30 } });
const tick = (m, ms, ekstra) => m.tick({ ms, kalk: null, spot: new Spotpriser(), vaer: new Vaer([], 0), uteMaalt: null, totalW: 800, timeKwh: 0.1, maalinger: maaling(19.6), ...ekstra });

// ----------------------------------------------------------------------
//  Utetemperaturen mangler
// ----------------------------------------------------------------------
test('uten utetemperatur planlegges det ikke på en antatt verdi: planen hviler, og rommet følger programmet', () => {
  const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
  const ms = oslo(2026, 1, 14, 1, 0);
  // Med varsel er rommet planlagt, og ingenting er å si fra om.
  const med = tick(m, ms, { vaer: flattVaer(ms - TIME, -8) });
  assert.ok(med.soner[0].plan, 'rommet er lært, og planlegges når utetemperaturen er kjent');
  assert.equal(med.ute, -8);
  assert.deepEqual(med.avvik, []);

  // Verken varsel eller utemåler: før ble det regnet med 0 °C time for time, uten et ord.
  const uten = tick(m, ms + MIN);
  assert.equal(uten.ute, null);
  assert.equal(uten.soner[0].plan, null, 'ingen plan på en antatt utetemperatur');
  assert.equal(uten.soner[0].mal, uten.soner[0].krav, 'rommet følger programmet');
  assert.match(uten.soner[0].grunn, /varmeplanen hviler: utetemperaturen mangler/);
  assert.deepEqual(uten.avvik.map((a) => [a.id, a.grad, a.rom]), [['ute_mangler', 'varsel', null]]);
  assert.match(uten.avvik[0].tekst, /Varmeplanen hviler/);
  assert.match(uten.forklaring, /Obs: Utetemperaturen mangler\./);

  // Med egen utemåler og uten varsel finnes temperaturen: da planlegges det som før.
  const maaler = tick(m, ms + 2 * MIN, { uteMaalt: -6 });
  assert.ok(maaler.soner[0].plan);
  assert.deepEqual(maaler.avvik, []);
});

test('at utetemperaturen mangler sies én gang, først når det har vart en halvtime, og at den er tilbake sies også', () => {
  const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
  const start = oslo(2026, 1, 14, 1, 0);
  const hendt = [];
  for (let n = 0; n <= 90; n++) for (const h of tick(m, start + n * MIN).hendelser) hendt.push([n, h.type, h.id || null, h.grad || null]);
  assert.deepEqual(hendt, [[30, 'avvik', 'ute_mangler', 'varsel']], 'ett varsel, etter en halvtime');
  assert.equal(new Date(tick(m, start + 91 * MIN).avvik[0].siden).getTime(), start, 'bildet sier siden når');

  const tilbake = tick(m, start + 92 * MIN, { vaer: flattVaer(start, -8) });
  assert.deepEqual(tilbake.avvik, []);
  assert.deepEqual(tilbake.hendelser.filter((h) => h.type.startsWith('avvik')).map((h) => [h.type, h.id, h.tekst]), [['avvik_over', 'ute_mangler', 'Utetemperaturen er tilbake. Varmeplanen brukes igjen.']]);
  assert.deepEqual(m.t.avvik, {}, 'tilstanden er ryddet');

  // Et kort utfall (under en halvtime) blir ikke til et varsel, og ingenting sies når det er over.
  const korte = [];
  for (let n = 93; n <= 110; n++) korte.push(...tick(m, start + n * MIN).hendelser);
  korte.push(...tick(m, start + 111 * MIN, { vaer: flattVaer(start, -8) }).hendelser);
  assert.deepEqual(korte.filter((h) => h.type.startsWith('avvik')), []);
});

test('motoren som er slått av, eller uten rom, melder ikke at utetemperaturen mangler', () => {
  const av = new Motor(laertStue(), { soner: [STUE], aktiv: false });
  assert.deepEqual(tick(av, oslo(2026, 1, 14, 1, 0)).avvik, []);
  const tom = new Motor({}, { soner: [] });
  assert.deepEqual(tick(tom, oslo(2026, 1, 14, 1, 0), { maalinger: {} }).avvik, []);
});

test('uten utetemperatur regnes forvarmingen som om det er kaldt, så den heller starter for tidlig enn for sent', () => {
  // Ulært rom: natt 19 °C, dag 22 °C fra kl. 06:00. Rommet holder 19,0 °C.
  const lag = () => new Motor({}, { soner: [STUE], skygge: false });
  const modell = lag().planmodell('stue');
  const kaldt = forvarmingMinutter(modell, 19, 22, UTE_UKJENT_C);
  const mildt = forvarmingMinutter(modell, 19, 22, 8);
  assert.ok(kaldt !== null && mildt !== null && kaldt > mildt + 20, `forutsetning: ${Math.round(kaldt)} min ved ${UTE_UKJENT_C} °C mot ${Math.round(mildt)} min ved 8 °C`);
  // Et tidspunkt der forvarmingen har begynt hvis det er kaldt, men ikke hvis det er mildt.
  const minFoer = Math.floor((kaldt + mildt) / 2 / 15) * 15 + 15;
  assert.ok(minFoer <= kaldt + 10 && minFoer > mildt + 10, `forutsetning: ${minFoer} min før ligger mellom de to (${Math.round(mildt)} og ${Math.round(kaldt)})`);
  const ms = oslo(2026, 1, 14, 6, 0) - minFoer * MIN;
  const maalinger = maaling(19.0);

  const medMild = tick(lag(), ms, { vaer: flattVaer(ms - TIME, 8), maalinger });
  assert.equal(medMild.soner[0].mal, 19, 'med 8 °C ute har forvarmingen ikke begynt ennå');
  const uten = tick(lag(), ms, { maalinger });
  assert.equal(uten.soner[0].mal, 22, 'uten utetemperatur har den begynt');
  assert.match(uten.soner[0].grunn, /Forvarming/);
});

test('avvik med varsel sendes til tidslinjen og Flow-kortet «Et varsel ble sendt»; mulige avvik gjør det ikke', async () => {
  const lager = { motor: { soner: [STUE], skygge: false } };
  const varsler = [];
  const utlost = [];
  const app = {
    homey: {
      settings: { get: (n) => lager[n], set: (n, v) => { lager[n] = v; } },
      notifications: { createNotification: async (v) => { varsler.push(v.excerpt); } },
      geolocation: { getLatitude: () => 60.7, getLongitude: () => 10.7 },
    },
    log() {},
    error(e) { throw e; },
    siste: { effekt: 800 },
    bilde: null,
    spot: new Spotpriser(),
    utloser: { varsel: { trigger: async (tok) => { utlost.push(tok); } } },
    api: async () => ({ devices: { getDevices: async () => ({}) } }),
    hus: {
      tick: async () => ({ kontekst: {}, reservertKw: 0, forrangKw: 0, annetStyrtW: 0, rentAnnet: true, berederW: null, vaner: null }),
      etterMotor: async () => {},
      bilde: null,
    },
  };
  const k = new MotorKobling(app);
  // Motoren gir to hendelser i samme tick: ett varsel og ett mulig avvik.
  k.motor.tick = () => ({
    aktiv: true, skygge: true, soner: [], budsjett: null, uregulert_kw: 0.8, forklaring: '',
    hendelser: [
      { type: 'avvik', id: 'ute_mangler', grad: 'varsel', rom: null, tekst: 'Utetemperaturen mangler. Varmeplanen hviler.' },
      { type: 'avvik', id: 'x', grad: 'mulig_avvik', rom: 'stue', tekst: 'Stue: noe som kan være en feil.' },
      { type: 'avvik_over', id: 'y', tekst: 'Noe er tilbake.' },
    ],
  });
  await k.tick(oslo(2026, 1, 14, 1, 0));
  assert.deepEqual(varsler, ['Strømstyrer: Utetemperaturen mangler. Varmeplanen hviler.']);
  assert.deepEqual(utlost, [{ tekst: 'Utetemperaturen mangler. Varmeplanen hviler.', type: 'avvik' }]);
});

// ----------------------------------------------------------------------
//  Romtemperatur som ikke kan stemme
// ----------------------------------------------------------------------
/**
 * Motoren minutt for minutt med ett rom. `f(n, ms)` gir målingen ({temp, effektW, levende, tempKilde});
 * settpunktet er det motoren sist ba om, slik en termostat som gjør som den får beskjed om, ville meldt.
 */
function kjor(m, start, minutter, f, ekstra = {}) {
  if (!m.testSp) m.testSp = 19;
  const ut = { bilder: [], hendelser: [] };
  for (let n = 0; n < minutter; n++) {
    const ms = start + n * MIN;
    const maalinger = { stue: { settpunkt: m.testSp, effektW: null, levende: true, steg: 0.5, min: 5, maks: 30, ...f(n, ms) } };
    // Utemåleren lever: den vipper en tidel, slik en måler ute gjør. (En som viser nøyaktig det samme i et døgn, er et eget avvik — se maaledata.test.js.)
    const b = m.tick({ ms, kalk: null, spot: new Spotpriser(), vaer: flattVaer(start - TIME, -8), uteMaalt: n % 30 ? -8 : -8.1, totalW: 800, timeKwh: 0.1, maalinger, ...ekstra });
    if (b.soner[0].settpunkt !== null) m.testSp = b.soner[0].settpunkt;
    ut.bilder.push(b);
    for (const h of b.hendelser) ut.hendelser.push({ n, ...h });
    ut.siste = b;
  }
  return ut;
}
const typer = (kjoring, ...hvilke) => kjoring.hendelser.filter((h) => hvilke.includes(h.type)).map((h) => [h.n, h.type]);

for (const [verdi, vist] of [[60, '60,0 °C'], [85, '85,0 °C'], [-30, '−30,0 °C'], [-127, '−127,0 °C']]) {
  test(`en føler som viser ${verdi} °C: målingen brukes ikke, rommet følger programmet, og det sies fra`, () => {
    const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
    const start = oslo(2026, 1, 14, 10, 0);
    const foer = kjor(m, start, 5, () => ({ temp: 21.8 }));
    assert.equal(foer.siste.soner[0].temp, 21.8);
    assert.deepEqual(foer.siste.avvik, []);
    const vinduer = m.modeller.modell('stue').n;

    const feil = kjor(m, start + 5 * MIN, 40, () => ({ temp: verdi }));
    const rom = feil.siste.soner[0];
    assert.equal(rom.temp, null, 'verdien er ikke rommets temperatur');
    assert.equal(rom.temp_lest, verdi, 'det føleren viser, står for seg');
    assert.equal(rom.plan, null, 'ingen varmeplan på en måling som ikke kan stemme');
    assert.equal(rom.mal, rom.krav, 'rommet følger programmet');
    assert.equal(rom.settpunkt, 22, 'termostaten får programmets temperatur, og regulerer selv');
    assert.match(rom.grunn, new RegExp(`Temperaturmålingen brukes ikke: føleren viser ${vist.replace('−', '\\u2212')}, som ikke kan være romtemperaturen`));
    assert.deepEqual(feil.siste.avvik.map((a) => [a.id, a.grad, a.rom, a.tittel]), [['romtemp_urimelig:stue', 'varsel', 'stue', `Stue: føleren viser ${vist}`]]);
    // Sagt én gang, etter ti minutter.
    assert.deepEqual(typer(feil, 'avvik'), [[10, 'avvik']]);
    assert.equal(m.modeller.modell('stue').n, vinduer, 'ingenting er lært av verdien');
    assert.equal(m.modeller.m.vindu.stue, undefined, 'og målevinduet er brutt');

    // Føleren kommer tilbake. Det er ikke lufting, og varmen pauses ikke.
    const etter = kjor(m, start + 45 * MIN, 15, (n) => ({ temp: 21.6 - n * 0.02 }));
    assert.deepEqual(typer(etter, 'lufting_antatt'), []);
    assert.equal(etter.bilder.some((b) => b.soner[0].lufter), false, 'varmen er ikke pauset');
    assert.equal(etter.bilder[0].soner[0].temp, 21.6);
    assert.deepEqual(etter.siste.avvik, []);
    assert.deepEqual(etter.hendelser.filter((h) => h.type === 'avvik_over').map((h) => h.tekst), ['Stue: føleren viser en rimelig temperatur igjen.']);
  });
}

test('en føler som kommer tilbake fra en feilverdi i flere steg, leses ikke som lufting', () => {
  // Slik det gikk før: 60 °C ble vist som romtemperatur, og veien tilbake (60 → 40 → 21) så ut
  // som et brått fall. Varmen ble pauset i et rom det ikke var noe i veien med.
  const m = new Motor({}, { soner: [STUE], skygge: false });
  const start = oslo(2026, 1, 14, 10, 0);
  const forlop = [21.5, 21.5, 21.5, 60, 60, 60, 48, 40, 33, 21.5, 21.4, 21.4, 21.3, 21.3, 21.3];
  const k = kjor(m, start, forlop.length, (n) => ({ temp: forlop[n] }));
  assert.deepEqual(typer(k, 'lufting_antatt'), []);
  assert.equal(k.bilder.some((b) => b.soner[0].lufter), false);
  // Verdiene innenfor det en føler kan vise (48, 40, 33) er sprang fra 21,5 og brukes ikke.
  assert.deepEqual(k.bilder.map((b) => b.soner[0].temp), [21.5, 21.5, 21.5, null, null, null, null, null, null, 21.5, 21.4, 21.4, 21.3, 21.3, 21.3]);
});

test('et sprang ingen rom gjør: brukes ikke før det har stått i ti minutter, og er verken lufting eller noe å lære av', () => {
  const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
  const start = oslo(2026, 1, 14, 10, 0);
  // Et kort utslag innenfor det en føler kan vise: 21,8 → 45 → 44,5 → 21,8.
  const forlop = [21.8, 21.8, 45, 44.5, 21.8, 21.7, 21.7];
  const kort = kjor(m, start, forlop.length, (n) => ({ temp: forlop[n] }));
  assert.deepEqual(kort.bilder.map((b) => b.soner[0].temp), [21.8, 21.8, null, null, 21.8, 21.7, 21.7]);
  assert.deepEqual(kort.bilder[2].avvik.map((a) => [a.id, a.grad]), [['romtemp_sprang:stue', 'mulig_avvik']]);
  assert.match(kort.bilder[2].soner[0].grunn, /Temperaturmålingen brukes ikke: målingen hoppet fra 21,8 °C til 45,0 °C/);
  assert.deepEqual(kort.siste.avvik, []);
  assert.deepEqual(typer(kort, 'lufting_antatt', 'avvik', 'avvik_over', 'temp_sprang'), [], 'for kort til å si fra om');

  // Et nytt nivå som blir stående (føleren er flyttet): tas for godt etter ti minutter.
  const t1 = start + forlop.length * MIN;
  const flyttet = kjor(m, t1, 14, (n) => ({ temp: n < 2 ? 21.7 : 12.5 - n * 0.01 }));
  const brukt = flyttet.bilder.map((b) => b.soner[0].temp);
  assert.deepEqual(brukt.slice(0, 12), [21.7, 21.7, null, null, null, null, null, null, null, null, null, null]);
  assert.equal(brukt[12], 12.38, 'nivået har stått i ti minutter og brukes');
  assert.deepEqual(typer(flyttet, 'temp_sprang', 'lufting_antatt'), [[12, 'temp_sprang']]);
  assert.match(flyttet.hendelser.find((h) => h.type === 'temp_sprang').tekst, /^Stue: temperaturmålingen gikk fra 21,7 °C til 12,4 °C og har stått der i ti minutter\. Den brukes igjen fra nå\./);
  assert.equal(flyttet.bilder.some((b) => b.soner[0].lufter), false);
  assert.deepEqual(flyttet.siste.avvik, []);
});

test('en måling som hopper mellom verdier som ikke henger sammen, brukes ikke — og etter en halvtime varsles det', () => {
  const m = new Motor({}, { soner: [STUE], skygge: false });
  const start = oslo(2026, 1, 14, 10, 0);
  kjor(m, start, 3, () => ({ temp: 21.5 }));
  const stoy = kjor(m, start + 3 * MIN, 45, (n) => ({ temp: [0, 40, 5, 35][n % 4] }));
  assert.equal(stoy.bilder.every((b) => b.soner[0].temp === null), true, 'ingen av verdiene brukes');
  assert.deepEqual(stoy.bilder[5].avvik.map((a) => [a.id, a.grad]), [['romtemp_sprang:stue', 'mulig_avvik']]);
  assert.deepEqual(stoy.siste.avvik.map((a) => [a.id, a.grad]), [['romtemp_sprang:stue', 'varsel']]);
  assert.deepEqual(stoy.hendelser.filter((h) => h.type === 'avvik').map((h) => [h.n, h.grad]), [[30, 'varsel']]);
  assert.equal(stoy.siste.soner[0].settpunkt, 22, 'rommet følger programmet imens');
  // Målingen henger sammen igjen: den brukes straks.
  const etter = kjor(m, start + 48 * MIN, 3, () => ({ temp: 21.2 }));
  assert.equal(etter.bilder[0].soner[0].temp, 21.2);
  assert.deepEqual(etter.siste.avvik, []);
});

test('det et rom faktisk gjør, avvises ikke: lufting, rask oppvarming, bytte av føler og en måling som har vært borte', () => {
  const m = new Motor({}, { soner: [STUE], skygge: false });
  const start = oslo(2026, 1, 14, 10, 0);
  // Lufting med ytterdøra på vidt gap: en grad i minuttet. Brukes hele veien, og kjennes igjen som lufting.
  const lufting = kjor(m, start, 12, (n) => ({ temp: Math.max(14, 21.5 - Math.max(0, n - 2)) }));
  assert.equal(lufting.bilder.every((b) => b.soner[0].temp !== null), true);
  assert.deepEqual(typer(lufting, 'lufting_antatt').length, 1);
  assert.deepEqual(lufting.siste.avvik, []);
  // Vedovnen fyres opp: fire grader på ti minutter.
  const ved = kjor(m, start + 60 * MIN, 12, (n) => ({ temp: 14 + Math.min(4, n * 0.4) }));
  assert.equal(ved.bilder.every((b) => b.soner[0].temp !== null), true);
  // Bytte av føler: det nye nivået gjelder straks.
  const byttet = kjor(m, start + 80 * MIN, 3, (n) => ({ temp: n < 1 ? 18 : 6.5, tempKilde: n < 1 ? 'a' : 'b' }));
  assert.deepEqual(byttet.bilder.map((b) => b.soner[0].temp), [18, 6.5, 6.5]);
  // Målingen har vært borte i et kvarter (enheten svarte ikke): det den viser når den er tilbake, gjelder.
  const borte = kjor(m, start + 90 * MIN, 20, (n) => ({ temp: n < 2 ? 6.5 : n < 17 ? null : 17, tempKilde: 'b' }));
  assert.deepEqual(borte.bilder.slice(15).map((b) => b.soner[0].temp), [null, null, 17, 17, 17]);
  assert.deepEqual(borte.siste.avvik, []);
});

// ----------------------------------------------------------------------
//  Føler som står stille
// ----------------------------------------------------------------------
test('en finoppløst føler som står helt stille mens rommet skulle ha falt: varsles etter tre timer, og målingen brukes ikke', () => {
  // Slik det gikk før: føleren i termostaten hang på 22,6 °C, like over settpunktet. Ovnen gikk
  // aldri, rommet falt til under 15 °C på seks timer, og appen viste 22,6 °C og «normal».
  const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
  const start = oslo(2026, 1, 14, 10, 0);
  const temp = (n) => ({ temp: [22.4, 22.5][n] ?? 22.6, effektW: 0 });     // steg på 0,1 °C, så helt stille fra minutt 2
  const foer = kjor(m, start, 182, temp);
  assert.equal(foer.siste.soner[0].temp, 22.6, 'under tre timer: målingen brukes');
  assert.deepEqual(foer.bilder.flatMap((b) => b.avvik), []);
  assert.equal(m.t.staar.stue.trinn, 0.1, 'følerens oppløsning er sett');

  const etter = kjor(m, start + 182 * MIN, 1, () => ({ temp: 22.6, effektW: 0 }));
  const rom = etter.siste.soner[0];
  assert.deepEqual(etter.siste.avvik.map((a) => [a.id, a.grad, a.rom, a.tittel]), [['foler_staar:stue', 'varsel', 'stue', 'Stue: føleren står stille']]);
  // Det sies hva som er målt og hva som er regnet — ikke hva som er galt.
  assert.match(etter.siste.avvik[0].tekst, /^Den har vist nøyaktig 22,6 °C i 3 timer\. Med det ovnen har gjort i den tiden, skulle rommet — slik det er lært — ha vært rundt 18,\d °C nå\. Enten får rommet varme eller kulde fra noe appen ikke ser, eller så har føleren sluttet å måle\./);
  assert.deepEqual(typer(etter, 'avvik'), [[0, 'avvik']], 'sagt med en gang');
  assert.equal(rom.temp, null, 'målingen brukes ikke');
  assert.equal(rom.temp_lest, 22.6);
  assert.equal(rom.plan, null);
  assert.equal(rom.mal, rom.krav);
  // Appen prøver ikke å rette på det ved å skru opp: termostaten får programmets temperatur.
  assert.equal(rom.settpunkt, 22);
  assert.match(rom.grunn, /Temperaturmålingen brukes ikke: føleren har stått helt stille på 22,6 °C i 3 timer/);

  // Så lenge den står, læres ingenting, og det sies ikke en gang til.
  const vinduer = m.modeller.modell('stue').n;
  const videre = kjor(m, start + 183 * MIN, 180, () => ({ temp: 22.6, effektW: 0 }));
  assert.equal(m.modeller.modell('stue').n, vinduer);
  assert.equal(m.modeller.m.vindu.stue, undefined);
  assert.deepEqual(typer(videre, 'avvik'), []);
  assert.equal(videre.bilder.every((b) => b.soner[0].settpunkt === 22 && b.soner[0].temp === null), true);
  assert.match(videre.siste.avvik[0].tekst, /^Den har vist nøyaktig 22,6 °C i 6 timer\./);

  // Føleren løsner og viser det rommet faktisk holder. Det er ikke lufting: rommet trenger varme.
  const loesnet = kjor(m, start + 363 * MIN, 12, (n) => ({ temp: 15.3 - Math.floor(n / 2) * 0.1, effektW: 0 }));
  assert.equal(loesnet.bilder[0].soner[0].temp, 15.3);
  assert.deepEqual(loesnet.bilder[0].avvik, []);
  assert.deepEqual(loesnet.hendelser.filter((h) => h.type === 'avvik_over').map((h) => [h.n, h.tekst]), [[0, 'Stue: føleren viser nye verdier igjen.']]);
  assert.deepEqual(typer(loesnet, 'lufting_antatt'), []);
  assert.equal(loesnet.bilder.some((b) => b.soner[0].lufter), false, 'varmen pauses ikke i et rom som holder 15 °C');
});

test('uten effektmåling: står føleren stille godt over settpunktet, vet vi at ovnen står — og varsler på samme måte', () => {
  const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
  // Natt: kravet er 19 °C, og termostaten står på det motoren ber om. Føleren viser 22,6 °C.
  const start = oslo(2026, 1, 14, 23, 20);
  const k = kjor(m, start, 190, (n) => ({ temp: [22.4, 22.5][n] ?? 22.6 }));
  assert.deepEqual(k.hendelser.filter((h) => h.type === 'avvik').map((h) => [h.n, h.id, h.grad]), [[182, 'foler_staar:stue', 'varsel']]);
  assert.equal(k.siste.soner[0].temp, null);
});

test('en føler som melder i grove steg: mulig avvik etter seks timer — styringen er som før, og læringen hviler', () => {
  const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
  const start = oslo(2026, 1, 14, 9, 0);
  const temp = (n) => ({ temp: [21.5, 22][n] ?? 22.5, effektW: 0 });      // steg på 0,5 °C
  const foer = kjor(m, start, 362, temp);
  assert.equal(m.t.staar.stue.trinn, 0.5);
  assert.deepEqual(foer.bilder.flatMap((b) => b.avvik), [], 'tre timer er ikke nok for en føler som melder i halve grader');
  const vinduer = m.modeller.modell('stue').n;

  const etter = kjor(m, start + 362 * MIN, 120, temp.bind(null, 99));
  assert.deepEqual(etter.bilder[0].avvik.map((a) => [a.id, a.grad, a.tittel]), [['foler_staar:stue', 'mulig_avvik', 'Stue: føleren kan stå stille']]);
  assert.match(etter.bilder[0].avvik[0].tekst, /Føleren melder i grove steg, så det kan være riktig .* Styringen er ikke endret; læringen hviler så lenge føleren står\.$/);
  assert.equal(etter.siste.soner[0].temp, 22.5, 'målingen brukes fortsatt');
  assert.equal(m.modeller.modell('stue').n, vinduer, 'men det læres ikke av den');
  // Et mulig avvik er en hendelse i loggen, men ikke et varsel (se koblingen).
  assert.deepEqual(etter.hendelser.filter((h) => h.type === 'avvik').map((h) => h.grad), ['mulig_avvik']);
});

test('et rom som holder temperaturen med ovnen i gang, er ikke en føler som står — før det har gått et døgn uten en eneste endring', () => {
  const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
  const start = oslo(2026, 1, 14, 9, 0);
  // Termostaten slår av og på: halve tiden på 2 kW. Det er det som skal til for å holde 22,6 °C ved −8.
  const temp = (n) => ({ temp: [22.4, 22.5][n] ?? 22.6, effektW: n % 2 ? 2000 : 0 });
  const dogn = kjor(m, start, 24 * 60 + 2, temp);
  assert.deepEqual(dogn.bilder.flatMap((b) => b.avvik), [], 'ingenting å si fra om det første døgnet');
  const etter = kjor(m, start + (24 * 60 + 2) * MIN, 2, (n) => temp(n + 2));
  assert.deepEqual(etter.siste.avvik.map((a) => [a.id, a.grad, a.tittel]), [['foler_staar:stue', 'mulig_avvik', 'Stue: føleren har ikke endret seg på et døgn']]);
  assert.equal(etter.siste.soner[0].temp, 22.6, 'styringen er ikke endret');
});

test('det sies ikke mer enn målingene gir grunnlag for: ulært rom, opphold i målingene og termostat som ikke svarer', () => {
  const start = oslo(2026, 1, 14, 9, 0);
  const stille = (n) => ({ temp: [22.4, 22.5][n] ?? 22.6, effektW: 0 });
  // Ulært rom: det finnes ikke noe å regne mot. Tolv timer helt stille er ikke nok til å si noe.
  const ulaert = new Motor({}, { soner: [STUE], skygge: false });
  assert.deepEqual(kjor(ulaert, start, 12 * 60, stille).bilder.flatMap((b) => b.avvik), []);

  // Et opphold i målingene (appen har vært nede): hva føleren gjorde imens, vet vi ikke.
  const m = new Motor(laertStue(), { soner: [STUE], skygge: false });
  kjor(m, start, 170, stille);
  const etterOpphold = kjor(m, start + 190 * MIN, 175, () => ({ temp: 22.6, effektW: 0 }));
  assert.deepEqual(etterOpphold.bilder.flatMap((b) => b.avvik), [], 'tellingen begynner forfra etter oppholdet');
  const tre = kjor(m, start + 365 * MIN, 10, () => ({ temp: 22.6, effektW: 0 }));
  assert.deepEqual(tre.hendelser.filter((h) => h.type === 'avvik').map((h) => [h.n, h.grad]), [[5, 'varsel']], 'tre timer sammenhengende etter oppholdet');

  // En termostat som ikke svarer, meldes som utilgjengelig — ikke som en føler som står.
  const dod = new Motor(laertStue(), { soner: [STUE], skygge: false });
  kjor(dod, start, 5, stille);
  const utilgjengelig = kjor(dod, start + 5 * MIN, 400, () => ({ temp: 22.6, effektW: 0, levende: false }));
  assert.deepEqual(utilgjengelig.bilder.flatMap((b) => b.avvik), []);
  assert.equal(utilgjengelig.siste.soner[0].handling, 'utilgjengelig');
});
