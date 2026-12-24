# Kilder

Kildene bak reglene i Strømstyrer: hva de sier, hva appen bruker dem til, og når og hvordan de
ble lest.

## Hvordan kildene er lest — les dette først

Alt under er lest **24. desember 2026**, på sidene selv, med mindre noe annet står.

- **Lest på siden:** teksten er hentet fra nettstedet og lest der. Sitatene er ordrette.
- **Lest gjennom nettsøk:** siden lot seg ikke hente (regjeringen.no avviser automatisk henting).
  Opplysningen er da et utdrag eller sammendrag fra et søk, og bør holdes opp mot siden før den
  brukes videre. Det står ved hver slik kilde.

Første gjennomgang, 18. desember 2026, måtte gjøres gjennom nettsøk alene, fordi utviklingsmiljøet
da ikke slapp gjennom noen av de offisielle nettstedene. Da sidene ble lest 24. desember, endret
det tre ting: elavgiften for 2027 er vedtatt (ikke lenger foreløpig), ett sitat som var tilskrevet
Folkehelseinstituttet, finnes ikke på noen gjeldende offisiell side (se under), og
Helsedirektoratets veileder har et råd om 55 °C som ikke var kommet med.

Tallene som brukes i koden, ligger i `lib/avgifter.js` og `lib/vvbvern.js`.

Skillet mellom **lov og forskrift** (bindende), **offentlig råd** (anbefaling fra myndighet),
**uttalelse** (en fagperson sitert i pressen) og **produsent** er markert for hver kilde.

## Varmtvannsbereder og legionella

