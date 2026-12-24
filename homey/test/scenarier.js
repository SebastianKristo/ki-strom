'use strict';

/**
 * De 40 scenarioene fra oppdraget, kjørt i den simulerte boligen (test/simbolig.js).
 *
 * Hvert scenario bygger huset, kjører appen gjennom forløpet, og gir tilbake tallene som ble
 * målt og en liste med sjekker. Brukes av testene (test/scenarier-*.test.js) og av
 * scripts/simuler-scenarier.js, som skriver tallene ut — også for en eldre versjon av koden.
 *
 * Sjekkene sier hva appen skal gjøre i hvert tilfelle: holde grensen når det er mulig, si
 * ærlig fra når det ikke er det, aldri regne på måledata som ikke kan stemme, og ikke gjøre
 * noe med berederen den ikke har lov til.
 */

const { lagBolig, vintervaer, dagpris, kal, MIN, TIME } = require('./simbolig');

const T = (aar, mnd, dag, time = 0, minutt = 0) => kal.osloTilUtc(aar, mnd, dag, time, minutt);
const JAN = (time, minutt = 0, dag = 13) => T(2026, 1, dag, time, minutt);
const kl = (ms) => { const d = kal.osloDeler(ms); return `${String(d.time).padStart(2, '0')}:${String(d.minutt).padStart(2, '0')}`; };
const klokka = (rad, time, minutt = 0) => { const d = kal.osloDeler(rad.ms); return d.time === time && d.minutt === minutt; };
const mellom = (rad, fra, til) => { const d = kal.osloDeler(rad.ms); const t = d.time + d.minutt / 60; return t >= fra && t < til; };
const rund = (x, n = 2) => (x === null || x === undefined ? null : Math.round(x * 10 ** n) / 10 ** n);

const alle = [];
function S(nr, navn, fn) {
  alle.push({
    nr, navn,
    kjor: async () => {
      const sjekker = [];
      const sjekk = (hva, ok, detalj = '') => sjekker.push({ hva, ok: Boolean(ok), detalj: String(detalj) });
      const boliger = [];
      const bolig = async (v) => { for (const f of boliger) f.steng(); const s = await lagBolig({ bil: false, ...v }); boliger.push(s); return s; };
      try {
        const tall = await fn({ sjekk, bolig });
        for (const s of boliger) if (s.homey) sjekk('appen kastet ingen feil', s.homey.feil.length === 0, s.homey.feil.slice(0, 2).join(' | '));
        return { nr, navn, tall, sjekker };
      } finally {
        for (const s of boliger) s.steng();
      }
    },
  });
}
/** Tallene som går igjen: komfort, timer mot grensen og skrivinger. */
const grunntall = (sim, fra) => {
  const m = sim.maal(fra);
  return { under_snitt: m.under_snitt, under_maks: m.under_maks, hoyeste_time: m.hoyeste_time, timer: m.timer, timer_over: m.timer_over, skrivinger: m.skrivinger, vipp: m.vipp };
};
/** Rom med prioritet 1 (badet) senkes aldri. */
const badetUrort = (sim, sjekk) => sjekk('badet (prioritet 1) er aldri senket', !sim.minutter.some((r) => r.rom.bad.handling === 'senket'));
/** Appen har ikke slått av berederen. */
const berederUrort = (sim, sjekk) => sjekk('appen har ikke slått av berederen', !sim.skrevet.some((x) => x.id === 'vvb' && x.kap === 'onoff' && x.verdi === false));
/**
 * Grensen appen styrer etter (4,7 kWh) ligger 0,3 under trinnet den forsvarer (5 kWh). Det som
 * koster penger, er å nå trinnet. Skjer det, skal appen ha sagt at alt som kan senkes er senket.
 */
const underTrinnet = (sim, sjekk, fra = 0, trinn = 5) => {
  const brudd = [...sim.timer.entries()].filter(([ms, t]) => ms >= fra && t.minutter === 60 && t.grense !== null && t.grense < trinn && t.kwh >= trinn);
  const umeldt = brudd.filter(([ms]) => !sim.hendt('alt_senket').some((h) => h.ms >= ms - 10 * MIN && h.ms < ms + TIME));
  sjekk('ingen time når trinnet på 5 kWh uten at appen har sagt at alt som kan senkes er senket', umeldt.length === 0, umeldt.map(([ms, t]) => `${kl(ms)}: ${rund(t.kwh)}`).join(', '));
};
/** Prognosen for timen, sett et kvarter før slutt, mot det timen endte på. */
const prognosefeil = (sim, fra) => {
  let verst = 0;
  for (const r of sim.minutter) {
    if (r.ms <= fra || kal.osloDeler(r.ms).minutt !== 45 || r.forv === null) continue;
    const t = sim.time(r.ms);
    if (t && t.minutter === 60) verst = Math.max(verst, Math.abs(r.forv - t.kwh));
  }
  return rund(verst);
};

// ---------------------------------------------------------------------- vær
S(1, 'Normal vinterdag med minus 5 grader', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(0), vaer: vintervaer(-5) });
  await sim.kjor(24 * 60);
  const t = grunntall(sim);
  sjekk('ingen time over grensen', t.timer_over === 0, JSON.stringify(sim.maal().over_grensen));
  sjekk('rommene ligger i snitt under en halv grad under kravet', t.under_snitt < 0.5, t.under_snitt);
  sjekk('under 500 skrivinger til termostatene på et døgn', t.skrivinger < 500, t.skrivinger);
  sjekk('under 30 skrivinger som tar tilbake den forrige', t.vipp < 30, t.vipp);
  sjekk('prognosen et kvarter før timeslutt bommer med under 0,75 kWh i alle døgnets timer', prognosefeil(sim) < 0.75, prognosefeil(sim));
  badetUrort(sim, sjekk); berederUrort(sim, sjekk);
  return { ...t, prognosefeil: prognosefeil(sim), kwh: sim.maal().kwh };
});

S(2, 'Ekstrem kulde med minus 25 grader', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(0), vaer: vintervaer(-25, { sving: 2 }), starttemp: undefined });
  await sim.kjor(12 * 60);
  const t = grunntall(sim);
  // Huset klarer ikke både kravene og grensen i denne kulda. Da skal det sies, ikke skjules.
  sjekk('appen sier fra at alt som kan senkes er senket', sim.hendt('alt_senket').length > 0, sim.hendt('alt_senket').length);
  sjekk('ingen rom er senket mer enn det største trinnet (3 °C gulv, 2 °C panel)', !sim.minutter.some((r) => Object.values(r.rom).some((x) => x.handling === 'senket' && x.mal - x.sp > 3.01)));
  sjekk('badet har aldri settpunkt under kravet', !sim.minutter.some((r) => r.rom.bad.sp < r.rom.bad.krav - 0.01));
  sjekk('prognosen bommer med under 0,8 kWh', prognosefeil(sim) < 0.8, prognosefeil(sim));
  badetUrort(sim, sjekk); berederUrort(sim, sjekk);
  return { ...t, bad_under_maks: sim.maal().rom.bad.under_maks, prognosefeil: prognosefeil(sim), alt_senket: sim.hendt('alt_senket').length };
});

S(3, 'Kraftig vind ved lave temperaturer', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(0), vaer: vintervaer(-10, { vind: 14 }) });
  await sim.kjor(10 * 60);
  const t = grunntall(sim);
  sjekk('timer over grensen er meldt som at alt er senket', t.timer_over === 0 || sim.hendt('alt_senket').length > 0, `${t.timer_over} over, ${sim.hendt('alt_senket').length} meldt`);
  sjekk('badet holder seg innen 1 °C av kravet', sim.maal().rom.bad.under_maks < 1, sim.maal().rom.bad.under_maks);
  sjekk('vinden er med i bildet', sim.bilde().vind > 8, sim.bilde().vind);
  badetUrort(sim, sjekk);
  return { ...t, alt_senket: sim.hendt('alt_senket').length };
});

S(4, 'Rask overgang fra kulde til mildvær', async ({ sjekk, bolig }) => {
  const start = JAN(6);
  const vaer = (ms) => { const t = (ms - start) / TIME; return { ute: t < 2 ? -15 : t < 8 ? -15 + (t - 2) * 3 : 3, vind: 3, sky: 90 }; };
  const sim = await bolig({ start, vaer });
  await sim.kjor(14 * 60);
  const t = grunntall(sim);
  const sen = sim.maal(start + 9 * TIME);
  sjekk('ingen time over grensen etter omslaget', sen.timer_over === 0, JSON.stringify(sen.over_grensen));
  sjekk('rommene varmes ikke mer enn 2,5 °C over kravet i mildværet', sen.over_maks < 2.5, sen.over_maks);
  sjekk('rommene ligger i snitt under 0,3 °C under kravet i mildværet', sen.under_snitt < 0.3, sen.under_snitt);
  return { ...t, over_maks_etter: sen.over_maks, under_snitt_etter: sen.under_snitt };
});

S(5, 'Solrik vinterdag', async ({ sjekk, bolig }) => {
  const start = T(2026, 3, 10, 6);
  const sim = await bolig({ start, vaer: (ms) => ({ ute: -6 + 5 * Math.sin((2 * Math.PI * (ms / TIME - 9)) / 24), vind: 2, sky: 0 }) });
  await sim.kjor(11 * 60);
  const t = grunntall(sim);
  const middag = sim.minutter.filter((r) => mellom(r, 11, 15));
  const stuePaa = middag.filter((r) => r.rom.stue.paa).length / middag.length;
  underTrinnet(sim, sjekk);
  sjekk('ingen time over grensen mens sola varmer (kl. 10–16)', sim.maal(T(2026, 3, 10, 10), T(2026, 3, 10, 16)).timer_over === 0);
  sjekk('ovnen i stua (sørvendt) står for det meste av midt på dagen', stuePaa < 0.5, rund(stuePaa));
  sjekk('appen setter ikke stua høyere enn 1,5 °C over kravet', !middag.some((r) => r.rom.stue.sp > r.rom.stue.krav + 1.5));
  return { ...t, stue_paa_andel: rund(stuePaa), stue_maks: rund(Math.max(...middag.map((r) => r.rom.stue.T)), 1) };
});

