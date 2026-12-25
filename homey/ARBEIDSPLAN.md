# Arbeidsplan — gjennomgang og videreutvikling av Strømstyrer

Levende dokument. Oppdateres etter hvert som oppgaver fullføres, så arbeidet kan tas opp igjen
uten å lese alt på nytt. Gren: `homey/gjennomgang` (fra `main` 0.8.16). Neste versjon: 0.8.18.

Sist oppdatert: 2026-12-25.

> **24. desember 2026:** utviklingsmiljøets container ble byttet ut midt i arbeidet. Alt som var
> sendt inn og dyttet til GitHub (til og med `c340046`) er intakt. Scenariosamlingen og
> omleggingen av fordelingen var ikke sendt inn, og gikk tapt — se «Containerbyttet» nederst.
> Fra da er hvert steg sendt inn og dyttet med en gang.
>
> **Etter at eieren sa ja:** simulatoren, de 40 scenarioene, rettingene av F1, F2, F3, F6 og F9
> og omleggingen av fordelingen er bygget på nytt (`f9b2f19` … `59475e5`). Se «Bygget på nytt»
> nederst og `docs/SCENARIER.md`.

## Rammer som gjelder hele arbeidet

- Ingenting rulles ut til en ekte Homey, og ingen kommandoer sendes til utstyr, uten godkjenning.
- App-id, driver-id-er, Flow-kort-id-er og innstillingsnøkler endres ikke. Lagret tilstand migreres.
- Sikkerhetsrekkefølgen: 1) person- og anleggssikkerhet (frost, legionella, skålding, hovedsikring),
  2) kritiske behov, 3) komfort, 4) effektstyring, 5) økonomi, 6) læring. Lavere nivå overstyrer aldri høyere.
- Læring endrer aldri sikkerhetsgrenser. Alle kommandoer til fysisk utstyr går gjennom et eget,
  deterministisk vern.
- Det som påstås i rapporten skal være kjørt. Simulerte tall merkes som simulerte.
- Kildene: fram til 24. desember var direkte henting av fhi.no, helsedirektoratet.no, lovdata.no og
  api.met.no sperret i utviklingsmiljøet, og alt ble lest gjennom nettsøk. Den nye containeren
  slipper dem gjennom, og alt er lest på nytt på sidene selv 24. desember. Bare regjeringen.no
  avviser fortsatt automatisk henting. `docs/KILDER.md` sier for hver kilde hvordan den er lest.

## Faser

| Fase | Innhold | Status |
| --- | --- | --- |
| 0 | Lese hele koden, fire uavhengige granskere, egne funn | Ferdig; alle fire granskerne har levert |
| 1 | Kildesøk: legionella, DSB, Norgespris/strømstøtte/avgifter 2027, MET-vilkår, Homey SDK | Gjort gjennom nettsøk 18.12, og lest på nytt på sidene selv 24.12 (`docs/KILDER.md`). Elavgiften for 2027 er vedtatt |
| 2 | P0 bereder: vern, ærlig status, slipp-regel, ferie, forutsetninger | Ferdig og testet (se `docs/BEREDER.md`) |
| 3 | P1–P2 motor: fordeling (varme rom som trekker), prognose resten av timen, reserve per time | Ferdig og testet (`318ce4e`, `a3b6f03`) |
| 4 | Satser 2027 og årsskiftet | Ferdig og testet (`fc03f98`) |
| 5 | Vær: vilkår, posisjon, lært prognoseavvik | Ferdig og testet (`45fa393`) |
| 6 | Lært trinn og råd, læringsoversikt i innstillingene | Ferdig og testet: holdbar timegrense (`12697f0`), råd om effekttrinn (`f8ee5e0`), visning i innstillingene (`c340046`) |
| 7 | Bekreftede funn fra granskerne | Ferdig og testet: B (`64d1e9a`, `00e14e8`), C (`e62f60c`), A (`648b1ad`), D (`05fb568`). Lading en del av timen (`c750658`, `62b22d8`) kom til underveis |
| 8 | Scenariotester og simulering før/etter | ☑ `scripts/simuler-trinn.js`, `scripts/simuler-prognose.js` og `scripts/simuler-scenarier.js`. De 40 scenarioene gikk tapt ved containerbyttet og er bygget på nytt: `test/simbolig.js` (simulert bolig), `test/scenarier.js` (40 scenarioer, 264 sjekker), `test/scenarier-a … -d.test.js`, `docs/SCENARIER.md` med tall før og etter |
| 8b | Funn fra scenariotestene (F1–F18) | ☑ F4, F5, F7, F8 og F10 (`43f790d`, `fe7f06b`, `2814648`, `e5d0b65`). F1 og F9 bygget på nytt i `1b8b2f8`, F2, F3 og F6 i `2c5484c`. Nye funn fra scenarioene: F14 (`1a80466`), F15, F16 og F17 (`3f108a9`). **Åpent:** F18 — etter lang ferie i kulde rekker ikke de minst viktige rommene opp til hjemkomst (appen sier nå fra om det) |
| 8c | Det som ikke avhenger av det tapte | Ferdig og testet: A1 (`104727b`), berederens frist ved klokkeskift (`a045686`), F11 validering av utemåler, vind og ovnseffekt (`4dc766e`), F12 vakt og nødregulering når styringen svikter (`e9cd350`), F13 lagring i det berederen og laderen slås av og på (`fff735d`), B8 ingen flytting av berederens oppvarming uten sikring i releet (`9342043`), kildene lest direkte og elavgiften for 2027 bekreftet |
| 9 | Dokumentasjon, versjon 0.8.18, validering, push, sluttrapport | Versjon 0.8.18 satt og validert for publisering (`b79d0a6`). Sluttrapporten: `docs/RAPPORT.md` |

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
- ☑ **B4 Ferie lar berederen stå av i opptil seks døgn** (`ferieHvil`, `maksDager − 1`). Tiltak:
  fravær hindrer ikke den daglige oppvarmingen; tak på timer mellom bekreftede oppvarminger.
  *Grunnlaget er rettet 24.12:* rådet «berederen bør ikke stå avslått over lengre tid, f.eks. i
  ferier» var tilskrevet FHIs veiledning fra 2015, men finnes ikke på noen gjeldende offisiell
  side. Regelen står, og begrunnes nå med det som er lest hos Helsedirektoratet (tanker som
  holdes under 65–70 °C for å spare energi; anlegg som har stått ubrukt i over en uke).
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

- ☑ **B8 Eieren kunne «godta» å stå uten sikring i releet, og appen flyttet da oppvarmingen**
  (eget funn 24.12, ved gjennomlesing mot oppdraget: «Hvis dette ikke kan garanteres med
  eksisterende maskinvare, skal begrensningen beskrives og den aktuelle av/på-styringen ikke
  aktiveres»). Krasjet Homey mens releet var av, ville ingenting slått det på igjen.
  *Rettet (`9342043`):* forutsetningen er bare oppfylt når releet slår seg på av seg selv. Svaret
  «Releet har ingen slik sikring» kan lagres, men da står releet på. Valget fantes bare på denne
  grenen, aldri i en utgitt versjon. `test/vvbvern.test.js`, `test/app.test.js` (begge feilet mot
  koden før) og `test/innstillinger-skjema.test.js`.
- ◐ **B9 Ingen kilde dekker at en bereder står av det meste av døgnet** (funn 24.12, da kildene
  ble lest direkte). FHI: termostat minst 70 °C, hold varmtvannet varmt (minst 60 °C). En
  seniorrådgiver i FHI til NRK i 2022: å slå av «i noen timer» er ikke nok til at legionella
  vokser. Helsedirektoratet (for virksomheter, ikke private hjem): vannet ut fra berederen bør
  ikke være under 55 °C i mer enn 20 minutter per dag. Appens måte å flytte oppvarmingen på
  (releet av utenom nattvinduet) går lenger enn dette dekker, og appen måler ikke temperatur.
  *Gjort:* flyttingen er av som standard (fra B3), og innstillingene, `README.md` og
  `docs/BEREDER.md` sier nå dette rett ut før eieren slår den på. *Åpent, og eierens valg:* la
  flyttingen stå som et opplyst valg, ta den helt bort, eller bygge en mildere variant der
  releet bare er av noen få timer i døgnet (dyreste timer / trang time). Ikke bygget.

### P1 — feil som gir galt resultat

- ☑ **M1 Varme rom som trekker strøm regnes ikke med i timen.** Rom på måltemperatur med målt
  effekt teller ikke i `tilgjengelig`, `forventetKw` eller `ledig_kw`, og kan ikke senkes. Bilen
  kan få effekt som ikke finnes.
  *Rettet (`318ce4e`):* målt trekk glattes (τ 20 min, fryses mens rommet holdes nede) og regnes
  med; varme rom som trekker fordeles og senkes som andre, etter rom som trenger varme i samme
  prioritet. `test/fordeling.test.js` (15 tester; 14 feiler mot koden før).
- ☑ **K1 En enhet Homey melder som utilgjengelig, leses som om den lever** (eget funn, og
  granskernes CD). Termostat, føler og effektmåler som har falt ut, ga sin siste verdi videre
  som en måling: motoren styrte og lærte på en temperatur som kunne være timer gammel, og regnet
  en ovn som «trekker» uten at noe ble målt. *Rettet (`b9c5519`):* `MotorKobling.verdi` gir
  `null` for utilgjengelige enheter og for tomme verdier, effekt fra kWh-teller likeså, og
  settpunktet leses fra første termostat som svarer. `test/kobling-motor.test.js` (7 tester;
  alle feiler mot koden før).
- ☑ **S1 Satsene for 2027 mangler.** Norgespris 45 øre og strømstøtteterskel 79 øre er fastsatt
  i forskrift 15.12.2026. Uten dem regner appen 2027 med 2026-terskelen og uten Norgespris-pris.
  *Rettet (`fc03f98`):* 2027 i tabellene i `lib/avgifter.js`. Elavgiften (7,32 øre) sto først
  som foreløpig, fordi vedtaket ikke var funnet. 24.12 er Stortingets vedtak lest på Lovdata
  (FOR-2026-12-14-2941 § 2: 7,32 øre per kWh), og merket er tatt bort. Mekanismen for foreløpige
  satser står igjen og er testet med et oppdiktet år.
  2028 og senere har ingen sats: da er Norgespris-beløpene ukjente, aldri fjorårets.
  `test/avgifter.test.js` (5 tester) og årsskiftetestene i `test/stromkalkulator.test.js`.

### P2 — svakheter

