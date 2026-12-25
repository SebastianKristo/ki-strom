'use strict';

/**
 * Effektmotoren: holder timeforbruket under kapasitetstrinnet og varmer rommene så billig
 * som komforten tillater.
 *
 * Hvert tick (én gang i minuttet):
 *   1. Timens grense: det høyeste timen kan ende på uten at fastleddet går opp et trinn.
 *   2. Hvor mye effekt som kan brukes resten av timen, etter det som alt er brukt.
 *   3. Prognose for det motoren ikke styrer: snittet for resten av timen (lært per ukedag og time).
 *   4. Mål for hvert rom: fra den prisoptimale varmeplanen når rommet er lært, ellers fra programmet.
 *   5. Fordeling: rommene får effekt etter prioritet. Rekker det ikke til alle, senkes de
 *      minst viktige noen grader til timen har rom igjen.
 *
 * Klassen er ren: den får målinger inn og gir settpunkter og forklaringer ut. Appen leser
 * termostatene og skriver settpunktene — eller lar være, i skyggemodus.
 */

const kal = require('./kalender');
const { forvarmingMinutter, holdepaadrag, simulerTreg } = require('./termisk');
const { Sparing } = require('./sparing');
const { Rommodeller, innsikt, innsiktTekst, blokkVed, vilkaar: romvilkaar } = require('./rommodell');
const { planlegg, settpunktNaa } = require('./varmeplan');
const { kravVed, erDag, klokke, fastBortetemp } = require('./program');
const { Lastprofil } = require('./profil');
const { Varselavvik } = require('./vaer');
const { Trinnraad } = require('./trinnraad');
const { solmot } = require('./sol');

const TIME_MS = 3600000;
const TREGE = new Set(['gulv', 'vannbaaren']);
const BORTE_MARGIN = 1.3;
// Må et rom stå varmere enn den faste bortetemperaturen for å rekke opp, holdes det slik bare
// så lenge før en kjent hjemkomst (timer): minst dette, høyst dette.
const BORTE_OPPE_MIN_T = 10;
const BORTE_OPPE_MAKS_T = 24;
// Har en ovn vært borte fra Homey så lenge (minutter), sies det fra.
const TERMOSTAT_BORTE_MIN = 60;
const TYPER = ['panel', 'gulv', 'vannbaaren', 'varmepumpe'];
const MIN_MS = 60000;
const DOGN_MS = 86400000;
const LEDDNAVN = { vind: 'vind', sol: 'sol', nabo: 'varme fra naborom', dogn: 'døgnprofil', foler: 'føler i ovnen' };
const INGEN_SOL = { ost: 0, sor: 0, vest: 0 };
const HOLD_MIN_KW = 0.05;             // under dette trekker ikke et rom på måltemperatur noe å regne med
const GLATT_TAU_MS = 20 * MIN_MS;     // tidskonstanten for det glattede trekket i et rom
// Ro i fordelingen. Uten disse ble et rom sluppet opp, trakk fullt, ble senket igjen og sluppet
// opp på nytt — med en skriving til termostaten hvert minutt.
const SENKET_MIN_MS = 3 * MIN_MS;     // et rom som er senket, står senket minst så lenge
const FRIGITT_MIN_MS = 6 * MIN_MS;    // et rom som er sluppet opp, får stå så lenge når reserven dekker det
const SLUTT_MIN = 7.5;                // så tett på timeslutt slippes ingen rom opp: neste time avgjør
const MAL_RO_MS = 15 * MIN_MS;        // et mål som flytter seg ett hakk, må stå så lenge før det gjelder
const MAL_NED_MS = 3 * MIN_MS;        // … og et som faller mer enn ett hakk, så lenge
const BIT_SLAKK_C = 0.3;              // en termostat slår av først når rommet er så mye over settpunktet
const SENKET_GULV = 0.15;             // et senket rom med måling regnes aldri lavere enn så mye av ovnens effekt
// Uten utetemperatur regnes forvarmingen som om det er kaldt: da starter den heller for tidlig
// enn for sent. Tallet brukes bare til det — aldri til å planlegge eller lære.
const UTE_UKJENT_C = -10;
// Avvik: data som mangler eller ikke kan stemme. Graden er aldri sterkere enn målingene gir
// grunnlag for: «info» (til opplysning), «mulig_avvik» (kan være en feil, kan være normalt),
// «varsel» (noe virker ikke som det skal, og appen har gått over til en tryggere måte å styre
// på), «kritisk» (krever at noen ser på det nå).
const AVVIKSGRADER = ['info', 'mulig_avvik', 'varsel', 'kritisk'];
// Romtemperatur: det en føler i et rom kan vise. Utenfor dette er det ikke en romtemperatur
// (feilkoder som −127, −50, 85 og 99,9 er vanlige fra følere som har falt ut), og verdien
// brukes ikke til noe.
const ROMTEMP_LAVEST = -25;
const ROMTEMP_HOYEST = 50;
// Det du setter på termostaten, holdes bare innenfor dette — de samme grensene som en
// overstyring fra en Flow eller appen. (Står rommets egen dag- eller nattemperatur høyere, er
// det den som er øvre grense.) En termostat som viser mer, har som regel falt til sin egen
// høyeste verdi, eller er ikke den noen har skrudd på.
// Så lenge må en termostat ha stått på noe annet enn det appen har satt, før det sies fra.
const ETTERNOLER_MIN = 30;
const MANUELL_LAVEST = 5;
const MANUELL_HOYEST = 30;
const ROMTEMP_SPRANG_C = 8;             // et større sprang enn dette mellom to målinger gjør ikke et rom …
const ROMTEMP_SPRANG_MS = 10 * MIN_MS;  // … så det nye nivået må stå så lenge før det tas for godt
const ROMTEMP_SAMME_C = 2;              // nivået «står» når målingene holder seg innenfor dette
const LUFT_SPRANG_C = 3;                // faller målingen mer enn dette per minutt, er det ikke lufting (se _braattFall)
// Føler som står stille (se _folerStaar)
const STAAR_FIN_C = 0.25;               // føleren viser så små steg: da står en romtemperatur sjelden helt stille
const STAAR_VARSEL_T = 3;               // timer helt stille før det varsles (finoppløst føler) …
const STAAR_VARSEL_C = 3;               // … når rommet, slik det er lært, skulle ha endret seg så mye
const STAAR_MULIG_T = 6;                // det samme for følere som melder i grove steg: mulig avvik
const STAAR_MULIG_C = 6;
const STAAR_DOGN_T = 24;                // en finoppløst føler helt stille så lenge: mulig avvik uansett
const STAAR_KJENT_ANDEL = 0.8;          // så mye av tiden må vi vite hva ovnen gjorde
const STAAR_HULL_MS = 10 * MIN_MS;      // lengre opphold enn dette mellom målingene: vi vet ikke hva som skjedde
// Egen utemåler (se _utetemp). Lufta ute i Norge er målt til −51,4 og 35,6 °C; utenfor grensene
// under er det ikke en utetemperatur (feilkoder som −127 og 85, eller en måler i steikende sol).
const UTETEMP_LAVEST = -60;
const UTETEMP_HOYEST = 50;
const UTE_SPRANG_C = 10;                // et større sprang enn dette mellom to målinger gjør ikke lufta ute …
const UTE_SPRANG_MS = 10 * MIN_MS;      // … så det nye nivået må stå så lenge før det tas for godt
const UTE_STAAR_T = 6;                  // timer helt uten endring før måleren holdes opp mot værvarselet …
const UTE_STAAR_C = 5;                  // … og så mye må varselet ha flyttet seg i den tiden
const UTE_STAAR_DOGN_T = 24;            // helt stille så lenge: mulig avvik, uansett hva varselet sier
const UTE_HULL_MS = 30 * MIN_MS;        // lengre opphold enn dette mellom målingene: vi vet ikke hva måleren viste imens
// Egen vindmåler og ovnenes effektmåling (se _vind og _ovnseffekt)
const VIND_HOYEST = 75;                 // m/s — sterkere vindkast er ikke målt i Norge
const OVN_HOYEST_W = 25000;             // mer enn dette trekker ikke ovnene i ett rom i en bolig
const OVN_STOY_W = 50;                  // en måler kan vise noen watt under null når ovnen står

const STANDARD = {
  aktiv: true,
  skygge: true,                 // regn og forklar, men ikke rør termostatene
  maksTimeKwh: 6.0,             // absolutt grense for en time
  minTimeKwh: 3.0,              // grensen strammes aldri under dette
  reserveToppKwh: 0.3,          // avstand til trinngrensen
  reserveUregulertKw: 0.35,     // buffer for det prognosen ikke ser
  maalTrinnKw: null,            // «hold snittet under …», null = forsvar dagens trinn
  dagStart: '06:00',
  nattStart: '23:00',
  planAktiv: true,              // prisoptimal varmeplan for lærte rom
  planOppGrader: 1.0,           // hvor mye over kravet planen får forvarme
  planTimer: 36,
  forvarmingMaksTimer: 10,
  shedGulvMaks: 3.0,            // største senking av tregt anlegg
  shedPanelMaks: 2.0,
  gradvisIntervallMin: 3,
  kapasitetIPlan: true,         // varmeplanen unngår timer der huset pleier å bruke mye
  solandel: 0.5,                // hvor mye av den varslede solvarmen planen tør å regne med
  holdManuelle: true,           // skrur du på termostaten selv, holdes det i noen timer
  laerAvJusteringer: true,      // skrur du på termostaten selv, holdes det — og gjentatte justeringer læres
  holdTilSkifte: true,          // en manuell endring holdes til programmet skifter neste gang (dag/natt, legging, hjemkomst)
  korreksjonTimer: 3,           // … eller i så mange timer, når holdTilSkifte er av
  vinduPauseMin: 3,             // åpent vindu så lenge: varmen pauses
  vinduTemp: 7,                 // settpunktet mens det luftes (frostsikring)
  luftingUtenSensor: true,      // rom uten vindussensor: et brått temperaturfall regnes som lufting
  luftingFallGrader: 1.0,       // så mye må temperaturen falle på ti minutter
  vinduMaksMin: 90,             // lenger enn dette pauses ikke varmen: da er det heller sensoren som henger
  kjoligNattForvarmMin: 60,     // rom som skal være kjølige om natten: oppvarmingen starter tidligst så lenge før
  vind: null,                   // {enhet, kap} — egen vindmåler; ellers brukes værvarselet
  soner: [],                    // [{key, navn, termostater, effekt, temp, type, prio, nominell, profil, dag, natt, aktiv, styrt}]
};

const rund = (v, n = 2) => (v === null || v === undefined || !Number.isFinite(v) ? null : Math.round(v * 10 ** n) / 10 ** n);
const halv = (v) => Math.round(v * 2) / 2;
const grader = (v) => `${(Math.round(v * 10) / 10).toFixed(1).replace('.', ',').replace('-', '−')} °C`;

/** Fargen på timen: hvor nær forventet forbruk er det som er tillatt. */
function sonefarge(brukKw, tillattKw) {
  if (tillattKw <= 0) return 'kritisk';
  const andel = (100 * brukKw) / Math.max(tillattKw, 0.05);
  if (andel >= 110) return 'kritisk';
  if (andel >= 97) return 'rod';
  if (andel >= 88) return 'oransje';
  if (andel >= 75) return 'gul';
  return 'gronn';
}

class Motor {
  /**
   * @param {object} tilstand lagret tilstand: {laering, profil, overstyringer, senket, sist_frigitt, sist_profil_ms}
   * @param {object} innstillinger se STANDARD
   */
  constructor(tilstand, innstillinger, historikk = null) {
    this.t = tilstand;
    this.historikk = historikk;
    this.t.omregnet = this.t.omregnet || {};       // key → datoen rommet sist ble regnet på nytt
    this.t.modeller = this.t.modeller || {};
    this.t.profil = this.t.profil || {};
    this.t.treff = this.t.treff || {};             // key → {faktor, krav, borte, n, sene}
    this.t.justering = this.t.justering || {};     // key → {dag, natt, logg: [{ms, delta, periode}]}
    this.t.sp = this.t.sp || {};                   // key → {onsket, onsketMs, sett, settMs}
    this.t.aapent = this.t.aapent || {};
    this.t.tempKilde = this.t.tempKilde || {};
    this.t.fall = this.t.fall || {};                 // key → {h: [[ms, temp]], fra, min, minMs} — brått temperaturfall
    this.t.diag = this.t.diag || {};               // key → {dag, i: {maalt, varmer, staar, ukjent}, forrige}
    this.t.logg = this.t.logg || [];               // de siste hendelsene: [{ms, type, tekst}]           // key → ms da vinduet ble åpnet
    this.t.overstyringer = this.t.overstyringer || {};
    this.t.senket = this.t.senket || {};
    this.t.trekk = this.t.trekk || {};             // key → {kw, ms} — glattet målt effekt i rommet
    this.t.senketMs = this.t.senketMs || {};       // key → når rommet ble senket
    this.t.frigittMs = this.t.frigittMs || {};     // key → når rommet sist ble sluppet opp igjen
    this.t.malro = this.t.malro || {};             // key → målet som gjelder, og et nytt som venter på å stå
    this.t.avvik = this.t.avvik || {};             // id → {siden, meldt} — avvik som varer (se _avvik)
    this.t.romtemp = this.t.romtemp || {};         // key → {v, ms, kilde, kand} — sist godtatte romtemperatur (se _romtemp)
    this.t.staar = this.t.staar || {};             // key → {v, fra, sist, forv, kjent, trinn} — føler som står stille (se _folerStaar)
    this.t.utemaaler = this.t.utemaaler || {};     // {v, ms, fra, varselDa, varselMs, kand} — sist godtatte utetemperatur (se _utetemp)
    // Det forrige læringssystemet (t.laering) er utgangspunkt for rom som alt var lært.
    this.modeller = new Rommodeller(this.t.modeller, this.t.laering, historikk);
    this.t.sparing = this.t.sparing || {};
    this.sparing = new Sparing(this.t.sparing);
    this.synket = new Set();                       // rom der termostatens settpunkt er lest siden oppstart (lagres ikke)
    this.profil = new Lastprofil(this.t.profil);
    this.t.varselavvik = this.t.varselavvik || {};  // egen utemåler mot værvarselet, per time på døgnet
    this.varselavvik = new Varselavvik(this.t.varselavvik);
    this.t.raad = this.t.raad || {};                // regnskapet rådene om effekttrinn bygger på
    this.raad = new Trinnraad(this.t.raad);
    this.settInnstillinger(innstillinger);
  }

  settInnstillinger(innstillinger) {
    this.i = { ...STANDARD, ...(innstillinger || {}) };
    this.i.soner = (this.i.soner || []).filter((s) => s && s.key);
  }

  soner() {
    return this.i.soner.filter((s) => s.aktiv !== false);
  }

  // ------------------------------------------------------------------
  //  Overstyring
  // ------------------------------------------------------------------
  /**
   * Sett rommet til en temperatur en stund. Grensene for hva som kan bes om (5–30 °C) settes
   * der kommandoen kommer inn (MotorKobling); her tas bare tall imot. Noe som ikke er et tall,
   * blir aldri en overstyring — lagret som null ville det blitt lest som 0 °C.
   * @returns {boolean} om overstyringen ble satt
   */
  overstyr(key, temp, minutter, ms) {
    const t = typeof temp === 'number' ? temp : NaN;
    const min = typeof minutter === 'number' ? minutter : NaN;
    if (!Number.isFinite(t) || !Number.isFinite(min) || !(min > 0)) return false;
    this.t.overstyringer[key] = { temp: t, tilMs: ms + min * 60000 };
    return true;
  }

  /**
   * Hold rommet på en temperatur inntil videre: programmet, lærte justeringer og bortemodus
   * viker til holdet fjernes. Må timen spares for kapasitetstrinnet, senkes rommet som ellers.
   */
  hold(key, temp, ms) {
    if (typeof temp !== 'number' || !Number.isFinite(temp)) return false;
    this.t.overstyringer[key] = { temp, tilMs: ms + 3650 * 24 * TIME_MS, hold: true };
    return true;
  }

  /** Pause varmen i et rom (frostsikring), til tiden er ute eller den gjenopptas. For egne vindus- og dør-Flows. */
  pause(key, minutter, ms) {
    const min = Number(minutter);
    if (!Number.isFinite(min) || !(min > 0)) return false;
    this.t.pauser = this.t.pauser || {};
    this.t.pauser[key] = { tilMs: ms + min * 60000 };
    return true;
  }

  gjenoppta(key = null) {
    if (key) delete (this.t.pauser || {})[key]; else this.t.pauser = {};
  }

  _pause(key, ms) {
    const p = (this.t.pauser || {})[key];
    if (!p) return null;
    if (ms >= p.tilMs) { delete this.t.pauser[key]; return null; }
    return p;
  }

  fjernOverstyring(key = null) {
    if (key) delete this.t.overstyringer[key]; else this.t.overstyringer = {};
  }

  _overstyring(key, ms) {
    const o = this.t.overstyringer[key];
    if (!o) return null;
    // En overstyring uten gyldig temperatur eller sluttid (lagret av en eldre versjon, der «ikke
    // et tall» ble til null) er ingen overstyring: rommet følger programmet.
    const gyldig = typeof o.temp === 'number' && Number.isFinite(o.temp) && typeof o.tilMs === 'number' && Number.isFinite(o.tilMs);
    if (!gyldig || ms >= o.tilMs) { delete this.t.overstyringer[key]; return null; }
    return o;
  }

