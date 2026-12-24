'use strict';

const Homey = require('homey');
const tariffer = require('./lib/tariffer.json');
const { Stromkalkulator, STANDARD_INNSTILLINGER } = require('./lib/stromkalkulator');
const { Spotpriser, hentManglende } = require('./lib/spotpris');
const {
  velgKilde, velgRegister, rangerRegister, maalerLiv, tausGrense, tidspunkt, erStromkapabilitet,
  ingenUvist, summerUvist, skyldigFra, stilleMaaling, opplosning, OPPHOLD_HUSKES,
} = require('./lib/maalerkilde');
const { osloTilUtc } = require('./lib/kalender');
const kal = require('./lib/kalender');
const { prisnivaa } = require('./lib/prisnivaa');
const dagslogg = require('./lib/dagslogg');
const { Timeforbruk } = require('./lib/timeforbruk');
const { MotorKobling } = require('./kobling/motor');
const { Motorvakt, PROV_IGJEN_MS } = require('./lib/motorvakt');
const { HusKobling } = require('./kobling/hus');

const TICK_MS = 60 * 1000;
const LAGRE_MS = 5 * 60 * 1000;
const SPOT_MS = 30 * 60 * 1000;
const VAER_MS = 20 * 60 * 1000;
const TIMER_BEHOLDES_SEK = 3 * 86400;
const MAALER_FRIST_MS = 20 * 1000;      // så lenge får måleravlesningen holde på før styringen går videre uten den
const KLOKKESTEG_MS = 2 * 60 * 1000;    // kommer et tick så mye for tidlig eller sent, er klokka stilt eller appen har stått

/** Løftet, eller en feil når det ikke har svart innen fristen. */
function medFrist(lofte, ms, melding) {
  let tidtaker;
  const frist = new Promise((_, avvis) => { tidtaker = setTimeout(() => avvis(new Error(melding)), ms); });
  return Promise.race([lofte, frist]).finally(() => clearTimeout(tidtaker));
}

/** «25 minutter» / «3 timer» — til meldingen om en måler som ikke har meldt noe. */
function varighet(sekunder) {
  return sekunder < 2 * 3600 ? `${Math.max(1, Math.round(sekunder / 60))} minutter` : `${Math.round(sekunder / 3600)} timer`;
}

/**
 * Strømstyrer for Homey.
 *
 * Strømkalkulatoren: appen leser strømmåleren (effekt og kWh-register) fra en annen
 * Homey-enhet, henter spotpriser selv, og mater den rene kalkulatoren i lib/.
 * Effektmotoren: leser termostatene, henter værvarsel og setter settpunkter (kobling/motor.js).
 * Resultatet vises på enhetene «Strømkalkulator» og «Energimotor», i flow-kort og på appens lokale API.
 */
