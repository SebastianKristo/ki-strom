'use strict';

/**
 * Nattlig omregning av rommodellen fra lagrede målevinduer.
 *
 * Den løpende læringen (rommodell.js) oppdaterer tallene vindu for vindu og glemmer rådataene.
 * Det er raskt, men den kan ikke gå tilbake og se om et ledd faktisk hjelper. Her regnes
 * modellen på nytt fra de siste ukenes vinduer:
 *
 *   - Tilpasning med minste kvadrater, trukket mot et forsiktig utgangspunkt og holdt innenfor
 *     de fysiske grensene. Ferske vinduer teller mest, og enkeltvinduer langt utenfor dempes.
 *   - Prøving på data modellen ikke har sett: perioden deles i bolker, modellen tilpasses uten
 *     én bolk om gangen og dømmes på hvor godt den treffer tre timer fram i den bolken.
 *   - Valg av ledd: vind, sol, naborom, døgnprofil og føler i ovnen tas bare med i et rom der
 *     de gjør treffet på usette data bedre. Et ledd som ikke hjelper, er bare støy.
 *
 * Rene funksjoner uten tilstand, så de kan prøves mot simulerte rom.
 */

const TIME_MS = 3600000;
const DOGN_MS = 24 * TIME_MS;

// Raden som lagres per vindu: [ms, timer, y, u0, u1, u2, diff, vd, øst, sør, vest, ad, nd, b1, b2, b3, du]
const R = { ms: 0, t: 1, y: 2, u: 3, diff: 6, vd: 7, sol: 8, ad: 11, nd: 12, b: 13, du: 16 };
const RADLENGDE = 17;

/** Ledd som velges per rom. Tallene er plassene i parametervektoren (se rommodell.js). */
const GRUPPER = [
  { id: 'vind', navn: 'vind', ledd: [2] },
  { id: 'sol', navn: 'sol', ledd: [3, 4, 5] },
  { id: 'nabo', navn: 'naborom', ledd: [8] },
  { id: 'dogn', navn: 'døgnprofil', ledd: [9, 10, 11] },
  { id: 'foler', navn: 'føler i ovnen', ledd: [12] },
];
const KJERNE = [0, 1, 6];                   // ovn, varmetap, gratisvarme
const AAPEN = 7;

const HALVERING_DOGN = 10;                  // så fort blekner gamle vinduer
const HORISONT_T = 3;
const BOLKER = 5;
const MIN_RADER = 80;
const MIN_DOGN = 3;
const GEVINST = 0.97;                       // et ledd må gjøre treffet minst 3 % bedre for å bli med

/** Forklaringsvariablene for én rad og én treghetskandidat — samme skalering som den løpende læringen. */
function trekk(rad, kand) {
  return [
    rad[R.u + kand], -rad[R.diff] / 10, -rad[R.vd] / 100, rad[R.sol], rad[R.sol + 1], rad[R.sol + 2], 1,
    -rad[R.ad] / 10, rad[R.nd] / 10, rad[R.b], rad[R.b + 1], rad[R.b + 2], rad[R.du],
  ];
}

/** Løs A·x = b (A symmetrisk positiv definit, liten). Gauss med delvis pivotering. */
function los(A, b) {
  const n = b.length;
  const M = A.map((rad, i) => [...rad, b[i]]);
  for (let k = 0; k < n; k++) {
    let p = k;
    for (let i = k + 1; i < n; i++) if (Math.abs(M[i][k]) > Math.abs(M[p][k])) p = i;
    if (Math.abs(M[p][k]) < 1e-12) return null;
    [M[k], M[p]] = [M[p], M[k]];
    for (let i = k + 1; i < n; i++) {
      const f = M[i][k] / M[k][k];
      if (f !== 0) for (let j = k; j <= n; j++) M[i][j] -= f * M[k][j];
    }
  }
  const x = new Array(n).fill(0);
  for (let i = n - 1; i >= 0; i--) {
    let s = M[i][n];
    for (let j = i + 1; j < n; j++) s -= M[i][j] * x[j];
    x[i] = s / M[i][i];
  }
  return x;
}