  // ------------------------------------------------------------------
  //  Avvik: data som mangler eller ikke kan stemme
  // ------------------------------------------------------------------
  /**
   * Før et avvik appen ser akkurat nå. Det står i bildet så lenge det varer, og det sies fra én
   * gang (en hendelse) når det har vart `etterMin` minutter — ikke igjen før det har vært borte.
   * Slik blir et kort utfall ved oppstart ikke til et varsel, mens noe som varer, blir sagt.
   *
   * @param {Array} liste avvikene i dette ticket (fylles)
   * @param {Array} hendelser hendelsene i dette ticket (fylles)
   * @param {object} a {id, grad, rom, tittel, tekst} — grad: en av AVVIKSGRADER
   */
  _avvik(liste, hendelser, ms, a, etterMin = 0) {
    const grad = AVVIKSGRADER.includes(a.grad) ? a.grad : 'info';
    const f = this.t.avvik[a.id] || (this.t.avvik[a.id] = { siden: ms, meldt: null });
    if (!Number.isFinite(f.siden) || f.siden > ms) f.siden = ms;
    f.sett = ms;
    liste.push({ id: a.id, grad, rom: a.rom || null, tittel: a.tittel, tekst: a.tekst, siden: new Date(f.siden).toISOString() });
    // Sagt én gang — og én gang til hvis det skjerpes (et «mulig avvik» som blir til et varsel,
    // er en ny beskjed: det første ble aldri sendt som varsel).
    const nivaa = AVVIKSGRADER.indexOf(grad);
    const skjerpet = f.meldt !== null && nivaa > (Number.isFinite(f.nivaa) ? f.nivaa : AVVIKSGRADER.length);
    if ((f.meldt === null || skjerpet) && ms - f.siden >= etterMin * MIN_MS) {
      f.meldt = ms;
      f.nivaa = nivaa;
      hendelser.push({ type: 'avvik', id: a.id, grad, rom: a.rom || null, tekst: `${a.tittel}. ${a.tekst}` });
    }
  }

  /** Avvik som ikke ble sett i dette ticket, er over. Var det sagt fra om dem, sies det at de er over. */
  _ryddAvvik(liste, hendelser, ms) {
    const naa = new Set(liste.map((a) => a.id));
    for (const [id, f] of Object.entries(this.t.avvik)) {
      if (naa.has(id)) continue;
      if (f.meldt !== null && f.over) hendelser.push({ type: 'avvik_over', id, tekst: f.over });
      delete this.t.avvik[id];
    }
  }

  // ------------------------------------------------------------------
  //  Måledata: romtemperaturen valideres før den brukes til læring eller styring
  // ------------------------------------------------------------------
  /**
   * Romtemperaturen slik den kan brukes. En verdi som ikke kan være en romtemperatur, og et
   * sprang ingen rom gjør på få minutter, regnes som at målingen mangler: rommet følger da
   * programmet, termostaten regulerer selv, og ingenting læres.
   *
   * @param {object} maaling {temp, tempKilde}
   * @returns {{temp: number|null, lest: number|null, hvorfor: string|null}} temp er det som
   *   brukes, lest er det føleren viser, hvorfor sier hvorfor de to ikke er like
   */
  _romtemp(sone, ms, maaling, liste, hendelser) {
    const key = sone.key;
    const navn = sone.navn || key;
    const lest = Number.isFinite(maaling.temp) ? maaling.temp : null;
    if (lest === null) return { temp: null, lest: null, hvorfor: null };
    if (lest < ROMTEMP_LAVEST || lest > ROMTEMP_HOYEST) {
      const id = `romtemp_urimelig:${key}`;
      this._avvik(liste, hendelser, ms, {
        id, grad: 'varsel', rom: key, tittel: `${navn}: føleren viser ${grader(lest)}`,
        tekst: 'Det kan ikke være romtemperaturen, så målingen brukes ikke. Rommet følger programmet, termostaten regulerer selv, og ingenting læres om rommet før føleren viser en rimelig verdi igjen. Sjekk føleren, eller velg en annen temperaturkilde for rommet under «Varme».',
      }, 10);
      this.t.avvik[id].over = `${navn}: føleren viser en rimelig temperatur igjen.`;
      return { temp: null, lest, hvorfor: `føleren viser ${grader(lest)}, som ikke kan være romtemperaturen` };
    }
    const kilde = maaling.tempKilde || null;
    const g = this.t.romtemp[key];
    // Uten en fersk måling å sammenligne med (første gang, etter et opphold, ny føler) gjelder
    // det føleren viser. Venter et sprang på å bli bekreftet, er det bare det som kan godta det.
    const utenSammenligning = !g || !Number.isFinite(g.v) || ms <= g.ms || (kilde && g.kilde && kilde !== g.kilde) || (ms - g.ms > ROMTEMP_SPRANG_MS && !g.kand);
    if (utenSammenligning || Math.abs(lest - g.v) <= ROMTEMP_SPRANG_C) {
      this.t.romtemp[key] = { v: lest, ms, kilde };
      return { temp: lest, lest, hvorfor: null };
    }
    // Et sprang. Det nye nivået må stå en stund før det tas for godt.
    if (!g.sprangFra) g.sprangFra = ms;
    if (!g.kand || Math.abs(lest - g.kand.v) > ROMTEMP_SAMME_C) g.kand = { v: lest, fra: ms };
    if (ms - g.kand.fra >= ROMTEMP_SPRANG_MS) {
      hendelser.push({ type: 'temp_sprang', rom: key, tekst: `${navn}: temperaturmålingen gikk fra ${grader(g.v)} til ${grader(lest)} og har stått der i ti minutter. Den brukes igjen fra nå. Et rom endrer seg ikke så fort, så det er trolig føleren (flyttet, byttet, eller en feil som nå er over).` });
      this.t.romtemp[key] = { v: lest, ms, kilde };
      // Spranget er ikke noe rommet gjorde: det læres ikke av, og er ikke lufting.
      this.modeller.brytVindu(key);
      delete this.t.fall[key];
      return { temp: lest, lest, hvorfor: null };
    }
    const lenge = ms - g.sprangFra >= 30 * MIN_MS;
    const id = `romtemp_sprang:${key}`;
    this._avvik(liste, hendelser, ms, {
      id, grad: lenge ? 'varsel' : 'mulig_avvik', rom: key, tittel: `${navn}: temperaturmålingen hoppet fra ${grader(g.v)} til ${grader(lest)}`,
      tekst: lenge
        ? 'Målingen har hoppet mellom verdier som ikke henger sammen i over en halvtime, og brukes ikke. Rommet følger programmet, termostaten regulerer selv, og ingenting læres om rommet. Sjekk føleren, eller velg en annen temperaturkilde for rommet under «Varme».'
        : 'Et rom endrer seg ikke så fort. Målingen brukes ikke før den har stått på det nye nivået i ti minutter; til da følger rommet programmet.',
    }, 30);
    this.t.avvik[id].over = `${navn}: temperaturmålingen henger sammen igjen.`;
    return { temp: null, lest, hvorfor: `målingen hoppet fra ${grader(g.v)} til ${grader(lest)}, og brukes ikke før den har stått der i ti minutter` };
  }

  // ------------------------------------------------------------------
  //  Måledata: utetemperatur, vind og ovnenes effekt valideres også
  // ------------------------------------------------------------------
  /**
   * Utetemperaturen fra egen måler, slik den kan brukes. En verdi som ikke kan være en
   * utetemperatur, et sprang lufta ute ikke gjør på få minutter, og en måler som står helt
   * stille mens været skifter, regnes som at måleren mangler. Da brukes værvarselet — og finnes
   * ikke det heller, hviler varmeplanen (se avviket «ute_mangler»).
   *
   * At måleren står, avgjøres mot værvarselet: har varselet flyttet seg fem grader på seks
   * timer uten at måleren har endret seg ett eneste steg, måler den ikke lufta. Et fast avvik
   * mellom måler og varsel (en måler i en kald grop, eller på en lun vegg) er ikke en feil, og
   * utløser ingenting.
   *
   * @returns {{temp: number|null, lest: number|null}} temp brukes som måling, lest er det måleren viser
   */
  _utetemp(ms, maalt, vaer, liste, hendelser) {
    const lest = Number.isFinite(maalt) ? maalt : null;
    if (lest === null) return { temp: null, lest: null };
    const varselNaa = vaer ? vaer.tempVed(ms) : null;
    const isteden = varselNaa !== null ? 'Værvarselet brukes i stedet.' : 'Det finnes heller ikke noe værvarsel nå, så varmeplanen hviler og rommene følger programmet.';
    const raad = 'Sjekk måleren (batteri og plassering), eller velg en annen utemåler under «Varme».';
    if (lest < UTETEMP_LAVEST || lest > UTETEMP_HOYEST) {
      this._avvik(liste, hendelser, ms, {
        id: 'utemaaler_urimelig', grad: 'varsel', tittel: `Utemåleren viser ${grader(lest)}`,
        tekst: `Det kan ikke være utetemperaturen, så målingen brukes ikke. ${isteden} ${raad}`,
      }, 10);
      this.t.avvik.utemaaler_urimelig.over = 'Utemåleren viser en rimelig temperatur igjen, og brukes.';
      return { temp: null, lest };
    }
    const g = this.t.utemaaler;
    // Varselet måleren holdes opp mot, må være ferskt: et gammelt varsel sier ikke hva været har gjort.
    const varsel = vaer && !vaer.utdatert(ms) ? varselNaa : null;
    const kanSammenlignes = Number.isFinite(g.v) && ms > g.ms && (ms - g.ms <= UTE_SPRANG_MS || Boolean(g.kand));
    if (kanSammenlignes && Math.abs(lest - g.v) > UTE_SPRANG_C) {
      // Et sprang. Det nye nivået må stå en stund før det tas for godt; imens gjelder det
      // måleren viste før (lufta ute har ikke rukket å endre seg stort) — høyst en halvtime.
      if (!g.sprangFra) g.sprangFra = ms;
      if (!g.kand || Math.abs(lest - g.kand.v) > ROMTEMP_SAMME_C) g.kand = { v: lest, fra: ms };
      if (ms - g.kand.fra < UTE_SPRANG_MS) {
        const lenge = ms - g.sprangFra >= 30 * MIN_MS;
        this._avvik(liste, hendelser, ms, {
          id: 'utemaaler_sprang', grad: lenge ? 'varsel' : 'mulig_avvik', tittel: `Utemåleren hoppet fra ${grader(g.v)} til ${grader(lest)}`,
          tekst: lenge
            ? `Målingen har hoppet mellom verdier som ikke henger sammen i over en halvtime, og brukes ikke. ${isteden} ${raad}`
            : 'Lufta ute endrer seg ikke så fort. Det måleren viste før spranget, brukes til den har stått på det nye nivået i ti minutter.',
        }, 30);
        this.t.avvik.utemaaler_sprang.over = 'Utemåleren henger sammen igjen, og brukes.';
        return { temp: lenge ? null : g.v, lest };
      }
      hendelser.push({ type: 'ute_sprang', tekst: `Utemåleren gikk fra ${grader(g.v)} til ${grader(lest)} og har stått der i ti minutter. Den brukes igjen fra nå. Lufta ute endrer seg ikke så fort, så det er trolig måleren (flyttet, byttet, eller en feil som nå er over).` });
      g.fra = null;                      // nytt nivå: «står stille» telles forfra
    }
    // En ny verdi: måleren lever, og tellingen av hvor lenge den har stått stille begynner forfra.
    // Det gjør den også etter et opphold i målingene (appen har vært stoppet, eller måleren
    // borte): hva måleren viste imens, vet vi ikke — men en måler som alt er slått fast som
    // stille, og viser det samme som da, er det fortsatt.
    const nyVerdi = g.v !== lest;
    if (nyVerdi) delete g.staar;
    if (nyVerdi || !Number.isFinite(g.fra) || ms - g.ms > UTE_HULL_MS) { g.fra = ms; g.varselDa = varsel; g.varselMs = ms; }
    else if (!Number.isFinite(g.varselDa) && varsel !== null) { g.varselDa = varsel; g.varselMs = ms; }
    g.v = lest; g.ms = ms;
    delete g.kand; delete g.sprangFra;
    // Står måleren helt stille mens været skifter? Er det først slått fast, gjelder det til
    // måleren viser en ny verdi — også om varselet i mellomtiden blir for gammelt til å sammenligne med.
    const timer = (ms - g.fra) / TIME_MS;
    const flyttet = Number.isFinite(g.varselDa) && varsel !== null && ms - g.varselMs >= UTE_STAAR_T * TIME_MS ? Math.abs(varsel - g.varselDa) : 0;
    if (timer >= UTE_STAAR_T && flyttet >= UTE_STAAR_C) g.staar = { siden: g.staar ? g.staar.siden : g.fra, fra: g.varselDa, til: varsel };
    if (g.staar) {
      this._avvik(liste, hendelser, ms, {
        id: 'utemaaler_staar', grad: 'varsel', tittel: 'Utemåleren står stille',
        tekst: `Den har vist nøyaktig ${grader(lest)} i ${Math.floor((ms - g.staar.siden) / TIME_MS)} timer, mens værvarselet har gått fra ${grader(g.staar.fra)} til ${grader(g.staar.til)}. Da måler den trolig ikke lufta ute lenger (tomt batteri, eller dekket av snø). Den brukes ikke før den viser en ny verdi. ${isteden} ${raad}`,
      });
      this.t.avvik.utemaaler_staar.over = 'Utemåleren viser nye verdier igjen, og brukes.';
      return { temp: null, lest };
    }
    if (timer >= UTE_STAAR_DOGN_T) {
      this._avvik(liste, hendelser, ms, {
        id: 'utemaaler_staar', grad: 'mulig_avvik', tittel: 'Utemåleren har ikke endret seg på et døgn',
        tekst: `Den har vist nøyaktig ${grader(lest)} i ${Math.floor(timer)} timer. Det kan være en måler som har sluttet å måle, eller helt stabilt vær — det er ikke grunnlag for å si hvilket. Den brukes fortsatt. ${raad}`,
      });
      this.t.avvik.utemaaler_staar.over = 'Utemåleren viser nye verdier igjen.';
    }
    return { temp: lest, lest };
  }

  /** Vind fra egen måler (m/s), slik den kan brukes. En verdi som ikke kan være vind, brukes ikke: da gjelder værvarselet. */
  _vind(ms, maalt, liste, hendelser) {
    if (!Number.isFinite(maalt)) return null;
    if (maalt >= 0 && maalt <= VIND_HOYEST) return maalt;
    this._avvik(liste, hendelser, ms, {
      id: 'vindmaaler_urimelig', grad: 'mulig_avvik', tittel: `Vindmåleren viser ${String(Math.round(maalt * 10) / 10).replace('.', ',').replace('-', '−')} m/s`,
      tekst: 'Det kan ikke være vinden, så målingen brukes ikke. Vinden hentes fra værvarselet så lenge. Sjekk måleren og enheten den melder i, eller velg en annen under «Varme».',
    });
    return null;
  }

  /**
   * Målt effekt i et rom (W), slik den kan brukes. Noen watt under null er støy og regnes som
   * null. Det ovnene i ett rom ikke kan trekke (en måler som melder i feil enhet, eller en
   * feilverdi som 65 535), er ikke en måling: rommet regnes da som uten effektmåling.
   */
  _ovnseffekt(sone, ms, maalt, liste, hendelser) {
    if (!Number.isFinite(maalt)) return null;
    if (maalt >= -OVN_STOY_W && maalt <= OVN_HOYEST_W) return Math.max(0, maalt);
    const navn = sone.navn || sone.key;
    this._avvik(liste, hendelser, ms, {
      id: `effekt_urimelig:${sone.key}`, grad: 'mulig_avvik', rom: sone.key, tittel: `${navn}: effektmåleren viser ${Math.round(maalt)} W`,
      tekst: 'Det kan ikke være det ovnene i rommet trekker, så målingen brukes ikke. Rommet regnes som uten effektmåling så lenge: det teller med ovnens oppgitte effekt i timen, og læringen bruker bare det termostaten viser. Sjekk hvilken måler som er valgt for rommet under «Varme».',
    });
    return null;
  }

