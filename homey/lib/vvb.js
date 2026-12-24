'use strict';

/**
 * Varmtvannsbereder: metning, vindu, prisstyring og vernet rundt.
 *
 * Berederen har ingen temperatursensor, men den har en termostat. Bryter PÅ og effekt ~0
 * i noen minutter betyr at termostaten har koblet ut: vannet er varmet til termostatens
 * innstilling. Mer enn det vet ikke appen — den måler ikke temperatur, og den sier derfor
 * aldri at vannet er «legionellasikkert». Et ødelagt element gir samme signatur, så berederen
 * må HA trukket effekt siden bryteren ble slått på før null effekt telles som metning.
 *
 * Tryggeste tilstand er PÅ, med berederens egen termostat som styrer. Appen slår bare av
 * (flytter oppvarmingen) når eieren har bekreftet at det er forsvarlig for denne berederen,
 * og da med én full oppvarming i døgnet og et hardt tak på timene mellom dem. Reglene står
 * i vvbvern.js, og hver av-kommando går gjennom dem. Pris, effekt, bortemodus og ferie får
 * aldri hindre oppvarmingen.
 *
 * En oppvarming som er startet, får gå til termostaten kobler ut; uten priser følges vinduet.
 */

const { osloDeler, osloTilUtc } = require('./kalender');
const { minutter, mellom } = require('./program');
const vern = require('./vvbvern');

const { GRENSER, TILLIT } = vern;

const TIME_MS = 3600000;
const DOGN_MS = 86400000;

/** «06:00» i norsk tid. */
function klokke(ms) {
  const d = osloDeler(ms);
  return `${String(d.time).padStart(2, '0')}:${String(d.minutt).padStart(2, '0')}`;
}

/** «3,5 timer» eller «40 minutter». */
function varighet(timer) {
  if (timer < 1) return `${Math.max(1, Math.round(timer * 60))} minutter`;
  return `${(Math.round(timer * 10) / 10).toString().replace('.', ',')} timer`;
}

const STANDARD = {
  bryter: null,                 // {enhet, kap} — onoff på releet
  effekt: null,                 // {enhet, kap} — measure_power
  prisstyring: true,            // av = berederen står som den står
  alltidPa: false,
  vinduStart: '22:00',
  klarInnen: '05:00',
  folgSpotpris: false,          // velg de billigste timene fram til fristen i stedet for hele vinduet
  billigsteTimer: 6,
  // Forutsetningene for at appen får slå berederen av. Uten dem står releet på hele tiden.
  termostatC: null,             // det termostaten på berederen står på (FHI: minst 70 °C)
  fastMontert: false,           // releet er fast montert av elektriker og dimensjonert for berederen
  utfallSikring: null,          // 'auto_paa' = releet slår seg på selv, 'ingen' = ingen sikring (da flyttes ikke oppvarmingen)
  terskelW: 150,
  metningMinutter: 12,          // så lenge må elementet ha stått uten å trekke strøm før releet slås av
  maksMinUtenEffekt: 10,
  maksOppvarmingMin: 720,       // øvre grense for hvor lang en oppvarming antas å være (til planleggingen)
  nominellKw: 2.0,
  borteModus: 'paa',            // tomt hus (helgetur): 'paa' = stå på hele tiden, 'vindu' = som ellers
  fristSjekk: true,             // varm uansett pris og effekt når det ellers ikke rekker å bli ferdig til fristen
  standardOppvarmingMin: 180,   // antatt oppvarmingstid til berederen har vist sin egen
};

const TILSTAND = {
  siste_syklus: null, har_trukket: false, startet: null, tvungen: false, boost_til: null,
  under_siden: null, var_aktiv: false, var_mettet: false, siste_bryter: null, kritisk: false, billige: [],
  syklus: false, uten_effekt: 0, logg: [], varigheter: [], morgen: null,
  // Vernet: når termostaten sist ble sett koble ut etter en troverdig oppvarming, og hvem som slo av.
  siste_min: null, siste_kort: false, korte: 0, av_timer_foer: 0,
  av_siden: null, slo_av_ms: null, av_varslet: false, frigitt_ms: null,
  aktiv_siden: null, sist_trukket_ms: null, for_lenge: false, taus_siden: null, taus_varslet: false,
  taus_bedt_ms: null, taus_bedt_ok: false,
  forutsetning_varslet: false, holdt_igjen: null, trekk_start_ms: null,
};

/**
 * Klokkeslettet `min` (minutter etter midnatt, norsk tid) på dagen `ms` ligger i, flyttet `dager`
 * hele kalenderdøgn. Et kalenderdøgn er 23 eller 25 timer de to nettene klokka stilles: å legge
 * til 24 timer ga da en frist som lå en time feil.
 */
function klokkeslett(ms, min, dager = 0) {
  const d = osloDeler(ms);
  return osloTilUtc(d.aar, d.mnd, d.dag + dager, Math.floor(min / 60), min % 60);
}

class Bereder {
  /** @param {object} tilstand lagret tilstand @param {object} innstillinger se STANDARD */
  constructor(tilstand, innstillinger) {
    this.m = tilstand;
    const m = this.m;
    const eldre = m.bekreftet_ms === undefined;
    for (const [k, v] of Object.entries(TILSTAND)) {
      if (m[k] === undefined) m[k] = Array.isArray(v) ? [] : v;
    }
    // Tilstand fra før vernet: har berederen lært egne varigheter, er siste metning en ekte observasjon.
    if (eldre) m.bekreftet_ms = m.siste_syklus !== null && m.varigheter.length ? m.siste_syklus : null;
    this.settInnstillinger(innstillinger);
  }

  settInnstillinger(innstillinger) {
    this.i = { ...STANDARD, ...(innstillinger || {}) };
    this._lf = null;
  }

  konfigurert() {
    return Boolean(this.i.bryter && this.i.bryter.enhet);
  }

  // ------------------------------------------------------------------
  //  Vernet
  // ------------------------------------------------------------------
  /** Forutsetningene for lastflytting, punkt for punkt. */
  lastflytting() {
    if (!this._lf) this._lf = vern.forutsetninger(this.i);
    return this._lf;
  }

  /** Flytter appen oppvarmingen (slår av og på), eller står berederen bare på? */
  flytter() {
    return Boolean(this.i.prisstyring) && !this.i.alltidPa && this.lastflytting().ok;
  }

  timerSidenBekreftet(ms) {
    return this.m.bekreftet_ms === null ? null : (ms - this.m.bekreftet_ms) / TIME_MS;
  }

