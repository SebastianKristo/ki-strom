'use strict';

/**
 * Elbillading: bilen får effekten varmen ikke bruker.
 *
 * Laderen styres med en bryter (lad / ikke lad) og en ladestrøm i ampere. Hvert tick får
 * ladingen vite hvor mye effekt som er ledig etter at rommene har fått sitt, og velger det
 * høyeste trinnet som får plass. Den fortrenger aldri en ovn.
 *
 * Samme regler som Home Assistant-versjonen (lading.py), med rettelsene derfra:
 *  - ned går alltid med en gang; dødbånd og minsteavstand gjelder bare oppover
 *  - bilen regnes som styrt last, ikke som husets øvrige forbruk
 *  - det er målt ladeeffekt som telles, så en nesten full bil holder ikke av mer enn den bruker
 *  - batterinivået har hysterese: stopper ved øvre grense, starter igjen under den nedre
 *
 * Minstenivå (`minSoc`): er batteriet under dette når bilen står i laderen, har bilen forrang.
 * Da holdes effekten til laveste trinn av i motorens regnestykke, så varmen viker for bilen i
 * stedet for omvendt. Timegrensen gjelder fortsatt: bilen starter bare når timen holder.
 * Over minstenivået er det som før: bilen får det som er til overs, opp til `stoppVed`.
 *
 * Lader uten strømstyring (bare av/på, f.eks. en bil-enhet): da er det ett trinn, med effekten
 * `fastKw` til den faktiske ladeeffekten er målt.
 */

const { osloDeler } = require('./kalender');
const { minutter, mellom, klokke } = require('./program');

const TIME_MS = 3600000;
const kl = (ms) => { const d = osloDeler(ms); return klokke(d.time * 60 + d.minutt); };

const SQRT3 = 1.7320508;

const STANDARD = {
  bryter: null,               // {enhet, kap} — av/på for ladingen
  strom: null,                // {enhet, kap} — ladestrøm i ampere (tall som kan settes)
  effekt: null,               // {enhet, kap} — bilens ladeeffekt (W)
  soc: null,                  // {enhet, kap} — batterinivå i prosent
  tilkoblet: null,            // {enhet, kap} — ja/nei: bilen står i laderen her
  automatikk: true,
  trinn: [6, 8, 10, 13, 16],  // ampere laderen kan settes til
  faser: 1,
  volt: 230,
  stoppVed: 80,               // prosent
  startUnder: 70,
  kunNatt: false,
  nattFra: '22:00',
  nattTil: '06:00',
  minMellomMin: 5,            // minste tid mellom to økninger
  dodbandKw: 0.6,             // en økning må gi minst så mye
  minSoc: 0,                  // prosent: under dette har bilen forrang foran varmen (0 = av)
  fastKw: 3.7,                // ladeeffekt når laderen bare kan slås av og på
};

const BARE_BRYTER = 1;        // «trinnet» til en lader uten strømstyring
const FORRANG_VENT_MS = 15 * 60000;
const FORRANG_HVILE_MS = 2 * TIME_MS;

/** Effekten et trinn gir i kW: målt hvis vi har sett den, ellers regnet fra faser og spenning. */
function trinnKw(ampere, faser = 1, volt = 230, maalt = null) {
  if (maalt && maalt[ampere]) return Math.round(maalt[ampere] * 100) / 100;
  const kw = Number(faser) >= 3 ? (SQRT3 * volt * ampere) / 1000 : (ampere * volt) / 1000;
  return Math.round(kw * 100) / 100;
}

/** Høyeste trinn som får plass i `ledigKw`, eller null når ikke engang det laveste gjør det. */
function velgTrinn(ledigKw, trinn, faser, volt, maalt) {
  const kandidater = trinn.filter((a) => trinnKw(a, faser, volt, maalt) <= ledigKw);
  return kandidater.length ? Math.max(...kandidater) : null;
}

/**
 * De `antall` billigste timene blant `priser` ([{start, pris|null}]). Timer uten kjent pris
 * (morgendagen før den er publisert) regnes som snittet av de kjente, så de verken trekker til
 * seg eller skyver fra seg ladingen. Ved lik pris vinner den tidligste. Returnerer starttidene, sortert.
 */
function billigsteTimer(priser, antall) {
  const kjente = priser.filter((p) => Number.isFinite(p.pris));
  const snitt = kjente.length ? kjente.reduce((s, p) => s + p.pris, 0) / kjente.length : 0;
  return priser
    .map((p) => ({ start: p.start, pris: Number.isFinite(p.pris) ? p.pris : snitt }))
    .sort((a, b) => a.pris - b.pris || a.start - b.start)
    .slice(0, Math.max(0, Math.round(antall)))
    .map((p) => p.start)
    .sort((a, b) => a - b);
}

