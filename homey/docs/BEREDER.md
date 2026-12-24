# Varmtvannsberederen: hva appen gjør, og hva den ikke kan

Berederen er det eneste Strømstyrer styrer der feil kan gi helsefare. Derfor er den bygget etter
andre regler enn resten av appen. Dette dokumentet beskriver reglene, grunnlaget for dem og det
appen ikke kan garantere. Kildene står i [KILDER.md](KILDER.md).

## Det viktigste

- **Tryggeste tilstand er PÅ.** Da er det berederens egen termostat som holder vannet varmt, slik
  den er laget for. Alt som er usikkert i appen, ender med at releet står på.
- **Appen måler ikke vanntemperaturen.** Den ser strømtrekket på releet. Den kan se at elementet
  har gått, og at termostaten deretter har koblet ut. Det betyr «varmet til termostatens
  innstilling», og ikke mer. Appen sier derfor aldri at vannet er legionellasikkert.
- **Homey er ikke legionellavernet.** Det er termostaten på berederen, riktig innstilt, sammen med
  at kraner og dusjer brukes og skylles. Appen kan bare la være å ødelegge for det.
- **Termostaten skal ikke stilles ned for å spare strøm.** Folkehelseinstituttet anbefaler minst
  70 °C på berederens termostat. Appen ber deg aldri om å senke den, og gjør ingenting som
  forutsetter lavere temperatur.
- **Det er ikke funnet noe offentlig råd som sier at en bereder kan stå av det meste av døgnet.**
  Derfor står releet på som standard, og derfor må du selv slå på flyttingen av oppvarmingen
  etter å ha lest hva den innebærer — se «Hva rådene dekker, og hva de ikke dekker».

## To måter appen kan stå på

**1. Releet står på (standard).** Berederen går på sin egen termostat, akkurat som uten Homey.
Appen følger med: den ser når elementet trekker strøm, regner trekket med i timens effektgrense
(og senker rom eller bil ved behov), og varsler om feil. Den slår aldri releet av.

**2. Appen flytter oppvarmingen.** Releet er av det meste av døgnet, og slås på i vinduet
(standard kl. 22–05) eller i de billigste timene. Når termostaten har koblet ut, slås det av
igjen. Dette sparer penger med spotpris, og det avlaster effekttoppene. Men berederen står da
avslått i mange timer hver dag. Tappes tanken om morgenen, blir den ikke varmet opp igjen før i
neste vindu, med mindre du overstyrer («Overstyr nå» slår releet på med en gang).

Appen går bare over til måte 2 når eieren har bekreftet fire ting i innstillingene
(«Bereder, bil og lys» → «Før appen får slå berederen av»):

| Forutsetning | Hvorfor |
| --- | --- |
| Termostaten på berederen står på minst 70 °C (les av og skriv inn) | Folkehelseinstituttets råd. Under 70 °C flytter ikke appen oppvarmingen. |
| Releet er fast montert av elektriker og beregnet for berederens effekt | DSB fraråder smartplugger og løse adaptere til produkter som trekker mye strøm over lang tid, som varmtvannsberedere. Styringen skal være en del av den faste installasjonen. |
| Releet måler effekt | Uten måling kan ikke appen se om berederen ble ferdig oppvarmet, eller om elementet er dødt. |
| Releet slår seg på av seg selv om Homey eller appen faller ut | En Homey som krasjer eller mister strømmen, kan ikke slå noe på. Sikringen må ligge i releet. Uten den flytter ikke appen oppvarmingen — se «Det appen ikke kan garantere». |

Mangler én av dem, står releet på. Trekkes en bekreftelse tilbake, eller byttes releet ut, slås
releet på igjen med en gang. De to bekreftelsene som gjelder selve releet, følger ikke med over
til et nytt relé.

Ved oppgradering fra en eldre versjon der appen alt flyttet oppvarmingen, går appen tilbake til
måte 1 og sier fra én gang. Ingenting annet i oppsettet endres. Når de fire punktene er
bekreftet, fortsetter den som før.

## Hva rådene dekker, og hva de ikke dekker

Dette er lest på sidene 24. desember 2026. Ordlyd og lenker står i [KILDER.md](KILDER.md).

- **Folkehelseinstituttet**, til private hjem: termostaten på minst 70 °C, hold varmtvannet varmt
  (minst 60 °C), og skyll tappepunktene jevnlig, særlig dusjer.