| Kilde | Type | Hva den sier | Brukt til |
| --- | --- | --- | --- |
| Folkehelseinstituttet: «Forebygging av legionellasmitte hjemme», publisert 10.04.2025 — https://www.fhi.no/sm/smitte-fra-mat-vann-dyr/artikler/forebygging-av-legionellasmitte-hjemme/ | Offentlig råd, for private hjem. Lest på siden | «Still termostaten på varmtvannsberederen til minst 70 °C.» «Unngå stillestående vann i rør og tappepunkter. Spyl tappepunktene jevnlig, særlig dusjer.» «Dusjer er den vanligste smittekilden for legionellabakterier i norske hjem.» Bakteriene formerer seg når vanntemperaturen er mellom 20 og 50 °C, særlig i stillestående vann. Rådene er «basert på anbefalinger fra Helsedirektoratet». | Grensen på 70 °C for at appen skal flytte oppvarmingen (`MIN_TERMOSTAT_C`). Rådet om å skylle kraner i `BEREDER.md`. |
| Folkehelseinstituttet: «Legionellose – håndbok for helsepersonell», sist endret 09.06.2026 — https://www.fhi.no/sm/smittevernhandboka/sykdommer-a-a/legionellose/ | Offentlig råd. Lest på siden | «I private hjem er det eieren som er ansvarlig for forebyggende tiltak. Generelt er faren for å bli smittet av legionellabakterier liten.» Blant tiltakene: «Hold varmtvannet varmt (minimum 60 grader) og kaldtvannet så kaldt som mulig», og regelmessig gjennomspyling av dusjen med varmt vann. | At tryggeste tilstand er PÅ. Opplysningen eieren får før lastflytting slås på. |
| Helsedirektoratet: «Legionellaveilederen», nasjonal veileder til lov og forskrift, først publisert 07.01.2026 — https://www.helsedirektoratet.no/veiledere/legionella (kapittel 1 og 6) | Offentlig råd, for virksomheter og eiendommer. Lest på siden | Gjelder ikke private hjem: «Forskriften gjelder ikke i private hjem.» Kapittelet om tiltak i private hjem «er … tatt ut og vil senere erstattes med en artikkel på Helse Norge». Om beredere: «Vannet i berederen bør jevnlig varmes opp til minst 70 °C, også under varmeelementet.» «Temperaturen ved tappestedet bør oppnå minst 60 °C innen ett minutt.» «Temperaturen på vannet ut fra varmtvannsberederen bør ikke være under 55 °C i mer enn 20 minutter per dag. Hvis den synker for lavt, må tiltak iverksettes.» «Hvis varmtvannsanlegget har stått ubrukt i over én uke, bør vannet varmes opp til over 70 °C i minst én time før bruk.» Om bakterien: «Legionellabakterier trives mellom 20 og 50 °C. … Over 50 °C begynner de å dø, og ved temperaturer over 60 °C går dette raskere.» Den kan trives i «varmtvannstanker som holdes under 65–70 °C, særlig ved energisparing». | Daglig full oppvarming til termostatens innstilling. At ferie ikke stopper oppvarmingen. Rådet om å skylle etter en uke borte. Rådet om 55 °C er grunnen til at appen sier fra at den ikke kan vise at rådene følges når oppvarmingen flyttes. |
| NRK 06.04.2022: «Kobler ut fryseboks og varmtvannstank når strømmen er dyrest» — https://www.nrk.no/norge/kobler-ut-fryseboks-og-varmtvannstank-nar-strommen-er-dyrest-1.15921807 | Uttalelse fra seniorrådgiver Fredrik Jordhøy i Folkehelseinstituttet, gjengitt av NRK. Lest på siden | «Så lenge berederen holder ca 70 grader i store deler av døgnet vil ikke Legionella kunne vokse i berederen. Å slå av berederen i noen timer vil ikke være tilstrekkelig for at Legionella vil kunne vokse så lenge temperaturen raskt heves til 70 grader etter at berederen har vært slått av.» Skal berederen kobles ut to ganger i døgnet, bør det gå så lang tid mellom at vannet varmes tilstrekkelig. | Det nærmeste en myndighet har sagt om å slå berederen av deler av døgnet. Det dekker «noen timer», ikke det meste av døgnet — se `BEREDER.md`. |
| NRK 13.11.2022: «Strømsparing med varmtvannsberederen kan øke risiko for legionellasmitte» — https://www.nrk.no/rogaland/stromsparing-med-varmtvannsberederen-kan-oke-risiko-for-legionellasmitte-1.16164796 | Uttalelse fra seniorrådgiver Line Ødegård Angeloff i Folkehelseinstituttet, gjengitt av NRK. Lest på siden | Advarer mot å senke temperaturen i berederen: «anbefalingen er å holde en jevn temperatur på 70 grader i varmtvannsberederen». | At appen aldri ber brukeren senke termostaten. |
| Direktoratet for byggkvalitet: TEK17 § 15-5 med veiledning — https://www.dibk.no/regelverk/byggteknisk-forskrift-tek17/15/ii/15-5 | Forskrift med veiledning. Lest på siden | Høyst 55 °C ved tappestedet (38 °C der brukerne ikke kan regulere selv, som barnehager og omsorgsboliger). «Vanntemperaturen kan reguleres med blandeventil ved vannvarmeren, eller ved bruk av blandearmatur med temperatursperre på tappestedet.» Legionella «formerer seg mellom 20 °C og 45 °C», best ved 37 °C; «Ved temperatur over 60 °C dør bakterien i løpet av noen minutter.» Varmtvann i sirkulerende system bør holde minst 65 °C. | Avsnittet om skålding i `BEREDER.md`. Appen styrer ingenting av dette. |
| Direktoratet for samfunnssikkerhet og beredskap: «Safe and smart power management» — https://www.dsb.no/en/Safe-everyday-life/Eletricity/Safe-and-smart-power-management/ | Offentlig råd. Lest på siden | «You should therefore not use smart power plugs or extra transitions on products with high power and that are left on for large parts of the day. This applies, for example, to water heaters, panel heaters …» «If you want smart control of larger appliances such as the water heater, look for solutions that can be included in the fixed electrical system.» | Forutsetningen «fast montert relé». |
| Elsikkerhetsportalen: «Sjekk varmtvannsberederen» — https://elsikkerhetsportalen.no/sjekk-varmtvannsberederen/ | Bransjeråd (viser til normen NEK 400). Lest på siden | «Det er innført krav om at varmtvannsberedere med effekt over 1500 watt ikke skal være tilkoblet med vanlig stikkontakt, men være såkalt fast tilkoblet.» Kravet kom i 2010 (da over 2000 W) og ble endret til 1500 W i 2014. | Samme forutsetning. |
| Høiax: «Ikke reduser temperaturen på varmtvannsberederen for å spare strøm» — https://www.hoiax.no/om-hoiax/articles/ikke-reduser-temperaturen-pa-varmtvannsberederen-for-a-spare-strom | Produsent (generell artikkel, ikke en bruksanvisning). Lest på siden | Anbefaler termostaten på 75 °C, og ikke under 60 °C. «Dersom varmtvannsberederen har vært skrudd av i kortere eller lengre tid, må det ikke brukes vann derfra til dusjing før vanntemperaturen har nådd opp til 75 °C.» | At appen aldri ber brukeren senke termostaten. Én grunn til at lastflytting ikke er standard. |

