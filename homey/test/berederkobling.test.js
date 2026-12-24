'use strict';

/**
 * Berederen og Homey: når appen slutter å styre et relé den selv har slått av, skal releet
 * slås PÅ igjen, så berederens egen termostat tar over. Prøves mot etterlignede enheter.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { HusKobling } = require('../kobling/hus');
const { Spotpriser } = require('../lib/spotpris');

const MIN = 60000;
const TIME = 3600000;
const BEKREFTET = { termostatC: 75, fastMontert: true, utfallSikring: 'auto_paa' };

function lagApp({ vvb = {}, motor = {}, lager = {} } = {}) {
  const motorinnst = { aktiv: true, skygge: false, dagStart: '06:00', ...motor };
  const mine = {
    hus: { vvb: { bryter: { enhet: 'vvb', kap: 'onoff' }, effekt: { enhet: 'vvb', kap: 'measure_power' }, maksMinUtenEffekt: 0, ...BEKREFTET, ...vvb } },
    ...lager,
  };
  const skrevet = [];
  const varsler = [];
  const utlost = [];
  const rele = (id) => ({
    id, name: id, feiler: false,
    capabilitiesObj: { onoff: { value: true }, measure_power: { value: 0 } },
    async setCapabilityValue({ capabilityId, value }) {
      if (this.feiler) throw new Error('enheten svarer ikke');
      skrevet.push([id, capabilityId, value]);
      this.capabilitiesObj[capabilityId].value = value;
    },
  });
  const enheter = { vvb: rele('vvb'), nytt: rele('nytt') };
  const app = {
    enheter, skrevet, varsler, utlost, motorinnst, lager: mine,
    homey: {
      settings: { get: (k) => mine[k], set: (k, v) => { mine[k] = JSON.parse(JSON.stringify(v)); } },
      notifications: { createNotification: async (v) => { varsler.push(v.excerpt); } },
    },
    motor: { innstillinger: () => motorinnst, bilde: null },
    spot: new Spotpriser(),
    bilde: null,
    utloser: new Proxy({}, { get: (_, id) => ({ trigger: async (tok) => { utlost.push([id, tok]); } }) }),
    log() {},
    error(e) { throw e instanceof Error ? e : new Error(String(e)); },
    apiHenger: false,
    api: async () => {
      if (app.apiHenger) await new Promise(() => {});
      return {
        users: { getUsers: async () => ({}) },
        logic: { getVariables: async () => ({}) },
        devices: { getDevices: async () => enheter, getDevice: async ({ id }) => enheter[id] },
      };
    },
  };
  app.hus = new HusKobling(app);
  return app;
}

/** Appen styrer, en full oppvarming er sett, og appen har slått releet av for dagen. */
async function slaattAvAvAppen(valg) {
  const app = lagApp(valg);
  let naa = kal.osloTilUtc(2026, 11, 23, 13, 0);
  app.hus.bereder.m.bekreftet_ms = naa - 10 * TIME;
  app.hus.bereder.m.siste_syklus = naa - 10 * TIME;
  const tick = async (minutter = 1) => { for (let n = 0; n < minutter; n++) { naa += MIN; await app.hus.tick(naa, app.enheter, 'gronn'); } };
  await tick(2);
  assert.deepEqual(app.skrevet, [['vvb', 'onoff', false]], 'utenfor vinduet uten strømtrekk: appen slår av');
  assert.ok(app.hus.bereder.m.slo_av_ms);
  app.skrevet.length = 0;
  return { app, tick, naa: () => naa };
}

