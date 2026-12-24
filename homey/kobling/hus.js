'use strict';

const { Hus, STANDARD: HUS_STANDARD } = require('../lib/hus');
const { Bereder, STANDARD: VVB_STANDARD } = require('../lib/vvb');
const vvbvern = require('../lib/vvbvern');
const { Vaner } = require('../lib/vaner');
const hk = require('../lib/hanklevarmer');
const { Lading, STANDARD: LADING_STANDARD } = require('../lib/lading');
const { Lys } = require('../lib/lys');
const { osloDeler, osloTilUtc } = require('../lib/kalender');

/** Neste gang klokka er «tt:mm» i Oslo, etter `naa`. */
function nesteKlokkeslett(tid, naa) {
  const [time, minutt] = String(tid || '').split(':').map(Number);
  if (!(time >= 0 && time <= 23) || !(minutt >= 0 && minutt <= 59)) throw new Error(`Ugyldig klokkeslett: ${tid}`);
  // Kalenderdager, ikke døgn på 24 timer: natta før sommertid er døgnet 23 timer, og da hoppet
  // «07:00» sett fra kl. 23:30 over en hel dag.
  const d = osloDeler(naa);
  for (const dogn of [0, 1, 2]) {
    const ms = osloTilUtc(d.aar, d.mnd, d.dag + dogn, time, minutt);
    if (ms > naa) return ms;
  }
  return naa + 24 * 3600000;
}

/**
 * Et tall slik det kommer fra en Flow eller API-et: et tall, eller tekst som er et tall. Alt
 * annet er ikke et tall — også null, '' og true, som Number() leser som 0 og 1.
 */
const strengtTall = (v) => (typeof v === 'number' ? v : typeof v === 'string' && v.trim() !== '' ? Number(v) : NaN);

/** En varighet som kan mangle: standarden når den ikke er oppgitt, ellers et tall innenfor grensene. */
function varighet(verdi, standard, lavest, hoyest, hva) {
  if (verdi === undefined || verdi === null || verdi === '') return standard;
  const n = strengtTall(verdi);
  if (!(n >= lavest && n <= hoyest)) throw new Error(`${hva} må være mellom ${lavest} og ${hoyest}`);
  return n;
}

const VARSLES = new Set(['borte_paa', 'kom_hjem', 'kom_ikke', 'ikke_klar', 'feil', 'bereder_av']);

/** Forutsetningene for lastflytting lagres som det de er: et tall, et ja og ett av to svar. */
function ryddVvb(vvb, forrige) {
  const v = { ...vvb };
  const t = v.termostatC === null || v.termostatC === undefined || v.termostatC === '' ? NaN : Number(v.termostatC);
  v.termostatC = Number.isFinite(t) && t > 0 ? Math.round(t) : null;
  v.fastMontert = v.fastMontert === true;
  v.utfallSikring = vvbvern.utfallssvar(v.utfallSikring);
  // To av bekreftelsene gjelder releet selv. Byttes releet, følger de ikke med over til det nye:
  // de må bekreftes på nytt, og til da står det nye releet på.
  const gammelt = forrige && forrige.bryter && forrige.bryter.enhet;
  if (gammelt && (!v.bryter || v.bryter.enhet !== gammelt)) {
    if (forrige.fastMontert === true) v.fastMontert = false;
    if (forrige.utfallSikring) v.utfallSikring = null;
  }
  // Når ble de bekreftet? Står til noe av det endres, så det går an å se hva som lå til grunn.
  const noekkel = JSON.stringify([v.termostatC, v.fastMontert, v.utfallSikring, v.effekt && v.effekt.enhet, v.bryter && v.bryter.enhet]);
  const foer = forrige ? JSON.stringify([forrige.termostatC, forrige.fastMontert, forrige.utfallSikring, forrige.effekt && forrige.effekt.enhet, forrige.bryter && forrige.bryter.enhet]) : null;
  if (noekkel !== foer || !v.forutsetningerSatt) v.forutsetningerSatt = new Date().toISOString();
  return v;
}
const klokke = (ms) => { const d = osloDeler(ms); return `${String(d.time).padStart(2, '0')}:${String(d.minutt).padStart(2, '0')}`; };

/**
 * Koblingen mellom huset (personer, bortemodus, bereder, håndklevarmer — ren logikk i lib/)
 * og Homey: leser hvem som er hjemme, slår releer av og på, og sier fra når noe skjer.
 */
class HusKobling {
  constructor(app) {
    this.app = app;
    this.homey = app.homey;
    this.tilstand = this.homey.settings.get('hus_tilstand') || {};
    for (const k of ['hus', 'vvb', 'vaner', 'lading', 'lys', 'hanklevarmer']) this.tilstand[k] = this.tilstand[k] || {};
    const innst = this.innstillinger();
    this.hus = new Hus(this.tilstand.hus, innst);
    this.bereder = new Bereder(this.tilstand.vvb, innst.vvb);
    this.vaner = new Vaner(this.tilstand.vaner);
    this.lading = new Lading(this.tilstand.lading, innst.lading);
    this.lys = new Lys(this.tilstand.lys, innst.lys);
    this.bilde = null;
    this.sistSkrevet = {};
  }

  innstillinger() {
    const lagret = this.homey.settings.get('hus') || {};
    const vvb = { ...VVB_STANDARD, ...(lagret.vvb || {}) };
    // Et svar fra en utviklingsversjon («godtatt») leses som det det betyr nå: releet har ingen sikring.
    vvb.utfallSikring = vvbvern.utfallssvar(vvb.utfallSikring);
    return {
      ...HUS_STANDARD, ...lagret,
      vvb,
      hanklevarmer: { ...hk.STANDARD, ...(lagret.hanklevarmer || {}) },
      lading: { ...LADING_STANDARD, ...(lagret.lading || {}) },
      lys: Array.isArray(lagret.lys) ? lagret.lys : [],
    };
  }

