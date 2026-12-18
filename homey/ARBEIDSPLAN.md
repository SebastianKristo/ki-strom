# Arbeidsplan — gjennomgang og videreutvikling av Strømstyrer

Levende dokument. Oppdateres etter hvert som oppgaver fullføres, så arbeidet kan tas opp igjen
uten å lese alt på nytt. Gren: `homey/gjennomgang` (fra `main` 0.8.16). Neste versjon: 0.8.18.

Sist oppdatert: 2026-12-18.

## Rammer som gjelder hele arbeidet

- Ingenting rulles ut til en ekte Homey, og ingen kommandoer sendes til utstyr, uten godkjenning.
- App-id, driver-id-er, Flow-kort-id-er og innstillingsnøkler endres ikke. Lagret tilstand migreres.
- Sikkerhetsrekkefølgen: 1) person- og anleggssikkerhet (frost, legionella, skålding, hovedsikring),
  2) kritiske behov, 3) komfort, 4) effektstyring, 5) økonomi, 6) læring. Lavere nivå overstyrer aldri høyere.
- Læring endrer aldri sikkerhetsgrenser. Alle kommandoer til fysisk utstyr går gjennom et eget,
  deterministisk vern.
- Det som påstås i rapporten skal være kjørt. Simulerte tall merkes som simulerte.
- Direkte henting av fhi.no, helsedirektoratet.no, nve.no, regjeringen.no, lovdata.no og api.met.no
  er sperret av nettverksreglene i utviklingsmiljøet. Kildene er lest gjennom nettsøk; se
  `docs/KILDER.md` for hva som er bekreftet og hvordan.

## Faser

| Fase | Innhold | Status |
| --- | --- | --- |
| 0 | Lese hele koden, fire uavhengige granskere, egne funn | Lesing ferdig; tre av fire granskere har levert (C gjenstår) |
| 1 | Kildesøk: legionella, DSB, Norgespris/strømstøtte/avgifter 2027, MET-vilkår, Homey SDK | Gjort (elavgift 2027 ikke bekreftet vedtatt) |
| 2 | P0 bereder: vern, ærlig status, slipp-regel, ferie, forutsetninger | Ferdig og testet (se `docs/BEREDER.md`) |
| 3 | P1–P2 motor: fordeling (varme rom som trekker), prognose resten av timen, reserve per time | Venter |
| 4 | Satser 2027 og årsskiftet | Venter |
| 5 | Vær: vilkår, posisjon, lært prognoseavvik | Venter |
| 6 | Lært trinn og råd, læringsoversikt i innstillingene | Venter |
| 7 | Bekreftede funn fra granskerne | Venter på rapportene |
| 8 | Scenariotester og simulering før/etter | Venter |
| 9 | Dokumentasjon, versjon 0.8.18, validering, push, sluttrapport | Venter |

## Funn (P0 kritisk sikkerhet … P4 senere)

Status: ☐ åpen, ◐ pågår, ☑ rettet og testet, ✗ forkastet (med grunn).

### P0 — sikkerhet

- ☑ **B1 Bereder kan bli stående av når appen slutter å styre.** `HusKobling._bryter` skriver ikke
  i skyggemodus eller når motoren er deaktivert. Har appen slått releet av og brukeren så slår på
  skyggemodus (eller deaktiverer), blir berederen stående av uten varsel — også når
  legionellafristen passerer, mens statusen sier «Tvungen kjøring». Tiltak: slipp releet PÅ ved
  overgangen, og vis sann status.
- ☑ **B2 Appen sier «Legionellasikringen er bekreftet» / «Sikret» uten grunnlag.** Den måler ikke
  temperatur; den ser bare at termostaten kobler ut. Tiltak: status BEKREFTET / ANSLÅTT / UKJENT /
  FEIL som beskriver det som faktisk er observert, og aldri ordet «legionellasikret».
- ☑ **B3 Lastflytting er på som standard så snart et relé er valgt**, uten at det er avklart at
  det er forsvarlig for berederen. Tiltak: releet står på hele tiden til forutsetningene er
  bekreftet (termostat ≥ 70 °C, fast montert relé, effektmåling, sikring mot Homey-utfall).