- ☑ **M2 Forbruksprognosen er et 15-minutters punktvarsel brukt som resten av timen**, lært av
  punktprøver, med én felles reserve.
  *Rettet (`a3b6f03`):* `lib/profil.js` skrevet om — snitt for resten av timen, etterprøvd ved
  timeslutt, reserve per time på døgnet, gammel tilstand tas over. Simulert (70 døgn syntetisk
  last, 14 døgn innkjøring, frø 7/21/99, gammel modul mot ny): RMS-feil 0,421→0,363,
  0,385→0,337, 0,435→0,374 kW; snittreserve 0,504→0,357, 0,488→0,346, 0,536→0,373 kW; andel
  timer over reserven 5,5→5,0, 5,6→5,2, 6,0→5,5 %. Ikke målt i et ekte hus.
- ☑ **B7 Uten effektmåling på releet tvinges berederen på for godt etter `maksDager`** — trygt,
  men statusen sier «Tvungen kjøring» uten å forklare hvorfor.
- ☑ **V1 Posisjonen sendes til MET med fire desimaler** (ca. 10 m). To desimaler (ca. 1 km) holder
  for et varsel i 2,5 km rutenett. *Rettet (`45fa393`).*
- ☑ **V2 Værhentingen bruker ikke `Expires`/`If-Modified-Since`** (MET ber om det).
  *Rettet (`45fa393`):* venter til `Expires` og minst 30 min, spør med `If-Modified-Since`,
  tåler 304, venter 2 t etter 429 og 12 t etter 403, og husker dette over en omstart.

### P3 — forbedringer

- ☑ **A1 `timeforbruk` skrives til innstillingene hvert minutt** (unødig slitasje/last).
  *Rettet:* lagres med resten av tilstanden — hvert femte minutt, ved timeskift og når appen
  stopper. Etter en omstart fylles tiden siden sist lagring med effekten fra da (som før, inntil
  20 minutter). Test i `test/app.test.js`.
- ☑ **M3 Ved månedsstart forsvares et trinn huset ikke klarer.** Lær husets uunngåelige topper,
  og gi råd når grensen står lavere enn trinnet tåler. *Bygget i to deler:*
  (1) **Holdbar timegrense** (`12697f0`): grensen er det hver gjenstående dag i måneden kan ende
  på uten at snittet av de tre høyeste går over trinnet (`fastledd.holdbarGrense`,
  `kalk.holdbartTak`), ikke det dagen i dag tåler alene. Før brukte de to første dagene opp
  slakken, og resten av måneden lå på «Laveste grense». Simulert (`scripts/simuler-trinn.js`,
  300 syntetiske måneder per tilfelle, ikke målt): et lite hus uten elbil holder trinnet under
  5 kW i 25 → 43 % av månedene i mildt vær, 6 → 21 % i normalt, 1 → 6 % i kaldt. Hus som ikke
  kan holde trinnet uansett, får litt mer utsatt varme (14,5 → 16,6 kWh i måneden) — det er
  dem rådene under er til for. `test/trinn.test.js` (5 tester).
  (2) **Råd om effekttrinn** (`f8ee5e0`, `lib/trinnraad.js`): regnskap over hvor lenge varmen
  senkes og for hvilken grense, hvor lenge bilen venter, døgnets høyeste time av det appen ikke
  styrer, og hvordan månedene endte. Seks råd i klartekst med tallene bak. Rådene endrer ingen
  innstilling; de viktige gir én melding i måneden. `test/trinnraad.test.js` (12 tester).
- ☑ **V3 Lært prognoseavvik** per time på døgnet mot uteføleren. *Bygget (`45fa393`):*
  `Varselavvik` i `lib/vaer.js` — høyst ±3 °C, forsiktig til 30 observasjoner, bare når huset
  har egen utemåler og varselet er ferskt. `test/vaer.test.js` (8 tester; alle feiler mot koden før).
- ☑ **U1 Læringsoversikt**: forbruksmønster, treffsikkerhet, hva som er lært.
  *Bygget (`dd3948f`):* `lib/laeringsoversikt.js` og `GET /laering` — datagrunnlag, prognosefeil
  siste 1/7/30 døgn mot de enkle reglene «som nå» og «mønster», utvikling i presisjon, rom med
  gode modeller, rom som trenger data, modeller som ikke brukes, bruksmønstre, værmønstre,
  forslag og driftstall i klartekst. Leser bare, og tier om mønstre det ikke er målt nok til.
  `test/laeringsoversikt.test.js` (7 tester). Visningen i innstillingene kom i `c340046`.
- ☑ **P1 Helligdager** regnes som helg i forbruksmønsteret. *Rettet (`ee1114c`):*
  `Lastprofil.nokler` — en helligdag på en hverdag læres og varsles som helg og rører ikke
  ukedagens mønster. `test/helligdag.test.js` (feiler mot koden før).
- ☑ **M4 Ingen objektive tall fra virkelig drift.** *Bygget:* (1) **Driftstall** (`5c1a782`,
  `lib/driftstall.js`): per døgn og rom — målt tid, gradminutter under kravet, minutter mer enn
  1,0 °C under og mer enn 1,5 °C over, største overskyting, minutter uten temperatur; dessuten
  styrt tid, tid uten måler, timer over grensen, og skrivinger som feilet. 35 døgn huskes. Bare
  observasjon. `test/driftstall.test.js` (6 tester). (2) **Etterprøving per døgn** (`dd3948f`,
  `lib/profil.js`): prognosens bom føres per døgn sammen med hva «som nå» og «mønster» ville
  bommet med på de samme prognosene — laget før fasiten fantes. `test/prognose-treff.test.js`
  (5 tester). Tallene finnes først når appen har gått på en ekte Homey; ingenting er målt ennå.
- ☑ **M5 Et settpunkt som ikke lot seg skrive, ble ikke prøvd igjen før etter ti minutter**
  (like lenge som et som gikk bra). *Rettet (`5c1a782`):* prøves igjen etter to minutter.
- ☑ **M6 Simulert etterprøving av forbruksprognosen** (`1e09235`, `scripts/simuler-prognose.js`):
  70 døgn syntetisk last, 14 døgn innkjøring, resten test, frø 7/21/99. Appens prognose mot
  «som nå» og «mønster»: RMSE 0,364/0,337/0,374 kW mot 0,481/0,443/0,495 og 0,488/0,459/0,490;
  MAE 0,153/0,147/0,168 mot 0,189/0,178/0,201 og 0,223/0,220/0,250; andel timer over reserven
  5,0/5,3/5,5 % mot 8,3/7,7/8,2 % og 8,8/8,6/9,0 %. Simulert, ikke målt i et ekte hus.

### P4 — senere

- Vindretning i rommodellen, to biler på én lader, `/priser` fra lokal midnatt (ikke godkjent),
  temperaturføler på berederen som tilleggskilde, faser.

## Funn fra granskerne

Fire uavhengige gjennomganger (strøm/pris, hus/bereder/lading, romlæring/varmeplan,
innstillinger/API/widgeter). Hvert funn etterprøves mot koden før det rettes, og føres inn her.
Granskernes prøveskript lå i arbeidsmappa (`granskA`–`granskD`), ikke i prosjektet, og gikk tapt
ved containerbyttet. Testene som ble skrevet fra dem, ligger i `test/`.

### D — innstillinger, API og widgeter (rapport mottatt; R = gransker gjenskapte, T = sporet i koden)

*Rettet i `05fb568` (D2 i `318ce4e`), med `test/innstillinger-side.test.js`,
`test/innstillinger-skjema.test.js`, `test/innstillinger-motor.test.js` og
`test/widget-visning.test.js`. Forbehold: at widgetenes høyde følger innholdet (D12a,
`Homey.setHeight`) er ikke sett på en ekte Homey. Av det ubekreftede er klokkeslett i norsk tid og
tomme tallfelt på husfanene rettet og testet; de to andre er ikke undersøkt videre.*

- ☑ **D1 (P1, R) Mislykket lasting + lagring tømmer innstillingene.** `settings/index.html`
  ~806 (`m = m || {}`), ~1039 (`h = h || {}`), ~1386–1397 ser bort fra GET-feil, tegner tomt
  skjema, og «Lagre» skriver det. Varme: aktiv false, 0 rom. Hus: personer, relé, lader, lys
  borte. Strøm: måler og nettselskap null. Tiltak: vis feil + prøv igjen, sperr lagreknappen,
  send aldri felt fra en liste som ikke ble lastet.
- ☑ **D2 (P1, R) «Laveste bortetemperatur» virker ikke.** Lagres i hus-innstillingene
  (`index.html` ~393, `lib/hus.js` 29), men `bortetemp()` leser motorens (`lib/motor.js` ~547/550).
  *Rettet (`318ce4e`):* `bortetemp()` får husets innstillinger; klemmes til 5 °C … dagtemperatur.
- ☑ **D3 (P0/P1, R) Tomt felt «Dag (°C)» lagres som 0** (`index.html` ~717–718, ~759;
  `kobling/motor.js` ~73–75 lagrer uten kontroll). Termostaten settes til 5 °C utenfor
  skyggemodus. Tiltak: avvis tomme/urimelige verdier i skjemaet OG på tjenersiden.
- ☑ **D4 (P2, R) Nyinstallert teller standard-nettselskapet (Elvia) som valgt**
  (`lib/stromkalkulator.js` 37 + `app.js` innstillinger() mot `index.html` ~1330, ~1388).
- ☑ **D5 (P1, R) Veiviseren overskriver nyere innstillinger** (`index.html` ~1326
  `if (v.lastet) return`; ~1245 tilbyr bare 2/5/10/15/20, så lagret `maalTrinnKw` 7 blir null).
- ☑ **D6 (P1, R) Veiviserens «Norgespris» slutter å virke 1.1.2027**: sender bare
  `harNorgespris` (`index.html` ~1303); `lib/norgespris.js` godtar det bare for 2026.
- ☑ **D7 (P2, R) «Ingen» kan ikke lagres** (`index.html` ~649–650 `innst.x || first`, ~934).
- ☑ **D8 (P2, T) Prisområde kan ikke settes** selv om tjenersiden støtter `prisomraade`
  (`api.js` 13, `lib/stromkalkulator.js` 106/136). «Glitre Nett» står som NO1, «Egendefinert» er låst NO1.
- ☑ **D9 (P2, R) Oversikten blir gammel**: bare `visHjem` går på 30 s-timeren (`index.html` ~1212).
- ☑ **D10 (P2, R) Ulagrede romendringer forsvinner** (`index.html` ~1138 `tegnRom()` etter
  hus-lagring uten `lesRom()`; ~845 erstatter `rom` med forslag).
- ☑ **D11 (P2, R) Navn settes inn uten koding i `valg()`** (`index.html` ~689; rå navn ~889, ~893, ~943).
- ☑ **D12 (P3, R) Widgeter:** (a) fast høyde klipper med 8 rom, (b) «Pris nå» ulik mellom
  strompris (marginal) og hus/oversikt (`pris.total`), (c) effektmaaler utelater berederen,
  (d) «Feil: …» fjernes aldri etter senere suksess (seks widgeter).
