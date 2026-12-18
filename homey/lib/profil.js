'use strict';

/**
 * Forbruksprognosen: hva huset bruker utenom det motoren styrer, i snitt resten av timen.
 *
 * Kapasitetsleddet regnes av timens kWh. Det motoren trenger å vite, er derfor ikke hva huset
 * trekker om et kvarter, men hva det trekker i snitt fra nå og ut timen. Tre ting læres:
 *
 *   1. Mønsteret: snitt og spredning per ukedag og time, av femminutters snitt. Nye
 *      installasjoner har lite data per ukedag, så prognosen lener seg på «hverdag/helg + time»
 *      og «time» til ukedagen er lært. Helligdager på hverdager regnes som helg.
 *   2. Hvor lenge et avvik varer: bruker huset mer enn mønsteret akkurat nå (noen lager
 *      middag), holder det seg en stund. Hvor fort det dør ut (rho per kvarter), læres av
 *      hvordan det faktisk gikk.
 *   3. Hvor godt prognosen treffer: hvert femte minutt lagres prognosen for resten av timen, og
 *      ved timeslutt sjekkes den mot det huset faktisk brukte. Bommene gir reserven motoren
 *      holder av — for hver time på døgnet for seg, fordi middagstimen er vanskeligere å
 *      forutsi enn natta.
 *
 * Det som læres her, flytter bare på reserven og prognosen. Timens grense settes et annet sted.
 */

const { osloDeler, isoDato, erHelligdag } = require('./kalender');

const MIN = 60000;
const TIME = 60 * MIN;
const LUKE = 5 * MIN;
const MAKS_STEG = 3 * MIN;          // lengre hull enn dette mellom to målinger regnes ikke som målt tid
const ETA = 0.03;                   // hvor fort varigheten (rho) flytter seg
const RHO_MIN = 0.2;
const RHO_MAKS = 0.985;
const RESERVE_MIN = 0.15;
const RESERVE_MAKS = 1.5;
const TIMEVEKT_FULL = 40;           // så mange etterprøvde prognoser før en time på døgnet står på egne bein

const klem = (v, lav, hoy) => Math.min(hoy, Math.max(lav, v));
const rund = (v, n) => Math.round(v * 10 ** n) / 10 ** n;

/**
 * Snittet over de neste `minutter` av et avvik som dør ut med `rho` per kvarter.
 * 1 når avviket varer hele veien, mot 0 når det dør ut med en gang.
 */
function snittfaktor(rho, minutter) {
  const x = -Math.log(rho) * (minutter / 15);
  return x < 1e-6 ? 1 : (1 - Math.exp(-x)) / x;
}

class Lastprofil {
  /**
   * @param {object} tilstand { "<nøkkel>": {kw, n, v}, _: {rho, feil2, skjev, n, time, vent, akk, sist} }
   *   Tilstand fra før prognosen gjaldt resten av timen (`_.feil`, `_.ventende`) tas over:
   *   mønsteret og varigheten beholdes, og den gamle bommen er utgangspunktet for reserven.
   */
  constructor(tilstand = {}) {
    this.m = tilstand;
    if (!this.m._ || typeof this.m._ !== 'object') this.m._ = {};
    const f = this.m._;
    if (f.feil2 === undefined) f.feil2 = Number.isFinite(f.feil) ? f.feil ** 2 : null;
    delete f.feil;
    delete f.ventende;
    if (!Number.isFinite(f.rho)) f.rho = 0.75;
    f.rho = klem(f.rho, RHO_MIN, RHO_MAKS);
    if (!Number.isFinite(f.skjev)) f.skjev = 0;
    if (!Number.isFinite(f.n)) f.n = 0;
    if (!Array.isArray(f.vent)) f.vent = [];
    if (!Array.isArray(f.time) || f.time.length !== 24) f.time = Array.from({ length: 24 }, () => ({ f2: null, s: 0, n: 0 }));
    if (f.akk === undefined) f.akk = null;
    if (f.sist === undefined) f.sist = null;
  }

  static nokler(ms) {
    const d = osloDeler(ms);
    // En helligdag på en hverdag ligner en helgedag: den læres og varsles som helg, og holdes
    // utenfor ukedagens eget mønster. Ellers ville 17. mai på en mandag farget alle mandager,
    // og selve dagen blitt varslet som en arbeidsdag.
    if (d.ukedag < 5 && erHelligdag(isoDato(d.aar, d.mnd, d.dag))) return [`helg-${d.time}`, `t-${d.time}`];
    return [`${d.ukedag}-${d.time}`, `${d.ukedag >= 5 ? 'helg' : 'hverdag'}-${d.time}`, `t-${d.time}`];
  }

