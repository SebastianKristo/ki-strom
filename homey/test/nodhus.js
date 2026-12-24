'use strict';

/**
 * Et hus for prøvene av vakta og nødreguleringen: appen kjøres gjennom app.js mot en etterlignet
 * Homey med strømmåler, to termostater (stue og bad) og et relé til berederen.
 *
 * Samme oppsett som øverst i nodregulering.test.js, med litt mer å skru på: `ekstra` legger til
 * enheter, `skriv` på en enhet avgjør hva en skriving gjør (henge, feile sent), `hentEnhet`
 * avgjør hva Homey svarer på én enhet, og `satt` teller lagringene.
 */

const Module = require('node:module');
const kal = require('../lib/kalender');
const manifest = require('../app.json');

class Grunn { log(...a) { this.homey.logg.push(a.map(String).join(' ')); } error(...a) { this.homey.feil.push(a.map((x) => (x && x.message) || String(x)).join(' ')); } }
const falskHomey = { App: class extends Grunn {}, Driver: class extends Grunn {}, Device: class extends Grunn {} };
const ekteLast = Module._load;
Module._load = function last(navn, ...rest) {
  if (navn === 'homey') return falskHomey;
  if (navn === 'homey-api') return { HomeyAPI: { createAppAPI: async ({ homey }) => homey.falskApi } };
  return ekteLast.call(this, navn, ...rest);
};
const KiEnergiApp = require('../app');
const api = require('../api');

const MIN = 60000;
const kopi = (x) => JSON.parse(JSON.stringify(x));
const ROM = [
  { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 1, profil: 'fellesrom', dag: 22, natt: 19, aktiv: true, styrt: true,
    termostater: ['ovn1'], effekt: [{ enhet: 'ovn1', kap: 'measure_power' }], temp: { enhet: 'ovn1', kap: 'measure_temperature' } },
  { key: 'bad', navn: 'Bad', type: 'gulv', prio: 2, nominell: 0.6, profil: 'konstant', dag: 24, natt: 24, aktiv: true, styrt: true,
    termostater: ['gulv1'], effekt: [{ enhet: 'gulv1', kap: 'measure_power' }], temp: { enhet: 'gulv1', kap: 'measure_temperature' } },
];
const VVB = { bryter: { enhet: 'vvb', kap: 'onoff' }, effekt: { enhet: 'vvb', kap: 'measure_power' }, maksMinUtenEffekt: 0, termostatC: 75, fastMontert: true, utfallSikring: 'auto_paa' };

