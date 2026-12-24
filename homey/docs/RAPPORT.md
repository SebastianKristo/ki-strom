# Sluttrapport — gjennomgang og videreutvikling av Strømstyrer

Skrevet 24. desember 2026. Gren: `homey/gjennomgang`, versjon 0.8.18 (fra `main` 0.8.16).
Ikke flettet inn i `main`, ikke publisert, og ikke installert på noen Homey.

## Det viktigste først

- **Ingenting er prøvd på en ekte Homey**, og ingen kommando er sendt til noe utstyr. Alt som
  står som «testet» under, er kjørt i utviklingsmiljøet mot etterlignede enheter.
- **Det som gikk tapt, er bygget på nytt.** Utviklingsmiljøet ble byttet ut 24. desember mens
  arbeidet pågikk, og scenariosamlingen og rettingene av fem funn (F1, F2, F3, F6, F9) gikk
  tapt. Etter at du sa ja, er simulatoren, de 40 scenarioene og de fem rettingene bygget igjen.
  Scenarioene fant fem feil til; fire er rettet, én står åpen (F18, punkt 2).
- **Alt om scenarioene er simulert.** Det er en modell av et hus. Tallene sier hvordan appen
  oppfører seg mot modellen, ikke hva som skjer hjemme hos deg. Se `docs/SCENARIER.md`.
- **Teksten i oppdraget gikk tapt samtidig.** Rapporten følger punktlista i oppdraget slik jeg
  har den i notatene mine. Er et punkt gjengitt skjevt, er det grunnen.
- **Berederen:** appen flytter ikke oppvarmingen før fire forutsetninger er bekreftet, og aldri
  uten at releet slår seg på av seg selv. Det er ikke funnet noe offentlig råd som dekker at en
  bereder står av det meste av døgnet. Om flyttingen skal finnes i det hele tatt, er ditt valg
  (punkt 11 og 26).
- **Tall:** 734 automatiske tester, alle bestått. Publiseringsvalideringen er godkjent.
  Besparelser i kroner er ikke målt, og ingen slike tall oppgis.

Detaljene bak hvert funn står i `ARBEIDSPLAN.md`. Kildene står i `docs/KILDER.md`.
Berederen har sitt eget dokument, `docs/BEREDER.md`.

---

## 1. Hvordan appen virket før

Appen (id `no.kristo.kienergi`) hadde fire deler:

- **Strømregnskapet** leser strømmåleren, fører forbruk per time, og regner kroner med spotpris,
  nettleie, avgifter, strømstøtte eller Norgespris. Det holder rede på månedens tre høyeste
  døgnmakser og kapasitetstrinnet.
- **Energimotoren** går hvert minutt. Den finner hvor mye timen kan ende på uten at trinnet går
  opp, anslår resten av husets forbruk, og fordeler effekten på rommene etter prioritet. Blir
  timen trang, senkes de minst viktige rommene.
- **Romlæringen og varmeplanen** lærer hvert roms varmetap og oppvarmingsevne av målingene, og
  planlegger 36 timer fram med vær og pris: nattsenking når det lønner seg, forvarming i
  billige timer, start i tide til morgenen.
- **Huset:** hvem som er hjemme, bortemodus, hjemkomst og ferie, berederen, elbilladeren,
  håndklevarmer og lys.

Det som var galt i grunntrekkene:

- Berederen ble flyttet til natta så snart et relé var valgt, uten noen avklaring. I ferie fikk
  den stå av i opptil seks døgn. Appen viste «Legionellasikringen er bekreftet» uten å måle
  temperatur.
- Ingenting passet på styringen selv. Feilet den, ble huset stående slik den sist satte det,
  uten varsel.
- Måledata ble brukt uten kontroll: en føler som viste 60 °C, en utemåler på 85 °C, en ovn på
  65 kW og en måler Homey meldte som utilgjengelig, ble alle lest som målinger.
- Satsene for 2027 manglet.

## 2. Feil som ble funnet

Fire uavhengige granskere gikk gjennom hver sin del, og jeg leste hele koden selv. Hvert funn
ble gjenskapt mot koden før det ble rettet.

| Gruppe | Antall | Rettet | Åpne |
| --- | --- | --- | --- |
| Bereder, sikkerhet (B1–B9) | 9 | 8 | B9 (ditt valg, punkt 11) |
| Egne funn i motor, prognose, vær, satser (M1–M6, K1, S1, V1–V3, A1, P1, U1) | 14 | 14 | — |
| Strømregnskap og pris (AA–AL) | 12 | 12 | — |
| Hus, bereder, lading (G1–G11) | 11 | 10 | G7 bortfalt |
| Romlæring og varmeplan (CA–CJ) | 10 | 10 | — |
| Innstillinger, API, widgeter (D1–D14) | 14 | 14 | — |
| Scenariotestene, senere gjennomlesing og feil meldt fra drift (F1–F19) | 19 | 18 | **F18** |
| Gransking av vakta og nødreguleringen | 14 | 14 | — |

**De fem som gikk tapt, er rettet på nytt.** Tallene er fra simuleringen (`docs/SCENARIER.md`):

