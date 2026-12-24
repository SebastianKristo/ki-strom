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
      const bolig = async (v) => { const s = await lagBolig({ bil: false, ...v }); boliger.push(s); return s; };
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
  sjekk('prognosen et kvarter før timeslutt bommer med under 0,5 kWh', prognosefeil(sim) < 0.5, prognosefeil(sim));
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
  sjekk('badet holder seg innen 1,5 °C av kravet', sim.maal().rom.bad.under_maks < 1.5, sim.maal().rom.bad.under_maks);
  sjekk('prognosen bommer med under 0,8 kWh', prognosefeil(sim) < 0.8, prognosefeil(sim));
  badetUrort(sim, sjekk); berederUrort(sim, sjekk);
  return { ...t, prognosefeil: prognosefeil(sim), alt_senket: sim.hendt('alt_senket').length };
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
  sjekk('ingen time over grensen', t.timer_over === 0);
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
  const sim = await bolig({ start: JAN(2), vaer: vintervaer(-8) });
  await sim.kjor(8 * 60);
  const t = grunntall(sim);
  const kl8 = sim.minutter.find((r) => klokka(r, 8));
  const etter = Object.entries(kl8.rom).map(([k, x]) => [k, rund(x.krav - x.T, 1)]);
  sjekk('ingen time over grensen', t.timer_over === 0, JSON.stringify(sim.maal().over_grensen));
  sjekk('stua (viktigst etter badet) er innen 1 °C av dagkravet kl. 08', kl8.rom.stue.krav - kl8.rom.stue.T < 1, JSON.stringify(etter));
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
module.exports = { alle };