  /** Det vernet trenger å vite. */
  fakta(ms, effektW, mettet = false) {
    return {
      tillatt: this.lastflytting().ok,
      feil: Boolean(this.m.kritisk),
      effektW,
      terskelW: this.i.terskelW,
      mettet,
      timerSidenBekreftet: this.timerSidenBekreftet(ms),
      egetSlipp: this.egetSlipp(ms),
    };
  }

  /** Releet ble nettopp slått på av appens egen frigivelse (se `sluppet`). */
  egetSlipp(ms) {
    return Boolean(this.m.frigitt_ms) && ms - this.m.frigitt_ms < GRENSER.EGET_SLIPP_MIN * 60000;
  }

  /** Releet er av fordi appen slo det av: slutter appen å styre, må det slås på igjen. */
  maaSlippes(bryter) {
    return bryter === false && Boolean(this.m.slo_av_ms);
  }

  /**
   * Releet svarer ikke, og det var appen som sist slo det av. Da vet ingen om berederen får
   * strøm, og tryggeste tilstand er PÅ: koblingen ber releet slå seg på, så berederens egen
   * termostat tar over hvis kommandoen når fram. Det ventes litt først, så et relé som er borte
   * i et par minutter, ikke slås på midt i en planlagt pause. Så lenge releet er taust, bes det
   * igjen: hvert tiende minutt til kommandoen er tatt imot, deretter én gang i timen.
   */
  maaSlippesBlindt(ms) {
    const m = this.m;
    const vent = GRENSER.TAUST_SLIPP_MIN * 60000;
    if (!m.slo_av_ms || m.taus_siden === null || ms - m.taus_siden < vent) return false;
    const igjen = m.taus_bedt_ok ? GRENSER.TAUST_SLIPP_IGJEN_MIN * 60000 : vent;
    return m.taus_bedt_ms === null || ms < m.taus_bedt_ms || ms - m.taus_bedt_ms >= igjen;
  }

  /**
   * Koblingen har bedt et relé som ikke svarer, om å slå seg på. `ok`: kommandoen ble tatt imot.
   * Ansvaret (`slo_av_ms`) står: ingen har sett releet på. Returnerer true første gang
   * kommandoen blir tatt imot i en taus periode — da skal eieren få vite det.
   */
  bedtBlindt(ms, ok) {
    const m = this.m;
    m.taus_bedt_ms = ms;
    if (!ok) return false;
    m.ba_om_paa_ms = ms;
    if (m.taus_bedt_ok) return false;
    m.taus_bedt_ok = true;
    m.logg = m.logg.concat([{ ms, paa: true, grunn: 'releet svarer ikke, og appen hadde slått det av — bedt om PÅ uten å kunne se om det virket' }]).slice(-12);
    return true;
  }

  /** Releet er sluppet på av koblingen. */
  sluppet(ms, grunn) {
    const m = this.m;
    m.frigitt_ms = ms;
    m.slo_av_ms = null;
    m.logg = m.logg.concat([{ ms, paa: true, grunn: grunn || 'appen styrer ikke lenger — releet er sluppet på' }]).slice(-12);
  }

  /**
   * Hvor godt appen vet at berederen er varmet opp: [nivå, forklaring].
   * BEKREFTET krever at termostaten er sett koble ut etter en troverdig oppvarming, nylig nok,
   * og at termostatens innstilling er oppgitt til minst 70 °C. Alt annet er svakere.
   */
  tillit(ms, bryter) {
    const m = this.m;
    const lf = this.lastflytting();
    const t = this.timerSidenBekreftet(ms);
    if (m.kritisk) return [TILLIT.FEIL, 'Releet har stått på lenge uten at elementet trekker strøm. Sjekk sikring og element.'];
    if (m.for_lenge) return [TILLIT.FEIL, `Elementet har trukket strøm i over ${GRENSER.MAKS_OPPVARMING_TIMER} timer uten at termostaten har koblet ut.`];
    if (bryter === null) return [TILLIT.UKJENT, 'Releet svarer ikke.'];
    if (!lf.punkter.find((p) => p.id === 'maaling').ok) return [TILLIT.UKJENT, 'Releet har ingen effektmåling, så appen kan ikke se om berederen varmer.'];
    if (t === null) return [TILLIT.UKJENT, 'Ingen full oppvarming er observert ennå.'];
    if (t > GRENSER.MAKS_TIMER_MELLOM) {
      // Releet har stått på helt siden da, og termostaten har ikke bedt om varme: mest sannsynlig
      // er tanken fortsatt varm. Det er en slutning, ikke noe appen har sett.
      if (bryter && m.startet !== null && m.startet <= m.bekreftet_ms) {
        return [TILLIT.ANSLATT, `Releet har stått på siden termostaten sist koblet ut for ${varighet(t)} siden, og den har ikke bedt om varme etterpå. Vannet er trolig varmt, men det er ikke bekreftet.`];
      }
      return [TILLIT.UKJENT, `Sist observerte fulle oppvarming var for ${varighet(t)} siden.`];
    }
    if (m.siste_kort) return [TILLIT.ANSLATT, `Siste oppvarming var uvanlig kort (${m.siste_min} min) og regnes ikke som bekreftet. Forrige fulle oppvarming var for ${varighet(t)} siden.`];
    const termostat = lf.punkter.find((p) => p.id === 'termostat');
    if (!termostat.ok) return [TILLIT.ANSLATT, `Termostaten koblet ut for ${varighet(t)} siden. ${termostat.tekst}`];
    return [TILLIT.BEKREFTET, `Termostaten koblet ut for ${varighet(t)} siden (kl. ${klokke(m.bekreftet_ms)}). Den er oppgitt til ${Number(this.i.termostatC)} °C.`];
  }

  // ------------------------------------------------------------------
  //  Avledet
  // ------------------------------------------------------------------
  /** Overstyrt av brukeren: releet står på til dette tidspunktet, uansett pris, effekt og bortemodus. */
  overstyrt(ms) {
    return Boolean(this.m.paa_til) && this.m.paa_til > ms;
  }

  iVindu(ms) {
    const d = osloDeler(ms);
    return mellom(minutter(this.i.vinduStart, 22 * 60), minutter(this.i.klarInnen, 5 * 60), d.time * 60 + d.minutt);
  }

  dagerSiden(ms) {
    return this.m.siste_syklus === null ? null : (ms - this.m.siste_syklus) / DOGN_MS;
  }

  /** Bekreftet ferdig oppvarmet så nylig at det gjelder for dette døgnet. */
  nylig(ms) {
    const t = this.timerSidenBekreftet(ms);
    return t !== null && t <= GRENSER.BOR_TIMER_MELLOM;
  }