- ☑ **B4 Ferie lar berederen stå av i opptil seks døgn** (`ferieHvil`, `maksDager − 1`). FHI
  (rapport 2015:1): berederen bør ikke stå avslått over lengre tid, f.eks. i ferier. Tiltak:
  fravær hindrer ikke den daglige oppvarmingen; tak på timer mellom bekreftede oppvarminger.
- ☑ **B5 Ingen sikring mot at appen stopper mens releet er av.** `onUninit` lagrer bare. Tiltak:
  slipp releet PÅ i `onUninit` (beste evne), og dokumenter at krasj/strømbrudd på Homey ikke kan
  dekkes av appen — krever auto-på i releet.
- ☑ **B6 Et element som dør midt i en oppvarming gir samme signatur som termostat-utkobling.**
  Tiltak: uvanlig kort oppvarming etter lang hvile gir ANSLÅTT, ikke BEKREFTET, og varsel om det
  gjentar seg.

Slik ble B1–B7 løst (kode: `lib/vvbvern.js`, `lib/vvb.js`, `kobling/hus.js`, `app.js`; tester:
`test/vvbvern.test.js`, `test/vvb.test.js`, `test/berederkobling.test.js`, `test/app.test.js`):
releet står på til fire forutsetninger er bekreftet; hver av-kommando går gjennom
`vvbvern.slippGjennom`; tak på 36 timer mellom observerte fulle oppvarminger; ferie stopper
ingenting; status BEKREFTET / ANSLÅTT / UKJENT / FEIL; releet slippes PÅ når appen slutter å
styre (skyggemodus, deaktivert, automatikk av, relé byttet, `onUninit` etter beste evne).
Gjenstående begrensning som ikke kan løses i appen: Homey som krasjer eller mister strøm mens
releet er av — krever auto-på i releet (`docs/BEREDER.md`).

### P1 — feil som gir galt resultat

- ☐ **M1 Varme rom som trekker strøm regnes ikke med i timen.** Rom på måltemperatur med målt
  effekt teller ikke i `tilgjengelig`, `forventetKw` eller `ledig_kw`, og kan ikke senkes. Bilen
  kan få effekt som ikke finnes.
- ☐ **S1 Satsene for 2027 mangler.** Norgespris 45 øre og strømstøtteterskel 79 øre er fastsatt
  i forskrift 15.12.2026. Uten dem regner appen 2027 med 2026-terskelen og uten Norgespris-pris.

### P2 — svakheter

- ☐ **M2 Forbruksprognosen er et 15-minutters punktvarsel brukt som resten av timen**, lært av
  punktprøver, med én felles reserve. Simulert gevinst av ny metode: ca. 13 % lavere feil og
  ca. 30 % mindre reserve ved samme treffrate (to frø, syntetisk last — ikke målt i hus).
- ☑ **B7 Uten effektmåling på releet tvinges berederen på for godt etter `maksDager`** — trygt,
  men statusen sier «Tvungen kjøring» uten å forklare hvorfor.
- ☐ **V1 Posisjonen sendes til MET med fire desimaler** (ca. 10 m). To desimaler (ca. 1 km) holder
  for et varsel i 2,5 km rutenett.
- ☐ **V2 Værhentingen bruker ikke `Expires`/`If-Modified-Since`** (MET ber om det).

### P3 — forbedringer

- ☐ **A1 `timeforbruk` skrives til innstillingene hvert minutt** (unødig slitasje/last).
- ☐ **M3 Ved månedsstart forsvares et trinn huset ikke klarer.** Lær husets uunngåelige topper,
  og gi råd når grensen står lavere enn trinnet tåler.
- ☐ **V3 Lært prognoseavvik** per time på døgnet mot uteføleren.
- ☐ **U1 Læringsoversikt** i innstillingene: forbruksmønster, treffsikkerhet, hva som er lært.
- ☐ **P1 Helligdager** regnes som helg i forbruksmønsteret.

### P4 — senere

- Vindretning i rommodellen, to biler på én lader, `/priser` fra lokal midnatt (ikke godkjent),
  temperaturføler på berederen som tilleggskilde, faser.

## Funn fra granskerne

Fire uavhengige gjennomganger (strøm/pris, hus/bereder/lading, romlæring/varmeplan,
innstillinger/API/widgeter). Hvert funn etterprøves mot koden før det rettes, og føres inn her.
Granskernes prøveskript ligger i arbeidsmappa (`granskA`–`granskD`), ikke i prosjektet.

