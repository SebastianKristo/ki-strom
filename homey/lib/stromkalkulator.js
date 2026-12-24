'use strict';

/**
 * Strømkalkulatoren: fra målerens register og spotpriser til nettleie, strømstøtte,
 * Norgespris og månedskostnad.
 *
 * Regner på samme måte som Strømkalkulator for Home Assistant (fredrik-lindseth/Stromkalkulator):
 *  - forbruket leses som delta fra målerens kWh-register (samme tall som Elhub og fakturaen);
 *    uten register Riemann-summeres effekten
 *  - hvert intervall prises med sin egen spotpris, tariff og sats, og bokføres da
 *  - kapasitetsleddet følger nettselskapets metode (se fastledd.js) og er et periodebeløp
 *
 * Klassen er ren: ingen Homey, ingen klokke, ingen nett. Appen mater den med prøver og
 * lagrer `tilstand` (et vanlig objekt) mellom omstarter.
 */

const kal = require('./kalender');
const avg = require('./avgifter');
const fl = require('./fastledd');
const kost = require('./kostnad');
const tar = require('./tariff');
const np = require('./norgespris');
const { Timemaler } = require('./timemaler');

const TIME_MS = 3600000;
const MAKS_EFFEKT_W = 500000;        // avvis åpenbart gale målinger
const MAKS_RIEMANN_TIMER = 0.1;      // 6 min — lengre hull integreres ikke (klokkehopp, utfall)
// Et sprang i telleren er bare forbruk hvis huset kan ha brukt det på tiden som er gått: under
// denne snitteffekten siden telleren sist økte, pluss litt slakk for tellere som melder i hele kWh.
// Før var grensen 500 kW og bare for sprang over 100 kWh: 50 kWh på ett minutt ble ført som forbruk.
const MAKS_SNITTEFFEKT_KW = 150;     // ingen bolig trekker dette (3 × 63 A ved 400 V er 43 kW)
const SPRANG_SLAKK_KWH = 2;
const urimeligSprang = (kwh, timer) => kwh > SPRANG_SLAKK_KWH + MAKS_SNITTEFFEKT_KW * Math.max(0, timer);
const FALL_SLAKK_KWH = 0.0005;       // en stand en avrunding under den forrige er samme stand, ikke et fall
const STILLE_PROVE_MS = 90 * 60000;   // uendret register: ny prøve til timemåleren etter så lenge
const EGENDEFINERT = 'custom';   // katalogens oppføring for egne satser

const rund = (v, n = 2) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10 ** n) / 10 ** n);

const STANDARD_INNSTILLINGER = {
  nettselskap: 'elvia',
  boligtype: 'bolig',
  harNorgespris: false,
  avgiftssone: null,            // null = følger nettselskapet
  sikringstrinn: null,          // bare nettselskap med fastledd etter hovedsikring
  varselTerskelKw: 2.0,
  // Egendefinert nettselskap, eller overstyring av katalogen (kr/kWh eks. mva og avgifter):
  energileddDagEksMva: null,
  energileddNattEksMva: null,
  egneTrinn: '',                // «2:155,5:250,10:415»
  prisomraade: null,            // null = følger nettselskapet
  // Norgespris fra 2027 bestilles for ett år om gangen: {"2027": "2027-01-01"} = avtalens startdato.
  // `harNorgespris` gjelder bare første periode, ut 2026.
  norgesprisAvtaler: {},
  // Månedens topper fra før appen begynte å måle (kW, fra nettselskapet). Gjelder bare måneden de ble lagt inn i.
  startTopper: [],
  startMaaned: null,            // «2026-11» — settes når toppene lagres
};

/** «5,2 4.8;4,6» eller [5.2, 4.8] → inntil tre positive tall. */
function tolkTopper(verdi) {
  const deler = Array.isArray(verdi) ? verdi : String(verdi ?? '').split(/[\s;]+|,(?=\s)/);
  return deler.map((x) => Number(String(x).replace(',', '.'))).filter((x) => Number.isFinite(x) && x > 0 && x < 100).slice(0, 3);
}

class Stromkalkulator {
  /**
   * @param {object} tilstand lagret tilstand (endres på stedet)
   * @param {object} innstillinger se STANDARD_INNSTILLINGER
   * @param {object} tariffer innholdet i tariffer.json
   */
  constructor(tilstand, innstillinger, tariffer) {
    this.t = tilstand;
    this.tariffer = tariffer;
    this.settInnstillinger(innstillinger);
    const t = this.t;
    t.maler = t.maler || {};
    t.doegnmaks = t.doegnmaks || {};      // dato → {kw, time} for inneværende og forrige måned
    t.ukestopper = t.ukestopper || {};    // mandag → {kw, dato}, løpende tolv måneder
    t.kroner = t.kroner || kost.ingenKroner();
    t.kwh_dag = t.kwh_dag || 0;
    t.kwh_natt = t.kwh_natt || 0;
    t.dag = t.dag || { dato: null, energi_kr: 0, kwh: 0 };
    t.syntetisk_kwh = t.syntetisk_kwh || 0;
    if (t.maaned === undefined) t.maaned = null;
    if (t.sist === undefined) t.sist = null;
    if (t.forrige === undefined) t.forrige = null;
    if (t.sist_effekt === undefined) t.sist_effekt = null;
    // Felt som kom til etter 0.8.16. Tilstand lagret før da mangler dem og får standardverdien:
    if (t.maalt === undefined) t.maalt = null;             // hva nullpunktet er målt med — se _maalt()
    if (t.hvilende === undefined) t.hvilende = null;       // registerets stand mens effekten brukes — se settKilde()
    if (t.forrige_dag === undefined) t.forrige_dag = null; // dagen før `dag`: {dato, energi_kr, kwh}
    this.maler = new Timemaler(t.maler);
  }

  settInnstillinger(innstillinger) {
    this.i = { ...STANDARD_INNSTILLINGER, ...(innstillinger || {}) };
    const fusjonert = (this.tariffer.fusjoner || {})[this.i.nettselskap];
    if (fusjonert) this.i.nettselskap = fusjonert;
  }