  /** Taket er passert mens appen flytter oppvarmingen: nå varmes det uansett. */
  forfalt(ms) {
    if (!this.flytter()) return false;
    const t = this.timerSidenBekreftet(ms);
    return t === null || t > GRENSER.MAKS_TIMER_MELLOM;
  }

  boostAktiv(ms) {
    return this.m.boost_til !== null && this.m.boost_til > ms;
  }

  /** Har berederen nådd settpunktet siden vinduet sist åpnet? */
  ferdigIVinduet(ms) {
    const startMin = minutter(this.i.vinduStart, 22 * 60);
    let start = klokkeslett(ms, startMin);
    if (ms < start) start = klokkeslett(ms, startMin, -1);
    return this.m.siste_syklus !== null && this.m.siste_syklus > start;
  }

  /** Neste frist (UTC-ms): når vannet skal være varmt. */
  fristEtter(ms) {
    const klarMin = minutter(this.i.klarInnen, 5 * 60);
    const klar = klokkeslett(ms, klarMin);
    return klar > ms ? klar : klokkeslett(ms, klarMin, 1);
  }

  /** Hvor lang tid en oppvarming trenger (minutter): den lengste av de siste, med margin. */
  behovMin() {
    const v = this.m.varigheter;
    const grunnlag = v.length ? Math.max(...v) * 1.2 + 15 : Number(this.i.standardOppvarmingMin) || 180;
    return Math.round(Math.min(this.i.maksOppvarmingMin, Math.max(45, grunnlag)));
  }

  /**
   * Fristen nærmer seg og vannet er ikke varmt: nå må berederen gå, uansett pris og effekt.
   * Gjelder bare når appen flytter oppvarmingen.
   */
  maaRekke(ms) {
    const i = this.i;
    if (!i.fristSjekk || !this.flytter()) return false;
    if (this.m.var_mettet || this.ferdigIVinduet(ms)) return false;
    return this.fristEtter(ms) - ms <= this.behovMin() * 60000;
  }

  /**
   * Morgensjekken: én gang per døgn, i det fristen passerer. Ble vannet varmt siden vinduet åpnet?
   * @returns {object|null} hendelse hvis vannet ikke ble varmt
   */
  morgensjekk(ms, bryter, effektW, kontekst) {
    const m = this.m;
    const i = this.i;
    const d = osloDeler(ms);
    const dato = `${d.aar}-${String(d.mnd).padStart(2, '0')}-${String(d.dag).padStart(2, '0')}`;
    const klarMin = minutter(i.klarInnen, 5 * 60);
    const frist = osloTilUtc(d.aar, d.mnd, d.dag, Math.floor(klarMin / 60), klarMin % 60);
    if (ms < frist || ms - frist > TIME_MS || (m.morgen && m.morgen.dato === dato)) return null;
    const startMin = minutter(i.vinduStart, 22 * 60);
    let start = klokkeslett(ms, startMin);
    if (start >= frist) start = klokkeslett(ms, startMin, -1);
    let klar;
    let tekst;
    if (!this.flytter()) { klar = null; tekst = i.prisstyring ? 'Berederen står på hele tiden — dens egen termostat styrer.' : 'Automatikken er av.'; }
    else if (kontekst.kanStyre === false) { klar = null; tekst = 'Appen styrer ikke berederen nå (skyggemodus, eller styringen er slått av).'; }
    else if (kontekst.borte) { klar = null; tekst = 'Huset står tomt — morgenfristen gjelder ikke.'; }
    else if (effektW === null) { klar = null; tekst = 'Kan ikke bekreftes: releet har ingen effektmåling.'; }
    else if (m.siste_syklus !== null && m.siste_syklus > start) {
      const t = osloDeler(m.siste_syklus);
      klar = true;
      tekst = `Vannet var varmt kl. ${String(t.time).padStart(2, '0')}:${String(t.minutt).padStart(2, '0')}.`;
    } else if (bryter && !m.har_trukket && !m.kritisk) {
      // Sto på, men termostaten ba aldri om varme: mest sannsynlig var tanken varm fra før.
      klar = null;
      tekst = 'Sto på i natt uten å trekke strøm. Vannet var trolig varmt fra før, men det er ikke bekreftet.';
    } else {
      klar = false;
      tekst = m.kritisk ? 'Elementet trekker ikke strøm. Sjekk sikring og element.'
        : m.var_aktiv ? 'Den varmer fortsatt.'
          : `Termostaten har ikke koblet ut siden kl. ${i.vinduStart}.`;
    }
    m.morgen = { dato, ms, klar, tekst };
    return klar === false ? { type: 'ikke_klar', tekst: `Berederen ble ikke varm til kl. ${i.klarInnen}. ${tekst}` } : null;
  }

  /** Releet står på, men elementet har ikke trukket strøm siden påslag (og vi har en måler som kunne sett det). */
  utenEffekt(ms, bryterPa, effektW) {
    if (!bryterPa || this.m.har_trukket || this.m.startet === null || effektW === null) return false;
    return (ms - this.m.startet) / 60000 >= this.i.maksMinUtenEffekt;
  }

  /** Timer releet har stått på uten at elementet har trukket strøm, eller null når det ikke kan vites. */
  timerUtenTrekk(ms, bryterPa, effektW) {
    const m = this.m;
    if (!bryterPa || effektW === null || m.startet === null || m.var_aktiv) return null;
    return (ms - Math.max(m.startet, m.har_trukket && m.sist_trukket_ms ? m.sist_trukket_ms : 0)) / TIME_MS;
  }

  /** De billigste timene (UTC-ms timestart) fra nå til fristen. Tom uten priser. */
  billigeTimer(ms, spot) {
    if (!spot) return [];
    const klarMin = minutter(this.i.klarInnen, 5 * 60);
    let klar = klokkeslett(ms, klarMin);
    if (klar <= ms) klar = klokkeslett(ms, klarMin, 1);
    return spot.timepriser(ms, 36)
      .filter((t) => t.start < klar)
      .sort((a, b) => a.pris - b.pris)
      .slice(0, Math.max(1, Math.round(this.i.billigsteTimer)))
      .map((t) => t.start)
      .sort((a, b) => a - b);
  }

  billigTimeNaa(ms, kontekst) {
    // Uten priser (kilden nede) er lista tom: da gjelder vinduet, ellers sto berederen kald.
    if (this.i.folgSpotpris && !kontekst.norgespris && this.m.billige.length) {
      return this.m.billige.includes(Math.floor(ms / TIME_MS) * TIME_MS);
    }
    return this.iVindu(ms);
  }

