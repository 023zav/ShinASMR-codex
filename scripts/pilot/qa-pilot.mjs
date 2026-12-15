/**
 * Playwright QA runner for the Cesium 3D Pilot (/ShinASMR-codex/pilot.html).
 *
 * Modes:
 *   node scripts/pilot/qa-pilot.mjs --mode=tokenless
 *     Verifies tokenless ellipsoid rendering, HUD, URL params, camera keys, zero errors.
 *
 *   node scripts/pilot/qa-pilot.mjs --mode=visual [--skip-build]
 *     Captures 12 screenshots (desktop 1440x900 + mobile 390x844) x 3 moments
 *     (06:00:30 Tokyo departure, 06:07:00 Shinagawa, 06:13:00 mid-segment curve)
 *     x 2 cameras (rear + side) -> output/qa-cesium-pilot/.
 *     Uses ONE page load per viewport (2 Google 3D Tiles root loads total).
 *
 *   node scripts/pilot/qa-pilot.mjs --mode=session5m [--skip-build] [--duration=300]
 *     Runs one continuous 5-minute session at 1x on desktop + brief mobile FPS sample,
 *     recording debug overlay telemetry (rootLoads, tileRequests, FPS).
 */

import { execFile, spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { promisify } from "node:util";

const execFileAsync = promisify(execFile);
const root = process.cwd();
const outDir = path.join(root, "output", "qa-cesium-pilot");
const progressFile = path.join(root, ".rr-out", "progress.md");
const PORT = 4174;
const BASE_PATH = "/ShinASMR-codex/pilot.html";
const PILOT_URL = `http://127.0.0.1:${PORT}${BASE_PATH}`;

const argv = process.argv.slice(2);
const getArg = (prefix, fallback) => {
  const found = argv.find((a) => a.startsWith(prefix));
  return found ? found.slice(prefix.length) : fallback;
};
const MODE = getArg("--mode=", "tokenless");
const SKIP_BUILD = argv.includes("--skip-build");
const DURATION_SEC = Number(getArg("--duration=", "300"));

const findChromium = () => {
  if (process.env.QA_CHROMIUM && fs.existsSync(process.env.QA_CHROMIUM)) {
    return process.env.QA_CHROMIUM;
  }
  const candidates = [];
  for (const dir of [
    "/opt/pw-browsers",
    path.join(process.env.HOME ?? "", ".cache", "ms-playwright")
  ]) {
    if (!fs.existsSync(dir)) continue;
    for (const entry of fs.readdirSync(dir)) {
      for (const sub of [
        "chrome-linux/chrome",
        "chrome-linux64/chrome",
        "chrome-linux/headless_shell"
      ]) {
        const candidate = path.join(dir, entry, sub);
        if (fs.existsSync(candidate)) candidates.push(candidate);
      }
    }
  }
  return candidates.sort().pop() ?? null;
};

const waitForServer = async (url, timeoutMs = 45000) => {
  const start = Date.now();
  while (Date.now() - start < timeoutMs) {
    try {
      const r = await fetch(url);
      if (r.ok) return;
    } catch {
      // waiting
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  throw new Error(`Preview server did not start at ${url}`);
};

const logProgress = (line) => {
  if (fs.existsSync(path.dirname(progressFile))) {
    fs.appendFileSync(progressFile, `- ${new Date().toISOString()}: ${line}\n`, "utf8");
  }
};

const waitForPilotReady = async (page, expectToken, timeoutMs = 45000) => {
  await page.waitForFunction(
    (needToken) => {
      const p = window.__pilot;
      if (!p) return false;
      const s = p.getState();
      if (!s.trainReady) return false;
      if (needToken && !s.tilesetReady) return false;
      return true;
    },
    expectToken,
    { timeout: timeoutMs }
  );
};

const waitForTilesAndHeights = async (page, hasToken, waitMs = 9000) => {
  if (!hasToken) {
    await page.waitForTimeout(1200);
    return;
  }
  // Wait until tileset finishes current LOD queue or timeout elapses
  const deadline = Date.now() + waitMs;
  while (Date.now() < deadline) {
    await page.waitForTimeout(1000);
    const state = await page.evaluate(() => window.__pilot?.getState());
    if (state?.tilesLoaded && (state?.sampledHeights ?? 0) > 0) {
      break;
    }
  }
  // Explicitly resample heights around the train now that high-LOD tiles are loaded
  await page.evaluate(async () => {
    if (window.__pilot) await window.__pilot.resampleNow();
  });
  await page.waitForTimeout(900);
  // One second refinement pass in case new LOD tiles finished streaming
  await page.evaluate(async () => {
    if (window.__pilot) await window.__pilot.resampleNow();
  });
  await page.waitForTimeout(700);
};

const VIEWPORTS = [
  { name: "desktop", label: "1440x900", width: 1440, height: 900, isMobile: false },
  { name: "mobile", label: "390x844", width: 390, height: 844, isMobile: true }
];

const MOMENTS = [
  { id: "tokyo-dep", time: "06:00:30", train: "Nozomi 1", slug: "Nozomi-1_06-00-30_tokyo" },
  { id: "shinagawa", time: "06:07:00", train: "Nozomi 1", slug: "Nozomi-1_06-07-00_shinagawa" },
  { id: "mid-segment", time: "06:13:00", train: "Nozomi 1", slug: "Nozomi-1_06-13-00_midsegment" }
];

const CAMERAS = [
  { mode: "rear", slug: "rear-drone" },
  { mode: "side", slug: "side-track" }
];

async function run() {
  if (!SKIP_BUILD) {
    console.log("Building production bundle...");
    await execFileAsync("npx", ["vite", "build"], { cwd: root });
  }

  const chromiumPath = findChromium();
  if (!chromiumPath) {
    throw new Error("No Chromium binary found. Set QA_CHROMIUM or install Playwright Chromium.");
  }

  const viteBin = path.join(root, "node_modules", "vite", "bin", "vite.js");
  const server = spawn(
    process.execPath,
    [viteBin, "preview", "--host", "127.0.0.1", "--port", String(PORT), "--strictPort"],
    { cwd: root, stdio: "ignore" }
  );

  const stopServer = () => {
    try {
      server.kill("SIGTERM");
    } catch {
      // ignore
    }
  };
  process.on("exit", stopServer);

  try {
    await waitForServer(PILOT_URL);
    const { chromium } = await import("playwright");
    const browser = await chromium.launch({
      executablePath: chromiumPath,
      args: [
        "--no-sandbox",
        "--use-gl=angle",
        "--use-angle=swiftshader",
        "--enable-webgl",
        "--enable-unsafe-swiftshader",
        "--ignore-gpu-blocklist"
      ]
    });

    try {
      if (MODE === "tokenless") {
        await runTokenlessCheck(browser);
      } else if (MODE === "visual") {
        await runVisualMatrix(browser);
      } else if (MODE === "session5m") {
        await runFiveMinuteSession(browser);
      } else {
        throw new Error(`Unknown --mode=${MODE}`);
      }
    } finally {
      await browser.close();
    }
  } finally {
    stopServer();
  }
}

async function runTokenlessCheck(browser) {
  console.log("Running tokenless smoke check...");
  fs.mkdirSync(outDir, { recursive: true });

  for (const vp of VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      isMobile: vp.isMobile,
      hasTouch: vp.isMobile,
      deviceScaleFactor: vp.isMobile ? 2 : 1
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("response", (res) => {
      if (res.status() >= 400) errors.push(`http ${res.status()}: ${res.url().split("?")[0]}`);
    });

    const url = `${PILOT_URL}?t=06:00:30&train=Nozomi%201&debug`;
    await page.goto(url, { waitUntil: "domcontentloaded" });
    await waitForPilotReady(page, false);
    await page.waitForTimeout(1000);

    const state = await page.evaluate(() => window.__pilot.getState());
    if (state.hasToken) {
      throw new Error("Expected tokenless build, but VITE_CESIUM_ION_TOKEN is embedded!");
    }

    const bannerText = await page.locator("#noTokenBanner").textContent();
    if (!bannerText?.includes("нет токена Cesium ion")) {
      throw new Error(`Missing no-token banner text: ${bannerText}`);
    }

    // Verify camera keys 1 / 2 / 3
    await page.keyboard.press("2");
    await page.waitForTimeout(200);
    const cam2 = await page.evaluate(() => window.__pilot.getState().camera);
    if (cam2 !== "side") throw new Error(`Key 2 did not switch to side camera (got ${cam2})`);

    await page.keyboard.press("3");
    await page.waitForTimeout(200);
    const cam3 = await page.evaluate(() => window.__pilot.getState().camera);
    if (cam3 !== "free") throw new Error(`Key 3 did not switch to free camera (got ${cam3})`);

    await page.keyboard.press("1");
    await page.waitForTimeout(200);

    // Verify ?t=06:07 direct URL without ?train= auto-selects Nozomi 1 at Shinagawa
    await page.goto(`${PILOT_URL}?t=06:07`, { waitUntil: "domcontentloaded" });
    await waitForPilotReady(page, false);
    await page.waitForTimeout(500);
    const shinState = await page.evaluate(() => window.__pilot.getState());
    if (shinState.trainName !== "Nozomi 1") {
      throw new Error(`Expected ?t=06:07 to select Nozomi 1, got ${shinState.trainName}`);
    }

    if (errors.length > 0) {
      throw new Error(`Tokenless check errors on ${vp.name}:\n${errors.join("\n")}`);
    }
    console.log(`  [${vp.name}] OK — state:`, JSON.stringify(state));
    await context.close();
  }
  console.log("Tokenless check PASSED with zero errors.");
}

async function runVisualMatrix(browser) {
  console.log("Running visual QA matrix (12 shots -> output/qa-cesium-pilot/)...");
  fs.mkdirSync(outDir, { recursive: true });

  const results = [];
  let capturedCount = 0;

  for (const vp of VIEWPORTS) {
    const context = await browser.newContext({
      viewport: { width: vp.width, height: vp.height },
      isMobile: vp.isMobile,
      hasTouch: vp.isMobile,
      deviceScaleFactor: vp.isMobile ? 2 : 1
    });
    const page = await context.newPage();
    const errors = [];
    page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
    page.on("console", (msg) => {
      if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
    });
    page.on("response", (res) => {
      if (res.status() >= 400) errors.push(`http ${res.status()}: ${res.url().split("?")[0]}`);
    });

    // Load ONCE per viewport to conserve Cesium ion / Google root tile quota
    const startUrl = `${PILOT_URL}?t=06:00:30&train=Nozomi%201`;
    await page.goto(startUrl, { waitUntil: "domcontentloaded" });
    await waitForPilotReady(page, true, 60000);

    // Pause clock so screenshots lock onto the exact requested JST timestamps
    await page.evaluate(() => {
      window.__pilot.setPaused(true);
      window.__pilot.setTime("06:00:30");
    });

    const initialState = await page.evaluate(() => window.__pilot.getState());
    if (!initialState.hasToken) {
      throw new Error("Visual QA requires VITE_CESIUM_ION_TOKEN in .env.local before building.");
    }

    const fpsSamples = [];

    for (const moment of MOMENTS) {
      await page.evaluate(
        ({ time, train }) => {
          window.__pilot.setTrain(train);
          window.__pilot.setTime(time);
          window.__pilot.setCamera("rear");
        },
        { time: moment.time, train: moment.train }
      );
      await waitForTilesAndHeights(page, true, 22000);

      for (const cam of CAMERAS) {
        await page.evaluate((mode) => {
          window.__pilot.setCamera(mode);
        }, cam.mode);
        // Wait for any newly exposed tiles on camera angle change
        await waitForTilesAndHeights(page, true, 9000);

        const state = await page.evaluate(() => window.__pilot.getState());
        const tel = await page.evaluate(() => window.__pilot.getTelemetry());
        if (tel.fps > 0) fpsSamples.push(tel.fps);

        const filename = `${vp.name}_${vp.label}_${moment.slug}_${cam.slug}.png`;
        const filePath = path.join(outDir, filename);
        await page.screenshot({ path: filePath, fullPage: false });
        capturedCount += 1;
        console.log(
          `  [${capturedCount}/12] ${filename} | h=${state.heightM}m | samples=${state.sampledHeights} | roots=${tel.rootLoads} tiles=${tel.tileRequests} fps=${tel.fps}`
        );

        results.push({
          viewport: vp.name,
          resolution: vp.label,
          moment: moment.id,
          jstTime: state.jstTime,
          train: state.trainName,
          camera: cam.mode,
          file: `output/qa-cesium-pilot/${filename}`,
          heightM: state.heightM,
          sampledHeights: state.sampledHeights,
          chainageM: state.chainageM,
          speedKmh: state.speedKmh,
          telemetry: tel
        });

        if (capturedCount % 4 === 0) {
          logProgress(`captured ${capturedCount}/12 visual QA screenshots (${vp.name} ${moment.id} ${cam.mode})`);
        }
      }
    }

    const finalTel = await page.evaluate(() => window.__pilot.getTelemetry());
    const avgFps =
      fpsSamples.length > 0
        ? Math.round((fpsSamples.reduce((a, b) => a + b, 0) / fpsSamples.length) * 10) / 10
        : 0;
    console.log(
      `  [${vp.name}] summary: rootLoads=${finalTel.rootLoads}, tileRequests=${finalTel.tileRequests}, avgFps=${avgFps}, errors=${errors.length}`
    );
    if (errors.length > 0) {
      console.warn(`  [${vp.name}] console/page errors:\n    ${errors.join("\n    ")}`);
    }

    await context.close();
  }

  const reportPath = path.join(outDir, "visual-qa-summary.json");
  fs.writeFileSync(reportPath, `${JSON.stringify({ capturedAt: new Date().toISOString(), results }, null, 2)}\n`);
  console.log(`Saved visual QA summary to ${reportPath}`);
}

async function runFiveMinuteSession(browser) {
  console.log(`Running ${DURATION_SEC}s continuous session telemetry (desktop 1440x900 @ 1x)...`);
  fs.mkdirSync(outDir, { recursive: true });

  const context = await browser.newContext({
    viewport: { width: 1440, height: 900 },
    isMobile: false,
    deviceScaleFactor: 1
  });
  const page = await context.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(`pageerror: ${e.message}`));
  page.on("console", (msg) => {
    if (msg.type() === "error") errors.push(`console.error: ${msg.text()}`);
  });

  await page.goto(`${PILOT_URL}?t=06:00:30&train=Nozomi%201&debug`, {
    waitUntil: "domcontentloaded"
  });
  await waitForPilotReady(page, true, 60000);

  const samples = [];
  const startMs = Date.now();
  const intervalMs = 15_000;

  while ((Date.now() - startMs) / 1000 < DURATION_SEC) {
    const remainingMs = DURATION_SEC * 1000 - (Date.now() - startMs);
    await page.waitForTimeout(Math.min(intervalMs, Math.max(500, remainingMs)));
    const tel = await page.evaluate(() => window.__pilot.getTelemetry());
    const st = await page.evaluate(() => window.__pilot.getState());
    samples.push({
      elapsedSec: Math.round((Date.now() - startMs) / 1000),
      jstTime: st.jstTime,
      chainageM: st.chainageM,
      speedKmh: st.speedKmh,
      heightM: st.heightM,
      rootLoads: tel.rootLoads,
      tileRequests: tel.tileRequests,
      tilesetLoadedTiles: tel.tilesetLoadedTiles,
      fps: tel.fps
    });
    console.log(
      `  t=${samples[samples.length - 1].elapsedSec}s | ${st.jstTime} | ch=${st.chainageM}m | roots=${tel.rootLoads} | tiles=${tel.tileRequests} | fps=${tel.fps}`
    );
  }

  const finalTel = await page.evaluate(() => window.__pilot.getTelemetry());
  const finalState = await page.evaluate(() => window.__pilot.getState());
  const debugShot = path.join(outDir, "desktop_1440x900_debug-overlay_5min.png");
  await page.screenshot({ path: debugShot, fullPage: false });

  const fpsVals = samples.map((s) => s.fps).filter((v) => v > 0);
  const avgFps =
    fpsVals.length > 0
      ? Math.round((fpsVals.reduce((a, b) => a + b, 0) / fpsVals.length) * 10) / 10
      : 0;

  const summary = {
    durationSec: DURATION_SEC,
    capturedAt: new Date().toISOString(),
    rootLoads: finalTel.rootLoads,
    tileRequests: finalTel.tileRequests,
    tilesetLoadedTiles: finalTel.tilesetLoadedTiles,
    avgDesktopFps: avgFps,
    finalState,
    errors,
    samples
  };

  const summaryPath = path.join(outDir, "session-5m-telemetry.json");
  fs.writeFileSync(summaryPath, `${JSON.stringify(summary, null, 2)}\n`);
  console.log("5-minute session telemetry:", JSON.stringify({ ...summary, samples: `(${samples.length} points)` }, null, 2));

  await context.close();
}

run()
  .then(() => {
    process.exit(0);
  })
  .catch((error) => {
    console.error(error);
    process.exit(1);
  });