  // ------------------------------------------------------------------
  //  Tariff og satser
  // ------------------------------------------------------------------
  /**
   * Nettselskapets oppføring, med brukerens egne satser og trinn lagt oppå.
   * Med `dato` («ÅÅÅÅ-MM-DD») er det tariffen som gjelder den dagen; uten gjelder dagens.
   */
  dso(dato = null) {
    const i = this.i;
    const oppforing = this.tariffer.nettselskap[i.nettselskap];
    const katalog = oppforing ? tar.tariffVed(oppforing, dato || this.idag || kal.osloDato(Date.now()), this.tariffer.tariffelt || []) : oppforing;
    const grunn = katalog || {
      name: 'Egendefinert', prisomrade: i.prisomraade || 'NO1', supported: true,
      energiledd_dag_eks_mva: 0, energiledd_natt_eks_mva: 0, kapasitetstrinn: [],
    };
    const dso = { ...grunn };
    if (i.energileddDagEksMva !== null && i.energileddDagEksMva !== undefined && i.energileddDagEksMva !== '') {
      dso.energiledd_dag_eks_mva = Number(i.energileddDagEksMva);
      delete dso.energiledd_perioder;
    }
    if (i.energileddNattEksMva !== null && i.energileddNattEksMva !== undefined && i.energileddNattEksMva !== '') {
      dso.energiledd_natt_eks_mva = Number(i.energileddNattEksMva);
      delete dso.energiledd_perioder;
    }
    // Feilen gjelder trinnene slik de står nå: er feltet tømt, er det ingen feil igjen å vise.
    let trinnfeil = null;
    if (i.egneTrinn && String(i.egneTrinn).trim()) {
      try {
        dso.kapasitetstrinn = fl.parseKapasitetstrinn(i.egneTrinn);
        delete dso.kapasitetstrinn_per_boligtype;
        delete dso.kjent_fastledd_maks_kw;
      } catch (e) {
        trinnfeil = e.message;
      }
    }
    this.trinnfeil = trinnfeil;
    return dso;
  }

  avgiftssone() {
    return this.i.avgiftssone || avg.avgiftssoneFor(this.dso());
  }

  prisomraade() {
    return this.i.prisomraade || this.dso().prisomrade || 'NO1';
  }

  /** Energileddet eks. mva som gjelder på tidspunktet: {dag, natt, periode}. Sesongperioder går foran. */
  energileddEksMva(ms) {
    const dso = this.dso(kal.osloDato(ms));
    const periode = fl.finnAktivPeriode(dso.energiledd_perioder, kal.osloDato(ms).slice(5));
    if (periode) return { dag: periode.dag_eks_mva, natt: periode.natt_eks_mva, periode };
    return { dag: dso.energiledd_dag_eks_mva, natt: dso.energiledd_natt_eks_mva, periode: null };
  }

  /**
   * Satsene som gjelder for et intervall som begynner på `ms`. Alt følger forbrukets lokale
   * dato: nettselskapets tariff og dag/natt-regel, avgiftene, strømstøtteterskelen,
   * Norgespris-satsen og om anlegget har en Norgespris-avtale da.
   */
  satser(ms) {
    const sone = this.avgiftssone();
    const dato = kal.osloDato(ms);
    const dag = kal.erDagtariff(ms, this.dso(dato));
    const eks = this.energileddEksMva(ms);
    const o = avg.satserVed(sone, dato);
    return {
      dag,
      energileddInklMva: o.energileddInklMva(dag ? eks.dag : eks.natt),
      avgifterInklMva: o.avgifterInklMva,
      mvaSats: o.mvaSats,
      norgesprisInklMva: o.norgesprisInklMva,
      stromstotteTerskel: o.stromstotteTerskel,
      stromstotteMaksKwh: avg.stromstotteMaksKwh(this.i.boligtype),
      norgesprisMaksKwh: avg.norgesprisMaksKwh(this.i.boligtype),
      harNorgespris: np.harNorgesprisVed(this.i, ms),
      avgifterKjent: o.avgifterKjent,
      avgifterForelopig: o.avgifterForelopig,
      stromstotteKjent: o.stromstotteKjent,
      norgesprisKjent: o.norgesprisKjent,
    };
  }

  /** Fastleddtariffen fra en oppføring slik den gjelder på en dato. Mva følger fakturamåneden. */
  _lagFastleddtariff(dso, dato) {
    return fl.lagTariff(dso, {
      boligtype: this.i.boligtype, mvaSats: avg.satserVed(this.avgiftssone(), dato).mvaSats, sikringstrinn: this.i.sikringstrinn,
    });
  }

  /** Tariffen fastleddet følger i dag (til trinngrensene motoren forsvarer). */
  fastleddtariff() {
    const dato = this.idag || kal.osloDato(Date.now());
    return this._lagFastleddtariff(this.dso(dato), dato);
  }

  /**
   * Fakturamånedens tariffer: ett segment per tariff som gjelder i måneden, med antall dager.
   * En tariff fra den 1. gjelder hele måneden. Starter en tariff midt i måneden, deles
   * månedens fastledd etter antall dager med hver — en antakelse, som i Strømkalkulator.
   */
  fastleddsegmenter(maaned) {
    const [aar, mnd] = maaned.split('-').map(Number);
    const fra = `${maaned}-01`;
    const til = mnd === 12 ? `${aar + 1}-01-01` : `${aar}-${String(mnd + 1).padStart(2, '0')}-01`;
    const oppforing = this.tariffer.nettselskap[this.i.nettselskap];
    if (!oppforing) return [{ fra, til, dager: tar.dagnr(til) - tar.dagnr(fra), tariff: this._lagFastleddtariff(this.dso(fra), fra) }];
    return tar.segmenter(oppforing, fra, til, this.tariffer.tariffelt || [])
      .map((seg) => ({ fra: seg.fra, til: seg.til, dager: seg.dager, tariff: this._lagFastleddtariff(this.dso(seg.fra), fra) }));
  }

  // ------------------------------------------------------------------
  //  Inndata
  // ------------------------------------------------------------------
  /**
   * Effektmåling (W). Brukes bare når måleren ikke har kWh-register: effekten
   * Riemann-summeres til et syntetisk register og går samme vei som et ekte.
   */
  effekt(ms, watt, spot) {
    if (!Number.isFinite(watt) || watt > MAKS_EFFEKT_W) return [];
    // Negativ effekt er strøm UT av huset (sol): da er forbruket fra nettet null. Ble målingen
    // bare hoppet over, sto den forrige positive verdien og talte videre gjennom eksporten.
    const w = Math.max(0, watt);
    const forrige = this.t.sist_effekt;
    if (forrige && ms > forrige.ms) {
      const timer = (ms - forrige.ms) / TIME_MS;
      // Venstre Riemann: effekten som gjaldt i perioden som gikk.
      if (timer <= MAKS_RIEMANN_TIMER) this.t.syntetisk_kwh += (forrige.w / 1000) * timer;
    }
    this.t.sist_effekt = { ms, w };
    return this.energi(ms, this.t.syntetisk_kwh, spot, true, true);
  }

