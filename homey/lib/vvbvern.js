'use strict';

/**
 * Vernet rundt varmtvannsberederen.
 *
 * Alt her er faste regler. Ingenting læres, og ingen innstilling kan flytte grensene. Reglene
 * avgjør om appen i det hele tatt får slå berederen av (lastflytting), når releet MÅ stå på,
 * og hver av-kommando går gjennom `slippGjennom` før den sendes. Styringen i vvb.js foreslår;
 * vernet bestemmer.
 *
 * Grunnlaget (kilder, ordlyd og dato i docs/KILDER.md):
 *  - FHI: «Still termostaten på varmtvannsberederen til minst 70 °C.» og «Hold varmtvannet varmt
 *    (minimum 60 grader)».
 *  - Helsedirektoratet (for virksomheter): «Vannet i berederen bør jevnlig varmes opp til minst
 *    70 °C …», og vannet ut fra berederen bør ikke være under 55 °C i mer enn 20 minutter per dag.
 *  - DSB: ikke smartplugg på bereder; styringen bør inngå i den faste installasjonen.
 *  - Ingen av kildene sier at en bereder kan stå av det meste av døgnet. Derfor er lastflytting
 *    noe eieren må slå på selv, etter å ha fått vite det.
 *
 * Appen måler ikke vanntemperatur. Den ser at elementet har trukket strøm, og at termostaten
 * deretter har koblet ut. Det er aldri mer enn «varmet til termostatens innstilling», og
 * berederens egen termostat er det som faktisk holder vannet varmt. Tryggeste tilstand er PÅ:
 * alt som er usikkert, ender der.
 */

const GRENSER = Object.freeze({
  MIN_TERMOSTAT_C: 70,          // FHI: minst 70 °C
  MAKS_TERMOSTAT_C: 95,         // høyere er en tastefeil
  MAKS_TIMER_MELLOM: 36,        // lengste tid uten bekreftet full oppvarming mens appen flytter last
  BOR_TIMER_MELLOM: 30,         // lenger enn dette regnes ikke som «varmet i natt»
  MAKS_TIMER_AV: 36,            // releet av så lenge, uansett hvem som slo det av, gir varsel
  KORT_ANDEL: 0.15,             // etter lang hvile: kortere enn dette av det vanlige er ikke en bekreftelse …
  KORT_MIN: 5,                  // … men aldri under fem minutter, og aldri over et kvarter
  KORT_MAKS: 15,
  KORT_ETTER_AV_TIMER: 8,       // «lang hvile»: releet har stått av minst så lenge
  KORT_VENTET_MIN: 10,          // elementet begynte å trekke innen så mange minutter etter påslag
  MAKS_OPPVARMING_TIMER: 14,    // trekker strøm så lenge uten at termostaten kobler ut: noe er galt
  STILLE_TIMER_ETTER_PAASLAG: 48, // på så lenge uten å ha trukket strøm siden påslag: feil
  STILLE_TIMER_ETTER_TREKK: 96, // på så lenge uten å trekke strøm, etter at den sist gjorde det: feil
  EGET_SLIPP_MIN: 15,           // så lenge etter at appen selv slapp releet, kan det tas tilbake
  TAUST_SLIPP_MIN: 10,          // releet har ikke svart på så lenge etter at appen slo det av: appen ber det slå seg PÅ
  TAUST_SLIPP_IGJEN_MIN: 60,    // … og ber igjen så ofte etter at kommandoen er tatt imot (til da: hvert tiende minutt)
});

const TILLIT = Object.freeze({ BEKREFTET: 'bekreftet', ANSLATT: 'anslatt', UKJENT: 'ukjent', FEIL: 'feil' });

/**
 * Hvordan berederen er sikret mot at Homey eller appen faller ut mens releet er av.
 *
 * Bare ett svar gir lov til å slå berederen av: at releet slår seg på av seg selv. En Homey som
 * krasjer eller mister strømmen, kan ikke slå noe på, så sikringen må ligge i releet. «Ingen» er
 * et svar eieren kan gi, men da flyttes ikke oppvarmingen. Under utviklingen fantes et valg der
 * eieren godtok å stå uten sikring (lagret som «godtatt»). Det kom aldri ut i en utgitt versjon,
 * men skulle det ligge lagret et sted, leses det som «ingen».
 */
