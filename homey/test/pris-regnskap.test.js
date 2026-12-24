'use strict';

/**
 * Priser og regnskap: spotprisene hører til ett prisområde, Norgespris trenger ikke spotprisen,
 * månedsestimatet følger tiden som faktisk er målt, og forbeholdene i bildet stemmer med
 * innstillingene slik de står nå.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const kost = require('../lib/kostnad');
const { Stromkalkulator } = require('../lib/stromkalkulator');
const { Spotpriser, tolk, hentManglende } = require('../lib/spotpris');
const tariffer = require('../lib/tariffer.json');

const TIME = 3600000;
const MIN = 60000;
const oslo = (aar, mnd, dag, time = 0, min = 0) => kal.osloTilUtc(aar, mnd, dag, time, min);
const naer = (a, b, slakk = 1e-6, hva = '') => assert.ok(Math.abs(a - b) <= slakk, `${hva} ${a} ≠ ${b}`);
const ny = (innst = {}) => new Stromkalkulator({}, { nettselskap: 'elvia', ...innst }, tariffer);

function flatSpot(fra, til, pris) {
  const s = new Spotpriser();
  for (let t = kal.timestart(fra); t < til; t += TIME) s.leggTil([{ start: t, slutt: t + TIME, pris }]);
  return s;
}

/** Et døgn slik API-et leverer det, med samme pris hele døgnet. */
function doegn(dato, pris) {
  const [aar, mnd, dag] = dato.split('-').map(Number);
  const start = kal.osloTilUtc(aar, mnd, dag);
  return Array.from({ length: 24 }, (_, n) => ({
    NOK_per_kWh: pris, time_start: new Date(start + n * TIME).toISOString(), time_end: new Date(start + (n + 1) * TIME).toISOString(),
  }));
}

test('prisene hører til ett prisområde: bytter området, kastes de gamle og alt hentes på nytt', async () => {
  const naa = oslo(2026, 11, 24, 14, 0);        // etter kl. 13: i dag og i morgen
  const hentet = [];
  const hent = async (adresse) => {
    const m = /(\d{4})\/(\d\d)-(\d\d)_(NO\d)\.json$/.exec(adresse);
    hentet.push(`${m[2]}-${m[3]} ${m[4]}`);
    return { ok: true, json: async () => doegn(`${m[1]}-${m[2]}-${m[3]}`, m[4] === 'NO1' ? 1.2 : 0.05) };
  };
  const spot = new Spotpriser();
  assert.equal(await hentManglende(spot, 'NO1', naa, hent), 48);
  assert.equal(spot.prisVed(naa), 1.2);
  assert.equal(await hentManglende(spot, 'NO1', naa + 30 * MIN, hent), 0, 'samme område: ingenting å hente');

  // Nytt nettselskap i et annet prisområde (eller området valgt for hånd)
  assert.equal(await hentManglende(spot, 'NO4', naa + 60 * MIN, hent), 48);
  assert.equal(spot.prisVed(naa + 60 * MIN), 0.05);
  assert.equal(spot.omraade, 'NO4');
  assert.ok(spot.intervaller.every((i) => i.pris === 0.05), 'ingen priser fra det gamle området igjen');
  assert.deepEqual(hentet, ['11-24 NO1', '11-25 NO1', '11-24 NO4', '11-25 NO4']);

  // Feiler hentingen etter et bytte, er prisen ukjent — ikke det gamle områdets
  assert.equal(await hentManglende(spot, 'NO2', naa + 90 * MIN, async () => ({ ok: false })), 0);
  assert.equal(spot.omraade, 'NO2');
  assert.equal(spot.prisVed(naa + 90 * MIN), null);
});

test('lagrede priser: med området de gjelder, og uten (lagret av 0.8.16) regnes de som områdets nå', async () => {
  const intervaller = tolk(doegn('2026-11-24', 1.2));
  const formiddag = oslo(2026, 11, 24, 10, 0);
  const hentet = [];
  const hent = async (adresse) => { hentet.push(adresse); return { ok: false }; };
  // Lagret for et annet område enn det som gjelder nå: kastes, og dagens hentes på nytt
  const annet = new Spotpriser(intervaller.slice(), 'NO1');
  assert.equal(await hentManglende(annet, 'NO5', formiddag, hent), 0);
  assert.equal(annet.intervaller.length, 0);
  assert.equal(hentet.length, 1);
  assert.ok(hentet[0].endsWith('/2026/11-24_NO5.json'));
  // Uten område: prisene beholdes og får området som gjelder nå
  hentet.length = 0;
  const gammel = new Spotpriser(intervaller.slice());
  assert.equal(gammel.omraade, null);
  assert.equal(await hentManglende(gammel, 'NO1', formiddag, hent), 0);
  assert.equal(gammel.intervaller.length, 24);
  assert.equal(gammel.omraade, 'NO1');
  assert.deepEqual(hentet, [], 'dagens priser finnes alt');
  assert.equal(new Spotpriser(intervaller, 'NO1').omraade, 'NO1');
});

