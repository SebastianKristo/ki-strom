'use strict';

/**
 * Rommodellen: lærer fysikken i hvert rom fra det som faktisk skjer.
 *
 *   dT/dt = r·u − (k + kv·vind)·(T − ute) + s_øst·sol_øst + s_sør·sol_sør + s_vest·sol_vest + g − d·åpen·(T − ute)
 *
 *   r    oppvarmingsevne: °C/t ved fullt pådrag (u = 1)
 *   k    varmetap: per time og grad forskjell til ute (1/k er rommets tidskonstant)
 *   kv   hvor mye vinden øker tapet (per m/s)
 *   s_*  hvor mye sola varmer, for sol fra øst, sør og vest — rommet lærer selv hvor vinduene står
 *   g    varme fra alt annet (folk, lys, apparater, naborom)
 *   d    ekstra tap når et vindu eller en dør mot ute står åpen
 *
 * Læringen er rekursiv minste kvadrater med glemsel: hver observasjon flytter anslagene litt,
 * gamle observasjoner teller gradvis mindre, og kovariansen sier hvor sikkert hvert tall er.
 *
 *   - Lærer raskt: alle vinduer brukes, også de der ovnen går av og på (u er snittpådraget).
 *   - Lærer av feil: bommer modellen mer enn den pleier, økes usikkerheten så den lærer om.
 *   - Tåler dårlige data: enkeltmålinger langt utenfor det vanlige får liten vekt.
 *   - Trege anlegg: flere utgaver av modellen med ulik treghet på pådraget går parallelt,
 *     og den som treffer best brukes (gulvvarme havner på timer, panelovner på null).
 *   - Usikkerheten brukes: planleggeren får en forsiktig utgave (litt svakere ovn, litt større
 *     tap), og marginen krymper etter hvert som modellen blir sikker.
 *
 * Termostater melder ofte i halve grader. Vinduene åpnes og lukkes derfor i det temperaturen
 * skifter verdi, så avrundingen ikke gir skjeve tall.
 */

const omregning = require('./omregning');

const TIME_MS = 3600000;
const HISTORIKK_DOGN = 14;                  // så lenge lagres målevinduene til den nattlige omregningen
const HISTORIKK_MAKS = 750;                 // … og aldri flere enn så mange per rom
// Norsk tid uten å spørre Intl hvert minutt: forskyvningen regnes én gang per time.
const forskyvninger = new Map();
function osloForskyvning(ms) {
  const time = Math.floor(ms / TIME_MS);
  let f = forskyvninger.get(time);
  if (f === undefined) {
    const t = Number(new Intl.DateTimeFormat('en-GB', { timeZone: 'Europe/Oslo', hour: '2-digit', hourCycle: 'h23' }).format(new Date(time * TIME_MS)));
    f = ((t - new Date(time * TIME_MS).getUTCHours() + 36) % 24 - 12) * TIME_MS;
    if (forskyvninger.size > 200) forskyvninger.clear();
    forskyvninger.set(time, f);
  }
  return f;
}
const VERSJON = 5;
const TREGHETER = [0, 0.75, 2.5];           // timer: tidskonstanten på pådraget for hver kandidat
const N = 13;                               // r, k, kv, øst, sør, vest, g, d, kn, morgen, dag, kveld, c
// Mange panelovner har føleren i selve ovnen. Den varmes av ovnen i det den slår inn og faller
// når den slår av — raskt, og uten at rommet har endret seg. `c` er hvor mange grader føleren
// viser for mye ved full effekt, og leddet følger endringen i et raskt filtrert pådrag.
const FOLER_T = 0.25;                       // timer: hvor fort føleren følger ovnen
const FEIL3_GOD = 0.6;                      // treffer modellen så godt, er den lært selv om tallene er små
// Døgnet deles i fire: natta (00–06) er grunnlinja `g`, og de tre andre lærer hvor mye mer
// eller mindre gratisvarme rommet får da (folk, matlaging, lys, lav sol modellen ikke ser).
const blokkVed = (ms) => Math.floor((((ms + osloForskyvning(ms)) / TIME_MS) % 24 + 24) % 24 / 6);
const HORISONT_T = 3;                       // modellen dømmes på hvor godt den treffer så langt fram
const FEIL3_GRENSE = 1.0;                   // °C etter tre timer
const GLEMSEL = 0.995;                      // ~200 vinduer i minnet (omtrent en uke)
const VINDU_MIN_T = 0.5;
const VINDU_MAKS_T = 2;
const HULL_MS = 10 * 60000;                 // lengre opphold mellom målinger bryter vinduet
const EFFEKT_DOGN = 7;                      // ovnens effekt: det høyeste den har trukket de siste sju døgnene med varme
const EFFEKT_SLAKK = 0.03;                  // mindre endringer enn dette er nettspenningen, ikke ovnen
const OMLAER_T = 12;                        // så mange timer med målinger må modellen ha bommet mer enn den pleier før rommet læres på nytt …
const OMLAER_VINDUER = 6;                   // … og over minst så mange vinduer
const AVVIK_HULL_T = 6;                     // et lengre opphold enn dette uten vinduer bryter avviket

// Skalering: modellen regner med tall i samme størrelsesorden, og regnes om når den leses.
const SKALA = [1, 10, 100, 1, 1, 1, 1, 10, 10, 1, 1, 1, 1];
const START = [2.8, 0.8, 0.0, 0.0, 0.0, 0.0, 0.0, 3.0, 0, 0, 0, 0, 0];      // skalert: r=2.8, k=0.08, d=0.3
const P0 = [4, 0.64, 0.25, 1, 1, 1, 0.09, 4, 1, 0.04, 0.04, 0.04, 1];                // startusikkerhet (varians) per parameter
// «Annet» (g) er gratisvarme og får nesten ikke være negativ: når ute- og innetemperaturen
// ligger stille, kan ikke læringen skille et fast tap fra varmetapet mot ute, og la det før i g.
// Da sto varmetapet igjen på nedre grense, og rommet ble aldri regnet som lært.
const NEDRE = [0.05, 0.03, 0, 0, 0, 0, -0.1, 0, 0, -1, -1, -1, 0];
const OVRE = [15, 6, 3, 6, 6, 6, 1.5, 30, 5, 1.5, 1.5, 1.5, 12];

const rund = (v, n = 4) => Math.round(v * 10 ** n) / 10 ** n;
const klem = (v, a, b) => Math.min(b, Math.max(a, v));

function nyKandidat(start = START) {
  const P = new Array(N * N).fill(0);
  for (let i = 0; i < N; i++) P[i * N + i] = P0[i];
  return { th: [...start], P, mse: null, ueff: null };
}

/**
 * Er P en kovarians? Da er x'Px aldri negativ, uansett x (positiv semidefinit). Prøves med
 * Cholesky på korrelasjonene — P med diagonalen skalert til 1. `margin` er den minste
 * egenverdien som godtas: litt under null tåler avrundingen i det som lagres (sju sifre),
 * over null krever at matrisen ikke står og vipper på kanten.
 */
