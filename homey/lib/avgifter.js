'use strict';

/**
 * Offentlige satser: forbruksavgift, Enova, mva, strømstøtte og Norgespris.
 *
 * Satsene og reglene er de samme som i Strømkalkulator (fredrik-lindseth/Stromkalkulator,
 * const.py). Alle priser i formlene er inkl. mva; spotpris kommer eks. mva og normaliseres
 * før den brukes.
 *
 * Satsene gjelder ett år om gangen og står i tabellene «…_PER_AAR» lenger ned. Kildene, og hva
 * som er bekreftet og ikke, står i docs/KILDER.md. Konstantene under er 2026-satsene.
 */

const SATSER_GJELDER_AAR = 2026;

// «tiltakssone» er navnet sonen hadde; fra 2027 heter den innsatssonen i loven. Nøkkelen står som den er.
const AVGIFTSSONE = { STANDARD: 'standard', NORD_NORGE: 'nord_norge', TILTAKSSONE: 'tiltakssone' };
const BOLIGTYPE = { BOLIG: 'bolig', FRITIDSBOLIG: 'fritidsbolig', FRITIDSBOLIG_FAST: 'fritidsbolig_fast' };

const FORBRUKSAVGIFT = 0.0713;       // kr/kWh eks. mva (2026, flat hele året)
const ENOVA_AVGIFT = 0.01;           // kr/kWh eks. mva, alle soner
const MVA_SATS = 0.25;

const STROMSTOTTE_TERSKEL_EKS_MVA = 0.77;   // 77 øre/kWh eks. mva (2026)
const STROMSTOTTE_RATE = 0.9;               // 90 % av det som er over terskelen
const STROMSTOTTE_MAKS_KWH = 5000;          // per målepunkt per måned

const NORGESPRIS_STANDARD = 0.5;            // 40 øre + 25 % mva
const NORGESPRIS_NORD = 0.4;                // mva-fritak
const NORGESPRIS_MAKS_KWH_BOLIG = 5000;
const NORGESPRIS_MAKS_KWH_FRITID = 1000;

const mvaSats = (sone) => (sone === AVGIFTSSONE.NORD_NORGE || sone === AVGIFTSSONE.TILTAKSSONE ? 0 : MVA_SATS);
const forbruksavgift = (sone) => (sone === AVGIFTSSONE.TILTAKSSONE ? 0 : FORBRUKSAVGIFT);

/** Offentlige avgifter per kWh inkl. mva (forbruksavgift + Enova). */
const avgifterInklMva = (sone) => (forbruksavgift(sone) + ENOVA_AVGIFT) * (1 + mvaSats(sone));

/** Energiledd inkl. forbruksavgift, Enova og mva, fra nettselskapets rene sats eks. mva. */
const energileddInklMva = (eksMva, sone) => (eksMva + forbruksavgift(sone) + ENOVA_AVGIFT) * (1 + mvaSats(sone));

/** Terskelen sammenlignes med spotpris inkl. mva der mva betales. */
const stromstotteTerskel = (sone) => STROMSTOTTE_TERSKEL_EKS_MVA * (1 + mvaSats(sone));

/** Ren fritidsbolig har ikke rett på strømstøtte. */
const stromstotteMaksKwh = (boligtype) => (boligtype === BOLIGTYPE.FRITIDSBOLIG ? 0 : STROMSTOTTE_MAKS_KWH);

const norgesprisInklMva = (sone) => (mvaSats(sone) === 0 ? NORGESPRIS_NORD : NORGESPRIS_STANDARD);

const norgesprisMaksKwh = (boligtype) => (boligtype === BOLIGTYPE.FRITIDSBOLIG ? NORGESPRIS_MAKS_KWH_FRITID : NORGESPRIS_MAKS_KWH_BOLIG);

/** Strømstøtte i kr/kWh for en timepris inkl. mva. */
const stromstottePerKwh = (spotInklMva, terskel) => (spotInklMva <= terskel ? 0 : (spotInklMva - terskel) * STROMSTOTTE_RATE);

