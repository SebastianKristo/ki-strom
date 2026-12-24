'use strict';

/**
 * Usikkerheten i rommodellen (P) må være en kovarians: x'Px ≥ 0 for alle x.
 *
 * Den nattlige omregningen klemte før diagonalen i P uten å skalere kovariansene med. Da ble
 * x'Px negativ for helt vanlige målevinduer, og den løpende læringen delte på et tall nær null
 * eller under. Her prøves det tre steder: det omregningen gir fra seg, det som alt ligger lagret
 * fra eldre versjoner, og hele motoren i lukket sløyfe med ekte historikk over flere netter.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Simrom, MIN, LAT, LON } = require('./simhus');
const { Rommodeller, VERSJON } = require('../lib/rommodell');
const omregning = require('../lib/omregning');
const { Motor } = require('../lib/motor');
const { Vaer } = require('../lib/vaer');
const { Spotpriser } = require('../lib/spotpris');
const { kravVed } = require('../lib/program');

const TIME = 3600000;
const N = 13;
const GLEMSEL = 0.995;
const naer = (a, b, slakk, hva = '') => assert.ok(Math.abs(a - b) <= slakk, `${hva} ${a} ≠ ${b} (±${slakk})`);

/**
 * Minste egenverdi av korrelasjonene i P (flat N×N), funnet med Jacobi-rotasjoner. Regnet på
 * en annen måte enn koden som prøves (den bruker Cholesky), så de to ikke kan ta feil likt.
 */
function minsteEgenverdi(P) {
  const d = Array.from({ length: N }, (_, i) => Math.sqrt(P[i * N + i]));
  const A = Array.from({ length: N }, (_, i) => Array.from({ length: N }, (_, j) => (P[i * N + j] + P[j * N + i]) / (2 * d[i] * d[j])));
  for (let runde = 0; runde < 60; runde++) {
    let utenfor = 0;
    for (let p = 0; p < N; p++) for (let q = p + 1; q < N; q++) utenfor += A[p][q] * A[p][q];
    if (utenfor < 1e-22) break;
    for (let p = 0; p < N; p++) {
      for (let q = p + 1; q < N; q++) {
        if (A[p][q] === 0) continue;
        const theta = (A[q][q] - A[p][p]) / (2 * A[p][q]);
        const t = (theta >= 0 ? 1 : -1) / (Math.abs(theta) + Math.sqrt(theta * theta + 1));
        const c = 1 / Math.sqrt(t * t + 1);
        const s = t * c;
        for (let k = 0; k < N; k++) { const a = A[k][p]; const b = A[k][q]; A[k][p] = c * a - s * b; A[k][q] = s * a + c * b; }
        for (let k = 0; k < N; k++) { const a = A[p][k]; const b = A[q][k]; A[p][k] = c * a - s * b; A[q][k] = s * a + c * b; }
      }
    }
  }
  return Math.min(...A.map((rad, i) => rad[i]));
}

/** x'Px for et lagret målevindu og en kandidat — det læringen legger til GLEMSEL i nevneren. */
function xPx(rad, kand, k) {
  const x = omregning.trekk(rad, kand);
  for (const i of (k.av || [])) x[i] = 0;
  let sum = 0;
  for (let i = 0; i < N; i++) for (let j = 0; j < N; j++) sum += x[i] * k.P[i * N + j] * x[j];
  return sum;
}

/** Alle kandidatene i et rom: P skal være tall, og en kovarians. */
function sjekkP(rom, hva) {
  rom.kand.forEach((k, n) => {
    assert.ok(k.P.length === N * N && k.P.every(Number.isFinite), `${hva}, kandidat ${n}: P har hull`);
    const lam = minsteEgenverdi(k.P);
    assert.ok(lam > -1e-5, `${hva}, kandidat ${n}: P er ikke positiv semidefinit (minste egenverdi ${lam.toFixed(4)})`);
  });
}

