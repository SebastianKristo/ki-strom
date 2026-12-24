'use strict';

/**
 * Simulering: hvor godt treffer forbruksprognosen, målt mot to enkle referanser?
 *
 *   node scripts/simuler-prognose.js [døgn i alt, standard 70] [frø, standard 7,21,99]
 *
 * Det som prøves er appens egen prognose (lib/profil.js): hva huset bruker utenom det appen
 * styrer, i snitt resten av timen. Den sammenlignes med:
 *
 *   «som nå»   — lasten akkurat nå varer ut timen (det enkleste man kan gjøre)
 *   «mønster»  — bare det lærte snittet for ukedagen og timen, uten å se på lasten nå
 *
 * Alle tre ser de samme målingene, minutt for minutt, i samme rekkefølge. De første 14 døgnene
 * er bare innkjøring og teller ikke; resten er prøveperioden. Modellene lærer videre underveis,
 * slik appen gjør, men hver prognose er laget FØR timen den gjelder er ferdig — fasiten er
 * aldri sett på forhånd.
 *
 * LASTEN ER SYNTETISK: et tenkt hus med grunnlast, morgen, middag, vask og kveld, trukket med
 * faste frø. Tallene er ikke målt i et ekte hus. De sier noe om rekkefølgen mellom metodene
 * under like forhold, ikke om hvor godt prognosen treffer hos deg — det viser appen selv under
 * Oversikt, etterprøvd time for time mot ditt eget forbruk.
 */

const kal = require('../lib/kalender');
const { Lastprofil } = require('../lib/profil');

const MIN = 60000;
const INNKJORING_DOGN = 14;
const STANDARD_RESERVE = 0.35;