const SATSER = {
  energileddInklMva: 0.464, avgifterInklMva: 0.101625, mvaSats: 0.25, norgesprisInklMva: 0.5,
  stromstotteTerskel: 0.9625, stromstotteMaksKwh: 5000, norgesprisMaksKwh: 5000, harNorgespris: false,
};

test('under Norgespris trengs ikke spotprisen: bare kWh over taket står «uten pris»', () => {
  const s = { ...SATSER, harNorgespris: true };
  const under = kost.kronerForIntervall({ kwh: 10, dag: true, prisEksMva: null }, s, 0);
  naer(under.strom_kr, 5);
  assert.equal(under.kwh_uten_pris, 0);
  // 4996 kWh brukt av 5000: fire kWh til Norgespris, seks mangler spotpris
  const over = kost.kronerForIntervall({ kwh: 10, dag: true, prisEksMva: null }, s, 4996);
  naer(over.strom_kr, 0.5 * 4);
  naer(over.kwh_uten_pris, 6);
  // Uten Norgespris er det som før: alt mangler pris
  const spotkunde = kost.kronerForIntervall({ kwh: 10, dag: true, prisEksMva: null }, SATSER, 0);
  assert.equal(spotkunde.kwh_uten_pris, 10);
  assert.equal(spotkunde.strom_kr, 0);

  // I bildet: ingen melding om «kWh uten spotpris» når alt er priset med Norgespris
  const k = ny({ harNorgespris: true });
  const t0 = oslo(2026, 11, 24, 10, 0);
  k.energi(t0, 1000, null);
  k.energi(t0 + TIME, 1010, null);
  const bilde = k.snapshot(t0 + TIME, null);
  naer(bilde.maaned.strom_kr, 5, 0.01);
  assert.equal(bilde.maaned.kwh_uten_pris, 0);
  assert.deepEqual(bilde.problemer.filter((p) => p.includes('uten spotpris')), []);
  assert.ok(bilde.problemer.includes('spotpris mangler'), 'at spotprisen selv mangler, sies fortsatt');
  // Spotkunden får meldingen som før
  const u = ny();
  u.energi(t0, 1000, null);
  u.energi(t0 + TIME, 1010, null);
  assert.deepEqual(u.snapshot(t0 + TIME, null).problemer.filter((p) => p.includes('uten spotpris')), ['10 kWh uten spotpris denne måneden']);
});

test('feilen i egne trinn gjelder trinnene slik de står nå: tømmes feltet, er feilen borte', () => {
  const t0 = oslo(2026, 11, 24, 10, 0);
  const feil = (k) => k.snapshot(t0, null).problemer.filter((p) => p.startsWith('egne trinn:'));
  const k = ny({ egneTrinn: 'abc' });
  assert.equal(feil(k).length, 1);
  k.settInnstillinger({ nettselskap: 'elvia', egneTrinn: '' });
  assert.deepEqual(feil(k), []);
  k.settInnstillinger({ nettselskap: 'elvia', egneTrinn: 'abc' });
  assert.equal(feil(k).length, 1);
  k.settInnstillinger({ nettselskap: 'elvia', egneTrinn: '   ' });
  assert.deepEqual(feil(k), []);
  k.settInnstillinger({ nettselskap: 'elvia', egneTrinn: '2:155,5:250,10:415' });
  assert.deepEqual(feil(k), []);
});

