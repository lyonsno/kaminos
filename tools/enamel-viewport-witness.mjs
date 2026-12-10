// Exercise the public comparison at a fixed pose with real clicks and display pixels.
// node tools/enamel-viewport-witness.mjs <workbench-url> <output-directory>
// Set KAMINOS_CHROME and KAMINOS_PLAYWRIGHT to an independent executable and Playwright module.
import assert from 'node:assert/strict';
import {mkdir, mkdtemp, rm, writeFile} from 'node:fs/promises';
import {join, resolve} from 'node:path';
import {tmpdir} from 'node:os';
import {fluidBrowserLaunch} from './finger-fluid-browser-launch.mjs';
import {decodePng} from './poly-witness.mjs';
import {comparisonCrops} from '../src/viewport-comparison.mjs';

const [url, output] = process.argv.slice(2);
if (!url || !output) throw Error('Supply a coating-field-live Workbench URL and output directory');
const directory = resolve(output);
await mkdir(directory, {recursive:true});
const modes = ['learned', 'teacher', 'curved'];
const report = {url, phase:'start', frames:{}, picks:[], browserErrors:[]};
let browser, profile;

function difference(a, b, crop) {
  assert.equal(a.width, b.width);
  assert.equal(a.height, b.height);
  let sum = 0, samples = 0;
  for (let y = Math.floor(.16*a.height); y < .67*a.height; y++) {
    for (let x = Math.floor(.1*crop.width); x < .9*crop.width; x++) {
      const pa = (y*a.width + crop.left + x)*a.channels;
      const pb = (y*b.width + crop.source + x)*b.channels;
      for (let c = 0; c < 3; c++) sum += Math.abs(a.pixels[pa+c] - b.pixels[pb+c]);
      samples += 3;
    }
  }
  return sum / samples;
}

try {
  const {chromium} = await import(process.env.KAMINOS_PLAYWRIGHT || 'playwright');
  report.executable = fluidBrowserLaunch({executable:process.env.KAMINOS_CHROME}).executable;
  profile = await mkdtemp(join(tmpdir(), 'enamel-witness-'));
  browser = await chromium.launchPersistentContext(profile, {executablePath:report.executable,
    headless:true, deviceScaleFactor:1, viewport:{width:1460,height:820},
    args:['--use-mock-keychain','--password-store=basic','--enable-unsafe-webgpu','--use-angle=metal']});
  const page = browser.pages()[0];
  page.on('pageerror', e => report.browserErrors.push(e.message));
  const origin = new URL(url).origin;
  report.source = (await (await fetch(origin+'/api/runtime-config')).json()).source;
  report.phase = 'load live enamel';
  await page.goto(url, {waitUntil:'domcontentloaded'});
  const mode = page.getByRole('combobox', {name:'Surface response'});
  const canvas = page.locator('#kaminos-host-renderer-canvas');
  await mode.waitFor();
  const state = () => page.evaluate(() => kaminosWorkbenchExperiments.read());
  await page.evaluate(id => window.selectSceneObject(id), (await state()).objectId);

  for (const editing of [false, true]) {
    const group = editing ? 'wire' : 'color';
    if (editing) await page.evaluate(id => kaminosPolyEdit.enter(id), (await state()).objectId);
    const images = {};
    for (const variant of [...modes, 'compare']) {
      report.phase = group+' '+variant;
      await mode.selectOption(variant);
      const s = await page.evaluate(async variant => {
        const deadline = performance.now() + 60000;
        while (true) {
          const state = await kaminosWorkbenchExperiments.read();
          if (state.failure) throw Error(state.failure);
          if (state.mode === variant && (state.teacherSamples === null || state.teacherSamples >= 12)) return state;
          if (performance.now() > deadline) throw Error('Timed out observing '+variant+'; last effective mode '+state.mode+' samples '+state.teacherSamples);
          await new Promise(resolve => requestAnimationFrame(resolve));
        }
      }, variant);
      assert.equal(s.mode, variant);
      await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
      const name = group+'-'+variant;
      images[variant] = decodePng(await canvas.screenshot({path:join(directory,name+'.png')}));
      report.frames[name] = {mode:s.mode, route:s.route, blocks:s.modelBlocks, curved:s.curvedBlocks, samples:s.teacherSamples};
    }
    const crops = comparisonCrops(images.compare.width, modes.length);
    const scores = crops.map(c => modes.map(m => difference(images.compare, images[m], c)));
    report[group] = scores;
    for (const [i,row] of scores.entries()) {
      assert.ok(row.every((v,j) => i === j || row[i] < v), group+' crop fails to identify its standalone '+modes[i]+' response: '+row);
    }
  }

  report.phase = 'native face picks';
  await page.evaluate(() => kaminosPolyEdit.setMode('face'));
  const r = await canvas.boundingBox();
  const crops = comparisonCrops(Math.round(r.width), modes.length);
  const x = Math.floor(r.width*.52), y = Math.floor(r.y+r.height*.46);
  const expected = await page.evaluate(([x,y]) => kaminosPolyEdit.pickAt(x,y), [r.x+x,y]);
  assert.equal(expected?.kind,'face');
  for (const crop of crops) {
    await page.evaluate(() => kaminosPolyEdit.selectAll('deselect'));
    await page.mouse.click(r.x+x-crop.source+crop.left,y);
    const actual = await page.evaluate(() => kaminosPolyEdit.read().active);
    report.picks.push(actual);
    assert.equal(actual?.kind,expected.kind);
    assert.equal(actual?.index,expected.index);
  }
  report.phase = 'native Wire display';
  await page.evaluate(() => kaminosPolyEdit.exit());
  await page.locator('.viewport-shading [data-shading=wireframe]:visible').click();
  const wireFrame = async name => {
    await page.evaluate(() => new Promise(resolve => requestAnimationFrame(() => requestAnimationFrame(resolve))));
    return decodePng(await canvas.screenshot({path:join(directory,name+'.png')}));
  };
  const allWire = await wireFrame('native-wire-compare');
  await page.evaluate(() => kaminosWorkbenchExperiments.invoke('configure',{mode:'learned'}));
  const singleWire = await wireFrame('native-wire-single');
  report.nativeWire = comparisonCrops(allWire.width, modes.length).map(c => difference(allWire, singleWire, c));
  assert.ok(report.nativeWire.every(d => d < 2), 'Native Wire crops differ from standalone Wire: '+report.nativeWire);
  assert.deepEqual(report.browserErrors, []);
  report.phase = 'complete';
} catch (error) {
  report.error = error.stack;
  process.exitCode = 1;
} finally {
  try {
    await browser?.close();
    if (profile) await rm(profile, {recursive:true,force:true});
  } finally {
    await writeFile(join(directory,'report.json'), JSON.stringify(report,null,2));
    console.log(report.phase, report.error || '');
  }
}