function lagHomey({ motor = {}, hus = {}, ekstra = null } = {}) {
  const lager = {
    innstillinger: { nettselskap: 'elvia', maalerEnhet: 'maaler1', effektKapabilitet: 'measure_power', energiKapabilitet: 'meter_power' },
    motor: { aktiv: true, skygge: false, soner: kopi(ROM), ...motor },
    hus: { vvb: { ...VVB }, ...hus },
  };
  const lyttere = [];
  const skrevet = [];
  const satt = [];           // alle settings.set-kall: [nokkel, ms]
  const enhet = (id, navn, kap) => ({
    id, name: navn, zone: 'z1', available: true, driverId: 'homey:app:no.annen:x', feiler: false, skriv: null,
    capabilities: Object.keys(kap), capabilitiesObj: kap,
    async setCapabilityValue({ capabilityId, value }) {
      if (this.skriv) return this.skriv({ capabilityId, value });
      if (this.feiler) throw new Error('enheten svarer ikke');
      skrevet.push([id, capabilityId, value, Date.now()]);
      this.capabilitiesObj[capabilityId].value = value;
    },
  });
  const termostat = (id, navn, temp, settpunkt) => ({ ...enhet(id, navn, {
    target_temperature: { value: settpunkt, min: 5, max: 30, step: 0.5 }, measure_temperature: { value: temp }, measure_power: { value: 0 } }), class: 'thermostat' });
  const enheter = {
    maaler1: { ...enhet('maaler1', 'Strømmåler', { measure_power: { value: 800 }, meter_power: { value: 50000 } }), makeCapabilityInstance(k) { return { value: this.capabilitiesObj[k].value, destroy() {} }; } },
    ovn1: termostat('ovn1', 'Stue panelovn', 21.5, 22),
    gulv1: termostat('gulv1', 'Bad gulvvarme', 24, 24),
    vvb: { ...enhet('vvb', 'Varmtvannsbereder', { onoff: { value: true }, measure_power: { value: 0 } }), class: 'socket' },
  };
  if (ekstra) ekstra({ enheter, enhet, termostat });
  const homey = {
    enheter, skrevet, lager, satt, feil: [], logg: [], varsler: [], utlost: [],
    apiFeil: null,
    hentEnheter: null,
    hentEnhet: null,
    notifications: { createNotification: async (v) => { homey.varsler.push(v.excerpt); } },
    geolocation: { getLatitude: () => 59.91, getLongitude: () => 10.75 },
    settings: {
      get: (k) => lager[k],
      set: (k, v) => { lager[k] = kopi(v); satt.push([k, Date.now()]); lyttere.forEach((f) => f(k)); },
      on: (hendelse, f) => lyttere.push(f),
    },
    setInterval: () => 0,
    flow: {
      getTriggerCard: (id) => ({ trigger: async (tokens) => { homey.utlost.push([id, tokens]); } }),
      getConditionCard: () => ({ registerRunListener: () => {} }),
      getActionCard: () => ({ registerRunListener: () => {}, registerArgumentAutocompleteListener: () => {} }),
    },
    drivers: { getDriver: () => ({ getDevices: () => [] }) },
    falskApi: {
      devices: {
        getDevices: async () => {
          if (homey.apiFeil) throw homey.apiFeil;
          return homey.hentEnheter ? homey.hentEnheter() : enheter;
        },
        getDevice: async ({ id } = {}) => { if (homey.apiFeil) throw homey.apiFeil; return homey.hentEnhet ? homey.hentEnhet(id) : enheter[id]; },
      },
      zones: { getZones: async () => ({ z1: { name: 'Hus' } }) },
      users: { getUsers: async () => (homey.hentBrukere ? homey.hentBrukere() : {}) },
      logic: { getVariables: async () => ({}) },
    },
    __: (k) => k,
  };
  return homey;
}

async function start(t, valg, { time = 2 } = {}) {
  const naa = kal.osloTilUtc(2026, 1, 14, time, 0);
  t.mock.timers.enable({ apis: ['Date'], now: naa });
  t.mock.method(globalThis, 'fetch', async (url) => (String(url).includes('api.met.no')
    ? { ok: true, json: async () => ({ properties: { timeseries: Array.from({ length: 60 }, (_, n) => ({
      time: new Date(naa + n * 3600000).toISOString(), data: { instant: { details: { air_temperature: -4, wind_speed: 2, cloud_area_fraction: 80 } } } })) } }) }
    : { ok: false, json: async () => ({}) }));
  const homey = lagHomey(valg);
  const app = new KiEnergiApp();
  app.homey = homey;
  app.manifest = manifest;
  homey.app = app;
  await app.onInit();
  const ro = async () => { for (let n = 0; n < 40; n++) await new Promise((r) => setImmediate(r)); };
  await ro();
  const minutt = async (antall = 1) => {
    for (let n = 0; n < antall; n++) {
      t.mock.timers.setTime(Date.now() + MIN);
      await app._tick();
      await ro();
    }
  };
  const svikt = (melding = 'Ugyldig tid') => {
    const ekte = app.motor.motor.tick;
    app.motor.motor.tick = () => { throw new Error(melding); };
    return () => { app.motor.motor.tick = ekte; };
  };
  const sp = (id) => homey.enheter[id].capabilitiesObj.target_temperature.value;
  const varsler = (type) => homey.utlost.filter(([id, tok]) => id === 'varsel' && (!type || tok.type === type)).map(([, tok]) => tok.tekst);
  return { app, homey, minutt, svikt, sp, varsler, ro };
}

module.exports = { start, lagHomey, MIN, ROM, VVB, kopi, kal, api, KiEnergiApp, manifest, gjenopprett: () => { Module._load = ekteLast; } };