function gyldigP(P, margin = -1e-6) {
  if (!Array.isArray(P) || P.length !== N * N) return false;
  const d = new Array(N);
  for (let i = 0; i < N; i++) {
    if (!(P[i * N + i] > 0) || !Number.isFinite(P[i * N + i])) return false;
    d[i] = Math.sqrt(P[i * N + i]);
  }
  const L = new Array(N * N).fill(0);
  for (let i = 0; i < N; i++) {
    for (let j = 0; j <= i; j++) {
      const a = P[i * N + j];
      const b = P[j * N + i];
      if (!Number.isFinite(a) || !Number.isFinite(b) || Math.abs(a - b) > 1e-6 * d[i] * d[j]) return false;
      let s = (a + b) / (2 * d[i] * d[j]) - (i === j ? margin : 0);
      for (let q = 0; q < j; q++) s -= L[i * N + q] * L[j * N + q];
      if (i !== j) L[i * N + j] = s / L[j * N + j];
      else if (s > 0) L[i * N + i] = Math.sqrt(s);
      else return false;
    }
  }
  return true;
}

/**
 * Gjør usikkerheten til en kandidat gyldig igjen, når den ikke er det.
 *
 * Eldre versjoner klemte diagonalen i P etter den nattlige omregningen uten å skalere
 * kovariansene med. Da kunne x'Px bli negativ, og hver oppdatering etterpå delte på et tall
 * nær null eller under. En slik P ligger lagret i installasjoner som har kjørt lenge, så den
 * må rettes der den står — det holder ikke at nye omregninger gir riktig svar.
 *
 * Variansene (diagonalen) sier hvor sikkert hvert tall er, og beholdes. Kovariansene krympes
 * likt mot null til matrisen er gyldig med god margin; i verste fall står bare diagonalen igjen.
 * @returns {boolean} true når noe måtte rettes
 */
function reparerP(k) {
  if (gyldigP(k.P)) return false;
  if (!Array.isArray(k.P) || k.P.length !== N * N || !k.P.every(Number.isFinite)) { k.P = nyKandidat().P; return true; }
  const P = [...k.P];
  for (let i = 0; i < N; i++) for (let j = 0; j < i; j++) { const v = (P[i * N + j] + P[j * N + i]) / 2; P[i * N + j] = v; P[j * N + i] = v; }
  for (let i = 0; i < N; i++) {
    const d = P[i * N + i];
    if (!(d >= 1e-9)) {
      // Et tall uten varians kan heller ikke henge sammen med de andre.
      for (let j = 0; j < N; j++) { P[i * N + j] = 0; P[j * N + i] = 0; }
      P[i * N + i] = 1e-9;
    } else if (d > P0[i]) {
      const s = Math.sqrt(P0[i] / d);
      for (let j = 0; j < N; j++) { P[i * N + j] *= s; P[j * N + i] *= s; }
    }
  }
  for (const f of [1, 0.9, 0.8, 0.7, 0.6, 0.5, 0.4, 0.3, 0.2, 0.1, 0]) {
    const Q = P.map((v, n) => (n % (N + 1) === 0 ? v : v * f));
    if (f === 0 || gyldigP(Q, 0.01)) { k.P = Q.map((v) => Number(v.toPrecision(7))); break; }
  }
  return true;
}

function nyttRom(start) {
  return {
    v: VERSJON, kand: TREGHETER.map(() => nyKandidat(start)), best: 0,
    n: 0, nVarm: 0, nKald: 0, s2: null, feilKort: null, feilLang: null, sistOmlaert: 0, omlaeringer: 0,
    pmaks: null,
  };
}

/** Forklaringsvariablene for ett vindu (skalert). */
function trekk({ u, diff, vind, sol, aapen, nabo = 0, blokk = 0, du = 0 }) {
  return [u, -diff / 10, -(vind * diff) / 100, sol.ost, sol.sor, sol.vest, 1, -(aapen * diff) / 10, nabo / 10, blokk === 1 ? 1 : 0, blokk === 2 ? 1 : 0, blokk === 3 ? 1 : 0, du];
}

/** Det samme for et helt målevindu (snitt over vinduet), slik læreren ser det. */
function vindusrad(f, u, av = null) {
  const x = [u, -f.diff / 10, -f.vd / 100, f.sol.ost, f.sol.sor, f.sol.vest, 1, -f.ad / 10, (f.nd || 0) / 10, ...(f.b || [0, 0, 0]), f.du || 0];
  // Ledd den nattlige omregningen fant at ikke hjelper i dette rommet, er slått av.
  if (av) for (const i of av) x[i] = 0;
  return x;
}

class Rommodeller {
  /** @param {object} tilstand { rom: {key: {...}}, vindu: {key: {...}} } @param {object} gammel læringen fra før (k, rate_max) */
  constructor(tilstand = {}, gammel = null, historikk = null) {
    this.m = tilstand;
    this.h = historikk;                     // {key: [rad, …]} — lagres for seg, den er stor
    this.m.rom = this.m.rom || {};
    this.m.vindu = this.m.vindu || {};
    this.gammel = (gammel && gammel.soner) || {};
    this.sjekket = new WeakSet();           // rom som er gått over siden oppstart (lagres ikke)
  }