| Funn | Hva som var galt | Nå |
| --- | --- | --- |
| F1 (P1) | Senkede rom ble regnet som 0 kW i timens prognose, også når de var kaldere enn det de var senket til | Timen etter et strømbrudd endte på 8,26 kWh. Prognosen tjue minutter inn viste 8,21, mot 4,87 før. Timen går fortsatt over grensen (se under) |
| F2 (P1) | Falt strømmåleren ut midt i en time, sto timens forbruk stille, og senkede rom ble sluppet opp | Timen regnes videre med det huset trakk sist, ingen slippes opp, og det sies fra. Timen endte på 5,58 kWh mot grensen 6, før 6,54 |
| F3 (P1) | Et sprang på 5000 kWh i telleren ble vist som timens forbruk, og tillatt effekt ble regnet til minus flere tusen kW | Høyeste viste time 4,65 kWh, før 5003,7 |
| F6 (P2) | Når huset leverte strøm, ble timens forbruk og prognose negativ | Laveste prognose 0, før −9,97 kWh |
| F9 (P2) | Settpunktene hoppet fram og tilbake | 323 skrivinger på et døgn mot 1529; 14 som tok tilbake den forrige, mot 493 |

**Nye funn fra scenarioene:**

| Funn | Hva som var galt | Status |
| --- | --- | --- |
| F14 (P2) | Et viktig rom ble forvarmet over kravet sitt mens timen lå an til å gå over, fordi rommene etter ikke kunne senkes mer | Rettet. Virkningen er liten: tre timer over grensen mot seks i seks simulerte perioder, og rommene 0,04 °C kaldere i snitt |
| F15 (P1) | Ved hjemkomst sa appen «Huset er varmt og klart» med gangen på 13 °C av 20 | Rettet. Varselet nevner nå rommene som ikke rakk opp, med temperatur |
| F16 (P3) | «Forvarming i billig time» ble sagt også når prisen er lik hele døgnet (Norgespris) | Rettet |
| F17 (P3) | Sprang og nullstilling i telleren ble håndtert uten at det sto noe sted | Rettet: står under merknader i et døgn |
| F18 (P2) | Etter lang ferie i kulde rekker ikke de minst viktige rommene opp til hjemkomst. To døgn borte ved −6 °C: bad og stue varme, kjøkkenet 1,8 °C under, soverommet 3,8, gangen 6,9 | **Åpen.** Hvert rom planlegges for seg og ser ikke at de andre vil ha den samme plassen under timegrensen. Appen sier fra (F15), men en samlet plan er ikke bygget |

**Meldt fra drift (F19, P1): ovner gikk til 35 °C.** Appen skrev «du satte 35 °C på
termostaten» uten at noen hadde rørt den. Rommets settpunkt ble lest fra den første termostaten
som svarte. I et rom med to ovner, der den første falt ut et øyeblikk, ble den andre ovnens
verdi tatt for en endring du hadde gjort — og skrevet til alle ovnene i rommet og holdt til
programmet skiftet. Rettet: hver termostat følges for seg, en termostat som nettopp er tilbake
dømmes ikke, verdier utenfor 5–30 °C tas ikke i bruk, og en ovn som ikke følger appen, rettes
og varsles. Hvem som først satte 35 °C på ovnen, er ikke avklart; det kom ikke fra appen.

**Komfort mot timegrense.** Rangordningen din setter komfort over effektstyring. Derfor senkes
et rom aldri mer enn 2 °C (panel) eller 3 °C (gulv) under målet for timens skyld, og et rom som
alt er kaldere enn det, varmes uansett. Etter et strømbrudd i kulde, eller ved −25 °C, holder
appen da ikke timegrensen. Den sier sannheten om timen i stedet.

Kjente svakheter som ikke er undersøkt eller rettet: tilstand for rom som er fjernet, slettes
ikke; fire ubekreftede punkter fra granskerne (`ARBEIDSPLAN.md`, «Ikke bekreftet»); at
widgetenes høyde følger innholdet, er ikke sett på en ekte Homey.

## 3. Sikkerhetsproblemer som ble funnet

Alle gjaldt berederen, bortsett fra de to siste.

1. Berederen kunne bli stående av når appen sluttet å styre (skyggemodus, styringen slått av).
2. Appen påsto at vannet var legionellasikret uten grunnlag.
3. Flytting av oppvarmingen var på som standard.
4. Ferie lot berederen stå av i opptil seks døgn.
5. Ingenting slo releet på om appen stoppet mens det var av.
6. Et varmeelement som dør midt i en oppvarming, så ut som en fullført oppvarming.
7. Eieren kunne «godta» å stå uten sikring i releet, og appen flyttet da oppvarmingen likevel
   (mitt eget valg tidligere i arbeidet — rettet).
8. Et tomt felt for dagtemperatur ble lagret som 0, og termostaten ble satt til 5 °C.
9. Overstyring av et rom tok imot enhver temperatur, også −40 og 45 °C.

Åpent: punkt 11 under (B9).

## 4. Hva som er rettet

Kort, per område. Innsendingen står i parentes.

- **Bereder** (`08c5d40`, `4b24aad`, `00e14e8`, `a045686`, `fff735d`, `9342043`): eget vern
  som hver av-kommando må gjennom; releet står på til fire forutsetninger er bekreftet; tak på
  36 timer mellom observerte fulle oppvarminger; ferie stopper ingenting; ærlig status; releet
  slippes på når appen slutter å styre.
