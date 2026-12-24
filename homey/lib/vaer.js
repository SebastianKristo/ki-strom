'use strict';

/**
 * Værvarsel fra Meteorologisk institutt (MET Norway), locationforecast 2.0, compact.
 *
 *   GET https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=59.91&lon=10.75
 *
 * Vilkårene til Meteorologisk institutt (docs.api.met.no/doc/TermsOfService) følges slik:
 *   - User-Agent som sier hvem som spør.
 *   - Posisjonen sendes med to desimaler (omkring én kilometer). Varselet ligger i et rutenett
 *     på 2,5 km, så mer gir ikke bedre varsel — og huset trenger ikke pekes ut.
 *   - Varselet hentes ikke på nytt før det er utløpt (Expires), og aldri oftere enn hver
 *     halvtime. Det spørres med If-Modified-Since, så et uendret varsel ikke lastes ned igjen.
 *   - Sier tjenesten stopp (429 eller 403), ventes det i timevis før neste forsøk.
 *
 * Varselet har timeverdier de første døgnene og seksti­mersverdier etterpå; alt lagres som
 * punkter og interpoleres.
 */

const { osloDeler } = require('./kalender');

const TIME_MS = 3600000;
const MIN_MS = 60000;
const DESIMALER = 2;                    // i posisjonen som sendes
const MINST_MELLOM_MS = 30 * MIN_MS;    // MET: varselet for Norden skal mellomlagres i minst 30 minutter
const UTEN_UTLOP_MS = 60 * MIN_MS;      // uten Expires i svaret: som før, én gang i timen
const VENT_VED_STOPP_MS = { 429: 2 * TIME_MS, 403: 12 * TIME_MS };

const adresse = (lat, lon) => `https://api.met.no/weatherapi/locationforecast/2.0/compact?lat=${Number(lat).toFixed(DESIMALER)}&lon=${Number(lon).toFixed(DESIMALER)}`;

/** Et hode fra svaret, enten svaret har `headers.get()` (fetch) eller et vanlig objekt. */
function hode(svar, navn) {
  const h = svar && svar.headers;
  if (!h) return null;
  if (typeof h.get === 'function') return h.get(navn) || null;
  const funnet = Object.keys(h).find((k) => k.toLowerCase() === navn.toLowerCase());
  return funnet ? h[funnet] : null;
}

/** Gjør API-svaret om til [{ms, temp, sky, vind}], stigende i tid. */
function tolk(svar) {
  const serie = svar && svar.properties && svar.properties.timeseries;
  if (!Array.isArray(serie)) return [];
  const ut = [];
  for (const p of serie) {
    const ms = Date.parse(p && p.time);
    const d = p && p.data && p.data.instant && p.data.instant.details;
    if (!Number.isFinite(ms) || !d || !Number.isFinite(d.air_temperature)) continue;
    ut.push({ ms, temp: d.air_temperature, sky: d.cloud_area_fraction ?? null, vind: d.wind_speed ?? null });
  }
  return ut.sort((a, b) => a.ms - b.ms);
}

class Vaer {
  /**
   * @param {Array} punkter [{ms, temp, sky, vind}]
   * @param {number} hentetMs da varselet sist ble hentet eller bekreftet uendret
   * @param {object} meta {utloperMs, sistEndret, ventTilMs} — fra forrige svar
   */
  constructor(punkter = [], hentetMs = 0, meta = null) {
    this.punkter = Array.isArray(punkter) ? punkter : [];
    this.hentetMs = Number(hentetMs) || 0;
    const m = meta && typeof meta === 'object' ? meta : {};
    this.utloperMs = Number.isFinite(m.utloperMs) ? m.utloperMs : null;
    this.sistEndret = typeof m.sistEndret === 'string' ? m.sistEndret : null;
    this.ventTilMs = Number.isFinite(m.ventTilMs) ? m.ventTilMs : null;
  }

  /** Det som lagres mellom omstarter: [punkter, hentetMs, meta]. */
  lagring(maksPunkter = 72) {
    return [this.punkter.slice(0, maksPunkter), this.hentetMs, { utloperMs: this.utloperMs, sistEndret: this.sistEndret, ventTilMs: this.ventTilMs }];
  }

  /** Når det tidligst skal spørres igjen. */
  nesteHentMs() {
    if (!this.punkter.length || !this.hentetMs) return this.ventTilMs || 0;
    const etterUtlop = this.utloperMs !== null ? Math.max(this.utloperMs, this.hentetMs + MINST_MELLOM_MS) : this.hentetMs + UTEN_UTLOP_MS;
    return Math.max(etterUtlop, this.ventTilMs || 0);
  }

