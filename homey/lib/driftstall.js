'use strict';

/**
 * Driftstall: hvor godt går det, målt i det som faktisk skjer?
 *
 * Per døgn føres det:
 *
 *   - for hvert rom appen styrer: hvor lenge temperaturen er målt, hvor langt under kravet den
 *     lå i snitt, hvor lenge den lå mer enn 1 °C under kravet eller mer enn 1,5 °C over målet,
 *     og største oversving
 *   - hvor mange settpunkt og brytere appen skrev, og hvor mange forsøk som feilet
 *   - hvor lenge strømmåleren manglet, og hvor mange timer som endte over timens grense
 *
 * Tallene er observasjoner. Ingenting her påvirker hva appen gjør, og ingenting herfra flytter
 * en grense. De føres også i skyggemodus, så det finnes et «før» å sammenligne med.
 * 35 døgn huskes.
 */

const kal = require('./kalender');

const MIN = 60000;
const TIME = 60 * MIN;
const MAKS_STEG = 3 * MIN;            // lengre hull enn dette mellom to tick regnes ikke som tid
const DOGN_HUSKES = 35;
const TIDLIGST = Date.UTC(2020, 0, 1);   // en klokke som står før dette, er ikke stilt ennå
const FOR_KALDT = 1.0;                // °C under kravet
const FOR_VARMT = 1.5;                // °C over målet
const MAAL_FALLER = 0.5;              // °C per time: så fort «målet» får følge en senking ned
const OVER_GRENSEN = 0.05;            // kWh: en time regnes som over grensen først når den er så mye over

const rund = (v, n = 2) => Math.round(v * 10 ** n) / 10 ** n;
const tomDag = () => ({ mi: 0, st: 0, um: 0, sk: 0, sf: 0, br: 0, bf: 0, to: 0, ok: 0, rom: {} });
const tomtRom = () => ({ m: 0, a: 0, k: 0, v: 0, o: 0, u: 0 });

class Driftstall {
  /**
   * @param {object} tilstand {dager: {"ÅÅÅÅ-MM-DD": {mi, st, um, sk, sf, br, bf, to, ok, rom: {key: {m, a, k, v, o, u}}}}, sist, time, ref}
   */
  constructor(tilstand = {}) {
    this.m = tilstand && typeof tilstand === 'object' ? tilstand : {};
    const f = this.m;
    if (!f.dager || typeof f.dager !== 'object' || Array.isArray(f.dager)) f.dager = {};
    if (!f.ref || typeof f.ref !== 'object' || Array.isArray(f.ref)) f.ref = {};
    if (!f.time || !Number.isFinite(f.time.start)) f.time = null;
    if (!Number.isFinite(f.sist)) f.sist = null;
    for (const [k, v] of Object.entries(f.dager)) if (!v || typeof v !== 'object') delete f.dager[k];
  }

  _dag(ms) {
    const dato = kal.osloDato(ms);
    const f = this.m;
    if (!f.dager[dato]) {
      f.dager[dato] = tomDag();
      const alle = Object.keys(f.dager).sort();
      while (alle.length > DOGN_HUSKES) delete f.dager[alle.shift()];
      // Eldre enn alt som huskes (klokka har stått feil): føres ikke, og velter ingenting.
      if (!f.dager[dato]) return tomDag();
    }
    const dag = f.dager[dato];
    for (const [k, v] of Object.entries(tomDag())) if (k !== 'rom' && !Number.isFinite(dag[k])) dag[k] = v;
    if (!dag.rom || typeof dag.rom !== 'object') dag.rom = {};
    return dag;
  }

