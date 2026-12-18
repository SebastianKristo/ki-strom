'use strict';

/**
 * Spotprisene gjennom app.js, mot en etterlignet Homey: bytte av prisområde, priser som
 * ligger lagret fra et annet område, og prislisten etter at innstillingene er endret.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const Module = require('node:module');
const kal = require('../lib/kalender');
const manifest = require('../app.json');

class Grunn { log() {} error(...a) { this.homey.feil.push(a.map(String).join(' ')); } }
const falskHomey = { App: class extends Grunn {}, Driver: class extends Grunn {}, Device: class extends Grunn {} };
const ekteLast = Module._load;
Module._load = function last(navn, ...rest) {
  if (navn === 'homey') return falskHomey;
  if (navn === 'homey-api') return { HomeyAPI: { createAppAPI: async ({ homey }) => homey.falskApi } };
  return ekteLast.call(this, navn, ...rest);
};
test.after(() => { Module._load = ekteLast; });
const KiEnergiApp = require('../app');

const MIN = 60000;
const TIME = 3600000;
const oslo = (aar, mnd, dag, time = 0, min = 0) => kal.osloTilUtc(aar, mnd, dag, time, min);
const kopi = (x) => JSON.parse(JSON.stringify(x));
const MAALER = { maalerEnhet: 'maaler1', effektKapabilitet: 'measure_power', energiKapabilitet: 'meter_power' };

function lagHomey(innstillinger, lager0 = {}) {
  const lager = { ...kopi(lager0), innstillinger };
  const lyttere = [];
  const naa = new Date(Date.now());
  const maaler = {
    id: 'maaler1', name: 'Strømmåler', zone: 'z1', driverId: 'homey:app:no.annen:han', available: true,
    capabilities: ['measure_power', 'meter_power'],
    capabilitiesObj: { measure_power: { value: 2400, lastUpdated: naa }, meter_power: { value: 50000, lastUpdated: naa } },
    makeCapabilityInstance(k) { return { value: this.capabilitiesObj[k].value, destroy() {} }; },
  };
  return {
    maaler, lager, feil: [],
    notifications: { createNotification: async () => {} },
    geolocation: { getLatitude: () => 59.91, getLongitude: () => 10.75 },
    settings: {
      get: (k) => lager[k],
      set: (k, v) => { lager[k] = kopi(v); lyttere.forEach((f) => f(k)); },
      on: (hendelse, f) => lyttere.push(f),
    },
    setInterval: () => 0,
    flow: {
      getTriggerCard: () => ({ trigger: async () => {} }),
      getConditionCard: () => ({ registerRunListener: () => {} }),
      getActionCard: () => ({ registerRunListener: () => {}, registerArgumentAutocompleteListener: () => {} }),
    },
    drivers: { getDriver: () => ({ getDevices: () => [] }) },
    falskApi: {
      devices: { getDevices: async () => ({ maaler1: maaler }), getDevice: async () => maaler },
      zones: { getZones: async () => ({ z1: { name: 'Gang' } }) },
      users: { getUsers: async () => ({}) },
      logic: { getVariables: async () => ({}) },
    },
    __: (k) => k,
  };
}

async function startApp(homey) {
  const app = new KiEnergiApp();
  app.homey = homey;
  app.manifest = manifest;
  homey.app = app;
  app._motorTick = async () => {};      // effektmotoren har sine egne tester; her prøves prisene
  await app.onInit();
  return app;
}

/** Et nett som svarer som hvakosterstrommen.no: `prisFor(område)` er prisen hele døgnet, null = feil. */
function spotnett(hentet, prisFor) {
  return async (adresse) => {
    const m = /prices\/(\d{4})\/(\d\d)-(\d\d)_(NO\d)\.json/.exec(String(adresse));
    if (!m) return { ok: false, json: async () => ({}) };
    hentet.push(`${m[2]}-${m[3]} ${m[4]}`);
    const pris = prisFor(m[4]);
    if (pris === null) return { ok: false, status: 500, json: async () => ({}) };
    const start = kal.osloTilUtc(Number(m[1]), Number(m[2]), Number(m[3]));
    return {
      ok: true,
      json: async () => Array.from({ length: 24 }, (_, n) => ({
        NOK_per_kWh: pris, time_start: new Date(start + n * TIME).toISOString(), time_end: new Date(start + (n + 1) * TIME).toISOString(),
      })),
    };
  };
}
const ro = async () => { for (let n = 0; n < 6; n++) await new Promise((r) => setImmediate(r)); };
const prisNaa = (app) => app.prisdag(Date.now()).idag.find((x) => x.start === kal.timestart(Date.now())).pris;

