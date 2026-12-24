# De 40 scenarioene

Strømstyrer kjøres gjennom 40 scenarioer i en simulert bolig. Hvert scenario bygger huset,
lar appen styre det minutt for minutt, og sjekker det appen gjorde. Scenarioene er de 40 som
er listet i oppdraget (punkt 28), med samme navn og nummer.

**Alt her er simulert.** Det er en modell av et hus, ikke et hus. Tallene viser hvordan appen
oppfører seg mot modellen, og hvordan en endring i koden flytter dem. De er ikke målinger, og
de sier ikke hva du sparer. Ingenting av dette er prøvd på en ekte Homey, og ingen kommandoer
er sendt til ekte utstyr.

## Hva som kjøres

- **Appen selv.** `test/simbolig.js` starter den ekte `KiEnergiApp` med de samme modulene som
  går på Homey (kalkulator, motor, hus, vakt, API). Bare Homey-plattformen, klokka og
  internett (MET og hvakosterstrommen.no) er byttet ut.
- **Huset.** Fem rom med hver sin varmebalanse (ovnseffekt, varmetap, vind, sol, treghet i
  gulv, varme mellom naborom), termostater med 0,3 °C hysterese, en bereder på 200 liter og
  2 kW med tre dusjer i døgnet, husholdningsforbruk som varierer gjennom dagen, og en
  strømmåler med effekt og kWh-teller. Elbil og solceller legges til der scenarioet trenger det.
- **Oppsettet.** Elvia, laveste kapasitetstrinn forsvares (grense 4,7 kWh i timen: trinnet på
  5 kWh minus 0,3 i reserve), rommene er ferdig lært, berederen står på hele tiden (ingen
  lastflytting, som er standard).

Huset er med vilje trangt: ved −5 °C og kaldere får det ikke både full varme og bereder
innenfor 4,7 kWh. Det er for å se hva appen gjør når det ikke går opp.

## Slik kjøres de

```
npm test                                   # scenarioene er med (test/scenarier-a … -d.test.js)
node scripts/simuler-scenarier.js          # alle, med tallene
node scripts/simuler-scenarier.js 27 35    # bare disse
node scripts/simuler-scenarier.js --json ny.json
node scripts/simuler-scenarier.js --tabell ny.json gammel.json
```

For å sammenlikne med en eldre utgave av koden: sjekk den ut et annet sted, kopier
`test/simbolig.js` og `test/scenarier.js` dit, og kjør med `--rot <mappa>/homey --json gammel.json`.

## Resultat

264 sjekker i 40 scenarioer. Alle holder på koden slik den er nå. På koden før omleggingen
av fordelingen og målerrettingene (commit `f9b2f19`) holdt 19 av dem ikke.

Tall i parentes er fra koden før omleggingen. «Tatt tilbake» er skrivinger til en termostat
som satte den tilbake til verdien den hadde før forrige skriving, innen ti minutter.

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

### Det tallene viser

- **Ro i termostatene.** På den vanlige vinterdagen (1) skrev appen 323 ganger til
  termostatene, mot 1529 før, og 14 skrivinger tok tilbake den forrige, mot 493. Det samme
  mønsteret går igjen i alle scenarioene med varmestyring.
- **Timegrensen.** Høyeste time er lavere i de fleste trange scenarioene (3, 7, 8, 12, 21, 35,
  40). I tre scenarioer (4, 5 og 21) går én time mer enn før 0,02–0,13 kWh over grensen på 4,7
  — under trinnet på 5 kWh, som er det som koster. Scenario 21 holdt 4,83 mot 5,60 før.
- **Komfort.** Snittavviket fra kravet er omtrent som før i de fleste scenarioene. I morgentimene
  uten pris (21) er rommene kaldere enn før (1,14 mot 0,73 °C under kravet): grensen holdes bedre,
  og det koster varme. I ekstrem kulde (2, 3, 7) kan ikke huset holde både kravene og grensen;
  da sier appen fra («alt som kan senkes er senket»).
- **Ærlig prognose.** Etter strømbruddet (27) viste appen 4,87 kWh for en time som endte på
  8,26. Nå viser den 8,21. Størst bom et kvarter før timeslutt er 0,30 kWh mot 1,47.
- **Måleren.** Et sprang i telleren (38) ble vist som 5004 kWh «hittil i timen», og et hus som
  leverer strøm (17, 18) ga negativ timeprognose (ned til −9,97 kWh). Begge deler er borte.

### Feil scenarioene fant

