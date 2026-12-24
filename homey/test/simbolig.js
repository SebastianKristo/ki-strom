'use strict';

/**
 * En simulert bolig som appen kjøres mot, minutt for minutt, gjennom app.js.
 *
 * Boligen har fem rom med hver sin fysikk og termostat, strømmåler med effekt og kWh-register,
 * varmtvannsbereder med tank og egen termostat, elbillader med bil, utemåler, og personer som
 * er hjemme eller borte. Været, værvarselet, strømprisen og resten av husets forbruk er
 * funksjoner av tiden. Alt er deterministisk: samme frø gir samme forløp.
 *
 * Appen vet ingenting om at huset er simulert. Den leser enhetene gjennom det samme API-et som
 * i Homey og skriver settpunkter og releer til dem. Det simulatoren måler etterpå — timens
 * virkelige forbruk, rommenes virkelige temperatur, hver skriving — kommer fra fysikken, ikke
 * fra appens egne tall.
 *
 * Fysikken er forenklet: ett varmelager per rom, en fullblandet tank i berederen. Tallene som
 * kommer ut, sier hvordan styringen oppfører seg mot et slikt hus — ikke hva et virkelig hus
 * ville brukt.
 */

const { mock } = require('node:test');
const { KiEnergiApp, manifest, kal, api } = require('./nodhus');
const { slump } = require('./simhus');
const { solmot } = require('../lib/sol');
const { ferdigLaert } = require('../lib/rommodell');

const MIN = 60000;
const TIME = 3600000;
const LAT = 59.91;
const LON = 10.75;
const kopi = (x) => JSON.parse(JSON.stringify(x));
const iso = (ms) => new Date(ms).toISOString();

/**
 * Rommene. r = °C i timen ovnen løfter rommet, k = andel av forskjellen mot ute som tapes i
 * timen, treghet = timer før varmen når rommet (gulv). Summen av tapene er om lag 100 W per grad:
 * ved −5 °C trenger rommene rundt 2,6 kW i snitt, og med bereder og annet forbruk ligger huset
 * nær, men under, 5 kW i de travleste timene.
 */
const ROM = [
  { key: 'stue', navn: 'Stue', type: 'panel', prio: 2, nominell: 2.0, profil: 'fellesrom', dag: 22, natt: 19, fysikk: { r: 2.6, k: 0.04, kv: 0.0015, sol: { sor: 1.2, vest: 0.5 }, kn: 0.03 }, opplosning: 0.5 },
  { key: 'kjokken', navn: 'Kjøkken', type: 'gulv', prio: 3, nominell: 1.2, profil: 'fellesrom', dag: 21, natt: 19, fysikk: { r: 1.7, k: 0.032, kv: 0.001, sol: { ost: 0.6 }, kn: 0.03, treghet: 0.75 }, opplosning: 0.1 },
  { key: 'soverom', navn: 'Soverom', type: 'panel', prio: 4, nominell: 0.8, profil: 'fellesrom', dag: 19, natt: 16, fysikk: { r: 2.3, k: 0.042, kv: 0.0015, sol: { ost: 0.4 }, kn: 0.02 }, opplosning: 0.5 },
  { key: 'bad', navn: 'Bad', type: 'gulv', prio: 1, nominell: 0.7, profil: 'konstant', dag: 24, natt: 24, fysikk: { r: 1.9, k: 0.035, kn: 0.04, treghet: 0.75 }, opplosning: 0.1 },
  { key: 'gang', navn: 'Gang', type: 'panel', prio: 5, nominell: 1.0, profil: 'fellesrom', dag: 20, natt: 17, fysikk: { r: 2.6, k: 0.05, kv: 0.002, kn: 0.03 }, opplosning: 0.5 },
];

/** Vanlig vintervær rundt `grunn` grader: kaldest om morgenen, litt vind, skiftende skydekke. */
function vintervaer(grunn = -5, { sving = 2.5, vind = 3, sky = 70 } = {}) {
  return (ms) => {
    const t = ms / TIME;
    return {
      ute: grunn + sving * Math.sin((2 * Math.PI * (t - 9)) / 24) + 0.8 * Math.sin((2 * Math.PI * t) / 57),
      vind: Math.max(0, vind + 1.5 * Math.sin((2 * Math.PI * t) / 31)),
      sky: Math.min(100, Math.max(0, sky + 25 * Math.sin((2 * Math.PI * t) / 67))),
    };
  };
}

