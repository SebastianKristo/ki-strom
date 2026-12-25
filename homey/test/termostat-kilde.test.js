'use strict';

/**
 * Rommets settpunkt leses fra én termostat. Har rommet flere, eller faller termostaten ut og
 * kommer tilbake, må ikke forskjellen mellom to avlesninger tas for noe eieren har gjort.
 *
 * Meldt fra et ekte hus: stua har to ovner fra samme produsent, som faller ut og kommer
 * tilbake. Appen skrev «Stue: du satte 35 °C på termostaten. Det holdes til kl. 23:00», og
 * satte 35 °C på ovnene i ti timer. Ingen hadde rørt dem.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { MotorKobling } = require('../kobling/motor');
const { Motor } = require('../lib/motor');
const { Spotpriser } = require('../lib/spotpris');

const MIN = 60000;
const START = kal.osloTilUtc(2026, 12, 23, 12, 0);
const ROM = { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 2, profil: 'fellesrom', dag: 24, natt: 19 };

/** En termostat som tar imot det som skrives (eller ikke), og kan falle ut. */
function ovn(id, sett, { tar = true, maks = 35, steg = 0.5 } = {}) {
  const e = {
    id, name: id, available: true, tar, skrevet: [],
    capabilitiesObj: { target_temperature: { value: sett, min: 5, max: maks, step: steg }, measure_temperature: { value: 21 } },
  };
  e.staar = () => e.capabilitiesObj.target_temperature.value;
  e.sett = (v) => { e.capabilitiesObj.target_temperature.value = v; };
  e.setCapabilityValue = async ({ value }) => {
    if (e.available === false) throw new Error('utilgjengelig');
    e.skrevet.push(value);
    if (e.tar) e.sett(value);
  };
  return e;
}

/** Appen mot ovnene, minutt for minutt. `skjer(n, enheter)` kalles før hvert minutt. */
function hus(enheter, sone = {}) {
  const lager = { motor: { soner: [{ ...ROM, termostater: Object.keys(enheter), ...sone }], skygge: false } };
  const k = new MotorKobling({ homey: { settings: { get: (n) => lager[n], set: (n, v) => { lager[n] = v; } } }, log() {} });
  const h = { k, enheter, tekster: [], n: 0 };
  h.kjor = async (til, skjer = null) => {
    for (; h.n < til; h.n++) {
      const ms = START + h.n * MIN;
      if (skjer) skjer(h.n, enheter);
      k.bilde = k.motor.tick({ ms, kalk: null, spot: new Spotpriser(), vaer: null, uteMaalt: 0, totalW: 1500, timeKwh: 0.5, maalinger: k.maalinger(enheter, ms, ms) });
      for (const x of k.bilde.hendelser || []) h.tekster.push(`${h.n}: ${x.tekst}`);
      await k._skriv(enheter, ms);
    }
    return h;
  };
  h.overstyring = () => k.motor.t.overstyringer.stue || null;
  h.avvik = () => k.bilde.avvik.map((a) => a.id);
  return h;
}
const duSatte = (h) => h.tekster.filter((t) => /du satte/.test(t));

test('den andre ovnen i rommet står på 35 °C, og den første faller ut: ingen har satt 35, og 35 skrives ikke til noen', async () => {
  const enheter = { a: ovn('a', 24), b: ovn('b', 35, { tar: false }) };
  const h = hus(enheter);
  await h.kjor(60, (n, e) => { e.a.available = !(n >= 20 && n < 25); });
  assert.deepEqual(duSatte(h), [], 'at appen leser fra en annen termostat enn sist, er ikke en endring noen har gjort');
  assert.equal(h.overstyring(), null);
  assert.equal(enheter.a.staar(), 24);
  assert.ok(!enheter.a.skrevet.includes(35) && !enheter.b.skrevet.includes(35), 'appen har aldri skrevet 35 selv');
  // Ovnen som ikke følger, får det appen vil ha skrevet til seg — og etter en halvtime sies det fra.
  assert.ok(enheter.b.skrevet.length >= 1 && enheter.b.skrevet.every((v) => v === 24));
  assert.deepEqual(h.avvik(), ['termostat_folger_ikke:b']);
  assert.match(h.tekster.join('\n'), /Stue: b står på 35,0 °C, ikke 24,0 °C\. Appen har satt temperaturen uten at termostaten har fulgt etter/);
  assert.equal(h.tekster.length, 1, 'sagt én gang');
});