function slump(fro) {
  let a = fro >>> 0;
  return () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Syntetisk «øvrig forbruk» for et hus, minutt for minutt (kW). */
function lagLast(dager, fro, start) {
  const r = slump(fro);
  const norm = () => { let s = 0; for (let i = 0; i < 6; i++) s += r(); return (s - 3) / Math.sqrt(0.5); };
  const n = dager * 1440;
  const kw = new Float64Array(n);
  const legg = (fraMin, varighet, effekt, andel = 1, periode = 6) => {
    const fra = Math.round(fraMin);
    for (let m = Math.max(0, fra); m < Math.min(n, Math.round(fraMin + varighet)); m++) {
      if (andel >= 1 || ((m - fra) % periode) < andel * periode) kw[m] += effekt;
    }
  };
  for (let d = 0; d < dager; d++) {
    const d0 = d * 1440;
    const helg = kal.osloDeler(start + d0 * MIN + 12 * 3600000).ukedag >= 5;
    const borte = r() < 0.05;
    // Grunnlast, kjøl og frys
    for (let m = 0; m < 1440; m++) kw[d0 + m] += 0.22 + (((d0 + m) % 47) < 19 ? 0.09 : 0) + 0.03 * (r() - 0.5);
    if (borte) continue;
    // Lys og elektronikk
    const kveldFra = 16 * 60 + 30 + 40 * r();
    legg(d0 + kveldFra, 23 * 60 + 30 * r() - kveldFra, 0.3 + 0.25 * r());
    const opp = helg ? 8 * 60 + 90 * r() : 6 * 60 + 10 + 25 * r();
    legg(d0 + opp, 60 + 40 * r(), 0.25 + 0.15 * r());
    // Morgen: vannkoker, brødrister, kaffe
    legg(d0 + opp + 5 + 10 * r(), 3, 2.0);
    if (r() < 0.6) legg(d0 + opp + 15 + 20 * r(), 6, 1.6);
    if (r() < 0.7) legg(d0 + opp + 10 + 20 * r(), 4, 1.2);
    if (r() < 0.4) legg(d0 + opp + 25 + 20 * r(), 3, 2.0);
    // Middag: plater, av og til stekeovn, oppvaskmaskin etterpå
    const middag = (helg ? 17.5 * 60 : 16.75 * 60) + (helg ? 45 : 30) * norm();
    if (r() < 0.9) {
      legg(d0 + middag, 25 + 25 * r(), 1.4 + 1.6 * r(), 0.7, 5);
      if (r() < 0.4) { const ovn = middag - 10 + 15 * r(); legg(d0 + ovn, 12, 2.5); legg(d0 + ovn + 12, 25 + 35 * r(), 2.5, 0.55, 7); }
      if (r() < 0.8) { const opv = middag + 60 + 60 * r(); legg(d0 + opv, 130, 0.08); legg(d0 + opv + 8, 12 + 6 * r(), 2.0); legg(d0 + opv + 65, 12 + 6 * r(), 2.0); }
    }
    // Vask og tørk
    if (r() < (helg ? 0.7 : 0.4)) {
      const vask = (8 + 11 * r()) * 60;
      legg(d0 + vask, 80, 0.15); legg(d0 + vask + 5, 15 + 10 * r(), 2.0);
      if (r() < 0.7) legg(d0 + vask + 95 + 60 * r(), 60 + 40 * r(), 2.2, 0.85, 10);
    }
    // Kveld
    const antall = Math.floor(r() * 4);
    for (let i = 0; i < antall; i++) legg(d0 + (19 + 3 * r()) * 60, r() < 0.5 ? 3 : 2 + 2 * r(), r() < 0.5 ? 2.0 : 1.2);
    if (r() < 0.8) legg(d0 + (19 + r()) * 60, 120 + 90 * r(), 0.2 + 0.2 * r());
    if (helg && r() < 0.5) legg(d0 + (10 + 4 * r()) * 60, 20, 1.0);
  }
  return kw;
}

const tomStat = () => ({ n: 0, se: 0, ae: 0, sum: 0, over: 0, reserve: 0 });
function tell(st, bom, reserve) {
  st.n += 1; st.se += bom * bom; st.ae += Math.abs(bom); st.sum += bom; st.reserve += reserve;
  if (bom > reserve) st.over += 1;
}
const oppsummer = (st) => ({
  rmse: Math.sqrt(st.se / st.n), mae: st.ae / st.n, skjevhet: st.sum / st.n,
  reserve: st.reserve / st.n, over: (100 * st.over) / st.n, n: st.n,
});

/**
 * Kjør én serie. Returnerer måltall per metode for prøveperioden:
 * {app, somNaa, monster} → {rmse, mae, skjevhet, reserve, over, n}, og appens feil delt på tid igjen av timen.
 */
function kjor(dager, fro) {
  const start = kal.osloTilUtc(2026, 11, 2, 0, 0);          // en mandag
  const kw = lagLast(dager, fro, start);
  const n = kw.length;
  const pre = new Float64Array(n + 1);
  for (let i = 0; i < n; i++) pre[i + 1] = pre[i] + kw[i];
  const profil = new Lastprofil({});
  const st = { app: tomStat(), somNaa: tomStat(), monster: tomStat() };
  const igjenStat = { '46–60 min': tomStat(), '31–45 min': tomStat(), '16–30 min': tomStat(), '1–15 min': tomStat() };
  for (let i = 0; i < n; i++) {
    const ms = start + i * MIN;
    const naa = kw[i];
    profil.observer(ms, naa);
    if (i < INNKJORING_DOGN * 1440) continue;
    const minutt = i % 60;
    const slutt = i - minutt + 60;
    if (slutt > n) break;
    const igjen = 60 - minutt;
    // Fasit: snittet fra nå og ut timen. Prognosen er laget uten å kjenne den.
    const fasit = (pre[slutt] - pre[i]) / igjen;
    const app = profil.prognose(ms, naa);
    const m = profil.monster(ms);
    tell(st.app, fasit - app, profil.reserve(STANDARD_RESERVE, ms));
    tell(st.somNaa, fasit - naa, STANDARD_RESERVE);
    tell(st.monster, fasit - (m ? m.kw : naa), STANDARD_RESERVE);
    tell(igjenStat[igjen > 45 ? '46–60 min' : igjen > 30 ? '31–45 min' : igjen > 15 ? '16–30 min' : '1–15 min'], fasit - app, 0);
  }
  return {
    app: oppsummer(st.app), somNaa: oppsummer(st.somNaa), monster: oppsummer(st.monster),
    igjen: Object.fromEntries(Object.entries(igjenStat).map(([k, v]) => [k, oppsummer(v).rmse])),
    varighet: profil.treffsikkerhet().varighet,
  };
}

function skriv(dager, froer) {
  const f = (v, d = 3) => v.toFixed(d).replace('.', ',');
  console.log('Forbruksprognosen for resten av timen — SIMULERT med syntetisk last, ikke målt i et ekte hus.');
  console.log(`${dager} døgn per frø: ${INNKJORING_DOGN} døgn innkjøring (teller ikke), ${dager - INNKJORING_DOGN} døgn prøveperiode. Feil i kW (snitt for resten av timen).`);
  console.log('«over reserven» = andel prognoser der huset brukte mer enn prognosen pluss reserven.\n');
  for (const fro of froer) {
    const r = kjor(dager, fro);
    console.log(`Frø ${fro} (${r.app.n} prognoser)`);
    console.log('  metode                         RMSE    MAE     skjevhet  reserve  over reserven');
    for (const [navn, x] of [['appen (lib/profil.js)', r.app], ['referanse: «som nå»', r.somNaa], ['referanse: «mønster»', r.monster]]) {
      console.log(`  ${navn.padEnd(30)} ${f(x.rmse)}   ${f(x.mae)}   ${(x.skjevhet >= 0 ? '+' : '') + f(x.skjevhet)}    ${f(x.reserve)}    ${f(x.over, 1)} %`);
    }
    console.log(`  appens RMSE etter tid igjen av timen: ${Object.entries(r.igjen).map(([k, v]) => `${k}: ${f(v)}`).join(' · ')}`);
    console.log(`  lært varighet for et avvik (rho per kvarter): ${f(r.varighet, 2)}\n`);
  }
}

if (require.main === module) {
  const dager = Math.max(INNKJORING_DOGN + 7, Number(process.argv[2]) || 70);
  const froer = (process.argv[3] || '7,21,99').split(',').map(Number).filter(Number.isFinite);
  skriv(dager, froer);
}

module.exports = { kjor, lagLast, INNKJORING_DOGN };
