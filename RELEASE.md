# KI Energi 2.35.2

Rettelser og nye valg i Homey-appen (0.5.6–0.5.9). Home Assistant-integrasjonen er uendret utover versjonsnummeret.

## Homey-appen 0.5.9

- **Termostat som faller tilbake (0.5.9):** går en termostat av seg selv tilbake til en verdi appen har brukt det
  siste halvannet døgnet, regnes det ikke lenger som at du har stilt på den. Appen setter sin verdi igjen i stedet
  for å holde den gamle i tre timer. Nytt valg: «Hold det jeg setter på termostaten selv» kan slås av.
- **Kjølig natt (0.5.8):** for soverom holdes nattemperaturen til en time før dagen begynner. Før fikk varmeplanen
  holde rommet varmere og starte oppvarmingen flere timer i forveien. Rom med «sov» i navnet får det av seg selv.
- **Egne nivåer per termostat (0.5.8):** i rom med flere termostater kan hver ligge over eller under rommets
  temperatur, for eksempel gulvvarmen to grader over panelovnen.
- **Håndklevarmeren følger bruken av badet (0.5.8):** med bevegelsessensor eller fuktmåler slås den på når badet
  brukes og står på halvannen time etterpå. Appen lærer når badet pleier å brukes og slår på en halvtime i forveien.
- **Berederen står på når huset er tomt (0.5.6):** i bortemodus holder berederens egen termostat vannet varmt til
  dere kommer. På ferie hviler den fortsatt. Kan endres under *Bereder, bil og lys*.
- **Oppstartsfeil rettet (0.5.8):** «Driver Not Initialized» når første beregning kjørte før enhetene var klare.
- Oversikten sier fra når det valgte kWh-registeret er eksport og ikke forbruk.

## Viktig hvis du har brukt den lokale Home Assistant-versjonen

Kjører både den lokale versjonen i Home Assistant og Homey-appen, styrer to systemer de samme enhetene, og de slår
hverandres endringer av. Fjern den lokale integrasjonen og legg til KI Energi på nytt som «Fjernkontroll for
Homey-appen».

### Kontrollert

Homey-appen: 149 tester og `homey app validate --level publish`. Home Assistant: 233 tester.

Rettelsene for bereder, håndklevarmer, strømmåling og oppstart bygger på logger og skjermbilder fra en ekte
Homey Pro. Det nye i 0.5.8 og 0.5.9 er ikke prøvd på en ekte Homey ennå.
