'use strict';

/**
 * Værvarselet: vilkårene til Meteorologisk institutt følges (avrundet posisjon, mellomlagring,
 * «ikke endret»), og avviket mellom varselet og egen utemåler læres per time på døgnet.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Vaer, tolk, hent, adresse, Varselavvik, DESIMALER } = require('../lib/vaer');
const { Motor } = require('../lib/motor');
const { Spotpriser } = require('../lib/spotpris');

const TIME = 3600000;
const MIN = 60000;
const oslo = (...a) => kal.osloTilUtc(...a);
const naer = (a, b, slakk, hva = '') => assert.ok(Math.abs(a - b) <= slakk, `${hva} ${a} ≠ ${b}`);

const varsel = (start, temper) => ({ properties: { timeseries: temper.map((temp, n) => ({
  time: new Date(start + n * TIME).toISOString(),
  data: { instant: { details: { air_temperature: temp, cloud_area_fraction: 50, wind_speed: 3 } } },
})) } });

/** En etterlignet MET-tjener som husker hva den ble spurt om. */
function tjener(start, { utloperOm = 40 * MIN, sistEndret = 'Fri, 18 Dec 2026 10:00:00 GMT' } = {}) {
  const t = { kall: [], status: 200, naa: start };
  t.hent = async (url, valg) => {
    t.kall.push({ url, hoder: { ...valg.headers } });
    const hoder = { Expires: new Date(t.naa + utloperOm).toUTCString(), 'Last-Modified': sistEndret };
    const headers = { get: (navn) => hoder[Object.keys(hoder).find((k) => k.toLowerCase() === navn.toLowerCase())] || null };
    if (t.status === 304) return { ok: false, status: 304, headers };
    if (t.status !== 200) return { ok: false, status: t.status, headers: { get: () => null } };
    return { ok: true, status: 200, headers, json: async () => varsel(start, [1, 2, 3, 4]) };
  };
  return t;
}

test('posisjonen sendes med to desimaler, ikke mer', () => {
  assert.equal(DESIMALER, 2);
  const url = adresse(60.123456, 10.987654);
  assert.match(url, /lat=60\.12&lon=10\.99$/);
  assert.ok(!/\d\.\d{3}/.test(url), url);
  // Samme rute for to hus noen hundre meter fra hverandre
  assert.equal(adresse(60.1211, 10.9853), adresse(60.1249, 10.9949));
});

test('varselet hentes ikke på nytt før det er utløpt, og aldri oftere enn hver halvtime', async () => {
  const start = Date.UTC(2026, 11, 18, 10);
  const t = tjener(start, { utloperOm: 10 * MIN });          // MET sier ti minutter; vi venter likevel en halvtime
  const v = new Vaer();
  assert.equal(await hent(v, 60.123456, 10.987654, start, t.hent, 'test/1'), 4);
  assert.equal(t.kall.length, 1);
  assert.equal(t.kall[0].hoder['User-Agent'], 'test/1');
  assert.equal(t.kall[0].hoder['If-Modified-Since'], undefined, 'første gang er det ingenting å sammenligne med');
  for (const m of [1, 10, 20, 29]) assert.equal(await hent(v, 60.12, 10.99, start + m * MIN, t.hent, 'test/1'), 0);
  assert.equal(t.kall.length, 1, 'ingen nye spørringer den første halvtimen');
  t.naa = start + 31 * MIN;
  assert.equal(await hent(v, 60.12, 10.99, t.naa, t.hent, 'test/1'), 4);
  assert.equal(t.kall.length, 2);

  // Utløper det om 40 minutter, ventes det i 40 minutter
  const t2 = tjener(start, { utloperOm: 40 * MIN });
  const v2 = new Vaer();
  await hent(v2, 60.12, 10.99, start, t2.hent, 'test/1');
  assert.equal(await hent(v2, 60.12, 10.99, start + 35 * MIN, t2.hent, 'test/1'), 0);
  assert.equal(t2.kall.length, 1);
  t2.naa = start + 41 * MIN;
  await hent(v2, 60.12, 10.99, t2.naa, t2.hent, 'test/1');
  assert.equal(t2.kall.length, 2);
});

test('det spørres med If-Modified-Since, og et uendret varsel lastes ikke ned igjen', async () => {
  const start = Date.UTC(2026, 11, 18, 10);
  const t = tjener(start);
  const v = new Vaer();
  await hent(v, 60.12, 10.99, start, t.hent, 'test/1');
  const punkter = v.punkter;
  t.status = 304;
  t.naa = start + 45 * MIN;
  assert.equal(await hent(v, 60.12, 10.99, t.naa, t.hent, 'test/1'), 0);
  assert.equal(t.kall[1].hoder['If-Modified-Since'], 'Fri, 18 Dec 2026 10:00:00 GMT');
  assert.equal(v.punkter, punkter, 'varselet vi hadde beholdes');
  assert.equal(v.hentetMs, t.naa, 'og regnes som ferskt');
  assert.equal(v.utdatert(t.naa + 5 * TIME), false);
  assert.equal(await hent(v, 60.12, 10.99, t.naa + 20 * MIN, t.hent, 'test/1'), 0);
  assert.equal(t.kall.length, 2, 'ny utløpstid fra svaret gjelder');
});

