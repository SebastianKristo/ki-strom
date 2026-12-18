'use strict';

/**
 * Læringsoversikten: hva appen har lært, hvor godt det treffer, og hva som mangler.
 *
 * Alt settes sammen av tall som alt finnes i forbruksprognosen, værlæringen, rommodellene,
 * vanene, regnskapet for effekttrinn og driftstallene. Funksjonen leser bare: den endrer
 * ingenting og styrer ingenting. Hver setning bygger på et tall i samme svar, og det sies
 * ingenting om et mønster før det er målt nok til å stå for det — heller taust enn gjettet.
 */

const MIN_MAALINGER_TIME = 36;      // femminutterssnitt per time på døgnet (tre timer målt) før mønsteret omtales
const MIN_ETTERPROVD = 60;          // etterprøvde prognoser før treffet omtales
const MIN_ETTERPROVD_TIME = 20;     // … per time på døgnet
const MIN_VARSELOBS = 30;           // observasjoner per time på døgnet før et varselavvik omtales (da teller det fullt)

const sum = (liste) => liste.reduce((s, v) => s + (Number(v) || 0), 0);
const rund = (v, n = 2) => Math.round(v * 10 ** n) / 10 ** n;
const tall = (v, n = 1) => Number(v).toFixed(n).replace('.', ',');
const heltall = (v) => String(Math.round(v)).replace(/\B(?=(\d{3})+(?!\d))/g, ' ');
const to = (n) => String(n).padStart(2, '0');
/** «kl. 17–20» for timene 17, 18 og 19. */
const klokkeslett = (fra, lengde) => `kl. ${to(fra)}–${to((fra + lengde) % 24)}`;
const UKEDAGER = ['mandag', 'tirsdag', 'onsdag', 'torsdag', 'fredag', 'lørdag', 'søndag'];

/**
 * Sammenhengende blokk på `lengde` timer med høyest (eller lavest) snitt av `verdi(time)`.
 * Bare blokker der alle timene har en verdi, regnes. Døgnet går rundt midnatt.
 * @returns {{fra, snitt}|null}
 */
function blokk(verdi, lengde, hoyest = true) {
  let best = null;
  for (let fra = 0; fra < 24; fra++) {
    const v = [];
    for (let n = 0; n < lengde; n++) v.push(verdi((fra + n) % 24));
    if (!v.every(Number.isFinite)) continue;
    const snitt = sum(v) / lengde;
    if (!best || (hoyest ? snitt > best.snitt : snitt < best.snitt)) best = { fra, snitt };
  }
  return best;
}

// ----------------------------------------------------------------------
//  Datagrunnlaget
// ----------------------------------------------------------------------
function datagrunnlag({ laert, rom, drift }) {
  const maalinger = sum(laert.forbruk.map((t) => t.maalinger));
  const maaltDogn = rund((maalinger * 5) / 1440, 1);
  const etterprovd = Number(laert.prognose.n) || 0;
  const vinduer = sum(rom.map((r) => r.vinduer));
  const vaerObs = sum(laert.varselavvik.map((t) => t.n));
  const maaneder = (laert.trinn || []).map((m) => m.maaned).sort();
  const d30 = drift && drift.dogn30;
  const tekst = [];
  if (maalinger > 0) tekst.push(`Forbruket utenom det appen styrer er målt i til sammen ${tall(maaltDogn)} døgn (${heltall(maalinger)} femminutterssnitt), og ${heltall(etterprovd)} prognoser er etterprøvd mot det huset faktisk brukte.`);
  else tekst.push('Forbruket utenom det appen styrer er ikke målt ennå. Det krever en strømmåler som melder effekt.');
  if (rom.length) tekst.push(`Rommene er lært av ${heltall(vinduer)} målevinduer fordelt på ${rom.length} rom.`);
  if (vaerObs > 0) tekst.push(`Egen utemåler er sammenlignet med værvarselet ${heltall(vaerObs)} ganger.`);
  if (maaneder.length) tekst.push(`Regnskapet for effekttrinn dekker ${maaneder.length} måned${maaneder.length > 1 ? 'er' : ''} (fra ${maaneder[0]}).`);
  if (d30) tekst.push(`Driftstallene dekker ${d30.dager} døgn (fra ${d30.fra}).`);
  return {
    forbruk_maalt_dogn: maaltDogn,
    forbruk_maalinger: maalinger,
    prognoser_etterprovd: etterprovd,
    romvinduer: vinduer,
    rom: rom.length,
    vaerobservasjoner: vaerObs,
    trinn_maaneder: maaneder.length,
    trinn_fra: maaneder[0] || null,
    drift_dogn: d30 ? d30.dager : 0,
    drift_fra: d30 ? d30.fra : null,
    tekst,
  };
}