/**
 * Et simulert rom med vanlig termostat (22 om dagen, 18 om natta), minutt for minutt, mens
 * modellen ser på. `etterVindu(nevner)` kalles for hvert lukkede vindu med nevneren læringen
 * brukte for den valgte kandidaten (regnet fra P slik den sto før oppdateringen).
 */
function kjor(sim, m, h, fraMs, minutter, etterVindu = null) {
  let ms = fraMs;
  for (let n = 0; n < minutter; n++) {
    ms += MIN;
    const v = Simrom.vaer(ms);
    const time = new Date(ms).getUTCHours();
    const s = sim.steg(ms, time >= 5 && time < 22 ? 22 : 18, v);
    const rom = m.m.rom.rom;
    const foer = rom && etterVindu ? { best: rom.best, P: [...rom.kand[rom.best].P], av: rom.kand[rom.best].av } : null;
    const lukket = m.observer('rom', { ms, temp: sim.maalt(), ute: v.ute, u: s.u, vind: v.vind, sol: s.sol, effektKw: s.effektW / 1000 });
    if (lukket && foer) etterVindu(GLEMSEL + xPx(h.rom[h.rom.length - 1], foer.best, foer));
  }
  return ms;
}

test('omregningen gir en usikkerhet som er en kovarians, og læringen etterpå deler aldri på noe nær null', () => {
  // Ni døgn, så en omregning om natta — som i appen.
  const sim = new Simrom({ r: 2.2, k: 0.05 }, { opplosning: 0.1 });
  const h = {};
  const m = new Rommodeller({}, null, h);
  let ms = kjor(sim, m, h, Date.UTC(2026, 10, 1), 9 * 1440);
  const rader = [...h.rom];
  const svar = m.regnOm('rom', ms);
  assert.ok(svar && !svar.avvist, JSON.stringify(svar));
  const rom = m.m.rom.rom;
  sjekkP(rom, 'rett etter omregningen');
  // Vinduene modellen nettopp er regnet fra: variansen i spådommen kan ikke være negativ for noen av dem.
  rom.kand.forEach((k, n) => {
    const minst = Math.min(...rader.map((r) => xPx(r, n, k)));
    assert.ok(minst >= 0, `kandidat ${n}: x'Px = ${minst.toFixed(3)} for et vanlig vindu, så nevneren blir ${(GLEMSEL + minst).toFixed(3)}`);
  });
  // Ingen varians over startverdien (gratisvarmen g har den trangeste: 0,09).
  assert.ok(rom.kand.every((k) => k.P[6 * N + 6] <= 0.09 + 1e-9));

  // Døgnet etter oppdaterer hvert vindu modellen. Nevneren skal ligge trygt over null hver gang,
  // og tallene skal ikke sprette.
  let laveste = Infinity;
  let storsteSprang = 0;
  let forrige = m.modell('rom');
  ms = kjor(sim, m, h, ms, 1440, (nevner) => {
    laveste = Math.min(laveste, nevner);
    const naa = m.modell('rom');
    storsteSprang = Math.max(storsteSprang, Math.abs(naa.k - forrige.k) / forrige.k);
    forrige = naa;
    sjekkP(rom, 'døgnet etter omregningen');
  });
  assert.ok(laveste > 0.9, `laveste nevner døgnet etter omregningen: ${laveste.toFixed(3)}`);
  assert.ok(storsteSprang < 0.15, `varmetapet hoppet ${(100 * storsteSprang).toFixed(0)} % i ett vindu`);
  assert.equal(m.modell('rom').omlaeringer, 0);
  naer(m.modell('rom').r, 2.2, 0.15, 'r');
  naer(m.modell('rom').k, 0.05, 0.006, 'k');
});