- **En seniorrådgiver i Folkehelseinstituttet** sa til NRK i 2022 at det å slå berederen av «i
  noen timer» ikke er nok til at legionella vokser, så lenge berederen holder rundt 70 °C store
  deler av døgnet og raskt varmes opp igjen. Det er en uttalelse i en nyhetssak, ikke et råd fra
  instituttet, og den handler om noen timer.
- **Helsedirektoratets veileder** (januar 2026) gjelder virksomheter og eiendommer med interne
  vannfordelingsnett, ikke private hjem. Den anbefaler at vannet i berederen jevnlig varmes til
  minst 70 °C, og at vannet ut fra berederen ikke er under 55 °C i mer enn 20 minutter per dag.
  Kapittelet om private hjem er tatt ut av veilederen og skal erstattes av en artikkel på
  Helsenorge, som ikke er funnet.

Måte 2 går lenger enn noe av dette dekker: releet er av det meste av døgnet, og appen måler ikke
vanntemperaturen. Det appen gjør for å holde risikoen nede, er å kreve termostaten på minst
70 °C, se til at tanken varmes helt opp hver natt, og la releet stå på så snart noe er uklart.
Om det er nok for din bereder og din husstand, kan ikke appen avgjøre. Bor det eldre eller
personer med svekket immunforsvar i huset, eller er du i tvil: la releet stå på (måte 1).

## Faste regler når appen flytter oppvarmingen

Reglene ligger i `lib/vvbvern.js`. De er faste tall i koden, kan ikke stilles i innstillingene,
og ingenting appen lærer, kan flytte dem. Styringen (`lib/vvb.js`) foreslår; vernet har siste ord,
og hver av-kommando går gjennom det.

- **Én full oppvarming i døgnet.** Hver natt står releet på til termostaten har koblet ut.
- **Tak på 36 timer.** Har ikke appen sett termostaten koble ut etter en oppvarming de siste
  36 timene, blir releet stående på til det skjer — uansett pris, effektgrense, bortemodus og
  ferie. Da går berederen foran rom og bil i timen.
- **En oppvarming avbrytes aldri.** Pris, effekt og klokka bestemmer når den starter, aldri når
  den slutter. Releet slås først av når elementet har trukket strøm og deretter stått uten i
  tolv minutter.
- **Ferie og tomt hus stopper ingenting.** Berederen varmes som ellers. Helsedirektoratet nevner
  varmtvannstanker som holdes under 65–70 °C for å spare energi, som et sted legionella kan
  trives, og råder til å varme anlegg som har stått ubrukt i over en uke, til over 70 °C før
  bruk. Det som kunne vært spart, er varmetapet fra en ubrukt tank. Hvor stort det er for din
  bereder, er ikke målt.
- **Ingen av-kommando uten grunnlag.** Releet slås ikke av når forutsetningene ikke er bekreftet,
  når berederen har en feil, når effektmålingen mangler, når elementet trekker strøm, eller når
  det er mer enn 36 timer siden en bekreftet oppvarming.
- **Appen slipper releet når den slutter å styre.** Har appen slått releet av og så slutter å
  styre (skyggemodus, styringen slått av, «Appen styrer berederen» slått av, releet byttet ut i
  innstillingene, appen stoppes eller oppdateres), slår den releet på først. Det er den ene
  kommandoen som sendes også i skyggemodus. Du får et varsel om det.

## Hva appen sier at den vet

| Status | Betyr |
| --- | --- |
| **Bekreftet** | Termostaten er sett koble ut etter en oppvarming de siste 36 timene, og du har oppgitt at den står på minst 70 °C. |
| **Anslått** | Noe taler for at vannet er varmt, men det er ikke bekreftet: termostatens innstilling er ikke oppgitt, siste oppvarming var uvanlig kort, eller releet har stått på lenge uten at termostaten har bedt om varme. |
| **Ukjent** | Ingen oppvarming er observert, den siste er for gammel, releet svarer ikke, eller effektmålingen mangler. |
| **Feil** | Releet står på uten at elementet trekker strøm over lang tid, eller elementet trekker strøm i 14 timer uten at termostaten kobler ut. |

Enheten «Energimotor» viser dette som «Bereder: oppvarming». Sensoren som før het
«Legionellasikret», heter nå «Bereder: full oppvarming bekreftet» og er på bare ved *Bekreftet*.
I API-et heter feltene fortsatt `legionella_ok`, `legionella` og `legionella_tekst`, så det som
leser dem, virker som før — men innholdet er det som står i tabellen over.

## Varsler