// ----------------------------------------------------------------------
//  Forbruksprognosen: treff, mot de enkle reglene, og utviklingen
// ----------------------------------------------------------------------
/** Samlet bom (RMSE) for døgnene i [fra, til], av rekka fra Lastprofil.treffPerDogn(). */
function samlet(perDogn, fra, til) {
  let n = 0;
  let kvadrat = 0;
  let dager = 0;
  for (const d of perDogn) {
    if (d.dato < fra || d.dato > til || !d.n || !Number.isFinite(d.feil_kw)) continue;
    n += d.n;
    kvadrat += d.feil_kw * d.feil_kw * d.n;
    dager += 1;
  }
  return n ? { n, dager, feil_kw: rund(Math.sqrt(kvadrat / n), 3) } : null;
}

function prognose({ laert, treff, perDogn, idag }) {
  const tekst = [];
  const lengst = treff.dogn30 || treff.dogn7 || treff.dogn1 || null;
  const vist = treff.dogn7 && treff.dogn7.n >= MIN_ETTERPROVD ? { t: treff.dogn7, navn: 'Siste 7 døgn' }
    : lengst && lengst.n >= MIN_ETTERPROVD ? { t: lengst, navn: `Siste ${lengst.dogn} døgn med målinger` } : null;
  if (!vist) {
    tekst.push(`For få prognoser er etterprøvd til å si hvor godt de treffer (${lengst ? lengst.n : 0} av ${MIN_ETTERPROVD}).`);
  } else {
    tekst.push(`${vist.navn} bommet prognosen for snittforbruket resten av timen med ${tall(vist.t.feil_kw, 2)} kW (kvadratisk snitt; ${tall(vist.t.snittbom_kw, 2)} kW i vanlig snitt) over ${heltall(vist.t.n)} etterprøvde prognoser.`);
  }

  // Mot de enkle reglene, på de samme prognosene. Den lengste perioden gir det sikreste svaret.
  let motEnkle = null;
  if (lengst && lengst.n >= MIN_ETTERPROVD && lengst.som_naa && lengst.som_naa.n >= MIN_ETTERPROVD) {
    const s = lengst.som_naa.feil_kw;
    const m = lengst.monster && lengst.monster.n >= MIN_ETTERPROVD ? lengst.monster.feil_kw : null;
    const bedrePst = s > 0 ? Math.round((1 - lengst.feil_kw / s) * 100) : null;
    motEnkle = { dogn: lengst.dogn, n: lengst.n, app_kw: lengst.feil_kw, som_naa_kw: s, monster_kw: m, bedre_enn_som_naa_pst: bedrePst };
    const enkle = `«huset fortsetter som nå» ville bommet med ${tall(s, 2)} kW${m === null ? '' : ` og «huset følger mønsteret» med ${tall(m, 2)} kW`}`;
    if (bedrePst !== null && bedrePst >= 3) tekst.push(`På de samme prognosene (${lengst.dogn} døgn): ${enkle}. Det lærte treffer ${bedrePst} % bedre enn «som nå».`);
    else if (bedrePst !== null && bedrePst <= -3) tekst.push(`På de samme prognosene (${lengst.dogn} døgn): ${enkle}. Det lærte treffer foreløpig ${-bedrePst} % dårligere enn «som nå» (${tall(lengst.feil_kw, 2)} kW).`);
    else tekst.push(`På de samme prognosene (${lengst.dogn} døgn): ${enkle}. Det lærte treffer omtrent like godt (${tall(lengst.feil_kw, 2)} kW).`);
  }

  // Utviklingen: de siste sju døgnene mot de sju før.
  let utvikling = null;
  const dato = (dogn) => new Date(Date.parse(`${idag}T12:00:00Z`) - dogn * 86400000).toISOString().slice(0, 10);
  const naa = samlet(perDogn, dato(6), idag);
  const foer = samlet(perDogn, dato(13), dato(7));
  if (naa && foer && naa.n >= MIN_ETTERPROVD && foer.n >= MIN_ETTERPROVD && naa.dager >= 3 && foer.dager >= 3) {
    const forhold = foer.feil_kw > 0 ? naa.feil_kw / foer.feil_kw : 1;
    const retning = forhold < 0.9 ? 'bedre' : forhold > 1.1 ? 'daarligere' : 'uendret';
    utvikling = { retning, foer_kw: foer.feil_kw, naa_kw: naa.feil_kw, endring_pst: Math.round((forhold - 1) * 100) };
    const tallene = `${tall(foer.feil_kw, 2)} kW for 8–14 døgn siden, ${tall(naa.feil_kw, 2)} kW de siste 7`;
    tekst.push(retning === 'bedre' ? `Presisjonen er blitt bedre: ${tallene}.`
      : retning === 'daarligere' ? `Presisjonen er blitt dårligere: ${tallene}. Det skjer når huset brukes annerledes enn før (ferie, gjester, nytt utstyr); mønsteret læres om av seg selv.`
        : `Presisjonen er uendret: ${tallene}.`);
  }

  const skjev = Number(laert.prognose.skjevhet_kw) || 0;
  if (Math.abs(skjev) >= 0.1 && (Number(laert.prognose.n) || 0) >= MIN_ETTERPROVD) {
    tekst.push(skjev > 0
      ? `Huset bruker oftere mer enn varslet enn mindre (${tall(skjev, 2)} kW i snitt). Det er lagt på reserven appen holder av.`
      : `Huset bruker oftere mindre enn varslet enn mer (${tall(-skjev, 2)} kW i snitt).`);
  }
  return { naa: laert.prognose, dogn1: treff.dogn1 || null, dogn7: treff.dogn7 || null, dogn30: treff.dogn30 || null, mot_enkle: motEnkle, utvikling, per_dogn: perDogn, tekst };
}