  /**
   * Ett tick, etter at motoren har regnet.
   * @param {object} inn
   * @param {number} inn.ms
   * @param {boolean} inn.styrer motoren styrer faktisk (på, og ikke i skyggemodus)
   * @param {boolean} inn.harMaaler husets effekt er målt nå
   * @param {Array} inn.soner motorbildets rom: [{key, temp, krav, mal, handling, styrt}]
   * @param {object|null} inn.time timens regnskap: {forbrukt, grense} i kWh
   */
  tick({ ms, styrer = false, harMaaler = true, soner = [], time = null }) {
    if (!Number.isFinite(ms) || ms < TIDLIGST) return;
    const f = this.m;
    if (Number.isFinite(f.sist) && ms < f.sist) f.time = null;                 // klokka er stilt tilbake
    const dt = Number.isFinite(f.sist) && ms > f.sist && ms - f.sist <= MAKS_STEG ? ms - f.sist : 0;
    f.sist = ms;

    // Timen som gikk: endte den over grensen? Det siste som ble sett av timen, er fasiten.
    const start = Math.floor(ms / TIME) * TIME;
    if (f.time && f.time.start !== start) {
      const over = f.time.forbrukt - f.time.grense;
      if (Number.isFinite(over) && over > OVER_GRENSEN) {
        const dag = this._dag(f.time.start);
        dag.to += 1;
        dag.ok = rund(Math.max(dag.ok, over), 2);
      }
      f.time = null;
    }
    if (time && Number.isFinite(time.forbrukt) && Number.isFinite(time.grense)) f.time = { start, forbrukt: rund(time.forbrukt, 3), grense: rund(time.grense, 3) };

    if (dt <= 0) return;
    const minutter = dt / MIN;
    const dag = this._dag(ms);
    dag.mi = rund(dag.mi + minutter);
    if (styrer) dag.st = rund(dag.st + minutter);
    if (!harMaaler) dag.um = rund(dag.um + minutter);

    const sett = new Set();
    for (const s of soner || []) {
      if (!s || !s.key || s.styrt === false) continue;
      sett.add(s.key);
      const rom = dag.rom[s.key] || (dag.rom[s.key] = tomtRom());
      if (!Number.isFinite(s.temp)) { rom.u = rund(rom.u + minutter); continue; }
      // Lufting og pause er villet: da er det ikke et avvik at rommet er kaldt.
      if (s.handling === 'lufting' || s.handling === 'pause' || s.handling === 'manuell') continue;
      const krav = Number.isFinite(s.krav) ? s.krav : null;
      const maal = Math.max(Number.isFinite(s.mal) ? s.mal : -Infinity, krav ?? -Infinity);
      if (krav === null || !Number.isFinite(maal)) continue;
      // «Målet» å måle oversving mot får bare falle langsomt: når programmet går fra dag til
      // natt, er rommet fortsatt varmt uten at noe har svingt over.
      const forrige = Number.isFinite(f.ref[s.key]) ? f.ref[s.key] : maal;
      const ref = Math.max(maal, forrige - MAAL_FALLER * (minutter / 60));
      f.ref[s.key] = rund(ref, 3);
      const under = Math.max(0, krav - s.temp);
      const over = s.temp - ref;
      rom.m = rund(rom.m + minutter);
      rom.a = rund(rom.a + under * minutter, 3);
      if (under > FOR_KALDT) rom.k = rund(rom.k + minutter);
      if (over > FOR_VARMT) rom.v = rund(rom.v + minutter);
      if (over > rom.o) rom.o = rund(over, 1);
    }
    for (const key of Object.keys(f.ref)) if (!sett.has(key)) delete f.ref[key];
  }

  /** Et settpunkt er forsøkt skrevet til en termostat. */
  settpunkt(ms, ok) {
    if (!Number.isFinite(ms) || ms < TIDLIGST) return;
    const dag = this._dag(ms);
    if (ok) dag.sk += 1; else dag.sf += 1;
  }

  /** En bryter (bereder, lader, håndklevarmer) er forsøkt slått av eller på. */
  bryter(ms, ok) {
    if (!Number.isFinite(ms) || ms < TIDLIGST) return;
    const dag = this._dag(ms);
    if (ok) dag.br += 1; else dag.bf += 1;
  }

  /**
   * Summert for de siste `dogn` døgnene (i dag medregnet), eller null uten data.
   * @returns {{dogn, fra, timer, styrt_andel, uten_maaler_min, settpunkt, settpunkt_feilet, brytere, brytere_feilet,
   *   timer_over, maks_over_kwh, rom: [{key, maalt_timer, snitt_under, for_kaldt_min, for_varmt_min, maks_over, uten_temp_min}]}}
   */
  sum(ms, dogn) {
    const fra = kal.osloDato(ms - (dogn - 1) * 24 * TIME);
    const til = kal.osloDato(ms);
    const dager = Object.keys(this.m.dager).filter((d) => d >= fra && d <= til).sort();
    if (!dager.length) return null;
    const ut = { ...tomDag(), rom: {} };
    for (const d of dager) {
      const dag = this.m.dager[d];
      for (const k of ['mi', 'st', 'um', 'sk', 'sf', 'br', 'bf', 'to']) ut[k] += Number(dag[k]) || 0;
      ut.ok = Math.max(ut.ok, Number(dag.ok) || 0);
      for (const [key, r] of Object.entries(dag.rom || {})) {
        const s = ut.rom[key] || (ut.rom[key] = tomtRom());
        for (const k of ['m', 'a', 'k', 'v', 'u']) s[k] += Number(r[k]) || 0;
        s.o = Math.max(s.o, Number(r.o) || 0);
      }
    }
    return {
      dogn,
      fra: dager[0],
      dager: dager.length,
      timer: rund(ut.mi / 60, 1),
      styrt_andel: ut.mi > 0 ? rund(ut.st / ut.mi, 2) : null,
      uten_maaler_min: Math.round(ut.um),
      settpunkt: ut.sk,
      settpunkt_feilet: ut.sf,
      brytere: ut.br,
      brytere_feilet: ut.bf,
      timer_over: ut.to,
      maks_over_kwh: rund(ut.ok, 2),
      rom: Object.entries(ut.rom).map(([key, r]) => ({
        key,
        maalt_timer: rund(r.m / 60, 1),
        snitt_under: r.m > 0 ? rund(r.a / r.m, 2) : null,        // °C under kravet, i snitt over målt tid
        for_kaldt_min: Math.round(r.k),
        for_varmt_min: Math.round(r.v),
        maks_over: rund(r.o, 1),
        uten_temp_min: Math.round(r.u),
      })),
    };
  }

  /** Til læringsoversikten: i dag så langt, siste sju døgn og siste tretti døgn (i dag medregnet). */
  oversikt(ms) {
    return { idag: this.sum(ms, 1), dogn7: this.sum(ms, 7), dogn30: this.sum(ms, 30) };
  }
}

module.exports = { Driftstall, FOR_KALDT, FOR_VARMT, DOGN_HUSKES };
