'use strict';

const test = require('node:test');
const assert = require('node:assert/strict');
const { Simrom, MIN } = require('./simhus');
const { Rommodeller } = require('../lib/rommodell');
const { regnOm, RADLENGDE } = require('../lib/omregning');

const TIME = 3600000;
const naer = (a, b, slakk, hva = '') => assert.ok(Math.abs(a - b) <= slakk, `${hva} ${a} ≠ ${b} (±${slakk})`);

/** Et simulert rom i `dager` døgn, med historikk. Returnerer {m, h, ms}. */
function hus(sann, dager, valg = {}) {
  const rom = new Simrom(sann, { opplosning: valg.opplosning ?? 0.1 });
  const h = {};
  const m = new Rommodeller({}, null, h);
  let ms = Date.UTC(2026, 10, 1);
  for (let n = 0; n < dager * 1440; n++) {
    ms += MIN;
    if (valg.endring && n === valg.endring.etterDager * 1440) Object.assign(rom.sann, valg.endring.sann);
    const v = Simrom.vaer(ms);
    const time = new Date(ms).getUTCHours();
    const nabo = valg.nabo ? valg.nabo(ms) : null;
    const s = rom.steg(ms, time >= 5 && time < 22 ? 22 : 18, v, false, nabo);
    m.observer('rom', { ms, temp: rom.maalt(), ute: v.ute, u: s.u, vind: v.vind, sol: s.sol, effektKw: s.effektW / 1000, nabo });
  }
  return { m, h, ms };
}

test('vinduene lagres til omregningen, og gamle ryddes bort', () => {
  const { h, ms } = hus({ r: 2.2, k: 0.05 }, 25);
  assert.ok(h.rom.length > 300 && h.rom.length <= 750, `rader: ${h.rom.length}`);
  assert.ok(h.rom.every((r) => r.length === RADLENGDE && r.every(Number.isFinite)));
  assert.ok(ms - h.rom[0][0] <= 14 * 24 * TIME);
  // For lite å regne på: ingenting skjer
  const kort = hus({ r: 2.2, k: 0.05 }, 2);
  assert.equal(kort.m.regnOm('rom', kort.ms), null);
  assert.equal(kort.m.diagnose('rom').omregnet, null);
});

test('omregningen finner rommet og tar bare med leddene som hjelper', () => {
  const vanlig = hus({ r: 2.2, k: 0.05 }, 12);
  const sv = vanlig.m.regnOm('rom', vanlig.ms);
  const m = vanlig.m.modell('rom');
  naer(m.r, 2.2, 0.15, 'r'); naer(m.k, 0.05, 0.006, 'k');
  assert.ok(sv.feil3 < 0.2, `feil3 ${sv.feil3}`);
  assert.ok(!sv.ledd.includes('nabo') && !sv.ledd.includes('sol'), sv.ledd.join());
  assert.equal(m.laert, true);
  // Varme fra naborom: leddet velges og tallet stemmer
  const nabo = hus({ r: 2.2, k: 0.03, kn: 0.12 }, 12, { nabo: (ms) => 21 + 3 * Math.sin((2 * Math.PI * (ms / TIME - 15)) / 24) });
  assert.ok(nabo.m.regnOm('rom', nabo.ms).ledd.includes('nabo'));
  naer(nabo.m.modell('rom').kn, 0.12, 0.03, 'kn');
  naer(nabo.m.modell('rom').k, 0.03, 0.01, 'k');
  // Føler i ovnen og gratisvarme om kvelden
  const foler = hus({ r: 2.2, k: 0.05, foler: 3 }, 12);
  assert.ok(foler.m.regnOm('rom', foler.ms).ledd.includes('foler'));
  naer(foler.m.modell('rom').foler, 3, 0.6, 'føler');
  const kveld = hus({ r: 2.2, k: 0.06, blokk: [0, 0, 0.1, 0.7] }, 12);
  assert.ok(kveld.m.regnOm('rom', kveld.ms).ledd.includes('dogn'));
  naer(kveld.m.modell('rom').blokk[3], 0.7, 0.15, 'kveld');
});

test('et ledd som er valgt bort, læres ikke videre av den løpende læringen', () => {
  const { m, ms } = hus({ r: 2.2, k: 0.05 }, 12);
  m.regnOm('rom', ms);
  assert.equal(m.modell('rom').kn, 0);
  // Et døgn til med en «nabo» som svinger: leddet er av, og forblir null
  const rom = new Simrom({ r: 2.2, k: 0.05 }, { opplosning: 0.1 });
  let t = ms;
  for (let n = 0; n < 1440; n++) {
    t += MIN;
    const v = Simrom.vaer(t);
    const s = rom.steg(t, 22, v);
    m.observer('rom', { ms: t, temp: rom.maalt(), ute: v.ute, u: s.u, vind: v.vind, sol: s.sol, effektKw: s.effektW / 1000, nabo: 25 + 5 * Math.sin(t / TIME) });
  }
  assert.equal(m.modell('rom').kn, 0);
  naer(m.modell('rom').r, 2.2, 0.2, 'r');
});

test('etter en brå endring regnes det bare på vinduene etter den', () => {
  // Etter ti døgn blir rommet dårligere isolert. Den løpende læringen fanger det, men blander
  // tapet inn i gratisvarmen; omregningen på de nye vinduene finner de riktige tallene.
  const { m, ms } = hus({ r: 3.0, k: 0.08 }, 21, { endring: { etterDager: 10, sann: { k: 0.14 } } });
  assert.ok(m.modell('rom').omlaeringer >= 1);
  const foer = m.modell('rom');
  const sv = m.regnOm('rom', ms);
  const etter = m.modell('rom');
  assert.ok(sv && !sv.avvist, JSON.stringify(sv));
  naer(etter.k, 0.14, 0.012, 'k');
  naer(etter.r, 3.0, 0.3, 'r');
  assert.ok(Math.abs(etter.g) < Math.abs(foer.g), `g før ${foer.g}, etter ${etter.g}`);
});

test('sikringen: en omregning som treffer dårligere enn modellen som gjelder, forkastes', () => {
  const { m, h, ms } = hus({ r: 2.2, k: 0.05 }, 12);
  const foer = m.modell('rom');
  // De eldste sju døgnene av historikken er fra et helt annet rom (tregere, tettere)
  const grense = h.rom[Math.floor(h.rom.length * 0.6)][0];
  for (const r of h.rom) if (r[0] < grense) r[2] *= 0.3;
  const sv = m.regnOm('rom', ms);
  assert.equal(sv.avvist, true, JSON.stringify(sv));
  naer(m.modell('rom').r, foer.r, 1e-9);
  assert.equal(m.diagnose('rom').omregnet.avvist, true);
});

test('for lite eller ødelagt historikk gir ingen omregning', () => {
  const rammer = { start: [2.8, 0.8, 0, 0, 0, 0, 0, 3, 0, 0, 0, 0, 0], p0: new Array(13).fill(1), nedre: new Array(13).fill(-10), ovre: new Array(13).fill(10), kandidater: 3 };
  assert.equal(regnOm([], rammer, 0), null);
  assert.equal(regnOm(null, rammer, 0), null);
  assert.equal(regnOm(Array.from({ length: 200 }, (_, n) => [n, 'x']), rammer, 0), null);
});