### D — innstillinger, API og widgeter (rapport mottatt; R = gransker gjenskapte, T = sporet i koden)

- ☐ **D1 (P1, R) Mislykket lasting + lagring tømmer innstillingene.** `settings/index.html`
  ~806 (`m = m || {}`), ~1039 (`h = h || {}`), ~1386–1397 ser bort fra GET-feil, tegner tomt
  skjema, og «Lagre» skriver det. Varme: aktiv false, 0 rom. Hus: personer, relé, lader, lys
  borte. Strøm: måler og nettselskap null. Tiltak: vis feil + prøv igjen, sperr lagreknappen,
  send aldri felt fra en liste som ikke ble lastet.
- ☐ **D2 (P1, R) «Laveste bortetemperatur» virker ikke.** Lagres i hus-innstillingene
  (`index.html` ~393, `lib/hus.js` 29), men `bortetemp()` leser motorens (`lib/motor.js` ~547/550).
- ☐ **D3 (P0/P1, R) Tomt felt «Dag (°C)» lagres som 0** (`index.html` ~717–718, ~759;
  `kobling/motor.js` ~73–75 lagrer uten kontroll). Termostaten settes til 5 °C utenfor
  skyggemodus. Tiltak: avvis tomme/urimelige verdier i skjemaet OG på tjenersiden.
- ☐ **D4 (P2, R) Nyinstallert teller standard-nettselskapet (Elvia) som valgt**
  (`lib/stromkalkulator.js` 37 + `app.js` innstillinger() mot `index.html` ~1330, ~1388).
- ☐ **D5 (P1, R) Veiviseren overskriver nyere innstillinger** (`index.html` ~1326
  `if (v.lastet) return`; ~1245 tilbyr bare 2/5/10/15/20, så lagret `maalTrinnKw` 7 blir null).
- ☐ **D6 (P1, R) Veiviserens «Norgespris» slutter å virke 1.1.2027**: sender bare
  `harNorgespris` (`index.html` ~1303); `lib/norgespris.js` godtar det bare for 2026.
- ☐ **D7 (P2, R) «Ingen» kan ikke lagres** (`index.html` ~649–650 `innst.x || first`, ~934).
- ☐ **D8 (P2, T) Prisområde kan ikke settes** selv om tjenersiden støtter `prisomraade`
  (`api.js` 13, `lib/stromkalkulator.js` 106/136). «Glitre Nett» står som NO1, «Egendefinert» er låst NO1.
- ☐ **D9 (P2, R) Oversikten blir gammel**: bare `visHjem` går på 30 s-timeren (`index.html` ~1212).
- ☐ **D10 (P2, R) Ulagrede romendringer forsvinner** (`index.html` ~1138 `tegnRom()` etter
  hus-lagring uten `lesRom()`; ~845 erstatter `rom` med forslag).
- ☐ **D11 (P2, R) Navn settes inn uten koding i `valg()`** (`index.html` ~689; rå navn ~889, ~893, ~943).
- ☐ **D12 (P3, R) Widgeter:** (a) fast høyde klipper med 8 rom, (b) «Pris nå» ulik mellom
  strompris (marginal) og hus/oversikt (`pris.total`), (c) effektmaaler utelater berederen,
  (d) «Feil: …» fjernes aldri etter senere suksess (seks widgeter).
- ☐ **D13 (P3, R/T) Feil tekster:** «Bereder: Varmer. Varmer. …» (`index.html` ~1023 + status),
  «Sikret» rett etter valg av relé (rettes av B2), README lover overstyring «fra en widget»,
  hjelpetekst ~323 sier «noen timer», prisnotat ~1193 sier «strømstøtte» med Norgespris.
- ☐ **D14 (P3, R) Veiviserens romside hopper til toppen hvert tick** (`index.html` ~1345 → ~1285).
- Ikke bekreftet: «Lagre strøm» gir kort falsk «måleren gir ingen verdier» (`app.js` ~107 nuller
  `this.siste` før `regnNaa()`); klokkeslett i telefonens tidssone (~667, ~799, ~1019, ~1026);
  tomme tallfelt på hus-fanene beholder gammel verdi men viser «Lagret ✓»; `#melding` nederst.