class Lading {
  constructor(tilstand, innstillinger) {
    this.m = tilstand;
    for (const [k, v] of Object.entries({ satt_trinn: null, sist_endret: null, soc_full: false, kw_maalt: {}, modus: null, forrang_hviler_til: null })) {
      if (this.m[k] === undefined) this.m[k] = v;
    }
    this.settInnstillinger(innstillinger);
  }

  settInnstillinger(innstillinger) {
    this.i = { ...STANDARD, ...(innstillinger || {}) };
    this.i.trinn = [...new Set((this.i.trinn || []).map(Number).filter((a) => a >= 1 && a <= 99))].sort((a, b) => a - b);
    if (this.bareBryter()) this.i.trinn = [BARE_BRYTER];
  }

  /** Laderen kan bare slås av og på: ingen ladestrøm å stille. */
  bareBryter() {
    return !(this.i.strom && this.i.strom.enhet);
  }

  konfigurert() {
    return Boolean(this.i.bryter && this.i.bryter.enhet && this.i.trinn.length);
  }

  /** Effekten trinnet er regnet til, før noe er målt. */
  nominell(ampere) {
    return this.bareBryter() ? Math.max(Number(this.i.fastKw) || 3.7, 0.5) : trinnKw(ampere, this.i.faser, this.i.volt);
  }

  kwFor(ampere) {
    const maalt = this.m.kw_maalt[ampere];
    return maalt ? Math.round(maalt * 100) / 100 : this.nominell(ampere);
  }

  /** Høyeste trinn som får plass i `ledigKw`, eller null. */
  _velg(ledigKw) {
    const kandidater = this.i.trinn.filter((a) => this.kwFor(a) <= ledigKw);
    return kandidater.length ? Math.max(...kandidater) : null;
  }

  /**
   * Effekten som skal holdes av til bilen foran varmen (kW), eller 0. Gjelder når batteriet er
   * under minstenivået og bilen står i laderen. Vet vi ikke om den er tilkoblet, kreves en
   * effektmåling: trekker bilen ingenting et kvarter etter at ladingen ble slått på, står den
   * neppe i laderen, og forrangen hviler i to timer så varmen ikke senkes for en bil som er ute og kjører.
   */
  forrang({ ms, pa, soc = null, tilkoblet = null, maaltKw = null }) {
    const i = this.i;
    const m = this.m;
    if (!this.konfigurert() || !i.automatikk || !(Number(i.minSoc) > 0)) return 0;
    if (pa === null || soc === null || soc >= Number(i.minSoc) || tilkoblet === false) return 0;
    if (tilkoblet === null && !(i.effekt && i.effekt.enhet)) return 0;
    const md = this.modus(ms);
    if (md && md.type === 'pause') return 0;
    if (m.forrang_hviler_til && ms < m.forrang_hviler_til) return 0;
    if (pa && m.sist_endret !== null && ms - m.sist_endret >= FORRANG_VENT_MS && maaltKw !== null && maaltKw < 0.3) {
      m.forrang_hviler_til = ms + FORRANG_HVILE_MS;
      return 0;
    }
    return this.kwFor(i.trinn[0]);
  }

  /** Skal bilen lades i det hele tatt? Hysterese på batterinivået. Returnerer [skal, grunn]. */
  borLade(soc) {
    if (soc === null || soc === undefined) return [true, ''];
    if (soc >= this.i.stoppVed) { this.m.soc_full = true; return [false, `Batteriet er på ${soc.toFixed(0)} % — ferdig ladet til ${this.i.stoppVed} %`]; }
    if (soc < this.i.startUnder) { this.m.soc_full = false; return [true, '']; }
    if (this.m.soc_full) return [false, `Batteriet er på ${soc.toFixed(0)} % — lader igjen først under ${this.i.startUnder} %`];
    return [true, ''];
  }

  iNattvindu(ms) {
    const d = osloDeler(ms);
    return mellom(minutter(this.i.nattFra, 22 * 60), minutter(this.i.nattTil, 6 * 60), d.time * 60 + d.minutt);
  }

  // ------------------------------------------------------------------
  //  Midlertidige moduser fra Flow: lad nå, pause, billigste timer
  // ------------------------------------------------------------------
  /** Lad nå, uten å vente på natt eller billige timer. Effektgrensen og batterigrensen gjelder fortsatt. */
  ladNaa(ms, timer = 12) {
    this.m.modus = { type: 'naa', tilMs: ms + Number(timer) * TIME_MS };
    this.m.soc_full = false;
  }

