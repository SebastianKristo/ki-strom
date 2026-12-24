'use strict';

/**
 * Bygger app.json fra tabellene i lib/. Kjør `npm run bygg` etter endringer i sensorene,
 * flow-kortene eller API-et, og sjekk inn resultatet.
 */

const fs = require('node:fs');
const path = require('node:path');
const { SENSORER, MOTOR_SENSORER } = require('../lib/sensorer');
const pakke = require('../package.json');

// Ikon per sensor: eget valg i tabellen (ikon), ellers etter id og enhet.
const IKON_ID = {
  ki_tariff: 'tariff', ki_kapasitetstrinn: 'trinn', ki_motor_status: 'status', ki_motor_forklaring: 'forklaring',
  ki_modus: 'hus', ki_hjemkomst: 'hus', ki_senkede_rom: 'hus', ki_bereder_status: 'bereder', ki_bereder_dager: 'bereder',
  ki_bereder_klar: 'bereder', ki_legionella_ok: 'bereder', ki_bereder_tillit: 'bereder',
  ki_lading_status: 'lading', ki_norgespris_aktiv: 'status',
};
const IKON_ENHET = { 'kr/kWh': 'pris', 'kr/mnd': 'kostnad', kr: 'kostnad', kWh: 'energi', kW: 'effekt', W: 'effekt' };
const ikon = (s) => {
  const navn = IKON_ID[s.id] || IKON_ENHET[s.enhet] || (s.type === 'boolean' ? 'varsel' : 'status');
  if (!fs.existsSync(path.join(__dirname, '..', 'assets', 'ikoner', `${navn}.svg`))) throw new Error(`Mangler ikon: ${navn}`);
  return `/assets/ikoner/${navn}.svg`;
};

const kapabiliteter = {};
for (const s of [...SENSORER, ...MOTOR_SENSORER]) {
  const k = {
    type: s.type, title: { no: s.no, en: s.en }, getable: true, setable: false,
    uiComponent: 'sensor', icon: ikon(s),
  };
  if (s.type === 'number') {
    k.units = { no: s.enhet, en: s.enhet };
    k.decimals = s.desimaler;
    k.insights = true;
  }
  if (s.type === 'boolean') {
    k.insights = true;
    k.insightsTitleTrue = { no: `${s.no}: ja`, en: `${s.en}: yes` };
    k.insightsTitleFalse = { no: `${s.no}: nei`, en: `${s.en}: no` };
  }
  kapabiliteter[s.id] = k;
}
kapabiliteter.ki_skyggemodus = {
  type: 'boolean', title: { no: 'Skyggemodus', en: 'Shadow mode' }, getable: true, setable: true,
  uiComponent: 'toggle', icon: '/assets/ikoner/status.svg', insights: false,
};
kapabiliteter.ki_bortemodus = {
  type: 'boolean', title: { no: 'Bortemodus', en: 'Away mode' }, getable: true, setable: true,
  uiComponent: 'toggle', icon: '/assets/ikoner/hus.svg', insights: true,
  insightsTitleTrue: { no: 'Bortemodus på', en: 'Away mode on' }, insightsTitleFalse: { no: 'Bortemodus av', en: 'Away mode off' },
};
kapabiliteter.ki_bereder_overstyr = {
  type: 'enum', title: { no: 'Overstyr berederen', en: 'Override water heater' }, getable: true, setable: true,
  uiComponent: 'picker', icon: '/assets/ikoner/bereder.svg',
  values: [['av', 'Automatisk', 'Automatic'], ['t2', 'På i 2 timer', 'On for 2 hours'], ['t6', 'På i 6 timer', 'On for 6 hours'],
    ['t10', 'På i 10 timer', 'On for 10 hours'], ['t12', 'På i 12 timer', 'On for 12 hours'], ['kl6', 'På til kl. 06:00', 'On until 06:00'],
    ['annet', 'Overstyrt', 'Overridden']].map(([id, no, en]) => ({ id, title: { no, en } })),
};
const paaAv = [{ id: 'paa', label: { no: 'på', en: 'on' } }, { id: 'av', label: { no: 'av', en: 'off' } }];