  /**
   * Står føleren stille? En romtemperatur som ikke har endret seg i det hele tatt på mange
   * timer, kan være en føler som har sluttet å måle — eller et rom som er helt stabilt. Hva
   * som sies, avhenger av hva målingene gir grunnlag for:
   *
   *  - «varsel»: føleren pleier å vise små endringer (steg på 0,2 °C eller mindre), har stått
   *    helt stille i minst tre timer, og rommet — slik det er lært, og med det ovnen har gjort
   *    i den tiden — skulle ha endret seg minst 3 °C. Da brukes ikke målingen: rommet følger
   *    programmet, og ingenting læres.
   *  - «mulig avvik»: det samme for en føler som melder i grove steg (eller en vi ikke kjenner
   *    oppløsningen til), etter seks timer og 6 °C — da hviler læringen, men styringen er som
   *    før. Og en finoppløst føler som har stått helt stille i et døgn, uansett hva modellen
   *    sier: da endres ingenting.
   *
   * Appen prøver aldri å rette opp en føler som står fast ved å skru settpunktet opp eller ned:
   * den vet ikke hva temperaturen egentlig er.
   *
   * Rommet regnes med modellen slik den var da føleren sist endret seg: det som læres mens
   * føleren står, skal ikke få forklare bort at den står.
   *
   * @param {object} m målingen (temp er validert), @param {object} f {u, ute, modell, forhold: {vind, sol, nabo}}
   * @returns {{grad: string, brukes: boolean, laeres: boolean, hvorfor: string}|null}
   */
  _folerStaar(sone, ms, m, f, liste, hendelser) {
    const key = sone.key;
    const navn = sone.navn || key;
    const kilde = m.tempKilde || null;
    let st = this.t.staar[key];
    // Uten måling, eller med en termostat som ikke svarer, vet vi ikke om føleren står: tellingen begynner forfra.
    if (!Number.isFinite(m.temp) || !m.levende) { if (st) Object.assign(st, { v: null, fra: null, sist: null }); return null; }
    if (!st || (kilde && st.kilde && st.kilde !== kilde)) st = this.t.staar[key] = { trinn: null, trinnMs: null };
    const forfra = () => {
      const { laert, r, k, kv, sol, g, d: dor, kn, blokk, treghet, ueff } = f.modell;
      Object.assign(st, { v: m.temp, fra: ms, sist: ms, forv: m.temp, ueff: Number.isFinite(ueff) ? ueff : 0, kjent: 0, kilde, modell: { laert: Boolean(laert), r, k, kv, sol, g, d: dor, kn, blokk, treghet } });
    };
    if (!Number.isFinite(st.v) || !Number.isFinite(st.sist) || ms <= st.sist || ms - st.sist > STAAR_HULL_MS) { forfra(); return null; }
    const d = Math.abs(m.temp - st.v);
    if (d >= 0.05) {
      // Følerens oppløsning: det minste steget den har vist den siste uka.
      if (d < 2) {
        const utgaatt = st.trinn === null || ms - st.trinnMs > 7 * DOGN_MS;
        if (utgaatt || d <= st.trinn + 0.005) { st.trinn = Math.round((utgaatt ? d : Math.min(d, st.trinn)) * 100) / 100; st.trinnMs = ms; }
      }
      forfra();
      return null;
    }
    // Helt stille siden sist. Hva skulle rommet ha gjort, slik det er lært, med det ovnen gjorde?
    const dt = (ms - st.sist) / TIME_MS;
    st.sist = ms;
    const mod = st.modell;
    if (mod && mod.laert && Number.isFinite(mod.r) && Number.isFinite(mod.k) && f.u !== null && Number.isFinite(f.u) && Number.isFinite(f.ute)) {
      const v = romvilkaar(mod, { ...(f.forhold || {}), ute: f.ute, ms });
      const steg = simulerTreg(st.forv, f.ute, Math.min(1, Math.max(0, f.u)), Number.isFinite(st.ueff) ? st.ueff : 0, mod, dt, v);
      st.forv = steg.T; st.ueff = steg.ueff; st.kjent += dt;
    }
    const timer = (ms - st.fra) / TIME_MS;
    const fin = st.trinn !== null && st.trinn <= STAAR_FIN_C;
    const dekket = timer > 0 && st.kjent / timer >= STAAR_KJENT_ANDEL;
    const bom = Math.abs(st.forv - st.v);
    const heleTimer = Math.floor(timer);
    const siden = `Den har vist nøyaktig ${grader(st.v)} i ${heleTimer} timer.`;
    const skulle = `Med det ovnen har gjort i den tiden, skulle rommet — slik det er lært — ha vært rundt ${grader(st.forv)} nå.`;
    const id = `foler_staar:${key}`;
    let svar = null;
    if (fin && dekket && timer >= STAAR_VARSEL_T && bom >= STAAR_VARSEL_C) {
      svar = { grad: 'varsel', brukes: false, laeres: false, hvorfor: `føleren har stått helt stille på ${grader(st.v)} i ${heleTimer} timer` };
      this._avvik(liste, hendelser, ms, {
        id, grad: 'varsel', rom: key, tittel: `${navn}: føleren står stille`,
        tekst: `${siden} ${skulle} Enten får rommet varme eller kulde fra noe appen ikke ser, eller så har føleren sluttet å måle. Målingen brukes ikke så lenge den står: rommet følger programmet, og ingenting læres. Appen skrur ikke settpunktet opp eller ned for å rette på det — den vet ikke hva temperaturen egentlig er. Sjekk termostaten og rommet.`,
      });
    } else if (!fin && dekket && timer >= STAAR_MULIG_T && bom >= STAAR_MULIG_C) {
      svar = { grad: 'mulig_avvik', brukes: true, laeres: false, hvorfor: null };
      this._avvik(liste, hendelser, ms, {
        id, grad: 'mulig_avvik', rom: key, tittel: `${navn}: føleren kan stå stille`,
        tekst: `${siden} ${skulle} Føleren melder i grove steg, så det kan være riktig — særlig hvis rommet får varme fra noe appen ikke ser. Det kan også være at den har sluttet å måle. Styringen er ikke endret; læringen hviler så lenge føleren står.`,
      });
    } else if (fin && timer >= STAAR_DOGN_T) {
      svar = { grad: 'mulig_avvik', brukes: true, laeres: true, hvorfor: null };
      this._avvik(liste, hendelser, ms, {
        id, grad: 'mulig_avvik', rom: key, tittel: `${navn}: føleren har ikke endret seg på et døgn`,
        tekst: `${siden} Føleren pleier å vise små endringer, og en romtemperatur står sjelden helt stille så lenge. Det kan være at den har sluttet å melde. Styringen er ikke endret.`,
      });
    }
    if (svar) this.t.avvik[id].over = `${navn}: føleren viser nye verdier igjen.`;
    return svar;
  }

  // ------------------------------------------------------------------
  //  Læring: modellen planen bruker, dine justeringer og treffsikkerheten
  // ------------------------------------------------------------------
  /**
   * Modellen planleggeren bruker for et rom. Et lært rom planlegges med den forsiktige
   * utgaven (litt svakere ovn, litt større tap), og med treff-faktoren: har rommet kommet
   * for sent til et kjent tidspunkt, regnes ovnen som svakere til det treffer igjen.
   */
  planmodell(key) {
    const m = this.modeller.modell(key);
    // Aldri over 1 (se _treff) — heller ikke når en eldre versjon har lagret noe høyere.
    const faktor = Math.min(1, (this.t.treff[key] && this.t.treff[key].faktor) || 1);
    return {
      ...m,
      r: Math.max(0.1, (m.laert ? m.rSikker : m.r) * faktor),
      k: m.laert ? m.kSikker : m.k,
      faktor,
    };
  }

  /** Timens varmetap og gratisvarme for et rom: vinden øker tapet, sola gir varme (forsiktig regnet). */
  vilkaar(modell, forhold, ekstra = {}) {
    const f = forhold || {};
    const sol = f.sol || INGEN_SOL;
    const s = modell.sol || INGEN_SOL;
    // Naborommene: −kn·(T − Tnabo) = −kn·(T − ute) + kn·(Tnabo − ute), delt på tap og gevinst.
    const kn = Number.isFinite(ekstra.nabo) && Number.isFinite(ekstra.ute) ? modell.kn || 0 : 0;
    const dogn = Number.isFinite(ekstra.ms) && modell.blokk ? modell.blokk[blokkVed(ekstra.ms)] || 0 : 0;
    return {
      k: Math.max(0.005, modell.k + (modell.kv || 0) * Math.max(0, f.vind || 0) + kn),
      gevinst: (modell.g || 0) + dogn + Number(this.i.solandel) * (s.ost * sol.ost + s.sor * sol.sor + s.vest * sol.vest) + (kn ? kn * (ekstra.nabo - ekstra.ute) : 0),
    };
  }

  /**
   * Skal rommet være kjølig hele natten? Da er nattemperaturen noe du vil HA — ikke bare en
   * nedre grense — og oppvarmingen starter først like før dagen begynner, selv om rommet da
   * ikke rekker å bli helt varmt i tide. Soverom får dette av seg selv; ellers velges det per rom.
   */
  kjoligNatt(sone) {
    if (sone.kjoligNatt === true || sone.kjoligNatt === false) return sone.kjoligNatt;
    return /sov|bedroom/i.test(`${sone.key} ${sone.navn || ''}`);
  }

  /** Lært justering for rommet på tidspunktet (°C), fra dine egne endringer på termostaten. */
  justering(key, ms) {
    const j = this.t.justering[key];
    if (!j || !this.i.laerAvJusteringer) return 0;
    return Number(erDag(ms, this.i) ? j.dag : j.natt) || 0;
  }

  glemJusteringer(key = null) {
    if (key) delete this.t.justering[key]; else this.t.justering = {};
  }

  glemLaering(key = null) {
    this.modeller.glem(key);
    if (key) delete this.t.treff[key]; else this.t.treff = {};
  }

  /** Kravet for rommet, med lært justering lagt til (ikke i bortemodus og ikke ved overstyring). */
  krav(sone, ms, i, o, kx) {
    const k = kravVed(sone, ms, i, o, kx);
    if (k.fast) return k;
    const borte = kx.borte && !(kx.hjemkomstMs !== null && kx.hjemkomstMs !== undefined && ms >= kx.hjemkomstMs);
    const j = borte ? 0 : this.justering(sone.key, ms);
    return j ? { ...k, min: k.min + j, grunn: `${k.grunn} (${j > 0 ? '+' : '−'}${Math.abs(j)} °C lært av dine justeringer)` } : k;
  }

  /**
   * Så lenge holdes en manuell endring: til programmet skifter neste gang for rommet (kravet
   * endrer seg, eller dag blir natt), minst en halv time og høyst et døgn. Må timen spares for
   * kapasitetstrinnet, senkes rommet som ellers — og kommer tilbake til verdien du satte.
   */
  _holdTil(sone, ms, i, kontekst = {}) {
    if (i.holdTilSkifte === false) return ms + (Number(i.korreksjonTimer) || 3) * TIME_MS;
    const steg = 5 * MIN_MS;
    const kx = { ...kontekst, naaMs: ms };
    const naa = kravVed(sone, ms, i, null, kx).min;
    const dag = erDag(ms, i);
    let til = ms + 24 * TIME_MS;
    for (let t = Math.floor(ms / steg) * steg + steg; t < ms + 24 * TIME_MS; t += steg) {
      if (Math.abs(kravVed(sone, t, i, null, kx).min - naa) >= 0.3 || erDag(t, i) !== dag) { til = t; break; }
    }
    return Math.max(til, ms + 30 * MIN_MS);
  }

  /**
   * Du har skrudd på termostaten selv. Det holdes til programmet skifter, og huskes: tre like
   * justeringer på to forskjellige dager blir en fast justering for dag eller natt.
   * @returns {Array} hendelser
   */
  _manuellEndring(sone, ms, verdi, grunnkrav, laer = true, kontekst = {}) {
    const i = this.i;
    const hendelser = [];
    // Rommet holdes inntil videre: det du setter på termostaten blir den nye verdien som holdes.
    if ((this.t.overstyringer[sone.key] || {}).hold) {
      this.hold(sone.key, verdi, ms);
      return [{ type: 'manuell', rom: sone.key, tekst: `${sone.navn || sone.key}: du satte ${verdi} °C på termostaten. Rommet holdes der inntil videre.` }];
    }
    const til = this._holdTil(sone, ms, { ...i, ...(kontekst.husinnst || {}) }, kontekst);
    this.overstyr(sone.key, verdi, (til - ms) / MIN_MS, ms);
    const d = kal.osloDeler(til);
    hendelser.push({ type: 'manuell', rom: sone.key, tekst: `${sone.navn || sone.key}: du satte ${verdi} °C på termostaten. Det holdes til kl. ${klokke(d.time * 60 + d.minutt)}${i.holdTilSkifte === false ? '' : ', da programmet skifter'}.` });
    if (!i.laerAvJusteringer || !laer) return hendelser;
    const j = this.t.justering[sone.key] || { dag: 0, natt: 0, logg: [] };
    const periode = erDag(ms, i) ? 'dag' : 'natt';
    j.logg = j.logg.filter((x) => ms - x.ms < 14 * DOGN_MS).concat([{ ms, delta: Math.round((verdi - grunnkrav) * 2) / 2, periode }]).slice(-20);
    // Det som teller, er justeringer som er uenige med det rommet har nå — også tilbake til
    // programmet, så en lært justering kan læres bort igjen på samme måte som den ble lært.
    const naa = Number(j[periode]) || 0;
    const like = j.logg.filter((x) => x.periode === periode && Math.abs(x.delta - naa) >= 0.5);
    const opp = like.filter((x) => x.delta > naa);
    const ned = like.filter((x) => x.delta < naa);
    const gruppe = opp.length >= ned.length ? opp : ned;
    const dager = new Set(gruppe.map((x) => kal.osloDato(x.ms)));
    if (gruppe.length >= 3 && dager.size >= 2) {
      const sortert = gruppe.map((x) => x.delta).sort((a, b) => a - b);
      const median = sortert[Math.floor(sortert.length / 2)];
      const ny = Math.min(2, Math.max(-2, median));
      if (ny !== j[periode]) {
        j[periode] = ny;
        const naar = periode === 'dag' ? 'dagen' : 'natten';
        hendelser.push({ type: 'laert_justering', rom: sone.key, tekst: ny === 0
          ? `${sone.navn || sone.key}: følger programmet igjen om ${naar}.`
          : `${sone.navn || sone.key}: lærte at du vil ha det ${Math.abs(ny)} °C ${ny > 0 ? 'varmere' : 'kaldere'} om ${naar}.` });
      }
      j.logg = j.logg.filter((x) => x.periode !== periode);
    }
    this.t.justering[sone.key] = j;
    return hendelser;
  }

  /**
   * Treffsikkerheten: i det kravet stiger på et tidspunkt klokka kunne forutsi, sjekkes det
   * om rommet var varmt. For sent → ovnen regnes som svakere neste gang, og straffen trappes
   * ned igjen når rommet treffer. Uforutsette sprang (noen kom hjem) teller ikke.
   *
   * Faktoren går aldri over 1. At rommet var varmt lenge før tiden, sier ikke at ovnen er
   * sterkere enn lært: planen varmer med vilje tidlig når strømmen er billig da. Før ble det
   * lest som «sterkere ovn», faktoren krøp mot 1,15 morgen for morgen, og når kulda kom,
   * startet oppvarmingen for sent.
   */
  _treff(sone, ms, maal, temp, i, kx, senket, ute = null) {
    const tr = this.t.treff[sone.key] || { faktor: 1, krav: null, borte: false, n: 0, sene: 0 };
    this.t.treff[sone.key] = tr;
    // Lagret av en eldre versjon kan faktoren stå over 1 (se over): da gjelder 1.
    if (!(tr.faktor <= 1)) tr.faktor = 1;
    let hendelse = null;
    const borte = Boolean(kx.borte);
    // Straff fra før rommet var lært gjelder gjetningene, ikke den lærte modellen.
    if (maal.laert && !tr.laert && tr.faktor < 1) tr.faktor = 1;
    tr.laert = Boolean(maal.laert);
    // En straff som ikke blir prøvd på nytt, skal ikke bli stående: den trappes ned litt hvert døgn.
    const dato = kal.osloDato(ms);
    if (tr.dato && tr.dato !== dato && tr.faktor < 1) tr.faktor = Math.round(Math.min(1, tr.faktor * 1.03) * 1000) / 1000;
    tr.dato = dato;
    if (senket) tr.senketMs = ms;
    if (tr.krav !== null && maal.krav > tr.krav + 0.4 && temp !== null && !maal.overstyrt) {
      const klokke = (t) => this.krav(sone, t, i, null, { ...kx, naaMs: t - 3 * TIME_MS }).min;
      const forutsigbart = Math.abs(klokke(ms) - maal.krav) < 0.3 && klokke(ms - 2 * MIN_MS) <= tr.krav + 0.3 && tr.borte === borte;
      const forstyrret = tr.senketMs && ms - tr.senketMs < 90 * MIN_MS;      // timebudsjettet holdt rommet nede: ikke modellens feil
      // Klarer ikke ovnen spranget i dette været uansett, er det ikke en planleggingsfeil.
      // Regnes med modellen uten straff: ellers kunne en lav faktor gjøre alt «umulig», og da
      // ville den aldri blitt prøvd på nytt.
      const raa = this.modeller.modell(sone.key);
      const behov = ute === null ? 0 : forvarmingMinutter({ ...raa, r: raa.laert ? raa.rSikker : raa.r, k: raa.laert ? raa.kSikker : raa.k }, tr.krav, maal.krav, ute);
      const umulig = behov === null || behov > Number(i.forvarmingMaksTimer) * 60;
      // Rom som skal være kjølige til en time før dagen, kommer for sent med vilje: det er ikke en bom.
      if (forutsigbart && !forstyrret && !umulig && !this.kjoligNatt(sone)) {
        const mangel = maal.krav - temp;
        tr.n += 1;
        if (mangel > 0.7) {
          tr.sene += 1;
          tr.faktor = Math.round(Math.max(0.5, tr.faktor * (1 - Math.min(0.25, 0.08 * mangel))) * 1000) / 1000;
          hendelse = { type: 'for_sent', rom: sone.key, tekst: `${sone.navn || sone.key} var ${mangel.toFixed(1)} °C for kaldt da kravet steg. Starter tidligere neste gang.` };
        } else if (tr.faktor < 1) {
          // Traff: en tidligere straff trappes ned.
          tr.faktor = Math.round(Math.min(1, tr.faktor * 1.05) * 1000) / 1000;
        }
      }
    }
    tr.krav = maal.krav;
    tr.borte = borte;
    return hendelse;
  }

  /**
   * Lufting uten sensor: har temperaturen falt mye på ti minutter, i minst to steg (så ett hopp
   * i en termostat som melder hele grader ikke teller), regnes det som åpent vindu. Det varer
   * til temperaturen snur, har stått stille i tjue minutter, eller det har gått tre kvarter.
   */
  _braattFall(sone, ms, m, hendelser, vanligFall = 0, foler = 0) {
    if (!Number.isFinite(m.temp)) return false;
    const f = this.t.fall[sone.key] || (this.t.fall[sone.key] = { h: [], fra: null, min: null, minMs: null });
    if (f.h.length && (ms <= f.h[f.h.length - 1][0] || ms - f.h[f.h.length - 1][0] > 5 * MIN_MS)) f.h = [];
    // Et rom faller ikke flere grader på ett minutt, uansett hvor mye det luftes: det er føleren
    // (kommet tilbake etter en feil, flyttet, eller byttet). Fallet regnes fra den nye verdien.
    if (f.fra === null && f.h.length) {
      const [sistMs, sistT] = f.h[f.h.length - 1];
      if (Math.abs(m.temp - sistT) > LUFT_SPRANG_C * Math.max(1, (ms - sistMs) / MIN_MS)) f.h = [];
    }
    f.h = f.h.filter((v) => ms - v[0] <= 10 * MIN_MS).concat([[ms, m.temp]]);
    if (f.fra !== null) {
      if (m.temp < f.min) { f.min = m.temp; f.minMs = ms; }
      if (m.temp >= f.min + 0.3 || ms - f.minMs >= 20 * MIN_MS || ms - f.fra >= 45 * MIN_MS) {
        f.fra = null; f.h = [[ms, m.temp]];
        return false;
      }
      return true;
    }
    const topp = f.h.reduce((a, v) => (v[1] >= a[1] ? v : a), f.h[0]);
    let steg = 0;
    let trinn = Infinity;                       // termostatens oppløsning: det minste spranget den har gjort
    for (let n = 1; n < f.h.length; n++) {
      const d = f.h[n - 1][1] - f.h[n][1];
      if (d > 0) steg += 1;
      if (d !== 0) trinn = Math.min(trinn, Math.abs(d));
    }
    // Fra fallet trekkes det rommet uansett taper med ovnen av, og ett trinn i termostaten
    // (et fall på 0,6 °C kan se ut som 1,0 når den melder i halve grader).
    // Sitter føleren på ovnen, faller målingen så mye av seg selv hver gang ovnen slår av.
    const fall = topp[1] - m.temp - (vanligFall * (ms - topp[0])) / TIME_MS - (Number.isFinite(trinn) ? trinn : 0) - Math.max(0, Number(foler) || 0);
    if (fall >= Number(this.i.luftingFallGrader) && steg >= 2) {
      // Ingen lufter tre ganger om dagen i et rom uten sensor: da er det noe annet som får
      // målingen til å falle (dusj, vifte, føler på ovnen), og rommet skal ikke stå uten varme.
      f.logg = (f.logg || []).filter((t) => ms - t < DOGN_MS);
      if (f.logg.length >= 2) {
        if (!f.stilleMs || ms - f.stilleMs >= DOGN_MS) {
          f.stilleMs = ms;
          hendelser.push({ type: 'lufting_avvist', rom: sone.key, tekst: `${sone.navn || sone.key}: temperaturen har falt brått tre ganger på et døgn. Det er neppe lufting, så varmen pauses ikke for slike fall det neste døgnet.` });
        }
        f.h = [[ms, m.temp]];
        return false;
      }
      f.logg.push(ms);
      Object.assign(f, { fra: ms, min: m.temp, minMs: ms });
      hendelser.push({ type: 'lufting_antatt', rom: sone.key, tekst: `${sone.navn || sone.key}: temperaturen falt ${(topp[1] - m.temp).toFixed(1).replace('.', ',')} °C på under ti minutter. Regner med at det luftes, og pauser varmen til den snur.` });
      return true;
    }
    return false;
  }