- **Fordelingen** (`318ce4e`): varme rom som trekker strøm, regnes med i timen; bilen får ikke
  effekt som ikke finnes; berederens trekk telles.
- **Forbruksprognosen** (`a3b6f03`, `ee1114c`): gjelder resten av timen, etterprøves ved
  timeslutt, reserve per time på døgnet; helligdager regnes som helg.
- **Timegrensen** (`12697f0`): holder trinnet hele måneden, ikke bare i dag.
- **Strømregnskapet** (`648b1ad`, `104727b`): en måler som har falt ut, er ikke en måling;
  timer rundt utfall regnes riktig; bytte av register gir nytt nullpunkt; negativ effekt er
  null forbruk fra nettet; spotprisene følger prisområdet.
- **Romlæringen** (`e62f60c`): den nattlige omregningen ødela ikke lenger modellen; det læres
  ikke av en termostat som ikke svarer; en kveld med peis utløser ikke omlæring;
  sparerapporten overdriver ikke.
- **Hus og lading** (`64d1e9a`, `c750658`, `62b22d8`): hjemkomst og bortemodus; minste av- og
  på-tid for laderen; ugyldig hjemkomsttid stopper ikke styringen.
- **Måledata** (`b9c5519`, `2814648`, `fe7f06b`, `4dc766e`): romtemperatur, utemåler, vind og
  ovnseffekt valideres før bruk; følere som står stille, varsles; uten utetemperatur planlegges
  det ikke på en antatt verdi.
- **Kommandoer** (`43f790d`, `e5d0b65`): urimelige temperaturer og varigheter avvises; en
  endring du gjør på termostaten rett etter at appen skrev, holdes.
- **Når styringen svikter** (`e9cd350`, `ce9aa60`): vakt og nødregulering (punkt 16).
- **Innstillingene** (`05fb568`, `c340046`): et skjema som ikke ble lastet, kan ikke lagres og
  tømme innstillingene; tomme felt lagres ikke som 0; veiviseren overskriver ikke nyere valg.
- **Satser 2027** (`fc03f98`, `6a877a2`): punkt 12.
- **Vær** (`45fa393`): punkt 9.

## 5. Filer som er endret

101 filer, om lag 19 900 linjer lagt til og 1 070 fjernet. Full liste:
`git diff --stat origin/main..homey/gjennomgang`.

| Område | Filer |
| --- | --- |
| Nye moduler | `lib/vvbvern.js`, `lib/motorvakt.js`, `lib/trinnraad.js`, `lib/laeringsoversikt.js`, `lib/driftstall.js` |
| Endret kjerne | `app.js`, `api.js`, `kobling/motor.js`, `kobling/hus.js`, `lib/motor.js`, `lib/profil.js`, `lib/rommodell.js`, `lib/omregning.js`, `lib/vvb.js`, `lib/lading.js`, `lib/hus.js`, `lib/vaer.js`, `lib/stromkalkulator.js`, `lib/timemaler.js`, `lib/maalerkilde.js`, `lib/spotpris.js`, `lib/kostnad.js`, `lib/avgifter.js`, `lib/fastledd.js`, `lib/dagslogg.js`, `lib/diagnose.js`, `lib/sensorer.js` |
| Grensesnitt | `settings/index.html`, 14 filer under `widgets/` |
| Tester | 38 nye testfiler, én ny hjelpefil (`test/nodhus.js`) og 6 endrede under `test/` |
| Simulering | `scripts/simuler-prognose.js`, `scripts/simuler-trinn.js` |
| Dokumentasjon | `ARBEIDSPLAN.md`, `docs/BEREDER.md`, `docs/KILDER.md`, `docs/RAPPORT.md`, `README.md`, `README.txt`, `README.no.txt` |
| Versjon og bygg | `package.json`, `package-lock.json`, `app.json` (laget av `npm run bygg`), `.homeychangelog.json`, `.homeyignore`, `scripts/lag-app-json.js` |

App-id, driver-id-er, Flow-kort-id-er, kapabiliteter og innstillingsnøkler er ikke endret.
Home Assistant-integrasjonen (`custom_components/ki_energi`) er ikke rørt.

## 6. Nye funksjoner

- **Vern for berederen** og status BEKREFTET / ANSLÅTT / UKJENT / FEIL.
- **Vakt og nødregulering** når styringen feiler eller henger.
- **Avvik:** et kort på oversikten for måledata som mangler eller ikke kan stemme, gradert til
  opplysning, mulig avvik, varsel og kritisk.
- **Råd om effekttrinn:** seks råd i klartekst om grensene passer huset. Endrer ingen
  innstilling.
- **Læringsoversikt** (`GET /laering` og i innstillingene): hva som er lært, hvor godt
  prognosen treffer mot to enkle regler, og hva som mangler data.
- **Driftstall:** komfort og stabilitet per døgn og rom fra virkelig drift (35 døgn).
- **Lad en del av timen** (valgfritt, av som standard): for ladere som ikke får plass som jevn
  effekt.
- **Lært avvik mellom værvarsel og egen utemåler.**
- **Varsel** når Norgespris-avtalen mangler for året.

## 7. Slik fungerer læringen