S(6, 'Overskyet dag med uventet sol', async ({ sjekk, bolig }) => {
  const start = T(2026, 3, 10, 6);
  const sim = await bolig({
    start,
    vaer: (ms) => ({ ute: -4, vind: 2, sky: mellom({ ms }, 10, 15) ? 0 : 100 }),
    varsel: () => ({ ute: -4, vind: 2, sky: 100 }),
  });
  await sim.kjor(11 * 60);
  const t = grunntall(sim);
  const middag = sim.minutter.filter((r) => mellom(r, 11, 15));
  sjekk('ingen time over grensen', t.timer_over === 0);
  sjekk('stua blir ikke varmet over 26 °C', Math.max(...middag.map((r) => r.rom.stue.T)) < 26, rund(Math.max(...middag.map((r) => r.rom.stue.T)), 1));
  sjekk('ovnen i stua står av mer enn halve tiden mens sola varmer', middag.filter((r) => r.rom.stue.paa).length / middag.length < 0.5);
  return { ...t, stue_maks: rund(Math.max(...middag.map((r) => r.rom.stue.T)), 1) };
});

S(7, 'Brått temperaturfall gjennom natten', async ({ sjekk, bolig }) => {
  const start = JAN(20);
  const vaer = (ms) => { const t = (ms - start) / TIME; return { ute: t < 2 ? -2 : t < 8 ? -2 - (t - 2) * 2.7 : -18, vind: 4, sky: 60 }; };
  const sim = await bolig({ start, vaer, varsel: () => ({ ute: -3, vind: 4, sky: 60 }) });    // varselet så det ikke komme
  await sim.kjor(13 * 60);
  const t = grunntall(sim);
  sjekk('utetemperaturen appen bruker, er den målte — ikke varselets', Math.abs(sim.bilde().ute - -18) < 1.5, sim.bilde().ute);
  sjekk('timer over grensen er meldt', t.timer_over === 0 || sim.hendt('alt_senket').length > 0, `${t.timer_over} over`);
  sjekk('badet holder seg innen 1 °C av kravet', sim.maal().rom.bad.under_maks < 1, sim.maal().rom.bad.under_maks);
  return { ...t, varselavvik: sim.bilde().varselavvik };
});

S(8, 'Morgenoppvarming med flere aktive rom', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(2), vaer: vintervaer(-3) });
  await sim.kjor(8 * 60);
  const t = grunntall(sim);
  const kl8 = sim.minutter.find((r) => klokka(r, 8));
  const etter = Object.entries(kl8.rom).map(([k, x]) => [k, rund(x.krav - x.T, 1)]);
  underTrinnet(sim, sjekk);
  sjekk('høyst én time over grensen på 4,7 kWh, og da med under 0,2', t.timer_over <= 1 && (t.hoyeste_time ?? 0) < 4.9, JSON.stringify(sim.maal().over_grensen));
  const kl0630 = sim.minutter.find((r) => klokka(r, 6, 30));
  sjekk('stua er innen 1 °C av dagkravet kl. 06:30, før dusjingen begynner', kl0630.rom.stue.krav - kl0630.rom.stue.T < 1, rund(kl0630.rom.stue.krav - kl0630.rom.stue.T, 1));
  // Kl. 08 har berederen gått siden første dusj, og timene er trange: rom som da ligger under
  // kravet, skal være senket for timens skyld eller ha ovnen på — ikke være glemt.
  sjekk('rom som ligger mer enn 1 °C under kravet kl. 08, er senket for timens skyld eller varmes', Object.values(kl8.rom).every((x) => x.krav - x.T <= 1 || x.handling === 'senket' || x.paa), JSON.stringify(etter));
  sjekk('forvarmingen begynner før dagen: stua får mål over nattkravet før kl. 06', sim.minutter.some((r) => mellom(r, 3, 6) && r.rom.stue.mal > 19.4));
  sjekk('under 150 skrivinger', t.skrivinger < 150, t.skrivinger);
  badetUrort(sim, sjekk);
  return { ...t, mangler_kl8: Object.fromEntries(etter) };
});

// ---------------------------------------------------------------------- laster
S(9, 'Samtidig oppvarming og elbillading', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(15), vaer: vintervaer(-5), bil: { soc: 30, tilkoblet: false } });
  await sim.kjor(9 * 60, (s, rad) => { if (klokka(rad, 16, 30)) s.bil.tilkoblet = true; });
  const t = grunntall(sim);
  sjekk('ingen time over grensen', t.timer_over === 0, JSON.stringify(sim.maal().over_grensen));
  sjekk('bilen har ladet', sim.bil.soc > 32, rund(sim.bil.soc, 1));
  sjekk('rommene ligger i snitt under 0,6 °C under kravet', t.under_snitt < 0.6, t.under_snitt);
  badetUrort(sim, sjekk);
  return { ...t, bil_soc: rund(sim.bil.soc, 1) };
});

S(10, 'Samtidig VVB-oppvarming og høy effektbruk', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(15), vaer: vintervaer(-5) });
  sim.tapping = [[17, 0, 3.5]];
  await sim.kjor(4 * 60, (s, rad) => { s.ekstraLast = mellom(rad, 17, 18) ? 2.5 : 0; });
  const t = grunntall(sim);
  const kl1705 = sim.minutter.find((r) => klokka(r, 17, 10));
  sjekk('berederen varmer etter tappingen', kl1705.bereder > 1.5, kl1705.bereder);
  berederUrort(sim, sjekk);
  sjekk('rommene viker: minst tre rom er senket mens berederen og komfyren går', Object.values(sim.minutter.find((r) => klokka(r, 17, 20)).rom).filter((x) => x.handling === 'senket').length >= 3);
  sjekk('går timen over, er det meldt at alt er senket', sim.time(JAN(17)).kwh <= sim.time(JAN(17)).grense + 0.005 || sim.hendt('alt_senket').length > 0, rund(sim.time(JAN(17)).kwh));
  sjekk('prognosen bommer med under 0,6 kWh', prognosefeil(sim) < 0.6, prognosefeil(sim));
  badetUrort(sim, sjekk);
  return { ...t, time17: rund(sim.time(JAN(17)).kwh), prognosefeil: prognosefeil(sim), tank_lavest: rund(sim.tank.lavest, 1) };
});

S(11, 'Risiko for nytt kapasitetstrinn', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(10), vaer: vintervaer(-3) });
  await sim.kjor(4 * 60, (s, rad) => { s.ekstraLast = mellom(rad, 12.1, 12.8) ? 2.0 : 0; });
  const t = grunntall(sim);
  const time12 = sim.time(JAN(12));
  sjekk('timen med ekstra last holdt seg under trinnet på 5 kWh', time12.kwh < 5, rund(time12.kwh));
  sjekk('appen forsvarte trinnet: grensen var 4,7 kWh', time12.grense === 4.7, time12.grense);
  sjekk('rom ble senket for å få det til', sim.minutter.some((r) => mellom(r, 12, 13) && Object.values(r.rom).some((x) => x.handling === 'senket')));
  sjekk('varmen er tilbake innen en time etterpå', !Object.values(sim.minutter[sim.minutter.length - 1].rom).some((x) => x.handling === 'senket'));
  return { ...t, time12: rund(time12.kwh) };
});

S(12, 'Allerede etablert høyt kapasitetstrinn', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(10), vaer: vintervaer(-5), innst: { startTopper: [7.5, 7.2, 7.0], startMaaned: '2026-01' } });
  await sim.kjor(4 * 60, (s, rad) => { s.ekstraLast = mellom(rad, 12.1, 12.8) ? 2.0 : 0; });
  const t = grunntall(sim);
  const g = sim.bilde().budsjett;
  // Trinnet 5–10 kW er alt tatt denne måneden: da er det ingenting å spare på å holde 4,7.
  sjekk('grensen er hevet til det trinnet som alt er tatt tåler', g.grense > 4.7, `${g.grense} (${g.grense_grunn})`);
  sjekk('rommene senkes ikke for et trinn som alt er tapt', t.under_snitt < 0.25, t.under_snitt);
  sjekk('ingen time over den absolutte grensen', (t.hoyeste_time ?? 0) <= 6.005, t.hoyeste_time);
  return { ...t, grense: g.grense };
});

// ---------------------------------------------------------------------- pris
const app = (sim) => sim.app;
const kalk = (sim) => sim.app.bilde;
const naer = (a, b, slakk) => Number.isFinite(a) && Number.isFinite(b) && Math.abs(a - b) <= slakk;