const UTFALL = Object.freeze({ AUTO_PAA: 'auto_paa', INGEN: 'ingen' });
const UTEN_SIKRING = new Set([UTFALL.INGEN, 'godtatt']);

/** Svaret slik det lagres: «auto_paa», «ingen» eller null (ikke avklart). */
function utfallssvar(verdi) {
  if (verdi === UTFALL.AUTO_PAA) return UTFALL.AUTO_PAA;
  return UTEN_SIKRING.has(verdi) ? UTFALL.INGEN : null;
}

/**
 * Er det bekreftet at lastflytting er forsvarlig for akkurat denne berederen?
 * Fire ting må være på plass. Tre av dem er noe bare eieren kan vite, og bekreftes i innstillingene.
 * Den fjerde bekreftelsen kan ikke erstattes av at eieren tar risikoen selv: uten sikring i releet
 * står berederen på.
 * @param {object} i innstillingene for berederen
 * @returns {{ok: boolean, punkter: Array<{id: string, ok: boolean, tekst: string}>, mangler: string[]}}
 */
function forutsetninger(i) {
  const innst = i || {};
  const t = Number(innst.termostatC);
  const oppgitt = innst.termostatC !== null && innst.termostatC !== undefined && innst.termostatC !== '' && Number.isFinite(t) && t > 0;
  const termostatOk = oppgitt && t >= GRENSER.MIN_TERMOSTAT_C && t <= GRENSER.MAKS_TERMOSTAT_C;
  const maaling = Boolean(innst.effekt && innst.effekt.enhet);
  const punkter = [
    {
      id: 'termostat',
      ok: termostatOk,
      tekst: !oppgitt ? `Termostatens innstilling er ikke oppgitt. FHI anbefaler minst ${GRENSER.MIN_TERMOSTAT_C} °C.`
        : t < GRENSER.MIN_TERMOSTAT_C ? `Termostaten er oppgitt til ${t} °C. FHI anbefaler minst ${GRENSER.MIN_TERMOSTAT_C} °C.`
          : t > GRENSER.MAKS_TERMOSTAT_C ? `Termostaten er oppgitt til ${t} °C. Det kan ikke stemme.`
            : `Termostaten er oppgitt til ${t} °C.`,
    },
    {
      id: 'fast',
      ok: innst.fastMontert === true,
      tekst: innst.fastMontert === true ? 'Releet er fast montert og dimensjonert for berederen.'
        : 'Det er ikke bekreftet at releet er fast montert av elektriker og dimensjonert for berederen (DSB fraråder smartplugg).',
    },
    {
      id: 'maaling',
      ok: maaling,
      tekst: maaling ? 'Releet måler effekten til berederen.' : 'Releet har ingen effektmåling, så appen kan ikke se om berederen blir ferdig oppvarmet.',
    },
    {
      id: 'utfall',
      ok: innst.utfallSikring === UTFALL.AUTO_PAA,
      tekst: innst.utfallSikring === UTFALL.AUTO_PAA ? 'Releet slår seg på av seg selv om Homey faller ut.'
        : utfallssvar(innst.utfallSikring) === UTFALL.INGEN ? 'Releet har ingen sikring mot at Homey faller ut. Da flytter ikke appen oppvarmingen: stopper Homey mens releet er av, ville berederen blitt stående av.'
          : 'Det er ikke avklart hva som skjer om Homey eller appen stopper mens berederen er av.',
    },
  ];
  return { ok: punkter.every((p) => p.ok), punkter, mangler: punkter.filter((p) => !p.ok).map((p) => p.tekst) };
}

/**
 * Må releet stå på nå, uansett pris, effekt og bortemodus? Gjelder når appen styrer berederen.
 * @param {object} f fakta: {tillatt, feil, timerSidenBekreftet}
 * @returns {string|null} grunnen, eller null når det ikke er noe krav
 */
