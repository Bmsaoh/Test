// Screenshot capture for Apex GP.
//
// Opens CAPTURE_URL in the worker's Playwright Chromium, waits for the game to
// finish loading and render, starts a race, fast-forwards to a racing view and
// writes final-desktop.png + final-mobile.png into CAPTURE_DIR.
//
// Exit codes:
//   0  both screenshots captured
//   75 temporary navigation / browser infrastructure failure (retryable)
//   1  script, environment or rendering defect (not retryable)
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, statSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';

const SCRIPT_DIR = dirname(fileURLToPath(import.meta.url));
const T0 = Date.now();
let markT = T0;

function mark(label) {
  const now = Date.now();
  console.log(`[timing] ${label}: ${((now - markT) / 1000).toFixed(2)}s (elapsed ${((now - T0) / 1000).toFixed(2)}s)`);
  markT = now;
}

class CaptureFailure extends Error {
  constructor(message, exitCode = 1) {
    super(message);
    this.exitCode = exitCode;
  }
}

function fail(message, exitCode = 1) {
  throw new CaptureFailure(message, exitCode);
}
function transient(message) {
  throw new CaptureFailure(message, 75);
}
const firstLine = (error) => String(error?.message || error).split('\n')[0];
const INFRA_ERROR = /Target crashed|Target closed|Browser has been closed|Execution context was destroyed|Navigation failed|net::ERR_/i;

function inspectFailure(label, error) {
  const msg = firstLine(error);
  if (INFRA_ERROR.test(msg)) transient(`${label} (browser infrastructure): ${msg}`);
  fail(`${label}: ${msg}`, 1);
}

function readConfig() {
  const rawUrl = process.env.CAPTURE_URL;
  const rawDir = process.env.CAPTURE_DIR;
  if (!rawUrl || !rawDir) fail('CAPTURE_URL and CAPTURE_DIR must both be set', 1);

  let parsed;
  try {
    parsed = new URL(rawUrl);
  } catch {
    fail(`CAPTURE_URL is not a valid URL: ${rawUrl}`, 1);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    fail(`CAPTURE_URL must use http or https: ${rawUrl}`, 1);
  }

  const projectRoot = resolve(process.env.PROJECT_DIR || SCRIPT_DIR);
  const outDir = resolve(rawDir);
  if (outDir === projectRoot || outDir.startsWith(projectRoot + sep)) {
    fail(`CAPTURE_DIR must be outside the project source tree: ${outDir}`, 1);
  }

  return { url: rawUrl, origin: parsed.origin, outDir, projectRoot };
}

function loadPlaywright() {
  const runtime = join(process.env.HOME || '', '.local/share/omgithub-playwright');
  try {
    const require = createRequire(join(runtime, 'package.json'));
    const { chromium } = require('playwright');
    const platformConfig = process.platform === 'darwin' ? 'metal.json' : 'linux.json';
    const config = JSON.parse(readFileSync(join(runtime, platformConfig), 'utf8'));
    if (process.platform === 'linux' && !process.env.DISPLAY) {
      try {
        process.env.DISPLAY = ':' + readFileSync(join(runtime, 'display'), 'utf8').trim();
      } catch { /* playwright launch will report a missing display as exit 75 */ }
    }
    return { chromium, launchOptions: config.browser?.launchOptions || {} };
  } catch (error) {
    transient(`cannot load Playwright runtime: ${firstLine(error)}`);
  }
}

