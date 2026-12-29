// Draws the share card for /sandstone, from the served Garamond:
//   npx tsx scripts/sandstone-card.ts      → static/og-sandstone.png (1200×630)
import { chromium } from 'playwright-core';
import { readFile } from 'node:fs/promises';
import { ruin } from '../src/routes/sandstone/ruin.ts';

const dir = 'static/sandstone/garamond';
const { chars } = JSON.parse(await readFile(`${dir}/manifest.json`, 'utf8')) as { chars: Record<string, number[]> };
let css = await readFile(`${dir}/sandstone.css`, 'utf8');
for (const [, file] of css.matchAll(/url\('\.\/([^']+)'\)/g))
	css = css.replace(`./${file}`, `data:font/woff2;base64,${(await readFile(`${dir}/${file}`)).toString('base64')}`);

const POEM = `Look on my Works, ye Mighty, and despair!
Nothing beside remains. Round the decay
Of that colossal Wreck, boundless and bare
The lone and level sands stretch far away.`;
const wear = ruin(0.5);
const count = [...POEM].filter((c) => /\S/.test(c)).length;
let i = 0;
const poem = [...POEM].map((c) => (/\S/.test(c) ? String.fromCodePoint(chars[c][Math.floor(wear(i++, count) * (chars[c].length - 1))]) : c)).join('');

const browser = await chromium.launch({ channel: 'chrome' });
const page = await browser.newPage({ viewport: { width: 1200, height: 630 } });
await page.setContent(`<link rel="stylesheet" href="https://fonts.googleapis.com/css2?family=Inter+Tight:wght@800&display=block"><style>${css}
	body { margin: 0; height: 630px; box-sizing: border-box; padding: 64px 80px; background: #ffffff; color: #0f0f0e; }
	h1 { margin: 0 0 0 -8px; font: 800 178px/1 'Inter Tight'; letter-spacing: -0.035em; }
	p { margin: 44px 0 0; font: 55px/1.3 'Garamond Sandstone'; white-space: pre; }
</style><h1>Sandstone</h1><p>${poem}</p>`);
await page.evaluate(() => document.fonts.ready);
await page.waitForTimeout(500);
await page.screenshot({ path: 'static/og-sandstone.png' });
await browser.close();
console.log('static/og-sandstone.png');
