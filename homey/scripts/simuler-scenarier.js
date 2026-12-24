#!/usr/bin/env node
'use strict';

/**
 * Kjører de 40 scenarioene (test/scenarier.js) i den simulerte boligen og skriver ut tallene.
 *
 *   node scripts/simuler-scenarier.js                    alle, som tekst
 *   node scripts/simuler-scenarier.js 2 27 35            bare disse
 *   node scripts/simuler-scenarier.js --json ny.json     lagre tallene
 *   node scripts/simuler-scenarier.js --rot ../../gammel/homey --json gammel.json
 *                                                        kjør scenarioene mot en annen utgave av
 *                                                        koden (kopier test/simbolig.js og
 *                                                        test/scenarier.js dit først)
 *   node scripts/simuler-scenarier.js --tabell ny.json gammel.json
 *                                                        Markdown-tabell, med før-tall ved siden av
 *
 * Alt her er simulert: en modell av et hus, ikke et hus. Tallene sier hvordan appen oppfører
 * seg mot modellen, og hvordan en endring i koden flytter dem. De er ikke målinger.
 */

const fs = require('fs');
const path = require('path');

const arg = process.argv.slice(2);
const ta = (navn, antall = 1) => { const i = arg.indexOf(navn); return i < 0 ? null : arg.splice(i, antall + 1).slice(1); };
const tabell = (() => { const i = arg.indexOf('--tabell'); return i < 0 ? null : arg.splice(i).slice(1); })();
const json = ta('--json');
const rot = path.resolve((ta('--rot') || [path.join(__dirname, '..')])[0]);

const FELLES = ['under_snitt', 'hoyeste_time', 'timer_over', 'skrivinger', 'vipp'];
const kort = (v) => (v === null || v === undefined ? '–' : typeof v === 'object' ? JSON.stringify(v) : String(v));

function somTabell(nyFil, gammelFil) {
  const ny = JSON.parse(fs.readFileSync(nyFil, 'utf8'));
  const gammel = gammelFil ? new Map(JSON.parse(fs.readFileSync(gammelFil, 'utf8')).map((r) => [r.nr, r])) : null;
  const par = (r, k) => {
    const n = r.tall ? r.tall[k] : undefined;
    if (n === undefined) return '';
    const g = gammel && gammel.get(r.nr) && gammel.get(r.nr).tall ? gammel.get(r.nr).tall[k] : undefined;
    return g === undefined || g === n ? kort(n) : `${kort(n)} (${kort(g)})`;
  };
  const ut = [];
  ut.push(`| Nr | Scenario | Sjekker | Under kravet, snitt °C | Høyeste time kWh | Timer over grensen | Skrivinger | Tatt tilbake |`);
  ut.push('|---:|---|---:|---:|---:|---:|---:|---:|');
  for (const r of ny) {
    const ok = r.sjekker ? `${r.sjekker.filter((x) => x.ok).length}/${r.sjekker.length}` : 'kastet';
    const g = gammel && gammel.get(r.nr);
    const gOk = g ? (g.sjekker ? `${g.sjekker.filter((x) => x.ok).length}/${g.sjekker.length}` : 'kastet') : null;
    ut.push(`| ${r.nr} | ${r.navn} | ${ok}${gOk && gOk !== ok ? ` (${gOk})` : ''} | ${FELLES.map((k) => par(r, k)).join(' | ')} |`);
  }
  return ut.join('\n');
}

async function kjor() {
  const { alle } = require(path.join(rot, 'test', 'scenarier'));
  const hvilke = arg.map(Number).filter(Number.isFinite);
  const svar = [];
  for (const s of alle) {
    if (hvilke.length && !hvilke.includes(s.nr)) continue;
    const t0 = process.hrtime.bigint();
    let r;
    try { r = await s.kjor(); } catch (e) { r = { nr: s.nr, navn: s.navn, tall: null, sjekker: null, kastet: String(e && e.message) }; }
    r.sekunder = Math.round(Number(process.hrtime.bigint() - t0) / 1e8) / 10;
    svar.push(r);
    if (json) continue;
    const feil = r.sjekker ? r.sjekker.filter((x) => !x.ok) : [];
    console.log(`${String(r.nr).padStart(2)} ${r.navn} — ${r.sjekker ? `${r.sjekker.length - feil.length}/${r.sjekker.length} sjekker` : `KASTET: ${r.kastet}`} (${r.sekunder} s)`);
    if (r.tall) console.log(`     ${Object.entries(r.tall).map(([k, v]) => `${k}: ${kort(v)}`).join(', ')}`);
    for (const x of feil) console.log(`     HOLDER IKKE: ${x.hva}${x.detalj ? ` — ${x.detalj}` : ''}`);
  }
  if (json) {
    fs.writeFileSync(json[0], JSON.stringify(svar, null, 1));
    console.log(`${svar.length} scenarioer skrevet til ${json[0]}`);
  }
  const holderIkke = svar.filter((r) => !r.sjekker || r.sjekker.some((x) => !x.ok)).length;
  process.exitCode = holderIkke && !json ? 1 : 0;
}

if (tabell) console.log(somTabell(tabell[0], tabell[1]));
else kjor().catch((e) => { console.error(e); process.exit(1); });