  sett(punkter, naaMs) {
    if (!punkter.length) return;
    this.punkter = punkter;
    this.hentetMs = naaMs;
  }

  /** Varslet temperatur på tidspunktet (lineært mellom punktene), eller null utenfor varselet. */
  tempVed(ms) {
    const p = this.punkter;
    if (!p.length || ms < p[0].ms - TIME_MS || ms > p[p.length - 1].ms) return null;
    if (ms <= p[0].ms) return p[0].temp;
    for (let i = 1; i < p.length; i++) {
      if (ms <= p[i].ms) {
        const f = (ms - p[i - 1].ms) / (p[i].ms - p[i - 1].ms);
        return p[i - 1].temp + f * (p[i].temp - p[i - 1].temp);
      }
    }
    return null;
  }

  /** Varslet verdi av et felt («vind» m/s, «sky» %) på tidspunktet, eller null. */
  feltVed(ms, felt) {
    const p = this.punkter;
    if (!p.length || ms < p[0].ms - TIME_MS || ms > p[p.length - 1].ms) return null;
    let forrige = p[0];
    for (const punkt of p) {
      if (punkt.ms >= ms) {
        const a = forrige[felt];
        const b = punkt[felt];
        if (!Number.isFinite(a) || !Number.isFinite(b)) return Number.isFinite(b) ? b : (Number.isFinite(a) ? a : null);
        const f = punkt.ms === forrige.ms ? 0 : (ms - forrige.ms) / (punkt.ms - forrige.ms);
        return a + Math.min(1, Math.max(0, f)) * (b - a);
      }
      forrige = punkt;
    }
    return null;
  }

  /**
   * Vind (m/s) og skydekke (%) time for time fra `ms`. Målt vind nå retter varselet de første
   * timene, som for temperaturen. Uten varsel: målt vind (eller 0) og halvskyet.
   */
  vindOgSky(ms, antall, maaltVind = null) {
    const varselNaa = this.feltVed(ms, 'vind');
    const avvik = maaltVind !== null && varselNaa !== null ? maaltVind - varselNaa : 0;
    const ut = [];
    for (let n = 0; n < antall; n++) {
      const t = ms + (n + 0.5) * TIME_MS;
      const vind = this.feltVed(t, 'vind');
      ut.push({
        vind: vind === null ? (maaltVind ?? 0) : Math.max(0, vind + avvik * Math.max(0, 1 - n / 3)),
        sky: this.feltVed(t, 'sky'),
      });
    }
    return ut;
  }

  /**
   * Utetemperatur time for time fra `ms`. Den målte temperaturen nå brukes til å rette
   * varselet: avviket mellom måler og varsel fases ut over seks timer. Uten varsel holdes
   * den målte temperaturen (eller `reserve`) flatt.
   */
  timer(ms, antall, maaltNaa = null, reserve = 0, laert = null) {
    const varselNaa = this.tempVed(ms);
    const avvik = maaltNaa !== null && varselNaa !== null ? maaltNaa - varselNaa : 0;
    // Med lært avvik: det måleren pleier å vise annerledes enn varselet på den tiden av døgnet,
    // gjelder hele veien. Bare resten — det som er spesielt akkurat nå — fases ut over seks timer.
    const fast = (t) => (laert ? laert.ved(t) : 0);
    const naaRest = maaltNaa !== null && varselNaa !== null ? avvik - fast(ms) : 0;
    const ut = [];
    for (let n = 0; n < antall; n++) {
      const t = ms + (n + 0.5) * TIME_MS;
      const varsel = this.tempVed(t);
      if (varsel === null) ut.push(maaltNaa ?? (ut.length ? ut[ut.length - 1] : reserve));
      else ut.push(varsel + fast(t) + naaRest * Math.max(0, 1 - n / 6));
    }
    return ut;
  }

  /** Er varselet for gammelt til å stole på? */
  utdatert(naaMs, maksTimer = 6) {
    return naaMs - this.hentetMs > maksTimer * TIME_MS;
  }
}

/**
 * Hent nytt varsel når det gamle er utløpt. Returnerer antall punkter i et nytt varsel, eller
 * 0 når ingenting nytt ble hentet (for tidlig, uendret hos MET, eller feil).
 */
