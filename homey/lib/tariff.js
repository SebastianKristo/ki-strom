'use strict';

/**
 * Nettselskapets tariff på en dato.
 *
 * En oppføring i katalogen har en grunntariff på toppnivået og kan ha en liste
 * `tariffversjoner` med hele tariffer som gjelder fra en lokal dato (`gyldig_fra`,
 * «ÅÅÅÅ-MM-DD»). Den siste versjonen med `gyldig_fra` på eller før datoen gjelder; før den
 * første gjelder toppnivået. En versjon arver ikke fra den før: et tariffelt som mangler,
 * har standardverdien sin.
 *
 * Hvilken dato det spørres om, er kallerens sak: energiledd og dag/natt-regel hører til
 * forbrukets lokale dato, fastleddet til fakturamåneden. Samme regler som tariff.py i
 * Strømkalkulator.
 */

const DOGN_MS = 86400000;

const versjoner = (oppforing) => [...((oppforing && oppforing.tariffversjoner) || [])]
  .filter((v) => v && /^\d{4}-\d{2}-\d{2}$/.test(v.gyldig_fra || ''))
  .sort((a, b) => (a.gyldig_fra < b.gyldig_fra ? -1 : a.gyldig_fra > b.gyldig_fra ? 1 : 0));

/** Versjonen som gjelder på datoen, eller null når toppnivået gjelder. */
function versjonVed(oppforing, dato) {
  let valgt = null;
  for (const v of versjoner(oppforing)) if (v.gyldig_fra <= dato) valgt = v;
  return valgt;
}

/**
 * Oppføringen slik den gjelder på datoen: identitetsfeltene (navn, prisområde, avgiftssone)
 * fra toppnivået, tariffeltene fra versjonen som gjelder.
 * @param {string[]} tariffelt feltnavnene som til sammen er én tariff (tariffer.json)
 */
function tariffVed(oppforing, dato, tariffelt) {
  if (!oppforing) return oppforing;
  const v = versjonVed(oppforing, dato);
  const ut = { ...oppforing };
  delete ut.tariffversjoner;
  if (!v) return ut;
  for (const felt of tariffelt) delete ut[felt];
  for (const felt of tariffelt) if (v[felt] !== undefined) ut[felt] = v[felt];
  ut.gyldig_fra = v.gyldig_fra;
  return ut;
}

/** Den neste versjonen etter datoen, eller null. */
function nesteVersjon(oppforing, dato) {
  return versjoner(oppforing).find((v) => v.gyldig_fra > dato) || null;
}

const dagnr = (dato) => Date.UTC(Number(dato.slice(0, 4)), Number(dato.slice(5, 7)) - 1, Number(dato.slice(8, 10))) / DOGN_MS;
const fraDagnr = (n) => new Date(n * DOGN_MS).toISOString().slice(0, 10);

/**
 * Del vinduet [fra, til) opp der tariffen bytter versjon. For en kalendermåned er `til`
 * den første i neste måned. Segmentene dekker vinduet uten hull: [{fra, til, dager, dso}].
 */
function segmenter(oppforing, fra, til, tariffelt) {
  const skifter = versjoner(oppforing).map((v) => v.gyldig_fra).filter((d) => d > fra && d < til);
  const grenser = [fra, ...new Set(skifter), til];
  const ut = [];
  for (let n = 0; n < grenser.length - 1; n++) {
    ut.push({ fra: grenser[n], til: grenser[n + 1], dager: dagnr(grenser[n + 1]) - dagnr(grenser[n]), dso: tariffVed(oppforing, grenser[n], tariffelt) });
  }
  return ut;
}

module.exports = { versjoner, versjonVed, tariffVed, nesteVersjon, segmenter, dagnr, fraDagnr };
