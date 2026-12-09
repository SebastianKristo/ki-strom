# KI Energi 2.35.3

Nye knapper for berederen i Home Assistant, og mye nytt i Homey-appen (0.6.0–0.6.5).

## Home Assistant (fjernkontroll for Homey-appen)

- **Overstyr berederen:** nye knapper «Bereder: stå på i 2 / 6 / 10 / 12 timer», «Bereder: stå på til kl. 06:00»
  og «Bereder: avbryt overstyringen», og sensoren «Berederen overstyrt til». Krever Homey-appen 0.6.3 eller nyere.
- Testen `test_lysregler` var avhengig av klokka og er rettet.

## Homey-appen 0.6.5

- **Overstyr berederen (0.6.3):** brukt opp varmtvannet? La berederen stå på i et antall timer eller til et
  klokkeslett, uansett pris, effekt, vindu og bortemodus. Berederens egen termostat styrer i mellomtiden, og
  etterpå tar automatikken over. Finnes i innstillingene, som velger på Energimotor-enheten og som flow-kort.
- **Egen effektmåler for ovnen (0.6.5):** måler ikke termostaten effekt selv, kan du velge stikkontakten ovnen står
  i under rommet. Da lærer appen rommet mye raskere.
- **Sensorlistene under rommene (0.6.5):** vindu- og dørsensorer velges nå i en avkrysningsliste. Den gamle lista
  ble tegnet feil i Homey-appen.
- **Strømregningen (0.6.0):** regnemåter og tariffer fra Strømkalkulator 1.20.0 — tariffer som gjelder fra en dato,
  avgifter per år, Norgespris-avtaler per år, fastledd delt på dager ved tariffbytte, og tryggere håndtering av
  målere som nullstilles eller hopper.
- **Rettelser etter ekte data (0.6.1–0.6.2):** riktig kWh-register velges, forbruket i timen vises også når
  registeret bare oppdateres hver time, og oversikten forklarer hvorfor et rom ikke er lært.
- **Ny logo og butikkside (0.6.4):** nytt appikon, nytt butikkbilde, nye butikktekster og endringslogg.
  `homey/PUBLISERING.md` har en sjekkliste for innsending til Homey App Store.

### Kontrollert

Homey-appen: 162 tester og `homey app validate --level publish`. Home Assistant: 233 tester.

Overstyringen av berederen, effektmåleren per rom og den nye sensorlista er ikke prøvd på en ekte Homey ennå.