- ☑ **D13 (P3, R/T) Feil tekster:** «Bereder: Varmer. Varmer. …» (`index.html` ~1023 + status),
  «Sikret» rett etter valg av relé (rettes av B2), README lover overstyring «fra en widget»,
  hjelpetekst ~323 sier «noen timer», prisnotat ~1193 sier «strømstøtte» med Norgespris.
- ☑ **D14 (P3, R) Veiviserens romside hopper til toppen hvert tick** (`index.html` ~1345 → ~1285).
- Ikke bekreftet: «Lagre strøm» gir kort falsk «måleren gir ingen verdier» (`app.js` ~107 nuller
  `this.siste` før `regnNaa()`); klokkeslett i telefonens tidssone (~667, ~799, ~1019, ~1026);
  tomme tallfelt på hus-fanene beholder gammel verdi men viser «Lagret ✓»; `#melding` nederst.
- Ideer: spør om månedens tre topper i veiviseren; «sist oppdatert»-stempel; ranger hovedmåler
  først; fast bekreftelse (toast) + feillinje; merk antakelser som antakelser; dynamisk høyde.

### B — hus, bereder og lading (rapport mottatt; alt under «bekreftet» er gjenskapt av granskeren)

Linjenumrene gjelder `main` 0.8.16 (før mine endringer). Prøveskriptene lå i arbeidsmappa
`granskB/` (`r1`–`r15`) og er borte etter containerbyttet.

*Rettet i `318ce4e` (G1–G3, G8), `64d1e9a` (G4–G6, G9–G11), `00e14e8` (utilgjengelige enheter,
berederreleet slippes på) og `a045686` (berederens frist og vindu følger klokka nettene den
stilles). Gjenstår: laderens brytetider lagres bare med den vanlige tilstandslagringen (hvert
femte minutt).*

- ☑ **G1 (P1) Berederens målte trekk telles ingen steder.** `kobling/hus.js` ~150 (nå ~191)
  trekker målt effekt fra reservasjonen OG legger den i `annetStyrtW` (ut av husets last).
  Bereder 2 kW fra kl. 22, grense 3,0 kWh: motoren viser forventet 0,8 kW og 1,85 ledig mens
  måleren står på 2,8; timen endte på 3,52 kWh. Uten fratrekket: 2,79. (`r2b`)
- ☑ **G2 (P1) Bil under minstenivå lader selv om timen er full.** `fordel()` (`lib/motor.js`
  ~595, ~606) klipper negativ balanse til 0 når et rom er senket; `etterMotor` legger
  `forrangKw` tilbake. Hus 2,5 kW, grense 3,0, ett senket rom: lader på 60/60 min, 3,88 kWh. (`r13`)
  *Rettet (`318ce4e`):* bilens plass holdes bare av når den faktisk får ladet; `balanse_kw`
  går under null når timen er for full. Granskerens `r13` gjennom appen: før 3,88 kWh og lader
  på 60/60 min, etter 2,95 kWh og 0/60 min.
- ☑ **G3 (P2) Reservasjonen holder av `nominellKw` for et relé som bare står PÅ** (uten måler
  med «alltid på», automatikk av eller bortemodus: 2 kW døgnet rundt; med måler: til første
  trekk; uten måler etter dag 7: for godt). Utvider B7. (`r14`, `r1`)
- ☑ **G4 (P2) `Lading.forrang()` holder av 1,38 kW som `vurder()` ikke bruker** (`lib/lading.js`
  ~133–147): (a) minSoc over startUnder og 79 % etter full, (b) «billigste timer» utenfor valgte
  timer, (c) bil borte uten tilkoblet-føler — hver «endre» nullstiller `sist_endret`, så
  15-minutters­prøven aldri slår til, (d) lader stående på ved innplugging gir 2 t hvile. (`r5`)
- ☑ **G5 (P2) Laderen slås av og på uten minstetid** (`lib/lading.js` ~261–267): 41 skift på én
  kveld med en ovn som sykler. Tiltak: minste av-tid og på-tid, unntatt ved rød/kritisk. (`r6`)
- ☑ **G6 (P1) Bortemodus som starter på hjemkomstdagen etter klokkeslettet** bruker dagens
  passerte tidspunkt (`lib/hus.js` ~195–201, ~143–151): «Ingen kom til planlagt tid» → ferie →
  ingen forvarming neste søndag. Og «bort»-svaret på helgespørsmålet brukes om igjen
  (`lib/hus.js` ~124–129): bortemodus slått av for hånd kommer tilbake innen et minutt. (`r7`, `r7b`)
- ✗ **G7 Hvilen i ferie endte i «utenfor vinduet»** — bortfaller, hvilen er tatt bort (B4).
- ☑ **G8 (P2) Oppvarmingstiden regnes fra releet slås på, ikke fra første trekk** (`lib/vvb.js`
  ~341, ~347): en dusj kl. 04:35 gir 431 min, `behovMin` 195 → 532, og neste netter starter
  kl. 22 med «må starte nå». Tiltak: regn fra første trekk til termostaten kobler ut. (`r4`)
- ☑ **G9 (P2) `tilkoblet === false` sletter «billigst»/«nå» også før bilen plugges inn**
  (`lib/lading.js` ~235). Tiltak: slett bare ved overgang tilkoblet → frakoblet. (`r12`)
- ☑ **G10 (P1) `settHjemkomst` lagrer NaN** (`lib/hus.js` ~219–231; POST `/hjemkomst`
  `{tid: "2026-12-20"}`): `Hus.bilde()` kaster hvert tick, og ingenting styres før omstart.
  Tiltak: avvis ugyldig tid før noe endres. (`r8`)
- ☑ **G11 (P3) «Forvarmer»-varselet kommer 22 timer for tidlig** (`kobling/hus.js` ~120), og
  sommertid: fast hjemkomst et døgn for sent kl. 23–24 natt til skiftet i mars, frist ±1 t. (`r9`, `r15`)
- Ikke bekreftet: `verdi()` ser bort fra `available` (frakoblet relé/lader beholder siste effekt);
  `satt_trinn` lagres bare hvert femte minutt; håndklevarmeren skriver bare i 15 min etter et
  skifte; uten effektmåler på laderen antas full trinneffekt.
- Ideer: lær bereder-kWh og tid fra første trekk per ukedag og legg oppvarmingen i den
  billigste blokka som rekker fram til første morgentrekk; lær vanlige hjemkomsttider per
  ukedag for 3–12 timers fravær; lær bilens behov og avreisetid (minSoc som frist «X % innen
  07:00»); lær kW per ampere; skill tur fra ærend; anslå gjenværende varmtvann.

### A — strømkalkulator og prisdel (rapport mottatt; alt under er gjenskapt av granskeren)

Linjenumrene gjelder `08c5d40`. Prøveskriptene lå i arbeidsmappa `granskA/` og er borte etter
containerbyttet.

*Rettet i `648b1ad` (54 tester som feiler på koden før). Kjente grenser står i
innsendingsmeldingen: en måler Homey ikke oppgir tidspunkter for, eller som bare har
kWh-register, vurderes bare etter «tilgjengelig».*

- ☑ **AA (P1) En frossen eller frakoblet måler behandles som levende.** `app.js` ~146–168,
  ~209–220; `lib/maalerkilde.js` 31; `lib/stromkalkulator.js` ~291–297. Avleste verdier har
  ingen ferskhetskontroll; etter to timer integreres den gamle watten. Leser faller ut på
  6000 W i 13,5 t med reell last 1,5 kW: 68,91 kWh ført (riktig 22,50), falsk døgnmaks 6 kW,
  trinn 5–10 i stedet for 2–5. Motoren styrer på samme frosne watt (`kobling/motor.js` ~206).
  Tiltak: bruk effekt bare mens måleren lever (enheten tilgjengelig, nyeste `lastUpdated`
  innen 15 min), ellers kilde «ingen»; ved retur føres registerdifferansen minus det effekten
  førte. (`frosset_maaler.js`)
- ☑ **AB (P1) 90-minutters stilleprøven stempler en gammel registerverdi som fersk.**
  `lib/stromkalkulator.js` ~239–242, matet fra `app.js` ~218. Timeregister, jevn 3 kW, én
  ramme tapt: timen 12–13 = 6 kWh, trinn 5–10. (`timeregister_tapt_ramme.js`, `fuzz2.js`: 156
  falske topper.) Tiltak: skriv den bare når måleren lever og huset er i ro (≤ 150 W).
- ☑ **AC (P1) En time lukkes som «mangler» fem minutter etter slutt og regnes aldri på nytt.**
  `lib/timemaler.js` ~132–133. 7 kW-time 17–18 med måleren stille 17:55–18:07 får ingen
  verdi; døgnmaks viser 2,27 kW. Tiltak: merk raden som ventende, regn når en prøve kommer
  innen `MAKS_GAP_SEK`. (`kort_utfall_ved_timeskiftet.js`)
- ☑ **AD (P1) Spotpris-lageret er ikke knyttet til prisområde.** `lib/spotpris.js` ~88–90, 106;
  `app.js` ~46–51. Ny bruker starter med NO1 (Elvia), velger NO4-selskap: NO1-priser resten av
  dagen og hele neste. Tiltak: lagre området med prisene; tøm ved bytte. (`prisomraade_bytte.js`)
- ☑ **AE (P1) Nullpunktet overlever bytte av det som måles.** `app.js` ~37, ~113–128, 139, 210.
  (a) Nytt register 60 kWh høyere: 68 kWh ført (riktig 8), døgnmaks 62 kW. (b) I effektmodus
  mater hver omstart/lagring registeret mot den syntetiske telleren: 49 kWh fantom, eller
  timens topp strykes. Tiltak: lagre kildenøkkel (enhet, kapabilitet, kilde); `byttKilde` ved
  endring. (`bytt_register_i_innstillinger.js`, `omstart_i_effektmodus.js`, `lagre_i_effektmodus*.js`)
- ☑ **AF (P2) Registerverdi lest ved oppstart stemples med lesetidspunktet.** `app.js` ~122,
  134. Timeregister, appen nede 11:30–12:20: 2,23 og 3,77 i stedet for 3 og 3. Tiltak: bruk
  kapabilitetens `lastUpdated`. (`omstart_timeregister.js`)
- ☑ **AG (P1) Negativ watt i effektmodus returnerer uten å oppdatere `sist_effekt`.**
  `lib/stromkalkulator.js` ~210. Import 2 kW 1 min, eksport 1 kW 4 min, gjentatt: 8 kWh ført
  (riktig 1,60). Tiltak: regn negativ som 0 W. (`effekt_negativ.js`)
