'use strict';

/**
 * Vakt for styringen.
 *
 * Feiler styringen minutt etter minutt, eller kommer et tick aldri tilbake fra Homey, skal
 * huset ikke bli stående slik styringen sist satte det — et rom som var senket eller sto på
 * luftetemperatur, ville blitt stående slik, og en bereder appen hadde slått av, ville blitt
 * stående av. Vakta teller feilene og sier når appen skal gå over til nødregulering
 * (MotorKobling.nodregulering): rommene settes til programmets temperatur, og en bereder
 * appen selv har slått av, slås på.
 *
 * Nødreguleringen er enklere og tryggere, ikke bedre: den kjenner verken priser, timens
 * grense, bortemodus eller hvem som er hjemme. Den er det huset faller tilbake på når resten
 * svikter. Derfor ventes det noen minutter først: et kort utfall i Homey skal ikke slippe opp
 * alt appen holder igjen.
 *
 * Ren logikk uten Homey, så den kan prøves for seg.
 */

const MIN_MS = 60000;
const FEIL_FOR_NOD = 3;                       // minst så mange forsøk på rad må ha feilet …
const FEIL_VARIGHET_MS = 5 * MIN_MS - 20000;  // … over fem minutter (litt slakk: et tick kan komme noen sekunder for tidlig)
const HENGER_MS = 10 * MIN_MS;                // et tick som ikke har kommet tilbake på så lang tid, regnes som tapt
const GJENTA_MS = 15 * MIN_MS;                // gikk nødreguleringen bra, kjøres den igjen så ofte: programmet kan ha skiftet
const PROV_IGJEN_MS = 2 * MIN_MS;             // gikk den ikke bra, prøves den igjen så ofte
const STILLE_MS = 60 * MIN_MS;                // etter et varsel om svikt sies det ikke fra på nytt før så lenge etter

const antallRom = (n) => (n === 1 ? 'ett rom' : `${n} rom`);

class Motorvakt {
  constructor() {
    // Det som huskes fra én rekke av feil til den neste: når det sist ble sagt fra, og hvor
    // mange ganger styringen har falt ut siden uten at det ble sagt.
    this.sistVarslet = null;
    this.utelatt = 0;
    this._nullstill();
  }

  _nullstill() {
    this.feil = 0;            // feil på rad
    this.melding = null;      // siste feilmelding
    this.forsteFeil = null;   // ms da rekka av feil begynte
    this.nodSiden = null;     // ms da nødreguleringen slo inn (null: vanlig styring)
    this.sistNod = null;      // ms da nødreguleringen sist ble forsøkt
    this.gjort = null;        // hva nødreguleringen sist fikk gjort (se MotorKobling.nodregulering)
    this.sagt = null;         // 'ufullstendig' | 'fullfort': hva eieren har fått vite i denne rekka
    this.talt = false;        // denne rekka er talt med blant dem det ikke ble sagt fra om
    this.flere = 0;           // så mange utfall uten varsel lå bak da det sist ble sagt fra
  }

  /**
   * Et tick gikk bra.
   * @returns {boolean} true når styringen kom tilbake fra en nødregulering eieren har fått vite
   *   om. Ble det ikke sagt fra om svikten (det var nettopp sagt fra om en annen), sies det
   *   heller ikke fra om at den er over.
   */
  gikkBra() {
    const tilbake = this.nodSiden !== null && this.sagt !== null;
    this._nullstill();
    return tilbake;
  }

  /**
   * Klokka på Homey er stilt (eller appen har stått stille): tidene vakta husker, flyttes med.
   * Ellers ville et sprang i klokka sett ut som om styringen hadde vært nede like lenge.
   */
  forskyv(ms) {
    if (!Number.isFinite(ms) || !ms) return;
    for (const felt of ['forsteFeil', 'nodSiden', 'sistNod', 'sistVarslet']) {
      if (this[felt] !== null) this[felt] += ms;
    }
  }

  /**
   * Et tick feilet, eller har hengt for lenge.
   * @param {number|null} hengtSiden ms da ticket som aldri kom tilbake, startet. Da har det alt vart lenge nok.
   * @returns {{nod: boolean, forste: boolean}} nod: nødreguleringen skal forsøkes nå.
   *   forste: det er første gang i denne rekka av feil
   */
  feilet(ms, melding, hengtSiden = null) {
    const henger = Number.isFinite(hengtSiden);
    this.feil += 1;
    this.melding = String(melding || 'ukjent feil').slice(0, 160);
    const start = henger ? Math.min(hengtSiden, ms) : ms;
    if (this.forsteFeil === null || this.forsteFeil > start) this.forsteFeil = start;
    const lenge = henger || (this.feil >= FEIL_FOR_NOD && ms - this.forsteFeil >= FEIL_VARIGHET_MS);
    if (!lenge) return { nod: false, forste: false };
    if (this.nodSiden === null) {
      this.nodSiden = ms;
      this.sistNod = ms;
      return { nod: true, forste: true };
    }
    const vent = Motorvakt.fullfort(this.gjort) ? GJENTA_MS : PROV_IGJEN_MS;
    if (this.sistNod !== null && ms >= this.sistNod && ms - this.sistNod < vent) return { nod: false, forste: false };
    this.sistNod = ms;
    return { nod: true, forste: false };
  }

  /** Fikk nødreguleringen gjort alt den skulle? */
  static fullfort(gjort) {
    return Boolean(gjort) && !gjort.frist && !(gjort.feilet || []).length && gjort.bereder !== 'feilet' && gjort.bereder !== 'ukjent';
  }