  settInnstillinger(endringer) {
    const naa = this.innstillinger();
    const ny = { ...naa };
    for (const k of Object.keys(HUS_STANDARD)) {
      if (endringer && Object.prototype.hasOwnProperty.call(endringer, k)) ny[k] = endringer[k];
    }
    if (endringer && endringer.vvb) {
      ny.vvb = ryddVvb({ ...naa.vvb, ...endringer.vvb }, naa.vvb);
      // Byttes eller fjernes releet mens appen har slått det av, skal det gamle ikke bli stående av.
      const gammel = naa.vvb.bryter;
      if (gammel && gammel.enhet && (!ny.vvb.bryter || ny.vvb.bryter.enhet !== gammel.enhet) && this.bereder.m.slo_av_ms) {
        this.tilstand.slippes = { enhet: gammel.enhet, kap: gammel.kap || 'onoff', forsok: 0 };
        this.bereder.m.slo_av_ms = null;
      }
    }
    if (endringer && endringer.hanklevarmer) ny.hanklevarmer = { ...naa.hanklevarmer, ...endringer.hanklevarmer };
    if (endringer && endringer.lading) ny.lading = { ...naa.lading, ...endringer.lading };
    if (endringer && Array.isArray(endringer.lys)) ny.lys = endringer.lys;
    this.homey.settings.set('hus', ny);
    this.hus.settInnstillinger(ny);
    this.bereder.settInnstillinger(ny.vvb);
    this.lading.settInnstillinger(ny.lading);
    this.lys.settRegler(ny.lys);
    return ny;
  }

  lagre() {
    this.homey.settings.set('hus_tilstand', this.tilstand);
  }

  // ------------------------------------------------------------------
  //  Lesing
  // ------------------------------------------------------------------
  /**
   * Det en enhet melder, eller null. En enhet Homey melder som utilgjengelig, har ikke svart: det
   * som står igjen på den, er det siste den meldte før den falt ut — ikke en måling. For releet og
   * effektmåleren til berederen ville et gammelt tall blitt lest som at berederen står på og
   * varmer (eller ikke), uten at noen vet det. Da er svaret null: «svarer ikke».
   *
   * `ogsaaGammel` gir det sist meldte likevel. Det brukes der et gammelt svar er tryggere enn
   * ikke noe svar: bilens batterinivå og «tilkoblet» (se _ladermaalinger), og hvem som er hjemme
   * (en sporing som faller ut, skal verken sende huset i bortemodus eller ønske velkommen hjem).
   */
  static verdi(enheter, kilde, ogsaaGammel = false) {
    if (!kilde || !kilde.enhet) return null;
    const e = enheter[kilde.enhet];
    if (!e || (e.available === false && !ogsaaGammel)) return null;
    const k = e.capabilitiesObj && e.capabilitiesObj[kilde.kap];
    return k && k.value !== undefined ? k.value : null;
  }

  /** Hvem er hjemme: {key: true|false|null}. Kilden er en Homey-bruker, en logikkvariabel eller en enhet. */
  async tilstede(enheter) {
    const personer = this.hus.i.personer;
    const typer = new Set(personer.map((p) => p.kilde && p.kilde.type));
    const api = await this.app.api();
    const brukere = typer.has('bruker') ? await api.users.getUsers().catch(() => ({})) : {};
    const variabler = typer.has('variabel') ? await api.logic.getVariables().catch(() => ({})) : {};
    const ut = {};
    for (const p of personer) {
      const k = p.kilde || {};
      let v = null;
      if (k.type === 'bruker' && brukere[k.id]) v = brukere[k.id].present;
      else if (k.type === 'variabel' && variabler[k.id]) v = variabler[k.id].value;
      else if (k.type === 'enhet') v = HusKobling.verdi(enheter, { enhet: k.id, kap: k.kap }, true);
      ut[p.key] = v === true || v === 'home' || v === 'on' ? true : v === false || v === 'not_home' || v === 'off' ? false : null;
    }
    return ut;
  }