- ☑ **AH (P2) Måneden ruller på et tick før en sen differanse kommer.**
  `lib/stromkalkulator.js` ~303, ~317–322. November 153,99 (riktig 162), desember får de 8.
  Tiltak: før biter datert i forrige måned inn i `t.forrige`. (`maanedsskifte_timeregister.js`)
- ☑ **AI (P2) Dagsloggen mister det som føres etter midnatt.** `app.js` ~246;
  `lib/dagslogg.js` 20. Timeregister: hver dag mangler timen 23–24. Tiltak: behold den ferdige
  dagen og skriv den først.
- ☑ **AJ (P2) `estimert_kr` deler på forløpt kalendermåned, ikke på målt tid.**
  `lib/stromkalkulator.js` ~504, ~613. Installert den 20.: 643 kr vist, ca. 2138 i den takten.
  Tiltak: del på andelen målt siden `startet_ms`. (`estimat_delmaaned.js`)
- ☑ **AK (P1) `Number(null)` fra registerlytteren blir 0 kWh:** straks effektmodus, en
  7 kWh-time får ingen topp. `app.js` ~120. Tiltak: se bort fra null. (`null_fra_lytter.js`)
- ☑ **AL (P3) `trinnfeil` blir stående etter at feltet tømmes** (`lib/stromkalkulator.js`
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

### C — romlæring og varmeplan (rapport mottatt; alt under «bekreftet» er gjenskapt av granskeren)

Prøveskriptene lå i arbeidsmappa `granskC/` (`e1`–`e16`) og er borte etter containerbyttet.
*Rettet i `e62f60c` (20 nye tester; 19 feiler på koden før). Gjenstår: tilstand for rom som er
fjernet, slettes ikke (`Motor.glemLaering`).*
Linjenumrene i `lib/motor.js` gjelder `a3b6f03`. Granskeren retter selv (egne filer:
`lib/omregning.js`, `lib/rommodell.js`, og `_treff`/`maal`/`bortetemp` + to steder i `tick`).
Sjekket uten funn: `termisk.js`, `sol.js`, `program.js`, `sparing.js`, `vaer.js` (før V1–V3) og
den dynamiske programmeringen i `varmeplan.js`.

- ☑ **CA (P1) Nattlig omregning gjør P-matrisen indefinit.** `lib/omregning.js` 256 klemmer bare
  diagonalen og beholder kovariansene. RLS får da negativ nevner (`lib/rommodell.js` 259–262).
  30 døgn, 5 rom: feil i r 16–565 %, k 77–948 %, 1–5 falske «lærer om», omregning hoppet over
  3–15 av 27 netter; lukket sløyfe 124–219 min mer enn 0,7 °C for kaldt. Med symmetrisk
  skalering: r ≤ 4 %, k ≤ 10 %, ingen omlæring. (`e12c`, `e12d`, `e12e`)
- ☑ **CB (P1) Treff-faktoren låser seg på 1,15.** `lib/motor.js` ~342: prisstyrt forvarming gjør
  rommet varmt 45 min før, som tolkes som sterkere ovn; ingenting senker en faktor over 1 annet
  enn en bom. Ved −8 °C: 265 min for kaldt. Tak på 1,0: 0 min, kostnad +0,9 %. (`e13c`)
- ☑ **CC (P2) `pmaks` avtar aldri** (`lib/rommodell.js` 173: avrunding til tre desimaler). Én
  prøve på 3000 W for en ovn på 1500 W: pmaks 2,5 for godt, 7/24 sene morgener. (`e5`, `e5b`)
- ☑ **CD (P1) Det læres av en termostat som ikke svarer.** `lib/motor.js` ~850 kaller
  `modeller.observer` uten å sjekke `m.levende`, og `verdi` (`kobling/motor.js` 92–98) gir siste
  verdi. 14 timers utfall: r 2,95→2,33, k 0,078→0,036, «lærer om». (`e3`)
- ☑ **CE (P2) `ueff` nullstilles i hvert nye målevindu** (`lib/rommodell.js` 183–185): gulv uten
  effektmåling læres med r 0,59–0,89 (riktig 1,6) og merkes «lært». (`e1b`, `e2`)
- ☑ **CF (P1) Soverom («kjølig natt») i bortemodus forvarmes bare siste time**
  (`lib/motor.js` ~470–499), mens `bortetemp` regner med opptil 7,7 t. Hjemkomst kl. 16 ved
  −5 °C: 13,4 °C ved ankomst (krav 21). (`e16`)
- ☑ **CG (P2) Kravet leses bare på hel time** (`lib/motor.js` ~477). Dag fra 06:15: 7/13
  morgener mer enn 0,7 °C under kl. 06:15. Med kvartersprøver: 0/13, kostnad +0,5 %. (`e7d`)
- ☑ **CH (P1) `bortetemp` gir null når ingenting under dagtemperaturen rekker opp**, og kravet
  faller til faste 16 °C: 18 °C ved −10, 21 ved −14, så 16 ved −15. (`e6`)
- ☑ **CI (P2) Sparerapporten overdriver:** referansen bruker solandel 0,5 og naborommenes
  faktiske temperatur. Sørvendt rom holdt på komfort (reell sparing 0): 47 kWh / 71 kr «spart»
  på 28 døgn. (`e8`, `e8b`)
- ☑ **CJ (P2) Én uforklart varmekilde utløser omlæring** (`lib/rommodell.js` 320–334, 346): en
  kveld med peis gir `laert=false` neste dag. Krav om at feilen varer 6 t: ingen falske, og en
  reell endring (k 0,08→0,14) fanges fortsatt. (`e4`, `e4b`)
- Ikke bekreftet: midtpunktsregelen forutsetter følere som runder av (følere som melder ved
  endring gir r +8–35 %); `spart` i varmeplanen ser bort fra lagret varme i start og slutt;
  tilstand for fjernede rom slettes aldri.
- Ideer: lukket-sløyfe-test med ekte historikk som sjekker at P er positiv semidefinit; utled
  pådrag for ovner uten måling; strammere krav til «lært»; oppdag følerens meldemåte; planlegg
  de første timene i kvarter.

## Containerbyttet 24. desember 2026

Utviklingsmiljøet er en midlertidig container. Den ble byttet ut mens arbeidet pågikk, og bare
det som var dyttet til GitHub, fulgte med. Dette var ikke sendt inn, og er borte:

1. **Scenariosamlingen (fase 8):** `test/scenarier.test.js` (51 tester: de 40 scenarioene fra
   oppdraget og 11 funn-tester), `test/simbolig.js` (simulert bolig med fem rom, måler, bil og
   bereder, minutt for minutt gjennom appens egen kode), `scripts/simuler-scenarier.js` og
   `docs/SCENARIER.md`.
2. **Rettingene av F1, F2, F3, F6 og F9 og omleggingen av fordelingen:** endringer i
   `lib/motor.js` (om lag 260 linjer), `lib/profil.js`, `lib/varmeplan.js`, `lib/timemaler.js`,
   `lib/stromkalkulator.js`, `kobling/motor.js`, `test/motor.test.js`, og
   `test/maaler-sprang.test.js` (11 tester).
3. **Arbeidsmappa:** granskernes prøveskript, simuleringsskriptene for lading og fordeling, og
   alle rå resultater fra kjøringene.

Det som står under, er skrevet fra notatene mine. Rådataene finnes ikke lenger, så tallene kan
ikke etterprøves før simulatoren er bygget på nytt. Ingenting av det er målt i et ekte hus.

### Funnene fra scenariotestene

| Funn | Hva som skjer | Status |
| --- | --- | --- |
| F1 (P1) | Senkede rom regnes som 0 kW i prognosen for timen, så «alt er senket» kommer for sent til at noe kan gjøres. Etter tre timers strømbrudd trakk alle ovnene fullt, og berederen ble slått på kl. 22:01 i en time som endte på over 8 kWh mot grensen 6 | ☑ Bygget på nytt i `1b8b2f8`: senkede rom regnes med det de ventes å trekke — fullt når rommet er kaldere enn det senkede settpunktet. Simulert (scenario 27): timen etter strømbruddet endte på 8,26 kWh; prognosen tjue minutter inn viste 8,21, mot 4,87 før. Timen går fortsatt over: rom som er kaldere enn 2–3 °C under kravet, varmes uansett (komfort foran effektstyring) |
| F2 (P1) | Faller strømmåleren ut midt i en time, fryses timens forbruk på siste verdi og vises som sikkert: «timen ligger an til 1,78 kWh av 4,7» mens det var brukt 5,45. Senkede rom slippes, og timen endte på 5,55 kWh uten at det ble sagt fra | ☑ Bygget på nytt i `2c5484c`: timen regnes videre med det huset trakk sist, budsjettet merkes som usikkert, ingen rom slippes opp, og det sies fra etter ti minutter. Simulert: timen endte på 5,58 kWh mot grensen 6, før 6,54 |
| F3 (P1) | Hopper kWh-registeret 5000 kWh midt i en time, viser kalkulatoren spranget som timens forbruk (5002 kWh «foreløpig»), og motoren regner tillatt effekt til −15 000 kW resten av timen | ☑ Bygget på nytt i `2c5484c`: «hittil i timen» regner delen før og etter bruddet hver for seg, styringen bruker ikke et timeforbruk som ikke kan stemme, og grensen for et sprang er strammet til 150 kW i snitt pluss 2 kWh. Scenario 38: høyeste viste time 4,65 kWh, før 5003,7 |
| F4 (P2) | En føler som viser 60 °C (eller −30 °C) vises som rommets temperatur uten at det sies fra, og når tallet retter seg, tas spranget for lufting og varmen pauses | ☑ Rettet i `2814648`: verdier utenfor −25 … 50 °C og sprang over 8 °C brukes ikke, rommet følger programmet, og det sies fra |
| F5 (P1) | Henger føleren i termostaten like over settpunktet, slår ovnen aldri inn: rommet falt fra 22 til under 15 °C på seks timer ved −8 ute, mens appen viste 22,6 °C og «normal» | ☑ Rettet i `2814648`, så langt målingene rekker: varsel etter tre timer når føleren viser tideler og rommet skulle ha endret seg minst 3 °C; mulig avvik for grove følere. Appen kan ikke varme rommet for en termostat som ikke måler — det må noen se på |
| F6 (P2) | Når huset eksporterer og kWh-registeret står stille, anslår motoren timens forbruk fra negativ effekt og viser «timen ligger an til −4,9 kWh» | ☑ Bygget på nytt i `2c5484c`: forbruket fra nettet regnes aldri som negativt. Scenario 17 og 18: laveste timeprognose 0, før −6,23 og −9,97 kWh |
| F7 (P2) | Uten værvarsel og uten utemåler regner varmeplanen for lærte rom med 0 °C ute, og ingenting sier at utetemperaturen mangler | ☑ Rettet i `fe7f06b`: planen hviler, rommene følger programmet, forvarmingen regnes som −10 °C, og det varsles etter en halvtime |
| F8 (P1) | Overstyring av et rom (API-et og `MotorKobling.overstyr`) tar imot enhver temperatur — 45, 2, −40 og «ikke et tall» — mens «hold» og Flow-kortet krever 5–30 °C. Badet (prioritet 1) ble satt til termostatens laveste verdi | ☑ Rettet i `43f790d`: 5–30 °C og 1–1440 minutter kreves i API-et, koblingen og kjernen |
| F9 (P2) | Appen skriver settpunktet til samme termostat fram og tilbake fra ett minutt til det neste, også om natten når bare ovnene den selv styrer slår av og på | ☑ Bygget på nytt i `1b8b2f8`. Scenario 1: 323 skrivinger til termostatene på et døgn mot 1529 før; 14 som tok tilbake den forrige, mot 493 |
| F10 (P2) | Skrur beboeren på termostaten innen tre minutter etter at appen selv endret settpunktet, oppfattes det ikke: appen skriver sin egen verdi tilbake uten å si fra | ☑ Rettet i `e5d0b65`: endringen huskes, det skrives ikke til termostaten imens, og den holdes når den har stått i tre minutter |
| F11 (P2) | Egen utemåler, vindmåler og ovnenes effektmåling brukes rått. Funnet ved gjennomlesing etter containerbyttet, ikke av scenariotestene. Prøvd mot koden før: en utemåler som viser 85 °C (vanlig feilkode), ble brukt som 85 °C ute; vind 250 m/s ble brukt; én måling på 65 535 W fra en ovn regnet resten av huset til 0 kW og ble lært som ovnens effekt (65,5 kW). En utemåler med tomt batteri ble brukt med sin siste verdi så lenge Homey meldte den som tilgjengelig | ☑ Rettet: se avsnittet under |
| F12 (P1) | Svikter styringen, blir huset stående slik den sist satte det, uten at noen får vite det. Funnet ved gjennomlesing etter containerbyttet. Prøvd mot koden før: motoren kaster hvert minutt i en time → stua blir stående senket (17 °C), badet på luftetemperatur (7 °C), berederen appen hadde slått av, blir stående av, og det kommer ingen melding. Ett kall til Homey som aldri kommer tilbake → ett tick på en time: styringen står til appen startes på nytt | ☑ Rettet. Se «Vakt og nødregulering» under |
| F13 (P2) | Slo appen berederens relé av og krasjet (eller strømmen gikk) før neste jevnlige lagring — opptil fem minutter — visste den ikke etter omstart at det var den som slo av. Da ble releet ikke sluppet på når appen sluttet å styre (skyggemodus, styringen av, appen stopper, nødregulering). Samme for laderen: hviletiden etter et av-slag ble glemt | ☑ Rettet: tilstanden lagres i det releet eller laderen slås av eller på (`kobling/hus.js`). Tester i `test/berederkobling.test.js` og `test/hus-kobling.test.js`; begge feiler mot koden før |
| F14 (P2) | Fordelingen ga plass etter prioritet, ett rom om gangen. Var rommene lenger ned så kalde at de ikke kunne senkes mer, trakk de fullt likevel — og et viktigere rom fikk forvarmes over kravet sitt mens timen lå an til å gå over. Funnet i scenario 8 | ☑ Rettet i `1a80466`: rom som alt har kravet sitt, viker (minst viktige først) når timen går over selv med reserven brukt. Rom under kravet røres ikke; badet senkes aldri. Over seks simulerte perioder (−12 til −2 °C): tre timer over grensen mot seks, snittavvik 0,70 mot 0,66 °C — en liten forskjell, innenfor spredningen |
| F15 (P1) | Ved hjemkomst sa appen «Huset er varmt og klart» med gangen på 13 °C av 20 og soverommet på 15 av 19: rommene ble målt mot bortetemperaturen, fordi motorens bilde var fra minuttet før klokka var slagen. Funnet i scenario 35 | ☑ Rettet i `3f108a9`: avgjøres på et bilde regnet ut etter hjemkomsttidspunktet. Varselet lyder nå «… ikke helt varmt ennå: Kjøkken 19,2 °C av 21, Soverom 15 °C av 19, Gang 13 °C av 20» |
| F16 (P3) | «Forvarming i billig time» ble sagt også når prisen er den samme hele døgnet (Norgespris, eller ingen pris å gå etter): planen la rommet et halvt trinn over kravet for at det skulle holde gjennom timen. Funnet i scenario 13 og 21 | ☑ Rettet i `3f108a9`: sies bare når timen er minst 3 % billigere enn en av de neste tolv; ellers «Varmeplanen holder rommet litt over kravet, så det holder gjennom timen» |
| F17 (P3) | Et sprang i telleren, eller en teller som begynner på nytt, ble håndtert uten at det ble sagt noe sted. Funnet i scenario 38 | ☑ Rettet i `3f108a9`: står under merknader i et døgn, med tidspunkt, og at det ikke er regnet som forbruk |
| F18 (P2) | Etter lang ferie i kulde rekker ikke de minst viktige rommene opp til hjemkomst. Scenario 35 (to døgn borte, −6 °C): badet og stua var varme, kjøkkenet manglet 1,8 °C, soverommet 3,8 og gangen 6,9. Timene fra kl. 06 til 16 lå på 4,0–4,6 kWh av 4,7; natta før var det ledig plass (2,6–3,1 kWh). Hvert rom planlegges for seg og ser ikke at de andre vil ha den samme plassen | ☐ **Åpent.** Appen sier nå fra om hvilke rom som ikke rakk opp (F15). En samlet plan for alle rommene er ikke bygget |
| F19 (P1) | Meldt fra eierens hus (0.8.15): ovner gikk til 35 °C, og appen skrev «Stue: du satte 35 °C på termostaten. Det holdes til kl. 23:00». Ingen hadde rørt dem. Årsak: rommets settpunkt leses fra den første termostaten som svarer. Stua har to ovner som faller ut og kommer tilbake; da den første falt ut, ble den andre ovnens verdi lest, forskjellen ble tatt for en endring eieren hadde gjort, og verdien ble skrevet til alle ovnene i rommet og holdt i ti timer. I tillegg ble en ovn nummer to som sto på noe annet, aldri rettet før programmet skiftet. Meldingen er gjenskapt ordrett i test | ☑ Rettet: hver termostat følges for seg, og at kilden bytter, er ikke en endring. En termostat som nettopp er tilbake, dømmes ikke de første ti minuttene. Det som settes på en termostat, holdes bare innenfor 5–30 °C (eller rommets egen temperatur når den er høyere); ellers setter appen sin egen verdi igjen og sier hvorfor. En ovn som står på noe annet enn rommet, skrives det til, og følger den ikke på en halvtime, varsles det. `test/termostat-kilde.test.js` (10 tester; 9 feiler på koden før). **Ikke avklart:** hvem som først satte 35 °C på ovnen — det kom fra ovnen eller Mill-skyen, ikke fra appen |
| F20 (P2) | Fra eierens diagnose (0.8.19): kjøkkenet ble satt til 25 °C mens badet sto på 12 som i bortemodus. Med tallene fra diagnosen gir koden kjøkkenet 24,5 °C i et tomt hus, uansett hvor lenge det er til hjemkomst. **Innført i 0.8.18** (`e62f60c`): et lært rom som ikke rekker opp fra noe lavere, ble holdt en halv grad under dagtemperaturen. Kjøkkenets modell sier 0,27 °C/t, og føleren der har stått på 24 °C i 44 timer | ☑ Rettet i 0.8.20: må et rom stå varmere enn den faste bortetemperaturen for å rekke opp, gjelder det bare de siste 10–24 timene før en kjent hjemkomst. Ellers den faste bortetemperaturen |
| F21 (P2) | Fem Mill-ovner i fire rom var borte fra Homey i over et døgn uten at appen varslet: det sto bare i diagnosen | ☑ Rettet i 0.8.20: samlet varsel per app etter en time, og beskjed når de er tilbake |
| F22 (P3) | Diagnosen sa ikke om huset regnes som tomt, eller hvorfor et rom får temperaturen sin | ☑ 0.8.20: avsnittet «Hus» (uten navn på personer) og linja «Appen vil: …» for hvert rom |

### Avvik og validering av romtemperaturen — slik det er bygget (F4, F5, F7, F10)

- **Avvik** (`avvik` i motorens bilde, kortet «Avvik» på oversikten): data som mangler eller
  ikke kan stemme, med grad — til opplysning, mulig avvik, varsel, kritisk. Bare varsel og
  kritisk går til tidslinjen og Flow-kortet «Et varsel ble sendt» (type «avvik»). Hvert avvik
  sies én gang, og at det er over sies også.
- **Utetemperaturen mangler** (varsel etter 30 min): varmeplanen hviler, rommene følger
  programmet, forvarmingen regnes som −10 °C. Ingenting læres.
- **Romtemperatur utenfor −25 … 50 °C** (varsel etter 10 min): brukes ikke.
- **Sprang over 8 °C mellom to målinger**: brukes ikke før nivået har stått i ti minutter.
  Hopper målingen rundt i over en halvtime, varsles det.
- **Føler som står helt stille**: varsel etter tre timer når føleren ellers viser steg på
  0,2 °C eller mindre og rommet — slik det er lært, med det ovnen har gjort — skulle ha endret
  seg minst 3 °C. Mulig avvik etter seks timer og 6 °C for følere som melder i grove steg, og
  for en finoppløst føler som har stått stille i et døgn.
- **Grenser som ikke kan fjernes i programvare.** Henger føleren i selve termostaten, regulerer
  termostaten etter feil temperatur uansett hva appen ber om. Appen varsler, slutter å planlegge
  og lære av målingen, og lar programmets temperatur stå — den skrur ikke settpunktet opp eller
  ned for å kompensere, fordi den ikke vet hva temperaturen er. Et rom uten lært modell, og en
  ovn der appen ikke vet om den står på eller av, gir ikke grunnlag for mer enn «mulig avvik»
  etter et døgn.
- **Tersklene er valgt, ikke målt.** −25/50 °C, 8 °C, 3 timer/3 °C og 6 timer/6 °C er satt ut
  fra hva et rom fysisk kan gjøre og hvor mye modellen pleier å bomme. De er ikke prøvd mot
  målinger fra et ekte hus, og bør ses over når appen har gått en vinter.

### Utemåler, vindmåler og ovnenes effekt — slik det er bygget (F11)

Kode: `Motor._utetemp`, `_vind`, `_ovnseffekt` i `lib/motor.js`. Tester: `test/maaledata.test.js`
(13 tester; alle feiler mot koden før).

- **Utemåler utenfor −60 … 50 °C** (varsel etter 10 min): brukes ikke. Værvarselet brukes i
  stedet; finnes ikke det heller, hviler varmeplanen som ved «utetemperaturen mangler».
  Feilverdien læres ikke som avvik mot varselet.
- **Sprang over 10 °C mellom to målinger:** det måleren viste før, brukes til det nye nivået har
  stått i ti minutter. Hopper målingen rundt i over en halvtime, brukes den ikke, og det varsles.
- **Utemåler som står helt stille:** varsel når den ikke har endret seg ett steg på seks timer
  mens værvarselet (ferskt) har flyttet seg minst 5 °C i samme tid. Da brukes den ikke før den
  viser en ny verdi — også om varselet i mellomtiden blir for gammelt, og over en omstart. Et
  *fast* avvik mellom måler og varsel (kald grop, lun vegg) utløser ingenting. Uten endring på
  et døgn og uten slikt grunnlag: mulig avvik, og måleren brukes fortsatt.
- **Opphold i målingene over en halvtime** (appen stoppet, måleren borte): tellingen av «stille»
  begynner forfra — hva måleren viste imens, vet vi ikke.
- **Vind utenfor 0 … 75 m/s:** brukes ikke (mulig avvik); varselets vind gjelder.
- **Ovnseffekt utenfor −50 … 25 000 W i ett rom:** ikke en måling (mulig avvik). Rommet regnes
  da som uten effektmåling. Noen watt under null er støy og regnes som null.
- **Et avvik som skjerpes, sies på nytt.** Før ble et «mulig avvik» som senere ble til et
  varsel under samme navn, aldri sendt som varsel (gjaldt også F5: føler som står).
- **Diagnosen** har fått avsnittet «Avvik», og sier hvor utetemperaturen kommer fra akkurat nå.
- **Grenser.** At måleren står, kan bare slås fast mot et ferskt værvarsel. En måler i sola,
  eller en som viser jevnt feil, oppdages ikke — det lærte avviket mot varselet (høyst ±3 °C)
  tar noe av det. Tersklene er valgt, ikke målt.

### Vakt og nødregulering — slik det er bygget (F12)

Kode: `lib/motorvakt.js` (ren logikk), `KiEnergiApp._tick`/`_motorTick`/`_motorSvikt` i `app.js`,
`MotorKobling.nodregulering` og `HusKobling.slippVedSvikt`. Tester: `test/motorvakt.test.js`
(10), `test/nodregulering.test.js` (13, gjennom `app.js` mot en etterlignet Homey; alle 13
feiler mot koden før) og `test/nodregulering-gransket.test.js` (20, etter den uavhengige
granskingen — se «Granskingen av F12 og F13» under).

- **Når:** styringen har feilet minst tre ganger på rad over fem minutter, eller ett tick har
  ikke kommet tilbake fra Homey på ti. Et utfall på noen minutter rører ingenting: det som
  slippes opp, er alt appen holder igjen for å holde timen, så terskelen er satt høyt med vilje.
- **Rommene** (bare når appen styrer — ikke i skyggemodus eller med styringen slått av): hvert
  rom settes til programmets temperatur etter klokka (dag/natt, «holdes varmt», «sjelden
  brukt»). En overstyring eller et hold du har satt, gjelder til det går ut. Et rom på pause
  røres ikke før pausen er over. Varmeplan, effektstyring, bortemodus og personer er **ikke**
  med: det er det som kan være i ustand. Ugyldige lagrede verdier gir rommets dagtemperatur,
  og 21 °C om heller ikke den kan stemme.
- **Berederen:** har appen slått releet av, slås det på — også i skyggemodus. Et relé som ikke
  sier hva det står på (eller som Homey melder som utilgjengelig), bes slå seg på, og ansvaret
  står (samme regel som ellers, `Bereder.bedtBlindt`). Går berederens egne regler fortsatt hvert
  minutt, røres ikke releet: da styres berederen som vanlig.
- **Elbillader, håndklevarmer og lys røres ikke.** Bilen kan altså bli stående og lade uten
  effektstyring mens feilen varer.
- **Mens feilen varer:** nødreguleringen kjøres igjen hvert kvarter (to minutter om noe ikke lot
  seg gjøre), men skriver bare der målet har endret seg (programmet skiftet, en pause eller
  overstyring gikk ut) eller forrige forsøk feilet. En termostat du skrur på selv, får stå.
- **Det sies fra** én gang i tidslinjen og til Flow-kortet «Et varsel ble sendt» (typen
  `styring_feiler`), med hva som faktisk er gjort — og én gang til hvis et forsøk som ikke gikk
  helt, senere fullføres. `styring_virker` når et tick går bra igjen. I mellomtiden står det
  som et kritisk avvik i oversikten, i diagnosen og i forklaringen på enheten og widgetene.
  Kommer og går feilen, går det en time mellom varslene; varer et utfall utover den timen, sies
  det da, med hvor mange utfall som har vært i mellomtiden.
- **Hele løkka er dekket:** feiler strømregnskapet, eller svarer ikke Homey på måleravlesningen
  (frist 20 sekunder), går det gjennom samme vakt. Før sto styringen da stille uten varsel.
- **Klokka:** kommer et tick mer enn to minutter for tidlig eller sent etter Homeys klokke, er
  klokka stilt (eller appen har stått). Tidene vakta regner med, flyttes da med.
- **Når styringen er tilbake,** leses termostatene inn på nytt: det nødreguleringen skrev, blir
  ikke tatt for noe du har skrudd på selv.
- **Et tick som henger:** etter ti minutter regnes det som tapt, og et nytt startes. Kommer det
  gamle likevel tilbake, avbrytes det ved neste sjekkpunkt, og verken settpunkter eller releer
  skrives fra det (`MotorKobling._skriv`, `HusKobling._bryter`).
- **Feil i regnskapet etter at styringen er gjort** (driftstall, reservasjoner, meldinger)
  logges, men teller ikke som at styringen har sviktet.
- **Grenser — det dette ikke dekker.** Vakta lever i appen. Krasjer appen, stopper Homey, eller
  går strømmen, kjøres ingenting av dette: da står termostatene på det de sist fikk, og et relé
  som er slått av, forblir av til appen starter igjen. Derfor kreves fortsatt en sikring i selve
  releet før appen får flytte berederens oppvarming (se `docs/BEREDER.md`). Feiler alt som
  heter Homey-API, kan heller ikke nødreguleringen skrive — da sies det, og den prøver igjen.
  Tersklene (fem minutter, ti minutter, et kvarter) er valgt, ikke målt.

### Granskingen av F12 og F13

En uavhengig gransker gikk gjennom `4dc766e..fff735d` og fant ingen kritisk fare (ingenting
skriver til termostater i skyggemodus, ingenting slår et relé av i nødregulering), men 14
tilfeller der det som var lovet, ikke holdt. Alle ble gjenskapt, og er rettet og testet
(`test/nodregulering-gransket.test.js`, 20 tester, og én i `test/hus-kobling.test.js`):

| # | Funn | Retting |
| --- | --- | --- |
| 1 | Vakta så bare motorens tick: kastet strømregnskapet, eller hang måleravlesningen, sto alt stille uten varsel | `_tick` starter alltid motorens tick; måleravlesningen har frist; feil i regnskapet går gjennom vakta |
| 2 | Feilet motoren mens husets del gikk, ble berederen sluppet på av nødreguleringen og slått av igjen minuttet etter — hvert kvarter | Går berederens regler som før, røres ikke releet (`'styres'`) |
| 3 | Rom med program over 30 °C ble satt til 21 °C | Programmets grenser (5–35) gjelder, ikke overstyringens |
| 4 | Gikk fristen ut midt i en skriving, ble det nødreguleringen hadde skrevet, tatt for en manuell endring | Motorens minne om egne skrivinger tømmes etter hver skriving, ikke til slutt |
| 5 | En termostat du skrudde på, ble skrevet over når en annen i samme rom ikke svarte | Det huskes per termostat |
| 6 | Et tick som var tatt over, skrev likevel til neste termostat i samme rom | `gjelder()` sjekkes mellom termostatene, og det bokføres ikke |
| 7 | En lader som ikke fulgte kommandoen, ga en lagring hvert minutt (kom med F13) | Lagres bare første gang |
| 8 | Trege termostater først i lista brukte opp fristen i hvert forsøk | Rom som ikke er forsøkt, tas først |
| 9 | Ett rom som var lagret feil, stoppet nødreguleringen for alle | Hvert rom for seg |
| 10 | «Fikk ikke slått på berederen» ble stående etter at releet var slått på for hånd; et forsøk som gikk over fristen, kunne slå på releet lenge etterpå | Statusen rettes når releet er sett på; ingenting sendes etter fristen |
| 11 | Enheten viste bortemodus av når resten av ticket feilet | Husets del følger med i bildet fra den er regnet |
| 12 | Mens Homey hang, ble nødreguleringen prøvd igjen hvert tiende minutt, ikke annethvert | Prøves igjen etter vaktas egne tider også mens et tick henger |
| 13 | En feil som kom og gikk, ga et par varsler hvert sjuende minutt | En time mellom varslene |
| 14 | Et sprang i klokka ble lest som at styringen hadde vært nede like lenge | Klokkesprang oppdages i `_tick`, og vaktas tider flyttes |

Ikke endret, med vilje: et rom uten noen skrivbar termostat holder nødreguleringen
«ufullstendig», og den prøves annethvert minutt så lenge feilen varer (ingen skrivinger, ett
varsel). Termostaten kan komme tilbake.

### Bygget på nytt (24. desember 2026)

Eieren sa ja til å bygge opp igjen det som gikk tapt. Dette er gjort, i denne rekkefølgen, med
innsending og dytting etter hvert steg:

| Commit | Hva |
| --- | --- |
| `f9b2f19` | Simulert bolig (`test/simbolig.js`) som kjører den ekte appen minutt for minutt. Planleggingen gjort raskere uten å endre resultatet (400 tilfeldige planer sammenliknet med forrige utgave: ingen forskjell) |
| `1b8b2f8` | Omleggingen av fordelingen: F1 og F9 (`test/fordeling-ro.test.js`) |
| `2c5484c` | Måleren: F2, F3 og F6 (`test/maaler-sprang.test.js`) |
| `1a80466` | F14: varme rom viker når timen ikke går opp |
| `3f108a9` | De 40 scenarioene som tester, og F15, F16 og F17 |
| `59475e5` | `scripts/simuler-scenarier.js` og `docs/SCENARIER.md` |

**Slik fordelingen er bygget nå** (`lib/motor.js`):

- **Timens slutt.** `tillatt = min(igjen / max(tid igjen, 7,5 min), absolutt grense)`. Før var
  gulvet et kvarter og taket trinngrensen, så reserven sto ubrukt i hver trang time.
- **Senkede rom teller det de trekker.** Kaldere enn det senkede settpunktet (0,3 °C slakk):
  full effekt. Rundt settpunktet: det rommet trenger for å holde temperaturen, minst 15 % av
  på-effekten. Varmere: 15 %, eller det som måles når termostaten har hatt fire minutter på seg.
  Uten effektmåling: 30 % som før.
- **Senkinger som virker.** Et rom senkes så dypt at settpunktet kommer under romtemperaturen
  (innenfor det rommet kan senkes), og mens det står senket i samme time, senkes det bare dypere.
- **Ro (F9).** Et senket rom står minst 3 minutter. Et rom som nettopp er sluppet opp (under 6
  minutter) og bare mangler litt, tas av reserven. Ingen slippes opp de siste 7,5 minuttene av
  timen. Et mål som flytter seg ett hakk, må ha stått et kvarter; et fall på mer, tre minutter;
  stigning på mer enn ett hakk, ny time, endret krav og overstyring gjelder med en gang.
- **Varme rom viker (F14).** Går timen over selv med reserven brukt, senkes også rom som alt
  har kravet sitt, de minst viktige først.
- **Måleren.** Se F2, F3 og F6 over.

**Komfort mot timegrense — avgjørelsen.** Rangordningen i oppdraget setter komfort (3) over
effektstyring (4). Derfor står komfortgulvet: et rom senkes aldri mer enn 2 °C (panel) eller
3 °C (gulv) under målet for timens skyld, og et rom som alt er kaldere enn det, varmes uansett
grense. Etter et strømbrudd i kulde kan timegrensen da ikke holdes. Appen sier sannheten om
timen i stedet (prognosen, «alt som kan senkes er senket»). Det ble ikke bygget noen kø som
holder kalde rom tilbake.

**Ikke bygget på nytt** fra den tapte utgaven, fordi tallene ikke lenger kunne etterprøves og
gevinsten var usikker: «skiver» (varme en del av timen til rom som ikke får plass som jevn
effekt), `til_gode_kw`, endringen i `settpunktNaa`, og glattingen av «last nå» i prognosen.

**Tallene** står i `docs/SCENARIER.md`: alle 40 scenarioene på koden nå og på koden før
omleggingen (`f9b2f19`), kjørt med samme simulator. 264 sjekker holder nå; 19 holdt ikke før.

### Omleggingen av fordelingen — slik den var bygget (den tapte utgaven)

Beholdt som historikk. Tallene i tabellen under er fra kjøringer som gikk tapt, med en annen
simulator enn den som finnes nå, og kan ikke etterprøves. De gjeldende tallene står i
`docs/SCENARIER.md`.

- **Timens slutt.** Budsjettet var `tillatt = min(igjen / max(tid igjen, et kvarter), grense)`.
  Kvartersgulvet lot minst 37 % av det som var igjen kl. :45 stå ubrukt. Nytt gulv: 7,5 minutter
  (`SLUTT_MIN`). Valgt etter kjøringer med gulv på 6 / 7,5 / 10 / 15 minutter og termostater som
  svarer 0, 2 og 3 minutter for sent: ingen timer over grensen i noen variant.
- **Til gode.** `til_gode_kw` = det jevnt forbruk ville tålt ut over grensen (null når forbruket
  er ukjent). Brukes til skiver.
- **Skiver.** Et rom som ikke får plass som jevn effekt, kan få varme en del av timen (minst
  ti minutter), i stedet for å stå senket hele timen.
- **Senkede rom teller det de trekker.** Målt trekk glattes (τ 20 min). Uten måling: 30 % av
  effekten. Med måling: aldri under 15 % av på-effekten. En senking som ikke kan bite — rommet
  er alt på eller under det senkede settpunktet (0,3 °C slakk) — regnes som fullt trekk.
- **Ro i settpunktene (F9).** Et senket rom står senket minst 3 minutter. Et rom som er sluppet,
  står minst 6. Et mål som flytter seg ett trinn (0,5 °C), må ha stått 3 minutter før det gjelder
  — unntatt ved timeskift, overstyring, endret krav og større sprang. Ingen rom slippes de siste
  7,5 minuttene av timen.
- **Settpunkt ved delvis pådrag.** `settpunktNaa`: termostaten settes til planens sluttemperatur
  for timen, ikke til det føleren viser nå pluss et halvt trinn (føleren runder til 0,5 °C, og
  settpunktet fulgte den).
- **Prognosen.** «Last nå» glattes (τ 2 min) før den brukes; den enkle regelen «som nå», som
  prognosen måles mot, får den rå verdien.
- **Måleren (F2, F3, F6).** Faller måleren ut, merkes budsjettet som usikkert og ingenting
  slippes. Et sprang i registeret som huset ikke kan ha brukt (over 150 kW i snitt pluss 2 kWh
  slakk) føres ikke som forbruk. Negativ effekt regnes som null forbruk fra nettet.

Simulert med fem rom (stue 2,0 kW, kjøkken 1,2 gulv, soverom 0,8, bad 0,7 gulv, gang 1,0) og
grense 4,7 kWh per time. «Før» er `c340046`; «etter» er omleggingen:

| Scenario | Snittavvik fra kravet (°C) før → etter | Høyeste time (kWh) før → etter | Skrivinger til termostatene før → etter |
| --- | --- | --- | --- |
| 1 Vinterdag −5 °C | 0,46 → 0,38 | 4,40 → 4,45 | 713 → 174 |
| 2 Ekstrem kulde −25 °C | 2,17 → 2,29 | 6,58 → 6,58 (over i 5 av 5 timer begge) | 197 → 40 |
| 4 Kulde til mildvær | 0,38 → 0,39 | 3,57 → 3,73 | 58 → 31 |
| 7 Temperaturfall om natten | 0,35 → 0,33 | 3,92 → 3,99 | 71 → 28 |
| 8 Morgen, flere rom | 0,92 → 1,01 | 4,47 → 4,67 | 480 → 90 |
| 9 Varme og elbil | 0,88 → 0,77 | 4,31 → 4,46 | 393 → 109 |

Ingen timer over grensen etter omleggingen, heller ikke med termostater som svarer tre minutter
for sent (høyeste time 4,69). Unntaket er −25 °C, der huset ikke klarer grensen uansett.
Skrivinger fram og tilbake innen to minutter: 0 i alle seks (1 i scenario 4 med tre minutters
forsinkelse).

Da containeren ble byttet, feilet ti tester etter omleggingen og var under gjennomgang: fem var
testforutsetninger som ikke lenger holdt, og scenario 29, 35 og 36 var ikke undersøkt.

### Notater som ikke er rettet

- Tilstand for rom som er fjernet, slettes ikke (`Motor.glemLaering`).
- `lib/lading.js`: `DEL_BUFFER_T` (et kvarter) er satt etter motorens gamle kvartersgulv. Følger
  gulvet med ned til 7,5 minutter, må ladesimuleringene kjøres på nytt først.
- Ideer som ikke er bygget: lavere bortetemperatur i ferie, valgfritt «nødkutt» når alt er
  senket, to biler på én lader, `/priser` fra lokal midnatt (ikke godkjent).
- Home Assistant-integrasjonen har egen timemåler i Python og er ikke rørt.

## Beslutninger

- **Prognosen:** enkel variant velges — mønster av 5-minutters snitt, snitt for resten av timen
  med én lært ρ, etterprøving ved timeslutt, reserve per time på døgnet. Fortegnsdeling og
  fersk/etablert ga ingen målbar gevinst og bygges ikke.
- **Bereder:** tryggeste tilstand er PÅ. Alt som er usikkert ender der.
- **Ferie:** flerdøgns hvile tas bort. Besparelsen er varmetapet fra en ubrukt tank (ikke målt;
  «1–2 kWh i døgnet» som sto her, var et anslag uten kilde), og veier ikke opp for at tanken
  havner i vekstområdet.
- **Bereder uten sikring i releet (B8):** ingen flytting. Eieren kan ikke ta risikoen selv i
  innstillingene. Vil eieren ha det annerledes, er det en beslutning som må tas uttrykkelig.
- **Kildene:** det som ikke er lest på en offisiell side, brukes ikke som begrunnelse. Uttalelser
  i pressen merkes som det.

## Kjørte kontroller

| Når | Hva | Resultat |
| --- | --- | --- |
| før arbeidet | `npm test` på `main` 0.8.16 | 210 bestått (fra forrige økt, ikke kjørt på nytt ennå) |
| 2026-12-18 | Prognoseforsøk, to frø, 70 døgn syntetisk last | se M2 |
| 2026-12-18 | `npm test` etter berederpakken (vern, styring, kobling, innstillinger, sensorer) | 236 bestått, 0 feilet |
| 2026-12-18 | Publiseringsvalidering (`homey app validate --level publish`) etter berederpakken | godkjent (kjent advarsel om `homey:manager:api`) |
| 2026-12-18 | `test/fordeling.test.js` mot koden før M1/G2/D2 | 1 bestått, 14 feilet (som ventet) |
| 2026-12-18 | `npm test` etter M1, G2, D2 | 251 bestått, 0 feilet |
| 2026-12-18 | Granskerens `r13` gjennom appen, før og etter G2 | 3,88 kWh / lader 60 min → 2,95 kWh / 0 min |
| 2026-12-18 | Gammel mot ny prognosemodul, 70 døgn syntetisk last, frø 7/21/99 | se M2 |
| 2026-12-18 | `npm test` etter M2 | 256 bestått, 0 feilet |
| 2026-12-18 | `test/vaer.test.js` mot koden før V1–V3 | 0 bestått, 8 feilet (som ventet) |
| 2026-12-18 | `npm test` etter V1–V3 | 264 bestått, 0 feilet |
| 2026-12-18 | `test/kobling-motor.test.js` mot koden før `b9c5519` (utilgjengelige enheter) | 0 bestått, 7 feilet (som ventet); etter: 7 bestått |
| 2026-12-18 | `scripts/simuler-trinn.js 300` (syntetiske måneder, gammel mot ny grenseregel) | se M3 |
| 2026-12-18 | `npm test` på det som ble sjekket inn i `12697f0` (uthentet indeks) | 276 bestått, 0 feilet |
| 2026-12-18 | `npm test` på det som ble sjekket inn i `f8ee5e0` (uthentet indeks) | 288 bestått, 0 feilet. Første forsøk på å legge utvalgte endringer i indeksen plasserte to linjer feil (17 tester feilet på indeksen); oppdaget av denne kontrollen og rettet før innsjekk |
| 2026-12-18 | `test/avgifter.test.js` + `test/stromkalkulator.test.js` etter 2027-satsene (arbeidstreet, med gransker A sine uferdige endringer) | 32 bestått, 0 feilet |
| 2026-12-18 | `test/helligdag.test.js` mot koden før `ee1114c` | 0 bestått, 1 feilet (som ventet); etter: bestått |
| 2026-12-18 | `node scripts/simuler-prognose.js` (frø 7/21/99) | se M6 |
| 2026-12-18 | `npm test` på det som ble sjekket inn i `5c1a782` (uthentet indeks) | 297 bestått, 0 feilet |
| 2026-12-18 | `npm test` på det som ble sjekket inn i `dd3948f` (uthentet indeks) | 309 bestått, 0 feilet |
| 2026-12-18 | Nytt søk etter Stortingets vedtak om elavgiften for 2027 | ikke funnet; satsen står fortsatt som foreløpig (se `docs/KILDER.md`) |
| 2026-12-24 | `npm test` på `c340046` i ny container (etter `npm ci`) | 565 bestått, 0 feilet |
| 2026-12-24 | `test/kommandoer.test.js` mot koden før `43f790d` (F8) | 1 bestått, 8 feilet (som ventet); etter: 9 bestått |
| 2026-12-24 | `test/avvik.test.js` mot koden før (F7, F4, F5) | 0 bestått, 18 feilet. Fem av dem feiler bare fordi feltet `avvik` ikke fantes: de er vakter, ikke feil som er vist |
| 2026-12-24 | `test/manuell-rask.test.js` mot koden før `e5d0b65` (F10) | 2 bestått, 4 feilet: de to som viser feilen, og to som spør etter nye felt. De to som besto, er vakter |
| 2026-12-24 | `npm test` på `e5d0b65` | 599 bestått, 0 feilet |
| 2026-12-24 | A1-testen i `test/app.test.js` mot koden før | feilet på «ingen lagring per minutt» (som ventet) |
| 2026-12-24 | `npm test` etter A1 | 600 bestått, 0 feilet |
| 2026-12-24 | Berederens frist natt til klokkeskift (28. mars 2027, 25. oktober 2026): ny test i `test/vvb.test.js` mot koden før | feilet — fristen lå én time feil (som ventet); etter: bestått |
| 2026-12-24 | `npm test` etter fristrettingen | 601 bestått, 0 feilet |
| 2026-12-24 | Versjon 0.8.18: `npm run bygg`, `npm test`, publiseringsvalidering (`homey app validate --level publish`, Homey CLI 4.4.0) | 601 bestått, 0 feilet; godkjent for publisering (kjent advarsel om `homey:manager:api`) |
| 2026-12-24 | `test/maaledata.test.js` mot koden før F11 | 0 bestått, 13 feilet. Prøvd direkte mot koden før: utemåler 85 °C → brukt som 85; vind 250 m/s → brukt; ovn 65 535 W → resten av huset 0 kW og ovnens effekt lært som 65,5 kW |
| 2026-12-24 | `npm test` etter F11 | 614 bestått, 0 feilet. To eldre tester slo først ut på den nye regelen: den ene fordi tellingen ikke tok hensyn til opphold i målingene (rettet i koden), den andre fordi testens utemåler sto på nøyaktig samme verdi i et døgn (testen rettet) |
| 2026-12-24 | `test/nodregulering.test.js` mot koden før F12 (`4dc766e`) | 0 bestått, 10 feilet (de ti som fantes da). De spør alle etter vakta, så tallet sier lite alene — se neste rad |
| 2026-12-24 | Prøvd direkte, før og etter F12: motoren kaster hvert minutt i en time, med stua senket til 17 °C, badet på 7 °C og berederen slått av av appen | før: 17 °C, 7 °C, bereder av, 0 varsler. Etter: 19 °C (natt), 24 °C, bereder på, 1 varsel |
| 2026-12-24 | Prøvd direkte, før og etter F12: ett kall til Homey kommer aldri tilbake | før: 1 tick på en time, rommene står som de sto, 0 varsler. Etter: 52 tick, rommene satt etter ti minutter, varsel om svikt og om at styringen virker igjen |
| 2026-12-24 | `npm run bygg`, `npm test` og publiseringsvalidering etter F12 | 637 bestått, 0 feilet; godkjent for publisering (kjent advarsel om `homey:manager:api`). Under arbeidet feilet fire av de nye testene først fordi testene selv skrudde på termostaten — motoren leste det, riktig, som en manuell endring |
| 2026-12-24 | To nye tester (bereder og lader: krasj rett etter et av-slag) mot koden før F13 (`e9cd350`) | begge feilet (som ventet); etter: bestått. `npm test`: 639 bestått, 0 feilet |
| 2026-12-24 | Om de offisielle nettstedene kan hentes fra den nye containeren | fhi.no, helsedirektoratet.no, lovdata.no, skatteetaten.no, dsb.no, dibk.no, api.met.no og docs.api.met.no svarer (200). regjeringen.no avviser (403), også med vanlige nettleserhoder |
| 2026-12-24 | Kildene lest på sidene selv (se `docs/KILDER.md`) | Elavgiften for 2027 er vedtatt (7,32 øre). Norgespris 2027 (45 øre), strømstøtte 2026 og 2027 (77 og 79 øre) og fristen 20. januar stemmer med koden. FHIs råd om 70 °C står. Ett sitat som var tilskrevet FHI, ble ikke funnet. Helsedirektoratets råd om 55 °C var ikke kommet med |
| 2026-12-24 | Nye tester for B8 i `test/vvbvern.test.js` og `test/app.test.js` mot koden før | begge feilet (som ventet); etter: bestått |
| 2026-12-24 | `test/avgifter.test.js` og `test/stromkalkulator.test.js` etter at elavgiften for 2027 ikke lenger er foreløpig | 34 bestått, 0 feilet |
| 2026-12-24 | `npm run bygg`, `npm test` og publiseringsvalidering etter B8 og kildegjennomgangen | 643 bestått, 0 feilet; godkjent for publisering (kjent advarsel om `homey:manager:api`) |
| 2026-12-24 | Granskerens 19 prøvefiler mot `fff735d` | 14 funn gjenskapt (se «Granskingen av F12 og F13»); fem prøvefiler viste at garantien holdt |
| 2026-12-24 | `test/nodregulering-gransket.test.js` (20) og den nye testen i `test/hus-kobling.test.js` mot koden før (`6a877a2`) | alle 21 feilet. Én av dem («det som sies om berederen gjennom en rekke av feil») spør etter en funksjon som ikke fantes, og sier lite alene; de øvrige viser feilen. Etter: alle bestått |
| 2026-12-24 | `npm run bygg`, `npm test` og publiseringsvalidering etter rettingene fra granskingen | 664 bestått, 0 feilet; godkjent for publisering (kjent advarsel om `homey:manager:api`) |
| 2026-12-24 | Negativ pris (scenario 15), som ikke var dekket av noen test: prøvd direkte, og to tester lagt til (`test/varmeplan.test.js`, `test/pris-regnskap.test.js`) | Varmeplanen holder seg under rommets øvre grense og regner endelige tall; regnskapet gir fradrag for kraften, ingen støtte, og full nettleie. Ingen feil funnet. At merverdiavgiften ganges inn også på negativ spotpris, er ikke sjekket mot en faktura |
| 2026-12-24 | `npm run bygg`, `npm test` og publiseringsvalidering på det som sendes inn med sluttrapporten | 666 bestått, 0 feilet; godkjent for publisering (kjent advarsel om `homey:manager:api`) |
| 2026-12-24 | `test/fordeling-ro.test.js` (9 tester) på koden nå og på koden før omleggingen (`f9b2f19`) | 9 av 9 består nå; 0 av 9 før |
| 2026-12-24 | `test/maaler-sprang.test.js` (6 tester) på koden nå og før (`f9b2f19`) | 6 av 6 består nå; 0 av 6 før |
| 2026-12-24 | F2, F3 og F6 gjenskapt i simulatoren før retting, og kjørt på nytt etter | F2: timen 6,54 → 5,58 kWh mot grensen 6, og budsjettet merkes usikkert. F3: «hittil i timen» 5001,975 → 1,989 kWh. F6: anslått forbruk −1,838 → 0 kWh |
| 2026-12-24 | Fire varianter av F14 over seks simulerte perioder (−12 til −2 °C, 69 timer) | Uten regelen: 6 timer over grensen, snittavvik 0,66 °C. Valgt regel (rom som har kravet sitt, med reserven): 3 timer, 0,70 °C. Strengere varianter: 4–6 timer, 0,71–0,83 °C. Forskjellene er små og innenfor spredningen |
| 2026-12-24 | Alle 40 scenarioene (`node scripts/simuler-scenarier.js`) på koden nå og på `f9b2f19` | 264 av 264 sjekker holder nå; 19 holdt ikke før. Tallene står i `docs/SCENARIER.md` |
| 2026-12-24 | `npm run bygg`, `npm test` og publiseringsvalidering etter gjenoppbyggingen | 724 bestått, 0 feilet (omtrent halvannet minutt); godkjent for publisering (kjent advarsel om `homey:manager:api`) |
| 2026-12-24 | F19 gjenskapt mot etterlignede termostater før retting: to ovner, den andre på 35 °C, den første borte i fem minutter | Meldingen «Stue: du satte 35 °C på termostaten. Det holdes til kl. 23:00, da programmet skifter.» kom ordrett, og 35 ble skrevet til begge ovnene. Etter retting: ingen melding, 35 skrives aldri, og ovnen som ikke følger, meldes etter 30 minutter |
| 2026-12-24 | `test/termostat-kilde.test.js` (10 tester) på koden nå og på koden før (`88e4fe3`) | 10 av 10 består nå; 9 av 10 feiler før (én av de ni prøver bare funksjoner som ikke fantes) |
| 2026-12-24 | `npm run bygg`, `npm test`, publiseringsvalidering og scenario 1, 8, 34 og 39 etter F19 | 734 bestått, 0 feilet; godkjent for publisering; alle sjekkene i de fire scenarioene holder |
| 2026-12-25 | F20 regnet med tallene fra eierens diagnose (ute 5 °C, hjemkomst om to døgn og ukjent) | Før: kjøkken 24,5 °C. Etter: 18 °C. Badet får 12 °C både før og etter (laveste bortetemperatur) |
| 2026-12-25 | Hele testsamlingen, `npm run bygg` og publiseringsvalidering for 0.8.20 | 737 bestått, 0 feilet; godkjent for publisering |