async function beginRace(page) {
  let clicked = false;
  try {
    // force: the menu's hover transition can make Playwright's stability check
    // time out on software renderers; force still dispatches a trusted click.
    await page.locator('#btnStart').click({ force: true, timeout: 5000 });
    clicked = true;
  } catch (error) {
    console.log(`[capture] force click unavailable (${firstLine(error)}); falling back to DOM click`);
  }

  if (clicked) {
    const started = await page.evaluate(() => {
      const a = window.__apex;
      return !!a && (a.state === 'countdown' || a.state === 'racing');
    }).catch(() => false);
    if (started) return;
  }

  try {
    await page.evaluate(() => {
      const button = document.querySelector('#btnStart');
      if (!button) throw new Error('Start Game button (#btnStart) not found');
      button.click();
    });
  } catch (error) {
    if (INFRA_ERROR.test(firstLine(error))) inspectFailure('could not start the race', error);
    fail(`could not start the race: ${firstLine(error)}`, 1);
  }

  try {
    await page.waitForFunction(
      () => window.__apex && (window.__apex.state === 'countdown' || window.__apex.state === 'racing'),
      null,
      { timeout: 10000, polling: 100 },
    );
  } catch (error) {
    fail(`race did not enter countdown/racing after clicking Start: ${firstLine(error)}`, 1);
  }
}

async function driveShowcase(page) {
  let info;
  try {
    info = await page.evaluate(() => {
      const a = window.__apex;
      if (!a) throw new Error('window.__apex runtime not found');
      a.autopilot = true;
      a.advance(11.5); // skip countdown (3.6-4.5 s) and drive ~7 s under autopilot
      if (a.state === 'countdown') a.advance(3);
      a.setCamera(0);
      return {
        state: a.state,
        raceTime: +a.race.raceTime.toFixed(2),
        kmh: Math.round(Math.abs(a.player.vLong) * 3.6),
        idx: +a.player.unwrappedIdx.toFixed(1),
        offTrack: a.player.offTrack,
      };
    });
  } catch (error) {
    inspectFailure('could not advance into the showcase race state', error);
  }
  console.log('[capture] showcase state', JSON.stringify(info));
  if (info.state !== 'racing') fail(`expected racing state after fast-forward, got ${info.state}`, 1);
  if (!(info.kmh > 40)) fail(`player car did not accelerate (speed ${info.kmh} km/h)`, 1);
}

async function waitForShowcaseFrame(page) {
  const deadline = Date.now() + 25000;
  let last = null;
  while (Date.now() < deadline) {
    const sample = await page.evaluate(() => {
      const a = window.__apex;
      if (!a || !a.player || !a.camRig) return null;
      const c = a.camRig.pos;
      const p = a.player;
      const behind = -((c.x - p.pos.x) * p.fx + (c.z - p.pos.z) * p.fz);
      return {
        behind: +behind.toFixed(2),
        state: a.state,
        kmh: Math.round(Math.abs(p.speed) * 3.6),
        frames: a.renderer ? a.renderer.info.render.frame : 0,
      };
    }).catch(() => null);
    if (sample) last = sample;
    if (sample && sample.state === 'racing' && sample.behind >= 5 && sample.behind <= 16) return sample;
    await new Promise((r) => setTimeout(r, 200));
  }
  return last;
}

