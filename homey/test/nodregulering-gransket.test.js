'use strict';

/**
 * Vakta og nødreguleringen, prøvd der en uavhengig gransking fant at de ikke holdt: feil utenfor
 * motorens eget tick, rom med flere termostater, frister som går ut midt i en skriving, en
 * bereder som ellers styres som før, feil som kommer og går, og en klokke som stilles.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { start, MIN, ROM, kopi, kal, api, gjenopprett } = require('./nodhus');
const { MotorKobling } = require('../kobling/motor');
const { Motorvakt, STILLE_MS } = require('../lib/motorvakt');
const EnergimotorDevice = require('../drivers/energimotor/device');

test.after(gjenopprett);

const vent = (ms) => new Promise((r) => setTimeout(r, ms));
const toTermostater = () => {
  const rom = kopi(ROM);
  rom[0].termostater = ['ovn1', 'ovn2'];
  return rom;
};
const ovn2 = ({ enheter, termostat }) => { enheter.ovn2 = termostat('ovn2', 'Stue ovn 2', 21.5, 22); };

// ----------------------------------------------------------------------
//  Vakta ser hele løkka, ikke bare motorens tick
// ----------------------------------------------------------------------
test('Homey henger i måleravlesningen: motorens tick startes likevel, og vakta slår inn', async (t) => {
  const { app, homey, minutt, ro } = await start(t);
  await minutt(2);
  // Fra nå svarer Homey aldri, verken på måleren eller på enhetene.
  homey.hentEnhet = () => new Promise(() => {});
  homey.hentEnheter = () => new Promise(() => {});
  app.maalerFristMs = 5;
  const ekteNod = app.motor.nodregulering.bind(app.motor);
  app.motor.nodregulering = (naa, forste) => ekteNod(naa, forste, 15);
  let motorTick = 0;
  const ekte = app._motorTick.bind(app);
  app._motorTick = (...a) => { motorTick += 1; return ekte(...a); };
  for (let n = 0; n < 16; n++) {
    t.mock.timers.setTime(Date.now() + MIN);
    app._tick();                              // som timeren: venter ikke på svaret
    await vent(30);
    await ro();
  }
  assert.ok(motorTick >= 15, `motorens tick ble startet ${motorTick} ganger på 16 minutter`);
  assert.equal(app.vakt.nod, true, 'før: ticket ble stående i måleravlesningen, og vakta så ingenting');
  assert.match(homey.feil.join('\n'), /Kunne ikke lese måleren: Homey svarte ikke på måleravlesningen/);
});

test('strømregnskapet feiler hvert minutt: det går gjennom vakta, rommene settes til programmets temperatur, og eieren får vite det', async (t) => {
  const { app, homey, minutt, sp, varsler } = await start(t);
  await minutt(2);
  homey.enheter.ovn1.capabilitiesObj.target_temperature.value = 17;   // styringen hadde senket stua
  app.kalkulator.snapshot = () => { throw new Error('kalkulatoren feiler'); };
  await minutt(7);
  assert.equal(app.vakt.nod, true, 'før: motorens tick ble aldri startet, og ingenting ble sagt');
  assert.equal(sp('ovn1'), 19, 'stua står på programmets nattemperatur');
  assert.equal(varsler('styring_feiler').length, 1);
  assert.match(varsler('styring_feiler')[0], /strømregnskapet feiler: kalkulatoren feiler/);
});

// ----------------------------------------------------------------------
//  Berederen
// ----------------------------------------------------------------------
test('motoren feiler mens berederens egne regler går som før: releet slippes ikke, og slås ikke av og på', async (t) => {
  const { app, homey, minutt, svikt } = await start(t, {}, { time: 13 });
  const t0 = Date.now();
  // En full oppvarming er sett i natt: da flytter appen oppvarmingen, og releet er av kl. 13.
  Object.assign(app.hus.bereder.m, { bekreftet_ms: t0 - 10 * 3600000, siste_syklus: t0 - 10 * 3600000, tvungen: false, syklus: false });
  await minutt(4);
  assert.equal(homey.enheter.vvb.capabilitiesObj.onoff.value, false, 'forutsetning: appen har slått av berederen');
  assert.ok(app.hus.bereder.m.slo_av_ms, 'forutsetning: appen har ansvaret');
  homey.skrevet.length = 0;
  svikt('motoren kaster');
  await minutt(40);
  assert.equal(app.vakt.nod, true);
  assert.deepEqual(homey.skrevet.filter((s) => s[0] === 'vvb'), [], 'før: PÅ fra nødreguleringen, av minuttet etter, om igjen hvert kvarter');
  assert.equal(app.vakt.gjort.bereder, 'styres');
  const tekst = (await api.motor({ homey })).avvik[0].tekst;
  assert.match(tekst, /Berederen styres som vanlig/);
  assert.doesNotMatch(tekst, /er slått på/);
});

test('releet lot seg ikke slå på, og eieren slår det på for hånd: da er nødreguleringen gjennomført, og det sies', async (t) => {
  const { app, homey, minutt, varsler } = await start(t);
  await minutt(2);
  homey.enheter.vvb.capabilitiesObj.onoff.value = false;
  app.hus.bereder.m.slo_av_ms = Date.now();
  homey.enheter.vvb.feiler = true;
  app.hus.tick = async () => { throw new Error('Ugyldig tid'); };
  await minutt(8);
  assert.match(varsler('styring_feiler')[0], /slå på releet for hånd/);
  // Eieren gjør som meldingen sier, på selve releet.
  homey.enheter.vvb.capabilitiesObj.onoff.value = true;
  let kall = 0;
  const ekte = app.motor.nodregulering.bind(app.motor);
  app.motor.nodregulering = (...a) => { kall += 1; return ekte(...a); };
  await minutt(30);
  const tekst = (await api.motor({ homey })).avvik[0].tekst;
  assert.doesNotMatch(tekst, /fikk ikke slått den på igjen/, 'før: oversikten ba fortsatt eieren slå på releet');
  assert.match(tekst, /Berederen, som appen hadde slått av, er slått på/);
  assert.ok(kall <= 3, `nødreguleringen ble kjørt ${kall} ganger på en halvtime (før: annethvert minutt)`);
  assert.match(varsler('styring_feiler')[1], /nødreguleringen er nå gjennomført/);
});

test('Homey svarer på berederens relé først etter fristen: da sendes ingenting', async (t) => {
  const { app, homey, minutt, ro } = await start(t);
  await minutt(2);
  homey.enheter.vvb.capabilitiesObj.onoff.value = false;
  app.hus.bereder.m.slo_av_ms = Date.now();
  // Berederens regler har ikke gått på fem minutter (styringen henger).
  t.mock.timers.setTime(Date.now() + 5 * MIN);
  let slipp;
  homey.hentEnhet = (id) => (id === 'vvb' ? new Promise((ferdig) => { slipp = () => ferdig(homey.enheter.vvb); }) : homey.enheter[id]);
  const t0 = Date.now();
  assert.equal(await app.hus.slippVedSvikt(t0, 30), 'feilet');
  homey.hentEnhet = null;
  homey.skrevet.length = 0;
  t.mock.timers.setTime(t0 + 12 * MIN);
  slipp();
  await ro();
  assert.deepEqual(homey.skrevet, [], 'før: releet ble slått på tolv minutter etter at forsøket var meldt som mislykket');
  assert.ok(app.hus.bereder.m.slo_av_ms, 'ansvaret står: ingen har sett releet på');
});

test('et relé Homey melder som utilgjengelig, leses ikke som «står på»', async (t) => {
  const { app, homey, minutt } = await start(t);
  await minutt(2);
  app.hus.bereder.m.slo_av_ms = Date.now();
  t.mock.timers.setTime(Date.now() + 5 * MIN);
  homey.enheter.vvb.capabilitiesObj.onoff.value = true;      // det releet sist meldte
  homey.enheter.vvb.available = false;
  homey.skrevet.length = 0;
  assert.equal(await app.hus.slippVedSvikt(Date.now(), 30), 'bedt');
  assert.deepEqual(homey.skrevet.map((s) => s.slice(0, 3)), [['vvb', 'onoff', true]]);
});

test('det som sies om berederen gjennom en rekke av feil', () => {
  const b = MotorKobling.berederstatus;
  assert.equal(b('ingenting', 'sluppet'), 'sluppet');
  assert.equal(b('sluppet', 'ingenting'), 'sluppet', '«slått på» blir ikke til «ingenting»');
  assert.equal(b('feilet', 'paa'), 'sluppet', 'releet er sett på');
  assert.equal(b('feilet', 'ingenting'), 'sluppet', 'appen har ikke lenger ansvaret');
  assert.equal(b('feilet', 'feilet'), 'feilet');
  assert.equal(b('ukjent', 'ingenting'), 'ingenting');
  assert.equal(b('sluppet', 'styres'), 'styres', 'når berederens regler går igjen, kan releet være slått av på nytt');
  assert.equal(b('styres', 'ingenting'), 'ingenting');
});

// ----------------------------------------------------------------------
//  Rommene
// ----------------------------------------------------------------------
test('et rom med program over 30 °C får programmets temperatur, ikke 21', async (t) => {
  const dagtid = kal.osloTilUtc(2026, 1, 14, 12, 0);
  const bad = { key: 'bad', profil: 'konstant', dag: 32, natt: 32 };
  assert.equal(MotorKobling.nodtemperatur(bad, dagtid, { dagStart: '06:00', nattStart: '23:00' }, null), 32, 'før: 21');
  // Det du holder rommet på, gjelder også når det er over 30.
  assert.equal(MotorKobling.nodtemperatur({ ...bad, dag: 24, natt: 24 }, dagtid, {}, { temp: 31, tilMs: dagtid + 3600000 }), 31, 'før: 24');
  assert.equal(MotorKobling.nodtemperatur({ ...bad, dag: 50, natt: 50 }, dagtid, {}, null), 21, 'et tall utenfor grensene brukes ikke');

  // Gjennom appen: et bad med gulvføler på 31 °C.
  const rom = kopi(ROM);
  rom[1].dag = 31; rom[1].natt = 31;
  const ekstra = ({ enheter }) => { enheter.gulv1.capabilitiesObj.target_temperature.max = 35; enheter.gulv1.capabilitiesObj.target_temperature.value = 31; };
  const { minutt, svikt, sp } = await start(t, { motor: { soner: rom }, ekstra });
  await minutt(3);
  assert.equal(sp('gulv1'), 31);
  svikt();
  await minutt(6);
  assert.equal(sp('gulv1'), 31, 'før: nødreguleringen satte badet til 21 og kalte det programmets temperatur');
});

test('en termostat du skrur på under nødreguleringen, får stå — også når en annen i samme rom ikke svarer', async (t) => {
  const { app, homey, minutt, svikt, sp } = await start(t, { motor: { soner: toTermostater() }, ekstra: ovn2 });
  await minutt(3);
  homey.enheter.ovn1.capabilitiesObj.target_temperature.value = 17;
  homey.enheter.ovn2.capabilitiesObj.target_temperature.value = 17;
  homey.enheter.ovn2.feiler = true;
  svikt();
  await minutt(6);
  assert.equal(app.vakt.nod, true);
  assert.equal(sp('ovn1'), 19, 'den som svarer, er satt');
  homey.enheter.ovn1.capabilitiesObj.target_temperature.value = 23;   // beboeren skrur opp
  homey.skrevet.length = 0;
  await minutt(10);
  assert.deepEqual(homey.skrevet.filter((s) => s[0] === 'ovn1'), [], 'før: skrevet tilbake til 19 i neste forsøk, to minutter senere');
  assert.equal(sp('ovn1'), 23);
  // Den som ikke svarte, prøves fortsatt — og settes når den er tilbake.
  homey.enheter.ovn2.feiler = false;
  await minutt(3);
  assert.equal(sp('ovn2'), 19);
  assert.equal(sp('ovn1'), 23);
});

test('rom som svarer, blir satt selv om termostater foran dem i lista bruker opp fristen', async (t) => {
  const rom = kopi(ROM);
  rom.push({ key: 'sov', navn: 'Soverom', type: 'panel', prio: 3, nominell: 1, profil: 'fellesrom', dag: 20, natt: 17, aktiv: true, styrt: true,
    termostater: ['ovn3'], effekt: [], temp: { enhet: 'ovn3', kap: 'measure_temperature' } });
  const ekstra = ({ enheter, termostat }) => { enheter.ovn3 = termostat('ovn3', 'Soverom ovn', 15, 7); };
  const { app, homey, minutt, sp } = await start(t, { motor: { soner: rom }, ekstra });
  await minutt(2);
  // Stue og bad går til tidsavbrudd (her 40 ms; i Homey 10 s). Soverommet svarer.
  const treg = () => new Promise((_, avvist) => setTimeout(() => avvist(new Error('Timeout after 10000ms')), 40));
  homey.enheter.ovn1.skriv = treg;
  homey.enheter.gulv1.skriv = treg;
  homey.enheter.ovn1.capabilitiesObj.target_temperature.value = 17;
  homey.enheter.gulv1.capabilitiesObj.target_temperature.value = 7;
  homey.enheter.ovn3.capabilitiesObj.target_temperature.value = 7;     // sto på luftetemperatur
  const svar = [];
  for (let n = 0; n < 3; n++) {
    svar.push(await app.motor.nodregulering(Date.now(), n === 0, 60));   // frist 60 ms mot kall på 40 ms
    await vent(100);
    t.mock.timers.setTime(Date.now() + 2 * MIN);
  }
  assert.equal(svar[0].frist, true, 'første forsøk rakk ikke alle');
  assert.equal(sp('ovn3'), 17, 'før: soverommet ble aldri satt, forsøk etter forsøk');
  assert.ok(svar[svar.length - 1].rom.includes('Soverom'));
});

test('ett rom som er lagret feil, stopper ikke nødreguleringen av de andre', async (t) => {
  for (const [navn, endre] of [['et tall', (r) => { r[0].termostater = 5; }], ['et objekt', (r) => { r[0].termostater = { a: 'ovn1' }; }]]) {
    const rom = kopi(ROM);
    endre(rom);
    const { app, homey, minutt, sp } = await start(t, { motor: { soner: rom } });
    homey.enheter.gulv1.capabilitiesObj.target_temperature.value = 7;
    await minutt(7);
    assert.equal(app.vakt.nod, true, `termostater er ${navn}: motoren feiler på det`);
    assert.equal(sp('gulv1'), 24, `termostater er ${navn}: badet, som er riktig satt opp, settes (før: ingen rom ble satt)`);
    assert.deepEqual(app.vakt.gjort.feilet, ['Stue']);
    t.mock.timers.reset();
  }
});

// ----------------------------------------------------------------------
//  Frister og tick som er tatt over
// ----------------------------------------------------------------------
test('fristen går ut midt i nødreguleringen: det den rakk å skrive, tas ikke for en manuell endring når styringen er tilbake', async (t) => {
  const { app, homey, minutt, sp, ro } = await start(t);
  await minutt(3);
  app.hus.settBorte(true);                    // tomt hus i halvannet døgn: motoren holder bortetemperaturen
  await minutt(37 * 60);
  const foer = sp('ovn1');
  const ekteNod = app.motor.nodregulering.bind(app.motor);
  app.motor.nodregulering = (naa, forste) => ekteNod(naa, forste, 20);     // frist 20 ms i stedet for 30 s
  homey.enheter.gulv1.skriv = () => new Promise(() => {});                 // badets termostat svarer aldri
  const ekteHus = app.hus.tick;
  app.hus.tick = async () => { throw new Error('hus feiler'); };
  for (let n = 0; n < 6; n++) { await minutt(); await vent(40); await ro(); }
  assert.equal(app.vakt.nod, true);
  assert.equal(app.vakt.gjort.frist, true);
  assert.notEqual(sp('ovn1'), foer, 'nødreguleringen satte stua til programmets temperatur');
  app.hus.tick = ekteHus;                     // styringen virker igjen minuttet etter
  await minutt(8);
  assert.deepEqual(app.motor.tilstand.overstyringer, {}, 'før: «du satte 22 °C på termostaten», og et tomt hus ble holdt varmt i timevis');
  assert.equal(sp('ovn1'), foer, 'stua er tilbake på det styringen vil');
});

test('et tick som hang i en skriving og er tatt over, skriver ikke til neste termostat i samme rom', async (t) => {
  let slipp;
  let henger = true;
  const ekstra = ({ enheter, termostat }) => {
    enheter.ovn2 = termostat('ovn2', 'Stue ovn 2', 21.5, 22);
    // Det første kallet til ovn1 (appens første tick: 22 → 19) henger.
    enheter.ovn1.skriv = function skriv({ capabilityId, value }) {
      if (henger) { henger = false; return new Promise((ferdig) => { slipp = ferdig; }); }
      this.capabilitiesObj[capabilityId].value = value;
      return Promise.resolve();
    };
  };
  const { app, homey, minutt, sp, ro } = await start(t, { motor: { soner: toTermostater() }, ekstra });
  assert.equal(app._motorKjorer, true, 'første tick henger i skrivingen til ovn1');
  await minutt(10);                 // tatt over etter ti minutter; det nye ticket går bra
  assert.equal(app.vakt.nod, false, 'styringen virker igjen');
  assert.equal(sp('ovn2'), 19);
  homey.enheter.ovn2.capabilitiesObj.target_temperature.value = 23.5;   // satt til noe annet siden
  const bokfort = JSON.stringify(app.motor.sistSkrevet.stue);
  homey.skrevet.length = 0;
  slipp();                          // Homey svarer omsider på det gamle kallet
  await ro();
  assert.deepEqual(homey.skrevet, [], 'før: det gamle ticket skrev 19 til ovn2');
  assert.equal(JSON.stringify(app.motor.sistSkrevet.stue), bokfort, 'og bokførte det som skrevet for ti minutter siden');
});

test('Homey henger: nødreguleringen prøves igjen etter to minutter, ikke først når neste tick er tatt over', async (t) => {
  const { app, homey, minutt, ro } = await start(t);
  await minutt(2);
  homey.hentEnheter = () => new Promise(() => {});
  const kall = [];
  const t0 = Date.now();
  const ekte = app.motor.nodregulering.bind(app.motor);
  app.motor.nodregulering = (naa, forste) => { kall.push((Date.now() - t0) / MIN); return ekte(naa, forste, 15); };
  for (let n = 0; n < 20; n++) {
    t.mock.timers.setTime(Date.now() + MIN);
    app._tick();
    await ro();
    await vent(25);
    await ro();
  }
  assert.ok(kall.length >= 3, `forsøkt ved minutt ${JSON.stringify(kall)}`);
  assert.ok(kall[1] - kall[0] <= 3, `andre forsøk kom ${kall[1] - kall[0]} minutter etter det første (før: ti)`);
});

// ----------------------------------------------------------------------
//  Det de andre leser
// ----------------------------------------------------------------------
test('enheten «Energimotor» viser ikke bortemodus av fordi resten av ticket feilet', async (t) => {
  const { app, homey, minutt } = await start(t);
  const enhet = new EnergimotorDevice();
  enhet.homey = homey;
  const verdier = {};
  enhet.hasCapability = () => true;
  enhet.getCapabilityValue = (id) => verdier[id];
  enhet.setCapabilityValue = async (id, v) => { verdier[id] = v; };
  homey.drivers.getDriver = (id) => ({ getDevices: () => (id === 'energimotor' ? [enhet] : []) });
  await minutt(2);
  app.hus.settBorte(true);
  await minutt(3);
  assert.equal(verdier.ki_bortemodus, true);
  app.hus.etterMotor = async () => { throw new Error('lys feiler'); };
  await minutt(8);
  assert.equal(app.vakt.nod, true);
  assert.equal(verdier.ki_bortemodus, true, 'før: enheten viste bortemodus av, og en Flow kunne løst ut på det');
  assert.ok(app.motor.bilde.hus, 'husets del er med i bildet');
});

// ----------------------------------------------------------------------
//  Varsler når feilen kommer og går
// ----------------------------------------------------------------------
test('en feil som kommer og går, gir ikke et nytt par varsler hvert sjuende minutt', async (t) => {
  const { app, minutt, svikt, varsler } = await start(t);
  await minutt(3);
  for (let runde = 0; runde < 17; runde++) {       // to timer
    const frisk = svikt('kommer og går');
    await minutt(6);
    frisk();
    await minutt(1);
  }
  const feiler = varsler('styring_feiler');
  assert.ok(feiler.length >= 2 && feiler.length <= 3, `${feiler.length} varsler om at styringen feiler på to timer (før: 17)`);
  assert.ok(varsler('styring_virker').length <= feiler.length, 'det sies ikke at den virker igjen oftere enn det ble sagt at den feilet');
  assert.match(feiler[1], /Siden forrige varsel har den falt ut \d+ ganger til uten at det ble sagt fra/);
  assert.equal(app.vakt.nod, false);
});

test('et utfall det ikke ble sagt fra om, sies når det varer utover den stille timen', async (t) => {
  const { app, minutt, svikt, varsler } = await start(t);
  await minutt(3);
  let frisk = svikt('første');
  await minutt(7);
  frisk();
  await minutt(1);
  assert.deepEqual([varsler('styring_feiler').length, varsler('styring_virker').length], [1, 1]);
  // Så faller den ut igjen, og blir borte.
  frisk = svikt('andre');
  await minutt(20);
  assert.equal(app.vakt.nod, true);
  assert.equal(varsler('styring_feiler').length, 1, 'nylig sagt fra: ikke på nytt ennå');
  assert.match((await api.motor({ homey: app.homey })).avvik[0].tekst, /andre/, 'oversikten viser uansett hvordan det står til');
  await minutt(STILLE_MS / MIN);
  assert.equal(varsler('styring_feiler').length, 2, 'en time etter forrige varsel sies det');
  assert.match(varsler('styring_feiler')[1], /andre/);
  frisk();
  await minutt(1);
  assert.equal(varsler('styring_virker').length, 2);
});

test('vakta alene: stille time mellom varslene, og tidene følger en klokke som stilles', () => {
  const gjort = { styrer: true, rom: ['Stue'], feilet: [], pause: [], bereder: 'ingenting', frist: false };
  const t0 = Date.UTC(2026, 0, 14, 1, 0);
  const rekke = (v, start) => { for (let n = 0; n <= 5; n++) v.feilet(start + n * MIN, 'x'); return v.nodGjort(gjort); };
  const v = new Motorvakt();
  assert.match(rekke(v, t0), /har ikke virket på 5 minutter/);
  assert.equal(v.gikkBra(), true);
  assert.equal(rekke(v, t0 + 10 * MIN), null, 'ti minutter etter forrige varsel');
  assert.equal(v.gikkBra(), false, 'det ble ikke sagt at den feilet, så det sies ikke at den virker');
  assert.equal(rekke(v, t0 + 20 * MIN), null);
  v.gikkBra();
  assert.match(rekke(v, t0 + 70 * MIN), /falt ut 2 ganger til uten at det ble sagt fra/);

  // To feil rett etter oppstart, så stilles klokka seks år fram: det er ikke fem minutter med feil.
  const k = new Motorvakt();
  const foer = Date.UTC(2020, 0, 1);
  const etter = Date.UTC(2026, 11, 24);
  k.feilet(foer, 'x');
  k.feilet(foer + MIN, 'x');
  k.forskyv(etter - (foer + 2 * MIN));
  assert.equal(k.feilet(etter, 'x').nod, false, 'før: nødregulering, og «har ikke virket på 3670560 minutter»');
  assert.equal(k.feilet(etter + 3 * MIN, 'x').nod, true, 'fem minutter med feil etter klokka som gjelder nå');
});

test('klokka stilles tre timer fram mens styringen feiler: det er ikke tre timer med feil', async (t) => {
  const { app, homey, minutt, svikt, varsler } = await start(t);
  await minutt(2);
  svikt();
  await minutt(2);                            // to feil
  t.mock.timers.setTime(Date.now() + 3 * 3600000);   // klokka stilles
  await minutt(1);                            // tredje feil
  assert.equal(app.vakt.nod, false, 'før: nødregulering etter to minutter, med «har ikke virket på 182 minutter»');
  assert.deepEqual(varsler('styring_feiler'), []);
  assert.match(homey.logg.join('\n'), /Klokka har flyttet seg 10800 sekunder/);
  await minutt(3);
  assert.equal(app.vakt.nod, true, 'fem minutter med feil gir nødregulering som ellers');
  assert.match(varsler('styring_feiler')[0], /har ikke virket på 5 minutter/);
});

test('et tick som er underveis når klokka stilles fram, regnes ikke som hengt', async (t) => {
  const { app, homey, minutt, varsler, ro } = await start(t);
  await minutt(2);
  let slipp;
  let kall = 0;
  homey.hentEnheter = () => { kall += 1; return kall === 1 ? new Promise((f) => { slipp = () => f(homey.enheter); }) : homey.enheter; };
  t.mock.timers.setTime(Date.now() + MIN);
  app._tick();                                // dette ticket venter på Homey et øyeblikk …
  await ro();
  t.mock.timers.setTime(Date.now() + 3 * 3600000);   // … når klokka stilles tre timer fram
  await app._tick();
  await ro();
  slipp();
  await ro();
  assert.equal(app.vakt.nod, false);
  assert.deepEqual(varsler('styring_feiler'), [], 'før: nødregulering og varsel uten at noe var galt');
});
