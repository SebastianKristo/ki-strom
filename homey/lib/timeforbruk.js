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

class Timeforbruk {
  constructor() {
    this.time = null;      // timens start (ms)
    this.kwh = 0;
    this.sist = null;      // {ms, w}
  }

  /** Legg til tiden siden forrige måling. Returnerer kWh hittil i timen `ms` ligger i, eller null uten effekt. */
  oppdater(ms, watt) {
    const time = Math.floor(ms / TIME_MS) * TIME_MS;
    if (this.time !== time) {
      // Ny time: det som ligger etter timeskiftet, hører til den nye.
      const forrige = this.sist;
      this.time = time;
      this.kwh = forrige && ms - forrige.ms <= MAKS_HULL_MS ? (forrige.w / 1000) * ((ms - Math.max(forrige.ms, time)) / TIME_MS) : 0;
    } else if (this.sist && ms > this.sist.ms && ms - this.sist.ms <= MAKS_HULL_MS) {
      this.kwh += (this.sist.w / 1000) * ((ms - this.sist.ms) / TIME_MS);
    }
    if (!Number.isFinite(watt) || watt < 0) { this.sist = null; return this.sist === null && this.kwh === 0 ? null : this.kwh; }
    this.sist = { ms, w: watt };
    return this.kwh;
  }
}

module.exports = { Timeforbruk };