test('skyggemodus slås på mens appen har slått berederen av: releet slippes på, og eieren får vite det', async () => {
  const { app, tick } = await slaattAvAvAppen();
  app.motorinnst.skygge = true;
  await tick();
  assert.deepEqual(app.skrevet, [['vvb', 'onoff', true]], 'den ene kommandoen som sendes også i skyggemodus');
  assert.equal(app.varsler.length, 1);
  assert.match(app.varsler[0], /Appen styrer ikke lenger berederen \(skyggemodus er slått på\)\. Releet er slått på/);
  assert.deepEqual(app.utlost.filter(([id]) => id === 'varsel').map(([, tok]) => tok.type), ['bereder_sluppet']);
  assert.equal(app.hus.bereder.m.slo_av_ms, null);
  // Etterpå røres ingenting: ett døgn i skyggemodus, og releet står på
  await tick(60 * 24);
  assert.deepEqual(app.skrevet, [['vvb', 'onoff', true]]);
  assert.equal(app.enheter.vvb.capabilitiesObj.onoff.value, true);
  assert.equal(app.varsler.length, 1);
  assert.equal(app.hus.bilde.bereder.styrer, false);
});

test('styringen slås av, eller «Appen styrer berederen» slås av: releet slippes på', async () => {
  const a = await slaattAvAvAppen();
  a.app.motorinnst.aktiv = false;
  await a.tick();
  assert.deepEqual(a.app.skrevet, [['vvb', 'onoff', true]]);
  assert.match(a.app.varsler[0], /styringen er slått av/);

  const b = await slaattAvAvAppen();
  b.app.hus.settInnstillinger({ vvb: { prisstyring: false } });
  await b.tick();
  assert.deepEqual(b.app.skrevet, [['vvb', 'onoff', true]]);
  assert.match(b.app.varsler[0], /automatikken for berederen er slått av/);
  // Manuell: appen rører den ikke mer, heller ikke når den slås av for hånd
  b.app.enheter.vvb.capabilitiesObj.onoff.value = false;
  await b.tick(60 * 3);
  assert.deepEqual(b.app.skrevet, [['vvb', 'onoff', true]]);
});

test('et relé eieren selv har slått av, slippes ikke på', async () => {
  const app = lagApp({ motor: { skygge: true } });
  let naa = kal.osloTilUtc(2026, 11, 23, 13, 0);
  app.enheter.vvb.capabilitiesObj.onoff.value = false;
  for (let n = 0; n < 120; n++) { naa += MIN; await app.hus.tick(naa, app.enheter, 'gronn'); }
  assert.deepEqual(app.skrevet, []);
  assert.deepEqual(app.varsler, []);
  // … men står det av i halvannet døgn, sier appen fra
  for (let n = 0; n < 60 * 35; n++) { naa += MIN; await app.hus.tick(naa, app.enheter, 'gronn'); }
  assert.equal(app.varsler.length, 1);
  assert.match(app.varsler[0], /Berederen har stått avslått i 36 timer\. Appen styrer den ikke nå/);
  assert.deepEqual(app.skrevet, []);
});

test('releet svarer ikke når det skal slippes: det prøves igjen til det går', async () => {
  const { app, tick } = await slaattAvAvAppen();
  app.motorinnst.skygge = true;
  app.enheter.vvb.feiler = true;
  await tick(5);
  assert.deepEqual(app.skrevet, []);
  assert.deepEqual(app.varsler, [], 'ingen melding om at det er slått på før det faktisk er det');
  assert.ok(app.hus.bereder.m.slo_av_ms, 'ansvaret står til releet er på');
  app.enheter.vvb.feiler = false;
  await tick();
  assert.deepEqual(app.skrevet, [['vvb', 'onoff', true]]);
  assert.equal(app.varsler.length, 1);
});

