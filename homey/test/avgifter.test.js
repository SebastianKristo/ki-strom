'use strict';

/**
 * Offentlige satser per år. Satsene slås opp på forbrukets dato, så desember 2026 og januar 2027
 * regnes med hvert sitt års satser. Kildene står i docs/KILDER.md.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const avg = require('../lib/avgifter');

const naer = (a, b, hva) => assert.ok(Math.abs(a - b) < 1e-9, `${hva}: ${a} ≠ ${b}`);

test('2026 og 2027 har hver sine satser, og skiftet går ved nyttår', () => {
  const des = avg.satserVed('standard', '2026-12-31');
  naer(des.avgifterInklMva, (0.0713 + 0.01) * 1.25, 'avgifter 2026');
  naer(des.norgesprisInklMva, 0.5, 'Norgespris 2026: 40 øre + mva');
  naer(des.stromstotteTerskel, 0.77 * 1.25, 'strømstøtteterskel 2026');
  assert.deepEqual([des.avgifterKjent, des.stromstotteKjent, des.norgesprisKjent, des.avgifterForelopig], [true, true, true, null]);

  const jan = avg.satserVed('standard', '2027-01-01');
  naer(jan.norgesprisInklMva, 0.5625, 'Norgespris 2027: 45 øre + mva');
  naer(jan.stromstotteTerskel, 0.79 * 1.25, 'strømstøtteterskel 2027: 79 øre + mva');
  naer(jan.avgifterInklMva, (0.0732 + 0.01) * 1.25, 'avgifter 2027');
  naer(jan.energileddInklMva(0.2), (0.2 + 0.0732 + 0.01) * 1.25, 'energiledd med avgifter 2027');
  assert.deepEqual([jan.avgifterKjent, jan.stromstotteKjent, jan.norgesprisKjent], [true, true, true]);
});

test('elavgiften for 2027 er vedtatt (7,32 øre) og ikke lenger merket som foreløpig', () => {
  // Stortingsvedtak 14. desember 2026 om avgift på elektrisk kraft for 2027 § 2 (Lovdata, lest 24.12.2026).
  const jan = avg.satserVed('standard', '2027-03-01');
  naer(jan.forbruksavgift, 0.0732, 'elavgift 2027');
  assert.equal(jan.avgifterForelopig, null);
  assert.equal(avg.satserVed('standard', '2026-06-01').avgifterForelopig, null);
});

test('en sats som bare er foreslått, kan merkes: forbeholdet følger satsen for det året, og bare det', (t) => {
  const tabell = avg.NASJONALE_AVGIFTER_PER_AAR;
  t.after(() => { delete tabell[2028]; });
  tabell[2028] = { ...tabell[2027], forbruksavgift: 0.075, forelopig: 'elavgiften for 2028 (7,50 øre/kWh) er regjeringens forslag — Stortingets vedtak er ikke bekreftet' };
  const s = avg.satserVed('standard', '2028-02-01');
  assert.match(s.avgifterForelopig, /regjeringens forslag/);
  assert.equal(s.avgifterKjent, true);
  naer(s.forbruksavgift, 0.075, 'det foreslåtte tallet brukes');
  assert.equal(avg.satserVed('standard', '2027-12-31').avgifterForelopig, null, 'året før er ikke berørt');
});

test('2027 i Nord-Norge og innsatssonen (før: tiltakssonen): uten merverdiavgift, og uten elavgift i innsatssonen', () => {
  const nord = avg.satserVed('nord_norge', '2027-02-01');
  naer(nord.norgesprisInklMva, 0.45, 'Norgespris uten mva');
  naer(nord.stromstotteTerskel, 0.79, 'terskel uten mva');
  naer(nord.avgifterInklMva, 0.0732 + 0.01, 'avgifter uten mva');
  const tiltak = avg.satserVed('tiltakssone', '2027-02-01');
  naer(tiltak.avgifterInklMva, 0.01, 'bare Enova-påslaget');
  naer(tiltak.norgesprisInklMva, 0.45, 'Norgespris uten mva');
  assert.equal(tiltak.forbruksavgift, 0);
});

test('et år uten vedtatte satser gir ingen Norgespris, og sier fra om resten', () => {
  const s = avg.satserVed('standard', '2028-01-01');
  assert.equal(s.norgesprisInklMva, null, 'ingen sats å regne med: aldri fjorårets Norgespris');
  assert.deepEqual([s.avgifterKjent, s.stromstotteKjent, s.norgesprisKjent], [false, false, false]);
  // Avgifter og terskel regnes videre med siste kjente år, og merkes som ukjente
  naer(s.stromstotteTerskel, 0.79 * 1.25, 'siste kjente terskel');
  naer(s.avgifterInklMva, (0.0732 + 0.01) * 1.25, 'siste kjente avgifter');
  // Før ordningen fantes, finnes heller ingen Norgespris
  assert.equal(avg.satserVed('standard', '2025-09-30').norgesprisInklMva, null);
  naer(avg.satserVed('standard', '2025-10-01').norgesprisInklMva, 0.5, 'Norgespris fra 1. oktober 2025');
  naer(avg.satserVed('standard', '2025-12-01').stromstotteTerskel, 0.75 * 1.25, 'terskel 2025');
});

test('takene er de samme i 2027: 5000 kWh for bolig og 1000 kWh for fritidsbolig', () => {
  assert.equal(avg.norgesprisMaksKwh('bolig'), 5000);
  assert.equal(avg.norgesprisMaksKwh('fritidsbolig'), 1000);
  assert.equal(avg.stromstotteMaksKwh('bolig'), 5000);
  assert.equal(avg.stromstotteMaksKwh('fritidsbolig'), 0, 'ren fritidsbolig har ikke strømstøtte');
  assert.equal(avg.STROMSTOTTE_RATE, 0.9);
});