  // ------------------------------------------------------------------
  //  Hovedløkke
  // ------------------------------------------------------------------
  /**
   * Kjøres før motoren i hvert tick. Returnerer det motoren trenger:
   * {kontekst, reservertKw, annetStyrtW, vaner}.
   */
  async tick(naa, enheter, motorstatus) {
    this.sisteTick = naa;       // det nyeste ticket: et eldre som fortsatt henger, får ikke skrive (se _bryter)
    const innst = this.innstillinger();
    // Det motoren sist regnet ut sier om oppvarmingen til hjemkomst er i gang, og om rommene er varme.
    const rom = (this.app.motor.bilde && this.app.motor.bilde.soner) || [];
    // «Oppvarmingen til hjemkomst har startet» gjelder først når et rom varmes mot temperaturen
    // det skal ha når dere kommer. Varmeplanen får på egen hånd legge et rom litt over kravet i
    // en billig time (`planOppGrader`): det er ikke oppvarming til hjemkomst, og ga varselet
    // nesten et døgn for tidlig. Derfor må målet ligge tydelig over det planen får til alene
    // (og minst 0,4 °C over kravet, som før).
    const overPlan = Math.max(0.4, (Number(this.app.motor.innstillinger().planOppGrader) || 0) + 0.25);
    const bildeTid = this.app.motor.bilde ? Date.parse(this.app.motor.bilde.tid) : NaN;
    const varme = {
      // Når rommene ble regnet ut. Kravet ved hjemkomst gjelder først i bildet som er regnet
      // ut etter at klokka er slagen — før det står bortetemperaturen der.
      ms: Number.isFinite(bildeTid) ? bildeTid : null,
      forvarmer: rom.some((p) => p.settpunkt !== null && p.mal > p.krav + overPlan || /Hjemkomst/.test(p.grunn || '')),
      kalde: rom.filter((p) => p.temp !== null && p.krav !== null && p.temp < p.krav - 0.7).map((p) => ({ navn: p.navn, temp: p.temp, krav: p.krav })),
    };
    const hendelser = this.hus.tick(naa, await this.tilstede(enheter), this.vaner, varme);
    const kontekst = this.hus.kontekst(naa, this.vaner);
    kontekst.trangt = motorstatus === 'rod' || motorstatus === 'kritisk';
    kontekst.norgespris = Boolean(this.app.bilde && this.app.bilde.pris && this.app.bilde.pris.norgespris_aktiv);
    kontekst.husinnst = innst;
    // Skyggemodus og «styringen av» gjelder alt appen styrer: da observeres det bare.
    const motorinnst = this.app.motor.innstillinger();
    const kanStyre = Boolean(motorinnst.aktiv) && !motorinnst.skygge;
    kontekst.kanStyre = kanStyre;

    // --- Bereder ---
    let reservertKw = 0;
    let annetStyrtW = 0;
    let umaaltStyrt = false;        // noe appen styrer, trekker strøm uten å være målt
    let berederW = null;
    let berederbilde = null;
    // Et relé som er byttet ut i innstillingene mens appen hadde slått det av, slås på igjen.
    // Svarer det ikke, prøves det hvert minutt i en time før eieren får beskjed.
    const gammelt = this.tilstand.slippes;
    if (gammelt) {
      const ok = await this._slipp(enheter[gammelt.enhet], gammelt, naa, 'releet er byttet ut i innstillingene', false);
      gammelt.forsok = (gammelt.forsok || 0) + 1;
      if (ok || gammelt.forsok >= 60) {
        if (!ok) hendelser.push({ type: 'feil', tekst: 'Releet som før styrte berederen, sto av da det ble byttet ut i innstillingene, og appen har ikke fått slått det på. Slå det på selv hvis det fortsatt er koblet til berederen.' });
        this.tilstand.slippes = null;
        this.lagre();
      }
    }
    if (this.bereder.konfigurert()) {
      const raa = HusKobling.verdi(enheter, innst.vvb.bryter);
      const bryter = raa === null ? null : Boolean(raa);
      const e = HusKobling.verdi(enheter, innst.vvb.effekt);
      const effektW = e === null || !Number.isFinite(Number(e)) ? null : Number(e);
      // Appen har ikke lenger hånd om releet (skyggemodus, styringen av, automatikken av), men
      // det står av fordi appen slo det av: da slås det på, og berederens termostat tar over.
      if (this.bereder.maaSlippes(bryter) && (!kanStyre || !innst.vvb.prisstyring)) {
        const hvorfor = !motorinnst.aktiv ? 'styringen er slått av' : motorinnst.skygge ? 'skyggemodus er slått på' : 'automatikken for berederen er slått av';
        if (await this._slipp(enheter[innst.vvb.bryter.enhet], innst.vvb.bryter, naa, hvorfor)) {
          hendelser.push({ type: 'bereder_sluppet', varsle: true, tekst: `Appen styrer ikke lenger berederen (${hvorfor}). Releet er slått på, så berederens egen termostat styrer.` });
        }
      }
      // Releet svarer ikke, og det var appen som sist slo det av: da vet ingen om berederen får
      // strøm. Appen ber releet slå seg PÅ (tryggeste tilstand), også i skyggemodus og med
      // styringen av — det er appens eget av-slag som ryddes opp. Ansvaret står til releet er sett på.
      if (bryter === null && this.bereder.maaSlippesBlindt(naa)) {
        const ok = await this._slipp(enheter[innst.vvb.bryter.enhet], innst.vvb.bryter, naa, 'releet svarer ikke', false);
        if (this.bereder.bedtBlindt(naa, ok)) {
          hendelser.push({ type: 'bereder_sluppet', varsle: true, tekst: 'Releet til berederen svarer ikke, og det var appen som sist slo det av. Appen har bedt det slå seg på igjen, men kan ikke se om det virket før releet svarer. Se etter at det står på.' });
        }
      }
      const r = this.bereder.tick({ ms: naa, bryter, effektW, spot: this.app.spot, kontekst });
      hendelser.push(...r.hendelser);
      berederbilde = r.bilde;
      // Gjenoppvarmingen utsettes fordi timen er trang: sies fra høyst én gang i timen.
      if (berederbilde.utsatt && !this.berederUtsatt && naa - (this.berederUtsattMs || 0) >= 3600000) {
        this.berederUtsattMs = naa;
        this.app.utloser.bereder_utsatt.trigger({ grunn: berederbilde.forklaring }).catch(this.app.error);
      }
      this.berederUtsatt = Boolean(berederbilde.utsatt);
      // Tilstanden lagres i det releet slås av eller på — ikke først ved neste jevnlige lagring.
      // Går strømmen eller krasjer appen like etter et av-slag, skal den ved omstart vite at det
      // var den som slo av (`slo_av_ms`): det er det som gjør at releet slippes på når appen
      // ikke lenger styrer.
      if (r.paa !== null && await this._bryter(enheter, innst.vvb.bryter, r.paa, 'vvb', naa)) this.lagre();
      // Berederens regler har gått i dette ticket (se slippVedSvikt).
      this.berederStyrtMs = naa;
      reservertKw = this.bereder.reservasjon(naa, r.paa ?? bryter, effektW, kontekst).kw;
      // Det berederen trekker, tas ut av husets øvrige forbruk (så mønsteret som læres ikke får
      // det med). Da er reservasjonen det eneste stedet trekket telles i timen, og den skal stå
      // urørt: trekkes det målte fra her også, regnes berederen ikke med noe sted.
      if (effektW !== null) { berederW = effektW; annetStyrtW += effektW; } else umaaltStyrt = true;
    }

    // --- Håndklevarmer ---
    let hanklebilde = null;
    const h = innst.hanklevarmer;
    if (h.styr && h.bryter && h.bryter.enhet) {
      // Bevegelse eller dusj på badet: håndklevarmeren slås på, og appen lærer når badet pleier å brukes.
      const bevegelse = h.naervaer && h.naervaer.enhet ? HusKobling.verdi(enheter, h.naervaer) : null;
      const fukt = h.fukt && h.fukt.enhet ? HusKobling.verdi(enheter, h.fukt) : null;
      hk.bruk(this.tilstand.hanklevarmer, naa, { bevegelse: bevegelse === null ? null : Boolean(bevegelse), fukt: fukt === null ? null : Number(fukt) });
      const onske = hk.skalPaa(naa, h, kontekst, this.tilstand.hanklevarmer);
      const raa = HusKobling.verdi(enheter, h.bryter);
      const erPaa = raa === null ? null : Boolean(raa);
      // Settes ved skiftene, ikke fortløpende: det du selv slår av eller på, står til neste skifte.
      const skal = hk.skriv(this.tilstand.hanklevarmer, naa, onske.paa, erPaa);
      if (skal !== null) await this._bryter(enheter, h.bryter, skal, 'hanklevarmer', naa);
      const manuelt = erPaa !== null && erPaa !== onske.paa && skal === null;
      hanklebilde = { paa: erPaa ?? onske.paa, onsket: onske.paa, grunn: manuelt ? `Slått ${erPaa ? 'på' : 'av'} for hånd — står til neste skifte (${onske.grunn.toLowerCase()})` : onske.grunn };
    }

    // --- Elbil: det bilen trekker er styrt last, ikke husets øvrige forbruk ---
    if (this.lading.konfigurert()) {
      const l = this._ladermaalinger(enheter, innst.lading);
      annetStyrtW += this.lading.styrtW(l.pa, l.maaltKw);
      // Styrer appen laderen, og bilen lader uten at det måles (ingen måler, eller måleren har
      // falt ut), trekkes bare et anslag fra. Svarer ikke laderen, trekkes ingenting fra, og
      // ingen vet om bilen lader. I begge tilfeller er «resten» ikke bare det appen ikke styrer.
      if (this.lading.i.automatikk && (l.pa === null || (l.pa && l.maaltKw === null))) umaaltStyrt = true;
      // Under minstenivået går bilen foran varmen. Plassen til laveste trinn meldes for seg:
      // motoren holder den av bare når bilen faktisk får ladet med den (se Motor.fordel).
      this.ladeForrangKw = this.lading.forrang({ ms: naa, ...l });
    } else {
      this.ladeForrangKw = 0;
    }

    await this._hendelser(hendelser, kontekst);
    const hus = this.hus.bilde(naa, this.vaner);
    this.bilde = {
      ...hus,
      hjemkomst_kl: hus.hjemkomst ? klokke(Date.parse(hus.hjemkomst)) : null,
      bereder: berederbilde,
      hanklevarmer: hanklebilde,
      lading: this.bilde ? this.bilde.lading : null,
      lys: this.bilde ? this.bilde.lys : {},
      vaner: this.vaner.bilde(),
      forslag: this.vaner.forslag({ dagStart: this.app.motor.innstillinger().dagStart, hjemkomstUkedag: innst.hjemkomstUkedag, hjemkomstTid: innst.hjemkomstTid }),
    };
    // rentAnnet: alt appen styrer utenom rommene er målt, så det ikke ligger i husets øvrige forbruk.
    return { kontekst, reservertKw, forrangKw: this.ladeForrangKw || 0, annetStyrtW, rentAnnet: !umaaltStyrt, berederW, vaner: this.vaner };
  }

