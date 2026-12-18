'use strict';

/**
 * Koblingen mellom motoren og Homey: det som leses fra enhetene. En enhet som har falt ut,
 * eller en kapabilitet som aldri har meldt noe, er ikke en måling.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { MotorKobling } = require('../kobling/motor');
const { Spotpriser } = require('../lib/spotpris');

const oslo = (...a) => kal.osloTilUtc(...a);
const ROM = { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 1.5, profil: 'fellesrom', dag: 22, natt: 19 };

function kobling(sone) {
  const lager = { motor: { soner: [{ ...ROM, ...sone }], skygge: false } };
  return new MotorKobling({ homey: { settings: { get: (n) => lager[n], set: (n, v) => { lager[n] = v; } } }, log() {} });
}

const termostat = (id, { tilgjengelig = true, temp = 21, sett = 22, watt = 1500 } = {}) => ({
  id, name: id, available: tilgjengelig,
  capabilitiesObj: {
    target_temperature: { value: sett, min: 5, max: 30, step: 0.5 },
    measure_temperature: { value: temp },
    measure_power: { value: watt, lastUpdated: new Date(oslo(2026, 12, 9, 9, 59)).toISOString() },
  },
});

test('en termostat som har falt ut gir ingen målinger: verdiene som står igjen er gamle', () => {
  const naa = oslo(2026, 12, 9, 10);
  const enheter = { ovn: termostat('ovn', { tilgjengelig: false }) };
  const k = kobling({ termostater: ['ovn'], effekt: [{ enhet: 'ovn', kap: 'measure_power' }] });
  const m = k.maalinger(enheter, naa).stue;
  assert.equal(m.levende, false);
  assert.equal(m.temp, null, 'temperaturen er den siste den meldte, ikke en måling');
  assert.equal(m.settpunkt, null);
  assert.equal(m.effektW, null, 'effekten likeså');
  // Kommer den tilbake, leses den som før
  enheter.ovn.available = true;
  const tilbake = k.maalinger(enheter, naa).stue;
  assert.deepEqual([tilbake.levende, tilbake.temp, tilbake.settpunkt, tilbake.effektW], [true, 21, 22, 1500]);
});

test('motoren regner ikke med gammel effekt fra en ovn som har falt ut', () => {
  const naa = oslo(2026, 12, 9, 10, 10);
  const enheter = { ovn: termostat('ovn', { tilgjengelig: false, watt: 1500 }) };
  const k = kobling({ termostater: ['ovn'], effekt: [{ enhet: 'ovn', kap: 'measure_power' }] });
  const b = k.motor.tick({ ms: naa, kalk: null, spot: new Spotpriser(), vaer: null, uteMaalt: 0, totalW: 2000, timeKwh: 0.3, maalinger: k.maalinger(enheter, naa) });
  // Hele husets forbruk er «det appen ikke styrer»: ingen vet hva ovnen trekker nå.
  assert.equal(b.uregulert_kw, 2);
  assert.equal(b.styrt_w, 0);
  assert.equal(b.soner[0].handling, 'utilgjengelig');
  assert.equal(b.soner[0].settpunkt, null, 'og den røres ikke');
  assert.equal(b.soner[0].effekt, 0);
});

test('med flere termostater i rommet leses det fra en som svarer', () => {
  const naa = oslo(2026, 12, 9, 10);
  const enheter = { a: termostat('a', { tilgjengelig: false, temp: 15, sett: 10, watt: 900 }), b: termostat('b', { temp: 20.5, sett: 21, watt: 400 }) };
  const k = kobling({ termostater: ['a', 'b'], effekt: [{ enhet: 'a', kap: 'measure_power' }, { enhet: 'b', kap: 'measure_power' }], forskyvning: { b: 1 } });
  const m = k.maalinger(enheter, naa).stue;
  assert.equal(m.levende, true);
  assert.equal(m.temp, 20.5);
  assert.equal(m.tempKilde, 'b');
  assert.equal(m.settpunkt, 20, 'settpunktet fra den som svarer, uten dens forskyvning');
  assert.equal(m.effektW, 400);
});

test('valgt temperaturføler som har falt ut: termostatens egen måling brukes', () => {
  const naa = oslo(2026, 12, 9, 10);
  const enheter = {
    ovn: termostat('ovn', { temp: 20 }),
    foler: { id: 'foler', available: false, capabilitiesObj: { measure_temperature: { value: 23.5 } } },
  };
  const k = kobling({ termostater: ['ovn'], temp: { enhet: 'foler', kap: 'measure_temperature' } });
  const m = k.maalinger(enheter, naa).stue;
  assert.equal(m.temp, 20);
  assert.equal(m.tempKilde, 'ovn');
  enheter.foler.available = true;
  assert.equal(k.maalinger(enheter, naa).stue.temp, 23.5);
});

test('en kapabilitet som aldri har meldt noe er ikke 0', () => {
  const naa = oslo(2026, 12, 9, 10);
  const enheter = { ovn: { id: 'ovn', available: true, capabilitiesObj: { target_temperature: { value: null }, measure_temperature: { value: null }, measure_power: { value: null } } } };
  const k = kobling({ termostater: ['ovn'], effekt: [{ enhet: 'ovn', kap: 'measure_power' }] });
  const m = k.maalinger(enheter, naa).stue;
  assert.equal(m.temp, null, 'ikke 0 °C');
  assert.equal(m.settpunkt, null);
  assert.equal(m.effektW, null, 'ikke 0 W');
  assert.equal(MotorKobling.verdi(enheter, { enhet: 'ovn', kap: 'measure_temperature' }), null);
  assert.equal(MotorKobling.verdi({ ute: { available: true, capabilitiesObj: { measure_temperature: { value: 0 } } } }, { enhet: 'ute', kap: 'measure_temperature' }), 0, 'en målt null er en måling');
  assert.equal(MotorKobling.verdi({ ute: { available: true, capabilitiesObj: { measure_temperature: { value: '' } } } }, { enhet: 'ute', kap: 'measure_temperature' }), null);
});

test('utemåler som har falt ut gir ingen utetemperatur, så værvarselet brukes', () => {
  const enheter = { ute: { id: 'ute', available: false, capabilitiesObj: { measure_temperature: { value: -12 } } } };
  assert.equal(MotorKobling.verdi(enheter, { enhet: 'ute', kap: 'measure_temperature' }), null);
  enheter.ute.available = true;
  assert.equal(MotorKobling.verdi(enheter, { enhet: 'ute', kap: 'measure_temperature' }), -12);
});

test('kWh-telleren til en ovn som har falt ut sier ikke at den står', () => {
  const start = oslo(2026, 12, 9, 10);
  const ovn = { id: 'ovn', available: true, capabilitiesObj: { target_temperature: { value: 22 }, measure_temperature: { value: 21 },
    measure_power: { value: 800, lastUpdated: new Date(start - 6200 * 3600000).toISOString() }, meter_power: { value: 4.5, lastUpdated: new Date(start).toISOString() } } };
  const enheter = { ovn };
  const k = kobling({ termostater: ['ovn'], effekt: [{ enhet: 'ovn', kap: 'measure_power' }] });
  const les = (min) => k.maalinger(enheter, start + min * 60000).stue.effektW;
  assert.equal(les(0), null);
  ovn.capabilitiesObj.meter_power = { value: 4.9, lastUpdated: new Date(start + 30 * 60000).toISOString() };
  assert.equal(les(30), 800);
  ovn.available = false;
  assert.equal(les(120), null, 'utilgjengelig: vi vet ikke — ikke 0 W');
});
