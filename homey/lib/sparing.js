'use strict';

/**
 * Sparerapporten: hva styringen faktisk har spart, måned for måned.
 *
 * Romvarme: det ovnene virkelig brukte (målt effekt × timens pris) mot det samme rommet holdt
 * på komforttemperaturen hele døgnet, regnet med rommets lærte modell i været som faktisk var.
 * Bare rom som er lært og har effektmåling telles — for de andre finnes det ikke noe å regne med.
 *
 * Bereder: de samme kilowattimene til døgnets snittpris (en bereder uten styring varmer når
 * vannet brukes, spredt over døgnet) mot det de faktisk kostet.
 *
 * Kapasitetsleddet er ikke med: hvilket trinn huset ville havnet på uten styring, kan ikke måles.
 */

const MAKS_HULL_MS = 5 * 60000;
const rund = (v, n = 2) => Math.round(v * 10 ** n) / 10 ** n;
const tom = () => ({ rom_kwh: 0, rom_kr: 0, ref_kwh: 0, ref_kr: 0, vvb_kwh: 0, vvb_kr: 0, vvb_ref_kr: 0, timer: 0, fra: null });

class Sparing {
  /** @param {object} tilstand { mnd: {'2026-12': {...}}, sist_ms } */
  constructor(tilstand = {}) {
    this.m = tilstand;
    this.m.mnd = this.m.mnd || {};
  }

  /**
   * Ett steg (kalles hvert minutt).
   * @param {object} inn
   * @param {number} inn.ms
   * @param {string} inn.maaned 'ÅÅÅÅ-MM' i norsk tid
   * @param {number|null} inn.pris kr/kWh denne timen
   * @param {number|null} inn.dagsnitt døgnets snittpris, kr/kWh
   * @param {Array<{faktiskKw: number, refKw: number}>} inn.rom bare rom der begge tallene finnes
   * @param {number|null} inn.berederKw
   */
  tick({ ms, maaned, pris, dagsnitt = null, rom = [], berederKw = null }) {
    const sist = this.m.sist_ms;
    this.m.sist_ms = ms;
    if (!sist || ms <= sist || ms - sist > MAKS_HULL_MS || !Number.isFinite(pris)) return;
    const dt = (ms - sist) / 3600000;
    const a = this.m.mnd[maaned] || (this.m.mnd[maaned] = tom());
    if (a.fra === null) a.fra = ms;
    a.timer = rund(a.timer + dt, 4);
    for (const r of rom) {
      if (!Number.isFinite(r.faktiskKw) || !Number.isFinite(r.refKw)) continue;
      a.rom_kwh = rund(a.rom_kwh + Math.max(0, r.faktiskKw) * dt, 5);
      a.rom_kr = rund(a.rom_kr + Math.max(0, r.faktiskKw) * dt * pris, 5);
      a.ref_kwh = rund(a.ref_kwh + Math.max(0, r.refKw) * dt, 5);
      a.ref_kr = rund(a.ref_kr + Math.max(0, r.refKw) * dt * pris, 5);
    }
    if (Number.isFinite(berederKw) && berederKw > 0 && Number.isFinite(dagsnitt)) {
      a.vvb_kwh = rund(a.vvb_kwh + berederKw * dt, 5);
      a.vvb_kr = rund(a.vvb_kr + berederKw * dt * pris, 5);
      a.vvb_ref_kr = rund(a.vvb_ref_kr + berederKw * dt * dagsnitt, 5);
    }
    // Ett år og litt holder
    const alle = Object.keys(this.m.mnd).sort();
    for (const k of alle.slice(0, Math.max(0, alle.length - 14))) delete this.m.mnd[k];
  }

  /** Én måned i tall, eller null når ingenting er målt. */
  maaned(maaned) {
    const a = this.m.mnd[maaned];
    if (!a || a.timer <= 0) return null;
    const rom = a.ref_kr - a.rom_kr;
    const bereder = a.vvb_ref_kr - a.vvb_kr;
    return {
      maaned, kr: rund(rom + bereder), rom_kr: rund(rom), bereder_kr: rund(bereder),
      rom_kwh_spart: rund(a.ref_kwh - a.rom_kwh, 1), rom_kwh: rund(a.rom_kwh, 1), bereder_kwh: rund(a.vvb_kwh, 1),
      dager: rund(a.timer / 24, 1), fra: a.fra,
    };
  }

  /** Denne måneden og den forrige, til innsynet. `rom`: hvor mange rom som er med, av hvor mange. */
  bilde(maaned, forrige, rom = null) {
    const naa = this.maaned(maaned);
    return { ...(naa || { maaned, kr: 0, rom_kr: 0, bereder_kr: 0, rom_kwh_spart: 0, rom_kwh: 0, bereder_kwh: 0, dager: 0, fra: null }), rom_med: rom ? rom.med : null, rom_totalt: rom ? rom.totalt : null, forrige: this.maaned(forrige) };
  }
}

module.exports = { Sparing };
