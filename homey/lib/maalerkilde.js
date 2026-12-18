'use strict';

/**
 * Hvor forbruket skal regnes fra: målerens kWh-register, eller effekten summert over tid.
 *
 * Registeret er best — det er det samme tallet som fakturaen bygger på. Men et register som
 * står stille mens huset åpenbart bruker strøm, er ikke til å stole på: feil register valgt
 * (eksport i stedet for import), en måler som har sluttet å melde det, eller en kobling som
 * har falt ut. Da regnes det fra effekten til registeret rører seg igjen, i stedet for å
 * vise null forbruk i dagevis.
 */

const STILLE_MS = 2 * 3600000;      // så lenge får registeret stå stille før vi slutter å tro på det
const MIN_EFFEKT_W = 150;           // … mens huset bruker minst så mye
const MAKS_ALDER_MS = 15 * 60000;   // så lenge kan måleren tie før verdiene dens ikke lenger er målinger
const MAKS_TAUS_MS = 3 * 3600000;   // … og aldri lenger enn dette, hvor sjelden den enn pleier å melde
const TAUS_OVER_W = 5;              // en måler som viser (nær) null, har ikke noe nytt å melde
const OPPHOLD_HUSKES = 5;           // så mange opphold mellom meldingene huskes
const MAKS_UVIST_KWH = 0.1;         // så mye kan huset ha brukt uten at registeret viste det, før «uendret» ikke lenger betyr «ingenting brukt»
const MIN_SKYLDIG_KWH = 0.02;       // først når registeret skylder oss mer enn dette, begynner de to timene (STILLE_MS) å løpe
const MAKS_SUM_MS = 6 * 60000;      // lengre opphold mellom to effektmålinger summeres ikke (som i kalkulatoren)

/** Et tidspunkt slik Homey oppgir det (Date, ISO-tekst eller ms) som ms — eller null. */
function tidspunkt(verdi) {
  if (verdi === null || verdi === undefined || verdi === '') return null;
  const ms = verdi instanceof Date ? verdi.getTime() : (typeof verdi === 'number' ? verdi : Date.parse(verdi));
  return Number.isFinite(ms) ? ms : null;
}

/** Kapabiliteter som sier noe om strømmen: effekt, energi, strøm og spenning (også per fase). */
function erStromkapabilitet(id) {
  return /^(measure_power|meter_power|measure_current|measure_voltage)/.test(String(id));
}

/**
 * Hvor lenge måleren kan tie før den regnes som taus: tre ganger det vanlige oppholdet mellom
 * meldingene dens, men aldri under et kvarter og aldri over tre timer. De fleste målere melder
 * hvert sekund til hvert minutt; noen (skytjenester) bare hvert kvarter eller hver time, og
 * de skal ikke regnes som falt ut mellom hver melding.
 * @param {number[]} opphold de siste oppholdene mellom meldinger (ms)
 */
function tausGrense(opphold) {
  const gyldige = (opphold || []).filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (!gyldige.length) return MAKS_ALDER_MS;
  // Medianen (den nederste av to): ett langt utfall blant oppholdene flytter ikke grensen.
  const vanlig = gyldige[Math.floor((gyldige.length - 1) / 2)];
  return Math.min(MAKS_TAUS_MS, Math.max(MAKS_ALDER_MS, 3 * vanlig));
}

/**
 * Lever måleren? En enhet som har falt ut, viser den siste verdien sin til den kommer tilbake —
 * 6 kW i timevis, om det var det den sist meldte. Homey sier fra på to måter: enheten er merket
 * utilgjengelig, eller ingen av verdiene dens har endret seg på lenge.
 *
 * To ting regnes ikke som taushet: en måler som viser (nær) null — den har ikke noe nytt å
 * melde — og en måler Homey ikke oppgir tidspunkter for. Uten effektmåling kan heller ikke
 * taushet skilles fra et hus som ikke bruker strøm; da gjelder bare `tilgjengelig`.
 *
 * @param {object} p
 * @param {boolean|null} p.tilgjengelig  Homeys `available`; null = enheten er ikke lest ennå
 * @param {number|null} p.nyestMs  når måleren sist meldte noe om strømmen (nyeste `lastUpdated`)
 * @param {number|null} p.effekt   siste meldte effekt (W)
 * @param {number} p.naa
 * @param {number} [p.grenseMs]    se tausGrense()
 * @returns {{lever: boolean, alderS: number|null, grunn: 'ok'|'ikke_lest'|'utilgjengelig'|'taus'}}
 */
