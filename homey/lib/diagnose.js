'use strict';

/**
 * Diagnose: hvorfor lærer ikke et rom? Ren logikk — får det appen vet om rommet og enhetene
 * i det, og svarer med funn i klartekst og en rapport som kan kopieres.
 */

const TIME_MS = 3600000;
const tall = (v, n = 1) => (Number.isFinite(v) ? String(Math.round(v * 10 ** n) / 10 ** n).replace('.', ',') : '–');
// Året tas med når det ikke er i år: «4. sep.» kan ellers være over et år gammelt.
const kl = (ms) => new Date(ms).toLocaleString('no', {
  timeZone: 'Europe/Oslo', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit',
  ...(new Date(ms).getUTCFullYear() !== new Date().getUTCFullYear() ? { year: 'numeric' } : {}),
});
const varighet = (timer) => (timer >= 72 ? `${tall(timer / 24, 0)} døgn` : `${tall(timer, 0)} timer`);

/** Andelen av tiden (0–1) appen vet hva ovnen gjør, og hvordan den vet det. */
function dekning(tid) {
  const i = { maalt: 0, varmer: 0, staar: 0, ukjent: 0, uten_temp: 0 };
  for (const d of [tid && tid.i, tid && tid.forrige]) for (const [k, v] of Object.entries(d || {})) i[k] = (i[k] || 0) + v;
  const sum = Object.values(i).reduce((a, b) => a + b, 0);
  if (!sum) return null;
  return { maalt: i.maalt / sum, antatt: (i.varmer + i.staar) / sum, ukjent: i.ukjent / sum, uten_temp: i.uten_temp / sum, varmer: i.varmer / sum, staar: i.staar / sum };
}

/**
 * Funnene for ett rom, viktigst først: [{alvor: 'feil'|'advarsel'|'info', tekst}].
 * @param {object} rom {sone, termostater, tempkilde, maalere, maaling, modell, raa, tid}
 * @param {number} naa
 */