test('en lagret P som ikke er en kovarians, repareres første gang rommet brukes', () => {
  // Tilstanden slik en eldre versjon lagret den etter omregningen (samme rom som over, natt ni):
  // variansen til g er klemt til 0,09, mens kovariansen mot k (0,15) står igjen — større enn
  // √(0,09 · 0,069) = 0,079, som er det meste to tall med de variansene kan henge sammen.
  const lagret = [
    { th: [2.1816, 0.50036, 0, 0, 0, 0, 0.01022, 3, 0, 0, 0, 0, 0], av: [2, 3, 4, 5, 7, 8, 9, 10, 11, 12], mse: 0.01,
      P: [[0, 0, 0.04567212], [0, 1, 0.00914994], [0, 6, -0.00275057], [1, 1, 0.06928557], [1, 6, 0.1522585], [6, 6, 0.09]] },
    { th: [2.9595, 0.66812, 0, 0, 0, 0, 0.2088, 3, 0, -0.42423, -0.23678, -0.21996, 0.67238], av: [2, 3, 4, 5, 7, 8], mse: 0.0437,
      P: [[0, 0, 0.2555087], [0, 1, 0.05046855], [0, 6, 0.04271072], [0, 9, -0.135409], [0, 10, -0.0587963], [0, 11, -0.04591041], [0, 12, 0.008245385], [1, 1, 0.07340152], [1, 6, 0.1531967], [1, 9, -0.02344395], [1, 10, -0.0214653], [1, 11, -0.008054511], [1, 12, 0.0007131258], [6, 6, 0.09], [6, 9, -0.03877813], [6, 10, -0.05570247], [6, 11, -0.02923957], [6, 12, -0.001470483], [9, 9, 0.04], [9, 10, 0.05328257], [9, 11, 0.04792309], [9, 12, -0.003563218], [10, 10, 0.04], [10, 11, 0.03336366], [10, 12, -0.001010923], [11, 11, 0.04], [11, 12, -0.00002842247], [12, 12, 0.009442391]] },
    { th: [2.46395, 0.5747, 0, 0, 0, 0, 0.08921, 3, 0, 0.12458, -0.22483, -0.12105, 0.63151], av: [2, 3, 4, 5, 7, 8], mse: 0.2066,
      P: [[0, 0, 0.4496363], [0, 1, 0.08415741], [0, 6, 0.03126503], [0, 9, -0.1448925], [0, 10, -0.09234014], [0, 11, -0.05163058], [0, 12, 0.01113774], [1, 1, 0.05545083], [1, 6, 0.09320992], [1, 9, -0.02235405], [1, 10, -0.02000886], [1, 11, -0.006161697], [1, 12, 0.001603258], [6, 6, 0.09], [6, 9, -0.01609705], [6, 10, -0.02877101], [6, 11, -0.01257104], [6, 12, -0.0008115583], [9, 9, 0.04], [9, 10, 0.04372396], [9, 11, 0.03200121], [9, 12, -0.003079586], [10, 10, 0.04], [10, 11, 0.02492014], [10, 12, -0.001781863], [11, 11, 0.04], [11, 12, -0.0001971426], [12, 12, 0.009420338]] },
  ];
  const tilstand = () => {
    const kand = lagret.map((k) => {
      const P = new Array(N * N).fill(0);
      for (let i = 0; i < N; i++) P[i * N + i] = 1e-9;
      for (const [i, j, v] of k.P) { P[i * N + j] = v; P[j * N + i] = v; }
      return { th: [...k.th], P, av: [...k.av], mse: k.mse, ueff: 0 };
    });
    const start = Date.UTC(2026, 10, 10);
    // Slik kommer den tilbake fra lageret: gjennom JSON.
    return JSON.parse(JSON.stringify({ rom: { rom: { v: VERSJON, kand, best: 0, n: 410, nVarm: 260, nKald: 96, s2: 0.01, feilKort: 0.1, feilLang: 0.1, sistOmlaert: 398, omlaeringer: 1, omlaertMs: start - 6 * TIME, f3: 0.00167, n3: 406, pmaks: 1 } } }));
  };
  // Utgangspunktet er virkelig ugyldig — ellers prøver ikke testen noe.
  assert.ok(minsteEgenverdi(tilstand().rom.rom.kand[0].P) < -0.5);

  const t = tilstand();
  const diagonal = t.rom.rom.kand.map((k) => Array.from({ length: N }, (_, i) => k.P[i * N + i]));
  const h = {};
  const m = new Rommodeller(t, null, h);
  const foer = m.modell('rom');                       // første bruk
  const rom = m.m.rom.rom;
  sjekkP(rom, 'etter første bruk');
  // Variansene — hvor sikkert hvert tall er — står som de sto, og tallene selv er urørt.
  rom.kand.forEach((k, n) => { for (let i = 0; i < N; i++) naer(k.P[i * N + i], diagonal[n][i], 1e-12, `varians ${i}`); });
  assert.deepEqual(rom.kand.map((k) => k.th), lagret.map((k) => k.th));
  naer(foer.r, 2.1816, 1e-9); naer(foer.k, 0.050036, 1e-9);
  assert.equal(foer.laert, true);
  // «Lært på nytt» fra tiden med ugyldig P er ikke til å stole på: neste omregning får alle vinduene.
  assert.equal(rom.omlaertMs, undefined);
  assert.equal(m.diagnose('rom').omlaeringer, 1);     // tellingen røres ikke

  // Et døgn videre fra den reparerte tilstanden: læringen oppfører seg.
  const sim = new Simrom({ r: 2.2, k: 0.05 }, { opplosning: 0.1, start: 21 });
  let laveste = Infinity;
  kjor(sim, m, h, Date.UTC(2026, 10, 10), 1440, (nevner) => { laveste = Math.min(laveste, nevner); sjekkP(rom, 'døgnet etter reparasjonen'); });
  assert.ok(laveste > 0.9, `laveste nevner: ${laveste.toFixed(3)}`);
  naer(m.modell('rom').r, 2.2, 0.2, 'r');
  naer(m.modell('rom').k, 0.05, 0.008, 'k');
  assert.equal(m.modell('rom').omlaeringer, 1);

  // En gyldig tilstand røres ikke, og hull i det lagrede (NaN blir null i JSON) gir en ny start for den kandidaten.
  const gyldig = JSON.parse(JSON.stringify(m.m));
  const urort = new Rommodeller(JSON.parse(JSON.stringify(gyldig)));
  urort.modell('rom');
  assert.deepEqual(urort.m.rom.rom.kand.map((k) => k.P), gyldig.rom.rom.kand.map((k) => k.P));
  assert.equal(urort.m.rom.rom.omlaertMs, gyldig.rom.rom.omlaertMs);
  const hull = tilstand();
  hull.rom.rom.kand[1].P[5] = null;
  hull.rom.rom.kand[2].th[1] = null;
  const m3 = new Rommodeller(hull);
  assert.equal(m3.modell('rom').laert, true);
  sjekkP(m3.m.rom.rom, 'etter hull i det lagrede');
  assert.ok(m3.m.rom.rom.kand.every((k) => k.th.every(Number.isFinite)));
});