- Releet har stått av i 36 timer (også når det er du eller noe annet som har slått det av).
- Releet har stått på i to døgn uten at elementet har trukket strøm (fire døgn når det har
  trukket tidligere): sjekk sikring, element og sikkerhetstermostat.
- Elementet har trukket strøm i 14 timer uten at termostaten har koblet ut.
- Releet har ikke svart på en time.
- Oppvarmingen har vært uvanlig kort to ganger på rad etter lang hvile.
- Vannet ble ikke varmt til «Ferdig innen».
- Appen har sluttet å styre og har slått releet på.

## Når styringen i appen svikter

Appen har en vakt for sin egen styring (`lib/motorvakt.js`). Har styringen feilet i fem minutter
— eller ett kall til Homey ikke har kommet tilbake på ti — og det var appen som sist slo releet
av, slår den releet på igjen, og sier fra i tidslinjen. Det gjelder også i skyggemodus, og også
når releet ikke melder hva det står på eller Homey melder det som utilgjengelig (da bes det slå
seg på, og appen sier at den ikke har sett om det virket). Lar ikke releet seg slå på, står det
i varselet at du må gjøre det for hånd, og appen prøver igjen annethvert minutt. Slår du det på
selv, ser appen det ved neste forsøk og sier at det er gjort.

Går berederens egne regler fortsatt hvert minutt — det er da en annen del av styringen som
svikter — rører ikke vakta releet. Berederen er under vanlig styring, med vernet i
`lib/vvbvern.js`, og et relé som ble sluppet på, ville blitt slått av igjen minuttet etter.

Dette dekker feil *i* appen mens appen fortsatt går. Det dekker ikke at appen eller Homey er
borte — se under.

## Det appen ikke kan garantere

**Homey går ned mens releet er av.** Stoppes appen på vanlig måte, slår den releet på først.
Homey lover ikke at dette alltid rekker å gå, og ved strømbrudd, krasj eller feil på Homey skjer
det ikke. Da blir releet stående av til Homey er oppe igjen og appen går. Det kan ikke løses i
appen. Det må løses i releet:

- Sett releet til å **slå seg på igjen selv** etter en viss tid («auto på», «auto-on timer»).
  Sett tiden litt lengre enn den lengste tiden berederen normalt står av, for eksempel 20 timer.
  Da er berederen aldri av lenger enn det, uansett hva som skjer med Homey.
- Sett releet til å **stå på etter strømbrudd** («power-on state: on»).

Kan ikke releet slå seg på av seg selv, velger du «Releet har ingen slik sikring». Da flytter
ikke appen oppvarmingen: releet står på, og berederens egen termostat styrer. Appen har ingen
måte å kontrollere at releet faktisk er stilt slik du oppgir.

**Tallene du skriver inn.** Appen kan ikke lese av termostaten, og vet ikke om releet er fast
montert. Den stoler på det du bekrefter.

**Sikkerhetstermostat og element.** Kobler sikkerhetstermostaten ut, eller ryker elementet, ser
appen bare at strømtrekket uteblir. Den varsler, men det kan ta opptil to døgn.

**Skålding.** Varmt vann kan skålde. Helsedirektoratet skriver at faren er liten ved 60 °C ved
kortvarig eksponering, men øker raskt ved høyere temperaturer. Byggeforskriften (TEK17 § 15-5
med veiledning) setter 55 °C som grense ved tappestedet. Det løses med blandeventil ved
berederen eller blandebatteri med temperatursperre, og er en jobb for rørlegger. Appen kan ikke
påvirke det, og det er ikke en grunn til å senke termostaten på berederen.

**Legionella i resten av anlegget.** Dusjslanger, dusjhoder, lite brukte kraner og blindrør er
utenfor det appen kan se eller gjøre noe med. Folkehelseinstituttet anbefaler å skylle
tappepunktene jevnlig, særlig dusjer — de er den vanligste smittekilden i norske hjem. Har huset
stått tomt i en uke eller mer, bør alle kraner skylles godt med varmt vann når dere kommer hjem.

## Vedlikehold

Skal berederen tappes, repareres eller stå uten vann: slå av «Appen styrer berederen» **før** du
bryter strømmen til den. Da rører ikke appen releet. Et element som slås på i en tom tank,
ødelegges.

## Det appen lærer om berederen

- Hvor lenge elementet går i en vanlig daglig oppvarming (de fem siste), regnet fra første
  strømtrekk til termostaten kobler ut. Det brukes til å starte tidsnok til «Ferdig innen».
- Ingenting av dette kan flytte en grense i vernet. Det lærte brukes bare til *når* en
  oppvarming starter innenfor reglene.