const statusvalg = [['gronn', 'God margin', 'Good margin'], ['gul', 'Følger med', 'Watching'], ['oransje', 'Nær grensen', 'Near the limit'],
  ['rod', 'På grensen', 'At the limit'], ['kritisk', 'Over grensen', 'Over the limit'], ['av', 'Av', 'Off']]
  .map(([id, no, en]) => ({ id, label: { no, en } }));
const romArg = { name: 'rom', type: 'autocomplete', placeholder: { no: 'Rom', en: 'Room' } };
const bilder = (driver) => ({ small: `/drivers/${driver}/assets/images/small.png`, large: `/drivers/${driver}/assets/images/large.png`, xlarge: `/drivers/${driver}/assets/images/xlarge.png` });
const paring = [
  { id: 'list_devices', template: 'list_devices', navigation: { next: 'add_devices' } },
  { id: 'add_devices', template: 'add_devices' },
];

const app = {
  _comment: 'Bygget av scripts/lag-app-json.js — ikke rediger for hånd.',
  id: pakke.name,
  version: pakke.version,
  compatibility: '>=12.3.0',
  sdk: 3,
  platforms: ['local'],
  name: { no: 'Strømstyrer', en: 'Strømstyrer' },
  description: {
    no: 'Lavere strømregning, helt av seg selv',
    en: 'A lower power bill, all by itself',
  },
  tags: {
    no: ['strøm', 'strømpris', 'spotpris', 'nettleie', 'kapasitetstrinn', 'effekttariff', 'norgespris', 'strømstøtte', 'energistyring', 'varme', 'varmtvannsbereder', 'elbillading'],
    en: ['electricity', 'power price', 'spot price', 'grid tariff', 'capacity step', 'peak shaving', 'norgespris', 'energy management', 'heating', 'water heater', 'ev charging', 'norway'],
  },
  category: ['energy'],
  brandColor: '#1565C0',
  permissions: ['homey:manager:api', 'homey:manager:geolocation'],
  images: { small: '/assets/images/small.png', large: '/assets/images/large.png', xlarge: '/assets/images/xlarge.png' },
  author: { name: 'Sebastian Kristo' },
  source: 'https://github.com/SebastianKristo/ki-strom',
  bugs: { url: 'https://github.com/SebastianKristo/ki-strom/issues' },
  support: 'https://github.com/SebastianKristo/ki-strom/issues',
  api: {
    status: { method: 'GET', path: '/status' },
    priser: { method: 'GET', path: '/priser' },
    nettselskap: { method: 'GET', path: '/nettselskap' },
    enheter: { method: 'GET', path: '/enheter' },
    hentInnstillinger: { method: 'GET', path: '/innstillinger' },
    settInnstillinger: { method: 'PUT', path: '/innstillinger' },
    motor: { method: 'GET', path: '/motor' },
    hentMotorinnstillinger: { method: 'GET', path: '/motorinnstillinger' },
    settMotorinnstillinger: { method: 'PUT', path: '/motorinnstillinger' },
    termostater: { method: 'GET', path: '/termostater' },
    temperatursensorer: { method: 'GET', path: '/temperatursensorer' },
    romforslag: { method: 'GET', path: '/romforslag' },
    overstyr: { method: 'POST', path: '/overstyr' },
    fjernOverstyring: { method: 'POST', path: '/fjernoverstyring' },
    reserver: { method: 'POST', path: '/reserver' },
    pause: { method: 'POST', path: '/pause' },
    gjenoppta: { method: 'POST', path: '/gjenoppta' },
    lading: { method: 'POST', path: '/lading' },
    prisdag: { method: 'GET', path: '/prisdag' },
    frigi: { method: 'POST', path: '/frigi' },
    glem: { method: 'POST', path: '/glem' },
    hus: { method: 'GET', path: '/hus' },
    hentHusinnstillinger: { method: 'GET', path: '/husinnstillinger' },
    settHusinnstillinger: { method: 'PUT', path: '/husinnstillinger' },
    personkilder: { method: 'GET', path: '/personkilder' },
    brytere: { method: 'GET', path: '/brytere' },
    bortemodus: { method: 'POST', path: '/bortemodus' },
    hjemkomst: { method: 'POST', path: '/hjemkomst' },
    forleng: { method: 'POST', path: '/forleng' },
    helg: { method: 'POST', path: '/helg' },
    ferie: { method: 'POST', path: '/ferie' },
    bereder: { method: 'POST', path: '/bereder' },
    alleEnheter: { method: 'GET', path: '/alleenheter' },
    diagnose: { method: 'GET', path: '/diagnose' },
    laering: { method: 'GET', path: '/laering' },
  },
  capabilities: kapabiliteter,
  widgets: Object.fromEntries(fs.readdirSync(path.join(__dirname, '..', 'widgets')).map((id) => [id,
    { ...JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'widgets', id, 'widget.compose.json'), 'utf8')), id }])),
  drivers: [{
    id: 'stromkalkulator',
    name: { no: 'Strømkalkulator', en: 'Electricity calculator' },
    class: 'sensor',
    capabilities: ['measure_power', ...SENSORER.map((s) => s.id)],
    images: bilder('stromkalkulator'),
    pair: paring,
  }, {
    id: 'energimotor',
    name: { no: 'Energimotor', en: 'Energy engine' },
    class: 'other',
    capabilities: ['onoff', 'ki_skyggemodus', 'ki_bortemodus', 'ki_bereder_overstyr', 'measure_temperature', ...MOTOR_SENSORER.map((s) => s.id)],
    capabilitiesOptions: {
      onoff: { title: { no: 'Motoren er på', en: 'Engine on' } },
      measure_temperature: { title: { no: 'Utetemperatur', en: 'Outdoor temperature' } },
    },
    images: bilder('energimotor'),
    pair: paring,
  }],
  flow: {
    triggers: [
      {
        id: 'kapasitetsvarsel_paa',
        title: { no: 'Kapasitetsvarsel: nær neste trinn', en: 'Capacity warning: close to next step' },
        tokens: [
          { name: 'margin', type: 'number', title: { no: 'Margin (kW)', en: 'Margin (kW)' }, example: 0.4 },
          { name: 'neste_pris', type: 'number', title: { no: 'Neste trinn (kr/mnd)', en: 'Next step (kr/month)' }, example: 420 },
        ],
      },
      {
        id: 'kapasitetstrinn_endret',
        title: { no: 'Kapasitetstrinnet endret seg', en: 'Capacity step changed' },
        tokens: [
          { name: 'trinn', type: 'string', title: { no: 'Trinn', en: 'Step' }, example: '5-10 kW' },
          { name: 'pris', type: 'number', title: { no: 'Kr per måned', en: 'Kr per month' }, example: 420 },
        ],
      },
      {
        id: 'time_lukket',
        title: { no: 'En time er ferdig', en: 'An hour has ended' },
        tokens: [
          { name: 'kwh', type: 'number', title: { no: 'Forbruk (kWh)', en: 'Consumption (kWh)' }, example: 3.2 },
          { name: 'ny_topp', type: 'boolean', title: { no: 'Ny døgntopp', en: 'New daily peak' } },
        ],
      },
      {
        id: 'tariff_endret',
        title: { no: 'Tariffen skiftet (dag/natt)', en: 'Tariff changed (day/night)' },
        tokens: [{ name: 'tariff', type: 'string', title: { no: 'Tariff', en: 'Tariff' }, example: 'natt' }],
      },
      {
        id: 'pris_endret',
        title: { no: 'Strømprisen endret seg', en: 'Electricity price changed' },
        tokens: [
          { name: 'total', type: 'number', title: { no: 'Totalpris (kr/kWh)', en: 'Total price (kr/kWh)' }, example: 1.42 },
          { name: 'spot', type: 'number', title: { no: 'Spotpris inkl. mva', en: 'Spot incl. VAT' }, example: 1.1 },
        ],
      },
      {
        id: 'motor_status_endret',
        title: { no: 'Energimotorens status endret seg', en: 'Energy engine status changed' },
        tokens: [
          { name: 'status', type: 'string', title: { no: 'Status', en: 'Status' }, example: 'oransje' },
          { name: 'forklaring', type: 'string', title: { no: 'Forklaring', en: 'Explanation' }, example: 'Gang er senket' },
        ],
      },
      {
        id: 'rom_senket',
        title: { no: 'Et rom ble senket for å holde timen', en: 'A room was lowered to hold the hour' },
        tokens: [
          { name: 'rom', type: 'string', title: { no: 'Rom', en: 'Room' }, example: 'Gang' },
          { name: 'grader', type: 'number', title: { no: 'Grader', en: 'Degrees' }, example: 1.5 },
        ],
      },
      {
        id: 'alt_senket',
        title: { no: 'Alt er senket — timen ligger fortsatt over grensen', en: 'Everything is lowered — the hour is still above the limit' },
        hint: { no: 'Utløses høyst én gang per klokketime, når alle rom som kan senkes er senket og timen likevel ligger an til å gå over grensen. Bruk den til å slå av andre laster, som elbillader eller varmekabler ute.', en: 'Fires at most once per clock hour, when every room that can be lowered has been lowered and the hour is still heading above the limit. Use it to switch off other loads.' },
        tokens: [
          { name: 'forventet_kwh', type: 'number', title: { no: 'Timen ligger an til (kWh)', en: 'Hour heading for (kWh)' }, example: 6.4 },
          { name: 'grense_kwh', type: 'number', title: { no: 'Grense (kWh)', en: 'Limit (kWh)' }, example: 5 },
          { name: 'over_w', type: 'number', title: { no: 'Må ned (W)', en: 'Must drop (W)' }, example: 1400 },
        ],
      },
      {
        id: 'prisnivaa_endret',
        title: { no: 'Prisnivået endret seg', en: 'The price level changed' },
        hint: { no: 'Billig, normal eller dyr: timen målt mot døgnets snitt, med nettleie og strømstøtte regnet inn. Et døgn med under 10 øre forskjell er normalt hele veien.', en: 'Cheap, normal or expensive: the hour measured against the day average, including grid tariff and subsidy.' },
        tokens: [
          { name: 'nivaa', type: 'string', title: { no: 'Nivå', en: 'Level' }, example: 'billig' },
          { name: 'total', type: 'number', title: { no: 'Totalpris (kr/kWh)', en: 'Total price (kr/kWh)' }, example: 1.42 },
        ],
      },
      {
        id: 'bereder_utsatt',
        title: { no: 'Oppvarmingen av berederen ble utsatt av effektgrensen', en: 'Water heating was postponed by the power limit' },
        hint: { no: 'Utløses høyst én gang i timen, når berederen skulle startet, men timen er for trang.', en: 'Fires at most once an hour, when the heater should have started but the hour is too tight.' },
        tokens: [{ name: 'grunn', type: 'string', title: { no: 'Grunn', en: 'Reason' }, example: 'I vinduet, men timen er for trang akkurat nå.' }],
      },
      {
        id: 'reservasjon_klar',
        title: { no: 'En reservert last har fått plass', en: 'A reserved load has room' },
        hint: { no: 'Utløses én gang når en last du har reservert effekt til, får plass i timen. Start lasten her. Bruk navnet til å skille flere reservasjoner.', en: 'Fires once when a load you reserved power for fits in the hour. Start the load here. Use the name to tell reservations apart.' },
        tokens: [
          { name: 'navn', type: 'string', title: { no: 'Navn', en: 'Name' }, example: 'Tørketrommel' },
          { name: 'watt', type: 'number', title: { no: 'Effekt (W)', en: 'Power (W)' }, example: 2000 },
        ],
      },
      {
        id: 'bortemodus_endret',
        title: { no: 'Bortemodus ble slått av eller på', en: 'Away mode was turned on or off' },
        tokens: [{ name: 'borte', type: 'boolean', title: { no: 'Bortemodus er på', en: 'Away mode is on' } }],
      },
      { id: 'noen_kom_hjem', title: { no: 'Noen kom hjem til tomt hus', en: 'Someone came home to an empty house' } },
      {
        id: 'varsel',
        title: { no: 'Et varsel ble sendt', en: 'A notification was sent' },
        hint: { no: 'Utløses for hvert varsel appen sender: helg, ferie, hjemkomst, bereder, bortemodus, avvik i måledata og når styringen ikke virker (typen «styring_feiler», og «styring_virker» når den er tilbake). Bruk teksten til å sende push til en bestemt person eller lese den opp.', en: 'Fires for every notification the app sends, including when the control has stopped working (type "styring_feiler", and "styring_virker" when it is back). Use the text to send a push message or read it aloud.' },
        tokens: [
          { name: 'tekst', type: 'string', title: { no: 'Tekst', en: 'Text' }, example: 'Oppvarmingen til hjemkomst søndag kl. 13:00 har startet.' },
          { name: 'type', type: 'string', title: { no: 'Type', en: 'Type' }, example: 'forvarmer' },
        ],
      },
      {
        id: 'helg_sporsmaal',
        title: { no: 'Appen spør om dere skal bort i helgen', en: 'The app asks whether you are going away this weekend' },
        hint: { no: 'Svar med handlingskortet «Svar på helgespørsmålet».', en: 'Answer with the action card.' },
        tokens: [{ name: 'tekst', type: 'string', title: { no: 'Spørsmål', en: 'Question' }, example: 'Skal dere bort i helgen?' }],
      },
      { id: 'bereder_varm', title: { no: 'Varmtvannsberederen er varm', en: 'The water heater is hot' } },
      {
        id: 'bereder_ikke_klar',
        title: { no: 'Berederen ble ikke varm til fristen', en: 'The water heater was not hot by the deadline' },
        tokens: [{ name: 'grunn', type: 'string', title: { no: 'Grunn', en: 'Reason' }, example: 'Den varmer fortsatt.' }],
      },
    ],
    conditions: [
      { id: 'bortemodus_er_paa', title: { no: 'Bortemodus !{{er|er ikke}} på', en: 'Away mode !{{is|is not}} on' } },
      { id: 'alle_er_borte', title: { no: 'Alle !{{er|er ikke}} borte', en: 'Everyone !{{is|is not}} away' } },
      { id: 'tariff_er_dag', title: { no: 'Tariffen !{{er|er ikke}} dagtariff', en: 'Tariff !{{is|is not}} day tariff' } },
      { id: 'norgespris_aktiv', title: { no: 'Norgespris !{{er|er ikke}} aktiv', en: 'Norgespris !{{is|is not}} active' } },
      { id: 'kapasitetsvarsel', title: { no: 'Kapasitetsvarsel !{{er|er ikke}} på', en: 'Capacity warning !{{is|is not}} on' } },
      {
        id: 'prisnivaa_er',
        title: { no: 'Prisnivået !{{er|er ikke}} …', en: 'The price level !{{is|is not}} …' },
        titleFormatted: { no: 'Prisnivået !{{er|er ikke}} [[nivaa]]', en: 'The price level !{{is|is not}} [[nivaa]]' },
        args: [{ name: 'nivaa', type: 'dropdown', values: [['billig', 'billig', 'cheap'], ['normal', 'normalt', 'normal'], ['dyr', 'dyrt', 'expensive']].map(([id, no, en]) => ({ id, label: { no, en } })) }],
      },
      {
        id: 'totalpris_over',
        title: { no: 'Totalprisen !{{er|er ikke}} over …', en: 'Total price !{{is|is not}} above …' },
        titleFormatted: { no: 'Totalprisen !{{er|er ikke}} over [[grense]] kr/kWh', en: 'Total price !{{is|is not}} above [[grense]] kr/kWh' },
        args: [{ name: 'grense', type: 'number', min: 0, max: 20, step: 0.01, placeholder: { no: '1.50', en: '1.50' } }],
      },
      {
        id: 'motor_status_er',
        title: { no: 'Energimotorens status !{{er|er ikke}} …', en: 'Energy engine status !{{is|is not}} …' },
        titleFormatted: { no: 'Energimotorens status !{{er|er ikke}} [[status]]', en: 'Energy engine status !{{is|is not}} [[status]]' },
        args: [{ name: 'status', type: 'dropdown', values: statusvalg }],
      },
    ],
    actions: [
      {
        id: 'overstyr_rom',
        title: { no: 'Overstyr temperaturen i et rom', en: 'Override the temperature in a room' },
        titleFormatted: { no: 'Sett [[rom]] til [[temp]] °C i [[minutter]] minutter', en: 'Set [[rom]] to [[temp]] °C for [[minutter]] minutes' },
        args: [romArg,
          { name: 'temp', type: 'number', min: 5, max: 30, step: 0.5, placeholder: { no: '22', en: '22' } },
          { name: 'minutter', type: 'number', min: 5, max: 1440, step: 5, placeholder: { no: '120', en: '120' } }],
      },
      {
        id: 'fjern_overstyring',
        title: { no: 'Fjern overstyringen i et rom', en: 'Remove the override in a room' },
        titleFormatted: { no: 'Fjern overstyringen i [[rom]]', en: 'Remove the override in [[rom]]' },
        args: [romArg],
      },
      {
        id: 'hold_rom',
        title: { no: 'Hold et rom på en temperatur inntil videre', en: 'Hold a room at a temperature until further notice' },
        titleFormatted: { no: 'Hold [[rom]] på [[temp]] °C inntil videre', en: 'Hold [[rom]] at [[temp]] °C until further notice' },
        hint: { no: 'Programmet, lærte justeringer og bortemodus viker til du fjerner overstyringen. Må timen spares for kapasitetstrinnet, senkes rommet likevel.', en: 'The schedule, learned adjustments and away mode yield until you remove the override. The room is still lowered if the hour must be saved.' },
        args: [romArg,
          { name: 'temp', type: 'number', min: 5, max: 30, step: 0.5, placeholder: { no: '22', en: '22' } }],
      },
      {
        id: 'pause_rom',
        title: { no: 'Pause varmen i et rom', en: 'Pause the heating in a room' },
        titleFormatted: { no: 'Pause varmen i [[rom]] i [[minutter]] minutter', en: 'Pause the heating in [[rom]] for [[minutter]] minutes' },
        hint: { no: 'Rommet settes til frostsikring til tiden er ute eller du bruker «Gjenoppta varmen». For egne vindus- og dør-Flows.', en: 'The room is set to frost protection until the time is up or you use “Resume the heating”.' },
        args: [romArg, { name: 'minutter', type: 'number', min: 5, max: 1440, step: 5, placeholder: { no: '60', en: '60' } }],
      },
      {
        id: 'gjenoppta_rom',
        title: { no: 'Gjenoppta varmen i et rom', en: 'Resume the heating in a room' },
        titleFormatted: { no: 'Gjenoppta varmen i [[rom]]', en: 'Resume the heating in [[rom]]' },
        args: [romArg],
      },
      {
        id: 'lad_naa',
        title: { no: 'Lad elbilen nå', en: 'Charge the EV now' },
        titleFormatted: { no: 'Lad elbilen nå, i inntil [[timer]] timer', en: 'Charge the EV now, for up to [[timer]] hours' },
        hint: { no: 'Venter ikke på natt eller billige timer. Effektgrensen og batterigrensen gjelder fortsatt.', en: 'Does not wait for night or cheap hours. The power limit and battery limit still apply.' },
        args: [{ name: 'timer', type: 'number', min: 1, max: 24, step: 1, placeholder: { no: '12', en: '12' } }],
      },
      {
        id: 'lad_billigste',
        title: { no: 'Lad elbilen i de billigste timene', en: 'Charge the EV in the cheapest hours' },
        titleFormatted: { no: 'Lad elbilen i de [[antall]] billigste timene innen kl. [[tid]]', en: 'Charge the EV in the [[antall]] cheapest hours before [[tid]]' },
        hint: { no: 'Timene velges fra nå og fram til klokkeslettet, og velges på nytt når morgendagens priser kommer. Trekkes bilen ut, avsluttes det.', en: 'Hours are picked from now until the time, and re-picked when tomorrow’s prices arrive.' },
        args: [{ name: 'antall', type: 'number', min: 1, max: 24, step: 1, placeholder: { no: '4', en: '4' } }, { name: 'tid', type: 'time', placeholder: { no: '07:00', en: '07:00' } }],
      },
      {
        id: 'lad_pause_til',
        title: { no: 'Pause elbilladingen til et klokkeslett', en: 'Pause EV charging until a time' },
        titleFormatted: { no: 'Pause elbilladingen til kl. [[tid]]', en: 'Pause EV charging until [[tid]]' },
        args: [{ name: 'tid', type: 'time', placeholder: { no: '22:00', en: '22:00' } }],
      },
      {
        id: 'lad_vanlig',
        title: { no: 'Elbilladingen tilbake til vanlig automatikk', en: 'EV charging back to normal automation' },
      },
      {
        id: 'reserver_effekt',
        title: { no: 'Reserver effekt til en last', en: 'Reserve power for a load' },
        titleFormatted: { no: 'Reserver [[watt]] W til [[navn]] i [[minutter]] minutter', en: 'Reserve [[watt]] W for [[navn]] for [[minutter]] minutes' },
        hint: { no: 'Varmen viker så lasten får plass i timen. Når det er plass, utløses «En reservert last har fått plass» — start lasten der. Appen slår aldri lasten av.', en: 'Heating yields so the load fits in the hour. When there is room, “A reserved load has room” fires — start the load there. The app never switches the load off.' },
        args: [
          { name: 'watt', type: 'number', min: 100, max: 25000, step: 100, placeholder: { no: '2000', en: '2000' } },
          { name: 'navn', type: 'text', placeholder: { no: 'Tørketrommel', en: 'Tumble dryer' } },
          { name: 'minutter', type: 'number', min: 5, max: 1440, step: 5, placeholder: { no: '90', en: '90' } }],
      },
      {
        id: 'frigi_reservasjon',
        title: { no: 'Frigi en reservasjon', en: 'Release a reservation' },
        titleFormatted: { no: 'Frigi reservasjonen til [[navn]]', en: 'Release the reservation for [[navn]]' },
        args: [{ name: 'navn', type: 'text', placeholder: { no: 'Tørketrommel', en: 'Tumble dryer' } }],
      },
      {
        id: 'sett_skyggemodus',
        title: { no: 'Slå skyggemodus av eller på', en: 'Turn shadow mode on or off' },
        titleFormatted: { no: 'Slå skyggemodus [[modus]]', en: 'Turn shadow mode [[modus]]' },
        args: [{ name: 'modus', type: 'dropdown', values: paaAv }],
      },
      {
        id: 'sett_bortemodus',
        title: { no: 'Slå bortemodus av eller på', en: 'Turn away mode on or off' },
        titleFormatted: { no: 'Slå bortemodus [[modus]]', en: 'Turn away mode [[modus]]' },
        args: [{ name: 'modus', type: 'dropdown', values: paaAv }],
      },
      {
        id: 'sett_hjemkomst',
        title: { no: 'Vi kommer hjem klokka …', en: 'We will be home at …' },
        titleFormatted: { no: 'Vi kommer hjem kl. [[tid]]', en: 'We will be home at [[tid]]' },
        args: [{ name: 'tid', type: 'time', placeholder: { no: '17:00', en: '17:00' } }],
      },
      { id: 'forleng_borte', title: { no: 'Vi blir borte lenger (hopp over fast hjemkomst)', en: 'We are staying away longer' } },
      {
        id: 'svar_helg',
        title: { no: 'Svar på helgespørsmålet', en: 'Answer the weekend question' },
        titleFormatted: { no: 'I helgen: [[svar]]', en: 'This weekend: [[svar]]' },
        args: [{ name: 'svar', type: 'dropdown', values: [{ id: 'bort', label: { no: 'vi drar bort', en: 'we are going away' } }, { id: 'hjemme', label: { no: 'vi blir hjemme', en: 'we are staying home' } }] }],
      },
      {
        id: 'sett_ferie',
        title: { no: 'Vi drar på ferie og kommer hjem …', en: 'We are going on holiday and return …' },
        titleFormatted: { no: 'Ferie til [[dato]] kl. [[tid]]', en: 'Holiday until [[dato]] at [[tid]]' },
        args: [{ name: 'dato', type: 'date', placeholder: { no: '24-12-2026', en: '24-12-2026' } }, { name: 'tid', type: 'time', placeholder: { no: '13:00', en: '13:00' } }],
      },
      { id: 'ferie_uten_dato', title: { no: 'Vi drar på ferie (uten hjemkomstdato)', en: 'We are going on holiday (no return date)' } },
      {
        id: 'bereder_boost',
        title: { no: 'Varm opp berederen nå', en: 'Boost the water heater' },
        titleFormatted: { no: 'Varm opp berederen i [[minutter]] minutter', en: 'Boost the water heater for [[minutter]] minutes' },
        args: [{ name: 'minutter', type: 'number', min: 10, max: 300, step: 10, placeholder: { no: '60', en: '60' } }],
      },
      {
        id: 'sett_ladeautomatikk',
        title: { no: 'Slå automatisk elbillading av eller på', en: 'Turn automatic EV charging on or off' },
        titleFormatted: { no: 'Slå automatisk elbillading [[modus]]', en: 'Turn automatic EV charging [[modus]]' },
        args: [{ name: 'modus', type: 'dropdown', values: paaAv }],
      },
      {
        id: 'bereder_paa_timer',
        title: { no: 'Overstyr berederen: stå på i … timer', en: 'Override the water heater: stay on for … hours' },
        titleFormatted: { no: 'La berederen stå på i [[timer]] timer', en: 'Keep the water heater on for [[timer]] hours' },
        hint: { no: 'Releet står på uansett pris, effekt og bortemodus, og berederens egen termostat styrer. Etterpå tar automatikken over igjen.', en: 'The relay stays on regardless of price, capacity and away mode. Afterwards the automation takes over again.' },
        args: [{ name: 'timer', type: 'number', min: 1, max: 48, step: 1, placeholder: { no: '10', en: '10' } }],
      },
      {
        id: 'bereder_paa_til',
        title: { no: 'Overstyr berederen: stå på til klokka …', en: 'Override the water heater: stay on until …' },
        titleFormatted: { no: 'La berederen stå på til kl. [[tid]]', en: 'Keep the water heater on until [[tid]]' },
        hint: { no: 'Neste gang klokka er det valgte tidspunktet. Releet står på uansett pris, effekt og bortemodus.', en: 'The next time the clock shows the chosen time. The relay stays on regardless of price, capacity and away mode.' },
        args: [{ name: 'tid', type: 'time', placeholder: { no: '06:00', en: '06:00' } }],
      },
      { id: 'bereder_avbryt', title: { no: 'Avbryt overstyringen av berederen', en: 'Cancel the water heater override' } },
      { id: 'bereder_tving', title: { no: 'Kjør en full oppvarming av berederen', en: 'Run a full water heater cycle' } },
    ],
  },
};

fs.writeFileSync(path.join(__dirname, '..', 'app.json'), `${JSON.stringify(app, null, 2)}\n`);
console.log(`app.json: ${SENSORER.length} + ${MOTOR_SENSORER.length} sensorer, ${app.flow.triggers.length} utløsere, ${app.flow.conditions.length} betingelser, ${app.flow.actions.length} handlinger`);
