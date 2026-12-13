# Notes for Athom review

Paste the text below into the review notes when submitting the version at
https://tools.developer.homey.app.

---

**Why the app uses the `homey:manager:api` permission**

Strømstyrer is an energy manager for Norwegian homes with a capacity based grid tariff. To keep the hourly consumption below the limit the user sets, it has to read and control devices from other apps. Everything is off until the user picks devices in the app settings or in the setup wizard:

1. **Power meter**: reads `measure_power` and `meter_power` from the one meter the user selects.
2. **Rooms**: reads `measure_temperature`, `target_temperature` and `measure_power` from the thermostats and sensors the user assigns to a room, and writes `target_temperature` on the thermostats the user has marked as controlled.
3. **Water heater and car charger**: reads power and state, and writes `onoff` (and the charge current capability the user selects) on the single relay and charger the user selects.
4. **Presence**: reads the home/away state of Homey users, and logic variables the user has chosen, to lower the temperature when nobody is home.

Zones are read so the settings page can group devices by room.

**`homey:manager:geolocation`** is used to find the price area and fetch the weather forecast for the home.

The app only lists devices in its settings page so the user can choose. No data leaves the local network because of this permission.