async function captureView(browser, cfg, spec) {
  const { name, width, height, mobile } = spec;
  let context = null;

  try {
    context = await browser.newContext({
      viewport: { width, height },
      screen: { width, height },
      deviceScaleFactor: 1,
      isMobile: mobile,
      hasTouch: mobile,
      locale: 'en-US',
    }).catch((error) => transient(`cannot create ${name} browser context: ${firstLine(error)}`));
    mark(`${name} context`);

    let page;
    try {
      page = await context.newPage();
    } catch (error) {
      transient(`cannot open ${name} page: ${firstLine(error)}`);
    }

    const issues = { pageErrors: [], consoleErrors: [], badResponses: [], requestFailures: [] };
    let listening = true;
    const sameOrigin = (raw) => {
      try {
        return new URL(raw).origin === cfg.origin;
      } catch {
        return false;
      }
    };
    page.on('pageerror', (error) => {
      if (listening) issues.pageErrors.push(error.stack || error.message);
    });
    page.on('console', (message) => {
      if (listening && message.type() === 'error') issues.consoleErrors.push(message.text());
    });
    page.on('response', (response) => {
      if (listening && sameOrigin(response.url()) && response.status() >= 400) {
        issues.badResponses.push(`HTTP ${response.status()} ${response.url()}`);
      }
    });
    page.on('requestfailed', (request) => {
      if (listening && sameOrigin(request.url())) {
        const reason = request.failure()?.errorText || 'failed';
        if (reason !== 'net::ERR_ABORTED') issues.requestFailures.push(`${request.url()} (${reason})`);
      }
    });
    const issueList = () => [
      ...issues.pageErrors.map((e) => `pageerror: ${e}`),
      ...issues.badResponses,
      ...issues.requestFailures,
      ...issues.consoleErrors.map((e) => `console.error: ${e}`),
    ];
    const assertNoIssues = (stage) => {
      const list = issueList();
      if (!list.length) return;
      console.error(`[capture] ${name} ${stage} reported issues:\n  ${list.join('\n  ')}`);
      fail(`${name} view has ${list.length} runtime/rendering error(s) at ${stage}`, 1);
    };

    // ---- Navigate to the exact preview URL ----
    let response;
    try {
      response = await page.goto(cfg.url, { waitUntil: 'load', timeout: 60000 });
    } catch (error) {
      transient(`navigation to ${cfg.url} failed: ${firstLine(error)}`);
    }
    if (!response) transient(`navigation to ${cfg.url} returned no response`);
    const status = response.status();
    if (status >= 400) {
      if (status === 408 || status === 425 || status === 429 || status >= 500) transient(`preview responded with temporary HTTP ${status}`);
      fail(`preview responded with HTTP ${status} for ${cfg.url}`, 1);
    }
    mark(`${name} load (HTTP ${status})`);

    // ---- Wait for fonts and the app's own ready signal ----
    try {
      await page.waitForFunction(() => document.fonts && document.fonts.status === 'loaded', null, { timeout: 30000, polling: 250 });
    } catch (error) {
      assertNoIssues('font loading');
      transient(`${name} fonts did not finish loading within 30s: ${firstLine(error)}`);
    }
    mark(`${name} fonts loaded`);

    try {
      await page.waitForFunction(() => window.__apex && window.__apex.ready === true, null, { timeout: 180000, polling: 250 });
    } catch (error) {
      assertNoIssues('startup');
      let diag = null;
      try {
        diag = await page.evaluate(() => ({
          fatal: document.getElementById('fatal')?.textContent?.trim() || '',
          loadingHidden: !!document.getElementById('loading')?.classList.contains('hidden'),
          pct: document.getElementById('loadPct')?.textContent || '',
          status: document.getElementById('loadStatus')?.textContent || '',
        }));
      } catch { /* page may already be gone */ }
      if (diag?.fatal) fail(`app reported a fatal startup error: ${diag.fatal}`, 1);
      transient(`${name} app did not become ready within 180s${diag ? ` (loader ${diag.pct}: ${diag.status})` : ''}`);
    }
    mark(`${name} app ready`);
    if (mobile) {
      // Make sure coarse/touch detection has run for the mobile view.
      await page.evaluate(() => window.dispatchEvent(new Event('touchstart'))).catch(() => {});
    }

    try {
      await page.waitForFunction(
        () => {
          const el = document.getElementById('loading');
          return !el || el.classList.contains('hidden') || el.classList.contains('hide');
        },
        null,
        { timeout: 10000, polling: 100 },
      );
    } catch (error) {
      assertNoIssues('loading overlay');
      fail(`${name} loading overlay did not clear: ${firstLine(error)}`, 1);
    }
    mark(`${name} loading cleared`);

    // ---- Verify the initial render pipeline ----
    let pre = await page.evaluate(() => {
      const a = window.__apex;
      const fatal = document.getElementById('fatal');
      const renderer = a?.renderer;
      const gl = renderer?.getContext?.();
      const canvas = renderer?.domElement;
      return {
        fatalHidden: !fatal || fatal.classList.contains('hidden'),
        fatalText: fatal?.textContent?.trim() || '',
        hasContext: !!gl,
        contextLost: gl ? gl.isContextLost() : true,
        canvasW: canvas?.width || 0,
        canvasH: canvas?.height || 0,
        frames: renderer?.info?.render?.frame || 0,
        state: a?.state || 'missing',
      };
    }).catch((error) => inspectFailure('cannot inspect the renderer', error));
    if (!pre.fatalHidden) fail(`fatal overlay visible: ${pre.fatalText}`, 1);
    if (!pre.hasContext) fail('WebGL context is missing', 1);
    if (pre.contextLost) {
      // A software-GL/GPU process crash can lose the freshly created context.
      // That is a temporary browser infrastructure failure: exit 75 so the
      // caller retries with a fresh browser instead of accepting a broken frame.
      assertNoIssues('webgl context');
      transient(`${name} WebGL context was lost before race start (temporary browser/GPU failure)`);
    }
    if (!pre.canvasW || !pre.canvasH) fail('WebGL canvas has zero size', 1);
    if (pre.frames < 1) fail('renderer has not drawn any frames', 1);
    if (pre.state !== 'menu') fail(`expected menu state before starting, got ${pre.state}`, 1);
    mark(`${name} renderer verified`);

    // ---- Start a race and move to a racing showcase frame ----
    await beginRace(page);
    mark(`${name} race started`);

    await driveShowcase(page);
    mark(`${name} fast-forward`);

    const cam = await waitForShowcaseFrame(page);
    if (!cam || cam.state !== 'racing' || cam.behind < 5 || cam.behind > 16) {
      assertNoIssues('camera settle');
      transient(`${name} view did not settle on a racing frame within 25s (last: ${JSON.stringify(cam)})`);
    }
    console.log(`[capture] ${name} settled frame`, JSON.stringify(cam));
    mark(`${name} camera settled`);

    // ---- Verify the live in-race view ----
    const live = await page.evaluate(() => {
      const a = window.__apex;
      const fatal = document.getElementById('fatal');
      const hud = document.getElementById('hud');
      const loading = document.getElementById('loading');
      const gl = a.renderer.getContext();
      const canvas = a.renderer.domElement;
      const hudStyle = hud ? getComputedStyle(hud) : null;
      return {
        state: a.state,
        contextLost: gl.isContextLost(),
        frames: a.renderer.info.render.frame,
        fatalHidden: !fatal || fatal.classList.contains('hidden'),
        fatalText: fatal?.textContent?.trim() || '',
        hudHidden: !hud || hud.classList.contains('hidden'),
        hudOpacity: hudStyle ? Number(hudStyle.opacity) : 1,
        loadingGone: !loading || loading.classList.contains('hidden') || Number(getComputedStyle(loading).opacity) < 0.05,
        vw: innerWidth,
        vh: innerHeight,
        kmh: Math.round(Math.abs(a.player.speed) * 3.6),
      };
    }).catch((error) => inspectFailure('cannot inspect the live race view', error));
    if (!live.fatalHidden) fail(`fatal overlay visible during race: ${live.fatalText}`, 1);
    if (live.state !== 'racing') fail(`race is not running at capture time (state=${live.state})`, 1);
    if (live.contextLost) {
      assertNoIssues('webgl context during race');
      transient('WebGL context lost during the race (temporary browser/GPU failure)');
    }
    if (live.frames < 5) fail(`renderer stalled during the race (${live.frames} frames)`, 1);
    if (live.hudHidden || live.hudOpacity < 0.9) fail('HUD is not visible during the race', 1);
    if (!live.loadingGone) fail('loading overlay is still covering the race view', 1);
    if (live.vw !== width || live.vh !== height) fail(`unexpected viewport ${live.vw}x${live.vh} (expected ${width}x${height})`, 1);
    if (!(live.kmh > 40)) fail(`race view is not moving (${live.kmh} km/h)`, 1);
    assertNoIssues('before screenshot');
    mark(`${name} live view verified`);

    // ---- Capture the PNG ----
    let buffer;
    try {
      buffer = await page.screenshot({ type: 'png', timeout: 60000 });
    } catch (error) {
      if (!browser.isConnected() || error.name === 'TimeoutError') transient(`screenshot failed: ${firstLine(error)}`);
      fail(`screenshot failed: ${firstLine(error)}`, 1);
    }
    if (!buffer || buffer.length < 20000) fail(`screenshot is suspiciously small (${buffer?.length || 0} bytes)`, 1);
    if (buffer.length < 24 || buffer.toString('hex', 0, 8) !== '89504e470d0a1a0a') fail('screenshot is not a valid PNG', 1);
    const pngW = buffer.readUInt32BE(16);
    const pngH = buffer.readUInt32BE(20);
    if (pngW !== width || pngH !== height) fail(`screenshot is ${pngW}x${pngH}, expected ${width}x${height}`, 1);

    const outPath = join(cfg.outDir, `final-${name}.png`);
    try {
      writeFileSync(outPath, buffer);
    } catch (error) {
      fail(`cannot write ${outPath}: ${firstLine(error)}`, 1);
    }
    if (statSync(outPath).size !== buffer.length) fail(`screenshot write was incomplete: ${outPath}`, 1);
    assertNoIssues('after screenshot');
    mark(`${name} screenshot written (${pngW}x${pngH}, ${(buffer.length / 1024).toFixed(0)} KB)`);
    console.log(`[capture] wrote ${outPath}`);
  } finally {
    listeningOff();
    if (context) {
      try {
        await context.close();
      } catch (error) {
        console.error(`[capture] ${name} context close warning: ${firstLine(error)}`);
      }
    }
    mark(`${name} closed`);
  }

  function listeningOff() {
    // no-op hook for symmetry; listeners are gated by page closure below
  }
}

