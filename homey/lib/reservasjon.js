'use strict';

/**
 * Effektreservasjoner: plass i timen holdt av til en last appen ikke styrer selv
 * (tørketrommel, oppvaskmaskin, badstue). En Flow ber om plass, varmen viker om det trengs,
 * og når timen holder med lasten regnet inn, sies det fra én gang: «klar». Da starter Flowen lasten.
 *
 * Fram til lasten går, holdes hele effekten av. Når den går, vises den i husets øvrige forbruk,
 * og det som holdes av krymper tilsvarende — ellers ville den blitt regnet to ganger.
 * Appen slår aldri lasten av: en reservasjon som løper ut eller frigis, fjerner bare plassen.
 *
 * t.liste: [{ navn, kw, bedtMs, tilMs, klarMs, basisKw, regnet }]
 */
class Reservasjoner {
  constructor(tilstand) {
    this.t = tilstand;
    this.t.liste = Array.isArray(this.t.liste) ? this.t.liste : [];
  }

  static nokkel(navn) {
    return String(navn || '').trim().toLowerCase();
  }

  /** Be om plass. Samme navn erstatter den forrige; ulike navn summeres. */
  be(navn, watt, minutter, ms) {
    const rent = String(navn || '').trim();
    const kw = Number(watt) / 1000;
    const min = Number(minutter);
    if (!rent) throw new Error('Reservasjonen må ha et navn');
    if (!(kw > 0) || kw > 25) throw new Error('Effekten må være mellom 1 og 25 000 W');
    if (!(min >= 1) || min > 1440) throw new Error('Varigheten må være mellom 1 og 1440 minutter');
    this.frigi(rent);
    this.t.liste.push({ navn: rent, kw, bedtMs: ms, tilMs: ms + min * 60000, klarMs: null, basisKw: null, regnet: false });
  }

  frigi(navn) {
    const foer = this.t.liste.length;
    this.t.liste = this.t.liste.filter((r) => Reservasjoner.nokkel(r.navn) !== Reservasjoner.nokkel(navn));
    return this.t.liste.length < foer;
  }

  /** Det som holdes av for én reservasjon nå (kW). */
  static holdt(r, uregulertKw) {
    if (r.klarMs === null || r.basisKw === null || !Number.isFinite(uregulertKw)) return r.kw;
    return Math.max(0, r.kw - Math.max(0, uregulertKw - r.basisKw));
  }

  /** Samlet effekt som skal holdes av i motorens regnestykke nå (kW). */
  kw(ms, uregulertKw = null) {
    let sum = 0;
    for (const r of this.t.liste) {
      if (ms >= r.tilMs) continue;
      r.regnet = true;
      sum += Reservasjoner.holdt(r, uregulertKw);
    }
    return Math.round(sum * 1000) / 1000;
  }

  /**
   * Etter motorens regnestykke: fjern utløpte, og si fra om dem som har fått plass.
   * @param {boolean} inn.holder timen ligger an til å holde grensen med reservasjonene regnet inn
   * @param {number|null} inn.uregulertKw husets øvrige forbruk nå
   * @returns {Array} [{type: 'klar'|'utlopt', navn, watt}]
   */
  tick(ms, { holder, uregulertKw = null }) {
    const hendelser = [];
    for (const r of this.t.liste) {
      if (ms >= r.tilMs) { hendelser.push({ type: 'utlopt', navn: r.navn, watt: Math.round(r.kw * 1000) }); continue; }
      if (r.klarMs === null && r.regnet && holder) {
        r.klarMs = ms;
        r.basisKw = Number.isFinite(uregulertKw) ? uregulertKw : null;
        hendelser.push({ type: 'klar', navn: r.navn, watt: Math.round(r.kw * 1000) });
      }
    }
    this.t.liste = this.t.liste.filter((r) => ms < r.tilMs);
    return hendelser;
  }

  bilde(ms, uregulertKw = null) {
    return this.t.liste.filter((r) => ms < r.tilMs).map((r) => ({
      navn: r.navn,
      watt: Math.round(r.kw * 1000),
      holdt_w: Math.round(Reservasjoner.holdt(r, uregulertKw) * 1000),
      klar: r.klarMs !== null,
      til: new Date(r.tilMs).toISOString(),
    }));
  }
}

module.exports = { Reservasjoner };