// ----------------------------------------------------------------------
//  Rommene: gode modeller, rom som trenger data, og modeller som ikke brukes
// ----------------------------------------------------------------------
function romliste(rom) {
  const gode = [];
  const trengerData = [];
  const pause = [];
  for (const r of rom) {
    // Treffer modellen bedre eller dårligere nå enn den pleier? (bommen per målevindu, kort mot langt minne)
    let presisjon = null;
    if (Number.isFinite(r.feil_naa) && Number.isFinite(r.feil_vanlig) && r.feil_vanlig > 0 && r.vinduer >= 24) {
      const forhold = r.feil_naa / r.feil_vanlig;
      presisjon = { retning: forhold < 0.8 ? 'bedre' : forhold > 1.25 ? 'daarligere' : 'uendret', naa: rund(r.feil_naa), vanlig: rund(r.feil_vanlig) };
    }
    const felles = {
      key: r.key, navn: r.navn, styrt: r.styrt !== false, vinduer: r.vinduer, varme_vinduer: r.varme_vinduer, kalde_vinduer: r.kalde_vinduer,
      feil3: Number.isFinite(r.feil3) ? r.feil3 : null, sikkerhet_pst: Number.isFinite(r.sikkerhet) ? Math.round(r.sikkerhet * 100) : null,
      omlaeringer: r.omlaeringer || 0, presisjon, tekst: r.tekst || '',
    };
    if (r.laert) {
      const deler = [`${r.navn}: ${felles.sikkerhet_pst} % sikker etter ${r.vinduer} målevinduer`];
      if (felles.feil3 !== null) deler.push(`bommer ${tall(felles.feil3)} °C tre timer fram`);
      if (presisjon && presisjon.retning !== 'uendret') deler.push(presisjon.retning === 'bedre' ? 'treffer bedre nå enn den pleier' : 'treffer dårligere nå enn den pleier');
      gode.push({ ...felles, kort: `${deler.join(', ')}.` });
    } else if (r.mangler === 'bommer' || r.mangler === 'usikker') {
      // Modellen finnes, men er ikke god nok til å planlegge etter: rommet følger programmet.
      pause.push({ ...felles, hvorfor: r.mangler, kort: `${r.navn}: modellen brukes ikke til planlegging (${r.mangler === 'bommer' ? `bommer for mye${felles.feil3 !== null ? ` — ${tall(felles.feil3)} °C tre timer fram` : ''}` : 'tallene er for usikre'}). Rommet følger programmet.` });
    } else {
      const hvorfor = r.mangler || 'faa';
      trengerData.push({ ...felles, hvorfor, kort: hvorfor === 'ensidig'
        ? `${r.navn}: har ${r.vinduer} målevinduer, men nesten ingen der ${r.varme_vinduer < 3 ? 'ovnen varmer' : 'rommet kjøler seg ned med ovnen av'}.`
        : `${r.navn}: har ${r.vinduer} av 12 målevinduer.` });
    }
  }
  return { gode, trenger_data: trengerData, pause };
}