test('releet byttes ut i innstillingene mens det er av: det gamle slås på, det nye røres ikke', async () => {
  const { app, tick } = await slaattAvAvAppen();
  app.hus.settInnstillinger({ vvb: { bryter: { enhet: 'nytt', kap: 'onoff' }, effekt: { enhet: 'nytt', kap: 'measure_power' } } });
  assert.deepEqual(app.hus.tilstand.slippes, { enhet: 'vvb', kap: 'onoff', forsok: 0 });
  app.enheter.vvb.feiler = true;
  await tick(3);
  assert.deepEqual(app.skrevet, []);
  // Appen starter på nytt i mellomtiden: oppgaven er lagret, og tas opp igjen
  app.hus.lagre();
  app.hus = new HusKobling(app);
  app.enheter.vvb.feiler = false;
  await tick();
  assert.deepEqual(app.skrevet, [['vvb', 'onoff', true]]);
  assert.equal(app.hus.tilstand.slippes, null);
  assert.equal(app.hus.bereder.egetSlipp(Date.now()), false, 'det nye releet arver ikke «nettopp sluppet»');
  await tick(30);
  assert.deepEqual(app.skrevet.filter(([id]) => id === 'vvb'), [['vvb', 'onoff', true]], 'det gamle releet styres ikke mer');

  // Svarer det gamle releet aldri, gis det opp etter en time — med beskjed
  const d = await slaattAvAvAppen();
  d.app.hus.settInnstillinger({ vvb: { bryter: null } });
  d.app.enheter.vvb.feiler = true;
  await d.tick(59);
  assert.deepEqual(d.app.varsler, []);
  await d.tick(2);
  assert.equal(d.app.varsler.length, 1);
  assert.match(d.app.varsler[0], /appen har ikke fått slått det på\. Slå det på selv/);
  assert.equal(d.app.hus.tilstand.slippes, null);
});

test('appen stopper: et relé den har slått av, slås på før den blir borte', async () => {
  const { app } = await slaattAvAvAppen();
  assert.equal(await app.hus.slippVedStopp(), true);
  assert.deepEqual(app.skrevet, [['vvb', 'onoff', true]]);
  assert.equal(app.lager.hus_tilstand.vvb.slo_av_ms, null, 'lagret med en gang');
  assert.ok(app.lager.hus_tilstand.vvb.frigitt_ms);
  assert.match(app.lager.hus_tilstand.vvb.logg.at(-1).grunn, /sluppet på — appen stopper/);
  assert.equal(await app.hus.slippVedStopp(), false, 'én gang er nok');

  // Står det på, eller har eieren slått det av selv, røres det ikke
  const paa = lagApp();
  assert.equal(await paa.hus.slippVedStopp(), false);
  const selv = lagApp();
  selv.enheter.vvb.capabilitiesObj.onoff.value = false;
  assert.equal(await selv.hus.slippVedStopp(), false);
  assert.deepEqual([...paa.skrevet, ...selv.skrevet], []);

  // Homey svarer ikke: appen venter ikke lenger enn fristen
  const treg = await slaattAvAvAppen();
  treg.app.apiHenger = true;
  const foer = process.hrtime.bigint();
  assert.equal(await treg.app.hus.slippVedStopp(40), false);
  assert.ok(Number(process.hrtime.bigint() - foer) / 1e6 < 2000);
  // Releet svarer ikke: da er det ikke sluppet, og ansvaret står
  const dod = await slaattAvAvAppen();
  dod.app.enheter.vvb.feiler = true;
  assert.equal(await dod.app.hus.slippVedStopp(), false);
  assert.ok(dod.app.hus.bereder.m.slo_av_ms);
});

test('appen kommer tilbake etter en oppdatering: den tar opp igjen planen uten at berederen har stått av', async () => {
  const { app, tick, naa } = await slaattAvAvAppen();
  await app.hus.slippVedStopp();
  assert.equal(app.enheter.vvb.capabilitiesObj.onoff.value, true);
  // Ny instans leser det som ble lagret. Tanken trengte varme, og elementet har startet.
  app.hus.bereder.m.frigitt_ms = naa();                  // (slippVedStopp brukte den ekte klokka)
  app.hus.lagre();
  app.hus = new HusKobling(app);
  app.enheter.vvb.capabilitiesObj.measure_power.value = 2000;
  app.skrevet.length = 0;
  await tick(2);
  assert.deepEqual(app.skrevet, [['vvb', 'onoff', false]], 'innen et kvarter kan appen ta tilbake releet den selv slapp');
  assert.deepEqual(app.varsler, []);

  // Er appen borte lenger, har en oppvarming begynt på ordentlig: den får gå ferdig
  const lenge = await slaattAvAvAppen();
  await lenge.app.hus.slippVedStopp();
  lenge.app.hus.bereder.m.frigitt_ms = lenge.naa();
  lenge.app.hus.lagre();
  lenge.app.hus = new HusKobling(lenge.app);
  lenge.app.enheter.vvb.capabilitiesObj.measure_power.value = 2000;
  lenge.app.skrevet.length = 0;
  // (klokka går 20 minutter mens appen er nede)
  for (let n = 0; n < 20; n++) await lenge.tick();
  const avFoerKvarter = lenge.app.skrevet.length;
  assert.ok(avFoerKvarter <= 1);
});