- Ideer: spør om månedens tre topper i veiviseren; «sist oppdatert»-stempel; ranger hovedmåler
  først; fast bekreftelse (toast) + feillinje; merk antakelser som antakelser; dynamisk høyde.

### B — hus, bereder og lading (rapport mottatt; alt under «bekreftet» er gjenskapt av granskeren)

Linjenumrene gjelder `main` 0.8.16 (før mine endringer). Prøveskriptene ligger i
arbeidsmappa `granskB/` (`r1`–`r15`), og kjøres med `KI_ROT=<mappa med homey/>`.

- ☑ **G1 (P1) Berederens målte trekk telles ingen steder.** `kobling/hus.js` ~150 (nå ~191)
  trekker målt effekt fra reservasjonen OG legger den i `annetStyrtW` (ut av husets last).
  Bereder 2 kW fra kl. 22, grense 3,0 kWh: motoren viser forventet 0,8 kW og 1,85 ledig mens
  måleren står på 2,8; timen endte på 3,52 kWh. Uten fratrekket: 2,79. (`r2b`)
- ☐ **G2 (P1) Bil under minstenivå lader selv om timen er full.** `fordel()` (`lib/motor.js`
  ~595, ~606) klipper negativ balanse til 0 når et rom er senket; `etterMotor` legger
  `forrangKw` tilbake. Hus 2,5 kW, grense 3,0, ett senket rom: lader på 60/60 min, 3,88 kWh. (`r13`)
- ☑ **G3 (P2) Reservasjonen holder av `nominellKw` for et relé som bare står PÅ** (uten måler
  med «alltid på», automatikk av eller bortemodus: 2 kW døgnet rundt; med måler: til første
  trekk; uten måler etter dag 7: for godt). Utvider B7. (`r14`, `r1`)
- ☐ **G4 (P2) `Lading.forrang()` holder av 1,38 kW som `vurder()` ikke bruker** (`lib/lading.js`
  ~133–147): (a) minSoc over startUnder og 79 % etter full, (b) «billigste timer» utenfor valgte
  timer, (c) bil borte uten tilkoblet-føler — hver «endre» nullstiller `sist_endret`, så
  15-minutters­prøven aldri slår til, (d) lader stående på ved innplugging gir 2 t hvile. (`r5`)
- ☐ **G5 (P2) Laderen slås av og på uten minstetid** (`lib/lading.js` ~261–267): 41 skift på én
  kveld med en ovn som sykler. Tiltak: minste av-tid og på-tid, unntatt ved rød/kritisk. (`r6`)
- ☐ **G6 (P1) Bortemodus som starter på hjemkomstdagen etter klokkeslettet** bruker dagens
  passerte tidspunkt (`lib/hus.js` ~195–201, ~143–151): «Ingen kom til planlagt tid» → ferie →
  ingen forvarming neste søndag. Og «bort»-svaret på helgespørsmålet brukes om igjen
  (`lib/hus.js` ~124–129): bortemodus slått av for hånd kommer tilbake innen et minutt. (`r7`, `r7b`)
- ✗ **G7 Hvilen i ferie endte i «utenfor vinduet»** — bortfaller, hvilen er tatt bort (B4).
- ☑ **G8 (P2) Oppvarmingstiden regnes fra releet slås på, ikke fra første trekk** (`lib/vvb.js`
  ~341, ~347): en dusj kl. 04:35 gir 431 min, `behovMin` 195 → 532, og neste netter starter
  kl. 22 med «må starte nå». Tiltak: regn fra første trekk til termostaten kobler ut. (`r4`)
- ☐ **G9 (P2) `tilkoblet === false` sletter «billigst»/«nå» også før bilen plugges inn**
  (`lib/lading.js` ~235). Tiltak: slett bare ved overgang tilkoblet → frakoblet. (`r12`)
- ☐ **G10 (P1) `settHjemkomst` lagrer NaN** (`lib/hus.js` ~219–231; POST `/hjemkomst`
  `{tid: "2026-12-20"}`): `Hus.bilde()` kaster hvert tick, og ingenting styres før omstart.
  Tiltak: avvis ugyldig tid før noe endres. (`r8`)