/** Spotpris i kr/kWh uten mva: billig om natta, dyrest morgen og ettermiddag. */
function dagpris(snitt = 0.9, utslag = 0.5) {
  return (ms) => {
    const time = kal.osloDeler(ms).time;
    const form = time < 6 ? -0.6 : time < 9 ? 0.8 : time < 15 ? 0.1 : time < 20 ? 1.0 : -0.2;
    return Math.round((snitt + utslag * form) * 1000) / 1000;
  };
}

/**
 * Resten av husets forbruk (kW): det appen ikke styrer. Grunnlast, morgen, middag og kveld,
 * med apparater som slår seg av og på.
 */
function husholdning(fro = 1, skala = 1) {
  const tilfeldig = slump(fro);
  let apparat = 0;
  let apparatTil = 0;
  return (ms) => {
    const d = kal.osloDeler(ms);
    const t = d.time + d.minutt / 60;
    let kw = 0.25 + 0.1 * tilfeldig();
    if (t >= 6.25 && t < 8) kw += 0.5;
    if (t >= 16 && t < 22.5) kw += 0.35;
    // Apparater: kaffetrakter, komfyr, oppvaskmaskin — noen minutter om gangen
    if (ms >= apparatTil) {
      apparat = 0;
      const travelt = (t >= 6.5 && t < 8) || (t >= 16 && t < 18.5);
      const sjanse = travelt ? 0.05 : t >= 8 && t < 23 ? 0.02 : 0.003;
      if (tilfeldig() < sjanse) {
        apparat = travelt ? 1.2 + 1.3 * tilfeldig() : 0.6 + 1.0 * tilfeldig();
        apparatTil = ms + (4 + Math.floor(tilfeldig() * 12)) * MIN;
      }
    }
    return (kw + apparat) * skala;
  };
}

class Rom {
  constructor(oppsett, start, tilfeldig) {
    this.o = oppsett;
    this.f = { kv: 0, kn: 0, treghet: 0, d: 0.8, ...oppsett.fysikk, sol: { ost: 0, sor: 0, vest: 0, ...(oppsett.fysikk.sol || {}) } };
    this.T = start;
    this.ueff = 0;
    this.paa = false;
    this.tilfeldig = tilfeldig;
    this.settpunkt = start;           // det termostaten regulerer etter
    this.ventende = [];               // settpunkter som ikke har slått inn ennå: [{ms, verdi}]
    this.aapen = false;               // vindu eller ytterdør
    this.ekstraVarme = 0;             // °C i timen fra noe appen ikke ser (vedovn)
    this.folerFast = null;            // føleren står på denne verdien
    this.folerFeil = null;            // føleren viser denne verdien (termostaten regulerer fortsatt på den)
    this.utenStrom = false;
    this.elementDod = false;
  }

  /** Det føleren i termostaten kjenner. */
  folt() {
    if (this.folerFast !== null) return this.folerFast;
    if (this.folerFeil !== null) return this.folerFeil;
    return this.T;
  }

  /** Det termostaten melder til Homey: avrundet, med litt støy. */
  meldt() {
    if (this.folerFast !== null) return this.folerFast;
    if (this.folerFeil !== null) return this.folerFeil;
    const stoy = (this.tilfeldig() - 0.5) * 0.1;
    return Math.round((this.T + stoy) / this.o.opplosning) * this.o.opplosning;
  }

  /** Ett minutt fra `ms`. Returnerer effekten ovnen trakk (W). */
  steg(ms, vaer, nabo) {
    while (this.ventende.length && this.ventende[0].ms <= ms) this.settpunkt = this.ventende.shift().verdi;
    const f = this.f;
    const folt = this.folt();
    if (folt < this.settpunkt - 0.3) this.paa = true;
    else if (folt > this.settpunkt + 0.3) this.paa = false;
    const u = this.paa && !this.utenStrom && !this.elementDod ? 1 : 0;
    const dt = 1 / 60;
    this.ueff = f.treghet > 0 ? u + (this.ueff - u) * Math.exp(-dt / f.treghet) : u;
    const sol = solmot(ms, LAT, LON, vaer.sky);
    const dT = f.r * this.ueff - (f.k + f.kv * vaer.vind + (this.aapen ? f.d : 0)) * (this.T - vaer.ute)
      + f.sol.ost * sol.ost + f.sol.sor * sol.sor + f.sol.vest * sol.vest
      + (nabo === null ? 0 : f.kn * (nabo - this.T)) + this.ekstraVarme;
    this.T += dT * dt;
    return u * this.o.nominell * 1000;
  }
}

