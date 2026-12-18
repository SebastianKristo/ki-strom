'use strict';

/** Strømpris-widgeten: det én kWh koster time for time i dag og i morgen, med prisnivå. */
module.exports = {
  async strompris({ homey }) {
    const naa = Date.now();
    const p = homey.app.prisdag(naa);
    const k = homey.app.status();
    const ut = (liste) => liste.map((x) => ({ start: x.start, pris: x.pris, nivaa: x.nivaa }));
    const denne = p.idag.find((x) => x.start <= naa && naa < x.start + 3600000);
    // Samme pris som stolpene, og som i huset- og oversikt-widgeten: det én kWh til koster nå
    // (uten fastleddet, som følger toppene). Uten spotpris for timen brukes prisen appen regner nå.
    const prisNaa = denne && denne.pris !== null ? denne.pris : (k.pris.strompris ?? null);
    return { naa, nivaa: p.nivaa, total: prisNaa, tariff: k.nettleie.tariff, idag: ut(p.idag), imorgen: ut(p.imorgen) };
  },
};
