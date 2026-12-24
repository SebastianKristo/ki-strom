'use strict';

/**
 * Huset: hvem som er hjemme, bortemodus og hjemkomst.
 *
 *  - Bortemodus slår seg på når alle har vært borte lenge nok, og av i det noen kommer hjem.
 *    Det er overgangen borte → hjemme som avslutter den, ikke at noen er hjemme: bortemodus
 *    satt for hånd mens noen er hjemme, står til dere har dratt og kommet tilbake.
 *  - Hjemkomst er tidspunktet huset skal være varmt igjen. Den kan settes for hånd, eller
 *    følge en fast ukedag og tid (søndag kl. 13). Etter tiden holdes dagtemperatur til noen
 *    kommer; kommer ingen på seks timer, går huset tilbake til bortetemperatur.
 *
 * Klassen er ren: den får tilstedeværelse inn og gir kontekst og hendelser ut.
 */

const { osloDeler, osloDato, osloTilUtc, ukestart } = require('./kalender');
const { minutter } = require('./program');

const TIME_MS = 3600000;
const DOGN_MS = 86400000;
const VENT_MS = 6 * TIME_MS;       // så lenge holdes huset varmt etter planlagt hjemkomst før «ingen kom»
const TUR_MS = 12 * TIME_MS;       // borte så lenge er en tur, ikke et ærend (samme grense som vanene bruker)
const PERSONTYPER = ['barn', 'ungdom', 'voksen'];

/** Et tidspunkt (UTC-ms) et Date kan holde? NaN, uendelig, tekst og null er det ikke. */
const erTid = (v) => typeof v === 'number' && Number.isFinite(v) && Math.abs(v) <= 8.64e15;

/**
 * Hjemkomsten slik den oppgis: «HH:MM» (neste gang klokka er det i Oslo) eller et tidspunkt i
 * millisekunder (tall eller talltekst). Alt annet avvises med en forklaring, så et ugyldig
 * tidspunkt aldri blir lagret.
 */
function tolkHjemkomst(naar, ms) {
  const hjelp = 'Oppgi et klokkeslett som «17:00», eller et tidspunkt i millisekunder.';
  if (naar === undefined || naar === null || naar === '') throw new Error(`Tidspunktet for hjemkomst mangler. ${hjelp}`);
  const ugyldig = () => new Error(`Ugyldig tidspunkt for hjemkomst: «${String(naar).slice(0, 40)}». ${hjelp}`);
  let tid;
  if (typeof naar === 'string') {
    const m = /^\s*(\d{1,2}):(\d{2})\s*$/.exec(naar);
    if (m) {
      const time = Number(m[1]);
      const minutt = Number(m[2]);
      if (time > 23 || minutt > 59) throw ugyldig();
      const d = osloDeler(ms);
      // «I morgen» er neste kalenderdag, ikke 24 timer senere: døgnet er 23 eller 25 timer ved klokkeskiftene.
      const idag = osloTilUtc(d.aar, d.mnd, d.dag, time, minutt);
      return idag > ms ? idag : osloTilUtc(d.aar, d.mnd, d.dag + 1, time, minutt);
    }
    if (!/^\s*\d+(\.\d+)?\s*$/.test(naar)) throw ugyldig();
    tid = Number(naar);
  } else if (typeof naar === 'number') {
    tid = naar;
  } else {
    throw ugyldig();
  }
  if (!erTid(tid)) throw ugyldig();
  // Et tidspunkt som er passert med mer enn ventetiden, kan bare ende som «ingen kom til planlagt tid».
  if (tid < ms - VENT_MS) throw new Error('Tidspunktet for hjemkomst er passert for mer enn seks timer siden. Oppgi et tidspunkt som ikke er passert.');
  return tid;
}

const STANDARD = {
  personer: [],                  // [{key, navn, type, kilde: {type: 'bruker'|'variabel'|'enhet', id, kap}, natt, dag, borteFra, borteTil, vekking, vekkingHelg, ferie}]
  borteAuto: true,
  borteAutoTimer: 3,
  borteAutoDager: 'alle',        // 'alle' | 'helg' (bare torsdag og fredag, som i Home Assistant-versjonen)
  borteAutoTemp: true,           // bortetemperaturen velges per rom av motoren
  borteMinTemp: 12,
  borteTempPanel: 16,
  borteTempGulv: 18,
  borteTempBad: 22,
  forvarmHjemkomst: true,
  hjemkomstUkedag: 6,            // 0 = mandag … 6 = søndag, null = ingen fast hjemkomst
  hjemkomstTid: '13:00',
  vanerStyrer: false,            // la lært hjemkomsttid erstatte den faste
  varsler: {},                   // se VARSLER
};