/** Inversen av en liten symmetrisk matrise, kolonne for kolonne. */
function inverter(A) {
  const n = A.length;
  const ut = Array.from({ length: n }, () => new Array(n).fill(0));
  for (let k = 0; k < n; k++) {
    const e = new Array(n).fill(0); e[k] = 1;
    const x = los(A, e);
    if (!x) return null;
    for (let i = 0; i < n; i++) ut[i][k] = x[i];
  }
  return ut;
}

/**
 * Tilpass én kandidat til radene.
 * @param {Array} rader
 * @param {number} kand treghetskandidaten (0, 1, 2)
 * @param {number[]} aktive plassene som skal læres
 * @param {object} rammer {start, p0, nedre, ovre} — utgangspunkt, startusikkerhet og grenser (skalert)
 * @param {number} naa
 * @returns {{th: number[], P: number[][]|null, s2: number, aktive: number[]}|null}
 */
function tilpass(rader, kand, aktive, rammer, naa) {
  const N = rammer.start.length;
  const X = rader.map((r) => trekk(r, kand));
  const alder = rader.map((r) => Math.max(0, naa - r[R.ms]) / DOGN_MS);
  const grunnvekt = rader.map((r, i) => Math.min(2, r[R.t]) * 0.5 ** (alder[i] / HALVERING_DOGN));
  let robust = rader.map(() => 1);
  let th = [...rammer.start];
  for (const i of [...Array(N).keys()]) if (!aktive.includes(i) && i !== AAPEN) th[i] = 0;
  let fri = [...aktive];
  let s2 = 0.25;
  let Ainv = null;
  for (let runde = 0; runde < 3; runde++) {
    fri = [...aktive];
    const laast = {};
    // Grensene: et tall som vil utenfor, låses på grensen, og resten løses på nytt.
    for (let forsok = 0; forsok <= aktive.length; forsok++) {
      const n = fri.length;
      if (!n) break;
      const A = Array.from({ length: n }, () => new Array(n).fill(0));
      const b = new Array(n).fill(0);
      for (let r = 0; r < rader.length; r++) {
        const w = grunnvekt[r] * robust[r];
        if (w <= 0) continue;
        let rest = rader[r][R.y];
        for (const [i, v] of Object.entries(laast)) rest -= v * X[r][i];
        for (let a = 0; a < n; a++) {
          const xa = X[r][fri[a]];
          if (xa === 0) continue;
          b[a] += w * xa * rest;
          for (let c = a; c < n; c++) A[a][c] += w * xa * X[r][fri[c]];
        }
      }
      for (let a = 0; a < n; a++) {
        for (let c = 0; c < a; c++) A[a][c] = A[c][a];
        // Trekket mot utgangspunktet veier som noen få vinduer: det styrer når dataene tier.
        const tyngde = s2 / rammer.p0[fri[a]];
        A[a][a] += tyngde;
        b[a] += tyngde * rammer.start[fri[a]];
      }
      const x = los(A, b);
      if (!x) return null;
      let verst = -1;
      let overskridelse = 0;
      for (let a = 0; a < n; a++) {
        const i = fri[a];
        const over = Math.max(rammer.nedre[i] - x[a], x[a] - rammer.ovre[i]) / Math.sqrt(rammer.p0[i]);
        if (over > overskridelse + 1e-12) { overskridelse = over; verst = a; }
      }
      if (verst < 0) {
        for (let a = 0; a < n; a++) th[fri[a]] = x[a];
        Ainv = inverter(A);
        break;
      }
      const i = fri[verst];
      laast[i] = Math.min(rammer.ovre[i], Math.max(rammer.nedre[i], x[verst]));
      th[i] = laast[i];
      fri = fri.filter((_, a) => a !== verst);
    }
    // Restene: gir spredningen, og demper vinduer som ligger langt utenfor.
    const rest = rader.map((r, n) => { let e = r[R.y]; for (let i = 0; i < N; i++) e -= th[i] * X[n][i]; return e; });
    const abs = rest.map(Math.abs).sort((a, c) => a - c);
    const skala = Math.max(0.1, (abs[Math.floor(abs.length / 2)] || 0) / 0.6745);
    robust = rest.map((e) => (Math.abs(e) > 2.5 * skala ? (2.5 * skala) / Math.abs(e) : 1));
    let sw = 0;
    let se = 0;
    for (let n = 0; n < rader.length; n++) { const w = grunnvekt[n] * robust[n]; sw += w; se += w * rest[n] * rest[n]; }
    s2 = Math.max(0.01, sw > 0 ? se / sw : 0.25);
  }
  return { th, Ainv, fri, s2, aktive };
}

