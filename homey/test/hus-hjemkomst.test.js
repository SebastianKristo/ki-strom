'use strict';

/**
 * Hjemkomst og bortemodus: ugyldige tidspunkt, avreise etter den faste hjemkomsten samme dag,
 * helgesvaret «bort» som bare gjelder én tur, og klokkeskiftene.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Hus } = require('../lib/hus');

const MIN = 60000;
const TIME = 3600000;
const oslo = (...a) => kal.osloTilUtc(...a);
const PERSON = [{ key: 'a', navn: 'A', type: 'voksen' }];

function hus(innst = {}, tilstand = {}) {
  const h = new Hus(tilstand, { personer: PERSON, ...innst });
  h.typer = [];
  h.tekster = [];
  h.gaa = (ms, hjemme, varme) => {
    const ut = h.tick(ms, { a: hjemme }, null, varme);
    h.typer.push(...ut.map((x) => x.type));
    h.tekster.push(...ut.map((x) => x.tekst));
    return ut;
  };
  /** Ett tick i minuttet fra `fra` til `til` (med `til`), med samme tilstedeværelse. */
  h.minutter = (fra, til, hjemme) => { for (let ms = fra; ms <= til; ms += MIN) h.gaa(ms, hjemme); };
  return h;
}

// ----------------------------------------------------------------------
//  Ugyldig hjemkomst: avvises før noe endres, og et dårlig lagret tidspunkt kaster aldri
// ----------------------------------------------------------------------
test('settHjemkomst: et tidspunkt som ikke kan tolkes avvises med forklaring, og ingenting er endret', () => {
  const naa = oslo(2026, 11, 23, 16, 30);
  const h = hus();
  h.gaa(naa, true);
  const foer = JSON.stringify(h.t);
  const ugyldige = ['2026-12-20', '2026-12-20T15:00', 'i morgen', '25:00', '12:60', '17:5', '-5', NaN, Infinity, -Infinity, 1e20, {}, [], true, false];
  for (const verdi of ugyldige) {
    assert.throws(() => h.settHjemkomst(verdi, naa), /Ugyldig tidspunkt for hjemkomst: «.*»\. Oppgi et klokkeslett som «17:00», eller et tidspunkt i millisekunder\./, `skulle avvist ${String(verdi)}`);
    assert.equal(JSON.stringify(h.t), foer, `tilstanden er urørt etter ${String(verdi)}`);
  }
  for (const verdi of [undefined, null, '']) {
    assert.throws(() => h.settHjemkomst(verdi, naa), /Tidspunktet for hjemkomst mangler\. Oppgi et klokkeslett/, `skulle avvist ${String(verdi)}`);
    assert.equal(JSON.stringify(h.t), foer);
  }
  // Sekunder i stedet for millisekunder, eller en gammel dato: kunne bare endt som «ingen kom til planlagt tid»
  for (const verdi of [0, 1798000000, naa - 7 * TIME, String(naa - 7 * TIME)]) {
    assert.throws(() => h.settHjemkomst(verdi, naa), /passert for mer enn seks timer siden/, `skulle avvist ${String(verdi)}`);
    assert.equal(JSON.stringify(h.t), foer);
  }
  assert.equal(h.t.borte, false);
  assert.equal(h.t.hjemkomst, null);
  assert.doesNotThrow(() => h.bilde(naa));
});

test('settHjemkomst: klokkeslett, millisekunder som tall og som tekst virker som før', () => {
  const naa = oslo(2026, 11, 23, 16, 30);
  assert.equal(hus().settHjemkomst('17:00', naa), oslo(2026, 11, 23, 17, 0));
  assert.equal(hus().settHjemkomst('7:05', naa), oslo(2026, 11, 24, 7, 5));
  assert.equal(hus().settHjemkomst('16:30', naa), oslo(2026, 11, 24, 16, 30), 'klokkeslettet nå er neste gang det inntreffer: i morgen');
  const til = oslo(2026, 12, 20, 15, 0);
  assert.equal(hus().settHjemkomst(til, naa), til);
  assert.equal(hus().settHjemkomst(String(til), naa), til);
  // Nylig passert (her en time siden) er fortsatt «vi ventes nå»: huset holdes varmt og venter
  const h = hus();
  assert.equal(h.settHjemkomst(naa - TIME, naa), naa - TIME);
  assert.equal(h.t.borte, true);
  assert.equal(h.bilde(naa).modus, 'Venter på dere');
  assert.equal(h.bilde(naa).hjemkomst, new Date(naa - TIME).toISOString());
});

