'use strict';

/**
 * Råd om effekttrinn: passer grensene til huset?
 *
 * Motoren holder timen under en grense for å spare fastledd. Det den ikke kan vite på forhånd,
 * er om trinnet lar seg holde i akkurat dette huset. Her føres det derfor regnskap med tre ting:
 *
 *   1. Hvor lenge varmen ble senket for timebudsjettet, og hvilken grense som gjaldt da
 *      (trinnet under 5 kW, trinnet under 10 kW, den absolutte grensen), og hvor lenge bilen
 *      sto under minstenivået uten å få plass.
 *   2. Hva huset bruker utenom det appen styrer: døgnets høyeste time av «resten» (komfyr, vask,
 *      lys, ovner uten måling). Det er en nedre grense for hva trinnet må tåle.
 *   3. Hvordan månedene endte: trinnet på regningen, mot det som ble forsvart underveis.
 *
 * Ut kommer råd i klartekst, med tallene de bygger på. Ingenting endres herfra: et råd kan
 * foreslå en innstilling, og så velger du. Det som læres her, flytter ingen grenser av seg selv.
 */

const kal = require('./kalender');

const MIN = 60000;
const TIME = 60 * MIN;
const DOGN = 24 * TIME;
const MAKS_STEG = 3 * MIN;          // lengre hull enn dette mellom to tick regnes ikke som tid
const MAANEDER = 14;                // så mange måneder huskes
const MINST_MAALT = 45 * MIN;       // en time må være målt så lenge for å telle som døgnets høyeste
const TIDLIGST = Date.UTC(2020, 0, 1);  // en klokke som står før dette, er ikke stilt ennå (Homey rett etter oppstart)
const MAANEDSNAVN = ['januar', 'februar', 'mars', 'april', 'mai', 'juni', 'juli', 'august', 'september', 'oktober', 'november', 'desember'];

// Tersklene for når noe er verdt å si fra om
const UREG_MIN_DAGER = 10;          // dager med måling før «utenfor rekkevidde» kan sies
const UREG_SLAKK_KW = 0.2;          // så nær terskelen må «resten» alene ligge
const ABSOLUTT_MIN = 180;           // minutter senket av den absolutte grensen i måneden
const ABSOLUTT_SLAKK_KWH = 0.5;     // trinnet må tåle så mye mer enn den absolutte grensen
const BIL_MIN = 120;                // minutter bilen har ventet i måneden
const LAVERE_MIN_DAGER = 20;        // dager med topper før «lavere trinn mulig» kan sies
const LAVERE_SLAKK_KWH = 0.3;

const rund = (v, n = 2) => Math.round(v * 10 ** n) / 10 ** n;
const des = (v, n = 1) => rund(v, n).toFixed(n).replace('.', ',');
const kort = (v) => String(rund(v, 1)).replace('.', ',');          // 5 → «5», 4,7 → «4,7»
const snitt = (a) => a.reduce((s, v) => s + v, 0) / a.length;
const maanedsnavn = (maaned) => MAANEDSNAVN[Number(String(maaned).slice(5, 7)) - 1] || String(maaned);

function varighet(minutter) {
  const m = Math.round(minutter);
  if (m < 60) return `${m} minutter`;
  const t = Math.floor(m / 60);
  const rest = m % 60;
  if (t >= 10 || rest < 5) { const hele = Math.round(m / 60); return hele === 1 ? '1 time' : `${hele} timer`; }
  return `${t} t ${rest} min`;
}

/** Trinnet som ender på `terskel` (eller det første som rommer den): pris, og trinnene over og under. */
function trinnVed(tariff, terskel) {
  const trinn = (tariff && tariff.trinn) || [];
  const i = trinn.findIndex(([grense]) => grense >= terskel - 1e-9);
  if (i < 0) return null;
  const par = (n) => (n >= 0 && n < trinn.length ? { grense: trinn[n][0], pris: trinn[n][1] } : null);
  return { ...par(i), over: par(i + 1), under: par(i - 1) };
}

/** Er trinnet under `terskel` tapt når månedens snitt er `snittKw`? Eksakt treff ligger som regel i trinnet over. */
const tapt = (tariff, snittKw, terskel) => (tariff && tariff.terskelInkludert === false ? snittKw > terskel : snittKw >= terskel);