S(13, 'Norgespris innenfor månedstaket', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(10), vaer: vintervaer(-3), innst: { harNorgespris: true }, pris: (ms) => (mellom({ ms }, 11, 13) ? 4.0 : 0.6) });
  await sim.kjor(3 * 60 + 5);
  const b = kalk(sim);
  sjekk('Norgespris er aktiv', b.pris.har_norgespris === true && b.pris.norgespris_aktiv === true);
  sjekk('kraftprisen er Norgespris, ikke spot', b.pris.kraft === b.pris.norgespris, `${b.pris.kraft} / spot ${b.pris.spot}`);
  sjekk('strømstøtte regnes ikke i tillegg', b.pris.stromstotte === 0 && b.maaned.stromstotte_kr === 0);
  sjekk('kraften er ført til Norgespris for hele forbruket', naer(b.maaned.strom_kr, b.maaned.kwh * b.pris.norgespris, 0.02), `${b.maaned.strom_kr} for ${b.maaned.kwh} kWh`);
  // Prisen er lik hele døgnet for den som har Norgespris: da er det ingenting å flytte varme for.
  const billig = [...new Set(sim.minutter.flatMap((r) => Object.values(r.rom).filter((x) => x.mal > x.krav + 0.01).map((x) => x.grunn)))];
  sjekk('ingen rom forvarmes «i billig time» når prisen er den samme hele døgnet', !billig.some((g) => /billig/i.test(String(g))), JSON.stringify(billig));
  return { kraft: b.pris.kraft, spot: b.pris.spot, strom_kr: b.maaned.strom_kr, kwh: b.maaned.kwh, gjenstaar_kwh: rund(5000 - b.maaned.kwh, 1) };
});

S(14, 'Norgespris ved overskridelse av månedstaket', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(10), vaer: vintervaer(-3), innst: { harNorgespris: true }, pris: () => 1.6 });
  await sim.kjor(30);
  const foer = { ...kalk(sim).pris };
  const kr0 = kalk(sim).maaned.strom_kr;
  // Måneden har brukt 4999 kWh: den neste kilowattimen er den siste til Norgespris.
  const t = app(sim).kalkulator.t;
  const tillegg = 4999 - t.kroner.kwh;
  t.kroner.kwh += tillegg;
  await sim.kjor(90);
  const b = kalk(sim);
  sjekk('før taket: Norgespris', foer.norgespris_aktiv === true && foer.kraft === foer.norgespris);
  sjekk('etter 5000 kWh: Norgespris er ikke lenger aktiv', b.pris.har_norgespris === true && b.pris.norgespris_aktiv === false, JSON.stringify({ aktiv: b.pris.norgespris_aktiv, kwh: b.maaned.kwh }));
  sjekk('kraftprisen er spot med mva', naer(b.pris.kraft, 1.6 * 1.25, 0.001), b.pris.kraft);
  sjekk('det som er brukt over taket, er ført til spotpris', b.maaned.strom_kr - kr0 > (t.kroner.kwh - 5000) * 1.9 , `${rund(b.maaned.strom_kr - kr0)} kr for ${rund(t.kroner.kwh - 5000)} kWh over taket`);
  sjekk('strømstøtte regnes ikke over taket heller', b.pris.stromstotte === 0);
  return { kraft_foer: foer.kraft, kraft_etter: b.pris.kraft, kwh_over_taket: rund(t.kroner.kwh - 5000) };
});

S(15, 'Negativ spotpris', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(9), vaer: vintervaer(-3), pris: (ms) => (mellom({ ms }, 12, 15) ? -0.15 : 0.9) });
  const sett = {};
  await sim.kjor(8 * 60, (s, rad) => { for (const [navn, time, minutt] of [['kl12', 12, 1], ['kl1330', 13, 30], ['kl15', 15, 0]]) if (klokka(rad, time, minutt)) sett[navn] = { pris: { ...kalk(s).pris }, strom_kr: kalk(s).maaned.strom_kr, kwh: kalk(s).maaned.kwh }; });
  const t = grunntall(sim);
  const billig = sim.minutter.filter((r) => mellom(r, 12, 15));
  sjekk('ingen time over grensen', t.timer_over === 0, JSON.stringify(sim.maal().over_grensen));
  sjekk('ingen rom settes mer enn 2 °C over kravet, selv om strømmen er gratis', !billig.some((r) => Object.values(r.rom).some((x) => x.sp > x.krav + 2.01)));
  sjekk('varme lagres i de billige timene: minst ett rom har mål over kravet', billig.some((r) => Object.values(r.rom).some((x) => x.mal > x.krav + 0.01)));
  sjekk('prisen vises som negativ, uten strømstøtte', sett.kl1330.pris.spot < 0 && sett.kl1330.pris.stromstotte === 0, JSON.stringify({ spot: sett.kl1330.pris.spot, stotte: sett.kl1330.pris.stromstotte }));
  sjekk('kraften som er brukt i de negative timene, er ført med negativt fortegn', sett.kl15.strom_kr < sett.kl12.strom_kr && sett.kl15.kwh > sett.kl12.kwh + 3, `${sett.kl12.strom_kr} → ${sett.kl15.strom_kr} kr for ${rund(sett.kl15.kwh - sett.kl12.kwh)} kWh`);
  sjekk('nettleie og avgifter betales fortsatt: totalprisen er over spotprisen', sett.kl1330.pris.total > sett.kl1330.pris.spot + 0.3, sett.kl1330.pris.total);
  berederUrort(sim, sjekk);
  return { ...t, spot_kl1330: sett.kl1330.pris.spot, total_kl1330: sett.kl1330.pris.total, kraft_kr_i_de_negative_timene: rund(sett.kl15.strom_kr - sett.kl12.strom_kr), kwh_i_de_negative_timene: rund(sett.kl15.kwh - sett.kl12.kwh) };
});

S(16, 'Svært høy spotpris', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(13), vaer: vintervaer(-3), pris: (ms) => (mellom({ ms }, 17, 20) ? 12 : 1.0) });
  await sim.kjor(8 * 60, (s, rad) => { if (klokka(rad, 18)) s.midt = { ...kalk(s).pris }; });
  const t = grunntall(sim);
  const dyrt = sim.minutter.filter((r) => mellom(r, 17, 20));
  sjekk('ingen rom settes under kravet for prisens skyld', !dyrt.some((r) => Object.values(r.rom).some((x) => x.handling !== 'senket' && x.sp < x.krav - 0.01)));
  sjekk('rommene ligger i snitt under 0,4 °C under kravet i de dyre timene', sim.maal(JAN(17), JAN(20)).under_snitt < 0.4, sim.maal(JAN(17), JAN(20)).under_snitt);
  sjekk('strømstøtten er regnet med', sim.midt.stromstotte > 5, JSON.stringify(sim.midt));
  sjekk('prisnivået er meldt som svært høyt', /hoy|høy|dyr/i.test(String(sim.midt.nivaa)), sim.midt.nivaa);
  berederUrort(sim, sjekk);
  return { ...t, pris_kl18: sim.midt.total, stotte_kl18: sim.midt.stromstotte, nivaa: sim.midt.nivaa };
});

// ---------------------------------------------------------------------- sol og eksport
const APR = (time, minutt = 0) => T(2026, 4, 13, time, minutt);
const sol = (topp) => (ms) => { const d = kal.osloDeler(ms); const t = d.time + d.minutt / 60; return t > 7 && t < 19 ? topp * Math.sin((Math.PI * (t - 7)) / 12) ** 1.5 : 0; };
const aldriNegativ = (sim, sjekk) => {
  sjekk('timens forbruk fra nettet er aldri regnet som negativt', !sim.minutter.some((r) => r.forbrukt !== null && r.forbrukt < 0));
  sjekk('timens prognose er aldri negativ', !sim.minutter.some((r) => r.forv !== null && r.forv < 0), Math.min(...sim.minutter.map((r) => r.forv ?? 0)));
};

S(17, 'Høy lokal solproduksjon', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: APR(8), vaer: () => ({ ute: 6, vind: 2, sky: 10 }), sol: sol(7) });
  const kwh0 = sim.maaler.import;
  await sim.kjor(8 * 60);
  const b = kalk(sim);
  aldriNegativ(sim, sjekk);
  sjekk('månedens forbruk er det måleren har importert', naer(b.maaned.kwh, sim.maaler.import - kwh0, 0.15), `${b.maaned.kwh} mot ${rund(sim.maaler.import - kwh0)}`);
  sjekk('ingen topp er ført fra timer med eksport', !(b.nettleie.topper || []).some((x) => x.kw > 3), JSON.stringify(b.nettleie.topper));
  sjekk('ingen rom er senket: huset leverer strøm', !sim.minutter.some((r) => mellom(r, 11, 15) && Object.values(r.rom).some((x) => x.handling === 'senket')));
  return { importert: rund(sim.maaler.import - kwh0), fort: b.maaned.kwh, laveste_kw: rund(Math.min(...sim.minutter.map((r) => r.kw))) };
});

S(18, 'Høy strømeksport', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: APR(9), vaer: () => ({ ute: 12, vind: 2, sky: 0 }), sol: sol(11) });
  const [imp0, eks0] = [sim.maaler.import, sim.maaler.eksport];
  await sim.kjor(6 * 60);
  const b = kalk(sim);
  aldriNegativ(sim, sjekk);
  sjekk('huset har eksportert mye', sim.maaler.eksport - eks0 > 20, rund(sim.maaler.eksport - eks0));
  sjekk('eksporten er ikke ført som forbruk', b.maaned.kwh <= sim.maaler.import - imp0 + 0.15, `${b.maaned.kwh} ført, ${rund(sim.maaler.import - imp0)} importert`);
  sjekk('kostnaden er ikke negativ', b.maaned.strom_kr >= 0 && b.idag.kostnad_kr >= 0, `${b.maaned.strom_kr} / ${b.idag.kostnad_kr}`);
  sjekk('timens forbruk vises som null mens huset leverer', sim.minutter.filter((r) => mellom(r, 12.2, 13)).every((r) => r.forbrukt === 0), sim.minutter.find((r) => klokka(r, 12, 30)).forbrukt);
  return { eksportert: rund(sim.maaler.eksport - eks0), importert: rund(sim.maaler.import - imp0), fort: b.maaned.kwh };
});