test('skyggemodus fra start: berederen observeres, og ingenting sendes', async () => {
  const app = lagApp({ motor: { skygge: true }, vvb: { termostatC: null, fastMontert: false, utfallSikring: null } });
  let naa = kal.osloTilUtc(2026, 11, 23, 13, 0);
  for (let n = 0; n < 60 * 30; n++) {
    naa += MIN;
    app.enheter.vvb.capabilitiesObj.measure_power.value = n % 600 < 90 ? 2000 : 0;
    await app.hus.tick(naa, app.enheter, 'gronn');
  }
  assert.deepEqual(app.skrevet, []);
  assert.deepEqual(app.varsler, []);
  const b = app.hus.bilde.bereder;
  assert.equal(b.styrer, false);
  assert.equal(b.lastflytting.tillatt, false);
  assert.match(b.forklaring, /Appen rører ikke releet nå/);
  // Den ser likevel at termostaten kobler ut, og sier ærlig hva den vet
  assert.equal(b.tillit, 'anslatt');
  assert.ok(b.sist_bekreftet);
});

test('det berederen trekker, regnes med i timen — én gang', async () => {
  // Forutsetningene er ikke bekreftet: releet står på, og termostaten styrer
  const app = lagApp({ vvb: { termostatC: null, fastMontert: false, utfallSikring: null } });
  let naa = kal.osloTilUtc(2026, 11, 23, 21, 50);
  const tick = async (w) => { naa += MIN; app.enheter.vvb.capabilitiesObj.measure_power.value = w; return app.hus.tick(naa, app.enheter, 'gronn'); };
  // Står på uten å trekke: ingenting holdes av, og ingenting trekkes ut av husets forbruk
  let r = await tick(0);
  assert.deepEqual([r.reservertKw, r.annetStyrtW], [0, 0]);
  // Termostaten slår inn. De 2 kW tas ut av husets øvrige forbruk (annetStyrtW), og da må de stå i
  // reservasjonen — ellers regner motoren som om de ikke fantes, og timen går over grensen.
  r = await tick(2000);
  assert.deepEqual([r.reservertKw, r.annetStyrtW, r.berederW], [2, 2000, 2000]);
  r = await tick(2150);
  assert.deepEqual([r.reservertKw, r.annetStyrtW], [2.15, 2150]);
  // Ferdig: plassen er fri igjen
  for (let n = 0; n < 14; n++) r = await tick(3);
  assert.deepEqual([r.reservertKw, r.annetStyrtW], [0, 3]);
  assert.deepEqual(app.skrevet, []);

  // Uten effektmåling ser appen ikke trekket: det ligger i husets forbruk, og ingenting holdes av
  const uten = lagApp({ vvb: { effekt: null } });
  const u = await uten.hus.tick(naa, uten.enheter, 'gronn');
  assert.deepEqual([u.reservertKw, u.annetStyrtW, u.berederW], [0, 0, null]);
});

