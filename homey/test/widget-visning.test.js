'use strict';

/**
 * Widgetene: det de får fra appen (api.js), og det de viser (public/index.html).
 *
 * Skriptet i hver widget kjøres her mot et lite etterlignet dokument, uten nettleser. Det prøver
 * oppførselen, ikke utseendet: at «pris nå» er det samme tallet i alle widgetene som viser det,
 * at effektmåleren har berederen med, at en feilmelding forsvinner når neste henting går bra,
 * og at høyden følger innholdet så ingenting kuttes når huset har mange rom.
 */

const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const ROT = path.join(__dirname, '..', 'widgets');
const WIDGETER = ['aktivitet', 'effekt', 'effektmaaler', 'elbil', 'energi', 'forbruk', 'hus', 'oversikt', 'rom', 'strompris'];
const TIME = 3600000;
const NAA = Date.UTC(2026, 11, 18, 10, 20);       // fredag 18. desember 2026 kl. 11:20 norsk tid
const TIMESTART = NAA - (NAA % TIME);

// ---------------------------------------------------------------------------
//  En app med et hus på åtte rom, bereder og elbil
// ---------------------------------------------------------------------------
function lagHomey(valg = {}) {
  const v = { timepris: 1.5234, strompris: 1.4987, total: 1.7969, bereder: { status: 'Varmer', effekt_w: 2000 }, rom: 8, ...valg };
  const midnatt = TIMESTART - 11 * TIME;
  const idag = Array.from({ length: 24 }, (_, n) => ({ start: midnatt + n * TIME, pris: 1 + n / 100, nivaa: 'normal' }));
  idag[11].pris = v.timepris;
  const navn = ['Stue', 'Bad', 'Kjøkken', 'Soverom', 'Gang', 'Kontor', 'Barnerom', 'Vaskerom'].slice(0, v.rom);
  const soner = navn.map((n, i) => ({
    key: n.toLowerCase(), navn: n, temp: 20.5 - i / 5, settpunkt: 21, settpunkt_naa: 21, effekt_w: i % 2 ? 0 : 600,
    handling: i % 3 === 2 ? 'senket' : 'normal', forklaring: i % 3 === 2 ? 'Senket 1.5 °C — timen har 3.11 kWh igjen av 4.70' : 'Dag', grunn: 'Dag',
  }));
  const app = {
    prisdag: () => ({ nivaa: 'normal', idag, imorgen: [] }),
    status: () => ({
      effekt_w: 4900,
      pris: { total: v.total, strompris: v.strompris, nivaa: 'normal' },
      nettleie: { tariff: 'dag', kapasitetstrinn: '2-5 kW', kapasitetsledd: 250, snitt_topp_kw: 4.18, margin_kw: 0.82, neste_trinn_pris: 420, kapasitetsvarsel: false, topper: [{ dato: '2026-12-18', time: 8, kw: 4.18, start: false }] },
      maaned: { kwh: 12.1, kostnad_kr: 159, estimert_kr: 282 },
      idag: { kwh: 12.1, kostnad_kr: 22 },
      time: { kwh: 1.59 },
      forrige_maaned: null,
    }),
    dagslogg: [{ dato: '2026-12-17', kwh: 41.2, kr: 61 }, { dato: '2026-12-18', kwh: 12.1, kr: 22 }],
    motor: { bilde: v.rom === 0 ? null : {
      status: 'gul', forklaring: 'Kjøkken, Kontor er senket — timen ligger an til 3.4 kWh av 4.7.', skygge: false,
      budsjett: { forbrukt: 1.59, grense: 4.7, tillatt_kw: 4.7, minutter_igjen: 40, grense_grunn: 'holder kapasitetstrinnet' },
      forventet_time_kwh: 3.4, soner, styrt_w: 2400, uregulert_kw: 0.5, lading_kw: 0, ute: -5.5, reservasjoner: [],
      logg: [{ tid: new Date(NAA - 20 * 60000).toISOString(), tekst: 'Kjøkken senket 1.5 °C' }],
    } },
    hus: {
      bilde: {
        modus: 'Hjemme', hjemkomst_kl: null, personer: [{ navn: 'Kari', hjemme: true }, { navn: 'Ola', hjemme: false }],
        bereder: v.bereder,
        lading: { handling: 'vent', forklaring: 'Ingen ledig effekt (0.0 kW) — 1.4 kW trengs for laveste trinn.', soc: 55, maalt_kw: 0, kw: 0, min_soc: 40, forrang: false, modus: null },
      },
      innstillinger: () => ({ lading: { stoppVed: 80 } }),
    },
  };
  return { app };
}