| Funn | Scenario | Hva som var galt | Rettet |
|---|---|---|---|
| F1 | 27 | Timeprognosen regnet senkede rom som om de ikke trakk strøm, også når de var kaldere enn det de var senket til. | Ja |
| F2 | (egen test) | Falt måleren ut midt i timen, sto «hittil i timen» stille, og rom ble sluppet opp på et tall som ikke stemte. | Ja |
| F3 | 38 | Et sprang i telleren ble vist som timens forbruk, og styringen regnet tillatt effekt til minus flere tusen kW. | Ja |
| F6 | 17, 18 | Når huset leverte strøm, ble timens forbruk og prognose negativ. | Ja |
| F9 | 1 og flere | Settpunktene hoppet: rom ble senket og sluppet opp igjen flere ganger i timen. | Ja |
| F14 | 8 | Et viktig rom ble forvarmet over kravet sitt mens timen lå an til å gå over, fordi rommene etter ikke kunne senkes mer. | Ja |
| F15 | 35 | Ved hjemkomst sa appen «Huset er varmt og klart» med gangen på 13 °C av 20. | Ja |
| F16 | 13, 21 | «Forvarming i billig time» ble sagt også når prisen er den samme hele døgnet. | Ja |
| F17 | 38 | Sprang og nullstilling i telleren ble håndtert uten at det ble sagt noe sted. | Ja |
| F18 | 35 | Etter lang ferie i kulde rekker ikke de minst viktige rommene opp til hjemkomst: appen begynner om lag 14 timer før, og timegrensen rekker ikke til alle rom. | **Nei** — se under |

### Det som ikke er løst

- **F18, oppvarming etter ferie.** I scenario 35 er badet og stua varme ved hjemkomst, mens
  kjøkkenet mangler 1,8 °C, soverommet 3,8 °C og gangen 6,9 °C. Timene fra kl. 06 til 16 lå
  på 4,0–4,6 kWh, så grensen var brukt; natta før var det ledig plass (2,6–3,1 kWh). Hvert rom
  planlegges for seg, og planen ser ikke at de andre rommene vil ha den samme plassen. Appen
  sier nå fra om hvilke rom som ikke rakk opp. En samlet plan for alle rommene er ikke bygget.
- **Hard kulde og strømbrudd.** Når huset er kaldere enn 2–3 °C under kravet, varmes rommene
  uansett timegrense (komfort går foran effektstyring i rangordningen). Timen etter strømbruddet
  i scenario 27 endte på 8,26 kWh mot en grense på 4,7. Appen holder ikke grensen da — den sier
  sannheten om timen.
- **En termostat med død føler.** I scenario 23 regulerer termostaten selv på føleren som står,
  og slår aldri på. Rommet falt til 12 °C. Appen oppdaget det etter 3 timer og 13 minutter og
  varslet, men kan ikke få en slik termostat til å varme uten å skru den opp i blinde, og det
  gjør den ikke.
- **Bereder som ikke varmer.** I scenario 25 står releet på, men elementet er dødt. Appen sier
  aldri at vannet er varmt, og varsler etter 48 timer uten strømtrekk (en varm, ubrukt tank kan
  stå over et døgn uten å trekke strøm, så den venter). Vannet var da nede i 16 °C i modellen.
  Appen kan ikke måle vanntemperaturen, og oppdager derfor ikke dette raskere.

## Scenarioene

### 1. Normal vinterdag med minus 5 grader

Målt i simuleringen: under kravet i snitt (°C): 0,3; lengst under kravet (°C): 2,33; høyeste time (kWh): 4,37; timer: 24; timer over grensen: 0; skrivinger til termostatene: 323; skrivinger som tok tilbake den forrige: 14; største bom i timeprognosen kl. :45 (kWh): 0,56; brukt (kWh): 91,36.

Sjekket:
- ingen time over grensen
- rommene ligger i snitt under en halv grad under kravet
- under 500 skrivinger til termostatene på et døgn
- under 30 skrivinger som tar tilbake den forrige
- prognosen et kvarter før timeslutt bommer med under 0,75 kWh i alle døgnets timer
- badet (prioritet 1) er aldri senket
- appen har ikke slått av berederen
- appen kastet ingen feil

Holdt ikke før omleggingen: under 500 skrivinger til termostatene på et døgn (1529); under 30 skrivinger som tar tilbake den forrige (493).

### 2. Ekstrem kulde med minus 25 grader

