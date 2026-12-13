'use strict';

const NAVN = { naa: 'Lader nå', pause: 'Pauset', billigst: 'Billigste timer' };

/** Elbil-widgeten: lader bilen, hvor fullt er batteriet, og hvorfor. */
module.exports = {
  async elbil({ homey }) {
    const h = homey.app.hus.bilde;
    const l = h && h.lading;
    const i = homey.app.hus.innstillinger().lading || {};
    if (!l || l.handling === 'ingen') return { satt_opp: false };
    return {
      satt_opp: true,
      lader: ['start', 'hold', 'endre'].includes(l.handling),
      handling: l.handling,
      forklaring: l.forklaring,
      kw: l.maalt_kw ?? l.kw ?? 0,
      soc: l.soc,
      min_soc: l.min_soc || 0,
      stopp_ved: Number(i.stoppVed) || 80,
      forrang: Boolean(l.forrang),
      modus: l.modus ? { navn: NAVN[l.modus.type] || l.modus.type, til: Date.parse(l.modus.til), timer: (l.modus.timer || []).map((t) => Date.parse(t)) } : null,
    };
  },
};
