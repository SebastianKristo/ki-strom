'use strict';

/**
 * Innstillingssiden mot appen: hele skjemaet, uten nettleser.
 *
 * settings/index.html lastes i et etterlignet dokument og snakker med den ekte appen og API-et
 * gjennom en etterlignet Homey, slik test/app.test.js starter appen. Her prøves det som gikk galt
 * i skjemaet: at en lagring uten endringer ikke endrer noe i et fullt oppsatt hus, at ingenting
 * sendes når en henting har sviktet, at en tom eller umulig romtemperatur ikke lagres, at
 * veiviseren starter fra det som er lagret, og at Norgespris lagres per år fra 2027.
 *
 * Det etterlignede dokumentet kan det siden bruker i dag, og ikke mer. Tar siden i bruk noe nytt
 * (en ny slags velger, en egenskap som ikke finnes her), stopper testen med navnet på det som
 * mangler: legg det til i klassen Element under.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');
const Module = require('node:module');
const kal = require('../lib/kalender');
const manifest = require('../app.json');

const kopi = (x) => (x === undefined ? undefined : JSON.parse(JSON.stringify(x)));

// ---------------------------------------------------------------------------
//  Appen mot en etterlignet Homey
// ---------------------------------------------------------------------------
const appfeil = [];
class Grunn { log() {} error(...a) { appfeil.push(a.map((x) => (x && x.stack) || String(x)).join(' ')); } }
const falskHomey = { App: class extends Grunn {}, Driver: class extends Grunn {}, Device: class extends Grunn {} };
const ekteLast = Module._load;
Module._load = function last(navn, ...rest) {
  if (navn === 'homey') return falskHomey;
  if (navn === 'homey-api') return { HomeyAPI: { createAppAPI: async ({ homey }) => homey.falskApi } };
  return ekteLast.call(this, navn, ...rest);
};

// Klokka står stille på tidspunktet testen velger, i appen og i siden.
const ekteNow = Date.now;
let klokke = null;
Date.now = () => (klokke === null ? ekteNow.call(Date) : klokke);
class Klokkedato extends Date {
  constructor(...a) { if (a.length) super(...a); else super(Date.now()); }
  static now() { return Date.now(); }
}

// Ingen nett: spotprisene og værvarselet svares herfra.
const ekteFetch = globalThis.fetch;
const KURVE = [0.62, 0.58, 0.55, 0.54, 0.56, 0.66, 0.92, 1.31, 1.48, 1.36, 1.18, 1.05, 0.98, 0.95, 1.02, 1.22, 1.52, 1.71, 1.58, 1.29, 1.04, 0.88, 0.74, 0.66];
globalThis.fetch = async (url) => {
  const iso = (ms) => new Date(ms).toISOString();
  if (String(url).includes('api.met.no')) {
    const fra = kal.timestart(Date.now());
    return { ok: true, json: async () => ({ properties: { timeseries: Array.from({ length: 60 }, (_, n) => ({ time: iso(fra + n * 3600000), data: { instant: { details: { air_temperature: -6, cloud_area_fraction: 60, wind_speed: 4 } } } })) } }) };
  }
  const m = /prices\/(\d{4})\/(\d{2})-(\d{2})_/.exec(String(url));
  if (!m) return { ok: false };
  const start = kal.osloTilUtc(Number(m[1]), Number(m[2]), Number(m[3]), 0);
  return { ok: true, json: async () => KURVE.map((p, n) => ({ NOK_per_kWh: p, time_start: iso(start + n * 3600000), time_end: iso(start + (n + 1) * 3600000) })) };
};

test.after(() => { Module._load = ekteLast; Date.now = ekteNow; globalThis.fetch = ekteFetch; });

const ROM = [['z2', 'Stue'], ['z3', 'Bad'], ['z4', 'Kjøkken'], ['z5', 'Soverom'], ['z6', 'Gang'], ['z7', 'Kontor'], ['z8', 'Barnerom'], ['z9', 'Vaskerom']];

/** Enhetene i huset: måler, åtte rom med termostat, bereder, håndklevarmer, lader, lys og sensorer. */
function lagEnheter() {
  const skrevet = [];
  const enhet = (id, navn, sone, klasse, kap) => ({
    id, name: navn, zone: sone, class: klasse, available: true, driverId: 'homey:app:no.annen:x',
    capabilities: Object.keys(kap), capabilitiesObj: kap,
    async setCapabilityValue({ capabilityId, value }) { skrevet.push([id, capabilityId, value]); this.capabilitiesObj[capabilityId].value = value; },
    makeCapabilityInstance(k) { return { value: this.capabilitiesObj[k].value, destroy() {} }; },
  });
  const termostat = (id, navn, sone, temp, effekt) => enhet(id, navn, sone, 'thermostat', {
    target_temperature: { value: 21, min: 5, max: 30, step: 0.5, type: 'number', setable: true },
    measure_temperature: { value: temp, type: 'number' }, measure_power: { value: effekt, type: 'number' } });
  const alarm = (verdi) => ({ value: verdi, type: 'boolean', lastUpdated: new Date(Date.now() - 3600000).toISOString() });
  const e = {};
  e.maaler1 = enhet('maaler1', 'Strømmåler HAN', 'z1', 'sensor', { measure_power: { value: 3200, type: 'number' }, meter_power: { value: 54321, type: 'number' }, 'meter_power.exported': { value: 12, type: 'number' } });
  ROM.forEach(([sone, navn], n) => { e[`ovn${n}`] = termostat(`ovn${n}`, `${navn} panelovn`, sone, 20.5 - n * 0.2, n % 2 ? 0 : 600); });
  e.ovnS2 = termostat('ovnS2', 'Stue gulvvarme', 'z2', 21.4, 300);
  e.ute1 = enhet('ute1', 'Utemåler', 'z1', 'sensor', { measure_temperature: { value: -5.5, type: 'number' } });
  e.vind1 = enhet('vind1', 'Vindmåler', 'z1', 'sensor', { measure_wind_strength: { value: 4.2, type: 'number' } });
  e.vvb = enhet('vvb', 'Varmtvannsbereder', 'z3', 'socket', { onoff: { value: true, type: 'boolean', setable: true }, measure_power: { value: 2000, type: 'number' } });
  e.hk = enhet('hk', 'Håndklevarmer', 'z3', 'socket', { onoff: { value: false, type: 'boolean', setable: true } });
  e.plugg = enhet('plugg', 'Stue plugg', 'z2', 'socket', { onoff: { value: true, type: 'boolean', setable: true }, measure_power: { value: 420, type: 'number' } });
  e.lader = enhet('lader', 'Billader', 'z1', 'evcharger', {
    onoff: { value: false, type: 'boolean', setable: true }, target_current: { value: 6, type: 'number', setable: true, min: 6, max: 32 },
    measure_power: { value: 0, type: 'number' }, measure_battery: { value: 55, type: 'number' }, alarm_connected: { value: true, type: 'boolean' } });
  e.bil = enhet('bil', 'Bilen', 'z1', 'car', { measure_battery: { value: 61, type: 'number' } });
  e.lampe = enhet('lampe', 'Ganglampe', 'z6', 'light', { onoff: { value: true, type: 'boolean', setable: true }, dim: { value: 0.9, type: 'number', setable: true } });
  e.bevegelse = enhet('bevegelse', 'Gang bevegelse', 'z6', 'sensor', { alarm_motion: alarm(false) });
  e.badbev = enhet('badbev', 'Bad bevegelse', 'z3', 'sensor', { alarm_motion: alarm(false) });
  e.fukt1 = enhet('fukt1', 'Bad fukt', 'z3', 'sensor', { measure_humidity: { value: 48, type: 'number' } });
  e.vindu = enhet('vindu', 'Stue vindu', 'z2', 'sensor', { alarm_contact: alarm(false) });
  const soner = { z1: { name: 'Hjem' } };
  for (const [sone, navn] of ROM) soner[sone] = { name: navn };
  return { enheter: e, soner, skrevet };
}

/**
 * Et hus der alt som kan stilles, er stilt — også det skjemaet ikke kan vise: enheter som er
 * borte, registre skjemaet ikke foreslår, avtaler for andre år, rom uten temperaturer.
 */
