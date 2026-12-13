'use strict';

/**
 * Forhåndsvisningene av widgetene, tegnet som forenklede former uten tekst og med gjennomsiktig
 * bakgrunn, slik Homeys retningslinjer krever (ikke skjermbilder). Én tegning per widget, i lyst og mørkt.
 */
const GUL = '#F9A825';
const BLAA = '#1E88E5';
const GRONN = '#35C98A';
const ROD = '#E5533D';

const pille = (x, y, b, h, farge, opasitet = 1) => `<rect x="${x}" y="${y}" width="${b}" height="${h}" rx="${h / 2}" fill="${farge}" opacity="${opasitet}"/>`;
const flis = (x, y, b, h, farge, r = 36) => `<rect x="${x}" y="${y}" width="${b}" height="${h}" rx="${r}" fill="${farge}"/>`;
const bue = (cx, cy, r, fra, til) => {
  const p = (g) => [cx + r * Math.cos((g * Math.PI) / 180), cy + r * Math.sin((g * Math.PI) / 180)];
  const [x1, y1] = p(fra);
  const [x2, y2] = p(til);
  return `M${x1.toFixed(1)} ${y1.toFixed(1)}A${r} ${r} 0 ${til - fra > 180 ? 1 : 0} 1 ${x2.toFixed(1)} ${y2.toFixed(1)}`;
};

