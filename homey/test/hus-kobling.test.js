'use strict';

/**
 * Huset og laderen mot Homey: det koblingen leser fra enhetene og gir videre til logikken.
 * Prøves mot etterlignede enheter — ingen Homey og intet nett.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { HusKobling } = require('../kobling/hus');
const { Spotpriser } = require('../lib/spotpris');

const MIN = 60000;
const LADER = { bryter: { enhet: 'lader', kap: 'onoff' }, strom: { enhet: 'lader', kap: 'target_current' }, effekt: { enhet: 'lader', kap: 'measure_power' } };
const NAA = kal.osloTilUtc(2026, 11, 23, 17, 0);

function lagApp({ hus = {}, motor = {}, tilstand } = {}) {
  const motorinnst = { aktiv: true, skygge: false, dagStart: '06:00', planOppGrader: 1.0, ...motor };
  const lager = { hus };
  if (tilstand) lager.hus_tilstand = tilstand;
  const skrevet = [];
  const forsok = [];
  const varsler = [];
  const utlost = [];
  const logg = [];
  const enhet = (id, kap) => ({
    id, name: id, available: true,
    capabilitiesObj: Object.fromEntries(Object.entries(kap).map(([k, v]) => [k, { value: v }])),
    async setCapabilityValue({ capabilityId, value }) {
      forsok.push([id, capabilityId, value]);
      if (this.available === false) throw new Error('enheten svarer ikke');
      skrevet.push([id, capabilityId, value]);
      this.capabilitiesObj[capabilityId].value = value;
    },
  });
  const enheter = {
    lader: enhet('lader', { onoff: false, target_current: 6, measure_power: 0 }),
    bil: enhet('bil', { measure_battery: 50, alarm_connected: true }),
    maaler: enhet('maaler', { measure_power: 0 }),
  };
  const app = {
    enheter, skrevet, forsok, varsler, utlost, logg, motorinnst, lager,
    homey: {
      // Homey lagrer som JSON: NaN blir null, akkurat som her.
      settings: { get: (k) => lager[k], set: (k, v) => { lager[k] = JSON.parse(JSON.stringify(v)); } },
      notifications: { createNotification: async (v) => { varsler.push(v.excerpt); } },
    },
    motor: { innstillinger: () => motorinnst, bilde: null },
    spot: new Spotpriser(),
    bilde: null,
    utloser: new Proxy({}, { get: (_, id) => ({ trigger: async (tok) => { utlost.push([id, tok]); } }) }),
    log(t) { logg.push(String(t)); },
    error(e) { throw e instanceof Error ? e : new Error(String(e)); },
    api: async () => ({
      users: { getUsers: async () => ({}) },
      logic: { getVariables: async () => ({}) },
      devices: { getDevices: async () => enheter, getDevice: async ({ id }) => enheter[id] },
    }),
  };
  app.hus = new HusKobling(app);
  return app;
}

/** Ett minutt slik appen kjører det: huset før motoren, laderen etter. `ledig` er det motoren har til overs uten bilen. */
async function runde(app, naa, { ledig = 0, status = 'gronn' } = {}) {
  const foer = await app.hus.tick(naa, app.enheter, status);
  await app.hus.etterMotor(naa, app.enheter, { status, balanse_kw: ledig, ledig_kw: Math.max(ledig, 0), forrang_kw: foer.forrangKw });
  return { ...foer, lading: app.hus.bilde.lading };
}

const sett = (app, id, kap, verdi) => { app.enheter[id].capabilitiesObj[kap].value = verdi; };