// ----------------------------------------------------------------------
//  Oppdagede bruksmønstre
// ----------------------------------------------------------------------
function bruksmonstre({ laert, rom, vaner }) {
  const ut = [];
  const f = laert.forbruk;
  const maalt = (t) => (f[t] && f[t].maalinger >= MIN_MAALINGER_TIME && Number.isFinite(f[t].monster_kw) ? f[t].monster_kw : null);
  const dekket = f.filter((t, n) => maalt(n) !== null).length;

  // Når på døgnet huset bruker mest og minst
  if (dekket >= 20) {
    const topp = blokk(maalt, 3, true);
    const bunn = blokk(maalt, 3, false);
    if (topp && bunn && topp.snitt - bunn.snitt >= 0.3) {
      ut.push({ id: 'dognrytme', tekst: `Utenom det appen styrer, bruker huset mest ${klokkeslett(topp.fra, 3)} (${tall(topp.snitt)} kW i snitt) og minst ${klokkeslett(bunn.fra, 3)} (${tall(bunn.snitt)} kW).`, grunnlag: { topp_fra: topp.fra, topp_kw: rund(topp.snitt), bunn_fra: bunn.fra, bunn_kw: rund(bunn.snitt) } });
    }
  }

  // Hverdag mot helg: timene der forskjellen er størst
  const forskjell = (t) => (maalt(t) !== null && Number.isFinite(f[t].hverdag_kw) && Number.isFinite(f[t].helg_kw) ? f[t].helg_kw - f[t].hverdag_kw : null);
  const mer = blokk(forskjell, 3, true);
  const mindre = blokk(forskjell, 3, false);
  const verdi = (felt, fra) => sum([0, 1, 2].map((n) => f[(fra + n) % 24][felt])) / 3;
  if (mer && mer.snitt >= 0.4) {
    ut.push({ id: 'helg_mer', tekst: `I helgene (og på helligdager) bruker huset mer ${klokkeslett(mer.fra, 3)} enn på hverdager: ${tall(verdi('helg_kw', mer.fra))} mot ${tall(verdi('hverdag_kw', mer.fra))} kW.`, grunnlag: { fra: mer.fra, forskjell_kw: rund(mer.snitt) } });
  }
  if (mindre && mindre.snitt <= -0.4) {
    ut.push({ id: 'helg_mindre', tekst: `På hverdager bruker huset mer ${klokkeslett(mindre.fra, 3)} enn i helgene: ${tall(verdi('hverdag_kw', mindre.fra))} mot ${tall(verdi('helg_kw', mindre.fra))} kW.`, grunnlag: { fra: mindre.fra, forskjell_kw: rund(mindre.snitt) } });
  }

  // Når forbruket er vanskeligst å forutsi
  const bom = (t) => (f[t] && f[t].n >= MIN_ETTERPROVD_TIME && Number.isFinite(f[t].feil_kw) ? f[t].feil_kw : null);
  if (f.filter((t, n) => bom(n) !== null).length >= 20) {
    const vanskelig = blokk(bom, 2, true);
    const lett = blokk(bom, 2, false);
    if (vanskelig && lett && vanskelig.snitt - lett.snitt >= 0.15) {
      const reserve = Math.max(f[vanskelig.fra].reserve_kw, f[(vanskelig.fra + 1) % 24].reserve_kw);
      ut.push({ id: 'usikker_tid', tekst: `Forbruket er vanskeligst å forutsi ${klokkeslett(vanskelig.fra, 2)} (bommer ${tall(vanskelig.snitt, 2)} kW) og lettest ${klokkeslett(lett.fra, 2)} (${tall(lett.snitt, 2)} kW). Derfor holder appen av ${tall(reserve, 2)} kW i reserve i den vanskelige perioden.`, grunnlag: { vanskelig_fra: vanskelig.fra, vanskelig_kw: rund(vanskelig.snitt), lett_fra: lett.fra, lett_kw: rund(lett.snitt), reserve_kw: reserve } });
    }
  }

  // Hvor lenge et avvik fra mønsteret varer
  const rho = Number(laert.prognose.varighet);
  if ((Number(laert.prognose.n) || 0) >= MIN_ETTERPROVD && rho > 0 && rho < 1) {
    const halvering = Math.round((Math.log(0.5) / Math.log(rho)) * 15);
    ut.push({ id: 'varighet', tekst: `Når huset bruker mer eller mindre enn det pleier, er avviket halvert etter omtrent ${halvering >= 120 ? `${tall(halvering / 60)} timer` : `${halvering} minutter`}.`, grunnlag: { rho, halvering_min: halvering } });
  }

  // Vaner: når huset våkner, og når dere kommer hjem etter lengre turer
  if (vaner && vaner.bilde) {
    const morgen = Object.fromEntries((vaner.bilde.morgen || []).filter((r) => r.n >= 5).map((r) => [r.nokkel, r]));
    if (morgen.hverdag || morgen.helg) {
      const deler = [];
      if (morgen.hverdag) deler.push(`kl. ${morgen.hverdag.tid} på hverdager`);
      if (morgen.helg) deler.push(`kl. ${morgen.helg.tid} i helgene`);
      ut.push({ id: 'morgen', tekst: `Huset våkner vanligvis ${deler.join(' og ')} (første gang forbruket løfter seg over nattnivået).`, grunnlag: morgen });
    }
    const hjem = (vaner.bilde.ankomst || []).filter((r) => r.n >= 3 && UKEDAGER[Number(r.nokkel)]);
    if (hjem.length) {
      ut.push({ id: 'hjemkomst', tekst: `Etter lengre turer kommer dere vanligvis hjem ${hjem.map((r) => `${UKEDAGER[Number(r.nokkel)]} kl. ${r.tid} (${r.n} ganger)`).join(', ')}.`, grunnlag: hjem });
    }
  }

  // Det appen har lært av egne endringer på termostatene, og av oppvarming som kom for sent
  for (const r of rom) {
    const j = r.justering || {};
    const deler = [];
    if (Math.abs(Number(j.dag) || 0) >= 0.25) deler.push(`${j.dag > 0 ? '+' : '−'}${tall(Math.abs(j.dag))} °C om dagen`);
    if (Math.abs(Number(j.natt) || 0) >= 0.25) deler.push(`${j.natt > 0 ? '+' : '−'}${tall(Math.abs(j.natt))} °C om natta`);
    if (deler.length) ut.push({ id: `justering_${r.key}`, tekst: `${r.navn}: dere har justert termostaten selv, og appen har lagt det til programmet (${deler.join(', ')}).`, grunnlag: { dag: j.dag || 0, natt: j.natt || 0 } });
    const t = r.treff || {};
    if ((Number(t.n) || 0) >= 3 && (Number(t.sene) || 0) > 0) {
      ut.push({ id: `forvarming_${r.key}`, tekst: `${r.navn}: rommet var for kaldt ${t.sene} av ${t.n} ganger kravet steg.${Number(t.faktor) < 0.98 ? ` Appen regner derfor med ${Math.round(t.faktor * 100)} % av lært oppvarmingsfart og starter tidligere.` : ''}`, grunnlag: { n: t.n, sene: t.sene, faktor: t.faktor } });
    }
  }
  return ut;
}