/** Varslene om helg, ferie og hjemkomst. Hvert kan slås av; flow-kortene utløses uansett. */
const VARSLER = {
  helg: true,                    // spør før helgen om dere skal bort
  helgDag: 3,                    // 0 = mandag … 3 = torsdag
  helgTid: '17:00',
  ferie: true,                   // si fra når huset regnes som på ferie
  ferieDager: 2,                 // uten fast hjemkomst: så lenge tomt før det regnes som ferie
  hjemkomst: true,               // si fra når oppvarmingen starter og når huset er varmt
};

const kl = (ms) => { const d = osloDeler(ms); return `${String(d.time).padStart(2, '0')}:${String(d.minutt).padStart(2, '0')}`; };
const UKEDAGER = ['mandag', 'tirsdag', 'onsdag', 'torsdag', 'fredag', 'lørdag', 'søndag'];

class Hus {
  constructor(tilstand, innstillinger) {
    this.t = tilstand;
    for (const [k, v] of Object.entries({ borte: false, borte_siden: null, borte_fra: null, hjemkomst: null, auto_dag: null, forlenget: null, helg: null, ferie: false, varslet: {} })) {
      if (this.t[k] === undefined) this.t[k] = v;
    }
    // Et lagret tidspunkt som ikke er et tidspunkt (en eldre versjon kunne lagre NaN som hjemkomst)
    // ryddes bort ved lasting: det ville ellers fått bilde() til å kaste i hvert eneste tick.
    for (const k of ['hjemkomst', 'borte_siden', 'borte_fra']) if (!erTid(this.t[k])) this.t[k] = null;
    this.settInnstillinger(innstillinger);
    this.tilstede = {};
  }

  settInnstillinger(innstillinger) {
    this.i = { ...STANDARD, ...(innstillinger || {}) };
    this.i.personer = (this.i.personer || []).filter((p) => p && p.key);
    this.v = { ...VARSLER, ...(this.i.varsler || {}) };
  }

  /** True når alle kjente er borte, false når noen er hjemme, null når ingen er kjent. */
  alleBorte() {
    const kjent = this.i.personer.map((p) => this.tilstede[p.key]).filter((v) => v === true || v === false);
    if (!kjent.length) return null;
    return !kjent.some(Boolean);
  }