  /**
   * Registerprøve (kWh). Bokfører forbruket siden forrige prøve og lukker ferdige timer.
   * Returnerer timene som ble lukket: [{start, kwh, kvalitet}].
   *
   * `stilleOk`: et uendret register er bare en måling når den som kaller VET at huset ikke
   * bruker strøm (se «Står registeret stille lenge» under). Appen sier nei når den ikke vet.
   * `syntetisk` settes av effekt(): verdien er effektsummen, ikke målerens register.
   */
  energi(ms, kwh, spot, stilleOk = true, syntetisk = false) {
    if (!Number.isFinite(kwh) || kwh < 0) return [];
    const t = this.t;
    if (t.maaned === null) t.maaned = kal.osloMaaned(ms);
    if (!t.startet_ms) t.startet_ms = ms;      // første måling noensinne: herfra kjenner vi forbruket
    // Registeret har rørt seg etter en tid på effekten: det som manglet er ført (se _avstem), og
    // regnskapet begynner på nytt herfra. Som ved et sprang får timen ingen topp.
    if (!syntetisk && t.hvilende && this._avstem(ms, kwh, spot)) {
      t.sist = null;
      t.fall = null;
      this.maler.m.reset = ms / 1000;
    }
    const sist = t.sist;
    // Uendret register er ikke en ny måling. Mange HAN-målere oppdaterer registeret bare én
    // gang i timen; flyttet vi nullpunktet fram hvert minutt, ville hele timens forbruk blitt
    // bokført på det siste minuttet — med neste times pris og tariff.
    this.idag = kal.osloDato(ms);
    if (sist && kwh === sist.kwh) {
      t.fall = null;
      // Står registeret stille lenge fordi huset ikke bruker strøm, får timemåleren likevel en
      // prøve i ny og ne — ellers blir hullet for langt til å interpolere over. Men bare da: står
      // det stille fordi måleren sover eller en melding gikk tapt, sier prøven «ingenting brukt»
      // om tid huset brukte strøm, og alt havner i timen etter — en døgnmaks som aldri fantes.
      if (stilleOk && ms - (t.sist_prove_ms || 0) >= STILLE_PROVE_MS) {
        this.maler.prove(ms / 1000, kwh);
        t.sist_prove_ms = ms;
      }
      return this.tikk(ms);
    }
    if (!sist) {
      this.maler.prove(ms / 1000, kwh);
      t.sist_prove_ms = ms;
      t.sist = { ms, kwh };
      t.sist_okning = ms;
      return this.tikk(ms);
    }
    if (ms <= sist.ms) return this.tikk(ms);          // en prøve fra fortiden

    let fra = sist;
    if (kwh < sist.kwh - FALL_SLAKK_KWH) {
      // Telleren ligger under der den sto. Det kan være et sensorhikk som retter seg, og
      // flyttes nullpunktet nå, blir rettingen bokført som forbruk — ett slikt minutt kunne
      // gi en døgnmaks på flere titalls kW. Nullpunktet står til neste prøve viser hva det var.
      if (!t.fall || kwh <= t.fall.kwh) {
        t.fall = { ms, kwh };
        return this.tikk(ms);
      }
      // Telleren teller videre fra den lave standen: målerbytte eller nullstilling.
      // Regnskapet går videre derfra.
      fra = t.fall;
      t.fall = null;
      // Sagt fra i et døgn: det som ble brukt mellom siste gamle og første nye stand, er ikke målt.
      t.brudd = { ms: fra.ms, type: 'nullstilt', fra_kwh: sist.kwh, til_kwh: fra.kwh };
      this.maler.prove(fra.ms / 1000, fra.kwh);
      t.sist_okning = fra.ms;
    } else {
      t.fall = null;                                    // tilbake på eller over nullpunktet: et hikk
    }

    const delta = Math.max(0, kwh - fra.kwh);
    // Et stort sprang er bare forbruk hvis måleren kan ha levert det på tiden som er gått:
    // 150 kWh etter et døgn uten kontakt er forbruk, 150 kWh på ett minutt er det ikke.
    const timer = (ms - (t.sist_okning || fra.ms)) / TIME_MS;
    const sprang = urimeligSprang(delta, timer);
    if (sprang) {
      this.maler.m.reset = ms / 1000;                   // timen spranget ligger i får ingen topp
      t.brudd = { ms, type: 'sprang', kwh: delta };
    }
    this.maler.prove(ms / 1000, kwh);
    t.sist_prove_ms = ms;
    if (!sprang && delta > 0) {
      this._bokfor(fra.ms, ms, delta, spot);
      // Mens registeret hviler, huskes det effekten fører — det trekkes fra når registeret er tilbake.
      if (syntetisk && t.hvilende) t.hvilende.bokfort += delta;
    }
    if (sprang || delta > 0) t.sist_okning = ms;
    t.sist = { ms, kwh };
    return this.tikk(ms);
  }

  /**
   * Forbruket hentes fra en annen kilde enn før (register ↔ effekt). De to har hver sin
   * skala, så nullpunktet settes på nytt, og timen byttet skjer i får ingen topp.
   */
  byttKilde(ms) {
    this.t.sist = null;
    this.t.sist_effekt = null;
    // Prøvene fra den gamle kilden kan ikke sammenlignes med de nye: de fjernes.
    this.maler.m.prover = [];
    this.maler.m.reset = ms / 1000;
  }

  /**
   * Hva nullpunktet (`sist`) er målt med: {type: 'register'|'effekt', nokkel}. `nokkel` er
   * registeret som er valgt («enhet|kapabilitet»), også mens det hviler og effekten brukes.
   * Tilstand lagret før dette ble husket (til og med 0.8.16) mangler feltet: da leses typen ut av
   * det som er lagret, og nøkkelen er ukjent. null = ingenting er målt ennå.
   */
  _maalt() {
    const t = this.t;
    if (t.maalt) return t.maalt;
    if (!t.sist && !t.sist_effekt) return null;
    // I effektmodus er nullpunktet effektsummen selv.
    const effekt = Boolean(t.sist_effekt) && (!t.sist || t.sist.kwh === t.syntetisk_kwh);
    return { type: effekt ? 'effekt' : 'register', nokkel: null };
  }

  /** Måles forbruket fra denne kilden nå? Før noe er målt, og mens nøkkelen er ukjent, er svaret ja. */
  maalerFra(type, nokkel = null) {
    const m = this._maalt();
    if (!m) return true;
    return m.type === type && (!m.nokkel || !nokkel || m.nokkel === nokkel);
  }