  // ------------------------------------------------------------------
  //  Budsjett
  // ------------------------------------------------------------------
  /**
   * Timens grense i kWh, og hvorfor.
   *
   * Trinnet forsvares med en grense som kan holdes hver dag ut måneden (`holdbartTak`), ikke
   * med det dagen i dag tåler alene: ellers brukes slakken opp de første dagene, og resten av
   * måneden må holdes langt lavere for å berge det samme trinnet.
   *
   * `type` sier hvilken grense som gjelder: 'absolutt', 'laveste' eller 'trinn'. `terskel_kw`
   * er trinngrensen som forsvares (null når fastleddet ikke har trinn å forsvare).
   */
  grense(ms, kalk) {
    const i = this.i;
    const tall = (v, standard) => (v !== null && v !== '' && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : standard);
    const maks = tall(i.maksTimeKwh, STANDARD.maksTimeKwh);
    // Laveste grense kan aldri ligge over den absolutte.
    const gulv = Math.min(tall(i.minTimeKwh, STANDARD.minTimeKwh), maks);
    const reserve = Math.max(0, Number(i.reserveToppKwh) || 0);
    const tak = kalk ? kalk.takForIdag(ms, i.maalTrinnKw) : null;
    if (tak === null) return { kwh: maks, type: 'absolutt', terskel_kw: null, tak_kwh: null, grunn: 'absolutt grense (kapasitetsleddet har ingen trinn å forsvare)' };
    const holdbart = typeof kalk.holdbartTak === 'function' ? Math.min(tak, kalk.holdbartTak(ms, i.maalTrinnKw) ?? tak) : tak;
    const terskel = typeof kalk.forsvartTerskel === 'function' ? kalk.forsvartTerskel(ms, i.maalTrinnKw) : null;
    const hva = terskel === null ? 'trinnet' : `trinnet under ${String(rund(terskel)).replace('.', ',')} kW`;
    const felles = { terskel_kw: terskel, tak_kwh: rund(holdbart) };
    const okonomisk = holdbart - reserve;
    if (okonomisk >= maks) return { kwh: maks, type: 'absolutt', ...felles, grunn: `absolutt grense — ${hva} tåler ${rund(holdbart)} kWh` };
    if (okonomisk <= gulv) return { kwh: gulv, type: 'laveste', ...felles, grunn: `laveste grense — ${hva} tåler bare ${rund(holdbart)} kWh` };
    return { kwh: rund(okonomisk), type: 'trinn', ...felles, grunn: `holder ${hva}: ${rund(holdbart)} kWh minus ${reserve} i reserve` };
  }

  budsjett(ms, kalk, timeKwh, totalKw) {
    const g = this.grense(ms, kalk);
    const d = kal.osloDeler(ms);
    const minutterIgjen = 60 - d.minutt - d.sekund / 60;
    const timerIgjen = Math.max(minutterIgjen / 60, 0.02);
    let forbrukt = timeKwh;
    let usikker = false;
    if (forbrukt === null || forbrukt === undefined) {
      // Måleren svarer ikke: anslå fra effekten nå, og si fra. Leverer huset strøm til nettet,
      // er effekten negativ — men forbruket fra nettet er aldri under null.
      forbrukt = Math.max(0, totalKw || 0) * (d.minutt / 60);
      usikker = true;
    }
    forbrukt = Math.max(0, forbrukt);
    const igjen = g.kwh - forbrukt;
    // Det som kan trekkes resten av timen uten å gå over grensen. Har timen brukt lite så langt,
    // er det mer enn grensen selv — og det skal kunne brukes: et rom som ikke får plass hele
    // timen, kan få varme den siste delen av den. Før var tallet avkortet til grensen, og da
    // ble reserven (trukket fra i fordelingen) stående ubrukt hver eneste trange time: en grense
    // på 4,7 kWh ga timer på rundt 4,0. Den absolutte grensen er taket: over den planlegges det
    // aldri, heller ikke et øyeblikk.
    const tall = (v, standard) => (v !== null && v !== '' && Number.isFinite(Number(v)) && Number(v) > 0 ? Number(v) : standard);
    const tak = Math.max(g.kwh, tall(this.i.maksTimeKwh, STANDARD.maksTimeKwh));
    // Mot slutten av timen regnes det som om det er minst SLUTT_MIN minutter igjen, så en liten
    // rest ikke blir til en stor effekt. Før var det et kvarter: da ble vel en tredel av det som
    // sto igjen et kvarter før timeslutt, aldri brukt.
    const tillatt = Math.min(igjen / Math.max(timerIgjen, SLUTT_MIN / 60), tak);
    return { grense: g.kwh, grense_grunn: g.grunn, grense_type: g.type, terskel_kw: g.terskel_kw, forbrukt: rund(forbrukt, 3), igjen: rund(igjen, 3), minutter_igjen: Math.floor(minutterIgjen), tillatt_kw: rund(tillatt, 3), usikker };
  }

  // ------------------------------------------------------------------
  //  Mål per rom
  // ------------------------------------------------------------------
  /**
   * Hva rommet skal ha nå: krav fra programmet, og mål fra varmeplanen når rommet er lært.
   * Returnerer {krav, mal, grunn, plan, modell}.
   */
  maal(sone, ms, maaling, { kalk, spot, uteTimer, uteNaa = null, forhold = null, grenseKwh = null, andreKw = 0, kontekst = {}, nabo = null }) {
    const i = { ...this.i, ...(kontekst.husinnst || {}) };
    const o = this._overstyring(sone.key, ms);
    // Lagret av en eldre versjon kan treff-faktoren stå over 1 (se _treff). Planen leser den
    // før _treff kommer til, så den rettes her også.
    const tr = this.t.treff[sone.key];
    if (tr && tr.faktor > 1) tr.faktor = 1;
    const modell = this.planmodell(sone.key);
    // Bortetemperaturen for dette rommet, hvis huset er i bortemodus og motoren skal velge den.
    const borte = {};
    const kx = { ...kontekst, bortetemp: kontekst.borte && i.borteAutoTemp !== false ? this.bortetemp(sone, uteTimer, i, borte) : null };
    // Et rom som må stå varmere enn den faste bortetemperaturen for å rekke opp, holdes slik når
    // dere snart kommer — ikke hele tiden huset er tomt. Uten en kjent hjemkomst, eller lenge før den, gjelder den faste
    // bortetemperaturen. (Før sto et kjøkken på 24,5 °C i et tomt hus i dagevis, fordi modellen
    // sa at rommet varmes sakte.)
    let sakte = null;
    const fast = Math.max(fastBortetemp(sone, i), Number(i.borteMinTemp) || 0);
    if (kx.bortetemp !== null && kx.bortetemp > fast) {
      const hjem = kx.hjemkomstMs !== null && kx.hjemkomstMs !== undefined ? kx.hjemkomstMs : null;
      const behov = forvarmingMinutter(modell, fast, Number.isFinite(Number(sone.dag)) ? Number(sone.dag) : 21, Math.min(...uteTimer));
      const foer = behov === null ? BORTE_OPPE_MAKS_T : Math.min(BORTE_OPPE_MAKS_T, Math.max(BORTE_OPPE_MIN_T, (behov / 60) * BORTE_MARGIN));
      if (hjem === null || ms < hjem - foer * TIME_MS) {
        borte.rekkerIkke = false;
        kx.bortetemp = fast;
        sakte = hjem === null
          ? 'Bortemodus — fast bortetemperatur. Rommet varmes sakte opp: sett hjemkomst, så starter oppvarmingen i tide'
          : `Bortemodus — fast bortetemperatur. Rommet varmes sakte opp, så oppvarmingen starter ${Math.round(foer)} timer før hjemkomst`;
      }
    }
    let krav = this.krav(sone, ms, i, o, kx);
    if (sakte && !krav.fast) krav = { ...krav, grunn: sakte };
    // Står bortetemperaturen like under dagtemperaturen fordi rommet ikke rekker opp fra noe
    // lavere, skal forklaringen si det — ikke at dette er «det laveste rommet rekker opp fra».
    const ventes = kx.hjemkomstMs !== null && kx.hjemkomstMs !== undefined && ms >= kx.hjemkomstMs;
    const holdesOppe = Boolean(borte.rekkerIkke) && !krav.fast && !ventes;
    if (holdesOppe) {
      krav = { ...krav, grunn: 'Bortemodus — holdes like under dagtemperaturen: i kulda som er varslet, rekker ikke rommet å varme seg opp fra noe lavere' };
    }
    // Kjølig natt gjelder når noen sover der. Er huset tomt, finnes det ingen natt å holde
    // kjølig: da skal rommet varmes i tide til hjemkomsten som alle andre rom.
    const kjolig = this.kjoligNatt(sone) && !kx.borte;
    const temp = maaling.temp;
    const ut = { krav: krav.min, mal: krav.min, grunn: krav.grunn, plan: null, laert: modell.laert, overstyrt: Boolean(krav.fast), kx };
    if (krav.fast || temp === null || temp === undefined) return ut;
    const effektKw = modell.pmaks || Number(sone.nominell) || 1;
    // Timens tap og gratisvarme: vind og sol fra varselet, døgnprofilen og varmen fra naborommene.
    const timen = kal.timestart(ms);
    const harEkstra = Boolean(modell.kn) || (modell.blokk || []).some((v) => v !== 0);
    const vilkaarVed = (h) => ((forhold && forhold[h]) || harEkstra
      ? this.vilkaar(modell, forhold && forhold[h], { ms: timen + (h + 0.5) * TIME_MS, nabo: nabo ? nabo[Math.min(h, nabo.length - 1)] : null, ute: uteTimer ? uteTimer[Math.min(h, uteTimer.length - 1)] : null })
      : null);

    if (i.planAktiv && modell.laert && uteTimer && uteTimer.length) {
      const start = kal.timestart(ms);
      const n = Math.min(Number(i.planTimer) || 36, uteTimer.length);
      const opp = sone.profil === 'konstant' ? Math.min(0.5, i.planOppGrader) : Number(i.planOppGrader);
      // Kravet gjelder ved timens slutt: da må rommet være varmt når kravet stiger.
      const kravEtter = Array.from({ length: n + 1 }, (_, h) => this.krav(sone, start + (h + 1) * TIME_MS, i, o, kx).min);
      const dagkrav = Math.max(...kravEtter.slice(0, n));
      // Timen som ender i det kravet stiger, varmer alltid. Hvor mange timer FØR den som også får det:
      const forvarmTimer = Math.max(0, Math.ceil(Number(i.kjoligNattForvarmMin) / 60) - 1);
      const timer = [];
      for (let h = 0; h < n; h++) {
        const k = { min: kravEtter[h] };
        // Planen regner i hele timer. Stiger kravet midt i timen etter (dagen begynner 06:15,
        // ikke 06:00), ville den først sett det kl. 07 — og rommet var kaldt i tre kvarter. Da
        // må rommet være varmt alt ved timeskiftet før. Rom som skal være kjølige om natta, er
        // unntatt: der er det meningen at oppvarmingen heller starter sent enn tidlig.
        if (!kjolig && kravEtter[h + 1] > k.min + 0.2) {
          for (const q of [15, 30, 45, 59]) k.min = Math.max(k.min, this.krav(sone, start + (h + 1) * TIME_MS + q * MIN_MS, i, o, kx).min);
        }
        const grunnpris = kalk ? kalk.marginalpris(start + h * TIME_MS, spot) : 1;
        // Timer der huset pleier å bruke mye, er dyre på en annen måte: varmer rommet da, kan
        // timen sprenge kapasitetstrinnet. Planen får et påslag, så den varmer før eller etter.
        let paaslag = 0;
        const last = h > 0 && i.kapasitetIPlan && grenseKwh !== null ? this.profil.time(start + h * TIME_MS) : null;
        if (last) {
          const mangler = effektKw + andreKw - (grenseKwh - last.kw - last.sigma);
          if (mangler > 0) paaslag = Math.min(3, (1.5 * mangler) / Math.max(effektKw, 0.1));
        }
        // Kjølig natt: i timene kravet er senket, får planen ikke varme over det.
        const senket = kjolig && k.min < dagkrav - 0.4;
        timer.push({ ute: uteTimer[h], pris: grunnpris + paaslag, grunnpris, min: k.min, maks: k.min + (senket ? 0 : opp), vilkaar: vilkaarVed(h) });
      }
      // Før kravet stiger må rommet få varme seg opp mot det nye nivået. Båndet åpnes så
      // mange timer i forveien som rommet trenger i det været — ikke hele natta.
      const maksFram = Math.max(1, Math.round(Number(i.forvarmingMaksTimer) || 10));
      for (let h = 0; h < n; h++) {
        for (let j = h + 1; j < Math.min(n, h + 1 + maksFram); j++) {
          if (timer[j].min <= timer[h].min + 0.2) continue;
          const behov = forvarmingMinutter(modell, timer[h].min, timer[j].min, timer[h].ute, timer[h].vilkaar);
          const timerBehov = behov === null ? maksFram : Math.ceil(behov / 60) + 1;
          if (j - h <= (kjolig ? Math.min(timerBehov, forvarmTimer) : timerBehov)) timer[h].maks = Math.max(timer[h].maks, timer[j].min + opp);
          break;
        }
      }
      const plan = planlegg({ start: temp, modell, effektKw, timer, ueff: modell.ueff });
      const settpunkt = settpunktNaa(plan);
      ut.plan = plan;
      // Planens første time gjelder til neste hele time. Kravet akkurat nå går alltid foran.
      ut.mal = Math.max(krav.min, settpunkt === null ? krav.min : settpunkt);
      if (ut.mal > krav.min + 0.2) {
        const stiger = timer.find((t) => t.min > krav.min + 0.2);
        // «Billig time» sies bare når timen faktisk er billigere enn noen av de neste tolv. Med
        // samme pris hele døgnet (Norgespris, eller ingen pris å gå etter) legger planen seg litt
        // over kravet bare for at det skal holde gjennom timen — og da er det det som står.
        const billig = timer.slice(1, 13).some((t) => t.grunnpris > timer[0].grunnpris * 1.03);
        const forvarmer = stiger ? 'Forvarming — planen starter i tide til kravet stiger' : billig ? 'Forvarming i billig time' : 'Varmeplanen holder rommet litt over kravet, så det holder gjennom timen';
        // Hvorfor rommet holdes så varmt mens huset er tomt, skal stå der også når planen
        // legger seg over kravet — ellers ser det ut som bortemodus ikke virker.
        ut.grunn = holdesOppe ? `${krav.grunn}. ${forvarmer}` : forvarmer;
      } else if (plan.timer[0].u === 0 && temp > krav.min + 0.3) {
        ut.grunn = `${krav.grunn} — lar rommet gli (varmeplan)`;
      }
      return ut;
    }

    // Ulært rom: programmet, med enkel forvarming mot neste gang kravet stiger. Det samme gjelder
    // et lært rom når utetemperaturen mangler: da finnes det ikke noe å planlegge på.
    const utenUte = !(uteTimer && uteTimer.length) && !Number.isFinite(uteNaa);
    if (i.planAktiv && modell.laert && utenUte) ut.grunn = `${krav.grunn} — varmeplanen hviler: utetemperaturen mangler`;
    const maksMin = Number(i.forvarmingMaksTimer) * 60;
    for (let m = 15; m <= maksMin; m += 15) {
      const neste = this.krav(sone, ms + m * 60000, i, o, kx);
      if (neste.min > krav.min + 0.2) {
        const ute = uteTimer && uteTimer.length ? uteTimer[0] : Number.isFinite(uteNaa) ? uteNaa : UTE_UKJENT_C;
        let behov = forvarmingMinutter(modell, temp, neste.min, ute, vilkaarVed(0));
        if (behov === null) behov = maksMin;
        if (TREGE.has(sone.type)) behov = Math.max(behov, 45);
        const tidligst = kjolig ? Math.min(behov + 10, Number(i.kjoligNattForvarmMin)) : behov + 10;
        if (m <= tidligst && temp < neste.min - 0.2) {
          ut.mal = neste.min;
          ut.grunn = `Forvarming — trenger ca. ${Math.round(behov)} min for å nå ${neste.min} °C`;
        } else if (TREGE.has(sone.type) && !kjolig && neste.min - 1.5 > krav.min) {
          // Et tregt anlegg vi ikke kjenner ennå, senkes bare litt: hvor lang tid det bruker
          // på å hente seg inn, vet vi først når rommet er lært.
          ut.mal = neste.min - 1.5;
          ut.grunn = `${krav.grunn} — senkes bare 1,5 °C til rommet er lært`;
        }
        break;
      }
    }
    return ut;
  }