  /** Beholdt for kall som bare trenger ukedag-time-nøkkelen. */
  static nokkel(ms) {
    return Lastprofil.nokler(ms)[0];
  }

  /** Mønsterets forventning og spredning på tidspunktet: {kw, sigma, n} eller null når ingenting er lært. */
  monster(ms) {
    // Krymping: ukedagen teller fullt når den har nok data; ellers fylles det på fra de grovere nivåene.
    let vekt = 0;
    let kw = 0;
    let varians = 0;
    let igjen = 1;
    let nTotalt = 0;
    for (const nk of Lastprofil.nokler(ms)) {
      const rad = this.m[nk];
      if (!rad || !rad.n) continue;
      const w = igjen * Math.min(1, rad.n / 8);
      kw += w * rad.kw;
      varians += w * (rad.v || 0);
      vekt += w;
      igjen -= w;
      nTotalt += rad.n;
      if (igjen <= 0.01) break;
    }
    if (vekt < 0.2) return null;
    return { kw: kw / vekt, sigma: Math.sqrt(varians / vekt), n: nTotalt };
  }

  /** Én observasjon til mønsteret (kW), vanligvis et femminutters snitt. */
  laer(ms, kw) {
    if (!Number.isFinite(kw) || kw < 0) return;
    for (const nk of Lastprofil.nokler(ms)) {
      const rad = this.m[nk] || { kw, n: 0, v: 0 };
      const n = rad.n + 1;
      const alfa = Math.max(0.04, 1 / Math.min(n, 25));
      const avvik = kw - rad.kw;
      this.m[nk] = {
        kw: rund(rad.kw + alfa * avvik, 3),
        v: rund((1 - alfa) * ((rad.v || 0) + alfa * avvik * avvik), 4),
        n,
      };
    }
  }

  /**
   * Uregulert last akkurat nå (kW). Kalles hvert tick, omtrent én gang i minuttet.
   * Mater mønsteret med femminutters snitt, og etterprøver prognosene når timen er slutt.
   */
  observer(ms, kw) {
    if (!Number.isFinite(kw) || kw < 0 || !Number.isFinite(ms)) return;
    const f = this.m._;
    if (f.sist && ms === f.sist.ms) return;                       // samme tick to ganger
    if (f.sist && ms < f.sist.ms) { f.sist = null; f.akk = null; f.vent = []; }   // klokka er stilt tilbake
    // Målt tid siden forrige måling: lasten i mellom regnes som snittet av de to. Et lengre hull
    // (appen sto, måleren var borte) er ikke målt tid.
    let dt = 0;
    let snitt = kw;
    if (f.sist && ms - f.sist.ms <= MAKS_STEG) { dt = ms - f.sist.ms; snitt = (kw + f.sist.kw) / 2; }
    const forrige = ms - dt;
    f.sist = { ms, kw: rund(kw, 3) };

    // Fasit: det som er målt siden sist, legges til prognosene som venter. De timen er slutt for, sjekkes.
    if (dt > 0) {
      for (const p of f.vent) {
        const del = Math.min(ms, p.slutt) - Math.max(forrige, p.fra);
        if (del > 0) { p.sum += snitt * (del / MIN); p.tid += del; }
      }
    }
    if (f.vent.some((p) => ms >= p.slutt)) {
      for (const p of f.vent) if (ms >= p.slutt) this._fasit(p);
      f.vent = f.vent.filter((p) => ms < p.slutt);
    }

    // Mønsteret læres av femminutters snitt, ikke av enkeltmålinger.
    if (f.akk && dt > 0) { f.akk.sum += snitt * (dt / MIN); f.akk.tid += dt; }
    const luke = Math.floor(ms / LUKE);
    if (f.akk && f.akk.luke === luke) return;
    if (f.akk && f.akk.tid >= 2.5 * MIN) this.laer(f.akk.ms, f.akk.sum / (f.akk.tid / MIN));
    f.akk = { luke, ms, sum: 0, tid: 0 };

    // Ny femminuttersluke: prognosen for resten av timen lagres, så den kan sjekkes ved timeslutt.
    const slutt = Math.floor(ms / TIME) * TIME + TIME;
    if (slutt - ms < 10 * MIN) return;                           // for lite igjen av timen til å si noe
    const mo = this.monster(ms);
    f.vent.push({ fra: ms, slutt, kw: rund(this.prognose(ms, kw), 3), monster: mo ? rund(mo.kw, 3) : null, avvik: mo ? rund(kw - mo.kw, 3) : 0, sum: 0, tid: 0 });
    if (f.vent.length > 14) f.vent = f.vent.slice(-14);
  }