  /**
   * Si fra hva forbruket måles fra nå. Er det noe annet enn nullpunktet er målt med — en annen
   * type, eller et annet register — settes nullpunktet på nytt (byttKilde). Det som måles ligger
   * i tilstanden, så verken en omstart, en pause uten målinger eller et nytt valg i
   * innstillingene får registeret trukket fra en effektsum, eller ett register fra et annet.
   *
   * `hvilende`: vi går fra registeret til effekten mens det samme registeret fortsatt er valgt —
   * det står bare stille. Da huskes standen det sto på, så det registeret har telt i mellomtiden,
   * minus det effekten har ført, kan bokføres når det melder seg igjen (se _avstem).
   *
   * @param {number} ms
   * @param {'register'|'effekt'} type
   * @param {string|null} nokkel registeret som er valgt («enhet|kapabilitet»), eller null
   * @param {boolean} hvilende
   * @returns {boolean} true når kilden ble byttet
   */
  settKilde(ms, type, nokkel = null, hvilende = false) {
    const t = this.t;
    const foer = this._maalt();
    const byttet = Boolean(foer) && (foer.type !== type
      || (type === 'register' && Boolean(foer.nokkel) && Boolean(nokkel) && foer.nokkel !== nokkel));
    // En hvilende stand gjelder bare registeret den ble tatt fra.
    if (t.hvilende && t.hvilende.nokkel !== nokkel) t.hvilende = null;
    if (byttet) {
      const sammeRegister = foer.type === 'register' && Boolean(nokkel) && (!foer.nokkel || foer.nokkel === nokkel);
      // Et register på null er ikke en stand (se velgKilde). En stand som alt hviler, beholdes.
      if (hvilende && type === 'effekt' && sammeRegister && t.sist && t.sist.kwh > 0 && !t.hvilende) {
        t.hvilende = { ms: t.sist.ms, kwh: t.sist.kwh, nokkel, bytte_ms: ms, bokfort: 0 };
      }
      this.byttKilde(ms);
    }
    t.maalt = { type, nokkel };
    return byttet;
  }

  /**
   * Registeret viser noe nytt etter at forbruket en stund er regnet fra effekten. Det registeret
   * har telt siden det sist rørte seg, minus det effekten alt har ført, er forbruk som ikke er
   * bokført: det hører til tiden fra registeret stoppet til effekten tok over, og føres der.
   * Returnerer true når standen er gjort opp (registeret har økt), false når den står urørt.
   */
  _avstem(ms, kwh, spot) {
    const t = this.t;
    const hv = t.hvilende;
    if (kwh < hv.kwh - FALL_SLAKK_KWH) { t.hvilende = null; return false; }   // nullstilt eller ny måler: ingenting å hente
    if (kwh <= hv.kwh + FALL_SLAKK_KWH) return false;                         // står der det sto
    const rest = kwh - hv.kwh - hv.bokfort;
    // Samme rimelighetskrav som for et sprang, målt mot tiden resten skal føres på.
    const timer = (hv.bytte_ms - hv.ms) / TIME_MS;
    const urimelig = urimeligSprang(rest, timer);
    if (rest > 0 && !urimelig && hv.bytte_ms > hv.ms) this._bokfor(hv.ms, hv.bytte_ms, rest, spot);
    t.hvilende = null;
    return true;
  }

  /** Klokka går uten ny måling: månedsskifte og timer som kan lukkes. Returnerer lukkede timer. */
  tikk(ms) {
    this.idag = kal.osloDato(ms);
    if (this.t.maaned === null) return [];
    this._maanedsskifte(ms);
    const lukket = this.maler.oppdater(ms / 1000);
    for (const rad of lukket) this._timeLukket(rad);
    return lukket;
  }

  /** Fordel `kwh` jevnt over [fra, til) og bokfør hver klokketime for seg, med timens egen pris og tariff. */
  _bokfor(fra, til, kwh, spot) {
    const t = this.t;
    const varighet = til - fra;
    let a = fra;
    while (a < til) {
      const b = Math.min(til, kal.timestart(a) + TIME_MS);
      const del = kwh * ((b - a) / varighet);
      this._maanedsskifte(a);
      const satser = this.satser(a);
      const pris = spot ? spot.snitt(a, b) : null;
      const dato = kal.osloDato(a);
      // Klokka kan ha rundet måneden (tikk) før forbruket fra slutten av den kom inn: en måler som
      // melder registeret én gang i timen, leverer månedens siste time like etter midnatt. Det
      // hører til måneden som gikk — med dens kWh-teller for taket på strømstøtte og Norgespris.
      const m = t.forrige && dato.slice(0, 7) === t.forrige.maaned ? t.forrige : t;
      const kroner = kost.kronerForIntervall({ kwh: del, dag: satser.dag, prisEksMva: pris }, satser, m.kroner.kwh);
      m.kroner = kost.pluss(m.kroner, kroner);
      if (satser.dag) m.kwh_dag += del; else m.kwh_natt += del;
      const dag = this._dag(dato);
      if (dag) {
        dag.energi_kr += kost.energiKr(kroner);
        dag.kwh += del;
      }
      a = b;
    }
  }

  /**
   * Dagsregnskapet en dato føres i: dagens, eller dagen før — den er ferdig, men kan få
   * etterslep (forbruk som kommer inn like etter midnatt). Eldre datoer har ikke noe dagsregnskap.
   */
  _dag(dato) {
    const t = this.t;
    if (t.dag.dato === dato) return t.dag;
    if (!t.dag.dato || dato > t.dag.dato) {
      if (t.dag.dato) t.forrige_dag = t.dag;
      t.dag = { dato, energi_kr: 0, kwh: 0 };
      return t.dag;
    }
    return t.forrige_dag && t.forrige_dag.dato === dato ? t.forrige_dag : null;
  }

  /** En hel dags andel av fastleddet i måneden dagen ligger i. 0 når fastleddet ikke er kjent. */
  _fastleddForDag(dato, fastleddNaa) {
    const t = this.t;
    const mnd = dato.slice(0, 7);
    let pris = null;
    if (mnd === t.maaned) pris = fastleddNaa.pris;
    else if (t.forrige && t.forrige.maaned === mnd && t.forrige.fastledd) pris = t.forrige.fastledd.pris;
    const [aar, maaned, dag] = dato.split('-').map(Number);
    const start = kal.osloTilUtc(aar, maaned, dag);
    const [mndStart, mndSlutt] = kal.maanedsvindu(start);
    return kost.fastleddBelop(pris, (kal.osloTilUtc(aar, maaned, dag + 1) - start) / (mndSlutt - mndStart));
  }