  /**
   * Den laveste bortetemperaturen rommet rekker å varme seg opp fra til dagtemperaturen
   * innen forvarmingstiden, i det kaldeste været varselet viser. Null når rommet ikke er lært.
   *
   * Jo lavere rommet står mens huset er tomt, jo mindre strøm går med — også med
   * gjenoppvarmingen regnet med. Det som setter grensen, er tiden: rommene varmes samtidig
   * og deler effektbudsjettet, så hvert rom får en margin (BORTE_MARGIN).
   *
   * Rekker ikke rommet opp fra noe lavere — i sterk kulde, eller med en svak ovn — holdes det
   * en halv grad under dagtemperaturen. Før falt det da tilbake til den faste
   * bortetemperaturen, den laveste av alle, i nettopp det været rommet har vanskeligst for å
   * komme tilbake. `svar.rekkerIkke` settes da, så forklaringen kan si hvorfor.
   */
  bortetemp(sone, uteTimer, innst = null, svar = null) {
    const modell = this.planmodell(sone.key);
    if (!modell.laert || !uteTimer || !uteTimer.length) return null;
    // «Laveste bortetemperatur» ligger i husets innstillinger, som kommer inn med konteksten.
    const i = innst || this.i;
    const ute = Math.min(...uteTimer);
    const dag = Number.isFinite(Number(sone.dag)) ? Number(sone.dag) : 21;
    const oppgitt = Number(i.borteMinTemp);
    // Aldri under frostsikring, og aldri over dagtemperaturen. Et tomt felt gir standarden.
    const bunn = Number.isFinite(oppgitt) && i.borteMinTemp !== null && i.borteMinTemp !== '' ? Math.min(Math.max(oppgitt, 5), dag) : 12;
    // Brukerens laveste bortetemperatur ligger på eller over dagtemperaturen: ingenting å velge.
    if (bunn >= dag) return dag;
    const grense = (Number(i.forvarmingMaksTimer) * 60) / BORTE_MARGIN;
    for (let t = bunn; t < dag; t += 0.5) {
      const behov = forvarmingMinutter(modell, t, dag, ute);
      if (behov !== null && behov <= grense) return t;
    }
    if (svar) svar.rekkerIkke = true;
    return Math.max(bunn, dag - 0.5);
  }

  // ------------------------------------------------------------------
  //  Fordeling
  // ------------------------------------------------------------------
  /**
   * Målet som gjelder for rommet nå. Planen regnes på nytt hvert minutt fra temperaturen akkurat
   * da, og målet den gir, vipper fram og tilbake i takt med termostaten (23 → 22,5 → 23 → 22 → 23
   * i løpet av en time). Målet som ble satt, står derfor til det nye har stått en stund: et
   * kvarter når det bare har flyttet seg ett hakk, tre minutter når det har falt mer. Et mål som
   * stiger mer enn ett hakk (forvarming), gjelder med en gang — og det samme gjør alt når timen
   * er ny, kravet er endret, rommet er overstyrt, eller planen kommer eller faller bort.
   */
  _roligMaal(key, ms, maal) {
    const time = Math.floor(ms / TIME_MS);
    // Kravet, om rommet er overstyrt, og om målet kommer fra planen eller fra programmet.
    const nokkel = `${maal.krav}|${maal.overstyrt ? 1 : 0}|${maal.plan ? 'plan' : 'program'}`;
    const r = this.t.malro[key];
    const ny = () => { this.t.malro[key] = { v: maal.mal, time, nokkel }; return maal.mal; };
    if (!r || !Number.isFinite(r.v) || !Number.isFinite(maal.mal)) return ny();
    if (maal.mal === r.v) { delete r.kand; delete r.kandMs; r.time = time; return r.v; }
    if (r.time !== time || r.nokkel !== nokkel || maal.mal > r.v + 0.5 + 1e-9) return ny();
    if (r.kand !== maal.mal) { r.kand = maal.mal; r.kandMs = ms; }
    return ms - r.kandMs >= (maal.mal < r.v - 0.5 - 1e-9 ? MAL_NED_MS : MAL_RO_MS) ? ny() : r.v;
  }

  /**
   * Glattet effekt i et rom (kW). En termostat som holder temperaturen slår ovnen av og på, så
   * øyeblikksverdien sier lite om resten av timen. Mens vi selv holder rommet nede, fryses
   * verdien: da viser den hva rommet tar når det slippes opp igjen.
   */
  _glattTrekk(key, ms, kw, frys) {
    if (kw === null) { delete this.t.trekk[key]; return null; }
    const g = this.t.trekk[key];
    if (!g || !Number.isFinite(g.kw) || !Number.isFinite(g.ms)) { this.t.trekk[key] = { kw: rund(kw, 3), ms }; return kw; }
    if (frys) { g.frosset = true; return g.kw; }
    if (g.frosset) { delete g.frosset; g.ms = ms; return g.kw; }
    const dt = ms - g.ms;
    if (dt <= 0) return g.kw;
    if (dt > 2 * GLATT_TAU_MS) { g.kw = rund(kw, 3); g.ms = ms; return g.kw; }     // for gammel til å bygge på
    g.kw = rund(g.kw + (1 - Math.exp(-dt / GLATT_TAU_MS)) * (kw - g.kw), 3);
    g.ms = ms;
    return g.kw;
  }

  /**
   * Det et senket rom ventes å trekke resten av timen (kW). En senking slår ikke av ovnen: den
   * flytter settpunktet. Står rommet alt under det senkede settpunktet, går ovnen for fullt
   * uansett, og rommet regnes som om det ikke var senket. Ligger det på det senkede settpunktet,
   * holder ovnen det. Først når rommet er varmere enn det, slår termostaten av — og da regnes
   * en liten del av effekten, for rommet kjølner og ovnen kommer igjen.
   *
   * Før ble et senket rom regnet til 30 % i fordelingen og 0 i timens prognose, uansett. Etter
   * et strømbrudd sto alle rom som «senket» mens alle ovnene gikk for fullt, og appen meldte at
   * timen lå an til 3,3 kWh mens den endte på over 8.
   *
   * Uten effektmåling i rommet ligger trekket i husets øvrige forbruk: da gjelder 30 % som før.
   */
  _senketTrekk(last, settpunkt, ms) {
    const umaalt = last.naa_kw === null || last.naa_kw === undefined;
    if (umaalt || last.temp === null || last.temp === undefined || !Number.isFinite(settpunkt)) return last.effekt * 0.3;
    const paa = Number(last.paa_kw) || 0;
    if (last.temp <= settpunkt - BIT_SLAKK_C) return last.effekt;
    if (last.temp < settpunkt + BIT_SLAKK_C) {
      const hold = Math.min(1, Math.max(0, (last.hold_andel ?? 0.5) - (last.mal - settpunkt) * (last.hold_per_grad || 0)));
      return Math.min(last.effekt, Math.max(paa * hold, paa * SENKET_GULV));
    }
    // Termostaten bruker noen minutter på å rette seg etter et nytt settpunkt. Trekker ovnen
    // fortsatt etter det, er det målingen som gjelder.
    const siden = this.t.senketMs[last.key];
    const hattTid = Number.isFinite(siden) && ms - siden >= 4 * MIN_MS;
    return Math.min(last.effekt, hattTid && last.naa_kw > HOLD_MIN_KW ? last.naa_kw : paa * SENKET_GULV);
  }

  /**
   * Én gjennomgang av rommene med `start` kW til fordeling. Endrer ingen tilstand.
   * `tilgjengelig` er det som er igjen (aldri under null etter en senking); `balanse` er det
   * samme uten avkorting, så en time som alt er for full viser hvor mye den er over.
   */
  _fordel(laster, budsjett, start, ms, slakk = 0) {
    const i = this.i;
    let tilgjengelig = start;
    let balanse = start;
    const sammeTime = (da) => Number.isFinite(da) && kal.timestart(da) === kal.timestart(ms);
    const sluttfase = budsjett.minutter_igjen < SLUTT_MIN;
    const ukjent = Boolean(budsjett.ukjent);       // timens forbruk er anslått: ingen slippes opp på et anslag
    // Rom som trekker effekt vi må regne med: de som trenger varme, og de som holder temperaturen
    // med målt effekt. De siste telte før ingen steder, og kunne ikke senkes.
    const teller = (l) => l.trenger || l.effekt > HOLD_MIN_KW;
    const romslig = tilgjengelig - laster.filter(teller).reduce((s, l) => s + l.effekt, 0) > 1.0;
    const intervall = Number(i.gradvisIntervallMin) * 60000;
    const forrige = this.t.senket;
    let frigittNaa = false;
    const plan = [];
    const bruk = (kw) => { tilgjengelig -= kw; balanse -= kw; };
    // Et senket rom trekker fortsatt strøm, og regnes med det det ventes å trekke (se _senketTrekk).
    const senk = (last, p) => {
      const kw = this._senketTrekk(last, p.settpunkt, ms);
      p.trekk_kw = rund(kw, 3);
      balanse -= kw;
      tilgjengelig = Math.max(tilgjengelig - kw, 0);
    };
    // Viktigst først (prio 1), og blant like: det rommet som er lengst unna målet. Rom som alt
    // er varme kommer dermed sist i sin prioritet, og viker først.
    const rangert = [...laster].sort((a, b) => a.prio - b.prio || b.avvik - a.avvik);
    for (const last of rangert) {
      const p = { ...last };
      if (last.pause_til && last.levende && last.styrt) {
        const d = kal.osloDeler(last.pause_til);
        Object.assign(p, { handling: 'pause', settpunkt: Number(i.vinduTemp) || 7, forklaring: `Varmen er pauset fra en Flow til kl. ${klokke(d.time * 60 + d.minutt)}` });
      } else if (last.lufter && last.levende && last.styrt) {
        Object.assign(p, { handling: 'lufting', settpunkt: Number(i.vinduTemp) || 7, forklaring: 'Vindu eller dør står åpen — varmen pauses til det lukkes' });
      } else if (!last.levende) {
        // Det ovnen trekker teller i timen selv om vi ikke får styrt den.
        bruk(last.effekt);
        Object.assign(p, { handling: 'utilgjengelig', settpunkt: null, forklaring: 'Termostaten svarer ikke — rører den ikke' });
      } else if (!last.styrt) {
        bruk(last.effekt);
        Object.assign(p, { handling: 'manuell', settpunkt: null, forklaring: 'Rommet styres manuelt' });
      } else if (!teller(last)) {
        Object.assign(p, { handling: 'normal', settpunkt: last.mal, forklaring: `${last.grunn}. Rommet er på måltemperatur` });
      } else if (tilgjengelig >= last.effekt || last.prio === 1) {
        const varSenket = Object.prototype.hasOwnProperty.call(forrige, last.key);
        const maaVente = frigittNaa || (this.t.sist_frigitt && ms - this.t.sist_frigitt < intervall);
        // Ro: et rom som nettopp er senket, blir stående noen minutter, og ingen slippes opp helt
        // på slutten av timen (da er det den nye timen som avgjør). Ved timeskiftet gjelder
        // ingen av delene: da er budsjettet nytt.
        const siden = this.t.senketMs[last.key];
        const forTidlig = varSenket && sammeTime(siden) && ms - siden < SENKET_MIN_MS;
        const holdes = varSenket && last.prio !== 1 && (forTidlig || sluttfase || ukjent);
        if (holdes || (varSenket && last.prio !== 1 && !romslig && maaVente)) {
          // Gradvis gjenoppvarming: senkede rom slippes ett om gangen, så ikke alle ovnene slår inn samtidig.
          const trinn = forrige[last.key] || 0.5;
          const hvorfor = !holdes ? 'Venter på tur i gjenoppvarmingen' : ukjent ? 'Timens forbruk er usikkert — slippes opp når strømmåleren gir tall igjen'
            : sluttfase ? 'Timen er snart over — slippes opp i neste time' : 'Nettopp senket — står litt før varmen slippes opp igjen';
          Object.assign(p, { handling: 'senket', settpunkt: halv(last.mal - trinn), senket: trinn, venter: true, forklaring: `${hvorfor} (${trinn.toFixed(1)} °C under mål)` });
          senk(last, p);
        } else {
          if (varSenket && !romslig) frigittNaa = true;
          bruk(last.effekt);
          const tekst = last.trenger ? last.grunn : `${last.grunn}. Rommet er på måltemperatur`;
          Object.assign(p, { handling: 'normal', settpunkt: last.mal, tildelt: true, forklaring: tekst + (varSenket ? ' — varmen er tilbake' : '') });
        }
      } else if (!Object.prototype.hasOwnProperty.call(forrige, last.key) && sammeTime(this.t.frigittMs[last.key])
        && ms - this.t.frigittMs[last.key] < FRIGITT_MIN_MS && tilgjengelig + slakk >= last.effekt) {
        // Rommet er nettopp sluppet opp, og mangler bare litt: da tas det av reserven noen
        // minutter heller enn at rommet senkes igjen med en gang. Mangler det mer, senkes det.
        bruk(last.effekt);
        Object.assign(p, { handling: 'normal', settpunkt: last.mal, tildelt: true, forklaring: `${last.trenger ? last.grunn : `${last.grunn}. Rommet er på måltemperatur`} — varmen er nettopp sluppet opp` });
      } else {
        const maks = TREGE.has(last.type) ? i.shedGulvMaks : last.type === 'varmepumpe' ? Math.min(i.shedPanelMaks, 1) : i.shedPanelMaks;
        const mangel = last.effekt - Math.max(tilgjengelig, 0);
        let trinn = Math.min(maks, halv(Math.max(0.5, (mangel / Math.max(last.effekt, 0.1)) * maks)));
        // En senking som ikke får termostaten til å slå av, sparer ingenting. Rommet senkes
        // derfor så dypt at settpunktet kommer under romtemperaturen, når det er innenfor det
        // rommet kan senkes. Er det ikke det — rommet er alt kaldere enn det skal senkes til —
        // senkes det så dypt det kan, og ovnen varmer det opp dit.
        if (Number.isFinite(last.temp)) trinn = Math.min(maks, Math.max(trinn, Math.ceil((last.mal - last.temp + 0.5) * 2) / 2));
        // Mens rommet står senket, senkes det bare dypere — ikke opp og ned etter hvor mye som
        // mangler akkurat nå. Ved timeskiftet regnes dybden på nytt.
        if (Object.prototype.hasOwnProperty.call(forrige, last.key) && sammeTime(this.t.senketMs[last.key])) trinn = Math.min(maks, Math.max(trinn, forrige[last.key] || 0.5));
        const hvorfor = last.trenger ? '' : 'rommet er varmt, og ';
        Object.assign(p, { handling: 'senket', settpunkt: halv(last.mal - trinn), senket: trinn, forklaring: `Senket ${trinn.toFixed(1)} °C — ${hvorfor}timen har ${Math.max(budsjett.igjen, 0).toFixed(2)} kWh igjen av ${budsjett.grense.toFixed(2)}` });
        senk(last, p);
      }
      plan.push(p);
    }
    // Går det ikke opp — rom lenger ned trekker mer enn det var igjen til dem, fordi de alt er
    // så kalde at de ikke kan senkes mer — viker også rom lenger opp som alt har det de skal ha
    // (romtemperaturen er på kravet eller over), de minst viktige først. Før fikk et viktig rom
    // forvarmes over kravet sitt mens timen lå an til å gå over, bare fordi det selv fikk plass
    // da turen kom til det. Rom som er under kravet sitt, røres ikke: komfort går foran grensen.
    // Det gjelder først når timen ligger an til å gå over selv med reserven brukt.
    if (balanse + slakk < 0) {
      const harSitt = (q) => Number.isFinite(q.temp) && Number.isFinite(q.krav) && q.temp >= q.krav;
      const kandidater = plan.filter((q) => q.tildelt && q.prio !== 1 && harSitt(q)).sort((x, y) => y.prio - x.prio || x.avvik - y.avvik);
      for (const q of kandidater) {
        if (balanse + slakk >= 0) break;
        const maks = TREGE.has(q.type) ? i.shedGulvMaks : q.type === 'varmepumpe' ? Math.min(i.shedPanelMaks, 1) : i.shedPanelMaks;
        let trinn = Math.min(maks, Math.max(0.5, Math.ceil((q.mal - q.temp + 0.5) * 2) / 2));
        if (Object.prototype.hasOwnProperty.call(forrige, q.key) && sammeTime(this.t.senketMs[q.key])) trinn = Math.min(maks, Math.max(trinn, forrige[q.key] || 0.5));
        const settpunkt = halv(q.mal - trinn);
        const kw = this._senketTrekk(q, settpunkt, ms);
        // Et rom der ovnen går uansett, sparer ingenting på å senkes.
        if (q.effekt - kw < 0.05) continue;
        Object.assign(q, { handling: 'senket', settpunkt, senket: trinn, tildelt: false, trekk_kw: rund(kw, 3),
          forklaring: `Senket ${trinn.toFixed(1)} °C — rommet har det det skal ha, og timen har ${Math.max(budsjett.igjen, 0).toFixed(2)} kWh igjen av ${budsjett.grense.toFixed(2)}` });
        balanse += q.effekt - kw;
        tilgjengelig += q.effekt - kw;
      }
    }
    return { plan, tilgjengelig, balanse, frigitt: frigittNaa };
  }

  /**
   * Bilen er under minstenivået og går foran varmen, men laveste ladetrinn fikk ikke plass:
   * senk flere rom — lavest prioritet først, og blant like det varmeste — til det gjør det.
   * Returnerer en ny fordeling; `balanse` er fortsatt under null når det ikke lot seg gjøre.
   */
  _senkForBilen(svar, ms) {
    const i = this.i;
    let { balanse, tilgjengelig } = svar;
    const plan = svar.plan.map((p) => ({ ...p }));
    const kandidater = plan.filter((p) => p.tildelt && p.prio !== 1).sort((a, b) => b.prio - a.prio || a.avvik - b.avvik);
    for (const p of kandidater) {
      if (balanse >= 0) break;
      const maks = TREGE.has(p.type) ? i.shedGulvMaks : p.type === 'varmepumpe' ? Math.min(i.shedPanelMaks, 1) : i.shedPanelMaks;
      const mangel = Math.min(p.effekt, -balanse);
      const trinn = Math.min(maks, halv(Math.max(0.5, (mangel / Math.max(p.effekt, 0.1)) * maks)));
      Object.assign(p, { handling: 'senket', settpunkt: halv(p.mal - trinn), senket: trinn, tildelt: false, for_bilen: true, forklaring: `Senket ${trinn.toFixed(1)} °C — elbilen er under minstenivået og går foran varmen` });
      const kw = this._senketTrekk(p, p.settpunkt, ms);
      p.trekk_kw = rund(kw, 3);
      balanse += p.effekt - kw;
      tilgjengelig += p.effekt - kw;
    }
    return { ...svar, plan, balanse, tilgjengelig };
  }