  /**
   * Energien bilen kan ta i resten av klokketimen uten at varmen må vike, og anslaget for
   * neste time: {friKwh, minutterIgjen, friNesteKwh} (se Lading.friKwh og Lading.friNesteKwh).
   * Ukjent (null) når motoren ikke har et sikkert timeregnskap.
   * @param {number} bilensKw effekten motoren har til overs til bilen som jevn effekt (kan være under null)
   */
  static timensEnergi(naa, motorbilde, bilensKw) {
    const minutterIgjen = Lading.minutterIgjen(naa);
    const friKwh = Lading.friKwh(motorbilde && motorbilde.budsjett, minutterIgjen, bilensKw);
    if (friKwh === null) return { friKwh: null, minutterIgjen: null, friNesteKwh: null };
    return { friKwh, minutterIgjen, friNesteKwh: Lading.friNesteKwh(motorbilde.budsjett, bilensKw) };
  }

  /**
   * Det laderen og bilen melder. En lader Homey melder som utilgjengelig, har ikke svart: det som
   * står igjen på den, er det siste den meldte før den falt ut — ikke en måling. Da er bryteren
   * ukjent (laderen røres ikke, ingen ladeeffekt holdes utenfor husets forbruk, og ingenting
   * holdes av til bilen), og en effektmåler som har falt ut gir ingen måling (`maalerUte`).
   *
   * Batterinivå og «tilkoblet» leses som før også når bilen ikke svarer: uten dem ville ladingen
   * gått uten øvre grense, eller startet for en bil som sist meldte at den ikke sto i laderen.
   */
  _ladermaalinger(enheter, l) {
    const tall = (kilde, gammel = false) => { const v = HusKobling.verdi(enheter, kilde, gammel); return v === null || !Number.isFinite(Number(v)) ? null : Number(v); };
    const jaNei = (kilde, gammel = false) => { const v = HusKobling.verdi(enheter, kilde, gammel); return v === null ? null : Boolean(v); };
    const faltUt = (kilde) => Boolean(kilde && kilde.enhet && enheter[kilde.enhet] && enheter[kilde.enhet].available === false);
    const maalerUte = faltUt(l.effekt);
    const w = tall(l.effekt);
    return { pa: jaNei(l.bryter), maaltKw: w === null ? null : w / 1000, maalerUte, soc: tall(l.soc, true), tilkoblet: l.tilkoblet && l.tilkoblet.enhet ? jaNei(l.tilkoblet, true) : null };
  }

