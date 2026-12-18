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
| 0 | Lese hele koden, fire uavhengige granskere, egne funn | Lesing ferdig; granskerne ikke ferdige |
| 1 | Kildesøk: legionella, DSB, Norgespris/strømstøtte/avgifter 2027, MET-vilkår, Homey SDK | Gjort (elavgift 2027 ikke bekreftet vedtatt) |
| 2 | P0 bereder: vern, ærlig status, slipp-regel, ferie, forutsetninger | Pågår |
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

- ☐ **B1 Bereder kan bli stående av når appen slutter å styre.** `HusKobling._bryter` skriver ikke
  i skyggemodus eller når motoren er deaktivert. Har appen slått releet av og brukeren så slår på
  skyggemodus (eller deaktiverer), blir berederen stående av uten varsel — også når
  legionellafristen passerer, mens statusen sier «Tvungen kjøring». Tiltak: slipp releet PÅ ved
  overgangen, og vis sann status.
- ☐ **B2 Appen sier «Legionellasikringen er bekreftet» / «Sikret» uten grunnlag.** Den måler ikke
  temperatur; den ser bare at termostaten kobler ut. Tiltak: status BEKREFTET / ANSLÅTT / UKJENT /
  FEIL som beskriver det som faktisk er observert, og aldri ordet «legionellasikret».
- ☐ **B3 Lastflytting er på som standard så snart et relé er valgt**, uten at det er avklart at
  det er forsvarlig for berederen. Tiltak: releet står på hele tiden til forutsetningene er
  bekreftet (termostat ≥ 70 °C, fast montert relé, effektmåling, sikring mot Homey-utfall).
- ☐ **B4 Ferie lar berederen stå av i opptil seks døgn** (`ferieHvil`, `maksDager − 1`). FHI
  (rapport 2015:1): berederen bør ikke stå avslått over lengre tid, f.eks. i ferier. Tiltak:
  fravær hindrer ikke den daglige oppvarmingen; tak på timer mellom bekreftede oppvarminger.
- ☐ **B5 Ingen sikring mot at appen stopper mens releet er av.** `onUninit` lagrer bare. Tiltak:
  slipp releet PÅ i `onUninit` (beste evne), og dokumenter at krasj/strømbrudd på Homey ikke kan
  dekkes av appen — krever auto-på i releet.
- ☐ **B6 Et element som dør midt i en oppvarming gir samme signatur som termostat-utkobling.**
  Tiltak: uvanlig kort oppvarming etter lang hvile gir ANSLÅTT, ikke BEKREFTET, og varsel om det
  gjentar seg.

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
- ☐ **B7 Uten effektmåling på releet tvinges berederen på for godt etter `maksDager`** — trygt,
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

- ☐ **G1 (P1) Berederens målte trekk telles ingen steder.** `kobling/hus.js` ~150 (nå ~191)
  trekker målt effekt fra reservasjonen OG legger den i `annetStyrtW` (ut av husets last).
  Bereder 2 kW fra kl. 22, grense 3,0 kWh: motoren viser forventet 0,8 kW og 1,85 ledig mens
  måleren står på 2,8; timen endte på 3,52 kWh. Uten fratrekket: 2,79. (`r2b`)
- ☐ **G2 (P1) Bil under minstenivå lader selv om timen er full.** `fordel()` (`lib/motor.js`
  ~595, ~606) klipper negativ balanse til 0 når et rom er senket; `etterMotor` legger
  `forrangKw` tilbake. Hus 2,5 kW, grense 3,0, ett senket rom: lader på 60/60 min, 3,88 kWh. (`r13`)
- ☐ **G3 (P2) Reservasjonen holder av `nominellKw` for et relé som bare står PÅ** (uten måler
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
- ☐ **G8 (P2) Oppvarmingstiden regnes fra releet slås på, ikke fra første trekk** (`lib/vvb.js`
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

### A, C — strøm/pris, romlæring/varmeplan

Ikke ferdige.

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