  /**
   * Fordel tillatt effekt på rommene etter prioritet.
   *
   * `reservertKw` er holdt av til annet (bereder, laster fra Flow). `forrangKw` er plassen til
   * laveste ladetrinn når bilen er under minstenivået: den holdes av foran varmen bare når
   * bilen faktisk får ladet med den. Rekker det ikke selv med all varme senket, senkes ingen
   * rom for bilens skyld.
   *
   * Det gjelder også når bilen kan lade en del av timen (Lading, `delAvTimen`): da tar den det
   * som blir til overs, men varmen viker ikke for det. Det ble prøvd og forkastet: termostater
   * som står senket time etter time, frigjør bare noen prosent av varmen (rommet finner seg en
   * ny, lavere temperatur og trekker nesten det samme), mens rommene ble kaldere og motoren
   * ikke lenger hadde noe å senke når en time ble trang (simulert: to timer over grensen på
   * tre døgn, mot ingen uten).
   *
   * Returnerer {plan, ledig, balanse, forrang_kw}.
   */
  fordel(laster, budsjett, prognoseKw, ms, reservertKw = 0, forrangKw = 0) {
    const i = this.i;
    // Reserven følger hvor godt forbruksprognosen pleier å treffe: uforutsigbart hus, større reserve.
    const reserve = this.profil.reserve(Number(i.reserveUregulertKw), ms);
    const start = budsjett.tillatt_kw - prognoseKw - reserve - reservertKw;
    let holdtAv = forrangKw > 0 ? forrangKw : 0;
    let svar = this._fordel(laster, budsjett, start - holdtAv, ms, reserve);
    if (holdtAv > 0 && svar.balanse < 0) {
      const flere = this._senkForBilen(svar, ms);
      if (flere.balanse >= 0) svar = flere;
      else { holdtAv = 0; svar = this._fordel(laster, budsjett, start, ms, reserve); }
    }
    // Rom som står senket fordi plassen er holdt av til bilen, skal si det: uten bilen hadde
    // de fått varme, og «timen har lite igjen» er da ikke hele forklaringen.
    if (holdtAv > 0 && svar.plan.some((p) => p.handling === 'senket')) {
      const uten = new Map(this._fordel(laster, budsjett, start, ms, reserve).plan.map((p) => [p.key, p.handling]));
      svar = { ...svar, plan: svar.plan.map((p) => (p.handling === 'senket' && !p.venter && !p.for_bilen && uten.get(p.key) === 'normal'
        ? { ...p, for_bilen: true, forklaring: `Senket ${(p.senket || 0.5).toFixed(1)} °C — elbilen er under minstenivået og går foran varmen` } : p)) };
    }
    if (svar.frigitt) this.t.sist_frigitt = ms;
    // Når ble hvert rom senket, og når ble det sluppet opp? Fordelingen holder ro etter det.
    const foer = this.t.senket;
    const naaSenket = Object.fromEntries(svar.plan.filter((p) => p.handling === 'senket').map((p) => [p.key, p.senket || 0.5]));
    const fantes = (o, k) => Object.prototype.hasOwnProperty.call(o, k);
    for (const p of svar.plan) {
      if (fantes(naaSenket, p.key)) { if (!fantes(foer, p.key)) this.t.senketMs[p.key] = ms; } else {
        if (fantes(foer, p.key) && p.handling === 'normal') this.t.frigittMs[p.key] = ms;
        delete this.t.senketMs[p.key];
      }
    }
    for (const lager of [this.t.senketMs, this.t.frigittMs]) for (const k of Object.keys(lager)) if (!svar.plan.some((p) => p.key === k)) delete lager[k];
    this.t.senket = naaSenket;
    return { plan: svar.plan, ledig: rund(svar.tilgjengelig), balanse: rund(svar.balanse), forrang_kw: holdtAv };
  }

