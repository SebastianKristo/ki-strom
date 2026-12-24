'use strict';

/**
 * Simulering: timegrensen som forsvarer kapasitetstrinnet — før og etter.
 *
 *   node scripts/simuler-trinn.js [måneder per tilfelle, standard 300]
 *
 * FØR:  grensen var det dagen i dag tåler alene (3 · terskel − de to høyeste andre dagene).
 * ETTER: grensen er det hver gjenstående dag i måneden kan ende på (lib/fastledd.js
 *        holdbarGrense). Siste dag i måneden er de to like.
 *
 * Dette er en grov timesmodell av et hus, laget for å sammenligne de to grensene under like
 * forhold. Den er ikke målt i et ekte hus, og den simulerer ikke hele motoren: varmen er én
 * samlet last som kan utsettes, bilen lader når det er plass, og prognosefeilen er tilfeldig.
 * Tallene sier noe om retningen og størrelsesordenen, ikke om en bestemt bolig.
 *
 * Felles for begge: laveste grense 3,0 kWh, absolutt grense 6,0 kWh, reserve 0,3 kWh, og
 * kapasitetstrinnene til Elvia slik de ligger i lib/tariffer.json.
 */

const fl = require('../lib/fastledd');
const tariffer = require('../lib/tariffer.json');

const TRINN = fl.hentKapasitetstrinn(tariffer.nettselskap.elvia, 'bolig');
const TARIFF = { metode: fl.METODE.TRE_DOGNMAX_MND, trinn: TRINN, terskelInkludert: true };
const GULV = 3.0;
const MAKS = 6.0;
const RESERVE = 0.3;
const DAGER = 30;

