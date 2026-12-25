'use strict';

const { Motor, STANDARD } = require('../lib/motor');
const { Vaer, hent: hentVaer } = require('../lib/vaer');
const { Reservasjoner } = require('../lib/reservasjon');
const { Driftstall } = require('../lib/driftstall');
const { laeringsoversikt } = require('../lib/laeringsoversikt');
const { osloDato } = require('../lib/kalender');
const { kravVed } = require('../lib/program');

const TREG_NAVN = /gulv|varmekabel|floor/i;
const VANNBAAREN_NAVN = /oljefyr|radiator|vannb/i;
const VARMEPUMPE_NAVN = /varmepumpe|heat ?pump|aircondition/i;

/** Nøkkel fra et navn: «Kjøkken gulv» → «kjokken_gulv». */
const nokkel = (navn) => String(navn).toLowerCase()
  .replace(/æ/g, 'ae').replace(/ø/g, 'o').replace(/å/g, 'a')
  .normalize('NFD').replace(/[̀-ͯ]/g, '')
  .replace(/[^a-z0-9]+/g, '_').replace(/^_+|_+$/g, '') || 'rom';

/**
 * Et tall slik det kommer fra en Flow, API-et eller et skjema: et tall, eller tekst som er et
 * tall. Alt annet er ikke et tall — også null, '' og true, som Number() leser som 0 og 1.
 */
const strengtTall = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
const mangler = (v) => v === undefined || v === null || v === '';

/** Det en overstyring eller et hold kan settes til. Samme grenser som Flow-kortene. */
const OVERSTYR_LAVEST = 5;
const OVERSTYR_HOYEST = 30;
/** Det et rom kan stå på i programmet (dag og natt), og det en termostat kan være skrudd til. */
const ROM_LAVEST = 5;
const ROM_HOYEST = 35;
// Rommets settpunkt leses fra termostaten som sist ble endret, i så mange minutter etterpå;
// ellers fra den første som svarer.
const KILDE_HOLD_MS = 5 * 60000;
// Så lenge etter at en termostat er kommet tilbake fra å være utilgjengelig, regnes ikke det
// den viser som noe du har satt.
const TILBAKE_RO_MS = 10 * 60000;
const LENGSTE_MIN = 1440;

/**
 * Koblingen mellom effektmotoren (ren logikk i lib/motor.js) og Homey: leser termostatene,
 * skriver settpunkter, henter værvarsel og holder motorens innstillinger og tilstand lagret.
 */
class MotorKobling {
  constructor(app) {
    this.app = app;
    this.homey = app.homey;
    this.tilstand = this.homey.settings.get('motor_tilstand') || {};
    // Målevinduene til den nattlige omregningen: store, så de lagres for seg og sjeldnere.
    this.historikk = this.homey.settings.get('motor_historikk') || {};
    this.historikkLagret = Date.now();
    this.ryddetVedStart = this._ryddLagredeSoner();
    this.motor = new Motor(this.tilstand, this.innstillinger(), this.historikk);
    this.tilstand.reservasjoner = this.tilstand.reservasjoner || {};
    this.reservasjoner = new Reservasjoner(this.tilstand.reservasjoner);
    this.vaer = new Vaer(...(this.homey.settings.get('vaer') || [[], 0]));
    // Driftstallene (komfort og stabilitet per døgn) er bare observasjon. De lagres for seg og
    // sjeldnere enn resten: mister appen en halvtime med tellinger, er ingenting tapt.
    this.driftTilstand = this.homey.settings.get('motor_drift') || {};
    this.drift = new Driftstall(this.driftTilstand);
    this.driftLagret = Date.now();
    this.bilde = null;
    this.svikt = null;          // Motorvakt.bilde() mens styringen ikke virker (se merkSvikt)
    this.nod = null;            // det nødreguleringen har gjort i denne rekka av feil (se nodregulering)
    this.sistSkrevet = {};      // key → {verdi, ms}
    this.sistRettet = {};       // termostat → {ms, n}: skrevet til én termostat som sto på noe annet enn rommet
    this.settSett = {};         // termostat → {v, fra, endretMs, tilbakeMs, borte}: settpunktet slik det sist ble lest
    this.settFulgtMs = null;    // når settpunktene sist ble fulgt (se _settKilde)
    this.tellere = {};          // enhet → {kwh, ms, w, steg} — effekt regnet fra kWh-telleren
  }

  /**
   * Effekt (W) regnet fra enhetens kWh-teller, for ovner der effektmålingen har hengt seg opp
   * mens telleren fortsatt går. Snittet siden forrige gang telleren endret seg; null til den
   * har endret seg to ganger. Står telleren stille lenge nok, trekker ovnen ingenting.
   */
  effektFraTeller(enheter, id, naa) {
    const e = enheter[id];
    // En utilgjengelig enhet har en teller som står fordi den ikke melder, ikke fordi ovnen står.
    if (!e || e.available === false) return null;
    const k = e.capabilitiesObj && e.capabilitiesObj.meter_power;
    const kwh = k && k.value !== null && k.value !== undefined && k.value !== '' ? Number(k.value) : NaN;
    if (!Number.isFinite(kwh)) return null;
    const meldt = k.lastUpdated ? Date.parse(k.lastUpdated) : NaN;
    const ms = Number.isFinite(meldt) && meldt <= naa ? meldt : naa;
    const t = this.tellere[id];
    if (!t || kwh < t.kwh) { this.tellere[id] = { kwh, ms, w: null, steg: null, sett: naa }; return null; }
    if (kwh > t.kwh && ms > t.ms) {
      const steg = ms - t.ms;
      this.tellere[id] = { kwh, ms, w: Math.round(((kwh - t.kwh) * 3.6e9) / steg), steg, sett: naa };
    } else if (kwh === t.kwh && ms > t.ms) {
      // Telleren meldte samme verdi på nytt: ingenting brukt siden sist.
      this.tellere[id] = { ...t, ms, w: t.w === null ? null : 0, sett: naa };
    }
    const naaT = this.tellere[id];
    if (naaT.w === null) return naa - naaT.sett > 45 * 60000 ? 0 : null;
    // Ingen endring på lenge (minst 20 minutter, og godt over det vanlige steget): ovnen står.
    if (naa - naaT.ms > Math.max(20 * 60000, 2.5 * (naaT.steg || 0))) return 0;
    return naaT.w;
  }

  innstillinger() {
    return { ...STANDARD, ...(this.homey.settings.get('motor') || {}) };
  }

  /**
   * Lagre endringer i motorens innstillinger (bare nøklene som er med).
   *
   * Svaret er innstillingene slik de ble lagret. Ble en romtemperatur avvist, følger det med
   * som `rettet`, så den som sendte kan si fra: [{rom, navn, felt, mottatt, lagret}].
   */
  settInnstillinger(endringer) {
    const foer = this.innstillinger();
    const ny = { ...foer };
    for (const k of Object.keys(STANDARD).concat(['ute'])) {
      if (endringer && Object.prototype.hasOwnProperty.call(endringer, k)) ny[k] = endringer[k];
    }
    const { soner, rettet } = this.ryddSoner(ny.soner, foer.soner);
    ny.soner = soner;
    this.homey.settings.set('motor', ny);
    this.motor.settInnstillinger(ny);
    // Den som sendte rommene, får rettelsene i svaret. Ble noe som alt var lagret rettet uten at
    // rommene ble sendt (en Flow, veiviseren), sies det i tidslinjen.
    const sendteRom = Boolean(endringer) && Object.prototype.hasOwnProperty.call(endringer, 'soner');
    this._meldRettet(rettet, !sendteRom);
    return rettet.length ? { ...ny, rettet } : ny;
  }

  /**
   * Romtemperaturer lagret av en eldre versjon kan være ugyldige: et tømt felt ble lagret som 0.
   * De ryddes når appen starter, etter samme regel som når noe lagres, og det sies fra i
   * tidslinjen. Kalles før motoren får innstillingene.
   */
  _ryddLagredeSoner() {
    const lagret = this.homey.settings.get('motor');
    if (!lagret || !Array.isArray(lagret.soner)) return [];
    const { soner, rettet } = this.ryddSoner(lagret.soner, lagret.soner);
    if (!rettet.length) return [];
    this.homey.settings.set('motor', { ...lagret, soner });
    this._meldRettet(rettet, true);
    return rettet;
  }

