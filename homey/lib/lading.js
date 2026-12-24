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
  delAvTimen: false,          // lad en del av timen når laveste trinn ikke får plass hele timen (se DEL_*)
};

const BARE_BRYTER = 1;        // «trinnet» til en lader uten strømstyring
const FORRANG_VENT_MS = 15 * 60000;
const FORRANG_HVILE_MS = 2 * TIME_MS;
const FORRANG_TREKK_KW = 0.5; // trekker bilen så mye mens forrangen hviler, står den i laderen: hvilen er over

// Laderen, kontaktoren og bilens ombordlader har ikke godt av å slås av og på i takt med
// stekeovnen. Derfor går det minst et kvarter fra laderen er slått av til den slås på igjen,
// og den står på i minst fem minutter før den stoppes fordi plassen i timen er brukt opp:
// det blir høyst tre slike runder i timen.
// Av-tiden koster bare ladetid, aldri plass i timen: derfor er det den som er lang. På-tiden
// koster plass i timen: derfor er den kort, bilen går ned til laveste trinn mens den varer,
// og den gjelder ikke når timen er i ferd med å sprekke (rød eller kritisk) — da stoppes det
// med en gang, som før.
const MIN_AV_MS = 15 * 60000;
const MIN_PAA_MS = 5 * 60000;