- **Rommene:** hvert rom har en modell med varmetap, oppvarmingsevne, treghet, vind, sol fra
  tre himmelretninger og tap ved lufting. Den oppdateres fortløpende av målingene, og regnes om
  hver natt på de siste døgnene. Til rommet er lært, følger det programmet.
- **Husets øvrige forbruk:** mønster per ukedag og time av fem minutters snitt, og hvor mye
  prognosen pleier å bomme den timen på døgnet. Bommen bestemmer hvor mye effekt som holdes av.
- **Ovnenes og laderens virkelige effekt** læres av målingene.
- **Dine justeringer:** samme justering tre ganger på to forskjellige dager blir fast for dag
  eller natt i rommet, høyst ±2 °C.
- **Været:** avviket mellom varselet og egen utemåler læres per time på døgnet, høyst ±3 °C.

**Læringen kan ikke flytte sikkerhetsgrensene.** Berederens vern (`lib/vvbvern.js`) har faste
tall og leser ingenting som er lært. Grensene for gyldige temperaturer, rommenes laveste og
høyeste settpunkt og vaktas terskler er konstanter.

## 8. Slik beregnes varmekurver

Hvert rom regnes som ett varmelager: temperaturen faller mot utetemperaturen med en lært
tapsrate `k`, og ovnen løfter den med en lært rate `r` ganger pådraget. Gulvvarme har i tillegg
en lært forsinkelse. Vind øker tapet, og sol gir gratisvarme etter fasaden rommet har lært at
det har.

Varmeplanen prøver seg fram time for time, 36 timer fram, og velger pådraget som gir lavest
kostnad innenfor rommets nedre og øvre grense. Å gå under kravet koster 5 kr per grad og time,
langt over enhver strømpris, så komforten brytes bare når ovnen ikke rekker. Planen regner
forsiktig: litt svakere ovn og litt større tap enn lært, og halvparten av den varslede sola.

Forvarmingstiden til morgenen eller hjemkomsten følger av samme modell: jo kaldere ute, jo
tidligere start.

## 9. Slik brukes vær og posisjon

- Varselet hentes fra Meteorologisk institutt (api.met.no). Vilkårene er lest på siden og
  fulgt: appen oppgir hvem den er, venter til varselet er utløpt og minst en halvtime, spør med
  `If-Modified-Since`, og venter lenge etter et avslag.
- **Posisjonen sendes med to desimaler** (om lag én kilometer). Før var det fire (ti meter).
  Ingen annen opplysning om husstanden sendes. Posisjonen logges ikke.
- Har huset egen utemåler, brukes den for «nå», og avviket mot varselet læres.
- Mangler både varsel og utemåler, hviler varmeplanen, rommene følger programmet, og det
  varsles etter en halvtime.
- MET krediteres i innstillingene og i `README.md`, slik lisensen krever.

## 10. Slik korrigerer systemet seg selv

- Bommer rommodellen mer enn den pleier i minst seks timer, læres rommet på nytt.
- Var rommet for kaldt da dagen begynte, starter oppvarmingen tidligere neste gang. Faktoren
  kan ikke lenger låse seg på «ovnen er sterkere enn lært».
- Forbruksprognosen måles mot fasiten ved hver timeslutt. Bommer den ofte, holdes mer effekt av.
- Prognosens treff føres per døgn sammen med hva to enkle regler ville bommet med, laget før
  fasiten fantes. Blir en enkel regel bedre, vises det i læringsoversikten.
- Enkeltmålinger langt utenfor det vanlige får liten vekt, og verdier som ikke kan stemme,
  brukes ikke.

## 11. Berederen og legionella

**Hva kildene sier** (lest på sidene selv 24. desember, sitatene står i `docs/KILDER.md`):

- FHI: termostaten på minst 70 °C. «Hold varmtvannet varmt (minimum 60 grader)».
- Helsedirektoratets legionellaveileder gjelder virksomheter, ikke private hjem. Den sier at
  vannet ut fra berederen ikke bør være under 55 °C i mer enn 20 minutter per dag.
- En seniorrådgiver i FHI sa til NRK i 2022 at å slå av berederen «i noen timer» ikke er nok
  til at legionella vokser, så lenge den holder om lag 70 °C store deler av døgnet. Det er en
  uttalelse i pressen, ikke et offisielt råd.
- DSB fraråder smartplugger på beredere. Over 1500 W skal ha fast tilkobling.

**Hva appen gjør:**

- Standard: releet står på hele tiden, og berederens egen termostat styrer.
- Appen flytter oppvarmingen bare når du har bekreftet fire ting: termostaten står på minst
  70 °C, releet er fast montert av elektriker, releet måler effekt, og releet slår seg på av
  seg selv om Homey eller appen stopper. Uten det siste flytter appen ikke.
- Når den flytter: én full oppvarming i døgnet. Har den ikke sett termostaten koble ut på
  36 timer, blir releet stående på til det skjer, uansett pris, effekt og ferie.
- Slutter appen å styre, slår den releet på først.
- Appen sier aldri at vannet er legionellasikret. Den måler ikke temperatur, bare at
  termostaten kobler ut.

**Det som er åpent (B9).** Når appen flytter oppvarmingen, står berederen av det meste av
døgnet. Ingen kilde jeg har funnet, dekker det. Rådet om 55 °C i høyst 20 minutter kan ikke
vises oppfylt, fordi appen ikke måler vanntemperaturen. Innstillingene, `README.md` og
`docs/BEREDER.md` sier dette rett ut før du slår flyttingen på. 36 timer er appens eget valg,
ikke en offentlig grense.