/** Bereder: 200 liter fullblandet tank, 2 kW element, egen termostat som slår inn under 68 og ut ved 75 °C. */
class Tank {
  constructor(valg = {}) {
    this.v = { liter: 200, elementKw: 2.0, inn: 68, ut: 75, tapW: 55, start: 73, ...valg };
    this.T = this.v.start;
    this.varmer = false;
    this.elementDod = false;
    this.kwhPerGrad = (this.v.liter * 1.163) / 1000;
    this.minUnder60 = 0;
    this.lavest = this.T;
  }

  /** Ett minutt. `rele` = om releet er på, `tappKwh` = energien som tappes dette minuttet. */
  steg(rele, tappKwh) {
    if (this.T < this.v.inn) this.varmer = true;
    else if (this.T >= this.v.ut) this.varmer = false;
    const w = rele && this.varmer && !this.elementDod ? this.v.elementKw * 1000 : 0;
    this.T += ((w - this.v.tapW) / 1000 / 60 - tappKwh) / this.kwhPerGrad;
    if (this.T < 60) this.minUnder60 += 1;
    this.lavest = Math.min(this.lavest, this.T);
    return w;
  }
}

/**
 * Bygg boligen og start appen.
 *
 * @param {object} v
 * @param {number} v.start UTC-ms
 * @param {number} [v.fro] frø for alt som er tilfeldig
 * @param {function} [v.vaer] (ms) → {ute, vind, sky}: været slik det faktisk er
 * @param {function|null} [v.varsel] (ms, hentetMs) → {ute, vind, sky}: det MET varsler; null = MET svarer ikke
 * @param {function|null} [v.pris] (ms) → kr/kWh uten mva; null = prisene lar seg ikke hente
 * @param {function} [v.last] (ms) → kW: husets øvrige forbruk
 * @param {function} [v.sol] (ms) → kW: produksjon fra solceller
 * @param {boolean} [v.laert] rommene er lært fra start (standard true)
 * @param {boolean} [v.utemaaler] huset har egen utemåler (standard true)
 * @param {object|false} [v.bereder] tankens tall, eller false for et hus uten styrt bereder
 * @param {object|false} [v.bil] {soc, kwh, tilkoblet} eller false for et hus uten lader
 * @param {number} [v.personer] antall personer som spores (standard 2, alle hjemme)
 * @param {number} [v.forsinkelseMin] så lenge går det før en termostat retter seg etter et nytt settpunkt
 * @param {object} [v.motor] [v.hus] [v.innst] legges oppå standardinnstillingene
 * @param {object} [v.lager] ferdig lager (ved omstart), i stedet for et nytt
 */