async function hent(vaer, lat, lon, naaMs, hentFn, brukeragent) {
  if (!Number.isFinite(lat) || !Number.isFinite(lon)) return 0;
  if (naaMs < vaer.nesteHentMs()) return 0;
  const hoder = { 'User-Agent': brukeragent };
  if (vaer.sistEndret && vaer.punkter.length) hoder['If-Modified-Since'] = vaer.sistEndret;
  const svar = await hentFn(adresse(lat, lon), { headers: hoder });
  if (!svar) return 0;
  const utloper = Date.parse(hode(svar, 'Expires') || '');
  if (svar.status === 304) {
    // Uendret hos MET: varselet vi har er det gjeldende.
    vaer.hentetMs = naaMs;
    vaer.utloperMs = Number.isFinite(utloper) ? utloper : null;
    vaer.ventTilMs = null;
    return 0;
  }
  if (!svar.ok) {
    // Bedt om å roe ned (429) eller stengt ute (403): vent lenge før neste forsøk.
    const vent = VENT_VED_STOPP_MS[svar.status];
    if (vent) vaer.ventTilMs = naaMs + vent;
    return 0;
  }
  const punkter = tolk(await svar.json());
  if (!punkter.length) return 0;
  vaer.sett(punkter, naaMs);
  vaer.utloperMs = Number.isFinite(utloper) ? utloper : null;
  vaer.sistEndret = hode(svar, 'Last-Modified');
  vaer.ventTilMs = null;
  return punkter.length;
}

// ----------------------------------------------------------------------
//  Lært avvik mellom varselet og egen utemåler
// ----------------------------------------------------------------------
const AVVIK_MAKS = 3;                 // lært avvik brukes aldri med mer enn så mange grader
const AVVIK_URIMELIG = 15;            // større forskjell enn dette er en føler som feiler, ikke vær
const AVVIK_MELLOM_MS = 10 * MIN_MS;  // én observasjon per ti minutter
const AVVIK_FULL = 30;                // observasjoner før en time på døgnet teller fullt

/**
 * Hvor mye egen utemåler pleier å vise annerledes enn varselet, for hver time på døgnet.
 * En måler i sola om ettermiddagen, eller i en kald grop om natta, avviker på faste tider —
 * det kan varmeplanen regne med. Avviket brukes forsiktig: høyst tre grader, og først fullt
 * når timen er sett mange ganger.
 */
class Varselavvik {
  /** @param {object} tilstand {t: [{b, n}] × 24, sist} */
  constructor(tilstand = {}) {
    this.m = tilstand && typeof tilstand === 'object' ? tilstand : {};
    if (!Array.isArray(this.m.t) || this.m.t.length !== 24) this.m.t = Array.from({ length: 24 }, () => ({ b: 0, n: 0 }));
    if (!Number.isFinite(this.m.sist)) this.m.sist = 0;
  }

  /** Én observasjon: målt utetemperatur og det varselet sa for samme tidspunkt. */
  laer(ms, maalt, varsel) {
    if (!Number.isFinite(maalt) || !Number.isFinite(varsel)) return;
    if (ms - this.m.sist < AVVIK_MELLOM_MS && ms >= this.m.sist) return;
    const d = maalt - varsel;
    if (Math.abs(d) > AVVIK_URIMELIG) return;
    this.m.sist = ms;
    const rad = this.m.t[osloDeler(ms).time];
    const a = Math.max(0.02, 1 / (rad.n + 1));
    rad.b = Math.round((rad.b + a * (d - rad.b)) * 1000) / 1000;
    rad.n += 1;
  }

  /** Lært avvik (°C) på tidspunktet: målt minus varslet. 0 til noe er lært. */
  ved(ms) {
    const d = osloDeler(ms);
    const time = d.time;
    const del = d.minutt / 60;
    // Glatt mellom timene, så varmeplanen ikke får et sprang ved hvert timeskifte.
    const verdi = (h) => { const rad = this.m.t[(h + 24) % 24]; return rad.b * Math.min(1, rad.n / AVVIK_FULL); };
    const v = del < 0.5 ? verdi(time - 1) * (0.5 - del) + verdi(time) * (0.5 + del) : verdi(time) * (1.5 - del) + verdi(time + 1) * (del - 0.5);
    return Math.min(AVVIK_MAKS, Math.max(-AVVIK_MAKS, v));
  }

  /** Til læringsoversikten: [{time, grader, n}]. */
  oversikt() {
    return this.m.t.map((rad, time) => ({ time, grader: Math.round(Math.min(AVVIK_MAKS, Math.max(-AVVIK_MAKS, rad.b * Math.min(1, rad.n / AVVIK_FULL))) * 10) / 10, n: rad.n }));
  }
}

module.exports = { adresse, tolk, Vaer, hent, Varselavvik, DESIMALER };