/** Det widgetens API svarer for dette huset. */
async function svar(widget, homey) {
  const api = require(path.join(ROT, widget, 'api.js'));
  const compose = JSON.parse(fs.readFileSync(path.join(ROT, widget, 'widget.compose.json'), 'utf8'));
  const [navn] = Object.entries(compose.api).find(([, r]) => r.method === 'GET' && r.path === '/');
  return JSON.parse(JSON.stringify(await api[navn]({ homey, body: {}, query: {}, params: {} })));
}

// ---------------------------------------------------------------------------
//  Et etterlignet dokument: akkurat det widgetene bruker
// ---------------------------------------------------------------------------
function lagElement(tag) {
  return {
    tagName: String(tag).toUpperCase(), id: '', className: '', title: '', style: {}, attributter: {}, children: [], egenTekst: '', bunn: 0,
    get textContent() { return this.egenTekst + this.children.map((c) => c.textContent).join(''); },
    set textContent(t) { this.egenTekst = String(t); this.children = []; },
    get innerHTML() { return this.textContent; },
    set innerHTML(t) { this.egenTekst = String(t); this.children = []; },
    get firstChild() { return this.children[0] || null; },
    appendChild(barn) { this.children.push(barn); return barn; },
    setAttribute(n, verdi) { this.attributter[n] = String(verdi); },
    getAttribute(n) { return this.attributter[n] ?? null; },
    insertRow() { return this.appendChild(lagElement('tr')); },
    insertCell() { return this.appendChild(lagElement('td')); },
    getBoundingClientRect() { return { top: 0, left: 0, right: 0, width: 0, height: this.bunn, bottom: this.bunn }; },
  };
}