function fulltHus() {
  const rom = (key, navn, n, mer = {}) => ({
    key, navn, type: 'panel', prio: 3, nominell: 1, profil: 'fellesrom', dag: 22, natt: 19, aktiv: true, styrt: true,
    termostater: [`ovn${n}`], termostatnavn: [`${navn} panelovn`], effekt: [{ enhet: `ovn${n}`, kap: 'measure_power' }], temp: { enhet: `ovn${n}`, kap: 'measure_temperature' }, aapning: [], ...mer,
  });
  return {
    innstillinger: {
      nettselskap: 'netera', sikringstrinn: '230v_11_63', boligtype: 'fritidsbolig_fast', prisomraade: 'NO2', harNorgespris: true,
      norgesprisAvtaler: { 2025: 'ikke en dato', 2027: '2027-01-06T12:00', 2031: '2031-02-01' },
      varselTerskelKw: 1.5, energileddDagEksMva: 0.2123, energileddNattEksMva: 0.1512, egneTrinn: '2:155,5:250,10:415',
      startTopper: [5.2, 4.8, 4.1], startMaaned: '2026-12', avgiftssone: null,
      maalerEnhet: 'maaler1', effektKapabilitet: 'measure_power', energiKapabilitet: 'meter_power.exported',
    },
    motor: {
      aktiv: true, skygge: false, planAktiv: false, holdManuelle: true, laerAvJusteringer: false, kapasitetIPlan: false,
      maksTimeKwh: 8, minTimeKwh: 2.5, maalTrinnKw: 7, planOppGrader: 1.5, dagStart: '06:30', nattStart: '22:30',
      ute: { enhet: 'ute1', kap: 'measure_temperature' }, vind: { enhet: 'vind1', kap: 'measure_wind_strength' },
      soner: [
        rom('stue', 'Stue', 0, { dag: 23.5, termostater: ['ovn0', 'ovnS2'], termostatnavn: ['Stue panelovn', 'Stue gulvvarme'], forskyvning: { ovnS2: 1.5 }, temp: { enhet: 'snitt', kap: 'measure_temperature' },
          aapning: [{ enhet: 'vindu', kap: 'alarm_contact' }, { enhet: 'vindu-som-er-borte', kap: 'alarm_contact' }], effektmaalere: [{ enhet: 'plugg', kap: 'measure_power' }] }),
        rom('bad', 'Bad', 1, { type: 'gulv', profil: 'konstant', dag: 24, natt: 24, prio: 2, nominell: 0.6 }),
        rom('kjokken', 'Kjøkken', 2, { profil: 'person:kari', kjoligNatt: false }),
        rom('soverom', 'Soverom', 3, { dag: 19, natt: 16, kjoligNatt: true, temp: { enhet: 'foler-som-er-borte', kap: 'measure_temperature' } }),
        rom('gang', 'Gang', 4, { type: 'gulv', prio: 4, profil: 'sjelden', styrt: false }),
        rom('kontor', 'Kontor', 5, { type: 'varmepumpe', aktiv: false, profil: 'person:noen-som-er-fjernet' }),
        { key: 'barnerom', navn: 'Barnerom', termostater: ['ovn6'], termostatnavn: ['Barnerom panelovn'], effekt: [], temp: null },
        rom('vaskerom', 'Vaskerom', 7, { type: 'vannbaaren', prio: 5 }),
      ],
    },
    hus: {
      personer: [
        { key: 'kari', navn: 'Kari', type: 'voksen', kilde: { type: 'bruker', id: 'u1' }, slett: false },
        { key: 'emil', navn: 'Emil', type: 'barn', kilde: { type: 'variabel', id: 'v1' }, dag: '06:15', natt: '19:30', borteFra: '08:15', borteTil: '14:30' },
        { key: 'ida', navn: 'Ida', type: 'ungdom', kilde: null, natt: '22:30' },
        { key: 'ola', navn: 'Ola', kilde: { type: 'bruker', id: 'bruker-som-er-borte' } },
      ],
      borteAuto: false, borteAutoTimer: 5, borteAutoDager: 'helg', borteAutoTemp: false, borteMinTemp: 10, borteTempPanel: 15.5, borteTempGulv: 17, borteTempBad: 21,
      forvarmHjemkomst: false, hjemkomstUkedag: null, hjemkomstTid: '15:30', vanerStyrer: true,
      varsler: { helg: false, helgDag: 4, helgTid: '16:00', ferie: false, ferieDager: 3, hjemkomst: true },
      vvb: { bryter: { enhet: 'vvb', kap: 'onoff' }, effekt: { enhet: 'vvb', kap: 'measure_power' }, prisstyring: true, folgSpotpris: true, fristSjekk: false,
        vinduStart: '23:00', klarInnen: '06:00', billigsteTimer: 5, nominellKw: 3, borteModus: 'vindu', termostatC: 75, fastMontert: true, utfallSikring: 'auto_paa' },
      hanklevarmer: { bryter: { enhet: 'hk', kap: 'onoff' }, morgenStart: '05:30', morgenSlutt: '07:30', kveldStart: '18:30', kveldSlutt: '21:30',
        naervaer: { enhet: 'badbev', kap: 'alarm_motion' }, fukt: { enhet: 'fukt1', kap: 'measure_humidity' }, etterMin: 60, laerVaner: false },
      lading: { bryter: { enhet: 'lader', kap: 'onoff' }, strom: null, effekt: { enhet: 'lader', kap: 'measure_power' }, soc: { enhet: 'bil', kap: 'measure_battery' },
        tilkoblet: { enhet: 'lader', kap: 'alarm_connected' }, automatikk: false, kunNatt: true, trinn: [6, 10, 16], faser: 3, volt: 400, stoppVed: 90, startUnder: 60, minSoc: 40, fastKw: 7.4,
        nattFra: '23:00', nattTil: '05:00' },
      lys: [
        { key: 'regel_1', navn: 'Gang', type: 'glemt', lys: 'lampe', naervaer: { enhet: 'bevegelse', kap: 'alarm_motion' }, fravaerMin: 7, maksPaMin: 45, aktiv: true, slett: false },
        { key: 'regel_2', navn: 'Natt i gangen', type: 'demp', lys: 'lampe', nattProsent: 15, dagProsent: 70, fra: '22:00', til: '06:30', aktiv: false },
        { key: 'regel_3', navn: 'Lampe som er borte', type: 'glemt', lys: 'lampe-som-er-borte', naervaer: null },
      ],
    },
  };
}

const STIER = ['/innstillinger', '/motorinnstillinger', '/husinnstillinger'];
const FLETTES = ['vvb', 'hanklevarmer', 'lading'];

/** Start appen med dette lageret. Returnerer appen og `kall(metode, sti, body)` som går gjennom api.js. */
async function startApp(lager, naa) {
  klokke = naa;
  const { enheter, soner, skrevet } = lagEnheter();
  const lyttere = [];
  const kort = () => ({ trigger: async () => {}, registerRunListener() {}, registerArgumentAutocompleteListener() {} });
  const homey = {
    lager, skrevet,
    notifications: { createNotification: async () => {} },
    geolocation: { getLatitude: () => 59.91, getLongitude: () => 10.75 },
    settings: {
      get: (k) => lager[k],
      set: (k, v) => { lager[k] = kopi(v); lyttere.forEach((f) => f(k)); },
      unset: (k) => { delete lager[k]; },
      on: (hendelse, f) => lyttere.push(f),
    },
    setInterval: () => 0, setTimeout: () => 0, clearInterval() {}, clearTimeout() {},
    flow: { getTriggerCard: kort, getConditionCard: kort, getActionCard: kort },
    drivers: { getDriver: () => ({ getDevices: () => [] }) },
    falskApi: {
      devices: { getDevices: async () => enheter, getDevice: async ({ id }) => enheter[id] },
      zones: { getZones: async () => soner },
      users: { getUsers: async () => ({ u1: { id: 'u1', name: 'Kari', present: true }, u2: { id: 'u2', name: 'Ola', present: false } }) },
      logic: { getVariables: async () => ({ v1: { id: 'v1', name: 'Gjest hjemme', type: 'boolean', value: false } }) },
    },
    __: (k) => k,
  };
  const KiEnergiApp = require('../app');
  const api = require('../api');
  const app = new KiEnergiApp();
  app.homey = homey;
  app.manifest = manifest;
  homey.app = app;
  await app.onInit();
  await app.regnNaa();
  const ruter = {};
  for (const [navn, r] of Object.entries(manifest.api)) ruter[`${r.method} ${r.path}`] = navn;
  const svikter = new Map();      // «GET /sti» → det som skjer i stedet for et svar: en feil, eller et annet svar
  async function kall(metode, sti, body) {
    const noekkel = `${metode} ${sti}`;
    if (svikter.has(noekkel)) { const s = svikter.get(noekkel); if (s instanceof Error) throw s; return kopi(s); }
    const navn = ruter[noekkel];
    if (!navn) throw new Error(`Ingen rute: ${noekkel}`);
    const svar = await api[navn]({ homey, body: body === undefined || body === null ? {} : kopi(body), query: {}, params: {} });
    return svar === undefined ? null : kopi(svar);
  }
  // Én lagring gjennom API-et først, så standardverdiene ligger i lageret (det gjør de uansett etter første lagring).
  for (const sti of STIER) await kall('PUT', sti, await kall('GET', sti));
  return { app, homey, lager, kall, svikter, enheter };
}

// ---------------------------------------------------------------------------
//  Et etterlignet dokument: det innstillingssiden bruker av nettleseren
// ---------------------------------------------------------------------------
const TOMME = new Set(['br', 'hr', 'img', 'input', 'meta', 'link', 'path', 'rect', 'circle', 'line']);
const TEGN = { amp: '&', lt: '<', gt: '>', quot: '"', nbsp: '\u00a0', '#39': "'" };
const fraHtml = (t) => t.replace(/&(#?[a-zA-Z0-9]+);/g, (alt, navn) => (navn in TEGN ? TEGN[navn] : alt));
const ustottet = (hva) => { throw new Error(`Det etterlignede dokumentet i testen kan ikke ${hva}. Legg det til i test/innstillinger-skjema.test.js.`); };

/** Rens en verdi slik nettleseren gjør for felttypen: det som ikke er gyldig, blir tomt. */
function renset(type, verdi) {
  const v = String(verdi ?? '');
  if (type === 'number') return /^-?(\d+(\.\d+)?|\.\d+)([eE][-+]?\d+)?$/.test(v) ? v : '';
  if (type === 'time') return /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/.test(v) ? v : '';
  if (type === 'date' || type === 'datetime-local') {
    const m = (type === 'date' ? /^(\d{4})-(\d{2})-(\d{2})$/ : /^(\d{4})-(\d{2})-(\d{2})T([01]\d|2[0-3]):[0-5]\d$/).exec(v);
    if (!m) return '';
    const d = new Date(Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])));
    return d.getUTCMonth() === Number(m[2]) - 1 && d.getUTCDate() === Number(m[3]) ? v : '';
  }
  return v;
}

class Tekst {
  constructor(t) { this.tekst = t; this.parentElement = null; }
  get textContent() { return this.tekst; }
}