// ----------------------------------------------------------------------
//  Hjemkomst
// ----------------------------------------------------------------------
test('et ugyldig tidspunkt for hjemkomst avvises med en forklaring, og ingenting endres eller lagres', async () => {
  const app = lagApp();
  for (const tid of ['2026-12-20', 'i morgen', '25:00', '', null, undefined]) {
    assert.throws(() => app.hus.settHjemkomst(tid), /hjemkomst/i, `«${tid}»`);
  }
  assert.throws(() => app.hus.settHjemkomst('2026-12-20'), /Ugyldig tidspunkt for hjemkomst: «2026-12-20»\. Oppgi et klokkeslett som «17:00»/);
  assert.equal(app.hus.hus.t.borte, false, 'bortemodus ble ikke slått på');
  assert.equal(app.hus.hus.t.hjemkomst, null);
  assert.equal(app.lager.hus_tilstand, undefined, 'ingenting ble lagret');
  assert.deepEqual(app.utlost, []);
  // Og appen går videre som om ingenting var skjedd
  await app.hus.tick(NAA, app.enheter, 'gronn');
  assert.equal(app.hus.bilde.borte, false);
  assert.equal(app.hus.bilde.hjemkomst, null);
  // Et gyldig klokkeslett virker som før
  const iso = app.hus.settHjemkomst('17:00');
  assert.ok(Number.isFinite(Date.parse(iso)));
  assert.equal(app.lager.hus_tilstand.hus.hjemkomst, Date.parse(iso));
  assert.equal(app.lager.hus_tilstand.hus.borte, true);
});

test('en hjemkomst som ikke er et tidspunkt (fra en eldre versjon) stopper ikke appen: hvert tick går som det skal', async () => {
  // I minnet: NaN, slik 0.8.16 kunne sette den
  const app = lagApp();
  app.hus.hus.t.borte = true;
  app.hus.hus.t.hjemkomst = NaN;
  await app.hus.tick(NAA, app.enheter, 'gronn');
  assert.equal(app.hus.bilde.borte, true);
  assert.ok(app.hus.bilde.hjemkomst === null || Number.isFinite(Date.parse(app.hus.bilde.hjemkomst)));
  // Lagret: tekst der det skulle stått et tidspunkt
  const lagret = lagApp({ tilstand: { hus: { borte: true, hjemkomst: 'ikke et tidspunkt', borte_siden: 'heller ikke' } } });
  assert.equal(lagret.hus.hus.t.hjemkomst, null, 'ryddet ved lasting');
  assert.equal(lagret.hus.hus.t.borte_siden, null);
  await lagret.hus.tick(NAA, lagret.enheter, 'gronn');
  assert.equal(lagret.hus.bilde.borte, true);
});

test('«oppvarmingen til hjemkomst har startet» sies når et rom varmes opp mot hjemkomsten — ikke når varmeplanen legger det litt over kravet i en billig time', async () => {
  const app = lagApp();
  const lor15 = kal.osloTilUtc(2026, 11, 21, 15, 0);
  const son13 = kal.osloTilUtc(2026, 11, 22, 13, 0);
  app.hus.hus.settHjemkomst(son13, lor15);
  const rad = (felt) => ({ key: 'stue', navn: 'Stue', temp: 16.8, krav: 16.5, mal: 16.5, settpunkt: 16.5, grunn: 'Bortemodus', ...felt });
  const startet = () => app.logg.filter((t) => /Oppvarmingen til hjemkomst/.test(t));

  // Lørdag ettermiddag, 22 timer før: planen holder stua en halv grad over kravet (slik motoren gjør det)
  app.motor.bilde = { soner: [rad({ mal: 17, settpunkt: 17, grunn: 'Forvarming — planen starter i tide til kravet stiger' })] };
  await app.hus.tick(lor15 + MIN, app.enheter, 'gronn');
  assert.deepEqual(startet(), [], 'en halv grad over kravet er ikke oppvarming til hjemkomst');
  // Hele veien opp til det planen får til alene (planOppGrader = 1,0)
  app.motor.bilde = { soner: [rad({ mal: 17.5, settpunkt: 17.5, grunn: 'Forvarming i billig time' })] };
  await app.hus.tick(lor15 + 2 * MIN, app.enheter, 'gronn');
  assert.deepEqual(startet(), []);
  // Et rom som ikke styres (settpunkt null) teller ikke, uansett mål
  app.motor.bilde = { soner: [rad({ mal: 22, settpunkt: null })] };
  await app.hus.tick(lor15 + 3 * MIN, app.enheter, 'gronn');
  assert.deepEqual(startet(), []);

  // Søndag morgen, sju timer før: stua varmes mot dagtemperaturen
  const son06 = kal.osloTilUtc(2026, 11, 22, 6, 0);
  app.motor.bilde = { soner: [rad({ temp: 17.4, mal: 18.5, settpunkt: 18.5, grunn: 'Forvarming — planen starter i tide til kravet stiger' })] };
  await app.hus.tick(son06, app.enheter, 'gronn');
  assert.equal(startet().length, 1);
  assert.match(startet()[0], /Oppvarmingen til hjemkomst søndag kl\. 13:00 har startet/);
  assert.equal(app.varsler.filter((t) => /Oppvarmingen til hjemkomst/.test(t)).length, 1, 'sendt som varsel');
  // Det sies én gang
  await app.hus.tick(son06 + MIN, app.enheter, 'gronn');
  assert.equal(startet().length, 1);
});