  /**
   * @param {number} ms
   * @param {object} tilstede {key: true|false|null}
   * @param {object|null} vaner Vaner — får ankomster og avreiser
   * @param {object} varme fra motoren: {forvarmer: boolean, kalde: [{navn, temp, krav}], ms: når rommene ble regnet ut}
   * @returns {Array<{type: string, tekst: string, varsle?: boolean}>} `varsle` false = utløs flow-kortet, men send ikke varsel
   */
  tick(ms, tilstede, vaner = null, varme = {}) {
    const t = this.t;
    const i = this.i;
    this.tilstede = tilstede || {};
    const hendelser = [];
    const borte = this.alleBorte();

    if (borte === true) {
      if (t.borte_siden === null) { t.borte_siden = ms; if (vaner) vaner.avreise(ms); }
    } else if (borte === false) {
      const varBorteSiden = t.borte_siden;
      t.borte_siden = null;
      if (varBorteSiden !== null) {
        if (vaner) vaner.ankomst(ms, ms - varBorteSiden);
        // Dere er hjemme igjen etter en tur: helgesvaret «bort» er brukt, og senker ikke huset
        // en gang til neste gang alle er ute. (Et ærend før avreisen bruker det ikke opp.)
        if (t.helg && t.helg.svar === 'bort' && ms - varBorteSiden >= TUR_MS) t.helg.brukt = true;
        if (t.borte || t.hjemkomst !== null) {
          const varFerie = t.ferie;
          t.borte = false; t.borte_fra = null; t.hjemkomst = null; t.forlenget = null; t.ferie = false; t.varslet = {};
          hendelser.push({ type: 'kom_hjem', tekst: varFerie ? 'Velkommen hjem fra ferie — tilbake til vanlig program.' : 'Noen kom hjem — tilbake til vanlig program.', varsle: this.v.hjemkomst });
        }
      }
    }

    const d = osloDeler(ms);
    const v = this.v;
    const naaMin = d.time * 60 + d.minutt;

    // --- Helgen: spør på forhånd, og bruk svaret ---
    const uke = ukestart(osloDato(ms));
    if (t.helg && t.helg.uke !== uke) t.helg = null;
    const sporretid = naaMin >= minutter(v.helgTid, 17 * 60);
    if (i.personer.length && !t.borte && sporretid) {
      if (!t.helg && d.ukedag === Number(v.helgDag)) {
        t.helg = { uke, svar: null, spurt: 1 };
        hendelser.push({ type: 'helg_sporsmaal', varsle: v.helg, tekst: 'Skal dere bort i helgen? Svar «bort» eller «hjemme» i Strømstyrer (eller med et flow-kort). Uten svar finner appen det ut selv når alle har dratt.' });
      } else if (t.helg && t.helg.svar === null && t.helg.spurt === 1 && d.ukedag === (Number(v.helgDag) + 1) % 7 && borte !== true) {
        // Dagen etter, bare hvis dere fortsatt er hjemme og ikke har svart
        t.helg.spurt = 2;
        hendelser.push({ type: 'helg_sporsmaal', varsle: v.helg, tekst: 'Dere er fortsatt hjemme. Blir dere hjemme i helgen, eller drar dere bort?' });
      }
    }
    // Svaret «bort»: huset senkes i det siste person drar, uten å vente noen timer først.
    // Svaret gjelder én tur: er det brukt (dere har vært bort og kommet hjem, eller bortemodus er
    // slått av for hånd), slår det ikke bortemodus på igjen.
    if (t.helg && t.helg.svar === 'bort' && !t.helg.brukt && borte === true && !t.borte) {
      this._borteFra(ms);
      t.auto_dag = osloDato(ms);
      const hjem = this.hjemkomstMs(ms, vaner);
      hendelser.push({ type: 'borte_paa', tekst: `Alle har dratt — huset er satt i bortemodus${hjem !== null ? ` og er varmt igjen ${UKEDAGER[osloDeler(hjem).ukedag]} kl. ${kl(hjem)}` : ''}.` });
    }

    // Automatisk bortemodus når alle har vært ute lenge nok
    const dagOk = i.borteAutoDager === 'helg' ? d.ukedag === 3 || d.ukedag === 4 : true;
    const blirHjemme = t.helg && t.helg.svar === 'hjemme';        // dere har sagt at dere blir hjemme: en lang tur ut er ikke en reise
    if (borte === true && i.borteAuto && !t.borte && dagOk && !blirHjemme && t.borte_siden !== null
        && ms - t.borte_siden >= Number(i.borteAutoTimer) * TIME_MS && t.auto_dag !== osloDato(ms)) {
      t.auto_dag = osloDato(ms);
      this._borteFra(ms);
      hendelser.push({ type: 'borte_paa', tekst: `Alle har vært borte i ${i.borteAutoTimer} timer — huset er satt i bortemodus.` });
    }

    // Satt hjemkomst er passert med god margin og ingen kom: tilbake til bortetemperatur
    // Gjelder både en hjemkomst du har satt selv og den faste ukentlige.
    const planlagt = t.borte ? this.hjemkomstMs(ms, vaner) : null;
    if (planlagt !== null && ms > planlagt + VENT_MS && borte !== false) {
      t.hjemkomst = null;
      t.forlenget = osloDato(ms);
      // Fra nå regnes huset som på ferie: den faste hjemkomsten varmer ikke opp et tomt hus uke etter uke.
      t.ferie = true;
      t.varslet.ferie = true;
      hendelser.push({ type: 'kom_ikke', varsle: v.ferie, tekst: 'Ingen kom til planlagt tid. Huset regnes som på ferie og holder bortetemperatur til noen kommer hjem, eller til du setter «Vi kommer hjem kl. …».' });
    }

    // --- Ferie: tomt hus uten noen planlagt hjemkomst ---
    if (t.borte && !t.ferie && t.borte_siden !== null && this.hjemkomstMs(ms, vaner) === null
        && ms - t.borte_siden >= Number(v.ferieDager) * DOGN_MS) {
      t.ferie = true;
    }
    if (t.borte && t.ferie && !t.varslet.ferie) {
      t.varslet.ferie = true;
      const hjem = erTid(t.hjemkomst) ? t.hjemkomst : null;
      hendelser.push({ type: 'ferie', varsle: v.ferie, tekst: hjem !== null
        ? `Feriemodus: huset holder bortetemperatur. Berederen varmes som ellers. Det er varmt igjen ${UKEDAGER[osloDeler(hjem).ukedag]} ${osloDeler(hjem).dag}.${osloDeler(hjem).mnd}. kl. ${kl(hjem)}.`
        : 'Huset har stått tomt lenge og regnes som på ferie: det holder bortetemperatur. Berederen varmes som ellers. Si fra når dere kommer med «Vi kommer hjem kl. …», så er det varmt.' });
    }

    // --- Hjemkomst: si fra når oppvarmingen starter, og når huset er klart ---
    const hjem = t.borte ? this.hjemkomstMs(ms, vaner) : null;
    if (hjem !== null) {
      if (varme.forvarmer && ms < hjem && t.varslet.forvarm !== hjem) {
        t.varslet.forvarm = hjem;
        hendelser.push({ type: 'forvarmer', varsle: v.hjemkomst, tekst: `Oppvarmingen til hjemkomst ${UKEDAGER[osloDeler(hjem).ukedag]} kl. ${kl(hjem)} har startet.` });
      }
      // Om huset er varmt, måles mot det rommene skal ha når dere kommer. Det står først i det
      // motoren regner ut etter at klokka er slagen: bildet fra minuttet før har fortsatt
      // bortetemperaturen som krav, og da var alt «varmt» — også et rom på 13 °C som skulle hatt 20.
      const ferskt = varme.ms === undefined || varme.ms === null || varme.ms >= hjem;
      if (ms >= hjem && ms < hjem + TIME_MS && t.varslet.klar !== hjem && ferskt) {
        t.varslet.klar = hjem;
        const kalde = varme.kalde || [];
        hendelser.push({ type: 'hjemkomst_klar', varsle: v.hjemkomst, tekst: kalde.length
          ? `Klokka er ${kl(hjem)}, men huset er ikke helt varmt ennå: ${kalde.map((r) => `${r.navn} ${String(Math.round(r.temp * 10) / 10).replace('.', ',')} °C av ${String(r.krav).replace('.', ',')}`).join(', ')}.`
          : `Huset er varmt og klart til dere kommer (kl. ${kl(hjem)}).` });
      }
    }
    return hendelser;
  }