test('lukket sløyfe med ekte historikk: P er en kovarians natt etter natt, og rommet er varmt om morgenen', () => {
  // Hele motoren styrer et simulert rom i seks døgn. Historikken er med, så rommet regnes på nytt
  // hver natt fra det tredje døgnet — og den løpende læringen fortsetter fra det omregningen ga.
  const sann = { r: 3.0, k: 0.08, effektKw: 1.5 };
  const start = kal.osloTilUtc(2026, 11, 2, 0);
  const sone = { key: 'rom', navn: 'Rom', type: 'panel', prio: 3, nominell: sann.effektKw, profil: 'fellesrom', dag: 22, natt: 18 };
  const innst = { soner: [sone], skygge: false, dagStart: '06:00', nattStart: '23:00', planTimer: 12 };
  const h = {};
  const m = new Motor({}, innst, h);
  const sim = new Simrom(sann, { start: 21 });
  const spot = new Spotpriser();
  const pris = (ms) => { const t = kal.osloDeler(ms).time; return (t >= 7 && t < 10) || (t >= 17 && t < 21) ? 2.2 : t < 5 ? 0.3 : 0.9; };
  const dager = 6;
  for (let t = 0; t < (dager + 2) * 24; t++) spot.leggTil([{ start: start + t * TIME, slutt: start + (t + 1) * TIME, pris: pris(start + t * TIME) }]);
  const kalk = { takForIdag: () => null, marginalpris: (ms, s) => s.snitt(kal.timestart(ms), kal.timestart(ms) + TIME) + 0.5 };
  let sp = 22;
  let ms = start;
  let omregnet = 0;
  let vinduer = 0;
  let forKaldt = 0;
  let laveste = Infinity;
  let verstR = 0;
  let verstK = 0;
  let vaer = null;
  for (let n = 0; n < dager * 1440; n++) {
    ms += MIN;
    const v = Simrom.vaer(ms);
    const s = sim.steg(ms, sp, v);
    // Varselet hentes på nytt hvert tiende minutt, og bommer litt — mer jo lenger fram.
    if (n % 10 === 0) vaer = new Vaer(Array.from({ length: 30 }, (_, t) => { const x = Simrom.vaer(ms + (t - 1) * TIME); return { ms: ms + (t - 1) * TIME, temp: x.ute + (t > 1 ? 0.8 * Math.sin(t) : 0), vind: x.vind, sky: x.sky }; }), ms);
    const rom = m.modeller.m.rom.rom;
    const foer = rom ? { n: rom.n, best: rom.best, P: [...rom.kand[rom.best].P], av: rom.kand[rom.best].av } : null;
    const b = m.tick({
      ms, kalk, spot, vaer, uteMaalt: v.ute, totalW: 600 + s.effektW, timeKwh: 0.5, sted: { lat: LAT, lon: LON },
      maalinger: { rom: { temp: sim.maalt(), settpunkt: sp, effektW: s.effektW, levende: true } },
    });
    if (b.soner[0].settpunkt !== null) sp = b.soner[0].settpunkt;
    const etter = m.modeller.m.rom.rom;
    const bleOmregnet = b.hendelser.some((x) => x.type === 'omregnet');
    if (bleOmregnet) { omregnet += 1; sjekkP(etter, `etter omregning nr. ${omregnet}`); }
    // Et vindu ble lukket i dette ticket (og modellen ikke byttet ut av omregningen i samme tick):
    if (foer && etter.n > foer.n && !bleOmregnet) {
      vinduer += 1;
      if (omregnet > 0) laveste = Math.min(laveste, GLEMSEL + xPx(h.rom[h.rom.length - 1], foer.best, foer));
      sjekkP(etter, `vindu ${etter.n}`);
    }
    if (n >= 3 * 1440) {
      const krav = kravVed(sone, ms, innst).min;
      if (krav >= 22 && sim.T < krav - 0.7) forKaldt += 1;
      const x = m.modeller.modell('rom');
      verstR = Math.max(verstR, Math.abs(x.r - sann.r) / sann.r);
      verstK = Math.max(verstK, Math.abs(x.k - sann.k) / sann.k);
    }
  }
  assert.ok(omregnet >= 3, `omregninger: ${omregnet}`);
  assert.ok(vinduer > 100, `vinduer: ${vinduer}`);
  assert.ok(laveste > 0.9, `laveste nevner etter første omregning: ${laveste.toFixed(3)}`);
  const x = m.modeller.modell('rom');
  assert.equal(x.omlaeringer, 0, 'ingenting har endret seg i rommet: det skal ikke læres på nytt');
  assert.equal(x.laert, true);
  assert.ok(verstR < 0.12 && verstK < 0.25, `største avvik etter døgn tre: r ${(100 * verstR).toFixed(0)} %, k ${(100 * verstK).toFixed(0)} %`);
  assert.equal(forKaldt, 0, `minutter mer enn 0,7 °C for kaldt på dagtid: ${forKaldt}`);
  assert.equal(m.t.treff.rom.sene, 0);
});