Målt i simuleringen: under kravet i snitt (°C): 1,89; lengst under kravet (°C): 4,42; høyeste time (kWh): 8,43; timer: 12; timer over grensen: 4; skrivinger til termostatene: 157; skrivinger som tok tilbake den forrige: 10; bad under maks: 1,69; største bom i timeprognosen kl. :45 (kWh): 0,49; alt senket: 6.

Sjekket:
- appen sier fra at alt som kan senkes er senket
- ingen rom er senket mer enn det største trinnet (3 °C gulv, 2 °C panel)
- badet har aldri settpunkt under kravet
- prognosen bommer med under 0,8 kWh
- badet (prioritet 1) er aldri senket
- appen har ikke slått av berederen
- appen kastet ingen feil

Holdt ikke før omleggingen: prognosen bommer med under 0,8 kWh (1.24).

### 3. Kraftig vind ved lave temperaturer

Målt i simuleringen: under kravet i snitt (°C): 1,19; lengst under kravet (°C): 4,03; høyeste time (kWh): 6,85; timer: 10; timer over grensen: 4; skrivinger til termostatene: 175; skrivinger som tok tilbake den forrige: 18; alt senket: 4.

Sjekket:
- timer over grensen er meldt som at alt er senket
- badet holder seg innen 1 °C av kravet
- vinden er med i bildet
- badet (prioritet 1) er aldri senket
- appen kastet ingen feil

### 4. Rask overgang fra kulde til mildvær

Målt i simuleringen: under kravet i snitt (°C): 0,58; lengst under kravet (°C): 2,71; høyeste time (kWh): 4,75; timer: 14; timer over grensen: 1; skrivinger til termostatene: 155; skrivinger som tok tilbake den forrige: 7; over maks etter: 1,32; under snitt etter: 0.

Sjekket:
- ingen time over grensen etter omslaget
- rommene varmes ikke mer enn 2,5 °C over kravet i mildværet
- rommene ligger i snitt under 0,3 °C under kravet i mildværet
- appen kastet ingen feil

### 5. Solrik vinterdag

Målt i simuleringen: under kravet i snitt (°C): 0,32; lengst under kravet (°C): 2,3; høyeste time (kWh): 4,72; timer: 11; timer over grensen: 1; skrivinger til termostatene: 134; skrivinger som tok tilbake den forrige: 3; stue paa andel: 0,07; stue maks: 22,8.

Sjekket:
- ingen time når trinnet på 5 kWh uten at appen har sagt at alt som kan senkes er senket
- ingen time over grensen mens sola varmer (kl. 10–16)
- ovnen i stua (sørvendt) står for det meste av midt på dagen
- appen setter ikke stua høyere enn 1,5 °C over kravet
- appen kastet ingen feil

### 6. Overskyet dag med uventet sol

Målt i simuleringen: under kravet i snitt (°C): 0,21; lengst under kravet (°C): 2,31; høyeste time (kWh): 4,56; timer: 11; timer over grensen: 0; skrivinger til termostatene: 137; skrivinger som tok tilbake den forrige: 6; stue maks: 22,8.

Sjekket:
- ingen time over grensen
- stua blir ikke varmet over 26 °C
- ovnen i stua står av mer enn halve tiden mens sola varmer
- appen kastet ingen feil

### 7. Brått temperaturfall gjennom natten

Målt i simuleringen: under kravet i snitt (°C): 0,58; lengst under kravet (°C): 4,09; høyeste time (kWh): 6,79; timer: 13; timer over grensen: 3; skrivinger til termostatene: 167; skrivinger som tok tilbake den forrige: 15; varselavvik: -1,7.

Sjekket:
- utetemperaturen appen bruker, er den målte — ikke varselets
- timer over grensen er meldt
- badet holder seg innen 1 °C av kravet
- appen kastet ingen feil

### 8. Morgenoppvarming med flere aktive rom

Målt i simuleringen: under kravet i snitt (°C): 0,5; lengst under kravet (°C): 2,31; høyeste time (kWh): 4,48; timer: 8; timer over grensen: 0; skrivinger til termostatene: 146; skrivinger som tok tilbake den forrige: 16; mangler kl8: {"stue": 1.3, "kjokken": 0.4, "soverom": 1.7, "bad": -0.4, "gang": 2.1}.

Sjekket:
- ingen time når trinnet på 5 kWh uten at appen har sagt at alt som kan senkes er senket
- høyst én time over grensen på 4,7 kWh, og da med under 0,2
- stua er innen 1 °C av dagkravet kl. 06:30, før dusjingen begynner
- rom som ligger mer enn 1 °C under kravet kl. 08, er senket for timens skyld eller varmes
- forvarmingen begynner før dagen: stua får mål over nattkravet før kl. 06
- under 150 skrivinger
- badet (prioritet 1) er aldri senket
- appen kastet ingen feil

