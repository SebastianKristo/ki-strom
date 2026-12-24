'use strict';

/**
 * Skrur du på termostaten rett etter at appen selv har skrevet til den — eller i flere hakk
 * etter hverandre — skal det også holdes. Før ble en slik endring ikke kjent igjen, og stille
 * skrevet over noen minutter senere.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const kal = require('../lib/kalender');
const { Motor } = require('../lib/motor');
const { Spotpriser } = require('../lib/spotpris');
const { Vaer } = require('../lib/vaer');

const TIME = 3600000;
const MIN = 60000;
const oslo = (...a) => kal.osloTilUtc(...a);
const flattVaer = (fra, temp) => new Vaer(Array.from({ length: 48 }, (_, n) => ({ ms: fra + n * TIME, temp, vind: 0, sky: 100 })), fra);
const STUE = { key: 'stue', navn: 'Stue', type: 'panel', prio: 3, nominell: 2, profil: 'fellesrom', dag: 22, natt: 19 };

/**
 * Et rom med en termostat, og koblingen mot den: det motoren ber om skrives, men samme verdi
 * skrives ikke på nytt før det har gått ti minutter (slik kobling/motor.js gjør det).
 * `tikk(n, {bruker, svar})`: `bruker` er det noen setter på veggen før dette minuttet, `svar`
 * hva termostaten gjør med det appen skriver (standard: tar verdien).
 */
function hus(m, start, settpunkt) {
  const t = { sp: settpunkt, sist: null, hendelser: [], skrevet: [], m };
  t.tikk = (n, { bruker = null, svar = null } = {}) => {
    const ms = start + n * MIN;
    if (bruker !== null) t.sp = bruker;
    const b = t.m.tick({
      ms, kalk: null, spot: new Spotpriser(), vaer: flattVaer(start - TIME, 0), uteMaalt: 0, totalW: 800, timeKwh: 0.3,
      maalinger: { stue: { temp: 22.5, settpunkt: t.sp, effektW: 0, levende: true, steg: 0.5, min: 5, maks: 30 } },
    });
    for (const { settpunkt: onsket } of Motor.skriveliste(b)) {
      if (t.sist && t.sist.verdi === onsket && ms - t.sist.ms < 10 * MIN) continue;
      t.sist = { verdi: onsket, ms };
      t.skrevet.push([n, onsket]);
      t.sp = svar ? svar(onsket) : onsket;
    }
    for (const h of b.hendelser) t.hendelser.push([n, h.type]);
    t.bilde = b;
    return b;
  };
  t.kjor = (fra, til, valg) => { for (let n = fra; n <= til; n++) t.tikk(n, valg); return t.bilde; };
  return t;
}
const manuelle = (t) => t.hendelser.filter(([, type]) => type === 'manuell');

test('du skrur på termostaten to minutter etter at appen selv skrev: det holdes, og skrives ikke over', () => {
  const m = new Motor({}, { soner: [STUE], skygge: false });
  const t = hus(m, oslo(2026, 11, 23, 5, 50), 19);
  t.kjor(0, 11);                                   // kl. 06:00 (minutt 10) skifter programmet til 22 °C, og appen skriver
  assert.deepEqual(t.skrevet, [[10, 22]]);
  assert.equal(t.sp, 22);

  // Minutt 12: noen setter 23,5 °C på veggen. Appen kan ikke vite ennå om det er en person
  // eller termostaten som svarer på det den nettopp fikk — så den venter, og skriver ikke.
  let b = t.tikk(12, { bruker: 23.5 });
  assert.deepEqual(manuelle(t), []);
  assert.equal(b.soner[0].vent, true);
  assert.deepEqual(Motor.skriveliste(b), [], 'mens endringen venter på å bli avgjort, skrives det ikke til termostaten');
  t.kjor(13, 14);
  assert.deepEqual(manuelle(t), []);
  assert.equal(t.sp, 23.5, 'det du satte, står');

  // Den har stått i tre minutter: da er det deg.
  b = t.tikk(15);
  assert.deepEqual(manuelle(t), [[15, 'manuell']]);
  assert.equal(m.t.overstyringer.stue.temp, 23.5);
  assert.equal(b.soner[0].settpunkt, 23.5);
  assert.equal(b.soner[0].vent, undefined);
  assert.match(m.t.logg.map((h) => h.tekst).join(' '), /Stue: du satte 23\.5 °C på termostaten\. Det holdes til kl\. 23:00, da programmet skifter\./);

  // Og den blir stående: appen har ikke skrevet noe siden kl. 06:00.
  t.kjor(16, 60);
  assert.deepEqual(t.skrevet, [[10, 22]]);
  assert.equal(t.sp, 23.5);
});