function tilfeldig(fro) {
  let a = fro >>> 0;
  const neste = () => {
    a = (a + 0x6D2B79F5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const normal = () => Math.sqrt(-2 * Math.log(1 - neste())) * Math.cos(2 * Math.PI * neste());
  return { neste, normal };
}

/** Terskelen som forsvares: nærmeste trinngrense over snittet av de tre høyeste så langt. */
function forsvart(topper) {
  const grunnlag = fl.fastleddGrunnlag(TARIFF, topper);
  const trinn = fl.fastleddForGrunnlag(TARIFF, grunnlag);
  return fl.nesteTrinn(TARIFF, grunnlag, trinn.pris).terskel;
}

const klem = (v) => Math.min(MAKS, Math.max(GULV, v));

/** Timegrensen etter gammel og ny regel. `andre` er døgnmaksene for de andre dagene. */
function grense(regel, alle, andre, dagerIgjen) {
  const terskel = forsvart(alle);
  if (terskel === null) return { kwh: MAKS, gulv: false };
  const kjente = [...andre].sort((a, b) => b - a).slice(0, 3);
  while (kjente.length < 2) kjente.push(terskel);
  kjente.sort((a, b) => b - a);
  const idag = 3 * terskel - kjente[0] - kjente[1];
  const tak = regel === 'gammel' ? idag : Math.min(idag, fl.holdbarGrense(terskel, andre, dagerIgjen));
  const kwh = klem(tak - RESERVE);
  return { kwh, gulv: tak - RESERVE <= GULV };
}

/** Én måned i ett hus med én regel. Samme frø gir samme vær, bruk og prognosefeil for begge regler. */
function maaned(regel, hus, snittUte, fro) {
  const r = tilfeldig(fro);
  const doegnmaks = [];
  let etterslep = 0;          // utsatt varme som skal tas igjen (kWh)
  let ute = snittUte + 4 * r.normal();
  const ut = { utsatt: 0, etterslepTimer: 0, bilMangler: 0, gulvTimer: 0, lavest: MAKS, over: 0 };
  let bilBehov = 0;
  for (let dag = 0; dag < DAGER; dag++) {
    ute = snittUte + 0.8 * (ute - snittUte) + 2.4 * r.normal();
    let topp = 0;
    const kjorer = r.neste() < hus.bilDager;
    for (let time = 0; time < 24; time++) {
      // Det appen ikke styrer: grunnlast, morgen og kveld, og av og til komfyr eller tørketrommel.
      let u = 0.45 + 0.25 * r.neste();
      if (time >= 6 && time < 9) u += 0.5 + 0.5 * r.neste();
      if (time >= 16 && time < 22) u += 0.7 + 0.6 * r.neste();
      if (time >= 16 && time < 19 && r.neste() < 0.5) u += 1.0 + 1.5 * r.neste();
      if (time >= 9 && time < 21 && r.neste() < 0.06) u += 1.8;
      u *= hus.bruk;
      // Varmen: etter utetemperaturen, med litt mer morgen og kveld.
      const dogn = time >= 5 && time < 8 ? 1.25 : time >= 23 || time < 5 ? 0.8 : 1.0;
      const v = Math.max(0, 20 - ute) * hus.tap * dogn;
      // Bilen kommer hjem kl. 17 og skal være ladet kl. 7.
      if (time === 17 && kjorer) bilBehov += 8 + 10 * r.neste();
      if (time === 7 && bilBehov > 0.5) { ut.bilMangler += bilBehov; bilBehov = 0; }

      const andre = doegnmaks;
      const g = grense(regel, topp > 0 ? doegnmaks.concat([topp]) : doegnmaks, andre, DAGER - dag);
      ut.lavest = Math.min(ut.lavest, g.kwh);
      if (g.gulv) ut.gulvTimer += 1;
      // Motoren fordeler etter det den tror huset bruker; det huset faktisk bruker avviker litt.
      const trodd = Math.max(0.2, u + 0.2 * r.normal());
      const plass = Math.max(0, g.kwh - trodd);
      const onsket = v + Math.min(etterslep, Math.max(0, hus.ovner - v));
      const minst = 0.3 * v;                                   // det rommene trekker selv om de er senket
      const varme = Math.min(onsket, Math.max(minst, plass));
      etterslep = Math.min(8, Math.max(0, etterslep + v - varme));
      ut.utsatt += Math.max(0, v - varme);
      ut.etterslepTimer += etterslep;
      let bil = 0;
      const tilBil = plass - varme;
      const kanLade = time >= 17 || time < 7;
      if (kanLade && bilBehov > 0.2 && tilBil >= 1.4) { bil = Math.min(3.7, tilBil, bilBehov); bilBehov -= bil; }
      const sum = u + varme + bil;
      if (sum > g.kwh + 1e-9) ut.over += 1;
      topp = Math.max(topp, sum);
    }
    doegnmaks.push(Math.round(topp * 1000) / 1000);
  }
  const grunnlag = fl.fastleddGrunnlag(TARIFF, doegnmaks);
  const trinn = fl.fastleddForGrunnlag(TARIFF, grunnlag);
  return { ...ut, grunnlag, pris: trinn.pris, trinn: trinn.tekst };
}

function kjor(antall) {
  const husene = [
    { navn: 'Lite hus uten elbil', tap: 0.07, ovner: 4, bruk: 0.9, bilDager: 0 },
    { navn: 'Enebolig med elbil', tap: 0.10, ovner: 6, bruk: 1.0, bilDager: 0.5 },
    { navn: 'Stor enebolig med elbil', tap: 0.15, ovner: 9, bruk: 1.15, bilDager: 0.6 },
  ];
  const vaer = [['mild', 3], ['vanlig', -3], ['kald', -9]];
  const rader = [];
  for (const hus of husene) {
    for (const [vaernavn, snittUte] of vaer) {
      const sum = { gammel: null, ny: null };
      for (const regel of ['gammel', 'ny']) {
        const s = { pris: 0, utsatt: 0, etterslepTimer: 0, bilMangler: 0, gulvTimer: 0, under5: 0, under10: 0, grunnlag: 0 };
        for (let n = 0; n < antall; n++) {
          const m = maaned(regel, hus, snittUte, 1000 * (husene.indexOf(hus) + 1) + 100 * vaer.findIndex((x) => x[0] === vaernavn) + n * 7919 + 13);
          s.pris += m.pris; s.utsatt += m.utsatt; s.etterslepTimer += m.etterslepTimer; s.bilMangler += m.bilMangler; s.gulvTimer += m.gulvTimer; s.grunnlag += m.grunnlag;
          if (m.grunnlag < 5) s.under5 += 1;
          if (m.grunnlag < 10) s.under10 += 1;
        }
        for (const k of Object.keys(s)) s[k] /= antall;
        sum[regel] = s;
      }
      rader.push({ hus: hus.navn, vaer: vaernavn, ...sum });
    }
  }
  return rader;
}

if (require.main === module) {
  const antall = Math.max(10, Number(process.argv[2]) || 300);
  const f = (v, n = 1) => v.toFixed(n).replace('.', ',');
  console.log(`Timegrensen før og etter — ${antall} simulerte måneder per tilfelle (syntetisk hus, ikke målt).`);
  console.log('Per måned i snitt. «Etterslep» er kWh varme som ventet, summert over timene (lavere er jevnere varme).\n');
  console.log('Hus                      Vær     Regel   Under 5 kW  Fastledd  Utsatt varme  Etterslep  Bil ikke ladet  Timer på laveste grense');
  for (const r of kjor(antall)) {
    for (const regel of ['gammel', 'ny']) {
      const s = r[regel];
      console.log([
        (regel === 'gammel' ? r.hus : '').padEnd(24), (regel === 'gammel' ? r.vaer : '').padEnd(7), (regel === 'gammel' ? 'før' : 'etter').padEnd(7),
        `${f(100 * s.under5, 0)} %`.padStart(10), `${f(s.pris, 0)} kr`.padStart(9), `${f(s.utsatt)} kWh`.padStart(13),
        `${f(s.etterslepTimer, 0)}`.padStart(10), `${f(s.bilMangler)} kWh`.padStart(15), `${f(s.gulvTimer, 0)}`.padStart(12),
      ].join(' '));
    }
  }
}

module.exports = { maaned, kjor, grense, forsvart };