Holdt ikke før omleggingen: under 150 skrivinger (509).

### 9. Samtidig oppvarming og elbillading

Målt i simuleringen: under kravet i snitt (°C): 0,12; lengst under kravet (°C): 2,09; høyeste time (kWh): 4,26; timer: 9; timer over grensen: 0; skrivinger til termostatene: 136; skrivinger som tok tilbake den forrige: 11; bil soc: 34,6.

Sjekket:
- ingen time over grensen
- bilen har ladet
- rommene ligger i snitt under 0,6 °C under kravet
- badet (prioritet 1) er aldri senket
- appen kastet ingen feil

### 10. Samtidig VVB-oppvarming og høy effektbruk

Målt i simuleringen: under kravet i snitt (°C): 0,37; lengst under kravet (°C): 2,3; høyeste time (kWh): 5,7; timer: 4; timer over grensen: 1; skrivinger til termostatene: 50; skrivinger som tok tilbake den forrige: 0; time17: 5,7; største bom i timeprognosen kl. :45 (kWh): 0,48; tank lavest: 57,5.

Sjekket:
- berederen varmer etter tappingen
- appen har ikke slått av berederen
- rommene viker: minst tre rom er senket mens berederen og komfyren går
- går timen over, er det meldt at alt er senket
- prognosen bommer med under 0,6 kWh
- badet (prioritet 1) er aldri senket
- appen kastet ingen feil

### 11. Risiko for nytt kapasitetstrinn

Målt i simuleringen: under kravet i snitt (°C): 0,05; lengst under kravet (°C): 0,34; høyeste time (kWh): 4,03; timer: 4; timer over grensen: 0; skrivinger til termostatene: 20; skrivinger som tok tilbake den forrige: 0; time12: 3,4.

Sjekket:
- timen med ekstra last holdt seg under trinnet på 5 kWh
- appen forsvarte trinnet: grensen var 4,7 kWh
- rom ble senket for å få det til
- varmen er tilbake innen en time etterpå
- appen kastet ingen feil

### 12. Allerede etablert høyt kapasitetstrinn

Målt i simuleringen: under kravet i snitt (°C): 0,07; lengst under kravet (°C): 0,32; høyeste time (kWh): 3,9; timer: 4; timer over grensen: 0; skrivinger til termostatene: 17; skrivinger som tok tilbake den forrige: 0; grense: 6.

Sjekket:
- grensen er hevet til det trinnet som alt er tatt tåler
- rommene senkes ikke for et trinn som alt er tapt
- ingen time over den absolutte grensen
- appen kastet ingen feil

### 13. Norgespris innenfor månedstaket

Målt i simuleringen: kraft: 0,5; spot: 0,75; strom kr: 4,75; brukt (kWh): 9,506; gjenstaar kwh: 4990,5.

Sjekket:
- Norgespris er aktiv
- kraftprisen er Norgespris, ikke spot
- strømstøtte regnes ikke i tillegg
- kraften er ført til Norgespris for hele forbruket
- ingen rom forvarmes «i billig time» når prisen er den samme hele døgnet
- appen kastet ingen feil

Holdt ikke før omleggingen: ingen rom forvarmes «i billig time» når prisen er den samme hele døgnet (["Forvarming i billig time"]).

### 14. Norgespris ved overskridelse av månedstaket

Målt i simuleringen: kraft foer: 0,5; kraft etter: 2; kwh over taket: 4,32.

Sjekket:
- før taket: Norgespris
- etter 5000 kWh: Norgespris er ikke lenger aktiv
- kraftprisen er spot med mva
- det som er brukt over taket, er ført til spotpris
- strømstøtte regnes ikke over taket heller
- appen kastet ingen feil

### 15. Negativ spotpris

Målt i simuleringen: under kravet i snitt (°C): 0,03; lengst under kravet (°C): 0,76; høyeste time (kWh): 4,35; timer: 8; timer over grensen: 0; skrivinger til termostatene: 85; skrivinger som tok tilbake den forrige: 6; spot kl1330: -0,1875; total kl1330: 0,6125; kraft kr i de negative timene: -1,92; kwh i de negative timene: 10,24.

