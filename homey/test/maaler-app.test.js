'use strict';

/**
 * Strømmåleren gjennom app.js, mot en etterlignet Homey: en måler som faller ut og kommer
 * tilbake, omstart, bytte av register, verdier som mangler, og et register som bare melder
 * seg én gang i timen. Måleren her ser ut som i en ekte Homey: hver kapabilitet har
 * `lastUpdated` (et Date, slik homey-api gir det), og enheten har `available`.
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
const oslo = (aar, mnd, dag, time = 0, min = 0, sek = 0) => kal.osloTilUtc(aar, mnd, dag, time, min) + sek * 1000;
const naer = (a, b, slakk = 1e-6, hva = '') => assert.ok(Math.abs(a - b) <= slakk, `${hva} ${a} ≠ ${b}`);
const kopi = (x) => JSON.parse(JSON.stringify(x));
const avrund = (kwh) => Math.round(kwh * 1000) / 1000;
const INNST = { nettselskap: 'elvia', maalerEnhet: 'maaler1', effektKapabilitet: 'measure_power', energiKapabilitet: 'meter_power' };

/**
 * En Homey med én strømmåler. `kap`: kapabilitet → verdi ved start. `lager0`: det som ligger
 * lagret fra før. `tidspunkter: false` gir en måler uten `lastUpdated` og `available`.
 */