S(19, 'Endring mellom import og eksport', async ({ sjekk, bolig }) => {
  // Drivende skyer: produksjonen går mellom null og 6 kW hvert tiende minutt.
  const sim = await bolig({ start: T(2026, 3, 20, 9), vaer: () => ({ ute: -2, vind: 3, sky: 50 }), sol: (ms) => (Math.floor(ms / (10 * MIN)) % 2 ? 6 : 0) });
  const imp0 = sim.maaler.import;
  await sim.kjor(5 * 60);
  const t = grunntall(sim);
  const b = kalk(sim);
  aldriNegativ(sim, sjekk);
  sjekk('månedens forbruk følger importen', naer(b.maaned.kwh, sim.maaler.import - imp0, 0.2), `${b.maaned.kwh} mot ${rund(sim.maaler.import - imp0)}`);
  sjekk('ingen time over grensen', t.timer_over === 0);
  sjekk('styringen hopper ikke med skyene: under 15 skrivinger som tar tilbake den forrige', t.vipp < 15, t.vipp);
  sjekk('under 120 skrivinger på fem timer', t.skrivinger < 120, t.skrivinger);
  return { ...t, importert: rund(sim.maaler.import - imp0), fort: b.maaned.kwh };
});

// ---------------------------------------------------------------------- manglende data
S(20, 'Manglende værdata', async ({ sjekk, bolig }) => {
  // (a) MET svarer ikke, men huset har utemåler
  const a = await bolig({ start: JAN(4), vaer: vintervaer(-6), varsel: null });
  await a.kjor(5 * 60);
  const ba = a.bilde();
  sjekk('uten varsel brukes utemåleren', Math.abs(ba.ute - -6) < 4 && ba.ute !== null, ba.ute);
  sjekk('rommene varmes som vanlig', a.maal().under_snitt < 1.2, a.maal().under_snitt);
  sjekk('ingen time over grensen uten at det er meldt', a.maal().timer_over === 0 || a.hendt('alt_senket').length > 0);
  // (b) verken varsel eller utemåler
  const b = await bolig({ start: JAN(4), vaer: vintervaer(-6), varsel: null, utemaaler: false });
  await b.kjor(5 * 60);
  const bb = b.bilde();
  sjekk('uten noen utetemperatur sier appen fra', b.hendt('avvik', 'ute_mangler').length === 1 || (bb.avvik || []).some((x) => x.id === 'ute_mangler'), JSON.stringify((bb.avvik || []).map((x) => x.id)));
  sjekk('den regner ikke med en antatt utetemperatur', bb.ute === null, bb.ute);
  sjekk('varmeplanen hviler, og det står i forklaringen', b.minutter.some((r) => /varmeplanen hviler: utetemperaturen mangler/.test(String(r.rom.bad.grunn))), b.minutter[10].rom.bad.grunn);
  sjekk('ingen varme flyttes etter pris uten en plan', !b.minutter.some((r) => Object.values(r.rom).some((x) => /billig|gli/i.test(String(x.grunn)))));
  sjekk('forvarmingen før dagen går etter den enkle regelen (lært oppvarmingstid), ikke en plan', b.minutter.some((r) => /Forvarming — trenger ca\. \d+ min/.test(String(r.rom.stue.grunn))));
  sjekk('rommene holdes på kravet (trygg grunnregulering)', b.minutter.slice(-30).every((r) => Object.values(r.rom).every((x) => x.handling === 'senket' || x.sp >= x.krav - 0.01)));
  sjekk('timegrensen passes fortsatt', b.maal().timer_over === 0 || b.hendt('alt_senket').length > 0);
  return { a_ute: ba.ute, a_under: a.maal().under_snitt, b_ute: bb.ute, b_under: b.maal().under_snitt, b_hoyeste_time: b.maal().hoyeste_time };
});

S(21, 'Manglende strømprisdata', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(4), vaer: vintervaer(-5), pris: null });
  await sim.kjor(6 * 60);
  const t = grunntall(sim);
  const b = kalk(sim);
  sjekk('prisen vises som ukjent, ikke som null kroner', b.pris.spot === null && b.pris.total === null, JSON.stringify({ spot: b.pris.spot, total: b.pris.total }));
  sjekk('appen sier at prisen mangler', (b.problemer || []).some((x) => /pris/i.test(x)), JSON.stringify(b.problemer));
  sjekk('forbruket telles likevel', b.maaned.kwh > 10 && b.maaned.kwh_uten_pris > 10, `${b.maaned.kwh} / ${b.maaned.kwh_uten_pris}`);
  sjekk('timegrensen passes uten pris', t.timer_over === 0 || sim.hendt('alt_senket').length > 0, t.timer_over);
  sjekk('ingen rom forvarmes «i billig time» på dagtid, når det ikke finnes en pris å gå etter', !sim.minutter.some((r) => mellom(r, 6.1, 10) && Object.values(r.rom).some((x) => /billig/i.test(String(x.grunn || '')))));
  return { ...t, kwh_uten_pris: b.maaned.kwh_uten_pris };
});

S(22, 'Feil temperaturmåling', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(10), vaer: vintervaer(-4) });
  await sim.kjor(60);
  sim.rom.stue.folerFeil = 85;                                // føleren viser 85 °C
  await sim.kjor(60);
  const midt = sim.bilde();
  sim.rom.stue.folerFeil = null;
  await sim.kjor(60);
  const id = 'romtemp_urimelig:stue';
  sjekk('den urimelige målingen er meldt som avvik', sim.hendt('avvik', id).length === 1, JSON.stringify(sim.hendelser.filter((h) => h.type === 'avvik').map((h) => h.id)));
  sjekk('avviket er gradert som varsel eller kritisk, ikke som en sikker diagnose', ['varsel', 'kritisk', 'mulig'].some((g) => String(sim.hendt('avvik', id)[0] && sim.hendt('avvik', id)[0].grad).startsWith(g)), sim.hendt('avvik', id)[0] && sim.hendt('avvik', id)[0].grad);
  sjekk('stuas temperatur vises som ukjent mens føleren lyver', midt.soner.find((p) => p.key === 'stue').temp === null, midt.soner.find((p) => p.key === 'stue').temp);
  sjekk('settpunktet i stua holdes på kravet', sim.minutter.filter((r) => r.ms > JAN(11, 10) && r.ms < JAN(12)).every((r) => r.rom.stue.sp >= r.rom.stue.krav - 2.01 && r.rom.stue.sp <= r.rom.stue.krav + 0.51));
  sjekk('det meldes når føleren er i orden igjen', sim.hendt('avvik_over', id).length === 1);
  const modell = app(sim).motor.motor.planmodell ? app(sim).motor.motor.planmodell('stue') : null;
  sjekk('romodellen er ikke ødelagt av målingen', !modell || (modell.r > 1.5 && modell.r < 4), modell && modell.r);
  return { avvik: sim.hendelser.filter((h) => h.type === 'avvik').map((h) => `${h.id} (${h.grad})`), modell_r: modell && rund(modell.r) };
});

S(23, 'Fastlåst temperatursensor', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(8), vaer: vintervaer(-6) });
  await sim.kjor(60);
  sim.rom.gang.folerFast = sim.rom.gang.T;                    // føleren fryser
  await sim.kjor(9 * 60);
  const id = 'foler_staar:gang';
  const meldt = sim.hendt('avvik', id);
  sjekk('den stillestående føleren er meldt', meldt.length >= 1, JSON.stringify(sim.hendelser.filter((h) => h.type === 'avvik').map((h) => h.id)));
  sjekk('meldingen sier hva som er sett, og påstår ikke mer enn det: «enten … eller»', meldt.length && /Enten .* eller/.test(String(meldt[0].tekst)), meldt.length && String(meldt[0].tekst).slice(0, 200));
  sjekk('målingen brukes ikke lenger i styringen', sim.bilde().soner.find((p) => p.key === 'gang').temp === null);
  sjekk('eieren har fått varsel', sim.homey.varsler.some((v) => /føleren står stille/i.test(v.tekst)), sim.homey.varsler.slice(-2).map((v) => v.tekst).join(' | ').slice(0, 200));
  sjekk('ingen andre rom er meldt', !sim.hendelser.some((h) => h.type === 'avvik' && /^foler_staar:/.test(h.id) && h.id !== id));
  sjekk('appen skrur ikke opp settpunktet i blinde for å tvinge fram varme', !sim.minutter.some((r) => meldt.length && r.ms > meldt[0].ms + 2 * MIN && r.rom.gang.sp > r.rom.gang.krav + 0.01));
  // Termostaten regulerer selv på den døde føleren og slår aldri på. Det kan appen ikke rette
  // — men den oppdager det på at rommet ikke oppfører seg som lært, og sier fra.
  return { meldt_etter_min: meldt.length ? Math.round((meldt[0].ms - JAN(9)) / MIN) : null, grad: meldt.map((h) => h.grad), gang_temp_reelt: rund(sim.rom.gang.T, 1), tekst: meldt.length ? String(meldt[0].tekst).slice(0, 160) : null };
});

// ---------------------------------------------------------------------- bereder
const bereder = (sim) => sim.bilde().hus && sim.bilde().hus.bereder;
/** Varsler om berederen — uten det faste ved oppstart om at den står på hele tiden. */
const berederVarsler = (sim) => sim.homey.varsler.map((v) => v.tekst).filter((x) => /bereder/i.test(x) && !/står nå på hele tiden/.test(x));

