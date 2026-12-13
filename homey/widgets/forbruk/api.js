'use strict';

/** Forbruks-widgeten: hva som trekker strøm akkurat nå — rom for rom, bereder, bil og resten av huset. */
module.exports = {
  async forbruk({ homey }) {
    const k = homey.app.status();
    const m = homey.app.motor.bilde;
    const h = homey.app.hus.bilde;
    const poster = [];
    if (m) for (const p of m.soner) if (Number.isFinite(p.effekt_w)) poster.push({ navn: p.navn, w: Math.max(0, Math.round(p.effekt_w)), type: 'varme' });
    if (h && h.bereder && Number.isFinite(h.bereder.effekt_w)) poster.push({ navn: 'Bereder', w: Math.max(0, Math.round(h.bereder.effekt_w)), type: 'bereder' });
    if (h && h.lading && Number.isFinite(h.lading.maalt_kw)) poster.push({ navn: 'Elbil', w: Math.max(0, Math.round(h.lading.maalt_kw * 1000)), type: 'bil' });
    const total = Number.isFinite(k.effekt_w) ? Math.round(k.effekt_w) : null;
    const sum = poster.reduce((s, p) => s + p.w, 0);
    if (total !== null) poster.push({ navn: 'Resten av huset', w: Math.max(0, total - sum), type: 'ovrig' });
    poster.sort((a, b) => b.w - a.w);
    return { total_w: total, poster };
  },
};