function funn(rom, naa) {
  const ut = [];
  const legg = (alvor, tekst) => ut.push({ alvor, tekst });
  const { sone, termostater = [], maalere = [], kontakter = [], maaling = {}, modell = {}, raa = {}, tid } = rom;
  const kap = (e, id) => (e && e.kap && e.kap[id]) || null;

  if (sone.aktiv === false) legg('info', 'Rommet er ikke med i motoren.');
  if (!termostater.length) return [{ alvor: 'feil', tekst: 'Ingen av termostatene i rommet finnes i Homey lenger — de er trolig lagt til på nytt og har fått ny ID. Trykk «Hent rom fra Homey-sonene» under Varme og lagre.' }];
  for (const t of termostater) {
    if (t.tilgjengelig === false) legg('feil', `${t.navn} svarer ikke i Homey${t.utilgjengelig ? ` («${t.utilgjengelig}»)` : ''}. Appen rører den ikke, og lærer ingenting mens den er borte.`);
  }

  // --- Temperaturen ---
  const tk = rom.tempkilde;
  const tkap = tk && kap(tk.enhet, tk.kap);
  if (!tk || !tkap) legg('feil', 'Rommet har ingen temperaturmåling. Uten den kan ingenting læres.');
  else {
    const alder = tkap.oppdatert ? (naa - tkap.oppdatert) / TIME_MS : null;
    // Termostatene i rommet er uenige: da avgjør valget av kilde hva appen tror om rommet.
    const temper = termostater.filter((t) => t.tilgjengelig !== false && kap(t, 'measure_temperature') && Number.isFinite(kap(t, 'measure_temperature').verdi));
    if (temper.length > 1) {
      const v = temper.map((t) => kap(t, 'measure_temperature').verdi);
      if (Math.max(...v) - Math.min(...v) >= 1.5) {
        legg('advarsel', `Termostatene i rommet måler forskjellig: ${temper.map((t) => `${t.navn} ${tall(kap(t, 'measure_temperature').verdi)} °C`).join(', ')}. Appen bruker ${tk.snitt ? 'snittet' : tk.enhet.navn}. Velg under rommet («Temperaturen leses fra») den som best viser hvordan rommet kjennes — eller snittet.`);
      }
      const finere = !tk.snitt && Number.isInteger(tkap.verdi) && temper.find((t) => t.id !== tk.enhet.id && !Number.isInteger(kap(t, 'measure_temperature').verdi));
      if (finere) legg('info', `${tk.enhet.navn} melder temperaturen i hele grader, mens ${finere.navn} melder tideler. En finere måling lærer raskere.`);
    }
    if (alder !== null && alder > 6) legg('advarsel', `Temperaturen fra ${tk.enhet.navn} er ikke oppdatert på ${varighet(alder)}. Står målingen stille, ser appen ikke at rommet varmes eller kjøles.`);
    if (!modell.laert && modell.n >= 12 && /gulv|floor/i.test(`${tk.enhet.navn} ${sone.type === 'gulv' ? 'gulv' : ''}`) && termostater.some((t) => t.id === tk.enhet.id)) {
      legg('info', `Temperaturen leses fra ${tk.enhet.navn}. Måler den gulvet og ikke lufta, stemmer ikke tallene med rommet. Velg en romføler hvis rommet har en.`);
    }
    const grovt = (raa.siste || []).length >= 6 && (raa.siste || []).every((v) => Math.abs((v.y * v.t) % 1) < 0.01 || Math.abs(Math.abs((v.y * v.t) % 1) - 1) < 0.01);
    if (grovt) legg('info', 'Temperaturen meldes i hele grader. Da tar hvert målevindu lengre tid, og læringen går saktere.');
  }

  // --- Effekten ---
  const d = dekning(tid);
  const harMaaler = maalere.some((m) => !m.henger || Number.isFinite(m.fra_teller_w));
  for (const m of maalere) {
    const p = kap(m, 'measure_power');
    if (m.tilgjengelig === false) legg('feil', `Effektmåleren ${m.navn} svarer ikke.`);
    else if (m.henger && m.erstattet) legg('info', `${m.navn} viser ${tall(p.verdi, 0)} W, men verdien har ikke endret seg siden ${kl(p.oppdatert)}. Appen ser bort fra den og bruker måleren du har valgt for rommet.`);
    else if (m.henger && Number.isFinite(m.fra_teller_w)) legg('info', `${m.navn} viser ${tall(p.verdi, 0)} W, men verdien har ikke endret seg siden ${kl(p.oppdatert)}. Appen regner effekten fra ovnens kWh-teller i stedet (${tall(m.fra_teller_w, 0)} W nå). Det er et snitt mellom hver gang telleren oppdateres, så læringen går litt saktere enn med en ekte effektmåling.`);
    else if (m.henger && kap(m, 'meter_power') && Number.isFinite(kap(m, 'meter_power').verdi)) legg('info', `${m.navn} viser ${tall(p.verdi, 0)} W, men verdien har ikke endret seg siden ${kl(p.oppdatert)}. Appen regner effekten fra ovnens kWh-teller i stedet, og venter på at telleren skal endre seg to ganger.`);
    else if (m.henger) legg('advarsel', `${m.navn} viser ${tall(p.verdi, 0)} W, men verdien har ikke endret seg siden ${kl(p.oppdatert)}. Den har sluttet å melde effekt, og appen ser bort fra den.${maalere.filter((x) => !x.henger).length ? '' : ' Rommet står dermed uten effektmåling — velg en stikkontakt med måling under rommet hvis ovnen står i en.'}`);
  }
  if (!harMaaler) {
    legg('advarsel', `Ovnen har ingen effektmåling. Appen gjetter på om den varmer ut fra settpunkt og temperatur${d ? `, og vet det bare ${tall((d.antatt) * 100, 0)} % av tiden` : ''}. Står ovnen i en stikkontakt med måling, velg den som «Effektmåler for ovnen» under rommet.`);
  } else {
    const umaalte = termostater.filter((t) => !maalere.some((m) => m.id === t.id));
    if (termostater.length > 1 && umaalte.length && maalere.every((m) => termostater.some((t) => t.id === m.id))) {
      legg('advarsel', `Bare ${termostater.length - umaalte.length} av ${termostater.length} varmekilder i rommet måles (${umaalte.map((t) => t.navn).join(', ')} måles ikke). Da ser appen bare en del av varmen, og modellen bommer.`);
    }
    if (Number.isFinite(maaling.effektW) && maaling.effektW < 15 && Number.isFinite(maaling.settpunkt) && Number.isFinite(maaling.temp) && maaling.settpunkt - maaling.temp >= 1.5) {
      legg('advarsel', `Termostaten ber om ${tall(maaling.settpunkt)} °C og rommet er ${tall(maaling.temp)} °C, men måleren viser ${tall(maaling.effektW, 0)} W. Enten måler den ikke ovnen, eller så varmer ikke ovnen.`);
    }
    const nominell = Number(sone.nominell) || 0;
    if (raa.pmaks_kw && nominell && raa.pmaks_kw > nominell * 2.5) legg('advarsel', `Måleren har vist opptil ${tall(raa.pmaks_kw, 2)} kW, men ovnen er satt til ${tall(nominell)} kW. Måler den mer enn ovnen, lærer appen feil. Rett effekten under rommet hvis ovnen virkelig er så stor.`);
    if (raa.pmaks_kw && nominell && raa.pmaks_kw < nominell * 0.3) legg('info', `Måleren har aldri vist mer enn ${tall(raa.pmaks_kw, 2)} kW, mot ${tall(nominell)} kW som er satt for rommet. Appen regner med det målte.`);
  }
  // Vindu- eller dørsensor som har stått som åpen i timevis: enten står det åpent, eller sensoren henger.
  for (const s of kontakter) {
    const c = kap(s, s.kontakt || 'alarm_contact');
    if (c && c.verdi === true && c.oppdatert && (naa - c.oppdatert) / TIME_MS > 3) {
      legg('advarsel', `${s.navn} har stått som åpen siden ${kl(c.oppdatert)}. Står døra eller vinduet virkelig åpent, taper rommet varme appen ikke kan styre. Hvis ikke, henger sensoren eller er montert omvendt — da lærer appen rommet som om det luftes hele tiden.`);
    }
  }
  // En dørsensor som ikke har meldt noe på ukevis, er trolig død: dører åpnes oftere enn det.
  for (const s of kontakter) {
    const c = kap(s, s.kontakt || 'alarm_contact');
    const sist = Math.max(0, ...Object.values(s.kap || {}).map((k) => k.oppdatert || 0));
    if (c && c.verdi !== true && sist && /dør|door/i.test(s.navn || '') && (naa - sist) / TIME_MS > 14 * 24) {
      legg('advarsel', `${s.navn} har ikke meldt noe siden ${kl(sist)}. En dør som ikke er åpnet på ${varighet((naa - sist) / TIME_MS)}, er uvanlig — sjekk batteriet og at sensoren har kontakt. Virker den ikke, ser appen ikke når døra står åpen.`);
    }
  }
  if (d && d.uten_temp > 0.2) legg('advarsel', `${tall(d.uten_temp * 100, 0)} % av tiden mangler rom- eller utetemperatur, og da læres ingenting.`);

  // --- Modellen ---
  if (modell.mangler === 'faa') legg('info', `Har bare ${modell.n} målevinduer. Det trengs tolv — vanligvis et døgn.`);
  if (modell.mangler === 'ensidig') {
    if (modell.nVarm < 3) legg('advarsel', `Har nesten ikke sett ovnen varme (${modell.nVarm} av ${modell.n} vinduer). ${harMaaler ? 'Ovnen trekker sjelden strøm — står settpunktet lavt, eller varmes rommet av noe annet?' : 'Uten effektmåling teller bare tiden rommet er minst 0,6 °C under settpunktet.'}`);
    else legg('advarsel', `Har nesten ikke sett rommet kjøle seg ned med ovnen av (${modell.nKald} av ${modell.n} vinduer). ${harMaaler ? 'Ovnen går nesten hele tiden.' : 'Uten effektmåling teller bare tiden rommet er minst 0,6 °C over settpunktet. En nattsenking på et par grader gir slike vinduer.'}`);
  }
  if (modell.mangler === 'bommer') legg('advarsel', `${Number.isFinite(modell.feil3) ? `Modellen bommer ${tall(modell.feil3)} °C når den spår tre timer fram (grensen er 1,0)` : `Modellen bommer ${tall(modell.feil)} °C i timen (grensen er 0,8)`}. Rommet får varme eller kulde appen ikke ser: en annen varmekilde, åpne dører til naborom, lufting uten sensor, eller en måler som ikke måler ovnen.`);
  if (modell.mangler === 'usikker') {
    const best = (raa.kandidater || []).find((k) => k.treghet_t === raa.valgt_treghet_t) || {};
    const grense = (best.paa_grense || []).map((id) => (id === 'r' ? 'ovnens virkning' : 'varmetapet'));
    legg('advarsel', grense.length
      ? `Tallene for ${grense.join(' og ')} har stoppet på en grense (ovnen løfter ${tall(modell.r, 2)} °C/t, tap ${tall(modell.k, 3)} per time). Da henger ikke det appen tror ovnen gjør, sammen med temperaturen.`
      : `Tallene er for usikre (ovnen løfter ${tall(modell.r, 2)} °C/t ± ${tall((best.usikkerhet || {}).r, 2)}). Det trengs flere vinduer der ovnen tydelig går og tydelig står.`);
  }
  if (modell.laert) legg('info', `Rommet er lært (${tall(modell.sikkerhet * 100, 0)} % sikker). ${Number.isFinite(modell.feil3) ? `Modellen bommer ${tall(modell.feil3, 2)} °C når den spår tre timer fram` : `Modellen bommer ${tall(modell.feil, 2)} °C i timen`}.${modell.foler > 0.7 ? ` Føleren sitter trolig på ovnen: den viser opptil ${tall(modell.foler)} °C for mye mens ovnen går.` : ''}${modell.kn > 0.02 ? ` Rommet får varme fra resten av huset (${tall(modell.kn * 100, 0)} % av forskjellen per time).` : ''}`);
  const siste = raa.siste || [];
  if (siste.length >= 6 && !modell.laert) {
    const medOvn = siste.filter((v) => v.u > 0.5);
    const uten = siste.filter((v) => v.u < 0.1);
    const snitt = (l) => l.reduce((a, v) => a + v.y, 0) / l.length;
    if (medOvn.length >= 2 && uten.length >= 2 && snitt(medOvn) <= snitt(uten) + 0.05) {
      legg('advarsel', `I de siste vinduene steg ikke temperaturen raskere med ovnen på (${tall(snitt(medOvn), 2)} °C/t) enn med den av (${tall(snitt(uten), 2)} °C/t). Det appen tror ovnen gjør, stemmer ikke med rommet.`);
    }
  }
  if ((raa.omlaeringer || 0) >= 3) legg('info', `Har lært rommet på nytt ${raa.omlaeringer} ganger fordi modellen plutselig bommet. Det tyder på at forholdene skifter (dører, ekstra varme).`);
  if (sone.aapning && !sone.aapning.length) legg('info', 'Rommet har ingen vindu- eller dørsensor. Lufting ser ut som et uforklarlig varmetap.');

  const rang = { feil: 0, advarsel: 1, info: 2 };
  return ut.sort((a, b) => rang[a.alvor] - rang[b.alvor]);
}