/** Les <body> i en widget til et tre av etterlignede elementer. Skript og stil hoppes over. */
function lesBody(html) {
  const body = lagElement('body');
  const start = html.indexOf('<body');
  const kilde = html.slice(html.indexOf('>', start) + 1, html.indexOf('</body>')).replace(/<script[\s\S]*?<\/script>/g, '');
  const stabel = [body];
  const TOMME = new Set(['path', 'br', 'img', 'input', 'meta', 'link']);
  for (const m of kilde.matchAll(/<(\/?)([a-zA-Z0-9]+)((?:"[^"]*"|'[^']*'|[^>"'])*)>|([^<]+)/g)) {
    const [, slutt, tag, attr, tekst] = m;
    const topp = stabel[stabel.length - 1];
    if (tekst !== undefined) { if (tekst.trim()) topp.appendChild(Object.assign(lagElement('#text'), { egenTekst: tekst.replace(/\s+/g, ' ') })); continue; }
    if (slutt) { stabel.pop(); continue; }
    const e = topp.appendChild(lagElement(tag));
    for (const a of attr.matchAll(/([a-zA-Z-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) {
      const verdi = a[2] ?? a[3];
      if (a[1] === 'id') e.id = verdi; else if (a[1] === 'class') e.className = verdi;
      else if (a[1] === 'style') for (const del of verdi.split(';')) { const [k, w] = del.split(':'); if (w) e.style[k.trim()] = w.trim(); }
      else e.attributter[a[1]] = verdi;
    }
    if (!TOMME.has(tag) && !/\/\s*$/.test(attr)) stabel.push(e);
  }
  assert.equal(stabel.length, 1, 'alle elementer i <body> er lukket');
  return body;
}

const finn = (rot, test2) => { if (test2(rot)) return rot; for (const b of rot.children) { const t = finn(b, test2); if (t) return t; } return null; };

/**
 * Last en widget og start den slik Homey gjør. `api` er køen av svar: en funksjon per henting,
 * som gir et løfte. Returnerer dokumentet, og det widgeten har bedt Homey om.
 */
async function start(widget, api, { setHeight = true } = {}) {
  const html = fs.readFileSync(path.join(ROT, widget, 'public', 'index.html'), 'utf8');
  const compose = JSON.parse(fs.readFileSync(path.join(ROT, widget, 'widget.compose.json'), 'utf8'));
  const body = lesBody(html);
  const w = { widget, compose, body, klar: [], hoyder: [], intervaller: [], kall: 0 };
  const document = {
    body,
    documentElement: { get scrollHeight() { return compose.height; } },
    getElementById: (id) => finn(body, (e) => e.id === id),
    createElement: (tag) => lagElement(tag),
  };
  const kontekst = vm.createContext({
    document, console,
    window: { scrollY: 0, innerHeight: compose.height },
    getComputedStyle: () => ({ paddingBottom: '0px', display: 'block' }),
    setInterval: (f) => { w.intervaller.push(f); return w.intervaller.length; },
    setTimeout: (f) => { setImmediate(f); return 0; },
    Date: globalThis.Date,
  });
  vm.runInContext(/<script type="text\/javascript">([\s\S]*?)<\/script>/.exec(html)[1], kontekst, { filename: `widgets/${widget}/public/index.html` });
  const Homey = {
    api: (metode, sti) => { assert.deepEqual([metode, sti], ['GET', '/']); w.kall += 1; return api.shift()(); },
    ready: (o) => { w.klar.push(JSON.parse(JSON.stringify(o ?? null))); },      // objektet kommer fra en annen kontekst: kopieres før det sammenlignes
  };
  if (setHeight) Homey.setHeight = (h) => { w.hoyder.push(h); };
  w.vent = async () => { for (let n = 0; n < 5; n++) await new Promise((r) => setImmediate(r)); };
  w.tekst = () => body.textContent.replace(/\s+/g, ' ').trim();
  w.el = (id) => document.getElementById(id);
  w.hentIgjen = async () => { assert.equal(w.intervaller.length, 1, 'widgeten henter på nytt med én tidtaker'); w.intervaller[0](); await w.vent(); };
  kontekst.onHomeyReady(Homey);
  await w.vent();
  return w;
}

const klokka = (t) => t.mock.timers.enable({ apis: ['Date'], now: NAA });

// ---------------------------------------------------------------------------
//  Pris nå
// ---------------------------------------------------------------------------
test('strømpris, huset og oversikt får samme pris nå: det én kWh til koster denne timen', async (t) => {
  klokka(t);
  const homey = lagHomey();
  const pris = { strompris: (await svar('strompris', homey)).total, hus: (await svar('hus', homey)).pris, oversikt: (await svar('oversikt', homey)).pris };
  assert.deepEqual(pris, { strompris: 1.5234, hus: 1.5234, oversikt: 1.5234 });
});

test('uten spotpris for timen brukes prisen appen regner nå, uten fastleddet — i alle tre', async (t) => {
  klokka(t);
  const homey = lagHomey({ timepris: null });
  const pris = { strompris: (await svar('strompris', homey)).total, hus: (await svar('hus', homey)).pris, oversikt: (await svar('oversikt', homey)).pris };
  assert.deepEqual(pris, { strompris: 1.4987, hus: 1.4987, oversikt: 1.4987 });
  const uten = lagHomey({ timepris: null, strompris: null, total: null });
  assert.deepEqual([(await svar('strompris', uten)).total, (await svar('hus', uten)).pris, (await svar('oversikt', uten)).pris], [null, null, null]);
});

test('de tre widgetene viser prisen med samme siffer og sier hva den er', async (t) => {
  klokka(t);
  const homey = lagHomey();
  const vist = {};
  for (const widget of ['strompris', 'hus', 'oversikt']) {
    const data = await svar(widget, homey);
    const w = await start(widget, [async () => data]);
    vist[widget] = w.tekst();
    assert.match(w.tekst(), /med nettleie/, `${widget}: det står hva prisen inneholder`);
    assert.doesNotMatch(w.tekst(), /1[.,]80|1[.,]79/, `${widget}: prisen med fastleddet vises ikke`);
  }
  assert.match(vist.strompris, /1,52 ?kr\/kWh nå, med nettleie/);
  assert.match(vist.oversikt, /1,52 ?kr\/kWh nå, med nettleie/);
  assert.match(vist.hus, /Strømpris med nettleie ?1,52 kr\/kWh · normalt/);
});

test('oversikten skriver tall med komma, som de andre widgetene', async (t) => {
  klokka(t);
  const w = await start('oversikt', [async () => svar('oversikt', lagHomey())]);
  assert.match(w.tekst(), /3,4 \/ 4,7 ?kWh denne timen/);
  assert.match(w.tekst(), /Stue ?20,5 → 21,0 °C/);
  assert.doesNotMatch(w.tekst().replace('timen ligger an til 3.4 kWh av 4.7.', ''), /\d\.\d/, 'ingen tall med punktum i det widgeten selv skriver');
});

// ---------------------------------------------------------------------------
//  Effektmåleren
// ---------------------------------------------------------------------------
test('effektmåleren har berederen med, så delene går opp i det huset trekker', async (t) => {
  klokka(t);
  const d = await svar('effektmaaler', lagHomey());
  assert.equal(d.bereder_kw, 2);
  assert.equal(Math.round((d.varme_kw + d.bereder_kw + d.ovrig_kw + d.bil_kw) * 100) / 100, d.effekt_kw);
  const w = await start('effektmaaler', [async () => d]);
  assert.match(w.tekst(), /2,4 kW ?varme ?2,0 kW ?bereder ?0,5 kW ?øvrig ?0,0 kW ?elbil/);
  assert.notEqual(w.el('berederboks').style.display, 'none');
});

test('effektmåleren uten bereder, eller med en bereder uten effektmåling, viser tre deler som før', async (t) => {
  klokka(t);
  for (const bereder of [null, { status: 'På', effekt_w: null }]) {
    const d = await svar('effektmaaler', lagHomey({ bereder }));
    assert.equal(d.bereder_kw, null);
    const w = await start('effektmaaler', [async () => d]);
    assert.equal(w.el('berederboks').style.display, 'none');
    assert.match(w.tekst(), /2,4 kW ?varme/);
  }
});

// ---------------------------------------------------------------------------
//  Feil som går over, og høyden
// ---------------------------------------------------------------------------
for (const widget of WIDGETER) {
  test(`${widget}: «Feil: …» forsvinner når neste henting går bra`, async (t) => {
    klokka(t);
    const data = await svar(widget, lagHomey());
    const w = await start(widget, [async () => { throw new Error('Tidsavbrudd'); }, async () => data, async () => { throw new Error('Homey svarer ikke'); }, async () => data]);
    assert.match(w.tekst(), /Feil: Tidsavbrudd/);
    await w.hentIgjen();
    assert.doesNotMatch(w.tekst(), /Feil:/, 'feilen står ikke igjen');
    await w.hentIgjen();
    assert.match(w.tekst(), /Feil: Homey svarer ikke/, 'en ny feil vises');
    await w.hentIgjen();
    assert.doesNotMatch(w.tekst(), /Feil:/);
    assert.equal(w.kall, 4);
  });

  test(`${widget}: høyden følger innholdet, og blir aldri lavere enn den som er oppgitt`, async (t) => {
    klokka(t);
    const data = await svar(widget, lagHomey());
    const w = await start(widget, [async () => data, async () => data, async () => { throw new Error('Tidsavbrudd'); }]);
    const oppgitt = w.compose.height;
    assert.deepEqual(w.klar, [{ height: oppgitt }], 'widgeten melder seg klar med høyden som er oppgitt');
    assert.deepEqual(w.hoyder, [oppgitt], 'innholdet får plass: høyden står');
    // Mange rom: det nederste elementet ender 66 px under kanten
    const elementer = w.body.children.filter((e) => e.tagName !== '#text');
    elementer[elementer.length - 1].bunn = oppgitt + 66;
    await w.hentIgjen();
    assert.equal(w.hoyder.length, 2);
    assert.ok(w.hoyder[1] >= oppgitt + 66 && w.hoyder[1] <= oppgitt + 66 + 16, `høyden økes til innholdet får plass (${w.hoyder[1]})`);
    // Også når en henting feiler, får det som vises plass
    await w.hentIgjen();
    assert.equal(w.hoyder.length, 3);
    assert.equal(w.hoyder[2], w.hoyder[1]);
  });

  test(`${widget}: tegnes også på en Homey som ikke kan endre høyden`, async (t) => {
    klokka(t);
    const data = await svar(widget, lagHomey());
    const w = await start(widget, [async () => data], { setHeight: false });
    assert.deepEqual(w.klar, [{ height: w.compose.height }]);
    assert.doesNotMatch(w.tekst(), /Feil:|Henter …/);
  });
}

test('et hus uten rom og uten motor tegnes uten feil i alle widgetene', async (t) => {
  klokka(t);
  const homey = lagHomey({ rom: 0, bereder: null });
  homey.app.hus.bilde = null;
  for (const widget of WIDGETER) {
    const w = await start(widget, [async () => svar(widget, homey)]);
    assert.doesNotMatch(w.tekst(), /Feil:|undefined|NaN|null/, `${widget}: ${w.tekst()}`);
  }
});