const tomMaaned = () => ({ min: 0, senket: 0, rom: 0, alt: 0, for: {}, bil: { min: 0, grense: 0, bruk: 0, for: {} }, ureg: {}, res: null });

class Trinnraad {
  /**
   * @param {object} tilstand {mnd: {"ÅÅÅÅ-MM": {min, senket, rom, alt, for, bil, ureg, res}}, time, sist, meldt}
   */
  constructor(tilstand = {}) {
    this.m = tilstand && typeof tilstand === 'object' ? tilstand : {};
    const f = this.m;
    if (!f.mnd || typeof f.mnd !== 'object' || Array.isArray(f.mnd)) f.mnd = {};
    if (!f.meldt || typeof f.meldt !== 'object' || Array.isArray(f.meldt)) f.meldt = {};
    if (!f.time || !Number.isFinite(f.time.start)) f.time = null;
    if (!Number.isFinite(f.sist)) f.sist = null;
    for (const [k, v] of Object.entries(f.mnd)) if (!v || typeof v !== 'object') delete f.mnd[k];
  }

  _maaned(maaned) {
    const f = this.m;
    if (!f.mnd[maaned]) {
      f.mnd[maaned] = tomMaaned();
      const alle = Object.keys(f.mnd).sort();
      while (alle.length > MAANEDER) delete f.mnd[alle.shift()];
      // Døgnets høyeste time av «resten» trengs bare for de siste ukene.
      for (const k of alle.slice(0, -2)) if (f.mnd[k]) f.mnd[k].ureg = {};
      // Eldre enn alt som huskes (klokka har stått feil): føres ikke, og velter ingenting.
      if (!f.mnd[maaned]) return tomMaaned();
    }
    const mnd = f.mnd[maaned];
    if (!mnd.for || typeof mnd.for !== 'object') mnd.for = {};
    if (!mnd.bil || typeof mnd.bil !== 'object') mnd.bil = { min: 0, grense: 0, bruk: 0, for: {} };
    if (!mnd.bil.for || typeof mnd.bil.for !== 'object') mnd.bil.for = {};
    if (!mnd.ureg || typeof mnd.ureg !== 'object') mnd.ureg = {};
    return mnd;
  }

