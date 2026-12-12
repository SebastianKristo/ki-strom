'use strict';

/** Aktivitets-widgeten: hva appen gjør akkurat nå, og de siste hendelsene fra motoren. */
module.exports = {
  async aktivitet({ homey }) {
    const m = homey.app.motor.bilde;
    const h = homey.app.hus.bilde;
    const naa = [];
    if (m) {
      for (const p of m.soner) {
        if (['senket', 'lufting', 'pause'].includes(p.handling)) naa.push(`${p.navn}: ${p.forklaring}`);
        else if (/^(Holdes|Manuell overstyring)/.test(p.grunn || '')) naa.push(`${p.navn}: ${p.grunn}`);
      }
      for (const r of m.reservasjoner || []) naa.push(`${r.navn}: ${r.klar ? 'har plass' : 'venter på plass'} (${r.watt} W)`);
    }
    if (h && h.bereder) naa.push(`Bereder: ${h.bereder.status}`);
    if (h && h.lading && h.lading.handling !== 'ingen') naa.push(`Elbil: ${h.lading.forklaring}`);
    return {
      status: m ? m.status : 'av',
      forklaring: m ? m.forklaring : 'Motoren har ikke regnet ennå.',
      naa,
      logg: m ? m.logg.map((l) => ({ tid: Date.parse(l.tid), tekst: l.tekst })) : [],
    };
  },
};