Sjekket:
- ingen time over grensen
- ingen rom settes mer enn 2 °C over kravet, selv om strømmen er gratis
- varme lagres i de billige timene: minst ett rom har mål over kravet
- prisen vises som negativ, uten strømstøtte
- kraften som er brukt i de negative timene, er ført med negativt fortegn
- nettleie og avgifter betales fortsatt: totalprisen er over spotprisen
- appen har ikke slått av berederen
- appen kastet ingen feil

### 16. Svært høy spotpris

Målt i simuleringen: under kravet i snitt (°C): 0,07; lengst under kravet (°C): 0,48; høyeste time (kWh): 4,25; timer: 8; timer over grensen: 0; skrivinger til termostatene: 124; skrivinger som tok tilbake den forrige: 4; pris kl18: 3,1663; stotte kl18: 12,6337; nivaa: dyr.

Sjekket:
- ingen rom settes under kravet for prisens skyld
- rommene ligger i snitt under 0,4 °C under kravet i de dyre timene
- strømstøtten er regnet med
- prisnivået er meldt som svært høyt
- appen har ikke slått av berederen
- appen kastet ingen feil

### 17. Høy lokal solproduksjon

Målt i simuleringen: importert: 0,94; fort: 0,943; laveste kw: -6,67.

Sjekket:
- timens forbruk fra nettet er aldri regnet som negativt
- timens prognose er aldri negativ
- månedens forbruk er det måleren har importert
- ingen topp er ført fra timer med eksport
- ingen rom er senket: huset leverer strøm
- appen kastet ingen feil

Holdt ikke før omleggingen: timens forbruk fra nettet er aldri regnet som negativt; timens prognose er aldri negativ (-6.23).

### 18. Høy strømeksport

Målt i simuleringen: eksportert: 46,14; importert: 0; fort: 0.

Sjekket:
- timens forbruk fra nettet er aldri regnet som negativt
- timens prognose er aldri negativ
- huset har eksportert mye
- eksporten er ikke ført som forbruk
- kostnaden er ikke negativ
- timens forbruk vises som null mens huset leverer
- appen kastet ingen feil

Holdt ikke før omleggingen: timens forbruk fra nettet er aldri regnet som negativt; timens prognose er aldri negativ (-9.97).

### 19. Endring mellom import og eksport

Målt i simuleringen: under kravet i snitt (°C): 0,03; lengst under kravet (°C): 0,32; høyeste time (kWh): 1,97; timer: 5; timer over grensen: 0; skrivinger til termostatene: 17; skrivinger som tok tilbake den forrige: 0; importert: 6,4; fort: 6,399.

Sjekket:
- timens forbruk fra nettet er aldri regnet som negativt
- timens prognose er aldri negativ
- månedens forbruk følger importen
- ingen time over grensen
- styringen hopper ikke med skyene: under 15 skrivinger som tar tilbake den forrige
- under 120 skrivinger på fem timer
- appen kastet ingen feil

Holdt ikke før omleggingen: styringen hopper ikke med skyene: under 15 skrivinger som tar tilbake den forrige (51).

### 20. Manglende værdata

Målt i simuleringen: a ute: -6,2; a under: 1,06; b ute: –; b under: 1,1; b hoyeste time: 4,74.

Sjekket:
- uten varsel brukes utemåleren
- rommene varmes som vanlig
- ingen time over grensen uten at det er meldt
- uten noen utetemperatur sier appen fra
- den regner ikke med en antatt utetemperatur
- varmeplanen hviler, og det står i forklaringen
- ingen varme flyttes etter pris uten en plan
- forvarmingen før dagen går etter den enkle regelen (lært oppvarmingstid), ikke en plan
- rommene holdes på kravet (trygg grunnregulering)
- timegrensen passes fortsatt
- appen kastet ingen feil
- appen kastet ingen feil

### 21. Manglende strømprisdata

Målt i simuleringen: under kravet i snitt (°C): 1,14; lengst under kravet (°C): 3,4; høyeste time (kWh): 4,83; timer: 6; timer over grensen: 2; skrivinger til termostatene: 70; skrivinger som tok tilbake den forrige: 4; kwh uten pris: 27,527.

Sjekket:
- prisen vises som ukjent, ikke som null kroner
- appen sier at prisen mangler
- forbruket telles likevel
- timegrensen passes uten pris
- ingen rom forvarmes «i billig time» på dagtid, når det ikke finnes en pris å gå etter
- appen kastet ingen feil

Holdt ikke før omleggingen: ingen rom forvarmes «i billig time» på dagtid, når det ikke finnes en pris å gå etter.