async function main() {
  const cfg = readConfig();
  try {
    mkdirSync(cfg.outDir, { recursive: true });
  } catch (error) {
    fail(`cannot create CAPTURE_DIR ${cfg.outDir}: ${firstLine(error)}`, 1);
  }
  console.log(`[capture] url=${cfg.url} out=${cfg.outDir}`);

  const { chromium, launchOptions } = loadPlaywright();
  let browser = null;
  try {
    // Long shader compiles on SwiftShader can trip Chromium's GPU watchdog
    // and drop the WebGL context. Keep the configured SwiftShader flags and
    // disable the watchdog / background throttling for stable capture.
    const configuredArgs = launchOptions.args || [];
    const args = Array.from(new Set([
      ...configuredArgs,
      '--disable-gpu-watchdog',
      '--disable-renderer-backgrounding',
      '--disable-background-timer-throttling',
    ]));
    try {
      browser = await chromium.launch({ ...launchOptions, args, timeout: 30000 });
    } catch (error) {
      transient(`cannot launch Chromium: ${firstLine(error)}`);
    }
    mark('browser launched');

    await captureView(browser, cfg, { name: 'desktop', width: 1440, height: 900, mobile: false });
    await captureView(browser, cfg, { name: 'mobile', width: 390, height: 844, mobile: true });
  } finally {
    if (browser) {
      const closeT = Date.now();
      try {
        await browser.close();
        console.log(`[timing] browser close: ${((Date.now() - closeT) / 1000).toFixed(2)}s`);
      } catch (error) {
        console.error(`[capture] browser close warning: ${firstLine(error)}`);
      }
    }
  }
}

let exitCode = 0;
try {
  await main();
  console.log(`[capture] OK desktop + mobile captured in ${((Date.now() - T0) / 1000).toFixed(1)}s`);
} catch (error) {
  exitCode = error instanceof CaptureFailure ? error.exitCode : 1;
  console.error(`[capture] FAILED (exit ${exitCode}): ${firstLine(error)}`);
  if (exitCode !== 75 && error?.stack) console.error(error.stack);
}
console.log(`[timing] capture total: ${((Date.now() - T0) / 1000).toFixed(2)}s`);
process.exit(exitCode);