test('et ugyldig lagret tidspunkt ryddes ved lasting, og kan aldri få tick() eller bilde() til å kaste', () => {
  const naa = oslo(2026, 11, 23, 16, 30);
  // Slik tilstanden så ut i minnet etter POST /hjemkomst {tid: "2026-12-20"} i 0.8.16
  for (const daarlig of [NaN, 'tull', '2026-12-20', Infinity, 1e20, {}]) {
    const h = hus({}, { borte: true, hjemkomst: daarlig });
    assert.equal(h.t.hjemkomst, null, `ryddet: ${String(daarlig)}`);
    assert.equal(h.t.borte, true, 'bortemodus står: bare tidspunktet er borte');
    assert.doesNotThrow(() => h.gaa(naa, false));
    assert.equal(h.bilde(naa).hjemkomst, new Date(oslo(2026, 11, 29, 13)).toISOString(), 'den faste hjemkomsten gjelder');
  }
  // Blir verdien dårlig mens appen går, kaster det heller ikke
  const h = hus({}, { borte: true });
  for (const daarlig of [NaN, 'tull', 1e20]) {
    h.t.hjemkomst = daarlig;
    h.t.ferie = true; h.t.varslet = {};                 // ferieteksten leser også tidspunktet
    assert.doesNotThrow(() => h.gaa(naa, false), `tick med ${String(daarlig)}`);
    assert.doesNotThrow(() => h.bilde(naa), `bilde med ${String(daarlig)}`);
    assert.equal(h.bilde(naa).hjemkomst, null);
    assert.equal(h.kontekst(naa).hjemkomstMs, null);
  }
  h.t.borte_siden = NaN;
  assert.equal(h.bilde(naa).borte_siden, null);
});

test('ferie til et tidspunkt som ikke finnes: blir ferie uten sluttdato, ikke et tidspunkt som kaster', () => {
  const naa = oslo(2026, 12, 20, 9, 0);
  const h = hus();
  h.settFerie(1e20, naa);
  assert.equal(h.t.hjemkomst, null);
  assert.doesNotThrow(() => h.gaa(naa + MIN, false));
  assert.equal(h.bilde(naa + MIN).modus, 'Ferie');
});

// ----------------------------------------------------------------------
//  Bortemodus som begynner på hjemkomstdagen, etter klokkeslettet
// ----------------------------------------------------------------------
test('avreise søndag kl. 14 med fast hjemkomst søndag kl. 13: det er neste søndag som gjelder', () => {
  const h = hus({ varsler: { helg: false } });
  const avreise = oslo(2026, 11, 29, 14, 0);                       // søndag
  h.minutter(avreise, oslo(2026, 11, 29, 23, 59), false);
  assert.deepEqual(h.typer, ['borte_paa'], 'bortemodus etter tre timer — og ingen «kom ikke» seks timer etter dagens klokkeslett');
  assert.equal(h.t.ferie, false);
  const kveld = oslo(2026, 11, 29, 20, 0);
  assert.equal(h.hjemkomstMs(kveld), oslo(2026, 12, 6, 13, 0));
  assert.equal(h.bilde(kveld).modus, 'Borte');
  assert.equal(h.kontekst(kveld).hjemkomstMs, oslo(2026, 12, 6, 13, 0));
  // Uka går. Neste søndag varmes huset til kl. 13, og sier fra når det er klart
  for (let ms = oslo(2026, 11, 30, 0, 0); ms < oslo(2026, 12, 6, 9, 0); ms += 30 * MIN) h.gaa(ms, false);
  assert.deepEqual(h.typer, ['borte_paa']);
  const morgen = oslo(2026, 12, 6, 9, 0);
  assert.equal(h.hjemkomstMs(morgen), oslo(2026, 12, 6, 13, 0));
  assert.equal(h.bilde(morgen).modus, 'Borte — varmer til hjemkomst');
  h.minutter(morgen, oslo(2026, 12, 6, 13, 1), false);
  assert.deepEqual(h.typer, ['borte_paa', 'hjemkomst_klar']);
  assert.equal(h.bilde(oslo(2026, 12, 6, 15, 0)).modus, 'Venter på dere', 'neste søndag gjelder tiden også etter at den er passert');
  // … og kommer ingen den søndagen heller, er det ferie som før
  h.minutter(oslo(2026, 12, 6, 13, 2), oslo(2026, 12, 6, 19, 2), false);
  assert.deepEqual(h.typer, ['borte_paa', 'hjemkomst_klar', 'kom_ikke']);
});

