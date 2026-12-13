'use strict';

/**
 * Dagslogg: forbruk og kostnad per dag, de siste ukene — til historikk-widgeten.
 * Strømkalkulatoren holder bare tallene for i dag og for måneden; her tas dagens tall vare på
 * når dagen er over. [{dato: 'åååå-mm-dd', kwh, kr}], eldste først.
 */
const DAGER = 40;

/** Før dagens tall inn (erstatter dagens rad). Returnerer true når en ny dag ble lagt til. */
function oppdater(logg, dato, kwh, kr) {
  if (!dato || !Number.isFinite(kwh)) return false;
  const rad = { dato, kwh: Math.round(kwh * 100) / 100, kr: Number.isFinite(kr) ? Math.round(kr * 100) / 100 : null };
  const siste = logg[logg.length - 1];
  if (siste && siste.dato === dato) {
    // Tallene for en dag går bare oppover: en omstart som nullstiller dagen skal ikke viske ut det som er ført.
    if (rad.kwh >= siste.kwh) logg[logg.length - 1] = rad;
    return false;
  }
  if (siste && siste.dato > dato) return false;
  logg.push(rad);
  while (logg.length > DAGER) logg.shift();
  return true;
}

module.exports = { oppdater, DAGER };