// ----------------------------------------------------------------------
//  Satser på forbruksdatoen
// ----------------------------------------------------------------------
// Satsene slås opp på datoen forbruket gjelder, ikke på klokka nå. Da kan en oppdatering med
// neste års satser installeres i desember uten at desemberforbruket regnes med dem. Et år
// føres opp først når satsene er vedtatt; til da regnes det videre med siste kjente år, og
// `…Kjent` sier at satsen ikke er bekreftet for året.
//
// `forelopig` (en setning i klartekst) settes på et år der tallet er det beste som er kjent, men
// ikke bekreftet vedtatt: appen regner med det og sier fra. Når vedtaket er lest, fjernes merket
// (og tallet rettes om nødvendig). Ingen av årene under er foreløpige nå.
const NASJONALE_AVGIFTER_PER_AAR = {
  2026: { forbruksavgift: FORBRUKSAVGIFT, enova: ENOVA_AVGIFT, mva: MVA_SATS },
  // 2027: Stortingsvedtak 14. desember 2026 om avgift på elektrisk kraft for 2027
  // (FOR-2026-12-14-2941) § 2: 7,32 øre per kWh. Lest på Lovdata 24.12.2026. Fritaket for
  // husholdninger i innsatssonen (før: tiltakssonen) står i særavgiftsloven § 17-4.
  2027: { forbruksavgift: 0.0732, enova: ENOVA_AVGIFT, mva: MVA_SATS },
};
// Strømstønadsforskriften: 79 øre fra 1. januar 2027 (forskrift 15. desember 2026 nr. 2909).
const STROMSTOTTE_TERSKEL_EKS_MVA_PER_AAR = { 2025: 0.75, 2026: STROMSTOTTE_TERSKEL_EKS_MVA, 2027: 0.79 };
// Norgespris eks. mva (forskrift om Norgespris § 10; 45 øre for 2027: forskrift 15. desember 2026
// nr. 2868). Uten vedtatt sats finnes det ingen pris å regne med.
const NORGESPRIS_EKS_MVA_PER_AAR = { 2025: 0.4, 2026: 0.4, 2027: 0.45 };
const NORGESPRIS_FOERSTE_DATO = '2025-10-01';

/** Året i tabellen som gjelder: et år etter tabellens siste får siste kjente, et år før får det første. */
function naermesteAar(tabell, aar) {
  const kjente = Object.keys(tabell).map(Number);
  const tidligere = kjente.filter((k) => k <= aar);
  return tidligere.length ? Math.max(...tidligere) : Math.min(...kjente);
}

const aarAv = (dato) => Number(String(dato).slice(0, 4));

/**
 * Alle satsene som gjelder for forbruk på en lokal dato («ÅÅÅÅ-MM-DD») i en avgiftssone.
 * `norgesprisInklMva` er null når satsen for året ikke er vedtatt.
 */
function satserVed(sone, dato) {
  const aar = aarAv(dato);
  const nasjonale = NASJONALE_AVGIFTER_PER_AAR[naermesteAar(NASJONALE_AVGIFTER_PER_AAR, aar)];
  const fritattMva = sone === AVGIFTSSONE.NORD_NORGE || sone === AVGIFTSSONE.TILTAKSSONE;
  const mva = fritattMva ? 0 : nasjonale.mva;
  const forbruk = sone === AVGIFTSSONE.TILTAKSSONE ? 0 : nasjonale.forbruksavgift;
  const terskel = STROMSTOTTE_TERSKEL_EKS_MVA_PER_AAR[naermesteAar(STROMSTOTTE_TERSKEL_EKS_MVA_PER_AAR, aar)];
  const norgespris = dato < NORGESPRIS_FOERSTE_DATO ? undefined : NORGESPRIS_EKS_MVA_PER_AAR[aar];
  return {
    mvaSats: mva,
    forbruksavgift: forbruk,
    enova: nasjonale.enova,
    avgifterInklMva: (forbruk + nasjonale.enova) * (1 + mva),
    energileddInklMva: (eksMva) => (eksMva + forbruk + nasjonale.enova) * (1 + mva),
    stromstotteTerskel: terskel * (1 + mva),
    norgesprisInklMva: norgespris === undefined ? null : norgespris * (1 + mva),
    avgifterKjent: Object.prototype.hasOwnProperty.call(NASJONALE_AVGIFTER_PER_AAR, aar),
    avgifterForelopig: nasjonale.forelopig || null,      // forbeholdet i klartekst, eller null når satsen er bekreftet
    stromstotteKjent: Object.prototype.hasOwnProperty.call(STROMSTOTTE_TERSKEL_EKS_MVA_PER_AAR, aar),
    norgesprisKjent: norgespris !== undefined,
  };
}

/** NO4 er Nord-Norge (mva-fritak) som standard; nettselskapet kan overstyre. */
function avgiftssoneFor(dso) {
  if (dso.tiltakssone) return AVGIFTSSONE.TILTAKSSONE;
  if (dso.avgiftssone) return dso.avgiftssone;
  return dso.prisomrade === 'NO4' ? AVGIFTSSONE.NORD_NORGE : AVGIFTSSONE.STANDARD;
}

module.exports = {
  SATSER_GJELDER_AAR, AVGIFTSSONE, BOLIGTYPE,
  FORBRUKSAVGIFT, ENOVA_AVGIFT, MVA_SATS, STROMSTOTTE_RATE,
  mvaSats, forbruksavgift, avgifterInklMva, energileddInklMva,
  stromstotteTerskel, stromstotteMaksKwh, norgesprisInklMva, norgesprisMaksKwh,
  stromstottePerKwh, avgiftssoneFor, satserVed, naermesteAar, NASJONALE_AVGIFTER_PER_AAR,
};