test('begynte målingen midt i måneden, regnes månedsestimatet fra dagene som er målt', () => {
  const start = oslo(2026, 11, 20, 0, 0);
  const spot = flatSpot(start - TIME, start + 21 * 24 * TIME, 0.5);
  const k = ny();
  const mat = (fra, til) => { for (let t = fra; t <= til; t += 10 * MIN) k.energi(t, 1000 + (2 * (t - start)) / TIME, spot); };
  // 2 kW i fem døgn fra 20. november
  mat(start, start + 5 * 24 * TIME);
  const s = k.snapshot(start + 5 * 24 * TIME, spot);
  const energiKr = s.maaned.kostnad_kr - s.maaned.fastledd_kr;          // det som følger kilowattimene
  assert.ok(energiKr > 200, `energikostnad ${energiKr}`);
  // Fem av novembers tretti døgn er målt: en hel måned i samme takt er seks ganger så mye
  naer(s.maaned.estimert_kr, energiKr * 6 + s.nettleie.kapasitetsledd, 0.5, 'november');
  // Neste måned er målt fra den 1.: da er det forløpt del av måneden som gjelder, som før
  mat(start + 5 * 24 * TIME + 10 * MIN, oslo(2026, 12, 10, 0, 0));
  const d = k.snapshot(oslo(2026, 12, 10, 0, 0), spot);
  assert.equal(d.maaned.maaned, '2026-12');
  naer(d.maaned.estimert_kr, ((d.maaned.kostnad_kr - d.maaned.fastledd_kr) * 31) / 9 + d.nettleie.kapasitetsledd, 0.5, 'desember');
});

test('nettleie fra katalogen for et tidligere år: det sies fra om at satsene kan være endret', () => {
  assert.equal(tariffer.satser_gjelder_aar, 2026);
  const jan27 = oslo(2027, 1, 15, 12, 0);
  const merknad = (innst, ms) => ny(innst).snapshot(ms, null).merknader.filter((m) => m.startsWith('nettleien for'));
  assert.deepEqual(merknad({ nettselskap: 'elvia' }, jan27), ['nettleien for 2027 er ikke lagt inn ennå — regner med satsene fra 2026, som nettselskapet kan ha endret']);
  assert.deepEqual(merknad({ nettselskap: 'elvia' }, oslo(2026, 12, 15, 12, 0)), [], 'i året katalogen gjelder for er det ingenting å si');
  // BKK har en tariff i katalogen som gjelder fra 1. januar 2027 — men den er fjorårets i 2028
  assert.deepEqual(merknad({ nettselskap: 'bkk' }, jan27), []);
  assert.deepEqual(merknad({ nettselskap: 'bkk' }, oslo(2028, 1, 15, 12, 0)), ['nettleien for 2028 er ikke lagt inn ennå — regner med satsene fra 2027, som nettselskapet kan ha endret']);
  // Har brukeren lagt inn alle satsene selv, er det deres egne tall som gjelder
  assert.deepEqual(merknad({ nettselskap: 'elvia', energileddDagEksMva: 0.3, energileddNattEksMva: 0.2, egneTrinn: '2:155,5:250,10:415' }, jan27), []);
  // … men ikke når bare noen av dem er egne: resten er fortsatt katalogens
  assert.equal(merknad({ nettselskap: 'elvia', energileddDagEksMva: 0.3 }, jan27).length, 1);
  assert.equal(merknad({ nettselskap: 'elvia', egneTrinn: '2:155,5:250,10:415' }, jan27).length, 1);
  // Egendefinert og ukjent nettselskap har ingen katalogsatser å ta forbehold om
  assert.deepEqual(merknad({ nettselskap: 'custom', egneTrinn: '2:155,5:250' }, jan27), []);
  assert.deepEqual(merknad({ nettselskap: 'finnes_ikke' }, jan27), []);
});

test('spotpris under null: kraften blir et fradrag, uten strømstøtte, og nettleie og avgifter betales som ellers', () => {
  const s = { energileddInklMva: 0.45, avgifterInklMva: 0.15, mvaSats: 0.25, norgesprisInklMva: 0.5,
    stromstotteTerskel: 0.9625, stromstotteMaksKwh: 5000, norgesprisMaksKwh: 5000, harNorgespris: false };
  const spot = kost.kronerForIntervall({ kwh: 10, dag: true, prisEksMva: -0.2 }, s, 0);
  naer(spot.strom_kr, -2.5, 1e-9, 'kraft');
  assert.equal(spot.stromstotte_kr, 0, 'ingen støtte under terskelen, og aldri en negativ støtte');
  naer(spot.energiledd_dag_kr + spot.avgifter_kr, 4.5, 1e-9, 'nettleie og avgifter');
  assert.equal(spot.kwh_uten_pris, 0);
  // Med Norgespris betales fastprisen også når spotprisen er under null.
  const np = kost.kronerForIntervall({ kwh: 10, dag: true, prisEksMva: -0.2 }, { ...s, harNorgespris: true }, 0);
  naer(np.strom_kr, 5, 1e-9, 'Norgespris');
  naer(np.norgespris_differanse_kr, -7.5, 1e-9, 'spotavtalen ville vært 7,50 kr billigere denne timen');
  for (const v of Object.values({ ...spot, ...np })) assert.ok(Number.isFinite(v));
});
