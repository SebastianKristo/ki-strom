# Kilder

Kildene bak reglene i Strømstyrer, med dato for når de ble sjekket.

## Hvordan kildene er lest — les dette først

Alt under er sjekket **18. desember 2026**.

Utviklingsmiljøet dette arbeidet ble gjort i, slapp ikke gjennom direkte henting av fhi.no,
helsedirektoratet.no, dsb.no, dibk.no, nve.no, regjeringen.no, lovdata.no, skatteetaten.no,
elhub.no eller api.met.no. Sidene er derfor **lest gjennom nettsøk**: søketreff med utdrag og
sammendrag av de offisielle sidene, ikke sidene selv i sin helhet. Det betyr:

- Sitatene under er gjengitt slik søket viste dem. De bør holdes opp mot siden før de brukes
  videre, for eksempel i en klage eller et tilsyn.
- Det kan stå forbehold og unntak på sidene som ikke kom med i utdragene.
- Der en opplysning bare er funnet i andrehåndskilder, står det.

Tallene som brukes i koden, ligger i `lib/avgifter.js` og `lib/vvbvern.js`. Hver sats i
`lib/avgifter.js` har et eget felt som sier om den er bekreftet.

Skillet mellom **forskrift** (bindende), **offentlig råd** (anbefaling fra myndighet) og
**produsentkrav** er markert for hver kilde.

## Varmtvannsbereder og legionella

| Kilde | Type | Hva den sier | Brukt til |
| --- | --- | --- | --- |
| Folkehelseinstituttet: «Forebygging av legionellasmitte hjemme» — https://www.fhi.no/sm/smitte-fra-mat-vann-dyr/artikler/forebygging-av-legionellasmitte-hjemme/ | Offentlig råd | «Still termostaten på varmtvannsberederen til minst 70 °C.» «Spyl tappepunktene jevnlig, særlig dusjer.» Dusjer er den vanligste smittekilden for legionella i norske hjem. | Grensen på 70 °C for at appen skal flytte oppvarmingen (`MIN_TERMOSTAT_C`). Rådet om å skylle kraner i `BEREDER.md`. |
| Folkehelseinstituttet: rapport 2015:1, «Forebygging av legionellasmitte — en veiledning» | Offentlig råd | «Varmtvannsberederen bør ikke stå avslått over lengre tid, f.eks. i ferier. Temperaturen vil da bli værende i et område som er gunstig for oppvekst av legionellabakterier.» Vannet i berederen bør holde over 70 °C. | At ferie og tomt hus ikke stopper den daglige oppvarmingen. At tryggeste tilstand er PÅ. |
| Helsedirektoratet: veileder om legionella — https://www.helsedirektoratet.no/veiledere/legionella | Offentlig råd | «Vannet i berederen bør jevnlig varmes opp til minst 70 °C, også under varmeelementet.» Minst 60 °C ved tappestedet innen ett minutt. Anlegg som har stått ubrukt i mer enn en uke: over 70 °C i minst en time før bruk. Beredere som holdes under 65–70 °C for å spare energi, er en risikofaktor. Legionella trives mellom 20 og 50 °C. Kapittelet om private hjem er tatt ut av veilederen og skal erstattes av en artikkel på Helsenorge. | Daglig full oppvarming til termostatens innstilling. Rådet om å skylle etter en uke borte. |
| Direktoratet for byggkvalitet: TEK17 § 15-5 med veiledning — https://www.dibk.no/regelverk/byggteknisk-forskrift-tek17/15/ii/15-5 | Forskrift med veiledning | Høyst 55 °C ved tappestedet (38 °C der brukerne ikke kan regulere selv, som barnehager og omsorgsboliger). Løses med blandeventil ved berederen eller armatur med temperatursperre. Legionella formerer seg mellom 20 og 45 °C, best ved 37 °C, og dør i løpet av minutter over 60 °C. Sirkulerende varmtvann bør holde minst 65 °C. | Avsnittet om skålding i `BEREDER.md`. Appen styrer ingenting av dette. |
| Direktoratet for samfunnssikkerhet og beredskap: «Safe and smart power management» — https://www.dsb.no/en/Safe-everyday-life/Eletricity/Safe-and-smart-power-management/ | Offentlig råd | Smartplugger skal ikke brukes til produkter som trekker mye strøm over lang tid, som varmtvannsberedere. Styringen bør være en del av den faste installasjonen. | Forutsetningen «fast montert relé». |
| Elsikkerhetsportalen: «Sjekk varmtvannsberederen» — https://elsikkerhetsportalen.no/sjekk-varmtvannsberederen/ | Bransjeråd (viser til forskrift) | Beredere over 1500 W skal være fast tilkoblet, ikke med støpsel. | Samme forutsetning. |
| Høiax: «Ikke reduser temperaturen på varmtvannsberederen for å spare strøm» — https://www.hoiax.no/om-hoiax/articles/ikke-reduser-temperaturen-pa-varmtvannsberederen-for-a-spare-strom | Produsent | Fraråder å senke termostaten for å spare strøm. Anbefaler 75 °C. | At appen aldri ber brukeren senke termostaten. |