function maaStaaPaa(f) {
  if (!f.tillatt) return 'lastflytting er ikke bekreftet for denne berederen — den står på, og termostaten styrer';
  if (f.feil) return 'berederen har en feil — releet blir stående på';
  if (f.timerSidenBekreftet === null || f.timerSidenBekreftet === undefined) return 'ingen full oppvarming er observert ennå — står på til termostaten har koblet ut';
  if (f.timerSidenBekreftet > GRENSER.MAKS_TIMER_MELLOM) return `mer enn ${GRENSER.MAKS_TIMER_MELLOM} timer siden termostaten sist ble sett koble ut — står på til det skjer igjen`;
  return null;
}

/**
 * Siste ledd før releet. PÅ slipper alltid gjennom. AV slipper bare gjennom når alt dette stemmer:
 * lastflytting er bekreftet, ingen feil, effekten måles, elementet trekker ikke strøm, og berederen
 * er bekreftet ferdig oppvarmet nylig nok.
 * @param {boolean|null} onske true = på, false = av, null = ikke rør
 * @param {object} f fakta: {tillatt, feil, effektW, terskelW, mettet, timerSidenBekreftet, egetSlipp}
 * @returns {{paa: boolean|null, stoppet: string|null}} `stoppet` er grunnen når en av-kommando ble holdt igjen
 */
function slippGjennom(onske, f) {
  if (onske !== false) return { paa: onske, stoppet: null };
  const nekt = (grunn) => ({ paa: null, stoppet: grunn });
  if (!f.tillatt) return nekt('lastflytting er ikke bekreftet for denne berederen');
  if (f.feil) return nekt('berederen har en feil');
  if (f.effektW === null || f.effektW === undefined) return nekt('effektmålingen mangler — kan ikke se om berederen er ferdig');
  if (f.effektW > f.terskelW && !f.egetSlipp) return nekt('elementet trekker strøm — en oppvarming avbrytes ikke');
  if (!f.mettet && (f.timerSidenBekreftet === null || f.timerSidenBekreftet === undefined || f.timerSidenBekreftet > GRENSER.MAKS_TIMER_MELLOM)) {
    return nekt(`ingen bekreftet full oppvarming de siste ${GRENSER.MAKS_TIMER_MELLOM} timene`);
  }
  return { paa: false, stoppet: null };
}

/**
 * Er en oppvarming for kort til å telle som bekreftelse?
 *
 * Mønsteret det ses etter: releet har stått av i timevis, elementet begynner å trekke med en
 * gang det slås på (tanken var altså kald nok til at termostaten ba om varme), og så slutter
 * det etter noen få minutter. En tank som trengte varme, blir ikke ferdig så fort. Da har heller
 * elementet, sikringen eller sikkerhetstermostaten koblet ut.
 *
 * Kommer trekket først lenge etter påslag, var tanken varm da releet ble slått på, og en kort
 * etterfylling er som ventet. Den regnes ikke som uvanlig. Regelen gjelder først når berederen
 * har vist hva den pleier å bruke.
 * @param {object} inn
 * @param {number} inn.minutter så lenge gikk elementet
 * @param {number} inn.timerAv så lenge hadde releet stått av før det ble slått på
 * @param {number} inn.ventetMin minutter fra påslag til elementet begynte å trekke
 * @param {number[]} inn.varigheter de siste vanlige oppvarmingene (minutter)
 */
function uvanligKort({ minutter, timerAv, ventetMin, varigheter }) {
  const v = (varigheter || []).filter((x) => Number.isFinite(x) && x > 0).sort((a, b) => a - b);
  if (v.length < 3 || !(timerAv >= GRENSER.KORT_ETTER_AV_TIMER) || !(ventetMin <= GRENSER.KORT_VENTET_MIN)) return false;
  const median = v[Math.floor(v.length / 2)];
  return minutter < Math.max(GRENSER.KORT_MIN, Math.min(GRENSER.KORT_MAKS, median * GRENSER.KORT_ANDEL));
}

module.exports = { GRENSER, TILLIT, UTFALL, utfallssvar, forutsetninger, maaStaaPaa, slippGjennom, uvanligKort };