// ----------------------------------------------------------------------
//  Oppdagede værmønstre
// ----------------------------------------------------------------------
function vaermonstre({ laert, rom }) {
  const ut = [];
  const a = laert.varselavvik;
  const avvik = (t) => (a[t] && a[t].n >= MIN_VARSELOBS && Number.isFinite(a[t].grader) ? a[t].grader : null);
  const varmere = blokk(avvik, 3, true);
  const kaldere = blokk(avvik, 3, false);
  if (varmere && varmere.snitt >= 0.5) {
    ut.push({ id: 'ute_varmere', tekst: `Egen utemåler viser i snitt ${tall(varmere.snitt)} °C mer enn værvarselet ${klokkeslett(varmere.fra, 3)}. Varmeplanen regner med det.`, grunnlag: { fra: varmere.fra, grader: rund(varmere.snitt, 1) } });
  }
  if (kaldere && kaldere.snitt <= -0.5) {
    ut.push({ id: 'ute_kaldere', tekst: `Egen utemåler viser i snitt ${tall(-kaldere.snitt)} °C mindre enn værvarselet ${klokkeslett(kaldere.fra, 3)}. Varmeplanen regner med det.`, grunnlag: { fra: kaldere.fra, grader: rund(kaldere.snitt, 1) } });
  }
  for (const r of rom) {
    if (!r.laert) continue;
    if (Number(r.vind_pst_ved_5ms) >= 8) ut.push({ id: `vind_${r.key}`, tekst: `${r.navn} taper ${Math.round(r.vind_pst_ved_5ms)} % mer varme når det blåser 5 m/s.`, grunnlag: { vind_pst_ved_5ms: r.vind_pst_ved_5ms } });
    if (r.sol_fra && Number(r.sol_c_per_t) > 0) ut.push({ id: `sol_${r.key}`, tekst: `${r.navn} får mest solvarme fra ${r.sol_fra}: opptil ${tall(r.sol_c_per_t)} °C i timen i full sol.`, grunnlag: { sol_fra: r.sol_fra, sol_c_per_t: r.sol_c_per_t } });
  }
  return ut;
}