  /**
   * Huset er tomt på en vanlig tur (ikke ferie), og berederen skal stå på hele tiden: da er
   * det bare dens egen termostat som styrer, og vannet er varmt når dere kommer.
   */
  staarPaaBorte(kontekst) {
    return Boolean(kontekst && kontekst.borte && !kontekst.ferie && this.i.borteModus === 'paa' && this.flytter());
  }

  /** Står releet på hele tiden, så bare termostaten bestemmer når elementet trekker? */
  staarAlltid(kontekst) {
    return Boolean(this.i.alltidPa) || (Boolean(this.i.prisstyring) && !this.lastflytting().ok) || this.staarPaaBorte(kontekst);
  }

  /**
   * Skal releet stå på nå? Returnerer {paa, grunn}.
   *
   * Hovedregelen: en oppvarming som er startet, avsluttes bare av berederens egen termostat.
   * Pris, effekt og klokka bestemmer når den STARTER — aldri når den slutter. Releet slås av
   * først når elementet har trukket strøm og deretter stått uten i `metningMinutter`, også
   * om det er etter fristen. Slik blir tanken alltid varmet helt opp.
   *
   * Bortemodus og ferie utsetter ingenting: huset kan stå tomt, men tanken varmes like fullt
   * én gang i døgnet. Det som spares på å la den stå av i dagevis, er varmetapet fra en ubrukt
   * tank, og det er ikke verdt at vannet blir stående lunkent.
   */
  avgjor(ms, bryterPa, effektW, kontekst) {
    const i = this.i;
    const m = this.m;
    const boost = this.boostAktiv(ms);
    if (i.alltidPa) return { paa: true, grunn: 'alltid på' };
    // --- Overstyrt: står på til tidspunktet brukeren valgte, og termostaten i berederen styrer ---
    if (this.overstyrt(ms)) return { paa: true, grunn: `overstyrt — står på til kl. ${klokke(m.paa_til)}` };
    if (!i.prisstyring && !m.tvungen && !boost) return { paa: bryterPa, grunn: 'automatikken er av' };

    // --- Vernet: når appen styrer, er det tilfeller der releet MÅ stå på ---
    const krav = i.prisstyring ? vern.maaStaaPaa(this.fakta(ms, effektW)) : null;
    if (krav && !this.flytter()) return { paa: true, grunn: krav };
    const tvang = Boolean(krav) || m.tvungen;

    // --- Tomt hus: stå på, og la berederens egen termostat styre ---
    if (this.staarPaaBorte(kontekst)) return { paa: true, grunn: 'huset er tomt — står på og lar berederens termostat styre' };

    // --- En oppvarming er i gang ---
    if (bryterPa && m.syklus) {
      // Termostaten har koblet ut. Telte det ikke som en bekreftet oppvarming (uvanlig kort) og
      // taket er passert, blir releet stående på til en oppvarming som teller, er sett.
      if (m.var_mettet) return krav ? { paa: true, grunn: krav } : { paa: false, grunn: 'termostaten har koblet ut' };
      // Har den først trukket strøm, står den til termostaten kobler ut — også om måleren faller ut en stund.
      if (m.har_trukket) return { paa: true, grunn: m.var_aktiv ? 'varmer' : 'venter på at termostaten kobler ut' };
      if (effektW === null) {
        // Uten effektmåling vet vi ikke når den er ferdig: stå på ut vinduet og la termostaten styre.
        const paa = this.iVindu(ms) || tvang || boost;
        return { paa, grunn: paa ? 'ingen effektmåling — står på ut vinduet' : 'ingen effektmåling — vinduet er slutt' };
      }
      // Har ikke trukket strøm siden påslag: enten er vannet alt varmt, eller så ser ikke
      // måleren elementet. Uansett skader det ikke å stå på — termostaten bestemmer.
      const paa = this.iVindu(ms) || tvang || boost || !this.utenEffekt(ms, bryterPa, effektW);
      return { paa, grunn: paa ? 'på, men trekker ikke strøm' : 'vinduet er slutt uten at den trakk strøm' };
    }

    // --- Skal en oppvarming starte? ---
    if (tvang) return { paa: true, grunn: krav || 'full oppvarming er bedt om' };
    if (boost) return { paa: true, grunn: 'boost' };
    if (effektW === null) return { paa: this.iVindu(ms), grunn: this.iVindu(ms) ? 'i vinduet' : 'utenfor vinduet' };
    if (this.ferdigIVinduet(ms) && this.nylig(ms)) return { paa: false, grunn: 'ferdig for i natt' };
    if (this.maaRekke(ms)) return { paa: true, grunn: `må starte nå for å være ferdig til kl. ${i.klarInnen}` };
    if (this.billigTimeNaa(ms, kontekst)) {
      return kontekst.trangt ? { paa: false, grunn: 'i vinduet, men timen er trang — venter med å starte' } : { paa: true, grunn: i.folgSpotpris ? 'billig time' : 'i vinduet' };
    }
    return { paa: false, grunn: 'utenfor vinduet' };
  }

  borVarme(ms, bryterPa, effektW, kontekst) {
    return this.avgjor(ms, bryterPa, effektW, kontekst).paa;
  }