test('terskelen følger innstillingen for hvor mye planen får forvarme, og er aldri under 0,4 °C', async () => {
  const lor15 = kal.osloTilUtc(2026, 11, 21, 15, 0);
  const son13 = kal.osloTilUtc(2026, 11, 22, 13, 0);
  const forsok = async (planOppGrader, over) => {
    const app = lagApp({ motor: { planOppGrader } });
    app.hus.hus.settHjemkomst(son13, lor15);
    app.motor.bilde = { soner: [{ key: 'stue', navn: 'Stue', temp: 16, krav: 16, mal: 16 + over, settpunkt: 16 + over, grunn: 'Forvarming i billig time' }] };
    await app.hus.tick(lor15 + MIN, app.enheter, 'gronn');
    return app.logg.some((t) => /Oppvarmingen til hjemkomst/.test(t));
  };
  assert.equal(await forsok(2, 2), false);
  assert.equal(await forsok(2, 2.5), true);
  assert.equal(await forsok(1, 1.2), false);
  assert.equal(await forsok(1, 1.5), true);
  // Planen får ikke forvarme: da er alt over 0,4 °C oppvarming mot noe som kommer, som før
  assert.equal(await forsok(0, 0.4), false);
  assert.equal(await forsok(0, 0.5), true);
  assert.equal(await forsok(undefined, 0.5), true, 'innstillingen mangler: som før');
});

// ----------------------------------------------------------------------
//  Laderen
// ----------------------------------------------------------------------
test('en lader som har falt ut gir ingen målinger: det den sist meldte, holdes ikke utenfor husets forbruk, og den røres ikke', async () => {
  const app = lagApp({ hus: { lading: { ...LADER } } });
  // Bilen lader på 10 A, satt av appen for en stund siden
  sett(app, 'lader', 'onoff', true); sett(app, 'lader', 'target_current', 10); sett(app, 'lader', 'measure_power', 2300);
  Object.assign(app.hus.lading.m, { satt_trinn: 10, sist_endret: NAA - 30 * MIN });
  const foer = await runde(app, NAA, { ledig: 2.5 });
  assert.equal(foer.annetStyrtW, 2300);
  assert.equal(foer.lading.handling, 'hold');

  // Laderen faller ut. Verdiene den sist meldte, står igjen.
  app.enheter.lader.available = false;
  const ute = await runde(app, NAA + MIN, { ledig: 0.2 });
  assert.equal(ute.annetStyrtW, 0, 'de 2300 W er ikke en måling lenger');
  assert.equal(ute.lading.handling, 'utilgjengelig');
  assert.equal(ute.lading.maalt_kw, null);
  assert.equal(ute.lading.kw, 0);
  assert.deepEqual(app.forsok, [], 'ingenting forsøkt skrevet til en lader som ikke svarer');
  assert.equal(app.hus.lading.m.satt_trinn, 10, 'det appen vet om økten, står til laderen svarer igjen');

  // Den svarer igjen: styringen fortsetter der den slapp
  app.enheter.lader.available = true;
  const igjen = await runde(app, NAA + 2 * MIN, { ledig: 2.5 });
  assert.equal(igjen.annetStyrtW, 2300);
  assert.equal(igjen.lading.handling, 'hold');
});

test('en lader som har falt ut får ikke plass holdt av foran varmen', async () => {
  const app = lagApp({ hus: { lading: { ...LADER, soc: { enhet: 'bil', kap: 'measure_battery' }, tilkoblet: { enhet: 'bil', kap: 'alarm_connected' }, minSoc: 60 } } });
  sett(app, 'bil', 'measure_battery', 30);
  assert.equal((await app.hus.tick(NAA, app.enheter, 'gronn')).forrangKw, 1.38, 'under minstenivået: laveste trinn holdes av');
  app.enheter.lader.available = false;
  assert.equal((await app.hus.tick(NAA + MIN, app.enheter, 'gronn')).forrangKw, 0);
  app.enheter.lader.available = true;
  assert.equal((await app.hus.tick(NAA + 2 * MIN, app.enheter, 'gronn')).forrangKw, 1.38);
});