/** Hele diagnosen som tekst, til å lese eller kopiere. */
function somTekst(d) {
  const linjer = [`Strømstyrer ${d.versjon} — diagnose ${kl(d.ms)}`, ''];
  const tegn = { feil: '✖', advarsel: '⚠', info: '·' };
  linjer.push('== Sammendrag ==');
  for (const r of d.rom) {
    const viktigst = r.funn.find((f) => f.alvor !== 'info') || (r.modell.laert ? null : r.funn[0]);
    linjer.push(`${r.modell.laert ? '✓' : r.modell.mangler === 'faa' ? '…' : '✖'} ${r.navn}: ${r.modell.laert ? 'lært' : 'ikke lært'}${viktigst ? ` — ${viktigst.tekst}` : ''}`);
  }
  for (const r of d.rom) {
    linjer.push('', `== ${r.navn} ==`);
    for (const f of r.funn) linjer.push(`${tegn[f.alvor]} ${f.tekst}`);
    const s = r.sone;
    linjer.push(`Oppsett: ${s.type}, ${tall(s.nominell)} kW, dag ${tall(s.dag)} / natt ${tall(s.natt)} °C, program ${s.profil}, prioritet ${s.prio}${s.styrt === false ? ', styres ikke' : ''}${s.kjoligNatt ? ', kjølig natt' : ''}`);
    linjer.push(`Nå: ${tall(r.maaling.temp)} °C, settpunkt ${tall(r.maaling.settpunkt)} °C, effekt ${Number.isFinite(r.maaling.effektW) ? `${tall(r.maaling.effektW, 0)} W` : 'måles ikke'}${r.maaling.aapen ? ', vindu/dør åpen' : ''}`);
    if (r.valg) linjer.push(`Appen vil: ${Number.isFinite(r.valg.settpunkt) ? `${tall(r.valg.settpunkt)} °C` : 'rører den ikke'} — ${[r.valg.forklaring, String(r.valg.forklaring || '').includes(r.valg.grunn) ? null : r.valg.grunn].filter(Boolean).join('. ') || r.valg.handling}`);
    const dk = dekning(r.tid);
    if (dk) linjer.push(`Siste to døgn: effekt målt ${tall(dk.maalt * 100, 0)} %, antatt varmer ${tall(dk.varmer * 100, 0)} %, antatt står ${tall(dk.staar * 100, 0)} %, vet ikke ${tall(dk.ukjent * 100, 0)} %`);
    const m = r.modell;
    linjer.push(`Modell: ${m.n} vinduer (${m.nVarm} varme, ${m.nKald} kalde), ovn ${tall(m.r, 2)} °C/t, tap ${tall(m.k, 4)}/t, vind ${tall(m.kv, 4)}, annet ${tall(m.g, 2)} °C/t (morgen ${tall((m.blokk || [])[1] || 0, 2)}, dag ${tall((m.blokk || [])[2] || 0, 2)}, kveld ${tall((m.blokk || [])[3] || 0, 2)}), naborom ${tall(m.kn || 0, 3)}/t, føler på ovnen ${tall(m.foler || 0, 1)} °C, treghet ${tall(m.treghet, 2)} t, bom ${tall(m.feil, 2)} °C/t, tre timer fram ${Number.isFinite(m.feil3) ? `${tall(m.feil3, 2)} °C` : '–'}, sikkerhet ${tall(m.sikkerhet * 100, 0)} %${m.mangler ? `, mangler: ${m.mangler}` : ''}`);
    {
      const o = r.raa.omregnet;
      const ledd = { vind: 'vind', sol: 'sol', nabo: 'naborom', dogn: 'døgnprofil', foler: 'føler i ovnen' };
      if (!o) linjer.push(`  Nattlig omregning: ikke kjørt ennå (${r.raa.lagrede_vinduer || 0} vinduer lagret; trenger 80 over minst tre døgn).`);
      else if (o.avvist) linjer.push(`  Nattlig omregning ${kl(o.ms)}: forkastet — traff ${tall(o.feil3, 2)} °C tre timer fram, mot ${tall(o.gjeldende, 2)} for modellen som gjelder (${o.rader} vinduer, ${tall(o.dogn)} døgn).`);
      else linjer.push(`  Nattlig omregning ${kl(o.ms)}: ${o.rader} vinduer over ${tall(o.dogn)} døgn, treffer ${tall(o.feil3, 2)} °C tre timer fram på usette data. Ledd som hjelper: ${(o.ledd || []).map((id) => ledd[id] || id).join(', ') || 'ingen utover ovn og varmetap'}.`);
    }
    for (const k of r.raa.kandidater || []) linjer.push(`  kandidat ${tall(k.treghet_t, 2)} t: ovn ${tall(k.r, 2)} ± ${tall(k.usikkerhet.r, 2)}, tap ${tall(k.k, 4)} ± ${tall(k.usikkerhet.k, 4)}, bom ${tall(k.bom, 2)}${k.paa_grense.length ? `, på grensen: ${k.paa_grense.join(', ')}` : ''}`);
    if ((r.raa.siste || []).length) {
      linjer.push('Siste vinduer (tid · lengde · endring °C/t · pådrag · inne−ute · modellens bom):');
      for (const v of r.raa.siste) linjer.push(`  ${kl(v.ms)} · ${tall(v.t, 2)} t · ${v.y >= 0 ? '+' : ''}${tall(v.y, 2)} · ${tall(v.u * 100, 0)} % · ${tall(v.diff)} · ${v.e >= 0 ? '+' : ''}${tall(v.e, 2)}`);
    }
    for (const e of r.enheter) {
      linjer.push(`Enhet [${e.rolle}] ${e.navn} — ${e.klasse || '?'}, ${e.driver || '?'}${e.tilgjengelig === false ? ', SVARER IKKE' : ''}`);
      for (const [id, k] of Object.entries(e.kap)) {
        const ekstra = [k.min !== undefined && k.min !== null ? `min ${k.min}` : null, k.maks !== undefined && k.maks !== null ? `maks ${k.maks}` : null, k.steg ? `steg ${k.steg}` : null, k.oppdatert ? `oppdatert ${kl(k.oppdatert)}` : null].filter(Boolean).join(', ');
        linjer.push(`    ${id} = ${k.verdi === null || k.verdi === undefined ? '–' : k.verdi}${k.enhet ? ` ${k.enhet}` : ''}${ekstra ? ` (${ekstra})` : ''}`);
      }
    }
  }
  if ((d.avvik || []).length) {
    const gradnavn = { info: 'til opplysning', mulig_avvik: 'mulig avvik', varsel: 'varsel', kritisk: 'kritisk' };
    linjer.push('', '== Avvik ==');
    for (const a of d.avvik) linjer.push(`${a.grad === 'varsel' || a.grad === 'kritisk' ? '⚠' : '·'} ${a.tittel} (${gradnavn[a.grad] || a.grad}, siden ${kl(Date.parse(a.siden))}). ${a.tekst}`);
  }
  if (d.hus) {
    const h = d.hus;
    linjer.push('', '== Hus ==', `${h.modus}${h.borte ? ' (bortemodus er på)' : ''}. Hjemme: ${h.hjemme}, ute: ${h.ute}${h.ukjent ? `, ukjent: ${h.ukjent}` : ''}.`);
    if (h.borte_siden) linjer.push(`Tomt siden ${kl(Date.parse(h.borte_siden))}.`);
    if (h.borte) linjer.push(h.hjemkomst ? `Ventet hjem ${kl(Date.parse(h.hjemkomst))}.` : 'Ingen hjemkomst er satt.');
  }
  linjer.push('', '== Motor ==');
  for (const [k, v] of Object.entries(d.motor || {})) if (v !== undefined) linjer.push(`${k}: ${typeof v === 'object' && v !== null ? JSON.stringify(v) : v}`);
  linjer.push('', '== Strøm ==');
  for (const [k, v] of Object.entries(d.strom || {})) linjer.push(`${k}: ${typeof v === 'object' && v !== null ? JSON.stringify(v) : v}`);
  if (d.bereder) {
    linjer.push('', '== Bereder ==', `${d.bereder.status}. ${d.bereder.forklaring}`, `Morgensjekk: ${d.bereder.frist_tekst}`, `Oppvarming — ${d.bereder.legionella_tekst}`);
    for (const x of d.bereder.logg || []) linjer.push(`  ${kl(Date.parse(x.tid))}: slått ${x.paa ? 'på' : 'av'} — ${x.grunn}`);
  }
  if ((d.logg || []).length) {
    linjer.push('', '== Siste hendelser i læringen ==');
    for (const h of d.logg) linjer.push(`  ${kl(h.ms)}: ${h.tekst}`);
  }
  return linjer.join('\n');
}

module.exports = { funn, dekning, somTekst };
