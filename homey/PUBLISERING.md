# Publisering i Homey App Store

Sjekkliste for innsending til Athom, og hvor hver ting ligger i dette prosjektet. `homey app validate --level publish`
må gå gjennom før du sender inn. Kravene under er skrevet etter Homeys retningslinjer for App Store; les den
gjeldende versjonen på Homeys utviklersider før første innsending, siden den kan være endret.

## Det butikken viser

| Felt | Krav | Her |
|---|---|---|
| Navn | Kort, uten «Homey» eller «app» | «Strømstyrer» i `scripts/lag-app-json.js` |
| Slagord (`description`) | Én kort, fengende setning. Ikke en gjentakelse av navnet, ikke en funksjonsliste | «Lavere strømregning, helt av seg selv» |
| Beskrivelse | Ren tekst som forteller hva appen gjør for brukeren. Ingen Markdown, lenker eller endringslogg | `README.txt` (engelsk, påkrevd) og `README.no.txt` |
| Appbilder | 250×175, 500×350 og 1000×700 px. Et bilde som viser hva appen handler om — ikke bare logoen på ensfarget bakgrunn, og uten tekst | `assets/images/`, tegnet fra `scripts/bilder/butikk.svg` med `node scripts/lag-bilder.js` |
| Appikon | SVG, én farge, gjennomsiktig bakgrunn | `assets/icon.svg` |
| Merkefarge | Ikke for lys; hvit tekst må være lesbar | `#1565C0` |
| Enhetsbilder | 75×75, 500×500 og 1000×1000 px på hvit bakgrunn | `drivers/*/assets/images/` |
| Enhetsikoner | SVG, én farge, gjennomsiktig bakgrunn | `drivers/*/assets/icon.svg` |
| Kategori og søkeord | Én passende kategori, søkeord på hvert språk | `energy` og `tags` |
| Endringslogg | Én linje per versjon, skrevet for brukeren | `.homeychangelog.json` |
| Støtte | En adresse der brukere får hjelp | `support`, `bugs` og `source` peker til GitHub |
| Språk | Engelsk må være med overalt | Alle tekster finnes på `en` og `no` |

## Før hver innsending

1. Øk `version` i `package.json` og `package-lock.json`, og legg en linje i `.homeychangelog.json`.
2. `npm run bygg` — `app.json` lages fra tabellene.
3. `npm test`.
4. `homey app validate --level publish`.
5. `homey app publish`. Svar nei på spørsmålet om versjonsnummer når det alt er økt.
6. I utviklerportalen: «Publish to Test» for å prøve selv, deretter «Submit for certification».

## Tillatelser — forklaring til Athom

Appen ber om `homey:manager:api`, som gir lengre behandlingstid. Athom spør hvorfor. Forslag til svar (engelsk):

> Strømstyrer is an energy manager. With the user's explicit selection in the app settings, it reads the power meter
> (measure_power / meter_power) and controls the thermostats, the water heater relay, the towel warmer and the EV
> charger that the user has picked, to keep the household below its capacity step and to move consumption to cheap
> hours. These are devices owned by other apps, so the Web API is the only way to read and set them. The app only
> touches devices the user has selected, starts in a shadow mode where it controls nothing, and makes no changes to
> flows, users or other apps. All calculations run locally on Homey.

`homey:manager:geolocation` brukes til solposisjon og værvarsel for huset.

## Det Athom ser etter

- Appen virker uten feil i loggen ved oppstart, også før noe er satt opp.
- Flow-kortene har korte, tydelige titler og fungerer med standardverdier.
- Innstillingssiden forklarer hva som må gjøres, og fungerer i lyst og mørkt tema.
- Ingen varemerker, logoer eller bilder som tilhører andre.
- Beskrivelsen lover ikke mer enn appen gjør. Tariffene kommer fra åpne data og kan avvike fra fakturaen;
  det står i innstillingene og i README.

## Avhengigheter og kreditering

Tariffdataene i `lib/tariffer.json` er hentet fra prosjektet Strømkalkulator av Fredrik Lindseth (se `README.md`).