test('flere hakk etter hverandre er én endring: det siste du satte, holdes', () => {
  const m = new Motor({}, { soner: [STUE], skygge: false });
  const t = hus(m, oslo(2026, 11, 23, 12, 0), 22);
  t.kjor(0, 9);
  t.tikk(10, { bruker: 22.5 });                    // første hakk: termostaten har stått stille lenge, så det kjennes igjen med en gang
  assert.deepEqual(manuelle(t), [[10, 'manuell']]);
  t.tikk(11, { bruker: 23.5 });                    // andre hakk, minuttet etter
  t.tikk(12, { bruker: 24 });                      // tredje
  t.kjor(13, 14);
  assert.deepEqual(manuelle(t), [[10, 'manuell']], 'avgjøres ikke før den har stått');
  assert.equal(t.sp, 24);
  const b = t.tikk(15);
  assert.deepEqual(manuelle(t), [[10, 'manuell'], [15, 'manuell']]);
  assert.equal(m.t.overstyringer.stue.temp, 24);
  assert.equal(b.soner[0].settpunkt, 24);
  t.kjor(16, 40);
  assert.deepEqual(t.skrevet, [], 'appen har aldri skrevet over det du satte');
  assert.equal(t.sp, 24);
  // Læringen er som før: bare justeringen fra programmets egen verdi (første hakk) føres.
  // Det du setter mens rommet alt holdes på noe du har satt, holdes — men læres ikke.
  assert.deepEqual(m.t.justering.stue.logg.map((x) => x.delta), [0.5]);
});

test('en termostat som svarer med noe annet enn appen ba om, er ikke deg', () => {
  const m = new Motor({}, { soner: [STUE], skygge: false });
  const t = hus(m, oslo(2026, 11, 23, 5, 50), 19);
  // Termostaten tar ikke 22 °C: den setter seg på 20,5. Den har aldri stått på det appen ba om.
  t.kjor(0, 45, { svar: () => 20.5 });
  assert.deepEqual(manuelle(t), []);
  assert.deepEqual(m.t.overstyringer, {});
  assert.equal(t.bilde.soner[0].settpunkt, 22, 'appen ber fortsatt om programmets temperatur');
  assert.deepEqual(t.skrevet.map(([n]) => n), [10, 20, 30, 40], 'og prøver igjen hvert tiende minutt');
});

test('en verdi som bare står et øyeblikk, er ikke en endring', () => {
  const m = new Motor({}, { soner: [STUE], skygge: false });
  const t = hus(m, oslo(2026, 11, 23, 5, 50), 19);
  t.kjor(0, 11);
  t.tikk(12, { bruker: 5 });                       // termostaten melder 5 °C i ett minutt (et utslag) …
  assert.equal(t.bilde.soner[0].vent, true);
  t.tikk(13, { bruker: 22 });                      // … og så det appen ba om igjen
  assert.equal(t.bilde.soner[0].vent, undefined);
  t.kjor(14, 30);
  assert.deepEqual(manuelle(t), []);
  assert.deepEqual(m.t.overstyringer, {});
  assert.equal(t.sp, 22);
});

test('etter en omstart dømmes ikke en endring som ventet: det termostaten står på, er utgangspunktet', () => {
  const tilstand = {};
  const m = new Motor(tilstand, { soner: [STUE], skygge: false });
  const t = hus(m, oslo(2026, 11, 23, 5, 50), 19);
  t.kjor(0, 11);
  t.tikk(12, { bruker: 23.5 });
  assert.ok(m.t.sp.stue.uavklart, 'forutsetning: endringen venter');
  // Appen starter på nytt med tilstanden slik den var lagret.
  t.m = new Motor(JSON.parse(JSON.stringify(tilstand)), { soner: [STUE], skygge: false });
  t.kjor(13, 30);
  assert.deepEqual(manuelle(t), []);
  assert.equal(t.m.t.sp.stue.uavklart, undefined);
  assert.deepEqual(t.m.t.overstyringer, {});
});

test('med «hold det jeg setter selv» slått av ventes det ikke: programmet skrives som før', () => {
  const m = new Motor({}, { soner: [STUE], skygge: false, holdManuelle: false });
  const t = hus(m, oslo(2026, 11, 23, 5, 50), 19);
  t.kjor(0, 11);
  const b = t.tikk(12, { bruker: 23.5 });
  assert.equal(b.soner[0].vent, undefined);
  t.kjor(13, 25);
  assert.deepEqual(manuelle(t), []);
  assert.deepEqual(t.skrevet, [[10, 22], [20, 22]], 'programmets temperatur skrives igjen når ti minutter er gått');
  assert.equal(t.sp, 22);
});