test('egen effektmåler som har falt ut: det den sist viste brukes ikke — verken i regnskapet, i læringen eller for forrangen', async () => {
  const oppsett = { ...LADER, effekt: { enhet: 'maaler', kap: 'measure_power' }, soc: { enhet: 'bil', kap: 'measure_battery' }, minSoc: 60 };
  const app = lagApp({ hus: { lading: oppsett } });
  sett(app, 'lader', 'onoff', true); sett(app, 'lader', 'target_current', 13);
  sett(app, 'maaler', 'measure_power', 2300);
  sett(app, 'bil', 'measure_battery', 30);
  Object.assign(app.hus.lading.m, { satt_trinn: 13, sist_endret: NAA - 30 * MIN });
  app.enheter.maaler.available = false;

  const r = await runde(app, NAA, { ledig: 3.2 });
  // Uten måling regnes laderen som en lader uten effektmåler: trinnets effekt (13 A = 2,99 kW)
  assert.equal(r.annetStyrtW, 2990);
  assert.equal(r.lading.maalt_kw, null);
  assert.equal(r.lading.handling, 'hold');
  assert.deepEqual(app.hus.lading.m.kw_maalt, {}, 'trinnets effekt læres ikke av en måler som ikke svarer');
  // Uten tilkoblet-sensor er det måleren som viser om bilen lader: faller den ut, holdes ingenting av
  assert.equal(r.forrangKw, 0);

  // Måleren svarer igjen
  app.enheter.maaler.available = true;
  const igjen = await runde(app, NAA + MIN, { ledig: 3.2 });
  assert.equal(igjen.annetStyrtW, 2300);
  assert.equal(igjen.lading.maalt_kw, 2.3);
  assert.equal(igjen.forrangKw, 1.38);
});

test('batterinivået fra en bil som ikke svarer gjelder fortsatt: ladingen går ikke uten øvre grense', async () => {
  const app = lagApp({ hus: { lading: { ...LADER, soc: { enhet: 'bil', kap: 'measure_battery' }, tilkoblet: { enhet: 'bil', kap: 'alarm_connected' } } } });
  sett(app, 'bil', 'measure_battery', 85);
  app.enheter.bil.available = false;
  const r = await runde(app, NAA, { ledig: 5 });
  assert.equal(r.lading.soc, 85);
  assert.equal(r.lading.handling, 'av');
  assert.match(r.lading.forklaring, /ferdig ladet til 80 %/);
  assert.deepEqual(app.forsok, []);
  // … og «ikke tilkoblet» fra en bil som ikke svarer, starter heller ingen lading
  sett(app, 'bil', 'measure_battery', 40); sett(app, 'bil', 'alarm_connected', false);
  const borte = await runde(app, NAA + MIN, { ledig: 5 });
  assert.equal(borte.lading.handling, 'borte');
  assert.deepEqual(app.forsok, []);
});

