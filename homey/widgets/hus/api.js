'use strict';

/** Hus-widgeten: hvem som er hjemme, modus, og hvordan det står til med varme, vann og bil. */
module.exports = {
  async hus({ homey }) {
    const m = homey.app.motor.bilde;
    const h = homey.app.hus.bilde;
    const k = homey.app.status();
    // Samme pris som i strømpris- og oversikt-widgeten: det én kWh til koster denne timen
    // (uten fastleddet). Uten spotpris for timen brukes prisen appen regner nå.
    const naa = Date.now();
    const denne = homey.app.prisdag(naa).idag.find((x) => x.start <= naa && naa < x.start + 3600000);
    const prisNaa = denne && denne.pris !== null ? denne.pris : (k.pris.strompris ?? null);
    const temp = m ? m.soner.map((p) => p.temp).filter((t) => Number.isFinite(t)) : [];
    return {
      modus: h ? h.modus : null,
      hjemkomst: h ? h.hjemkomst_kl : null,
      personer: h ? h.personer.map((p) => ({ navn: p.navn, hjemme: p.hjemme })) : [],
      ute: m ? m.ute : null,
      inne: temp.length ? temp.reduce((s, t) => s + t, 0) / temp.length : null,
      status: m ? m.status : 'av',
      senket: m ? m.soner.filter((p) => p.handling === 'senket').length : 0,
      rom: m ? m.soner.length : 0,
      bereder: h && h.bereder ? h.bereder.status : null,
      elbil: h && h.lading && h.lading.handling !== 'ingen' ? { lader: ['start', 'hold', 'endre'].includes(h.lading.handling), soc: h.lading.soc } : null,
      pris: prisNaa, nivaa: k.pris.nivaa || null,
    };
  },
};