**Ikke funnet:** ingen offentlig kilde som sier hvor mange timer en husholdningsbereder kan stå
avslått mellom fulle oppvarminger. Grensen på 36 timer i `lib/vvbvern.js` er derfor **appens eget
valg**, satt slik at én daglig oppvarming med margin alltid går, og ikke et tall hentet fra en
myndighet. Det samme gjelder de andre tidsgrensene i vernet (14, 48 og 96 timer).

**Ikke sjekket:** bruksanvisningen for brukerens egen bereder og eget relé. De går foran alt
annet for det enkelte produktet.

## Norgespris og strømstøtte

| Kilde | Type | Hva den sier | Brukt til |
| --- | --- | --- | --- |
| Forskrift 15. desember 2026 nr. 2868 — https://lovdata.no/dokument/SF/forskrift/2026-12-15-2868 | Forskrift | «Referansepris for perioden 1. januar til 31. desember 2027 er 45 øre per kWh, eksklusiv merverdiavgift.» Med merverdiavgift 56,25 øre. | Norgespris 2027 i `lib/avgifter.js`. |
| Regjeringen: «Norgespris for 2027 kan bestilles fra 5. januar» — https://www.regjeringen.no/no/aktuelt/norgespris-for-2027-kan-bestilles-fra-5.-januar/id3186516/ | Offentlig informasjon | Norgespris må bestilles på nytt for 2027. Bestillingen åpner 5. januar 2027. Taket er uendret: 5000 kWh i måneden for boliger, 1000 kWh for fritidsboliger. | Påminnelsen i innstillingene. Takene. |
| Regjeringen: «Regjeringen utvider påmeldingsfristen for Norgespris» — https://www.regjeringen.no/no/aktuelt/regjeringen-utvider-pameldingsfristen-for-norgespris/id3197219/ | Offentlig informasjon | Bestillinger til og med 20. januar 2027 gjelder fra 1. januar. Senere bestillinger gjelder fra dagen de er mottatt. | Hjelpeteksten om fra hvilken dato avtalen gjelder. |
| Forskrift 15. desember 2026 nr. 2909 (endring i strømstønadsforskriften) | Forskrift | Terskelen er 79 øre per kWh uten merverdiavgift fra 1. januar 2027 (77 øre i 2026). Dekningen er 90 prosent av prisen over terskelen, for de første 5000 kWh i måneden. | Strømstøtte 2027 i `lib/avgifter.js`. |

2026-tallene som alt lå i appen (40 øre uten og 50 øre med merverdiavgift for Norgespris,
terskel 77 øre for strømstøtten), er de samme som brukeren har oppgitt, og er ikke sjekket på
nytt mot Lovdata i dette arbeidet.

## Avgifter