test('laderen stoppes med en gang når timen er rød eller kritisk, ellers står den minste på-tid ut på laveste trinn', async () => {
  for (const farge of ['rod', 'kritisk']) {
    const app = lagApp({ hus: { lading: { ...LADER } } });
    const start = await runde(app, NAA, { ledig: 4.0 });
    assert.equal(start.lading.handling, 'start');
    assert.deepEqual(app.skrevet, [['lader', 'target_current', 16], ['lader', 'onoff', true]]);
    sett(app, 'lader', 'measure_power', 3680);
    app.skrevet.length = 0;

    // Minuttet etter er plassen borte, men timen holder: ned til laveste trinn, ikke av
    const ned = await runde(app, NAA + MIN, { ledig: 0.5, status: 'oransje' });
    assert.equal(ned.lading.handling, 'endre');
    assert.deepEqual(app.skrevet, [['lader', 'target_current', 6]]);
    sett(app, 'lader', 'measure_power', 1380);
    app.skrevet.length = 0;
    const hold = await runde(app, NAA + 2 * MIN, { ledig: 0.5, status: 'gul' });
    assert.equal(hold.lading.handling, 'hold');
    assert.deepEqual(app.skrevet, []);

    // Timen er i ferd med å sprekke: av med en gang
    const stopp = await runde(app, NAA + 3 * MIN, { ledig: 0, status: farge });
    assert.equal(stopp.lading.handling, 'stopp', farge);
    assert.deepEqual(app.skrevet, [['lader', 'onoff', false]]);
    sett(app, 'lader', 'measure_power', 0);
    app.skrevet.length = 0;

    // Og så hviler den i et kvarter, selv om plassen kommer tilbake
    for (let m = 4; m <= 17; m++) {
      const v = await runde(app, NAA + m * MIN, { ledig: 4.0 });
      assert.equal(v.lading.handling, 'av', `${m} minutter`);
    }
    assert.deepEqual(app.skrevet, []);
    assert.equal((await runde(app, NAA + 18 * MIN, { ledig: 4.0 })).lading.handling, 'start');
    assert.deepEqual(app.skrevet, [['lader', 'target_current', 16], ['lader', 'onoff', true]]);
  }
});

test('laderen tar ikke imot det laveste trinnet i minste på-tid: da slås den av, den blir ikke stående på 16 A', async () => {
  const app = lagApp({ hus: { lading: { ...LADER } } });
  assert.equal((await runde(app, NAA, { ledig: 4.0 })).lading.handling, 'start');
  sett(app, 'lader', 'measure_power', 3680);
  // Fra nå svarer laderen med feil når ladestrømmen settes. Bryteren virker.
  const ekte = app.enheter.lader.setCapabilityValue;
  app.enheter.lader.setCapabilityValue = async function skriv(inn) {
    if (inn.capabilityId !== 'target_current') return ekte.call(this, inn);
    app.forsok.push(['lader', inn.capabilityId, inn.value]);
    throw new Error('laderen tok ikke imot ladestrømmen');
  };
  app.skrevet.length = 0;
  app.forsok.length = 0;

  const ned = await runde(app, NAA + MIN, { ledig: 0.5, status: 'oransje' });
  assert.equal(ned.lading.handling, 'endre');
  assert.deepEqual(app.forsok, [['lader', 'target_current', 6]]);
  assert.deepEqual(app.skrevet, [], 'ladestrømmen ble ikke satt');
  assert.equal(app.hus.lading.m.satt_trinn, 16, 'og ingenting er bokført');

  // Minuttet etter står den fortsatt på 16 A, og timen har ikke plass: av, som før minste på-tid fantes
  const stopp = await runde(app, NAA + 2 * MIN, { ledig: 0.5, status: 'oransje' });
  assert.equal(stopp.lading.handling, 'stopp');
  assert.deepEqual(app.skrevet, [['lader', 'onoff', false]]);
  assert.equal(app.hus.lading.m.sist_stoppet, NAA + 2 * MIN);
});

test('når laderen ble slått av og på overlever en omstart av appen', async () => {
  const app = lagApp({ hus: { lading: { ...LADER } } });
  await runde(app, NAA, { ledig: 4.0 });
  sett(app, 'lader', 'measure_power', 3680);
  await runde(app, NAA + 6 * MIN, { ledig: 0.5 });
  assert.equal(app.hus.lading.m.sist_stoppet, NAA + 6 * MIN);
  app.hus.lagre();
  // Ny app på samme lager og samme enheter
  const ny = lagApp({ hus: app.lager.hus, tilstand: app.lager.hus_tilstand });
  Object.assign(ny.enheter, app.enheter);
  assert.equal(ny.hus.lading.m.sist_stoppet, NAA + 6 * MIN);
  await ny.hus.tick(NAA + 8 * MIN, ny.enheter, 'gronn');
  await ny.hus.etterMotor(NAA + 8 * MIN, ny.enheter, { status: 'gronn', balanse_kw: 4, ledig_kw: 4, forrang_kw: 0 });
  assert.equal(ny.hus.bilde.lading.handling, 'av');
  assert.match(ny.hus.bilde.lading.forklaring, /hviler til kl\. 17:21/);
});
