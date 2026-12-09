'use strict';

const Homey = require('homey');
const { MOTOR_SENSORER } = require('../../lib/sensorer');

module.exports = class EnergimotorDevice extends Homey.Device {
  async onInit() {
    for (const id of ['onoff', 'ki_skyggemodus', 'ki_bortemodus', 'ki_bereder_overstyr', 'measure_temperature', ...MOTOR_SENSORER.map((s) => s.id)]) {
      if (!this.hasCapability(id)) await this.addCapability(id).catch(this.error);
    }
    const kobling = this.homey.app.motor;
    this.registerCapabilityListener('onoff', async (verdi) => { kobling.settInnstillinger({ aktiv: Boolean(verdi) }); });
    this.registerCapabilityListener('ki_skyggemodus', async (verdi) => { kobling.settInnstillinger({ skygge: Boolean(verdi) }); });
    this.registerCapabilityListener('ki_bortemodus', async (verdi) => { this.homey.app.hus.settBorte(Boolean(verdi)); });
    this.registerCapabilityListener('ki_bereder_overstyr', async (verdi) => {
      const hus = this.homey.app.hus;
      if (verdi === 'annet') return;
      if (!hus.bereder.konfigurert()) throw new Error('Velg berederens relé i innstillingene først.');
      if (verdi === 'av') hus.berederHandling('avbryt');
      else if (verdi === 'kl6') hus.berederHandling('paa', { til: '06:00' });
      else hus.berederHandling('paa', { timer: Number(verdi.slice(1)) });
      this.overstyrValg = verdi === 'av' ? null : verdi;
      await this.homey.app.regnNaa();
    });
    if (kobling.bilde) await this.oppdater(kobling.bilde);
  }

  async oppdater(bilde) {
    const sett = async (id, verdi) => {
      const v = verdi === undefined ? null : verdi;
      if (this.hasCapability(id) && this.getCapabilityValue(id) !== v) await this.setCapabilityValue(id, v).catch(this.error);
    };
    await sett('onoff', bilde.aktiv);
    await sett('ki_skyggemodus', bilde.skygge);
    await sett('ki_bortemodus', Boolean(bilde.hus && bilde.hus.borte));
    // Velgeren viser valget som ble gjort her; er overstyringen satt et annet sted, står det «Overstyrt».
    const overstyrt = Boolean(bilde.hus && bilde.hus.bereder && bilde.hus.bereder.overstyrt_til);
    if (!overstyrt) this.overstyrValg = null;
    await sett('ki_bereder_overstyr', overstyrt ? (this.overstyrValg || 'annet') : 'av');
    await sett('measure_temperature', bilde.ute);
    for (const s of MOTOR_SENSORER) await sett(s.id, s.hent(bilde));
  }
};