// ----------------------------------------------------------------------
//  Driften: komfort og stabilitet, sagt i klartekst
// ----------------------------------------------------------------------
function driftstekst(d, navn) {
  if (!d) return [];
  const ut = [];
  ut.push(`Siste ${d.dogn} døgn (${d.dager} med data): appen har fulgt med i ${tall(d.timer, 0)} timer og styrte ${Math.round((d.styrt_andel || 0) * 100)} % av tiden.`);
  const rom = d.rom.filter((r) => r.maalt_timer > 0);
  if (rom.length) {
    const tid = sum(rom.map((r) => r.maalt_timer));
    const under = sum(rom.map((r) => (r.snitt_under || 0) * r.maalt_timer)) / tid;
    const kaldt = sum(rom.map((r) => r.for_kaldt_min));
    const varmt = sum(rom.map((r) => r.for_varmt_min));
    ut.push(`Rommene lå i snitt ${tall(under, 2)} °C under ønsket temperatur. Til sammen ${heltall(kaldt)} minutter mer enn 1 °C under, og ${heltall(varmt)} minutter mer enn 1,5 °C over det rommet skulle ha (${tall((kaldt / (tid * 60)) * 100)} % og ${tall((varmt / (tid * 60)) * 100)} % av målt tid).`);
    const verst = [...rom].sort((x, y) => y.for_kaldt_min - x.for_kaldt_min)[0];
    if (verst && verst.for_kaldt_min >= 60) ut.push(`Kaldest i forhold til ønsket: ${navn[verst.key] || verst.key}, ${heltall(verst.for_kaldt_min)} minutter mer enn 1 °C under.`);
  }
  const skriv = d.settpunkt + d.settpunkt_feilet;
  const bryt = d.brytere + d.brytere_feilet;
  ut.push(`Appen stilte termostater ${heltall(skriv)} ganger (${d.settpunkt_feilet} feilet) og slo brytere av eller på ${heltall(bryt)} ganger (${d.brytere_feilet} feilet).`);
  ut.push(d.timer_over > 0
    ? `${d.timer_over} time${d.timer_over > 1 ? 'r' : ''} endte over timens grense (mest ${tall(d.maks_over_kwh, 2)} kWh over).`
    : 'Ingen timer endte over timens grense.');
  if (d.uten_maaler_min > 0) ut.push(`Strømmåleren manglet i ${heltall(d.uten_maaler_min)} minutter.`);
  return ut;
}