**Ikke funnet på noen gjeldende offisiell side:** rådet «Varmtvannsberederen bør ikke stå avslått
over lengre tid, f.eks. i ferier», som i første gjennomgang var tilskrevet Folkehelseinstituttets
veiledning fra 2015. Den veiledningen er avløst av Helsedirektoratets veileder fra januar 2026,
der kapittelet om private hjem er tatt ut. Formuleringen er bare gjenfunnet i andrehåndskilder.
Appens regel om at ferie ikke stopper oppvarmingen, hviler derfor på det som *er* lest:
Helsedirektoratets råd om anlegg som har stått ubrukt i over en uke, og at beredere som holdes
under 65–70 °C for å spare energi, er et sted bakterien kan trives.

**Ingen kilde sier at en bereder kan stå av det meste av døgnet.** Det nærmeste er uttalelsen
til NRK om «noen timer». Appens måte å flytte oppvarmingen på (releet av utenom nattvinduet)
går lenger enn den uttalelsen dekker. Derfor er lastflytting av som standard, eieren får vite
dette før den slås på, og det står i sluttrapporten som et åpent valg.

**Ikke funnet:** en offentlig grense for hvor mange timer en husholdningsbereder kan stå av
mellom fulle oppvarminger. Grensen på 36 timer i `lib/vvbvern.js` er **appens eget valg**, satt
slik at én daglig oppvarming med margin alltid går. Det samme gjelder de andre tidsgrensene i
vernet (14, 48 og 96 timer).

**Ikke sjekket:** bruksanvisningen for brukerens egen bereder og eget relé. De går foran alt
annet for det enkelte produktet.

## Norgespris og strømstøtte

| Kilde | Type | Hva den sier | Brukt til |
| --- | --- | --- | --- |
| Forskrift 8. september 2025 nr. 1790 om Norgespris — https://lovdata.no/dokument/SF/forskrift/2025-09-08-1790 | Forskrift. Lest på Lovdata | § 10: «Referansepris for perioden 1. oktober 2025 til 31. desember 2026 er 40 øre per kWh, eksklusiv merverdiavgift.» § 13: prissikringsbeløp beregnes for «de første 5 000 kWh forbruk per måned per målepunkt med husholdningsforbruk» og «de første 1 000 kWh … med fritidsboligforbruk». § 9: målepunktet bindes ut prisperioden, og «Dersom nettkunden ønsker å fortsette å delta … i ny prisperiode, er nettkunden selv ansvarlig for å bestille». § 8: avbestilling innen 14 dager. § 11: beløpet regnes time for time som spotpris minus referansepris, og «skal ta hensyn til merverdiavgift». | Norgespris 2026 og takene i `lib/avgifter.js`. At avtalen må registreres på nytt for hvert år. |
| Forskrift 15. desember 2026 nr. 2868 (endring i forskriften over), kunngjort 16.12.2026 — https://lovdata.no/dokument/SF/forskrift/2026-12-15-2868 | Forskrift. Lest på Lovdata | Ny § 10: «Referansepris for perioden 1. januar til 31. desember 2027 er 45 øre per kWh, eksklusiv merverdiavgift.» Ny § 5 tredje ledd annet punktum: «Unntak fra dette er bestilling til og med 20. januar, hvor avtale om sikring av strømpris vil gjelde fra 1. januar det aktuelle året.» I kraft 1. januar 2027. | Norgespris 2027 (45 øre, 56,25 med merverdiavgift). Datoen skjemaet foreslår i januar. |
| Lov 20. juni 2025 nr. 44 om Norgespris og strømstønad til husholdninger § 8 — https://lovdata.no/dokument/NL/lov/2025-06-20-44 | Lov. Lest på Lovdata | «Nettkunden taper rett til strømstønad i samme tidsrom som nettkunden deltar i ordning for sikring av strømpris.» Referanseprisen fastsettes i forskrift og har tolv måneders varighet med mindre annet står der. | At det ikke regnes strømstøtte sammen med Norgespris. At et år uten fastsatt referansepris ikke har noen pris å regne med. |
| Forskrift 8. september 2025 nr. 1791 om strømstønad § 5 — https://lovdata.no/dokument/SF/forskrift/2025-09-08-1791 | Forskrift. Lest på Lovdata | «For forbruk fra og med 1. januar 2026 til og med 31. desember 2026 er terskelverdien 77 øre per kWh eksklusiv merverdiavgift, og stønadsgrad 90 prosent. Det skal beregnes strømstønad for de første 5 000 kWh per måned per målepunkt.» | Strømstøtte 2026 i `lib/avgifter.js` (96,25 øre med merverdiavgift). |
| Forskrift 15. desember 2026 nr. 2909 (endring i forskriften over) — https://lovdata.no/dokument/SF/forskrift/2026-12-15-2909 | Forskrift. Lest på Lovdata | «For forbruk fra og med 1. januar 2027 til og med 31. desember 2027 er terskelverdien 79 øre per kWh eksklusiv merverdiavgift, og stønadsgrad 90 prosent. Det skal beregnes strømstønad for de første 5 000 kWh per måned per målepunkt.» | Strømstøtte 2027 i `lib/avgifter.js` (98,75 øre med merverdiavgift). |
| Regjeringen: «Norgespris for 2027 kan bestilles fra 5. januar» — https://www.regjeringen.no/no/aktuelt/norgespris-for-2027-kan-bestilles-fra-5.-januar/id3186516/ | Offentlig informasjon. **Lest gjennom nettsøk** | Bestillingen åpner 5. januar 2027. | Påminnelsen i innstillingene. Datoen 5. januar er den eneste opplysningen om Norgespris som ikke er lest i forskriften. |