  // ------------------------------------------------------------------
  //  Hovedløkke
  // ------------------------------------------------------------------
  /**
   * @param {object} inn
   * @param {number} inn.ms
   * @param {boolean|null} inn.bryter releet er på / av / svarer ikke
   * @param {number|null} inn.effektW
   * @param {object} inn.spot Spotpriser
   * @param {object} inn.kontekst {borte, ferie, hjemkomstMs, norgespris, trangt, kanStyre}
   * @returns {{paa: boolean|null, hendelser: Array, bilde: object}} `paa` null = ikke rør releet
   */
  tick({ ms, bryter, effektW, spot, kontekst = {} }) {
    const m = this.m;
    const i = this.i;
    const hendelser = [];
    // Skyggemodus, eller styringen slått av i appen: da observeres det bare.
    const kanStyre = kontekst.kanStyre !== false;
    // Ukjent historikk (nyinstallert): anta at vannet var varmt for et døgn siden. «Nå» ville
    // fått berederen til å tro at den var ferdig for natta, og den første natta ble kald.
    // Det er en antakelse til planleggingen, ikke en bekreftelse: `bekreftet_ms` står tom.
    if (m.siste_syklus === null) m.siste_syklus = ms - DOGN_MS;
    if (bryter === null) {
      if (m.taus_siden === null || ms < m.taus_siden) m.taus_siden = ms;
      // Var det appen som sist slo releet av, er det ikke nok å si at det er taust: da kan
      // berederen stå uten strøm, og eieren må få vite at releet må ses til.
      const eget = !m.slo_av_ms ? '' : m.taus_bedt_ok
        ? ' Det var appen som sist slo releet av. Den har bedt det slå seg på igjen, men kan ikke se om det virket: se etter at releet står på, så berederens egen termostat styrer.'
        : ' Det var appen som sist slo releet av, og den har ikke fått slått det på igjen: slå det på for hånd, så berederens egen termostat styrer.';
      if (!m.taus_varslet && ms - m.taus_siden >= TIME_MS) {
        m.taus_varslet = true;
        hendelser.push({ type: 'feil', tekst: `Releet til berederen har ikke svart på en time. Appen kan verken styre eller følge med på berederen.${eget}` });
      }
      const forklaring = !m.slo_av_ms ? 'Releet svarer ikke — rører det ikke'
        : m.taus_bedt_ok ? 'Releet svarer ikke. Appen hadde slått det av, og har bedt det slå seg på igjen — uten å kunne se om det virket'
          : 'Releet svarer ikke. Appen hadde slått det av, og prøver å slå det på igjen';
      return { paa: null, hendelser, bilde: this.bilde(ms, bryter, effektW, kontekst, forklaring) };
    }
    m.taus_siden = null; m.taus_varslet = false; m.taus_bedt_ms = null; m.taus_bedt_ok = false;

    // Releet er nettopp slått på (av oss, eller av noen andre): en oppvarming har begynt.
    if (bryter && m.siste_bryter !== true) {
      const eget = this.egetSlipp(ms);
      m.har_trukket = false; m.startet = ms; m.under_siden = null; m.trekk_start_ms = null;
      // Slapp appen releet selv da den stoppet, er det ikke en oppvarming noen har bedt om:
      // de vanlige reglene avgjør om den skal fortsette.
      m.syklus = !eget;
      // Hvor lenge releet hadde stått av. Var forrige oppvarming uvanlig kort, er tanken ikke
      // varmet opp siden den lange hvilen før den: da er det den som fortsatt gjelder.
      const hvilt = m.av_siden === null ? 0 : (ms - m.av_siden) / TIME_MS;
      m.av_timer_foer = m.siste_kort ? Math.max(hvilt, m.av_timer_foer || 0) : hvilt;
      // Ba vi ikke om det selv, er det noen andre (en annen app, en bryter, et program i releet).
      // Det skrives i loggen, så det er mulig å se hvorfor berederen gikk.
      if (!eget && m.siste_bryter === false && !(m.ba_om_paa_ms && ms - m.ba_om_paa_ms < 5 * 60000)) {
        m.logg = m.logg.concat([{ ms, paa: true, grunn: 'slått på av noe annet enn appen — får varme ferdig' }]).slice(-12);
      }
    }
    if (bryter) {
      m.av_siden = null; m.av_varslet = false;
      // Releet melder ikke alltid tilbake med en gang: én treg avlesning skal ikke få appen til
      // å glemme at det var den som slo av.
      if (m.slo_av_ms && ms - m.slo_av_ms > 3 * 60000) m.slo_av_ms = null;
    } else {
      m.syklus = false;
      m.trekk_start_ms = null;
      if (m.av_siden === null) m.av_siden = ms;
    }
    m.siste_bryter = bryter;

    // Overstyringen er over. Med automatikken på tar de vanlige reglene over (en oppvarming som
    // pågår, får gå ferdig). Med automatikken av er det ingen som slår av etterpå, så det gjøres
    // her — men aldri midt i en oppvarming: da venter vi til termostaten har koblet ut.
    let overstyringSlutt = false;
    if (m.paa_til && ms >= m.paa_til) {
      if (!i.prisstyring && !i.alltidPa && bryter && m.har_trukket && !m.var_mettet) m.paa_til = ms + 5 * 60000;
      else { m.paa_til = null; overstyringSlutt = !i.prisstyring && !i.alltidPa; }
    }

    const aktiv = effektW !== null && effektW > i.terskelW;
    if (effektW !== null) {
      if (aktiv) m.under_siden = null; else if (m.under_siden === null) m.under_siden = ms;
      if (!aktiv) { m.aktiv_siden = null; m.for_lenge = false; }
    }
    if (aktiv && !m.var_aktiv) {
      m.har_trukket = true; m.kritisk = false;
      // Første trekk i denne oppvarmingen. Et kort opphold i målingen starter ikke en ny.
      if (m.trekk_start_ms === null) m.trekk_start_ms = ms;
    }
    if (aktiv && m.aktiv_siden === null) m.aktiv_siden = ms;
    if (aktiv) m.sist_trukket_ms = ms;
    m.var_aktiv = aktiv;

    const mettet = bryter && m.har_trukket && effektW !== null && !aktiv && m.under_siden !== null
      && ms - m.under_siden >= i.metningMinutter * 60000;
    let paa = null;
    if (mettet && !m.var_mettet) {
      // Oppvarmingstiden er tiden elementet gikk: fra første trekk til det sluttet å trekke.
      // Tiden releet sto på og ventet på at termostaten skulle be om varme, hører ikke med.
      const fra = m.trekk_start_ms ?? m.startet;
      const min = fra ? Math.max(0, Math.round((m.under_siden - fra) / 60000)) : 0;
      // Kort oppvarming etter lang hvile kan være et element eller en sikkerhetstermostat som
      // koblet ut. Den avslutter oppvarmingen, men teller ikke som bekreftelse.
      const kort = vern.uvanligKort({
        minutter: min,
        timerAv: m.av_timer_foer,
        ventetMin: m.trekk_start_ms !== null && m.startet !== null ? (m.trekk_start_ms - m.startet) / 60000 : Infinity,
        varigheter: m.varigheter,
      });
      m.siste_syklus = ms;
      m.siste_min = min;
      m.siste_kort = kort;
      if (kort) m.korte += 1; else { m.bekreftet_ms = ms; m.korte = 0; }
      m.tvungen = false;
      m.uten_effekt = 0;
      m.trekk_start_ms = null;
      // Hvor lang tid en oppvarming tar, læres av de daglige oppvarmingene: releet har stått av i
      // timevis, og elementet gikk til termostaten koblet ut. Etterfylling teller ikke.
      if (min >= 10 && !kort && this.flytter() && m.av_timer_foer >= GRENSER.KORT_ETTER_AV_TIMER
        && !this.staarPaaBorte(kontekst) && !this.overstyrt(ms)) m.varigheter = [...m.varigheter, min].slice(-5);
      if (this.boostAktiv(ms)) m.boost_til = ms;            // boosten har gjort jobben sin
      hendelser.push({ type: 'mettet', tekst: kort
        ? `Termostaten i berederen koblet ut etter bare ${min} minutter. Det er uvanlig kort, og regnes ikke som en bekreftet oppvarming.`
        : `Berederen er ferdig oppvarmet: elementet gikk i ${min} minutter før termostaten koblet ut.` });
      if (kort && m.korte === 2) {
        hendelser.push({ type: 'kort_oppvarming', varsle: true, tekst: 'Berederen har koblet ut uvanlig tidlig to ganger på rad. Er det brukt lite varmtvann, er alt i orden. Hvis ikke: kjenn om vannet er varmt, og sjekk element og sikkerhetstermostat.' });
      }
      // Appen flytter oppvarmingen: da er den ferdig for denne gang, og releet slås av. Men ikke
      // når utkoblingen ikke telte som bekreftelse og taket er passert — da blir det stående på.
      const maaStaa = Boolean(vern.maaStaaPaa(this.fakta(ms, effektW)));
      if (this.flytter() && !maaStaa && !this.staarPaaBorte(kontekst) && !this.overstyrt(ms)) paa = false;
    }
    m.var_mettet = Boolean(mettet);

    // Releet står på, men elementet trekker ikke strøm: to døgn etter påslag, eller fire døgn
    // etter at det sist trakk, er noe galt. (En ubrukt, varm tank kan stå godt over et døgn før
    // termostaten ber om varme, så kortere frister gir falske alarmer.)
    const stille = this.timerUtenTrekk(ms, bryter, effektW);
    if (stille !== null && !m.kritisk && stille >= (m.har_trukket ? GRENSER.STILLE_TIMER_ETTER_TREKK : GRENSER.STILLE_TIMER_ETTER_PAASLAG)) {
      m.kritisk = true;
      hendelser.push({ type: 'feil', tekst: `Berederen har stått på i ${Math.round(stille / 24)} døgn uten å trekke strøm. Sjekk sikring, element og sikkerhetstermostat, og at releet måler berederens effekt.` });
    }
    // Elementet har trukket strøm sammenhengende i svært mange timer: termostaten kobler ikke ut.
    if (aktiv && m.aktiv_siden !== null && !m.for_lenge && ms - m.aktiv_siden >= GRENSER.MAKS_OPPVARMING_TIMER * TIME_MS) {
      m.for_lenge = true;
      hendelser.push({ type: 'feil', tekst: `Berederen har trukket strøm i ${GRENSER.MAKS_OPPVARMING_TIMER} timer uten at termostaten har koblet ut. Sjekk termostaten, og at ingen varmtvannskran står og renner.` });
    }
    // Releet har stått av svært lenge. Det skal ikke skje når appen styrer; skjer det likevel,
    // eller styrer ikke appen, får eieren vite det.
    if (!bryter && m.av_siden !== null && !m.av_varslet && ms - m.av_siden >= GRENSER.MAKS_TIMER_AV * TIME_MS) {
      m.av_varslet = true;
      hendelser.push({ type: 'bereder_av', varsle: true, tekst: `Berederen har stått avslått i ${GRENSER.MAKS_TIMER_AV} timer. ${kanStyre && i.prisstyring
        ? 'Appen har ikke fått slått den på — sjekk releet.'
        : 'Appen styrer den ikke nå. Slå den på, eller la appen styre den.'}` });
    }

    // Taket: mer enn så mange timer uten bekreftet full oppvarming mens appen flytter last. Da står
    // releet på til termostaten har koblet ut igjen. Det er vernet som virker som det skal, ikke en
    // feil, så det skrives i loggen uten varsel. Blir den stående uten å trekke strøm, varsles det
    // (se «stille» over).
    const siden = this.timerSidenBekreftet(ms);
    if (kanStyre && this.forfalt(ms) && !mettet && !m.tvungen) {
      m.tvungen = true;
      hendelser.push({ type: 'bereder_tak', varsle: false, tekst: siden === null
        ? 'Berederen har ingen observert full oppvarming ennå. Den står på til termostaten har koblet ut.'
        : `Det er ${Math.round(siden)} timer siden termostaten i berederen sist ble sett koble ut. Den står nå på, uansett pris og effekt, til det skjer igjen.` });
    }
    // Appen er satt til å styre, men forutsetningene for lastflytting er ikke bekreftet: si fra én gang.
    if (this.lastflytting().ok) m.forutsetning_varslet = false;
    else if (kanStyre && i.prisstyring && !i.alltidPa && !m.forutsetning_varslet) {
      m.forutsetning_varslet = true;
      hendelser.push({ type: 'forutsetninger', varsle: true, tekst: 'Berederen står nå på hele tiden, og dens egen termostat styrer. Appen flytter ikke oppvarmingen til natt og billige timer før du har bekreftet at det er forsvarlig for din bereder: Innstillinger → Bereder, bil og lys → Varmtvannsbereder.' });
    }

    const morgen = this.morgensjekk(ms, bryter, effektW, kontekst);
    if (morgen) hendelser.push(morgen);

    if (!m.billige_ms || ms - m.billige_ms >= 15 * 60000) { m.billige = this.billigeTimer(ms, spot); m.billige_ms = ms; }

    const valg = this.avgjor(ms, bryter, effektW, kontekst);
    const styrer = i.prisstyring || this.boostAktiv(ms) || m.tvungen || this.overstyrt(ms);
    let utenStrom = false;
    if (overstyringSlutt && bryter && !m.tvungen && !this.boostAktiv(ms)) {
      paa = false;
      valg.grunn = 'overstyringen er over';
    } else if (paa === null && styrer) {
      if (valg.paa && !bryter) paa = true;
      else if (!valg.paa && bryter) {
        paa = false;
        utenStrom = m.syklus && !m.har_trukket && effektW !== null;
      }
    }

    // Vernet har siste ord: en av-kommando som ikke er trygg, sendes ikke.
    const sluppet = vern.slippGjennom(paa, this.fakta(ms, effektW, Boolean(mettet)));
    m.holdt_igjen = sluppet.stoppet;
    paa = kanStyre ? sluppet.paa : null;

    if (paa !== null) {
      // Sto på uten å trekke strøm: vi vet ikke om vannet var varmt. Det bekreftes ikke som
      // varmt, og gjentar det seg, sier vi fra — da måler trolig ikke releet berederen.
      if (paa === false && utenStrom) {
        m.uten_effekt += 1;
        if (m.uten_effekt === 2) hendelser.push({ type: 'ingen_effekt', tekst: 'Berederen har stått på to netter uten at det er målt strømtrekk. Enten var vannet alt varmt, eller så måler ikke releet berederens effekt. Uten måling kan ikke appen bekrefte at vannet er varmt.' });
      }
      const grunn = overstyringSlutt ? valg.grunn : mettet && !valg.paa ? `termostaten koblet ut etter ${m.siste_min ?? 0} min oppvarming` : valg.grunn;
      m.logg = m.logg.concat([{ ms, paa, grunn }]).slice(-12);
      if (paa) { m.syklus = true; m.ba_om_paa_ms = ms; }
      else {
        // Hvilen regnes fra kommandoen, så den stemmer også om appen ikke går hvert minutt.
        if (m.av_siden === null) m.av_siden = ms;
        // Slo appen av som ledd i lastflyttingen, har den ansvaret for at releet kommer på igjen.
        if (this.flytter()) m.slo_av_ms = ms;
      }
      m.frigitt_ms = null;
    }
    return { paa, hendelser, bilde: this.bilde(ms, bryter, effektW, kontekst) };
  }