  // ------------------------------------------------------------------
  //  Hovedløkke
  // ------------------------------------------------------------------
  /**
   * @param {object} inn
   * @param {number} inn.ms
   * @param {object} inn.kalk Stromkalkulator (for trinngrense og pris), kan være null
   * @param {object} inn.spot Spotpriser
   * @param {object} inn.vaer Vaer
   * @param {number|null} inn.uteMaalt målt utetemperatur nå
   * @param {number|null} inn.totalW husets effekt nå
   * @param {number|null} inn.timeKwh forbrukt denne timen
   * @param {object} inn.maalinger {key: {temp, settpunkt, effektW, levende}}
   * @param {object} inn.kontekst fra Hus.kontekst(): bortemodus, hjemkomst og personer
   * @param {number} inn.reservertKw effekt som er holdt av til annet motoren kjenner (berederen)
   * @param {number} inn.annetStyrtW effekt motoren kjenner, men som ikke er romvarme (bereder, håndklevarmer)
   * @param {number} inn.forrangKw plassen til laveste ladetrinn når bilen er under minstenivået (se fordel)
   * @param {boolean} inn.rentAnnet alt annet appen styrer (berederen) har effektmåling og er trukket fra i annetStyrtW
   * @param {object|null} inn.forrigeMaaned forrige måneds oppgjør fra kalkulatoren: {maaned, snitt_topp_kw, kapasitetstrinn, kapasitetsledd}
   */
  tick(inn) {
    const { ms, kalk, spot, vaer } = inn;
    const i = this.i;
    const soner = this.soner();
    const totalKw = Number.isFinite(inn.totalW) ? inn.totalW / 1000 : null;
    const avviksliste = [];
    const hendelser = [];
    // Målingene valideres før de brukes til noe: det som ikke kan stemme, er ikke en måling.
    // Utetemperatur og vind fra egne målere her, ovnenes effekt rett under, romtemperaturen lenger ned.
    const uteInn = this._utetemp(ms, inn.uteMaalt, vaer, avviksliste, hendelser);
    const uteMaalt = uteInn.temp;
    const ute = uteMaalt !== null ? uteMaalt : (vaer ? vaer.tempVed(ms) : null);
    const antallTimer = Number(i.planTimer) || 36;
    // Egen utemåler mot varselet: det den pleier å avvike med på hver tid av døgnet, læres og
    // brukes i temperaturene planen regner med framover.
    const varsletNaa = vaer ? vaer.tempVed(ms) : null;
    if (uteMaalt !== null && varsletNaa !== null && !vaer.utdatert(ms)) this.varselavvik.laer(ms, uteMaalt, varsletNaa);
    // Uten måling og uten varsel for tiden nå finnes det ingen utetemperatur. Da lages det ingen
    // rekke av antatte tall (før: 0 °C time for time): planen for lærte rom hviler, rommene
    // følger programmet, og det sies fra (se avviket «ute_mangler» under).
    const uteTimer = vaer && ute !== null ? vaer.timer(ms, antallTimer, ute, ute, uteMaalt !== null ? this.varselavvik : null) : null;
    // Vind og sol: nå (til læringen) og time for time framover (til planen).
    const sted = inn.sted || {};
    const vindMaalt = this._vind(ms, inn.vindMaalt, avviksliste, hendelser);
    const vindNaa = vindMaalt ?? (vaer ? vaer.feltVed(ms, 'vind') : null) ?? 0;
    const solNaa = solmot(ms, sted.lat, sted.lon, vaer ? vaer.feltVed(ms, 'sky') : null);
    const start = kal.timestart(ms);
    const forhold = vaer ? vaer.vindOgSky(ms, antallTimer, vindMaalt).map((f, h) => ({
      vind: f.vind, sol: solmot(start + (h + 0.5) * TIME_MS, sted.lat, sted.lon, f.sky),
    })) : null;

    // Det motoren styrer, og resten
    const maalinger = {};
    let styrtW = 0;
    for (const s of soner) {
      const m = { ...((inn.maalinger || {})[s.key] || {}) };
      if ('effektW' in m) m.effektW = this._ovnseffekt(s, ms, m.effektW, avviksliste, hendelser);
      maalinger[s.key] = m;
      if (Number.isFinite(m.effektW) && m.effektW > 0) styrtW += m.effektW;
    }
    const annetStyrtW = Number.isFinite(inn.annetStyrtW) ? inn.annetStyrtW : 0;
    const reservertKw = Number.isFinite(inn.reservertKw) ? inn.reservertKw : 0;
    const forrangKw = Number.isFinite(inn.forrangKw) ? Math.max(0, inn.forrangKw) : 0;
    const kontekst = inn.kontekst || {};
    const uregulertKw = totalKw === null ? null : Math.max(totalKw - (styrtW + annetStyrtW) / 1000, 0);
    // Forbruksprognosen ser lasten hvert tick: den lærer mønsteret av femminutters snitt, og
    // sjekker ved timeslutt hvor godt den traff.
    if (uregulertKw !== null) this.profil.observer(ms, uregulertKw);
    if (uregulertKw !== null && (!this.t.sist_profil_ms || ms - this.t.sist_profil_ms >= 5 * 60000)) {
      if (inn.vaner) inn.vaner.last(ms, uregulertKw);
      this.t.sist_profil_ms = ms;
    }
    // Snittet for resten av timen: det er timens kWh som teller for kapasitetsleddet.
    // Det timen har brukt, slik måleren viser det — når det kan stemme, og måleren lever.
    const taus = Boolean(inn.maalerTaus);
    const kjent = this.t.maaler && Number.isFinite(this.t.maaler.ms) ? this.t.maaler : null;
    const prognose = this.profil.prognose(ms, uregulertKw ?? (kjent && Number.isFinite(kjent.uregulert) ? kjent.uregulert : 0.5));
    const timen = kal.timestart(ms);
    let timeKwh = inn.timeKwh;
    let ukjent = null;
    // Mer enn noe hus kan trekke siden timen begynte: det er ikke forbruk, og brukes ikke.
    if (Number.isFinite(timeKwh) && timeKwh > 2 + 150 * ((ms - timen) / TIME_MS)) { timeKwh = null; ukjent = 'tallet fra strømmåleren kan ikke stemme'; }
    if (taus) {
      // Måleren har falt ut. Det den sist viste, står stille mens huset bruker strøm: timen
      // regnes derfor videre med det huset trakk sist — eller det som ventes nå, om det er mer.
      const fra = kjent && kjent.ms > timen ? kjent.ms : timen;
      const base = kjent && kjent.ms > timen && Number.isFinite(kjent.timeKwh) ? kjent.timeKwh : 0;
      const antatt = Math.max(kjent && Number.isFinite(kjent.kw) ? kjent.kw : 0, prognose + (styrtW + annetStyrtW) / 1000);
      timeKwh = base + (antatt * Math.max(0, ms - fra)) / TIME_MS;
      ukjent = 'strømmåleren svarer ikke';
    } else if (totalKw !== null) {
      this.t.maaler = { ms, kw: Math.max(0, totalKw), uregulert: uregulertKw, timeKwh: Number.isFinite(timeKwh) ? timeKwh : null };
    }
    const budsjett = this.budsjett(ms, kalk, timeKwh, totalKw);
    if (ukjent) { budsjett.usikker = true; budsjett.ukjent = ukjent; }
    if (i.aktiv && soner.length && ukjent) {
      this._avvik(avviksliste, hendelser, ms, {
        id: 'time_ukjent', grad: 'varsel', tittel: 'Timens forbruk er usikkert',
        tekst: `Det ${taus ? 'kommer ikke tall fra strømmåleren' : 'som kommer fra strømmåleren, kan ikke stemme'}. Timens forbruk er anslått fra det huset trakk sist, og rom som er senket, slippes ikke opp igjen før forbruket er kjent. Sjekk måleren under «Strøm».`,
      }, 10);
      this.t.avvik.time_ukjent.over = 'Strømmåleren gir tall igjen. Timens forbruk er kjent.';
    }
    const styrer = Boolean(i.aktiv) && !i.skygge;
    const nominellAlle = soner.reduce((sum, x) => sum + (Number(x.nominell) || 1), 0);

    // Varmen fra resten av huset: snittet av de andre rommene nå (til læringen), og et forsiktig
    // anslag framover (til planen) — de andre rommene holder minst kravet sitt, og neppe mer enn nå.
    // Romtemperaturene valideres før de brukes til noe (se _romtemp). En føler som står stille
    // (varslet i forrige tick), regnes heller ikke med i varmen fra naborommene.
    const tempInn = {};
    for (const s of soner) tempInn[s.key] = this._romtemp(s, ms, maalinger[s.key], avviksliste, hendelser);
    const staarFast = (key) => Boolean(this.t.staar[key] && this.t.staar[key].varslet);
    // Rom som ikke finnes lenger, tar ikke med seg tilstand videre.
    for (const lager of [this.t.romtemp, this.t.staar]) for (const key of Object.keys(lager)) if (!(key in tempInn)) delete lager[key];
    const romtemp = {};
    for (const s of soner) { const t = tempInn[s.key].temp; if (Number.isFinite(t) && !staarFast(s.key)) romtemp[s.key] = t; }
    const snitt = (a) => (a.length ? a.reduce((x, y) => x + y, 0) / a.length : null);
    const naboNaa = (key) => snitt(Object.entries(romtemp).filter(([k]) => k !== key).map(([, t]) => t));
    const husinnst = { ...i, ...(kontekst.husinnst || {}) };
    const kravTimer = {};
    for (const s of soner) {
      if (!(s.key in romtemp)) continue;
      const o = this._overstyring(s.key, ms);
      kravTimer[s.key] = Array.from({ length: antallTimer }, (_, h) => Math.min(romtemp[s.key], this.krav(s, start + (h + 1) * TIME_MS, husinnst, o, kontekst).min + 0.5));
    }
    const naboTimer = (key) => {
      const andre = Object.keys(kravTimer).filter((k) => k !== key);
      if (!andre.length) return null;
      return Array.from({ length: antallTimer }, (_, h) => (h === 0 ? naboNaa(key) : snitt(andre.map((k) => kravTimer[k][h]))));
    };

    const laster = [];
    const spareRom = [];
    const datoNaa = kal.osloDato(ms);
    let omregnetNaa = false;
    let spart = 0;
    for (const s of soner) {
      const m = { settpunkt: null, effektW: null, levende: false, aapen: null, ...maalinger[s.key], temp: tempInn[s.key].temp };
      const lest = tempInn[s.key].lest;
      let utenTemp = tempInn[s.key].hvorfor;       // hvorfor det føleren viser ikke brukes (null når det brukes)
      const raa = this.modeller.modell(s.key);
      const effektKw = raa.pmaks || Number(s.nominell) || 1;

      // Åpent vindu eller dør mot ute: varmen pauses etter noen minutter.
      // Sensoren vet selv når den ble åpnet. Det brukes, så en sensor som har stått som åpen i
      // timevis (henger, eller nettopp lagt til rommet) ikke først slår av varmen i halvannen time.
      if (m.aapen) {
        const siden = Number.isFinite(m.aapenSiden) && m.aapenSiden < ms ? m.aapenSiden : ms;
        if (!this.t.aapent[s.key] || siden < this.t.aapent[s.key]) this.t.aapent[s.key] = siden;
      } else delete this.t.aapent[s.key];
      const aapenMin = this.t.aapent[s.key] ? (ms - this.t.aapent[s.key]) / MIN_MS : 0;
      // En sensor som henger på «åpen» skal ikke få la rommet stå kaldt: etter en stund varmes det igjen.
      let lufter = aapenMin >= Number(i.vinduPauseMin) && aapenMin < Number(i.vinduMaksMin);
      // Rom uten sensor: faller temperaturen brått, står trolig et vindu eller en ytterdør åpen.
      const antattLufting = i.luftingUtenSensor !== false && m.aapen === null && this._braattFall(s, ms, m, hendelser, ute === null || m.temp === null ? 0 : Math.max(0, raa.k * (m.temp - ute)), raa.foler);
      if (antattLufting) lufter = true;
      const pause = this._pause(s.key, ms);
      if (pause) lufter = true;
      const sensorHenger = aapenMin >= Number(i.vinduMaksMin);

      // Læring. Pådraget kommer fra effektmålingen; uten den fra termostaten når den tydelig
      // varmer eller tydelig står (nær settpunktet vet vi ikke, og lærer ingenting).
      let u = null;
      if (Number.isFinite(m.effektW)) u = Math.max(0, m.effektW) / 1000 / effektKw;
      else if (Number.isFinite(m.settpunkt) && m.temp !== null) u = m.settpunkt - m.temp >= 0.6 ? 1 : m.settpunkt - m.temp <= -0.6 ? 0 : null;
      // Står føleren stille mens rommet skulle ha endret seg? Da brukes ikke målingen (varsel),
      // eller læringen hviler (mulig avvik). Se _folerStaar.
      const staar = this._folerStaar(s, ms, m, { u, ute, modell: raa, forhold: { vind: vindNaa, sol: solNaa, nabo: naboNaa(s.key) } }, avviksliste, hendelser);
      if (this.t.staar[s.key]) this.t.staar[s.key].varslet = Boolean(staar && !staar.brukes);
      if (staar && !staar.brukes) { m.temp = null; utenTemp = staar.hvorfor; }
      const laeres = !staar || staar.laeres;
      // Til diagnosen: hvor mye av tiden vet vi hva ovnen gjør? Telles per døgn.
      {
        const dag = Math.floor(ms / 86400000);
        let dg = this.t.diag[s.key];
        if (!dg || dg.dag !== dag) dg = this.t.diag[s.key] = { dag, i: { maalt: 0, varmer: 0, staar: 0, ukjent: 0, uten_temp: 0 }, forrige: dg && dg.dag === dag - 1 ? dg.i : null };
        const hva = m.temp === null || ute === null ? 'uten_temp' : Number.isFinite(m.effektW) ? 'maalt' : u === null ? 'ukjent' : u > 0 ? 'varmer' : 'staar';
        dg.i[hva] = (dg.i[hva] || 0) + 1;
      }
      // Leses temperaturen fra en annen føler enn sist (nytt valg, eller en termostat falt ut av
      // snittet), er spranget ikke noe rommet gjorde: målevinduet starter på nytt.
      if (m.tempKilde && this.t.tempKilde[s.key] && this.t.tempKilde[s.key] !== m.tempKilde) { this.modeller.brytVindu(s.key); delete this.t.fall[s.key]; }
      // Mens det luftes uten sensor, læres ingenting: fallet sier ikke noe om rommet.
      if (antattLufting) this.modeller.brytVindu(s.key);
      if (m.tempKilde) this.t.tempKilde[s.key] = m.tempKilde;
      // Én gang i døgnet, om natta, regnes rommet på nytt fra de lagrede vinduene — ett rom per
      // minutt, så det aldri blir tungt.
      if (this.historikk && !omregnetNaa && this.t.omregnet[s.key] !== datoNaa && kal.osloDeler(ms).time >= 3) {
        this.t.omregnet[s.key] = datoNaa;
        omregnetNaa = true;
        const svar = this.modeller.regnOm(s.key, ms);
        if (svar && !svar.avvist) {
          const etter = this.modeller.modell(s.key);
          hendelser.push({ type: 'omregnet', rom: s.key, tekst: `${s.navn || s.key}: regnet på nytt fra ${svar.rader} målevinduer over ${Math.round(svar.dogn)} døgn. Treffer ${svar.feil3.toFixed(2).replace('.', ',')} °C tre timer fram${svar.ledd.length ? `, med ${svar.ledd.map((id) => LEDDNAVN[id] || id).join(', ')}` : ''}${etter.laert ? '' : ' — fortsatt ikke nok til å planlegge etter'}.` });
        }
      }
      // Sparerapporten: det ovnen bruker nå, mot å holde komforttemperaturen i dette været.
      // Referansen er det samme huset uten styring. Sola regnes derfor fullt ut (den forsiktige
      // andelen planen bruker, ville ført solvarmen som sparing), og naborommene som styres står
      // på sin dagtemperatur — ikke der styringen har senket dem til, for da ble senkingen i ett
      // rom regnet som sparing i naborommet også.
      if (raa.laert && Number.isFinite(m.effektW) && ute !== null && s.styrt !== false) {
        const naboRef = snitt(soner.filter((x) => x.key !== s.key && x.key in romtemp).map((x) => (x.styrt === false ? romtemp[x.key] : Number(x.dag) || 21)));
        const v = this.modeller.vilkaar(raa, { vind: vindNaa, sol: solNaa, nabo: naboRef, ute, ms });
        spareRom.push({ faktiskKw: m.effektW / 1000, refKw: Math.min(1, holdepaadrag(Number(s.dag) || 21, ute, raa, v)) * effektKw });
      }
      // En termostat som ikke svarer, gir ikke målinger: det som måtte stå der, er det den sist
      // meldte. Rommet endrer seg mens tallene står stille, så det læres ingenting av dem — og
      // målevinduet brytes, så tiden uten svar ikke regnes inn når termostaten er tilbake.
      // Det samme gjelder en måling som ikke kan brukes (urimelig verdi, sprang, føler som står).
      if (!m.levende || !laeres || utenTemp) this.modeller.brytVindu(s.key);
      else if (ute !== null && m.temp !== null && !antattLufting) {
        const foer = raa.omlaeringer;
        // Settpunktet følger med: mens pådraget er ukjent, er det det eneste som sier om ovnen
        // trolig står på eller av (varmen i et gulv forsvinner ikke av at vi ikke ser den).
        this.modeller.observer(s.key, { ms, temp: m.temp, ute, u, vind: vindNaa, sol: solNaa, aapen: Boolean(m.aapen) && !sensorHenger, nabo: naboNaa(s.key), effektKw: Number.isFinite(m.effektW) ? m.effektW / 1000 : null, settpunkt: Number.isFinite(m.settpunkt) ? m.settpunkt : null });
        if (this.modeller.modell(s.key).omlaeringer > foer) hendelser.push({ type: 'laerer_om', rom: s.key, tekst: `${s.navn || s.key}: modellen har bommet mer enn den pleier i et halvt døgn. Rommet har endret seg, og er lært på nytt.` });
      }

      // Har du skrudd på termostaten selv? Verdien den melder har stått stille, og endrer seg
      // uten at vi har bedt om det.
      const sp = this.t.sp[s.key] || { onsket: null, onsketMs: 0, forrige: null, sett: null, settMs: 0 };
      this.t.sp[s.key] = sp;
      if (Number.isFinite(m.settpunkt) && !this.synket.has(s.key)) {
        // Første måling etter oppstart: tilstanden kan være minutter gammel (den lagres ikke
        // hvert minutt), så det termostaten står på nå er utgangspunktet — ikke en justering.
        this.synket.add(s.key);
        sp.sett = m.settpunkt;
        sp.settMs = ms;
        // En endring som ventet på å bli avgjort før omstarten, er for gammel til å dømmes nå.
        delete sp.uavklart;
      }
      // Rommets settpunkt leses fra én termostat. Er det en annen enn sist — den første falt ut,
      // eller en annen i rommet ble skrudd på — er forskjellen mellom de to ikke en endring noen
      // har gjort. (Før: sto den andre ovnen i rommet på 35 °C og den første falt ut et minutt,
      // het det «du satte 35 °C», og 35 ble skrevet til alle ovnene i rommet.) Det teller som en
      // endring bare når den nye kilden selv nettopp er endret, fra det appen hadde bedt om.
      // Det samme gjelder en termostat som nettopp er kommet tilbake etter å ha vært borte: det
      // den viser de første minuttene, er skyen som henter seg inn, ikke deg.
      if (Number.isFinite(m.settpunkt) && m.settKilde !== undefined) {
        const byttet = sp.kilde !== undefined && sp.kilde !== null && m.settKilde !== sp.kilde;
        const hakk = Math.max(0.5, Number(m.steg) || 0.5);
        const bedtOm = sp.onsket === null ? null : Math.min(Number.isFinite(m.maks) ? m.maks : 35, Math.max(Number.isFinite(m.min) ? m.min : 5, sp.onsket));
        const selvEndret = byttet && !m.settTilbake && Number.isFinite(m.settFra) && m.settFra !== m.settpunkt
          && bedtOm !== null && Math.abs(m.settFra - bedtOm) < hakk + (hakk > 0.5 ? 0.01 : 0);
        if (selvEndret) sp.sett = m.settFra;
        else if (byttet || m.settTilbake) { sp.sett = m.settpunkt; sp.settMs = ms; delete sp.uavklart; }
        sp.kilde = m.settKilde;
      }
      const skiftet = Number.isFinite(m.settpunkt) && m.settpunkt !== sp.sett;
      // En endring vi ikke kunne avgjøre da den kom (se under), avgjøres når den har stått i tre minutter.
      // Skrur du flere hakk etter hverandre, er det én endring: den regnes fra der termostaten sto først.
      const ventet = sp.uavklart || null;
      if (ventet && (skiftet || !Number.isFinite(m.settpunkt) || !m.levende)) delete sp.uavklart;
      const moden = Boolean(sp.uavklart) && ms - sp.uavklart.ms >= 3 * MIN_MS;
      if (skiftet || moden) {
        // Verdien før endringen: det termostaten sto på.
        const fra = ventet ? ventet.fra : sp.sett;
        const stabil = moden || (sp.sett !== null && ms - sp.settMs >= 3 * MIN_MS);
        const vaartSkifte = !moden && ms - sp.onsketMs < 3 * MIN_MS;
        // En termostat som bare tar hele grader melder 22 når vi ba om 21,5: det er ikke en
        // justering. Det er heller ikke en treg termostat som først nå melder det vi ba om sist.
        const slakk = Math.max(0.5, Number(m.steg) || 0.5);
        // Det vi ba om klemmes til termostatens egne grenser før det skrives (en varmepumpe går ikke under 16 °C).
        const klemt = (verdi) => Math.min(Number.isFinite(m.maks) ? m.maks : 35, Math.max(Number.isFinite(m.min) ? m.min : 5, verdi));
        const vaart = (verdi) => verdi !== null && verdi !== undefined && Math.abs(m.settpunkt - klemt(verdi)) < slakk + (slakk > 0.5 ? 0.01 : 0);
        // «Treg» gjelder bare til termostaten har bekreftet det vi sist ba om; etter det er en
        // endring tilbake til en eldre verdi noe du har gjort.
        const treg = !sp.bekreftet && vaart(sp.forrige) && ms - sp.onsketMs < 30 * MIN_MS;
        if (vaart(sp.onsket)) sp.bekreftet = true;
        // Mange termostater (særlig de som går via produsentens sky eller har eget ukeprogram)
        // faller tilbake til en verdi de har hatt før. Det er ikke deg: en verdi vi selv har
        // bedt om det siste døgnet regnes som et tilbakefall, og rettes opp igjen.
        const tilbakefall = (sp.historikk || []).some((h) => ms - h.ms < 36 * TIME_MS && vaart(h.v));
        const ikkeVaar = styrer && s.styrt !== false && m.levende && sp.onsket !== null && fra !== null
          && Math.abs(m.settpunkt - fra) >= 0.5 && !vaart(sp.onsket) && !treg;
        const endret = ikkeVaar && stabil && !vaartSkifte;
        // Kom endringen rett etter at vi selv skrev, eller rett etter en annen endring, kunne den
        // før ikke kjennes igjen — og ble stille skrevet over ti minutter senere. Sto termostaten
        // på det vi ba om like før (den var i takt med oss, og så endret noen den), huskes
        // endringen, og avgjøres når den har stått i tre minutter. En termostat som svarer med noe
        // annet enn vi ba om (klemmer, avviser), har aldri vært i takt, og regnes ikke som deg.
        const iTakt = Boolean(ventet) || (fra !== null && Math.abs(fra - klemt(sp.onsket)) < slakk + (slakk > 0.5 ? 0.01 : 0));
        if (skiftet && ikkeVaar && !endret && iTakt) sp.uavklart = { v: m.settpunkt, fra, ms };
        else delete sp.uavklart;
        if (endret && tilbakefall) {
          sp.tilbakefall = (sp.tilbakefall || 0) + 1;
          if (!sp.tilbakefallMs || ms - sp.tilbakefallMs > 6 * TIME_MS) {
            sp.tilbakefallMs = ms;
            hendelser.push({ type: 'tilbakefall', rom: s.key, tekst: `${s.navn || s.key}: termostaten gikk tilbake til ${m.settpunkt} °C av seg selv. Setter ${sp.onsket} °C igjen. Skjer det ofte, har termostaten trolig et eget program som bør slås av.` });
          }
        } else if (endret && i.holdManuelle !== false && (m.settpunkt < MANUELL_LAVEST || m.settpunkt > Math.max(MANUELL_HOYEST, Number(s.dag) || 0, Number(s.natt) || 0))) {
          // Utenfor det et rom holdes på: verdien tas ikke i bruk, og appen setter sin egen igjen.
          if (!sp.avvistMs || ms - sp.avvistMs > 6 * TIME_MS) {
            sp.avvistMs = ms;
            const tak = Math.max(MANUELL_HOYEST, Number(s.dag) || 0, Number(s.natt) || 0);
            hendelser.push({ type: 'manuell_avvist', rom: s.key, tekst: `${s.navn || s.key}: termostaten viser ${m.settpunkt} °C. Appen holder ikke et rom ${m.settpunkt > tak ? `over ${tak}` : `under ${MANUELL_LAVEST}`} °C etter en endring på termostaten, så den setter ${sp.onsket} °C igjen. Vil du ha rommet slik, endre temperaturen for rommet i innstillingene.` });
          }
        } else if (endret && i.holdManuelle !== false) {
          const grunnkrav = kravVed(s, ms, { ...i, ...(kontekst.husinnst || {}) }, null, { ...kontekst }).min;
          // Justeringen sier noe om hva du vil ha bare når appen ba om selve kravet. Under
          // forvarming, senking eller lufting er den et svar på noe annet, og holdes uten å læres.
          const baOmKravet = !kontekst.borte && Math.abs(sp.onsket - (grunnkrav + this.justering(s.key, ms))) < 0.3;
          hendelser.push(...this._manuellEndring(s, ms, m.settpunkt, grunnkrav, baOmKravet, kontekst));
        }
        if (skiftet) { sp.sett = m.settpunkt; sp.settMs = ms; }
      }

      const andreKw = 0.4 * (nominellAlle - (Number(s.nominell) || 1));
      const maal = this.maal(s, ms, m, { kalk, spot, uteTimer, uteNaa: ute, forhold, grenseKwh: budsjett.grense, andreKw, kontekst, nabo: naboTimer(s.key) });
      maal.mal = this._roligMaal(s.key, ms, maal);
      const treff = this._treff(s, ms, maal, m.temp, { ...i, ...(kontekst.husinnst || {}) }, maal.kx, Object.prototype.hasOwnProperty.call(this.t.senket, s.key), ute);
      if (treff) hendelser.push(treff);
      if (maal.plan) spart += maal.plan.spart;
      const avvik = m.temp === null ? 0.3 : maal.mal - m.temp;
      const trenger = avvik > 0.2;
      // Målt effekt i rommet er tatt ut av husets øvrige forbruk, så den må regnes med her —
      // også når rommet er varmt og termostaten bare holder temperaturen, og når vi ikke
      // styrer ovnen. Uten måling ligger trekket i det øvrige forbruket og telles der.
      const maalt = Number.isFinite(m.effektW);
      const holdesNede = lufter || Object.prototype.hasOwnProperty.call(this.t.senket, s.key);
      const glatt = this._glattTrekk(s.key, ms, maalt ? Math.max(0, m.effektW) / 1000 : null, holdesNede);
      const selvstyrt = s.styrt === false || !m.levende;
      // Det ovnen trekker når den står på, og hvor stor del av resten av timen den ventes å stå
      // på hvis rommet får varme: først opp til målet, så det som skal til for å holde det.
      // Før ble et rom som trengte varme, men der termostaten akkurat da sto av, regnet til halv
      // effekt: det fikk plass, slo inn for fullt, fikk ikke plass lenger og ble senket igjen.
      const paaKw = maalt && m.effektW > 50 ? m.effektW / 1000 : effektKw;
      const pm = this.planmodell(s.key);
      const kjent = pm.laert && ute !== null && m.temp !== null;
      const holdAndel = kjent ? Math.min(1, holdepaadrag(maal.mal, ute, pm)) : 0.5;
      let andel = 1;
      if (kjent && trenger) {
        const igjenMin = Math.max(budsjett.minutter_igjen, 15);
        const opp = forvarmingMinutter(pm, m.temp, maal.mal, ute);
        if (opp !== null && opp < igjenMin) andel = (opp + (igjenMin - opp) * holdAndel) / igjenMin;
      }
      let trekker;
      if (selvstyrt || !trenger) trekker = maalt ? glatt : 0;
      else trekker = maalt ? paaKw * andel : effektKw * 0.5;
      const effekt = lufter ? 0 : trekker;
      const lm = this.modeller.modell(s.key);
      const faktor = (this.t.treff[s.key] && this.t.treff[s.key].faktor) || 1;
      laster.push({
        key: s.key, navn: s.navn || s.key, type: s.type || 'panel', prio: Number(s.prio) || 3,
        levende: Boolean(m.levende), styrt: s.styrt !== false,
        // temp er det som brukes til styringen (null når målingen ikke kan brukes), temp_lest det føleren viser.
        temp: m.temp, temp_lest: lest, settpunkt_naa: m.settpunkt, effekt_w: m.effektW,
        krav: maal.krav, mal: maal.mal, laert: maal.laert,
        grunn: `${sensorHenger ? `${maal.grunn}. Vinduet har meldt åpent i over ${Math.round(Number(i.vinduMaksMin))} minutter — varmer likevel (sjekk sensoren)` : maal.grunn}${utenTemp ? `. Temperaturmålingen brukes ikke: ${utenTemp}` : ''}`,
        avvik: rund(avvik), trenger: trenger && !lufter, effekt: rund(effekt, 3), lufter, pause_til: pause ? pause.tilMs : null,
        // Til regningen av hva rommet trekker mens det står senket (se _senketTrekk).
        paa_kw: rund(paaKw, 3), naa_kw: maalt ? rund(Math.max(0, m.effektW) / 1000, 3) : null,
        hold_andel: rund(holdAndel, 3), hold_per_grad: kjent ? rund(pm.k / Math.max(pm.r, 0.05), 4) : 0,
        aapen: m.aapen === null ? null : Boolean(m.aapen),
        justering: this.justering(s.key, ms),
        modell: { ...innsikt(lm, effektKw), tekst: innsiktTekst(lm, effektKw), laert: lm.laert, vinduer: lm.n, treff_faktor: faktor, effekt_kw: rund(effektKw, 2), omlaeringer: lm.omlaeringer },
        plan: maal.plan ? maal.plan.timer.slice(0, 24).map((t) => ({ u: t.u, til: rund(t.til, 1), min: t.min, pris: rund(t.pris, 3) })) : null,
      });
    }

    // Ovner som er borte fra Homey: appen kan verken styre dem eller se hva de står på. Samlet
    // per app, for faller appen deres ut, faller alle ut samtidig — og da er det den som må startes.
    if (styrer) {
      const borteFra = new Map();
      for (const s of soner) {
        if (s.styrt === false) continue;
        for (const t of (maalinger[s.key] || {}).termostater || []) {
          if (t && t.borte) borteFra.set(t.app || '', (borteFra.get(t.app || '') || []).concat([t.navn || t.id]));
        }
      }
      for (const [appId, navn] of borteFra) {
        const id = `termostater_borte:${appId}`;
        const en = navn.length === 1;
        this._avvik(avviksliste, hendelser, ms, {
          id, grad: 'varsel', tittel: en ? `${navn[0]} svarer ikke i Homey` : `${navn.length} ovner svarer ikke i Homey`,
          tekst: `${en ? '' : `${navn.join(', ')}. `}Appen kan ikke styre ${en ? 'den' : 'dem'} og ser ikke hva ${en ? 'den' : 'de'} står på: ${en ? 'den' : 'de'} kan stå på det ${en ? 'den' : 'de'} sist fikk, også om det er varmt og huset er tomt. Start appen ${en ? 'dens' : 'deres'} på nytt i Homey, og sjekk ${en ? 'ovnen' : 'ovnene'} i produsentens app.`,
        }, TERMOSTAT_BORTE_MIN);
        this.t.avvik[id].over = `${en ? `${navn[0]} svarer` : 'Ovnene svarer'} i Homey igjen.`;
      }
    }

    // Utetemperaturen mangler: verken måler eller varsel. Sies fra når det har vart en halvtime.
    if (i.aktiv && soner.length && ute === null) {
      this._avvik(avviksliste, hendelser, ms, {
        id: 'ute_mangler', grad: 'varsel', tittel: 'Utetemperaturen mangler',
        tekst: `Verken værvarselet eller en utemåler gir utetemperaturen nå. Varmeplanen hviler: rommene følger programmet, og forvarmingen regnes som om det er ${UTE_UKJENT_C} °C ute, så den heller starter for tidlig enn for sent. Ingenting læres om rommene så lenge temperaturen mangler. Sjekk at Homey har posisjon og nett, eller velg en utemåler under «Varme».`,
      }, 30);
      this.t.avvik.ute_mangler.over = 'Utetemperaturen er tilbake. Varmeplanen brukes igjen.';
    }

    // Sparerapporten føres bare når motoren faktisk styrer.
    const maaned = kal.osloMaaned(ms);
    if (styrer && kalk) {
      const dato = kal.osloDato(ms);
      if (!this.dagpris || this.dagpris.dato !== dato) {
        const [aar, mnd, dag] = dato.split('-').map(Number);
        const midnatt = kal.osloTilUtc(aar, mnd, dag, 0);
        let sum = 0;
        for (let h = 0; h < 24; h++) sum += kalk.marginalpris(midnatt + h * TIME_MS, spot);
        this.dagpris = { dato, snitt: sum / 24 };
      }
      this.sparing.tick({ ms, maaned, pris: kalk.marginalpris(ms, spot), dagsnitt: this.dagpris.snitt, rom: spareRom, berederKw: Number.isFinite(inn.berederW) ? inn.berederW / 1000 : null });
    }
    const forrigeMaaned = new Date(Date.UTC(Number(maaned.slice(0, 4)), Number(maaned.slice(5)) - 2, 1)).toISOString().slice(0, 7);
    const { plan, ledig, balanse, forrang_kw: holdtAvBil } = this.fordel(laster, budsjett, prognose, ms, reservertKw, forrangKw);
    // Det vi ber termostatene om, huskes — så en endring vi ikke har bedt om kan kjennes igjen.
    for (const p of plan) {
      const sp = this.t.sp[p.key];
      if (sp && p.settpunkt !== sp.onsket) {
        // Det vi har bedt om før huskes et døgn, så et tilbakefall til en gammel verdi kan kjennes igjen.
        // Bare programmets egne verdier: det du selv har satt (og vi holder) skal ikke forveksles med et tilbakefall.
        if (sp.onsket !== null && !sp.onsketManuell) sp.historikk = (sp.historikk || []).filter((h) => ms - h.ms < 36 * TIME_MS && h.v !== sp.onsket).concat([{ v: sp.onsket, ms }]).slice(-8);
        sp.forrige = sp.onsket; sp.onsket = p.settpunkt; sp.onsketMs = ms; sp.bekreftet = false;
        sp.onsketManuell = Boolean(this.t.overstyringer[p.key]);
      }
      // Mens en endring på termostaten venter på å bli avgjort (den kan være din), skrives det
      // ikke til den: ellers ville vi selv fjernet det vi venter på å se om blir stående.
      if (sp && sp.uavklart && i.holdManuelle !== false) p.vent = true;
      // En termostat i rommet som blir stående på noe annet enn det appen har satt. Koblingen
      // skriver til den på nytt (se MotorKobling._skriv); følger den fortsatt ikke etter en
      // halvtime, sies det fra — den varmer da etter sin egen innstilling, ikke appens.
      const sone = soner.find((x) => x.key === p.key);
      const utakt = this.t.etternoler || (this.t.etternoler = {});     // termostat → ms da den sist ble sett i utakt
      for (const t of (maalinger[p.key] || {}).termostater || []) {
        if (!t) continue;
        const iUtakt = styrer && !p.vent && Number.isFinite(p.settpunkt) && sone && sone.styrt !== false
          && t.levende && Number.isFinite(t.raa) && !Motor.termostatFolger(t, p.settpunkt);
        if (!iUtakt) { delete utakt[t.id]; continue; }
        if (!Number.isFinite(utakt[t.id]) || utakt[t.id] > ms) utakt[t.id] = ms;
        // Rett etter at appen har skrevet er alle termostater i utakt et øyeblikk. Det er først
        // når det har vart en halvtime, gjennom flere forsøk, at noe er galt.
        if (ms - utakt[t.id] < ETTERNOLER_MIN * MIN_MS) continue;
        const id = `termostat_folger_ikke:${t.id}`;
        const navn = t.navn || t.id;
        this._avvik(avviksliste, hendelser, ms, {
          id, grad: 'varsel', rom: p.key, tittel: `${p.navn || p.key}: ${navn} står på ${grader(t.raa)}, ikke ${grader(Motor.termostatMaal(t, p.settpunkt))}`,
          tekst: 'Appen har satt temperaturen uten at termostaten har fulgt etter. Den kan ha et eget program eller en modus som overstyrer, eller ha mistet kontakten med skyen sin. Sjekk den i produsentens app. Så lenge den står slik, varmer den etter sin egen innstilling.',
        });
        this.t.avvik[id].over = `${navn} står på det appen har satt igjen.`;
      }
    }
    // Det rommene ventes å trekke: de som får varme, og de vi ikke styrer (målt).
    // Senkede rom trekker også: det de ventes å trekke mens de står senket, regnes med.
    const styrtKw = plan.filter((p) => p.handling === 'normal' || p.handling === 'manuell' || p.handling === 'utilgjengelig').reduce((s, p) => s + p.effekt, 0)
      + plan.filter((p) => p.handling === 'senket').reduce((s, p) => s + (p.trekk_kw || 0), 0);
    const forventetKw = prognose + styrtKw + reservertKw + holdtAvBil;
    const farge = sonefarge(forventetKw, budsjett.tillatt_kw);
    const senket = plan.filter((p) => p.handling === 'senket');
    // Husets time. Bilen som lader med det som er til overs, er ikke med her (bare plassen som
    // er holdt av til den): det den ventes å ta, legges til i visningen etterpå (HusKobling.etterMotor).
    const forventetTime = budsjett.forbrukt + forventetKw * Math.max(budsjett.minutter_igjen / 60, 0);

    // Alt som kan senkes er senket, og timen ligger likevel an til å gå over: da er det bare
    // andre laster igjen å ta av. Sies fra én gang per klokketime, så en Flow kan slå av noe mer.
    const kanSenkes = plan.filter((p) => p.prio !== 1 && (p.trenger || p.effekt > HOLD_MIN_KW) && (p.handling === 'normal' || p.handling === 'senket'));
    const altSenket = i.aktiv && !i.skygge && senket.length > 0 && kanSenkes.every((p) => p.handling === 'senket') && forventetTime > budsjett.grense;
    const klokketime = Math.floor(ms / TIME_MS);
    if (altSenket && this.t.alt_senket_time !== klokketime) {
      this.t.alt_senket_time = klokketime;
      hendelser.push({
        type: 'alt_senket', forventet_kwh: rund(forventetTime), grense_kwh: budsjett.grense, over_kw: rund(Math.max(forventetKw - budsjett.tillatt_kw, 0)),
        tekst: `Alle rom som kan senkes er senket, og timen ligger fortsatt an til ${rund(forventetTime)} kWh av ${budsjett.grense}. Resten må tas fra andre laster.`,
      });
    }

    // Råd om effekttrinn: regnskap over hvor mye varmen senkes og for hvilken grense, og hva
    // huset bruker utenom det appen styrer. Rådene endrer ingenting — de vises, og du velger.
    const fm = inn.forrigeMaaned;
    if (fm && fm.maaned) this.raad.maanedsresultat(fm.maaned, { snittKw: fm.snitt_topp_kw, trinn: fm.kapasitetstrinn, pris: fm.kapasitetsledd });
    this.raad.tick({
      ms, styrer, senket: senket.length, altSenket,
      grense: { type: budsjett.grense_type, terskel_kw: budsjett.terskel_kw, kwh: budsjett.grense },
      uregulertKw,
      // «Resten» er bare ren når alt vi styrer er målt: ellers ligger varmen vi kunne senket (eller berederen), i den.
      rentUregulert: inn.rentAnnet !== false && soner.every((s) => s.styrt === false || Number.isFinite(maalinger[s.key].effektW)),
      bilVenter: forrangKw > 0 && holdtAvBil === 0,
      forventetKwh: forventetTime,
    });
    const raad = this._raadNaa(ms, kalk, budsjett);
    for (const r of this.raad.nye(raad.filter((x) => x.viktig), ms)) hendelser.push({ type: 'raad', id: r.id, tittel: r.tittel, tekst: `Råd: ${r.tittel}. Se appens innstillinger.` });

    let forklaring;
    if (!i.aktiv) forklaring = 'Motoren er slått av.';
    else if (!soner.length) forklaring = 'Ingen rom er satt opp ennå.';
    else if (senket.length && senket.some((p) => p.for_bilen)) forklaring = `${senket.map((p) => p.navn).join(', ')} er senket — elbilen er under minstenivået og går foran varmen. Timen ligger an til ${rund(forventetTime)} kWh av ${budsjett.grense}.`;
    else if (senket.length) forklaring = `${senket.map((p) => p.navn).join(', ')} er senket — timen ligger an til ${rund(forventetTime)} kWh av ${budsjett.grense}.`;
    else if (farge === 'gronn') forklaring = `God margin: timen ligger an til ${rund(forventetTime)} kWh av ${budsjett.grense}.`;
    else forklaring = `Følger med: timen ligger an til ${rund(forventetTime)} kWh av ${budsjett.grense}.`;
    if (i.aktiv && soner.length && budsjett.ukjent) forklaring = forklaring.replace('timen ligger an til', 'timen er anslått til').replace('Timen ligger an til', 'Timen er anslått til');
    if (i.aktiv && i.skygge && soner.length) forklaring += ' Skyggemodus: termostatene røres ikke.';
    this._ryddAvvik(avviksliste, hendelser, ms);
    const viktige = avviksliste.filter((a) => a.grad === 'varsel' || a.grad === 'kritisk');
    if (viktige.length) forklaring += ` Obs: ${viktige.map((a) => a.tittel).join('; ')}.`;

    if (hendelser.length) this.t.logg = this.t.logg.concat(hendelser.map((h) => ({ ms, type: h.type, tekst: h.tekst }))).slice(-30);

    return {
      tid: new Date(ms).toISOString(),
      aktiv: Boolean(i.aktiv),
      skygge: Boolean(i.skygge),
      status: i.aktiv ? farge : 'av',
      forklaring,
      budsjett,
      forventet_time_kwh: rund(forventetTime),
      forventet_kw: rund(forventetKw),
      ledig_kw: ledig,
      balanse_kw: balanse,           // som ledig_kw, men under null når timen alt er for full
      forrang_kw: rund(holdtAvBil),  // holdt av til bilen foran varmen (0 når det ikke er plass uansett)
      alt_senket: Boolean(altSenket),
      avvik: avviksliste,            // data som mangler eller ikke kan stemme: [{id, grad, rom, tittel, tekst, siden}]
      uregulert_kw: rund(uregulertKw),
      prognose_uregulert_kw: rund(prognose),
      styrt_w: Math.round(styrtW),
      ute: rund(ute, 1),
      ute_kilde: uteMaalt !== null ? 'maaler' : ute !== null ? 'varsel' : null,   // hvor utetemperaturen kommer fra akkurat nå
      ute_lest: rund(uteInn.lest, 1),                                             // det egen utemåler viser (også når det ikke brukes)
      vaervarsel: Boolean(vaer && vaer.punkter.length && !vaer.utdatert(ms)),
      varselavvik: uteMaalt !== null ? rund(this.varselavvik.ved(ms), 1) : null,   // lært: egen utemåler minus varselet, nå
      plan_spart_kr: rund(spart),
      spart: this.sparing.bilde(maaned, forrigeMaaned, { med: spareRom.length, totalt: soner.length }),
      reservert_kw: rund(reservertKw + holdtAvBil),
      reserve_kw: this.profil.reserve(Number(i.reserveUregulertKw), ms),
      prognose_treff: this.profil.treffsikkerhet(),
      raad,                          // råd om effekttrinn: [{id, viktig, tittel, tekst, forslag}]
      vind: rund(vindNaa, 1),
      sol: solNaa,
      hendelser,
      logg: this.t.logg.slice(-10).reverse().map((h) => ({ tid: new Date(h.ms).toISOString(), type: h.type, tekst: h.tekst })),
      soner: plan,
    };
  }