- ☐ **G11 (P3) «Forvarmer»-varselet kommer 22 timer for tidlig** (`kobling/hus.js` ~120), og
  sommertid: fast hjemkomst et døgn for sent kl. 23–24 natt til skiftet i mars, frist ±1 t. (`r9`, `r15`)
- Ikke bekreftet: `verdi()` ser bort fra `available` (frakoblet relé/lader beholder siste effekt);
  `satt_trinn` lagres bare hvert femte minutt; håndklevarmeren skriver bare i 15 min etter et
  skifte; uten effektmåler på laderen antas full trinneffekt.
- Ideer: lær bereder-kWh og tid fra første trekk per ukedag og legg oppvarmingen i den
  billigste blokka som rekker fram til første morgentrekk; lær vanlige hjemkomsttider per
  ukedag for 3–12 timers fravær; lær bilens behov og avreisetid (minSoc som frist «X % innen
  07:00»); lær kW per ampere; skill tur fra ærend; anslå gjenværende varmtvann.

### A — strømkalkulator og prisdel (rapport mottatt; alt under er gjenskapt av granskeren)

Linjenumrene gjelder `08c5d40`. Prøveskriptene ligger i arbeidsmappa `granskA/`. Granskerens
prototype for AB, AC og AH: `granskA/prototype_BCE.patch`.

- ☐ **AA (P1) En frossen eller frakoblet måler behandles som levende.** `app.js` ~146–168,
  ~209–220; `lib/maalerkilde.js` 31; `lib/stromkalkulator.js` ~291–297. Avleste verdier har
  ingen ferskhetskontroll; etter to timer integreres den gamle watten. Leser faller ut på
  6000 W i 13,5 t med reell last 1,5 kW: 68,91 kWh ført (riktig 22,50), falsk døgnmaks 6 kW,
  trinn 5–10 i stedet for 2–5. Motoren styrer på samme frosne watt (`kobling/motor.js` ~206).
  Tiltak: bruk effekt bare mens måleren lever (enheten tilgjengelig, nyeste `lastUpdated`
  innen 15 min), ellers kilde «ingen»; ved retur føres registerdifferansen minus det effekten
  førte. (`frosset_maaler.js`)
- ☐ **AB (P1) 90-minutters stilleprøven stempler en gammel registerverdi som fersk.**
  `lib/stromkalkulator.js` ~239–242, matet fra `app.js` ~218. Timeregister, jevn 3 kW, én
  ramme tapt: timen 12–13 = 6 kWh, trinn 5–10. (`timeregister_tapt_ramme.js`, `fuzz2.js`: 156
  falske topper.) Tiltak: skriv den bare når måleren lever og huset er i ro (≤ 150 W).
- ☐ **AC (P1) En time lukkes som «mangler» fem minutter etter slutt og regnes aldri på nytt.**
  `lib/timemaler.js` ~132–133. 7 kW-time 17–18 med måleren stille 17:55–18:07 får ingen
  verdi; døgnmaks viser 2,27 kW. Tiltak: merk raden som ventende, regn når en prøve kommer
  innen `MAKS_GAP_SEK`. (`kort_utfall_ved_timeskiftet.js`)
- ☐ **AD (P1) Spotpris-lageret er ikke knyttet til prisområde.** `lib/spotpris.js` ~88–90, 106;
  `app.js` ~46–51. Ny bruker starter med NO1 (Elvia), velger NO4-selskap: NO1-priser resten av
  dagen og hele neste. Tiltak: lagre området med prisene; tøm ved bytte. (`prisomraade_bytte.js`)
- ☐ **AE (P1) Nullpunktet overlever bytte av det som måles.** `app.js` ~37, ~113–128, 139, 210.
  (a) Nytt register 60 kWh høyere: 68 kWh ført (riktig 8), døgnmaks 62 kW. (b) I effektmodus
  mater hver omstart/lagring registeret mot den syntetiske telleren: 49 kWh fantom, eller
  timens topp strykes. Tiltak: lagre kildenøkkel (enhet, kapabilitet, kilde); `byttKilde` ved
  endring. (`bytt_register_i_innstillinger.js`, `omstart_i_effektmodus.js`, `lagre_i_effektmodus*.js`)