  /**
   * Kjøres etter motoren i hvert tick: bilen får effekten varmen ikke bruker, og lysreglene går.
   * Endrer `motorbilde` så det viser hva ladingen tar.
   */
  async etterMotor(naa, enheter, motorbilde) {
    const innst = this.innstillinger();
    if (this.lading.konfigurert()) {
      const l = this._ladermaalinger(enheter, innst.lading);
      // Er timen i ferd med å sprekke, stoppes laderen uten å vente på minste på-tid (se Lading.vurder).
      l.trangt = motorbilde.status === 'rod' || motorbilde.status === 'kritisk';
      // «Billigste timer»: velges på nytt hvert tick, så morgendagens priser kommer med når de er publisert.
      const vindu = this.lading.vindustimer(naa);
      if (vindu.length) {
        const spot = this.app.spot;
        this.lading.settTimer(naa, vindu.map((t) => ({ start: t, pris: spot.snitt(t, t + 3600000) === null ? null : this.app.kalkulator.marginalpris(t, spot) })));
      }
      // Plassen motoren holdt av til bilen foran varmen, er bilens egen: den legges tilbake her.
      // Det regnes fra balansen, ikke fra «ledig»: «ledig» stopper på null, og da ville bilen
      // fått ladet på effekt som ikke finnes når timen alt er for full.
      const underMinste = (this.ladeForrangKw || 0) > 0;
      const forrangKw = motorbilde.forrang_kw ?? (this.ladeForrangKw || 0);
      const igjen = motorbilde.balanse_kw ?? motorbilde.ledig_kw ?? 0;
      const v = this.lading.vurder({ ms: naa, ledigKw: Math.max(0, igjen + forrangKw), forrang: underMinste, ...l, ...HusKobling.timensEnergi(naa, motorbilde, igjen + forrangKw) });
      let skrevet = true;
      if ((v.handling === 'start' || v.handling === 'endre') && !this.lading.bareBryter()) skrevet = await this._bryter(enheter, innst.lading.strom, v.trinn, 'lading_strom', naa, true);
      // Lot ikke ladestrømmen seg sette, slås ikke laderen på: da ville den startet på strømmen
      // den sist sto på (kanskje 16 A når det var plass til 6). Det prøves igjen i neste tick.
      if (v.handling === 'start' && skrevet) skrevet = await this._bryter(enheter, innst.lading.bryter, true, 'lading', naa, true);
      if (v.handling === 'stopp') skrevet = await this._bryter(enheter, innst.lading.bryter, false, 'lading', naa, true);
      if (skrevet) this.lading.utfort(v, naa);
      // Når laderen ble slått av og på, lagres med en gang: minste på- og av-tid skal gjelde
      // også om appen starter på nytt før neste jevnlige lagring. En lader som ikke følger
      // kommandoen, får den samme hvert minutt: da lagres det bare første gang.
      const brytes = v.handling === 'start' || v.handling === 'stopp';
      if (skrevet && brytes && this.ladeLagret !== v.handling) this.lagre();
      if (skrevet || !brytes) this.ladeLagret = brytes ? v.handling : null;
      // «Timen ligger an til» er motorens tall for huset. Bilen tar det som er til overs, og er
      // ikke med der (annet enn plassen som er holdt av til laveste trinn). Det den ventes å ta
      // resten av timen, legges til her — husets eget tall står igjen ved siden av.
      const husTime = motorbilde.forventet_time_kwh;
      if (Number.isFinite(husTime)) {
        const t = Lading.minutterIgjen(naa) / 60;
        const lader = v.handling === 'start' || v.handling === 'hold' || v.handling === 'endre';
        let medBil = husTime;
        if (v.okt) medBil = Math.max(husTime, Lading.timenMedOkt(motorbilde.budsjett, t * 60, igjen + forrangKw, this.lading.kwFor(this.lading.i.trinn[0])) ?? husTime);
        else if (lader) medBil = husTime + Math.max(v.kw - forrangKw, 0) * t;
        medBil = Math.round(medBil * 100) / 100;
        motorbilde.forventet_time_hus_kwh = husTime;
        motorbilde.forventet_time_kwh = medBil;
        if (medBil - husTime >= 0.05 && typeof motorbilde.forklaring === 'string') motorbilde.forklaring += ` Med ladingen av bilen: ca. ${medBil} kWh.`;
      }
      const md = this.lading.modus(naa);
      this.bilde.lading = {
        ...v, satt_trinn: this.lading.m.satt_trinn, soc: l.soc, maalt_kw: l.maaltKw, forrang: underMinste, min_soc: Number(innst.lading.minSoc) || 0,
        modus: md ? { type: md.type, til: new Date(md.tilMs).toISOString(), timer: (md.timer || []).map((t) => new Date(t).toISOString()) } : null,
      };
      motorbilde.lading_kw = v.kw;
      motorbilde.ledig_kw = Math.max(0, Math.round((igjen + forrangKw - v.kw) * 100) / 100);
    }

    const regler = this.lys.regler;
    if (regler.length) {
      const lys = {};
      for (const r of regler) {
        const e = enheter[r.lys];
        const k = e && e.capabilitiesObj;
        const n = r.naervaer && r.naervaer.enhet ? enheter[r.naervaer.enhet] : null;
        const nk = n && n.capabilitiesObj && n.capabilitiesObj[r.naervaer.kap];
        lys[r.key] = {
          pa: k && k.onoff && k.onoff.value !== undefined && k.onoff.value !== null ? Boolean(k.onoff.value) : null,
          dim: k && k.dim ? Number(k.dim.value) : null,
          dimbar: Boolean(k && k.dim),
          naervaer: nk && nk.value !== null && nk.value !== undefined ? Boolean(nk.value) : null,
          naervaerEndretMs: nk && nk.lastUpdated ? Date.parse(nk.lastUpdated) || null : null,
        };
      }
      const motor = this.app.motor.innstillinger();
      const r = this.lys.tick({ ms: naa, lys, innst: motor });
      for (const h of r.handlinger) {
        const regel = regler.find((x) => x.key === h.key);
        if (h.type === 'av') await this._bryter(enheter, { enhet: regel.lys, kap: 'onoff' }, false, `lys_${h.key}`, naa, true);
        else await this._bryter(enheter, { enhet: regel.lys, kap: 'dim' }, h.verdi, `lys_${h.key}`, naa, true);
      }
      this.bilde.lys = r.status;
    }
  }