function maalerLiv({ tilgjengelig, nyestMs, effekt, naa, grenseMs = MAKS_ALDER_MS }) {
  const alderS = Number.isFinite(nyestMs) ? Math.max(0, Math.round((naa - nyestMs) / 1000)) : null;
  if (tilgjengelig === false) return { lever: false, alderS, grunn: 'utilgjengelig' };
  if (tilgjengelig !== true) return { lever: false, alderS, grunn: 'ikke_lest' };
  const taus = alderS !== null && naa - nyestMs > grenseMs && Number.isFinite(effekt) && Math.abs(effekt) > TAUS_OVER_W;
  return { lever: !taus, alderS, grunn: taus ? 'taus' : 'ok' };
}

/** Slik står summen når registeret nettopp har rørt seg: ingenting er brukt som det ikke viser. */
const ingenUvist = () => ({ kwh: 0, hel: true, overMs: null });

/**
 * Det huset har brukt som registeret ikke har vist ennå: effekten summert siden registeret sist
 * endret seg (venstre Riemann — effekten som gjaldt i tiden som gikk; strøm UT av huset teller
 * som null). To ting avgjøres med summen:
 *  - et register som står uendret er bare en måling av «ingenting brukt» når summen er nær null
 *    og ingenting mangler i den (`hel`) — se stilleMaaling();
 *  - registeret «står stille mens huset bruker strøm» først når det har skyldt oss forbruk i to
 *    timer (`overMs`) — se velgKilde(). Et importregister som sto stille mens solcellene
 *    leverte, skylder ingenting før forbruket begynner igjen.
 *
 * @param {{kwh: number, hel: boolean, overMs: number|null}} u  summen hittil. `hel` = ingenting
 *   mangler i den; `overMs` = når den gikk over `skyldigKwh` (null = ikke ennå)
 * @param {number|null} effekt  effekten som gjaldt i tiden som gikk (W); null = ukjent
 * @param {number} fraMs @param {number} tilMs  tiden som gikk
 * @param {number} [skyldigKwh]  mer enn registeret kan skjule mellom to steg (se skyldigFra())
 */
function summerUvist(u, effekt, fraMs, tilMs, skyldigKwh = MIN_SKYLDIG_KWH) {
  const varighet = tilMs - fraMs;
  if (!(varighet > 0)) return u;
  // Ukjent effekt (måleren er ute, eller viser ingen), eller for lenge mellom to målinger:
  // fra nå av mangler det noe i summen. Det som alt er summert, står.
  if (!Number.isFinite(effekt) || varighet > MAKS_SUM_MS) return { ...u, hel: false };
  const kwh = u.kwh + (Math.max(0, effekt) / 1000) * (varighet / 3600000);
  let { overMs } = u;
  // Tidspunktet summen gikk over grensen, inne i tiden som gikk.
  if (overMs === null && kwh > skyldigKwh) overMs = fraMs + varighet * Math.max(0, (skyldigKwh - u.kwh) / (kwh - u.kwh));
  return { kwh, hel: u.hel, overMs };
}

/** Så mye må huset ha brukt før registeret skylder oss et steg: aldri mindre enn registeret kan skjule. */
function skyldigFra(stegKwh = null) {
  return Math.max(MIN_SKYLDIG_KWH, stegKwh || 0);
}

/**
 * Hvor fint registeret teller, lest av desimalene i en verdi (høyst tre): 50003 → 1 kWh,
 * 50003.2 → 0,1 kWh. Et register som teller hele kWh skjuler opptil én kWh mellom hvert steg,
 * uten at noe er galt med det.
 */
function opplosning(kwh) {
  if (!Number.isFinite(kwh)) return null;
  const tekst = String(Math.round(kwh * 1000) / 1000);
  const punkt = tekst.indexOf('.');
  return 10 ** -(punkt < 0 ? 0 : Math.min(3, tekst.length - punkt - 1));
}

/**
 * Er et uendret register en måling av «ingenting brukt»? Bare når effekten har vist det hele
 * veien: summen er hel, og ikke større enn det registeret uansett skjuler mellom to steg.
 * @param {{kwh: number, hel: boolean}} u  se summerUvist()
 * @param {number|null} [stegKwh]  det fineste steget registeret har vist (se opplosning())
 */
