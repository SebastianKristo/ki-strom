'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { prisnivaa } = require('../lib/prisnivaa');

test('prisnivå: billig og dyr måles mot døgnets snitt', () => {
  const dogn = [...Array(8).fill(0.6), ...Array(8).fill(1.0), ...Array(8).fill(1.4)];   // snitt 1,0
  assert.equal(prisnivaa(dogn, 0.6), 'billig');
  assert.equal(prisnivaa(dogn, 0.84), 'billig');
  assert.equal(prisnivaa(dogn, 0.9), 'normal');
  assert.equal(prisnivaa(dogn, 1.1), 'normal');
  assert.equal(prisnivaa(dogn, 1.16), 'dyr');
  assert.equal(prisnivaa(dogn, 1.4), 'dyr');
});

test('prisnivå: flatt døgn er normalt, og manglende priser gir ikke noe nivå', () => {
  const flatt = Array.from({ length: 24 }, (_, n) => 0.5 + (n % 2) * 0.05);
  assert.equal(prisnivaa(flatt, 0.5), 'normal');
  assert.equal(prisnivaa(flatt, 0.55), 'normal');
  assert.equal(prisnivaa([1, 2, 3], 1), null);
  assert.equal(prisnivaa(Array(24).fill(1), null), null);
  assert.equal(prisnivaa(null, 1), null);
});
