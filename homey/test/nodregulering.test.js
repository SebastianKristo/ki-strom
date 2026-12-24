'use strict';

/**
 * Styringen svikter: appen kjøres gjennom app.js mot en etterlignet Homey, og motoren får feile
 * minutt etter minutt, eller henge. Da skal huset ikke bli stående slik styringen sist satte
 * det: rommene settes til programmets temperatur, en bereder appen hadde slått av, slås på,
 * og eieren får vite det — og får vite når styringen virker igjen.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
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
test.after(() => { Module._load = ekteLast; });
const KiEnergiApp = require('../app');
const api = require('../api');
const aktivitet = require('../widgets/aktivitet/api');

const MIN = 60000;
const kopi = (x) => JSON.parse(JSON.stringify(x));
const ROM = [
  { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 1, profil: 'fellesrom', dag: 22, natt: 19, aktiv: true, styrt: true,
    termostater: ['ovn1'], effekt: [{ enhet: 'ovn1', kap: 'measure_power' }], temp: { enhet: 'ovn1', kap: 'measure_temperature' } },
  { key: 'bad', navn: 'Bad', type: 'gulv', prio: 2, nominell: 0.6, profil: 'konstant', dag: 24, natt: 24, aktiv: true, styrt: true,
    termostater: ['gulv1'], effekt: [{ enhet: 'gulv1', kap: 'measure_power' }], temp: { enhet: 'gulv1', kap: 'measure_temperature' } },
];
const VVB = { bryter: { enhet: 'vvb', kap: 'onoff' }, effekt: { enhet: 'vvb', kap: 'measure_power' }, maksMinUtenEffekt: 0, termostatC: 75, fastMontert: true, utfallSikring: 'auto_paa' };

/** En Homey med strømmåler, to termostater (stue og bad) og et relé til berederen. */
function lagHomey({ motor = {}, hus = {} } = {}) {
  const lager = {
    innstillinger: { nettselskap: 'elvia', maalerEnhet: 'maaler1', effektKapabilitet: 'measure_power', energiKapabilitet: 'meter_power' },
    motor: { aktiv: true, skygge: false, soner: kopi(ROM), ...motor },
    hus: { vvb: { ...VVB }, ...hus },
  };
  const lyttere = [];
  const skrevet = [];
  const enhet = (id, navn, kap) => ({
    id, name: navn, zone: 'z1', available: true, driverId: 'homey:app:no.annen:x', feiler: false,
    capabilities: Object.keys(kap), capabilitiesObj: kap,
    async setCapabilityValue({ capabilityId, value }) {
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
  const homey = {
    enheter, skrevet, lager, feil: [], logg: [], varsler: [], utlost: [],
    apiFeil: null,            // settes til en feil: da svarer ikke Homeys API
    hentEnheter: null,        // settes til en funksjon: da avgjør den hva getDevices svarer
    notifications: { createNotification: async (v) => { homey.varsler.push(v.excerpt); } },
    geolocation: { getLatitude: () => 59.91, getLongitude: () => 10.75 },
    settings: {
      get: (k) => lager[k],
      set: (k, v) => { lager[k] = kopi(v); lyttere.forEach((f) => f(k)); },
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
        getDevice: async ({ id } = {}) => { if (homey.apiFeil) throw homey.apiFeil; return enheter[id]; },
      },
      zones: { getZones: async () => ({ z1: { name: 'Hus' } }) },
      users: { getUsers: async () => ({}) },
      logic: { getVariables: async () => ({}) },
    },
    __: (k) => k,
  };
  return homey;
}

/**
 * Appen startet og i gang, kl. 02:00 en vinternatt. `minutt()` går ett minutt fram og venter til
 * motorens tick er ferdig (eller henger).
 */
async function start(t, valg) {
  const naa = kal.osloTilUtc(2026, 1, 14, 2, 0);
  t.mock.timers.enable({ apis: ['Date'], now: naa });
  // Værvarsel finnes (−4 °C), spotpriser ikke: prisene er ikke det som prøves her.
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
  /** Motoren feiler fra nå av, hvert minutt, til `frisk()` kalles. */
  const svikt = (melding = 'Ugyldig tid') => {
    const ekte = app.motor.motor.tick;
    app.motor.motor.tick = () => { throw new Error(melding); };
    return () => { app.motor.motor.tick = ekte; };
  };
  const sp = (id) => homey.enheter[id].capabilitiesObj.target_temperature.value;
  const varsler = (type) => homey.utlost.filter(([id, tok]) => id === 'varsel' && (!type || tok.type === type)).map(([, tok]) => tok.tekst);
  return { app, homey, minutt, svikt, sp, varsler, ro };
}

test('motoren feiler hvert minutt: etter fem minutter settes rommene til programmets temperatur, og eieren får vite det', async (t) => {
  const { app, homey, minutt, svikt, sp, varsler } = await start(t);
  await minutt(3);
  assert.deepEqual(homey.feil, []);
  assert.equal(app.vakt.bilde(), null);
  // Slik kan styringen ha etterlatt huset: stua senket for å holde timen, badet på luftetemperatur.
  homey.enheter.ovn1.capabilitiesObj.target_temperature.value = 17;
  homey.enheter.gulv1.capabilitiesObj.target_temperature.value = 7;
  homey.skrevet.length = 0;
  homey.varsler.length = 0;
  const frisk = svikt();

  // De første minuttene: feilen telles, men ingenting røres — et kort utfall skal ikke slippe opp alt.
  await minutt(5);
  assert.equal(app.vakt.feil, 5);
  assert.equal(app.vakt.nod, false);
  assert.deepEqual(homey.skrevet, []);
  assert.deepEqual(homey.varsler, []);
  assert.deepEqual([sp('ovn1'), sp('gulv1')], [17, 7], 'før: slik ble det stående, til appen ble startet på nytt');

  // Fem minutter etter første feil: nødregulering.
  await minutt();
  assert.equal(app.vakt.nod, true);
  assert.deepEqual(homey.skrevet.map(([id, kap, v]) => [id, kap, v]), [['ovn1', 'target_temperature', 19], ['gulv1', 'target_temperature', 24]], 'natt i stua, badet holdes varmt');
  const tekst = 'Styringen har ikke virket på 5 minutter (Ugyldig tid). Nødregulering: 2 rom er satt til programmets temperatur (dag eller natt etter klokka — uten effektstyring, varmeplan og bortemodus). Elbillader, håndklevarmer og lys er ikke rørt. Appen prøver vanlig styring igjen hvert minutt.';
  assert.deepEqual(homey.varsler, [`Strømstyrer: ${tekst}`]);
  assert.deepEqual(varsler('styring_feiler'), [tekst]);

  // Oversikten, enheten og widgetene sier det samme — ellers ville alt sett normalt ut.
  const bilde = await api.motor({ homey });
  assert.deepEqual([bilde.avvik[0].id, bilde.avvik[0].grad, bilde.avvik[0].tittel], ['styring_feiler', 'kritisk', 'Styringen virker ikke — nødregulering']);
  assert.equal(bilde.avvik[0].tekst, tekst);
  assert.equal(bilde.forklaring, tekst);
  assert.equal(bilde.vakt.nod, true);
  assert.equal((await aktivitet.aktivitet({ homey })).forklaring, tekst);
  const d = await app.motor.diagnose();
  assert.match(d.tekst, /== Avvik ==\n⚠ Styringen virker ikke — nødregulering \(kritisk, siden 14\. jan\., 02:09\)\. Styringen har ikke virket på 5 minutter/);

  // Mens feilen varer: ingen nye meldinger, og en termostat du skrur på selv, får stå.
  homey.skrevet.length = 0;
  homey.enheter.ovn1.capabilitiesObj.target_temperature.value = 23;
  await minutt(40);
  assert.deepEqual(homey.skrevet, [], 'nødreguleringen gjentas, men skriver bare når målet har endret seg');
  assert.equal(homey.varsler.length, 1);
  assert.equal(sp('ovn1'), 23);

  // Programmet skifter til dag kl. 06:00: stua følger med innen et kvarter. Badet står som det sto.
  const tilSeks = Math.round((kal.osloTilUtc(2026, 1, 14, 6, 0) - Date.now()) / MIN);
  await minutt(tilSeks - 1);
  assert.deepEqual(homey.skrevet, []);
  await minutt(16);
  assert.deepEqual(homey.skrevet.map(([id, kap, v]) => [id, kap, v]), [['ovn1', 'target_temperature', 22]]);
  assert.ok(homey.skrevet[0][3] - kal.osloTilUtc(2026, 1, 14, 6, 0) <= 15 * MIN, 'innen et kvarter etter skiftet');
  assert.equal(homey.varsler.length, 1, 'fortsatt bare én melding');

  // Styringen virker igjen: det sies, bildet er som før, og det nødreguleringen skrev blir ikke
  // tatt for noe du har skrudd på selv.
  frisk();
  homey.skrevet.length = 0;
  await minutt();
  assert.equal(app.vakt.nod, false);
  assert.equal(app.vakt.bilde(), null);
  assert.deepEqual(homey.varsler.slice(1), ['Strømstyrer: Styringen virker igjen. Rommene følger varmeplanen som før.']);
  assert.deepEqual(varsler('styring_virker'), ['Styringen virker igjen. Rommene følger varmeplanen som før.']);
  const etter = await api.motor({ homey });
  assert.equal(etter.vakt, undefined);
  assert.ok(!(etter.avvik || []).some((a) => a.id === 'styring_feiler'));
  await minutt(10);
  assert.deepEqual(app.motor.motor.t.overstyringer, {}, 'ingen manuell endring er oppfattet');
  assert.deepEqual(Object.fromEntries(app.motor.bilde.soner.map((p) => [p.key, p.grunn])), { bad: 'Holdes varmt hele døgnet', stue: 'Dag' }, 'rommene følger programmet, ikke en «manuell endring»');
  assert.equal(homey.varsler.length, 2);
});

test('et utfall på fire minutter rører ingenting, og tellingen begynner forfra etter et tick som går bra', async (t) => {
  const { app, homey, minutt, svikt, sp } = await start(t);
  await minutt(2);
  homey.skrevet.length = 0;
  homey.varsler.length = 0;
  let frisk = svikt('Homey svarer ikke');
  await minutt(4);
  assert.equal(app.vakt.feil, 4);
  assert.deepEqual(homey.skrevet, []);
  frisk();
  await minutt();
  assert.equal(app.vakt.feil, 0);
  assert.equal(app.vakt.bilde(), null);
  assert.deepEqual(homey.varsler, [], 'ingen melding om et kort utfall');
  // Nytt utfall: fem minutter må gå på nytt — de fire fra i sted teller ikke med.
  frisk = svikt('Homey svarer ikke');
  await minutt();
  homey.enheter.ovn1.capabilitiesObj.target_temperature.value = 17;      // slik motoren kunne ha etterlatt rommet
  homey.skrevet.length = 0;
  await minutt(4);
  assert.deepEqual(homey.skrevet, []);
  assert.equal(sp('ovn1'), 17);
  await minutt();
  assert.equal(sp('ovn1'), 19);
  assert.equal(homey.varsler.length, 1);
  frisk();
});

test('det du har bedt om, gjelder også i nødreguleringen: en overstyring holdes til den går ut', async (t) => {
  const { app, homey, minutt, svikt, sp } = await start(t);
  await minutt(2);
  app.motor.overstyr('stue', 23.5, 90);
  await minutt(4);
  assert.equal(sp('ovn1'), 23.5);
  homey.enheter.ovn1.capabilitiesObj.target_temperature.value = 17;      // slik motoren kunne ha etterlatt rommet (senket for å holde timen)
  homey.skrevet.length = 0;
  const frisk = svikt();
  await minutt(6);
  assert.deepEqual(homey.skrevet.map(([id, kap, v]) => [id, kap, v]), [['ovn1', 'target_temperature', 23.5]]);
  // Overstyringen går ut etter halvannen time: da gjelder programmet (natt) fra neste runde.
  await minutt(90);
  assert.equal(sp('ovn1'), 19);
  frisk();
});

test('berederen appen hadde slått av, slås på — også i skyggemodus, der rommene ikke røres', async (t) => {
  const { app, homey, minutt, sp, varsler } = await start(t, { motor: { skygge: true } });
  await minutt(2);
  // Appen hadde slått releet av (før skyggemodus ble slått på), og så sluttet styringen å virke.
  homey.enheter.vvb.capabilitiesObj.onoff.value = false;
  app.hus.bereder.m.slo_av_ms = Date.now();
  homey.enheter.ovn1.capabilitiesObj.target_temperature.value = 17;
  homey.skrevet.length = 0;
  homey.varsler.length = 0;
  // Her er det huset (personer, bereder) som feiler, ikke motoren: da går heller ikke berederens egne regler.
  app.hus.tick = async () => { throw new Error('Cannot read properties of undefined'); };
  await minutt(5);
  assert.deepEqual(homey.skrevet, []);
  assert.equal(homey.enheter.vvb.capabilitiesObj.onoff.value, false, 'før: releet ble stående av');
  await minutt();
  assert.deepEqual(homey.skrevet.map(([id, kap, v]) => [id, kap, v]), [['vvb', 'onoff', true]], 'bare berederen: i skyggemodus røres ikke termostatene');
  assert.equal(sp('ovn1'), 17);
  assert.equal(app.hus.bereder.m.slo_av_ms, null, 'ansvaret er sluppet');
  assert.equal(varsler('styring_feiler')[0], 'Styringen har ikke virket på 5 minutter (Cannot read properties of undefined). Appen styrer ikke rommene nå (skyggemodus, eller styringen er slått av), så termostatene er ikke rørt. Berederen, som appen hadde slått av, er slått på. Appen prøver vanlig styring igjen hvert minutt.');
  // Meldingen står selv om berederen ikke trenger noe mer i neste runde.
  await minutt(16);
  assert.match((await api.motor({ homey })).avvik[0].tekst, /Berederen, som appen hadde slått av, er slått på\./);
  assert.deepEqual(homey.skrevet.map(([id]) => id), ['vvb']);
  delete app.hus.tick;
});

test('et relé som ikke lar seg slå på: det sies rett ut, prøves igjen etter to minutter, og sies når det gikk', async (t) => {
  const { app, homey, minutt, varsler } = await start(t);
  await minutt(2);
  homey.enheter.vvb.capabilitiesObj.onoff.value = false;
  app.hus.bereder.m.slo_av_ms = Date.now();
  homey.enheter.vvb.feiler = true;
  homey.enheter.gulv1.feiler = true;
  homey.enheter.ovn1.capabilitiesObj.target_temperature.value = 17;
  homey.enheter.gulv1.capabilitiesObj.target_temperature.value = 7;
  homey.skrevet.length = 0;
  homey.varsler.length = 0;
  // Huset (personer, bereder) feiler: da går heller ikke berederens egne regler.
  app.hus.tick = async () => { throw new Error('Ugyldig tid'); };
  const frisk = () => { delete app.hus.tick; };
  await minutt(6);
  assert.deepEqual(homey.skrevet.map(([id, kap, v]) => [id, kap, v]), [['ovn1', 'target_temperature', 19]]);
  assert.equal(varsler('styring_feiler')[0], 'Styringen har ikke virket på 5 minutter (Ugyldig tid). Nødregulering: ett rom er satt til programmets temperatur (dag eller natt etter klokka — uten effektstyring, varmeplan og bortemodus). Fikk ikke satt: Bad. Appen hadde slått av berederen og fikk ikke slått den på igjen: slå på releet for hånd. Elbillader, håndklevarmer og lys er ikke rørt. Appen prøver vanlig styring igjen hvert minutt.');
  assert.ok(app.hus.bereder.m.slo_av_ms, 'ansvaret står: releet er fortsatt av');
  // Enhetene svarer igjen. Neste forsøk kommer etter to minutter, ikke et kvarter.
  homey.enheter.vvb.feiler = false;
  homey.enheter.gulv1.feiler = false;
  homey.skrevet.length = 0;
  await minutt();
  assert.deepEqual(homey.skrevet, []);
  await minutt();
  assert.deepEqual(homey.skrevet.map(([id, kap, v]) => [id, kap, v]), [['vvb', 'onoff', true], ['gulv1', 'target_temperature', 24]], 'stua, som alt er satt, skrives ikke igjen');
  assert.deepEqual(varsler('styring_feiler').slice(1), ['Styringen virker fortsatt ikke (Ugyldig tid), men nødreguleringen er nå gjennomført. Nødregulering: 2 rom er satt til programmets temperatur (dag eller natt etter klokka — uten effektstyring, varmeplan og bortemodus). Berederen, som appen hadde slått av, er slått på. Elbillader, håndklevarmer og lys er ikke rørt. Appen prøver vanlig styring igjen hvert minutt.']);
  await minutt(30);
  assert.equal(varsler('styring_feiler').length, 2, 'ikke flere meldinger');
  frisk();
});

test('Homeys API svarer ikke i det hele tatt: det sies at nødreguleringen ikke lot seg gjennomføre, og den prøves igjen', async (t) => {
  const { app, homey, minutt, varsler } = await start(t);
  await minutt(2);
  homey.skrevet.length = 0;
  homey.varsler.length = 0;
  homey.apiFeil = new Error('Timeout after 5000ms');
  await minutt(6);
  assert.deepEqual(homey.skrevet, []);
  assert.deepEqual(varsler('styring_feiler'), ['Styringen har ikke virket på 5 minutter (Timeout after 5000ms). Nødreguleringen lot seg heller ikke gjennomføre. Se etter at termostatene og berederen står slik de skal. Appen prøver igjen.']);
  assert.equal((await api.motor({ homey })).avvik[0].grad, 'kritisk');
  // API-et er tilbake: første tick går bra, og styringen tar over uten at nødreguleringen trengs.
  homey.apiFeil = null;
  await minutt();
  assert.equal(app.vakt.nod, false);
  assert.deepEqual(varsler('styring_virker'), ['Styringen virker igjen. Rommene følger varmeplanen som før.']);
  assert.equal((await api.motor({ homey })).vakt, undefined);
});

test('et rom på pause røres ikke før pausen er over', async (t) => {
  const { app, homey, minutt, svikt, sp, varsler } = await start(t);
  await minutt(2);
  app.motor.pause('stue', 30);
  await minutt(2);
  assert.equal(sp('ovn1'), 7, 'pausen setter rommet på luftetemperaturen');
  homey.enheter.gulv1.capabilitiesObj.target_temperature.value = 21;
  homey.skrevet.length = 0;
  homey.varsler.length = 0;
  const frisk = svikt();
  await minutt(6);
  assert.deepEqual(homey.skrevet.map(([id, kap, v]) => [id, kap, v]), [['gulv1', 'target_temperature', 24]]);
  assert.match(varsler('styring_feiler')[0], /Nødregulering: ett rom er satt til programmets temperatur \([^)]*\)\. På pause, og ikke rørt: Stue\. Elbillader/);
  assert.equal(sp('ovn1'), 7);
  // Pausen går ut 30 minutter etter at den ble satt. Da får stua programmets temperatur ved neste runde.
  await minutt(40);
  assert.equal(sp('ovn1'), 19, 'før: uten styring ville rommet blitt stående på 7 °C etter pausen');
  frisk();
});

test('et tick som aldri kommer tilbake fra Homey, stopper ikke styringen for godt', async (t) => {
  const { app, homey, minutt, sp, varsler, ro } = await start(t);
  await minutt(2);
  homey.enheter.ovn1.capabilitiesObj.target_temperature.value = 17;
  homey.skrevet.length = 0;
  homey.varsler.length = 0;
  // Homey svarer aldri på dette ene kallet.
  let slipp;
  let kall = 0;
  homey.hentEnheter = () => { kall += 1; return kall === 1 ? new Promise((ferdig) => { slipp = () => ferdig(homey.enheter); }) : homey.enheter; };
  await minutt();
  assert.equal(app._motorKjorer, true);
  // I ni minutter til venter appen på ticket som henger (før: for alltid).
  await minutt(9);
  assert.equal(kall, 1, 'ingen nye tick oppå det som henger');
  assert.deepEqual(homey.skrevet, []);
  assert.equal(sp('ovn1'), 17);
  // Ti minutter: ticket regnes som tapt. Nødregulering, og så et nytt tick — som går bra.
  await minutt();
  assert.equal(sp('ovn1') !== 17, true);
  assert.equal(homey.skrevet[0][0], 'ovn1');
  assert.equal(homey.skrevet[0][2], 19, 'nødreguleringen kom først');
  assert.deepEqual(varsler('styring_feiler'), ['Styringen har ikke virket på 10 minutter (Homey har ikke svart på ti minutter). Nødregulering: 2 rom er satt til programmets temperatur (dag eller natt etter klokka — uten effektstyring, varmeplan og bortemodus). Elbillader, håndklevarmer og lys er ikke rørt. Appen prøver vanlig styring igjen hvert minutt.']);
  assert.deepEqual(varsler('styring_virker'), ['Styringen virker igjen. Rommene følger varmeplanen som før.']);
  assert.equal(app._motorKjorer, false);
  await minutt(3);
  assert.ok(kall >= 5, 'styringen går hvert minutt igjen');
  // Så svarer Homey omsider på det gamle kallet. Det gamle ticket avbrytes og skriver ingenting.
  homey.skrevet.length = 0;
  const foer = app.motor.bilde;
  slipp();
  await ro();
  assert.deepEqual(homey.skrevet, []);
  assert.equal(app.motor.bilde, foer, 'bildet er det nye tickets');
  assert.equal(app._motorKjorer, false);
  assert.deepEqual(homey.feil, []);
  assert.ok(homey.logg.some((l) => /Et tick som hang, er avbrutt/.test(l)));
  await minutt();
  assert.equal(app.vakt.bilde(), null);
});

test('et tick som er tatt over av et nyere, får ikke slå av eller på releer', async (t) => {
  const { app, homey, minutt } = await start(t);
  await minutt(2);
  const naa = Date.now();
  homey.skrevet.length = 0;
  // Det nyeste ticket startet «nå»; et som regnet for tolv minutter siden, kommer først nå til å skrive.
  assert.equal(await app.hus._bryter(homey.enheter, VVB.bryter, false, 'vvb_gammel', naa - 12 * MIN), false);
  assert.deepEqual(homey.skrevet, []);
  assert.equal(await app.hus._bryter(homey.enheter, VVB.bryter, false, 'vvb_ny', naa), true);
  assert.deepEqual(homey.skrevet.map(([id, kap, v]) => [id, kap, v]), [['vvb', 'onoff', false]]);
});

test('nødreguleringen har en frist: svarer ikke Homey, avbrytes den, og skriver ikke når svaret omsider kommer', async (t) => {
  const { app, homey, minutt, ro } = await start(t);
  await minutt(2);
  homey.enheter.ovn1.capabilitiesObj.target_temperature.value = 17;
  homey.skrevet.length = 0;
  let slipp;
  homey.hentEnheter = () => new Promise((ferdig) => { slipp = () => ferdig(homey.enheter); });
  const gjort = await app.motor.nodregulering(Date.now(), true, 40);
  assert.deepEqual(gjort, { styrer: true, rom: [], feilet: [], pause: [], bereder: 'ingenting', frist: true });
  assert.deepEqual(homey.skrevet, []);
  homey.hentEnheter = null;
  slipp();
  await ro();
  assert.deepEqual(homey.skrevet, [], 'det gamle forsøket skriver ikke etter fristen');
  // Neste forsøk går bra.
  const neste = await app.motor.nodregulering(Date.now(), false, 40);
  assert.deepEqual(neste, { styrer: true, rom: ['Stue', 'Bad'], feilet: [], pause: [], bereder: 'ingenting', frist: false });
  assert.deepEqual(homey.skrevet.map(([id, kap, v]) => [id, kap, v]), [['ovn1', 'target_temperature', 19]], 'badet sto alt på 24 °C');
});

test('svikter bare regnskapet etter at styringen er gjort, er det ikke nødregulering', async (t) => {
  const { app, homey, minutt, sp } = await start(t);
  await minutt(2);
  homey.skrevet.length = 0;
  homey.varsler.length = 0;
  homey.feil.length = 0;
  // Driftstallene (bare observasjon) kaster hvert minutt. Rommene styres like fullt.
  app.motor.drift.tick = () => { throw new Error('driftstall i ulage'); };
  app.motor.overstyr('stue', 20.5, 60);
  await minutt(20);
  assert.equal(sp('ovn1'), 20.5, 'styringen virker: overstyringen er skrevet');
  assert.equal(app.vakt.feil, 0, 'feil i regnskapet teller ikke som at styringen har sviktet');
  assert.equal(app.vakt.bilde(), null);
  assert.deepEqual(homey.varsler, []);
  assert.ok(homey.feil.length >= 20 && homey.feil.every((f) => /Etterarbeidet i ticket feilet: driftstall i ulage/.test(f)), 'feilen står i loggen');
  assert.ok(app.motor.bilde, 'bildet er laget');
});

test('feiler ticket etter at motoren har regnet, står varselet i oversikten hvert minutt — ikke bare når nødreguleringen kjøres', async (t) => {
  const { app, homey, minutt, sp } = await start(t);
  await minutt(2);
  assert.equal(sp('ovn1'), 19);
  homey.skrevet.length = 0;
  // Bil og lys (etter motoren) kaster: motoren regner et nytt bilde hvert minutt, men settpunktene blir aldri skrevet.
  app.hus.etterMotor = async () => { throw new Error('lading i ulage'); };
  app.motor.overstyr('stue', 20.5, 120);
  await minutt(5);
  assert.equal(sp('ovn1'), 19, 'motoren vil ha 20,5 °C, men får ikke skrevet det');
  await minutt();
  assert.equal(sp('ovn1'), 20.5, 'nødreguleringen har satt det du ba om');
  for (let n = 0; n < 5; n++) {
    await minutt();
    const b = await api.motor({ homey });
    assert.equal(b.avvik[0].id, 'styring_feiler', `minutt ${n}: bildet er nytt, og sier fortsatt fra`);
    assert.match(b.forklaring, /^Styringen har ikke virket på 5 minutter \(lading i ulage\)/);
  }
  delete app.hus.etterMotor;
  await minutt();
  assert.ok(!((await api.motor({ homey })).avvik || []).some((a) => a.id === 'styring_feiler'));
});

test('lar ikke berederen seg sjekke, sies det — uten å påstå at appen hadde slått den av', async (t) => {
  const { app, homey, minutt, varsler } = await start(t);
  await minutt(2);
  homey.varsler.length = 0;
  app.hus.tick = async () => { throw new Error('Ugyldig tid'); };
  app.hus.slippVedSvikt = async () => { throw new Error('tilstanden kan ikke leses'); };
  await minutt(6);
  assert.match(varsler('styring_feiler')[0], /Appen fikk ikke sjekket berederen: se etter at releet står på\./);
  assert.doesNotMatch(varsler('styring_feiler')[0], /hadde slått av berederen|som appen hadde slått av/);
  assert.equal(app.vakt.gjort.bereder, 'ukjent');
  delete app.hus.tick;
  delete app.hus.slippVedSvikt;
});