  /** Timen er slutt: hvor langt unna var prognosen? */
  _fasit(p) {
    const f = this.m._;
    if (!(p.tid >= 0.6 * (p.slutt - p.fra))) return;            // for lite målt til å være en fasit
    const fasit = p.sum / (p.tid / MIN);
    const bom = fasit - p.kw;                                    // over null: huset brukte mer enn varslet
    f.feil2 = rund(f.feil2 === null ? bom * bom : 0.97 * f.feil2 + 0.03 * bom * bom, 5);
    f.skjev = rund(0.97 * f.skjev + 0.03 * bom, 4);
    f.n += 1;
    const t = f.time[osloDeler(p.fra).time];
    const a = Math.max(0.03, 1 / (t.n + 1));
    t.f2 = rund(t.f2 === null ? bom * bom : (1 - a) * t.f2 + a * bom * bom, 5);
    t.s = rund((1 - a) * t.s + a * bom, 4);
    t.n += 1;
    // Varte avviket? Brukte huset mer enn varslet da det lå over mønsteret, varer avvik lenger
    // enn vi trodde; brukte det mindre, dør de fortere ut.
    if (Number.isFinite(p.monster) && Math.abs(p.avvik) > 0.15) {
      f.rho = rund(klem(f.rho + (ETA * bom * p.avvik) / (p.avvik * p.avvik + 0.05), RHO_MIN, RHO_MAKS), 3);
    }
  }

  /**
   * Forventet uregulert last (kW) i snitt fra nå og ut timen, gitt lasten nå.
   * Med `minutter` regnes snittet over så mange minutter i stedet.
   */
  prognose(ms, naaKw, minutter = null) {
    const mo = this.monster(ms);
    if (!mo || mo.n < 3) return Math.max(naaKw, 0.25);
    let igjen = minutter;
    if (igjen === null || igjen === undefined) { const d = osloDeler(ms); igjen = Math.max(1, 60 - d.minutt - d.sekund / 60); }
    return Math.max(0.15, mo.kw + (naaKw - mo.kw) * snittfaktor(this.m._.rho, igjen));
  }

  /**
   * Reserven motoren bør holde av (kW): hvor mye prognosen pleier å bomme med, pluss
   * skjevheten når den bommer mest én vei. Med `ms` brukes bommene for den timen på døgnet,
   * i den grad de er lært. `standard` gjelder til nok er lært. Alltid mellom 0,15 og 1,5 kW.
   */
  reserve(standard = 0.35, ms = null) {
    const f = this.m._;
    if (f.feil2 === null || f.n < 12) return standard;
    let f2 = f.feil2;
    let skjev = f.skjev;
    if (ms !== null && ms !== undefined) {
      const t = f.time[osloDeler(ms).time];
      if (t && t.f2 !== null) {
        const w = Math.min(1, t.n / TIMEVEKT_FULL);
        f2 = w * t.f2 + (1 - w) * f2;
        skjev = w * t.s + (1 - w) * skjev;
      }
    }
    return rund(klem(1.1 * Math.sqrt(f2) + Math.max(0, skjev), RESERVE_MIN, RESERVE_MAKS), 2);
  }

  /** Forventet last og usikkerhet i en hel time fram i tid (til varmeplanen): {kw, sigma} eller null. */
  time(ms) {
    const m = this.monster(ms + 30 * MIN);
    return m && m.n >= 3 ? { kw: m.kw, sigma: m.sigma } : null;
  }

  treffsikkerhet() {
    const f = this.m._;
    return { feil_kw: f.feil2 === null ? null : rund(Math.sqrt(f.feil2), 2), skjevhet_kw: rund(f.skjev, 2), varighet: f.rho, n: f.n };
  }

  /**
   * Det som er lært, time for time på døgnet (til læringsoversikten):
   * [{time, monster_kw, feil_kw, reserve_kw, n}] — `monster_kw` er snittet over ukedagene.
   */
  oversikt(standard = 0.35) {
    const f = this.m._;
    return f.time.map((t, time) => {
      const rad = this.m[`t-${time}`];
      // Et vilkårlig tidspunkt i riktig time: 1. januar 2026 kl. `time` norsk tid er vintertid (UTC+1).
      const ms = Date.UTC(2026, 0, 1, time - 1, 30);
      return {
        time,
        monster_kw: rad && rad.n ? rund(rad.kw, 2) : null,
        feil_kw: t.f2 === null ? null : rund(Math.sqrt(t.f2), 2),
        reserve_kw: this.reserve(standard, ms),
        n: t.n,
      };
    });
  }
}

module.exports = { Lastprofil, snittfaktor };
