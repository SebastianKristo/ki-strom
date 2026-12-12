'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Reservasjoner } = require('../lib/reservasjon');

const MIN = 60000;

test('en reservasjon holdes av, blir klar én gang når timen holder, og løper ut', () => {
  const r = new Reservasjoner({});
  r.be('Tørketrommel', 2000, 90, 0);
  // Ikke klar før motoren har regnet med den
  assert.deepEqual(r.tick(0, { holder: true, uregulertKw: 1 }), []);
  assert.equal(r.kw(MIN, 1), 2);
  assert.deepEqual(r.tick(MIN, { holder: false, uregulertKw: 1 }), [], 'timen holder ikke ennå');
  assert.equal(r.bilde(MIN)[0].klar, false);
  assert.deepEqual(r.tick(2 * MIN, { holder: true, uregulertKw: 1 }), [{ type: 'klar', navn: 'Tørketrommel', watt: 2000 }]);
  assert.deepEqual(r.tick(3 * MIN, { holder: true, uregulertKw: 1 }), [], 'klar sies bare én gang');
  assert.equal(r.kw(89 * MIN, 1), 2);
  assert.deepEqual(r.tick(90 * MIN, { holder: true, uregulertKw: 1 }), [{ type: 'utlopt', navn: 'Tørketrommel', watt: 2000 }]);
  assert.equal(r.kw(91 * MIN, 1), 0);
  assert.deepEqual(r.bilde(91 * MIN), []);
});

test('når lasten går, krymper det som holdes av med det den trekker', () => {
  const r = new Reservasjoner({});
  r.be('Badstue', 3000, 120, 0);
  r.kw(0, 1.0);
  r.tick(0, { holder: true, uregulertKw: 1.0 });
  assert.equal(r.kw(MIN, 1.0), 3, 'ikke startet: hele effekten holdes av');
  assert.equal(r.kw(2 * MIN, 3.5), 0.5, 'trekker 2,5 kW: 0,5 gjenstår');
  assert.equal(r.kw(3 * MIN, 6), 0, 'aldri under null');
  assert.equal(r.kw(4 * MIN, 0.5), 3, 'forbruket falt under utgangspunktet');
  assert.equal(r.bilde(4 * MIN, 3.5)[0].holdt_w, 500);
});

test('samme navn erstatter, ulike navn summeres, og frigi fjerner bare den ene', () => {
  const t = {};
  const r = new Reservasjoner(t);
  r.be('Tørketrommel', 2000, 60, 0);
  r.be('tørketrommel ', 1500, 60, 0);
  r.be('Oppvask', 1000, 60, 0);
  assert.equal(r.kw(0), 2.5);
  assert.equal(r.frigi('TØRKETROMMEL'), true);
  assert.equal(r.frigi('finnes ikke'), false);
  assert.equal(r.kw(0), 1);
  // Tilstanden overlever omstart
  assert.equal(new Reservasjoner(JSON.parse(JSON.stringify(t))).kw(MIN), 1);
});

test('ugyldige ønsker avvises', () => {
  const r = new Reservasjoner({});
  assert.throws(() => r.be('', 2000, 60, 0), /navn/);
  assert.throws(() => r.be('x', 0, 60, 0), /Effekten/);
  assert.throws(() => r.be('x', 2000, 0, 0), /Varigheten/);
});
