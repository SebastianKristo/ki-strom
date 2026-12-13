'use strict';

/** Rom-widgeten: hvert rom appen styrer, med temperatur, settpunkt og hva som skjer. */
module.exports = {
  async rom({ homey }) {
    const m = homey.app.motor.bilde;
    return {
      skygge: Boolean(m && m.skygge),
      rom: m ? m.soner.map((p) => ({
        navn: p.navn, temp: p.temp, settpunkt: p.settpunkt ?? p.settpunkt_naa, handling: p.handling,
        forklaring: p.forklaring, varmer: Number.isFinite(p.effekt_w) ? p.effekt_w > 50 : null,
      })) : [],
    };
  },
};