/** Bommen tre timer fram (°C, kvadratisk snitt) for en modell på et sett rader i tidsrekkefølge. */
function horisontfeil(rader, kand, th) {
  let kjede = [];
  let sum2 = 0;
  let n = 0;
  for (const r of rader) {
    if (r[R.ad] !== 0) { kjede = []; continue; }      // lufting dømmes ikke
    const x = trekk(r, kand);
    let e = r[R.y];
    for (let i = 0; i < th.length; i++) e -= th[i] * x[i];
    kjede = kjede.filter((v) => r[R.ms] - v.ms <= (HORISONT_T + 0.25) * TIME_MS && r[R.ms] > v.ms);
    kjede.push({ ms: r[R.ms], t: r[R.t], et: e * r[R.t] });
    if (kjede.reduce((s, v) => s + v.t, 0) >= HORISONT_T - 0.5) {
      const h = kjede.reduce((s, v) => s + v.et, 0);
      sum2 += h * h;
      n += 1;
    }
  }
  return n ? { feil: Math.sqrt(sum2 / n), n } : null;
}

/** Treffet på usette data: tilpass uten én bolk om gangen, og døm på den. */
function kryssprov(rader, kand, aktive, rammer, naa) {
  const fra = rader[0][R.ms];
  const til = rader[rader.length - 1][R.ms];
  const bredde = (til - fra) / BOLKER;
  if (bredde < 6 * TIME_MS) return null;
  let sum2 = 0;
  let n = 0;
  for (let b = 0; b < BOLKER; b++) {
    const a = fra + b * bredde;
    const z = b === BOLKER - 1 ? til + 1 : a + bredde;
    const ute = rader.filter((r) => r[R.ms] >= a && r[R.ms] < z);
    // En buffer på tre timer på hver side, så kjeden av vinduer ikke lekker over grensen.
    const inne = rader.filter((r) => r[R.ms] < a - HORISONT_T * TIME_MS || r[R.ms] >= z + HORISONT_T * TIME_MS);
    if (ute.length < 4 || inne.length < MIN_RADER / 2) continue;
    const m = tilpass(inne, kand, aktive, rammer, naa);
    if (!m) continue;
    const h = horisontfeil(ute, kand, m.th);
    if (h) { sum2 += h.feil * h.feil * h.n; n += h.n; }
  }
  return n >= 8 ? Math.sqrt(sum2 / n) : null;
}

/**
 * Regn rommet på nytt fra historikken.
 * @param {Array} rader lagrede vinduer, eldste først
 * @param {object} rammer {start, p0, nedre, ovre, kandidater: antall}
 * @param {number} naa
 * @param {number} gjeldende kandidaten som brukes nå (byttes bare når en annen er klart bedre)
 * @returns {null | {kandidater: Array<{th, P, s2, av, feil3, ledd}>, best: number, feil3: number, rader: number, dogn: number}}
 */