**Garantier som krever maskinvare:** krasjer Homey eller går strømmen mens releet er av, kan
ikke appen gjøre noe. Det dekkes bare av et relé som slår seg på av seg selv. Homey er ikke,
og skal ikke være, den eneste sikringen mot legionella: det er berederens egen termostat.

## 12. Norgespris

- 2026: 40 øre per kWh uten mva (50 med). 2027: 45 øre (56,25 med). Begge lest i forskriften
  på Lovdata. Tak 5000 kWh per måned, 1000 for fritidsbolig.
- Satsene ligger i en tabell per år og slås opp på forbrukets dato. Forbruk i desember 2026
  regnes med 2026-satsen også etter nyttår.
- **Fra 2027 bestilles Norgespris for ett år om gangen.** Appen antar ikke at avtalen
  fortsetter: uten en registrert avtale for 2027 regnes det strømstøtte fra 1. januar, og du
  får et varsel. En bestilling til og med 20. januar gjelder fra 1. januar (forskriften).
- For 2028 og senere finnes ingen sats. Da vises Norgespris-beløpene som ukjente, aldri som
  fjorårets.
- At bestillingen åpner 5. januar 2027, er bare lest gjennom nettsøk. regjeringen.no avviser
  automatisk henting.
- Strømstøtte: 90 prosent over 77 øre (2026) og 79 øre (2027) uten mva, lest i forskriften.

## 13. Nettleie

- Kapasitetsleddet følger snittet av månedens tre høyeste døgnmakser. Timegrensen settes så
  trinnet holdes hele måneden, mellom en laveste og en absolutt grense du velger.
- Energileddet har dag- og nattsats, med helg og helligdager som natt der nettselskapet har det.
- Elavgiften for 2027 (7,32 øre) er vedtatt og lest på Lovdata. Husholdninger i innsatssonen i
  Finnmark og Nord-Troms har fritak.
- **Nettselskapenes satser for 2027 er ikke hentet inn**, bortsett fra BKK. Appen sier fra når
  den regner et nytt år med fjorårets satser, og du kan skrive inn egne.
- Enova-påslaget og merverdiavgiften lå i appen fra før og er ikke lest på nytt.

## 14. Import og eksport

- Strømregnskapet regner negativ effekt som null forbruk fra nettet. Et eksportregister brukes
  ikke som forbruk, og innstillingene foreslår importregisteret først.
- **Eksport og plusskunde er ikke modellert.** Appen regner ikke inntekt fra solceller, flytter
  ikke forbruk til timer med overskudd, og styrer ikke etter eksport.
- F6 er rettet: timens forbruk og prognose blir aldri negative når huset leverer strøm
  (scenario 17, 18 og 19).

## 15. Lastbalansering

Hvert minutt finner motoren hvor mye timen tåler, anslår det den ikke styrer, og fordeler
resten på rommene etter prioritet. Rom med prioritet 1 senkes aldri. Bilen får plass etter
varmen, bortsett fra under minstenivået du setter. Berederens trekk telles.

Fordelingen er lagt om (F1, F9, F14):

- Senkede rom regnes med det de ventes å trekke, ikke som null.
- Et rom senkes så dypt at termostaten faktisk slår av, og står senket minst tre minutter.
- Ingen rom slippes opp de siste 7,5 minuttene av timen, og et mål må ha stått et kvarter før
  et halvt trinns endring gjelder.
- Det timen har til gode, kan brukes opp til den absolutte grensen.
- Går timen over selv med reserven brukt, viker også rom som alt har kravet sitt.

En del av den tapte utgaven er ikke bygget igjen: varme en del av timen («skiver») til rom som
ikke får plass som jevn effekt. Detaljene står i `ARBEIDSPLAN.md`, «Bygget på nytt».

## 16. Feil og omstart

- **Vakta:** har styringen feilet i fem minutter, eller ett kall til Homey ikke har kommet
  tilbake på ti, går appen til nødregulering. Hvert rom settes til programmets temperatur etter
  klokka, og en bereder appen selv har slått av, slås på. Du får ett varsel om hva som er
  gjort, og ett når styringen virker igjen.
- **Nødreguleringen ser bort fra** timens grense, priser og bortemodus, og rører ikke
  elbilladeren. Bilen kan altså lade uten effektstyring mens feilen varer.
- **Omstart:** appen gjentar ikke gamle kommandoer. Termostatene leses inn på nytt, og det de
  står på, regnes ikke som en justering fra deg. Tilstanden lagres hvert femte minutt og i det
  et relé eller laderen slås av eller på.
- **Grenser:** vakta lever i appen. Krasjer appen eller Homey, eller går strømmen, kjøres
  ingenting av dette. Tersklene er valgt, ikke målt.
- En uavhengig gransking av vakta fant 14 tilfeller der det lovede ikke holdt. Alle er rettet
  (`ce9aa60`).

## 17. Tester som er kjørt

- `npm test`: 734 tester i 64 filer, mot etterlignede enheter, et simulert rom med kjent
  fysikk og en simulert bolig. Kjørt 24. desember på den siste koden. Tar om lag halvannet minutt.