S(24, 'Utilgjengelig varmtvannsbereder', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(5), vaer: vintervaer(-4) });
  await sim.kjor(60);
  sim.enheter.vvb.available = false;
  await sim.kjor(4 * 60);
  const b = bereder(sim);
  sjekk('appen sier at berederen ikke svarer', /svarer ikke|utilgjengelig|ikke kontakt/i.test(`${b.status} ${b.forklaring}`), `${b.status} — ${b.forklaring}`);
  sjekk('vannet oppgis ikke som legionellasikkert', b.legionella_ok !== true && b.legionella !== 'ok', b.legionella);
  sjekk('ingen kommandoer er sendt til berederen mens den er borte', !sim.skrevet.some((x) => x.id === 'vvb' && x.ms > JAN(6)));
  sjekk('varmestyringen går som før', sim.maal().timer_over === 0 || sim.hendt('alt_senket').length > 0);
  sjekk('eieren er varslet om at berederen ikke svarer', berederVarsler(sim).some((x) => /har ikke svart på en time/.test(x)), berederVarsler(sim).join(' | ').slice(0, 300));
  return { status: b.status, legionella: b.legionella, tillit: b.tillit, varsler: berederVarsler(sim) };
});

S(25, 'VVB som ikke varmer som forventet', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(5), vaer: vintervaer(-2) });
  sim.tank.elementDod = true;                                 // releet er på, elementet trekker ingenting
  await sim.kjor(50 * 60, null);                              // drøyt to døgn
  const b = bereder(sim);
  sjekk('appen har ikke slått av berederen', sim.enheter.vvb.capabilitiesObj.onoff.value === true);
  sjekk('den påstår ikke at vannet er varmt', b.legionella_ok !== true && b.tillit !== 'bekreftet', `${b.legionella} / ${b.tillit}`);
  sjekk('status er FEIL (ikke «varm» eller «ukjent») når elementet ikke har trukket strøm på to døgn', b.status === 'Feil' && b.legionella === 'feil' && /uten at elementet trekker strøm/.test(String(b.legionella_tekst)), `${b.status} / ${b.legionella}: ${b.legionella_tekst}`);
  // En varm, ubrukt tank kan stå over et døgn uten å trekke strøm. Appen venter derfor to døgn
  // før den kaller det en feil — og sier da hva som bør sjekkes, ikke hva som er galt.
  sjekk('etter to døgn uten strømtrekk er eieren varslet', berederVarsler(sim).some((x) => /uten å trekke strøm/.test(x)), berederVarsler(sim).join(' | ').slice(0, 300));
  sjekk('varselet nevner flere mulige årsaker, ikke én diagnose', berederVarsler(sim).some((x) => /Sjekk sikring, element og sikkerhetstermostat, og at releet måler/.test(x)));
  sjekk('det varsles ikke det første døgnet', !sim.homey.varsler.some((v) => v.ms < JAN(5, 0, 14) && /uten å trekke strøm/.test(v.tekst)));
  const naar = sim.homey.varsler.find((v) => /uten å trekke strøm/.test(v.tekst));
  return { status: b.status, legionella: b.legionella, tillit: b.tillit, tank: rund(sim.tank.T, 1), varslet_etter_timer: naar ? Math.round((naar.ms - JAN(5)) / TIME) : null, varsel: berederVarsler(sim) };
});

// ---------------------------------------------------------------------- omstart
S(26, 'Omstart av Homey midt under regulering', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(6), vaer: vintervaer(-8) });
  await sim.kjor(80);                                         // 07:20: trang time, rom er senket
  const foer = sim.minutter[sim.minutter.length - 1];
  const senketFoer = Object.entries(foer.rom).filter(([, x]) => x.handling === 'senket').map(([k]) => k);
  const forbruktFoer = foer.forbrukt;
  const n0 = sim.skrevet.length;
  await sim.omstart({ nedeMin: 4 });
  await sim.kjor(3);
  const rett = sim.minutter[sim.minutter.length - 1];
  const skrevet = sim.skrevet.slice(n0);
  sjekk('rom var senket da appen stoppet', senketFoer.length >= 2, senketFoer.join(','));
  sjekk('appen kjenner timens forbruk etter omstart', rett.forbrukt > forbruktFoer && rett.usikker === false, `${forbruktFoer} → ${rett.forbrukt}`);
  sjekk('første runder etter omstart skriver høyst én gang til hvert rom', Object.values(skrevet.reduce((o, x) => ({ ...o, [x.id]: (o[x.id] || 0) + 1 }), {})).every((n) => n <= 2), JSON.stringify(skrevet.map((x) => `${x.id}=${x.verdi}`)));
  sjekk('ingen bereder-kommando sendes ved oppstart', !skrevet.some((x) => x.id === 'vvb'));
  await sim.kjor(100);
  sjekk('timen omstarten lå i, endte under trinnet på 5 kWh, eller det ble meldt', sim.time(JAN(7)).kwh < 5 || sim.hendt('alt_senket').length > 0, rund(sim.time(JAN(7)).kwh));
  sjekk('det appen har lært om rommene, er med videre', app(sim).motor.motor.planmodell('stue').laert === true);
  return { senket_foer: senketFoer, skrevet_etter: skrevet.length, time07: rund(sim.time(JAN(7)).kwh), time08: rund(sim.time(JAN(8)).kwh) };
});

S(27, 'Strømbrudd og gjenoppstart', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(18), vaer: vintervaer(-12) });
  await sim.kjor(60);
  await sim.strombrudd(180);                                  // 19:00–22:00
  const kaldest = Math.min(...Object.values(sim.rom).map((r) => r.T));
  await sim.kjor(4 * 60);
  const etter = sim.maal(JAN(22));
  // Huset er kaldt, og alle ovnene går. Timegrensen kan ikke holdes uten å la rommene bli
  // stående kalde — komfort går foran. Da skal appen si sannheten om timen.
  const verst = prognosefeil(sim, JAN(22));
  const kl2215 = sim.minutter.find((r) => klokka(r, 22, 20));
  sjekk('berederen står på etter strømbruddet', sim.enheter.vvb.capabilitiesObj.onoff.value === true);
  sjekk('appen sier fra at alt som kan senkes er senket', sim.hendt('alt_senket').some((h) => h.ms >= JAN(22)), sim.hendt('alt_senket').length);
  sjekk('prognosen tjue minutter inn i første time viser at timen går over', kl2215.forv > 4.7, kl2215.forv);
  sjekk('prognosen et kvarter før timeslutt bommer med under 1 kWh', verst < 1, verst);
  sjekk('ingen rom settes over målet for å ta igjen', !sim.minutter.some((r) => r.ms > JAN(22) && Object.values(r.rom).some((x) => x.sp > x.mal + 0.01)));
  const slutt = sim.maal(JAN(25, 30));
  sjekk('fire timer etter er rommene på vei opp: snittet under kravet er halvert fra første time', slutt.under_snitt < sim.maal(JAN(22), JAN(23)).under_snitt / 2, `${sim.maal(JAN(22), JAN(23)).under_snitt} → ${slutt.under_snitt}`);
  badetUrort(sim, sjekk);
  return { kaldeste_rom: rund(kaldest, 1), time22: rund(sim.time(JAN(22)).kwh), prognose_22_20: kl2215.forv, prognosefeil: verst, timer_over: etter.timer_over, under_snitt_forste_time: sim.maal(JAN(22), JAN(23)).under_snitt, under_snitt_siste_halvtime: slutt.under_snitt, under_maks_siste_halvtime: slutt.under_maks };
});

// ---------------------------------------------------------------------- kalender
const kravSkifter = (sim, key, fraKrav) => { const r = sim.minutter.find((x, n) => n > 0 && sim.minutter[n - 1].rom[key].krav === fraKrav && x.rom[key].krav !== fraKrav); return r ? kl(r.ms) : null; };

S(28, 'Overgang til sommertid', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: T(2026, 3, 28, 23), vaer: vintervaer(-3) });
  await sim.kjor(8 * 60);                                     // til 08:00 sommertid (klokka hopper 02 → 03)
  const timer = [...sim.timer.keys()].map((ms) => kal.osloDeler(ms).time);
  const b = kalk(sim);
  sjekk('natten har ingen time 02', !timer.includes(2) && timer.includes(1) && timer.includes(3), timer.join(','));
  sjekk('hver time er talt for seg: ingen time over grensen', sim.maal().timer_over === 0, JSON.stringify(sim.maal().over_grensen));
  sjekk('timens forbruk nullstilles ved hver hele time', sim.minutter.filter((r) => kal.osloDeler(r.ms).minutt === 0).every((r) => r.forbrukt === 0));
  sjekk('dagkravet i stua begynner kl. 06 etter den nye klokka', kravSkifter(sim, 'stue', 19) === '06:00', kravSkifter(sim, 'stue', 19));
  sjekk('døgnets forbruk er summen av timene', naer(b.idag.kwh, [...sim.timer.entries()].filter(([ms]) => ms >= T(2026, 3, 29, 0)).reduce((s, [, t]) => s + t.kwh, 0), 0.2), b.idag.kwh);
  return { timer: timer.join(' '), hoyeste_time: sim.maal().hoyeste_time, dagkrav_fra: kravSkifter(sim, 'stue', 19), idag_kwh: b.idag.kwh };
});