  /**
   * Ett tick fra motoren.
   * @param {object} inn
   * @param {number} inn.ms
   * @param {boolean} inn.styrer motoren styrer faktisk (på, og ikke i skyggemodus)
   * @param {number} inn.senket antall rom som er senket for timebudsjettet nå
   * @param {boolean} inn.altSenket alt som kan senkes er senket, og timen ligger likevel an til å gå over
   * @param {object} inn.grense timens grense: {type: 'absolutt'|'laveste'|'trinn', terskel_kw, kwh}
   * @param {number|null} inn.uregulertKw det huset trekker utenom det appen styrer
   * @param {boolean} inn.rentUregulert alle rom appen styrer har effektmåling, så «resten» ikke
   *   inneholder varme appen kunne ha senket. Uten det føres ikke døgnets høyeste time av «resten».
   * @param {boolean} inn.bilVenter bilen er under minstenivået, og laveste ladetrinn fikk ikke plass
   * @param {number|null} inn.forventetKwh det timen ligger an til uten bilen
   */
  tick({ ms, styrer = false, senket = 0, altSenket = false, grense = null, uregulertKw = null, rentUregulert = true, bilVenter = false, forventetKwh = null }) {
    if (!Number.isFinite(ms) || ms < TIDLIGST) return;
    const f = this.m;
    if (Number.isFinite(f.sist) && ms < f.sist) f.time = null;                 // klokka er stilt tilbake
    const dt = Number.isFinite(f.sist) && ms > f.sist && ms - f.sist <= MAKS_STEG ? ms - f.sist : 0;
    f.sist = ms;

    // «Resten»: snittet per klokketime, og døgnets høyeste. Tiden siden forrige tick deles ved
    // timeskiftet, så hver time får sine egne minutter.
    const time = Math.floor(ms / TIME) * TIME;
    const maalt = dt > 0 && rentUregulert && Number.isFinite(uregulertKw) && uregulertKw >= 0;
    const foer = Math.min(dt, Math.max(0, time - (ms - dt)));                  // den delen som hører til timen som gikk
    const legg = (t, del) => { if (del > 0) { t.sum = rund(t.sum + uregulertKw * (del / MIN), 4); t.tid += del; } };
    if (!f.time || f.time.start !== time) {
      if (f.time) {
        if (maalt && f.time.start + TIME === time) legg(f.time, foer);
        this._timeFerdig(f.time);
      }
      f.time = { start: time, sum: 0, tid: 0 };
    }
    if (maalt) legg(f.time, dt - foer);

    // Senking og venting telles bare mens motoren faktisk styrer: i skyggemodus senkes ingenting.
    if (!styrer || dt <= 0) return;
    const minutter = dt / MIN;
    const mnd = this._maaned(kal.osloMaaned(ms));
    mnd.min = rund(mnd.min + minutter, 2);
    const nokkel = !grense ? null : grense.type === 'absolutt' || !Number.isFinite(grense.terskel_kw) ? 'abs' : String(grense.terskel_kw);
    if (!nokkel) return;
    if (senket > 0) {
      mnd.senket = rund(mnd.senket + minutter, 2);
      mnd.rom = rund(mnd.rom + minutter * senket, 2);
      mnd.for[nokkel] = rund((mnd.for[nokkel] || 0) + minutter, 2);
      if (altSenket) mnd.alt = rund(mnd.alt + minutter, 2);
    }
    if (bilVenter) {
      mnd.bil.min = rund(mnd.bil.min + minutter, 2);
      mnd.bil.for[nokkel] = rund((mnd.bil.for[nokkel] || 0) + minutter, 2);
      if (Number.isFinite(grense.kwh)) mnd.bil.grense = rund(mnd.bil.grense + grense.kwh * minutter, 3);
      if (Number.isFinite(forventetKwh)) mnd.bil.bruk = rund(mnd.bil.bruk + forventetKwh * minutter, 3);
    }
  }

  _timeFerdig(t) {
    if (!(t.tid >= MINST_MAALT)) return;
    const kw = t.sum / (t.tid / MIN);
    const dato = kal.osloDato(t.start);
    const mnd = this._maaned(dato.slice(0, 7));
    if (!(mnd.ureg[dato] >= kw)) mnd.ureg[dato] = rund(kw, 2);
  }

  /** Måneden er gjort opp: snittet av toppene og trinnet på regningen. */
  maanedsresultat(maaned, { snittKw, trinn = null, pris = null } = {}) {
    const mnd = this.m.mnd[maaned];
    if (!mnd || !Number.isFinite(snittKw)) return;
    mnd.res = { kw: rund(snittKw, 2), trinn: trinn || null, pris: Number.isFinite(pris) ? pris : null };
  }

  /** Minutter varmen ble senket for trinn som måneden likevel endte over: {min, terskel} eller null. */
  forgjeves(maaned, tariff) {
    const mnd = this.m.mnd[maaned];
    if (!mnd || !mnd.res) return null;
    let min = 0;
    let terskel = null;
    for (const [k, v] of Object.entries(mnd.for || {})) {
      const t = Number(k);
      if (!Number.isFinite(t) || !tapt(tariff, mnd.res.kw, t)) continue;
      min += v;
      terskel = Math.max(terskel ?? 0, t);
    }
    return { min: rund(min, 1), terskel };
  }

  /** Døgnets høyeste time av «resten» de siste `dager` dagene: [{dato, kw}], nyeste sist. */
  uregulertTopper(ms, dager = 30) {
    const fra = kal.osloDato(ms - dager * DOGN);
    const til = kal.osloDato(ms);
    const ut = [];
    for (const mnd of Object.values(this.m.mnd)) {
      for (const [dato, kw] of Object.entries(mnd.ureg || {})) if (dato > fra && dato <= til && Number.isFinite(kw)) ut.push({ dato, kw });
    }
    return ut.sort((a, b) => (a.dato < b.dato ? -1 : 1));
  }