  /**
   * Effekt motoren må regne med til berederen (kW), og om den går foran varmen.
   *
   * Trekker elementet strøm, er det det målte trekket som gjelder — det er trukket ut av husets
   * øvrige forbruk, så dette er det eneste stedet det telles. Er releet nettopp slått på, ventes
   * elementet å starte, og plassen holdes av. Men et relé som bare står PÅ uten at elementet
   * trekker, holder ikke av noe: da er det termostaten som bestemmer når det skjer, og plass som
   * holdes av i timevis til en varm tank, tas fra rom og bil uten grunn.
   * @param {boolean|null} bryter releet slik det står, eller slik appen nettopp har bedt om
   */
  reservasjon(ms, bryter, effektW, kontekst = {}) {
    if (!this.konfigurert() || bryter === null) return { kw: 0, maa: false };
    const m = this.m;
    const nominell = Number(this.i.nominellKw) || 2;
    const ingen = { kw: 0, maa: false };
    if (m.var_aktiv) return { kw: Math.max((effektW || 0) / 1000, nominell * 0.9), maa: true };
    if (m.var_mettet) return ingen;
    const haster = this.overstyrt(ms) || this.forfalt(ms) || m.tvungen || this.maaRekke(ms);
    if (bryter) {
      // Uten måling ser appen ikke trekket; da ligger det i husets øvrige forbruk og i prognosen.
      if (effektW === null) return ingen;
      const grense = this.i.maksMinUtenEffekt * 60000;
      const bedt = Boolean(m.ba_om_paa_ms) && ms - m.ba_om_paa_ms < grense;      // appen har nettopp bedt om PÅ
      const sto = m.siste_bryter === true;                                        // releet sto alt på da det ble lest
      const nettopp = sto ? !m.har_trukket && (bedt || (m.startet !== null && ms - m.startet < grense)) : bedt;
      return nettopp ? { kw: nominell, maa: haster } : ingen;
    }
    // Releet er av. Plass holdes bare av når det er appen som kommer til å slå det på.
    if (kontekst.kanStyre === false || this.staarAlltid(kontekst)) return ingen;
    if (haster) return { kw: nominell, maa: true };
    if (!this.i.prisstyring && !this.boostAktiv(ms)) return ingen;
    if (this.borVarme(ms, bryter, effektW, kontekst)) return { kw: nominell, maa: false };
    // I vinduet, men utsatt (trang time): halve plassen holdes av, så motoren gjør rom til starten.
    if (this.iVindu(ms) && !(this.ferdigIVinduet(ms) && this.nylig(ms))) return { kw: nominell * 0.5, maa: false };
    return ingen;
  }