test('ber tjenesten oss roe ned eller stenger oss ute, ventes det i timevis', async () => {
  const start = Date.UTC(2026, 11, 18, 10);
  for (const [status, timer] of [[429, 2], [403, 12]]) {
    const t = tjener(start);
    const v = new Vaer();
    await hent(v, 60.12, 10.99, start, t.hent, 'test/1');
    t.status = status;
    t.naa = start + 50 * MIN;
    assert.equal(await hent(v, 60.12, 10.99, t.naa, t.hent, 'test/1'), 0);
    assert.equal(t.kall.length, 2);
    t.status = 200;
    assert.equal(await hent(v, 60.12, 10.99, t.naa + (timer * 60 - 5) * MIN, t.hent, 'test/1'), 0);
    assert.equal(t.kall.length, 2, `${status}: ingen forsøk før ${timer} timer er gått`);
    t.naa += (timer * 60 + 1) * MIN;
    assert.equal(await hent(v, 60.12, 10.99, t.naa, t.hent, 'test/1'), 4);
    assert.equal(v.ventTilMs, null);
  }
  // En vanlig feil (500) gir ingen lang pause: neste runde prøver igjen
  const t = tjener(start);
  const v = new Vaer();
  t.status = 500;
  assert.equal(await hent(v, 60.12, 10.99, start, t.hent, 'test/1'), 0);
  t.status = 200;
  assert.equal(await hent(v, 60.12, 10.99, start + 20 * MIN, t.hent, 'test/1'), 4);
});

test('det som huskes om forrige svar overlever en omstart, og gammel lagring lastes', async () => {
  const start = Date.UTC(2026, 11, 18, 10);
  const t = tjener(start);
  const v = new Vaer();
  await hent(v, 60.12, 10.99, start, t.hent, 'test/1');
  const lagret = JSON.parse(JSON.stringify(v.lagring()));
  const etter = new Vaer(...lagret);
  assert.equal(etter.punkter.length, 4);
  assert.equal(etter.sistEndret, 'Fri, 18 Dec 2026 10:00:00 GMT');
  assert.equal(etter.nesteHentMs(), v.nesteHentMs());
  assert.equal(await hent(etter, 60.12, 10.99, start + 5 * MIN, t.hent, 'test/1'), 0);
  assert.equal(t.kall.length, 1, 'ingen ny spørring rett etter omstart');
  // Slik det ble lagret før: bare punkter og tidspunkt
  const gammel = new Vaer([{ ms: start, temp: 1 }], start);
  assert.equal(gammel.utloperMs, null);
  assert.equal(gammel.nesteHentMs(), start + 60 * MIN);
  assert.equal(new Vaer().nesteHentMs(), 0);
  assert.deepEqual(new Vaer('tull', 'x', 'y').punkter, []);
});

// ----------------------------------------------------------------------
//  Lært avvik mellom varsel og egen måler
// ----------------------------------------------------------------------
test('avviket mellom egen utemåler og varselet læres per time på døgnet, forsiktig', () => {
  const a = new Varselavvik({});
  const dag = (n, time, minutt = 0) => oslo(2026, 11, 1 + n, time, minutt);
  assert.equal(a.ved(dag(0, 15, 30)), 0);
  // Måleren står i ettermiddagssola: 2 °C over varselet kl. 15, ellers likt.
  for (let n = 0; n < 20; n++) {
    for (let time = 0; time < 24; time++) for (let m = 0; m < 60; m += 10) a.laer(dag(n, time, m), time === 15 ? 2 : 0, 0);
  }
  naer(a.ved(dag(21, 15, 30)), 2, 0.05, 'midt i timen');
  naer(a.ved(dag(21, 3, 30)), 0, 0.01, 'natt');
  naer(a.ved(dag(21, 16, 0)), 1, 0.05, 'glatt overgang mellom timene');
  assert.equal(a.oversikt()[15].grader, 2);
  assert.equal(a.oversikt()[15].n, 120);

  // Få observasjoner teller lite
  const ny = new Varselavvik({});
  for (let m = 0; m < 60; m += 10) ny.laer(dag(0, 15, m), 3, 0);
  assert.ok(ny.ved(dag(1, 15, 30)) < 1, `seks observasjoner: ${ny.ved(dag(1, 15, 30))}`);

  // Aldri mer enn tre grader, uansett hva måleren viser
  const stor = new Varselavvik({});
  for (let n = 0; n < 30; n++) for (let m = 0; m < 60; m += 10) stor.laer(dag(n, 15, m), 9, 0);
  assert.equal(stor.ved(dag(31, 15, 30)), 3);
  assert.equal(stor.oversikt()[15].grader, 3);

  // En føler som feiler (40 °C fra varselet) læres ikke, og høyst én observasjon per ti minutter
  const feil = new Varselavvik({});
  feil.laer(dag(0, 12, 0), 40, 0);
  assert.equal(feil.m.t[12].n, 0);
  feil.laer(dag(0, 12, 0), 1, 0);
  feil.laer(dag(0, 12, 5), 1, 0);
  assert.equal(feil.m.t[12].n, 1);
  feil.laer(dag(0, 12, 20), NaN, 0);
  assert.equal(feil.m.t[12].n, 1);
  // Ødelagt tilstand gir tom læring, ikke en krasj
  assert.equal(new Varselavvik({ t: 'x', sist: 'y' }).ved(dag(0, 12)), 0);
});