  /**
   * Rådene som gjelder nå.
   *
   * @param {object} inn
   * @param {number} inn.ms
   * @param {object} inn.innst {maksTimeKwh, minTimeKwh, reserveToppKwh, maalTrinnKw}
   * @param {object|null} inn.tariff {trinn: [[øvre kW, kr/mnd]], terskelInkludert} — null uten trinn
   * @param {object|null} inn.grense motorens grense nå: {type, terskel_kw, kwh}
   * @param {Array} inn.topper [{dato, kw}] husets døgnmakser, denne og forrige måned
   * @returns {Array} [{id, viktig, tittel, tekst, forslag}] — forslag er innstillingen rådet peker på, eller null
   */
  raad({ ms, innst = {}, tariff = null, grense = null, topper = [] }) {
    const ut = [];
    const harTrinn = Boolean(tariff && Array.isArray(tariff.trinn) && tariff.trinn.length);
    const maanedNaa = kal.osloMaaned(ms);
    const mndNaa = this.m.mnd[maanedNaa] || null;
    const terskel = harTrinn && grense && Number.isFinite(grense.terskel_kw) ? grense.terskel_kw : null;
    const maks = Number(innst.maksTimeKwh);
    const gulv = Math.min(Number(innst.minTimeKwh), Number.isFinite(maks) ? maks : Infinity);
    const reserve = Math.max(0, Number(innst.reserveToppKwh) || 0);
    const maal = innst.maalTrinnKw !== null && innst.maalTrinnKw !== '' && Number.isFinite(Number(innst.maalTrinnKw)) && Number(innst.maalTrinnKw) > 0 ? Number(innst.maalTrinnKw) : null;
    const ved = terskel === null ? null : trinnVed(tariff, terskel);
    // Hva et råd om å gå opp et trinn foreslår: grensen over, og hva det koster.
    const opp = () => {
      if (!ved) return null;
      // Et eget mål som ikke er en trinngrense (7 kW i trinnet 5–10): samme trinn på regningen.
      if (ved.grense > terskel + 1e-9 && Number.isFinite(ved.grense)) return { kw: ved.grense, kr: 0 };
      if (ved.over && Number.isFinite(ved.over.grense)) return { kw: ved.over.grense, kr: Math.round(ved.over.pris - ved.pris) };
      return null;
    };

    // 1. «Resten» alene sprenger trinnet: da hjelper det ikke å senke varmen.
    let utenfor = false;
    const ureg = this.uregulertTopper(ms, 30);
    if (terskel !== null && ureg.length >= UREG_MIN_DAGER) {
      const tre = snitt(ureg.map((x) => x.kw).sort((a, b) => b - a).slice(0, 3));
      const neste = opp();
      if (tre >= terskel - UREG_SLAKK_KW && neste) {
        utenfor = true;
        ut.push({
          id: 'utenfor_rekkevidde', viktig: true,
          tittel: `Trinnet under ${kort(terskel)} kW ser ut til å være utenfor rekkevidde`,
          tekst: `Forbruket appen ikke styrer (komfyr, vask, lys, ovner uten måling, lading appen ikke styrer) var alene ${des(tre)} kWh i døgnets høyeste time, i snitt for de tre høyeste dagene siste 30 dager (${ureg.length} dager målt). `
            + `Da hjelper det ikke å senke varmen for å holde snittet under ${kort(terskel)} kW. `
            + `Setter du «Hold snittet under» til ${kort(neste.kw)} kW, slipper du at varmen senkes for et trinn som likevel ryker.`
            + (neste.kr > 0 ? ` Trinnet over koster ${neste.kr} kr mer i måneden.` : ' Det er samme trinn på regningen.'),
          forslag: { maalTrinnKw: neste.kw },
        });
      }
    }

    // 2. De to siste månedene endte over trinnet som forsvares nå.
    const ferdige = Object.keys(this.m.mnd).filter((k) => k < maanedNaa && this.m.mnd[k].res).sort().slice(-2);
    if (!utenfor && terskel !== null && ferdige.length === 2 && ferdige.every((k) => tapt(tariff, this.m.mnd[k].res.kw, terskel))) {
      const laveste = Math.min(...ferdige.map((k) => this.m.mnd[k].res.kw));
      // Trinnet det laveste av de to snittene ligger i: dit bør målet settes.
      const dit = tariff.trinn.find(([g]) => !tapt(tariff, laveste, g));
      if (dit && Number.isFinite(dit[0])) {
        const forgjeves = ferdige.reduce((s, k) => s + ((this.forgjeves(k, tariff) || {}).min || 0), 0);
        const kr = ved && Number.isFinite(ved.pris) ? Math.round(dit[1] - ved.pris) : null;
        const res = ferdige.map((k) => this.m.mnd[k].res);
        const hvor = res[0].trinn && res[0].trinn === res[1].trinn ? `på trinnet ${res[0].trinn}` : 'over det';
        ut.push({
          id: 'endte_hoyere', viktig: false,
          tittel: 'De to siste månedene endte over trinnet som forsvares nå',
          tekst: `Appen forsvarer trinnet under ${kort(terskel)} kW, men ${maanedsnavn(ferdige[0])} og ${maanedsnavn(ferdige[1])} endte ${hvor} (snitt ${des(res[0].kw)} og ${des(res[1].kw)} kW). `
            + (forgjeves >= 30 ? `De to månedene senket appen varmen i til sammen ${varighet(forgjeves)} for trinn som likevel røk. ` : '')
            + `Vil du heller ha jevn varme og plass til bilen fra første dag, kan du sette «Hold snittet under» til ${kort(dit[0])} kW.`
            + (kr > 0 ? ` Klarer huset det lave trinnet denne måneden, er det ${kr} kr spart — rådet bygger bare på de to siste månedene.` : ''),
          forslag: { maalTrinnKw: dit[0] },
        });
      }
    }

    // 3. Den absolutte grensen senker varmen, selv om trinnet tåler mer.
    const absMin = mndNaa ? Number(mndNaa.for.abs) || 0 : 0;
    if (terskel !== null && Number.isFinite(maks) && absMin >= ABSOLUTT_MIN && terskel - reserve > maks + ABSOLUTT_SLAKK_KWH) {
      ut.push({
        id: 'absolutt_lav', viktig: false,
        tittel: 'Den absolutte grensen er lavere enn trinnet tåler',
        tekst: `Den absolutte grensen (${des(maks)} kWh per time) har senket varmen i ${varighet(absMin)} denne måneden. `
          + `Trinnet under ${kort(terskel)} kW tåler timer opp til ${des(terskel - reserve)} kWh uten at fastleddet øker. `
          + 'Tåler hovedsikringen det, kan «Absolutt grense per time» økes. Appen kjenner ikke hovedsikringen din, så det må du vurdere selv.',
        forslag: null,
      });
    }

    // 4. Bilen står under minstenivået uten å få plass.
    const bil = mndNaa ? mndNaa.bil : null;
    if (bil && bil.min >= BIL_MIN) {
      const [hvilken] = Object.entries(bil.for).sort((a, b) => b[1] - a[1])[0] || [];
      const grenseSnitt = bil.grense > 0 ? bil.grense / bil.min : null;
      const brukSnitt = bil.bruk > 0 ? bil.bruk / bil.min : null;
      let tekst = `Bilen har stått under minstenivået i ${varighet(bil.min)} denne måneden uten å få lade, fordi timen var full.`;
      if (grenseSnitt !== null && brukSnitt !== null) tekst += ` Grensen var da ${des(grenseSnitt)} kWh i snitt, og huset lå an til ${des(brukSnitt)} kWh uten bilen.`;
      let forslag = null;
      if (hvilken === 'abs') {
        tekst += ' Det var den absolutte grensen som stoppet den. Tåler hovedsikringen mer, kan «Absolutt grense per time» økes.';
      } else if (hvilken !== undefined) {
        const trinn = trinnVed(tariff, Number(hvilken));
        const over = trinn && trinn.over && Number.isFinite(trinn.over.grense) ? trinn.over : null;
        tekst += ` Det var trinnet under ${kort(Number(hvilken))} kW som ble forsvart.`;
        if (over) {
          tekst += ` Skal bilen alltid få lade til minstenivået, kan du sette «Hold snittet under» til ${kort(over.grense)} kW (${Math.round(over.pris - trinn.pris)} kr mer i måneden).`;
          forslag = { maalTrinnKw: over.grense };
        }
      }
      ut.push({ id: 'bil_venter', viktig: true, tittel: 'Bilen får ikke plass til å lade', tekst, forslag });
    }

    // 5. Et eget mål under «Laveste grense» kan ikke holdes.
    if (maal !== null && Number.isFinite(gulv) && gulv > maal - reserve + 1e-9 && terskel === maal) {
      ut.push({
        id: 'maal_under_gulv', viktig: true,
        tittel: 'Målet kan ikke holdes med «Laveste grense»',
        tekst: `Du har bedt appen holde snittet under ${kort(maal)} kW, men «Laveste grense» er ${des(gulv)} kWh. `
          + `Appen strammer aldri timen under laveste grense, så målet kan ryke. Senk «Laveste grense» til ${des(Math.max(0.5, maal - reserve))} kWh eller lavere, eller øk målet.`,
        forslag: null,
      });
    }

    // 6. Et eget mål står høyere enn huset trenger.
    if (maal !== null && terskel === maal) {
      const vedMaal = trinnVed(tariff, maal);
      const under = vedMaal ? vedMaal.under : null;
      const fra = kal.osloDato(ms - 30 * DOGN);
      const medDato = (x) => /^\d{4}-\d{2}-\d{2}$/.test(x.dato || '');
      const siste = (topper || []).filter((x) => medDato(x) && x.dato > fra && Number.isFinite(x.kw));
      // Topper lagt inn fra før appen målte, har ingen dato: de teller ikke som målte dager, men de teller som topper.
      const udaterte = (topper || []).filter((x) => !medDato(x) && Number.isFinite(x.kw)).map((x) => x.kw);
      if (under && siste.length >= LAVERE_MIN_DAGER) {
        const hoyest = Math.max(...siste.map((x) => x.kw), ...udaterte);
        const kr = Math.round(vedMaal.pris - under.pris);
        if (hoyest <= under.grense - LAVERE_SLAKK_KWH && kr > 0) {
          ut.push({
            id: 'lavere_trinn_mulig', viktig: false,
            tittel: 'Et lavere trinn ser ut til å være innen rekkevidde',
            tekst: `De siste 30 dagene (${siste.length} dager målt) har ingen time vært over ${des(hoyest)} kWh. `
              + `Trinnet under ${kort(under.grense)} kW ser ut til å kunne holdes (${kr} kr lavere i måneden), men «Hold snittet under» står på ${kort(maal)} kW, så appen forsvarer det ikke. `
              + 'Tømmer du feltet, forsvarer appen det laveste trinnet som kan nås.',
            forslag: { maalTrinnKw: null },
          });
        }
      }
    }
    return ut;
  }