// ----------------------------------------------------------------------
//  Et relé Homey melder som utilgjengelig
// ----------------------------------------------------------------------
test('et relé Homey melder som utilgjengelig, leses ikke: det det sist meldte, er ikke en måling', async () => {
  const app = lagApp();
  let naa = kal.osloTilUtc(2026, 11, 23, 13, 0);
  app.hus.bereder.m.bekreftet_ms = naa - 10 * TIME;
  app.hus.bereder.m.siste_syklus = naa - 10 * TIME;
  const tick = async () => { naa += MIN; return app.hus.tick(naa, app.enheter, 'gronn'); };
  // Elementet varmer: 2 kW måles, og tas ut av husets øvrige forbruk
  app.enheter.vvb.capabilitiesObj.measure_power.value = 2000;
  let r;
  for (let n = 0; n < 3; n++) r = await tick();
  assert.deepEqual([r.annetStyrtW, r.berederW, r.rentAnnet], [2000, 2000, true]);

  // Releet faller ut. «På» og «2000 W» står igjen som det sist meldte.
  app.enheter.vvb.available = false;
  r = await tick();
  assert.deepEqual([r.annetStyrtW, r.berederW, r.reservertKw], [0, null, 0], 'de 2000 W er ikke en måling lenger');
  assert.equal(r.rentAnnet, false, 'ingen vet hva berederen trekker: «resten» er ikke bare det appen ikke styrer');
  assert.equal(app.hus.bilde.bereder.status, 'Svarer ikke');
  assert.equal(app.hus.bilde.bereder.tillit, 'ukjent');
  assert.match(app.hus.bilde.bereder.forklaring, /Releet svarer ikke — rører det ikke/);

  // Femten timer senere: appen har sagt fra om releet — ikke stilt en diagnose på tall ingen har målt
  for (let n = 0; n < 15 * 60; n++) await tick();
  assert.equal(app.varsler.length, 1, app.varsler.join(' | '));
  assert.match(app.varsler[0], /Releet til berederen har ikke svart på en time/);
  assert.doesNotMatch(app.varsler[0], /Det var appen som sist slo releet av/);
  assert.deepEqual(app.skrevet, [], 'releet sto på: det røres ikke');
});

test('appen har slått releet av, og så svarer det ikke: appen ber det slå seg på igjen, og sier fra', async () => {
  const { app, tick } = await slaattAvAvAppen();
  app.enheter.vvb.available = false;                      // «av» står igjen som det sist meldte
  await tick(10);
  assert.deepEqual(app.skrevet, [], 'et relé som er borte i noen minutter, slås ikke på midt i en planlagt pause');
  assert.match(app.hus.bilde.bereder.forklaring, /Appen hadde slått det av, og prøver å slå det på igjen/);
  await tick();
  assert.deepEqual(app.skrevet, [['vvb', 'onoff', true]]);
  assert.equal(app.varsler.length, 1);
  assert.match(app.varsler[0], /svarer ikke, og det var appen som sist slo det av\. Appen har bedt det slå seg på igjen, men kan ikke se om det virket/);
  assert.ok(app.hus.bereder.m.slo_av_ms, 'ansvaret står: ingen har sett releet på');
  assert.match(app.hus.bereder.m.logg.at(-1).grunn, /releet svarer ikke, og appen hadde slått det av/);
  assert.match(app.hus.bilde.bereder.forklaring, /har bedt det slå seg på igjen — uten å kunne se om det virket/);

  // En time uten svar: eieren får vite at releet må ses til. Kommandoen gjentas én gang i timen.
  await tick(50);
  assert.equal(app.varsler.length, 2);
  assert.match(app.varsler[1], /ikke svart på en time.*Det var appen som sist slo releet av\. Den har bedt det slå seg på igjen, men kan ikke se om det virket: se etter at releet står på/);
  assert.equal(app.skrevet.length, 1, 'tatt imot én gang: da bes det ikke igjen hvert tiende minutt');
  await tick(60);
  assert.equal(app.skrevet.length, 2, 'bedt om PÅ på nytt én gang i timen');
  assert.ok(app.skrevet.every(([id, kap, v]) => id === 'vvb' && kap === 'onoff' && v === true));
  assert.equal(app.varsler.length, 2, 'ikke flere varsler om det samme');

  // Releet svarer igjen, og står på: oppvarmingen får gå ferdig, og ansvaret er over
  app.enheter.vvb.available = true;
  app.enheter.vvb.capabilitiesObj.measure_power.value = 2000;
  app.skrevet.length = 0;
  await tick(10);
  assert.deepEqual(app.skrevet, [], 'en oppvarming avbrytes ikke');
  assert.equal(app.hus.bereder.m.slo_av_ms, null);
  assert.notEqual(app.hus.bilde.bereder.status, 'Svarer ikke');
});

