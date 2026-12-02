'use strict';

/**
 * Håndklevarmer: på i et morgen- og et kveldsvindu, av når huset står tomt.
 *
 * Den slås av og på ved skiftene — når et vindu åpner eller stenger, og når bortemodus slår
 * inn eller ut — ikke fortløpende. Det gir ett tydelig skifte hver gang, og det du selv slår
 * av eller på i mellomtiden får stå til neste skifte.
 *
 * Timebudsjettet får ikke styre den: 100 W monner ikke, og en trang time ville bare fått
 * den til å slå seg av og på.
 */

const { osloDeler } = require('./kalender');
const { minutter, mellom } = require('./program');

const STANDARD = {
  bryter: null,                    // {enhet, kap}
  styr: true,
  morgenStart: '06:00',
  morgenSlutt: '08:00',
  kveldStart: '19:00',
  kveldSlutt: '22:00',
  nominellKw: 0.1,
  naervaer: null,                  // {enhet, kap} — bevegelsessensor på badet
  fukt: null,                      // {enhet, kap} — fuktmåler på badet (dusjen oppdages av at fukten stiger)
  etterMin: 90,                    // så lenge etter at badet ble brukt står den på
  laerVaner: true,                 // lær når badet pleier å brukes, og vær varm på forhånd
  forvarmMin: 30,                  // så lenge i forveien
};

const DOGN_MS = 86400000;
const HALVTIME_MS = 30 * 60000;
const FUKT_HOPP = 8;               // prosentpoeng over det vanlige: noen dusjer

/** Halvtimen på døgnet (0–47) og om det er hverdag eller helg. */
function luke(ms) {
  const d = osloDeler(ms);
  return { type: d.ukedag >= 5 ? 'helg' : 'hverdag', nr: d.time * 2 + (d.minutt >= 30 ? 1 : 0), dato: `${d.aar}-${d.mnd}-${d.dag}` };
}

/**
 * Registrer bruk av badet og lær vanene. Kalles hvert minutt.
 * @param {object} t lagret tilstand: {sistBruk, fuktSnitt, dager: {hverdag, helg}, dato, vaner: {"hverdag-14": {n, dato}}}
 * @param {{bevegelse: boolean|null, fukt: number|null}} maalt
 * @returns {boolean} true hvis badet er i bruk nå
 */
function bruk(t, ms, maalt = {}) {
  t.vaner = t.vaner || {};
  t.dager = t.dager || { hverdag: 0, helg: 0 };
  const l = luke(ms);
  if (t.dato !== l.dato) {
    // Ny dag: eldre vaner teller gradvis mindre, så de følger med når rutinene endrer seg.
    if (t.dato) {
      for (const k of Object.keys(t.vaner)) { t.vaner[k].n *= 0.93; if (t.vaner[k].n < 0.05) delete t.vaner[k]; }
      t.dager.hverdag *= 0.93; t.dager.helg *= 0.93;
    }
    t.dato = l.dato;
    t.dager[l.type] += 1;
  }
  let iBruk = maalt.bevegelse === true;
  if (Number.isFinite(maalt.fukt)) {
    if (!Number.isFinite(t.fuktSnitt)) t.fuktSnitt = maalt.fukt;
    if (maalt.fukt > t.fuktSnitt + FUKT_HOPP) iBruk = true;
    // Det vanlige nivået følger sakte med; under en dusj står det nesten stille.
    t.fuktSnitt += (maalt.fukt - t.fuktSnitt) * (iBruk ? 0.0005 : 0.01);
  }
  if (!iBruk) return false;
  t.sistBruk = ms;
  const nokkel = `${l.type}-${l.nr}`;
  const rad = t.vaner[nokkel] || { n: 0, dato: null };
  if (rad.dato !== l.dato) { rad.n += 1; rad.dato = l.dato; }      // én gang per dag og halvtime
  t.vaner[nokkel] = rad;
  return true;
}

/** Pleier badet å brukes i halvtimen `ms` ligger i? Krever en uke med data og bruk minst annenhver dag. */
function pleierBrukes(t, ms) {
  if (!t || !t.vaner || !t.dager) return false;
  const l = luke(ms);
  const dager = t.dager[l.type] || 0;
  const rad = t.vaner[`${l.type}-${l.nr}`];
  return dager >= (l.type === 'helg' ? 2 : 4) && Boolean(rad) && rad.n / dager >= 0.5;
}

/** @returns {{paa: boolean, grunn: string}} */
function skalPaa(ms, innst, kontekst = {}, tilstand = null) {
  const i = { ...STANDARD, ...(innst || {}) };
  if (kontekst.borte) return { paa: false, grunn: 'Bortemodus' };
  // Badet er nettopp brukt: tørk håndklærne, uansett klokkeslett.
  const etter = Number(i.etterMin) * 60000;
  if (tilstand && Number.isFinite(tilstand.sistBruk) && ms - tilstand.sistBruk < etter) {
    const til = osloDeler(tilstand.sistBruk + etter);
    return { paa: true, grunn: `Badet er brukt — står på til kl. ${String(til.time).padStart(2, '0')}:${String(til.minutt).padStart(2, '0')}` };
  }
  // Lærte vaner: varm i forveien når badet pleier å brukes.
  if (tilstand && i.laerVaner && (pleierBrukes(tilstand, ms) || pleierBrukes(tilstand, ms + Number(i.forvarmMin) * 60000))) {
    return { paa: true, grunn: 'Badet pleier å brukes nå' };
  }
  const d = osloDeler(ms);
  const naa = d.time * 60 + d.minutt;
  const morgen = mellom(minutter(i.morgenStart, 360), minutter(i.morgenSlutt, 480), naa);
  const kveld = mellom(minutter(i.kveldStart, 1140), minutter(i.kveldSlutt, 1320), naa);
  if (!morgen && !kveld) return { paa: false, grunn: 'Utenfor morgen- og kveldsvinduet' };
  return { paa: true, grunn: morgen ? `Morgen til kl. ${i.morgenSlutt}` : `Kveld til kl. ${i.kveldSlutt}` };
}

const SKIFTE_MS = 15 * 60000;

/**
 * Skal releet skrives nå? Returnerer true/false for å slå på/av, eller null for å la det stå.
 *
 * Ved et skifte i det ønskede (og ved første kjøring) settes releet, og det følges opp i et
 * kvarter i tilfelle det ikke svarte med en gang. Etter det røres det ikke før neste skifte.
 *
 * @param {object} tilstand lagret: {onsket, sidenMs}
 * @param {boolean|null} erPaa det releet melder nå (null = svarer ikke)
 */
function skriv(tilstand, ms, onsket, erPaa) {
  if (tilstand.onsket !== onsket) {
    tilstand.onsket = onsket;
    tilstand.sidenMs = ms;
  }
  if (erPaa === null || erPaa === onsket) return null;
  return ms - tilstand.sidenMs < SKIFTE_MS ? onsket : null;
}

module.exports = { STANDARD, skalPaa, skriv, bruk, pleierBrukes, SKIFTE_MS, DOGN_MS, HALVTIME_MS };
