'use strict';

/** Energi-widgeten: forbruk og kostnad dag for dag de siste to ukene, og måneden så langt. */
module.exports = {
  async energi({ homey }) {
    const k = homey.app.status();
    return {
      dager: (homey.app.dagslogg || []).slice(-14),
      idag: k.idag,
      maaned: { kwh: k.maaned.kwh, kr: k.maaned.kostnad_kr, estimert: k.maaned.estimert_kr },
      forrige: k.forrige_maaned ? { kwh: k.forrige_maaned.kwh, kr: k.forrige_maaned.kostnad_kr ?? null } : null,
    };
  },
};
