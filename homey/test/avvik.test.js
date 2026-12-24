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