- Publiseringsvalidering (`homey app validate --level publish`): godkjent, med en kjent
  advarsel om tillatelsen `homey:manager:api`.
- For hver retting er de nye testene kjørt mot koden før, for å se at de faktisk feiler der.
  Tallene står i `ARBEIDSPLAN.md` under «Kjørte kontroller».
- To simuleringer med syntetisk last: forbruksprognosen (`scripts/simuler-prognose.js`) og
  timegrensen (`scripts/simuler-trinn.js`).
- De 40 scenarioene som hele forløp gjennom en simulert bolig (`scripts/simuler-scenarier.js`),
  på koden nå og på koden før omleggingen.

**Ikke kjørt:** noe på en ekte Homey; Home Assistant-integrasjonens Python-tester.

### De 40 scenarioene

Alle 40 kjøres som hele forløp: den ekte appen styrer en simulert bolig med fem rom, bereder,
strømmåler og (der det trengs) elbil og solceller, minutt for minutt. Hvert scenario har
mellom fire og tolv sjekker, 264 i alt. Hva som sjekkes i hvert, og alle tallene, står i
`docs/SCENARIER.md`.

Tall i parentes er fra koden før omleggingen (`f9b2f19`), kjørt med samme simulator.

| Nr | Scenario | Sjekker | Under kravet, snitt °C | Høyeste time kWh | Timer over grensen | Skrivinger | Tatt tilbake |
|---:|---|---:|---:|---:|---:|---:|---:|
| 1 | Normal vinterdag med minus 5 grader | 8/8 (6/8) | 0.3 (0.33) | 4.37 (4.58) | 0 | 323 (1529) | 14 (493) |
| 2 | Ekstrem kulde med minus 25 grader | 7/7 (6/7) | 1.89 (1.92) | 8.43 (8.06) | 4 (5) | 157 (539) | 10 (102) |
| 3 | Kraftig vind ved lave temperaturer | 5/5 | 1.19 (1.33) | 6.85 (8.03) | 4 | 175 (525) | 18 (145) |
| 4 | Rask overgang fra kulde til mildvær | 4/4 | 0.58 (0.53) | 4.75 (4.66) | 1 (0) | 155 (741) | 7 (225) |
| 5 | Solrik vinterdag | 5/5 | 0.32 | 4.72 (4.55) | 1 (0) | 134 (530) | 3 (198) |
| 6 | Overskyet dag med uventet sol | 4/4 | 0.21 | 4.56 (4.33) | 0 | 137 (582) | 6 (211) |
| 7 | Brått temperaturfall gjennom natten | 4/4 | 0.58 (0.64) | 6.79 (7.23) | 3 (4) | 167 (654) | 15 (188) |
| 8 | Morgenoppvarming med flere aktive rom | 8/8 (7/8) | 0.5 (0.47) | 4.48 (4.87) | 0 (1) | 146 (509) | 16 (122) |
| 9 | Samtidig oppvarming og elbillading | 5/5 | 0.12 (0.24) | 4.26 (4.23) | 0 | 136 (510) | 11 (145) |
| 10 | Samtidig VVB-oppvarming og høy effektbruk | 7/7 | 0.37 (0.36) | 5.7 (5.64) | 1 | 50 (216) | 0 (61) |
| 11 | Risiko for nytt kapasitetstrinn | 5/5 | 0.05 (0.07) | 4.03 (3.97) | 0 | 20 (177) | 0 (68) |
| 12 | Allerede etablert høyt kapasitetstrinn | 4/4 | 0.07 (0.05) | 3.9 (5) | 0 | 17 (104) | 0 (38) |
| 13 | Norgespris innenfor månedstaket | 6/6 (5/6) |  |  |  |  |  |
| 14 | Norgespris ved overskridelse av månedstaket | 6/6 |  |  |  |  |  |
| 15 | Negativ spotpris | 8/8 | 0.03 (0.04) | 4.35 (4.15) | 0 | 85 (317) | 6 (101) |
| 16 | Svært høy spotpris | 6/6 | 0.07 (0.1) | 4.25 (4.1) | 0 | 124 (503) | 4 (145) |
| 17 | Høy lokal solproduksjon | 6/6 (4/6) |  |  |  |  |  |
| 18 | Høy strømeksport | 7/7 (5/7) |  |  |  |  |  |
| 19 | Endring mellom import og eksport | 7/7 (6/7) | 0.03 (0.02) | 1.97 (1.89) | 0 | 17 (109) | 0 (51) |
| 20 | Manglende værdata | 12/12 |  |  |  |  |  |
| 21 | Manglende strømprisdata | 6/6 (5/6) | 1.14 (0.73) | 4.83 (5.6) | 2 (1) | 70 (440) | 4 (124) |
| 22 | Feil temperaturmåling | 7/7 |  |  |  |  |  |
| 23 | Fastlåst temperatursensor | 7/7 |  |  |  |  |  |
| 24 | Utilgjengelig varmtvannsbereder | 6/6 |  |  |  |  |  |
| 25 | VVB som ikke varmer som forventet | 7/7 |  |  |  |  |  |
| 26 | Omstart av Homey midt under regulering | 7/7 |  |  |  |  |  |
| 27 | Strømbrudd og gjenoppstart | 8/8 (7/8) |  |  | 1 |  |  |
| 28 | Overgang til sommertid | 6/6 |  | 4.53 (4.58) |  |  |  |
| 29 | Overgang til vintertid | 6/6 |  | 4.33 (4.41) |  |  |  |
| 30 | Månedsskifte | 7/7 |  |  |  |  |  |
| 31 | Årsskifte | 6/6 |  |  |  |  |  |
| 32 | Endring av nettleietariff | 6/6 |  |  |  |  |  |
| 33 | Utløp eller endring av Norgespris | 6/6 |  |  |  |  |  |
| 34 | Manuell temperaturendring | 7/7 |  |  |  |  |  |
| 35 | Ferie og hjemkomst | 10/10 (8/10) |  | 4.76 (5.19) | 1 (2) |  |  |
| 36 | Åpent vindu under oppvarming | 8/8 |  |  |  |  |  |
| 37 | Vedfyring eller annen ekstern varme | 6/6 |  |  |  |  |  |
| 38 | Feil eller nullstilling i energimåler | 9/9 (5/9) |  |  |  |  |  |
| 39 | Flere samtidige styringskommandoer | 8/8 |  |  |  |  |  |
| 40 | Langvarig drift med høy hendelsesfrekvens | 7/7 (6/7) | 0.37 (0.3) | 5.86 (6.53) | 4 (5) |  |  |