  /**
   * Slipp berederen: slå releet PÅ og la termostaten styre. Brukes når appen gir fra seg et
   * relé den selv har slått av. Dette er den ene kommandoen som også sendes i skyggemodus:
   * å la berederen bli stående av fordi appen sluttet å styre, er verre enn én kommando.
   * @param {boolean} gjeldende releet er det som er valgt for berederen nå (ikke et som er byttet ut)
   */
  async _slipp(enhet, kilde, naa, hvorfor, gjeldende = true) {
    if (!enhet) return false;
    try {
      await enhet.setCapabilityValue({ capabilityId: (kilde && kilde.kap) || 'onoff', value: true });
      // Bare releet som styrer berederen nå, hører til tilstanden styringen bruker.
      if (gjeldende) this.bereder.sluppet(naa, `sluppet på — ${hvorfor}`);
      this.app.log(`${enhet.name}: på (sluppet — ${hvorfor})`);
      this.lagre();
      return true;
    } catch (feil) {
      this.app.log(`Kunne ikke slippe ${enhet.name} på: ${feil.message}`);
      return false;
    }
  }

  /**
   * Appen stopper (oppdatering, omstart, avinstallering): et relé den har slått av, slås på.
   * Etter beste evne — Homey garanterer ikke at dette rekker å gå, og ved krasj eller
   * strømbrudd kalles det ikke. Derfor trengs en sikring i selve releet også.
   */
  async slippVedStopp(fristMs = 4000) {
    if (!this.bereder.konfigurert() || !this.bereder.m.slo_av_ms) return false;
    const kilde = this.innstillinger().vvb.bryter;
    const jobb = (async () => {
      const api = await this.app.api();
      const enhet = await api.devices.getDevice({ id: kilde.enhet });
      const kap = enhet && enhet.capabilitiesObj && enhet.capabilitiesObj[kilde.kap || 'onoff'];
      if (!kap || kap.value !== false) return false;
      return this._slipp(enhet, kilde, Date.now(), 'appen stopper');
    })();
    let tidtaker;
    const frist = new Promise((ferdig) => { tidtaker = setTimeout(() => ferdig(false), fristMs); });
    try {
      return await Promise.race([jobb.catch(() => false), frist]);
    } finally {
      clearTimeout(tidtaker);
    }
  }