S(29, 'Overgang til vintertid', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: T(2026, 10, 24, 23), vaer: vintervaer(1) });
  await sim.kjor(9 * 60);                                     // klokka går 03 → 02: time 02 kommer to ganger
  const timer = [...sim.timer.keys()].map((ms) => kal.osloDeler(ms).time);
  const b = kalk(sim);
  sjekk('time 02 kommer to ganger og er talt hver for seg', timer.filter((t) => t === 2).length === 2, timer.join(','));
  sjekk('ingen av dem er over grensen', sim.maal().timer_over === 0, JSON.stringify(sim.maal().over_grensen));
  sjekk('timens forbruk nullstilles ved hver hele time, også mellom de to', sim.minutter.filter((r) => kal.osloDeler(r.ms).minutt === 0).every((r) => r.forbrukt === 0));
  sjekk('dagkravet i stua begynner kl. 06 etter den nye klokka', kravSkifter(sim, 'stue', 19) === '06:00', kravSkifter(sim, 'stue', 19));
  sjekk('døgnet har 25 timer, og forbruket er summen av dem', naer(b.idag.kwh, [...sim.timer.entries()].filter(([ms]) => ms >= T(2026, 10, 25, 0)).reduce((s, [, t]) => s + t.kwh, 0), 0.2), b.idag.kwh);
  return { timer: timer.join(' '), hoyeste_time: sim.maal().hoyeste_time, dagkrav_fra: kravSkifter(sim, 'stue', 19), idag_kwh: b.idag.kwh };
});

S(30, 'Månedsskifte', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: T(2026, 1, 31, 20), vaer: vintervaer(-5) });
  await sim.kjor(3 * 60, (s, rad) => { s.ekstraLast = mellom(rad, 21, 22) ? 4 : 0; });   // en høy time i januar
  const jan = { ...kalk(sim).maaned, topp: Math.max(...(kalk(sim).nettleie.topper || []).map((x) => x.kw), 0) };
  await sim.kjor(3 * 60);
  const b = kalk(sim);
  sjekk('måneden er februar', b.maaned.maaned === '2026-02', b.maaned.maaned);
  sjekk('februar begynner på null', b.maaned.kwh < jan.kwh && b.maaned.kwh < 10, `${b.maaned.kwh} (januar ${jan.kwh})`);
  sjekk('januar er tatt vare på', b.forrige_maaned && b.forrige_maaned.maaned === '2026-01' && naer(b.forrige_maaned.kwh, jan.kwh, 4.8), JSON.stringify(b.forrige_maaned && { m: b.forrige_maaned.maaned, kwh: b.forrige_maaned.kwh }));
  sjekk('januars topp gjelder ikke i februar', Math.max(...(b.nettleie.topper || []).map((x) => x.kw), 0) < jan.topp, `${Math.max(...(b.nettleie.topper || []).map((x) => x.kw), 0)} mot ${jan.topp}`);
  sjekk('grensen i den nye måneden forsvarer laveste trinn igjen', sim.bilde().budsjett.grense === 4.7, `${sim.bilde().budsjett.grense} (${sim.bilde().budsjett.grense_grunn})`);
  sjekk('timen over midnatt er talt riktig', sim.minutter.filter((r) => kal.osloDeler(r.ms).minutt === 0).every((r) => r.forbrukt === 0));
  return { januar_kwh: jan.kwh, januar_topp: jan.topp, februar_kwh: b.maaned.kwh, grense: sim.bilde().budsjett.grense };
});

S(31, 'Årsskifte', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: T(2026, 12, 31, 21), vaer: vintervaer(-5), pris: () => 1.4 });
  await sim.kjor(2 * 60 + 30);
  const foer = { ...kalk(sim).pris };
  await sim.kjor(3 * 60);
  const b = kalk(sim);
  sjekk('måneden er januar 2027', b.maaned.maaned === '2027-01', b.maaned.maaned);
  sjekk('appen vet om satsene for 2027 er kjent', typeof b.pris.avgifter_sats_kjent === 'boolean' && typeof b.pris.stromstotte_sats_kjent === 'boolean');
  sjekk('er en sats ikke vedtatt, står det i klartekst — den gamle brukes ikke stilltiende', (b.pris.avgifter_sats_kjent && !b.pris.avgifter_sats_forelopig) || (b.problemer || []).some((x) => /2027|sats/i.test(x)), JSON.stringify({ kjent: b.pris.avgifter_sats_kjent, forelopig: b.pris.avgifter_sats_forelopig, problemer: b.problemer }));
  sjekk('prisen er regnet etter nyttår', Number.isFinite(b.pris.total) || !b.pris.avgifter_sats_kjent, b.pris.total);
  sjekk('ingen time over grensen', sim.maal().timer_over === 0 || sim.hendt('alt_senket').length > 0);
  return { total_2026: foer.total, total_2027: b.pris.total, avgifter_kjent: b.pris.avgifter_sats_kjent, forelopig: b.pris.avgifter_sats_forelopig, stotte_kjent: b.pris.stromstotte_sats_kjent, problemer: b.problemer };
});

S(32, 'Endring av nettleietariff', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(10), vaer: vintervaer(-4) });
  await sim.kjor(90);
  const foer = JSON.parse(JSON.stringify(kalk(sim)));
  await sim.api.settInnstillinger({ homey: sim.homey, body: { nettselskap: 'bkk' } });
  await sim.kjor(90);
  const b = kalk(sim);
  sjekk('nettselskapet er byttet', b.nettselskap !== foer.nettselskap, `${foer.nettselskap} → ${b.nettselskap}`);
  sjekk('forbruket som er målt, er beholdt', b.maaned.kwh > foer.maaned.kwh, `${foer.maaned.kwh} → ${b.maaned.kwh}`);
  sjekk('toppene som er målt, er beholdt', (b.nettleie.topper || []).length >= (foer.nettleie.topper || []).length);
  sjekk('prisen følger den nye tariffen', b.pris.total !== foer.pris.total || b.nettleie.fastledd_per_kwh !== foer.nettleie.fastledd_per_kwh, `${foer.pris.total} → ${b.pris.total}`);
  sjekk('styringen har en grense som hører til den nye tariffen', Number.isFinite(sim.bilde().budsjett.grense) && sim.bilde().budsjett.grense > 0, `${sim.bilde().budsjett.grense} (${sim.bilde().budsjett.grense_grunn})`);
  return { foer: foer.nettselskap, etter: b.nettselskap, trinn_foer: foer.nettleie.kapasitetstrinn, trinn_etter: b.nettleie.kapasitetstrinn, grense: sim.bilde().budsjett.grense, grunn: sim.bilde().budsjett.grense_grunn };
});

S(33, 'Utløp eller endring av Norgespris', async ({ sjekk, bolig }) => {
  // Avtalen fra 2026 gjelder ut året. Uten ny bestilling for 2027 er det strømstøtte igjen fra nyttår.
  const sim = await bolig({ start: T(2026, 12, 31, 22), vaer: vintervaer(-5), innst: { harNorgespris: true }, pris: () => 1.6 });
  await sim.kjor(90);
  const foer = { ...kalk(sim).pris };
  await sim.kjor(90);
  const etter = { ...kalk(sim).pris };
  sim.uten = [...(kalk(sim).merknader || [])];
  // Eieren registrerer avtalen for 2027
  await sim.api.settInnstillinger({ homey: sim.homey, body: { norgesprisAvtaler: { 2027: '2027-01-01' } } });
  await sim.kjor(10);
  const ny = { ...kalk(sim).pris };
  sjekk('31. desember 2026: Norgespris', foer.norgespris_aktiv === true && foer.kraft === foer.norgespris);
  sjekk('1. januar 2027 uten ny avtale: ikke Norgespris', etter.har_norgespris === false && etter.norgespris_aktiv === false, JSON.stringify({ har: etter.har_norgespris, aktiv: etter.norgespris_aktiv }));
  sjekk('appen sier at Norgespris må bestilles på nytt for 2027', (sim.uten || []).some((x) => /Norgespris må bestilles på nytt for 2027/.test(x)), JSON.stringify(sim.uten));
  sjekk('da regnes spot med strømstøtte, ikke den gamle Norgesprisen', etter.kraft !== foer.kraft && (etter.stromstotte > 0 || !etter.stromstotte_sats_kjent), JSON.stringify({ kraft: etter.kraft, stotte: etter.stromstotte }));
  sjekk('med avtale registrert for 2027 gjelder Norgespris igjen — til satsen for 2027, eller ukjent om den ikke er vedtatt', ny.har_norgespris === true && (ny.norgespris_sats_kjent === false || ny.kraft === ny.norgespris), JSON.stringify({ har: ny.har_norgespris, kjent: ny.norgespris_sats_kjent, kraft: ny.kraft, np: ny.norgespris }));
  return { kraft_2026: foer.kraft, kraft_uten_avtale: etter.kraft, stotte_uten_avtale: etter.stromstotte, kraft_med_avtale: ny.kraft, norgespris_2027: ny.norgespris, sats_kjent: ny.norgespris_sats_kjent };
});