  /** Når huset skal være varmt igjen (UTC-ms), eller null. Bare i bortemodus. */
  hjemkomstMs(ms, vaner = null) {
    const t = this.t;
    const i = this.i;
    if (!t.borte) return null;
    if (erTid(t.hjemkomst)) return t.hjemkomst;
    if (t.ferie) return null;            // på ferie gjelder bare en hjemkomst du selv har satt
    if (!i.forvarmHjemkomst || i.hjemkomstUkedag === null || i.hjemkomstUkedag === undefined) return null;
    const ukedag = Number(i.hjemkomstUkedag);
    let min = minutter(i.hjemkomstTid, 13 * 60);
    if (i.vanerStyrer && vaner) min = vaner.hjemkomstMinutter(ukedag) ?? min;
    const d = osloDeler(ms);
    const fram = (ukedag - d.ukedag + 7) % 7;
    // Dagen regnes i kalenderdager, ikke i døgn på 24 timer: ved klokkeskiftene er døgnet 23
    // eller 25 timer, og da havnet hjemkomsten på feil dag sett fra timen rundt midnatt.
    const ved = (dager) => osloTilUtc(d.aar, d.mnd, d.dag + dager, Math.floor(min / 60), min % 60);
    let tid = ved(fram);
    // Var klokkeslettet alt passert da bortemodus begynte (avreise søndag kl. 14 med fast hjemkomst
    // søndag kl. 13), er det ikke i dag dere ventes: da gjelder neste uke.
    if (erTid(t.borte_fra) && tid <= t.borte_fra) tid = ved(fram + 7);
    // I dag: tiden gjelder også etter at den er passert, til noen kommer. «Forleng» hopper over dagen.
    if (t.forlenget === osloDato(tid)) return null;
    return tid;
  }

  /** Bortemodus på. Husker når den begynte: en fast hjemkomst som alt var passert da, gjelder ikke. */
  _borteFra(ms) {
    if (!this.t.borte) this.t.borte_fra = ms;
    this.t.borte = true;
  }