  _rom(key) {
    let rom = this.m.rom[key];
    if (rom && rom.v >= 2 && rom.v < VERSJON && Array.isArray(rom.kand) && rom.kand.every((k) => k.th && k.th.length >= 8 && k.th.length <= N)) {
      // Modellen har fått flere ledd (naborom, døgnprofil, føler på ovnen). Det rommet alt har
      // lært, beholdes; de nye leddene starter på null.
      for (const k of rom.kand) {
        const n = k.th.length;
        if (n === N) continue;
        const P = new Array(N * N).fill(0);
        for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) P[i * N + j] = i < n && j < n ? k.P[i * n + j] : (i === j ? P0[i] : 0);
        k.P = P;
        k.th = k.th.concat(START.slice(n));
      }
      if (rom.v === 2) rom.v = 3;
      delete this.m.vindu[key];
    }
    if (rom && rom.v === 3 && Array.isArray(rom.kand) && rom.kand.every((k) => k.th && k.th.length === N)) {
      // Et fast tap som lå i «annet», flyttes til varmetapet mot ute, regnet ved den
      // temperaturforskjellen rommet har hatt i det siste. Modellen spår da det samme som før.
      const diffs = (rom.siste || []).map((v) => v.diff).filter((d) => Number.isFinite(d) && d > 5);
      const diff = diffs.length ? diffs.reduce((a, b) => a + b, 0) / diffs.length : 20;
      for (const k of rom.kand) {
        if (k.th[6] < NEDRE[6]) {
          k.th[1] = rund(klem(k.th[1] + ((NEDRE[6] - k.th[6]) / diff) * SKALA[1], NEDRE[1], OVRE[1]), 5);
          k.th[6] = NEDRE[6];
        }
      }
      rom.v = 4;
    }
    if (rom && rom.v === 4 && Array.isArray(rom.kand) && rom.kand.every((k) => k.th && k.th.length === N)) rom.v = VERSJON;
    if (!rom || rom.v !== VERSJON) {
      // Det forrige læringssystemet visste noe om rommet: bruk det som utgangspunkt.
      const g = this.gammel[key];
      const start = [...START];
      if (g && Number.isFinite(g.k)) start[1] = klem(g.k * 10, NEDRE[1], OVRE[1]);
      if (g && Number.isFinite(g.rate_max)) start[0] = klem(g.rate_max, NEDRE[0], OVRE[0]);
      rom = nyttRom(start);
      this.m.rom[key] = rom;
    }
    // Første gang rommet brukes etter oppstart: det som ligger lagret, kan være skrevet av en
    // versjon med feil i seg. Usikkerheten rettes der den ikke lenger er en kovarians.
    if (!this.sjekket.has(rom)) {
      this.sjekket.add(rom);
      let rettet = false;
      for (const k of rom.kand) {
        if (!Array.isArray(k.th) || k.th.length !== N || !k.th.every(Number.isFinite)) { Object.assign(k, nyKandidat()); delete k.av; rettet = true; }
        if (reparerP(k)) rettet = true;
      }
      // Skyggen som lærer ved siden av under et avvik (se _avvik), skal være hel — ellers
      // forkastes den, og avviket får begynne forfra.
      const sk = rom.skygge;
      const tall = (th) => Array.isArray(th) && th.length === N && th.every(Number.isFinite);
      const hel = rom.avvik && sk && tall(rom.avvik.th) && rom.avvik.best >= 0 && rom.avvik.best < rom.kand.length && Number.isFinite(rom.avvik.kort)
        && Array.isArray(sk.kand) && sk.kand.length === rom.kand.length
        && sk.kand.every((k) => tall(k.th) && Array.isArray(k.P) && k.P.length === N * N && !reparerP(k));
      if (rettet || !hel) { delete rom.avvik; delete rom.skygge; }
      if (rettet) {
        rom.reparert = (rom.reparert || 0) + 1;
        // Med en ugyldig P bommet modellen stort uten at rommet hadde endret seg. «Lært på nytt»
        // fra den tiden er derfor ikke til å stole på: neste omregning får bruke alle vinduene.
        delete rom.omlaertMs;
      }
    }
    return rom;
  }

  glem(key = null) {
    if (key) { delete this.m.rom[key]; delete this.m.vindu[key]; if (this.h) delete this.h[key]; } else {
      this.m.rom = {}; this.m.vindu = {};
      if (this.h) for (const k of Object.keys(this.h)) delete this.h[k];
    }
  }

  // ------------------------------------------------------------------
  //  Observasjon
  // ------------------------------------------------------------------
  /**
   * Én måling (kalles hvert minutt).
   * @param {string} key
   * @param {object} o {ms, temp, ute, u, vind, sol: {ost, sor, vest}, aapen, effektKw, settpunkt}
   *   u er pådraget 0–1, eller null når det er ukjent (da læres ingenting). settpunkt er det
   *   termostaten står på; det brukes bare til å anslå hva ovnen gjør mens pådraget er ukjent.
   * @returns {boolean} true hvis et vindu ble lukket og modellen oppdatert
   */
  observer(key, o) {
    const { ms, temp, ute } = o;
    if (!Number.isFinite(temp) || !Number.isFinite(ute)) { delete this.m.vindu[key]; return false; }
    const rom = this._rom(key);
    if (Number.isFinite(o.effektKw) && o.effektKw > 0.1) this._effekt(rom, key, o.effektKw, ms);
    let u = o.u === null || o.u === undefined || !Number.isFinite(o.u) ? null : o.u;
    // Med målt effekt er pådraget andelen av ovnens effekt slik den er anslått nå. Den som
    // ringer, regnet med anslaget fra før denne målingen — og det kan nettopp ha endret seg.
    if (u !== null && Number.isFinite(o.effektKw) && rom.pmaks) u = Math.max(0, o.effektKw) / rom.pmaks;
    if (u !== null) u = klem(u, 0, 1.25);
    const naa = {
      u, diff: temp - ute, vind: Number.isFinite(o.vind) ? Math.max(0, o.vind) : 0,
      sol: o.sol || { ost: 0, sor: 0, vest: 0 }, aapen: o.aapen ? 1 : 0,
      // Varme fra resten av huset: hvor mye varmere (eller kaldere) de andre rommene er.
      nd: Number.isFinite(o.nabo) ? o.nabo - temp : 0, blokk: blokkVed(ms),
    };
    let w = this.m.vindu[key];
    // Henger målingene sammen med de forrige, lever det trege pådraget videre — også gjennom
    // tiden pådraget er ukjent (se _ukjentPaadrag). Etter et hull begynner det forfra.
    const sammen = Number.isFinite(rom.ueffMs) && ms > rom.ueffMs && ms - rom.ueffMs <= HULL_MS;
    if (u === null) {
      this._ukjentPaadrag(rom, naa, temp, o.settpunkt, sammen ? (ms - rom.ueffMs) / TIME_MS : null);
      rom.ueffMs = ms;
      delete this.m.vindu[key];
      return false;
    }
    if (!w || ms <= w.sistMs || ms - w.sistMs > HULL_MS) {
      if (!sammen) for (const k of rom.kand) k.ueff = u;
      rom.ueffMs = ms;
      this.m.vindu[key] = this._nyttVindu(ms, temp, naa, false);
      return false;
    }
    // Det som gjaldt siden forrige måling, regnes inn for tiden som har gått.
    const dt = (ms - w.sistMs) / TIME_MS;
    const f = w.forrige;
    w.sum.diff += f.diff * dt;
    w.sum.vd += f.vind * f.diff * dt;
    w.sum.ost += f.sol.ost * dt; w.sum.sor += f.sol.sor * dt; w.sum.vest += f.sol.vest * dt;
    w.sum.ad += f.aapen * f.diff * dt;
    w.sum.nd += (f.nd || 0) * dt;
    w.uf = f.u + ((w.uf ?? f.u) - f.u) * Math.exp(-dt / FOLER_T);
    if (f.blokk > 0) w.sum.b[f.blokk - 1] += dt;
    rom.kand.forEach((k, n) => {
      const tau = TREGHETER[n];
      if (k.ueff === null) k.ueff = f.u;
      // Snittet av det trege pådraget over steget (eksakt for førsteordens treghet).
      if (tau > 0) {
        const a = Math.exp(-dt / tau);
        w.sum.u[n] += f.u * dt + (k.ueff - f.u) * tau * (1 - a);
        k.ueff = f.u + (k.ueff - f.u) * a;
      } else {
        w.sum.u[n] += f.u * dt;
        k.ueff = f.u;
      }
    });
    w.sistMs = ms;
    rom.ueffMs = ms;
    w.forrige = naa;
    const endret = temp !== w.sistT;
    // I det termostaten skifter verdi, ligger den virkelige temperaturen midt mellom de to:
    // det er det eneste øyeblikket avrundingen ikke skjuler noe.
    const kantT = endret ? (w.sistT + temp) / 2 : temp;
    w.sistT = temp;
    const timer = (ms - w.ms0) / TIME_MS;
    if (!w.kant && endret && timer < VINDU_MIN_T) {
      // Første temperaturskifte: herfra er start­temperaturen nøyaktig.
      this.m.vindu[key] = this._nyttVindu(ms, temp, naa, true, kantT, w.uf);
      return false;
    }
    if (!((timer >= VINDU_MIN_T && endret) || timer >= VINDU_MAKS_T)) return false;
    const brukbar = w.kant || timer >= 1.5;
    this.m.vindu[key] = this._nyttVindu(ms, temp, naa, endret, kantT, w.uf);
    if (!brukbar) return false;
    const y = (kantT - w.t0) / timer;
    const felles = { diff: w.sum.diff / timer, vd: w.sum.vd / timer, sol: { ost: w.sum.ost / timer, sor: w.sum.sor / timer, vest: w.sum.vest / timer }, ad: w.sum.ad / timer, nd: w.sum.nd / timer, b: w.sum.b.map((v) => v / timer), du: ((w.uf ?? 0) - (w.uf0 ?? w.uf ?? 0)) / timer };
    this._laer(rom, y, felles, w.sum.u.map((s) => s / timer), { ms, timer, key });
    return true;
  }

  /**
   * Pådraget er ukjent: en ovn uten effektmåling, nær settpunktet. Rommet læres ikke av den
   * tiden. Men varmen i gulvet eller ovnen (det trege pådraget) blir ikke borte av at vi ikke
   * ser den, og neste målevindu begynner med den. Før ble den stående urørt til pådraget var
   * kjent igjen, og så satt rett til 0 eller 1: modellen trodde gulvet var kaldt etter timer med
   * varme, eller gjennomvarmt etter timer uten — og lærte for svak ovn og for lite varmetap i
   * trege rom. Planen fikk samme gale utgangspunkt.
   *
   * Nå regnes det videre med det beste anslaget: under settpunktet står termostaten trolig på,
   * over står den trolig av, og akkurat på settpunktet holder den temperaturen — da er
   * pådraget det modellen mener skal til for å holde den.
   * @param {number|null} dt timer siden forrige måling, eller null etter et hull (da vet vi ikke hva som har skjedd)
   */
  _ukjentPaadrag(rom, naa, temp, settpunkt, dt) {
    const tegn = dt !== null && Number.isFinite(settpunkt) && temp !== settpunkt ? (temp < settpunkt ? 1 : 0) : null;
    rom.kand.forEach((k, n) => {
      let anslag = tegn;
      if (anslag === null) {
        const x = trekk({ u: 0, diff: naa.diff, vind: naa.vind, sol: naa.sol, aapen: naa.aapen, nabo: naa.nd, blokk: naa.blokk });
        if (k.av) for (const i of k.av) x[i] = 0;
        let y0 = 0;                         // det rommet gjør uten varme (°C/t)
        for (let i = 1; i < N; i++) y0 += k.th[i] * x[i];
        anslag = klem(-y0 / Math.max(k.th[0], NEDRE[0]), 0, 1);
      }
      const tau = TREGHETER[n];
      k.ueff = dt !== null && tau > 0 && Number.isFinite(k.ueff) ? anslag + (k.ueff - anslag) * Math.exp(-dt / tau) : anslag;
    });
  }

  /**
   * Ovnens virkelige effekt: det høyeste den har trukket de siste døgnene den har vært på.
   *
   * Per døgn huskes de tre høyeste målingene, og døgnets verdi er den tredje høyeste. Én
   * måling på jordet (en måler som hikker, noe annet i samme stikkontakt et øyeblikk) blir da
   * aldri «ovnens effekt». Anslaget er den høyeste døgnverdien, så det kan også gå ned: er
   * ovnen byttet, eller ble anslaget en gang satt for høyt, faller det når de gamle døgnene
   * går ut. Før kunne det bare stige — og sto det for høyt, trodde planen at ovnen var
   * sterkere enn den er, og startet oppvarmingen for sent.
   */
  _effekt(rom, key, kw, ms) {
    const dogn = Math.floor(ms / (24 * TIME_MS));
    // Eldre versjoner husket bare den høyeste verdien noensinne. Den står som ett døgn i
    // rekka, og går ut som de andre når rommet har fått nok nyere døgn.
    if (!Array.isArray(rom.pd)) rom.pd = rom.pmaks > 0 ? [[dogn - 1, rom.pmaks, rom.pmaks, rom.pmaks]] : [];
    let idag = rom.pd[rom.pd.length - 1];
    if (!idag || idag[0] !== dogn) {
      // Døgn med færre enn tre målinger sier ingenting, og får ikke fortrenge dem som gjør det.
      rom.pd = rom.pd.filter((d) => d.length === 4).slice(-(EFFEKT_DOGN - 1));
      idag = [dogn];
      rom.pd.push(idag);
    }
    if (!(rom.pmaks > 0)) rom.pmaks = rund(kw, 3);            // første måling: bedre enn ingenting
    if (idag.length === 4 && kw <= idag[3]) return;
    const topp = idag.slice(1).concat([rund(kw, 3)]).sort((a, b) => b - a).slice(0, 3);
    idag.splice(1, 3, ...topp);
    const verdier = rom.pd.filter((d) => d.length === 4).map((d) => d[3]);
    if (!verdier.length) return;
    const ny = Math.max(...verdier);
    if (Math.abs(ny - rom.pmaks) > EFFEKT_SLAKK * rom.pmaks) this._nyEffekt(rom, key, ny);
  }

  /**
   * Ta i bruk et nytt anslag for ovnens effekt. Pådraget u er andelen av denne effekten, og r
   * er oppvarmingen ved u = 1. Alt som er uttrykt i u regnes derfor om i samme slengen — r,
   * følerleddet, det trege pådraget, vinduet som står åpent og de lagrede vinduene — så
   * modellen spår nøyaktig det samme etterpå som før. Bare «full effekt» har fått ny verdi.
   */
  _nyEffekt(rom, key, ny) {
    const c = ny / rom.pmaks;
    rom.pmaks = rund(ny, 3);
    for (const k of rom.kand.concat(rom.skygge ? rom.skygge.kand : [])) {
      for (const i of [0, N - 1]) {
        k.th[i] = rund(klem(k.th[i] * c, NEDRE[i], OVRE[i]), 5);
        for (let j = 0; j < N; j++) { k.P[i * N + j] *= c; k.P[j * N + i] *= c; }
      }
      for (let i = 0; i < N; i++) {
        const d = k.P[i * N + i];
        if (d > P0[i]) { const s = Math.sqrt(P0[i] / d); for (let j = 0; j < N; j++) { k.P[i * N + j] *= s; k.P[j * N + i] *= s; } }
      }
      k.P = k.P.map((v) => Number(v.toPrecision(7)));
      if (Number.isFinite(k.ueff)) k.ueff /= c;
    }
    if (rom.avvik && Array.isArray(rom.avvik.th)) for (const i of [0, N - 1]) rom.avvik.th[i] = rund(rom.avvik.th[i] * c, 5);
    const w = this.m.vindu[key];
    if (w) {
      w.sum.u = w.sum.u.map((v) => v / c);
      for (const felt of ['uf', 'uf0']) if (Number.isFinite(w[felt])) w[felt] /= c;
      if (w.forrige && Number.isFinite(w.forrige.u)) w.forrige.u /= c;
    }
    const r3 = (v) => Math.round(v * 1000) / 1000;
    for (const rad of (this.h && this.h[key]) || []) {
      for (let n = 0; n < TREGHETER.length; n++) rad[omregning.R.u + n] = r3(rad[omregning.R.u + n] / c);
      rad[omregning.R.du] = r3(rad[omregning.R.du] / c);
    }
  }

  /** Forkast det påbegynte målevinduet (temperaturen leses fra en ny føler). */
  brytVindu(key) { delete this.m.vindu[key]; }

  _nyttVindu(ms, temp, naa, kant, t0 = temp, uf = naa.u) {
    return { uf, uf0: uf, ms0: ms, t0, sistMs: ms, sistT: temp, kant, forrige: naa, sum: { diff: 0, vd: 0, ost: 0, sor: 0, vest: 0, ad: 0, nd: 0, b: [0, 0, 0], u: TREGHETER.map(() => 0) } };
  }

  /** Oppdater alle kandidatene med ett vindu. */
  _laer(rom, y, f, uSnitt, meta) {
    const feilBest = this._steg(rom, y, f, uSnitt);
    // Under et avvik lærer en skygge av de samme vinduene, med høy vekt på det nye (se _avvik).
    const sk = rom.skygge;
    const feilSkygge = sk ? this._steg(sk, y, f, uSnitt) : null;
    // Vinduet lagres til den nattlige omregningen.
    if (meta.key && this.h) {
      const r3 = (v) => Math.round(v * 1000) / 1000;
      const rad = [meta.ms, r3(meta.timer), r3(y), ...uSnitt.map(r3), r3(f.diff), r3(f.vd), r3(f.sol.ost), r3(f.sol.sor), r3(f.sol.vest), r3(f.ad), r3(f.nd || 0), ...(f.b || [0, 0, 0]).map(r3), r3(f.du || 0)];
      if (rad.length === omregning.RADLENGDE && rad.every(Number.isFinite)) {
        const liste = (this.h[meta.key] || []).filter((v) => meta.ms - v[0] < HISTORIKK_DOGN * 24 * TIME_MS && v[0] < meta.ms);
        liste.push(rad);
        this.h[meta.key] = liste.slice(-HISTORIKK_MAKS);
      }
    }
    // De siste vinduene tas vare på til diagnosen: hva rommet gjorde, og hvor mye modellen bommet.
    rom.siste = (rom.siste || []).concat([{ ms: meta.ms, t: rund(meta.timer, 2), y: rund(y, 2), u: rund(uSnitt[0], 2), diff: rund(f.diff, 1), e: rund(feilBest, 2) }]).slice(-16);
    rom.n += 1;
    if (uSnitt[0] > 0.3) rom.nVarm += 1;
    if (uSnitt[0] < 0.1) rom.nKald += 1;
    // Vinduer med åpen dør eller åpent vindu oppdaterer modellen, men teller ikke i hvor godt
    // den treffer: lufting er uforutsigbar, og skal ikke få rommet til å «lære på nytt».
    if (f.ad !== 0) { rom.hor = []; if (sk) sk.hor = []; return; }
    this._dom(rom, feilBest, meta, rom.n);
    if (sk) this._dom(sk, feilSkygge, meta, rom.n);
    this._avvik(rom, meta, y, f, uSnitt);
  }

  /**
   * Ett vindu inn i en lærer: rommet selv, eller skyggen som lærer ved siden av under et avvik.
   * @returns {number} bommen til kandidaten som gjelder (°C/t), før den lærte av vinduet
   */
  _steg(L, y, f, uSnitt) {
    const sigma = Math.sqrt(L.s2 ?? 0.25);
    let feilBest = null;
    L.kand.forEach((k, n) => {
      const x = vindusrad(f, uSnitt[n], k.av);
      let e = y;
      for (let i = 0; i < N; i++) e -= k.th[i] * x[i];
      if (n === L.best) feilBest = e;
      k.mse = k.mse === null ? e * e : k.mse * 0.93 + e * e * 0.07;
      // Robust: en måling langt utenfor det vanlige får redusert vekt.
      const grense = 3 * Math.max(sigma, 0.2);
      const vekt = Math.abs(e) > grense ? grense / Math.abs(e) : 1;
      const Px = new Array(N).fill(0);
      let xPx = 0;
      const regn = () => {
        xPx = 0;
        for (let i = 0; i < N; i++) { Px[i] = 0; for (let j = 0; j < N; j++) Px[i] += k.P[i * N + j] * x[j]; xPx += x[i] * Px[i]; }
      };
      regn();
      // x'Px er variansen modellen selv mener spådommen har. Den kan ikke være negativ: er den
      // det, er P ødelagt, og nevneren under ville gått mot null eller skiftet fortegn.
      if (xPx < 0) { if (reparerP(k)) regn(); xPx = Math.max(0, xPx); }
      const nevner = GLEMSEL / vekt + xPx;
      for (let i = 0; i < N; i++) k.th[i] = klem(k.th[i] + (Px[i] / nevner) * e, NEDRE[i], OVRE[i]);
      for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) k.P[i * N + j] = (k.P[i * N + j] - (Px[i] * Px[j]) / nevner) / GLEMSEL;
      // Uten variasjon i en variabel vokser usikkerheten av glemselen: hold den under startverdien.
      for (let i = 0; i < N; i++) {
        const d = k.P[i * N + i];
        if (d > P0[i]) {
          const s = Math.sqrt(P0[i] / d);
          for (let j = 0; j < N; j++) { k.P[i * N + j] *= s; k.P[j * N + i] *= s; }
        } else if (d < 1e-9) k.P[i * N + i] = 1e-9;
      }
      k.th = k.th.map((v) => rund(v, 5));
      k.P = k.P.map((v) => Number(v.toPrecision(7)));
    });
    return feilBest;
  }

  /** Hvor godt læreren treffer, etter ett vindu til: bommen nå og vanligvis, tre timer fram, og hvilken treghet som passer. */
  _dom(L, feilBest, meta, n) {
    const a = Math.abs(feilBest);
    // Treffer modellen tre timer fram? Bommene i grader legges sammen over vinduene som dekker
    // de siste tre timene. Avrundingen i termostaten går da i null (det ett vindu får for mye,
    // får det neste for lite), så dette er et ærligere mål enn bommen i hvert korte vindu —
    // og det er så langt fram planen faktisk bruker modellen.
    L.hor = (L.hor || []).filter((v) => meta.ms - v.ms <= (HORISONT_T + 0.25) * TIME_MS && meta.ms > v.ms).concat([{ ms: meta.ms, t: rund(meta.timer, 3), et: rund(feilBest * meta.timer, 3) }]);
    if (L.hor.reduce((sum, v) => sum + v.t, 0) >= HORISONT_T - 0.5) {
      const h = L.hor.reduce((sum, v) => sum + v.et, 0);
      const h2 = Math.min(h * h, 9 * (L.f3 ?? h * h) + 1);
      L.f3 = rund(L.f3 === null || L.f3 === undefined ? h2 : L.f3 * 0.92 + h2 * 0.08, 5);
      L.n3 = (L.n3 || 0) + 1;
    }
    L.s2 = rund(L.s2 === null ? Math.max(feilBest * feilBest, 0.04) : L.s2 * 0.95 + Math.min(feilBest * feilBest, 9 * L.s2 + 0.04) * 0.05, 5);
    L.feilKort = rund(L.feilKort === null ? a : L.feilKort * 0.75 + a * 0.25);
    L.feilLang = rund(L.feilLang === null ? a : L.feilLang * 0.97 + a * 0.03);

    // Hvilken treghet treffer best? Bytt bare når en annen er klart bedre.
    if (n >= 10) {
      let best = L.best;
      L.kand.forEach((k, i) => { if (k.mse < L.kand[best].mse * 0.9) best = i; });
      L.best = best;
    }
  }

  /**
   * Lærer av feil: bommer modellen mye mer enn den pleier, kan noe ha endret seg (ny ovn, en
   * dør som nå står åpen mot gangen, møblert om). Da må det nye veie tungt, og vinduene fra før
   * endringen må ut av den nattlige omregningen.
   *
   * Men en kveld med fyr i peisen eller mange gjester er ikke et nytt rom. Før ble rommet lært
   * på nytt med en gang bommen kom: modellen lærte av peisen med høy vekt, og omregningen
   * hadde for få vinduer å regne på i flere døgn etterpå. Nå avgjør tiden det. Når bommen
   * begynner, tas det vare på to ting: modellen slik den var (dommeren), og en skygge — en kopi
   * med økt usikkerhet, som lærer av de samme vinduene ved siden av. Treffer dommeren igjen, var
   * det noe forbigående: skyggen forkastes, og ingenting er endret. Bommer dommeren fortsatt
   * etter OMLAER_T timer med målinger, er det rommet som er et annet: skyggen tar over, og er da
   * like langt kommet som om rommet var lært på nytt fra første stund.
   */
  _avvik(rom, meta, y, f, uSnitt) {
    let a = rom.avvik;
    // Et gammelt avvik uten vinduer på lenge er ikke «varig»: begynn forfra.
    if (a && !(rom.skygge && meta.ms - a.sist <= AVVIK_HULL_T * TIME_MS && meta.ms > a.sist)) { delete rom.avvik; delete rom.skygge; a = null; }
    if (a) {
      // Dommeren lærer ikke. Den vanlige læringen ville ellers tilpasset seg og erklært avviket
      // for over av seg selv — også når det er rommet som har endret seg.
      const x = vindusrad(f, uSnitt[a.best], a.av);
      let e = y;
      for (let i = 0; i < N; i++) e -= a.th[i] * x[i];
      a.kort = rund(a.kort * 0.75 + Math.abs(e) * 0.25);
    }
    const over = a ? a.kort > 2.2 * Math.max(a.lang, 0.15) : rom.feilKort > 2.2 * Math.max(rom.feilLang, 0.15);
    if (!over) { delete rom.avvik; delete rom.skygge; return; }
    if (!a) {
      if (rom.n < 20 || rom.n - rom.sistOmlaert < 12) return;
      const naa = rom.kand[rom.best];
      rom.avvik = { ms: meta.ms, sist: meta.ms, n: rom.n, t: 0, lang: rom.feilLang, kort: rom.feilKort, best: rom.best, th: [...naa.th], ...(naa.av ? { av: [...naa.av] } : {}) };
      rom.skygge = {
        kand: rom.kand.map((k) => {
          const P = k.P.map((v) => v * 4);
          // Føleren i ovnen er den samme som før: det leddet læres ikke om.
          for (let j = 0; j < N; j++) { P[(N - 1) * N + j] /= 2; P[j * N + (N - 1)] /= 2; }
          for (let i = 0; i < N; i++) {
            const d = P[i * N + i];
            if (d > P0[i]) { const s = Math.sqrt(P0[i] / d); for (let j = 0; j < N; j++) { P[i * N + j] *= s; P[j * N + i] *= s; } }
          }
          return { th: [...k.th], P, mse: k.mse, ...(k.av ? { av: [...k.av] } : {}) };
        }),
        best: rom.best, s2: rom.s2, feilKort: rom.feilKort, feilLang: rom.feilKort, f3: rom.f3 ?? null, n3: rom.n3 || 0, hor: (rom.hor || []).map((v) => ({ ...v })),
      };
      return;
    }
    a.sist = meta.ms;
    a.t = rund(a.t + meta.timer, 3);
    if (a.t < OMLAER_T || rom.n - a.n < OMLAER_VINDUER) return;
    // Rommet har endret seg: skyggen er modellen fra nå av. Det trege pådraget (ueff) er
    // tilstand, ikke lærdom, og blir stående.
    const sk = rom.skygge;
    rom.kand.forEach((k, n) => {
      const ny = sk.kand[n];
      k.th = ny.th; k.P = ny.P; k.mse = ny.mse;
      if (ny.av) k.av = ny.av; else delete k.av;
    });
    rom.best = sk.best; rom.s2 = sk.s2; rom.feilKort = sk.feilKort; rom.feilLang = sk.feilLang; rom.hor = sk.hor;
    if (sk.f3 === null) delete rom.f3; else rom.f3 = sk.f3;
    rom.n3 = sk.n3;
    rom.sistOmlaert = rom.n;
    rom.omlaertMs = a.ms;                   // vinduene fra avviket begynte, er det nye rommet
    rom.omlaeringer += 1;
    delete rom.avvik; delete rom.skygge;
  }

  /**
   * Regn rommet på nytt fra de lagrede vinduene (kalles én gang i døgnet). Tallene, hvilke ledd
   * som er med og tregheten velges etter hva som treffer best på data modellen ikke har sett.
   * @returns {null | {feil3, ledd: string[], rader, dogn, treghet_t}} null når det er for lite å regne på
   */
  regnOm(key, naa) {
    if (!this.h || !this.h[key]) return null;
    const rom = this._rom(key);
    // Har rommet endret seg (modellen lærte det på nytt), gjelder bare vinduene etter det.
    const rader = rom.omlaertMs ? this.h[key].filter((r) => r[0] >= rom.omlaertMs) : this.h[key];
    const svar = omregning.regnOm(rader, { start: START, p0: P0, nedre: NEDRE, ovre: OVRE, kandidater: TREGHETER.length }, naa, rom.best);
    if (!svar) return null;
    // Sikring: den nye modellen tas bare i bruk når den treffer minst like godt som den som
    // gjelder nå, på de siste døgnene. Ellers beholdes det den løpende læringen har kommet til.
    const ferske = rader.filter((r) => naa - r[0] <= 4 * 24 * TIME_MS);
    const gammelTh = rom.kand[rom.best].th.map((v, i) => ((rom.kand[rom.best].av || []).includes(i) ? 0 : v));
    const foer = omregning.horisontfeil(ferske, rom.best, gammelTh);
    const etter = omregning.horisontfeil(ferske, svar.best, svar.kandidater[svar.best].th);
    if (foer && etter && etter.feil > foer.feil * 1.1) {
      rom.omregnet = { ms: naa, avvist: true, feil3: rund(etter.feil, 3), gjeldende: rund(foer.feil, 3), rader: svar.rader, dogn: rund(svar.dogn, 1) };
      return { avvist: true, feil3: etter.feil, gjeldende: foer.feil, rader: svar.rader, dogn: svar.dogn };
    }
    svar.kandidater.forEach((ny, n) => {
      const k = rom.kand[n];
      k.th = ny.th.map((v, i) => rund(klem(v, NEDRE[i], OVRE[i]), 5));
      k.P = ny.P.flat().map((v) => Number(v.toPrecision(7)));
      reparerP(k);                          // sikring: det som tas i bruk, skal være en kovarians
      k.av = ny.av;
      k.mse = ny.s2;
    });
    rom.best = svar.best;
    const valgt = svar.kandidater[svar.best];
    rom.s2 = rund(valgt.s2, 5);
    rom.feilKort = rund(Math.sqrt(valgt.s2));
    rom.feilLang = rom.feilKort;
    rom.f3 = rund(svar.feil3 * svar.feil3, 5);
    rom.n3 = Math.max(rom.n3 || 0, 6);
    rom.hor = [];
    rom.omregnet = { ms: naa, feil3: rund(svar.feil3, 3), ledd: valgt.ledd, rader: svar.rader, dogn: rund(svar.dogn, 1) };
    return { feil3: svar.feil3, ledd: valgt.ledd, rader: svar.rader, dogn: svar.dogn, treghet_t: TREGHETER[svar.best] };
  }

  /** Rådata til diagnosen: alle kandidatene, usikkerheten og de siste vinduene. */
  diagnose(key) {
    const rom = this._rom(key);
    const s2 = rom.s2 ?? 0.25;
    const navn = ['r', 'k', 'kv', 'sol_ost', 'sol_sor', 'sol_vest', 'g', 'd', 'kn', 'g_morgen', 'g_dag', 'g_kveld', 'foler'];
    return {
      vinduer: rom.n, varme: rom.nVarm, kalde: rom.nKald, feil_naa: rom.feilKort, feil_vanlig: rom.feilLang, omlaeringer: rom.omlaeringer,
      pmaks_kw: rom.pmaks, valgt_treghet_t: TREGHETER[rom.best], feil3: rom.n3 >= 6 ? rund(Math.sqrt(rom.f3), 2) : null,
      omregnet: rom.omregnet || null, lagrede_vinduer: this.h && this.h[key] ? this.h[key].length : 0,
      kandidater: rom.kand.map((k, n) => ({
        treghet_t: TREGHETER[n], bom: k.mse === null ? null : rund(Math.sqrt(k.mse), 3),
        ...Object.fromEntries(navn.map((id, i) => [id, rund(k.th[i] / SKALA[i], 4)])),
        usikkerhet: Object.fromEntries(navn.slice(0, 2).map((id, i) => [id, rund(Math.sqrt(Math.max(0, s2 * k.P[i * N + i])) / SKALA[i], 4)])),
        paa_grense: navn.filter((id, i) => i < 2 && (k.th[i] <= NEDRE[i] * 1.05 || k.th[i] >= OVRE[i] * 0.98)),
      })),
      siste: (rom.siste || []).map((v) => ({ ...v })),
      aapent_vindu: this.m.vindu[key] ? { startet: this.m.vindu[key].ms0, start_temp: this.m.vindu[key].t0, sist_temp: this.m.vindu[key].sistT } : null,
    };
  }

  // ------------------------------------------------------------------
  //  Det planleggeren og innsynet bruker
  // ------------------------------------------------------------------
  /**
   * Modellen for et rom i fysiske enheter.
   * `rSikker` og `kSikker` er den forsiktige utgaven (ett standardavvik svakere ovn og større tap).
   */
  modell(key) {
    const rom = this._rom(key);
    const k = rom.kand[rom.best];
    const th = k.th.map((v, i) => v / SKALA[i]);
    const s2 = rom.s2 ?? 0.25;
    const std = (i) => Math.sqrt(Math.max(0, s2 * k.P[i * N + i])) / SKALA[i];
    const feil = Math.sqrt(s2);
    // Bommen etter tre timer, når det er nok å dømme etter; ellers gjelder bommen per vindu.
    const feil3 = rom.n3 >= 6 ? Math.sqrt(rom.f3) : null;
    const relR = std(0) / Math.max(th[0], 0.05);
    const relK = std(1) / Math.max(th[1], 0.003);
    // Tall som står på en grense er ikke lært, de er klemt: da har modellen ikke funnet rommet.
    const paaGrense = th[0] <= NEDRE[0] * 1.05 || th[0] >= OVRE[0] * 0.98 || th[1] * SKALA[1] <= NEDRE[1] * 1.7 || th[1] * SKALA[1] >= OVRE[1] * 0.98;
    const tillit = 1 - klem((relR + relK) / 2, 0, 1);
    // Hvorfor rommet ikke regnes som lært ennå — sagt rett ut, så det kan gjøres noe med.
    let mangler = null;
    if (rom.n < 12) mangler = 'faa';
    else if (rom.nVarm < 3 || rom.nKald < 3) mangler = 'ensidig';
    else if (feil3 !== null ? feil3 >= FEIL3_GRENSE : feil >= 0.8) mangler = 'bommer';
    // Treffer modellen godt tre timer fram, er den lært — også når varmetapet er lite (tunge
    // rom med gulvvarme) eller tallene hver for seg er usikre. Det er treffet planen lever av.
    else if (th[0] <= 0.2 || ((paaGrense || tillit < 0.4) && !(feil3 !== null && feil3 < FEIL3_GOD))) mangler = 'usikker';
    const laert = mangler === null;
    const treffer = feil3 !== null ? 1 - feil3 / FEIL3_GRENSE : 0;
    const sikkerhet = klem((laert ? Math.max(tillit, treffer) : tillit * 0.5) * Math.min(1, rom.n / 12), 0, 1);
    return {
      laert, mangler, n: rom.n, nVarm: rom.nVarm, nKald: rom.nKald,
      r: th[0], k: th[1], kv: th[2], sol: { ost: th[3], sor: th[4], vest: th[5] }, g: th[6], d: th[7], kn: th[8], blokk: [0, th[9], th[10], th[11]], foler: th[12],
      treghet: TREGHETER[rom.best], ueff: k.ueff ?? 0,
      rSikker: Math.max(th[0] - std(0), th[0] * 0.6), kSikker: Math.min(th[1] + std(1), th[1] * 1.5),
      feil: rund(feil, 3), feil3: feil3 === null ? null : rund(feil3, 2), sikkerhet: rund(sikkerhet, 2), omlaeringer: rom.omlaeringer, pmaks: rom.pmaks,
    };
  }

  /**
   * Tapet og gratisvarmen for en modell i gitte forhold — med hele sola og uten margin: det
   * rommet faktisk gjør, ikke det planen tør å regne med. Til sparerapporten.
   */
  vilkaar(modell, forhold) {
    return vilkaar(modell, forhold);
  }
}