test('varselet framover: det lærte avviket gjelder hele veien, resten fases ut', () => {
  const start = oslo(2026, 12, 1, 12);
  const v = new Vaer();
  v.sett(tolk(varsel(start, Array(12).fill(0))), start);
  const a = new Varselavvik({});
  for (let n = 0; n < 20; n++) for (let m = 0; m < 60; m += 10) { a.laer(oslo(2026, 11, 1 + n, 15, m), 2, 0); a.laer(oslo(2026, 11, 1 + n, 12, m), 0, 0); }
  // Måleren viser 1 °C nå, der varselet sier 0 og ingenting er lært for kl. 12.
  const uten = v.timer(start, 6, 1, 0);
  const med = v.timer(start, 6, 1, 0, a);
  naer(uten[0], 1, 1e-9);
  naer(med[0], 1, 0.01, 'nå: som målt');
  naer(uten[3], 0.5, 1e-9, 'uten læring: halve avviket etter tre timer');
  // Kl. 15:30: varsel 0 + lært 2 + halve av det som var spesielt nå (1 − 0)
  naer(med[3], 2 + 0.5, 0.05, 'med læring');
  // Uten utemåler brukes ikke det lærte
  assert.deepEqual(v.timer(start, 2, null, 0), [0, 0]);
});

test('motoren lærer avviket av egen utemåler og melder det', () => {
  const stue = { key: 'stue', navn: 'Stue', type: 'panel', prio: 2, nominell: 2.0, profil: 'fellesrom', dag: 22, natt: 19 };
  const m = new Motor({}, { soner: [stue], skygge: true });
  const start = oslo(2026, 11, 1, 0);
  const v = new Vaer(Array.from({ length: 24 * 12 }, (_, n) => ({ ms: start + n * TIME, temp: 0 })), start);
  let b;
  for (let n = 0; n < 8 * 24 * 6; n++) {
    const ms = start + n * 10 * MIN;
    v.hentetMs = ms;
    const { time, minutt } = kal.osloDeler(ms);
    b = m.tick({ ms, kalk: null, spot: new Spotpriser(), vaer: v, uteMaalt: time === 15 ? 2.5 : 0, totalW: 800, timeKwh: 0.1, maalinger: { stue: { temp: 21, settpunkt: 22, effektW: 0, levende: true } } });
    // Midt i timen gjelder timens eget avvik fullt ut (mellom timene glattes det).
    if (time === 15 && minutt === 30 && n > 7 * 24 * 6) naer(b.varselavvik, 2.5, 0.1, 'kl. 15.30');
    if (time === 3 && minutt === 30 && n > 7 * 24 * 6) naer(b.varselavvik, 0, 0.01, 'kl. 03.30');
  }
  assert.equal(m.t.varselavvik.t[15].n, 8 * 6);
  naer(m.t.varselavvik.t[15].b, 2.5, 0.01);
  naer(m.t.varselavvik.t[3].b, 0, 0.01);
  // Uten egen utemåler læres ingenting, og avviket meldes ikke
  const uten = new Motor({}, { soner: [stue], skygge: true });
  const bu = uten.tick({ ms: start, kalk: null, spot: new Spotpriser(), vaer: v, uteMaalt: null, totalW: 800, timeKwh: 0.1, maalinger: { stue: { temp: 21, settpunkt: 22, effektW: 0, levende: true } } });
  assert.equal(bu.varselavvik, null);
  assert.equal(uten.t.varselavvik.t.every((r) => r.n === 0), true);
});