### 22. Feil temperaturmåling

Målt i simuleringen: avvik: ["romtemp_urimelig:stue (varsel)"]; modell r: 2,6.

Sjekket:
- den urimelige målingen er meldt som avvik
- avviket er gradert som varsel eller kritisk, ikke som en sikker diagnose
- stuas temperatur vises som ukjent mens føleren lyver
- settpunktet i stua holdes på kravet
- det meldes når føleren er i orden igjen
- romodellen er ikke ødelagt av målingen
- appen kastet ingen feil

### 23. Fastlåst temperatursensor

Målt i simuleringen: meldt etter min: 193; grad: ["varsel"]; gang temp reelt: 12,2; tekst: Gang: føleren står stille. Den har vist nøyaktig 20,1 °C i 3 timer. Med det ovnen har gjort i den tiden, skulle rommet — slik det er lært — ha vært rundt 17,1 °.

Sjekket:
- den stillestående føleren er meldt
- meldingen sier hva som er sett, og påstår ikke mer enn det: «enten … eller»
- målingen brukes ikke lenger i styringen
- eieren har fått varsel
- ingen andre rom er meldt
- appen skrur ikke opp settpunktet i blinde for å tvinge fram varme
- appen kastet ingen feil

### 24. Utilgjengelig varmtvannsbereder

Målt i simuleringen: status: Svarer ikke; legionella: ukjent; tillit: ukjent; varsler: ["Strømstyrer: Releet til berederen har ikke svart på en time. Appen kan verken styre eller følge med på berederen."].

Sjekket:
- appen sier at berederen ikke svarer
- vannet oppgis ikke som legionellasikkert
- ingen kommandoer er sendt til berederen mens den er borte
- varmestyringen går som før
- eieren er varslet om at berederen ikke svarer
- appen kastet ingen feil

### 25. VVB som ikke varmer som forventet

Målt i simuleringen: status: Feil; legionella: feil; tillit: feil; tank: 16; varslet etter timer: 48; varsel: ["Strømstyrer: Berederen har stått på i 2 døgn uten å trekke strøm. Sjekk sikring, element og sikkerhetstermostat, og at releet måler berederens effekt."].

Sjekket:
- appen har ikke slått av berederen
- den påstår ikke at vannet er varmt
- status er FEIL (ikke «varm» eller «ukjent») når elementet ikke har trukket strøm på to døgn
- etter to døgn uten strømtrekk er eieren varslet
- varselet nevner flere mulige årsaker, ikke én diagnose
- det varsles ikke det første døgnet
- appen kastet ingen feil

### 26. Omstart av Homey midt under regulering

Målt i simuleringen: senket foer: ["stue", "kjokken", "gang"]; skrevet etter: 2; time07: 4,73; time08: 4,45.

Sjekket:
- rom var senket da appen stoppet
- appen kjenner timens forbruk etter omstart
- første runder etter omstart skriver høyst én gang til hvert rom
- ingen bereder-kommando sendes ved oppstart
- timen omstarten lå i, endte under trinnet på 5 kWh, eller det ble meldt
- det appen har lært om rommene, er med videre
- appen kastet ingen feil

### 27. Strømbrudd og gjenoppstart

Målt i simuleringen: kaldeste rom: 13,8; time22: 8,26; prognose 22 20: 8,21; største bom i timeprognosen kl. :45 (kWh): 0,3; timer over grensen: 1; under snitt forste time: 4,04; under snitt siste halvtime: 1,23; under maks siste halvtime: 2,94.

Sjekket:
- berederen står på etter strømbruddet
- appen sier fra at alt som kan senkes er senket
- prognosen tjue minutter inn i første time viser at timen går over
- prognosen et kvarter før timeslutt bommer med under 1 kWh
- ingen rom settes over målet for å ta igjen
- fire timer etter er rommene på vei opp: snittet under kravet er halvert fra første time
- badet (prioritet 1) er aldri senket
- appen kastet ingen feil

Holdt ikke før omleggingen: prognosen et kvarter før timeslutt bommer med under 1 kWh (1.47).

### 28. Overgang til sommertid

Målt i simuleringen: timer: 23 0 1 3 4 5 6 7; høyeste time (kWh): 4,53; dagkrav fra: 06:00; idag kwh: 27,502.

Sjekket:
- natten har ingen time 02
- hver time er talt for seg: ingen time over grensen
- timens forbruk nullstilles ved hver hele time
- dagkravet i stua begynner kl. 06 etter den nye klokka
- døgnets forbruk er summen av timene
- appen kastet ingen feil