  /** Ny kalendermåned i Oslo: arkiver måneden som gikk og begynn på null. */
  _maanedsskifte(ms) {
    const t = this.t;
    const maaned = kal.osloMaaned(ms);
    if (t.maaned === null) { t.maaned = maaned; return; }
    if (maaned <= t.maaned) return;
    t.forrige = {
      maaned: t.maaned, kroner: t.kroner, kwh_dag: t.kwh_dag, kwh_natt: t.kwh_natt,
      har_norgespris: np.harNorgesprisVed(this.i, ms - 1), fastledd: this._fastledd(t.maaned),
    };
    t.maaned = maaned;
    t.kroner = kost.ingenKroner();
    t.kwh_dag = 0;
    t.kwh_natt = 0;
    // Behold døgnmaks for måneden som gikk (siste time lukkes etter skiftet); eldre ryddes.
    for (const dato of Object.keys(t.doegnmaks)) {
      if (dato.slice(0, 7) < t.forrige.maaned) delete t.doegnmaks[dato];
    }
  }

  /** En time er lukket: oppdater døgnmaks og ukestopp for timens egen dato. */
  _timeLukket(rad) {
    if (rad.kwh === null || rad.kwh === undefined) return;
    const t = this.t;
    const startMs = rad.start * 1000;
    const dato = kal.osloDato(startMs);
    const time = kal.osloDeler(startMs).time;
    const kw = rad.kwh;   // kWh i én time = snitteffekt i kW
    if (!t.doegnmaks[dato] || kw > t.doegnmaks[dato].kw) t.doegnmaks[dato] = { kw, time };
    const uke = kal.ukestart(dato);
    if (!t.ukestopper[uke] || kw > t.ukestopper[uke].kw) t.ukestopper[uke] = { kw, dato };
    // Ukestopper eldre enn tolv kalendermåneder (toppens egen dato) er ute.
    const d = kal.osloDeler(startMs);
    const grense = kal.isoDato(d.aar - 1, d.mnd, d.dag);
    for (const [k, v] of Object.entries(t.ukestopper)) {
      if (v.dato <= grense) delete t.ukestopper[k];
    }
    // Månedens siste time lukkes like etter månedsskiftet: fastleddet for forrige måned fryses da.
    if (t.forrige && dato.slice(0, 7) === t.forrige.maaned) t.forrige.fastledd = this._fastledd(t.forrige.maaned);
  }

  // ------------------------------------------------------------------
  //  Avledet
  // ------------------------------------------------------------------
  /** Månedens døgnmakser, høyeste først: [{dato, kw, time}]. */
  topper(maaned = this.t.maaned) {
    // Toppene fra før appen begynte å måle teller som egne dager i måneden de ble lagt inn for.
    const start = this.i.startMaaned === maaned
      ? tolkTopper(this.i.startTopper).map((kw, n) => ({ dato: `${maaned}-00 (${n + 1})`, kw, time: null, start: true }))
      : [];
    return Object.entries(this.t.doegnmaks)
      .filter(([dato]) => dato.slice(0, 7) === maaned)
      .map(([dato, v]) => ({ dato, kw: v.kw, time: v.time }))
      .concat(start)
      .sort((a, b) => b.kw - a.kw || (a.dato < b.dato ? -1 : 1));
  }

  /** Fastleddet for en måned med dagens tariff: grunnlag, trinn, pris og margin. */
  _fastledd(maaned = this.t.maaned) {
    const topper = this.topper(maaned);
    // Før første måling finnes ingen fakturamåned: da gjelder måneden vi er i.
    const segmenter = this.fastleddsegmenter(maaned || (this.idag || kal.osloDato(Date.now())).slice(0, 7));
    const dagerIAlt = segmenter.reduce((sum, seg) => sum + seg.dager, 0);
    const regn = (tariff) => {
      const grunnlag = fl.fastleddGrunnlag(tariff, topper.map((x) => x.kw), Object.values(this.t.ukestopper));
      const trinn = fl.fastleddForGrunnlag(tariff, grunnlag);
      const ukjent = fl.fastleddBelopUkjent(tariff, grunnlag);
      return { tariff, grunnlag, trinn, pris: ukjent ? null : trinn.pris };
    };
    const deler = segmenter.map((seg) => ({ ...seg, ...regn(seg.tariff) }));
    // Det som vises (trinn, margin, neste trinn) er tariffen som gjelder i dag, eller månedens siste.
    const idag = this.idag || kal.osloDato(Date.now());
    const vist = deler.find((d) => idag >= d.fra && idag < d.til) || deler[deler.length - 1];
    const neste = fl.nesteTrinn(vist.tariff, vist.grunnlag, vist.trinn.pris);
    // Månedens beløp: hver tariff for sine dager.
    const pris = deler.some((d) => d.pris === null) ? null : deler.reduce((sum, d) => sum + d.pris * (d.dager / dagerIAlt), 0);
    return {
      metode: vist.tariff.metode,
      grunnlag_kw: vist.grunnlag,
      topp3: topper.slice(0, 3),
      pris: pris === null ? null : Math.round(pris * 100) / 100,
      trinn_nr: vist.trinn.nummer,
      trinn_tekst: vist.trinn.tekst,
      margin_kw: neste.marginKw,
      neste_terskel_kw: neste.terskel,
      neste_pris: neste.nestePris,
      har_neste: !(neste.marginKw === 0 && neste.nestePris === vist.trinn.pris),
      delt: deler.length > 1 ? deler.map((d) => ({ fra: d.fra, til: d.til, dager: d.dager, pris: d.pris })) : null,
    };
  }

  /**
   * Hvor høy kan en time bli i dag uten at fastleddet går opp et trinn?
   * Returnerer kWh, eller null når metoden ikke har trinn / ingen høyere trinn finnes.
   * Brukes av effektmotoren (trinn 2).
   */
  takForIdag(ms, maalKw = null) {
    const terskel = this.forsvartTerskel(ms, maalKw);
    if (terskel === null) return null;
    const tariff = this.fastleddtariff();
    const idag = kal.osloDato(ms);
    const andre = this.topper().filter((x) => x.dato !== idag).map((x) => x.kw);
    if (tariff.metode === fl.METODE.MND_MAX) return terskel;
    // Dager vi ikke kjenner ennå regnes som om de når terskelen — ikke som null. Ellers ville
    // månedens første dager fått tre ganger så stort rom som resten.
    const toAndre = andre.slice(0, 2);
    while (toAndre.length < 2) toAndre.push(terskel);
    return 3 * terskel - toAndre[0] - toAndre[1];
  }

