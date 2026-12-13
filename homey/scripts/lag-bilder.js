'use strict';

/**
 * Tegner butikkbildene (assets/images) fra scripts/bilder/butikk.svg, en PNG av logoen, og
 * forhåndsvisningene av widgetene (scripts/bilder/widgeter.js: former uten tekst, gjennomsiktig bakgrunn).
 * Trenger Playwright med Chromium: `node scripts/lag-bilder.js`. Kjøres bare når bildene endres.
 */
const fs = require('fs');
const path = require('path');
const { chromium } = require('playwright');

const { svg: widgetSvg, widgeter } = require('./bilder/widgeter');

const rot = path.join(__dirname, '..');

(async () => {
  const nettleser = await chromium.launch();
  const tegn = async (svgfil, ut, bredde, hoyde) => {
    const side = await nettleser.newPage({ viewport: { width: bredde, height: hoyde } });
    const svg = svgfil.startsWith('<svg') ? svgfil : fs.readFileSync(svgfil, 'utf8');
    await side.setContent(`<style>html,body{margin:0;background:transparent}svg{display:block;width:${bredde}px;height:${hoyde}px}</style>${svg}`);
    await side.screenshot({ path: ut, omitBackground: true });
    await side.close();
  };
  const butikk = path.join(__dirname, 'bilder', 'butikk.svg');
  await tegn(butikk, path.join(rot, 'assets', 'images', 'small.png'), 250, 175);
  await tegn(butikk, path.join(rot, 'assets', 'images', 'large.png'), 500, 350);
  await tegn(butikk, path.join(rot, 'assets', 'images', 'xlarge.png'), 1000, 700);
  await tegn(path.join(rot, 'assets', 'logo.svg'), path.join(rot, 'assets', 'logo.png'), 512, 512);
  for (const id of widgeter) {
    for (const tema of ['light', 'dark']) await tegn(widgetSvg(id, tema), path.join(rot, 'widgets', id, `preview-${tema}.png`), 1024, 1024);
  }
  await nettleser.close();
})();
