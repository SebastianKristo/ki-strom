'use strict';

/**
 * Prisnivå: er strømmen billig, normal eller dyr akkurat nå, målt mot resten av døgnet?
 *
 * Det som sammenlignes er det én kWh til faktisk koster (kraft etter strømstøtte eller
 * Norgespris, pluss energiledd). En time er billig når den ligger minst 15 % under døgnets
 * snitt og dyr når den ligger minst 15 % over. Er døgnet flatt (under 10 øre mellom billigste
 * og dyreste time), er alt normalt — da er det ingenting å flytte forbruk etter.
 */
const NIVAAER = ['billig', 'normal', 'dyr'];
const FLATT_KR = 0.10;
const ANDEL = 0.15;

/**
 * @param {number[]} dognpriser prisene for døgnets timer (kr/kWh)
 * @param {number|null} pris prisen som skal vurderes
 * @returns {'billig'|'normal'|'dyr'|null} null når prisene mangler
 */
function prisnivaa(dognpriser, pris) {
  const p = (dognpriser || []).filter((v) => Number.isFinite(v));
  if (p.length < 12 || !Number.isFinite(pris)) return null;
  const snitt = p.reduce((s, v) => s + v, 0) / p.length;
  if (Math.max(...p) - Math.min(...p) < FLATT_KR) return 'normal';
  const slakk = Math.abs(snitt) * ANDEL;
  if (pris <= snitt - slakk) return 'billig';
  if (pris >= snitt + slakk) return 'dyr';
  return 'normal';
}

module.exports = { prisnivaa, NIVAAER };
