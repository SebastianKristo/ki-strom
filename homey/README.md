<p align="center"><img src="assets/logo.svg" width="120" alt="Strømstyrer"></p>

<h1 align="center">Strømstyrer for Homey</h1>

<p align="center">Strømkalkulator og smart energistyring for norske hjem.<br>
Krever Homey Pro (2023 eller nyere).</p>

Strømstyrer viser hva strømmen faktisk koster, og styrer varme, varmtvannsbereder og elbillading slik at du
holder deg under kapasitetstrinnet og bruker strømmen når den er billig. Alt regnes på Homey; ingen sky.

| | |
| --- | --- |
| <img src="drivers/stromkalkulator/assets/images/small.png" width="48" alt=""> | **Strømkalkulator** — nettleie for 76 nettselskap, kapasitetstrinn, strømstøtte, Norgespris og kostnad for timen, dagen og måneden. |
| <img src="drivers/energimotor/assets/images/small.png" width="48" alt=""> | **Energimotor** — timebudsjett, rom med prioritet, værvarsel og prisoptimal varmeplan. |
| 🏠 | **Huset** — personer, bortemodus og hjemkomst, bereder, håndklevarmer, elbillading, lysregler og lærte vaner. |
| 🔗 | **Home Assistant** — integrasjonen i dette repoet kan vise og betjene appen («På Homey» i oppsettet). |

## Innhold

