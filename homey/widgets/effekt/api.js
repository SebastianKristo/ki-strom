'use strict';

/** Effekttariff-widgeten: timen som går, kapasitetstrinnet og månedens topper. */
module.exports = {
  async effekt({ homey }) {
    const k = homey.app.status();
    const m = homey.app.motor.bilde;
    const n = k.nettleie;
    return {
      status: m ? m.status : 'av',
      time: m && m.budsjett
        ? { brukt: m.budsjett.forbrukt, forventet: m.forventet_time_kwh, grense: m.budsjett.grense, grunn: m.budsjett.grense_grunn || null }
        : { brukt: k.time ? k.time.kwh : null, forventet: null, grense: null, grunn: null },
      effekt_w: k.effekt_w ?? null,
      trinn: n.kapasitetstrinn, kr: n.kapasitetsledd, snitt: n.snitt_topp_kw,
      margin: n.margin_kw, neste_kr: n.neste_trinn_pris, varsel: Boolean(n.kapasitetsvarsel),
      topper: n.topper || [],
      reservasjoner: (m && m.reservasjoner) || [],
    };
  },
};