/** En velger som «#rom details.rom input[type=number], .fane» lest til ledd som kan prøves mot et element. */
function lesVelger(velger) {
  return String(velger).split(',').map((alternativ) => alternativ.trim().split(/\s+/).map((ledd) => {
    const m = /^([a-zA-Z][a-zA-Z0-9]*)?((?:#[\w-]+|\.[\w-]+|\[[\w-]+(?:=(?:"[^"]*"|'[^']*'|[^\]]*))?\])*)$/.exec(ledd);
    if (!m || !ledd) ustottet(`lese velgeren «${velger}»`);
    const krav = { tag: m[1] ? m[1].toUpperCase() : null, id: null, klasser: [], attr: [] };
    for (const del of m[2].matchAll(/#([\w-]+)|\.([\w-]+)|\[([\w-]+)(?:=(?:"([^"]*)"|'([^']*)'|([^\]]*)))?\]/g)) {
      if (del[1]) krav.id = del[1];
      else if (del[2]) krav.klasser.push(del[2]);
      else { const verdi = del[4] ?? del[5] ?? del[6] ?? null; krav.attr.push([del[3], verdi === null ? null : verdi.replace(/\\(.)/g, '$1')]); }
    }
    return krav;
  }));
}
const passer = (e, krav) => (!krav.tag || e.tagName === krav.tag) && (!krav.id || e.id === krav.id)
  && krav.klasser.every((k) => e.classList.contains(k))
  && krav.attr.every(([navn, verdi]) => e.hasAttribute(navn) && (verdi === null || e.getAttribute(navn) === verdi));
/** Passer elementet hele alternativet? Leddene foran det siste må finnes blant forfedrene, i rekkefølge. */
function treffer(e, ledd) {
  if (!passer(e, ledd[ledd.length - 1])) return false;
  let forfar = e.parentElement;
  for (let n = ledd.length - 2; n >= 0; n--) {
    while (forfar && !passer(forfar, ledd[n])) forfar = forfar.parentElement;
    if (!forfar) return false;
    forfar = forfar.parentElement;
  }
  return true;
}

class Element {
  constructor(dok, tag) {
    this.dok = dok; this.tagName = String(tag).toUpperCase(); this.attr = new Map(); this.noder = []; this.parentElement = null;
    this.lyttere = new Map(); this.style = {}; this.skrevet = null; this.krysset = null; this.valgt = undefined; this.scrollTop = 0;
  }

  // --- attributter ---
  getAttribute(n) { return this.attr.has(n) ? this.attr.get(n) : null; }
  setAttribute(n, v) { this.attr.set(n, String(v)); }
  removeAttribute(n) { this.attr.delete(n); }
  hasAttribute(n) { return this.attr.has(n); }
  get id() { return this.getAttribute('id') || ''; }
  set id(v) { this.setAttribute('id', v); }
  get className() { return this.getAttribute('class') || ''; }
  set className(v) { this.setAttribute('class', v); }
  get classList() {
    const e = this;
    const liste = () => e.className.split(/\s+/).filter(Boolean);
    const sett = (l) => { e.className = l.join(' '); };
    return {
      contains: (k) => liste().includes(k),
      add: (...k) => sett([...new Set([...liste(), ...k])]),
      remove: (...k) => sett(liste().filter((x) => !k.includes(x))),
      toggle: (k, paa) => { const har = liste().includes(k); const skal = paa === undefined ? !har : Boolean(paa); sett(skal ? [...new Set([...liste(), k])] : liste().filter((x) => x !== k)); return skal; },
    };
  }
  get dataset() {
    const navn = (n) => `data-${String(n).replace(/[A-Z]/g, (b) => `-${b.toLowerCase()}`)}`;
    return new Proxy({}, {
      get: (_, n) => (typeof n === 'string' && this.attr.has(navn(n)) ? this.attr.get(navn(n)) : undefined),
      set: (_, n, v) => { this.setAttribute(navn(n), v); return true; },
    });
  }

  // --- treet ---
  get children() { return this.noder.filter((n) => n instanceof Element); }
  get nextElementSibling() { const s = this.parentElement ? this.parentElement.children : []; return s[s.indexOf(this) + 1] || null; }
  appendChild(n) { if (n.parentElement) n.remove(); n.parentElement = this; this.noder.push(n); return n; }
  remove() { if (this.parentElement) { this.parentElement.noder = this.parentElement.noder.filter((n) => n !== this); this.parentElement = null; } }
  insertAdjacentElement(hvor, e) {
    if (hvor !== 'afterend') ustottet(`sette inn et element «${hvor}»`);
    if (e.parentElement) e.remove();
    const s = this.parentElement.noder;
    s.splice(s.indexOf(this) + 1, 0, e);
    e.parentElement = this.parentElement;
    return e;
  }
  get textContent() { return this.noder.map((n) => n.textContent).join(''); }
  set textContent(t) { this.noder = []; this.valgt = undefined; if (String(t) !== '') this.appendChild(new Tekst(String(t))); }
  get innerHTML() { return ustottet('lese innerHTML'); }
  set innerHTML(html) { this.noder = []; this.valgt = undefined; lesHtml(this.dok, String(html), this); }
  alle(ut = []) { for (const b of this.children) { ut.push(b); b.alle(ut); } return ut; }
  querySelectorAll(velger) { const alt = lesVelger(velger); return this.alle().filter((e) => alt.some((ledd) => treffer(e, ledd))); }
  querySelector(velger) { return this.querySelectorAll(velger)[0] || null; }
  matches(velger) { return lesVelger(velger).some((ledd) => treffer(this, ledd)); }
  closest(velger) { for (let e = this; e; e = e.parentElement) if (e.matches(velger)) return e; return null; }

  // --- skjemafelt ---
  get type() {
    if (this.tagName === 'INPUT') return (this.getAttribute('type') || 'text').toLowerCase();
    return { SELECT: 'select-one', TEXTAREA: 'textarea', BUTTON: 'submit' }[this.tagName];
  }
  get options() { return this.tagName === 'SELECT' ? this.querySelectorAll('option') : ustottet(`gi options for <${this.tagName.toLowerCase()}>`); }
  add(alternativ) { return this.tagName === 'SELECT' ? this.appendChild(alternativ) : ustottet(`legge et alternativ til <${this.tagName.toLowerCase()}>`); }
  /** Det valgte alternativet i en nedtrekksliste: det som er satt, ellers det som er merket «selected», ellers det første. */
  get valgtAlternativ() {
    const alle = this.options;
    if (this.valgt !== undefined && (this.valgt === null || alle.includes(this.valgt))) return this.valgt;
    return alle.filter((o) => o.hasAttribute('selected')).pop() || alle[0] || null;
  }
  get value() {
    if (this.tagName === 'SELECT') { const o = this.valgtAlternativ; return o ? o.value : ''; }
    if (this.tagName === 'OPTION') return this.attr.has('value') ? this.attr.get('value') : this.textContent.trim().replace(/\s+/g, ' ');
    if (this.tagName === 'TEXTAREA') return this.skrevet !== null ? this.skrevet : this.textContent;
    if (this.tagName === 'INPUT') return this.skrevet !== null ? this.skrevet : this.type === 'checkbox' ? (this.getAttribute('value') ?? 'on') : renset(this.type, this.getAttribute('value'));
    return ustottet(`gi value for <${this.tagName.toLowerCase()}>`);
  }
  set value(v) {
    if (this.tagName === 'SELECT') this.valgt = this.options.find((o) => o.value === String(v)) || null;
    else if (this.tagName === 'INPUT') this.skrevet = renset(this.type, v);
    else if (this.tagName === 'TEXTAREA') this.skrevet = String(v);
    else ustottet(`sette value på <${this.tagName.toLowerCase()}>`);
  }
  get checked() { return this.krysset !== null ? this.krysset : this.hasAttribute('checked'); }
  set checked(v) { this.krysset = Boolean(v); }
  get labels() {
    return this.dok.body.querySelectorAll('label').filter((l) => (l.hasAttribute('for') ? Boolean(this.id) && l.getAttribute('for') === this.id : l.alle().includes(this)));
  }
  get validity() { return { badInput: false, valid: true }; }
  focus() { this.dok.activeElement = this; }
  select() {}
  setSelectionRange() {}
  scrollIntoView() {}
  scrollTo() { this.scrollTop = 0; }
  getBoundingClientRect() { return { top: 0, left: 0, right: 0, bottom: 0, width: 0, height: 0 }; }

  // --- hendelser ---
  addEventListener(type, f) { if (!this.lyttere.has(type)) this.lyttere.set(type, []); this.lyttere.get(type).push(f); }
  /** Send en hendelse fra dette elementet og oppover, til dokumentet. */
  utlos(type) {
    const hend = { type, target: this, currentTarget: null, defaultPrevented: false, stoppet: false, preventDefault() { this.defaultPrevented = true; }, stopPropagation() { this.stoppet = true; } };
    for (let n = this; n && !hend.stoppet; n = n.parentElement) { hend.currentTarget = n; for (const f of [...(n.lyttere.get(type) || [])]) f.call(n, hend); }
    if (!hend.stoppet) { hend.currentTarget = this.dok; for (const f of [...(this.dok.lyttere.get(type) || [])]) f.call(this.dok, hend); }
    return hend;
  }
  /** Et trykk, slik nettleseren gjør det: en avslått knapp gjør ingenting, en avkrysningsboks skifter. */
  click() {
    for (let n = this; n; n = n.parentElement) if ((n.tagName === 'BUTTON' || n.tagName === 'INPUT') && n.disabled) return;
    if (this.tagName === 'INPUT' && this.type === 'checkbox') this.checked = !this.checked;
    this.utlos('click');
    if (this.tagName === 'INPUT' && this.type === 'checkbox') { this.utlos('input'); this.utlos('change'); }
  }
}
// Egenskaper som bare speiler et attributt
for (const navn of ['min', 'max', 'step', 'placeholder', 'title', 'name']) {
  Object.defineProperty(Element.prototype, navn, { get() { return this.getAttribute(navn) ?? ''; }, set(v) { this.setAttribute(navn, v); } });
}
for (const navn of ['disabled', 'open', 'hidden']) {
  Object.defineProperty(Element.prototype, navn, { get() { return this.hasAttribute(navn); }, set(v) { if (v) this.setAttribute(navn, ''); else this.removeAttribute(navn); } });
}

class Dokument {
  constructor() { this.lyttere = new Map(); this.activeElement = null; this.body = new Element(this, 'body'); this.documentElement = { scrollTop: 0, scrollHeight: 0, clientWidth: 390 }; }
  getElementById(id) { return this.body.alle().find((e) => e.id === id) || null; }
  querySelectorAll(velger) { return this.body.querySelectorAll(velger); }
  querySelector(velger) { return this.body.querySelector(velger); }
  createElement(tag) { return new Element(this, tag); }
  addEventListener(type, f) { if (!this.lyttere.has(type)) this.lyttere.set(type, []); this.lyttere.get(type).push(f); }
  execCommand() { return false; }
}

/** Les HTML inn under `forelder`. Alt som åpnes, må lukkes — også i det siden tegner selv. */
function lesHtml(dok, html, forelder) {
  const stabel = [forelder];
  for (const m of html.replace(/<!--[\s\S]*?-->/g, '').matchAll(/<(\/?)([a-zA-Z][a-zA-Z0-9]*)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g)) {
    const [, slutt, tag, attributter, tekst] = m;
    const topp = stabel[stabel.length - 1];
    if (tekst !== undefined) { topp.appendChild(new Tekst(fraHtml(tekst))); continue; }
    if (slutt) {
      assert.equal(tag.toUpperCase(), topp.tagName, `</${tag}> lukker <${topp.tagName.toLowerCase()}> i: ${html.slice(Math.max(0, m.index - 120), m.index + 20)}`);
      stabel.pop();
      continue;
    }
    const e = topp.appendChild(new Element(dok, tag));
    for (const a of attributter.matchAll(/([^\s"'=/]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"']+)))?/g)) e.setAttribute(a[1].toLowerCase(), fraHtml(a[2] ?? a[3] ?? a[4] ?? ''));
    if (!TOMME.has(tag.toLowerCase()) && !/\/\s*$/.test(attributter)) stabel.push(e);
  }
  assert.equal(stabel.length, 1, `<${stabel[stabel.length - 1].tagName.toLowerCase()}> er ikke lukket i: ${html.slice(0, 200)}`);
}

const SIDE = fs.readFileSync(path.join(__dirname, '..', 'settings', 'index.html'), 'utf8');
const SKRIPT = /<script type="text\/javascript">([\s\S]*?)<\/script>/.exec(SIDE)[1];
const KROPP = SIDE.slice(SIDE.indexOf('>', SIDE.indexOf('<body')) + 1, SIDE.indexOf('</body>')).replace(/<script[\s\S]*?<\/script>/g, '');

/**
 * Åpne innstillingssiden mot appen, slik Homey gjør. Returnerer siden med hjelpere:
 * `el(id)`, `sendt` (alt som ikke er GET), `varsler` (Homey.alert), `ro()` venter til alle kall er svart.
 */
async function aapneSiden(b, { lagret = {} } = {}) {
  const dok = new Dokument();
  lesHtml(dok, KROPP, dok.body);
  const s = { dok, sendt: [], hentet: [], varsler: [], spurt: [], sidefeil: [], ute: 0, tidere: [], minne: new Map(Object.entries(lagret)), lastetPaaNytt: 0 };
  s.el = (id) => dok.getElementById(id) || assert.fail(`siden har ikke noe felt med id «${id}»`);
  s.ro = async () => { do { await new Promise(setImmediate); } while (s.ute > 0); await new Promise(setImmediate); };
  const trygt = (f) => (...a) => { try { return f(...a); } catch (e) { s.sidefeil.push(e.stack || String(e)); return undefined; } };
  const Homey = {
    api(metode, sti, body, cb) {
      if (typeof body === 'function') { cb = body; body = null; }
      if (metode === 'GET') s.hentet.push(sti); else s.sendt.push([metode, sti, kopi(body)]);
      s.ute += 1;
      b.kall(metode, sti, body).then((svar) => trygt(cb)(null, svar), (feil) => trygt(cb)(feil)).finally(() => { s.ute -= 1; });
    },
    ready() {},
    alert(t) { s.varsler.push(String(t)); },
    // Brukeren svarer ja, om ikke prøven har satt `s.svarNei`.
    confirm(t, ikon, cb) { s.spurt.push(String(t)); Promise.resolve().then(() => trygt(cb)(null, !s.svarNei)); },
  };
  // Tidsur går ikke av seg selv: siden oppdaterer seg hvert halve minutt, og det skal ikke skje midt i en prøve.
  const tidsur = (f, ms) => { s.tidere.push({ f, ms }); return s.tidere.length; };
  const kontekst = vm.createContext({
    document: dok, console, Date: Klokkedato,
    window: { scrollTo() {}, location: { reload() { s.lastetPaaNytt += 1; } } },
    localStorage: { getItem: (k) => (s.minne.has(k) ? s.minne.get(k) : null), setItem: (k, v) => { s.minne.set(k, String(v)); } },
    navigator: {}, setTimeout: tidsur, setInterval: tidsur, clearTimeout() {}, clearInterval() {},
    CSS: { escape: (t) => String(t).replace(/[^\w-]/g, (tegn) => `\\${tegn}`) },
    // new Option(tekst, verdi)
    Option: function Option(tekst, verdi) { const o = dok.createElement('option'); o.textContent = tekst ?? ''; if (verdi !== undefined) o.setAttribute('value', verdi); return o; },
  });
  vm.runInContext(SKRIPT, kontekst, { filename: 'settings/index.html' });
  vm.runInContext('onHomeyReady', kontekst)(Homey);
  await s.ro();
  // Hjelpere som gjør det en bruker gjør
  s.fane = (navn) => dok.querySelector(`#faner [data-fane="${navn}"]`).click();
  s.trykk = async (id) => { s.el(id).click(); await s.ro(); };
  s.skriv = (felt, verdi) => { felt.value = verdi; felt.utlos('input'); felt.utlos('change'); };
  s.melding = () => s.el('melding').textContent;
  s.rom = (navn) => dok.querySelectorAll('#rom details.rom').find((d) => d.querySelector('summary b').textContent === navn) || assert.fail(`fant ikke rommet ${navn}`);
  return s;
}

/** Forskjellene mellom to verdier, som stier: «soner.0.dag: 22 → 0». */
function forskjeller(foer, etter, sti = '') {
  const lik = (a, c) => { try { assert.deepStrictEqual(a, c); return true; } catch { return false; } };
  if (lik(foer, etter)) return [];
  const obj = (x) => x && typeof x === 'object';
  if (!obj(foer) || !obj(etter) || Array.isArray(foer) !== Array.isArray(etter)) return [`${sti || '(rot)'}: ${JSON.stringify(foer)} → ${JSON.stringify(etter)}`];
  const ut = [];
  for (const k of new Set([...Object.keys(foer), ...Object.keys(etter)])) ut.push(...forskjeller(foer[k], etter[k], sti ? `${sti}.${k}` : k));
  return ut;
}

const hentAlt = async (b) => { const ut = {}; for (const sti of STIER) ut[sti] = await b.kall('GET', sti); return ut; };
const lageret = (b) => kopi({ innstillinger: b.lager.innstillinger, motor: b.lager.motor, hus: b.lager.hus });
const utenFeil = (s) => { assert.deepEqual(s.sidefeil, [], 'siden kastet en feil'); assert.deepEqual(appfeil, [], 'appen logget en feil'); };
test.beforeEach(() => { appfeil.length = 0; });

// ---------------------------------------------------------------------------
//  Lagre uten å røre noe
// ---------------------------------------------------------------------------
for (const [naar, naa] of [['18. desember 2026', kal.osloTilUtc(2026, 12, 18, 8, 0)], ['10. januar 2027', kal.osloTilUtc(2027, 1, 10, 8, 0)]]) {
  test(`fullt oppsatt hus, ${naar}: hent → lagre uten å røre noe → det som sendes er det som ble hentet`, async () => {
    const b = await startApp(fulltHus(), naa);
    const foer = await hentAlt(b);
    const lagerFoer = lageret(b);
    const s = await aapneSiden(b);
    for (const [fane, knapp] of [['strom', 'lagre'], ['varme', 'lagreMotor'], ['hjemme', 'lagreHus'], ['enheter', 'lagreHus2']]) {
      s.fane(fane);
      assert.equal(s.el(knapp).disabled, false, `${knapp} kan trykkes når alt er hentet`);
      await s.trykk(knapp);
      assert.equal(s.melding(), 'Lagret ✓', knapp);
    }
    const sendt = s.sendt.filter(([metode]) => metode === 'PUT');
    assert.deepEqual(sendt.map(([, sti]) => sti), ['/innstillinger', '/motorinnstillinger', '/husinnstillinger', '/husinnstillinger']);
    assert.deepEqual(s.sendt.filter(([metode]) => metode !== 'PUT'), [], 'ingenting annet enn lagringene er sendt');
    const avvik = [];
    for (const [, sti, body] of sendt) {
      for (const [k, verdi] of Object.entries(body)) {
        // Bereder, håndklevarmer og lading flettes inn i det som er lagret: der sendes bare nøklene skjemaet har felt for.
        if (FLETTES.includes(k)) for (const [k2, v2] of Object.entries(verdi)) avvik.push(...forskjeller(foer[sti][k][k2], v2, `PUT ${sti} ${k}.${k2}`));
        else avvik.push(...forskjeller(foer[sti][k], verdi, `PUT ${sti} ${k}`));
      }
    }
    assert.deepEqual(avvik, [], 'det som ble sendt, er det som ble hentet');
    const etter = await hentAlt(b);
    for (const sti of STIER) assert.deepEqual(forskjeller(foer[sti], etter[sti], `GET ${sti}`), []);
    assert.deepEqual(forskjeller(lagerFoer, lageret(b), 'lageret'), []);
    assert.deepEqual(s.varsler, []);
    utenFeil(s);
  });
}

test('det skjemaet ikke kan vise, står urørt etter en lagring: enheter som er borte, avtaler for andre år', async () => {
  const b = await startApp(fulltHus(), kal.osloTilUtc(2027, 1, 10, 8, 0));
  const s = await aapneSiden(b);
  // Det som er lagret, vises — også når enheten ikke finnes lenger.
  const foler = s.rom('Soverom').querySelector('[data-temp]');
  assert.equal(foler.value, 'foler-som-er-borte');
  assert.equal(foler.valgtAlternativ.textContent, 'Valgt føler (finnes ikke lenger)');
  const vindu = s.rom('Stue').querySelectorAll('[data-flervalg="aapning"] input').find((e) => e.value === 'vindu-som-er-borte');
  assert.equal(vindu.checked, true);
  assert.equal(vindu.parentElement.textContent.trim(), 'Lagret valg som ikke finnes nå');
  assert.equal(s.el('m_maalTrinnKw').value, '7');
  // Ett felt endres i hver del, så det er en virkelig lagring.
  s.fane('strom'); s.skriv(s.el('varselTerskelKw'), '2.5'); await s.trykk('lagre');
  s.fane('varme'); s.skriv(s.el('m_maksTimeKwh'), '9'); await s.trykk('lagreMotor');
  s.fane('enheter'); s.skriv(s.el('v_billigsteTimer'), '6'); await s.trykk('lagreHus2');
  assert.equal(s.melding(), 'Lagret ✓');
  const { innstillinger, motor, hus } = b.lager;
  assert.equal(innstillinger.varselTerskelKw, 2.5);
  assert.deepEqual(innstillinger.norgesprisAvtaler, { 2025: 'ikke en dato', 2027: '2027-01-06T12:00', 2031: '2031-02-01' }, 'avtalene står som de var, også klokkeslettet og årene skjemaet ikke viser');
  assert.equal(innstillinger.energiKapabilitet, 'meter_power.exported');
  assert.equal(innstillinger.prisomraade, 'NO2');
  assert.equal(motor.maksTimeKwh, 9);
  assert.equal(motor.maalTrinnKw, 7, 'et effekttrinn skjemaet ikke foreslår, står');
  const stue = motor.soner.find((r) => r.key === 'stue');
  assert.deepEqual(stue.aapning, [{ enhet: 'vindu', kap: 'alarm_contact' }, { enhet: 'vindu-som-er-borte', kap: 'alarm_contact' }]);
  assert.deepEqual(stue.forskyvning, { ovnS2: 1.5 });
  assert.deepEqual(motor.soner.find((r) => r.key === 'soverom').temp, { enhet: 'foler-som-er-borte', kap: 'measure_temperature' });
  assert.deepEqual(Object.keys(motor.soner.find((r) => r.key === 'barnerom')).sort(), ['effekt', 'key', 'navn', 'temp', 'termostater', 'termostatnavn'], 'et rom uten temperaturer får dem ikke av en lagring');
  assert.equal(hus.vvb.billigsteTimer, 6);
  assert.deepEqual(hus.personer.find((p) => p.key === 'ola').kilde, { type: 'bruker', id: 'bruker-som-er-borte' });
  assert.equal(hus.lys.find((r) => r.key === 'regel_3').lys, 'lampe-som-er-borte');
  assert.deepEqual(hus.lading.soc, { enhet: 'bil', kap: 'measure_battery' });
  utenFeil(s);
});

// ---------------------------------------------------------------------------
//  Henting som svikter
// ---------------------------------------------------------------------------
// Hver henting siden gjør ved åpning: stien, knappene som stenges når den svikter, og de som står åpne.
const HENTINGER = [
  ['/innstillinger', ['lagre'], ['lagreMotor', 'lagreHus', 'lagreHus2']],
  ['/nettselskap', ['lagre'], ['lagreMotor', 'lagreHus', 'lagreHus2']],
  ['/enheter', ['lagre'], ['lagreMotor', 'lagreHus', 'lagreHus2']],
  ['/motorinnstillinger', ['lagreMotor'], ['lagre', 'lagreHus', 'lagreHus2']],
  ['/temperatursensorer', ['lagreMotor'], ['lagre', 'lagreHus', 'lagreHus2']],
  ['/alleenheter', ['lagreMotor', 'lagreHus', 'lagreHus2'], ['lagre']],
  ['/husinnstillinger', ['lagreHus', 'lagreHus2'], ['lagre', 'lagreMotor']],
  ['/personkilder', ['lagreHus', 'lagreHus2'], ['lagre', 'lagreMotor']],
  ['/brytere', ['lagreHus', 'lagreHus2'], ['lagre', 'lagreMotor']],
];
for (const [sti, stengt, aapne] of HENTINGER) {
  test(`GET ${sti} svikter: det som bygger på svaret kan ikke lagres, og «Prøv igjen» henter det`, async () => {
    const b = await startApp(fulltHus(), kal.osloTilUtc(2026, 12, 18, 8, 0));
    const lagerFoer = lageret(b);
    b.svikter.set(`GET ${sti}`, new Error('Tidsavbrudd'));
    const s = await aapneSiden(b);
    assert.equal(s.el('hentefeil').classList.contains('skjult'), false, 'feilen vises');
    assert.match(s.el('hentefeiltekst').textContent, /^Fikk ikke hentet .*: Tidsavbrudd/);
    for (const knapp of stengt) assert.equal(s.el(knapp).disabled, true, `${knapp} er stengt`);
    for (const knapp of aapne) assert.equal(s.el(knapp).disabled, false, `${knapp} er åpen`);
    // Trykkes det likevel (også forbi den avslåtte knappen), sendes ingenting for delen som mangler.
    for (const knapp of stengt) { s.el(knapp).disabled = false; await s.trykk(knapp); s.el(knapp).disabled = true; }
    assert.deepEqual(s.sendt, [], 'ingenting er sendt');
    assert.deepEqual(forskjeller(lagerFoer, lageret(b)), []);
    // Homey svarer igjen
    b.svikter.clear();
    await s.trykk('hentIgjen');
    assert.equal(s.el('hentefeil').classList.contains('skjult'), true, 'feilen er borte');
    for (const knapp of [...stengt, ...aapne]) assert.equal(s.el(knapp).disabled, false, `${knapp} er åpen etter ny henting`);
    for (const knapp of ['lagre', 'lagreMotor', 'lagreHus']) await s.trykk(knapp);
    assert.deepEqual(s.sendt.map(([metode, sendtSti]) => `${metode} ${sendtSti}`), ['PUT /innstillinger', 'PUT /motorinnstillinger', 'PUT /husinnstillinger']);
    assert.deepEqual(forskjeller(lagerFoer, lageret(b)), [], 'lagring etter ny henting endrer ingenting');
    utenFeil(s);
  });
}

test('et svar som ikke er innstillinger (tomt, eller noe helt annet) regnes som en henting som sviktet', async () => {
  for (const svar of [null, 'ok', []]) {
    const b = await startApp(fulltHus(), kal.osloTilUtc(2026, 12, 18, 8, 0));
    const lagerFoer = lageret(b);
    b.svikter.set('GET /motorinnstillinger', svar);
    const s = await aapneSiden(b);
    assert.equal(s.el('lagreMotor').disabled, true, `svaret ${JSON.stringify(svar)}`);
    s.el('lagreMotor').disabled = false;
    await s.trykk('lagreMotor');
    assert.deepEqual(s.sendt, []);
    assert.deepEqual(forskjeller(lagerFoer, lageret(b)), []);
    utenFeil(s);
  }
});

test('oversikten: en oppdatering som svikter sier fra, og tallene kommer tilbake når appen svarer igjen', async () => {
  const b = await startApp(fulltHus(), kal.osloTilUtc(2026, 12, 18, 8, 0));
  const s = await aapneSiden(b);
  const IKKE_HENTET = 'Fikk ikke hentet status. Prøver igjen om et halvt minutt.';
  const halvtMinutt = s.tidere.filter((t) => t.ms === 30000);
  assert.equal(halvtMinutt.length, 1, 'siden oppdaterer oversikten hvert halve minutt');
  const oppdater = async () => { halvtMinutt[0].f(); await s.ro(); };
  const vist = () => ({ tillatt: s.el('h_tillatt').textContent, status: s.el('status').textContent, pris: s.el('h_pris').textContent });
  const foer = vist();
  assert.match(foer.tillatt, /^Tillatt effekt nå: /);
  assert.match(foer.status, /Kapasitetstrinn: /);
  assert.match(foer.pris, /øre\/kWh$/);
  // Appen svarer ikke: tallene som ikke lenger stemmer, blir ikke stående som om de var ferske.
  for (const sti of ['/status', '/motor', '/hus', '/prisdag']) b.svikter.set(`GET ${sti}`, new Error('Tidsavbrudd'));
  await oppdater();
  assert.equal(s.el('h_tillatt').textContent, IKKE_HENTET);
  assert.equal(s.el('status').textContent, IKKE_HENTET);
  // Svar som ikke er det siden venter, er også en henting som sviktet — ikke en feil i siden.
  for (const svar of [null, 'ok', {}, []]) {
    for (const sti of ['/status', '/motor', '/hus', '/prisdag']) b.svikter.set(`GET ${sti}`, svar);
    await oppdater();
    assert.equal(s.el('h_tillatt').textContent, IKKE_HENTET, `svaret ${JSON.stringify(svar)}`);
    assert.equal(s.el('status').textContent, IKKE_HENTET, `svaret ${JSON.stringify(svar)}`);
    assert.deepEqual(s.sidefeil, [], `svaret ${JSON.stringify(svar)}`);
  }
  b.svikter.clear();
  await oppdater();
  assert.deepEqual(vist(), foer, 'klokka står stille, så det samme vises igjen');
  assert.deepEqual(s.sendt, []);
  utenFeil(s);
});

// ---------------------------------------------------------------------------
//  Romtemperaturer
// ---------------------------------------------------------------------------
test('en tom eller umulig romtemperatur lagres ikke, og feltet pekes ut', async () => {
  const b = await startApp(fulltHus(), kal.osloTilUtc(2026, 12, 18, 8, 0));
  const lagerFoer = lageret(b);
  const s = await aapneSiden(b);
  s.fane('varme');
  const dag = s.rom('Stue').querySelector('[data-f="dag"]');
  const natt = s.rom('Bad').querySelector('[data-f="natt"]');
  assert.equal(dag.value, '23.5');
  for (const [verdi, hva] of [['', 'tomt felt'], ['0', 'null'], ['4.5', 'under 5'], ['35.5', 'over 35']]) {
    s.skriv(dag, verdi);
    await s.trykk('lagreMotor');
    assert.equal(s.melding(), 'Ikke lagret. Stue – Dag (°C): skriv et tall mellom 5 og 35.', hva);
    assert.equal(dag.classList.contains('ugyldig'), true, hva);
    assert.equal(dag.nextElementSibling.textContent, 'Skriv et tall mellom 5 og 35.');
    assert.equal(s.dok.activeElement, dag, 'markøren står i feltet');
    assert.equal(s.rom('Stue').open, true, 'rommet er åpnet');
  }
  // To felt feil på en gang: det første nevnes, det andre telles.
  s.skriv(natt, '');
  await s.trykk('lagreMotor');
  assert.equal(s.melding(), 'Ikke lagret. Stue – Dag (°C): skriv et tall mellom 5 og 35 (og 1 felt til).');
  assert.deepEqual(s.sendt, [], 'ingenting er sendt');
  assert.deepEqual(forskjeller(lagerFoer, lageret(b)), []);
  // Rettet: grensene selv er gyldige, og komma i lagret tall er punktum i feltet.
  s.skriv(dag, '35');
  s.skriv(natt, '5');
  assert.equal(dag.classList.contains('ugyldig'), false, 'merkingen forsvinner når feltet rettes');
  await s.trykk('lagreMotor');
  assert.equal(s.melding(), 'Lagret ✓');
  const ventet = kopi(lagerFoer);
  ventet.motor.soner[0].dag = 35;
  ventet.motor.soner[1].natt = 5;
  assert.deepEqual(forskjeller(ventet, lageret(b)), [], 'bare de to temperaturene er endret');
  assert.deepEqual(b.homey.skrevet.filter(([, kap, verdi]) => kap === 'target_temperature' && verdi < 5), [], 'ingen termostat er satt under 5 °C');
  utenFeil(s);
});

test('appen retter en temperatur skjemaet ikke fanget, og siden sier hva som ble stående', async () => {
  const b = await startApp(fulltHus(), kal.osloTilUtc(2026, 12, 18, 8, 0));
  const s = await aapneSiden(b);
  s.fane('varme');
  const dag = s.rom('Kjøkken').querySelector('[data-f="dag"]');
  // Et felt som ikke er et tallfelt lenger (en gammel side, en annen klient): verdien går forbi skjemaets kontroll.
  dag.setAttribute('type', 'text');
  dag.removeAttribute('min');
  dag.removeAttribute('max');
  s.skriv(dag, '55');
  await s.trykk('lagreMotor');
  assert.equal(Number(s.sendt[0][2].soner.find((r) => r.key === 'kjokken').dag), 55, 'skjemaet sendte verdien');
  assert.equal(b.lager.motor.soner.find((r) => r.key === 'kjokken').dag, 22, 'appen lagret den ikke');
  assert.equal(s.melding(), 'Lagret, men dagtemperaturen i Kjøkken ble stående på 22 °C.');
  assert.equal(s.rom('Kjøkken').querySelector('[data-f="dag"]').value, '22', 'skjemaet viser det som er lagret');
  assert.deepEqual(s.sidefeil, []);
});

test('en romendring som ikke er lagret, står når «Hjemme og borte» lagres og når rom hentes fra Homey', async () => {
  const b = await startApp(fulltHus(), kal.osloTilUtc(2026, 12, 18, 8, 0));
  const s = await aapneSiden(b);
  s.fane('varme');
  const dag = () => s.rom('Kjøkken').querySelector('[data-f="dag"]');
  assert.equal(dag().value, '22');
  s.skriv(dag(), '20');
  await s.trykk('lagreHus');
  assert.equal(s.melding(), 'Lagret ✓');
  assert.equal(dag().value, '20', 'lagringen av huset tegner ikke rommene på nytt fra det som er lagret');
  await s.trykk('foresla');
  assert.equal(dag().value, '20', 'forslagene fra Homey erstatter ikke det som står i skjemaet');
  assert.deepEqual(s.varsler, []);
  assert.equal(b.lager.motor.soner.find((r) => r.key === 'kjokken').dag, 22, 'ikke lagret ennå');
  await s.trykk('lagreMotor');
  assert.equal(s.melding(), 'Lagret ✓');
  assert.equal(b.lager.motor.soner.find((r) => r.key === 'kjokken').dag, 20);
  utenFeil(s);
});

test('et tømt tallfelt på husfanene lagres ikke som noe annet: feltet pekes ut, og ingenting sendes', async () => {
  const b = await startApp(fulltHus(), kal.osloTilUtc(2026, 12, 18, 8, 0));
  const lagerFoer = lageret(b);
  const s = await aapneSiden(b);
  s.fane('enheter');
  for (const [id, verdi, melding] of [
    ['v_billigsteTimer', '', 'Ikke lagret. Antall billigste timer: skriv et tall mellom 1 og 12.'],
    ['v_billigsteTimer', '40', 'Ikke lagret. Antall billigste timer: skriv et tall mellom 1 og 12.'],
    ['k_etterMin', '', 'Ikke lagret. Stå på etter bruk (minutter): skriv et tall mellom 10 og 360.'],
  ]) {
    const felt = s.el(id);
    const foer = felt.value;
    s.skriv(felt, verdi);
    await s.trykk('lagreHus2');
    assert.equal(s.melding(), melding, `${id} = «${verdi}»`);
    assert.equal(felt.classList.contains('ugyldig'), true, `${id} er pekt ut`);
    s.skriv(felt, foer);
  }
  s.fane('hjemme');
  s.skriv(s.el('h_borteMinTemp'), '');
  await s.trykk('lagreHus');
  assert.equal(s.melding(), 'Ikke lagret. Laveste bortetemperatur (°C): skriv et tall mellom 8 og 20.');
  assert.deepEqual(s.sendt, [], 'ingenting er sendt');
  assert.deepEqual(forskjeller(lagerFoer, lageret(b)), []);
  // Der et tomt felt betyr noe, lagres det som det betyr: «Lad minst til» tomt er 0 (av).
  s.skriv(s.el('h_borteMinTemp'), '10');
  s.fane('enheter');
  s.skriv(s.el('l_minSoc'), '');
  await s.trykk('lagreHus2');
  assert.equal(s.melding(), 'Lagret ✓');
  assert.equal(b.lager.hus.lading.minSoc, 0);
  const ventet = kopi(lagerFoer);
  ventet.hus.lading.minSoc = 0;
  assert.deepEqual(forskjeller(ventet, lageret(b)), [], 'bare det ene feltet er endret');
  utenFeil(s);
});

test('navn fra Homey vises som tekst, aldri som HTML', async () => {
  const b = await startApp(fulltHus(), kal.osloTilUtc(2026, 12, 18, 8, 0));
  const SKUMMELT = '<img src=x onerror="window.kjort=1"> & <b>fet</b>';
  for (const id of ['lampe', 'bevegelse', 'badbev', 'vvb', 'maaler1', 'ute1', 'vindu']) b.enheter[id].name = `${id} ${SKUMMELT}`;
  b.lager.motor.soner.find((r) => r.key === 'kjokken').navn = `Kjøkken ${SKUMMELT}`;
  b.lager.hus.personer[0].navn = `Kari ${SKUMMELT}`;
  b.lager.hus.lys[0].navn = `Gang ${SKUMMELT}`;
  const s = await aapneSiden(b);
  for (const fane of ['oversikt', 'strom', 'varme', 'hjemme', 'enheter']) s.fane(fane);
  await s.ro();
  assert.deepEqual(s.dok.querySelectorAll('img').length, 0, 'ingen <img> er laget av et navn');
  assert.deepEqual(s.dok.querySelectorAll('b').filter((e) => e.textContent === 'fet').length, 0, 'ingen <b> er laget av et navn');
  const valgtekster = s.dok.querySelectorAll('option').map((o) => o.textContent);
  for (const id of ['lampe', 'bevegelse', 'badbev', 'vvb', 'maaler1', 'ute1']) assert.ok(valgtekster.some((t) => t.includes(`${id} ${SKUMMELT}`)), `${id} står i en liste med navnet sitt som tekst`);
  assert.ok(valgtekster.some((t) => t.includes(`Kari ${SKUMMELT}`)), 'personen står som programvalg med navnet sitt som tekst');
  assert.equal(s.rom(`Kjøkken ${SKUMMELT}`).querySelector('summary b').textContent, `Kjøkken ${SKUMMELT}`, 'romnavnet står som tekst i overskriften');
  assert.ok(s.dok.body.textContent.includes(`vindu ${SKUMMELT}`), 'vinduskontakten står med navnet sitt som tekst');
  // Og en lagring uten endringer sender navnene som de var.
  for (const knapp of ['lagreMotor', 'lagreHus']) await s.trykk(knapp);
  assert.equal(b.lager.motor.soner.find((r) => r.key === 'kjokken').navn, `Kjøkken ${SKUMMELT}`);
  assert.equal(b.lager.hus.personer[0].navn, `Kari ${SKUMMELT}`);
  assert.equal(b.lager.hus.lys[0].navn, `Gang ${SKUMMELT}`);
  utenFeil(s);
});

// ---------------------------------------------------------------------------
//  Valg som skal kunne lagres
// ---------------------------------------------------------------------------
test('«Ingen» kan lagres for energiregisteret, og prisområdet kan settes og gå tilbake til automatisk', async () => {
  const b = await startApp(fulltHus(), kal.osloTilUtc(2026, 12, 18, 8, 0));
  const s = await aapneSiden(b);
  s.fane('strom');
  assert.deepEqual(s.el('prisomraade').options.map((o) => o.value), ['', 'NO1', 'NO2', 'NO3', 'NO4', 'NO5']);
  assert.equal(s.el('prisomraade').options[0].textContent, 'Automatisk (fra nettselskapet)');
  assert.equal(s.el('prisomraade').value, 'NO2');
  s.skriv(s.el('energiKapabilitet'), '');
  s.skriv(s.el('prisomraade'), 'NO4');
  await s.trykk('lagre');
  assert.equal(s.melding(), 'Lagret ✓');
  assert.equal(b.lager.innstillinger.energiKapabilitet, null, '«Ingen» er lagret, ikke det første registeret i lista');
  assert.equal(b.lager.innstillinger.prisomraade, 'NO4');
  assert.equal((await b.kall('GET', '/status')).prisomraade, 'NO4');
  assert.equal(s.el('energiKapabilitet').value, '', 'skjemaet viser «Ingen» etter lagring');
  s.skriv(s.el('prisomraade'), '');
  await s.trykk('lagre');
  assert.equal(b.lager.innstillinger.prisomraade, null);
  const eget = (await b.kall('GET', '/nettselskap')).find((n) => n.id === 'netera').prisomraade;
  assert.notEqual(eget, 'NO4');
  assert.equal((await b.kall('GET', '/status')).prisomraade, eget, 'automatisk: nettselskapets eget område');
  utenFeil(s);
});

test('ny installasjon: nettselskapet står tomt til noen har valgt, og lagres ikke som Elvia av seg selv', async () => {
  const b = await startApp({}, kal.osloTilUtc(2026, 12, 18, 8, 0));
  delete b.lager.innstillinger.maalerEnhet;      // slik lageret er før Strøm er lagret første gang
  const s = await aapneSiden(b, { lagret: { ki_veiviser: 'senere' } });
  s.fane('strom');
  assert.equal(s.el('nettselskap').value, '', 'ingenting er valgt');
  assert.equal(s.el('nettselskap').options[0].textContent, 'Velg nettselskap …');
  await s.trykk('lagre');
  assert.equal(s.melding(), 'Ikke lagret. Velg nettselskap først.');
  assert.deepEqual(s.sendt, []);
  s.skriv(s.el('nettselskap'), 'bkk');
  await s.trykk('lagre');
  assert.equal(s.melding(), 'Lagret ✓');
  assert.equal(b.lager.innstillinger.nettselskap, 'bkk');
  utenFeil(s);
});

// ---------------------------------------------------------------------------
//  Veiviseren
// ---------------------------------------------------------------------------
test('veiviseren starter fra det som er lagret nå, og en gjennomgang uten endringer endrer ingenting', async () => {
  const b = await startApp(fulltHus(), kal.osloTilUtc(2027, 1, 10, 8, 0));
  const lagerFoer = lageret(b);
  const s = await aapneSiden(b);
  const neste = async () => { assert.equal(s.el('vv_neste').disabled, false, `kan gå videre fra «${s.el('vv_steg').textContent}»`); await s.trykk('vv_neste'); };
  const gjennom = async () => {
    await s.trykk('aapneVeiviser');
    assert.equal(s.el('veiviser').classList.contains('skjult'), false, 'veiviseren er åpen');
    await neste();                                                    // → måleren
    assert.equal(s.el('vv_maaler').value, 'maaler1');
    assert.equal(s.el('vv_bekreft').checked, true);
    await neste();                                                    // → nettselskapet
    const nett = s.el('vv_nett').value;
    await neste();                                                    // → effektgrensene
    const maal = s.el('vv_maal').value;
    await neste();                                                    // → strømavtalen
    assert.equal(s.el('vv_npfra').value, '2027-01-06', 'avtalen for 2027 vises med datoen som er lagret');
    await neste(); await neste(); await neste();                      // → rom, bereder, se over
    assert.equal(s.el('vv_neste').textContent, 'Lagre oppsettet');
    await neste();
    return { nett, maal };
  };
  // Første gang: det lagrede vises, også effekttrinnet på 7 kW som ikke er et av de faste valgene.
  assert.deepEqual(await gjennom(), { nett: 'netera', maal: '7' });
  assert.equal(s.lastetPaaNytt, 1, 'siden lastes på nytt når oppsettet er lagret');
  assert.deepEqual(forskjeller(lagerFoer, lageret(b)), [], 'ingenting er endret');
  // Innstillingene endres et annet sted (fanene, en annen telefon) mens siden står åpen …
  await b.kall('PUT', '/innstillinger', { nettselskap: 'bkk', sikringstrinn: null });
  await b.kall('PUT', '/motorinnstillinger', { maalTrinnKw: 10, maksTimeKwh: 6 });
  const lagerMellom = lageret(b);
  // … og veiviseren åpnes igjen: den viser det nye, og skriver ikke det gamle tilbake.
  assert.deepEqual(await gjennom(), { nett: 'bkk', maal: '10' });
  assert.deepEqual(forskjeller(lagerMellom, lageret(b)), [], 'det som ble endret i mellomtiden, står');
  assert.equal(b.lager.motor.maksTimeKwh, 6);
  assert.deepEqual(s.varsler, []);
  utenFeil(s);
});

// ---------------------------------------------------------------------------
//  Norgespris fra 2027: en avtale per år
// ---------------------------------------------------------------------------
/** Huset hadde Norgespris i 2026, og har ikke lagt inn noen avtale for 2027. */
function husUtenAvtaleFor2027() {
  const hus = fulltHus();
  hus.innstillinger.norgesprisAvtaler = { 2031: '2031-02-01' };
  return hus;
}
const VARSEL_2027 = 'Norgespris må bestilles på nytt for 2027 (fra 5. januar). Uten avtale for 2027 regner appen strømstøtte fra 1. januar.';

test('Norgespris: i desember 2026 spør Strøm-fanen om avtalen for 2027, og lagrer den med startdato', async () => {
  const b = await startApp(husUtenAvtaleFor2027(), kal.osloTilUtc(2026, 12, 18, 8, 0));
  const s = await aapneSiden(b);
  s.fane('strom');
  const aaret = () => s.dok.querySelector('#npAar [data-npaar="2027"]');
  assert.deepEqual(s.dok.querySelectorAll('#npAar [data-npaar]').map((e) => e.dataset.npaar), ['2027']);
  assert.equal(s.el('npVarsel').classList.contains('skjult'), false, 'varselet vises');
  assert.equal(s.el('npVarselTekst').textContent, VARSEL_2027);
  // Krysset av: datoen foreslås, og varselet blir borte.
  aaret().querySelector('[data-np="bestilt"]').click();
  assert.equal(aaret().querySelector('[data-np="fra"]').value, '2027-01-01', 'bestilt på forhånd gjelder fra 1. januar');
  assert.equal(s.el('npVarsel').classList.contains('skjult'), true);
  // Uten dato lagres det ikke.
  s.skriv(aaret().querySelector('[data-np="fra"]'), '');
  await s.trykk('lagre');
  assert.equal(s.melding(), 'Ikke lagret. Norgespris 2027: velg datoen avtalen gjelder fra.');
  assert.deepEqual(s.sendt, []);
  s.skriv(aaret().querySelector('[data-np="fra"]'), '2027-01-01');
  await s.trykk('lagre');
  assert.equal(s.melding(), 'Lagret ✓');
  const sendt = s.sendt[0][2];
  assert.equal(sendt.harNorgespris, true, '«har Norgespris» gjelder 2026 og sendes som den var');
  assert.deepEqual(sendt.norgesprisAvtaler, { 2027: '2027-01-01', 2031: '2031-02-01' });
  assert.deepEqual(b.lager.innstillinger.norgesprisAvtaler, { 2027: '2027-01-01', 2031: '2031-02-01' });
  // Krysset fjernes: bare det året tas bort.
  aaret().querySelector('[data-np="bestilt"]').click();
  await s.trykk('lagre');
  assert.deepEqual(b.lager.innstillinger.norgesprisAvtaler, { 2031: '2031-02-01' });
  assert.equal(s.el('npVarsel').classList.contains('skjult'), false, 'varselet er tilbake');
  utenFeil(s);
});

test('Norgespris: i januar 2027 lagrer veiviseren avtalen for året, ikke bare «har Norgespris»', async () => {
  const b = await startApp(husUtenAvtaleFor2027(), kal.osloTilUtc(2027, 1, 25, 8, 0));
  assert.equal((await b.kall('GET', '/status')).pris.har_norgespris, false, 'uten avtale for 2027 regner appen spotpris');
  const s = await aapneSiden(b);
  await s.trykk('aapneVeiviser');
  for (let n = 0; n < 4; n++) await s.trykk('vv_neste');                 // → strømavtalen
  assert.match(s.el('vv_innhold').textContent, /Hvilken strømavtale har du\?/);
  assert.equal(s.el('vv_neste').disabled, true, 'hadde Norgespris i 2026 og ingen avtale for 2027: må velge selv');
  assert.ok(s.el('vv_innhold').textContent.includes(VARSEL_2027), 'varselet vises');
  s.dok.querySelector('#vv_innhold [data-np="1"]').click();
  assert.equal(s.el('vv_npfra').value, '2027-01-25', 'etter 20. januar foreslås dagens dato');
  assert.equal(s.el('vv_neste').disabled, false);
  for (let n = 0; n < 4; n++) await s.trykk('vv_neste');                 // … til og med «Lagre oppsettet»
  assert.equal(s.lastetPaaNytt, 1);
  const sendt = s.sendt.find(([, sti]) => sti === '/innstillinger')[2];
  assert.equal(sendt.harNorgespris, true);
  assert.deepEqual(sendt.norgesprisAvtaler, { 2027: '2027-01-25', 2031: '2031-02-01' });
  assert.equal((await b.kall('GET', '/status')).pris.har_norgespris, true, 'appen regner Norgespris fra avtalen');
  utenFeil(s);
});

test('Norgespris: i 2026 sender veiviseren valget som før', async () => {
  const b = await startApp(husUtenAvtaleFor2027(), kal.osloTilUtc(2026, 12, 18, 8, 0));
  const s = await aapneSiden(b);
  await s.trykk('aapneVeiviser');
  for (let n = 0; n < 4; n++) await s.trykk('vv_neste');
  s.dok.querySelector('#vv_innhold [data-np="0"]').click();              // spotpris
  for (let n = 0; n < 4; n++) await s.trykk('vv_neste');
  const sendt = s.sendt.find(([, sti]) => sti === '/innstillinger')[2];
  assert.equal(sendt.harNorgespris, false);
  assert.equal('norgesprisAvtaler' in sendt, false, 'avtalene for senere år røres ikke');
  assert.deepEqual(b.lager.innstillinger.norgesprisAvtaler, { 2031: '2031-02-01' });
  utenFeil(s);
});

test('Norgespris: i 2027 lar veiviseren «har Norgespris» for 2026 stå når du går tilbake til spotpris', async () => {
  // Huset har avtale for 2027 (lagret med klokkeslett) og hadde Norgespris i 2026.
  const b = await startApp(fulltHus(), kal.osloTilUtc(2027, 1, 10, 8, 0));
  const foer = (await b.kall('GET', '/innstillinger')).norgesprisAvtaler;
  assert.equal(foer[2027], '2027-01-06T12:00');
  const s = await aapneSiden(b);
  await s.trykk('aapneVeiviser');
  for (let n = 0; n < 4; n++) await s.trykk('vv_neste');
  assert.equal(s.el('vv_npfra').value, '2027-01-06', 'avtalen som er lagret, vises');
  assert.equal(s.el('vv_neste').disabled, false);
  s.dok.querySelector('#vv_innhold [data-np="0"]').click();              // spotpris
  assert.equal(s.dok.getElementById('vv_npfra'), null, 'datofeltet hører til Norgespris');
  for (let n = 0; n < 4; n++) await s.trykk('vv_neste');
  const sendt = s.sendt.find(([, sti]) => sti === '/innstillinger')[2];
  assert.equal(sendt.harNorgespris, true, '2026 gjøres fortsatt opp med Norgespris');
  const uten2027 = { ...foer };
  delete uten2027[2027];
  assert.deepEqual(sendt.norgesprisAvtaler, uten2027, 'bare avtalen for 2027 tas bort');
  assert.equal((await b.kall('GET', '/status')).pris.har_norgespris, false);
  utenFeil(s);
});

// ---------------------------------------------------------------------------
//  Lading en del av timen, råd og læringsoversikt
// ---------------------------------------------------------------------------
test('«Lad en del av timen» er av til den slås på, lagres med ladingen og kan slås av igjen', async () => {
  const b = await startApp(fulltHus(), kal.osloTilUtc(2026, 12, 18, 8, 0));
  const s = await aapneSiden(b);
  s.fane('enheter');
  assert.equal(s.el('l_delAvTimen').checked, false, 'av til brukeren slår den på');
  assert.equal(b.app.hus.lading.i.delAvTimen, false);
  const foer = kopi(b.lager.hus);
  s.el('l_delAvTimen').click();
  await s.trykk('lagreHus2');
  assert.equal(s.melding(), 'Lagret ✓');
  assert.equal(b.app.hus.lading.i.delAvTimen, true, 'laderen har fått innstillingen');
  const ventet = kopi(foer);
  ventet.lading.delAvTimen = true;
  assert.deepEqual(forskjeller(ventet, kopi(b.lager.hus)), [], 'ingenting annet er endret');
  // Siden viser det som er lagret når den åpnes på nytt, og valget kan slås av igjen.
  const s2 = await aapneSiden(b);
  s2.fane('enheter');
  assert.equal(s2.el('l_delAvTimen').checked, true);
  s2.el('l_delAvTimen').click();
  await s2.trykk('lagreHus2');
  assert.equal(b.lager.hus.lading.delAvTimen, false);
  assert.equal(b.app.hus.lading.i.delAvTimen, false);
  utenFeil(s);
  utenFeil(s2);
});

test('bereder: «Releet har ingen slik sikring» kan velges og lagres, men da flyttes ikke oppvarmingen', async () => {
  const b = await startApp(fulltHus(), kal.osloTilUtc(2026, 12, 18, 8, 0));
  const s = await aapneSiden(b);
  s.fane('enheter');
  const valg = s.el('v_utfallSikring');
  assert.deepEqual(valg.querySelectorAll('option').map((o) => o.getAttribute('value')), ['', 'auto_paa', 'ingen'], 'det går ikke an å «godta» risikoen');
  assert.equal(valg.value, 'auto_paa');
  assert.equal(b.app.hus.bereder.lastflytting().ok, true);
  const foer = kopi(b.lager.hus);
  s.skriv(valg, 'ingen');
  await s.trykk('lagreHus2');
  assert.equal(s.melding(), 'Lagret ✓');
  const ventet = kopi(foer);
  ventet.vvb.utfallSikring = 'ingen';
  assert.deepEqual(forskjeller(ventet, kopi(b.lager.hus)).filter((f) => !/forutsetningerSatt/.test(f)), [], 'ingenting annet er endret');
  assert.equal(b.app.hus.bereder.lastflytting().ok, false, 'appen får ikke slå berederen av');
  // Siden henter husets tilstand på nytt to sekunder etter lagringen: da står grunnen i sjekklista.
  s.tidere.filter((t) => t.ms === 2000).pop().f();
  await s.ro();
  assert.match(s.el('v_punkter').textContent, /Releet har ingen sikring mot at Homey faller ut\. Da flytter ikke appen oppvarmingen/);
  // Et svar lagret av en eldre versjon («godtatt») vises som det det betyr nå.
  b.lager.hus.vvb.utfallSikring = 'godtatt';
  const s2 = await aapneSiden(b);
  s2.fane('enheter');
  assert.equal(s2.el('v_utfallSikring').value, 'ingen');
  assert.equal(b.app.hus.innstillinger().vvb.utfallSikring, 'ingen');
  utenFeil(s);
  utenFeil(s2);
});

const RAAD = () => [
  { id: 'trinn_bil_venter', viktig: true, tittel: 'Bilen får ikke plass til å lade', tekst: 'Bilen har stått under minstenivået i 6 timer denne måneden uten å få lade, fordi timen var full. Skal bilen alltid få lade til minstenivået, kan du sette «Hold snittet under» til 10 kW (165 kr mer i måneden).', forslag: { maalTrinnKw: 10 } },
  { id: 'trinn_absolutt_lav', viktig: false, tittel: 'Den absolutte grensen er lavere enn trinnet tåler', tekst: 'Tåler hovedsikringen det, kan «Absolutt grense per time» økes. Appen kjenner ikke hovedsikringen din, så det må du vurdere selv.', forslag: null },
  { id: 'vane_dagstart', viktig: false, tittel: 'Dagen starter på et annet tidspunkt enn huset våkner', tekst: 'Huset våkner vanligvis kl. 06:15 på hverdager.', forslag: { dagstart: '06:15' } },
  { id: 'trinn_lavere_trinn_mulig', viktig: false, tittel: 'Et lavere trinn ser ut til å være innen rekkevidde', tekst: 'Tømmer du feltet, forsvarer appen det laveste trinnet som kan nås.', forslag: { maalTrinnKw: null } },
  { id: 'trinn_rart', viktig: false, tittel: 'Et forslag appen ikke kan sette', tekst: 'Tallet er ikke et effekttrinn.', forslag: { maalTrinnKw: 'x<b>' } },
];

test('råd vises på oversikten, og «Hold snittet under» endres først når brukeren har bekreftet', async () => {
  const b = await startApp(fulltHus(), kal.osloTilUtc(2026, 12, 18, 8, 0));
  const laering = await b.kall('GET', '/laering');
  b.svikter.set('GET /laering', { ...laering, forslag: RAAD() });
  const s = await aapneSiden(b);
  assert.equal(s.el('raadkort').classList.contains('skjult'), false);
  const bokser = s.el('raadliste').querySelectorAll('.raad');
  assert.deepEqual(bokser.map((x) => x.querySelector('b').textContent), RAAD().map((r) => r.tittel));
  assert.deepEqual(bokser.map((x) => x.querySelector('p').textContent), RAAD().map((r) => r.tekst));
  // Bare råd som peker på «Hold snittet under» med et tall (eller tomt) får en knapp.
  const knapper = () => s.el('raadliste').querySelectorAll('button');
  assert.deepEqual(knapper().map((k) => k.textContent), ['Sett «Hold snittet under» til 10 kW', 'Tøm «Hold snittet under»']);
  assert.deepEqual(s.sendt, [], 'ingenting er sendt av å vise rådene');
  assert.equal(b.lager.motor.maalTrinnKw, 7);
  const motorFoer = kopi(b.lager.motor);

  // Nei: ingenting skjer.
  s.svarNei = true;
  knapper()[0].click();
  await s.ro();
  assert.equal(s.spurt.length, 1);
  assert.match(s.spurt[0], /^Sett «Hold snittet under» til 10 kW\? Det endrer hvilket kapasitetstrinn appen styrer mot\./);
  assert.deepEqual(s.sendt, []);
  assert.deepEqual(b.lager.motor, motorFoer);

  // Ja: bare det ene tallet lagres, og Varme-fanen viser det.
  s.svarNei = false;
  knapper()[0].click();
  await s.ro();
  assert.deepEqual(s.sendt, [['PUT', '/motorinnstillinger', { maalTrinnKw: 10 }]]);
  assert.deepEqual(forskjeller(motorFoer, kopi(b.lager.motor)), ['maalTrinnKw: 7 → 10']);
  assert.equal(s.melding(), 'Lagret ✓');
  assert.equal(s.el('m_maalTrinnKw').value, '10');
  // En lagring av Varme etterpå, uten å røre noe, lar det nye tallet stå.
  s.fane('varme');
  await s.trykk('lagreMotor');
  assert.equal(b.lager.motor.maalTrinnKw, 10);

  // Har brukeren selv begynt å skrive i feltet, står det hen har skrevet — også etter at et råd er tatt i bruk.
  s.skriv(s.el('m_maalTrinnKw'), '15');
  s.fane('oversikt');
  knapper()[1].click();                      // «Tøm …»
  await s.ro();
  assert.equal(b.lager.motor.maalTrinnKw, null);
  assert.equal(s.el('m_maalTrinnKw').value, '15', 'det brukeren har skrevet, er ikke byttet ut');
  utenFeil(s);
});

test('uten råd vises ikke rådkortet, og læringsoversikten viser appens egne setninger som tekst', async () => {
  const b = await startApp(fulltHus(), kal.osloTilUtc(2026, 12, 18, 8, 0));
  const laering = await b.kall('GET', '/laering');
  assert.equal(Array.isArray(laering.forslag), true);
  const s = await aapneSiden(b);
  assert.equal(s.hentet.includes('/laering'), true);
  assert.equal(s.el('raadkort').classList.contains('skjult'), laering.forslag.length === 0);
  // Avsnittene er de appen har noe å si om, i fast rekkefølge, og hver linje er en setning fra svaret.
  const rot = s.el('laeringsoversikt');
  const overskrifter = rot.querySelectorAll('h3').map((h) => h.textContent);
  const linjer = rot.querySelectorAll('li').map((li) => li.textContent);
  assert.equal(overskrifter[0], 'Datagrunnlag');
  assert.deepEqual(linjer.slice(0, laering.datagrunnlag.tekst.length), laering.datagrunnlag.tekst);
  const iSvaret = new Set([...laering.datagrunnlag.tekst, ...laering.prognose.tekst, ...laering.rom.gode.map((r) => r.kort), ...laering.rom.trenger_data.map((r) => r.kort),
    ...laering.bruksmonstre.map((x) => x.tekst), ...laering.vaermonstre.map((x) => x.tekst), ...((laering.drift && laering.drift.tekst) || []), ...laering.paa_vent.map((x) => x.tekst)]);
  assert.equal(linjer.length > 0, true);
  for (const l of linjer) assert.equal(iSvaret.has(l), true, `«${l}» står ikke i svaret fra appen`);
  assert.equal(linjer.length, iSvaret.size, 'alt appen sier, vises');

  // Alle avsnittene, i fast rekkefølge, når appen har noe å si om hvert av dem.
  b.svikter.set('GET /laering', { ...laering, datagrunnlag: { tekst: ['d1', 'd2'] }, prognose: { tekst: ['p1'] },
    rom: { gode: [{ kort: 'g1' }], trenger_data: [{ kort: 't1' }], pause: [{ kort: 'pause1' }] }, bruksmonstre: [{ id: 'a', tekst: 'b1' }], vaermonstre: [{ id: 'b', tekst: 'v1' }],
    drift: { tekst: ['k1'] }, paa_vent: [{ id: 'c', tekst: 'pause1' }], forslag: [] });
  const s4 = await aapneSiden(b);
  assert.deepEqual(s4.el('laeringsoversikt').querySelectorAll('h3').map((h) => h.textContent),
    ['Datagrunnlag', 'Forbruksprognosen', 'Rom med gode modeller', 'Rom som trenger mer data', 'Bruksmønstre', 'Værmønstre', 'Komfort og drift', 'På vent']);
  assert.deepEqual(s4.el('laeringsoversikt').querySelectorAll('li').map((li) => li.textContent), ['d1', 'd2', 'p1', 'g1', 't1', 'b1', 'v1', 'k1', 'pause1']);
  utenFeil(s4);

  // Tekst fra svaret settes inn som tekst, ikke som HTML, og tomme avsnitt tegnes ikke.
  const farlig = '<img src=x onerror="window.__x=1">Stue: 80 % sikker.';
  b.svikter.set('GET /laering', { ...laering, datagrunnlag: { tekst: [] }, prognose: { tekst: [] }, rom: { gode: [{ kort: farlig }], trenger_data: [], pause: [] }, bruksmonstre: [], vaermonstre: [], drift: null, paa_vent: [], forslag: [{ id: 'x', tittel: farlig, tekst: farlig, forslag: null }] });
  const s2 = await aapneSiden(b);
  assert.deepEqual(s2.el('laeringsoversikt').querySelectorAll('h3').map((h) => h.textContent), ['Rom med gode modeller']);
  assert.deepEqual(s2.el('laeringsoversikt').querySelectorAll('li').map((li) => li.textContent), [farlig]);
  assert.equal(s2.dok.querySelectorAll('#laeringsoversikt img, #raadliste img').length, 0);
  assert.equal(s2.el('raadliste').querySelector('b').textContent, farlig);

  // Svikter hentingen, sies det — og en senere oppdatering som svikter, lar det som er vist stå.
  b.svikter.set('GET /laering', new Error('Tidsavbrudd'));
  const s3 = await aapneSiden(b);
  assert.equal(s3.el('laeringsoversikt').textContent, 'Fikk ikke hentet læringsoversikten. Prøver igjen om noen minutter.');
  assert.equal(s3.el('raadkort').classList.contains('skjult'), true);
  const oppdater = s2.tidere.find((t) => t.ms === 5 * 60000);
  assert.ok(oppdater, 'læringsoversikten oppdateres hvert femte minutt');
  oppdater.f();
  await s2.ro();
  assert.deepEqual(s2.el('laeringsoversikt').querySelectorAll('li').map((li) => li.textContent), [farlig], 'det som var vist, står');
  utenFeil(s);
  utenFeil(s2);
  utenFeil(s3);
});

// ---------------------------------------------------------------------------
//  Avvik
// ---------------------------------------------------------------------------
test('avvik vises på oversikten med grad, tekst og siden når — som tekst — og kortet skjules når de er over', async () => {
  const b = await startApp(fulltHus(), kal.osloTilUtc(2026, 12, 18, 8, 0));
  const motor = await b.kall('GET', '/motor');
  assert.deepEqual(motor.avvik, [], 'forutsetning: huset i testen har ingen avvik');
  const s = await aapneSiden(b);
  assert.equal(s.el('avvikkort').classList.contains('skjult'), true, 'uten avvik vises ikke kortet');

  const farlig = '<img src=x onerror="window.__x=1">Stue';
  const avvik = [
    { id: 'ute_mangler', grad: 'varsel', rom: null, tittel: 'Utetemperaturen mangler', tekst: 'Varmeplanen hviler.', siden: new Date(kal.osloTilUtc(2026, 12, 18, 6, 30)).toISOString() },
    { id: 'foler_staar:stue', grad: 'mulig_avvik', rom: 'stue', tittel: `${farlig}: temperaturen har stått stille`, tekst: 'Kan være en føler som henger.', siden: null },
    { id: 'ukjent', grad: 'noe_nytt', rom: null, tittel: 'En grad siden ikke kjenner', tekst: 'Vises som opplysning.' },
    { id: 'tom', grad: 'varsel', tittel: '', tekst: 'Uten tittel tegnes ikke.' },
  ];
  b.svikter.set('GET /motor', { ...motor, avvik });
  const oppdater = async () => { s.tidere.filter((t) => t.ms === 30000)[0].f(); await s.ro(); };
  await oppdater();
  assert.equal(s.el('avvikkort').classList.contains('skjult'), false);
  const bokser = s.el('avvikliste').querySelectorAll('.raad');
  assert.deepEqual(bokser.map((x) => x.querySelector('b').textContent), [
    'Varsel: Utetemperaturen mangler',
    `Mulig avvik: ${farlig}: temperaturen har stått stille`,
    'Til opplysning: En grad siden ikke kjenner',
  ]);
  assert.deepEqual(bokser.map((x) => x.querySelector('p').textContent), [
    'Varmeplanen hviler. Siden 18. des., 06:30.',
    'Kan være en føler som henger.',
    'Vises som opplysning.',
  ]);
  assert.equal(s.dok.querySelectorAll('#avvikliste img').length, 0, 'navn fra Homey settes inn som tekst');

  // En oppdatering som svikter, lar avvikene stå. Når appen svarer uten avvik, skjules kortet.
  b.svikter.set('GET /motor', new Error('Tidsavbrudd'));
  await oppdater();
  assert.equal(s.el('avvikliste').querySelectorAll('.raad').length, 3, 'det som var vist, står');
  b.svikter.clear();
  await oppdater();
  assert.equal(s.el('avvikkort').classList.contains('skjult'), true);
  assert.equal(s.el('avvikliste').querySelectorAll('.raad').length, 0);
  assert.deepEqual(s.sendt, []);
  utenFeil(s);
});