| Sats | Status 18. desember 2026 |
| --- | --- |
| Forbruksavgift på elektrisk kraft (elavgift) 2026: 7,13 øre/kWh, redusert sats 0,60 øre/kWh | Vedtatt (Stortingets avgiftsvedtak for 2026). |
| Elavgift 2027: **7,32 øre/kWh** er *foreslått* i Prop. 1 LS (2026–2027); redusert sats foreslått uendret | **Ikke bekreftet vedtatt.** Regjeringens oversikt «Avgiftssatser 2027» (https://www.regjeringen.no/no/tema/okonomi-og-budsjett/skatter-og-avgifter/skatte-og-avgiftssatser/avgiftssatser-2027/id3173439/) viser 7,32 øre. Revisorforeningens omtale av budsjettavtalen (25. november og 7. desember 2026) nevner ikke elavgiften blant endringene. Finanskomiteens innstilling om skatter og avgifter (Innst. 3 S (2026–2027)) ble avgitt 8. desember, med foreløpig behandlingsdato 14. desember. Selve vedtaket er ikke funnet eller lest. |
| Enova-påslag: 1 øre/kWh for husholdninger | Uendret så langt kildene viser. |
| Merverdiavgift 25 prosent; fritak for strøm til husholdninger i Nordland, Troms og Finnmark. Fritak for elavgift i tiltakssonen (Finnmark og Nord-Troms) | Lå i appen fra før. Ikke sjekket på nytt i dette arbeidet. |

Appen regner derfor 2027 med den foreslåtte satsen, 7,32 øre, og **sier fra at den er
foreløpig**: i `lib/avgifter.js` er satsen merket `forelopig`, og forbeholdet vises som en
merknad i oversikten («elavgiften for 2027 (7,32 øre/kWh) er regjeringens forslag — Stortingets
vedtak er ikke bekreftet»). Forskjellen mot 2026-satsen er 0,19 øre per kWh uten merverdiavgift
— under 40 kroner i året ved 15 000 kWh. Når vedtaket er lest, fjernes merket, og tallet rettes
om det skulle være et annet. Forbruk i 2026 regnes uansett med 2026-satsen: satsene slås opp på
forbrukets dato.

Forbeholdet er ikke bare en formalitet. Et nytt søk 18. desember 2026 fant fortsatt ikke
Stortingets vedtak, og viste at det samme spørsmålet falt annerledes ut i fjor: regjeringens
omtale av budsjettforslaget for 2026 oppga 4,18 øre per kWh fra 1. januar 2026, mens satsen
Skatteetaten oppgir for hele 2026 er 7,13 øre. Forslaget og vedtaket var altså ikke like. (Begge
opplysningene er lest som søkesammendrag, ikke på sidene selv.)

For år uten sats i tabellen (2028 og senere) finnes det ingen Norgespris å regne med: beløpene
vises som ukjente, og avgifter og strømstøtteterskel regnes videre med siste kjente år og
merkes som ikke lagt inn. Appen antar aldri at en sats som er utløpt, fortsatt gjelder, uten å
si fra.

Nettleien (energiledd og kapasitetsledd) settes av hvert nettselskap og ligger i appens katalog
med årstall. Nettselskapenes satser for 2027 er **ikke** hentet inn i dette arbeidet; appen sier
fra når den regner et nytt år med fjorårets satser, og satsene kan skrives inn for hånd.

## Vær

| Kilde | Type | Hva den sier | Brukt til |
| --- | --- | --- | --- |
| Meteorologisk institutt: vilkår for API-et — https://docs.api.met.no/doc/TermsOfService | Vilkår for bruk | Identifiserende `User-Agent` er påkrevd. Koordinater med høyst fire desimaler. Bruk `Expires` og `If-Modified-Since`, og hent ikke oftere enn nødvendig. Melding 5. november 2026: varselet for Norden (Locationforecast) skal mellomlagres i minst 30 minutter. | Hvordan `lib/vaer.js` henter varselet. |

Data fra Meteorologisk institutt er lisensiert under Norsk lisens for offentlige data (NLOD) og
CC BY 4.0, og skal krediteres. Appen sender posisjonen avrundet, og ingen annen opplysning om
husstanden.

## Homey

| Kilde | Hva den sier | Brukt til |
| --- | --- | --- |
| Homey Apps SDK v3, `App#onUninit()` | Kalles når appen avsluttes. Ingen garanti for at den rekker å gå ved krasj eller strømbrudd. | At «slipp releet på når appen stopper» er beste evne, og at sikringen må ligge i releet. |

Dokumentasjonen på apps.developer.homey.app var ikke tilgjengelig fra utviklingsmiljøet;
opplysningen er lest gjennom nettsøk og fra SDK-ets typedefinisjoner i `node_modules`.

## Det som ikke er funnet eller ikke er sjekket

- Stortingets vedtak om elavgiften for 2027.
- Nettselskapenes nettleie for 2027.
- En offentlig grense for hvor lenge en husholdningsbereder kan stå av.
- Helsenorges nye artikkel om legionella i private hjem (omtalt av Helsedirektoratet).
- Produsentens krav for brukerens egen bereder og eget relé.