  /**
   * Styringen har ikke virket på flere minutter (se MotorKobling.nodregulering): et relé appen
   * har slått av, slås på, så berederens egen termostat tar over. Gjelder også i skyggemodus —
   * det er appens eget av-slag som ryddes opp — og også når releet ikke sier hva det står på:
   * da bes det slå seg på, men ansvaret står til noen har sett at det virket (som ellers, se
   * Bereder.bedtBlindt). Bruker bare innstillingene og releet, ikke noe et vanlig tick regner ut.
   *
   * Går berederens egne regler fortsatt hvert minutt (det er en annen del av styringen som
   * svikter), røres ikke releet: da er berederen under vanlig styring, og et relé som ble
   * sluppet på her, ville blitt slått av igjen minuttet etter.
   *
   * @returns {Promise<'ingenting'|'styres'|'paa'|'sluppet'|'bedt'|'feilet'>} 'ingenting': appen
   *   hadde ikke slått det av. 'styres': berederens regler går som før. 'paa': releet står alt på.
   */
  async slippVedSvikt(naa, fristMs = 10000) {
    if (!this.bereder.konfigurert() || !this.bereder.m.slo_av_ms) return 'ingenting';
    if (Number.isFinite(this.berederStyrtMs) && naa >= this.berederStyrtMs && naa - this.berederStyrtMs < 3 * 60000) return 'styres';
    const kilde = this.innstillinger().vvb.bryter;
    const kapId = (kilde && kilde.kap) || 'onoff';
    let utlopt = false;
    const jobb = (async () => {
      const api = await this.app.api();
      const enhet = await api.devices.getDevice({ id: kilde.enhet });
      // Svarte Homey først etter fristen, sendes ingenting: da er det alt meldt at det ikke gikk,
      // og neste forsøk kommer om to minutter.
      if (utlopt) return 'feilet';
      const kap = enhet && enhet.capabilitiesObj && enhet.capabilitiesObj[kapId];
      if (!kap) return 'feilet';
      // Et relé Homey melder som utilgjengelig, sier ikke hva det står på nå.
      const verdi = enhet.available === false ? null : kap.value;
      if (verdi === true) return 'paa';       // noen har alt slått det på
      if (verdi === false) return (await this._slipp(enhet, kilde, naa, 'styringen virker ikke')) ? 'sluppet' : 'feilet';
      let ok = false;
      try {
        await enhet.setCapabilityValue({ capabilityId: kapId, value: true });
        ok = true;
        this.app.log(`${enhet.name}: bedt om å slå seg på (styringen virker ikke) — releet svarer ikke, så det er ikke sett om det virket`);
      } catch (feil) {
        this.app.log(`Kunne ikke slå på ${enhet.name}: ${feil.message}`);
      }
      this.bereder.bedtBlindt(naa, ok);
      this.lagre();
      return ok ? 'bedt' : 'feilet';
    })();
    let tidtaker;
    const frist = new Promise((ferdig) => { tidtaker = setTimeout(() => { utlopt = true; ferdig('feilet'); }, fristMs); });
    try {
      return await Promise.race([jobb.catch(() => 'feilet'), frist]);
    } finally {
      clearTimeout(tidtaker);
    }
  }

  async _bryter(enheter, kilde, paa, navn, naa, alltid = false) {
    const e = kilde && enheter[kilde.enhet];
    if (!e) return false;
    // Et tick som hang så lenge at et nyere har tatt over (se app._motorTick), skal ikke
    // sende det det regnet ut for lenge siden.
    if (Number.isFinite(this.sisteTick) && naa < this.sisteTick) return false;
    // Skyggemodus gjelder alt appen styrer, ikke bare termostatene.
    const motor = this.app.motor.innstillinger();
    if (motor.skygge || !motor.aktiv) return false;
    const sist = this.sistSkrevet[navn];
    // Releet rekker ikke alltid å melde tilbake på ett minutt. `alltid`: handlingen er alt
    // vurdert mot forrige tilstand (lading, lys), så samme verdi kan trygt sendes igjen.
    if (!alltid && sist && sist.verdi === paa && naa - sist.ms < 3 * 60000) return false;
    this.sistSkrevet[navn] = { verdi: paa, ms: naa };
    const tekst = typeof paa === 'boolean' ? (paa ? 'på' : 'av') : String(paa);
    // Driftstallene teller hva appen skrev og hva som feilet (bare observasjon).
    const drift = this.app.motor && this.app.motor.drift;
    try {
      await e.setCapabilityValue({ capabilityId: kilde.kap || 'onoff', value: paa });
      this.app.log(`${e.name}: ${tekst}`);
      if (drift) drift.bryter(naa, true);
      return true;
    } catch (feil) {
      this.app.log(`Kunne ikke sette ${e.name} til ${tekst}: ${feil.message}`);
      if (drift) drift.bryter(naa, false);
      return false;
    }
  }

  async _hendelser(hendelser, kontekst) {
    const u = this.app.utloser;
    for (const h of hendelser) {
      this.app.log(h.tekst);
      // Varsler som kan slås av i innstillingene bærer valget med seg (`varsle`); resten følger lista.
      const varsle = h.varsle === undefined ? VARSLES.has(h.type) : Boolean(h.varsle);
      if (varsle) {
        this.homey.notifications.createNotification({ excerpt: `Strømstyrer: ${h.tekst}` }).catch(() => {});
        // Samme varsel som flow-kort, så det kan sendes videre: push til en bestemt person, høyttaler, lys.
        u.varsel.trigger({ type: h.type, tekst: h.tekst }).catch(this.app.error);
      }
      if (h.type === 'helg_sporsmaal') u.helg_sporsmaal.trigger({ tekst: h.tekst }).catch(this.app.error);
      if (h.type === 'borte_paa') u.bortemodus_endret.trigger({ borte: true }).catch(this.app.error);
      if (h.type === 'kom_hjem') { u.noen_kom_hjem.trigger({}).catch(this.app.error); u.bortemodus_endret.trigger({ borte: false }).catch(this.app.error); }
      if (h.type === 'mettet') u.bereder_varm.trigger({}).catch(this.app.error);
      if (h.type === 'ikke_klar') u.bereder_ikke_klar.trigger({ grunn: h.tekst }).catch(this.app.error);
    }
    if (hendelser.length) this.lagre();
    return kontekst;
  }