## Avgifter

| Sats | Kilde og status |
| --- | --- |
| Avgift på elektrisk kraft 2026: 7,13 øre/kWh, redusert sats 0,60 øre/kWh | Skatteetaten, «Avgift på elektrisk kraft» — https://www.skatteetaten.no/bedrift-og-organisasjon/avgifter/saravgifter/om/elektrisk-kraft/ («Sats for 2026 … 7,13 øre per kWh»). Lest på siden. |
| Avgift på elektrisk kraft 2027: **7,32 øre/kWh**, redusert sats 0,6 øre/kWh | **Vedtatt.** Stortingsvedtak 14. desember 2026 om avgift på elektrisk kraft for 2027 (FOR-2026-12-14-2941), kunngjort 18.12.2026 — https://lovdata.no/dokument/STV/forskrift/2026-12-14-2941. § 1: «Fra 1. januar 2027 skal det betales avgift for elektrisk kraft etter satsene i dette vedtaket og reglene i særavgiftsloven.» § 2: «Det skal betales avgift med 7,32 øre per kWh.» Lest på Lovdata. |
| Fritak for husholdninger i Finnmark og Nord-Troms | Lov 19. juni 2026 nr. 41 om særavgifter § 17-4 (i kraft 1. januar 2027) — https://lovdata.no/dokument/NL/lov/2026-06-19-41: «Elektrisk kraft til husholdninger og offentlig forvaltning i innsatssonen er fritatt for avgift.» Lest på Lovdata. Sonen het før tiltakssonen; at innsatssonen er det samme området (hele Finnmark og de sju nordligste kommunene i Troms), er lest gjennom nettsøk fra regjeringen.no. I koden heter sonen fortsatt `tiltakssone`. |
| Enova-påslag: 1 øre/kWh for husholdninger | Lå i appen fra før. Ikke lest på nytt. |
| Merverdiavgift 25 prosent; fritak for strøm til husholdninger i Nordland, Troms og Finnmark | Lå i appen fra før. Ikke lest på nytt. |

Satsene slås opp på forbrukets dato: forbruk i 2026 regnes med 2026-satsene også etter nyttår.

Elavgiften for 2027 sto som foreløpig fram til 24. desember 2026, fordi vedtaket ikke var funnet.
Tallet i forslaget og i vedtaket ble det samme. Merket `forelopig` finnes fortsatt i
`lib/avgifter.js` for neste gang en sats bare er foreslått: da regner appen med tallet og sier
fra i oversikten.