test('en ovn som sto på noe annet, rettes selv om rommets avlesning stemmer — og meldingen forsvinner når den følger', async () => {
  const enheter = { a: ovn('a', 24), b: ovn('b', 35) };
  const h = hus(enheter);
  await h.kjor(3);
  assert.equal(enheter.b.staar(), 24, 'før ble den stående på 35 til programmet skiftet neste gang');
  assert.deepEqual(enheter.a.skrevet, [], 'den som sto riktig, skrives det ikke til');
  await h.kjor(45);
  assert.deepEqual(h.avvik(), []);
  assert.deepEqual(h.tekster, []);
});

test('en ovn som var borte da appen skrev, får verdien når den er tilbake — og at kilden bytter etterpå, er ikke en endring', async () => {
  const enheter = { a: ovn('a', 19), b: ovn('b', 19) };
  const h = hus(enheter);
  // b er borte de første femten minuttene: appen setter 24 på a. Senere faller a ut i ti minutter.
  await h.kjor(60, (n, e) => { e.b.available = !(n < 15); e.a.available = !(n >= 30 && n < 40); });
  assert.deepEqual(duSatte(h), [], 'før: «du satte 19 °C», holdt til kl. 23');
  assert.equal(h.overstyring(), null);
  assert.deepEqual([enheter.a.staar(), enheter.b.staar()], [24, 24]);
});

test('du skrur på den andre ovnen i rommet: det holdes, og den første følger etter', async () => {
  const enheter = { a: ovn('a', 24), b: ovn('b', 24) };
  const h = hus(enheter);
  await h.kjor(60, (n, e) => { if (n === 20) e.b.sett(26); });
  assert.deepEqual(duSatte(h), ['20: Stue: du satte 26 °C på termostaten. Det holdes til kl. 23:00, da programmet skifter.']);
  assert.equal(h.overstyring().temp, 26);
  assert.deepEqual([enheter.a.staar(), enheter.b.staar()], [26, 26]);
  assert.deepEqual(h.avvik(), []);
});

test('en ovn som aldri har stått på det appen satte, og så endrer seg, er ikke deg', async () => {
  const enheter = { a: ovn('a', 24), b: ovn('b', 35, { tar: false }) };
  const h = hus(enheter);
  await h.kjor(60, (n, e) => { if (n === 20) e.b.sett(34); });
  assert.deepEqual(duSatte(h), []);
  assert.equal(h.overstyring(), null);
  assert.equal(enheter.a.staar(), 24);
});

test('termostaten viser plutselig 35 °C: det tas ikke i bruk, appen setter sin egen verdi igjen og sier hvorfor', async () => {
  const enheter = { a: ovn('a', 24) };
  const h = hus(enheter);
  await h.kjor(40, (n, e) => { if (n === 20) e.a.sett(35); });
  assert.deepEqual(duSatte(h), []);
  assert.equal(h.overstyring(), null);
  assert.equal(enheter.a.staar(), 24);
  assert.deepEqual(h.tekster, ['20: Stue: termostaten viser 35 °C. Appen holder ikke et rom over 30 °C etter en endring på termostaten, så den setter 24 °C igjen. Vil du ha rommet slik, endre temperaturen for rommet i innstillingene.']);
  // Skjer det igjen, rettes det igjen, men sies ikke på nytt de neste seks timene.
  await h.kjor(60, (n, e) => { if (n === 45) e.a.sett(35); });
  assert.equal(enheter.a.staar(), 24);
  assert.equal(h.tekster.length, 1);
});