function lagHomey(innstillinger, { kap = { measure_power: 2400, meter_power: 50000 }, lager0 = {}, tidspunkter = true } = {}) {
  const lager = { ...kopi(lager0), innstillinger };
  const lyttere = [];
  const utlost = [];
  const maaler = {
    id: 'maaler1', name: 'Strømmåler', zone: 'z1', driverId: 'homey:app:no.annen:han',
    capabilities: Object.keys(kap),
    capabilitiesObj: Object.fromEntries(Object.entries(kap).map(([k, v]) => [k, tidspunkter ? { value: v, lastUpdated: new Date(Date.now()) } : { value: v }])),
    lyttere: {},
    makeCapabilityInstance(k, cb) { this.lyttere[k] = cb; return { value: this.capabilitiesObj[k].value, destroy() {} }; },
    /** Måleren melder en verdi. Som i Homey: endres verdien, får den nytt tidspunkt og lytteren kalles. */
    meld(k, verdi, { lytter = true } = {}) {
      const c = this.capabilitiesObj[k];
      if (c.value === verdi) return;
      c.value = verdi;
      if (tidspunkter) c.lastUpdated = new Date(Date.now());
      if (lytter && this.lyttere[k]) this.lyttere[k](verdi);
    },
  };
  if (tidspunkter) maaler.available = true;
  const homey = {
    maaler, utlost, lager, feil: [],
    notifications: { createNotification: async () => {} },
    geolocation: { getLatitude: () => 59.91, getLongitude: () => 10.75 },
    settings: {
      get: (k) => lager[k],
      set: (k, v) => { lager[k] = kopi(v); lyttere.forEach((f) => f(k)); },
      on: (hendelse, f) => lyttere.push(f),
    },
    setInterval: () => 0,
    flow: {
      getTriggerCard: (id) => ({ trigger: async (tokens) => { utlost.push([id, tokens, Date.now()]); } }),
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
  return homey;
}

async function startApp(homey) {
  const app = new KiEnergiApp();
  app.homey = homey;
  app.manifest = manifest;
  homey.app = app;
  app._motorTick = async () => {};      // effektmotoren har sine egne tester; her prøves måleren
  await app.onInit();
  return app;
}

/** Klokka (bare Date) og et nett uten spotpriser. */
function rigg(t, naa) {
  t.mock.timers.enable({ apis: ['Date'], now: naa });
  t.mock.method(globalThis, 'fetch', async () => ({ ok: false, json: async () => ({}) }));
}
const ro = async () => { for (let n = 0; n < 6; n++) await new Promise((r) => setImmediate(r)); };
/** Feil appen har logget om måleren, prisene eller ticket. */
const appfeil = (homey) => homey.feil.filter((f) => /måleren|Spotpris|Tick feilet/.test(f));
const lukkedeTimer = (homey) => homey.utlost.filter(([id]) => id === 'time_lukket').map(([, tok, ms]) => [kal.osloDeler(ms).time, tok.kwh]);

// ----------------------------------------------------------------------
//  En måler som faller ut
// ----------------------------------------------------------------------
async function utfall(t, modus) {
  rigg(t, oslo(2026, 11, 24, 12, 0));
  const homey = lagHomey(INNST, { kap: { measure_power: 1500, meter_power: 50000 } });
  const app = await startApp(homey);
  let sant = 50000;
  const steg = async (minutter, kw, levende) => {
    for (let n = 0; n < minutter; n++) {
      t.mock.timers.setTime(Date.now() + MIN);
      sant += kw / 60;
      if (levende) { homey.maaler.meld('measure_power', kw * 1000 + (n % 2)); homey.maaler.meld('meter_power', avrund(sant)); }
      await app._tick();
    }
  };
  await steg(60, 1.5, true);            // 12–13: 1,5 kW
  await steg(30, 6, true);              // 13:00–13:30: middag, 6 kW
  const maaler = () => ({ lever: app.siste.lever, grunn: app.siste.grunn, alder_s: app.siste.alder_s, effekt: app.siste.effekt });
  const sett = { foerUtfall: maaler() };
  const foer = app.status().maaned.kwh;
  const santFoer = sant;
  naer(foer, 4.5, 0.001);

  // Måleren faller ut mens den viser 6 kW. Huset bruker 6 kW en halvtime til, så 1,5 kW.
  if (modus === 'utilgjengelig') homey.maaler.available = false;
  await steg(10, 6, false);
  sett.tiMin = { ...maaler(), kilde: app.status().maaler.kilde };
  await steg(20, 6, false);
  sett.halvtime = { ...maaler(), effektMeldt: app.siste.effektMeldt, bilde: app.status() };
  await steg(330, 1.5, false);          // seks timer i alt
  sett.seksTimer = app.status();
  // Måleren er tilbake. Registeret har telt hele tiden.
  homey.maaler.available = true;
  await steg(60, 1.5, true);
  sett.tilbake = maaler();
  const s = app.status();

  // Regnskapet: ingenting bokføres fra en måler som ikke lever, og ingen døgnmaks fra tall som ikke er målinger …
  assert.equal(sett.seksTimer.maaler.kilde, 'ingen');
  naer(sett.seksTimer.maaned.kwh, foer, 0.001, 'bokført under utfallet:');
  assert.deepEqual(sett.seksTimer.nettleie.topper.map((x) => [x.time, x.kw]), [[12, 1.5]]);
  // … og når den er tilbake, er alt forbruket under utfallet med — uten at det blir en topp
  assert.equal(s.maaler.kilde, 'register');
  naer(s.maaned.kwh - foer, sant - santFoer, 0.01, 'bokført siden utfallet begynte:');
  assert.ok(Math.max(...s.nettleie.topper.map((x) => x.kw)) <= 1.6, JSON.stringify(s.nettleie.topper));

  // Det resten av appen ser (motoren leser dette): effekten er null mens måleren ikke lever
  assert.deepEqual({ ...sett.foerUtfall, effekt: Math.floor(sett.foerUtfall.effekt / 10) * 10 }, { lever: true, grunn: 'ok', alder_s: 0, effekt: 6000 });
  if (modus === 'taus') {
    // Ti minutter uten noe nytt er ikke et utfall
    assert.deepEqual({ ...sett.tiMin, effekt: Math.floor(sett.tiMin.effekt / 10) * 10 }, { lever: true, grunn: 'ok', alder_s: 600, effekt: 6000, kilde: 'register' });
  } else {
    assert.deepEqual(sett.tiMin, { lever: false, grunn: 'utilgjengelig', alder_s: 600, effekt: null, kilde: 'ingen' });
  }
  const h = sett.halvtime;
  assert.deepEqual({ lever: h.lever, grunn: h.grunn, alder_s: h.alder_s, effekt: h.effekt }, { lever: false, grunn: modus, alder_s: 1800, effekt: null });
  assert.ok(h.effektMeldt >= 6000, 'det måleren sist meldte er tatt vare på');
  assert.equal(h.bilde.effekt_w, null);
  assert.deepEqual(
    { kilde: h.bilde.maaler.kilde, effekt_w: h.bilde.maaler.effekt_w, lever: h.bilde.maaler.lever, alder_s: h.bilde.maaler.alder_s },
    { kilde: 'ingen', effekt_w: null, lever: false, alder_s: 1800 },
  );
  const hva = modus === 'taus' ? 'strømmåleren har ikke meldt noe på 30 minutter' : 'strømmåleren er ikke tilgjengelig i Homey';
  assert.ok(h.bilde.problemer.includes(`${hva} — forbruket i mellomtiden hentes fra kWh-registeret når den melder seg igjen`), JSON.stringify(h.bilde.problemer));
  if (modus === 'taus') assert.ok(sett.seksTimer.problemer.some((p) => p.startsWith('strømmåleren har ikke meldt noe på 6 timer')), JSON.stringify(sett.seksTimer.problemer));
  assert.deepEqual({ ...sett.tilbake, effekt: Math.floor(sett.tilbake.effekt / 10) * 10 }, { lever: true, grunn: 'ok', alder_s: 0, effekt: 1500 });
  assert.equal(s.maaler.lever, true);
  assert.deepEqual(s.problemer.filter((p) => p.includes('strømmåleren')), []);
  assert.deepEqual(appfeil(homey), []);
}

test('måleren slutter å melde: ingenting måles mens den er taus, og forbruket hentes fra registeret når den er tilbake', (t) => utfall(t, 'taus'));
test('Homey merker måleren utilgjengelig: da måles ingenting fra første minutt', (t) => utfall(t, 'utilgjengelig'));

test('en måler som har lite å melde, er ikke falt ut: null forbruk, ingen tidspunkter, eller melding hvert kvarter', async (t) => {
  rigg(t, oslo(2026, 11, 24, 8, 0));
  const steg = async (app, minutter, hver) => {
    for (let n = 1; n <= minutter; n++) { t.mock.timers.setTime(Date.now() + MIN); if (hver) hver(n); await app._tick(); }
  };
  // Hytta står tom: 0 W og et register som ikke rører seg på fem timer
  const hytte = lagHomey(INNST, { kap: { measure_power: 0, meter_power: 7000 } });
  const a = await startApp(hytte);
  await steg(a, 300);
  assert.deepEqual({ lever: a.siste.lever, grunn: a.siste.grunn, alder_s: a.siste.alder_s, effekt: a.siste.effekt }, { lever: true, grunn: 'ok', alder_s: 18000, effekt: 0 });
  assert.equal(a.status().maaler.kilde, 'register');
  assert.deepEqual(a.status().problemer.filter((p) => p.includes('strømmåleren')), []);
  // … og timene lukkes med 0 kWh, for måleren viser at huset står stille
  assert.deepEqual(lukkedeTimer(hytte).map(([, kwh]) => kwh), [0, 0, 0, 0]);

  // En måler Homey ikke oppgir tidspunkter for: alderen er ukjent, og den regnes som levende
  const uten = lagHomey(INNST, { kap: { measure_power: 3000, meter_power: 50000 }, tidspunkter: false });
  const b = await startApp(uten);
  await steg(b, 60, () => { uten.maaler.capabilitiesObj.meter_power.value = avrund(uten.maaler.capabilitiesObj.meter_power.value + 0.05); });
  assert.deepEqual({ lever: b.siste.lever, grunn: b.siste.grunn, alder_s: b.siste.alder_s, effekt: b.siste.effekt }, { lever: true, grunn: 'ok', alder_s: null, effekt: 3000 });
  naer(b.status().maaned.kwh, 3, 0.001);

  // En skytjeneste som melder hvert kvarter: lever mellom meldingene, og 40 minutter uten er ikke et utfall
  const sky = lagHomey(INNST, { kap: { measure_power: 2000, meter_power: 50000 } });
  const c = await startApp(sky);
  let kwh = 50000;
  await steg(c, 60, (n) => {
    kwh += 2 / 60;
    if (n % 15 === 0) { sky.maaler.meld('measure_power', 2000 + n); sky.maaler.meld('meter_power', avrund(kwh)); }
  });
  await steg(c, 14);
  assert.deepEqual({ lever: c.siste.lever, alder_s: c.siste.alder_s }, { lever: true, alder_s: 840 });
  await steg(c, 26);
  assert.deepEqual({ lever: c.siste.lever, alder_s: c.siste.alder_s }, { lever: true, alder_s: 2400 });
  await steg(c, 6);                      // 46 minutter: tre ganger det vanlige oppholdet er gått
  assert.deepEqual({ lever: c.siste.lever, grunn: c.siste.grunn, effekt: c.siste.effekt }, { lever: false, grunn: 'taus', effekt: null });
  for (const homey of [hytte, uten, sky]) assert.deepEqual(appfeil(homey), []);
});

// ----------------------------------------------------------------------
//  Timeregister: rammen kommer kl. hh:00:10, appen ticker kl. hh:mm:40
// ----------------------------------------------------------------------
async function timeregister(t, tapteTimer) {
  const start = oslo(2026, 11, 24, 8, 0, 10);
  rigg(t, start);
  const homey = lagHomey(INNST, { kap: { measure_power: 3000, meter_power: 50000 } });
  const app = await startApp(homey);
  let sant = 50000;
  for (let n = 1; n <= 10 * 60; n++) {
    const ramme = start + n * MIN;                         // hh:mm:10
    sant += 3 / 60;
    t.mock.timers.setTime(ramme);
    homey.maaler.meld('measure_power', 3000 + (n % 3));
    const d = kal.osloDeler(ramme);
    if (d.minutt === 0 && !tapteTimer.includes(d.time)) homey.maaler.meld('meter_power', avrund(sant));
    t.mock.timers.setTime(ramme + 30000);                  // hh:mm:40
    await app._tick();
  }
  return { homey, app, s: app.status() };
}

test('én timesramme går tapt: de to timene deles likt, ikke én tom og én dobbel', async (t) => {
  const { homey, s } = await timeregister(t, [12]);
  naer(s.maaned.kwh, 30, 0.001);
  const timer = lukkedeTimer(homey);
  assert.equal(timer.length, 10);
  for (const [time, kwh] of timer) naer(kwh, 3, 0.01, `timen som ble lukket kl. ${time}:`);
  assert.ok(Math.max(...s.nettleie.topper.map((x) => x.kw)) <= 3.01, JSON.stringify(s.nettleie.topper));
  assert.deepEqual(appfeil(homey), []);
});

test('to timesrammer går tapt og appen går over til effekten: registeret gjør opp når det er tilbake', async (t) => {
  const { homey, app, s } = await timeregister(t, [12, 13]);
  // Alt registeret har telt er bokført: 3 kW i ti timer
  naer(s.maaned.kwh, 30, 0.001);
  assert.equal(s.maaler.kilde, 'register');
  assert.equal(app.tilstand.hvilende, null);
  for (const [time, kwh] of lukkedeTimer(homey)) assert.ok(kwh <= 3.01, `timen som ble lukket kl. ${time}: ${kwh}`);
  assert.ok(Math.max(...s.nettleie.topper.map((x) => x.kw)) <= 3.01, JSON.stringify(s.nettleie.topper));
  assert.deepEqual(appfeil(homey), []);
});

test('omstart mens en timesramme kom: verdien som står der ved oppstart får tidspunktet måleren meldte den', async (t) => {
  const start = oslo(2026, 11, 24, 8, 0, 10);
  rigg(t, start);
  let homey = lagHomey(INNST, { kap: { measure_power: 3000, meter_power: 50000 } });
  let app = await startApp(homey);
  const alleLukket = [];
  let sant = 50000;
  let register = 50000;
  let rammeMs = start;
  let nede = false;
  for (let n = 1; n <= 8 * 60; n++) {
    const ramme = start + n * MIN;                         // hh:mm:10
    sant += 3 / 60;
    const skalNed = n >= 210 && n < 260;                   // appen er nede 11:30–12:20
    if (skalNed && !nede) { await app.onUninit(); alleLukket.push(...lukkedeTimer(homey)); nede = true; }
    if (kal.osloDeler(ramme).minutt === 0) {
      register = avrund(sant);
      rammeMs = ramme;
      if (!nede) { t.mock.timers.setTime(ramme); homey.maaler.meld('meter_power', register); }
    }
    if (!skalNed && nede) {
      // Appen starter igjen kl. 12:20:30. Registeret viser rammen fra 12:00:10.
      t.mock.timers.setTime(ramme + 20000);
      const neste = lagHomey(INNST, { kap: { measure_power: 3000, meter_power: register }, lager0: homey.lager });
      neste.maaler.capabilitiesObj.meter_power.lastUpdated = new Date(rammeMs);
      app = await startApp(neste);
      homey = neste;
      nede = false;
    }
    if (nede) continue;
    t.mock.timers.setTime(ramme + 30000);                  // hh:mm:40
    homey.maaler.meld('measure_power', 3000 + (n % 3));
    await app._tick();
  }
  alleLukket.push(...lukkedeTimer(homey));
  assert.equal(alleLukket.length, 8);
  for (const [time, kwh] of alleLukket) naer(kwh, 3, 0.01, `timen som ble lukket kl. ${time}:`);
  naer(app.status().maaned.kwh, 24, 0.001);
  assert.deepEqual(appfeil(homey), []);
});

// ----------------------------------------------------------------------
//  Kilden huskes: omstart og bytte av register
// ----------------------------------------------------------------------
test('omstart mens forbruket regnes fra effekten: registeret trekkes ikke fra effektsummen', async (t) => {
  rigg(t, oslo(2026, 11, 24, 10, 0));
  const innst = { ...INNST, energiKapabilitet: 'meter_power.exported' };      // eksportregister valgt ved en feil
  const kap = { measure_power: 2000, 'meter_power.exported': 61.5 };
  let homey = lagHomey(innst, { kap });
  let app = await startApp(homey);
  const steg = async (minutter) => {
    for (let n = 0; n < minutter; n++) { t.mock.timers.setTime(Date.now() + MIN); homey.maaler.meld('measure_power', 2000 + (n % 2)); await app._tick(); }
  };
  await steg(180);
  assert.equal(app.status().maaler.kilde, 'effekt');
  naer(app.status().maaned.kwh, 6, 0.05, 'før omstart:');
  for (let runde = 1; runde <= 2; runde++) {
    await app.onUninit();
    t.mock.timers.setTime(Date.now() + 2 * MIN);          // omstarten tar to minutter
    homey = lagHomey(innst, { kap, lager0: homey.lager });
    app = await startApp(homey);
    await steg(90);
    // Halvannen time til på 2 kW, og de tre minuttene rundt omstarten fylt med effekten fra før
    naer(app.status().maaned.kwh, 6 + runde * 3.07, 0.05, `etter omstart ${runde}:`);
    assert.equal(app.status().maaler.kilde, 'effekt');
  }
  assert.deepEqual(app.tilstand.maalt, { type: 'effekt', nokkel: 'maaler1|meter_power.exported' });
  assert.ok(Math.max(...app.status().nettleie.topper.map((x) => x.kw)) <= 2.1, JSON.stringify(app.status().nettleie.topper));
  assert.deepEqual(appfeil(homey), []);
});

test('et annet register velges i innstillingene: nytt nullpunkt, ikke forskjellen mellom registrene som forbruk', async (t) => {
  rigg(t, oslo(2026, 11, 24, 10, 0));
  const homey = lagHomey(INNST, { kap: { measure_power: 2000, meter_power: 50000, 'meter_power.imported': 50060 } });
  const app = await startApp(homey);
  let sant = 0;
  const steg = async (minutter) => {
    for (let n = 0; n < minutter; n++) {
      t.mock.timers.setTime(Date.now() + MIN);
      sant += 2 / 60;
      homey.maaler.meld('measure_power', 2000 + (n % 2));
      homey.maaler.meld('meter_power', avrund(50000 + sant));
      homey.maaler.meld('meter_power.imported', avrund(50060 + sant));
      await app._tick();
    }
  };
  await steg(120);
  naer(app.status().maaned.kwh, 4, 0.001);
  const maaltFoer = kopi(app.tilstand.maalt || null);
  // Det nye registeret står 60 kWh høyere. Byttet skjer tjue sekunder etter forrige måling.
  t.mock.timers.setTime(Date.now() + 20000);
  homey.settings.set('innstillinger', { ...INNST, energiKapabilitet: 'meter_power.imported' });
  await ro();
  await steg(120);
  const s = app.status();
  assert.equal(s.maaler.register, 'meter_power.imported');
  assert.ok(s.maaned.kwh > 7.9 && s.maaned.kwh <= 8.001, `bokført ${s.maaned.kwh} (sant 8)`);
  assert.ok(Math.max(...s.nettleie.topper.map((x) => x.kw)) <= 2.01, JSON.stringify(s.nettleie.topper));
  assert.deepEqual(maaltFoer, { type: 'register', nokkel: 'maaler1|meter_power' });
  assert.deepEqual(app.tilstand.maalt, { type: 'register', nokkel: 'maaler1|meter_power.imported' });
  assert.deepEqual(appfeil(homey), []);
});

// ----------------------------------------------------------------------
//  Verdier som mangler, og registre som står stille
// ----------------------------------------------------------------------
test('null fra måleren er «ukjent», ikke 0: verken registeret eller effekten nullstilles', async (t) => {
  rigg(t, oslo(2026, 11, 24, 17, 0));
  const homey = lagHomey(INNST, { kap: { measure_power: 7000, meter_power: 50000 } });
  const app = await startApp(homey);
  let sant = 50000;
  const steg = async (minutter, levende) => {
    for (let n = 0; n < minutter; n++) {
      t.mock.timers.setTime(Date.now() + MIN);
      sant += 7 / 60;
      if (levende) { homey.maaler.meld('measure_power', 7000 + (n % 2)); homey.maaler.meld('meter_power', avrund(sant)); }
      await app._tick();
    }
  };
  await steg(30, true);                                    // 17:00–17:30, 7 kW
  // Målerappen starter på nytt og melder null et øyeblikk (verdiene på enheten står)
  homey.maaler.lyttere.meter_power(null);
  assert.equal(app.siste.energi, 50003.5);
  homey.maaler.lyttere.measure_power(null);
  assert.equal(app.siste.effektMeldt, null);
  assert.equal(app.siste.effekt, null, 'ukjent effekt er ikke 0 W');
  homey.maaler.lyttere.measure_power('');
  assert.equal(app.siste.effekt, null);
  await steg(2, false);
  assert.equal(app.status().maaler.kilde, 'register');
  assert.ok(app.siste.effekt >= 7000, 'neste lesing henter verdien som står på enheten');
  assert.deepEqual(app.status().problemer.filter((p) => p.includes('register')), []);
  // Verdien på enheten selv blir borte en stund: da er effekten ukjent, ikke den forrige
  homey.maaler.capabilitiesObj.measure_power.value = null;
  await steg(1, false);
  assert.equal(app.siste.effekt, null);
  homey.maaler.capabilitiesObj.measure_power.value = 7000;
  await steg(87, true);                                    // til kl. 19:00
  const s = app.status();
  naer(s.maaned.kwh, 14, 0.001);
  assert.deepEqual(lukkedeTimer(homey), [[18, 7], [19, 7]]);
  assert.deepEqual(s.nettleie.topper.map((x) => [x.time, x.kw]), [[17, 7]]);
  assert.deepEqual(appfeil(homey), []);
});

test('registeret tier i 100 minutter mens måleren viser 2 kW: det uendrede registeret er ikke en måling', async (t) => {
  const start = oslo(2026, 11, 24, 8, 0);
  rigg(t, start);
  const homey = lagHomey(INNST, { kap: { measure_power: 2000, meter_power: 50000 } });
  const app = await startApp(homey);
  for (let n = 1; n <= 12 * 60; n++) {
    t.mock.timers.setTime(start + n * MIN);
    homey.maaler.meld('measure_power', 2000 + (n % 2));
    if (!(n >= 250 && n < 350)) homey.maaler.meld('meter_power', avrund(50000 + (2 * n) / 60));     // tier 12:10–13:50
    await app._tick();
  }
  const s = app.status();
  naer(s.maaned.kwh, 24, 0.001);
  const timer = lukkedeTimer(homey);
  assert.equal(timer.length, 12);
  for (const [time, kwh] of timer) naer(kwh, 2, 0.01, `timen som ble lukket kl. ${time}:`);
  assert.deepEqual(s.nettleie.topper.map((x) => x.kw), [2]);
  assert.equal(s.maaler.kilde, 'register');
  assert.deepEqual(appfeil(homey), []);
});

/** Timene slik de står i tilstanden for en dato: { <time i Oslo>: kWh eller null }. */
const timeverdier = (app, dato) => Object.fromEntries(Object.values(app.tilstand.maler.timer)
  .filter((r) => kal.osloDato(r.start * 1000) === dato)
  .map((r) => [kal.osloDeler(r.start * 1000).time, r.kwh]));

/** Kjør appen minutt for minutt og samle hvilke kilder som ble brukt, og om «står stille» ble vist. */
function foelg(app) {
  const sett = { kilder: new Set(), stille: false };
  sett.merk = () => {
    const s = app.status();
    sett.kilder.add(s.maaler.kilde);
    if (s.problemer.some((p) => p.includes('står stille'))) sett.stille = true;
  };
  return sett;
}

test('ingenting står på i seks timer: timene lukkes med 0 kWh, og timen forbruket begynner igjen blir målt', async (t) => {
  const start = oslo(2026, 11, 24, 8, 0);
  rigg(t, start);
  // Registeret teller tideler av en kWh. Det siste steget kommer kl. 08:59 — FØR det siste ticket
  // som ser last (09:00). Forbruket slutter 09:00:05, og resten er for lite til at registeret viser det.
  const homey = lagHomey(INNST, { kap: { measure_power: 2000, meter_power: 50000 } });
  const app = await startApp(homey);
  const sett = foelg(app);
  let sant = 50000.05;
  const vist = () => Math.floor(sant * 10 + 1e-9) / 10;
  const kjor = async (fra, til, watt) => {
    for (let n = fra; n <= til; n++) {
      t.mock.timers.setTime(start + n * MIN);
      sant += watt / 1000 / 60;
      homey.maaler.meld('meter_power', vist());
      await app._tick();
      sett.merk();
    }
  };
  const slaa = (ms, watt, kwhSiden) => { t.mock.timers.setTime(ms); sant += kwhSiden; homey.maaler.meld('measure_power', watt); };
  await kjor(1, 60, 2000);                                   // 08–09: 2 kW
  assert.equal(homey.maaler.capabilitiesObj.meter_power.lastUpdated.getTime(), start + 59 * MIN, 'siste steg kom kl. 08:59');
  slaa(start + 60 * MIN + 5000, 0, 2 * 5 / 3600);            // 09:00:05: alt slås av
  await kjor(61, 419, 0);                                    // til 14:59: ingenting
  slaa(start + 420 * MIN, 6000, 0);                          // 15:00: 6 kW
  await app._tick();
  sett.merk();
  await kjor(421, 480, 6000);                                // 15–16: 6 kW
  slaa(start + 480 * MIN + 5000, 0, 6 * 5 / 3600);           // 16:00:05: av igjen
  await kjor(481, 660, 0);                                   // til 19:00
  const s = app.status();
  const timer = timeverdier(app, '2026-11-24');
  naer(timer[8], 2, 0.001, 'timen 08–09:');
  for (const time of [9, 10, 11, 12, 13, 16, 17]) assert.equal(timer[time], 0, `timen kl. ${time}: ${timer[time]}`);
  assert.ok(timer[14] >= 0 && timer[14] <= 0.06, `timen 14–15 får bare det registeret skjulte: ${timer[14]}`);
  naer(timer[15], 6, 0.1, 'timen 15–16:');
  assert.deepEqual(s.nettleie.topper.map((x) => x.time), [15], 'døgnets høyeste time er den med 6 kW');
  naer(s.maaned.kwh, 8, 0.001, 'bokført:');
  // Registeret sto stille i seks timer, men huset brukte ingenting: det er ikke en feil ved registeret
  assert.deepEqual([...sett.kilder], ['register']);
  assert.equal(sett.stille, false, '«registeret står stille mens huset bruker strøm» er ikke vist');
  assert.equal(app.siste.lever, true);
  assert.deepEqual(appfeil(homey), []);
});

test('solceller og et register som melder seg én gang i timen: importregisteret står stille mens huset leverer, og kveldstoppen blir målt', async (t) => {
  const start = oslo(2026, 6, 16, 8, 0, 10);
  rigg(t, start);
  const homey = lagHomey(INNST, { kap: { measure_power: 1000, meter_power: 50000 } });
  const app = await startApp(homey);
  const sett = foelg(app);
  // 08–11: 1 kW. 11:00–17:10: solcellene leverer 2 kW ut. 17:10–20: 4 kW. 20–22: 1 kW.
  const effekt = (min) => { if (min < 180) return 1000; if (min < 550) return -2000; return min < 720 ? 4000 : 1000; };
  let sant = 50000;                                          // importregisteret: teller bare strøm INN
  for (let n = 1; n <= 14 * 60; n++) {
    const ramme = start + n * MIN;                           // hh:mm:10
    sant += Math.max(0, effekt(n - 1)) / 1000 / 60;
    t.mock.timers.setTime(ramme);
    if (kal.osloDeler(ramme).minutt === 0) homey.maaler.meld('meter_power', Math.round(sant * 100) / 100);
    homey.maaler.meld('measure_power', effekt(n) + (n % 3));
    t.mock.timers.setTime(ramme + 30000);                    // hh:mm:40
    await app._tick();
    sett.merk();
  }
  const s = app.status();
  // Da forbruket begynte igjen kl. 17:10 hadde registeret stått stille i seks timer — med rette
  assert.deepEqual([...sett.kilder], ['register']);
  assert.equal(sett.stille, false, '«registeret står stille mens huset bruker strøm» er ikke vist');
  const timer = timeverdier(app, '2026-06-16');
  for (const time of [8, 9, 10]) naer(timer[time], 1, 0.001, `timen kl. ${time}:`);
  for (const time of [11, 12, 13, 14, 15, 16]) assert.equal(timer[time], 0, `timen kl. ${time} (solcellene leverer): ${timer[time]}`);
  naer(timer[17], 4 * 50 / 60, 0.01, 'timen 17–18 (forbruk fra 17:10):');
  naer(timer[18], 4, 0.001, 'timen 18–19:');
  naer(timer[19], 4, 0.001, 'timen 19–20:');
  assert.deepEqual(s.nettleie.topper.map((x) => [x.time, x.kw]), [[18, 4]]);
  naer(s.maaned.kwh, 16.33, 0.011, 'bokført (alt registeret har vist):');
  assert.deepEqual(appfeil(homey), []);
});

test('registeret sover i tjue timer mens huset bruker litt: det uendrede registeret er ikke en måling, og det blir ingen topp når det våkner', async (t) => {
  const start = oslo(2026, 11, 24, 8, 0);
  rigg(t, start);
  const homey = lagHomey(INNST, { kap: { measure_power: 1000, meter_power: 50000 } });
  const app = await startApp(homey);
  const sett = foelg(app);
  // 08–09: 1 kW. 09:00–04:31: 140 W, og registeret melder ingenting. Så våkner det med alt det
  // har telt, og huset bruker 1 kW til kl. 06.
  let sant = 50000;
  for (let n = 1; n <= 22 * 60; n++) {
    t.mock.timers.setTime(start + n * MIN);
    sant += (n <= 60 || n > 1231 ? 1 : 0.14) / 60;
    homey.maaler.meld('measure_power', (n < 60 || n >= 1231 ? 1000 : 140) + (n % 2));
    if (n <= 60 || n >= 1231) homey.maaler.meld('meter_power', avrund(sant));
    await app._tick();
    sett.merk();
  }
  const s = app.status();
  naer(s.maaned.kwh, sant - 50000, 0.001, 'alt registeret har telt er bokført:');
  assert.ok(sant - 50000 > 5.2, 'hvorav 2,7 kWh mens registeret sov');
  // Huset brukte aldri mer enn 1 kW. De 2,7 kWh fra natten skal ikke havne i timen registeret våknet.
  assert.ok(Math.max(...s.nettleie.topper.map((x) => x.kw)) <= 1.01, JSON.stringify(s.nettleie.topper));
  const natt = timeverdier(app, '2026-11-25');
  assert.equal(natt[4], null, 'timen registeret våknet i (04–05) kan ikke måles');
  naer(natt[5], 1, 0.001, 'timen etter (05–06):');
  assert.deepEqual([...sett.kilder], ['register']);
  assert.equal(app.siste.lever, true);
  assert.deepEqual(appfeil(homey), []);
});

test('et register som teller hele kWh skjuler opptil én kWh mellom stegene: timer uten synlig forbruk er 0, og toppen etterpå blir målt', async (t) => {
  const start = oslo(2026, 11, 24, 8, 0);
  rigg(t, start);
  const homey = lagHomey(INNST, { kap: { measure_power: 2000, meter_power: 50000 } });
  const app = await startApp(homey);
  const sett = foelg(app);
  // 08–09: 2 kW. 09–14: bare kjøleskapet (40 W). 14–15: 6 kW. Så 40 W igjen.
  const watt = (n) => { if (n < 60) return 2000; if (n < 360) return 40; return n < 420 ? 6000 : 40; };   // fra minutt n
  let sant = 50000;
  for (let n = 1; n <= 10 * 60; n++) {
    t.mock.timers.setTime(start + n * MIN);
    sant += watt(n - 1) / 1000 / 60;
    homey.maaler.meld('measure_power', watt(n) + (n % 2));
    homey.maaler.meld('meter_power', Math.floor(sant + 1e-9));
    await app._tick();
    sett.merk();
  }
  const s = app.status();
  const timer = timeverdier(app, '2026-11-24');
  naer(timer[8], 2, 0.001, 'timen 08–09:');
  for (const time of [9, 10, 11, 12, 15, 16]) assert.equal(timer[time], 0, `timen kl. ${time}: ${timer[time]}`);
  // Toppen (6 kWh) er målt så godt registeret tillater: innenfor én kWh
  assert.ok(timer[14] > 5 && timer[14] <= 6.01, `timen 14–15: ${timer[14]}`);
  assert.deepEqual(s.nettleie.topper.map((x) => x.time), [14]);
  assert.deepEqual([...sett.kilder], ['register']);
  assert.equal(sett.stille, false);
  assert.equal(app.siste.steg, 1, 'registeret har bare vist hele kWh');
  assert.deepEqual(appfeil(homey), []);
});

test('et register som teller hele kWh i et hus som bruker 400 W: to og en halv time mellom stegene er ikke et register som står stille', async (t) => {
  const start = oslo(2026, 11, 24, 8, 0);
  rigg(t, start);
  const homey = lagHomey(INNST, { kap: { measure_power: 400, meter_power: 50000 } });
  const app = await startApp(homey);
  const sett = foelg(app);
  // 400 W i tolv timer. Registeret går ett steg for hver hele kWh: etter 1 t 45 min, og så hver 2,5 time.
  let sant = 50000.3;
  const steg = [];
  for (let n = 1; n <= 12 * 60; n++) {
    t.mock.timers.setTime(start + n * MIN);
    sant += 0.4 / 60;
    homey.maaler.meld('measure_power', 400 + (n % 2));
    const vist = Math.floor(sant + 1e-9);
    if (vist !== homey.maaler.capabilitiesObj.meter_power.value) steg.push(n);
    homey.maaler.meld('meter_power', vist);
    await app._tick();
    sett.merk();
  }
  const s = app.status();
  assert.deepEqual(steg, [105, 255, 405, 555, 705], 'minuttene registeret gikk et steg');
  // Effekten har aldri vist mer enn ett steg uten at registeret fulgte etter: det skylder ingenting
  assert.deepEqual([...sett.kilder], ['register']);
  assert.equal(sett.stille, false, '«registeret står stille mens huset bruker strøm» er ikke vist');
  naer(s.maaned.kwh, 5, 0.001, 'bokført (de fem stegene registeret har gått):');
  // Timene er så grove som registeret: hver time har en verdi, og ingen viser mer enn ett steg
  const timer = timeverdier(app, '2026-11-24');
  for (let time = 8; time <= 18; time++) assert.ok(timer[time] !== null && timer[time] >= 0 && timer[time] <= 1.001, `timen kl. ${time}: ${timer[time]}`);
  assert.ok(Math.max(...s.nettleie.topper.map((x) => x.kw)) <= 1.001, JSON.stringify(s.nettleie.topper));
  assert.equal(app.siste.steg, 1);
  assert.deepEqual(appfeil(homey), []);
});

test('en måler med bare kWh-register som melder seg én gang i timen: to tapte rammer gir ikke en falsk topp når registeret er tilbake', async (t) => {
  const start = oslo(2026, 11, 24, 8, 0);
  rigg(t, start);
  const homey = lagHomey({ ...INNST, effektKapabilitet: null }, { kap: { meter_power: 50000 } });
  const app = await startApp(homey);
  // 2 kW hele dagen. Registeret melder seg hver hele time, men rammene kl. 11 og 12 kommer ikke fram.
  // Uten effektmåling finnes ingenting som sier at huset sto stille: det uendrede registeret er ikke en måling.
  for (let n = 1; n <= 11 * 60; n++) {
    t.mock.timers.setTime(start + n * MIN);
    if (n % 60 === 0 && n !== 180 && n !== 240) homey.maaler.meld('meter_power', 50000 + (2 * n) / 60);
    await app._tick();
  }
  const s = app.status();
  const timer = timeverdier(app, '2026-11-24');
  for (let time = 8; time <= 18; time++) naer(timer[time], 2, 0.001, `timen kl. ${time}:`);
  assert.deepEqual(s.nettleie.topper.map((x) => x.kw), [2], 'de 6 kWh som kom kl. 13 er delt på tre timer, ikke lagt i én');
  naer(s.maaned.kwh, 22, 0.001);
  assert.equal(s.maaler.kilde, 'register');
  assert.equal(app.siste.lever, true);
  assert.deepEqual(appfeil(homey), []);
});

// ----------------------------------------------------------------------
//  Dagsloggen og tilstand fra før
// ----------------------------------------------------------------------
test('timeregister over midnatt: dagsloggen for dagen som gikk får med seg den siste timen', async (t) => {
  const start = oslo(2026, 11, 24, 20, 0, 10);
  rigg(t, start);
  const homey = lagHomey(INNST, { kap: { measure_power: 3000, meter_power: 50000 } });
  const app = await startApp(homey);
  const logg = {};
  for (let n = 1; n <= 6 * 60; n++) {
    const ramme = start + n * MIN;                         // hh:mm:10
    t.mock.timers.setTime(ramme - 5000);                   // ticket kommer kl. hh:mm:05 — like før rammen
    homey.maaler.meld('measure_power', 3000 + (n % 2));
    await app._tick();
    if (ramme - 5000 === oslo(2026, 11, 25, 0, 0, 5)) logg.vedMidnatt = kopi(app.dagslogg);
    t.mock.timers.setTime(ramme);
    if (n % 60 === 0) homey.maaler.meld('meter_power', avrund(50000 + (3 * n) / 60));
  }
  // Ticket kl. 00:00:05 begynte en ny dag med det som var kommet inn: 9 kWh
  assert.deepEqual(logg.vedMidnatt.map((r) => [r.dato, r.kwh]), [['2026-11-24', 9], ['2026-11-25', 0]]);
  // Rammen kl. 00:00:10 hører (på ti sekunder nær) til dagen som gikk, og raden er rettet
  const rader = Object.fromEntries(app.dagslogg.map((r) => [r.dato, r]));
  naer(rader['2026-11-24'].kwh, 11.99, 0.006);
  assert.ok(rader['2026-11-24'].kr > logg.vedMidnatt[0].kr, 'kostnaden følger med');
  naer(rader['2026-11-25'].kwh, 3.01, 0.006);
  assert.deepEqual(homey.lager.dagslogg, app.dagslogg, 'og det er lagret');
  assert.deepEqual(appfeil(homey), []);
});

test('appen starter med tilstand, priser og dagslogg lagret av 0.8.16, og fortsetter der den slapp', async (t) => {
  const SIST_MS = oslo(2026, 11, 24, 10, 30);
  const tilstand = {
    maler: {
      prover: [[SIST_MS / 1000 - 1800, 50004], [SIST_MS / 1000 - 60, 50004.967], [SIST_MS / 1000, 50005]],
      timer: {
        '2026-11-24T07:00': { start: SIST_MS / 1000 - 9000, slutt: SIST_MS / 1000 - 5400, start_kv: 'malt', slutt_kv: 'malt', kwh: 2, kvalitet: 'malt' },
        '2026-11-24T08:00': { start: SIST_MS / 1000 - 5400, slutt: SIST_MS / 1000 - 1800, start_kv: 'malt', slutt_kv: 'malt', kwh: 2, kvalitet: 'malt' },
      },
      reset: null,
      sist_lukket: SIST_MS / 1000 - 1800,
    },
    doegnmaks: { '2026-11-24': { kw: 2, time: 8 } },
    ukestopper: { '2026-11-23': { kw: 2, dato: '2026-11-24' } },
    kroner: {
      strom_kr: 3.125, stromstotte_kr: 0, energiledd_dag_kr: 1.811875, energiledd_natt_kr: 0, avgifter_kr: 0.508125,
      norgespris_kompensasjon_kr: -0.625, norgespris_differanse_kr: -0.625, kwh: 5, kwh_uten_pris: 0,
    },
    kwh_dag: 5, kwh_natt: 0,
    dag: { dato: '2026-11-24', energi_kr: 5.445, kwh: 5 },
    syntetisk_kwh: 0, maaned: '2026-11',
    sist: { ms: SIST_MS, kwh: 50005 },
    forrige: null, sist_effekt: null,
    startet_ms: SIST_MS - 150 * MIN, sist_prove_ms: SIST_MS, sist_okning: SIST_MS, fall: null,
  };
  const midnatt = oslo(2026, 11, 24);
  const spot = Array.from({ length: 24 }, (_, n) => ({ start: midnatt + n * TIME, slutt: midnatt + (n + 1) * TIME, pris: 0.5 }));
  const lager0 = { tilstand, spot, dagslogg: [{ dato: '2026-11-23', kwh: 41.2, kr: 60.5 }, { dato: '2026-11-24', kwh: 5, kr: 8.9 }] };

  // Appen var nede ett minutt. Måleren har telt videre: 2 kW.
  t.mock.timers.enable({ apis: ['Date'], now: SIST_MS + MIN });
  const hentet = [];
  t.mock.method(globalThis, 'fetch', async (adresse) => { hentet.push(String(adresse)); return { ok: false, json: async () => ({}) }; });
  const homey = lagHomey(INNST, { kap: { measure_power: 2000, meter_power: 50005.033 }, lager0 });
  const app = await startApp(homey);
  assert.deepEqual(homey.feil, [], 'ingen feil ved oppstart');
  // Prisene lagret uten prisområde beholdes, og området huskes fra nå av
  assert.deepEqual(hentet.filter((a) => a.includes('hvakosterstrommen')), []);
  assert.equal(app.spot.intervaller.length, 24);
  assert.equal(homey.lager.spot_omraade, 'NO1');
  assert.equal(app.status().pris.spot_eks_mva, 0.5);
  // Regnskapet fortsetter fra nullpunktet som var lagret
  naer(app.status().maaned.kwh, 5.033, 0.0005);
  for (let n = 2; n <= 31; n++) {
    t.mock.timers.setTime(SIST_MS + n * MIN);
    homey.maaler.meld('measure_power', 2000 + (n % 2));
    homey.maaler.meld('meter_power', avrund(50005 + (2 * n) / 60));
    await app._tick();
  }
  const s = app.status();
  naer(s.maaned.kwh, 5 + (2 * 31) / 60, 0.001);
  assert.deepEqual(lukkedeTimer(homey), [[11, 2]]);
  assert.deepEqual(s.nettleie.topper.map((x) => [x.time, x.kw]), [[8, 2]]);
  assert.equal(s.maaler.kilde, 'register');
  assert.equal(s.forrige_dag, null);
  // De nye feltene er kommet til i tilstanden, og den gamle dagsloggen står
  assert.deepEqual(app.tilstand.maalt, { type: 'register', nokkel: 'maaler1|meter_power' });
  assert.equal(app.tilstand.hvilende, null);
  assert.equal(app.tilstand.forrige_dag, null);
  assert.deepEqual(app.dagslogg.map((r) => r.dato), ['2026-11-23', '2026-11-24']);
  assert.deepEqual(app.dagslogg[0], { dato: '2026-11-23', kwh: 41.2, kr: 60.5 });
  assert.deepEqual(appfeil(homey), []);
});