// ----------------------------------------------------------------------
//  Foreslåtte forbedringer
// ----------------------------------------------------------------------
function forslag({ laert, rom, vaner, drift }) {
  const ut = [];
  for (const r of laert.raad || []) ut.push({ id: `trinn_${r.id}`, viktig: Boolean(r.viktig), tittel: r.tittel, tekst: r.tekst, forslag: r.forslag || null });
  for (const v of (vaner && vaner.forslag) || []) ut.push({ id: `vane_${v.type}`, viktig: false, tittel: v.type === 'dagstart' ? 'Dagen starter på et annet tidspunkt enn huset våkner' : 'Hjemkomsten er en annen enn den som er lagt inn', tekst: v.tekst, forslag: { [v.type]: v.verdi } });
  for (const r of rom) {
    if (!r.laert && r.mangler === 'ensidig' && r.styrt !== false) {
      ut.push({ id: `maaling_${r.key}`, viktig: false, tittel: `${r.navn}: appen ser ikke tydelig når ovnen varmer`, tekst: `${r.navn} har ${r.vinduer} målevinduer, men nesten ingen der ${r.varme_vinduer < 3 ? 'ovnen tydelig varmer' : 'rommet kjøler seg ned med ovnen av'}. Står ovnen i en stikkontakt med effektmåling, kan du velge den under rommet — da læres rommet mye fortere.`, forslag: null });
    }
  }
  const d = drift && drift.dogn7;
  if (d) {
    const minutter = d.timer * 60;
    if (minutter > 0 && d.uten_maaler_min / minutter > 0.05) {
      ut.push({ id: 'maaler_ute', viktig: true, tittel: 'Strømmåleren faller ut', tekst: `Strømmåleren manglet ${tall(d.uten_maaler_min / 60)} timer de siste ${d.dogn} døgnene (${Math.round((d.uten_maaler_min / minutter) * 100)} % av tiden). Uten måling kan ikke appen holde timen under grensen. Sjekk dekningen til måleren, eller velg en annen kilde.`, forslag: null });
    }
    const forsok = d.settpunkt + d.settpunkt_feilet;
    if (d.settpunkt_feilet >= 3 && d.settpunkt_feilet / forsok > 0.1) {
      ut.push({ id: 'skriving_feiler', viktig: true, tittel: 'Termostater svarer ikke alltid', tekst: `${d.settpunkt_feilet} av ${forsok} forsøk på å stille en termostat feilet de siste ${d.dogn} døgnene. Appen prøver igjen etter to minutter, men rommet kan bli stående på feil temperatur imens. Sjekk dekningen til termostatene.`, forslag: null });
    }
    const navn = Object.fromEntries(rom.map((r) => [r.key, r.navn]));
    for (const r of d.rom) {
      const maalt = r.maalt_timer * 60;
      if (r.uten_temp_min >= 120 && r.uten_temp_min > 0.1 * (maalt + r.uten_temp_min)) {
        ut.push({ id: `uten_temp_${r.key}`, viktig: false, tittel: `${navn[r.key] || r.key}: temperaturen mangler ofte`, tekst: `${navn[r.key] || r.key} manglet temperaturmåling i ${tall(r.uten_temp_min / 60)} timer de siste ${d.dogn} døgnene. Da varmer termostaten på egen hånd, og appen lærer ingenting om rommet.`, forslag: null });
      }
      if (r.for_kaldt_min >= 180 && r.for_kaldt_min > 0.05 * maalt) {
        ut.push({ id: `for_kaldt_${r.key}`, viktig: false, tittel: `${navn[r.key] || r.key}: ofte kaldere enn ønsket`, tekst: `${navn[r.key] || r.key} lå mer enn 1 °C under ønsket temperatur i ${tall(r.for_kaldt_min / 60)} timer de siste ${d.dogn} døgnene. Det kan være at ovnen er for liten for været, at rommet ofte holdes nede for å berge timen, eller at oppvarmingen starter for sent. Hendelsesloggen viser hvilken.`, forslag: null });
      }
    }
    if (d.timer_over >= 3) {
      ut.push({ id: 'timer_over', viktig: false, tittel: 'Flere timer endte over grensen', tekst: `${d.timer_over} timer endte over timens grense de siste ${d.dogn} døgnene (mest ${tall(d.maks_over_kwh, 2)} kWh over). Appen kan bare holde igjen det den styrer: se rådene om effekttrinn, eller la flere rom og laster styres.`, forslag: null });
    }
  }
  return ut;
}