/**
 * Tapet og gratisvarmen i en gitt time: {k, gevinst}. `forsiktig` bruker den sikre utgaven
 * og regner ikke med sol (den kan utebli).
 */
function vilkaar(modell, { vind = 0, sol = null, aapen = false, nabo = null, ute = null, ms = null } = {}, forsiktig = false) {
  // Naborommene: −kn·(T − Tnabo) = −kn·(T − ute) + kn·(Tnabo − ute), så leddet deles på tap og gevinst.
  const kn = Number.isFinite(nabo) && Number.isFinite(ute) ? modell.kn || 0 : 0;
  const k = (forsiktig ? modell.kSikker ?? modell.k : modell.k) + (modell.kv || 0) * Math.max(0, vind || 0) + (aapen ? modell.d || 0 : 0) + kn;
  const s = modell.sol || { ost: 0, sor: 0, vest: 0 };
  const solvarme = sol && !forsiktig ? s.ost * sol.ost + s.sor * sol.sor + s.vest * sol.vest : 0;
  const dognvarme = ms !== null && modell.blokk ? modell.blokk[blokkVed(ms)] || 0 : 0;
  return { k: Math.max(0.005, k), gevinst: (modell.g || 0) + solvarme + dognvarme + (kn ? kn * (nabo - ute) : 0) };
}