  /**
   * Det høyeste hver av månedens gjenstående dager (i dag medregnet) kan ende på, uten at
   * fastleddet går opp et trinn. kWh, eller null når det ikke er noe trinn å forsvare.
   *
   * `takForIdag` sier hva dagen i dag tåler alene. Brukes det fullt ut tidlig i måneden, er
   * slakken borte: tre dager på grensen er nok til å løfte snittet. Her regnes det derfor med
   * at også dagene som gjenstår kan nå helt opp. Siste dag i måneden er de to tallene like.
   */
  holdbartTak(ms, maalKw = null) {
    const terskel = this.forsvartTerskel(ms, maalKw);
    if (terskel === null) return null;
    const tariff = this.fastleddtariff();
    if (tariff.metode === fl.METODE.MND_MAX) return terskel;
    const idag = kal.osloDato(ms);
    // Dager vi ikke kjenner regnes som om de når terskelen, som i takForIdag (holdbarGrense gjør det).
    const kjente = this.topper().filter((x) => x.dato !== idag).map((x) => x.kw);
    const d = kal.osloDeler(ms);
    const dagerIgjen = new Date(Date.UTC(d.aar, d.mnd, 0)).getUTCDate() - d.dag + 1;
    return fl.holdbarGrense(terskel, kjente, dagerIgjen);
  }

  /**
   * Trinngrensen (kW) som står igjen å forsvare denne måneden: den nærmeste over dagens snitt,
   * eller et ønsket trinn («hold meg under 5 kW») så lenge det kan nås. Er det ønskede alt
   * passert, er neste grense over dagens snitt det som gjelder. Null når metoden ikke har
   * trinn, eller ingen høyere trinn finnes.
   */
  forsvartTerskel(ms, maalKw = null) {
    this.idag = kal.osloDato(ms);
    const tariff = this.fastleddtariff();
    if (!fl.TRINNBASERTE.has(tariff.metode) || !tariff.trinn.length) return null;
    const f = this._fastledd();
    let terskel = f.har_neste ? f.neste_terskel_kw : null;
    if (maalKw !== null && Number.isFinite(Number(maalKw)) && f.grunnlag_kw < Number(maalKw)) terskel = Number(maalKw);
    return terskel;
  }

  /**
   * Hva én kWh til koster i timen som begynner på `ms`: kraft (etter strømstøtte, eller
   * Norgespris) pluss energiledd. Fastleddet er ikke med — det følger toppene, ikke kWh.
   * Uten spotpris brukes `reserve` for kraften, så planleggeren fortsatt ser dag/natt-tariffen.
   */
  marginalpris(ms, spot, reserve = 1.0) {
    const satser = this.satser(ms);
    const mnd = this.t.kroner.kwh;
    const eks = spot ? spot.snitt(kal.timestart(ms), kal.timestart(ms) + TIME_MS) : null;
    let kraft;
    if (satser.harNorgespris && satser.norgesprisInklMva !== null && mnd < satser.norgesprisMaksKwh) kraft = satser.norgesprisInklMva;
    else if (eks === null) kraft = reserve;
    else {
      const inkl = eks * (1 + satser.mvaSats);
      const stotte = !satser.harNorgespris && mnd < satser.stromstotteMaksKwh ? avg.stromstottePerKwh(inkl, satser.stromstotteTerskel) : 0;
      kraft = inkl - stotte;
    }
    return kraft + satser.energileddInklMva;
  }