Huset i simuleringen er med vilje trangt: ved −5 °C og kaldere får det ikke både full varme og
bereder innenfor 4,7 kWh i timen. Timer går derfor over grensen i scenario 2, 3, 4, 5, 7, 10,
21, 27, 35 og 40. I scenario 4, 5, 21 og 35 er det med 0,02–0,13 kWh, under trinnet på 5 kWh
som grensen forsvarer. I scenario 2, 3, 7, 10, 27 og 40 går timer også over trinnet; der er
det sjekket at appen har sagt fra at alt som kan senkes, er senket.

## 18. Tester som besto og feilet

- **Nå:** 734 av 734 består, og 264 av 264 sjekker i scenarioene holder.
- **På koden før omleggingen** holdt 19 av de 264 sjekkene ikke. De nye testene for
  fordelingen (9) og måleren (6) feiler alle på den koden.
- **Etter omleggingen** feilet seks eksisterende tester. To viste en reell mangel (målet må
  følge med en gang når planen forsvinner), som ble rettet i koden. Fire hadde forutsetninger
  som ikke lenger gjaldt, og fikk nye inndata.
- **Scenario 29, 35 og 36,** som ikke var undersøkt da containeren ble byttet, er nå kjørt.
  Scenario 35 fant F15 og F18.
- **Sjekker jeg selv måtte rette:** fem sjekker i scenarioene var for strenge for det huset
  fysisk klarer (bad ved −25 °C, alle rom varme kl. 08 ved −8 °C), og tre kunne ikke slå ut.
  De er skrevet om. Det står i `docs/SCENARIER.md` hva hver sjekk krever.
- **Underveis** feilet tester flere ganger før rettingene var riktige. Det som var feil i
  koden, ble rettet i koden. To tester ble rettet fordi testen selv var feil; det står i
  «Kjørte kontroller».

## 19. Forbedringer som faktisk er målt

Ingenting er målt i et ekte hus. Dette er målt i simulering med syntetisk last, og kan kjøres
på nytt:

- **Forbruksprognosen**, 70 døgn, tre frø, mot to enkle regler («som nå» og «mønster»):
  RMS-feil 0,34–0,37 kW mot 0,44–0,50. Andel timer over reserven 5,0–5,5 % mot 7,7–9,0 %.
- **Ny mot gammel prognosemodul:** RMS-feil ned fra 0,39–0,44 til 0,34–0,37 kW, og reserven
  ned fra om lag 0,5 til 0,35 kW.
- **Timegrensen**, 300 syntetiske måneder: et lite hus uten elbil holder trinnet under 5 kW i
  43 % av månedene i mildt vær mot 25 % før, 21 % mot 6 % i normalt, 6 % mot 1 % i kaldt.
- **De 40 scenarioene, før og etter omleggingen** (simulert bolig, `docs/SCENARIER.md`):
  skrivinger til termostatene på en vinterdag 1529 → 323; skrivinger som tok tilbake den
  forrige 493 → 14; høyeste time 4,58 → 4,37 kWh mot grensen 4,7; snittavvik fra kravet
  0,33 → 0,30 °C. Ikke alt ble bedre: i tre scenarioer går én time mer enn før 0,02–0,13 kWh
  over grensen (under trinnet på 5 kWh), og i morgentimene uten pris er rommene 0,4 °C kaldere.
- **Enkelttilfeller gjenskapt før og etter:** bil under minstenivået i en full time: 3,88 kWh
  → 2,95 kWh mot grensen 3,0. Motoren feiler i en time: stue 17 °C, bad 7 °C, bereder av og
  ingen varsel → 19 °C, 24 °C, bereder på og ett varsel.

## 20. Forbedringer som bare er ventet

- Lavere strømregning. Ikke målt, og ikke tallfestet.
- Bedre komfort om morgenen og ved hjemkomst av rettingene i romlæringen. Granskeren målte det
  i sitt simulerte hus, men de skriptene er borte.