function regnOm(rader, rammer, naa, gjeldende = 0) {
  const gode = (rader || []).filter((r) => Array.isArray(r) && r.length === RADLENGDE && r.every(Number.isFinite)).sort((a, b) => a[R.ms] - b[R.ms]);
  if (gode.length < MIN_RADER) return null;
  const dogn = (gode[gode.length - 1][R.ms] - gode[0][R.ms]) / DOGN_MS;
  if (dogn < MIN_DOGN) return null;
  const N = rammer.start.length;
  const kjerne = gode.some((r) => r[R.ad] !== 0) ? [...KJERNE, AAPEN] : [...KJERNE];
  const kandidater = [];
  for (let kand = 0; kand < rammer.kandidater; kand++) {
    let aktive = [...kjerne];
    let feil = kryssprov(gode, kand, aktive, rammer, naa);
    if (feil === null) return null;
    const valgt = [];
    const igjen = [...GRUPPER];
    // Ett ledd om gangen: det som hjelper mest tas med, så lenge det hjelper.
    for (;;) {
      let best = null;
      for (const g of igjen) {
        // Et ledd uten variasjon i dataene (ingen naborom, aldri sol) har ingenting å lære av.
        if (!gode.some((r) => g.ledd.some((i) => trekk(r, kand)[i] !== 0))) continue;
        const f = kryssprov(gode, kand, [...aktive, ...g.ledd], rammer, naa);
        if (f !== null && f < feil * GEVINST && (!best || f < best.f)) best = { g, f };
      }
      if (!best) break;
      aktive = [...aktive, ...best.g.ledd];
      feil = best.f;
      valgt.push(best.g.id);
      igjen.splice(igjen.indexOf(best.g), 1);
    }
    const m = tilpass(gode, kand, aktive, rammer, naa);
    if (!m) return null;
    // Usikkerheten slik den løpende læringen fører den: P, der varians = s2 · P.
    const P = Array.from({ length: N }, () => new Array(N).fill(0));
    for (let i = 0; i < N; i++) P[i][i] = 1e-9;
    // Inversen er symmetrisk på papiret; løst kolonne for kolonne er den det bare nesten.
    if (m.Ainv) m.fri.forEach((i, a) => m.fri.forEach((j, c) => { P[i][j] = (m.Ainv[a][c] + m.Ainv[c][a]) / 2; }));
    // Ingen usikkerhet får være større enn startverdien. Rad og kolonne skaleres da sammen:
    // senkes bare diagonalen, står kovariansene igjen større enn variansene tillater, og P er
    // ikke lenger en kovarians. Den løpende læringen deler på GLEMSEL + x'Px, som da kan bli
    // null eller negativ — og tallene for rommet spretter i stedet for å lære.
    for (let i = 0; i < N; i++) {
      if (P[i][i] > rammer.p0[i]) {
        const s = Math.sqrt(rammer.p0[i] / P[i][i]);
        for (let j = 0; j < N; j++) { P[i][j] *= s; P[j][i] *= s; }
      } else if (!(P[i][i] >= 1e-9)) P[i][i] = 1e-9;
    }
    kandidater.push({
      th: m.th, P, s2: m.s2, feil3: feil, ledd: valgt,
      av: [...Array(N).keys()].filter((i) => !aktive.includes(i)),
    });
  }
  // Tregheten: den som treffer best på usette data, men bytt bare når den er klart bedre.
  let best = Math.min(Math.max(0, gjeldende), kandidater.length - 1);
  kandidater.forEach((k, n) => { if (k.feil3 < kandidater[best].feil3 * 0.95) best = n; });
  return { kandidater, best, feil3: kandidater[best].feil3, rader: gode.length, dogn };
}

module.exports = { regnOm, tilpass, kryssprov, horisontfeil, trekk, GRUPPER, RADLENGDE, R, MIN_RADER, MIN_DOGN };