test('bortemodus som begynner før klokkeslettet på hjemkomstdagen, gjelder samme dag som før', () => {
  // Satt for hånd søndag kl. 12: dere ventes kl. 13 i dag
  const h = hus();
  h.gaa(oslo(2026, 11, 29, 11, 59), true);
  h.settBorte(true, oslo(2026, 11, 29, 12, 0));
  assert.equal(h.hjemkomstMs(oslo(2026, 11, 29, 12, 30)), oslo(2026, 11, 29, 13, 0));
  assert.equal(h.hjemkomstMs(oslo(2026, 11, 29, 15, 0)), oslo(2026, 11, 29, 13, 0), 'også etter at tiden er passert');
  // Slått på en gang til mens den alt er på: begynnelsen flyttes ikke
  h.settBorte(true, oslo(2026, 11, 29, 15, 0));
  assert.equal(h.hjemkomstMs(oslo(2026, 11, 29, 15, 30)), oslo(2026, 11, 29, 13, 0));
  // Slått på for hånd søndag kl. 15: klokkeslettet var alt passert
  const sent = hus();
  sent.settBorte(true, oslo(2026, 11, 29, 15, 0));
  assert.equal(sent.hjemkomstMs(oslo(2026, 11, 29, 15, 30)), oslo(2026, 12, 6, 13, 0));
  // Av og på igjen: begynnelsen er den siste gangen
  sent.settBorte(false, oslo(2026, 11, 29, 16, 0));
  assert.equal(sent.t.borte_fra, null);
  sent.settBorte(true, oslo(2026, 12, 5, 10, 0));
  assert.equal(sent.hjemkomstMs(oslo(2026, 12, 6, 14, 0)), oslo(2026, 12, 6, 13, 0));
});

test('tilstand lagret av 0.8.16 (bortemodus uten «borte_fra») lastes og oppfører seg som før', () => {
  const lagret = JSON.parse(JSON.stringify({ borte: true, borte_siden: oslo(2026, 11, 27, 16), hjemkomst: null, auto_dag: '2026-11-27', forlenget: null, helg: { uke: '2026-11-23', svar: 'bort', spurt: 2 }, ferie: false, varslet: {} }));
  const h = hus({}, lagret);
  assert.equal(h.t.borte_fra, null);
  assert.equal(h.hjemkomstMs(oslo(2026, 11, 29, 15, 0)), oslo(2026, 11, 29, 13, 0));
  assert.deepEqual(h.gaa(oslo(2026, 11, 29, 15, 0), false).map((x) => x.type), []);
  assert.deepEqual(h.gaa(oslo(2026, 11, 29, 15, 30), true).map((x) => x.type), ['kom_hjem']);
});

// ----------------------------------------------------------------------
//  Helgesvaret «bort» gjelder én tur
// ----------------------------------------------------------------------
test('svaret «bort»: bortemodus slått av for hånd kommer ikke tilbake i neste minutt', () => {
  const h = hus();
  h.gaa(oslo(2026, 11, 26, 17, 0), true);                          // torsdag: spørsmålet
  h.svarHelg('bort', oslo(2026, 11, 26, 17, 5));
  h.gaa(oslo(2026, 11, 27, 15, 59), true);
  h.gaa(oslo(2026, 11, 27, 16, 0), false);                         // fredag: alle Homey kjenner, drar
  assert.equal(h.t.borte, true);
  // En gjest er igjen i huset: bortemodus slås av for hånd
  const av = oslo(2026, 11, 27, 18, 0);
  h.gaa(av, false);
  h.settBorte(false, av);
  h.minutter(av + MIN, av + 30 * MIN, false);
  assert.equal(h.t.borte, false, 'står av');
  assert.deepEqual(h.typer.filter((x) => x === 'borte_paa'), ['borte_paa'], 'bare den ene gangen fredag kl. 16');
  // Svarer du «bort» på nytt, gjelder svaret igjen
  h.svarHelg('bort', av + 31 * MIN);
  h.gaa(av + 32 * MIN, false);
  assert.equal(h.t.borte, true);
});