- Færre falske topper i kapasitetsleddet av rettingene i strømregnskapet.
- Færre slitasjeskrivinger til termostatene i et ekte hus. Målt i simulering, ikke hjemme.

## 21. Det som krever reelle målinger

- Om tersklene passer: 36 timer for berederen, fem og ti minutter for vakta, grensene for
  gyldige temperaturer, tre timer for en føler som står.
- Om prognosen slår de enkle reglene i ditt hus. Læringsoversikten viser det etter noen uker.
- Komfort og stabilitet. Driftstallene samler det fra første dag.
- Om berederen faktisk når temperaturen. Det krever en temperaturføler; appen ser bare effekt.
- Om widgetene får riktig høyde.

## 22. Det du må konfigurere i Homey

Ingenting endres av seg selv ved oppgradering, bortsett fra dette: **en bereder appen i dag
flytter til natta, blir stående på hele tiden** til du har bekreftet forutsetningene.

- **Bereder** (*Bereder, bil og lys*): termostatens temperatur, om releet er fast montert, om
  det måler effekt, og hva det gjør når Homey faller ut. I selve releet: sett det til å slå
  seg på igjen selv etter en viss tid («auto på»), og til å stå på etter strømbrudd. Appen kan
  ikke kontrollere at releet er stilt slik du oppgir. Er du i tvil, eller bor det noen sårbare
  i huset: la releet stå på.
- **Norgespris** (*Strøm*): registrer avtalens startdato for 2027 når du har bestilt. Bestill
  innen 20. januar for at den skal gjelde fra 1. januar.
- **Nettleie 2027:** se over satsene når nettselskapet ditt har lagt dem ut, og skriv dem inn
  om de er endret.
- **Valgfritt:** «Lad en del av timen», laderens hviletider, laveste og absolutte timegrense.
- **Når du publiserer** (`homey app publish`): svar nei til å øke versjonsnummeret, og velg
  «Publish to Test».

## 23. Informasjon som mangler

- Produsentens krav for din bereder og ditt relé. Jeg har ikke lest noen av manualene.
- Om releet ditt har en innstilling for tilstand etter strømbrudd, og hva den står på.
- Nettselskapets satser for 2027.
- Helsenorges varslede artikkel om legionella i private hjem. Ikke funnet.
- En offentlig grense for hvor lenge en husholdningsbereder kan stå av. Ikke funnet.
- Hvordan strømleverandøren fører merverdiavgift på negativ spotpris. Appen ganger med 1,25
  som ellers; det er ikke sjekket.

## 24. Slik ruller du tilbake

- **Uten å installere noe:** slå av «Motoren er på» under *Varme*, eller slå på skyggemodus.
  Appen slutter da å skrive til termostatene, og slår på berederens relé om det var appen som
  slo det av.
- **Til forrige versjon:** installer 0.8.16 fra `main`. Innstillingsnøklene er de samme, og
  den nye versjonen lagrer noen flere felt som 0.8.16 ikke kjenner. **Nedgradering er ikke
  prøvd.** 0.8.16 flytter berederens oppvarming til natta igjen så snart et relé er valgt.
- **I koden:** grenen er ikke flettet inn. `main` er urørt. Hver retting er sin egen
  innsending og kan tas ut for seg.
- Ingen historiske data er slettet. Tilstand lagret av 0.8.16 tas over av 0.8.18.

## 25. Kilder

Alle står i `docs/KILDER.md` med lenke, sitat, og hvordan hver er lest.

- **Lest på sidene selv 24. desember 2026:** FHI (legionella hjemme, smittevernhåndboka),
  Helsedirektoratets legionellaveileder, DiBK (TEK17 § 15-5), DSB, Elsikkerhetsportalen, Høiax,
  Lovdata (Norgespris, strømstøtte, elavgift, særavgiftsloven), Skatteetaten, Meteorologisk
  institutt (vilkår og lisens), hvakosterstrommen.no, Homey SDK.
- **Pressen, merket som det:** to NRK-saker fra 2022.
- **Bare gjennom nettsøk:** regjeringen.no.
- **Tatt ut:** et sitat om at berederen ikke bør stå av i ferier, som var tilskrevet FHI. Det
  finnes ikke på noen gjeldende offisiell side.

Ingen kode er kopiert fra andre prosjekter.

## 26. Anbefalinger

1. **F18 er åpen.** Kommer du hjem fra ferie i kulde, bør hjemkomsten settes tidlig, eller
   timegrensen heves den dagen. En samlet plan for alle rommene er det som løser det.
2. **Avgjør B9.** Tre veier: la flyttingen av berederen stå som et opplyst valg (som nå), ta
   den helt bort, eller bygge en mildere variant der releet bare er av noen få timer i døgnet.
   Den siste ligger nærmest det FHI-rådgiveren beskrev. Den er ikke bygget.
3. **Kjør i skyggemodus først.** Da regner appen og viser hva den ville gjort, uten å skrive til
   termostatene. Se på avvik, driftstall og læringsoversikt i en uke eller to.
4. **Publiser til test, ikke til alle,** til versjonen har gått i skyggemodus hos deg.
5. **Senere:** eksport og plusskunde, temperaturføler på berederen som tilleggskilde, to biler
   på én lader, `/priser` fra lokal midnatt, og Home Assistant-integrasjonen, som har sin egen
   timemåler og ikke har fått rettingene.