  /** Alt appen viser: priser nå, kapasitetstrinn, månedstall og forrige måned. */
  snapshot(ms, spot, naaKwh = null) {
    this.idag = kal.osloDato(ms);
    const t = this.t;
    const i = this.i;
    const satser = this.satser(ms);
    const harNp = satser.harNorgespris;
    const dato = this.idag;
    const dsoNaa = this.dso(dato);
    const oppforing = this.tariffer.nettselskap[i.nettselskap];
    const neste = oppforing ? tar.nesteVersjon(oppforing, dato) : null;
    const dagperiode = (dso) => `${dso.helg_som_natt === false ? 'alle dager' : 'hverdager'} ${String(dso.dag_start_time ?? 6).padStart(2, '0')}–${String(dso.dag_slutt_time ?? 22).padStart(2, '0')}`;
    const o = avg.satserVed(this.avgiftssone(), dato);
    const sone = this.avgiftssone();
    const eks = this.energileddEksMva(ms);
    const f = this._fastledd();
    const kroner = t.kroner;
    const mndKwh = kroner.kwh;

    const spotEks = spot ? spot.prisVed(ms) : null;
    const spotInkl = spotEks === null ? null : spotEks * (1 + satser.mvaSats);
    const stotteGjenstaar = Math.max(0, satser.stromstotteMaksKwh - mndKwh);
    const stotte = spotInkl === null || harNp || stotteGjenstaar <= 0 ? 0 : avg.stromstottePerKwh(spotInkl, satser.stromstotteTerskel);
    const norgesprisOverTak = mndKwh >= satser.norgesprisMaksKwh;
    const fastleddPerKwh = (f.pris || 0) / kal.dagerIMaaned(ms) / 24;
    const energiledd = satser.energileddInklMva;

    // Kraftprisen kunden betaler nå, og hva alternativet (Norgespris ↔ spot med støtte) ville kostet.
    const stotteUtenNorgespris = spotInkl === null || stotteGjenstaar <= 0 ? 0 : avg.stromstottePerKwh(spotInkl, satser.stromstotteTerskel);
    const kraftNorgespris = norgesprisOverTak ? spotInkl : satser.norgesprisInklMva;
    const kraftSpot = spotInkl === null ? null : spotInkl - stotteUtenNorgespris;
    const kraft = harNp ? kraftNorgespris : kraftSpot;
    const alternativ = harNp ? kraftSpot : kraftNorgespris;
    const total = kraft === null || kraft === undefined ? null : kraft + energiledd + fastleddPerKwh;
    // Forløpt del av måneden i timer, til estimatet. De første seks timene regnes som seks,
    // så én times forbruk like etter midnatt den 1. ikke ganges opp til en hel måned.
    // Begynte målingen midt i måneden, er det tiden siden da som er målt — ikke hele måneden
    // hittil: ellers ville fem dagers forbruk blitt delt på tjuefem, og estimatet altfor lavt.
    const [mndFra, mndTil] = kal.maanedsvindu(ms);
    const maaltFraMs = Math.max(mndFra, t.startet_ms || 0);
    const andelTimer = Math.max(ms - maaltFraMs, 6 * TIME_MS) / (mndTil - mndFra);

    const andel = kal.forloptAndelAvMaaned(ms);
    const fastleddHittil = kost.fastleddBelop(f.pris, andel);
    const energileddKr = kost.energileddKr(kroner);
    const energiKr = kost.energiKr(kroner);
    const [mndStart, mndSlutt] = kal.maanedsvindu(ms);
    const d = kal.osloDeler(ms);
    const sekunderIdag = (ms - kal.osloTilUtc(d.aar, d.mnd, d.dag)) / 1000;
    const dagensFastledd = kost.fastleddBelop(f.pris, (sekunderIdag * 1000) / (mndSlutt - mndStart));
    const idag = t.dag.dato === dato ? t.dag : { energi_kr: 0, kwh: 0 };
    // Dagen som sist ble ferdig, slik den står nå. Etterslep føres hit, så historikken kan rettes.
    let ferdig = null;
    if (t.dag.dato && t.dag.dato < dato) ferdig = t.dag;
    else if (t.forrige_dag && t.forrige_dag.dato < dato) ferdig = t.forrige_dag;
    const [timeKwh, timeKvalitet] = this.maler.forelopig(ms / 1000, naaKwh ?? (t.sist ? t.sist.kwh : null));

    const problemer = [];
    if (spotEks === null) problemer.push('spotpris mangler');
    if (!this.tariffer.nettselskap[i.nettselskap] && i.nettselskap !== EGENDEFINERT) problemer.push('ukjent nettselskap');
    if (f.pris === null) problemer.push(f.trinn_tekst);
    if (this.trinnfeil) problemer.push(`egne trinn: ${this.trinnfeil}`);
    // Kapasitetstrinnet bygger på månedens topper. Uten målinger, eller med målinger fra bare en
    // del av måneden, er det for lavt — si fra i stedet for å vise et galt trinn uten forbehold.
    const harStart = i.startMaaned === t.maaned && tolkTopper(i.startTopper).length > 0;
    const maaltFra = t.startet_ms ? kal.osloDato(t.startet_ms) : null;
    const delAvMaaned = maaltFra !== null && maaltFra.slice(0, 7) === t.maaned && maaltFra.slice(8) !== '01';
    if (!t.sist) problemer.push('ingen målerdata ennå — sjekk at strømmåleren er valgt');
    const merknader = [];      // forbehold som ikke er feil: vises, men slår ikke ut som måledata-problem
    // Telleren har gjort noe en teller ikke gjør. Det er håndtert, men skal ikke skje i det
    // stille: et sprang kan være en måler som er byttet, eller en som teller feil.
    if (t.brudd && Number.isFinite(t.brudd.ms) && ms - t.brudd.ms < 24 * TIME_MS && ms >= t.brudd.ms) {
      const d = kal.osloDeler(t.brudd.ms);
      const naar = `${d.dag}.${d.mnd}. kl. ${String(d.time).padStart(2, '0')}:${String(d.minutt).padStart(2, '0')}`;
      merknader.push(t.brudd.type === 'sprang'
        ? `telleren i strømmåleren hoppet ${Math.round(t.brudd.kwh)} kWh ${naar}. Det er mer enn huset kan ha brukt, og er ikke regnet som forbruk. Timen det skjedde i, teller ikke som topp`
        : `telleren i strømmåleren begynte på nytt ${naar} (fra ${Math.round(t.brudd.fra_kwh)} til ${rund(t.brudd.til_kwh, 1)} kWh) — målerbytte eller nullstilling. Regnskapet går videre fra den nye standen, og timen det skjedde i, teller ikke som topp`);
    }
    if (t.sist && !f.topp3.length) merknader.push('ingen topper ennå — den første kommer når en hel klokketime er målt');
    if (delAvMaaned && !harStart && fl.TRINNBASERTE.has(f.metode)) {
      merknader.push(`kapasitetstrinnet bygger bare på målinger fra ${maaltFra.slice(8)}.${maaltFra.slice(5, 7)}. — legg inn månedens topper fra nettselskapet under Strøm`);
    }
    if (harNp && satser.norgesprisInklMva === null) problemer.push(`Norgespris-satsen for ${dato.slice(0, 4)} er ikke lagt inn ennå — beløpene er ukjente til den er vedtatt`);
    if (!satser.avgifterKjent) merknader.push(`avgiftene for ${dato.slice(0, 4)} er ikke lagt inn ennå — regner med fjorårets satser`);
    else if (satser.avgifterForelopig) merknader.push(satser.avgifterForelopig);
    // Katalogen har nettleien for ett år. Er forbruket fra et senere år, og nettselskapet ikke har
    // fått en tariff som gjelder fra det året, er det gamle satser som brukes — og de fleste
    // nettselskap endrer satsene ved årsskiftet. Har brukeren lagt inn alle satsene selv, er det
    // deres egne tall som gjelder.
    const katalogAar = Math.max(Number(this.tariffer.satser_gjelder_aar) || 0, Number(String(dsoNaa.gyldig_fra || '').slice(0, 4)) || 0);
    const erSatt = (v) => v !== null && v !== undefined && String(v).trim() !== '';
    const alleSatserEgne = erSatt(i.energileddDagEksMva) && erSatt(i.energileddNattEksMva) && erSatt(i.egneTrinn);
    if (oppforing && i.nettselskap !== EGENDEFINERT && !alleSatserEgne && katalogAar > 0 && Number(dato.slice(0, 4)) > katalogAar) {
      merknader.push(`nettleien for ${dato.slice(0, 4)} er ikke lagt inn ennå — regner med satsene fra ${katalogAar}, som nettselskapet kan ha endret`);
    }
    if (!harNp && !satser.stromstotteKjent) merknader.push(`strømstøtteterskelen for ${dato.slice(0, 4)} er ikke lagt inn ennå — regner med fjorårets`);
    if (!harNp && i.harNorgespris === true && np.avtaleaar(ms) > np.FOERSTE_AAR) {
      merknader.push(`Norgespris må bestilles på nytt for ${np.avtaleaar(ms)}. Registrer avtalens startdato under Strøm; til da regnes det strømstøtte`);
    }
    if (f.delt) merknader.push(`nettselskapet bytter tariff denne måneden — fastleddet er delt etter antall dager med hver`);
    if (kroner.kwh_uten_pris > 0.01) problemer.push(`${rund(kroner.kwh_uten_pris, 1)} kWh uten spotpris denne måneden`);

    const forrige = t.forrige ? this._forrigeSnapshot() : null;

    return {
      tid: new Date(ms).toISOString(),
      nettselskap: dsoNaa.name,
      prisomraade: this.prisomraade(),
      avgiftssone: sone,
      boligtype: i.boligtype,
      nettleie: {
        tariff: satser.dag ? 'dag' : 'natt',
        energiledd: rund(energiledd, 4),
        energiledd_dag: rund(o.energileddInklMva(eks.dag), 4),
        energiledd_natt: rund(o.energileddInklMva(eks.natt), 4),
        dag_periode: dagperiode(dsoNaa),
        tariff_gjelder_fra: dsoNaa.gyldig_fra || null,
        neste_tariff: neste ? {
          gyldig_fra: neste.gyldig_fra,
          energiledd_dag_eks_mva: neste.energiledd_dag_eks_mva,
          energiledd_natt_eks_mva: neste.energiledd_natt_eks_mva,
          dag_periode: dagperiode(neste),
        } : null,
        fastledd_delt: f.delt,
        sesongperiode: eks.periode ? `${eks.periode.fra}–${eks.periode.til}` : null,
        offentlige_avgifter: rund(satser.avgifterInklMva, 4),
        fastledd_metode: f.metode,
        kapasitetsledd: f.pris,
        kapasitetstrinn_nr: f.trinn_nr,
        kapasitetstrinn: f.trinn_tekst,
        grunnlag_kw: rund(f.grunnlag_kw, 2),
        snitt_topp_kw: rund(f.topp3.length ? f.topp3.reduce((s, x) => s + x.kw, 0) / f.topp3.length : 0, 2),
        topper: f.topp3.map((x) => ({ dato: x.start ? null : x.dato, time: x.time, kw: rund(x.kw, 2), start: Boolean(x.start) })),
        maalt_fra: maaltFra,
        kapasitetstrinn_usikkert: delAvMaaned && !harStart && fl.TRINNBASERTE.has(f.metode),
        startverdier: harStart,
        margin_kw: f.margin_kw,
        neste_trinn_pris: f.neste_pris,
        kapasitetsvarsel: f.har_neste ? f.margin_kw < Number(i.varselTerskelKw) : false,
        tak_idag_kwh: rund(this.takForIdag(ms), 2),
        fastledd_per_kwh: rund(fastleddPerKwh, 4),
      },
      pris: {
        spot_eks_mva: rund(spotEks, 4),
        spot: rund(spotInkl, 4),
        stromstotte: rund(stotte, 4),
        spot_etter_stotte: rund(spotInkl === null ? null : spotInkl - stotte, 4),
        stromstotte_gjenstaaende_kwh: rund(stotteGjenstaar, 1),
        norgespris: satser.norgesprisInklMva,
        har_norgespris: harNp,
        norgespris_aktiv: harNp && !norgesprisOverTak,
        avgifter_sats_kjent: satser.avgifterKjent,
        avgifter_sats_forelopig: Boolean(satser.avgifterKjent && satser.avgifterForelopig),
        stromstotte_sats_kjent: satser.stromstotteKjent,
        norgespris_sats_kjent: satser.norgesprisKjent,
        kraft: rund(kraft, 4),
        strompris: rund(kraft === null || kraft === undefined ? null : kraft + energiledd, 4),
        total: rund(total, 4),
        total_uten_stotte: rund(spotInkl === null || (harNp && kraftNorgespris === null) ? null : (harNp ? kraftNorgespris : spotInkl) + energiledd + fastleddPerKwh, 4),
        prisforskjell_norgespris: rund(alternativ === null || alternativ === undefined || kraft === null || kraft === undefined ? null : alternativ - kraft, 4),
      },
      maaned: {
        maaned: t.maaned,
        kwh: rund(mndKwh, 3),
        kwh_dag: rund(t.kwh_dag, 3),
        kwh_natt: rund(t.kwh_natt, 3),
        strom_kr: rund(kroner.strom_kr),
        stromstotte_kr: rund(kroner.stromstotte_kr),
        energiledd_kr: rund(energileddKr),
        avgifter_kr: rund(kroner.avgifter_kr),
        fastledd_kr: rund(fastleddHittil),
        nettleie_kr: rund(energileddKr + fastleddHittil),
        nettleie_total_kr: rund(energileddKr + fastleddHittil - kroner.stromstotte_kr),
        kostnad_kr: rund(energiKr + fastleddHittil),
        estimert_kr: rund(energiKr / andelTimer + (f.pris || 0)),
        norgespris_besparelse_kr: rund(kroner.norgespris_differanse_kr),
        norgespris_kompensasjon_kr: rund(kroner.norgespris_kompensasjon_kr),
        kwh_uten_pris: rund(kroner.kwh_uten_pris, 3),
      },
      idag: {
        kwh: rund(idag.kwh, 3),
        kostnad_kr: rund(idag.energi_kr + dagensFastledd),
      },
      forrige_dag: ferdig ? {
        dato: ferdig.dato,
        kwh: rund(ferdig.kwh, 3),
        kostnad_kr: rund(ferdig.energi_kr + this._fastleddForDag(ferdig.dato, f)),
      } : null,
      time: { kwh: rund(timeKwh, 3), kvalitet: timeKvalitet },
      forrige_maaned: forrige,
      problemer,
      merknader,
    };
  }