module.exports = class KiEnergiApp extends Homey.App {
  async onInit() {
    // Prisene hører til ett prisområde. «spot_omraade» mangler i lagre fra før det ble husket.
    this.spot = new Spotpriser(this.homey.settings.get('spot') || [], this.homey.settings.get('spot_omraade') || null);
    this.tilstand = this.homey.settings.get('tilstand') || {};
    this.dagslogg = this.homey.settings.get('dagslogg') || [];
    this.kalkulator = new Stromkalkulator(this.tilstand, this.innstillinger(), tariffer);
    this.siste = this._tomMaaler();
    this.kilde = null;          // 'register' | 'effekt' | 'ingen'
    this.timeforbruk = new Timeforbruk(this.homey.settings.get('timeforbruk'));
    this.forrige = {};          // forrige verdier, for å oppdage endringer til flow-kortene
    this.instanser = [];
    this.bilde = null;
    this.motor = new MotorKobling(this);
    this.hus = new HusKobling(this);
    this.vakt = new Motorvakt();   // feiler styringen i flere minutter, går appen over til nødregulering

    this._registrerFlow();
    this.homey.settings.on('set', (nokkel) => {
      if (nokkel !== 'innstillinger') return;
      this.kalkulator.settInnstillinger(this.innstillinger());
      this._prisdag = null;     // prisene per time er regnet med de gamle innstillingene
      this._kobleMaaler().catch((e) => this.error('Kunne ikke koble til måleren:', e.message));
      this._hentSpot().catch((e) => this.error('Spotpris:', e.message));
    });

    this.homey.setInterval(() => this._tick(), TICK_MS);
    this.homey.setInterval(() => this._lagre(), LAGRE_MS);
    this.homey.setInterval(() => this._hentSpot().catch((e) => this.error('Spotpris:', e.message)), SPOT_MS);
    this.homey.setInterval(() => this.motor.hentVaer(Date.now()).catch((e) => this.error('Værvarsel:', e.message)), VAER_MS);
    this.motor.hentVaer(Date.now()).catch((e) => this.error('Værvarsel:', e.message));

    await this._hentSpot().catch((e) => this.error('Spotpris:', e.message));
    await this._kobleMaaler().catch((e) => this.error('Kunne ikke koble til måleren:', e.message));
    await this._tick();
    this.log('Strømstyrer er startet');
  }

  async onUninit() {
    // Berederen først: har appen slått den av, slås den på før appen blir borte.
    try {
      await this.hus.slippVedStopp();
    } catch (e) {
      this.error('Kunne ikke slippe berederen:', e.message);
    }
    this._lagre(true);
  }

  innstillinger() {
    return { ...STANDARD_INNSTILLINGER, ...(this.homey.settings.get('innstillinger') || {}) };
  }

  // ------------------------------------------------------------------
  //  Strømmåleren
  // ------------------------------------------------------------------
  async api() {
    if (!this._api) {
      // Lastes her, så en manglende pakke gir en forståelig feil i loggen og ikke en død app.
      const { HomeyAPI } = require('homey-api');   // eslint-disable-line global-require
      this._api = await HomeyAPI.createAppAPI({ homey: this.homey });
    }
    return this._api;
  }

  /** Enheter som kan være strømmåler: alt med effekt (W) eller energiregister (kWh). */
  async maalere() {
    const api = await this.api();
    const enheter = await api.devices.getDevices();
    const soner = await api.zones.getZones().catch(() => ({}));
    const ut = [];
    for (const e of Object.values(enheter)) {
      const kap = (e.capabilities || []).filter((k) => k.startsWith('measure_power') || k.startsWith('meter_power'));
      if (!kap.length || (e.driverId || '').includes(this.manifest.id)) continue;
      ut.push({
        id: e.id, navn: e.name, sone: (soner[e.zone] && soner[e.zone].name) || '',
        // Registrene sorteres så importert energi kommer først: det er det som skal velges.
        kapabiliteter: kap.map((k) => ({ id: k, verdi: e.capabilitiesObj && e.capabilitiesObj[k] ? e.capabilitiesObj[k].value : null }))
          .sort((a, b) => (a.id.startsWith('meter_power') && b.id.startsWith('meter_power') ? rangerRegister(a.id) - rangerRegister(b.id) : 0)),
      });
    }
    return ut.sort((a, b) => a.navn.localeCompare(b.navn, 'no'));
  }

  /**
   * Det appen vet om måleren akkurat nå. Nullstilles hver gang måleren kobles til.
   *
   * Til resten av appen (motoren leser dette):
   *   effekt   W nå — null når måleren ikke lever, så ingen styrer på et tall som har stått siden den falt ut
   *   lever    true når måleren er lest, er tilgjengelig i Homey og ikke har tidd for lenge (se maalerLiv)
   *   alder_s  sekunder siden måleren sist meldte noe om strømmen; null når Homey ikke oppgir tidspunkter
   *   grunn    'ok' | 'ikke_lest' | 'utilgjengelig' | 'taus'
   *   effektMeldt  siste effekt måleren meldte, også når den ikke lever (til visning og feilsøking)
   */
  _tomMaaler() {
    return {
      effekt: null, energi: null, energiMs: null, energiEndretMs: null,
      lever: false, alder_s: null, grunn: 'ikke_lest', effektMeldt: null,
      tilgjengelig: null,     // Homeys «available»; null = ikke lest ennå
      nyestMs: null,          // når måleren sist meldte noe (nyeste lastUpdated, eller en melding til lytteren)
      opphold: [],            // de siste oppholdene mellom meldinger (ms) — se tausGrense()
      uvist: ingenUvist(),    // det effekten viser at huset har brukt siden registeret sist endret seg — se summerUvist()
      uvistMs: null,          // … summert fram til dette tidspunktet
      steg: null,             // det fineste steget registeret har vist (kWh) — se opplosning()
    };
  }

  /** Registeret som er valgt, som «enhet|kapabilitet»: det kalkulatoren husker nullpunktet sitt for. */
  _registernokkel() {
    const innst = this.innstillinger();
    const kap = (this.register || {}).kap || innst.energiKapabilitet;
    return innst.maalerEnhet && kap ? `${innst.maalerEnhet}|${kap}` : null;
  }

  /** Måleren meldte noe på tidspunktet `ms`. Oppholdet siden forrige melding huskes. */
  _meldt(ms) {
    const s = this.siste;
    if (s.nyestMs !== null && ms <= s.nyestMs) return;
    if (s.nyestMs !== null) {
      s.opphold.push(ms - s.nyestMs);
      if (s.opphold.length > OPPHOLD_HUSKES) s.opphold.shift();
    }
    s.nyestMs = ms;
  }

  /** Livstegn slik Homey viser enheten nå: er den tilgjengelig, og når endret den sist en verdi om strømmen? */
  _livstegn(enhet, naa) {
    this.siste.tilgjengelig = enhet.available !== false;
    let nyest = null;
    for (const [id, k] of Object.entries(enhet.capabilitiesObj || {})) {
      if (!erStromkapabilitet(id)) continue;
      const ms = tidspunkt(k && k.lastUpdated);
      if (ms !== null && ms <= naa + TICK_MS && (nyest === null || ms > nyest)) nyest = ms;
    }
    if (nyest !== null) this._meldt(Math.min(nyest, naa));
  }

  /**
   * Lever måleren? Setter `siste.lever`, `siste.alder_s`, `siste.grunn` og `siste.effekt`.
   * En måler som har falt ut, viser den siste verdien sin til den kommer tilbake: da er
   * effekten null her, så verken regnskapet eller motoren bruker et tall som ikke er en måling.
   */
  _vurderMaaler(naa) {
    const s = this.siste;
    // Tiden som har gått siden sist, med effekten som gjaldt da: det huset har brukt uten at
    // registeret har vist det. Er måleren ute (effekten er null), mangler det noe i summen.
    if (s.uvistMs !== null) s.uvist = summerUvist(s.uvist, s.effekt, s.uvistMs, naa, skyldigFra(s.steg));
    s.uvistMs = naa;
    const liv = maalerLiv({ tilgjengelig: s.tilgjengelig, nyestMs: s.nyestMs, effekt: s.effektMeldt, naa, grenseMs: tausGrense(s.opphold) });
    // Tilbake etter et utfall: «registeret har stått stille i to timer» gjelder tid vi har sett
    // måleren i live. Et register vi stolte på før utfallet, får to nye timer på seg.
    const tilbake = liv.lever && (s.grunn === 'taus' || s.grunn === 'utilgjengelig');
    if (tilbake && s.energiEndretMs !== null && this.kalkulator.maalerFra('register', this._registernokkel())) s.energiEndretMs = naa;
    s.lever = liv.lever;
    s.alder_s = liv.alderS;
    s.grunn = liv.grunn;
    s.effekt = liv.lever ? s.effektMeldt : null;
    return liv;
  }

  async _kobleMaaler() {
    for (const i of this.instanser) i.destroy();
    this.instanser = [];
    this.siste = this._tomMaaler();
    const innst = this.innstillinger();
    if (!innst.maalerEnhet) return;
    const api = await this.api();
    const enhet = await api.devices.getDevice({ id: innst.maalerEnhet });
    // null fra måleren betyr «ukjent», ikke 0. Number(null) er 0 — og et register på 0 ville
    // sett ut som et målerbytte, en effekt på 0 som et hus uten forbruk.
    const tall = (verdi) => (verdi === null || verdi === undefined || verdi === '' ? null : Number(verdi));
    const lytt = (kapabilitet, mottak) => {
      if (!kapabilitet || !(enhet.capabilities || []).includes(kapabilitet)) return;
      const instans = enhet.makeCapabilityInstance(kapabilitet, (verdi) => {
        // En melding er et livstegn — men bare når Homey oppgir tidspunkter å sammenligne med.
        if (this.siste.nyestMs !== null) this._meldt(Date.now());
        mottak(tall(verdi), null);
      });
      this.instanser.push(instans);
      // Verdien som står der ved oppstart kan være gammel: den får tidspunktet måleren meldte den.
      const k = (enhet.capabilitiesObj || {})[kapabilitet];
      if (instans.value !== null && instans.value !== undefined) mottak(Number(instans.value), tidspunkt(k && k.lastUpdated));
    };
    // Hver registeroppdatering går rett til kalkulatoren: prøvene nær timeskiftet gjør timen «målt».
    // Er et eksportregister valgt og måleren har et for forbruk, brukes det.
    this.register = velgRegister(innst.energiKapabilitet, enhet.capabilities || []);
    this._livstegn(enhet, Date.now());
    lytt(innst.effektKapabilitet, (w) => { this.siste.effektMeldt = Number.isFinite(w) ? w : null; this._vurderMaaler(Date.now()); });
    lytt(this.register.kap, (kwh, meldt) => this._energi(kwh, meldt));
    this._vurderMaaler(Date.now());
    this.log(`Måler: ${enhet.name} (${innst.effektKapabilitet || '–'}, ${this.register.kap || '–'}${this.register.byttet ? `, valgt var ${innst.energiKapabilitet}` : ''})`);
  }

  /**
   * En registerverdi fra måleren. `meldt` er tidspunktet måleren meldte den, når det er kjent
   * (verdien som sto der ved oppstart, eller en som er lest fra enheten): et register som
   * oppdateres én gang i timen kan være nesten en time gammelt, og stemples det «nå», havner
   * forbruket i feil time.
   */
  _energi(kwh, meldt = null) {
    if (!Number.isFinite(kwh)) return;
    const naa = Date.now();
    if (kwh !== this.siste.energi) {
      this.siste.energiEndretMs = naa;
      // Registeret har rørt seg: nå viser det alt som er brukt, og summen fra effekten begynner på nytt.
      this.siste.uvist = ingenUvist();
      this.siste.uvistMs = naa;
      const steg = opplosning(kwh);
      if (this.siste.steg === null || steg < this.siste.steg) this.siste.steg = steg;
    }
    this.siste.energi = kwh;
    this.siste.energiMs = naa;
    // Kalkulatoren får registeret bare mens det er registeret den måler fra. Regner den fra
    // effekten (registeret er ikke til å stole på), eller er et annet register valgt enn det
    // nullpunktet hører til, er det _tickKalkulator som bytter kilde — med nytt nullpunkt.
    if (!this.kalkulator.maalerFra('register', this._registernokkel())) return;
    const sist = this.tilstand.sist;
    const ms = Number.isFinite(meldt) && meldt <= naa && sist && meldt > sist.ms ? meldt : naa;
    this._timerLukket(this.kalkulator.energi(ms, kwh, this.spot, false));
  }

  /**
   * Les måleren direkte. Verdiene kommer vanligvis av seg selv når de endrer seg, men en
   * kobling som har falt ut skal ikke få stanse regnskapet: hvert minutt hentes de også.
   */
  async _lesMaaler() {
    const innst = this.innstillinger();
    if (!innst.maalerEnhet) return;
    const api = await this.api();
    const enhet = await api.devices.getDevice({ id: innst.maalerEnhet });
    const naa = Date.now();
    const kap = (kapabilitet) => (kapabilitet && enhet && enhet.capabilitiesObj && enhet.capabilitiesObj[kapabilitet]) || null;
    const les = (kapabilitet) => {
      const k = kap(kapabilitet);
      const v = k ? Number(k.value) : NaN;
      return k && k.value !== null && k.value !== undefined && k.value !== '' && Number.isFinite(v) ? v : null;
    };
    // Effekten slik måleren viser den nå — også når den ikke viser noe: en verdi som er borte,
    // skal ikke leve videre som den forrige. Så livstegnene, og dommen over dem.
    if (enhet) this._livstegn(enhet, naa);
    this.siste.effektMeldt = les(innst.effektKapabilitet);
    this._vurderMaaler(naa);
    const registerkap = (this.register || {}).kap || innst.energiKapabilitet;
    const kwh = les(registerkap);
    if (kwh === null || kwh === this.siste.energi) { this.lavereLest = 0; return; }
    // En lest verdi som er LAVERE enn den vi har, er som regel bare eldre enn det lytteren alt
    // har levert. Den tas først på alvor (målerbytte) når den har stått slik i ti minutter.
    if (this.siste.energi !== null && kwh < this.siste.energi) {
      this.lavereLest = (this.lavereLest || 0) + 1;
      if (this.lavereLest < 10) return;
    }
    this.lavereLest = 0;
    this._energi(kwh, tidspunkt((kap(registerkap) || {}).lastUpdated));
  }

  // ------------------------------------------------------------------
  //  Spotpris
  // ------------------------------------------------------------------
  async _hentSpot() {
    const omraade = this.kalkulator.prisomraade();
    let nye = 0;
    try {
      nye = await hentManglende(this.spot, omraade, Date.now(), (adresse) => fetch(adresse));
    } finally {
      // Prisene lagres sammen med området de gjelder. Er området byttet, lagres det også når
      // hentingen feilet: de gamle prisene skal ikke leses inn igjen ved neste oppstart.
      if (nye || this.homey.settings.get('spot_omraade') !== this.spot.omraade) {
        this.homey.settings.set('spot', this.spot.intervaller);
        this.homey.settings.set('spot_omraade', this.spot.omraade);
        this._prisdag = null;
      }
    }
    if (nye) this.log(`Hentet ${nye} spotpriser for ${omraade}`);
  }

  // ------------------------------------------------------------------
  //  Hovedløkke
  // ------------------------------------------------------------------
  async _tick() {
    this._klokkesjekk();
    // Måleren leses med frist. Henger Homey her, skal ikke styringen bli stående og vente uten
    // at vakta får se det: motorens tick startes uansett.
    await medFrist(this._lesMaaler(), this.maalerFristMs ?? MAALER_FRIST_MS, 'Homey svarte ikke på måleravlesningen')
      .catch((e) => this.error('Kunne ikke lese måleren:', e.message));
    let naa = null;
    let feil = null;
    try {
      naa = this._tickKalkulator();
    } catch (e) {
      this.error('Tick feilet:', e);
      feil = e;
    }
    // Feiler strømregnskapet, vet ikke styringen hva timen har brukt. Det regnes som at
    // styringen ikke virker, og går gjennom samme vakt — ellers sto alt stille uten varsel.
    const forfeil = feil ? new Error(`strømregnskapet feiler: ${feil && feil.message ? feil.message : feil}`) : null;
    this._motorTick(naa ?? Date.now(), forfeil).catch((e) => this.error('Motoren feilet:', e));
  }

  /**
   * Tickene kommer hvert minutt etter en klokke som ikke kan stilles. Viser Homeys klokke noe
   * annet, er den stilt (typisk rett etter oppstart, før tiden er hentet fra nettet), eller så
   * har appen stått stille. Da flyttes tidene vakta regner med: et sprang i klokka er ikke
   * minutter styringen har vært nede.
   */
  _klokkesjekk() {
    const naa = Date.now();
    const forrige = this._forrigeTickMs;
    this._forrigeTickMs = naa;
    if (!Number.isFinite(forrige)) return;
    const steg = naa - forrige - TICK_MS;
    if (Math.abs(steg) < KLOKKESTEG_MS) return;
    this.log(`Klokka har flyttet seg ${Math.round(steg / 1000)} sekunder mellom to tick: vakta regner ikke det som tid styringen har vært nede`);
    if (Number.isFinite(this._motorStartet)) this._motorStartet += steg;
    this.vakt.forskyv(steg);
  }

  /** Enhetene til en driver. Under oppstart er driverne ikke klare ennå: da er det ingen å oppdatere. */
  _enheter(driver) {
    try {
      return this.homey.drivers.getDriver(driver).getDevices();
    } catch (e) {
      return [];
    }
  }

  /** Strømkalkulatorens del av ticket. Returnerer tidspunktet. */
  _tickKalkulator() {
    {
      const naa = Date.now();
      const innst = this.innstillinger();
      const register = this.register || { kap: innst.energiKapabilitet, byttet: false, eksport: Boolean(innst.energiKapabilitet) && rangerRegister(innst.energiKapabilitet) >= 9 };
      // Lever måleren? En måler som har falt ut, måler ingenting: kilden er «ingen» til den er
      // tilbake, og forbruket i mellomtiden hentes da fra registeret, som har telt videre.
      const liv = this._vurderMaaler(naa);
      const valg = velgKilde({ harRegister: Boolean(register.kap), energi: this.siste.energi, energiEndretMs: this.siste.energiEndretMs, effekt: this.siste.effekt, naa, eksport: register.eksport, lever: liv.lever, uvist: this.siste.uvist });
      if (valg.kilde !== 'ingen') {
        // Hva som måles, huskes i kalkulatorens tilstand. Bytter det — register ↔ effekt, eller et
        // annet register — settes nullpunktet på nytt, også etter en omstart eller en pause uten
        // målinger. Står registeret bare stille, huskes standen til det melder seg igjen.
        const hvilende = valg.kilde === 'effekt' && valg.stille && !register.eksport && this.siste.energi > 0;
        if (this.kalkulator.settKilde(naa, valg.kilde, this._registernokkel(), hvilende)) {
          this.log(`Forbruket regnes nå fra ${valg.kilde === 'register' ? 'kWh-registeret' : 'effekten'}`);
        }
      }
      this.kilde = valg.kilde;
      if (valg.kilde === 'register') {
        // Registeret mates også fra lytteren når det endrer seg. Her går klokka: timer og måned
        // lukkes. Et register som står stille får en kontrollprøve i ny og ne — men bare når
        // effekten viser at huset (nesten) ikke har brukt noe siden registeret sist rørte seg.
        // Uten effektmåling, eller når måleren har vært ute, vet vi ikke det: da tas ingen slik prøve.
        this._timerLukket(this.kalkulator.energi(naa, this.siste.energi, this.spot, stilleMaaling(this.siste.uvist, this.siste.steg)));
      } else if (valg.kilde === 'effekt') {
        this._timerLukket(this.kalkulator.effekt(naa, this.siste.effekt, this.spot));
      } else {
        this._timerLukket(this.kalkulator.tikk(naa));
      }
      this.bilde = this.kalkulator.snapshot(naa, this.spot);
      this.bilde.effekt_w = this.siste.effekt;
      // Et register som bare oppdateres hver time, viser null forbruk helt til timen er over.
      // Effekten summert hittil i timen brukes når den viser mer enn registeret.
      // Lagres med resten av tilstanden (hvert femte minutt, ved timeskift og når appen stopper)
      // — ikke hvert minutt. Etter en omstart fylles tiden siden sist lagring med effekten fra da.
      const fraEffekt = this.timeforbruk.oppdater(naa, this.siste.effekt);
      if (fraEffekt !== null && fraEffekt > (this.bilde.time.kwh ?? 0) + 0.01) {
        this.bilde.time = { kwh: Math.round(fraEffekt * 1000) / 1000, kvalitet: 'fra effekten' };
      }
      this.bilde.maaler = {
        kilde: valg.kilde,
        effekt_w: this.siste.effekt,
        register_kwh: this.siste.energi,
        register_endret: this.siste.energiEndretMs ? new Date(this.siste.energiEndretMs).toISOString() : null,
        lever: liv.lever,
        alder_s: liv.alderS,
      };
      if (valg.stille) this.bilde.problemer.push('kWh-registeret står stille mens huset bruker strøm — regner fra effekten. Sjekk hvilket register som er valgt under Strøm');
      if (register.byttet) this.bilde.merknader.push(`valgt kWh-register (${innst.energiKapabilitet}) er strøm du leverer ut — appen bruker ${register.kap} i stedet. Velg det under Strøm, så forsvinner denne meldingen`);
      else if (register.eksport) this.bilde.problemer.push(`kWh-registeret som er valgt (${innst.energiKapabilitet}) er strøm du leverer ut, ikke forbruket ditt — velg registeret for importert energi under Strøm`);
      this.bilde.maaler.register = register.kap;
      if (innst.maalerEnhet && (liv.grunn === 'utilgjengelig' || liv.grunn === 'taus')) {
        const hva = liv.grunn === 'utilgjengelig' ? 'strømmåleren er ikke tilgjengelig i Homey' : `strømmåleren har ikke meldt noe på ${varighet(liv.alderS)}`;
        const etterpaa = register.kap && !register.eksport ? 'forbruket i mellomtiden hentes fra kWh-registeret når den melder seg igjen' : 'forbruket regnes ikke mens den er borte';
        this.bilde.problemer.push(`${hva} — ${etterpaa}`);
      } else if (valg.kilde === 'ingen' && innst.maalerEnhet) {
        this.bilde.problemer.push('strømmåleren gir ingen verdier — sjekk at den er tilgjengelig i Homey');
      }
      this.bilde.pris.nivaa = this.prisdag(naa).nivaa;
      // Dagens forbruk tas vare på til historikken. Lagres når en ny dag begynner, og ellers en gang i timen.
      const nyDag = dagslogg.oppdater(this.dagslogg, kal.osloDato(naa), this.bilde.idag.kwh, this.bilde.idag.kostnad_kr);
      // Dagen som gikk kan få etterslep: et timeregister melder dagens siste time like etter midnatt.
      const ferdig = this.bilde.forrige_dag;
      const rettet = Boolean(ferdig) && dagslogg.rett(this.dagslogg, ferdig.dato, ferdig.kwh, ferdig.kostnad_kr);
      if (nyDag || rettet || kal.timestart(naa) !== this.dagsloggLagret) {
        this.dagsloggLagret = kal.timestart(naa);
        this.homey.settings.set('dagslogg', this.dagslogg);
      }
      this._flowVedEndring(this.bilde);
      for (const enhet of this._enheter('stromkalkulator')) {
        enhet.oppdater(this.bilde).catch((e) => this.error('Enhet:', e.message));
      }
      return naa;
    }
  }

  /**
   * Motoren har sin egen vakt: feiler den, regnes strømkalkulatoren videre. Har den ikke virket
   * på flere minutter, går appen over til nødregulering (se lib/motorvakt.js).
   */
  async _motorTick(naa, forfeil = null) {
    let hengtSiden = null;
    if (this._motorKjorer) {
      // Et tick som venter på Homey skal ikke få et nytt oppå seg. Men ett som aldri kommer
      // tilbake, skal ikke stoppe styringen for godt: etter ti minutter regnes det som tapt.
      // Kommer det likevel tilbake, avbrytes det (se `gjelder`).
      if (!Motorvakt.henger(naa, this._motorStartet)) {
        // Henger det mens nødreguleringen alt er i gang, prøves den igjen når det er tid for det
        // (se Motorvakt) — ikke først når dette ticket også har hengt i ti minutter.
        if (this.vakt.nod && naa - this._motorStartet >= PROV_IGJEN_MS) await this._motorSvikt(naa, this.vakt.melding, this._motorStartet);
        return;
      }
      hengtSiden = this._motorStartet;
    }
    this._motorKjorer = true;
    this._motorStartet = naa;
    const runde = (this._motorRunde = (this._motorRunde || 0) + 1);
    const gjelder = () => runde === this._motorRunde;
    try {
      if (hengtSiden !== null) await this._motorSvikt(naa, 'Homey har ikke svart på ti minutter', hengtSiden);
      if (!gjelder()) return;
      if (forfeil) throw forfeil;
      const b = await this.motor.tick(naa, gjelder);
      if (!gjelder()) return;
      this._motorFrisk();
      this._motorFlow(b);
      for (const enhet of this._enheter('energimotor')) {
        enhet.oppdater(b).catch((e) => this.error('Enhet:', e.message));
      }
    } catch (e) {
      // Et tick som er tatt over av et nyere, teller ikke: det nye avgjør hvordan det står til.
      if (e && e.avbrutt) {
        this.log('Et tick som hang, er avbrutt: et nyere har tatt over');
        return;
      }
      if (gjelder()) await this._motorSvikt(naa, e && e.message ? e.message : String(e));
      throw e;
    } finally {
      if (gjelder()) this._motorKjorer = false;
    }
  }

  /**
   * Et tick feilet eller hang. Har det vart i flere minutter, kjøres nødreguleringen, og eieren
   * får vite det. Kaster aldri: vakta skal ikke selv kunne velte ticket.
   */
  async _motorSvikt(naa, melding, hengtSiden = null) {
    // Ett forsøk om gangen: et nytt mens det forrige venter på Homey, gjør ingenting bedre.
    if (this._sviktKjorer) return;
    this._sviktKjorer = true;
    try {
      const { nod, forste } = this.vakt.feilet(naa, melding, hengtSiden);
      let tekst = null;
      if (nod) {
        let gjort = null;
        try {
          gjort = await this.motor.nodregulering(naa, forste);
        } catch (e) {
          this.log(`Nødreguleringen lot seg ikke gjennomføre: ${e && e.message ? e.message : e}`);
        }
        tekst = this.vakt.nodGjort(gjort);
      }
      if (!this.vakt.nod) return;
      // Bildet de andre leser, sier at styringen ikke virker — hvert minutt, også når et tick kom
      // langt nok til å lage et nytt bilde før det feilet.
      this.motor.merkSvikt(this.vakt.bilde());
      const b = this.motor.bilde;
      if (b) for (const enhet of this._enheter('energimotor')) enhet.oppdater(b).catch(() => {});
      if (tekst) {
        this.log(`Styringen virker ikke: ${tekst}`);
        this._si(tekst, 'styring_feiler');
      }
    } catch (e) {
      this.log(`Vakta feilet: ${e && e.message ? e.message : e}`);
    } finally {
      this._sviktKjorer = false;
    }
  }

  /** Et tick gikk bra. Kom styringen tilbake fra nødregulering, sies det. */
  _motorFrisk() {
    const varNod = this.vakt.nod;
    const tilbake = this.vakt.gikkBra();
    this.motor.merkSvikt(null);
    if (varNod) this.log('Styringen virker igjen');
    if (!tilbake) return;
    this._si('Styringen virker igjen. Rommene følger varmeplanen som før.', 'styring_virker');
  }

  /** Si fra i tidslinjen og til Flow-kortet «Et varsel ble sendt». */
  _si(tekst, type) {
    try {
      const varsler = this.homey.notifications;
      if (varsler && typeof varsler.createNotification === 'function') Promise.resolve(varsler.createNotification({ excerpt: `Strømstyrer: ${tekst}` })).catch(() => {});
      const kort = this.utloser && this.utloser.varsel;
      if (kort) Promise.resolve(kort.trigger({ tekst, type })).catch(() => {});
    } catch (e) {
      this.log(`Kunne ikke si fra: ${e && e.message ? e.message : e}`);
    }
  }

  /**
   * Regn på nytt med en gang, etter en endring fra innstillingene eller API-et. Uten dette
   * ville svaret vise forrige minutts bilde, og en bryter i Home Assistant ville hoppet tilbake.
   */
  async regnNaa() {
    try {
      this._tickKalkulator();
      await this._motorTick(Date.now());
    } catch (e) {
      this.error('Kunne ikke regne på nytt:', e);
    }
  }

  _motorFlow(b) {
    const f = this.forrige;
    if (f.motorStatus !== undefined && f.motorStatus !== b.status) {
      this.utloser.motor_status_endret.trigger({ status: b.status, forklaring: b.forklaring }).catch(this.error);
    }
    f.motorStatus = b.status;
    const senket = Object.fromEntries(b.soner.filter((p) => p.handling === 'senket').map((p) => [p.key, p]));
    for (const [key, p] of Object.entries(senket)) {
      if (f.senket && !f.senket[key]) this.utloser.rom_senket.trigger({ rom: p.navn, grader: p.senket || 0 }).catch(this.error);
    }
    f.senket = senket;
  }

  _timerLukket(lukket) {
    for (const rad of lukket) {
      if (rad.kwh === null) continue;
      const dato = Object.entries(this.tilstand.doegnmaks || {}).find(([, v]) => v.kw === rad.kwh);
      this.utloser.time_lukket.trigger({ kwh: rad.kwh, ny_topp: Boolean(dato) }).catch(this.error);
    }
    if (lukket.length) {
      // Timeradene trengs bare til de er regnet inn i døgnmaksene.
      const gammel = Date.now() / 1000 - TIMER_BEHOLDES_SEK;
      for (const [k, r] of Object.entries(this.tilstand.maler.timer)) {
        if ((r.start || 0) < gammel) delete this.tilstand.maler.timer[k];
      }
      this._lagre();
    }
  }

  _lagre(alt = false) {
    this.homey.settings.set('tilstand', this.tilstand);
    this.homey.settings.set('timeforbruk', this.timeforbruk.tilstand());
    this.motor.lagre(alt);
    this.hus.lagre();
  }

  // ------------------------------------------------------------------
  //  Flow
  // ------------------------------------------------------------------
  _registrerFlow() {
    const kort = (id) => this.homey.flow.getTriggerCard(id);
    this.utloser = {
      kapasitetsvarsel_paa: kort('kapasitetsvarsel_paa'),
      kapasitetstrinn_endret: kort('kapasitetstrinn_endret'),
      time_lukket: kort('time_lukket'),
      tariff_endret: kort('tariff_endret'),
      pris_endret: kort('pris_endret'),
      motor_status_endret: kort('motor_status_endret'),
      rom_senket: kort('rom_senket'),
      alt_senket: kort('alt_senket'),
      prisnivaa_endret: kort('prisnivaa_endret'),
      bereder_utsatt: kort('bereder_utsatt'),
      reservasjon_klar: kort('reservasjon_klar'),
      bortemodus_endret: kort('bortemodus_endret'),
      noen_kom_hjem: kort('noen_kom_hjem'),
      varsel: kort('varsel'),
      helg_sporsmaal: kort('helg_sporsmaal'),
      bereder_varm: kort('bereder_varm'),
      bereder_ikke_klar: kort('bereder_ikke_klar'),
    };
    const handling = (id, f) => this.homey.flow.getActionCard(id).registerRunListener(async (args) => { await f(args); });
    handling('sett_bortemodus', (args) => this.hus.settBorte(args.modus === 'paa'));
    handling('sett_hjemkomst', (args) => this.hus.settHjemkomst(args.tid));
    handling('forleng_borte', () => this.hus.forleng());
    handling('svar_helg', (args) => this.hus.svarHelg(args.svar));
    handling('sett_ferie', (args) => {
      // Homey gir datoen som «dd-mm-åååå» og klokka som «tt:mm»
      const [dag, mnd, aar] = String(args.dato || '').split('-').map(Number);
      const [time, minutt] = String(args.tid || '13:00').split(':').map(Number);
      const til = Number.isFinite(aar) ? osloTilUtc(aar, mnd, dag, time || 0, minutt || 0) : null;
      this.hus.settFerie(til);
    });
    handling('ferie_uten_dato', () => this.hus.settFerie(null));
    handling('bereder_boost', (args) => this.hus.berederHandling('boost', args.minutter));
    handling('bereder_paa_timer', (args) => this.hus.berederHandling('paa', { timer: args.timer }));
    handling('bereder_paa_til', (args) => this.hus.berederHandling('paa', { til: args.tid }));
    handling('bereder_avbryt', () => this.hus.berederHandling('avbryt'));
    handling('bereder_tving', () => this.hus.berederHandling('tving'));
    handling('sett_ladeautomatikk', (args) => { this.hus.settInnstillinger({ lading: { automatikk: args.modus === 'paa' } }); });
    this.homey.flow.getConditionCard('bortemodus_er_paa').registerRunListener(async () => Boolean(this.hus.hus.t.borte));
    this.homey.flow.getConditionCard('alle_er_borte').registerRunListener(async () => this.hus.hus.alleBorte() === true);
    const rom = async (sok) => this.motor.motor.soner()
      .filter((s) => (s.navn || s.key).toLowerCase().includes(String(sok || '').toLowerCase()))
      .map((s) => ({ name: s.navn || s.key, id: s.key }));
    const overstyr = this.homey.flow.getActionCard('overstyr_rom');
    overstyr.registerArgumentAutocompleteListener('rom', rom);
    overstyr.registerRunListener(async (args) => this.motor.overstyr(args.rom.id, args.temp, args.minutter));
    const fjern = this.homey.flow.getActionCard('fjern_overstyring');
    fjern.registerArgumentAutocompleteListener('rom', rom);
    fjern.registerRunListener(async (args) => this.motor.fjernOverstyring(args.rom.id));
    const hold = this.homey.flow.getActionCard('hold_rom');
    hold.registerArgumentAutocompleteListener('rom', rom);
    hold.registerRunListener(async (args) => this.motor.hold(args.rom.id, args.temp));
    const pause = this.homey.flow.getActionCard('pause_rom');
    pause.registerArgumentAutocompleteListener('rom', rom);
    pause.registerRunListener(async (args) => this.motor.pause(args.rom.id, args.minutter));
    const gjenoppta = this.homey.flow.getActionCard('gjenoppta_rom');
    gjenoppta.registerArgumentAutocompleteListener('rom', rom);
    gjenoppta.registerRunListener(async (args) => this.motor.gjenoppta(args.rom.id));
    handling('lad_naa', (args) => this.hus.ladehandling('naa', { timer: args.timer }));
    handling('lad_billigste', (args) => this.hus.ladehandling('billigst', { antall: args.antall, tid: args.tid }));
    handling('lad_pause_til', (args) => this.hus.ladehandling('pause', { tid: args.tid }));
    handling('lad_vanlig', () => this.hus.ladehandling('vanlig'));
    handling('reserver_effekt', (args) => this.motor.reserver(args.navn, args.watt, args.minutter));
    handling('frigi_reservasjon', (args) => this.motor.frigiReservasjon(args.navn));
    this.homey.flow.getActionCard('sett_skyggemodus').registerRunListener(async (args) => { this.motor.settInnstillinger({ skygge: args.modus === 'paa' }); });
    this.homey.flow.getConditionCard('motor_status_er').registerRunListener(async (args) => Boolean(this.motor.bilde) && this.motor.bilde.status === args.status);
    const betingelse = (id, test) => this.homey.flow.getConditionCard(id).registerRunListener(async (args) => Boolean(this.bilde) && test(this.bilde, args));
    betingelse('prisnivaa_er', (b, args) => b.pris.nivaa === args.nivaa);
    betingelse('tariff_er_dag', (b) => b.nettleie.tariff === 'dag');
    betingelse('norgespris_aktiv', (b) => b.pris.norgespris_aktiv);
    betingelse('kapasitetsvarsel', (b) => b.nettleie.kapasitetsvarsel);
    betingelse('totalpris_over', (b, args) => b.pris.total !== null && b.pris.total > Number(args.grense));
  }

  /**
   * Det én kWh koster time for time i dag og i morgen (kraft etter støtte, pluss energiledd), og
   * prisnivået nå. Regnes én gang i timen. Timer uten kjent spotpris har pris null.
   */
  prisdag(naa) {
    const time = kal.timestart(naa);
    if (this._prisdag && this._prisdag.time === time && this._prisdag.spotAntall === this.spot.intervaller.length) return this._prisdag;
    const d = kal.osloDeler(naa);
    const midnatt = kal.osloTilUtc(d.aar, d.mnd, d.dag, 0);
    const d2 = kal.osloDeler(midnatt + 26 * 3600000);
    const d3 = kal.osloDeler(midnatt + 50 * 3600000);
    const grenser = [midnatt, kal.osloTilUtc(d2.aar, d2.mnd, d2.dag, 0), kal.osloTilUtc(d3.aar, d3.mnd, d3.dag, 0)];
    const fast = Boolean(this.bilde && this.bilde.pris && this.bilde.pris.norgespris_aktiv);
    const pris = (t) => (!fast && this.spot.snitt(t, t + 3600000) === null ? null : Math.round(this.kalkulator.marginalpris(t, this.spot) * 10000) / 10000);
    const dogn = (fra, til) => { const ut = []; for (let t = fra; t < til; t += 3600000) ut.push({ start: t, pris: pris(t) }); return ut; };
    const idag = dogn(grenser[0], grenser[1]);
    const imorgen = dogn(grenser[1], grenser[2]);
    const med = (liste) => { const p = liste.map((x) => x.pris); return liste.map((x) => ({ ...x, nivaa: prisnivaa(p, x.pris) })); };
    const naaTime = idag.find((x) => x.start === time);
    this._prisdag = {
      time, spotAntall: this.spot.intervaller.length,
      idag: med(idag), imorgen: imorgen.some((x) => x.pris !== null) ? med(imorgen) : [],
      nivaa: naaTime ? prisnivaa(idag.map((x) => x.pris), naaTime.pris) : null,
    };
    return this._prisdag;
  }

  _flowVedEndring(b) {
    const f = this.forrige;
    const endret = (nokkel, verdi) => {
      const var_ = f[nokkel];
      f[nokkel] = verdi;
      return var_ !== undefined && var_ !== verdi;
    };
    if (endret('varsel', b.nettleie.kapasitetsvarsel) && b.nettleie.kapasitetsvarsel) {
      this.utloser.kapasitetsvarsel_paa.trigger({ margin: b.nettleie.margin_kw, neste_pris: b.nettleie.neste_trinn_pris || 0 }).catch(this.error);
    }
    if (endret('trinn', b.nettleie.kapasitetstrinn) && b.nettleie.kapasitetsledd !== null) {
      this.utloser.kapasitetstrinn_endret.trigger({ trinn: b.nettleie.kapasitetstrinn, pris: b.nettleie.kapasitetsledd }).catch(this.error);
    }
    if (endret('tariff', b.nettleie.tariff)) {
      this.utloser.tariff_endret.trigger({ tariff: b.nettleie.tariff }).catch(this.error);
    }
    if (endret('nivaa', b.pris.nivaa) && b.pris.nivaa) {
      this.utloser.prisnivaa_endret.trigger({ nivaa: b.pris.nivaa, total: b.pris.total || 0 }).catch(this.error);
    }
    if (endret('total', b.pris.total) && b.pris.total !== null) {
      this.utloser.pris_endret.trigger({ total: b.pris.total, spot: b.pris.spot || 0 }).catch(this.error);
    }
  }

  // ------------------------------------------------------------------
  //  For api.js
  // ------------------------------------------------------------------
  status() {
    return this.bilde || this.kalkulator.snapshot(Date.now(), this.spot);
  }

  priser() {
    const sats = this.kalkulator.satser(Date.now());
    return {
      prisomraade: this.kalkulator.prisomraade(),
      mva: sats.mvaSats,
      timer: this.spot.timepriser(Date.now(), 48).map((t) => ({ start: new Date(t.start).toISOString(), spot_eks_mva: t.pris })),
    };
  }

  nettselskap() {
    return Object.entries(tariffer.nettselskap)
      .filter(([, d]) => d.supported !== false)
      .map(([id, d]) => ({
        id, navn: d.name, prisomraade: d.prisomrade, metode: d.fastledd_metode || 'TRE_DØGNMAX_MND',
        sikringstrinn: (d.fastledd_sikringstrinn || []).map((r) => ({ id: r.id, navn: r.label })),
      }))
      .sort((a, b) => a.navn.localeCompare(b.navn, 'no'));
  }
};