### 29. Overgang til vintertid

Målt i simuleringen: timer: 23 0 1 2 2 3 4 5 6; høyeste time (kWh): 4,33; dagkrav fra: 06:00; idag kwh: 26,013.

Sjekket:
- time 02 kommer to ganger og er talt hver for seg
- ingen av dem er over grensen
- timens forbruk nullstilles ved hver hele time, også mellom de to
- dagkravet i stua begynner kl. 06 etter den nye klokka
- døgnet har 25 timer, og forbruket er summen av dem
- appen kastet ingen feil

### 30. Månedsskifte

Målt i simuleringen: januar kwh: 15,327; januar topp: 6,46; februar kwh: 6,947; grense: 4,7.

Sjekket:
- måneden er februar
- februar begynner på null
- januar er tatt vare på
- januars topp gjelder ikke i februar
- grensen i den nye måneden forsvarer laveste trinn igjen
- timen over midnatt er talt riktig
- appen kastet ingen feil

### 31. Årsskifte

Målt i simuleringen: total 2026: 1,6913; total 2027: 1,7161; avgifter kjent: ja; forelopig: nei; stotte kjent: ja; problemer: [].

Sjekket:
- måneden er januar 2027
- appen vet om satsene for 2027 er kjent
- er en sats ikke vedtatt, står det i klartekst — den gamle brukes ikke stilltiende
- prisen er regnet etter nyttår
- ingen time over grensen
- appen kastet ingen feil

### 32. Endring av nettleietariff

Målt i simuleringen: foer: Elvia; etter: BKK; trinn foer: 2-5 kW; trinn etter: 2-5 kW; grense: 4,7; grunn: holder trinnet under 5 kW: 5 kWh minus 0.3 i reserve.

Sjekket:
- nettselskapet er byttet
- forbruket som er målt, er beholdt
- toppene som er målt, er beholdt
- prisen følger den nye tariffen
- styringen har en grense som hører til den nye tariffen
- appen kastet ingen feil

### 33. Utløp eller endring av Norgespris

Målt i simuleringen: kraft 2026: 0,5; kraft uten avtale: 1,0888; stotte uten avtale: 0,9113; kraft med avtale: 0,5625; norgespris 2027: 0,5625; sats kjent: ja.

Sjekket:
- 31. desember 2026: Norgespris
- 1. januar 2027 uten ny avtale: ikke Norgespris
- appen sier at Norgespris må bestilles på nytt for 2027
- da regnes spot med strømstøtte, ikke den gamle Norgesprisen
- med avtale registrert for 2027 gjelder Norgespris igjen — til satsen for 2027, eller ukjent om den ikke er vedtatt
- appen kastet ingen feil

### 34. Manuell temperaturendring

Målt i simuleringen: forklaring: Manuell overstyring til kl. 23:00. Rommet er på måltemperatur; skrevet til stue: 2; sp etter: 19; mal etter: 19.

Sjekket:
- appen oppfatter at noen har skrudd
- den skriver ikke over det du satte — bortsett fra å senke inntil 2 °C mens en time er trang
- etter en trang time står det du satte, igjen
- rommet vises som overstyrt for hånd
- de andre rommene styres som før
- overstyringen løper ut av seg selv: stua følger kravet igjen
- appen kastet ingen feil

### 35. Ferie og hjemkomst

Målt i simuleringen: mangler ved hjemkomst: {"stue": 0, "kjokken": 1.8, "soverom": 3.8, "bad": 0, "gang": 6.9}; sagt: ["alt_senket"]; varsel: Strømstyrer: Klokka er 16:00, men huset er ikke helt varmt ennå: Kjøkken 19,2 °C av 21, Soverom 15 °C av 19, Gang 13 °C av 20.; brukt (kWh): 169,15; timer over grensen: 1; høyeste time (kWh): 4,76; bereder: Varm.

Sjekket:
- huset er i feriemodus
- rommene er senket mens huset er tomt
- ingen rom er under 10 °C (frostsikring)
- appen har ikke slått av berederen
- badet og stua (de viktigste) er innen 1 °C av dagkravet ved hjemkomst
- appen sier ikke at huset er varmt og klart når rom er kalde
- rom som ikke rakk opp, er nevnt med temperatur
- forvarmingen holdt timegrensen, eller sa fra
- feriemodus er over når folk er hjemme
- appen kastet ingen feil

