'use strict';

/** Effektmåler-widgeten: hva huset trekker nå mot det timen tåler, og timen som går. */
module.exports = {
  async effektmaaler({ homey }) {
    const k = homey.app.status();
    const m = homey.app.motor.bilde;
    const h = homey.app.hus.bilde;
    const b = m && m.budsjett;
    // En bereder med effektmåling er ikke med i «øvrig»: den vises for seg, så delene går opp.
    const berederW = h && h.bereder ? h.bereder.effekt_w : null;
    return {
      status: m ? m.status : 'av',
      forklaring: m ? m.forklaring : 'Motoren har ikke regnet ennå.',
      effekt_kw: Number.isFinite(k.effekt_w) ? k.effekt_w / 1000 : null,
      tillatt_kw: b ? b.tillatt_kw : null,
      time: b ? { brukt: b.forbrukt, forventet: m.forventet_time_kwh, grense: b.grense, minutter_igjen: b.minutter_igjen } : null,
      varme_kw: m ? m.styrt_w / 1000 : null,
      bereder_kw: Number.isFinite(berederW) ? Math.max(0, berederW) / 1000 : null,
      ovrig_kw: m ? m.uregulert_kw : null,
      bil_kw: m && Number.isFinite(m.lading_kw) ? m.lading_kw : null,
    };
  },
};