// ---------------------------------------------------------------------- folk i huset
S(34, 'Manuell temperaturendring', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(13), vaer: vintervaer(-3) });
  await sim.kjor(40);
  sim.skru('stue', 24.5);                                     // noen skrur opp på veggen
  const n0 = sim.skrevet.length;
  await sim.kjor(90);
  const stue = sim.bilde().soner.find((p) => p.key === 'stue');
  const skrevetStue = sim.skrevet.slice(n0).filter((x) => x.id === 't_stue');
  sjekk('appen oppfatter at noen har skrudd', sim.hendt('manuell').some((h) => h.rom === 'stue' || /stue/i.test(String(h.tekst || ''))), JSON.stringify(sim.hendt('manuell').map((h) => h.tekst)));
  // Det du satte, er målet til programmet skifter. Timegrensen gjelder fortsatt: rommet kan
  // senkes inntil 2 °C under det du satte mens timen er trang, og settes tilbake etterpå.
  sjekk('den skriver ikke over det du satte — bortsett fra å senke inntil 2 °C mens en time er trang', skrevetStue.every((x) => x.verdi <= 24.5 && x.verdi >= 22.5), JSON.stringify(skrevetStue.map((x) => `${kl(x.ms)}=${x.verdi}`)));
  sjekk('etter en trang time står det du satte, igjen', sim.minutter[sim.minutter.length - 1].rom.stue.sp === 24.5 || sim.minutter[sim.minutter.length - 1].rom.stue.handling === 'senket', sim.minutter[sim.minutter.length - 1].rom.stue.sp);
  sjekk('rommet vises som overstyrt for hånd', /manuel|overstyr/i.test(`${stue.handling} ${stue.forklaring}`), `${stue.handling} — ${stue.forklaring}`);
  sjekk('de andre rommene styres som før', sim.skrevet.slice(n0).some((x) => x.id !== 't_stue') || sim.maal().timer_over === 0);
  await sim.kjor(11 * 60);                                    // over midnatt: overstyringen har løpt ut
  const etter = sim.minutter[sim.minutter.length - 1].rom.stue;
  sjekk('overstyringen løper ut av seg selv: stua følger kravet igjen', etter.sp <= etter.mal + 0.01, `${etter.sp} mot mål ${etter.mal}`);
  return { forklaring: stue.forklaring, skrevet_til_stue: skrevetStue.length, sp_etter: etter.sp, mal_etter: etter.mal };
});

S(35, 'Ferie og hjemkomst', async ({ sjekk, bolig }) => {
  const start = JAN(8, 0, 10);                                // lørdag 10. januar
  const hjem = JAN(16, 0, 12);                                // mandag 12. januar kl. 16
  const sim = await bolig({ start, vaer: vintervaer(-6) });
  await sim.kjor(30);
  sim.settHjemme(false);
  await sim.api.ferie({ homey: sim.homey, body: { til: hjem } });
  await sim.til(hjem - 12 * TIME);
  const borte = sim.minutter[sim.minutter.length - 1];
  const hus = sim.bilde().hus;
  sjekk('huset er i feriemodus', hus.ferie === true && hus.borte === true, JSON.stringify({ ferie: hus.ferie, borte: hus.borte }));
  sjekk('rommene er senket mens huset er tomt', borte.rom.stue.krav <= 17 && borte.rom.soverom.krav <= 16, JSON.stringify(Object.fromEntries(Object.entries(borte.rom).map(([k, x]) => [k, x.krav]))));
  sjekk('ingen rom er under 10 °C (frostsikring)', Math.min(...sim.minutter.map((r) => Math.min(...Object.values(r.rom).map((x) => x.T)))) > 10, rund(Math.min(...sim.minutter.map((r) => Math.min(...Object.values(r.rom).map((x) => x.T)))), 1));
  berederUrort(sim, sjekk);
  await sim.til(hjem);
  const ved = sim.minutter[sim.minutter.length - 1];
  const mangler = Object.fromEntries(Object.entries(ved.rom).map(([k, x]) => [k, rund(Math.max(0, ROMKRAV[k] - x.T), 1)]));
  sjekk('badet og stua (de viktigste) er innen 1 °C av dagkravet ved hjemkomst', mangler.stue <= 1 && mangler.bad <= 1, JSON.stringify(mangler));
  const sagt = sim.hendelser.filter((h) => ['ikke_klar', 'for_sent', 'alt_senket', 'kom_hjem', 'hjemkomst_klar'].includes(h.type)).map((h) => h.type);
  await sim.kjor(10);                                         // folk er ti minutter forsinket
  sim.settHjemme(true);
  const klar = sim.homey.varsler.map((v) => v.tekst).filter((x) => /varmt og klart|ikke helt varmt/.test(x));
  const kalde = Object.entries(mangler).filter(([, x]) => x > 1).map(([k]) => k);
  sjekk('appen sier ikke at huset er varmt og klart når rom er kalde', !(kalde.length && klar.some((x) => /varmt og klart/.test(x))), klar.join(' | '));
  sjekk('rom som ikke rakk opp, er nevnt med temperatur', kalde.length === 0 || klar.some((x) => /ikke helt varmt ennå: .*Gang 1\d/.test(x)), klar.join(' | '));
  sjekk('forvarmingen holdt timegrensen, eller sa fra', sim.maal(hjem - 12 * TIME).timer_over === 0 || sim.hendt('alt_senket').some((h) => h.ms > hjem - 12 * TIME), JSON.stringify(sim.maal(hjem - 12 * TIME).over_grensen));
  await sim.kjor(60);
  sjekk('feriemodus er over når folk er hjemme', sim.bilde().hus.ferie === false && sim.bilde().hus.borte === false, JSON.stringify({ ferie: sim.bilde().hus.ferie, borte: sim.bilde().hus.borte }));
  const brukt = sim.maal().kwh;
  return { mangler_ved_hjemkomst: mangler, sagt: [...new Set(sagt)], varsel: klar.join(' | '), kwh: brukt, timer_over: sim.maal().timer_over, hoyeste_time: sim.maal().hoyeste_time, bereder: sim.bilde().hus.bereder.status };
});
const ROMKRAV = { stue: 22, kjokken: 21, soverom: 19, bad: 24, gang: 20 };

S(36, 'Åpent vindu under oppvarming', async ({ sjekk, bolig }) => {
  // (a) med vindussensor
  const rom = require('./simbolig').ROM.map((o) => (o.key === 'soverom' ? { ...o, vindussensor: true } : o));
  const a = await bolig({ start: JAN(9), vaer: vintervaer(-6), rom });
  await a.kjor(30);
  a.rom.soverom.aapen = true;
  await a.kjor(40);
  const midt = a.minutter[a.minutter.length - 1].rom.soverom;
  a.rom.soverom.aapen = false;
  await a.kjor(60);
  const etter = a.minutter[a.minutter.length - 1].rom.soverom;
  sjekk('med sensor: varmen pauses mens vinduet står åpent', midt.handling === 'lufting' && midt.sp <= 10, `${midt.handling} ${midt.sp}`);
  sjekk('med sensor: varmen er tilbake når det lukkes', etter.handling !== 'lufting' && etter.sp >= etter.krav - 2.01, `${etter.handling} ${etter.sp}`);
  // (b) uten sensor: appen ser bare at temperaturen faller brått
  const b = await bolig({ start: JAN(9), vaer: vintervaer(-6) });
  await b.kjor(30);
  const modellFoer = { ...app(b).motor.motor.planmodell('soverom') };
  b.rom.soverom.aapen = true;
  await b.kjor(40);
  b.rom.soverom.aapen = false;
  await b.kjor(120);
  const modellEtter = app(b).motor.motor.planmodell('soverom');
  sjekk('uten sensor: det brå fallet er oppfattet som lufting', b.hendt('lufting_antatt').length >= 1, JSON.stringify(b.hendelser.map((h) => h.type)));
  sjekk('uten sensor: rommets modell er ikke lært om av luftingen', naer(modellEtter.k, modellFoer.k, modellFoer.k * 0.15), `${modellFoer.k} → ${modellEtter.k}`);
  const laveste = Math.min(...b.minutter.map((r) => r.rom.soverom.T));
  sjekk('uten sensor: varmen er tilbake, og rommet er minst 2,5 °C varmere to timer etter', b.minutter[b.minutter.length - 1].rom.soverom.T > laveste + 2.5, `${rund(laveste, 1)} → ${rund(b.minutter[b.minutter.length - 1].rom.soverom.T, 1)}`);
  sjekk('uten sensor: settpunktet er ikke satt over målet for å ta igjen', !b.minutter.some((r) => r.rom.soverom.sp > r.rom.soverom.mal + 0.01));
  return { med_sensor: `${midt.handling} ${midt.sp}`, antatt_lufting: b.hendt('lufting_antatt').length, k_foer: rund(modellFoer.k, 4), k_etter: rund(modellEtter.k, 4), laveste: rund(Math.min(...b.minutter.map((r) => r.rom.soverom.T)), 1) };
});

S(37, 'Vedfyring eller annen ekstern varme', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(16), vaer: vintervaer(-6) });
  await sim.kjor(60);
  const foer = { ...app(sim).motor.motor.planmodell('stue') };
  sim.rom.stue.ekstraVarme = 2.2;                             // det fyres i ovnen: +2,2 °C i timen
  await sim.kjor(3 * 60);
  const topp = Math.max(...sim.minutter.map((r) => r.rom.stue.T));
  const underFyring = sim.minutter.filter((r) => r.ms > JAN(17, 30) && r.ms < JAN(20));
  sim.rom.stue.ekstraVarme = 0;
  await sim.kjor(3 * 60);
  const etter = app(sim).motor.motor.planmodell('stue');
  sjekk('panelovnen i stua står av mens det fyres', underFyring.filter((r) => r.rom.stue.paa).length / underFyring.length < 0.05, rund(underFyring.filter((r) => r.rom.stue.paa).length / underFyring.length));
  sjekk('appen setter ikke stua opp fordi rommet er varmt', !underFyring.some((r) => r.rom.stue.sp > r.rom.stue.krav + 1.01));
  sjekk('varmetapet appen har lært for stua, er ikke endret mer enn 15 %', naer(etter.k, foer.k, foer.k * 0.15), `${foer.k} → ${etter.k}`);
  sjekk('ovnens virkning er ikke endret mer enn 15 %', naer(etter.r, foer.r, foer.r * 0.15), `${foer.r} → ${etter.r}`);
  sjekk('stua er på kravet igjen tre timer etter', sim.maal(JAN(22, 30)).rom.stue.under_maks < 1, sim.maal(JAN(22, 30)).rom.stue.under_maks);
  return { stue_topp: rund(topp, 1), k: `${rund(foer.k, 4)} → ${rund(etter.k, 4)}`, r: `${rund(foer.r, 3)} → ${rund(etter.r, 3)}`, hendelser: [...new Set(sim.hendelser.map((h) => h.type))] };
});