  _forrigeSnapshot() {
    const p = this.t.forrige;
    const f = p.fastledd || {};
    const energileddKr = kost.energileddKr(p.kroner);
    return {
      maaned: p.maaned,
      kwh: rund(p.kroner.kwh, 3),
      kwh_dag: rund(p.kwh_dag, 3),
      kwh_natt: rund(p.kwh_natt, 3),
      strom_kr: rund(p.kroner.strom_kr),
      stromstotte_kr: rund(p.kroner.stromstotte_kr),
      energiledd_kr: rund(energileddKr),
      avgifter_kr: rund(p.kroner.avgifter_kr),
      kapasitetsledd: f.pris ?? null,
      kapasitetstrinn: f.trinn_tekst || null,
      snitt_topp_kw: rund(f.grunnlag_kw, 2),
      topper: (f.topp3 || []).map((x) => ({ dato: x.dato, time: x.time, kw: rund(x.kw, 2) })),
      nettleie_kr: rund(energileddKr + (f.pris || 0)),
      kostnad_kr: rund(kost.energiKr(p.kroner) + (f.pris || 0)),
      norgespris_kompensasjon_kr: rund(p.kroner.norgespris_kompensasjon_kr),
    };
  }
}

module.exports = { Stromkalkulator, STANDARD_INNSTILLINGER, EGENDEFINERT, MAKS_SNITTEFFEKT_KW, SPRANG_SLAKK_KWH, urimeligSprang, STILLE_PROVE_MS };