test('kommandoen ble tatt imot, men releet står av når det svarer igjen: ansvaret står, og releet slippes som ellers', async () => {
  const { app, tick } = await slaattAvAvAppen();
  app.enheter.vvb.available = false;
  await tick(11);
  assert.deepEqual(app.skrevet, [['vvb', 'onoff', true]]);
  // Homey tok imot kommandoen, men den nådde aldri releet
  app.enheter.vvb.capabilitiesObj.onoff.value = false;
  app.enheter.vvb.available = true;
  app.skrevet.length = 0;
  await tick(2);
  assert.ok(app.hus.bereder.m.slo_av_ms, 'det er fortsatt appen som har slått releet av');
  app.motorinnst.skygge = true;
  await tick();
  assert.deepEqual(app.skrevet, [['vvb', 'onoff', true]], 'slutter appen å styre, slås releet på');
});

test('releet svarer ikke og tar ikke imot kommandoen: appen prøver igjen, og eieren får vite at det må slås på for hånd', async () => {
  const { app, tick } = await slaattAvAvAppen();
  app.enheter.vvb.available = false;
  app.enheter.vvb.feiler = true;
  await tick(65);
  assert.deepEqual(app.skrevet, []);
  assert.equal(app.varsler.length, 1, app.varsler.join(' | '));
  assert.match(app.varsler[0], /ikke svart på en time.*Det var appen som sist slo releet av, og den har ikke fått slått det på igjen: slå det på for hånd/);
  assert.ok(app.hus.bereder.m.slo_av_ms);
  // Kommandoen går gjennom ved et senere forsøk
  app.enheter.vvb.feiler = false;
  await tick(10);
  assert.deepEqual(app.skrevet, [['vvb', 'onoff', true]]);
  assert.equal(app.varsler.length, 2);
  assert.match(app.varsler[1], /Appen har bedt det slå seg på igjen/);
});

test('skyggemodus mens releet er taust: et relé appen har slått av, bes likevel om å slå seg på', async () => {
  const { app, tick } = await slaattAvAvAppen();
  app.enheter.vvb.available = false;
  app.motorinnst.skygge = true;
  await tick(11);
  assert.deepEqual(app.skrevet, [['vvb', 'onoff', true]]);
});

test('et relé eieren selv har slått av, røres ikke når det slutter å svare', async () => {
  const app = lagApp();
  let naa = kal.osloTilUtc(2026, 11, 23, 13, 0);
  app.hus.bereder.m.bekreftet_ms = naa - 10 * TIME;
  app.hus.bereder.m.siste_syklus = naa - 10 * TIME;
  app.enheter.vvb.capabilitiesObj.onoff.value = false;
  app.enheter.vvb.available = false;
  for (let n = 0; n < 130; n++) { naa += MIN; await app.hus.tick(naa, app.enheter, 'gronn'); }
  assert.deepEqual(app.skrevet, []);
  assert.equal(app.varsler.length, 1);
  assert.match(app.varsler[0], /ikke svart på en time/);
  assert.doesNotMatch(app.varsler[0], /Det var appen/);
});


test('appen slår releet av og krasjer før neste jevnlige lagring: etter omstart vet den fortsatt at det var den som slo av', async () => {
  const { app } = await slaattAvAvAppen();
  // Ingen har kalt lagre() her — den jevnlige lagringen går bare hvert femte minutt.
  const lagret = app.lager.hus_tilstand;
  assert.ok(lagret && lagret.vvb && lagret.vvb.slo_av_ms, 'ansvaret for av-slaget er lagret i det releet slås av');
  // Strømmen går. Appen starter igjen fra det som var lagret; releet husker at det sto av.
  const ny = new HusKobling(app);
  app.hus = ny;
  assert.ok(ny.bereder.m.slo_av_ms);
  // Skyggemodus slås på: det er fortsatt appens eget av-slag, så releet slippes på.
  app.motorinnst.skygge = true;
  await ny.tick(kal.osloTilUtc(2026, 11, 23, 13, 10), app.enheter, 'gronn');
  assert.deepEqual(app.skrevet, [['vvb', 'onoff', true]], 'før: releet ble stående av — appen trodde noen andre hadde slått det av');
});