  pauseTil(tilMs) {
    this.m.modus = { type: 'pause', tilMs };
  }

  /** Lad bare i de `antall` billigste timene fra nå og fram til `innenMs`. Timene velges med settTimer(). */
  billigste(ms, antall, innenMs) {
    this.m.modus = { type: 'billigst', fraMs: Math.floor(ms / TIME_MS) * TIME_MS, tilMs: innenMs, antall: Number(antall), timer: [] };
    this.m.soc_full = false;
  }

  vanlig() {
    this.m.modus = null;
  }

  /** Gjeldende modus, eller null. En modus som har løpt ut, fjernes. */
  modus(ms) {
    const md = this.m.modus;
    if (!md) return null;
    if (ms >= md.tilMs) { this.m.modus = null; return null; }
    return md;
  }

  /** Timene i vinduet til «billigste timer»: [start, …] fra modusen ble satt til fristen. */
  vindustimer(ms) {
    const md = this.modus(ms);
    if (!md || md.type !== 'billigst') return [];
    const ut = [];
    for (let t = md.fraMs; t < md.tilMs; t += TIME_MS) ut.push(t);
    return ut;
  }

  /** Velg timene på nytt fra prisene vi kjenner nå: [{start, pris|null}] for vindustimer(). */
  settTimer(ms, priser) {
    const md = this.modus(ms);
    if (md && md.type === 'billigst') md.timer = billigsteTimer(priser, md.antall);
  }

  /** Lær hva et trinn faktisk gir, når bilen har stått stabilt på det og trekker nesten det den kan. */
  _laer(ms, maaltKw) {
    const m = this.m;
    if (!m.satt_trinn || m.sist_endret === null || ms - m.sist_endret < 3 * 60000) return;
    if (maaltKw === null || maaltKw < 0.5) return;
    if (!this.bareBryter() && maaltKw < this.nominell(m.satt_trinn) * 0.7) return;      // bilen struper selv
    const gammel = m.kw_maalt[m.satt_trinn];
    m.kw_maalt[m.satt_trinn] = Math.round((gammel ? 0.7 * gammel + 0.3 * maaltKw : maaltKw) * 1000) / 1000;
  }