  /** Rettelsene i appens logg, og (når ingen har fått dem i et svar) som ett varsel i tidslinjen. */
  _meldRettet(rettet, varsle) {
    if (!rettet.length) return;
    if (typeof this.app.log === 'function') {
      for (const r of rettet) this.app.log(`Innstillinger: ${r.navn} – ${r.felt}${r.termostat ? ` (${r.termostat})` : ''}: ${JSON.stringify(r.mottatt)} ble ikke lagret, står på ${JSON.stringify(r.lagret)}`);
    }
    const varsler = this.homey.notifications;
    if (!varsle || !varsler || typeof varsler.createNotification !== 'function') return;
    const f = rettet[0];
    const hva = { dag: 'dagtemperaturen', natt: 'nattemperaturen', forskyvning: 'termostatjusteringen', soner: 'rommene' }[f.felt] || f.felt;
    const tall = (v) => String(v).replace('.', ',');
    const var_ = typeof f.mottatt === 'number' ? tall(f.mottatt) : f.mottatt === null || f.mottatt === '' ? 'tomt' : JSON.stringify(f.mottatt);
    const tekst = f.felt === 'soner' ? 'Rommene som var lagret, kunne ikke leses.'
      : `${f.navn}: ${hva} som var lagret (${var_}), kan ikke stemme. Den står nå på ${tall(f.lagret)} °C${rettet.length > 1 ? ` (og ${rettet.length - 1} til)` : ''}. Se over under «Varme».`;
    Promise.resolve(varsler.createNotification({ excerpt: `Strømstyrer: ${tekst}` })).catch(() => {});
  }

