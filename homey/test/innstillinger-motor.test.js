'use strict';

/**
 * Innstillingene til motoren slik de tas imot fra innstillingssiden og API-et.
 *
 * Romtemperaturene går rett til termostatene. Et tømt felt i skjemaet ble sendt som 0, lagret, og
 * rommet ble styrt mot termostatens laveste temperatur. Her prøves det at en temperatur som ikke
 * kan stemme aldri lagres, uansett hvem som sender den, og at gyldige innstillinger lagres urørt.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { MotorKobling } = require('../kobling/motor');

const kopi = (x) => JSON.parse(JSON.stringify(x));

function rom(key, navn, mer = {}) {
  return {
    key, navn, type: 'panel', prio: 3, nominell: 1, profil: 'fellesrom', dag: 22, natt: 19, aktiv: true, styrt: true,
    termostater: [`ovn_${key}`], termostatnavn: [`${navn} panelovn`], effekt: [{ enhet: `ovn_${key}`, kap: 'measure_power' }],
    temp: { enhet: `ovn_${key}`, kap: 'measure_temperature' }, aapning: [], ...mer,
  };
}

const HUSET = () => [
  rom('stue', 'Stue', { dag: 23.5, natt: 19 }),
  rom('bad', 'Bad', { type: 'gulv', profil: 'konstant', dag: 24, natt: 24, prio: 2, termostater: ['bad_gulv', 'bad_ovn'], termostatnavn: ['Bad gulv', 'Bad ovn'], forskyvning: { bad_gulv: 2, bad_ovn: -1.5 } }),
  rom('soverom', 'Soverom', { dag: 19, natt: 16, kjoligNatt: true }),
  rom('bod', 'Bod', { dag: 5, natt: 5, prio: 5 }),
  rom('kjeller', 'Kjellerstue', { dag: 30, natt: 30 }),
];

function lagKobling(motor) {
  const lager = motor === undefined ? {} : { motor: kopi(motor) };
  const logg = [];
  const varsler = [];
  const app = {
    logg, lager,
    homey: {
      settings: { get: (k) => lager[k], set: (k, v) => { lager[k] = kopi(v); } },
      notifications: { createNotification: async (v) => { varsler.push(v.excerpt); } },
    },
    log: (...a) => { logg.push(a.join(' ')); },
    error(e) { throw e instanceof Error ? e : new Error(String(e)); },
  };
  return { kobling: new MotorKobling(app), lager, logg, varsler };
}

const lagretRom = (lager, key) => lager.motor.soner.find((s) => s.key === key);

test('gyldige innstillinger lagres urørt, og svaret er det som ble lagret', () => {
  const { kobling, lager } = lagKobling();
  const sendt = { aktiv: true, skygge: false, maksTimeKwh: 8, maalTrinnKw: 7, dagStart: '06:30', ute: { enhet: 'ute1', kap: 'measure_temperature' }, soner: HUSET() };
  const svar = kobling.settInnstillinger(kopi(sendt));
  assert.deepEqual(lager.motor.soner, sendt.soner);
  assert.deepEqual(lager.motor.ute, sendt.ute);
  assert.equal(lager.motor.maksTimeKwh, 8);
  assert.equal(lager.motor.maalTrinnKw, 7);
  assert.equal(Object.prototype.hasOwnProperty.call(svar, 'rettet'), false, 'ingenting er rettet');
  assert.deepEqual(kopi(svar), lager.motor);
  // Lagres det samme én gang til, endres ingenting.
  const foer = kopi(lager.motor);
  kobling.settInnstillinger(kopi(lager.motor));
  assert.deepEqual(lager.motor, foer);
});

test('et tømt felt (0) lagres ikke: rommet beholder temperaturen det hadde', () => {
  const { kobling, lager } = lagKobling({ soner: HUSET(), skygge: false });
  const soner = HUSET();
  soner[0].dag = 0;                         // det skjemaet sendte for et tomt «Dag (°C)»
  const svar = kobling.settInnstillinger({ soner });
  assert.equal(lagretRom(lager, 'stue').dag, 23.5);
  assert.equal(lagretRom(lager, 'stue').natt, 19);
  assert.deepEqual(svar.rettet, [{ rom: 'stue', navn: 'Stue', felt: 'dag', mottatt: 0, lagret: 23.5 }]);
  // Motoren regner med det som ble lagret, ikke det som ble sendt.
  assert.equal(kobling.motor.soner().find((s) => s.key === 'stue').dag, 23.5);
  // Resten av rommene er urørt.
  assert.deepEqual(lager.motor.soner.slice(1), HUSET().slice(1));
});

test('alt som ikke er et tall mellom 5 og 35 °C avvises, for både dag og natt', () => {
  const ugyldige = [0, -3, 4.9, 35.5, 99, null, '', '  ', 'abc', true, false, [], {}, Number.NaN, Number.POSITIVE_INFINITY];
  for (const felt of ['dag', 'natt']) {
    for (const verdi of ugyldige) {
      const { kobling, lager } = lagKobling({ soner: HUSET() });
      const soner = HUSET();
      soner[0][felt] = verdi;
      const svar = kobling.settInnstillinger({ soner });
      const ventet = felt === 'dag' ? 23.5 : 19;
      assert.equal(lagretRom(lager, 'stue')[felt], ventet, `${felt} = ${JSON.stringify(verdi)} skulle ikke lagres`);
      assert.equal(svar.rettet.length, 1, `${felt} = ${JSON.stringify(verdi)} skulle meldes`);
      assert.equal(svar.rettet[0].felt, felt);
      assert.equal(svar.rettet[0].lagret, ventet);
    }
  }
  // Grensene selv er gyldige. Taket er det samme som brukes når en termostat ikke oppgir sitt eget.
  for (const verdi of [5, 35, 5.5, 30.5, 34.5]) {
    const { kobling, lager } = lagKobling({ soner: HUSET() });
    const soner = HUSET();
    soner[0].dag = verdi; soner[0].natt = verdi;
    const svar = kobling.settInnstillinger({ soner });
    assert.equal(lagretRom(lager, 'stue').dag, verdi);
    assert.equal(lagretRom(lager, 'stue').natt, verdi);
    assert.equal(svar.rettet, undefined);
  }
});

test('et nytt rom med ugyldig temperatur får standarden: 21 °C om dagen, to grader under om natten', () => {
  const { kobling, lager } = lagKobling({ soner: [] });
  const svar = kobling.settInnstillinger({ soner: [
    rom('a', 'A', { dag: 0, natt: 0 }),
    rom('b', 'B', { dag: 24, natt: '' }),
    rom('c', 'C', { dag: null, natt: 18 }),
    rom('d', 'D', { dag: 6, natt: 99 }),
  ] });
  assert.deepEqual(lager.motor.soner.map((s) => [s.key, s.dag, s.natt]), [['a', 21, 19], ['b', 24, 22], ['c', 21, 18], ['d', 6, 5]]);
  assert.deepEqual(svar.rettet.map((r) => [r.rom, r.felt, r.lagret]), [['a', 'dag', 21], ['a', 'natt', 19], ['b', 'natt', 22], ['c', 'dag', 21], ['d', 'natt', 5]]);
});

test('et felt som mangler lagres ikke som noe annet: da gjelder programmets standard', () => {
  const { kobling, lager } = lagKobling({ soner: [] });
  const utenTemp = { key: 'loft', navn: 'Loft', termostater: ['t1'] };
  const svar = kobling.settInnstillinger({ soner: [kopi(utenTemp)] });
  assert.deepEqual(lager.motor.soner, [utenTemp]);
  assert.equal(svar.rettet, undefined);
});

test('tall sendt som tekst lagres som tall', () => {
  const { kobling, lager } = lagKobling({ soner: HUSET() });
  const soner = HUSET();
  soner[0].dag = '21.5'; soner[0].natt = ' 18 ';
  const svar = kobling.settInnstillinger({ soner });
  assert.equal(lagretRom(lager, 'stue').dag, 21.5);
  assert.equal(lagretRom(lager, 'stue').natt, 18);
  assert.equal(svar.rettet, undefined);
});

test('forskyvningen per termostat holdes innenfor ±5 °C', () => {
  const { kobling, lager } = lagKobling({ soner: HUSET() });
  const soner = HUSET();
  soner[1].forskyvning = { bad_gulv: -50, bad_ovn: 'x', ny_ovn: 12, fjerde: 5, femte: -5 };
  const svar = kobling.settInnstillinger({ soner });
  // bad_gulv og bad_ovn hadde gyldige verdier fra før og beholder dem; ny_ovn hadde ingen og får ingen.
  assert.deepEqual(lagretRom(lager, 'bad').forskyvning, { bad_gulv: 2, bad_ovn: -1.5, fjerde: 5, femte: -5 });
  assert.deepEqual(svar.rettet.map((r) => [r.rom, r.felt, r.termostat, r.lagret]),
    [['bad', 'forskyvning', 'bad_gulv', 2], ['bad', 'forskyvning', 'bad_ovn', -1.5], ['bad', 'forskyvning', 'ny_ovn', 0]]);
});

test('ugyldige temperaturer fra en eldre versjon ryddes når appen starter, og det sies fra én gang', async () => {
  const soner = HUSET();
  soner[0].dag = 0;                         // et tømt felt, lagret av en eldre versjon av skjemaet
  soner[2].natt = null;                     // programmet leste dette som 0
  soner[3].dag = 99;                        // kan ikke stemme, og er ikke et tall under frostsikringen
  soner[4].natt = 'x';                      // ikke et tall: programmets standard, to grader under dagen
  const { kobling, lager, logg, varsler } = lagKobling({ soner, skygge: true });
  // Frostsikring der termostaten alt ble styrt mot sin laveste temperatur — aldri varmere enn før.
  assert.equal(lagretRom(lager, 'stue').dag, 5);
  assert.equal(lagretRom(lager, 'soverom').natt, 5);
  assert.equal(lagretRom(lager, 'bod').dag, 21);
  assert.equal(lagretRom(lager, 'kjeller').natt, 28);
  assert.deepEqual(kobling.ryddetVedStart.map((r) => [r.rom, r.felt, r.lagret]), [['stue', 'dag', 5], ['soverom', 'natt', 5], ['bod', 'dag', 21], ['kjeller', 'natt', 28]]);
  assert.equal(kobling.motor.soner().find((s) => s.key === 'stue').dag, 5, 'motoren regner med det som ble lagret');
  assert.equal(logg.length, 4, 'rettelsene står i appens logg');
  assert.match(logg[0], /Stue/);
  await Promise.resolve();
  assert.deepEqual(varsler, ['Strømstyrer: Stue: dagtemperaturen som var lagret (0), kan ikke stemme. Den står nå på 5 °C (og 3 til). Se over under «Varme».']);
  // Resten er urørt, og neste oppstart finner ingenting å rydde.
  const ventet = HUSET();
  ventet[0].dag = 5; ventet[2].natt = 5; ventet[3].dag = 21; ventet[4].natt = 28;
  assert.deepEqual(lager.motor.soner, ventet);
  const igjen = lagKobling(lager.motor);
  assert.deepEqual(igjen.kobling.ryddetVedStart, []);
  assert.deepEqual(igjen.varsler, []);
  assert.deepEqual(igjen.lager.motor, lager.motor);
});

test('gyldige innstillinger røres ikke når appen starter, heller ikke temperaturer mellom 30 og 35 °C', () => {
  const soner = HUSET();
  soner[1].dag = 32; soner[1].natt = 35;    // gulvføler på badet
  const foer = { soner, skygge: true, maksTimeKwh: 7 };
  const { kobling, lager, logg, varsler } = lagKobling(foer);
  assert.deepEqual(lager.motor, foer);
  assert.deepEqual(kobling.ryddetVedStart, []);
  assert.deepEqual([logg, varsler], [[], []]);
  // En app uten lagrede innstillinger starter også uten å skrive noe.
  const tom = lagKobling();
  assert.deepEqual(tom.lager, {});
  assert.deepEqual(tom.kobling.ryddetVedStart, []);
});

test('en lagring som ikke sender rommene, sier fra i tidslinjen om det den måtte rette', async () => {
  const { kobling, lager, varsler } = lagKobling({ soner: HUSET(), skygge: true });
  // Noe ugyldig har kommet inn i lageret mens appen kjørte (f.eks. skrevet av en annen versjon).
  const lagret = kopi(lager.motor);
  lagret.soner[0].natt = -4;
  lager.motor = lagret;
  const svar = kobling.settInnstillinger({ skygge: false });      // f.eks. Flow-kortet «Sett skyggemodus»
  assert.equal(lager.motor.skygge, false);
  assert.equal(lagretRom(lager, 'stue').natt, 5);
  assert.deepEqual(svar.rettet.map((r) => [r.rom, r.felt, r.mottatt, r.lagret]), [['stue', 'natt', -4, 5]]);
  await Promise.resolve();
  assert.deepEqual(varsler, ['Strømstyrer: Stue: nattemperaturen som var lagret (-4), kan ikke stemme. Den står nå på 5 °C. Se over under «Varme».']);
  // Sendes rommene, står rettelsen i svaret, og tidslinjen får ikke noe varsel i tillegg.
  const soner = kopi(lager.motor.soner);
  soner[0].dag = 0;
  const svar2 = kobling.settInnstillinger({ soner });
  assert.deepEqual(svar2.rettet.map((r) => [r.rom, r.felt, r.lagret]), [['stue', 'dag', 23.5]]);
  await Promise.resolve();
  assert.equal(varsler.length, 1);
});

test('en opprydding gjør aldri et rom varmere enn det ble holdt', () => {
  // Alt programmet leste som et tall under frostsikringen (Number(verdi) < 5), endte på termostatens
  // laveste temperatur. Etter oppryddingen står rommet på frostsikring, ikke på 21 °C.
  for (const verdi of [0, 4.9, -3, null, '', '  ', '0', '3', true, false, []]) {
    for (const felt of ['dag', 'natt']) {
      const soner = HUSET();
      soner[0][felt] = verdi;
      const { lager } = lagKobling({ soner });
      assert.equal(lagretRom(lager, 'stue')[felt], 5, `${felt} = ${JSON.stringify(verdi)}`);
    }
  }
});

test('rom som ikke er en liste lagres ikke: de forrige rommene står', () => {
  for (const soner of [null, 'x', 7, {}, true]) {
    const { kobling, lager } = lagKobling({ soner: HUSET() });
    const svar = kobling.settInnstillinger({ soner });
    assert.deepEqual(lager.motor.soner, HUSET(), `soner = ${JSON.stringify(soner)}`);
    assert.equal(svar.rettet.length, 1);
    assert.equal(svar.rettet[0].felt, 'soner');
    assert.equal(kobling.motor.soner().length, 5);
  }
});

test('andre nøkler tas imot som før, og ukjente nøkler lagres ikke', () => {
  const { kobling, lager } = lagKobling({ soner: HUSET(), maksTimeKwh: 6 });
  kobling.settInnstillinger({ maksTimeKwh: 9, planAktiv: false, ukjent: 'x' });
  assert.equal(lager.motor.maksTimeKwh, 9);
  assert.equal(lager.motor.planAktiv, false);
  assert.equal(Object.prototype.hasOwnProperty.call(lager.motor, 'ukjent'), false);
  assert.deepEqual(lager.motor.soner, HUSET());
});
