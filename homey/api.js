'use strict';

/**
 * Appens lokale API: http://<homey>/api/app/no.kristo.kienergi/<sti>
 *
 * Brukes av innstillingssiden, og av Home Assistant i «kontrollversjon» (med en API-nøkkel
 * fra Homey som Bearer-token). Alt her er en tynn inngang til app.js.
 */

const { osloMaaned } = require('./lib/kalender');

const NOKLER = ['nettselskap', 'boligtype', 'harNorgespris', 'avgiftssone', 'sikringstrinn', 'varselTerskelKw',
  'energileddDagEksMva', 'energileddNattEksMva', 'egneTrinn', 'prisomraade', 'norgesprisAvtaler',
  'maalerEnhet', 'effektKapabilitet', 'energiKapabilitet'];

module.exports = {
  async status({ homey }) {
    return homey.app.status();
  },

  async priser({ homey }) {
    return homey.app.priser();
  },

  async nettselskap({ homey }) {
    return homey.app.nettselskap();
  },

  async enheter({ homey }) {
    return homey.app.maalere();
  },

  async hentInnstillinger({ homey }) {
    return homey.app.innstillinger();
  },

  async motor({ homey }) {
    return homey.app.motor.bilde || { status: 'starter', soner: [] };
  },

  /** Alt som trengs for å finne ut hvorfor et rom ikke læres: funn, enhetsdata og en rapport i klartekst. */
  async diagnose({ homey }) {
    return homey.app.motor.diagnose();
  },

  /** Læringsoversikten: hva appen har lært, hvor godt det treffer, og hva som mangler. Leser bare. */
  async laering({ homey }) {
    return homey.app.motor.laering();
  },

  async hentMotorinnstillinger({ homey }) {
    return homey.app.motor.innstillinger();
  },

  async settMotorinnstillinger({ homey, body }) {
    const svar = homey.app.motor.settInnstillinger(body || {});
    await homey.app.regnNaa();
    return svar;
  },

  async glem({ homey, body }) {
    homey.app.motor.glem(body && body.hva, body && body.rom);
    await homey.app.regnNaa();
    return { ok: true };
  },

  async termostater({ homey }) {
    return homey.app.motor.termostater();
  },

  async temperatursensorer({ homey }) {
    return homey.app.motor.temperatursensorer();
  },

  async romforslag({ homey }) {
    return homey.app.motor.forslag();
  },

  /** body: { rom, temp, minutter } — eller { rom, temp, hold: true } for å holde inntil videre */
  async overstyr({ homey, body }) {
    // Verdiene sendes videre som de kom: koblingen avgjør hva som er et tall (null og '' er ikke 0).
    const b = body || {};
    if (b.hold) homey.app.motor.hold(b.rom, b.temp);
    else homey.app.motor.overstyr(b.rom, b.temp, b.minutter);
    const svar = { ok: true };
    await homey.app.regnNaa();
    return svar;
  },

  /** body: { rom } — uten rom fjernes alle overstyringer. */
  async fjernOverstyring({ homey, body }) {
    homey.app.motor.fjernOverstyring(body && body.rom);
    const svar = { ok: true };
    await homey.app.regnNaa();
    return svar;
  },

  /** body: { rom, minutter } — pause varmen i et rom */
  async pause({ homey, body }) {
    const b = body || {};
    homey.app.motor.pause(b.rom, b.minutter);
    await homey.app.regnNaa();
    return { ok: true };
  },

  /** body: { rom } — uten rom gjenopptas alle */
  async gjenoppta({ homey, body }) {
    homey.app.motor.gjenoppta(body && body.rom);
    await homey.app.regnNaa();
    return { ok: true };
  },

  /** body: { hva: 'naa'|'pause'|'billigst'|'vanlig', timer, antall, tid } */
  async lading({ homey, body }) {
    const b = body || {};
    homey.app.hus.ladehandling(b.hva, b);
    await homey.app.regnNaa();
    return { ok: true };
  },

  /** Prisene time for time i dag og i morgen, med nivå (billig / normal / dyr). */
  async prisdag({ homey }) {
    const p = homey.app.prisdag(Date.now());
    const ut = (liste) => liste.map((x) => ({ start: new Date(x.start).toISOString(), pris: x.pris, nivaa: x.nivaa }));
    return { nivaa: p.nivaa, idag: ut(p.idag), imorgen: ut(p.imorgen) };
  },

  /** body: { navn, watt, minutter } — hold av effekt til en last appen ikke styrer */
  async reserver({ homey, body }) {
    const b = body || {};
    homey.app.motor.reserver(b.navn, b.watt, b.minutter);
    await homey.app.regnNaa();
    return { ok: true };
  },

  /** body: { navn } */
  async frigi({ homey, body }) {
    const fantes = homey.app.motor.frigiReservasjon(body && body.navn);
    await homey.app.regnNaa();
    return { ok: true, fantes };
  },

  async hus({ homey }) {
    return homey.app.hus.bilde || { modus: 'starter', personer: [] };
  },

  async hentHusinnstillinger({ homey }) {
    return homey.app.hus.innstillinger();
  },

  async settHusinnstillinger({ homey, body }) {
    const svar = homey.app.hus.settInnstillinger(body || {});
    await homey.app.regnNaa();
    return svar;
  },

  async personkilder({ homey }) {
    return homey.app.hus.personkilder();
  },

  async brytere({ homey }) {
    return homey.app.hus.brytere();
  },

  async alleEnheter({ homey }) {
    return homey.app.hus.alleEnheter();
  },

  /** body: { paa } */
  async bortemodus({ homey, body }) {
    homey.app.hus.settBorte(Boolean(body && body.paa));
    const svar = { ok: true };
    await homey.app.regnNaa();
    return svar;
  },

  /** body: { tid } — «HH:MM» (neste gang det inntreffer) eller et tidspunkt i millisekunder. */
  async hjemkomst({ homey, body }) {
    const svar = { hjemkomst: homey.app.hus.settHjemkomst((body || {}).tid) };
    await homey.app.regnNaa();
    return svar;
  },

  /** body: { svar } — 'bort' eller 'hjemme' */
  async helg({ homey, body }) {
    const svar = { tekst: homey.app.hus.svarHelg(body && body.svar) };
    await homey.app.regnNaa();
    return svar;
  },

  /** body: { til } — tidspunkt (ISO eller ms) huset skal være varmt igjen, eller tomt for ferie uten sluttdato */
  async ferie({ homey, body }) {
    const svar = { hjemkomst: homey.app.hus.settFerie(body && body.til) };
    await homey.app.regnNaa();
    return svar;
  },

  async forleng({ homey }) {
    homey.app.hus.forleng();
    const svar = { ok: true };
    await homey.app.regnNaa();
    return svar;
  },

  /** body: { handling: 'boost' | 'avbryt' | 'tving', minutter } */
  async bereder({ homey, body }) {
    const b = body || {};
    homey.app.hus.berederHandling(b.handling, { minutter: b.minutter, timer: b.timer, til: b.til });
    const svar = { ok: true };
    await homey.app.regnNaa();
    return svar;
  },

  /** Bare kjente nøkler tas imot; resten av innstillingene står urørt. */
  async settInnstillinger({ homey, body }) {
    const ny = { ...homey.app.innstillinger() };
    for (const k of NOKLER) {
      if (body && Object.prototype.hasOwnProperty.call(body, k)) ny[k] = body[k];
    }
    if (body && Object.prototype.hasOwnProperty.call(body, 'startTopper')) {
      // Toppene fra før appen begynte å måle gjelder bare måneden de legges inn i.
      const topper = (Array.isArray(body.startTopper) ? body.startTopper : []).map(Number).filter((x) => Number.isFinite(x) && x > 0 && x < 100).slice(0, 3);
      const endret = JSON.stringify(topper) !== JSON.stringify(ny.startTopper || []);
      ny.startTopper = topper;
      if (!topper.length) ny.startMaaned = null;
      else if (endret || !ny.startMaaned) ny.startMaaned = osloMaaned(Date.now());
    }
    homey.settings.set('innstillinger', ny);
    const svar = ny;
    await homey.app.regnNaa();
    return svar;
  },
};