- ☐ **AF (P2) Registerverdi lest ved oppstart stemples med lesetidspunktet.** `app.js` ~122,
  134. Timeregister, appen nede 11:30–12:20: 2,23 og 3,77 i stedet for 3 og 3. Tiltak: bruk
  kapabilitetens `lastUpdated`. (`omstart_timeregister.js`)
- ☐ **AG (P1) Negativ watt i effektmodus returnerer uten å oppdatere `sist_effekt`.**
  `lib/stromkalkulator.js` ~210. Import 2 kW 1 min, eksport 1 kW 4 min, gjentatt: 8 kWh ført
  (riktig 1,60). Tiltak: regn negativ som 0 W. (`effekt_negativ.js`)
- ☐ **AH (P2) Måneden ruller på et tick før en sen differanse kommer.**
  `lib/stromkalkulator.js` ~303, ~317–322. November 153,99 (riktig 162), desember får de 8.
  Tiltak: før biter datert i forrige måned inn i `t.forrige`. (`maanedsskifte_timeregister.js`)
- ☐ **AI (P2) Dagsloggen mister det som føres etter midnatt.** `app.js` ~246;
  `lib/dagslogg.js` 20. Timeregister: hver dag mangler timen 23–24. Tiltak: behold den ferdige
  dagen og skriv den først.
- ☐ **AJ (P2) `estimert_kr` deler på forløpt kalendermåned, ikke på målt tid.**
  `lib/stromkalkulator.js` ~504, ~613. Installert den 20.: 643 kr vist, ca. 2138 i den takten.
  Tiltak: del på andelen målt siden `startet_ms`. (`estimat_delmaaned.js`)
- ☐ **AK (P1) `Number(null)` fra registerlytteren blir 0 kWh:** straks effektmodus, en
  7 kWh-time får ingen topp. `app.js` ~120. Tiltak: se bort fra null. (`null_fra_lytter.js`)
- ☐ **AL (P3) `trinnfeil` blir stående etter at feltet tømmes** (`lib/stromkalkulator.js`
  ~118–126; `trinnfeil.js`), og Norgespris-kunde uten spotpriser får falsk «kWh uten spotpris»
  (`lib/kostnad.js` 66; `norgespris_uten_spot.js`).
- Ikke bekreftet: kvarterspriser ville blitt ført per kvarter mens husholdninger avregnes på
  timesnitt (sovende: API-et gir 24 timerader); oppoverhopp inntil 100 kWh føres på én gang;
  register som nullstilles daglig gir timen 00–01 uten verdi.
- Ideer: timebok (kWh per klokketime, to måneder) som kroner regnes ut fra, så manglende
  priser og sene satser kan prises om; integrer effekt på hver lytterhendelse; la brukeren
  rette en døgnmaks; merknad når katalogens nettleie er fra i fjor (bare BKK har 2027);
  `fastledd_per_kwh` er kr per time og hører ikke hjemme i `pris.total`.
- Sjekket uten funn: 23/25-timersdøgn, 40-dagers referanseregnskap, `takForIdag`,
  omstart gir samme resultat (fuzz), størrelsen på lagret tilstand.

### C — romlæring og varmeplan

Ikke ferdig.

## Beslutninger

- **Prognosen:** enkel variant velges — mønster av 5-minutters snitt, snitt for resten av timen
  med én lært ρ, etterprøving ved timeslutt, reserve per time på døgnet. Fortegnsdeling og
  fersk/etablert ga ingen målbar gevinst og bygges ikke.
- **Bereder:** tryggeste tilstand er PÅ. Alt som er usikkert ender der.
- **Ferie:** flerdøgns hvile tas bort. Besparelsen er varmetapet fra en ubrukt tank (omkring
  1–2 kWh i døgnet), og veier ikke opp for at tanken havner i vekstområdet.

## Kjørte kontroller

| Når | Hva | Resultat |
| --- | --- | --- |
| før arbeidet | `npm test` på `main` 0.8.16 | 210 bestått (fra forrige økt, ikke kjørt på nytt ennå) |
| 2026-12-18 | Prognoseforsøk, to frø, 70 døgn syntetisk last | se M2 |
| 2026-12-18 | `npm test` etter berederpakken (vern, styring, kobling, innstillinger, sensorer) | 236 bestått, 0 feilet |