/** Det modellen sier om rommet, i tall folk kan bruke. `effektKw` er ovnens effekt. */
function innsikt(modell, effektKw) {
  const lagring = effektKw / Math.max(modell.r, 0.05);                 // kWh per grad
  const retninger = [['øst', modell.sol.ost], ['sør', modell.sol.sor], ['vest', modell.sol.vest]].sort((a, b) => b[1] - a[1]);
  return {
    tidskonstant_t: rund(1 / Math.max(modell.k, 0.005), 0),
    tap_w_per_grad: Math.round(modell.k * lagring * 1000),
    lagring_kwh_per_grad: rund(lagring, 2),
    oppvarming_c_per_t: rund(modell.r, 2),
    vind_pst_ved_5ms: Math.round(((modell.kv * 5) / Math.max(modell.k, 0.005)) * 100),
    sol_fra: retninger[0][1] > 0.15 ? retninger[0][0] : null,
    sol_c_per_t: rund(retninger[0][1], 2),
    gratisvarme_c_per_t: rund(modell.g, 2),
    treghet_t: modell.treghet,
    treffer_c_per_t: modell.feil,
    sikkerhet_pst: Math.round(modell.sikkerhet * 100),
  };
}

/**
 * Tilstanden for et rom som alt er lært, med kjente tall. Til tester og simuleringer.
 * @param {object} p {r, k, kv, sol: {ost, sor, vest}, g, d, treghet}
 */
