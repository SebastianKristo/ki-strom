'use strict';

/**
 * Avtaleperioder for Norgespris.
 *
 * Første periode startet 1. oktober 2025 og varte ut 2026. Fra 2027 må Norgespris bestilles
 * på nytt for hvert år, og avtalen gjelder fra datoen den er registrert med. Et gammelt
 * «jeg har Norgespris» gjelder derfor bare ut 2026: ved nyttår regnes det strømstøtte igjen,
 * til en avtale for det nye året er registrert. Samme regler som norgespris_avtale.py i
 * Strømkalkulator.
 */

const { osloDeler, osloTilUtc } = require('./kalender');

const FOERSTE_AAR = 2026;
const FOERSTE_START_MS = osloTilUtc(2025, 10, 1);

/** Avtaleåret et tidspunkt hører til: alt til og med 2026 er første periode. */
const avtaleaar = (ms) => Math.max(FOERSTE_AAR, osloDeler(ms).aar);

/** «ÅÅÅÅ-MM-DD» eller «ÅÅÅÅ-MM-DDTtt:mm» (norsk tid) → UTC-ms, eller null. */
function startFraVerdi(verdi) {
  const m = /^(\d{4})-(\d{2})-(\d{2})(?:[T ](\d{2}):(\d{2}))?/.exec(String(verdi || ''));
  if (!m) return null;
  const ms = osloTilUtc(Number(m[1]), Number(m[2]), Number(m[3]), Number(m[4] || 0), Number(m[5] || 0));
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Starten på avtalen for perioden tidspunktet ligger i, eller null uten avtale.
 * @param {object} innst {harNorgespris, norgesprisAvtaler: {"2027": "2027-01-01"}}
 */
function startVed(innst, ms) {
  const aar = avtaleaar(ms);
  const lagret = (innst && innst.norgesprisAvtaler) || {};
  const start = startFraVerdi(lagret[String(aar)]);
  if (start !== null && start >= FOERSTE_START_MS && avtaleaar(start) === aar) return start;
  if (aar === FOERSTE_AAR && innst && innst.harNorgespris === true) return FOERSTE_START_MS;
  return null;
}

/** Har anlegget Norgespris for et intervall som begynner på `ms`? */
function harNorgesprisVed(innst, ms) {
  const start = startVed(innst, ms);
  return start !== null && ms >= start;
}

module.exports = { avtaleaar, startFraVerdi, startVed, harNorgesprisVed, FOERSTE_AAR };