  /** Trinnene til nettselskapet, slik rådene trenger dem: {trinn, terskelInkludert} eller null. */
  static _tariff(kalk) {
    if (!kalk || typeof kalk.fastleddtariff !== 'function') return null;
    const t = kalk.fastleddtariff();
    return t && Array.isArray(t.trinn) && t.trinn.length ? { trinn: t.trinn, terskelInkludert: t.terskelInkludert !== false } : null;
  }

  /** Rådene om effekttrinn nå. Regnes ut på nytt hvert femte minutt. */
  _raadNaa(ms, kalk, budsjett) {
    const c = this._raadSist;
    if (c && ms >= c.ms && ms - c.ms < 5 * MIN_MS) return c.raad;
    const i = this.i;
    let topper = [];
    if (kalk && typeof kalk.topper === 'function') {
      const maaned = kal.osloMaaned(ms);
      const forrige = new Date(Date.UTC(Number(maaned.slice(0, 4)), Number(maaned.slice(5)) - 2, 1)).toISOString().slice(0, 7);
      topper = kalk.topper(maaned).concat(kalk.topper(forrige));
    }
    const raad = this.raad.raad({
      ms,
      innst: { maksTimeKwh: i.maksTimeKwh, minTimeKwh: i.minTimeKwh, reserveToppKwh: i.reserveToppKwh, maalTrinnKw: i.maalTrinnKw },
      tariff: Motor._tariff(kalk),
      grense: { type: budsjett.grense_type, terskel_kw: budsjett.terskel_kw, kwh: budsjett.grense },
      topper,
    });
    this._raadSist = { ms, raad };
    return raad;
  }

  /**
   * Det appen har lært, samlet til læringsoversikten: forbruksmønsteret og hvor godt prognosen
   * treffer, avviket mellom egen utemåler og værvarselet, og regnskapet bak rådene om effekttrinn.
   */
  laert(kalk = null) {
    return {
      forbruk: this.profil.oversikt(Number(this.i.reserveUregulertKw)),
      prognose: this.profil.treffsikkerhet(),
      varselavvik: this.varselavvik.oversikt(),
      trinn: this.raad.oversikt(Motor._tariff(kalk)),
      raad: (this._raadSist && this._raadSist.raad) || [],
    };
  }

  /**
   * Det som er lært om hvert rom, til læringsoversikten: hvor godt modellen treffer, hvorfor den
   * eventuelt ikke er lært, og det appen har lært av egne justeringer og av oppvarming som kom
   * for sent. Leser bare.
   */
  romlaering() {
    return this.soner().map((s) => {
      const m = this.modeller.modell(s.key);
      const d = this.modeller.diagnose(s.key);
      const effektKw = m.pmaks || Number(s.nominell) || 1;
      const inn = innsikt(m, effektKw);
      const j = this.t.justering[s.key] || {};
      const tr = this.t.treff[s.key] || {};
      return {
        key: s.key, navn: s.navn || s.key, styrt: s.styrt !== false,
        laert: m.laert, mangler: m.mangler, vinduer: m.n, varme_vinduer: m.nVarm, kalde_vinduer: m.nKald,
        feil3: m.feil3, sikkerhet: m.sikkerhet, omlaeringer: m.omlaeringer,
        feil_naa: d.feil_naa, feil_vanlig: d.feil_vanlig,
        vind_pst_ved_5ms: inn.vind_pst_ved_5ms, sol_fra: inn.sol_fra, sol_c_per_t: inn.sol_c_per_t,
        tidskonstant_t: inn.tidskonstant_t, oppvarming_c_per_t: inn.oppvarming_c_per_t, tap_w_per_grad: inn.tap_w_per_grad,
        tekst: innsiktTekst(m, effektKw),
        justering: this.i.laerAvJusteringer ? { dag: Number(j.dag) || 0, natt: Number(j.natt) || 0 } : { dag: 0, natt: 0 },
        treff: { n: Number(tr.n) || 0, sene: Number(tr.sene) || 0, faktor: Number.isFinite(tr.faktor) ? Math.min(1, tr.faktor) : 1 },
      };
    });
  }

  /** Settpunktene som skal skrives nå: [{key, settpunkt}]. Tom liste når motoren er av eller i skyggemodus. */
  /** Det en termostat skal stå på når rommet skal ha `onsket`: med dens egen forskyvning, innenfor dens egne grenser. */
  static termostatMaal(t, onsket) {
    const maks = Number.isFinite(Number(t.maks)) ? Number(t.maks) : 35;
    const min = Number.isFinite(Number(t.min)) ? Number(t.min) : 5;
    return Math.min(maks, Math.max(min, onsket + (Number(t.forskyvning) || 0)));
  }

  /** Står termostaten på det rommet skal ha? En som bare tar hele grader, står på 22 når rommet skal ha 21,5. */
  static termostatFolger(t, onsket) {
    const hakk = Math.max(0.5, Number(t.steg) || 0.5);
    return Math.abs(Number(t.raa) - Motor.termostatMaal(t, onsket)) < hakk + (hakk > 0.5 ? 0.01 : 0);
  }

  static skriveliste(bilde) {
    if (!bilde.aktiv || bilde.skygge) return [];
    return bilde.soner
      .filter((p) => !p.vent && p.settpunkt !== null && p.settpunkt !== undefined && (p.settpunkt_naa === null || Math.abs(p.settpunkt - p.settpunkt_naa) >= 0.25))
      .map((p) => ({ key: p.key, settpunkt: p.settpunkt }));
  }
}

module.exports = { Motor, STANDARD, TYPER, TREGE, BORTE_MARGIN, UTE_UKJENT_C, AVVIKSGRADER, sonefarge };