  /**
   * Nødreguleringen er forsøkt. `gjort` er svaret fra MotorKobling.nodregulering, eller null når
   * den ikke lot seg gjennomføre i det hele tatt.
   * @returns {string|null} det eieren skal få vite nå: første gang, og én gang til når et
   *   forsøk som ikke gikk helt, senere er fullført. Ellers null.
   *
   * Faller styringen ut og kommer tilbake gang på gang, sies det ikke fra hver gang: etter et
   * varsel går det en time før det neste. Varer et utfall utover den timen, sies det da — med
   * hvor mange utfall som har vært i mellomtiden. Oversikten viser uansett hvordan det står til.
   */
  nodGjort(gjort) {
    this.gjort = gjort || null;
    const naa = Motorvakt.fullfort(this.gjort) ? 'fullfort' : 'ufullstendig';
    if (this.sagt === null) {
      const ms = this.sistNod;
      const nylig = this.sistVarslet !== null && Number.isFinite(ms) && ms >= this.sistVarslet && ms - this.sistVarslet < STILLE_MS;
      if (nylig) {
        if (!this.talt) { this.talt = true; this.utelatt += 1; }
        return null;
      }
      // Denne rekka sies det fra om: er den talt blant de utelatte, er den ikke det lenger.
      this.flere = this.utelatt - (this.talt ? 1 : 0);
      this.utelatt = 0;
      this.sistVarslet = Number.isFinite(ms) ? ms : null;
      this.sagt = naa;
      return this.tekst();
    }
    if (this.sagt === 'ufullstendig' && naa === 'fullfort') {
      this.sagt = naa;
      return this.tekst(true);
    }
    return null;
  }

  /** Har et tick som startet `startetMs`, vært borte så lenge at det regnes som tapt? */
  static henger(naaMs, startetMs) {
    return Number.isFinite(startetMs) && naaMs - startetMs >= HENGER_MS;
  }

  /** Er appen i nødregulering nå? */
  get nod() {
    return this.nodSiden !== null;
  }

  /**
   * Det som sies om nødreguleringen: hva som har skjedd, og hva appen har gjort — ikke mer enn
   * den har gjort. `oppfolging`: et tidligere forsøk gikk ikke helt, og nå er det fullført.
   */
  tekst(oppfolging = false) {
    const g = this.gjort;
    const hvorfor = this.melding ? ` (${this.melding})` : '';
    const min = Math.max(1, Math.round(((this.nodSiden ?? this.forsteFeil ?? 0) - (this.forsteFeil ?? 0)) / MIN_MS));
    const deler = [oppfolging ? `Styringen virker fortsatt ikke${hvorfor}, men nødreguleringen er nå gjennomført.`
      : `Styringen har ikke virket på ${min} minutter${hvorfor}.`];
    if (!oppfolging && this.flere > 0) deler.push(`Siden forrige varsel har den falt ut ${this.flere === 1 ? 'én gang' : `${this.flere} ganger`} til uten at det ble sagt fra.`);
    if (!g) {
      deler.push('Nødreguleringen lot seg heller ikke gjennomføre. Se etter at termostatene og berederen står slik de skal. Appen prøver igjen.');
      return deler.join(' ');
    }
    const liste = (a) => (Array.isArray(a) ? a : []);
    if (g.styrer) {
      if (liste(g.rom).length) deler.push(`Nødregulering: ${antallRom(g.rom.length)} er satt til programmets temperatur (dag eller natt etter klokka — uten effektstyring, varmeplan og bortemodus).`);
      if (liste(g.feilet).length) deler.push(`Fikk ikke satt: ${g.feilet.join(', ')}.`);
      if (liste(g.pause).length) deler.push(`På pause, og ikke rørt: ${g.pause.join(', ')}.`);
    } else {
      deler.push('Appen styrer ikke rommene nå (skyggemodus, eller styringen er slått av), så termostatene er ikke rørt.');
    }
    if (g.bereder === 'styres') deler.push('Berederen styres som vanlig: den delen av appen virker.');
    if (g.bereder === 'sluppet') deler.push('Berederen, som appen hadde slått av, er slått på.');
    if (g.bereder === 'bedt') deler.push('Berederens relé svarer ikke. Appen hadde slått det av, og har bedt det slå seg på — uten å kunne se om det virket.');
    if (g.bereder === 'feilet') deler.push('Appen hadde slått av berederen og fikk ikke slått den på igjen: slå på releet for hånd.');
    if (g.bereder === 'ukjent') deler.push('Appen fikk ikke sjekket berederen: se etter at releet står på.');
    if (g.frist) deler.push('Homey svarte ikke innen fristen, så ikke alt ble gjort. Appen prøver igjen.');
    if (g.styrer) deler.push('Elbillader, håndklevarmer og lys er ikke rørt.');
    deler.push('Appen prøver vanlig styring igjen hvert minutt.');
    return deler.join(' ');
  }

  /** Til oversikten og API-et: null når alt er som det skal. */
  bilde() {
    if (!this.feil) return null;
    const iso = (ms) => (Number.isFinite(ms) ? new Date(ms).toISOString() : null);
    return {
      feil: this.feil,
      siden: iso(this.forsteFeil),
      melding: this.melding,
      nod: this.nod,
      nod_siden: iso(this.nodSiden),
      gjort: this.gjort,
      // Vises som et avvik i oversikten når nødreguleringen har slått inn.
      avvik: this.nod ? { id: 'styring_feiler', grad: 'kritisk', rom: null, tittel: 'Styringen virker ikke — nødregulering', tekst: this.tekst(), siden: iso(this.nodSiden) } : null,
    };
  }
}

module.exports = { Motorvakt, FEIL_FOR_NOD, FEIL_VARIGHET_MS, HENGER_MS, GJENTA_MS, PROV_IGJEN_MS, STILLE_MS };