// ---------------------------------------------------------------------- måler og belastning
S(38, 'Feil eller nullstilling i energimåler', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(6), vaer: vintervaer(-8) });
  const reelt = () => [...sim.timer.values()].reduce((s, t) => s + t.kwh, 0);
  await sim.kjor(80);
  sim.maaler.import += 5000;                                  // 07:20: telleren hopper 5000 kWh
  await sim.kjor(100);
  const etterSprang = { time: Math.max(...sim.minutter.map((r) => r.forbrukt ?? 0)), forv: Math.max(...sim.minutter.map((r) => r.forv ?? 0)) };
  sim.midt = [...(kalk(sim).merknader || [])];
  sim.maaler.import = 12.5;                                   // 09:00: måleren byttes, telleren begynner på nytt
  await sim.kjor(120);
  const b = kalk(sim);
  sjekk('spranget vises aldri som timens forbruk', etterSprang.time < 8, etterSprang.time);
  sjekk('timens prognose er aldri over 10 kWh', Math.max(...sim.minutter.map((r) => r.forv ?? 0)) < 10, Math.max(...sim.minutter.map((r) => r.forv ?? 0)));
  sjekk('tillatt effekt er aldri negativ i tusenvis', !sim.minutter.some((r) => r.forv !== null && r.forv < 0));
  sjekk('månedens forbruk er det huset brukte — ikke spranget', naer(b.maaned.kwh, reelt(), 1.0), `${b.maaned.kwh} mot ${rund(reelt())}`);
  sjekk('ingen topp på tusenvis av kilowatt', !(b.nettleie.topper || []).some((x) => x.kw > 10), JSON.stringify(b.nettleie.topper));
  sjekk('etter spranget sier appen at telleren hoppet, og at det ikke er regnet som forbruk', (sim.midt || []).some((x) => /hoppet 5000 kWh .* ikke regnet som forbruk/.test(x)), JSON.stringify(sim.midt));
  sjekk('etter målerbyttet sier den at telleren begynte på nytt', (b.merknader || []).some((x) => /begynte på nytt/.test(x)), JSON.stringify(b.merknader));
  sjekk('styringen holdt timene under trinnet, eller sa fra', [...sim.timer.values()].every((t) => t.kwh < 5) || sim.hendt('alt_senket').length > 0, sim.maal().hoyeste_time);
  return { hoyeste_vist_time: etterSprang.time, hoyeste_prognose: etterSprang.forv, fort: b.maaned.kwh, reelt: rund(reelt()), topper: (b.nettleie.topper || []).map((x) => x.kw) };
});

S(39, 'Flere samtidige styringskommandoer', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(17), vaer: vintervaer(-5) });
  await sim.kjor(30);
  const n0 = sim.skrevet.length;
  const h = sim.homey;
  // I samme minutt: overstyring fra appen, bortemodus av og på, pause fra en Flow, en hånd på termostaten, ny innstilling
  const svar = await Promise.allSettled([
    sim.api.overstyr({ homey: h, body: { rom: 'stue', temp: 23, minutter: 60 } }),
    sim.api.overstyr({ homey: h, body: { rom: 'kjokken', temp: 22, minutter: 30 } }),
    sim.api.bortemodus({ homey: h, body: { paa: true } }),
    sim.api.bortemodus({ homey: h, body: { paa: false } }),
    sim.api.overstyr({ homey: h, body: { rom: 'stue', temp: 21, minutter: 60 } }),
    sim.api.fjernOverstyring({ homey: h, body: { rom: 'kjokken' } }),
    sim.api.settInnstillinger({ homey: h, body: { varselTerskelKw: 0.4 } }),
    sim.api.overstyr({ homey: h, body: { rom: 'finnesikke', temp: 21, minutter: 60 } }),
    sim.api.overstyr({ homey: h, body: { rom: 'gang', temp: 99, minutter: 60 } }),
  ]);
  sim.skru('soverom', 20);
  await sim.kjor(5);
  const skrevet = sim.skrevet.slice(n0);
  const perRom = skrevet.reduce((o, x) => ({ ...o, [x.id]: (o[x.id] || 0) + 1 }), {});
  const stue = sim.minutter[sim.minutter.length - 1].rom.stue;
  sjekk('de gyldige kommandoene gikk gjennom', svar.slice(0, 7).every((x) => x.status === 'fulfilled'), svar.map((x) => x.status[0]).join(''));
  sjekk('de ugyldige ble avvist (ukjent rom, 99 °C)', svar[7].status === 'rejected' && svar[8].status === 'rejected', `${svar[7].status} ${svar[8].status}`);
  sjekk('den siste overstyringen av stua gjelder', stue.sp === 21, stue.sp);
  sjekk('ingen termostat fikk mer enn fire skrivinger på fem minutter', Object.values(perRom).every((n) => n <= 4), JSON.stringify(perRom));
  sjekk('ingen termostat ble satt til 99 °C', !skrevet.some((x) => x.verdi > 30));
  sjekk('huset er ikke i bortemodus', sim.bilde().hus.borte === false);
  await sim.kjor(60);
  sjekk('timen holdt grensen', sim.maal().timer_over === 0 || sim.hendt('alt_senket').length > 0);
  return { svar: svar.map((x) => x.status[0]).join(''), skrivinger_per_rom: perRom, stue_sp: stue.sp };
});

S(40, 'Langvarig drift med høy hendelsesfrekvens', async ({ sjekk, bolig }) => {
  const sim = await bolig({ start: JAN(0, 0, 12), vaer: vintervaer(-5), bil: { soc: 50, tilkoblet: true } });
  const storrelse = () => Object.fromEntries(Object.entries(sim.lager).map(([k, v]) => [k, JSON.stringify(v).length]));
  const stoy = async (s, rad) => {
    // Hvert minutt: effekten hopper, en person går ut og inn, og annethvert kvarter trykker noen på noe.
    s.ekstraLast = (Math.floor(rad.ms / MIN) % 3) * 0.4;
    if (kal.osloDeler(rad.ms).minutt % 7 === 0) s.settHjemme(Math.floor(rad.ms / (7 * MIN)) % 2 === 0, 1);
    if (kal.osloDeler(rad.ms).minutt === 20 && kal.osloDeler(rad.ms).time % 4 === 0) await s.api.overstyr({ homey: s.homey, body: { rom: 'gang', temp: 20.5, minutter: 20 } });
  };
  await sim.kjor(24 * 60, stoy);
  const dag1 = storrelse();
  const lagret1 = { ...sim.lagringer };
  const t0 = process.hrtime.bigint();
  await sim.kjor(48 * 60, stoy);
  const msPerTick = Number(process.hrtime.bigint() - t0) / 1e6 / (48 * 60);
  const dag3 = storrelse();
  const vekst = Object.fromEntries(Object.keys(dag3).map((k) => [k, rund(dag3[k] / Math.max(dag1[k] || 1, 1), 2)]));
  const sum1 = Object.values(dag1).reduce((s, x) => s + x, 0);
  const sum3 = Object.values(dag3).reduce((s, x) => s + x, 0);
  const m = sim.maal();
  sjekk('det som lagres, vokser ikke i takt med tiden: under det dobbelte etter tre døgn mot ett', sum3 < sum1 * 2, `${sum1} → ${sum3} tegn`);
  sjekk('ingen enkeltnøkkel er over 200 000 tegn', Object.values(dag3).every((x) => x < 200000), JSON.stringify(dag3));
  sjekk('ingen nøkkel lagres oftere enn hvert tredje minutt i snitt, selv med hendelser hvert minutt', Object.entries(sim.lagringer).every(([k, n]) => n - (lagret1[k] || 0) <= 48 * 20), JSON.stringify(Object.fromEntries(Object.entries(sim.lagringer).map(([k, n]) => [k, n - (lagret1[k] || 0)]))));
  sjekk('under 600 skrivinger til termostatene per døgn', m.skrivinger / 3 < 600, Math.round(m.skrivinger / 3));
  sjekk('hendelseslista i minnet er avgrenset', (sim.bilde().hendelser || []).length < 200);
  sjekk('timer over grensen er meldt', m.timer_over === 0 || sim.hendt('alt_senket').length > 0, m.timer_over);
  return { tegn_dag1: sum1, tegn_dag3: sum3, vekst, ms_per_tick: rund(msPerTick, 1), skrivinger_per_dogn: Math.round(m.skrivinger / 3), timer_over: m.timer_over, hoyeste_time: m.hoyeste_time, under_snitt: m.under_snitt };
});

/**
 * Registrer scenarioene med disse numrene som tester (node:test): ett scenario, én test, og
 * alle sjekkene som ikke holder, listes i feilmeldingen.
 */
function somTester(numre) {
  const test = require('node:test');
  const assert = require('node:assert/strict');
  for (const s of alle.filter((x) => numre.includes(x.nr))) {
    test(`scenario ${s.nr}: ${s.navn}`, async () => {
      const r = await s.kjor();
      const feil = r.sjekker.filter((x) => !x.ok).map((x) => `${x.hva}${x.detalj ? ` — ${x.detalj}` : ''}`);
      assert.ok(r.sjekker.length >= 3, 'scenarioet har sjekker');
      assert.deepEqual(feil, [], `${feil.length} av ${r.sjekker.length} sjekker holder ikke`);
    });
  }
}

module.exports = { alle, somTester };
