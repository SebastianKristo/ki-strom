'use strict';

/**
 * Forbruksprognosen mot to enkle referanser, på syntetisk last med kronologisk skille mellom
 * innkjøring og prøveperiode (scripts/simuler-prognose.js). Simulert, ikke målt i et ekte hus.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const { kjor, lagLast, INNKJORING_DOGN } = require('../scripts/simuler-prognose');
const kal = require('../lib/kalender');

test('prognosen for resten av timen treffer bedre enn «som nå» og «bare mønsteret»', () => {
  for (const fro of [7, 21]) {
    const r = kjor(42, fro);
    assert.equal(r.app.n, (42 - INNKJORING_DOGN) * 1440, 'hele prøveperioden er med, og innkjøringen er ikke');
    assert.ok(r.app.rmse < 0.9 * r.somNaa.rmse, `frø ${fro}: RMSE ${r.app.rmse} mot «som nå» ${r.somNaa.rmse}`);
    assert.ok(r.app.rmse < 0.9 * r.monster.rmse, `frø ${fro}: RMSE ${r.app.rmse} mot «mønster» ${r.monster.rmse}`);
    assert.ok(r.app.mae < r.somNaa.mae && r.app.mae < r.monster.mae, `frø ${fro}: MAE`);
    // Reserven skal dekke de fleste bommene, uten å være større enn nødvendig
    assert.ok(r.app.over < r.somNaa.over && r.app.over < 8, `frø ${fro}: ${r.app.over} % over reserven`);
    assert.ok(r.app.reserve < 0.6, `frø ${fro}: reserve ${r.app.reserve} kW`);
    assert.ok(Math.abs(r.app.skjevhet) < 0.05, `frø ${fro}: skjevhet ${r.app.skjevhet}`);
    // Jo mindre som er igjen av timen, jo mindre er det å bomme på
    assert.ok(r.igjen['1–15 min'] < r.igjen['46–60 min'], `frø ${fro}: feilen krymper mot timeslutt`);
  }
});

test('den syntetiske lasten er den samme hver gang, og ser ut som et hus', () => {
  const start = kal.osloTilUtc(2026, 11, 2, 0, 0);
  const a = lagLast(14, 7, start);
  const b = lagLast(14, 7, start);
  assert.deepEqual(Array.from(a.slice(0, 500)), Array.from(b.slice(0, 500)));
  const snitt = a.reduce((s, v) => s + v, 0) / a.length;
  assert.ok(snitt > 0.4 && snitt < 1.2, `snittlast ${snitt} kW`);
  assert.ok(Math.max(...a) > 3 && Math.max(...a) < 12, `høyeste minutt ${Math.max(...a)} kW`);
  assert.ok(Math.min(...a) > 0.1, 'grunnlasten er aldri null');
});