  /** Det programmet og berederen trenger å vite om huset akkurat nå. */
  kontekst(ms, vaner = null) {
    const personer = {};
    for (const p of this.i.personer) personer[p.key] = { ...p, hjemme: this.tilstede[p.key] ?? null };
    return { naaMs: ms, borte: Boolean(this.t.borte), ferie: Boolean(this.t.borte && this.t.ferie), hjemkomstMs: this.hjemkomstMs(ms, vaner), alleBorte: this.alleBorte(), personer };
  }

  settBorte(paa, ms) {
    if (paa) this._borteFra(ms);
    else {
      this.t.borte = false; this.t.borte_fra = null;
      this.t.hjemkomst = null; this.t.forlenget = null; this.t.ferie = false; this.t.varslet = {};
      // Slått av for hånd: helgesvaret «bort» slår den ikke på igjen i neste minutt.
      if (this.t.helg && this.t.helg.svar === 'bort') this.t.helg.brukt = true;
    }
    // Ikke la automatikken slå den på igjen samme dag etter at den er slått av for hånd.
    this.t.auto_dag = osloDato(ms);
  }

  /**
   * Sett hjemkomst til et klokkeslett («HH:MM», neste gang det inntreffer) eller et tidspunkt (ms).
   * Alt annet gir en feil med forklaring, og da er ingenting endret.
   */
  settHjemkomst(naar, ms) {
    const tid = tolkHjemkomst(naar, ms);
    this._borteFra(ms);
    this.t.hjemkomst = tid;
    this.t.forlenget = null;
    return tid;
  }

  /**
   * Svar på helgespørsmålet. 'bort': huset senkes i det siste person drar. 'hjemme': ingen
   * automatisk bortemodus resten av uka. Returnerer en bekreftelse.
   */
  svarHelg(svar, ms) {
    const bort = svar === 'bort';
    this.t.helg = { uke: ukestart(osloDato(ms)), svar: bort ? 'bort' : 'hjemme', spurt: 2 };
    if (!bort) return 'Greit — dere blir hjemme i helgen. Huset følger vanlig program.';
    const i = this.i;
    const fast = i.forvarmHjemkomst && i.hjemkomstUkedag !== null && i.hjemkomstUkedag !== undefined;
    return `Greit — huset senkes når alle har dratt${fast ? `, og er varmt igjen ${UKEDAGER[Number(i.hjemkomstUkedag)]} kl. ${i.hjemkomstTid}` : ''}.`;
  }

  /** Ferie: bortemodus uten den faste ukentlige hjemkomsten. `tilMs` er når huset skal være varmt igjen, eller null. */
  settFerie(tilMs, ms) {
    this._borteFra(ms);
    this.t.ferie = true;
    this.t.hjemkomst = erTid(tilMs) && tilMs > ms ? tilMs : null;
    this.t.forlenget = null;
    this.t.varslet = {};
    this.t.auto_dag = osloDato(ms);
  }

  /** Bli borte lenger: dagens (eller neste) faste hjemkomst hoppes over. */
  forleng(ms) {
    const neste = this.hjemkomstMs(ms);
    this.t.hjemkomst = null;
    this.t.forlenget = osloDato(neste ?? ms);
  }

  bilde(ms, vaner = null) {
    const t = this.t;
    const hjemkomst = this.hjemkomstMs(ms, vaner);
    const borte = this.alleBorte();
    let modus = 'Hjemme';
    if (t.borte && t.ferie && hjemkomst === null) modus = 'Ferie';
    else if (t.borte) modus = hjemkomst !== null && ms >= hjemkomst ? 'Venter på dere' : hjemkomst !== null && hjemkomst - ms < 36 * TIME_MS ? 'Borte — varmer til hjemkomst' : 'Borte';
    else if (borte === true) modus = 'Alle ute';
    return {
      modus, borte: Boolean(t.borte), alle_borte: borte, ferie: Boolean(t.borte && t.ferie),
      helg: t.helg ? { svar: t.helg.svar, spurt: t.helg.spurt > 0 } : null,
      // Bare gyldige tidspunkt vises: toISOString() kaster på alt annet, og bildet lages i hvert tick.
      borte_siden: erTid(t.borte_siden) ? new Date(t.borte_siden).toISOString() : null,
      hjemkomst: erTid(hjemkomst) ? new Date(hjemkomst).toISOString() : null,
      personer: this.i.personer.map((p) => ({ key: p.key, navn: p.navn || p.key, type: p.type || 'voksen', hjemme: this.tilstede[p.key] ?? null })),
    };
  }
}

module.exports = { Hus, STANDARD, VARSLER, PERSONTYPER };