Holdt ikke før omleggingen: appen sier ikke at huset er varmt og klart når rom er kalde (Strømstyrer: Huset er varmt og klart til dere kommer (kl. 16:00).); rom som ikke rakk opp, er nevnt med temperatur (Strømstyrer: Huset er varmt og klart til dere kommer (kl. 16:00).).

### 36. Åpent vindu under oppvarming

Målt i simuleringen: med sensor: lufting 7; antatt lufting: 1; k foer: 0,0424; k etter: 0,0424; laveste: 8,5.

Sjekket:
- med sensor: varmen pauses mens vinduet står åpent
- med sensor: varmen er tilbake når det lukkes
- uten sensor: det brå fallet er oppfattet som lufting
- uten sensor: rommets modell er ikke lært om av luftingen
- uten sensor: varmen er tilbake, og rommet er minst 2,5 °C varmere to timer etter
- uten sensor: settpunktet er ikke satt over målet for å ta igjen
- appen kastet ingen feil
- appen kastet ingen feil

### 37. Vedfyring eller annen ekstern varme

Målt i simuleringen: stue topp: 24,5; k: 0.0405 → 0.0372; r: 2.595 → 2.601; hendelser: [].

Sjekket:
- panelovnen i stua står av mens det fyres
- appen setter ikke stua opp fordi rommet er varmt
- varmetapet appen har lært for stua, er ikke endret mer enn 15 %
- ovnens virkning er ikke endret mer enn 15 %
- stua er på kravet igjen tre timer etter
- appen kastet ingen feil

### 38. Feil eller nullstilling i energimåler

Målt i simuleringen: hoyeste vist time: 4,649; hoyeste prognose: 6,2; fort: 21,897; reelt: 22,03; topper: [4.45].

Sjekket:
- spranget vises aldri som timens forbruk
- timens prognose er aldri over 10 kWh
- tillatt effekt er aldri negativ i tusenvis
- månedens forbruk er det huset brukte — ikke spranget
- ingen topp på tusenvis av kilowatt
- etter spranget sier appen at telleren hoppet, og at det ikke er regnet som forbruk
- etter målerbyttet sier den at telleren begynte på nytt
- styringen holdt timene under trinnet, eller sa fra
- appen kastet ingen feil

Holdt ikke før omleggingen: spranget vises aldri som timens forbruk (5003.725); timens prognose er aldri over 10 kWh (5003.81); etter spranget sier appen at telleren hoppet, og at det ikke er regnet som forbruk (["kapasitetstrinnet bygger bare på målinger fra 13.01. — legg inn månedens topper fra nettselskapet under Strø); etter målerbyttet sier den at telleren begynte på nytt (["kapasitetstrinnet bygger bare på målinger fra 13.01. — legg inn månedens topper fra nettselskapet under Strø).

### 39. Flere samtidige styringskommandoer

Målt i simuleringen: svar: fffffffrr; skrivinger per rom: {"t_stue": 1, "t_soverom": 1, "t_gang": 1}; stue sp: 21.

Sjekket:
- de gyldige kommandoene gikk gjennom
- de ugyldige ble avvist (ukjent rom, 99 °C)
- den siste overstyringen av stua gjelder
- ingen termostat fikk mer enn fire skrivinger på fem minutter
- ingen termostat ble satt til 99 °C
- huset er ikke i bortemodus
- timen holdt grensen
- appen kastet ingen feil

### 40. Langvarig drift med høy hendelsesfrekvens

Målt i simuleringen: tegn dag1: 90342; tegn dag3: 133028; vekst: {"innstillinger": 1, "motor": 1, "hus": 1, "motor_tilstand": 1.05, "vaer": 1, "spot": 1.73, "spot_omraade": 1, "dagslogg": 2.06, "hus_tilstand": 1, "tilstand": 1.76, "timeforbruk": 1, "motor_drift": 2.35, "motor_historikk": 3.18}; ms per tick: 6,1; skrivinger per dogn: 333; timer over grensen: 4; høyeste time (kWh): 5,86; under kravet i snitt (°C): 0,37.

Sjekket:
- det som lagres, vokser ikke i takt med tiden: under det dobbelte etter tre døgn mot ett
- ingen enkeltnøkkel er over 200 000 tegn
- ingen nøkkel lagres oftere enn hvert tredje minutt i snitt, selv med hendelser hvert minutt
- under 600 skrivinger til termostatene per døgn
- hendelseslista i minnet er avgrenset
- timer over grensen er meldt
- appen kastet ingen feil

Holdt ikke før omleggingen: under 600 skrivinger til termostatene per døgn (1257).