// Lading en del av timen (valgfritt, `delAvTimen`). Timegrensen er en energimengde per
// klokketime, ikke en effekt: en lader på 7,4 kW får aldri plass som jevn effekt under en grense
// på 5 kWh, men den kan gå i tjue minutter i en time der huset lar 2,5 kWh stå igjen.
// Får ikke laveste trinn plass som jevn effekt resten av timen, startes derfor en økt når timen
// har energi til den. Energien er det som er igjen under grensen når huset har fått det det
// ventes å bruke resten av timen og et kvarter til (se Lading.friKwh) — bufferen motoren selv
// holder, så varmen ikke senkes for ladingens skyld.
//
// Økten legges helt sist i timen. Da er det meste av timens forbruk kjent, og setter noen på
// en kokeplate mens bilen lader, er det bilen som stopper: energien den ikke rakk å bruke,
// står igjen til huset. Lagt tidligere i timen var energien alt brukt når kokeplaten kom, og
// da var det varmen som måtte vike (simulert: 54 trange minutter på 376 timer med økten
// slutt fem på hel, 3 med økten slutt ett minutt før hel — og ingen timer over grensen i noen
// av dem). Økten varer til energien er brukt, og stoppes uansett ved siste tick før
// timeskiftet: laderen skal ikke stå på inn i en time det ikke er regnet på (en skylader kan
// dessuten bruke et halvt minutt på å slå av). Unntaket er når neste time ser ut til å ha plass
// til laderen hele veien — da går økten rett over i den.
const DEL_START_MIN = 10;     // en økt må kunne vare minst så lenge for å være verdt en start
const DEL_START_FORRANG_MIN = 5;   // … og halvparten når batteriet er under minstenivået (det samme som minste på-tid)
const DEL_SLUTT_MIN = 1;      // økten startes så energien er brukt opp omtrent så lenge før timeskiftet
const DEL_STOPP_MIN = 2;      // stoppes når timen har energi til mindre enn så mange minutters lading
const DEL_BUFFER_T = 0.25;    // timer av husets forbruk som holdes igjen i tillegg: et kvarter (motoren selv regner med 7,5 minutter mot timeslutt, så dette er den forsiktige siden)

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
    for (const [k, v] of Object.entries({
      satt_trinn: null, sist_endret: null, soc_full: false, kw_maalt: {}, modus: null, forrang_hviler_til: null,
      // Lagt til etter 0.8.16. Mangler de i lagret tilstand, er svaret «vet ikke»: da gjelder ingen ventetid.
      sist_startet: null,          // når appen sist slo laderen på (minste på-tid regnes herfra)
      sist_stoppet: null,          // når appen sist slo den av (minste av-tid regnes herfra)
      forrang_paa_siden: null,     // siden når laderen har stått på med forrang (se forrang())
      var_tilkoblet: null,         // sist kjente svar fra «tilkoblet»-sensoren
      ned_bedt: null,              // når laderen ble bedt ned til laveste trinn i minste på-tid, til det er bokført
      del_time: null,              // klokketimen laderen står på i som en økt i en del av timen (se DEL_*)
      forrang_tom_ms: 0,           // samlet tid laderen har stått på med forrang uten at bilen trakk noe (se forrang())
      forrang_sett_ms: null,       // forrige gang forrang() så laderen stå på uten å trekke
    })) {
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

  /** Er det mindre enn `varighet` siden `fra`? Et ukjent tidspunkt (null) gir nei. */
  static innen(ms, fra, varighet) {
    return fra !== null && fra !== undefined && ms >= fra && ms - fra < varighet;
  }

  /** Minutter igjen av klokketimen. */
  static minutterIgjen(ms) {
    return (TIME_MS - (((ms % TIME_MS) + TIME_MS) % TIME_MS)) / 60000;
  }

  /**
   * Energien bilen kan ta i resten av klokketimen (kWh) når motoren har `bilensKw` til overs
   * til den som jevn effekt — uten at varmen må vike. Det som er igjen under timegrensen, minus
   * det huset ventes å bruke resten av timen (forbruksprognosen med reserve, rommene som får
   * varme, og det som er holdt av til annet) og et kvarters forbruk i tillegg. Motoren regner
   * aldri med mindre enn et kvarter igjen av timen (Motor.budsjett): uten det kvarteret ville
   * det motoren tillater, falt under det huset trenger i timens siste minutter, og rommene
   * ville blitt senket for ladingens skyld. Null når timeregnskapet ikke er sikkert.
   *
   * @param {object} budsjett motorens timeregnskap: {igjen, tillatt_kw, usikker}
   * @param {number} minutterIgjen av klokketimen
   * @param {number} bilensKw kan være under null (timen er alt for full)
   */
  static friKwh(budsjett, minutterIgjen, bilensKw) {
    const b = budsjett;
    if (!b || b.usikker || !Number.isFinite(b.igjen) || !Number.isFinite(b.tillatt_kw) || !Number.isFinite(bilensKw) || !Number.isFinite(minutterIgjen)) return null;
    const husKw = Math.max(b.tillatt_kw - bilensKw, 0);
    return Math.round((b.igjen - husKw * (minutterIgjen / 60 + DEL_BUFFER_T)) * 1000) / 1000;
  }

  /**
   * Det samme for NESTE klokketime, sett fra slutten av denne: grensen minus det huset ventes å
   * bruke i en hel time og kvarteret i tillegg. Et anslag (huset ventes å bruke det samme som
   * nå) som bare avgjør om en økt får gå rett over timeskiftet; den nye timen regnes på nytt
   * når den begynner.
   */
  static friNesteKwh(budsjett, bilensKw) {
    const b = budsjett;
    if (!b || b.usikker || !Number.isFinite(b.grense) || !Number.isFinite(b.tillatt_kw) || !Number.isFinite(bilensKw)) return null;
    const husKw = Math.max(b.tillatt_kw - bilensKw, 0);
    return Math.round((b.grense - husKw * (1 + DEL_BUFFER_T)) * 1000) / 1000;
  }

  /**
   * Hva klokketimen ventes å ende på (kWh) når bilen lader en del av timen: grensen, minus det
   * som holdes igjen til huset (kvarteret i friKwh) og de siste minuttene laderen ikke bruker —
   * eller mindre, når økten ikke rekker å bruke energien før den stoppes ved timeskiftet. Et
   * anslag til visningen «timen ligger an til», ikke noe det styres etter.
   */
  static timenMedOkt(budsjett, minutterIgjen, bilensKw, ladeKw) {
    const b = budsjett;
    if (!b || b.usikker || ![b.grense, b.forbrukt, b.tillatt_kw, bilensKw, minutterIgjen].every(Number.isFinite) || !(ladeKw > 0)) return null;
    const husKw = Math.max(b.tillatt_kw - bilensKw, 0);
    const t = Math.max(minutterIgjen, 0) / 60;
    const tLader = Math.max(minutterIgjen - DEL_SLUTT_MIN, 0) / 60;
    return Math.round(Math.min(b.forbrukt + husKw * t + ladeKw * tLader, b.grense - husKw * DEL_BUFFER_T - (ladeKw * DEL_STOPP_MIN) / 60) * 100) / 100;
  }

  /**
   * Effekten som skal holdes av til bilen foran varmen (kW), eller 0. Gjelder når batteriet er
   * under minstenivået og bilen står i laderen. Vet vi ikke om den er tilkoblet, kreves en
   * effektmåling: trekker bilen ingenting et kvarter etter at ladingen ble slått på, står den
   * neppe i laderen, og forrangen hviler i to timer så varmen ikke senkes for en bil som er ute og kjører.
   *
   * Det holdes bare av plass når vurder() ville latt bilen lade med den: ikke når batteriet
   * venter på nedre grense, ikke utenfor timene «billigste timer» har valgt, og ikke rett etter
   * en stopp (minste av-tid).
   *
   * `maalerUte`: effektmåleren er satt opp, men har falt ut. Da går det ikke an å se om bilen
   * lader, og det holdes ikke av noe før måleren svarer igjen.
   *
   * Tiden laderen har stått på uten at bilen trakk noe, legges også sammen på tvers av
   * avbrudd: blir laderen stoppet og startet oftere enn hvert kvarter (en trang kveld), ville en
   * bil som ikke er hjemme ellers aldri blitt oppdaget, og varmen stått senket for den.
   */
  forrang({ ms, pa, soc = null, tilkoblet = null, maaltKw = null, maalerUte = false }) {
    const i = this.i;
    const m = this.m;
    // Bilen er trukket ut: neste gang den settes i, begynner forrangen på nytt, uten gammel hvile.
    if (tilkoblet === false) { m.forrang_hviler_til = null; m.forrang_tom_ms = 0; }
    const vil = !maalerUte && this._vilHaForrang(ms, pa, soc, tilkoblet);
    // Klokka for «står på uten å trekke» går fra laderen sto på med forrang — ikke fra forrige
    // endring av ladestrømmen: da nullstilte hvert trinnskifte klokka, og en bil som ikke var
    // hjemme kunne holde av plassen foran varmen i timevis.
    if (!vil || !pa) m.forrang_paa_siden = null;
    else if (m.forrang_paa_siden === null) m.forrang_paa_siden = ms;
    // Samlet tid på uten trekk: telles mens laderen står på med forrang og måleren viser
    // (nesten) null, og nullstilles når bilen tydelig trekker. Et hull på over to minutter
    // mellom to målinger telles ikke med.
    const tom = vil && pa && maaltKw !== null && maaltKw < 0.3;
    if (tom) {
      if (m.forrang_sett_ms !== null && ms > m.forrang_sett_ms && ms - m.forrang_sett_ms <= 2 * 60000) m.forrang_tom_ms = (Number(m.forrang_tom_ms) || 0) + (ms - m.forrang_sett_ms);
      m.forrang_sett_ms = ms;
    } else {
      m.forrang_sett_ms = null;
      if (pa && maaltKw !== null && maaltKw >= FORRANG_TREKK_KW) m.forrang_tom_ms = 0;
    }
    if (!vil) return 0;
    if (m.forrang_hviler_til && ms < m.forrang_hviler_til) {
      // Trekker bilen tydelig strøm, står den i laderen: da er hvilen over.
      if (!(pa && maaltKw !== null && maaltKw >= FORRANG_TREKK_KW)) return 0;
      m.forrang_hviler_til = null;
    }
    if (tom && (ms - m.forrang_paa_siden >= FORRANG_VENT_MS || m.forrang_tom_ms >= FORRANG_VENT_MS)) {
      m.forrang_hviler_til = ms + FORRANG_HVILE_MS;
      m.forrang_tom_ms = 0;
      return 0;
    }
    // Rett etter en stopp får laderen ikke starte igjen: da holdes det heller ikke av plass.
    if (!pa && Lading.innen(ms, m.sist_stoppet, MIN_AV_MS)) return 0;
    return this.kwFor(i.trinn[0]);
  }

  /** Alt som må være på plass for at bilen skal gå foran varmen — utenom hvilen. Endrer ingenting (en modus som har løpt ut, fjernes). */
  _vilHaForrang(ms, pa, soc, tilkoblet) {
    const i = this.i;
    if (!this.konfigurert() || !i.automatikk || !(Number(i.minSoc) > 0)) return false;
    if (pa === null || soc === null || soc >= Number(i.minSoc) || tilkoblet === false) return false;
    if (tilkoblet === null && !(i.effekt && i.effekt.enhet)) return false;
    // Det vurder() uansett sier nei til, holdes det ikke av plass til:
    const md = this.modus(ms);
    if (md && md.type === 'pause') return false;
    if (!this._villeLade(soc)) return false;
    if (md && md.type === 'billigst' && !md.timer.includes(Math.floor(ms / TIME_MS) * TIME_MS)) return false;
    return true;
  }

  /** Skal bilen lades i det hele tatt? Hysterese på batterinivået. Returnerer [skal, grunn]. */
  borLade(soc) {
    if (soc === null || soc === undefined) return [true, ''];
    if (soc >= this.i.stoppVed) { this.m.soc_full = true; return [false, `Batteriet er på ${soc.toFixed(0)} % — ferdig ladet til ${this.i.stoppVed} %`]; }
    if (soc < this.i.startUnder) { this.m.soc_full = false; return [true, '']; }
    if (this.m.soc_full) return [false, `Batteriet er på ${soc.toFixed(0)} % — lader igjen først under ${this.i.startUnder} %`];
    return [true, ''];
  }

  /** Det borLade() ville svart, uten å røre hysteresen. */
  _villeLade(soc) {
    if (soc === null || soc === undefined) return true;
    if (soc >= this.i.stoppVed) return false;
    if (soc < this.i.startUnder) return true;
    return !this.m.soc_full;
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
   * Hva ladingen bør gjøre med `ledigKw` til rådighet. Endrer ikke annet enn det lærte, det
   * den husker om bilen står i laderen (en modus er over når bilen trekkes ut), og merket for at
   * laderen er bedt ned til laveste trinn i minste på-tid.
   *
   * @param {object} inn {ms, ledigKw, pa: boolean|null, maaltKw: number|null, soc: number|null, tilkoblet: boolean|null, forrang: boolean, trangt: boolean, friKwh: number|null, minutterIgjen: number|null}
   *   `forrang`: batteriet er under minstenivået, og plassen til laveste trinn er holdt av foran varmen.
   *   `ledigKw` er effekten bilen kan bruke i alt (det som er igjen etter hus og varme).
   *   `trangt`: timen er i ferd med å sprekke (motoren er rød eller kritisk) — da stoppes det uten å vente på minste på-tid.
   *   `friKwh`: energien bilen kan ta i resten av klokketimen uten at varmen må vike (det som er
   *   igjen under grensen, minus det huset ventes å bruke — aldri mindre enn et kvarters forbruk),
   *   og `minutterIgjen` av timen. `friNesteKwh` er anslaget for neste time (Lading.friNesteKwh).
   *   Brukes bare når `delAvTimen` er slått på.
   * @returns {{handling: string, trinn: number|null, kw: number, forklaring: string}}
   *   handling: ingen | manuell | utilgjengelig | borte | av | start | stopp | hold | endre
   *   `okt: true` når timen har en økt i en del av timen: den går, eller den kommer senere i timen.
   *   `del: true` på starten av en slik økt (bokføres i utfort()).
   */
  vurder({ ms, ledigKw, pa, maaltKw = null, soc = null, tilkoblet = null, forrang = false, trangt = false, friKwh = null, minutterIgjen = null, friNesteKwh = null }) {
    const i = this.i;
    const m = this.m;
    const svar = (handling, trinn, kw, forklaring) => ({ handling, trinn, kw, forklaring });
    if (!this.konfigurert()) return svar('ingen', null, 0, 'Lading er ikke satt opp');
    // «Lad nå» og «billigste timer» er over når bilen trekkes UT — overgangen fra tilkoblet til
    // frakoblet. En modus som er satt før bilen er plugget i, står og venter på den. Følges også
    // mens automatikken er av eller laderen ikke svarer, så overgangen ikke går tapt.
    if (tilkoblet !== null) {
      if (tilkoblet === false && m.var_tilkoblet === true && m.modus && m.modus.type !== 'pause') m.modus = null;
      m.var_tilkoblet = tilkoblet;
    }
    if (!i.automatikk) return svar('manuell', null, maaltKw || 0, 'Automatikken er av — ladingen styres manuelt');
    if (pa === null) return svar('utilgjengelig', null, 0, 'Laderen svarer ikke — rører den ikke');
    if (tilkoblet === false) {
      // Laderen røres ikke mens bilen er borte, og det som gjaldt forrige økt, gjelder ikke neste.
      m.satt_trinn = null; m.sist_startet = null; m.forrang_paa_siden = null; m.forrang_hviler_til = null;
      return svar('borte', null, 0, 'Bilen er ikke tilkoblet her — rører ikke laderen');
    }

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
    // Får laveste trinn plass som jevn effekt, er det ingen økt i en del av timen lenger.
    if (onsket !== null) m.del_time = null;
    if (onsket === null) {
      const lavest = i.trinn[0];
      const trengs = `${this.kwFor(lavest).toFixed(1)} kW trengs${this.bareBryter() ? '' : ' for laveste trinn'}`;
      const husetAlene = forrang ? ' Huset bruker for mye uten varmen akkurat nå — lader når timen har plass.' : '';
      // I en økt går ikke bilen foran varmen (se over): under minstenivået er forskjellen bare
      // at også korte økter tas med.
      const underOkt = forrang ? ` Batteriet er under ${i.minSoc} %, så også korte økter tas med.` : '';
      // En del av timen (se DEL_*): så mange minutter på laveste trinn har timen energi til.
      const time = Math.floor(ms / TIME_MS) * TIME_MS;
      const kanMin = Number.isFinite(friKwh) && Number.isFinite(minutterIgjen) && minutterIgjen > 0 ? (Math.max(friKwh, 0) / this.kwFor(lavest)) * 60 : null;
      const del = Boolean(i.delAvTimen) && kanMin !== null && !trangt;
      // En økt startes når den er lang nok til å være verdt det, og sent nok til å vare timen ut.
      // Under minstenivået er også en kort økt verdt det: varmen viker ikke for en lader som
      // ikke får plass som jevn effekt, så det som er til overs i timen, er alt bilen får.
      const minst = forrang ? DEL_START_FORRANG_MIN : DEL_START_MIN;
      // Så lenge kan en økt vare før den stoppes ved timeskiftet. Den må rekke minstetiden sin.
      const tidIgjen = del ? minutterIgjen - DEL_SLUTT_MIN : 0;
      const kanStarteOkt = del && tidIgjen >= minst && kanMin >= tidIgjen;
      const paaLavest = this.bareBryter() ? `${this.kwFor(lavest).toFixed(1)} kW` : `${lavest} A`;
      if (!pa) {
        const ingen = `Ingen ledig effekt (${ledig.toFixed(1)} kW) — ${trengs}.`;
        if (kanStarteOkt) {
          if (Lading.innen(ms, m.sist_stoppet, MIN_AV_MS)) {
            return svar('av', null, 0, `Timen har plass til ca. ${Math.floor(kanMin)} min lading, men laderen ble slått av kl. ${kl(m.sist_stoppet)} og hviler til kl. ${kl(m.sist_stoppet + MIN_AV_MS)} før den slås på igjen.`);
          }
          return { ...svar('start', lavest, this.kwFor(lavest), `Timen har plass til ca. ${Math.floor(kanMin)} min lading på ${paaLavest} — starter en økt.${underOkt}`), del: true, okt: true };
        }
        if (del && kanMin >= minst && tidIgjen < minst) {
          return svar('av', null, 0, `${ingen} Timen har plass til ca. ${Math.floor(kanMin)} min lading, men det er for sent i timen til en økt (minst ${minst} min) — venter på neste time.`);
        }
        if (del && kanMin >= minst) {
          // Lang nok, men for tidlig: økten kommer når den rekker timen ut.
          const start = time + TIME_MS - (DEL_SLUTT_MIN + kanMin) * 60000;
          return { ...svar('av', null, 0, `${ingen} Timen har plass til ca. ${Math.floor(kanMin)} min lading: økten starter senere i timen, rundt kl. ${kl(Math.max(start, ms))}.${underOkt}`), okt: true };
        }
        if (del) return svar('av', null, 0, `${ingen} Timen har plass til ${Math.floor(kanMin)} min lading — for lite til en økt (minst ${minst} min).${husetAlene}`);
        // Ikke slått på: si fra når det ville hjulpet, så valget er til å finne.
        const tips = !i.delAvTimen && !trangt && kanMin !== null && kanMin >= minst
          ? ` Timen har likevel energi til ca. ${Math.floor(kanMin)} min lading: slå på «Lad en del av timen» i innstillingene for å bruke den.` : '';
        return svar('av', null, 0, `${ingen}${tips}${husetAlene}`);
      }
      // Laderen står på. Som økt i en del av timen står den til timens energi er brukt. I en ny
      // time fortsetter den bare hvis den timen har plass til en økt herfra.
      let iOkt = false;
      let vedSkiftet = false;
      if (del) {
        if (m.del_time === null || (m.del_time !== time && kanStarteOkt)) m.del_time = time;
        iOkt = m.del_time === time && kanMin >= DEL_STOPP_MIN;
        // Siste tick før timeskiftet: økten stopper her, så laderen ikke står på inn i en time
        // det ikke er regnet på — unntatt når neste time ser ut til å ha plass til den hele veien.
        if (iOkt && minutterIgjen <= DEL_SLUTT_MIN) {
          const nesteMin = Number.isFinite(friNesteKwh) ? (Math.max(friNesteKwh, 0) / this.kwFor(lavest)) * 60 : 0;
          if (nesteMin < 60 - DEL_SLUTT_MIN) { iOkt = false; vedSkiftet = true; }
        }
      }
      // Minste på-tid: en lader appen nettopp har slått på, slås ikke av igjen i neste minutt
      // fordi noen satte på en kokeplate. Den går ned til laveste trinn og står der tiden ut.
      // Er timen i ferd med å sprekke, gjelder ikke dette: da stoppes det med en gang.
      const minstePaa = Lading.innen(ms, m.sist_startet, MIN_PAA_MS);
      if (!trangt && (iOkt || minstePaa)) {
        const tekst = iOkt
          ? `Lader en del av timen: timen har plass til ca. ${Math.floor(kanMin)} min til på ${paaLavest}.${underOkt}`
          : `Bare ${ledig.toFixed(1)} kW ledig, men laderen ble slått på kl. ${kl(m.sist_startet)} og står på${this.bareBryter() ? '' : ' laveste trinn'} til kl. ${kl(m.sist_startet + MIN_PAA_MS)} — stoppes før hvis timen blir for full.${husetAlene}`;
        const hoyere = m.satt_trinn !== null && this.kwFor(lavest) < this.kwFor(m.satt_trinn);
        if (!hoyere) return { ...svar('hold', m.satt_trinn ?? lavest, maaltKw !== null ? maaltKw : this.kwFor(m.satt_trinn ?? lavest), tekst), okt: iOkt };
        // Ned til laveste trinn bokføres i utfort(). Ble det bedt om i et tidligere tick uten å bli
        // bokført, tok ikke laderen imot ladestrømmen: da stoppes den som før, heller enn å stå
        // tiden ut på et høyere trinn enn det laveste.
        const siden = m.sist_startet ?? m.sist_endret ?? 0;
        const tokIkke = m.ned_bedt !== null && m.ned_bedt >= siden && m.ned_bedt < ms;
        if (!tokIkke) { m.ned_bedt = ms; return { ...svar('endre', lavest, this.kwFor(lavest), tekst), okt: iOkt }; }
      }
      if (vedSkiftet) return svar('stopp', null, 0, 'Timen er snart over — økten stopper før timeskiftet og fortsetter når en time har plass.');
      if (del && m.del_time !== null && m.del_time !== time) {
        return svar('stopp', null, 0, `Ny time: økten fra forrige time er over. ${kanMin >= minst ? `Timen har plass til ca. ${Math.floor(kanMin)} min lading senere i timen.` : 'Lader igjen når en time har plass.'}`);
      }
      if (del && m.del_time === time) return svar('stopp', null, 0, 'Timens plass til lading er brukt — stopper til en time har plass igjen.');
      return svar('stopp', null, 0, `Bare ${ledig.toFixed(1)} kW ledig — stopper ladingen.${husetAlene}`);
    }
    if (!pa) {
      // Minste av-tid: etter en stopp får laderen (og bilen) hvile før den slås på igjen.
      if (Lading.innen(ms, m.sist_stoppet, MIN_AV_MS)) {
        return svar('av', null, 0, `${ledig.toFixed(1)} kW ledig, men laderen ble slått av kl. ${kl(m.sist_stoppet)} og hviler til kl. ${kl(m.sist_stoppet + MIN_AV_MS)} før den slås på igjen.`);
      }
      return svar('start', onsket, this.kwFor(onsket), `${ledig.toFixed(1)} kW ledig — starter på ${paa(onsket)}.${under}`);
    }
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
    // Når laderen ble slått på og av: minste på- og av-tid regnes herfra, og forrangens klokke
    // for «står på uten å trekke» starter i det laderen slås på.
    if (v.handling === 'start') { this.m.sist_startet = ms; this.m.forrang_paa_siden = ms; this.m.del_time = v.del ? Math.floor(ms / TIME_MS) * TIME_MS : null; }
    else if (v.handling === 'stopp') { this.m.sist_stoppet = ms; this.m.sist_startet = null; this.m.forrang_paa_siden = null; this.m.del_time = null; }
    if (v.handling === 'start' || v.handling === 'endre' || v.handling === 'stopp') this.m.ned_bedt = null;
  }

  /** Ladeeffekten motoren selv styrer (W) — holdes utenfor husets øvrige forbruk. */
  styrtW(pa, maaltKw) {
    if (!this.konfigurert() || !this.i.automatikk || !pa) return 0;
    const kw = maaltKw !== null && maaltKw !== undefined ? maaltKw : (this.m.satt_trinn ? this.kwFor(this.m.satt_trinn) : 0);
    return Math.max(kw, 0) * 1000;
  }
}

module.exports = { Lading, STANDARD, MIN_AV_MS, MIN_PAA_MS, DEL_START_MIN, DEL_START_FORRANG_MIN, DEL_SLUTT_MIN, DEL_STOPP_MIN, trinnKw, velgTrinn, billigsteTimer };