// ----------------------------------------------------------------------
//  Det som ikke er i bruk (ennå)
// ----------------------------------------------------------------------
function paaVent({ motor, laert, rom, liste }) {
  const ut = [];
  if (motor && motor.aktiv === false) ut.push({ id: 'motor_av', tekst: 'Styringen er slått av. Appen måler og lærer, men styrer ingenting.' });
  else if (motor && motor.skygge) ut.push({ id: 'skygge', tekst: 'Skyggemodus: appen regner og lærer som om den styrte, men skriver ingenting til termostatene.' });
  for (const r of liste.pause) ut.push({ id: `rom_${r.key}`, tekst: r.kort });
  if ((Number(laert.prognose.n) || 0) < 12) ut.push({ id: 'reserve_standard', tekst: `Reserven for uforutsett forbruk bruker standardverdien til tolv prognoser er etterprøvd (${Number(laert.prognose.n) || 0} så langt).` });
  const timer = laert.varselavvik.filter((t) => t.n > 0 && t.n < MIN_VARSELOBS).length;
  if (timer > 0) ut.push({ id: 'varselavvik_delvis', tekst: `Avviket mellom egen utemåler og værvarselet teller ikke fullt ennå for ${timer} av døgnets timer (under ${MIN_VARSELOBS} sammenligninger).` });
  if (!rom.length) ut.push({ id: 'ingen_rom', tekst: 'Ingen rom er lagt inn ennå.' });
  return ut;
}

/**
 * @param {object} inn
 * @param {number} inn.ms
 * @param {{aktiv: boolean, skygge: boolean}} inn.motor
 * @param {object} inn.laert Motor.laert(kalk)
 * @param {{dogn1, dogn7, dogn30}} inn.treff Lastprofil.treff(ms, 1 | 7 | 30)
 * @param {Array} inn.perDogn Lastprofil.treffPerDogn()
 * @param {string} inn.idag dagens dato i Oslo, «ÅÅÅÅ-MM-DD»
 * @param {Array} inn.rom Motor.romlaering()
 * @param {object|null} inn.drift Driftstall.oversikt(ms)
 * @param {{bilde, forslag}|null} inn.vaner
 */
function laeringsoversikt(inn) {
  const rom = inn.rom || [];
  const treff = inn.treff || {};
  const liste = romliste(rom);
  const navn = Object.fromEntries(rom.map((r) => [r.key, r.navn]));
  const drift = inn.drift || null;
  return {
    generert: new Date(inn.ms).toISOString(),
    datagrunnlag: datagrunnlag({ laert: inn.laert, rom, drift }),
    prognose: prognose({ laert: inn.laert, treff, perDogn: inn.perDogn || [], idag: inn.idag }),
    rom: liste,
    bruksmonstre: bruksmonstre({ laert: inn.laert, rom, vaner: inn.vaner || null }),
    vaermonstre: vaermonstre({ laert: inn.laert, rom }),
    forslag: forslag({ laert: inn.laert, rom, vaner: inn.vaner || null, drift }),
    paa_vent: paaVent({ motor: inn.motor, laert: inn.laert, rom, liste }),
    drift: drift ? { ...drift, tekst: driftstekst(drift.dogn7 || drift.dogn30 || drift.idag, navn) } : null,
    timer: inn.laert.forbruk,
    varselavvik: inn.laert.varselavvik,
    trinn: inn.laert.trinn,
  };
}

module.exports = { laeringsoversikt, blokk, MIN_ETTERPROVD, MIN_MAALINGER_TIME, MIN_VARSELOBS };