test('nytt nettselskap i et annet prisområde: prisene hentes på nytt med en gang, og området lagres', async (t) => {
  const start = oslo(2026, 11, 24, 14, 0);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const hentet = [];
  t.mock.method(globalThis, 'fetch', spotnett(hentet, (omraade) => (omraade === 'NO1' ? 1.2 : 0.05)));
  // Ny bruker i Nord-Norge: appen starter med standard nettselskap (Elvia, NO1)
  const homey = lagHomey({ ...MAALER });
  const app = await startApp(homey);
  assert.equal(app.status().prisomraade, 'NO1');
  assert.equal(app.status().pris.spot_eks_mva, 1.2);
  const omraadeVedStart = homey.lager.spot_omraade;
  const dyr = prisNaa(app);

  // Så velges nettselskapet (Arva, NO4)
  homey.settings.set('innstillinger', { ...MAALER, nettselskap: 'arva' });
  await ro();
  t.mock.timers.setTime(start + MIN);
  await app._tick();
  const s = app.status();
  assert.equal(s.prisomraade, 'NO4');
  assert.equal(s.pris.spot_eks_mva, 0.05, 'prisen nå er NO4-prisen, ikke den som lå der fra NO1');
  assert.equal(app.spot.prisVed(oslo(2026, 11, 25, 12, 0)), 0.05, 'også morgendagens');
  assert.deepEqual(hentet, ['11-24 NO1', '11-25 NO1', '11-24 NO4', '11-25 NO4']);
  assert.equal(omraadeVedStart, 'NO1');
  assert.equal(homey.lager.spot_omraade, 'NO4');
  assert.equal(homey.lager.spot.length, 48);
  assert.ok(homey.lager.spot.every((i) => i.pris === 0.05));
  assert.ok(prisNaa(app) < dyr - 1, `prislisten følger med: ${prisNaa(app)} mot ${dyr}`);
  assert.deepEqual(homey.feil.filter((f) => /Spotpris|Tick feilet/.test(f)), []);
});

test('priser lagret for et annet prisområde brukes ikke etter en omstart, heller ikke når hentingen feiler', async (t) => {
  const start = oslo(2026, 11, 24, 14, 0);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  const hentet = [];
  let nede = true;
  t.mock.method(globalThis, 'fetch', spotnett(hentet, (omraade) => (nede ? null : (omraade === 'NO1' ? 1.2 : 0.05))));
  const midnatt = oslo(2026, 11, 24);
  const no1 = Array.from({ length: 48 }, (_, n) => ({ start: midnatt + n * TIME, slutt: midnatt + (n + 1) * TIME, pris: 1.2 }));
  // Lagret: NO1-priser. Innstillingene sier nå Arva (NO4), og prisnettstedet svarer ikke.
  const homey = lagHomey({ ...MAALER, nettselskap: 'arva' }, { spot: no1, spot_omraade: 'NO1' });
  const app = await startApp(homey);
  assert.deepEqual(hentet, ['11-24 NO4', '11-25 NO4']);
  assert.equal(app.status().pris.spot_eks_mva, null, 'heller ingen pris enn feil områdes pris');
  assert.ok(app.status().problemer.includes('spotpris mangler'));
  assert.equal(homey.lager.spot_omraade, 'NO4');
  assert.deepEqual(homey.lager.spot, [], 'de gamle prisene leses ikke inn igjen ved neste oppstart');
  // Nettstedet er tilbake: neste henting gir NO4-prisene
  nede = false;
  await app._hentSpot();
  t.mock.timers.setTime(start + MIN);
  await app._tick();
  assert.equal(app.status().pris.spot_eks_mva, 0.05);
  assert.equal(homey.lager.spot.length, 48);

  // Samme område som lagret: prisene brukes som de er, uten ny henting
  hentet.length = 0;
  const samme = lagHomey({ ...MAALER, nettselskap: 'elvia' }, { spot: no1, spot_omraade: 'NO1' });
  const b = await startApp(samme);
  assert.deepEqual(hentet, []);
  assert.equal(b.status().pris.spot_eks_mva, 1.2);
});

test('prislisten regnes på nytt når innstillingene lagres — ikke først ved neste timeskift', async (t) => {
  const start = oslo(2026, 11, 24, 10, 5);
  t.mock.timers.enable({ apis: ['Date'], now: start });
  t.mock.method(globalThis, 'fetch', spotnett([], () => 1.5));
  const innst = { ...MAALER, nettselskap: 'elvia' };
  const homey = lagHomey(innst);
  const app = await startApp(homey);
  const foer = prisNaa(app);
  assert.equal(foer, app.status().pris.strompris);
  // Norgespris slås på midt i timen
  t.mock.timers.setTime(start + 5 * MIN);
  homey.settings.set('innstillinger', { ...innst, harNorgespris: true });
  await ro();
  t.mock.timers.setTime(start + 6 * MIN);
  await app._tick();
  assert.ok(app.status().pris.strompris < foer - 0.3, `Norgespris er billigere enn spot på 1,50: ${app.status().pris.strompris}`);
  assert.equal(prisNaa(app), app.status().pris.strompris, 'prislisten og prisen nå er regnet med de samme innstillingene');
});