  /** De av rådene som ikke er sagt fra om denne måneden. Merker dem som meldt. */
  nye(raad, ms) {
    const maaned = kal.osloMaaned(ms);
    const ut = [];
    for (const r of raad) {
      if (this.m.meldt[r.id] === maaned) continue;
      this.m.meldt[r.id] = maaned;
      ut.push(r);
    }
    return ut;
  }

  /** Til læringsoversikten: månedene som er ført, nyeste først. */
  oversikt(tariff = null) {
    return Object.keys(this.m.mnd).sort().reverse().map((maaned) => {
      const mnd = this.m.mnd[maaned];
      const forgjeves = this.forgjeves(maaned, tariff);
      return {
        maaned,
        styrt_timer: rund(mnd.min / 60, 1),
        senket_timer: rund(mnd.senket / 60, 1),
        rom_timer: rund(mnd.rom / 60, 1),
        alt_senket_timer: rund(mnd.alt / 60, 1),
        senket_for: Object.fromEntries(Object.entries(mnd.for || {}).map(([k, v]) => [k === 'abs' ? 'absolutt' : `under_${k}_kw`, rund(v / 60, 1)])),
        bil_ventet_timer: rund(((mnd.bil || {}).min || 0) / 60, 1),
        resten_topp_kw: Object.values(mnd.ureg || {}).length ? Math.max(...Object.values(mnd.ureg)) : null,
        resultat: mnd.res ? { snitt_kw: mnd.res.kw, trinn: mnd.res.trinn, pris: mnd.res.pris } : null,
        forgjeves_timer: forgjeves ? rund(forgjeves.min / 60, 1) : null,
      };
    });
  }
}

module.exports = { Trinnraad, trinnVed, varighet };