test('svaret «bort»: etter turen senker en kort tur ut ikke huset en gang til', () => {
  const h = hus();
  h.gaa(oslo(2026, 11, 26, 17, 0), true);
  h.svarHelg('bort', oslo(2026, 11, 26, 17, 5));
  h.gaa(oslo(2026, 11, 27, 15, 59), true);
  h.gaa(oslo(2026, 11, 27, 16, 0), false);                         // fredag kl. 16: avreise
  assert.equal(h.t.borte, true);
  h.gaa(oslo(2026, 11, 29, 12, 29), false);
  assert.deepEqual(h.gaa(oslo(2026, 11, 29, 12, 30), true).map((x) => x.type), ['kom_hjem']);   // søndag: hjemme igjen
  // Kl. 15 går alle en tur i førti minutter
  h.minutter(oslo(2026, 11, 29, 15, 0), oslo(2026, 11, 29, 15, 39), false);
  assert.equal(h.t.borte, false, 'en tur ut etter helgeturen er ikke en ny avreise');
  h.gaa(oslo(2026, 11, 29, 15, 40), true);
  assert.deepEqual(h.typer.filter((x) => x === 'borte_paa' || x === 'kom_hjem'), ['borte_paa', 'kom_hjem']);
  // Er de ute i tre timer, gjelder den vanlige regelen fortsatt
  h.minutter(oslo(2026, 11, 29, 18, 0), oslo(2026, 11, 29, 21, 1), false);
  assert.equal(h.t.borte, true);
  assert.match(h.tekster[h.tekster.length - 1], /Alle har vært borte i 3 timer/);
});

test('svaret «bort»: et ærend før avreisen bruker ikke opp svaret', () => {
  const h = hus();
  h.gaa(oslo(2026, 11, 26, 17, 0), true);
  h.svarHelg('bort', oslo(2026, 11, 26, 17, 5));
  // Fredag: alle på jobb og skole 07:30–16:00. Huset senkes med en gang, som lovet …
  h.gaa(oslo(2026, 11, 27, 7, 29), true);
  h.gaa(oslo(2026, 11, 27, 7, 30), false);
  assert.equal(h.t.borte, true);
  h.gaa(oslo(2026, 11, 27, 16, 0), true);
  assert.equal(h.t.borte, false);
  // … og igjen når de drar på helgetur kl. 17, uten å vente tre timer
  h.gaa(oslo(2026, 11, 27, 17, 0), false);
  assert.equal(h.t.borte, true);
  assert.match(h.tekster[h.tekster.length - 1], /Alle har dratt — huset er satt i bortemodus og er varmt igjen søndag kl\. 13:00/);
});

// ----------------------------------------------------------------------
//  Klokkeskiftene
// ----------------------------------------------------------------------
test('fast hjemkomst ved klokkeskiftene: riktig dag også sett fra timen rundt midnatt', () => {
  // Mars 2027: sommertid starter natt til søndag 28.3, så døgnet er 23 timer
  const sondag = oslo(2027, 3, 28, 13, 0);
  for (const naa of [oslo(2027, 3, 26, 22, 30), oslo(2027, 3, 26, 23, 30), oslo(2027, 3, 27, 22, 30), oslo(2027, 3, 27, 23, 30), oslo(2027, 3, 28, 0, 30), oslo(2027, 3, 28, 9, 0)]) {
    assert.equal(new Hus({ borte: true }, {}).hjemkomstMs(naa), sondag, `sett fra ${new Date(naa).toISOString()}`);
  }
  assert.deepEqual(kal.osloDeler(sondag), { aar: 2027, mnd: 3, dag: 28, time: 13, minutt: 0, sekund: 0, ukedag: 6 });
  // Oktober 2027: vintertid starter natt til søndag 31.10, så døgnet er 25 timer. Fast hjemkomst mandag.
  const mandag = oslo(2027, 11, 1, 13, 0);
  for (const naa of [oslo(2027, 10, 29, 0, 30), oslo(2027, 10, 30, 0, 30), oslo(2027, 10, 30, 12, 0), oslo(2027, 10, 31, 0, 30), oslo(2027, 10, 31, 23, 30)]) {
    assert.equal(new Hus({ borte: true }, { hjemkomstUkedag: 0 }).hjemkomstMs(naa), mandag, `sett fra ${new Date(naa).toISOString()}`);
  }
  // Og søndagen selv
  assert.equal(new Hus({ borte: true }, {}).hjemkomstMs(oslo(2027, 10, 30, 0, 30)), oslo(2027, 10, 31, 13, 0));
});

test('«vi kommer hjem kl. 17» kvelden før klokkeskiftet: kl. 17 neste dag, ikke en time feil', () => {
  // Lørdag 27.3.2027 kl. 18: neste gang klokka er 17, er søndag — et døgn på 23 timer
  assert.equal(hus().settHjemkomst('17:00', oslo(2027, 3, 27, 18, 0)), oslo(2027, 3, 28, 17, 0));
  // Lørdag 30.10.2027 kl. 18: søndagen er 25 timer
  assert.equal(hus().settHjemkomst('17:00', oslo(2027, 10, 30, 18, 0)), oslo(2027, 10, 31, 17, 0));
  assert.equal(kal.osloDeler(hus().settHjemkomst('17:00', oslo(2027, 3, 27, 18, 0))).time, 17);
});
