'use strict';

/**
 * Timens forbruk så langt, regnet fra effekten.
 *
 * Mange strømmålere oppdaterer kWh-registeret bare én gang i timen. Da står «forbruk denne
 * timen» på null helt til timen er over, og timebudsjettet tror at alt er igjen — selv om
 * huset bruker 7 kW. Effekten summeres derfor parallelt, og det høyeste av de to brukes.
 */

const TIME_MS = 3600000;
const MAKS_HULL_MS = 5 * 60000;      // lengre opphold enn dette summeres ikke: da vet vi ikke hva som skjedde
const OMSTART_HULL_MS = 20 * 60000;  // etter en omstart (oppdatering av appen) fylles et lengre hull med effekten fra før

class Timeforbruk {
  /**
   * @param {object|null} lagret det tilstand() ga før en omstart. Uten det ville timen sett ubrukt
   *   ut etter hver oppdatering av appen, og timebudsjettet ville trodd at alt var igjen.
   */
  constructor(lagret = null) {
    this.time = null;      // timens start (ms)
    this.kwh = 0;
    this.sist = null;      // {ms, w}
    this.hull = MAKS_HULL_MS;
    if (lagret && Number.isFinite(lagret.time) && Number.isFinite(lagret.kwh) && lagret.kwh >= 0) {
      this.time = lagret.time;
      this.kwh = lagret.kwh;
      this.sist = lagret.sist && Number.isFinite(lagret.sist.ms) && Number.isFinite(lagret.sist.w) ? { ms: lagret.sist.ms, w: lagret.sist.w } : null;
      this.hull = OMSTART_HULL_MS;      // gjelder den første målingen etter omstarten
    }
  }

  tilstand() {
    return { time: this.time, kwh: Math.round(this.kwh * 10000) / 10000, sist: this.sist };
  }

  /** Legg til tiden siden forrige måling. Returnerer kWh hittil i timen `ms` ligger i, eller null uten effekt. */
  oppdater(ms, watt) {
    const time = Math.floor(ms / TIME_MS) * TIME_MS;
    if (this.time !== time) {
      // Ny time: det som ligger etter timeskiftet, hører til den nye.
      const forrige = this.sist;
      this.time = time;
      this.kwh = forrige && ms - forrige.ms <= this.hull ? (forrige.w / 1000) * ((ms - Math.max(forrige.ms, time)) / TIME_MS) : 0;
    } else if (this.sist && ms > this.sist.ms && ms - this.sist.ms <= this.hull) {
      this.kwh += (this.sist.w / 1000) * ((ms - this.sist.ms) / TIME_MS);
    }
    this.hull = MAKS_HULL_MS;
    if (!Number.isFinite(watt) || watt < 0) { this.sist = null; return this.sist === null && this.kwh === 0 ? null : this.kwh; }
    this.sist = { ms, w: watt };
    return this.kwh;
  }
}

module.exports = { Timeforbruk };