  bilde(ms, bryter, effektW, kontekst, feil = null) {
    const m = this.m;
    const i = this.i;
    const k = kontekst || {};
    const lf = this.lastflytting();
    const kanStyre = k.kanStyre !== false;
    const flytter = this.flytter();
    let status;
    let forklaring;
    if (feil) { status = 'Svarer ikke'; forklaring = feil; }
    else if (m.kritisk) { status = 'Feil'; forklaring = 'Har stått på uten å trekke strøm. Sjekk sikring og element.'; }
    else if (m.var_aktiv) { status = 'Varmer'; forklaring = flytter ? 'Varmer. Slås ikke av før berederens egen termostat har koblet ut.' : 'Varmer. Berederens egen termostat styrer.'; }
    else if (this.overstyrt(ms)) { status = 'Overstyrt på'; forklaring = bryter && m.var_mettet ? 'Vannet er varmt.' : 'Elementet trekker ikke strøm akkurat nå.'; }
    else if (i.prisstyring && !i.alltidPa && !lf.ok) {
      status = !bryter ? 'Av' : m.var_mettet ? 'Varm' : 'På — termostaten styrer';
      forklaring = `${bryter ? 'Står på hele tiden, og berederens egen termostat styrer.' : 'Releet er av.'} Appen flytter ikke oppvarmingen før dette er på plass: ${lf.mangler.join(' ')}`;
    }
    else if (bryter && flytter && m.syklus && m.har_trukket && !m.var_mettet) { status = 'Venter på termostaten'; forklaring = `Elementet trekker ikke strøm. Slås av når det har vart i ${i.metningMinutter} minutter.`; }
    else if (bryter && this.staarPaaBorte(k)) { status = 'På (tomt hus)'; forklaring = 'Huset er tomt: berederen står på, og dens egen termostat holder vannet varmt til dere kommer.'; }
    else if (bryter && i.alltidPa) { status = m.var_mettet ? 'Varm' : 'På — termostaten styrer'; forklaring = 'Står på hele tiden, og berederens egen termostat styrer.'; }
    else if (m.var_mettet) { status = 'Varm'; forklaring = 'Termostaten har koblet ut — vannet er varmet til termostatens innstilling.'; }
    else if (flytter && bryter && m.bekreftet_ms === null && !m.har_trukket) {
      status = 'Venter på første oppvarming';
      forklaring = 'Står på til appen har sett én full oppvarming: elementet trekker strøm, og termostaten kobler ut. Først da begynner appen å flytte oppvarmingen.';
    }
    else if ((this.forfalt(ms) || m.tvungen) && bryter && this.utenEffekt(ms, bryter, effektW)) {
      status = 'På — venter på termostaten';
      forklaring = 'Står på til termostaten har koblet ut etter en oppvarming. Elementet trekker ikke strøm nå, så vannet er trolig varmt fra før.';
    }
    else if (this.forfalt(ms) || m.tvungen) { status = 'Tvungen kjøring'; forklaring = 'Full oppvarming: står på uansett pris og effekt til termostaten kobler ut.'; }
    else if (this.boostAktiv(ms)) { status = 'Boost'; forklaring = 'Boost — varmer nå.'; }
    else if (!i.prisstyring) { status = 'Manuell'; forklaring = `Automatikken er av. Berederen står som den står${bryter ? '' : ' — nå er den avslått'}.`; }
    // Står den alt på uten at elementet trekker, er det ingenting å rekke: tanken er varm (linja under).
    else if (this.maaRekke(ms) && !this.utenEffekt(ms, bryter, effektW)) { status = 'Må rekke fristen'; forklaring = `Varmer uansett pris og effekt for å være ferdig til kl. ${i.klarInnen}.`; }
    else if (bryter && m.syklus && !m.har_trukket && effektW !== null && this.avgjor(ms, bryter, effektW, k).paa) { status = 'På, trekker ikke strøm'; forklaring = 'Står på, men elementet trekker ikke strøm: vannet er alt varmt, eller releet måler ikke berederens effekt.'; }
    else if (this.ferdigIVinduet(ms)) { status = 'Ferdig for i natt'; forklaring = `Neste vindu åpner kl. ${i.vinduStart}.`; }
    else if (this.iVindu(ms)) { status = 'Venter på start'; forklaring = k.trangt ? 'I vinduet, men timen er for trang akkurat nå.' : 'I vinduet, venter på start.'; }
    else { status = 'Venter på vinduet'; forklaring = `Vinduet åpner kl. ${i.vinduStart}.`; }
    if (this.overstyrt(ms) && !feil) forklaring = `${forklaring} Overstyrt: står på til kl. ${klokke(m.paa_til)}, og berederens egen termostat styrer.`;
    if (m.holdt_igjen && !feil) forklaring = `${forklaring} Releet blir stående på: ${m.holdt_igjen}.`;
    if (!kanStyre && !feil) forklaring = `${forklaring} Appen rører ikke releet nå (skyggemodus, eller styringen er slått av).`;
    const [tillit, tillitTekst] = this.tillit(ms, bryter);
    const siden = this.timerSidenBekreftet(ms);
    return {
      status, forklaring,
      utsatt: status === 'Venter på start' && Boolean(k.trangt),
      overstyrt_til: this.overstyrt(ms) ? new Date(m.paa_til).toISOString() : null,
      bryter, effekt_w: effektW, varmer: m.var_aktiv, mettet: m.var_mettet,
      styrer: kanStyre,
      // Hva appen vet om oppvarmingen. Den måler ikke temperatur, og lover derfor ikke mer enn dette.
      tillit, tillit_tekst: tillitTekst,
      timer_siden_bekreftet: siden === null ? null : Math.round(siden * 10) / 10,
      sist_bekreftet: m.bekreftet_ms === null ? null : new Date(m.bekreftet_ms).toISOString(),
      lastflytting: { tillatt: lf.ok, aktiv: flytter, punkter: lf.punkter, mangler: lf.mangler, tak_timer: GRENSER.MAKS_TIMER_MELLOM },
      // Regnet fra da termostaten sist ble sett koble ut. Er det aldri sett, er svaret «vet ikke».
      dager_siden_varm: siden === null ? null : Math.round((siden / 24) * 10) / 10,
      // Feltnavnene er beholdt for dem som leser API-et; innholdet er det appen faktisk har sett.
      legionella_ok: tillit === TILLIT.BEKREFTET, forfalt: this.forfalt(ms), tvungen: m.tvungen,
      legionella: tillit,
      legionella_tekst: this.tillitTekst(tillit, tillitTekst),
      sist_varm: m.bekreftet_ms === null ? null : new Date(m.bekreftet_ms).toISOString(),
      frist: i.klarInnen,
      klar_til_frist: m.morgen ? m.morgen.klar : null,
      frist_tekst: m.morgen ? m.morgen.tekst : 'Ikke sjekket ennå — første sjekk ved neste frist.',
      maa_rekke: this.maaRekke(ms),
      behov_min: this.behovMin(),
      boost_til: this.boostAktiv(ms) ? new Date(m.boost_til).toISOString() : null,
      billige_timer: m.billige.map((t) => osloDeler(t).time),
      logg: m.logg.slice(-8).map((h) => ({ tid: new Date(h.ms).toISOString(), paa: h.paa, grunn: h.grunn })),
    };
  }