async function lagBolig(v) {
  const tilfeldig = slump(v.fro ?? 1);
  const vaer = v.vaer || vintervaer(-5);
  const romoppsett = (v.rom || ROM).map((r) => ({ ...r }));
  const sim = {
    v, vaer, MIN, TIME,
    varsel: v.varsel === undefined ? ((ms) => vaer(ms)) : v.varsel,
    pris: v.pris === undefined ? dagpris() : v.pris,
    last: v.last || husholdning((v.fro ?? 1) + 100),
    sol: v.sol || (() => 0),
    forsinkelseMin: v.forsinkelseMin || 0,
    rom: {}, minutter: [], timer: new Map(), skrevet: [], hendelser: [],
    maaler: { lever: true, utilgjengelig: false, registerHverMin: 1, import: 51234.5, eksport: 120.0, ekstraKw: 0 },
    ekstraLast: 0,                     // kW, legges oppå husets øvrige forbruk (stekeovn, badstue)
    tapping: [[6, 45, 1.5], [7, 20, 1.5], [21, 30, 1.5]],   // [time, minutt, kWh] — dusjer
    utenStrom: false,
  };
  const start0 = v.start;
  const nattVedStart = (() => { const t = kal.osloDeler(start0).time; return t >= 23 || t < 6; })();
  for (const o of romoppsett) sim.rom[o.key] = new Rom(o, v.starttemp ?? (nattVedStart ? o.natt : o.dag), tilfeldig);
  sim.tank = v.bereder === false ? null : new Tank(v.bereder || {});
  sim.bil = v.bil === false ? null : { kwh: 60, soc: 55, tilkoblet: false, ...(v.bil || {}) };

  mock.timers.enable({ apis: ['Date'], now: start0 });

  // ---------------------------------------------------------------- enhetene
  const lyttere = [];
  const kap = (verdi, ekstra = {}) => ({ value: verdi, lastUpdated: iso(Date.now()), ...ekstra });
  const sett = (enhet, id, verdi) => {
    const k = enhet.capabilitiesObj[id];
    const endret = k.value !== verdi;
    k.value = verdi;
    k.lastUpdated = iso(Date.now());
    if (endret) for (const f of (enhet.lytt[id] || [])) f(verdi);
  };
  const enhet = (id, navn, kaps, klasse = 'sensor') => ({
    id, name: navn, zone: 'z1', available: true, class: klasse, driverId: 'homey:app:no.annen:x', feiler: false, lytt: {},
    capabilities: Object.keys(kaps), capabilitiesObj: kaps,
    makeCapabilityInstance(k, f) {
      (this.lytt[k] = this.lytt[k] || []).push(f);
      return { value: this.capabilitiesObj[k].value, destroy: () => { this.lytt[k] = (this.lytt[k] || []).filter((x) => x !== f); } };
    },
    async setCapabilityValue({ capabilityId, value }) {
      if (this.feiler || this.available === false) throw new Error('enheten svarer ikke');
      sim.skrevet.push({ id, kap: capabilityId, verdi: value, ms: Date.now() });
      this.capabilitiesObj[capabilityId].value = value;
      if (this.vedSkriving) this.vedSkriving(capabilityId, value);
    },
  });
  const enheter = {
    maaler: enhet('maaler', 'Strømmåler', { measure_power: kap(800), meter_power: kap(sim.maaler.import), 'meter_power.exported': kap(sim.maaler.eksport) }),
  };
  for (const o of romoppsett) {
    const r = sim.rom[o.key];
    const e = enhet(`t_${o.key}`, `${o.navn} termostat`, {
      target_temperature: { value: r.settpunkt, min: 5, max: 30, step: 0.5 }, measure_temperature: { value: r.meldt() }, measure_power: { value: 0 },
    }, 'thermostat');
    e.vedSkriving = (id, verdi) => { if (id === 'target_temperature') r.ventende.push({ ms: Date.now() + sim.forsinkelseMin * MIN, verdi }); };
    enheter[e.id] = e;
    if (o.vindussensor) enheter[`v_${o.key}`] = enhet(`v_${o.key}`, `${o.navn} vindu`, { alarm_contact: kap(false) });
  }
  if (v.utemaaler !== false) enheter.ute = enhet('ute', 'Utemåler', { measure_temperature: kap(Math.round(vaer(start0).ute * 10) / 10) });
  if (sim.tank) enheter.vvb = enhet('vvb', 'Varmtvannsbereder', { onoff: { value: true }, measure_power: { value: 0 } }, 'socket');
  if (sim.bil) {
    enheter.lader = enhet('lader', 'Elbillader', { onoff: { value: false }, target_current: { value: 6 }, measure_power: { value: 0 } }, 'socket');
    enheter.bil = enhet('bil', 'Bil', { measure_battery: { value: sim.bil.soc }, alarm_connected: { value: sim.bil.tilkoblet } });
  }
  const antallPersoner = v.personer ?? 2;
  for (let n = 0; n < antallPersoner; n++) enheter[`p${n}`] = enhet(`p${n}`, `Person ${n + 1}`, { onoff: { value: true } });
  sim.enheter = enheter;

  // ---------------------------------------------------------------- innstillingene
  const soner = romoppsett.map((o) => ({
    key: o.key, navn: o.navn, type: o.type, prio: o.prio, nominell: o.nominell, profil: o.profil, dag: o.dag, natt: o.natt, aktiv: true, styrt: true,
    termostater: [`t_${o.key}`], effekt: [{ enhet: `t_${o.key}`, kap: 'measure_power' }], temp: { enhet: `t_${o.key}`, kap: 'measure_temperature' },
    ...(o.vindussensor ? { aapning: [{ enhet: `v_${o.key}`, kap: 'alarm_contact' }] } : {}),
  }));
  const lager = v.lager || {
    innstillinger: { nettselskap: 'elvia', maalerEnhet: 'maaler', effektKapabilitet: 'measure_power', energiKapabilitet: 'meter_power', ...(v.innst || {}) },
    motor: { aktiv: true, skygge: false, maalTrinnKw: 5, soner, ...(enheter.ute ? { ute: { enhet: 'ute', kap: 'measure_temperature' } } : {}), ...(v.motor || {}) },
    hus: {
      personer: Array.from({ length: antallPersoner }, (_, n) => ({ key: `p${n}`, navn: `Person ${n + 1}`, type: 'voksen', kilde: { type: 'enhet', id: `p${n}`, kap: 'onoff' } })),
      ...(sim.tank ? { vvb: { bryter: { enhet: 'vvb', kap: 'onoff' }, effekt: { enhet: 'vvb', kap: 'measure_power' }, nominellKw: sim.tank.v.elementKw } } : {}),
      ...(sim.bil ? { lading: {
        bryter: { enhet: 'lader', kap: 'onoff' }, strom: { enhet: 'lader', kap: 'target_current' }, effekt: { enhet: 'lader', kap: 'measure_power' },
        soc: { enhet: 'bil', kap: 'measure_battery' }, tilkoblet: { enhet: 'bil', kap: 'alarm_connected' },
      } } : {}),
      ...(v.hus || {}),
    },
    ...(v.laert === false ? {} : { motor_tilstand: { modeller: { rom: Object.fromEntries(romoppsett.map((o) => [o.key, ferdigLaert({ ...o.fysikk })])) } } }),
  };
  sim.lager = lager;

  // ---------------------------------------------------------------- Homey
  let hentFeil = { met: false, pris: false };
  sim.nett = hentFeil;
  const falskFetch = async (url) => {
    const adresse = String(url);
    if (adresse.includes('api.met.no')) {
      if (!sim.varsel || hentFeil.met) return { ok: false, status: 503, json: async () => ({}) };
      const naa = Date.now();
      const forste = kal.timestart(naa);
      const timeseries = Array.from({ length: 60 }, (_, n) => {
        const ms = forste + n * TIME;
        const p = sim.varsel(ms, naa);
        return { time: iso(ms), data: { instant: { details: { air_temperature: Math.round(p.ute * 10) / 10, wind_speed: Math.round(p.vind * 10) / 10, cloud_area_fraction: Math.round(p.sky) } } } };
      });
      return { ok: true, status: 200, headers: { get: () => null }, json: async () => ({ properties: { timeseries } }) };
    }
    const treff = adresse.match(/prices\/(\d{4})\/(\d{2})-(\d{2})_/);
    if (treff) {
      if (!sim.pris || hentFeil.pris) return { ok: false, status: 404, json: async () => ({}) };
      const [aar, mnd, dag] = treff.slice(1).map(Number);
      const fra = kal.osloTilUtc(aar, mnd, dag, 0);
      const til = kal.osloTilUtc(aar, mnd, dag + 1, 0);
      const rader = [];
      for (let ms = fra; ms < til; ms += TIME) rader.push({ NOK_per_kWh: sim.pris(ms), time_start: iso(ms), time_end: iso(ms + TIME) });
      return { ok: true, status: 200, json: async () => rader };
    }
    return { ok: false, status: 404, json: async () => ({}) };
  };
  const ekteFetch = globalThis.fetch;
  globalThis.fetch = falskFetch;

  const lagHomey = () => {
    const homey = {
      enheter, lager, feil: [], logg: [], varsler: [], utlost: [], apiFeil: null, henger: false,
      notifications: { createNotification: async (x) => { homey.varsler.push({ ms: Date.now(), tekst: x.excerpt }); } },
      geolocation: { getLatitude: () => LAT, getLongitude: () => LON },
      settings: {
        get: (k) => lager[k],
        set: (k, verdi) => { lager[k] = kopi(verdi); sim.lagringer[k] = (sim.lagringer[k] || 0) + 1; lyttere.forEach((f) => f(k)); },
        on: (hendelse, f) => lyttere.push(f),
      },
      setInterval: () => 0,
      flow: {
        getTriggerCard: (id) => ({ trigger: async (tokens) => { homey.utlost.push({ id, ms: Date.now(), ...tokens }); } }),
        getConditionCard: () => ({ registerRunListener: () => {} }),
        getActionCard: () => ({ registerRunListener: () => {}, registerArgumentAutocompleteListener: () => {} }),
      },
      drivers: { getDriver: () => ({ getDevices: () => [] }) },
      falskApi: {
        devices: {
          getDevices: async () => { if (homey.apiFeil) throw homey.apiFeil; if (homey.henger) return new Promise(() => {}); return enheter; },
          getDevice: async ({ id } = {}) => { if (homey.apiFeil) throw homey.apiFeil; if (homey.henger) return new Promise(() => {}); return enheter[id]; },
        },
        zones: { getZones: async () => ({ z1: { name: 'Hus' } }) },
        users: { getUsers: async () => ({}) },
        logic: { getVariables: async () => ({}) },
      },
      __: (k) => k,
    };
    return homey;
  };
  sim.lagringer = {};

  const ro = async (runder = 6) => { for (let n = 0; n < runder; n++) await new Promise((r) => setImmediate(r)); };
  sim.ro = ro;

  /** Start (eller start på nytt) appen på det som ligger i lageret. */
  sim.startApp = async () => {
    lyttere.length = 0;
    for (const e of Object.values(enheter)) e.lytt = {};
    const homey = lagHomey();
    const app = new KiEnergiApp();
    app.homey = homey;
    app.manifest = manifest;
    homey.app = app;
    sim.app = app;
    sim.homey = homey;
    // Motorens tick ventes ikke på i app._tick. Her tas løftet vare på, så simulatoren vet når
    // appen er ferdig med minuttet før fysikken går videre.
    const ekte = app._motorTick.bind(app);
    app._motorTick = (...a) => { sim._motor = ekte(...a); return sim._motor; };
    await app.onInit();
    if (sim._motor) await Promise.race([sim._motor.catch(() => {}), ro(40)]);
    await ro();
    sim.sisteJobb = { lagre: Date.now(), vaer: Date.now(), spot: Date.now() };
  };

  // ---------------------------------------------------------------- fysikken
  const publiser = (ms, w) => {
    for (const o of romoppsett) {
      const r = sim.rom[o.key];
      const e = enheter[`t_${o.key}`];
      if (e.available === false) continue;
      e.capabilitiesObj.measure_temperature.value = r.meldt();
      e.capabilitiesObj.measure_power.value = w.rom[o.key];
      if (enheter[`v_${o.key}`]) sett(enheter[`v_${o.key}`], 'alarm_contact', r.aapen);
    }
    if (enheter.ute && enheter.ute.available !== false && !sim.utemaalerFast) sett(enheter.ute, 'measure_temperature', sim.utemaalerFeil ?? Math.round(vaer(ms).ute * 10) / 10);
    if (enheter.vvb && enheter.vvb.available !== false) enheter.vvb.capabilitiesObj.measure_power.value = w.bereder;
    if (sim.bil) {
      enheter.lader.capabilitiesObj.measure_power.value = w.bil;
      enheter.bil.capabilitiesObj.measure_battery.value = Math.round(sim.bil.soc);
      enheter.bil.capabilitiesObj.alarm_connected.value = sim.bil.tilkoblet;
    }
    const m = sim.maaler;
    enheter.maaler.available = !m.utilgjengelig;
    if (m.lever && !m.utilgjengelig) {
      sett(enheter.maaler, 'measure_power', Math.round(w.netto));
      const d = kal.osloDeler(ms);
      if (m.registerHverMin <= 1 || d.minutt % m.registerHverMin === 0) {
        sett(enheter.maaler, 'meter_power', Math.round(m.import * 1000) / 1000);
        sett(enheter.maaler, 'meter_power.exported', Math.round(m.eksport * 1000) / 1000);
      }
    }
  };

  /** Fysikken ett minutt fram fra `ms`. Returnerer effektene (W). */
  const fysikk = (ms) => {
    const vr = vaer(ms);
    const temper = Object.values(sim.rom).map((r) => r.T);
    const w = { rom: {}, bereder: 0, bil: 0, annet: 0, sol: 0 };
    let sum = 0;
    for (const o of romoppsett) {
      const r = sim.rom[o.key];
      r.utenStrom = sim.utenStrom;
      const nabo = (temper.reduce((a, b) => a + b, 0) - r.T) / Math.max(1, temper.length - 1);
      w.rom[o.key] = r.steg(ms, vr, nabo);
      sum += w.rom[o.key];
    }
    if (sim.tank) {
      const d = kal.osloDeler(ms);
      const tapp = sim.tapping.filter(([t, m]) => t === d.time && m === d.minutt).reduce((a, x) => a + x[2], 0);
      const rele = enheter.vvb.capabilitiesObj.onoff.value === true && !sim.utenStrom;
      w.bereder = sim.tank.steg(rele, tapp);
      sum += w.bereder;
    }
    if (sim.bil) {
      const lader = enheter.lader.capabilitiesObj;
      const paa = lader.onoff.value === true && sim.bil.tilkoblet && sim.bil.soc < 100 && !sim.utenStrom;
      w.bil = paa ? Number(lader.target_current.value) * 230 : 0;
      sim.bil.soc = Math.min(100, sim.bil.soc + (w.bil / 1000 / 60 / sim.bil.kwh) * 100);
      sum += w.bil;
    }
    w.annet = sim.utenStrom ? 0 : (sim.last(ms) + sim.ekstraLast) * 1000;
    w.sol = sim.utenStrom ? 0 : sim.sol(ms) * 1000;
    w.netto = sum + w.annet - w.sol;
    const kwh = w.netto / 1000 / 60;
    if (kwh >= 0) sim.maaler.import += kwh; else sim.maaler.eksport -= kwh;
    const time = kal.timestart(ms);
    const t = sim.timer.get(time) || { ms: time, kwh: 0, eksport: 0, grense: null, minutter: 0 };
    t.kwh += Math.max(0, kwh);
    t.eksport += Math.max(0, -kwh);
    t.minutter += 1;
    sim.timer.set(time, t);
    return w;
  };

  /** Ett minutt: fysikken, enhetene, og så appens tick. */
  sim.minutt = async () => {
    const fra = Date.now();
    const w = fysikk(fra);
    const naa = fra + MIN;
    mock.timers.setTime(naa);
    publiser(naa, w);
    const app = sim.app;
    if (app && !sim.utenStrom) {
      const j = sim.sisteJobb;
      if (naa - j.spot >= 30 * MIN) { j.spot = naa; await app._hentSpot().catch((e) => app.error('Spotpris:', e.message)); }
      if (naa - j.vaer >= 20 * MIN) { j.vaer = naa; await app.motor.hentVaer(naa).catch((e) => app.error('Værvarsel:', e.message)); }
      sim._motor = null;
      await app._tick();
      if (sim._motor) await Promise.race([sim._motor.catch(() => {}), ro(30)]);
      await ro(3);
      if (naa - j.lagre >= 5 * MIN) { j.lagre = naa; app._lagre(); }
    }
    // Det som skjedde: fysikkens tall, og det appen sa i samme minutt.
    const b = app && !sim.utenStrom ? app.motor.bilde : null;
    if (b && Array.isArray(b.hendelser)) for (const h of b.hendelser) sim.hendelser.push({ ms: naa, ...h });
    const rad = { ms: naa, forv: b ? b.forventet_time_kwh : null, forbrukt: b && b.budsjett ? b.budsjett.forbrukt : null, usikker: b && b.budsjett ? Boolean(b.budsjett.usikker) : null, kw: w.netto / 1000, annet: w.annet / 1000, bereder: w.bereder / 1000, bil: w.bil / 1000, ute: vaer(naa).ute, rom: {}, status: b ? b.status : null, grense: b && b.budsjett ? b.budsjett.grense : null };
    for (const o of romoppsett) {
      const r = sim.rom[o.key];
      const p = b ? (b.soner || []).find((x) => x.key === o.key) : null;
      rad.rom[o.key] = { T: r.T, sp: enheter[`t_${o.key}`].capabilitiesObj.target_temperature.value, paa: r.paa, krav: p ? p.krav : null, mal: p ? p.mal : null, handling: p ? p.handling : null, grunn: p ? p.grunn : null };
    }
    if (sim.tank) rad.tank = sim.tank.T;
    sim.minutter.push(rad);
    // Grensen som gjaldt i timen: den appen holdt ved timens første tick.
    const tn = sim.timer.get(kal.timestart(naa - 1));
    if (tn && tn.grense === null && rad.grense !== null) tn.grense = rad.grense;
    return rad;
  };

  /** Kjør `antall` minutter. `hvert(sim, rad)` kalles etter hvert minutt. */
  sim.kjor = async (antall, hvert = null) => {
    for (let n = 0; n < antall; n++) {
      const rad = await sim.minutt();
      if (hvert) await hvert(sim, rad);
    }
  };
  /** Kjør fram til et klokkeslett (UTC-ms). */
  sim.til = async (ms, hvert = null) => { while (Date.now() < ms) { const rad = await sim.minutt(); if (hvert) await hvert(sim, rad); } };

  /** Appen stopper brått og startes på nytt (krasj, eller Homey startes om) etter `nedeMin` minutter. */
  sim.omstart = async ({ nedeMin = 0, ryddig = false } = {}) => {
    if (ryddig) await sim.app.onUninit();
    sim.app = null;
    for (let n = 0; n < nedeMin; n++) await sim.minutt();
    await sim.startApp();
  };

  /** Strømmen går i `minutter`, og kommer tilbake. Homey og alle enhetene er uten strøm imens. */
  sim.strombrudd = async (minutter) => {
    sim.app = null;
    sim.utenStrom = true;
    sim.maaler.lever = false;
    for (let n = 0; n < minutter; n++) await sim.minutt();
    sim.utenStrom = false;
    sim.maaler.lever = true;
    if (sim.bil) enheter.lader.capabilitiesObj.onoff.value = false;
    await sim.startApp();
  };

  /** Skru på en termostat for hånd (ikke gjennom appen). */
  sim.skru = (key, verdi) => {
    enheter[`t_${key}`].capabilitiesObj.target_temperature.value = verdi;
    sim.rom[key].ventende.push({ ms: Date.now(), verdi });
  };
  sim.settHjemme = (hjemme, hvem = null) => {
    for (let n = 0; n < antallPersoner; n++) if (hvem === null || hvem === n) sett(enheter[`p${n}`], 'onoff', hjemme);
  };
  sim.bilde = () => sim.app.motor.bilde;
  sim.api = api;
  sim.varslerAv = (type) => sim.homey.utlost.filter((u) => u.id === 'varsel' && (!type || u.type === type));
  /** Hendelser av en type (motorens egne), og avvik med en id. */
  sim.hendt = (type, id = null) => sim.hendelser.filter((h) => h.type === type && (id === null || h.id === id));
  /** Timen som begynte ved `ms`: {kwh, grense} slik det faktisk gikk. */
  sim.time = (ms) => sim.timer.get(kal.timestart(ms)) || null;

  /**
   * Hva som faktisk skjedde fra `fra` (UTC-ms): komfort, timene mot grensen og skrivingene.
   *
   *   under_snitt   °C: hvor langt rommene i snitt lå under kravet (0 når de var over)
   *   under_gradmin gradminutter under kravet, summert over rommene
   *   under_maks    °C: det verste øyeblikket i noe rom
   *   over_maks     °C: det meste noe rom lå over kravet
   *   hoyeste_time  kWh fra nettet i den høyeste hele klokketimen
   *   timer_over    hele klokketimer som endte over grensen appen holdt
   *   skrivinger    settpunkter appen skrev
   *   vipp          skrivinger som tok tilbake den forrige innen to minutter
   */
  sim.maal = (fra = start0, til = Infinity) => {
    const rader = sim.minutter.filter((r) => r.ms > fra && r.ms <= til);
    let gradmin = 0; let antall = 0; let underMaks = 0; let overMaks = 0;
    const perRom = {};
    for (const r of rader) {
      for (const [key, x] of Object.entries(r.rom)) {
        if (x.krav === null) continue;
        const under = Math.max(0, x.krav - x.T);
        gradmin += under; antall += 1;
        underMaks = Math.max(underMaks, under);
        overMaks = Math.max(overMaks, x.T - x.krav);
        const p = perRom[key] = perRom[key] || { gradmin: 0, n: 0, under_maks: 0 };
        p.gradmin += under; p.n += 1; p.under_maks = Math.max(p.under_maks, under);
      }
    }
    const timer = [...sim.timer.values()].filter((t) => t.ms >= fra && t.ms + TIME <= Math.min(til, Date.now()) && t.minutter === 60);
    const skrivinger = sim.skrevet.filter((s) => s.kap === 'target_temperature' && s.ms > fra && s.ms <= til);
    let vipp = 0;
    const sist = {};
    for (const s of skrivinger) {
      const f = sist[s.id];
      if (f && f.forrige !== undefined && s.verdi === f.forrige && s.ms - f.ms <= 2 * MIN) vipp += 1;
      sist[s.id] = { forrige: f ? f.verdi : undefined, verdi: s.verdi, ms: s.ms };
    }
    const rund = (x, n = 2) => Math.round(x * 10 ** n) / 10 ** n;
    return {
      minutter: rader.length,
      under_snitt: antall ? rund(gradmin / antall) : 0,
      under_gradmin: rund(gradmin, 0),
      under_maks: rund(underMaks),
      over_maks: rund(overMaks),
      rom: Object.fromEntries(Object.entries(perRom).map(([k, p]) => [k, { under_snitt: rund(p.gradmin / p.n), under_maks: rund(p.under_maks) }])),
      hoyeste_time: timer.length ? rund(Math.max(...timer.map((t) => t.kwh))) : null,
      timer: timer.length,
      timer_over: timer.filter((t) => t.grense !== null && t.kwh > t.grense + 0.005).length,
      over_grensen: timer.filter((t) => t.grense !== null && t.kwh > t.grense + 0.005).map((t) => ({ kl: iso(t.ms), kwh: rund(t.kwh), grense: t.grense })),
      kwh: rund(timer.reduce((a, t) => a + t.kwh, 0)),
      skrivinger: skrivinger.length,
      vipp,
      feil: sim.homey ? sim.homey.feil.length : 0,
    };
  };

  /** Rydd opp: klokka og fetch settes tilbake. */
  sim.steng = () => { mock.timers.reset(); globalThis.fetch = ekteFetch; };

  await sim.startApp();
  return sim;
}

module.exports = { lagBolig, ROM, vintervaer, dagpris, husholdning, MIN, TIME, kal };
