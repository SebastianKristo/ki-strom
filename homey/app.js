'use strict';

const Homey = require('homey');
const tariffer = require('./lib/tariffer.json');
const { Stromkalkulator, STANDARD_INNSTILLINGER } = require('./lib/stromkalkulator');
const { Spotpriser, hentManglende } = require('./lib/spotpris');
const { velgKilde, velgRegister, rangerRegister } = require('./lib/maalerkilde');
const { osloTilUtc } = require('./lib/kalender');
const kal = require('./lib/kalender');
const { prisnivaa } = require('./lib/prisnivaa');
const dagslogg = require('./lib/dagslogg');
const { Timeforbruk } = require('./lib/timeforbruk');
const { MotorKobling } = require('./kobling/motor');
const { HusKobling } = require('./kobling/hus');

const TICK_MS = 60 * 1000;
const LAGRE_MS = 5 * 60 * 1000;
const SPOT_MS = 30 * 60 * 1000;
const VAER_MS = 20 * 60 * 1000;
const TIMER_BEHOLDES_SEK = 3 * 86400;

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
    this.spot = new Spotpriser(this.homey.settings.get('spot') || []);
    this.tilstand = this.homey.settings.get('tilstand') || {};
    this.dagslogg = this.homey.settings.get('dagslogg') || [];
    this.kalkulator = new Stromkalkulator(this.tilstand, this.innstillinger(), tariffer);
    this.siste = { effekt: null, energi: null, energiMs: null, energiEndretMs: null };
    this.kilde = null;          // 'register' | 'effekt' | 'ingen'
    this.timeforbruk = new Timeforbruk(this.homey.settings.get('timeforbruk'));
    this.forrige = {};          // forrige verdier, for å oppdage endringer til flow-kortene
    this.instanser = [];
    this.bilde = null;
    this.motor = new MotorKobling(this);
    this.hus = new HusKobling(this);

    this._registrerFlow();
    this.homey.settings.on('set', (nokkel) => {
      if (nokkel !== 'innstillinger') return;
      this.kalkulator.settInnstillinger(this.innstillinger());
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

  async _kobleMaaler() {
    for (const i of this.instanser) i.destroy();
    this.instanser = [];
    this.siste = { effekt: null, energi: null, energiMs: null, energiEndretMs: null };
    const innst = this.innstillinger();
    if (!innst.maalerEnhet) return;
    const api = await this.api();
    const enhet = await api.devices.getDevice({ id: innst.maalerEnhet });
    const lytt = (kapabilitet, mottak) => {
      if (!kapabilitet || !(enhet.capabilities || []).includes(kapabilitet)) return;
      const instans = enhet.makeCapabilityInstance(kapabilitet, (verdi) => mottak(Number(verdi)));
      this.instanser.push(instans);
      if (instans.value !== null && instans.value !== undefined) mottak(Number(instans.value));
    };
    lytt(innst.effektKapabilitet, (w) => { this.siste.effekt = w; });
    // Hver registeroppdatering går rett til kalkulatoren: prøvene nær timeskiftet gjør timen «målt».
    // Er et eksportregister valgt og måleren har et for forbruk, brukes det.
    this.register = velgRegister(innst.energiKapabilitet, enhet.capabilities || []);
    lytt(this.register.kap, (kwh) => this._energi(kwh));
    this.log(`Måler: ${enhet.name} (${innst.effektKapabilitet || '–'}, ${this.register.kap || '–'}${this.register.byttet ? `, valgt var ${innst.energiKapabilitet}` : ''})`);
  }

  _energi(kwh) {
    if (!Number.isFinite(kwh)) return;
    const naa = Date.now();
    if (kwh !== this.siste.energi) this.siste.energiEndretMs = naa;
    this.siste.energi = kwh;
    this.siste.energiMs = naa;
    // Mens registeret ikke er til å stole på, regnes det fra effekten (se _tickKalkulator).
    if (this.kilde !== 'effekt') this._timerLukket(this.kalkulator.energi(naa, kwh, this.spot));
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
    const les = (kapabilitet) => {
      const k = kapabilitet && enhet && enhet.capabilitiesObj && enhet.capabilitiesObj[kapabilitet];
      const v = k ? Number(k.value) : NaN;
      return k && k.value !== null && k.value !== undefined && Number.isFinite(v) ? v : null;
    };
    const w = les(innst.effektKapabilitet);
    if (w !== null) this.siste.effekt = w;
    const kwh = les((this.register || {}).kap || innst.energiKapabilitet);
    if (kwh === null || kwh === this.siste.energi) { this.lavereLest = 0; return; }
    // En lest verdi som er LAVERE enn den vi har, er som regel bare eldre enn det lytteren alt
    // har levert. Den tas først på alvor (målerbytte) når den har stått slik i ti minutter.
    if (this.siste.energi !== null && kwh < this.siste.energi) {
      this.lavereLest = (this.lavereLest || 0) + 1;
      if (this.lavereLest < 10) return;
    }
    this.lavereLest = 0;
    this._energi(kwh);
  }

  // ------------------------------------------------------------------
  //  Spotpris
  // ------------------------------------------------------------------
  async _hentSpot() {
    const nye = await hentManglende(this.spot, this.kalkulator.prisomraade(), Date.now(), (adresse) => fetch(adresse));
    if (nye) {
      this.homey.settings.set('spot', this.spot.intervaller);
      this.log(`Hentet ${nye} spotpriser for ${this.kalkulator.prisomraade()}`);
    }
  }

  // ------------------------------------------------------------------
  //  Hovedløkke
  // ------------------------------------------------------------------
  async _tick() {
    try {
      await this._lesMaaler().catch((e) => this.error('Kunne ikke lese måleren:', e.message));
      const naa = this._tickKalkulator();
      this._motorTick(naa).catch((e) => this.error('Motoren feilet:', e));
    } catch (e) {
      this.error('Tick feilet:', e);
    }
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
      const valg = velgKilde({ harRegister: Boolean(register.kap), energi: this.siste.energi, energiEndretMs: this.siste.energiEndretMs, effekt: this.siste.effekt, naa, eksport: register.eksport });
      if (this.kilde && this.kilde !== 'ingen' && valg.kilde !== 'ingen' && valg.kilde !== this.kilde) {
        this.kalkulator.byttKilde(naa);
        this.log(`Forbruket regnes nå fra ${valg.kilde === 'register' ? 'kWh-registeret' : 'effekten'}`);
      }
      this.kilde = valg.kilde;
      if (valg.kilde === 'register') {
        // Registeret mates også fra lytteren når det endrer seg. Her går klokka: timer og måned
        // lukkes, og et register som står stille får en kontrollprøve i ny og ne.
        this._timerLukket(this.kalkulator.energi(naa, this.siste.energi, this.spot));
      } else if (valg.kilde === 'effekt') {
        this._timerLukket(this.kalkulator.effekt(naa, this.siste.effekt, this.spot));
      } else {
        this._timerLukket(this.kalkulator.tikk(naa));
      }
      this.bilde = this.kalkulator.snapshot(naa, this.spot);
      this.bilde.effekt_w = this.siste.effekt;
      // Et register som bare oppdateres hver time, viser null forbruk helt til timen er over.
      // Effekten summert hittil i timen brukes når den viser mer enn registeret.
      const fraEffekt = this.timeforbruk.oppdater(naa, this.siste.effekt);
      this.homey.settings.set('timeforbruk', this.timeforbruk.tilstand());
      if (fraEffekt !== null && fraEffekt > (this.bilde.time.kwh ?? 0) + 0.01) {
        this.bilde.time = { kwh: Math.round(fraEffekt * 1000) / 1000, kvalitet: 'fra effekten' };
      }
      this.bilde.maaler = {
        kilde: valg.kilde,
        effekt_w: this.siste.effekt,
        register_kwh: this.siste.energi,
        register_endret: this.siste.energiEndretMs ? new Date(this.siste.energiEndretMs).toISOString() : null,
      };
      if (valg.stille) this.bilde.problemer.push('kWh-registeret står stille mens huset bruker strøm — regner fra effekten. Sjekk hvilket register som er valgt under Strøm');
      if (register.byttet) this.bilde.merknader.push(`valgt kWh-register (${innst.energiKapabilitet}) er strøm du leverer ut — appen bruker ${register.kap} i stedet. Velg det under Strøm, så forsvinner denne meldingen`);
      else if (register.eksport) this.bilde.problemer.push(`kWh-registeret som er valgt (${innst.energiKapabilitet}) er strøm du leverer ut, ikke forbruket ditt — velg registeret for importert energi under Strøm`);
      this.bilde.maaler.register = register.kap;
      if (valg.kilde === 'ingen' && innst.maalerEnhet) this.bilde.problemer.push('strømmåleren gir ingen verdier — sjekk at den er tilgjengelig i Homey');
      this.bilde.pris.nivaa = this.prisdag(naa).nivaa;
      // Dagens forbruk tas vare på til historikken. Lagres når en ny dag begynner, og ellers en gang i timen.
      const nyDag = dagslogg.oppdater(this.dagslogg, kal.osloDato(naa), this.bilde.idag.kwh, this.bilde.idag.kostnad_kr);
      if (nyDag || kal.timestart(naa) !== this.dagsloggLagret) {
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

  /** Motoren har sin egen vakt: feiler den, regnes strømkalkulatoren videre. */
  async _motorTick(naa) {
    if (this._motorKjorer) return;      // et tick som venter på Homey skal ikke få et nytt oppå seg
    this._motorKjorer = true;
    try {
      const b = await this.motor.tick(naa);
      this._motorFlow(b);
      for (const enhet of this._enheter('energimotor')) {
        enhet.oppdater(b).catch((e) => this.error('Enhet:', e.message));
      }
    } finally {
      this._motorKjorer = false;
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