test('innenfor grensene holdes det du setter som før — og et rom som selv har 32 °C som dagtemperatur, kan settes til 33', async () => {
  const stue = hus({ a: ovn('a', 24) });
  await stue.kjor(40, (n, e) => { if (n === 20) e.a.sett(28); });
  assert.equal(stue.overstyring().temp, 28);
  assert.equal(stue.enheter.a.staar(), 28);

  const bad = hus({ a: ovn('a', 32) }, { key: 'stue', navn: 'Bad', type: 'gulv', dag: 32, natt: 32, profil: 'konstant' });
  await bad.kjor(40, (n, e) => { if (n === 20) e.a.sett(33); });
  assert.equal(bad.overstyring(), null, '33 er over rommets egen temperatur: det avvises');
  const bad2 = hus({ a: ovn('a', 32) }, { key: 'stue', navn: 'Bad', type: 'gulv', dag: 32, natt: 32, profil: 'konstant' });
  await bad2.kjor(40, (n, e) => { if (n === 20) e.a.sett(31); });
  assert.equal(bad2.overstyring().temp, 31, 'opp til rommets egen temperatur holdes det');
});

test('termostaten har vært borte: det den viser de første ti minuttene etterpå, er ikke deg', async () => {
  const enheter = { a: ovn('a', 24) };
  const h = hus(enheter);
  // Borte minutt 20–24. Tilbake minutt 25, og to minutter senere viser den 27,5 (skyen henter seg inn).
  await h.kjor(45, (n, e) => { e.a.available = !(n >= 20 && n < 25); if (n === 27) e.a.sett(27.5); });
  assert.deepEqual(duSatte(h), []);
  assert.equal(h.overstyring(), null);
  assert.equal(enheter.a.staar(), 24, 'appens verdi settes igjen');
  // Senere, når den har vært stabil: da er en endring din.
  await h.kjor(70, (n, e) => { if (n === 50) e.a.sett(26); });
  assert.equal(duSatte(h).length, 1);
  assert.equal(h.overstyring().temp, 26);
});

test('en ovn som ikke tar imot, skrives det til hvert tiende minutt tre ganger, så hver time', async () => {
  const enheter = { a: ovn('a', 24), b: ovn('b', 35, { tar: false }) };
  const h = hus(enheter);
  await h.kjor(31);
  assert.equal(enheter.b.skrevet.length, 3, 'minutt 0, 10 og 20');
  await h.kjor(200);
  assert.equal(enheter.b.skrevet.length, 5, 'deretter én gang i timen: minutt 80 og 140');
  assert.deepEqual(enheter.a.skrevet, []);
});

test('hva en termostat skal stå på: med forskyvning, innenfor egne grenser, og hele grader teller som fulgt', () => {
  assert.equal(Motor.termostatMaal({ forskyvning: 2, min: 5, maks: 35 }, 24), 26);
  assert.equal(Motor.termostatMaal({ forskyvning: 0, min: 16, maks: 30 }, 12), 16);
  assert.equal(Motor.termostatFolger({ raa: 22, steg: 1, min: 5, maks: 35 }, 21.5), true);
  assert.equal(Motor.termostatFolger({ raa: 22, steg: 0.5, min: 5, maks: 35 }, 21.5), false);
  assert.equal(Motor.termostatFolger({ raa: 16, steg: 0.5, min: 16, maks: 30 }, 12), true);
});

test('ovner som er borte fra Homey i over en time: det sies fra én gang, samlet, og når de er tilbake', async () => {
  const enheter = { a: ovn('Ovn A', 24), b: ovn('Ovn B', 24) };
  for (const e of Object.values(enheter)) e.driverId = 'homey:app:no.eksempel.ovn:driver';
  const h = hus(enheter);
  await h.kjor(60, (n, e) => { const inne = n < 10 || (n >= 40 && n < 45); e.a.available = inne; e.b.available = inne; });
  assert.deepEqual(h.avvik().filter((id) => /borte/.test(id)), ['termostater_borte:no.eksempel.ovn']);
  assert.deepEqual(h.tekster, [], 'et kort bortfall er ikke noe å varsle om');
  await h.kjor(180);
  assert.equal(h.tekster.length, 1);
  assert.match(h.tekster[0], /2 ovner svarer ikke i Homey\. Ovn A, Ovn B\. Appen kan ikke styre dem og ser ikke hva de står på/);
  await h.kjor(185, (n, e) => { e.a.available = true; e.b.available = true; });
  assert.deepEqual(h.avvik(), []);
  assert.equal(h.tekster.length, 2);
  assert.match(h.tekster[1], /Ovnene svarer i Homey igjen/);
});