  /**
   * Hva ladingen bør gjøre med `ledigKw` til rådighet. Endrer ikke annet enn det lærte.
   *
   * @param {object} inn {ms, ledigKw, pa: boolean|null, maaltKw: number|null, soc: number|null, tilkoblet: boolean|null, forrang: boolean}
   *   `forrang`: batteriet er under minstenivået, og plassen til laveste trinn er holdt av foran varmen.
   *   `ledigKw` er effekten bilen kan bruke i alt (det som er igjen etter hus og varme).
   * @returns {{handling: string, trinn: number|null, kw: number, forklaring: string}}
   *   handling: ingen | manuell | utilgjengelig | borte | av | start | stopp | hold | endre
   */
  vurder({ ms, ledigKw, pa, maaltKw = null, soc = null, tilkoblet = null, forrang = false }) {
    const i = this.i;
    const m = this.m;
    const svar = (handling, trinn, kw, forklaring) => ({ handling, trinn, kw, forklaring });
    if (!this.konfigurert()) return svar('ingen', null, 0, 'Lading er ikke satt opp');
    if (!i.automatikk) return svar('manuell', null, maaltKw || 0, 'Automatikken er av — ladingen styres manuelt');
    if (pa === null) return svar('utilgjengelig', null, 0, 'Laderen svarer ikke — rører den ikke');
    if (tilkoblet === false) { m.satt_trinn = null; if (m.modus && m.modus.type !== 'pause') m.modus = null; return svar('borte', null, 0, 'Bilen er ikke tilkoblet her — rører ikke laderen'); }

    const md = this.modus(ms);
    if (md && md.type === 'pause') return svar(pa ? 'stopp' : 'av', null, 0, `Ladingen er pauset til kl. ${kl(md.tilMs)}`);
    const [skal, grunn] = this.borLade(soc);
    if (!skal) return svar(pa ? 'stopp' : 'av', null, 0, grunn);
    if (md && md.type === 'billigst') {
      const time = Math.floor(ms / TIME_MS) * TIME_MS;
      if (!md.timer.includes(time)) {
        const neste = md.timer.find((t) => t > ms);
        const tekst = `Lader i de ${md.antall} billigste timene innen kl. ${kl(md.tilMs)}`;
        return svar(pa ? 'stopp' : 'av', null, 0, neste ? `${tekst} — neste kl. ${kl(neste)}` : `${tekst} — de valgte timene er brukt`);
      }
    } else if (!md && !forrang && i.kunNatt && !this.iNattvindu(ms)) {
      return svar(pa ? 'stopp' : 'av', null, 0, pa ? `Nattvinduet (${i.nattFra}–${i.nattTil}) er over — stopper ladingen` : `Lader bare om natten (${i.nattFra}–${i.nattTil})`);
    }

    this._laer(ms, maaltKw);
    // `ledigKw` er hele plassen bilen kan bruke: motoren holder bilens eget forbruk utenfor
    // husets øvrige last, så det er ikke trukket fra her. Trekker bilen mindre enn trinnet
    // (nesten full), er det heller ikke reservert noe sted.
    const ledig = ledigKw;

    const under = forrang ? ` Batteriet er under ${i.minSoc} %, så bilen går foran varmen.` : '';
    const paa = (a) => (this.bareBryter() ? `${this.kwFor(a).toFixed(1)} kW` : `${a} A`);
    const onsket = this._velg(ledig);
    if (onsket === null) {
      const trengs = `${this.kwFor(i.trinn[0]).toFixed(1)} kW trengs${this.bareBryter() ? '' : ' for laveste trinn'}`;
      const husetAlene = forrang ? ' Huset bruker for mye uten varmen akkurat nå — lader når timen har plass.' : '';
      if (!pa) return svar('av', null, 0, `Ingen ledig effekt (${ledig.toFixed(1)} kW) — ${trengs}.${husetAlene}`);
      return svar('stopp', null, 0, `Bare ${ledig.toFixed(1)} kW ledig — stopper ladingen.${husetAlene}`);
    }
    if (!pa) return svar('start', onsket, this.kwFor(onsket), `${ledig.toFixed(1)} kW ledig — starter på ${paa(onsket)}.${under}`);
    const naaKw = maaltKw !== null ? maaltKw : this.kwFor(m.satt_trinn || onsket);
    // En lader som alt står på uten at vi har satt trinnet (slått på for hånd, eller etter omstart), tas over.
    if (m.satt_trinn === onsket || (this.bareBryter() && m.satt_trinn === null)) {
      if (m.satt_trinn === null) { m.satt_trinn = onsket; m.sist_endret = ms; }
      return svar('hold', onsket, naaKw, `Lader på ${paa(onsket)}.${under}`);
    }

    // Ned går alltid med en gang: et avbrudd for bilen koster mindre enn en time over grensen.
    if (m.satt_trinn !== null && this.kwFor(onsket) < this.kwFor(m.satt_trinn)) {
      return svar('endre', onsket, this.kwFor(onsket), `Bare ${ledig.toFixed(1)} kW ledig — går ned fra ${m.satt_trinn} A til ${onsket} A`);
    }
    if (m.satt_trinn !== null) {
      const gevinst = this.kwFor(onsket) - this.kwFor(m.satt_trinn);
      if (gevinst < i.dodbandKw) return svar('hold', m.satt_trinn, naaKw, `Holder ${m.satt_trinn} A — ${onsket} A gir bare ${gevinst.toFixed(1)} kW mer`);
      if (m.sist_endret !== null && ms - m.sist_endret < i.minMellomMin * 60000) {
        return svar('hold', m.satt_trinn, naaKw, `Vil opp til ${onsket} A, men venter litt siden forrige endring`);
      }
    }
    return svar('endre', onsket, this.kwFor(onsket), `${ledig.toFixed(1)} kW ledig — går fra ${m.satt_trinn || '?'} A til ${onsket} A`);
  }

  /** Bokfør at en vurdering er utført (appen har satt strøm og bryter). */
  utfort(v, ms) {
    if (v.handling === 'start' || v.handling === 'endre') { this.m.satt_trinn = v.trinn; this.m.sist_endret = ms; }
    else if (v.handling === 'stopp') { this.m.satt_trinn = null; this.m.sist_endret = ms; }
  }

  /** Ladeeffekten motoren selv styrer (W) — holdes utenfor husets øvrige forbruk. */
  styrtW(pa, maaltKw) {
    if (!this.konfigurert() || !this.i.automatikk || !pa) return 0;
    const kw = maaltKw !== null && maaltKw !== undefined ? maaltKw : (this.m.satt_trinn ? this.kwFor(this.m.satt_trinn) : 0);
    return Math.max(kw, 0) * 1000;
  }
}

module.exports = { Lading, STANDARD, trinnKw, velgTrinn, billigsteTimer };