  /** «Bekreftet oppvarmet: …» — én linje til oversikter og diagnose. */
  tillitTekst(tillit, tekst) {
    const navn = { [TILLIT.BEKREFTET]: 'Bekreftet oppvarmet', [TILLIT.ANSLATT]: 'Anslått', [TILLIT.UKJENT]: 'Ukjent', [TILLIT.FEIL]: 'Feil' }[tillit];
    return `${navn}: ${tekst}`;
  }

  boost(ms, min = 60) { this.m.boost_til = ms + min * 60000; }

  /** Overstyr: stå på i `timer` timer fra nå (0,25–48). */
  staaPaa(ms, timer) {
    const t = Number(timer);
    if (!Number.isFinite(t) || t <= 0) throw new Error('Oppgi antall timer.');
    this.m.paa_til = ms + Math.min(48, Math.max(0.25, t)) * TIME_MS;
    return this.m.paa_til;
  }

  /** Overstyr: stå på til klokka er `tid` («06:00») neste gang, norsk tid. */
  staaPaaTil(ms, tid) {
    const treff = /^(\d{1,2})[:.](\d{2})$/.exec(String(tid || '').trim());
    if (!treff || Number(treff[1]) > 23 || Number(treff[2]) > 59) throw new Error('Oppgi et klokkeslett, for eksempel 06:00.');
    const min = Number(treff[1]) * 60 + Number(treff[2]);
    let til = klokkeslett(ms, min);
    if (til <= ms + 60000) til = klokkeslett(ms, min, 1);
    this.m.paa_til = til;
    return til;
  }

  /** Avbryter boost og overstyring. En oppvarming som pågår, får likevel gå ferdig. */
  avbrytBoost(ms) { this.m.boost_til = ms; this.m.paa_til = null; }

  tvingSyklus() { this.m.tvungen = true; }
}

module.exports = { Bereder, STANDARD };