function ferdigLaert(p) {
  const sol = p.sol || {};
  const th = [p.r, p.k, p.kv || 0, sol.ost || 0, sol.sor || 0, sol.vest || 0, p.g || 0, p.d ?? 0.3, p.kn || 0, ...(p.blokk || [0, 0, 0]), p.foler || 0].map((v, i) => v * SKALA[i]);
  const rom = nyttRom(th);
  for (const k of rom.kand) { for (let i = 0; i < N; i++) k.P[i * N + i] = 0.002; k.mse = 0.01; }
  const best = TREGHETER.indexOf(p.treghet || 0);
  return { ...rom, best: best < 0 ? 0 : best, n: 60, nVarm: 20, nKald: 20, s2: 0.01, feilKort: 0.08, feilLang: 0.08 };
}

/** Det samme i en setning eller tre, til innstillingssiden. */
function innsiktTekst(modell, effektKw) {
  const i = innsikt(modell, effektKw);
  if (!modell.laert) {
    if (modell.n === 0) return 'Ikke lært ennå. Følger programmet til rommet er kjent — vanligvis innen et døgn.';
    const hvorfor = {
      faa: `har ${modell.n} av 12 målevinduer`,
      ensidig: `har ${modell.n} målevinduer, men har ${modell.nVarm < 3 ? 'nesten ikke sett ovnen varme' : 'nesten ikke sett rommet kjøle seg ned med ovnen av'}. Uten effektmåling på ovnen ser appen bare når termostaten tydelig varmer eller står. Står ovnen i en stikkontakt med effektmåling, kan du velge den under rommet`,
      bommer: `har ${modell.n} målevinduer, men treffer for dårlig (${Number.isFinite(modell.feil3) ? `bommer ${Number(modell.feil3).toFixed(1).replace('.', ',')} °C tre timer fram` : `bommer ${Number(modell.feil).toFixed(1).replace('.', ',')} °C i timen`}). Det tyder på varme appen ikke ser: en annen varmekilde i rommet, åpne dører til naborom, eller sol`,
      usikker: `har ${modell.n} målevinduer, men tallene er for usikre til å planlegge etter. Det skjer når rommet får varme appen ikke måler, for eksempel en ovn uten effektmåling`,
    }[modell.mangler] || `har ${modell.n} målevinduer`;
    return `Lærer rommet: ${hvorfor}. Følger programmet imens.`;
  }
  const deler = [`Lært (${i.sikkerhet_pst} % sikker): taper ${i.tap_w_per_grad} W per grad mot ute og holder på varmen med en tidskonstant på ${i.tidskonstant_t} timer.`];
  deler.push(`Ovnen løfter rommet ${String(i.oppvarming_c_per_t).replace('.', ',')} °C i timen.`);
  if (i.treghet_t > 0) deler.push(`Varmen bruker rundt ${String(i.treghet_t).replace('.', ',')} timer på å nå rommet.`);
  if (i.vind_pst_ved_5ms >= 8) deler.push(`Vind på 5 m/s øker tapet med ${i.vind_pst_ved_5ms} %.`);
  if (modell.kn > 0.02) deler.push('Får merkbar varme fra resten av huset.');
  if (i.sol_fra) deler.push(`Får mest solvarme fra ${i.sol_fra}.`);
  if (modell.omlaeringer > 0) deler.push(`Har lært rommet på nytt ${modell.omlaeringer} gang${modell.omlaeringer > 1 ? 'er' : ''} etter at det endret seg.`);
  return deler.join(' ');
}

module.exports = { Rommodeller, ferdigLaert, innsiktTekst, vilkaar, innsikt, trekk, blokkVed, gyldigP, TREGHETER, VERSJON, FEIL3_GRENSE };
