'use strict';

/**
 * Kommandoer med urimelige verdier — fra en Flow, API-et eller en widget — avvises der de kommer
 * inn, før noe er endret. Temperaturen i en overstyring går rett til termostaten: 0 fra et tomt
 * felt, eller «ikke et tall», ville styrt rommet mot termostatens laveste temperatur.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const api = require('../api');
const { Motor, STANDARD } = require('../lib/motor');
const { MotorKobling } = require('../kobling/motor');
const { HusKobling } = require('../kobling/hus');
const { Spotpriser } = require('../lib/spotpris');

const oslo = (...a) => kal.osloTilUtc(...a);
const STUE = { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 1.5, profil: 'fellesrom', dag: 22, natt: 19, termostater: ['ovn'] };
const BAD = { key: 'bad', navn: 'Bad', type: 'gulv', prio: 1, nominell: 0.7, profil: 'bad', dag: 24, natt: 24, termostater: ['gulv'] };

function kobling() {
  // Homey lagrer som JSON: NaN blir null, akkurat som her.
  const lager = { motor: { soner: [STUE, BAD], skygge: false, aktiv: true } };
  const homey = { settings: { get: (n) => lager[n], set: (n, v) => { lager[n] = JSON.parse(JSON.stringify(v)); } } };
  const k = new MotorKobling({ homey, log() {} });
  return { k, lager, homey };
}

const UGYLDIGE_TEMPERATURER = [45, 30.5, 4.5, 2, 0, -40, NaN, Infinity, 'abc', '', '  ', null, undefined, true, false, [22], { temp: 22 }];

test('overstyring: en temperatur utenfor 5–30 °C, eller noe som ikke er et tall, avvises før noe er endret', () => {
  const { k } = kobling();
  for (const temp of UGYLDIGE_TEMPERATURER) {
    assert.throws(() => k.overstyr('bad', temp, 60), /Temperaturen må være mellom 5 og 30/, `tok imot ${JSON.stringify(temp)} (${typeof temp})`);
    assert.throws(() => k.overstyr('stue', temp), /Temperaturen må være mellom 5 og 30/, `tok imot ${JSON.stringify(temp)} uten varighet`);
  }
  assert.deepEqual(k.motor.t.overstyringer, {}, 'ingen overstyring ble satt');
});

test('overstyring: gyldige temperaturer tas imot som tall, også når de kommer som tekst', () => {
  const { k } = kobling();
  const naa = Date.now();
  k.overstyr('stue', 24.5, 30);
  assert.equal(k.motor.t.overstyringer.stue.temp, 24.5);
  assert.ok(Math.abs(k.motor.t.overstyringer.stue.tilMs - (naa + 30 * 60000)) < 5000);
  k.overstyr('stue', '21.5', '45');
  assert.deepEqual([k.motor.t.overstyringer.stue.temp, typeof k.motor.t.overstyringer.stue.temp], [21.5, 'number']);
  assert.ok(Math.abs(k.motor.t.overstyringer.stue.tilMs - (Date.now() + 45 * 60000)) < 5000);
  for (const temp of [5, 30]) { k.overstyr('bad', temp, 10); assert.equal(k.motor.t.overstyringer.bad.temp, temp, 'grensene selv er gyldige'); }
});

test('overstyring: uten varighet gjelder to timer; en varighet som ikke kan stemme avvises', () => {
  const { k } = kobling();
  for (const ingen of [undefined, null, '', 0]) {
    k.motor.fjernOverstyring();
    k.overstyr('stue', 23, ingen);
    assert.ok(Math.abs(k.motor.t.overstyringer.stue.tilMs - (Date.now() + 120 * 60000)) < 5000, `varighet ${JSON.stringify(ingen)} ga ikke to timer`);
  }
  k.motor.fjernOverstyring();
  for (const min of [-5, 0.5, 1441, 1e9, NaN, Infinity, 'lenge', true, [60]]) {
    assert.throws(() => k.overstyr('stue', 23, min), /Varigheten må være mellom 1 og 1440 minutter/, `tok imot ${JSON.stringify(min)}`);
  }
  assert.deepEqual(k.motor.t.overstyringer, {});
});

test('hold: samme grenser som overstyring, og ukjente rom avvises', () => {
  const { k } = kobling();
  for (const temp of UGYLDIGE_TEMPERATURER) assert.throws(() => k.hold('bad', temp), /Temperaturen må være mellom 5 og 30/, `tok imot ${JSON.stringify(temp)}`);
  assert.throws(() => k.hold('finnes_ikke', 22), /Ukjent rom/);
  assert.throws(() => k.overstyr(undefined, 22, 60), /Ukjent rom/);
  assert.deepEqual(k.motor.t.overstyringer, {});
  k.hold('bad', '25');
  assert.deepEqual([k.motor.t.overstyringer.bad.temp, k.motor.t.overstyringer.bad.hold], [25, true]);
});

test('pause og reservasjon: varighet og effekt må være tall innenfor grensene', () => {
  const { k } = kobling();
  for (const min of [-1, 1441, 'abc', NaN, true]) assert.throws(() => k.pause('stue', min), /Pausen må være mellom 1 og 1440 minutter/, `tok imot ${JSON.stringify(min)}`);
  assert.equal((k.motor.t.pauser || {}).stue, undefined);
  k.pause('stue');
  assert.ok(Math.abs(k.motor.t.pauser.stue.tilMs - (Date.now() + 60 * 60000)) < 5000, 'uten varighet gjelder en time');

  for (const watt of [null, '', 0, -500, 25001, 'mye', NaN, true]) assert.throws(() => k.reserver('Tørketrommel', watt, 60), /Effekten må være mellom 1 og 25 000 W/, `tok imot ${JSON.stringify(watt)}`);
  assert.throws(() => k.reserver('Tørketrommel', 2000, 'lenge'), /Varigheten må være mellom 1 og 1440 minutter/);
  assert.throws(() => k.reserver('', 2000, 60), /må ha et navn/);
  assert.equal(k.reservasjoner.t.liste.length, 0);
  k.reserver('Tørketrommel', '2000');
  assert.deepEqual(k.reservasjoner.t.liste.map((r) => [r.navn, r.kw, Math.round((r.tilMs - r.bedtMs) / 60000)]), [['Tørketrommel', 2, 120]]);
});

test('API-et sender verdiene videre som de kom: null og tomt er ikke 0 °C, og et kall uten innhold forklares', async () => {
  const { k } = kobling();
  const homey = { app: { motor: k, regnNaa: async () => {} } };
  for (const temp of [null, '', undefined, 'abc', 2, 45]) {
    await assert.rejects(async () => api.overstyr({ homey, body: { rom: 'bad', temp, minutter: 60 } }), /Temperaturen må være mellom 5 og 30/, `tok imot ${JSON.stringify(temp)}`);
    await assert.rejects(async () => api.overstyr({ homey, body: { rom: 'bad', temp, hold: true } }), /Temperaturen må være mellom 5 og 30/, `holdt ${JSON.stringify(temp)}`);
  }
  await assert.rejects(async () => api.overstyr({ homey, body: undefined }), /Ukjent rom/);
  await assert.rejects(async () => api.pause({ homey, body: undefined }), /Ukjent rom/);
  await assert.rejects(async () => api.reserver({ homey, body: undefined }), /Effekten må være/);
  assert.deepEqual(k.motor.t.overstyringer, {});
  assert.deepEqual(await api.overstyr({ homey, body: { rom: 'stue', temp: '23', minutter: '30' } }), { ok: true });
  assert.equal(k.motor.t.overstyringer.stue.temp, 23);
});

test('motoren tar aldri imot noe som ikke er et tall, og en ugyldig lagret overstyring er ingen overstyring', () => {
  const naa = oslo(2026, 1, 14, 12, 0);
  const tilstand = {};
  const m = new Motor(tilstand, { ...STANDARD, aktiv: true, skygge: false, soner: [STUE, BAD] });
  for (const temp of [NaN, Infinity, null, undefined, '22', true]) {
    assert.equal(m.overstyr('bad', temp, 60, naa), false, `overstyr tok imot ${String(temp)}`);
    assert.equal(m.hold('bad', temp, naa), false, `hold tok imot ${String(temp)}`);
  }
  for (const min of [NaN, 0, -10, Infinity, null, '60']) assert.equal(m.overstyr('bad', 22, min, naa), false, `varighet ${String(min)}`);
  assert.deepEqual(m.t.overstyringer, {});
  assert.equal(m.overstyr('bad', 26, 60, naa), true);
  assert.equal(m.t.overstyringer.bad.temp, 26);

  // Lagret av en eldre versjon: «ikke et tall» ble til null i lageret, og null ble lest som 0 °C.
  m.t.overstyringer = { bad: { temp: null, tilMs: naa + 3600000 }, stue: { temp: 23, tilMs: null } };
  const maalinger = {
    stue: { temp: 21.5, settpunkt: 22, effektW: 0, levende: true, steg: 0.5, min: 5, maks: 30 },
    bad: { temp: 23.8, settpunkt: 24, effektW: 0, levende: true, steg: 0.5, min: 5, maks: 30 },
  };
  const b = m.tick({ ms: naa, kalk: null, spot: new Spotpriser(), vaer: null, uteMaalt: -5, totalW: 1500, timeKwh: 0.2, maalinger });
  const bad = b.soner.find((p) => p.key === 'bad');
  const stue = b.soner.find((p) => p.key === 'stue');
  assert.equal(bad.settpunkt, 24, 'badet følger programmet, ikke termostatens laveste verdi');
  assert.equal(stue.settpunkt, 22);
  assert.deepEqual(m.t.overstyringer, {}, 'de ugyldige er ryddet bort');
});

// ----------------------------------------------------------------------
//  Lading og bereder
// ----------------------------------------------------------------------
function husApp() {
  const lager = {
    hus: {
      lading: { automatikk: true, bryter: { enhet: 'lader', kap: 'onoff' }, effekt: { enhet: 'lader', kap: 'measure_power' } },
      bereder: { automatikk: true, bryter: { enhet: 'vvb', kap: 'onoff' } },
    },
  };
  const app = {
    homey: { settings: { get: (n) => lager[n], set: (n, v) => { lager[n] = JSON.parse(JSON.stringify(v)); } }, notifications: { createNotification: async () => {} } },
    motor: { innstillinger: () => ({ aktiv: true, skygge: false, dagStart: '06:00' }), bilde: null },
    spot: new Spotpriser(),
    bilde: null,
    utloser: new Proxy({}, { get: () => ({ trigger: async () => {} }) }),
    log() {},
    error(e) { throw e instanceof Error ? e : new Error(String(e)); },
  };
  app.hus = new HusKobling(app);
  return app;
}

test('«lad nå»: antall timer må være et tall fra 1 til 48; uten tall gjelder tolv timer', () => {
  const app = husApp();
  for (const timer of [-5, 0, 0.5, 49, 1e9, NaN, 'abc', true]) {
    assert.throws(() => app.hus.ladehandling('naa', { timer }), /Antall timer må være mellom 1 og 48/, `tok imot ${JSON.stringify(timer)}`);
  }
  assert.equal(app.hus.lading.m.modus || null, null, 'ingen modus ble satt');
  app.hus.ladehandling('naa');
  assert.ok(Math.abs(app.hus.lading.m.modus.tilMs - (Date.now() + 12 * 3600000)) < 5000);
  app.hus.ladehandling('naa', { timer: '3' });
  assert.ok(Math.abs(app.hus.lading.m.modus.tilMs - (Date.now() + 3 * 3600000)) < 5000);
  assert.throws(() => app.hus.ladehandling('billigst', { antall: true, tid: '07:00' }), /Antall timer må være mellom 1 og 24/);
  assert.throws(() => app.hus.ladehandling(undefined, null), /Ukjent ladehandling/);
});

test('bereder: «varm opp nå» tar bare imot minutter fra 1 til 1440; uten tall gjelder en time', () => {
  const app = husApp();
  const foer = app.hus.bereder.m.boost_til || null;
  for (const minutter of [-10, 0, 1441, 1e9, NaN, 'abc', true]) {
    assert.throws(() => app.hus.berederHandling('boost', { minutter }), /Antall minutter må være mellom 1 og 1440/, `tok imot ${JSON.stringify(minutter)}`);
    assert.throws(() => app.hus.berederHandling('boost', minutter), /Antall minutter må være mellom 1 og 1440/, `tok imot ${JSON.stringify(minutter)} som tall`);
  }
  assert.equal(app.hus.bereder.m.boost_til || null, foer, 'ingenting ble endret');
  app.hus.berederHandling('boost');
  assert.ok(Math.abs(app.hus.bereder.m.boost_til - (Date.now() + 60 * 60000)) < 5000);
  app.hus.berederHandling('boost', 30);
  assert.ok(Math.abs(app.hus.bereder.m.boost_til - (Date.now() + 30 * 60000)) < 5000);
});