  /**
   * Romtemperaturene går rett til termostatene, så en verdi som ikke kan stemme lagres aldri —
   * uansett om den kommer fra skjemaet, en Flow eller API-et. Et tømt tallfelt blir 0 hos den
   * som sender, og 0 °C ville styrt rommet mot termostatens laveste temperatur.
   *
   * Dag og natt må være tall fra 5 til 35 °C: de samme grensene som brukes når en termostat
   * ikke oppgir sine egne (se skrivingen i `_skriv`). Ellers beholder rommet den gyldige verdien
   * det hadde. Hadde det ingen gyldig verdi, men et tall under frostsikringen (som 0 fra et tømt
   * felt), holdes frostsikringen, 5 °C: dit ble termostaten alt styrt, og en opprydding gjør
   * aldri et rom varmere enn det ble holdt. Ellers brukes det programmet bruker når feltet
   * mangler (21 °C om dagen, to grader under dagen om natten). Forskyvningen per termostat må
   * ligge fra −5 til 5 °C; ellers beholdes den forrige, eller den fjernes. Et felt som mangler,
   * lagres ikke som noe annet.
   *
   * @param {*} soner rommene som skal lagres
   * @param {*} forrige rommene slik de var lagret
   * @returns {{soner: object[], rettet: object[]}}
   */
  ryddSoner(soner, forrige) {
    const LAVEST = ROM_LAVEST;
    const HOYEST = ROM_HOYEST;
    const STORSTE_FORSKYVNING = 5;
    const STANDARD_DAG = 21;
    const NATT_UNDER_DAG = 2;
    const rettet = [];
    const gamle = Array.isArray(forrige) ? forrige : [];
    if (!Array.isArray(soner)) {
      rettet.push({ rom: null, navn: 'Rommene', felt: 'soner', mottatt: soner === undefined ? null : soner, lagret: `${gamle.length} rom som før` });
      return { soner: gamle, rettet };
    }
    const tall = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);
    const innenfor = (v, lav, hoy) => { const n = tall(v); return Number.isFinite(n) && n >= lav && n <= hoy; };
    // Det rommet hadde fra før: den gyldige verdien, eller frostsikring når programmet har lest
    // verdien som et tall under den (programmet leser med Number(), så også null og '' er 0).
    const fraFoer = (v) => {
      if (innenfor(v, LAVEST, HOYEST)) return tall(v);
      return v !== undefined && Number.isFinite(Number(v)) && Number(v) < LAVEST ? LAVEST : null;
    };
    const gammelt = new Map(gamle.filter((s) => s && s.key).map((s) => [s.key, s]));
    const ut = soner.map((s) => {
      if (!s || typeof s !== 'object' || Array.isArray(s)) return s;      // ikke et rom: motoren hopper over det
      const foer = gammelt.get(s.key) || {};
      const navn = String(s.navn || s.key || 'Rom');
      const ny = { ...s };
      for (const felt of ['dag', 'natt']) {
        if (ny[felt] === undefined) continue;
        if (innenfor(ny[felt], LAVEST, HOYEST)) { ny[felt] = tall(ny[felt]); continue; }
        const standard = felt === 'dag' ? STANDARD_DAG
          : Math.max(LAVEST, (innenfor(ny.dag, LAVEST, HOYEST) ? tall(ny.dag) : STANDARD_DAG) - NATT_UNDER_DAG);
        const lagret = fraFoer(foer[felt]) ?? standard;
        rettet.push({ rom: s.key, navn, felt, mottatt: typeof s[felt] === 'number' && !Number.isFinite(s[felt]) ? String(s[felt]) : s[felt], lagret });
        ny[felt] = lagret;
      }
      if (ny.forskyvning && typeof ny.forskyvning === 'object' && !Array.isArray(ny.forskyvning)) {
        const gammel = foer.forskyvning && typeof foer.forskyvning === 'object' ? foer.forskyvning : {};
        const forskyvning = {};
        for (const [termostat, verdi] of Object.entries(ny.forskyvning)) {
          if (innenfor(verdi, -STORSTE_FORSKYVNING, STORSTE_FORSKYVNING)) { forskyvning[termostat] = tall(verdi); continue; }
          const lagret = innenfor(gammel[termostat], -STORSTE_FORSKYVNING, STORSTE_FORSKYVNING) ? tall(gammel[termostat]) : 0;
          rettet.push({ rom: s.key, navn, felt: 'forskyvning', termostat, mottatt: verdi, lagret });
          if (lagret) forskyvning[termostat] = lagret;
        }
        ny.forskyvning = forskyvning;
      }
      return ny;
    });
    return { soner: ut, rettet };
  }

  lagre(alt = false) {
    this.homey.settings.set('motor_tilstand', this.tilstand);
    if (alt || Date.now() - this.historikkLagret > 2 * 3600000) {
      this.homey.settings.set('motor_historikk', this.historikk);
      this.historikkLagret = Date.now();
    }
    if (alt || Date.now() - this.driftLagret > 30 * 60000) {
      this.homey.settings.set('motor_drift', this.driftTilstand);
      this.driftLagret = Date.now();
    }
  }

  // ------------------------------------------------------------------
  //  Lesing
  // ------------------------------------------------------------------
  /**
   * Tallverdien til en kapabilitet, eller null når den ikke finnes.
   *
   * En enhet Homey melder som utilgjengelig gir ingen verdi: det som står der, er det siste den
   * meldte før den falt ut — ikke en måling. Ble det brukt, ville en ovn «trukket» det samme i
   * timevis og rommet «holdt» samme temperatur mens ingen visste hva som skjedde. Heller ikke en
   * kapabilitet som aldri har meldt noe (null) er en måling; den må ikke leses som 0.
   */
  static verdi(enheter, kilde) {
    if (!kilde || !kilde.enhet) return null;
    const e = enheter[kilde.enhet];
    if (!e || e.available === false) return null;
    const k = e.capabilitiesObj && e.capabilitiesObj[kilde.kap];
    if (!k || k.value === null || k.value === undefined || k.value === '') return null;
    const v = Number(k.value);
    return Number.isFinite(v) ? v : null;
  }

  /**
   * En effektmåling som viser noe annet enn null, men ikke har endret seg på mange timer, er
   * ikke en måling: enheten har sluttet å melde. (En ovn som står av, melder heller ikke noe
   * nytt — derfor gjelder dette bare verdier over noen watt.)
   */
  static effektHenger(enheter, kilde, naa) {
    const e = kilde && enheter[kilde.enhet];
    const k = e && e.capabilitiesObj && e.capabilitiesObj[kilde.kap || 'measure_power'];
    const sist = k && k.lastUpdated ? Date.parse(k.lastUpdated) : NaN;
    return Boolean(k) && Number(k.value) > 5 && Number.isFinite(sist) && naa - sist > 6 * 3600000;
  }

  /** Rommets temperatur: den valgte kilden, snittet av termostatene, eller den første termostaten. */
  static romtemp(enheter, sone, termostater) {
    return MotorKobling.romtempMed(enheter, sone, termostater).temp;
  }

  /** Romtemperaturen og hvilke enheter den kom fra — skifter kilden, er et hopp ikke en endring i rommet. */
  static romtempMed(enheter, sone, termostater) {
    const les = (id) => MotorKobling.verdi(enheter, { enhet: id, kap: 'measure_temperature' });
    if (sone.temp && sone.temp.enhet === 'snitt') {
      const alle = termostater.filter((e) => e.available !== false).map((e) => ({ id: e.id, v: les(e.id) })).filter((x) => x.v !== null);
      if (alle.length) return { temp: Math.round((alle.reduce((a, x) => a + x.v, 0) / alle.length) * 10) / 10, kilde: alle.map((x) => x.id).sort().join('+') };
    } else {
      const valgt = MotorKobling.verdi(enheter, sone.temp);
      if (valgt !== null) return { temp: valgt, kilde: `${sone.temp.enhet}/${sone.temp.kap}` };
    }
    for (const e of termostater) {
      const v = les(e.id);
      if (v !== null) return { temp: v, kilde: e.id };
    }
    return { temp: null, kilde: null };
  }

  /**
   * Hvilken termostat rommets settpunkt leses fra: den som sist ble endret (noen har skrudd på
   * den, eller den har fått det appen skrev), ellers den første som svarer.
   *
   * Hver termostat følges for seg. Da kan motoren skille «denne termostaten ble endret» fra
   * «nå leser vi fra en annen termostat enn sist» — det siste er ikke en endring noen har gjort.
   * `folgMs` er tidspunktet for ticket; uten det (diagnose, tester) leses det bare.
   * @returns {{e: object|null, fra: number|null, tilbake: boolean}} termostaten, det den sto
   *   på før hvis den ble endret nå, og om den nettopp er kommet tilbake etter å ha vært borte
   */
  _settKilde(sone, termostater, enheter, folgMs = null) {
    const les = (e) => {
      if (e.available === false) return null;
      const raa = MotorKobling.verdi(enheter, { enhet: e.id, kap: 'target_temperature' });
      return raa === null ? null : raa - (Number((sone.forskyvning || {})[e.id]) || 0);
    };
    if (folgMs !== null) {
      for (const e of termostater) {
        const v = les(e);
        const f = this.settSett[e.id];
        if (v === null) { if (f) f.borte = true; continue; }
        // Første gang den ses, og når den kommer tilbake: det den viser er utgangspunktet.
        if (!f || f.borte) this.settSett[e.id] = { v, fra: null, endretMs: null, tilbakeMs: f ? folgMs : null };
        else if (v !== f.v) Object.assign(f, { fra: f.v, v, endretMs: folgMs });
      }
      this.settFulgtMs = folgMs;
    }
    const ref = folgMs !== null ? folgMs : this.settFulgtMs;
    const svarer = termostater.filter((e) => les(e) !== null);
    if (!svarer.length) return { e: termostater.find((e) => e.available !== false) || termostater[0] || null, fra: null, tilbake: false };
    const endret = (e) => {
      const f = this.settSett[e.id];
      return f && f.endretMs !== null && ref !== null && ref - f.endretMs < KILDE_HOLD_MS ? f.endretMs : -Infinity;
    };
    const valgt = svarer.reduce((best, e) => (endret(e) > endret(best) ? e : best), svarer[0]);
    const f = this.settSett[valgt.id];
    return {
      e: valgt,
      fra: f && f.endretMs !== null && f.endretMs === ref ? f.fra : null,
      tilbake: Boolean(f && Number.isFinite(f.tilbakeMs) && ref !== null && ref - f.tilbakeMs < TILBAKE_RO_MS),
    };
  }

  /**
   * Målingene motoren trenger for hvert rom: {key: {temp, settpunkt, effektW, levende}}.
   * `folgMs` gis bare fra ticket: da følges hver termostats settpunkt fra minutt til minutt.
   */
  maalinger(enheter, naa = Date.now(), folgMs = null) {
    const ut = {};
    for (const s of this.motor.soner()) {
      const termostater = (s.termostater || []).map((id) => enheter[id]).filter(Boolean);
      const levende = termostater.length > 0 && termostater.some((e) => e.available !== false);
      // Settpunktet leses fra én termostat: den som sist ble endret, ellers den første som svarer.
      const kilde = this._settKilde(s, termostater, enheter, folgMs);
      const forste = kilde.e;
      const { temp, kilde: tempKilde } = MotorKobling.romtempMed(enheter, s, termostater);
      // Rommets settpunkt leses uten termostatens egen forskyvning.
      const raattSettpunkt = forste ? MotorKobling.verdi(enheter, { enhet: forste.id, kap: 'target_temperature' }) : null;
      const settpunkt = raattSettpunkt === null ? null : raattSettpunkt - (Number((s.forskyvning || {})[forste.id]) || 0);
      const tt = forste && forste.capabilitiesObj && forste.capabilitiesObj.target_temperature;
      const grenser = tt ? { min: Number.isFinite(Number(tt.min)) ? Number(tt.min) : 5, maks: Number.isFinite(Number(tt.max)) ? Number(tt.max) : 35 } : {};
      const steg = forste && forste.capabilitiesObj && forste.capabilitiesObj.target_temperature ? Number(forste.capabilitiesObj.target_temperature.step) || 0.5 : 0.5;
      // Effekt: termostatenes egen måling, pluss målere brukeren har valgt (for eksempel en
      // stikkontakt med effektmåling som panelovnen står i). Samme enhet telles bare én gang.
      const maalere = new Map();
      for (const k of (s.effekt || []).concat(s.effektmaalere || [])) if (k && k.enhet && !maalere.has(k.enhet)) maalere.set(k.enhet, k);
      // Henger effektmålingen, regnes effekten fra kWh-telleren hvis enheten har en som går —
      // men ikke når du selv har valgt en måler for rommet: da er det den som gjelder, og
      // telleren ville talt den samme ovnen en gang til.
      const harValgt = (s.effektmaalere || []).some((k) => k && enheter[k.enhet] && !MotorKobling.effektHenger(enheter, k, naa));
      const effekter = Array.from(maalere.values()).map((k) => (MotorKobling.effektHenger(enheter, k, naa)
        ? (harValgt ? null : this.effektFraTeller(enheter, k.enhet, naa))
        : MotorKobling.verdi(enheter, { enhet: k.enhet, kap: k.kap || 'measure_power' }))).filter((v) => v !== null);
      // Vindu- og dørsensorer mot ute: åpen hvis minst én er det. Uten sensorer vet vi ikke (null).
      const kontakter = (s.aapning || []).map((k) => {
        const e = enheter[k.enhet];
        const kap = e && e.capabilitiesObj && e.capabilitiesObj[k.kap || 'alarm_contact'];
        if (!kap || e.available === false || typeof kap.value !== 'boolean') return null;
        const siden = kap.lastUpdated ? Date.parse(kap.lastUpdated) : NaN;
        return { aapen: kap.value, siden: Number.isFinite(siden) ? siden : null };
      }).filter((v) => v !== null);
      const aapne = kontakter.filter((v) => v.aapen);
      const aapen = kontakter.length ? aapne.length > 0 : null;
      // Rommet har vært åpent siden den som har stått kortest åpen, ble åpnet — er én av dem
      // nettopp åpnet, luftes det nå, selv om en annen henger.
      const aapenSiden = aapne.length && aapne.every((v) => v.siden !== null) ? Math.max(...aapne.map((v) => v.siden)) : null;
      // Hver termostat for seg: det den står på, og det som trengs for å si hva den skulle stått på.
      const hverTermostat = termostater.map((e) => {
        const k = e.capabilitiesObj && e.capabilitiesObj.target_temperature;
        const raa = e.available === false ? null : MotorKobling.verdi(enheter, { enhet: e.id, kap: 'target_temperature' });
        return {
          id: e.id, navn: e.name || e.id, levende: e.available !== false && raa !== null, raa, borte: e.available === false,
          app: /^homey:app:([^:]+)/.exec(String(e.driverId || e.driverUri || ''))?.[1] || null,
          forskyvning: Number((s.forskyvning || {})[e.id]) || 0,
          min: k && Number.isFinite(Number(k.min)) ? Number(k.min) : 5, maks: k && Number.isFinite(Number(k.max)) ? Number(k.max) : 35,
          steg: (k && Number(k.step)) || 0.5,
        };
      });
      const sett = { settKilde: forste ? forste.id : null, settFra: kilde.fra, settTilbake: kilde.tilbake, termostater: hverTermostat };
      ut[s.key] = { ...sett, temp, tempKilde, settpunkt, effektW: effekter.length ? effekter.reduce((a, b) => a + b, 0) : null, levende, aapen, aapenSiden, steg, ...grenser };
    }
    return ut;
  }

  /** Vind fra egen vindmåler, i m/s. Homey måler vind i km/t med mindre enheten sier noe annet. */
  static vind(enheter, kilde) {
    const v = MotorKobling.verdi(enheter, kilde);
    if (v === null) return null;
    const kap = enheter[kilde.enhet].capabilitiesObj[kilde.kap];
    return /m\/s/i.test(String(kap.units || '')) ? v : v / 3.6;
  }

  // ------------------------------------------------------------------
  //  Hovedløkke
  // ------------------------------------------------------------------
  /**
   * @param {number} naa
   * @param {function} gjelder svarer false når appen har regnet dette ticket som tapt og startet
   *   et nytt (det hang på Homey i over ti minutter). Da avbrytes det her i stedet for å styre
   *   videre på målinger som er gamle.
   */
  async tick(naa, gjelder = () => true) {
    const fortsatt = () => { if (!gjelder()) throw Object.assign(new Error('Avbrutt: et nyere tick har tatt over'), { avbrutt: true }); };
    const innst = this.innstillinger();
    const api = await this.app.api();
    fortsatt();
    const enheter = await api.devices.getDevices();
    fortsatt();
    const kalkBilde = this.app.bilde;
    // Huset først: hvem er hjemme, bortemodus, og hva berederen trenger av effekt.
    const hus = await this.app.hus.tick(naa, enheter, this.bilde ? this.bilde.status : null);
    fortsatt();
    // Plass holdt av til laster en Flow har bedt om (tørketrommel, badstue): varmen viker for dem.
    const uregulertFoer = this.bilde ? this.bilde.uregulert_kw : null;
    const holdtAvKw = this.reservasjoner.kw(naa, uregulertFoer);
    this.bilde = this.motor.tick({
      ms: naa,
      kalk: this.app.kalkulator,
      spot: this.app.spot,
      vaer: this.vaer,
      uteMaalt: MotorKobling.verdi(enheter, innst.ute),
      vindMaalt: MotorKobling.vind(enheter, innst.vind),
      sted: { lat: this.homey.geolocation.getLatitude(), lon: this.homey.geolocation.getLongitude() },
      totalW: this.app.siste.effekt,
      timeKwh: kalkBilde && kalkBilde.time ? kalkBilde.time.kwh : null,
      // En måler som er valgt, men har falt ut: det den sist viste, er ikke timens forbruk nå.
      maalerTaus: Boolean(kalkBilde && kalkBilde.maaler && kalkBilde.maaler.lever === false && this.app.innstillinger().maalerEnhet),
      maalinger: this.maalinger(enheter, undefined, naa),
      kontekst: hus.kontekst,
      reservertKw: (hus.reservertKw || 0) + holdtAvKw,
      forrangKw: hus.forrangKw || 0,
      annetStyrtW: hus.annetStyrtW,
      rentAnnet: hus.rentAnnet !== false,
      berederW: hus.berederW,
      vaner: hus.vaner,
      forrigeMaaned: kalkBilde ? kalkBilde.forrige_maaned : null,
    });
    // Husets del følger med fra første stund: feiler resten av ticket, skal ikke enheten og
    // widgetene lese et bilde uten bortemodus og bereder.
    this.bilde.hus = this.app.hus.bilde;
    // Bilen får det varmen ikke bruker, og lysreglene går.
    await this.app.hus.etterMotor(naa, enheter, this.bilde);
    fortsatt();
    this.bilde.hus = this.app.hus.bilde;
    await this._skriv(enheter, naa, gjelder);
    fortsatt();
    // Styringen er gjort. Resten er regnskap og meldinger: svikter det, sies det i loggen, men
    // ticket regnes ikke som feilet — vakta (lib/motorvakt.js) skal ikke sette huset i
    // nødregulering mens rommene faktisk styres.
    try {
      this._etterarbeid(naa);
    } catch (e) {
      this.app.error('Etterarbeidet i ticket feilet:', e);
    }
    return this.bilde;
  }

  /** Driftstall, reservasjoner og meldinger etter at styringen er gjort. */
  _etterarbeid(naa) {
    // Driftstall: hvordan det faktisk gikk (komfort, måler, timen mot grensen). Bare observasjon.
    const b = this.bilde.budsjett;
    this.drift.tick({
      ms: naa,
      styrer: Boolean(this.bilde.aktiv) && !this.bilde.skygge,
      harMaaler: Number.isFinite(this.app.siste.effekt),
      soner: this.bilde.soner,
      time: b && !b.usikker ? { forbrukt: b.forbrukt, grense: b.grense } : null,
    });
    this._reservasjonerEtterTick(naa);
    for (const h of this.bilde.hendelser || []) {
      this.app.log(`Læring: ${h.tekst}`);
      // Det som endrer hvordan huset styres framover, sies fra om; resten står i loggen på innstillingssiden.
      if (h.type === 'laert_justering' || h.type === 'raad') this.homey.notifications.createNotification({ excerpt: `Strømstyrer: ${h.tekst}` }).catch(() => {});
      // Avvik som gjør at appen styrer på en tryggere, enklere måte, sies i tidslinjen og til
      // Flow-kortet «Et varsel ble sendt». Mulige avvik og opplysninger står bare i oversikten.
      if (h.type === 'avvik' && (h.grad === 'varsel' || h.grad === 'kritisk')) {
        const varsler = this.homey.notifications;
        if (varsler && typeof varsler.createNotification === 'function') Promise.resolve(varsler.createNotification({ excerpt: `Strømstyrer: ${h.tekst}` })).catch(() => {});
        this._utlos('varsel', { tekst: h.tekst, type: 'avvik' });
      }
      if (h.type === 'alt_senket') this._utlos('alt_senket', { forventet_kwh: h.forventet_kwh, grense_kwh: h.grense_kwh, over_w: Math.round(h.over_kw * 1000) });
    }
    if ((this.bilde.hendelser || []).length) this.lagre();
  }

  _utlos(id, tokens) {
    const kort = this.app.utloser && this.app.utloser[id];
    if (kort) kort.trigger(tokens).catch((e) => this.app.error(e));
  }

  /**
   * En reservasjon er klar når timen holder grensen med lasten regnet inn. Er motoren av eller i
   * skyggemodus, viker ikke varmen uansett — da sies det klar med en gang i stedet for å la Flowen vente.
   */
  _reservasjonerEtterTick(naa) {
    const b = this.bilde;
    // Husets eget tall: bilen som lader tar bare det som er til overs, og viker for lasten (se HusKobling.etterMotor).
    const holder = !b.aktiv || b.skygge || !b.budsjett || (b.forventet_time_hus_kwh ?? b.forventet_time_kwh) <= b.budsjett.grense;
    const hendelser = this.reservasjoner.tick(naa, { holder, uregulertKw: b.uregulert_kw });
    for (const h of hendelser) {
      if (h.type === 'klar') {
        this.app.log(`Reservasjon: ${h.navn} (${h.watt} W) har plass i timen`);
        this._utlos('reservasjon_klar', { navn: h.navn, watt: h.watt });
      } else {
        this.app.log(`Reservasjon: ${h.navn} løp ut`);
      }
    }
    b.reservasjoner = this.reservasjoner.bilde(naa, b.uregulert_kw);
    const venter = b.reservasjoner.filter((r) => !r.klar);
    if (venter.length) b.forklaring += ` Holder av plass til ${venter.map((r) => `${r.navn} (${r.watt} W)`).join(', ')}.`;
    if (hendelser.length) this.lagre();
  }

  /** Hold av effekt til en last appen ikke styrer (to timer når varigheten ikke er oppgitt). */
  reserver(navn, watt, minutter) {
    const w = strengtTall(watt);
    if (!(w > 0 && w <= 25000)) throw new Error('Effekten må være mellom 1 og 25 000 W');
    this.reservasjoner.be(navn, w, this._minutter(minutter, 120, 'Varigheten'), Date.now());
    this.lagre();
  }

  frigiReservasjon(navn) {
    const fantes = this.reservasjoner.frigi(navn);
    this.lagre();
    return fantes;
  }

  /** Skriv settpunktene motoren vil ha. Klemmes til termostatens egne grenser. */
  async _skriv(enheter, naa, gjelder = () => true) {
    const soner = Object.fromEntries(this.motor.soner().map((s) => [s.key, s]));
    for (const { key, settpunkt } of Motor.skriveliste(this.bilde)) {
      if (!gjelder()) return;     // et nyere tick har tatt over: dette skriver ikke mer
      const sist = this.sistSkrevet[key];
      // Samme verdi skrives ikke på nytt før det har gått ti minutter — termostaten kan være treg med å melde tilbake.
      // Feilet forrige forsøk, prøves det igjen etter to.
      if (sist && sist.verdi === settpunkt && naa - sist.ms < (sist.feilet ? 2 : 10) * 60000) continue;
      let feilet = false;
      for (const id of soner[key].termostater || []) {
        // Også mellom termostatene i ett rom: kom forrige skriving først tilbake etter at et
        // nyere tick tok over, skrives det ikke mer, og det bokføres ikke som skrevet.
        if (!gjelder()) return;
        const e = enheter[id];
        const kap = e && e.capabilitiesObj && e.capabilitiesObj.target_temperature;
        if (!kap) continue;
        // Hver termostat kan ligge litt over eller under rommets settpunkt (gulvvarmen litt varmere enn panelovnen).
        const forskyvning = Number((soner[key].forskyvning || {})[id]) || 0;
        const verdi = Math.min(kap.max ?? 35, Math.max(kap.min ?? 5, settpunkt + forskyvning));
        try {
          await e.setCapabilityValue({ capabilityId: 'target_temperature', value: verdi });
          this.drift.settpunkt(naa, true);
        } catch (feil) {
          feilet = true;
          this.drift.settpunkt(naa, false);
          this.app.log(`Kunne ikke sette ${e.name} til ${verdi} °C: ${feil.message}`);
        }
      }
      if (!gjelder()) return;
      this.sistSkrevet[key] = { verdi: settpunkt, ms: naa, feilet };
    }
    await this._rettEtternolere(enheter, naa, soner, gjelder);
  }

  /**
   * Rommets settpunkt leses fra én termostat. Står en annen termostat i rommet på noe annet —
   * den var borte da det ble skrevet, skyen dens tok ikke imot, eller den har falt tilbake til
   * en egen verdi — ble det før aldri rettet før programmet skiftet neste gang: ovnen kunne stå
   * på sitt høyeste i timevis uten at appen så det. Nå skrives det til akkurat den termostaten,
   * høyst hvert tiende minutt, og hver time når den ikke har fulgt etter tre ganger.
   */
  async _rettEtternolere(enheter, naa, soner, gjelder = () => true) {
    if (!this.bilde || !this.bilde.aktiv || this.bilde.skygge) return;
    const iLista = new Set(Motor.skriveliste(this.bilde).map((p) => p.key));
    for (const p of this.bilde.soner) {
      // Rom som nettopp er skrevet til (eller venter på tur) tas der; rom som venter på å se om
      // en endring er din, røres ikke.
      if (iLista.has(p.key) || p.vent || !Number.isFinite(p.settpunkt) || !soner[p.key] || soner[p.key].styrt === false) continue;
      for (const id of soner[p.key].termostater || []) {
        if (!gjelder()) return;
        const e = enheter[id];
        const kap = e && e.capabilitiesObj && e.capabilitiesObj.target_temperature;
        if (!kap || e.available === false || !Number.isFinite(Number(kap.value)) || kap.value === null) continue;
        const t = { raa: Number(kap.value), forskyvning: Number((soner[p.key].forskyvning || {})[id]) || 0, min: kap.min ?? 5, maks: kap.max ?? 35, steg: Number(kap.step) || 0.5 };
        if (Motor.termostatFolger(t, p.settpunkt)) { delete this.sistRettet[id]; continue; }
        const r = this.sistRettet[id] || { ms: -Infinity, n: 0 };
        if (naa - r.ms < (r.n >= 3 ? 60 : 10) * 60000) continue;
        const verdi = Motor.termostatMaal(t, p.settpunkt);
        this.sistRettet[id] = { ms: naa, n: r.n + 1 };
        try {
          await e.setCapabilityValue({ capabilityId: 'target_temperature', value: verdi });
          this.drift.settpunkt(naa, true);
        } catch (feil) {
          this.drift.settpunkt(naa, false);
          this.app.log(`Kunne ikke sette ${e.name} til ${verdi} °C: ${feil.message}`);
        }
      }
    }
  }

  // ------------------------------------------------------------------
  //  Nødregulering: når styringen selv svikter
  // ------------------------------------------------------------------
  /**
   * Temperaturen et rom settes til når styringen har sviktet: programmets (dag eller natt etter
   * klokka, eller det du holder rommet på), uten varmeplan, bortemodus og personer — alt det
   * kan være det som feiler. Går ikke det heller, gjelder rommets dagtemperatur.
   */
  static nodtemperatur(sone, ms, innst, overstyring) {
    // Programmets grenser (se ryddSoner), ikke overstyringens: et bad med gulvføler kan stå på 32 °C.
    const gyldig = (v) => typeof v === 'number' && Number.isFinite(v) && v >= ROM_LAVEST && v <= ROM_HOYEST;
    try {
      const o = overstyring && gyldig(overstyring.temp) && (overstyring.hold || (Number.isFinite(overstyring.tilMs) && ms < overstyring.tilMs)) ? overstyring : null;
      const v = kravVed(sone, ms, innst || {}, o, {}).min;
      if (gyldig(v)) return v;
    } catch (e) { /* faller til dagtemperaturen */ }
    const dag = Number(sone && sone.dag);
    return gyldig(dag) ? dag : 21;
  }

  /**
   * Styringen har ikke virket på flere minutter, eller henger (se lib/motorvakt.js). Huset skal
   * da ikke bli stående slik styringen sist satte det:
   *
   *  - En bereder appen selv har slått av, slås på (også i skyggemodus — det er appens eget
   *    av-slag som ryddes opp).
   *  - Styrer appen rommene, settes hvert rom til programmets temperatur. Det er trygt og
   *    enkelt, ikke billig: det tas ikke hensyn til priser, timens grense eller bortemodus.
   *  - Et rom du har satt på pause, røres ikke før pausen er over.
   *  - Elbillader, håndklevarmer og lys røres ikke.
   *
   * Mens feilen varer, kjøres den igjen (se Motorvakt): da skrives det bare til rom der målet
   * har endret seg (programmet har skiftet, en pause er over) eller forrige forsøk feilet. Har
   * du skrudd på en termostat i mellomtiden, får den stå.
   *
   * Bruker bare innstillingene og enhetene — ikke noe av det et vanlig tick regner ut.
   *
   * @param {boolean} forste første gang i denne rekka av feil
   * @returns {Promise<{styrer: boolean, rom: string[], feilet: string[], pause: string[], bereder: string, frist: boolean}>}
   *   rom: rommene som står på programmets temperatur.
   *   bereder: 'ingenting' | 'styres' | 'sluppet' | 'bedt' | 'feilet' | 'ukjent'
   */
  async nodregulering(naa, forste = false, fristMs = 30000) {
    if (forste || !this.nod) this.nod = { rom: {}, bereder: 'ingenting' };
    const minne = this.nod;
    const ut = { styrer: false, rom: [], feilet: [], pause: [], bereder: minne.bereder, frist: false };
    let avbrutt = false;
    // Når styringen virker igjen, er det termostatene står på nå utgangspunktet — ikke noe du
    // har skrudd på, og ikke noe motoren tror den alt har skrevet. Gjøres etter hver skriving,
    // ikke til slutt: forsøket kan bli hengende på neste termostat til lenge etter fristen.
    const skrevetNaa = () => { this.sistSkrevet = {}; this.motor.synket.clear(); };
    const jobb = (async () => {
      // 'ukjent': det lot seg ikke engang sjekke om appen hadde slått berederen av.
      let bereder = 'ukjent';
      try {
        bereder = await this.app.hus.slippVedSvikt(naa, Math.min(fristMs, 10000));
      } catch (e) {
        this.app.log(`Nødregulering: kunne ikke sjekke berederen: ${e && e.message ? e.message : e}`);
      }
      minne.bereder = MotorKobling.berederstatus(minne.bereder, bereder);
      ut.bereder = minne.bereder;
      const innst = this.innstillinger();
      ut.styrer = Boolean(innst.aktiv) && !innst.skygge;
      if (!ut.styrer || avbrutt) return;
      const api = await this.app.api();
      const enheter = await api.devices.getDevices();
      const overstyringer = (this.tilstand && this.tilstand.overstyringer) || {};
      // Rom som ikke er forsøkt, tas først. Et rom med en termostat som bruker opp fristen,
      // skal ikke stå først i køen hver gang og holde de andre borte.
      const forsok = (s) => (minne.rom[s.key] && minne.rom[s.key].forsok) || 0;
      const soner = this.motor.soner().filter((s) => s && s.styrt !== false);
      const rekke = soner.map((s, n) => [s, n]).sort((x, y) => forsok(x[0]) - forsok(y[0]) || x[1] - y[1]).map(([s]) => s);
      for (const s of rekke) {
        if (avbrutt) return;
        const navn = s.navn || s.key;
        // Ett rom som er lagret feil, skal ikke stoppe nødreguleringen av de andre.
        try {
          let pause = null;
          try { pause = this.motor._pause(s.key, naa); } catch (e) { pause = null; }
          if (pause) { ut.pause.push(navn); delete minne.rom[s.key]; continue; }
          const maal = MotorKobling.nodtemperatur(s, naa, innst, overstyringer[s.key]);
          const sist = minne.rom[s.key];
          if (sist && sist.ok && sist.maal === maal) { ut.rom.push(navn); continue; }
          // Det huskes per termostat: en som alt er satt (og som du kan ha skrudd på siden),
          // skrives ikke på nytt fordi en annen i samme rom ikke svarte.
          const ferdige = sist && sist.maal === maal && sist.ferdige ? sist.ferdige : {};
          const post = { maal, ok: false, ferdige, forsok: forsok(s) + 1 };
          minne.rom[s.key] = post;
          let satt = 0;
          let feil = 0;
          for (const id of Array.isArray(s.termostater) ? s.termostater : []) {
            if (avbrutt) return;
            const e = enheter[id];
            const kap = e && e.capabilitiesObj && e.capabilitiesObj.target_temperature;
            if (!kap) continue;
            if (ferdige[id]) { satt += 1; continue; }
            const forskyvning = Number((s.forskyvning || {})[id]) || 0;
            const verdi = Math.min(kap.max ?? 35, Math.max(kap.min ?? 5, maal + forskyvning));
            if (kap.value === verdi && e.available !== false) { ferdige[id] = true; satt += 1; continue; }
            try {
              await e.setCapabilityValue({ capabilityId: 'target_temperature', value: verdi });
              ferdige[id] = true;
              satt += 1;
              skrevetNaa();
              this.app.log(`Nødregulering: ${e.name} satt til ${verdi} °C`);
            } catch (feilen) {
              feil += 1;
              this.app.log(`Nødregulering: kunne ikke sette ${e.name} til ${verdi} °C: ${feilen.message}`);
            }
          }
          post.ok = satt > 0 && !feil;
          (post.ok ? ut.rom : ut.feilet).push(navn);
        } catch (e) {
          ut.feilet.push(navn);
          this.app.log(`Nødregulering: ${navn} lot seg ikke regulere: ${e && e.message ? e.message : e}`);
        }
      }
    })();
    let tidtaker;
    const frist = new Promise((ferdig) => { tidtaker = setTimeout(() => ferdig('frist'), fristMs); });
    try {
      const svar = await Promise.race([jobb.then(() => 'ferdig'), frist]);
      if (svar === 'frist') {
        // Det som ikke er skrevet ennå, skrives ikke når Homey omsider svarer: da kan vanlig
        // styring være i gang igjen.
        avbrutt = true;
        ut.frist = true;
        jobb.catch(() => {});
        this.app.log('Nødregulering: Homey svarte ikke innen fristen');
      }
    } finally {
      clearTimeout(tidtaker);
    }
    // Et øyeblikksbilde: et forsøk som fortsetter etter fristen, skal ikke endre svaret i ettertid.
    return { ...ut, rom: ut.rom.slice(), feilet: ut.feilet.slice(), pause: ut.pause.slice() };
  }

  /**
   * Det som sies om berederen gjennom en rekke av feil. Det som er gjort tidligere, står: «slått
   * på» blir ikke til «ingenting». Men et forsøk som ikke gikk, rettes når releet senere er sett
   * på — for eksempel fordi du slo det på for hånd.
   * @param {string} foer det som gjaldt @param {string} naa svaret fra HusKobling.slippVedSvikt
   */
  static berederstatus(foer, naa) {
    if (naa === 'paa') return 'sluppet';
    // Berederens egne regler går som før: da gjelder ikke lenger det som ble sagt om releet.
    if (naa === 'styres') return 'styres';
    if (naa !== 'ingenting') return naa;
    if (foer === 'feilet' || foer === 'bedt') return 'sluppet';   // appen har ikke lenger ansvaret: releet er sett på
    return foer === 'ukjent' || foer === 'styres' ? 'ingenting' : foer;
  }

  /**
   * Bildet de andre leser (oversikten, widgetene, enheten) er fra siste tick som gikk bra. Mens
   * styringen ikke virker, sier det hva som skjer — ellers ville alt sett normalt ut.
   * @param {object|null} vakt Motorvakt.bilde(), eller null når styringen virker
   */
  merkSvikt(vakt) {
    this.svikt = vakt && vakt.avvik ? vakt : null;
    if (!vakt) this.nod = null;       // rekka av feil er over: neste gang begynner nødreguleringen forfra
    const b = this.bilde;
    if (!b || !this.svikt) return;
    b.vakt = this.svikt;
    b.forklaring = this.svikt.avvik.tekst;
    b.avvik = [this.svikt.avvik].concat((b.avvik || []).filter((a) => a.id !== this.svikt.avvik.id));
  }

  /** Bildet til API-et: også før motoren har regnet første gang, sies det fra om styringen ikke virker. */
  bildeUt() {
    if (this.bilde) return this.bilde;
    const b = { status: 'starter', soner: [] };
    return this.svikt ? { ...b, vakt: this.svikt, forklaring: this.svikt.avvik.tekst, avvik: [this.svikt.avvik] } : b;
  }

  async hentVaer(naa) {
    const lat = this.homey.geolocation.getLatitude();
    const lon = this.homey.geolocation.getLongitude();
    const brukeragent = `Stromstyrer-Homey/${this.app.manifest.version} github.com/SebastianKristo/ki-strom`;
    const foer = [this.vaer.hentetMs, this.vaer.ventTilMs];
    const antall = await hentVaer(this.vaer, lat, lon, naa, (adresse, valg) => fetch(adresse, valg), brukeragent);
    // Lagres også når varselet bare er bekreftet uendret, eller MET har bedt oss vente: da
    // spør ikke appen på nytt med en gang etter en omstart.
    if (antall || foer[0] !== this.vaer.hentetMs || foer[1] !== this.vaer.ventTilMs) this.homey.settings.set('vaer', this.vaer.lagring());
    if (antall) this.app.log(`Hentet værvarsel: ${antall} punkter`);
  }

  // ------------------------------------------------------------------
  //  Oppsett
  // ------------------------------------------------------------------
  /** Termostatene i Homey, med sone og hva de kan måle. */
  async termostater() {
    const api = await this.app.api();
    const enheter = await api.devices.getDevices();
    const soner = await api.zones.getZones().catch(() => ({}));
    return Object.values(enheter)
      .filter((e) => (e.capabilities || []).includes('target_temperature'))
      .map((e) => ({
        id: e.id, navn: e.name, sone: (soner[e.zone] && soner[e.zone].name) || 'Uten sone',
        harTemp: e.capabilities.includes('measure_temperature'), harEffekt: e.capabilities.includes('measure_power'),
        klasse: e.class,
      }))
      .sort((a, b) => a.sone.localeCompare(b.sone, 'no') || a.navn.localeCompare(b.navn, 'no'));
  }

  /** Temperatursensorer som kan være utetemperatur. */
  async temperatursensorer() {
    const api = await this.app.api();
    const enheter = await api.devices.getDevices();
    return Object.values(enheter)
      .filter((e) => (e.capabilities || []).includes('measure_temperature') && !(e.capabilities || []).includes('target_temperature'))
      .map((e) => ({ id: e.id, navn: e.name, verdi: MotorKobling.verdi(enheter, { enhet: e.id, kap: 'measure_temperature' }) }))
      .sort((a, b) => a.navn.localeCompare(b.navn, 'no'));
  }

  /**
   * Forslag til rom: ett per Homey-sone som har termostater. Rom som alt er satt opp
   * beholder innstillingene sine; bare termostatlista oppdateres.
   */
  async forslag() {
    const termostater = await this.termostater();
    const eksisterende = Object.fromEntries(this.innstillinger().soner.map((s) => [s.key, s]));
    const api = await this.app.api();
    const alle = await api.devices.getDevices();
    const sonenavn = await api.zones.getZones().catch(() => ({}));
    const kontakter = new Map();
    for (const e of Object.values(alle)) {
      if (!(e.capabilities || []).includes('alarm_contact') || !/vindu|window|veranda|terrasse|balkong|ytterd/i.test(e.name || '')) continue;
      const navn = (sonenavn[e.zone] && sonenavn[e.zone].name) || 'Uten sone';
      kontakter.set(navn, (kontakter.get(navn) || []).concat([e.id]));
    }
    const grupper = new Map();
    for (const t of termostater) {
      if (t.klasse === 'car' || /bil|car|tesla/i.test(t.navn)) continue;      // bilens klima er ikke et rom
      if (!grupper.has(t.sone)) grupper.set(t.sone, []);
      grupper.get(t.sone).push(t);
    }
    const ut = [];
    for (const [sone, liste] of grupper) {
      const key = nokkel(sone);
      const navnene = liste.map((t) => t.navn).join(' ');
      const type = VARMEPUMPE_NAVN.test(navnene) ? 'varmepumpe' : liste.every((t) => TREG_NAVN.test(t.navn)) ? 'gulv' : VANNBAAREN_NAVN.test(navnene) && liste.length === 1 ? 'vannbaaren' : 'panel';
      const bad = /bad|dusj/i.test(sone);
      const sjelden = /\bdo\b|toalett|vaskerom|vaskegang|bod|gang/i.test(sone) && !/trappegang/i.test(sone);
      const ny = {
        key, navn: sone, type, prio: bad ? 2 : sjelden ? 4 : 3,
        nominell: Math.round(liste.length * (type === 'gulv' ? 0.6 : 1.0) * 10) / 10,
        profil: bad ? 'konstant' : sjelden ? 'sjelden' : 'fellesrom',
        dag: bad ? 24 : sjelden ? 20 : 22, natt: bad ? 24 : sjelden ? 18 : 19,
        aktiv: true, styrt: true,
        ...(eksisterende[key] || {}),
        termostater: liste.map((t) => t.id),
        termostatnavn: liste.map((t) => t.navn),
        effekt: liste.filter((t) => t.harEffekt).map((t) => ({ enhet: t.id, kap: 'measure_power' })),
      };
      // Vindu- og ytterdørsensorer i samme sone foreslås, hvis rommet ikke alt har noen.
      if (!ny.aapning) ny.aapning = (kontakter.get(sone) || []).map((id) => ({ enhet: id, kap: 'alarm_contact' }));
      if (!ny.temp) {
        const medTemp = liste.find((t) => t.harTemp);
        ny.temp = medTemp ? { enhet: medTemp.id, kap: 'measure_temperature' } : null;
      }
      ut.push(ny);
    }
    return ut.sort((a, b) => a.navn.localeCompare(b.navn, 'no'));
  }

  /** Glem det som er lært om et rom (eller alle): 'laering' = rommodellen, 'justering' = dine justeringer. */
  /**
   * Diagnose: alt appen vet om hvert rom og enhetene i det, funnene om hvorfor et rom ikke
   * læres, og en rapport i klartekst. Leser enhetene på nytt fra Homey.
   */
  async diagnose(naa = Date.now()) {
    const { funn, somTekst } = require('../lib/diagnose');
    const api = await this.app.api();
    const enheter = await api.devices.getDevices();
    const maalinger = this.maalinger(enheter, naa);
    const beskriv = (id, rolle) => {
      const e = enheter[id];
      if (!e) return { id, rolle, navn: `(finnes ikke: ${id})`, tilgjengelig: false, mangler: true, kap: {} };
      return {
        id, rolle, navn: e.name, klasse: e.class, driver: e.driverId || e.driverUri || null,
        tilgjengelig: e.available !== false, utilgjengelig: e.unavailableMessage || null,
        kap: Object.fromEntries(Object.entries(e.capabilitiesObj || {}).map(([kid, k]) => [kid, {
          verdi: k.value ?? null, enhet: k.units || null, min: k.min ?? null, maks: k.max ?? null, steg: k.step ?? null,
          oppdatert: k.lastUpdated ? Date.parse(k.lastUpdated) || null : null,
        }])),
      };
    };
    const rom = this.motor.soner().map((s) => {
      const termostater = (s.termostater || []).map((id) => beskriv(id, 'termostat')).filter((e) => !e.mangler);
      const maalerId = Array.from(new Set((s.effekt || []).concat(s.effektmaalere || []).map((k) => k && k.enhet).filter(Boolean)));
      const maalere = maalerId.map((id) => (termostater.find((t) => t.id === id) || beskriv(id, 'effektmåler'))).filter((e) => !e.mangler && e.kap.measure_power)
        .map((e) => {
          const henger = MotorKobling.effektHenger(enheter, { enhet: e.id }, naa);
          const harValgt = (s.effektmaalere || []).some((k) => k && enheter[k.enhet] && !MotorKobling.effektHenger(enheter, k, naa));
          return { ...e, henger, erstattet: henger && harValgt, fra_teller_w: henger && !harValgt ? this.effektFraTeller(enheter, e.id, naa) : null };
        });
      const snitt = Boolean(s.temp && s.temp.enhet === 'snitt');
      const tempId = (!snitt && s.temp && s.temp.enhet && enheter[s.temp.enhet] ? s.temp.enhet : null) || (termostater[0] && termostater[0].id) || null;
      const tempEnhet = tempId ? (termostater.find((t) => t.id === tempId) || beskriv(tempId, 'temperatur')) : null;
      const kontakter = (s.aapning || []).map((k) => ({ ...beskriv(k.enhet, 'vindu/dør'), kontakt: k.kap || 'alarm_contact' }));
      const liste = new Map();
      for (const e of [...termostater, ...maalere, ...(tempEnhet ? [tempEnhet] : []), ...kontakter]) if (!liste.has(e.id)) liste.set(e.id, e);
      const r = {
        key: s.key, navn: s.navn || s.key, sone: s,
        termostater, maalere, kontakter,
        tempkilde: tempEnhet && !tempEnhet.mangler ? { enhet: tempEnhet, kap: (!snitt && s.temp && s.temp.kap) || 'measure_temperature', snitt } : null,
        maaling: maalinger[s.key] || {},
        modell: this.motor.modeller.modell(s.key),
        raa: this.motor.modeller.diagnose(s.key),
        tid: this.motor.t.diag[s.key] || null,
        styring: this.motor.t.sp[s.key] || null,
        // Det motoren bestemte sist, og hvorfor.
        valg: (((this.bilde || {}).soner || []).find((p) => p.key === s.key)) || null,
        enheter: Array.from(liste.values()),
      };
      r.funn = funn(r, naa);
      return r;
    });
    const b = this.bilde || {};
    const k = this.app.bilde || {};
    const i = this.innstillinger();
    // Hvor utetemperaturen kommer fra akkurat nå — en egen måler som ikke kan brukes, sies det fra om.
    const utekilde = !i.ute ? 'værvarsel'
      : b.ute_kilde === 'varsel' ? 'værvarsel — egen sensor brukes ikke nå'
        : b.ute_kilde === null ? 'egen sensor — gir ingen brukbar verdi nå' : 'egen sensor';
    const d = {
      versjon: this.app.manifest.version, ms: naa,
      rom: rom.map(({ termostater, maalere, kontakter, tempkilde, ...resten }) => resten),
      // Data som mangler eller ikke kan stemme akkurat nå (se Motor._avvik).
      avvik: (this.svikt && !b.vakt ? [this.svikt.avvik] : []).concat(b.avvik || []).map((a) => ({ grad: a.grad, tittel: a.tittel, tekst: a.tekst, siden: a.siden })),
      motor: {
        aktiv: b.aktiv, skygge: b.skygge, status: b.status, forklaring: b.forklaring, ute: b.ute, vind: b.vind,
        utekilde, ute_lest: i.ute ? (b.ute_lest ?? null) : undefined, vindkilde: i.vind ? 'egen måler' : 'værvarsel',
        reservasjoner: b.reservasjoner || [], budsjett: b.budsjett || null, plan_spart_kr: b.plan_spart_kr ?? null, spart: b.spart || null,
        valg: Object.fromEntries(['kapasitetIPlan', 'holdManuelle', 'laerAvJusteringer', 'holdTilSkifte', 'korreksjonTimer', 'vinduPauseMin', 'kjoligNattForvarmMin'].map((n) => [n, i[n]])),
      },
      strom: {
        nettselskap: k.nettselskap, prisomraade: k.prisomraade,
        tariff: k.nettleie && k.nettleie.tariff, kapasitetstrinn: k.nettleie && k.nettleie.kapasitetstrinn,
        snitt_topp_kw: k.nettleie && k.nettleie.snitt_topp_kw, topper: k.nettleie && k.nettleie.topper,
        maalt_fra: k.nettleie && k.nettleie.maalt_fra,
        time: k.time || null, maaler: k.maaler || null, problemer: k.problemer || [], merknader: k.merknader || [],
      },
      // Regnes huset som tomt? Uten navn: diagnosen deles gjerne med andre.
      hus: this.app.hus.bilde ? {
        modus: this.app.hus.bilde.modus, borte: this.app.hus.bilde.borte, borte_siden: this.app.hus.bilde.borte_siden, hjemkomst: this.app.hus.bilde.hjemkomst,
        hjemme: (this.app.hus.bilde.personer || []).filter((p) => p.hjemme === true).length,
        ute: (this.app.hus.bilde.personer || []).filter((p) => p.hjemme === false).length,
        ukjent: (this.app.hus.bilde.personer || []).filter((p) => p.hjemme === null).length,
      } : null,
      bereder: (this.app.hus.bilde && this.app.hus.bilde.bereder) || null,
      logg: (this.motor.t.logg || []).slice(-15).reverse(),
    };
    return { ...d, tekst: somTekst(d) };
  }

  /**
   * Læringsoversikten: hva appen har lært, hvor godt det treffer, og hva som mangler
   * (se lib/laeringsoversikt.js). Leser bare — ingenting endres og ingenting styres herfra.
   */
  laering(naa = Date.now()) {
    const profil = this.motor.profil;
    const i = this.innstillinger();
    const hus = (this.app.hus && this.app.hus.bilde) || null;
    return laeringsoversikt({
      ms: naa,
      idag: osloDato(naa),
      motor: { aktiv: Boolean(i.aktiv), skygge: Boolean(i.skygge) },
      laert: this.motor.laert(this.app.kalkulator || null),
      treff: { dogn1: profil.treff(naa, 1), dogn7: profil.treff(naa, 7), dogn30: profil.treff(naa, 30) },
      perDogn: profil.treffPerDogn(),
      rom: this.motor.romlaering(),
      drift: this.drift.oversikt(naa),
      vaner: hus && hus.vaner ? { bilde: hus.vaner, forslag: hus.forslag || [] } : null,
    });
  }

  glem(hva, key) {
    if (hva === 'justering') this.motor.glemJusteringer(key || null);
    else this.motor.glemLaering(key || null);
    this.lagre();
  }

  /**
   * Temperaturen i en overstyring går rett til termostaten, så den må være et tall fra 5 til
   * 30 °C — uansett om den kommer fra en Flow, API-et eller en widget. Alt annet avvises før noe
   * er endret: 0 fra et tomt felt ville styrt rommet mot termostatens laveste temperatur.
   */
  _overstyrTemp(temp) {
    const t = strengtTall(temp);
    if (!(t >= OVERSTYR_LAVEST && t <= OVERSTYR_HOYEST)) throw new Error(`Temperaturen må være mellom ${OVERSTYR_LAVEST} og ${OVERSTYR_HOYEST} °C`);
    return t;
  }

  /** Varighet i minutter: standarden når den ikke er oppgitt, ellers et tall fra 1 til 1440. */
  _minutter(minutter, standard, hva) {
    if (mangler(minutter) || minutter === 0) return standard;
    const min = strengtTall(minutter);
    if (!(min >= 1 && min <= LENGSTE_MIN)) throw new Error(`${hva} må være mellom 1 og ${LENGSTE_MIN} minutter`);
    return min;
  }

  _rom(key) {
    if (!this.motor.soner().some((s) => s.key === key)) throw new Error(`Ukjent rom: ${key}`);
  }

  /** Sett et rom til en temperatur en stund (to timer når varigheten ikke er oppgitt). */
  overstyr(key, temp, minutter) {
    this._rom(key);
    const t = this._overstyrTemp(temp);
    const min = this._minutter(minutter, 120, 'Varigheten');
    this.motor.overstyr(key, t, min, Date.now());
    this.lagre();
  }

  pause(key, minutter) {
    this._rom(key);
    const min = this._minutter(minutter, 60, 'Pausen');
    this.motor.pause(key, min, Date.now());
    this.lagre();
  }

  gjenoppta(key) {
    this.motor.gjenoppta(key || null);
    this.lagre();
  }

  hold(key, temp) {
    this._rom(key);
    this.motor.hold(key, this._overstyrTemp(temp), Date.now());
    this.lagre();
  }

  fjernOverstyring(key) {
    this.motor.fjernOverstyring(key || null);
    this.lagre();
  }
}

module.exports = { MotorKobling, nokkel };