For år uten sats i tabellen (2028 og senere) finnes det ingen Norgespris å regne med: beløpene
vises som ukjente, og avgifter og strømstøtteterskel regnes videre med siste kjente år og
merkes som ikke lagt inn. Appen antar aldri at en sats som er utløpt, fortsatt gjelder, uten å
si fra.

Nettleien (energiledd og kapasitetsledd) settes av hvert nettselskap og ligger i appens katalog
med årstall. Nettselskapenes satser for 2027 er **ikke** hentet inn, med unntak av BKK. Appen
sier fra når den regner et nytt år med fjorårets satser, og satsene kan skrives inn for hånd.

## Vær

| Kilde | Type | Hva den sier | Brukt til |
| --- | --- | --- | --- |
| Meteorologisk institutt: vilkår for API-et — https://docs.api.met.no/doc/TermsOfService | Vilkår for bruk. Lest på siden | «All requests must (if possible) include an identifying User Agent-string (UA) in the request with the application/domain name, optionally version number.» Kontaktinformasjon bør kunne finnes. «truncate all coordinates to max 4 decimals». «Never repeat requests until the time indicated in the Expires response header.» «Use the If-Modified-Since request header to avoid repeatedly downloading the same data» — med samme verdi som forrige `Last-Modified`. Ved 429: begrens trafikken straks. Ber appen direkte, lagres IP-adressen og koordinatene i loggene deres. | Hvordan `lib/vaer.js` henter varselet: appens navn, versjon og adressen til prosjektet i `User-Agent`, posisjonen avrundet til to desimaler (om lag én kilometer), ny henting først etter `Expires` og aldri oftere enn hver halvtime, `If-Modified-Since` med forrige `Last-Modified`, og lang pause etter 429 og 403. |

Lisensen (https://api.met.no/doc/License, lest på siden): dataene er lisensiert under NLOD 2.0
og CC BY 4.0, og «Credit should be given to The Norwegian Meteorological Institute, shortened MET
Norway, as the source of data». Appen krediterer i innstillingene (ved valget av utetemperatur)
og i `README.md`. Før sto det bare «værvarselet fra Yr».

Appen sender posisjonen avrundet, og ingen annen opplysning om husstanden. At varselet for Norden
skal mellomlagres i minst 30 minutter, er lest gjennom nettsøk (18. desember) og ikke funnet igjen
på vilkårssiden; appen venter uansett minst en halvtime.

## Strømpriser

| Kilde | Type | Hva den sier | Brukt til |
| --- | --- | --- | --- |
| Hva koster strømmen.no: «Strømpris API» — https://www.hvakosterstrommen.no/strompris-api | Vilkår for bruk. Lest på siden | API-et er åpent og gratis. Prisene hentes fra ENTSO-E i euro og regnes om til kroner med kursen fra Norges Bank. «Morgendagens strømpris kommer tidligst kl 13 dagen før.» Kilden vil gjerne krediteres når prisene vises offentlig. | Spotprisene i `lib/spotpris.js`. Kilden er navngitt i `README.md`. |

## Homey

| Kilde | Hva den sier | Brukt til |
| --- | --- | --- |
| Homey Apps SDK v3, `App#onUninit()` — https://apps-sdk-v3.developer.homey.app/App.html. Lest på siden | «This method is called when your app is destroyed.» Mer står det ikke. | At appen slår berederens relé på når den stoppes. At dette ikke kan skje ved krasj eller strømbrudd, er en slutning (ingen kode kjører da), ikke noe dokumentasjonen sier. Derfor må sikringen ligge i releet. |

## Det som ikke er funnet eller ikke er sjekket

- En kilde som sier at en husholdningsbereder kan stå av det meste av døgnet.
- En offentlig grense for hvor lenge en husholdningsbereder kan stå av.
- Helsenorges varslede artikkel om legionella i private hjem.
- Produsentens krav for brukerens egen bereder og eget relé.
- Nettselskapenes nettleie for 2027 (bortsett fra BKK).
- Datoen bestillingen av Norgespris åpner (5. januar 2027) er bare lest gjennom nettsøk.