function stilleMaaling(u, stegKwh = null) {
  return Boolean(u) && u.hel === true && u.kwh <= Math.max(MAKS_UVIST_KWH, stegKwh || 0);
}

/**
 * @param {object} p
 * @param {boolean} p.harRegister  et kWh-register er valgt
 * @param {number|null} p.energi   siste registerverdi
 * @param {number|null} p.energiEndretMs  når registeret sist endret verdi (eller først ble lest)
 * @param {number|null} p.effekt   siste effekt (W)
 * @param {number} p.naa
 * @param {boolean} [p.lever]      false = måleren har falt ut (se maalerLiv): da måles ingenting
 * @param {{overMs: number|null}} [p.uvist]  det effekten viser at huset har brukt siden registeret
 *   sist endret seg (se summerUvist). Uten den avgjør klokka alene.
 * @returns {{kilde: 'register'|'effekt'|'ingen', stille: boolean}}
 */
function velgKilde({ harRegister, energi, energiEndretMs, effekt, naa, eksport = false, lever = true, uvist = null }) {
  // En måler som har falt ut, måler ikke: verken den siste effekten eller et register som
  // «står stille» sier noe om hva huset bruker nå. Forbruket hentes inn når den er tilbake.
  if (lever === false) return { kilde: 'ingen', stille: false };
  const harEffekt = Number.isFinite(effekt);
  if (!harRegister || !Number.isFinite(energi)) return { kilde: harEffekt ? 'effekt' : 'ingen', stille: false };
  // Et eksportregister, eller et register som står på null mens huset bruker strøm, er ikke
  // forbruket: da er det ingen grunn til å vente to timer før effekten brukes.
  if (harEffekt && (eksport || (energi === 0 && effekt > MIN_EFFEKT_W))) return { kilde: 'effekt', stille: true };
  const lenge = Number.isFinite(energiEndretMs) && naa - energiEndretMs > STILLE_MS;
  // De to timene gjelder forbruk registeret skylder oss. Et importregister som sto stille mens
  // solcellene leverte, eller mens ingenting sto på, «står ikke stille mens huset bruker strøm» i
  // det forbruket begynner igjen: registeret har to timer på seg til å vise det.
  const skyldig = !uvist || (Number.isFinite(uvist.overMs) && naa - uvist.overMs > STILLE_MS);
  const stille = harEffekt && effekt > MIN_EFFEKT_W && lenge && skyldig;
  return { kilde: stille ? 'effekt' : 'register', stille };
}

/**
 * Registeret som faktisk skal brukes. Er et eksportregister valgt og måleren har et register
 * for forbruk, brukes det i stedet — feil valg i oppsettet skal ikke koste en måned med tall.
 * @param {string|null} valgt @param {string[]} kapabiliteter målerens kapabiliteter
 * @returns {{kap: string|null, byttet: boolean, eksport: boolean}}
 */
function velgRegister(valgt, kapabiliteter) {
  if (!valgt) return { kap: null, byttet: false, eksport: false };
  if (rangerRegister(valgt) < 9) return { kap: valgt, byttet: false, eksport: false };
  const bedre = (kapabiliteter || []).filter((k) => k.startsWith('meter_power') && rangerRegister(k) < 5)
    .sort((a, b) => rangerRegister(a) - rangerRegister(b))[0];
  return bedre ? { kap: bedre, byttet: true, eksport: false } : { kap: valgt, byttet: false, eksport: true };
}

/** Rangering av registre når brukeren ikke har valgt: importert energi først, aldri eksport hvis noe annet finnes. */
function rangerRegister(id) {
  const navn = String(id).toLowerCase();
  if (/export|eksport|produ|return|injected|out\b/.test(navn)) return 9;
  if (/import/.test(navn)) return 0;
  if (navn === 'meter_power') return 1;
  if (/peak|tariff|t[12]\b|l[123]\b|phase/.test(navn)) return 5;
  return 3;
}

module.exports = {
  velgKilde, velgRegister, rangerRegister, maalerLiv, tausGrense, tidspunkt, erStromkapabilitet,
  ingenUvist, summerUvist, skyldigFra, stilleMaaling, opplosning,
  STILLE_MS, MIN_EFFEKT_W, MAKS_ALDER_MS, MAKS_TAUS_MS, TAUS_OVER_W, OPPHOLD_HUSKES,
  MAKS_UVIST_KWH, MIN_SKYLDIG_KWH, MAKS_SUM_MS,
};