  // ------------------------------------------------------------------
  //  Handlinger
  // ------------------------------------------------------------------
  /**
   * Elbil fra Flow: 'naa' (timer), 'pause' (til kl.), 'billigst' (antall timer innen kl.) eller 'vanlig'.
   * Effektgrensen gjelder uansett: bilen får bare det varmen ikke bruker.
   */
  ladehandling(hva, valg = {}) {
    const verdi = valg !== null && typeof valg === 'object' ? valg : {};
    if (!this.lading.konfigurert()) throw new Error('Lading er ikke satt opp i Strømstyrer');
    if (hva !== 'vanlig' && !this.lading.i.automatikk) throw new Error('Automatisk elbillading er slått av');
    const naa = Date.now();
    if (hva === 'naa') this.lading.ladNaa(naa, varighet(verdi.timer, 12, 1, 48, 'Antall timer'));
    else if (hva === 'pause') this.lading.pauseTil(nesteKlokkeslett(verdi.tid, naa));
    else if (hva === 'billigst') {
      const antall = strengtTall(verdi.antall);
      if (!(antall >= 1 && antall <= 24)) throw new Error('Antall timer må være mellom 1 og 24');
      this.lading.billigste(naa, antall, nesteKlokkeslett(verdi.tid, naa));
    } else if (hva === 'vanlig') this.lading.vanlig();
    else throw new Error(`Ukjent ladehandling: ${hva}`);
    this.lagre();
  }

  settBorte(paa) {
    const var_ = this.hus.t.borte;
    this.hus.settBorte(paa, Date.now());
    if (var_ !== Boolean(paa)) this.app.utloser.bortemodus_endret.trigger({ borte: Boolean(paa) }).catch(this.app.error);
    this.lagre();
  }

  settHjemkomst(naar) {
    const tid = this.hus.settHjemkomst(naar, Date.now());
    this.lagre();
    return new Date(tid).toISOString();
  }

  forleng() { this.hus.forleng(Date.now()); this.lagre(); }

  /** Svar på helgespørsmålet: 'bort' eller 'hjemme'. Bekreftelsen sendes som varsel. */
  svarHelg(svar) {
    const tekst = this.hus.svarHelg(svar, Date.now());
    this.homey.notifications.createNotification({ excerpt: `Strømstyrer: ${tekst}` }).catch(() => {});
    this.lagre();
    return tekst;
  }

  /** Ferie til et tidspunkt (ms eller ISO-tekst), eller uten sluttdato. */
  settFerie(til) {
    const ms = til === null || til === undefined || til === '' ? null : (Number.isFinite(Number(til)) ? Number(til) : Date.parse(til));
    const var_ = this.hus.t.borte;
    this.hus.settFerie(Number.isFinite(ms) ? ms : null, Date.now());
    if (!var_) this.app.utloser.bortemodus_endret.trigger({ borte: true }).catch(this.app.error);
    this.lagre();
    return this.hus.t.hjemkomst ? new Date(this.hus.t.hjemkomst).toISOString() : null;
  }

  /** `valg` er minutter (boost), eller {minutter, timer, til} — `til` er et klokkeslett som «06:00». */
  berederHandling(handling, valg) {
    const v = valg !== null && typeof valg === 'object' ? valg : { minutter: valg };
    if (handling === 'boost') this.bereder.boost(Date.now(), varighet(v.minutter, 60, 1, 1440, 'Antall minutter'));
    else if (handling === 'paa') {
      if (v.til) this.bereder.staaPaaTil(Date.now(), v.til);
      else this.bereder.staaPaa(Date.now(), v.timer);
    }
    else if (handling === 'avbryt') this.bereder.avbrytBoost(Date.now());
    else if (handling === 'tving') this.bereder.tvingSyklus();
    else throw new Error(`Ukjent handling: ${handling}`);
    this.lagre();
  }

  // ------------------------------------------------------------------
  //  Oppsett
  // ------------------------------------------------------------------
  /** Det en person kan følge: Homey-brukere og logikkvariabler som er ja/nei. */
  async personkilder() {
    const api = await this.app.api();
    const brukere = await api.users.getUsers().catch(() => ({}));
    const variabler = await api.logic.getVariables().catch(() => ({}));
    return [
      ...Object.values(brukere).map((b) => ({ type: 'bruker', id: b.id, navn: `${b.name} (Homey-bruker)`, verdi: b.present })),
      ...Object.values(variabler).filter((v) => v.type === 'boolean').map((v) => ({ type: 'variabel', id: v.id, navn: `${v.name} (variabel)`, verdi: v.value })),
    ].sort((a, b) => a.navn.localeCompare(b.navn, 'no'));
  }

  /** Alle enheter med det de kan måle og styre — til oppsettet av lader og lys. */
  async alleEnheter() {
    const api = await this.app.api();
    const enheter = await api.devices.getDevices();
    return Object.values(enheter)
      .filter((e) => !(e.driverId || '').includes(this.app.manifest.id))
      .map((e) => ({
        id: e.id, navn: e.name, klasse: e.class,
        kap: Object.entries(e.capabilitiesObj || {}).map(([id, k]) => ({ id, type: k.type, kanSettes: Boolean(k.setable), verdi: k.value ?? null })),
      }))
      .sort((a, b) => a.navn.localeCompare(b.navn, 'no'));
  }

  /** Enheter som kan slås av og på, med effektmåling hvis de har det. */
  async brytere() {
    const api = await this.app.api();
    const enheter = await api.devices.getDevices();
    return Object.values(enheter)
      .filter((e) => (e.capabilities || []).includes('onoff') && !(e.capabilities || []).includes('target_temperature') && e.class !== 'light')
      .map((e) => ({ id: e.id, navn: e.name, harEffekt: e.capabilities.includes('measure_power') }))
      .sort((a, b) => a.navn.localeCompare(b.navn, 'no'));
  }
}

module.exports = { HusKobling, nesteKlokkeslett };