- [Installere](#installere)
- [Kom i gang](#kom-i-gang)
- [Skyggemodus](#skyggemodus)
- [Strømkalkulatoren](#strømkalkulatoren)
- [Energimotoren](#energimotoren)
- [Slik lærer appen](#slik-lærer-appen)
- [Huset](#huset)
- [Enheter, sensorer og widget](#enheter-sensorer-og-widget)
- [Flow-kort](#flow-kort)
- [Home Assistant](#home-assistant)
- [Lokalt API](#lokalt-api)
- [Feilsøking](#feilsøking)
- [Utvikling](#utvikling)

## Installere

**Fra testkanalen i Homey App Store** (enklest når appen er publisert dit): åpne
`https://homey.app/a/no.kristo.kienergi/test/` og trykk *Installer*.

**Med Homey CLI** fra en maskin på samme nett som Homey:

```bash
npm install -g homey      # bare første gang
cd homey
npm install
homey login
homey select
homey app install         # eller: homey app run  (viser loggen direkte)
```

## Kom i gang

1. **Legg til enhetene.** *Enheter → + → Strømstyrer*: først **Strømkalkulator**, så **Energimotor**.
2. **Åpne innstillingene.** *Mer → Apper → Strømstyrer → Konfigurer*. Første gang åpner en **oppstartsveiviser** seg:
   måler, nettselskap, effektgrense, strømavtale, rom og bereder i fire steg. Ingenting lagres før du bekrefter,
   og du finner den igjen under «Oppsett» på Oversikt. Siden har fem faner:

   | Fane | Hva du setter opp |
   | --- | --- |
   | **Oversikt** | Sjekkliste for oppsettet, og status for strøm, varme og huset. Trykk på et punkt for å gå til riktig fane. |
   | **Strøm** | Strømmåler (effekt, og helst kWh-register), nettselskap, boligtype, Norgespris og eventuelle egne satser. |
   | **Varme** | Motor av/på, skyggemodus, varmeplan, rommene, og grenser og døgnrytme. «Hent rom fra Homey-sonene» lager ett rom per sone med termostater. |
   | **Hjemme og borte** | Personer, bortemodus og hjemkomst. |
   | **Bereder, bil og lys** | Varmtvannsbereder, håndklevarmer, elbillading og lysregler. Alt her er valgfritt. |

   Hver fane har sin egen lagreknapp.

3. **La den gå i skyggemodus noen døgn.** Se på forklaringene på Energimotor-enheten og i widgeten.
4. **Slå av skyggemodus** når forslagene ser fornuftige ut.

Spotprisene hentes av appen selv fra hvakosterstrommen.no for nettselskapets prisområde, og værvarselet fra
Meteorologisk institutt (api.met.no). Værdataene er basert på data fra Meteorologisk institutt (MET Norway),
lisensiert under NLOD 2.0 og CC BY 4.0; appen justerer varselet med et avvik den lærer for stedet.

## Skyggemodus

Skyggemodus er **på som standard**. Appen regner og forklarer hva den ville gjort, men rører verken termostater,
bereder, håndklevarmer, lader eller lys. Slå den av på Energimotor-enheten, i innstillingene eller med et flow-kort.

## Strømkalkulatoren

Regner på samme måte som [Strømkalkulator for Home Assistant](https://github.com/fredrik-lindseth/Stromkalkulator)
av Fredrik Lindseth (MIT). Tariffene for 76 nettselskap (`lib/tariffer.json`) og beregningsreglene følger versjon
1.20.0 derfra:

- **Forbruk:** delta fra målerens kWh-register, time for time. Uten register summeres effekten.
  - Et sensorhikk der telleren faller og kommer tilbake, bokføres ikke som forbruk. Teller måleren videre fra den lave
    standen, er det et målerbytte, og regnskapet går videre derfra.
  - Forbruk fra lang nedetid beholdes. Et stort sprang forkastes bare når måleren ikke kan ha levert det på tiden
    som er gått (over 500 kW i snitt).
- **Tariffen følger datoen.** Nettselskapslisten kan ha tariffer som gjelder fra en dato. Energileddet og
  dag/natt-tiden følger tariffen på forbrukets dato, så timen før midnatt får den gamle og timen etter den nye.
  BKKs nettleie fra 1. januar 2027 (dag er hverdager 08–20) ligger inne og slår inn av seg selv.
- **Kapasitetsledd:** nettselskapets metode. De fleste bruker snittet av de tre høyeste døgnmaksene i måneden;
  Sør Aurdal bruker månedens høyeste time, Alut og Netera hovedsikringen, Fjellnett fem sesongvektede ukestopper.
  Fastleddet følger tariffen for fakturamåneden. Starter en tariff midt i måneden, deles det etter antall dager med
  hver — en antakelse, som i Strømkalkulator.
- **Energiledd:** dag er hverdager 06–22 utenom helligdager, ellers natt/helg, hvis ikke tariffen sier noe annet.
  Noen nettselskap bruker bare klokkeslett, og noen har sommer- og vinterpriser.
- **Avgifter:** forbruksavgift 7,13 øre i 2026 og 7,32 øre i 2027, Enova 1,00 øre, mva 25 % (0 % i Nord-Norge,
  ingen forbruksavgift for husholdninger i innsatssonen i Finnmark og Nord-Troms, som før het tiltakssonen).
  Satsene følger forbrukets dato. For et år der satsene ikke er lagt inn ennå, regnes det videre med siste
  kjente, og oversikten sier fra.
- **Strømstøtte:** 90 % av spotpris over 96,25 øre/kWh inkl. mva i 2026 og 98,75 øre i 2027 (77 og 79 øre uten
  mva), inntil 5000 kWh per måned. Ikke for ren fritidsbolig.
- **Norgespris:** 50 øre/kWh i 2026 (40 i nord) og 56,25 øre i 2027 (45 i nord), inntil 5000 kWh per måned (1000
  for fritidsbolig), spotpris over taket. Første periode gjelder ut 2026. Fra 2027 bestilles Norgespris for ett år
  om gangen: registrer avtalens startdato under *Strøm* (en bestilling til og med 20. januar gjelder fra
  1. januar). Uten avtale regnes det strømstøtte fra nyttår, og til satsen for året er vedtatt vises beløpene som ukjente.
- **Kostnad:** hvert intervall prises med sin egen spotpris og tariff. Kapasitetsleddet påløper jevnt over måneden.
- **Estimert månedskostnad:** bokført beløp delt på forløpt del av måneden, målt i timer. De første seks timene av
  måneden regnes som seks, så én times forbruk ikke ganges opp til en hel måned.

`lib/tariffer.json` hentes med `python3 -I scripts/hent-tariffer.py <sti til dso.py> <versjon>`, som leser filen
som tekst og aldri kjører den.

Ikke med ennå: eksport/plusskunde, sammenligning mot strømleverandørens pris, og fakturakontrollen
(«avregning») fra originalen.

## Energimotoren

Hvert minutt:

1. **Timens grense:** det høyeste timen kan ende på uten at kapasitetsleddet går opp et trinn,
   mellom en laveste og en absolutt grense du setter.
2. **Annet forbruk:** det motoren ikke styrer læres per ukedag og time, og brukes til å anslå resten av timen.
3. **Mål per rom:** fra programmet (dag/natt), eller fra varmeplanen når rommet er lært.
4. **Fordeling:** rommene får effekt etter prioritet. Blir timen for trang, senkes de minst viktige
   noen grader, og de slippes ett om gangen når det er rom igjen. Prioritet 1 senkes aldri.

**Varmeplanen** regner for hvert lærte rom den billigste måten å holde komforten på de neste 36 timene,
med rommets egen kurve (hvor fort det varmes og kjøles), værvarselet fra Meteorologisk institutt og prisen time for time
(kraft etter strømstøtte eller Norgespris, pluss energiledd). Det gir nattsenking bare når den lønner seg,
forvarming i billige timer, og start i tide før dagen begynner — tidligere jo kaldere det er.

**Kjølig natt.** For de fleste rom er nattemperaturen en nedre grense: planen kan holde rommet varmere hvis det
lønner seg, og starter oppvarmingen i tide til morgenen. For soverom er den noe du vil *ha*. Med «Kjølig hele
natten» holdes nattemperaturen til en time før dagen begynner, selv om rommet da ikke rekker å bli helt varmt i tide.
Rom med «sov» i navnet får dette av seg selv; ellers velges det per rom.

**Flere termostater i samme rom** kan ligge på hvert sitt nivå: under rommet setter du hvor mange grader hver
termostat skal ligge over eller under rommets temperatur, for eksempel gulvvarmen to grader over panelovnen.

**Timer der huset bruker mye** får et påslag i planen: rommene varmes litt ekstra før middagstid og andre travle
timer, så ovnene kan hvile når resten av huset trenger effekten.

**Når styringen svikter.** Har styringen feilet i fem minutter, eller et kall til Homey ikke har kommet tilbake
på ti, går appen over til nødregulering: hvert rom settes til programmets temperatur etter klokka (det du har
overstyrt eller satt på pause, står), og en bereder appen selv har slått av, slås på. Det tas da ikke hensyn til
timens grense, priser eller bortemodus, og elbillader, håndklevarmer og lys røres ikke. Går berederens egne
regler som før (det er en annen del av styringen som svikter), røres ikke releet. Du får ett varsel om hva
som er gjort, og ett når styringen virker igjen; i mellomtiden står det øverst i oversikten. Kommer og går
feilen, sies det ikke fra oftere enn én gang i timen. Det samme gjelder når strømregnskapet feiler, eller Homey
ikke svarer på måleravlesningen. Nødreguleringen lever i appen: krasjer appen eller Homey, eller går strømmen,
står termostatene på det de sist fikk.

## Slik lærer appen

Hvert rom får sin egen modell av fysikken, lært av det som faktisk skjer:

| Appen lærer | Hva det brukes til |
| --- | --- |
| **Oppvarmingsevne** — hvor fort ovnen løfter rommet | Når oppvarmingen må starte for å rekke morgenen eller hjemkomsten |
| **Varmetap** — hvor fort rommet faller mot utetemperaturen | Om nattsenking lønner seg, og hvor lavt rommet kan stå når huset er tomt |
| **Vind** — hvor mye tapet øker når det blåser | Tidligere start og mindre senking på vindfulle netter |
| **Sol fra øst, sør og vest** — rommet lærer selv hvor vinduene står | Mindre varme på forhånd når sola kommer til å gjøre jobben |
| **Treghet** — hvor lenge varmen bruker på å nå rommet (gulvvarme) | Gulvvarme startes timer før, panelovner like før |
| **Tap ved lufting** — når et vindu eller en dør mot ute står åpen | Varmen pauses mens det luftes |
| **Ovnens virkelige effekt** | Riktig kostnad og riktig plass i timebudsjettet |
| **Husets øvrige forbruk** — mønster per ukedag og time, og hvor forutsigbart det er | Hvor mye effekt som må holdes av, og hvilke timer planen bør unngå |

**Lærer raskt.** Et rom er vanligvis lært i løpet av et døgn. Alle målinger brukes, også når ovnen går av og på.
Termostater som bare melder i halve grader er tatt høyde for.

**Lærer av feil.** Bommer modellen mer enn den pleier — ny ovn, ny årstid, møblert om — oppdager appen det og lærer
rommet på nytt i løpet av et par døgn. Var rommet for kaldt da dagen begynte, starter den tidligere neste gang.
Bommer forbruksprognosen ofte, holder den av mer effekt.

**Kan korrigeres.** Skrur du på en termostat selv, holdes den verdien i tre timer. Gjør du den samme justeringen
tre ganger på to forskjellige dager, blir den en fast justering for dag eller natt i det rommet (høyst ±2 °C).
Under *Varme → Rom* kan du be appen glemme justeringene eller lære et rom helt på nytt.

**Sikkerhet foran sparing.**

- Til et rom er lært, følger det programmet. Trege anlegg senkes da bare 1,5 °C.
- Planen regner forsiktig: litt svakere ovn og litt større tap enn lært, og bare halvparten av den varslede sola.
  Marginen krymper etter hvert som modellen blir sikker.
- Enkeltmålinger langt utenfor det vanlige får liten vekt.
- En vindussensor som henger på «åpen» får ikke la rommet stå kaldt: etter 90 minutter varmes det igjen.
- En termostat som runder av eller melder sent, regnes ikke som en justering fra deg.

**Innsyn.** Oversikten i innstillingene viser hva appen har lært om hvert rom — varmetap i watt per grad,
tidskonstant, vind, sol og hvor sikker den er — og de siste hendelsene i læringen.

Læringen er prøvd mot et simulert hus med kjent fysikk (`test/simhus.js`): modellen finner tallene igjen, og i
lukket sløyfe er rommene varme i tide og billigere enn en vanlig termostat med samme program. Hvor mye du sparer i
ditt hus avhenger av prisene, været og hvor mye rommene får senkes.

Hele appen er dessuten kjørt gjennom 40 scenarioer i en simulert bolig (`test/simbolig.js`, `test/scenarier.js`):
kulde, vind, sol, elbil, bereder, strømbrudd, målerfeil, klokkeskift, ferie og mer. Hva som sjekkes og hva som
ble målt, står i [`docs/SCENARIER.md`](docs/SCENARIER.md). Det er simulering, ikke målinger fra et hus.
Kjør dem selv med `node scripts/simuler-scenarier.js`.

For best resultat: effektmåling på ovnene. Uten lærer appen bare når termostaten tydelig varmer eller tydelig står.
Måler ikke termostaten effekt selv, men ovnen står i en stikkontakt med måling, velger du stikkontakten som
«Effektmåler for ovnen» under rommet.
Vindmåler og vindussensorer er valgfrie og velges under *Varme*.

## Huset

**Personer.** Hver person følger en Homey-bruker eller en ja/nei-variabel (ja = hjemme). Et rom kan følge
en person: barn har fast opp/legg og er borte på dagtid, ungdom har egen leggetid og vekking for hverdag og helg.

**Bortemodus** slår seg på når alle har vært ute lenge nok (standard 3 timer), og av i det noen kommer hjem.
Den kan også slås på for hånd, fra enheten eller et flow-kort; da står den til dere har dratt og kommet tilbake.

**Bortetemperaturen** velges for hvert lærte rom: den laveste temperaturen rommet rekker å varme seg opp fra
til dagtemperaturen innen forvarmingstiden, i det kaldeste været varselet viser — aldri under bunnen du setter
(standard 12 °C). Rom som ikke er lært, bruker faste temperaturer (16 / 18 / 22 °C).

**Hjemkomst** er når huset skal være varmt igjen: en fast ukedag og tid (standard søndag kl. 13), eller satt
med flow-kortet «Vi kommer hjem kl. …». Fordi kravet stiger på et kjent tidspunkt, starter varmeplanen
oppvarmingen i tide rom for rom. Etter tiden holdes dagtemperatur til noen kommer.
«Vi blir borte lenger» hopper over den faste hjemkomsten.

**Varsler.** Appen sier fra i Homeys tidslinje (og som push hvis du har slått det på for appen):

- **Helg:** torsdag kl. 17 spør den om dere skal bort i helgen. Svarer du «bort», senkes huset i det siste person
  drar, uten å vente. Svarer du «hjemme», slås ikke bortemodus på av seg selv den helgen. Uten svar, og dere fortsatt
  er hjemme, spør den én gang til fredag. Du svarer i innstillingene, med et flow-kort eller fra Home Assistant.
- **Hjemkomst:** når oppvarmingen til hjemkomst starter, og når klokka er slagen — enten «huset er varmt og klart»
  eller hvilke rom som ikke er helt varme ennå.
- **Ferie:** kommer ingen til planlagt tid, eller står huset tomt i to døgn uten noen planlagt hjemkomst, regnes det
  som ferie. Da hoppes den faste ukentlige oppvarmingen over til noen kommer hjem. Du kan også starte ferie selv, med
  eller uten hjemkomstdato.

Hvert varsel kan slås av under *Hjemme og borte → Varsler*. Flow-kortet «Et varsel ble sendt» gir samme tekst,
så du kan sende den som push til en bestemt person eller lese den opp på en høyttaler.

**Berederen** står i utgangspunktet på hele tiden, og dens egen termostat styrer. Appen regner med det den
trekker, så effektgrensen holdes. Tryggeste tilstand for en bereder er PÅ, og alt som er usikkert, ender der.

- **Flytte oppvarmingen.** Appen kan i stedet varme berederen i vinduet (standard 22–05) eller i de billigste
  timene, og slå den av når termostaten har koblet ut. Da står berederen avslått det meste av døgnet, og det
  gjør appen bare når fire ting er på plass under «Bereder, bil og lys»: at termostaten står på minst 70 °C,
  at releet er fast montert av elektriker, at releet måler effekt, og at releet slår seg på av seg selv om Homey
  eller appen stopper mens berederen er av. Har releet ingen slik sikring, flytter ikke appen oppvarmingen.
  Det er ikke funnet noe offentlig råd som sier at en bereder trygt kan stå av det meste av døgnet, og appen
  måler ikke vanntemperaturen. Les [docs/BEREDER.md](docs/BEREDER.md) før du slår dette på: der står hva rådene
  dekker, og hva de ikke dekker.
- **Faste regler.** Når appen flytter oppvarmingen, varmes berederen helt opp én gang i døgnet. Har ikke appen
  sett termostaten koble ut på 36 timer, blir releet stående på til det skjer — uansett pris, effekt, bortemodus
  og ferie. Hver av-kommando går gjennom et eget vern (`lib/vvbvern.js`) som ikke kan stilles, og som ingenting
  i appen lærer seg rundt.
- **Appen slipper releet.** Slutter appen å styre et relé den selv har slått av (skyggemodus, styringen slått
  av, «Appen styrer berederen» slått av, releet byttet ut, appen stoppes), slår den releet på først. Ved
  strømbrudd eller feil på Homey rekker den ikke det; derfor spør appen om releet slår seg på av seg selv.
- **Tomt hus.** Når huset er i bortemodus, står berederen på hele tiden, og dens egen termostat holder vannet varmt
  til dere kommer. Den bruker da bare strøm til å dekke varmetapet. Du kan i stedet velge «som ellers». På ferie
  varmes den som ellers: Helsedirektoratet nevner tanker som holdes under 65–70 °C for å spare energi, som et
  sted legionella kan trives.

- **Overstyring.** Brukt opp varmtvannet? Overstyr berederen så den slås på med en gang og står på i et antall
  timer (for eksempel 10 eller 12) eller til et klokkeslett (for eksempel kl. 06:00). Da gjelder verken pris,
  effekt, vindu eller bortemodus — berederens egen termostat styrer. Etterpå tar automatikken over igjen, og en
  oppvarming som pågår, får gå ferdig. Du finner den i innstillingene under «Bereder, bil og lys», som velger på
  Energimotor-enheten, som flow-kort og som knapper i Home Assistant.

- **Varmer alltid ferdig.** Pris, effekt og klokka bestemmer når en oppvarming *starter* — aldri når den slutter.
  Releet slås først av når elementet har trukket strøm og deretter stått uten i tolv minutter, altså når berederens
  egen termostat har koblet ut. Det gjelder også etter fristen: kobler termostaten ut kl. 05:11, slås releet av
  kl. 05:23. En trang time kan utsette starten, men aldri avbryte.

- **Varmt til fristen.** Rekker ikke berederen å bli ferdig til «Ferdig innen» (standard kl. 05), varmer den uansett
  pris og effekt. Hvor lang tid den trenger, lærer appen av berederens egne oppvarminger (tre timer til den vet).
- **Morgensjekk.** Når fristen passerer, sjekkes det at termostaten har koblet ut siden vinduet åpnet. Hvis ikke,
  får du et varsel med grunnen, og flow-kortet «Berederen ble ikke varm til fristen» utløses.
- **Hva appen vet.** Appen måler ikke vanntemperaturen. Den ser at elementet trekker strøm, og at termostaten
  deretter kobler ut. Statusen sier derfor ett av fire: *Bekreftet* (termostaten er sett koble ut de siste 36
  timene, og er oppgitt til minst 70 °C), *Anslått*, *Ukjent* eller *Feil*. Appen sier aldri at vannet er
  legionellasikkert — det kan bare berederens termostat, riktig innstilt, sørge for.
- **Feil den sier fra om.** Releet har stått av i 36 timer, elementet trekker ikke strøm på to døgn, elementet
  trekker strøm i 14 timer uten at termostaten kobler ut, releet svarer ikke, eller oppvarmingen er uvanlig kort
  to ganger på rad.

Uten effektmåling på releet kan appen ikke se noe av dette. Da står releet på hele tiden.

**Håndklevarmeren** står på i et morgen- og et kveldsvindu, og av når huset er tomt. Den slås av og på ved skiftene —
når et vindu åpner eller stenger, og når bortemodus slår inn eller ut. Slår du den av eller på selv i mellomtiden,
får det stå til neste skifte.

Med en bevegelsessensor eller fuktmåler på badet slås den også på når badet brukes, og står på halvannen time
etterpå. Appen lærer i tillegg når badet pleier å brukes — per halvtime, hverdag og helg for seg — og slår den på en
halvtime i forveien, så den er varm når du kommer inn. Det krever rundt en uke med data.

**Elbilladingen** gir bilen effekten varmen ikke bruker. Laderen trenger en av/på-bryter og en ladestrøm som kan
settes i ampere; appen velger det høyeste trinnet som får plass i timen. Den går ned med en gang huset trenger
effekten, og opp igjen først når det monner. Batterinivå med hysterese (stopp ved 80 %, start igjen under 70 %),
og «bare om natten» hvis du vil. Bilens forbruk holdes utenfor husets lærte lastprofil.

Har laderen ingen ladestrøm å stille (for eksempel en bil-enhet som bare kan starte og stoppe ladingen), styres
den med av/på: da er det ett trinn, med effekten du oppgir til den faktiske ladeeffekten er målt.

**Minstenivå:** setter du «Lad minst til» (for eksempel 60 %), går bilen foran varmen så lenge batteriet er under
nivået og bilen står i laderen. Plassen til laveste trinn holdes av i timen, så rommene senkes i stedet for at
bilen stopper. Timegrensen holdes fortsatt, og rom med prioritet 1 røres ikke. Over minstenivået får bilen det
som er til overs, opp til «Stopp ved». Minstenivået trenger batterinivå, og enten en «tilkoblet»-sensor eller
ladeeffekt, så varmen ikke senkes for en bil som er ute og kjører.

**Lysreglene** er «glemt lys» (av etter noen minutter uten bevegelse, eller etter en maks på-tid uten sensor)
og «nattdemping» (et nattnivå og et dagnivå; endrer du lysstyrken for hånd, får den stå til neste skifte).
En sensor som har falt ut regnes ikke som «ingen i rommet».

**Vanene** lærer når dere pleier å komme hjem etter en tur og når huset våkner, og foreslår endringer i
innstillingene. Lært hjemkomsttid kan brukes automatisk.

Homey-varsler kan ikke ha svarknapper, så spørsmålene fra Home Assistant-versjonen («Skal dere bort i helgen?»)
er erstattet av automatisk bortemodus og flow-kort.

## Enheter, sensorer og widget

- **Strømkalkulator** har 33 sensorer: tariff, energiledd, kapasitetstrinn, de tre toppene, margin til neste trinn,
  spotpris, strømstøtte, totalpris, forbruk og kostnad for timen, dagen og måneden, og forrige måned til å sjekke fakturaen mot.
- **Energimotor** har av/på, skyggemodus, bortemodus, utetemperatur og 19 sensorer: status og forklaring, timens grense,
  forventet og brukt, ledig, uregulert og styrt effekt, senkede rom, spart med varmeplanen, modus, hjemkomst,
  bereder (status, varmt til fristen, hva appen vet om oppvarmingen) og elbillading.
- **Widgeten** «Oversikt» viser status, timen, prisen nå, måneden, modus og hvert rom.
- **«Strømpris»** viser prisen time for time i dag og i morgen, farget etter prisnivå (billig, normal, dyr).
- **«Effekttariff»** viser timen som går mot grensen, kapasitetstrinnet, månedens tre topper og effekt som er holdt av.
- **«Aktivitet»** viser hva appen gjør akkurat nå og de siste hendelsene.
- **«Effekt nå»** er en måler for hva huset trekker mot det timen tåler, delt på varme, øvrig og elbil.
- **«Elbil»** viser om bilen lader, batterinivået mot minstenivå og stoppgrense, og hvorfor.
- **«Rom»** viser hvert rom med temperatur, settpunkt og hva som skjer der.
- **«Forbruk nå»** viser hva som trekker strøm akkurat nå: rom for rom, bereder, bil og resten av huset.
- **«Energihistorikk»** viser forbruk dag for dag de siste to ukene, og måneden så langt. Historikken bygges opp fra versjonen den kom i.
- **«Huset»** viser modus, hvem som er hjemme, inne- og utetemperatur, varmtvann, elbil og strømpris.

Tallsensorene logges i Homey Insights.

## Flow-kort

| | Kort |
| --- | --- |
| **Når** | Kapasitetsvarsel · kapasitetstrinnet endret seg · en time er ferdig · tariffen skiftet · strømprisen endret seg · energimotorens status endret seg · et rom ble senket · alt er senket og timen ligger fortsatt over grensen · en reservert last har fått plass · prisnivået endret seg · oppvarmingen av berederen ble utsatt av effektgrensen · bortemodus ble slått av eller på · noen kom hjem · Strømstyrer har et varsel · Strømstyrer spør om dere skal bort i helgen · berederen er varm · berederen ble ikke varm til fristen |
| **Og** | Tariffen er dagtariff · Norgespris er aktiv · kapasitetsvarsel er på · totalprisen er over … · prisnivået er billig, normalt eller dyrt · energimotorens status er … · bortemodus er på · alle er borte |
| **Så** | Overstyr temperaturen i et rom · fjern overstyringen · hold et rom på en temperatur inntil videre · reserver effekt til en last · frigi en reservasjon · pause varmen i et rom · gjenoppta varmen i et rom · lad elbilen nå · lad elbilen i de billigste timene innen kl. … · pause elbilladingen til kl. … · elbilladingen tilbake til vanlig automatikk · slå skyggemodus eller bortemodus av eller på · «vi kommer hjem kl. …» · «vi blir borte lenger» · svar på helgespørsmålet · ferie til dato · ferie uten dato · varm opp berederen nå · la berederen stå på i … timer · la berederen stå på til kl. … · avbryt overstyringen av berederen · kjør en full oppvarming av berederen · slå automatisk elbillading av eller på |

## Home Assistant

Integrasjonen i dette repoet (`custom_components/ki_energi`, installeres med HACS) har en kontrollversjon som gjør
appen om til entiteter i Home Assistant. All beregning og styring skjer fortsatt på Homey.

1. Lag en API-nøkkel i Homey: *Innstillinger → API-nøkler*.
2. I Home Assistant: legg til **Strømstyrer**, velg **På Homey**, og oppgi Homeys IP-adresse og nøkkelen.

Home Assistant er da en fjernkontroll: den styrer ingen enheter selv. Oppsettet viser hva som ble funnet på Homey
før det fullføres, og sensoren «Styres fra» sier «Homey-appen».

Du får sensorer, rom som klimaenheter, brytere, tall og klokkeslett for innstillingene, og knapper for bereder og
bortemodus. Svarer ikke Homey, blir entitetene utilgjengelige og kommer tilbake av seg selv.

## Lokalt API

`http://<homey>/api/app/no.kristo.kienergi/…` med en API-nøkkel fra Homey som Bearer-token.

| Metode | Sti | Innhold |
| --- | --- | --- |
| GET | `/status` | Alt kalkulatoren viser, som JSON |
| GET | `/priser` | Spotpriser time for time, 48 t fram |
| GET | `/nettselskap` | Nettselskapene i katalogen |
| GET | `/enheter` | Enheter som kan være strømmåler |
| GET / PUT | `/innstillinger` | Les og endre innstillingene |
| GET | `/motor` | Energimotorens bilde: budsjett, rom, settpunkter og forklaringer |
| GET / PUT | `/motorinnstillinger` | Motorens innstillinger og rom |
| GET | `/termostater`, `/temperatursensorer`, `/romforslag` | Til oppsettet |
| POST | `/overstyr`, `/fjernoverstyring` | `{rom, temp, minutter}` / `{rom}` |
| POST | `/glem` | `{hva: "laering" eller "justering", rom}` — glem det som er lært |
| GET | `/diagnose` | Funn per rom, enhetsdata og en rapport i klartekst |
| GET | `/hus` | Modus, personer, hjemkomst, bereder, håndklevarmer og vaner |
| GET / PUT | `/husinnstillinger` | Personer, bortemodus, bereder og håndklevarmer |
| GET | `/personkilder`, `/brytere`, `/alleenheter` | Til oppsettet |
| POST | `/bortemodus`, `/hjemkomst`, `/forleng`, `/bereder` | `{paa}` / `{tid}` / – / `{handling, minutter}` — `handling` er `boost`, `paa` (med `timer` eller `til: "06:00"`), `avbryt` eller `tving` |
| POST | `/helg`, `/ferie` | `{svar: "bort" eller "hjemme"}` / `{til}` (tidspunkt, eller tomt) |

## Feilsøking

| Det du ser | Sannsynlig årsak og løsning |
| --- | --- |
| `homey app install` stopper med `✖ 400` | CLI-en gikk via skyadressen (`…homeypro.net`) i stedet for lokalt. Sett Mac/PC på samme nett som Homey, slå av VPN, eller koble til med USB‑C. Blokkerer ruteren oppslag av `…homey.homeylocal.com` (DNS rebind-beskyttelse), bytt DNS til f.eks. 1.1.1.1. |
| `homey app publish` klager på `README.txt` | Filen skal ligge i `homey/`. Hent siste versjon av repoet. |
| Kapasitetstrinnet er for lavt, eller toppene mangler | Appen kjenner bare forbruket fra den ble installert. Legg inn månedens tre høyeste topper fra nettselskapet under *Strøm*. Trinnet vises som «(usikkert)» til det er gjort eller en ny måned har startet. Den første målte toppen kommer når en hel klokketime er målt. |
| Berederen står på hele natta uten å trekke strøm | Vannet var alt varmt, eller releet måler ikke berederens effekt (vanlig når berederen går via en kontaktor). Uten målt strømtrekk kan ikke appen bekrefte at vannet er varmt; etter to netter får du et varsel. Oversikten viser når releet ble slått av og på, og hvorfor. |
| Ingenting styres | Skyggemodus står på, eller Energimotor-enheten er slått av. |
| Varsel om at «Styringen har ikke virket på … minutter» | Appen har gått over til nødregulering (se *Energimotoren*). Feilmeldingen står i parentes i varselet. Start appen på nytt; kommer varselet igjen, kjør **Diagnose** nederst på Oversikt og send rapporten med feilmeldingen. Når styringen virker, får du varselet «Styringen virker igjen». |
| Et rom blir ikke lært | Kjør **Diagnose** nederst på Oversikt. Den leser termostatene, ovnene og målerne i Homey og sier hva som mangler: ingen effektmåling, en måler som ikke måler ovnen, en termostat som ikke svarer, eller varme appen ikke ser. Rapporten kan kopieres. |
| Et rom følger bare programmet | Rommet er ikke lært ennå; det tar vanligvis et døgn. Uten effektmåling (W) på ovnene går det saktere. Oversikten viser hvor langt den er kommet. |
| Appen holder en temperatur du ikke har bedt om («Manuell overstyring») | Settpunktet på termostaten ble endret av noe annet enn appen, og det holdes i tre timer. Faller termostaten tilbake til en verdi appen selv har brukt det siste døgnet, regnes det ikke som deg, og appen setter sin verdi igjen. Endrer termostatene seg ofte av seg selv (eget ukeprogram, en annen app eller automasjon), slå av programmet der — eller slå av «Hold det jeg setter på termostaten selv» under *Varme*. Lærte justeringer glemmes under rommet. |
| Forbruket står på 0 kWh og toppene oppdateres ikke | Strømmåleren gir ikke verdier, eller feil kWh-register er valgt (velg importert energi, ikke eksport). «Strøm»-kortet på oversikten viser effekten nå, registerverdien, når den sist endret seg og hva appen regner fra. Står registeret stille i to timer mens huset bruker strøm, regner appen fra effekten i stedet og sier fra. |
| Ingen priser | Sjekk at nettselskap er valgt, og at Homey har internett. |
| Home Assistant sier «avvist» eller «ingen kontakt» | Sjekk IP-adressen og at API-nøkkelen er riktig. Koblingen er ikke prøvd mot en ekte Homey ennå — meld fra hvis den ikke virker. |

## Utvikling

All beregning ligger i `lib/` uten avhengighet til Homey, og testes med `npm test`.
`app.json` bygges fra tabellene i `lib/` med `npm run bygg` — ikke rediger den for hånd. Versjonsnummeret settes i
`package.json`; svar derfor nei når `homey app publish` tilbyr å øke det, og endre det i `package.json` i stedet.

Ikonene er ensfargede SVG-er: appens i `assets/icon.svg`, enhetenes i `drivers/*/assets/icon.svg` og sensorenes i
`assets/ikoner/`. Hvilket ikon en sensor får, bestemmes av id og enhet i `scripts/lag-app-json.js`.

Tariffene og beregningsreglene kommer fra [Strømkalkulator for Home Assistant](https://github.com/fredrik-lindseth/Stromkalkulator)
av Fredrik Lindseth (MIT, se `lib/LISENS-Stromkalkulator.txt`).
