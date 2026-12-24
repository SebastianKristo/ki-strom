'use strict';

/**
 * Starter app.js, enheten og API-et mot en etterlignet Homey. Fanger feil i koblingskoden
 * (innstillinger, måler, flow, enhet) som de rene testene i lib/ ikke ser.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const path = require('node:path');
const kal = require('../lib/kalender');
const { SENSORER } = require('../lib/sensorer');
const manifest = require('../app.json');

class Grunn { log() {} error(...a) { throw new Error(`appen logget en feil: ${a.join(' ')}`); } }
const falskHomey = { App: class extends Grunn {}, Driver: class extends Grunn {}, Device: class extends Grunn {} };

const ekteLast = Module._load;
Module._load = function last(navn, ...rest) {
  if (navn === 'homey') return falskHomey;
  if (navn === 'homey-api') return { HomeyAPI: { createAppAPI: async ({ homey }) => homey.falskApi } };
  return ekteLast.call(this, navn, ...rest);
};
test.after(() => { Module._load = ekteLast; });

function lagHomey(innstillinger) {
  const lager = { innstillinger };
  const lyttere = [];
  const utlost = [];
  const maaler = {
    id: 'maaler1', name: 'Strømmåler', zone: 'z1', driverId: 'homey:app:no.annen:han',
    capabilities: ['measure_power', 'meter_power'],
    capabilitiesObj: { measure_power: { value: 2400 }, meter_power: { value: 166682.27 } },
    lyttere: {},
    makeCapabilityInstance(kap, cb) {
      this.lyttere[kap] = cb;
      return { value: this.capabilitiesObj[kap].value, destroy() {} };
    },
  };
  const skrevet = [];
  const termostat = (id, navn, sone, temp, settpunkt, effekt) => ({
    id, name: navn, zone: sone, class: 'thermostat', available: true, driverId: 'homey:app:no.annen:ovn',
    capabilities: ['target_temperature', 'measure_temperature', 'measure_power'],
    capabilitiesObj: { target_temperature: { value: settpunkt, min: 5, max: 30 }, measure_temperature: { value: temp }, measure_power: { value: effekt } },
    async setCapabilityValue({ capabilityId, value }) { skrevet.push([id, capabilityId, value]); this.capabilitiesObj[capabilityId].value = value; },
  });
  const enheterIHomey = {
    maaler1: maaler,
    ovn1: termostat('ovn1', 'Stue Panelovn', 'z2', 20.5, 19, 900),
    ovn2: termostat('ovn2', 'Stue Oljefyr', 'z2', 20.5, 19, 600),
    gulv1: termostat('gulv1', 'Bad Gulvvarme', 'z3', 24.5, 24, 0),
    bil: { ...termostat('bil', 'Bil klima', 'z1', 3, 20, 0), class: 'car' },
    ute1: { id: 'ute1', name: 'Outdoor Meter', zone: 'z1', capabilities: ['measure_temperature'], capabilitiesObj: { measure_temperature: { value: -3.3 } } },
    vvb: {
      id: 'vvb', name: 'Varmtvannsbereder', zone: 'z3', class: 'socket', capabilities: ['onoff', 'measure_power'],
      capabilitiesObj: { onoff: { value: true }, measure_power: { value: 0 } },
      async setCapabilityValue({ capabilityId, value }) { skrevet.push(['vvb', capabilityId, value]); this.capabilitiesObj[capabilityId].value = value; },
    },
  };
  const enkel = (id, navn, klasse, kap) => ({
    id, name: navn, zone: 'z1', class: klasse, capabilities: Object.keys(kap), capabilitiesObj: kap, driverId: 'homey:app:no.annen:x',
    async setCapabilityValue({ capabilityId, value }) { skrevet.push([id, capabilityId, value]); this.capabilitiesObj[capabilityId].value = value; },
  });
  enheterIHomey.lader = enkel('lader', 'Billader', 'evcharger', {
    onoff: { value: false, type: 'boolean', setable: true }, target_current: { value: 6, type: 'number', setable: true },
    measure_power: { value: 0, type: 'number' }, measure_battery: { value: 55, type: 'number' } });
  enheterIHomey.lampe = enkel('lampe', 'Ganglampe', 'light', { onoff: { value: true, setable: true }, dim: { value: 0.9, setable: true } });
  enheterIHomey.bevegelse = enkel('bevegelse', 'Gang bevegelse', 'sensor', { alarm_motion: { value: false, lastUpdated: '2026-11-23T10:00:00.000Z' } });
  const variabler = { v1: { id: 'v1', name: 'Rune Posisjon', type: 'boolean', value: true }, v2: { id: 'v2', name: 'Teller', type: 'number', value: 3 } };
  const varsler = [];
  const homey = {
    maaler,
    utlost,
    skrevet,
    enheterIHomey,
    variabler,
    varsler,
    notifications: { createNotification: async (v) => { varsler.push(v.excerpt); } },
    geolocation: { getLatitude: () => 59.91, getLongitude: () => 10.75 },
    settings: {
      get: (k) => lager[k],
      set: (k, v) => { lager[k] = JSON.parse(JSON.stringify(v)); lyttere.forEach((f) => f(k)); },
      on: (hendelse, f) => lyttere.push(f),
    },
    setInterval: () => 0,
    flow: {
      getTriggerCard: (id) => ({ trigger: async (tokens) => { utlost.push([id, tokens]); } }),
      getConditionCard: (id) => ({ registerRunListener: (f) => { homey.betingelser[id] = f; } }),
      getActionCard: (id) => ({
        registerRunListener: (f) => { homey.handlinger[id] = f; },
        registerArgumentAutocompleteListener: (navn, f) => { homey.autofullfor[id] = f; },
      }),
    },
    betingelser: {},
    handlinger: {},
    autofullfor: {},
    enheter: [],
    motorenheter: [],
    drivers: { getDriver: (id) => ({ getDevices: () => (id === 'energimotor' ? homey.motorenheter : homey.enheter) }) },
    falskApi: {
      devices: { getDevices: async () => enheterIHomey, getDevice: async ({ id } = {}) => enheterIHomey[id] || maaler },
      zones: { getZones: async () => ({ z1: { name: 'Gang' }, z2: { name: 'Stue' }, z3: { name: 'Bad' } }) },
      users: { getUsers: async () => ({ u1: { id: 'u1', name: 'Sebastian', present: false } }) },
      logic: { getVariables: async () => variabler },
    },
    __: (k) => k,
  };
  return homey;
}

test('appen starter, leser måleren, fyller enheten og svarer på API-et', async (t) => {
  const naa = kal.osloTilUtc(2026, 11, 23, 12, 0);
  t.mock.timers.enable({ apis: ['Date'], now: naa });
  const dato = (ms) => new Date(ms).toISOString();
  const hentet = [];
  t.mock.method(globalThis, 'fetch', async (url, valg) => {
    hentet.push([url, valg]);
    if (url.includes('api.met.no')) {
      return { ok: true, json: async () => ({ properties: { timeseries: Array.from({ length: 48 }, (_, n) => ({
        time: dato(naa + n * 3600000), data: { instant: { details: { air_temperature: -4 } } } })) } }) };
    }
    return {
      ok: true,
      json: async () => Array.from({ length: 24 }, (_, n) => {
        const a = kal.osloTilUtc(2026, 11, 23) + n * 3600000;
        return { NOK_per_kWh: 1.0, time_start: dato(a), time_end: dato(a + 3600000) };
      }),
    };
  });

  const KiEnergiApp = require('../app');
  const Device = require('../drivers/stromkalkulator/device');
  const Driver = require('../drivers/stromkalkulator/driver');
  const api = require('../api');

  const homey = lagHomey({ nettselskap: 'elvia', maalerEnhet: 'maaler1', effektKapabilitet: 'measure_power', energiKapabilitet: 'meter_power' });
  const app = new KiEnergiApp();
  app.homey = homey;
  app.manifest = manifest;
  homey.app = app;
  await app.onInit();

  // Enheten får alle sensorene
  const verdier = {};
  const enhet = new Device();
  enhet.homey = homey;
  enhet.hasCapability = () => true;
  enhet.addCapability = async () => {};
  enhet.getCapabilityValue = (id) => verdier[id];
  enhet.setCapabilityValue = async (id, v) => { verdier[id] = v; };
  homey.enheter.push(enhet);
  await enhet.onInit();
  assert.equal(verdier.measure_power, 2400);
  assert.equal(verdier.ki_tariff, 'dag');
  assert.equal(verdier.ki_kapasitetsledd, 150);
  assert.ok(Math.abs(verdier.ki_spotpris - 1.25) < 1e-9);
  assert.equal(verdier.ki_maleproblem, false);
  for (const s of SENSORER) assert.ok(s.id in verdier, `${s.id} ble ikke satt`);

  // Måleren går: 3 kWh på en time
  t.mock.timers.setTime(naa + 3600000 + 10000);
  homey.maaler.capabilitiesObj.meter_power.value = 166685.27;
  homey.maaler.lyttere.meter_power(166685.27);
  await app._tick();
  assert.equal(app.status().maaned.kwh, 3);
  // Første prøve kom på hel time, så timen 12–13 er en hel, målt time: flow-kortet utløses.
  assert.deepEqual(homey.utlost.filter(([id]) => id === 'time_lukket').map(([, tok]) => tok), [{ kwh: 3, ny_topp: true }]);
  assert.equal(app.status().nettleie.topper[0].kw, 3);

  // API-et
  assert.equal((await api.status({ homey })).nettselskap, 'Elvia');
  assert.equal((await api.priser({ homey })).prisomraade, 'NO1');
  assert.ok((await api.nettselskap({ homey })).some((n) => n.id === 'elvia'));
  assert.deepEqual((await api.enheter({ homey })).find((e) => e.id === 'maaler1').sone, 'Gang');
  const ny = await api.settInnstillinger({ homey, body: { harNorgespris: true, ukjent: 'x' } });
  assert.equal(ny.harNorgespris, true);
  assert.equal(ny.ukjent, undefined);
  assert.equal(ny.maalerEnhet, 'maaler1');
  await new Promise((r) => setImmediate(r));
  app._tick();
  assert.equal(app.status().pris.norgespris_aktiv, true);
  assert.equal(await homey.betingelser.norgespris_aktiv({}), true);
  assert.equal(await homey.betingelser.totalpris_over({ grense: 5 }), false);

  // --- Energimotoren ---
  const vent = () => new Promise((r) => setImmediate(r));
  await vent();
  const met = hentet.find(([url]) => url.includes('api.met.no'));
  assert.match(met[1].headers['User-Agent'], /Stromstyrer-Homey/);
  assert.equal(app.motor.vaer.punkter.length, 48);

  // Forslag: ett rom per Homey-sone med termostater; bilen er ikke et rom
  const forslag = await api.romforslag({ homey });
  assert.deepEqual(forslag.map((r) => r.key), ['bad', 'stue']);
  const stue = forslag.find((r) => r.key === 'stue');
  assert.deepEqual(stue.termostater, ['ovn2', 'ovn1']);     // sortert på navn: Oljefyr, Panelovn
  assert.equal(stue.effekt.length, 2);
  assert.equal(forslag.find((r) => r.key === 'bad').profil, 'konstant');
  assert.deepEqual((await api.temperatursensorer({ homey })).map((x) => x.id), ['ute1']);
  assert.equal((await api.termostater({ homey })).length, 4);
  assert.ok(!(await api.enheter({ homey })).some((e) => e.id === 'bil' && false));

  // Skyggemodus er standard: motoren regner, men rører ingenting
  await api.settMotorinnstillinger({ homey, body: { soner: forslag, ute: { enhet: 'ute1', kap: 'measure_temperature' } } });
  await app._motorTick(Date.now());
  let m = await api.motor({ homey });
  assert.equal(m.skygge, true);
  assert.equal(m.ute, -3.3);
  assert.equal(m.styrt_w, 1500);
  assert.equal(m.soner.find((p) => p.key === 'stue').mal, 22);
  assert.deepEqual(homey.skrevet, []);

  // Enheten «Energimotor» viser bildet, og bryteren for skyggemodus slår den av
  const Motorenhet = require('../drivers/energimotor/device');
  const mv = {};
  const lyttere = {};
  const me = new Motorenhet();
  me.homey = homey;
  me.hasCapability = () => true;
  me.addCapability = async () => {};
  me.getCapabilityValue = (id) => mv[id];
  me.setCapabilityValue = async (id, v) => { mv[id] = v; };
  me.registerCapabilityListener = (id, f) => { lyttere[id] = f; };
  homey.motorenheter.push(me);
  await me.onInit();
  assert.equal(mv.ki_skyggemodus, true);
  assert.equal(mv.measure_temperature, -3.3);
  assert.equal(typeof mv.ki_motor_forklaring, 'string');
  await lyttere.ki_skyggemodus(false);
  await app._motorTick(Date.now());
  // Stua (begge ovnene) settes til 22; badet står alt på 24
  assert.deepEqual(homey.skrevet, [['ovn2', 'target_temperature', 22], ['ovn1', 'target_temperature', 22]]);
  await app._motorTick(Date.now());
  assert.equal(homey.skrevet.length, 2, 'samme settpunkt skrives ikke på nytt');

  // Diagnosen leser enhetene og forklarer hvert rom
  const diagnose = await api.diagnose({ homey });
  if (process.env.KI_DUMP) require('fs').writeFileSync(process.env.KI_DUMP, JSON.stringify(diagnose));
  assert.deepEqual(diagnose.rom.map((r) => r.key).sort(), app.motor.innstillinger().soner.map((s) => s.key).sort());
  assert.ok(diagnose.rom.every((r) => r.funn.length > 0 && r.enheter.length > 0));
  assert.match(diagnose.tekst, /== Sammendrag ==/);
  assert.match(diagnose.tekst, /Enhet \[termostat\]/);
  // Overstyring fra flow-kort og API
  assert.deepEqual(await homey.autofullfor.overstyr_rom('st'), [{ name: 'Stue', id: 'stue' }]);
  await homey.handlinger.overstyr_rom({ rom: { id: 'stue' }, temp: 24, minutter: 30 });
  await app._motorTick(Date.now());
  assert.deepEqual(homey.skrevet.slice(2), [['ovn2', 'target_temperature', 24], ['ovn1', 'target_temperature', 24]]);
  await api.fjernOverstyring({ homey, body: { rom: 'stue' } });
  await assert.rejects(async () => api.overstyr({ homey, body: { rom: 'finnes_ikke', temp: 20 } }), /Ukjent rom/);
  m = (await app.motor.tick(Date.now()));
  assert.equal(m.soner.find((p) => p.key === 'stue').mal, 22);
  assert.equal(await homey.betingelser.motor_status_er({ status: m.status }), true);
  await homey.handlinger.sett_skyggemodus({ modus: 'paa' });
  assert.equal(app.motor.innstillinger().skygge, true);

  // --- Huset: personer, bortemodus og bereder ---
  assert.deepEqual((await api.personkilder({ homey })).map((k) => `${k.type}:${k.id}`), ['variabel:v1', 'bruker:u1']);
  assert.deepEqual((await api.brytere({ homey })).map((b) => b.id), ['lader', 'vvb']);     // lamper er ikke med
  homey.skrevet.length = 0;
  await api.settHusinnstillinger({ homey, body: {
    personer: [{ key: 'rune', navn: 'Rune', type: 'voksen', kilde: { type: 'variabel', id: 'v1' } },
      { key: 'sebastian', navn: 'Sebastian', type: 'ungdom', kilde: { type: 'bruker', id: 'u1' } }],
    borteAutoTimer: 1,
    // maksMinUtenEffekt 0: et relé som står på uten å trekke strøm utenfor vinduet slås av med en gang (ellers etter ti minutter)
    vvb: { bryter: { enhet: 'vvb', kap: 'onoff' }, effekt: { enhet: 'vvb', kap: 'measure_power' }, maksMinUtenEffekt: 0 },
  } });
  assert.equal(app.hus.innstillinger().vvb.vinduStart, '22:00', 'uendrede bereder-innstillinger beholdes');
  // Skyggemodus står på: berederen vurderes, men releet røres ikke
  assert.equal(app.motor.innstillinger().skygge, true);
  let hus = await api.hus({ homey });
  // Relé og effektmåling er valgt, men ingenting er bekreftet: berederen står på, og termostaten styrer
  assert.equal(hus.bereder.status, 'På — termostaten styrer');
  assert.equal(hus.bereder.lastflytting.tillatt, false);
  assert.equal(hus.bereder.styrer, false);
  assert.deepEqual(homey.skrevet, []);
  assert.deepEqual(homey.varsler, [], 'i skyggemodus varsles det ikke om styring som ikke skjer');
  await app.motor.settInnstillinger({ skygge: false });
  await app._motorTick(Date.now());
  await app._motorTick(Date.now());
  // Utenfor skyggemodus: fortsatt ingen av-kommando, og eieren får vite én gang hva som mangler
  assert.deepEqual(homey.skrevet.filter(([id]) => id === 'vvb'), []);
  assert.equal(homey.varsler.filter((v) => /Berederen står nå på hele tiden/.test(v)).length, 1);
  assert.equal(homey.utlost.filter(([id, tok]) => id === 'varsel' && tok.type === 'forutsetninger').length, 1);
  // Eieren bekrefter forutsetningene. Tull og tomme verdier lagres som «ikke bekreftet».
  let lagret = await api.settHusinnstillinger({ homey, body: { vvb: { termostatC: 'varm', fastMontert: 'ja', utfallSikring: 'kanskje' } } });
  assert.deepEqual([lagret.vvb.termostatC, lagret.vvb.fastMontert, lagret.vvb.utfallSikring], [null, false, null]);
  // «Releet har ingen slik sikring» er et svar, og lagres — men gir ikke lov til å slå berederen av.
  // Det eldre valget «godtatt» (eieren tok risikoen selv) leses som det samme.
  for (const svar of ['ingen', 'godtatt']) {
    lagret = await api.settHusinnstillinger({ homey, body: { vvb: { termostatC: '75', fastMontert: true, utfallSikring: svar } } });
    assert.deepEqual([lagret.vvb.termostatC, lagret.vvb.fastMontert, lagret.vvb.utfallSikring], [75, true, 'ingen'], svar);
    await app._motorTick(Date.now());
    const b = (await api.hus({ homey })).bereder;
    assert.equal(b.lastflytting.aktiv, false, svar);
    assert.equal(b.status, 'På — termostaten styrer', svar);
    assert.ok(b.lastflytting.mangler.some((t) => /ingen sikring mot at Homey faller ut/.test(t)), svar);
    assert.deepEqual(homey.skrevet.filter(([id]) => id === 'vvb'), [], 'releet røres ikke');
  }
  lagret = await api.settHusinnstillinger({ homey, body: { vvb: { termostatC: '75', fastMontert: true, utfallSikring: 'auto_paa' } } });
  assert.deepEqual([lagret.vvb.termostatC, lagret.vvb.fastMontert, lagret.vvb.utfallSikring], [75, true, 'auto_paa']);
  assert.match(lagret.vvb.forutsetningerSatt, /^\d{4}-\d{2}-\d{2}T/);
  assert.equal(lagret.vvb.maksMinUtenEffekt, 0, 'resten av bereder-innstillingene beholdes');
  // Appen har ennå ikke sett en full oppvarming: releet står på til termostaten har koblet ut
  await app._motorTick(Date.now());
  hus = await api.hus({ homey });
  assert.equal(hus.bereder.status, 'Venter på første oppvarming');
  assert.equal(hus.bereder.lastflytting.aktiv, true);
  assert.equal(hus.bereder.tillit, 'ukjent');
  assert.deepEqual(homey.skrevet.filter(([id]) => id === 'vvb'), []);
  // En full oppvarming er observert (styringen selv prøves i vvb-testene): nå flyttes oppvarmingen
  app.hus.bereder.m.bekreftet_ms = Date.now() - 20 * 3600000;
  app.hus.bereder.m.siste_syklus = Date.now() - 20 * 3600000;
  app.hus.bereder.m.tvungen = false;
  await app._motorTick(Date.now());
  hus = await api.hus({ homey });
  assert.equal(hus.modus, 'Hjemme');
  assert.deepEqual(hus.personer.map((p) => p.hjemme), [true, false]);
  // Kl. 13 er utenfor vinduet og berederen trekker ingenting: releet slås av
  assert.deepEqual(homey.skrevet.filter(([id]) => id === 'vvb'), [['vvb', 'onoff', false]]);
  assert.equal(hus.bereder.status, 'Venter på vinduet');
  await vent();          // enheten oppdateres uten at ticket venter på den
  assert.equal(mv.ki_modus, 'Hjemme');
  assert.equal(mv.ki_bereder_status, 'Venter på vinduet');

  // Rune drar: etter en time er huset i bortemodus, og stua får bortetemperatur
  homey.variabler.v1.value = false;
  await app._motorTick(Date.now());
  t.mock.timers.setTime(Date.now() + 61 * 60000);
  await app._motorTick(Date.now());
  hus = await api.hus({ homey });
  assert.equal(hus.borte, true);
  await vent();
  assert.equal(mv.ki_bortemodus, true);
  assert.ok(homey.varsler.some((v) => /bortemodus/.test(v)));
  assert.ok(homey.utlost.some(([id, tok]) => id === 'bortemodus_endret' && tok.borte === true));
  assert.equal((await api.motor({ homey })).soner.find((p) => p.key === 'stue').krav, 16);
  assert.equal(await homey.betingelser.bortemodus_er_paa({}), true);
  assert.equal(await homey.betingelser.alle_er_borte({}), true);

  // Hjemkomst kl. 17 fra flow-kort, og så kommer Rune hjem
  await homey.handlinger.sett_hjemkomst({ tid: '17:00' });
  await app._motorTick(Date.now());
  assert.equal((await api.hus({ homey })).hjemkomst_kl, '17:00');
  homey.variabler.v1.value = true;
  await app._motorTick(Date.now());
  assert.equal((await api.hus({ homey })).borte, false);
  assert.ok(homey.utlost.some(([id]) => id === 'noen_kom_hjem'));
  assert.equal((await api.motor({ homey })).soner.find((p) => p.key === 'stue').krav, 22);

  // Bryteren på enheten og API-et
  await lyttere.ki_bortemodus(true);
  assert.equal(app.hus.hus.t.borte, true);
  await api.bortemodus({ homey, body: { paa: false } });
  await api.bereder({ homey, body: { handling: 'boost', minutter: 30 } });
  await app._motorTick(Date.now());
  assert.equal((await api.hus({ homey })).bereder.status, 'Boost');
  await assert.rejects(async () => api.bereder({ homey, body: { handling: 'tull' } }), /Ukjent handling/);

  // Svarene Home Assistant-kontrollversjonen leser. Skrives til tests/fixtures når
  // KI_SKRIV_FIXTUR er satt, så Python-testene der prøves mot det appen faktisk sender.
  if (process.env.KI_SKRIV_FIXTUR) {
    const fs = require('node:fs');
    const fixtur = {
      status: await api.status({ homey }), motor: await api.motor({ homey }), hus: await api.hus({ homey }),
      innstillinger: await api.hentInnstillinger({ homey }), motorinnstillinger: await api.hentMotorinnstillinger({ homey }),
      husinnstillinger: await api.hentHusinnstillinger({ homey }),
    };
    fs.mkdirSync(path.join(__dirname, '..', '..', 'tests', 'fixtures'), { recursive: true });
    fs.writeFileSync(path.join(__dirname, '..', '..', 'tests', 'fixtures', 'homey_svar.json'), `${JSON.stringify(fixtur, null, 1)}\n`);
  }

  // --- Elbillading og lys ---
  // Berederen står i boost og holder av 2 kW; da er det ikke plass til bilen. Avbryt boosten først.
  await api.bereder({ homey, body: { handling: 'avbryt' } });
  // Overstyring: fra API, fra velgeren på Energimotor-enheten og fra flow-kort
  await api.bereder({ homey, body: { handling: 'paa', timer: 10 } });
  assert.match((await api.hus({ homey })).bereder.forklaring, /Overstyrt: står på til kl\./);
  assert.equal(mv.ki_bereder_overstyr, 'annet');
  await lyttere.ki_bereder_overstyr('t12');
  const til12 = Date.parse((await api.hus({ homey })).bereder.overstyrt_til);
  assert.ok(Math.abs(til12 - Date.now() - 12 * 3600000) < 60000);
  await homey.handlinger.bereder_paa_til({ tid: '06:00' });
  assert.ok(Date.parse((await api.hus({ homey })).bereder.overstyrt_til) - Date.now() <= 24 * 3600000);
  await assert.rejects(async () => api.bereder({ homey, body: { handling: 'paa' } }), /antall timer/);
  await lyttere.ki_bereder_overstyr('av');
  assert.equal((await api.hus({ homey })).bereder.overstyrt_til, null);
  assert.equal(mv.ki_bereder_overstyr, 'av');
  homey.skrevet.length = 0;
  assert.ok((await api.alleEnheter({ homey })).find((e) => e.id === 'lader').kap.some((k) => k.id === 'target_current' && k.kanSettes));
  await api.settHusinnstillinger({ homey, body: {
    lading: { bryter: { enhet: 'lader', kap: 'onoff' }, strom: { enhet: 'lader', kap: 'target_current' },
      effekt: { enhet: 'lader', kap: 'measure_power' }, soc: { enhet: 'lader', kap: 'measure_battery' }, trinn: [6, 10, 16] },
    lys: [{ key: 'gang', navn: 'Gang', type: 'glemt', lys: 'lampe', naervaer: { enhet: 'bevegelse', kap: 'alarm_motion' }, fravaerMin: 5 }],
  } });
  // God plass i timen: bilen starter på høyeste trinn som får plass, strøm først og så bryter
  const lader = homey.skrevet.filter(([id]) => id === 'lader');
  assert.deepEqual(lader.map(([, kap]) => kap), ['target_current', 'onoff']);
  assert.equal(lader[1][2], true);
  const trinn = lader[0][2];
  assert.ok([6, 10, 16].includes(trinn));
  hus = await api.hus({ homey });
  assert.equal(hus.lading.handling, 'start');
  assert.equal(hus.lading.soc, 55);
  assert.equal(app.hus.lading.m.satt_trinn, trinn);
  // Lampa i gangen: fraværet regnes fra appen først så den på, så ingenting skjer med en gang …
  assert.equal(hus.lys.gang.status, 'venter');
  assert.deepEqual(homey.skrevet.filter(([id]) => id === 'lampe'), []);
  // … men etter seks minutter uten bevegelse slås den av
  t.mock.timers.setTime(Date.now() + 6 * 60000);
  await app._motorTick(Date.now());
  assert.deepEqual(homey.skrevet.filter(([id]) => id === 'lampe'), [['lampe', 'onoff', false]]);
  assert.equal((await api.hus({ homey })).lys.gang.status, 'slatt_av');
  // Bilens forbruk regnes ikke som husets øvrige last
  homey.enheterIHomey.lader.capabilitiesObj.measure_power.value = 2300;
  await app._motorTick(Date.now());
  const medBil = await api.motor({ homey });
  assert.ok(medBil.lading_kw > 0);
  assert.equal((await api.hus({ homey })).lading.handling, 'hold');
  // Fullt batteri: stopper
  homey.enheterIHomey.lader.capabilitiesObj.measure_battery.value = 85;
  await app._motorTick(Date.now());
  assert.deepEqual(homey.skrevet[homey.skrevet.length - 1], ['lader', 'onoff', false]);
  // Flow-kortet slår automatikken av: da røres ikke laderen
  await homey.handlinger.sett_ladeautomatikk({ modus: 'av' });
  assert.equal(app.hus.innstillinger().lading.automatikk, false);
  assert.equal(app.hus.innstillinger().lading.trinn.length, 3, 'resten av ladeoppsettet beholdes');
  await app._motorTick(Date.now());
  assert.equal((await api.hus({ homey })).lading.handling, 'manuell');
  await homey.handlinger.sett_ladeautomatikk({ modus: 'paa' });
  homey.enheterIHomey.lader.capabilitiesObj.measure_battery.value = 55;
  homey.enheterIHomey.lader.capabilitiesObj.measure_power.value = 0;
  await app._motorTick(Date.now());

  // Widgeten får ett samlet sammendrag
  const oversikt = await require('../widgets/oversikt/api').oversikt({ homey });
  assert.equal(oversikt.modus, 'Hjemme');
  assert.equal(oversikt.bereder, 'Venter på vinduet');
  assert.deepEqual(oversikt.rom.map((r) => r.navn).sort(), ['Bad', 'Stue']);
  assert.equal(typeof oversikt.time.grense, 'number');
  assert.equal(oversikt.trinn, '2-5 kW');

  // Paring og lagring
  assert.equal((await new (require('../drivers/energimotor/driver'))().onPairListDevices.call({ homey })).length, 1);
  const driver = new Driver();
  driver.homey = homey;
  assert.equal((await driver.onPairListDevices()).length, 1);
  await app.onUninit();
  assert.equal(homey.settings.get('tilstand').maaned, '2026-11');
  assert.ok(homey.settings.get('motor_tilstand').profil);
  assert.equal(homey.settings.get('hus_tilstand').hus.borte, false);
});

test('måleren leses også når den ikke melder selv, og et register som står stille erstattes av effekten', async (t) => {
  const naa = kal.osloTilUtc(2026, 11, 26, 10, 0);
  t.mock.timers.enable({ apis: ['Date'], now: naa });
  t.mock.method(global, 'fetch', async () => ({ ok: false, json: async () => ({}) }));
  const KiEnergiApp = require('../app');
  const homey = lagHomey({ nettselskap: 'elvia', maalerEnhet: 'maaler1', effektKapabilitet: 'measure_power', energiKapabilitet: 'meter_power' });
  const app = new KiEnergiApp();
  app.homey = homey;
  app.manifest = manifest;
  homey.app = app;
  await app.onInit();
  const steg = async (minutter, hver) => {
    for (let n = 0; n < minutter; n++) { t.mock.timers.setTime(Date.now() + 60000); if (hver) hver(); await app._tick(); }
  };
  // Lytteren kalles aldri (koblingen er falt ut), men verdiene på enheten endrer seg: 3 kW i en time
  const m = homey.maaler.capabilitiesObj;
  m.measure_power.value = 3000;
  await steg(60, () => { m.meter_power.value += 0.05; });
  assert.ok(Math.abs(app.status().maaned.kwh - 3) < 0.06, `lest hvert minutt: ${app.status().maaned.kwh}`);
  assert.equal(app.status().maaler.kilde, 'register');
  assert.equal(app.status().maaler.effekt_w, 3000);

  // Så stopper registeret, mens huset fortsatt bruker 3 kW. Etter to timer regnes det fra effekten.
  await steg(119);
  assert.equal(app.status().maaler.kilde, 'register');
  await steg(3);
  assert.equal(app.status().maaler.kilde, 'effekt');
  assert.ok(app.status().problemer.some((p) => p.includes('står stille')));
  const foer = app.status().maaned.kwh;
  await steg(60);
  assert.ok(Math.abs(app.status().maaned.kwh - foer - 3) < 0.1, `fra effekten: ${app.status().maaned.kwh - foer}`);
  // Registeret våkner: tilbake til det, uten hopp
  await steg(30, () => { m.meter_power.value += 0.05; });
  assert.equal(app.status().maaler.kilde, 'register');
  assert.ok(app.status().maaned.kwh - foer < 5);
  assert.ok(Math.max(...app.status().nettleie.topper.map((x) => x.kw)) < 3.5);
});

test('timens forbruk fra effekten lagres med resten av tilstanden, ikke hvert minutt — og overlever en omstart', async (t) => {
  const naa = kal.osloTilUtc(2026, 11, 26, 10, 0);
  t.mock.timers.enable({ apis: ['Date'], now: naa });
  t.mock.method(global, 'fetch', async () => ({ ok: false, json: async () => ({}) }));
  const KiEnergiApp = require('../app');
  const homey = lagHomey({ nettselskap: 'elvia', maalerEnhet: 'maaler1', effektKapabilitet: 'measure_power', energiKapabilitet: 'meter_power' });
  const start = (h) => { const app = new KiEnergiApp(); app.homey = h; app.manifest = manifest; h.app = app; return app; };
  let app = start(homey);
  await app.onInit();
  const lagringer = [];
  const ekteSett = homey.settings.set;
  homey.settings.set = (k, v) => { if (k === 'timeforbruk') lagringer.push(Date.now()); ekteSett(k, v); };
  const steg = async (minutter) => { for (let n = 0; n < minutter; n++) { t.mock.timers.setTime(Date.now() + 60000); await app._tick(); } };
  // Huset bruker 3 kW, og registeret står stille: timens forbruk regnes fra effekten.
  homey.maaler.capabilitiesObj.measure_power.value = 3000;
  await steg(31);
  assert.deepEqual(lagringer, [], 'ingen lagring per minutt (før: én hvert minutt)');
  assert.ok(Math.abs(app.timeforbruk.kwh - 1.5) < 0.06, `en halvtime på 3 kW: ${app.timeforbruk.kwh}`);
  // Den jevnlige lagringen (hvert femte minutt i drift) tar den med.
  app._lagre();
  assert.equal(lagringer.length, 1);
  await steg(4);
  // Appen stopper (oppdatering): tilstanden lagres på vei ut, og den nye starter derfra.
  await app.onUninit();
  assert.equal(lagringer.length, 2);
  const lagret = homey.settings.get('timeforbruk');
  assert.ok(Math.abs(lagret.kwh - 1.7) < 0.06, `lagret ved stopp: ${lagret.kwh}`);
  t.mock.timers.setTime(Date.now() + 2 * 60000);
  app = start(homey);
  await app.onInit();
  await app._tick();
  assert.ok(Math.abs(app.timeforbruk.kwh - 1.8) < 0.07, `etter omstarten, med de to minuttene appen var nede: ${app.timeforbruk.kwh}`);
  assert.ok(app.status().time.kwh >= 1.7, `timen ser ikke ubrukt ut etter omstarten: ${app.status().time.kwh}`);
});

test('app.json er bygget fra tabellene', () => {
  const { MOTOR_SENSORER } = require('../lib/sensorer');
  assert.deepEqual(manifest.drivers[0].capabilities, ['measure_power', ...SENSORER.map((s) => s.id)]);
  assert.deepEqual(manifest.drivers[1].capabilities, ['onoff', 'ki_skyggemodus', 'ki_bortemodus', 'ki_bereder_overstyr', 'measure_temperature', ...MOTOR_SENSORER.map((s) => s.id)]);
  for (const s of [...SENSORER, ...MOTOR_SENSORER]) assert.ok(manifest.capabilities[s.id], s.id);
  const api = require('../api');
  assert.deepEqual(Object.keys(manifest.api).sort(), Object.keys(api).sort());
  assert.equal(path.basename(manifest.images.small), 'small.png');
  assert.deepEqual(Object.keys(manifest.widgets).sort(), ['aktivitet', 'effekt', 'effektmaaler', 'elbil', 'energi', 'forbruk', 'hus', 'oversikt', 'rom', 'strompris']);
  for (const id of Object.keys(manifest.widgets)) assert.deepEqual(Object.keys(manifest.widgets[id].api), Object.keys(require(`../widgets/${id}/api`)), id);
});