const tegninger = {
  oversikt: (f) => [0, 1, 2].map((n) => flis(72 + n * 304, 250, 272, 200, f.flate) + pille(112 + n * 304, 300, 150, 44, f.sterk) + pille(112 + n * 304, 372, 96, 26, f.svak)).join('')
    + [0, 1, 2].map((n) => `<circle cx="104" cy="${556 + n * 96}" r="22" fill="${[GRONN, GUL, BLAA][n]}"/>` + pille(156, 538 + n * 96, [420, 330, 380][n], 36, f.sterk) + pille(800, 538 + n * 96, 150, 36, f.svak)).join(''),

  strompris: (f) => pille(72, 250, 300, 56, f.sterk) + pille(72, 330, 190, 28, f.svak)
    + [52, 44, 38, 34, 36, 48, 70, 92, 100, 84, 66, 54, 46, 42, 50, 62, 80, 96, 90, 74, 60, 52, 46, 40].map((h, n) => {
      const hoyde = h * 3.4;
      const farge = h >= 80 ? GUL : h <= 44 ? GRONN : f.svak;
      return `<rect x="${72 + n * 37}" y="${790 - hoyde}" width="26" height="${hoyde}" rx="8" fill="${farge}"/>`;
    }).join('') + `<rect x="${72 + 9 * 37 - 5}" y="420" width="36" height="380" rx="10" fill="none" stroke="${f.sterk}" stroke-width="5"/>`,

  effekt: (f) => pille(72, 250, 260, 56, f.sterk)
    + `<path d="M72 420H952" stroke="${ROD}" stroke-width="8" stroke-dasharray="26 20" stroke-linecap="round"/>`
    + `<path d="M72 700C150 700 170 560 250 560S350 640 430 620S520 470 610 470S720 600 800 580S900 520 952 500V790H72Z" fill="${BLAA}" opacity=".22"/>`
    + `<path d="M72 700C150 700 170 560 250 560S350 640 430 620S520 470 610 470S720 600 800 580S900 520 952 500" fill="none" stroke="${BLAA}" stroke-width="14" stroke-linecap="round"/>`
    + `<circle cx="952" cy="500" r="22" fill="${BLAA}"/>`,

  aktivitet: (f) => `<path d="M124 270V770" stroke="${f.flate}" stroke-width="10" stroke-linecap="round"/>`
    + [0, 1, 2, 3].map((n) => `<circle cx="124" cy="${300 + n * 146}" r="28" fill="${[GRONN, GUL, BLAA, GRONN][n]}"/>` + pille(196, 272 + n * 146, [520, 610, 440, 560][n], 40, f.sterk) + pille(196, 330 + n * 146, [300, 240, 330, 210][n], 26, f.svak)).join(''),

  effektmaaler: (f) => `<path d="${bue(512, 560, 270, 180, 360)}" fill="none" stroke="${f.flate}" stroke-width="56" stroke-linecap="round"/>`
    + `<path d="${bue(512, 560, 270, 180, 312)}" fill="none" stroke="${GUL}" stroke-width="56" stroke-linecap="round"/>`
    + pille(402, 440, 220, 70, f.sterk) + pille(432, 534, 160, 28, f.svak)
    + pille(72, 660, 880, 30, f.flate) + pille(72, 660, 620, 30, BLAA)
    + [0, 1, 2].map((n) => pille(132 + n * 300, 740, 160, 40, f.sterk) + pille(162 + n * 300, 800, 100, 24, f.svak)).join(''),

  elbil: (f) => `<rect x="182" y="360" width="600" height="300" rx="56" fill="none" stroke="${f.sterk}" stroke-width="28"/>`
    + `<rect x="802" y="450" width="44" height="120" rx="18" fill="${f.sterk}"/>`
    + `<rect x="222" y="400" width="370" height="220" rx="28" fill="${GRONN}"/>`
    + `<path d="M520 420L436 526H500L476 610L566 496H500Z" fill="${f.motsatt}"/>`
    + pille(302, 720, 420, 36, f.svak),

  rom: (f) => [0, 1, 2, 3, 4, 5].map((n) => {
    const x = 72 + (n % 2) * 452;
    const y = 250 + Math.floor(n / 2) * 180;
    return flis(x, y, 428, 156, f.flate) + `<circle cx="${x + 58}" cy="${y + 78}" r="24" fill="${[GRONN, GUL, GRONN, BLAA, GRONN, GUL][n]}"/>`
      + pille(x + 108, y + 44, [190, 150, 180, 170, 140, 190][n], 34, f.sterk) + pille(x + 108, y + 96, 120, 24, f.svak) + pille(x + 320, y + 58, 76, 40, f.sterk);
  }).join(''),

  forbruk: (f) => pille(72, 250, 280, 56, f.sterk) + pille(72, 330, 180, 28, f.svak)
    + [58, 72, 64, 90, 76, 52, 84].map((h, n) => `<rect x="${92 + n * 124}" y="${790 - h * 3.8}" width="84" height="${h * 3.8}" rx="20" fill="${n === 6 ? BLAA : f.svak}"/>`).join(''),

  energi: (f) => `<path d="${bue(330, 512, 190, -90, 80)}" fill="none" stroke="${GUL}" stroke-width="72"/>`
    + `<path d="${bue(330, 512, 190, 88, 200)}" fill="none" stroke="${BLAA}" stroke-width="72"/>`
    + `<path d="${bue(330, 512, 190, 208, 262)}" fill="none" stroke="${GRONN}" stroke-width="72"/>`
    + pille(270, 490, 120, 44, f.sterk)
    + [GUL, BLAA, GRONN].map((farge, n) => `<circle cx="640" cy="${402 + n * 110}" r="24" fill="${farge}"/>` + pille(688, 384 + n * 110, [240, 190, 220][n], 36, f.sterk)).join(''),

  hus: (f) => `<path d="M512 250L900 520H820V774H204V520H124Z" fill="${f.flate}" stroke="${f.sterk}" stroke-width="24" stroke-linejoin="round"/>`
    + [0, 1, 2].map((n) => flis(264 + n * 172, 540, 148, 180, f.motsatt, 24) + `<circle cx="${338 + n * 172}" cy="596" r="24" fill="${[GRONN, GUL, BLAA][n]}"/>` + pille(298 + n * 172, 648, 80, 22, f.sterk) + pille(308 + n * 172, 684, 60, 16, f.svak)).join('')
    + `<path d="M532 350L462 440H512L492 500L566 406H516Z" fill="${GUL}"/>`,
};

const FARGER = {
  light: { sterk: '#2B2F36', svak: '#A9AFB8', flate: '#E3E6EA', motsatt: '#FFFFFF' },
  dark: { sterk: '#F2F3F5', svak: '#7C838D', flate: '#3A3F47', motsatt: '#1F2227' },
};

const svg = (id, tema) => `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 1024 1024">${tegninger[id](FARGER[tema])}</svg>`;

module.exports = { svg, widgeter: Object.keys(tegninger) };
