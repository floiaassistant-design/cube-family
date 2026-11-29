/**
 * Drives the real game in a headless Chromium (SwiftShader software WebGL —
 * works on machines with no GPU at all) and verifies it end to end: every
 * graphics tier compiles and renders, the world is playable with mouse and
 * keyboard, with a blocked pointer lock, with no WebGL at all, and on a
 * touchscreen; progress survives a reload; the installed build boots
 * offline. Use --no-screenshots to skip saving screenshots while keeping the
 * assertions that sample rendered pixels.
 *
 *   npm run build && npm run build:e2e
 *   bash scripts/run-browser-check.sh [out-dir] [--no-screenshots]
 *
 * Set PUPPETEER_EXECUTABLE_PATH to use an already-installed Chromium.
 */

import { mkdirSync } from "node:fs";
import path from "node:path";
import puppeteer from "puppeteer";
import { auditTouchViewports } from "./device-layout-check.mjs";

const args = process.argv.slice(2);
function argValue(flag, fallback) {
  const i = args.indexOf(flag);
  return i >= 0 && args[i + 1] ? args[i + 1] : fallback;
}
const BASE_URL = argValue("--url", "http://127.0.0.1:4173/");
const PRODUCTION_URL = argValue("--production-url", "http://127.0.0.1:4174/");
const allowedOrigins = new Set([new URL(BASE_URL).origin, new URL(PRODUCTION_URL).origin]);
const OUT_DIR = argValue("--out", "visual-check");
mkdirSync(OUT_DIR, { recursive: true });

async function saveScreenshot(page, filename) {
  if (args.includes("--no-screenshots")) return;
  await page.screenshot({ path: path.join(OUT_DIR, filename) });
}

/** Each scenario plays in its own world (seed), so the edits and the saved
 * position of one never leak into the next. The light tier keeps software
 * rendering fast enough for real-time input tests. */
const pageUrl = (seed, extra = "quality=low&view=5") =>
  `${BASE_URL}?seed=${seed.toString()}&lang=en&${extra}`;

/** Blocks that aren't a solid cube to stand a new block on. */
const NOT_GROUND = [0, 5, 10, 11, 12, 13, 31, 33];

const results = [];
function report(name, ok, detail = "") {
  results.push({ name, ok });
  console.log(`${ok ? "PASS" : "FAIL"}  ${name}${detail ? ` — ${detail}` : ""}`);
}
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const browser = await puppeteer.launch({
  headless: true,
  pipe: true,
  args: [
    "--no-sandbox",
    "--proxy-server=http://127.0.0.1:9",
    "--enable-unsafe-swiftshader",
    "--use-gl=angle",
    "--use-angle=swiftshader",
    "--ignore-gpu-blocklist",
    "--window-size=1280,720",
  ],
});

const consoleErrors = [];
const externalRequests = new Set();
const localRequests = new Set();
function watch(page, label) {
  page.on("request", (request) => {
    const url = new URL(request.url());
    if (url.protocol !== "http:" && url.protocol !== "https:") return;
    if (allowedOrigins.has(url.origin)) localRequests.add(`${request.method()} ${url.pathname}`);
    else externalRequests.add(url.origin);
  });
  page.on("console", (msg) => {
    if (msg.type() === "error") consoleErrors.push(`[${label}] ${msg.text().slice(0, 400)}`);
  });
  page.on("pageerror", (err) => consoleErrors.push(`[${label}] ${String(err).slice(0, 400)}`));
}

/** Opens a scenario in its own browser context — separate storage and
 * service workers — the way a different player on a different device
 * would arrive. */
async function openPage(label, url, viewport = { width: 1280, height: 720 }, before) {
  const context = await browser.createBrowserContext();
  const page = await context.newPage();
  await page.setViewport(viewport);
  watch(page, label);
  if (before) await page.evaluateOnNewDocument(before);
  const bootStart = process.hrtime.bigint();
  await page.goto(url, { waitUntil: "domcontentloaded", timeout: 60_000 });
  page.bootStart = bootStart;
  return page;
}

const waitForWorld = (page, chunks, counter = "meshedChunks") =>
  page.waitForFunction(
    (n, fn) => window.__mc && window.__mc[fn]() >= n,
    {
      timeout: 180_000,
      polling: 500,
    },
    chunks,
    counter,
  );

const elapsedMs = (start) => Number(process.hrtime.bigint() - start) / 1_000_000;

async function measureProfile(page, label, readyMs) {
  const client = await page.createCDPSession();
  await client.send("Performance.enable");
  const sample = await page.evaluate(
    () =>
      new Promise((resolve) => {
        const deltas = [];
        let first;
        let previous;
        const frame = (time) => {
          first ??= time;
          if (previous !== undefined) deltas.push(time - previous);
          previous = time;
          if (time - first < 3500) window.requestAnimationFrame(frame);
          else {
            deltas.sort((a, b) => a - b);
            resolve({
              fps: (1000 * deltas.length) / (time - first),
              p95Ms: deltas[Math.floor((deltas.length - 1) * 0.95)],
              renderer: window.__mc.renderer(),
              chunks: window.__mc.loadedChunks(),
              scale: window.__mc.stats().scale,
              quality: window.__mc.settings().quality,
            });
          }
        };
        window.requestAnimationFrame(frame);
      }),
  );
  const { metrics } = await client.send("Performance.getMetrics");
  await client.detach();
  const heap = metrics.find(({ name }) => name === "JSHeapUsedSize")?.value;
  console.log(
    `METRIC ${label} ${JSON.stringify({ ...sample, readyMs, jsHeapMiB: heap / 1048576 })}`,
  );
}

/** How many distinct (quantized) colors a screenshot holds — a blank or
 * single-color frame scores in the single digits. */
async function colorVariety(page) {
  const b64 = await page.screenshot({ encoding: "base64" });
  return page.evaluate(async (data) => {
    const img = new Image();
    img.src = `data:image/png;base64,${data}`;
    await img.decode();
    const probe = document.createElement("canvas");
    probe.width = img.width;
    probe.height = img.height;
    const ctx = probe.getContext("2d");
    ctx.drawImage(img, 0, 0);
    const pixels = ctx.getImageData(0, 0, probe.width, probe.height).data;
    const colors = new Set();
    for (let i = 0; i < pixels.length; i += 4 * 97) {
      colors.add(`${pixels[i] >> 4},${pixels[i + 1] >> 4},${pixels[i + 2] >> 4}`);
    }
    return colors.size;
  }, b64);
}

async function checkDrillLamp(page, renderer) {
  const target = await page.evaluate(() => {
    const { position, yaw } = window.__mc.drill();
    // Isolate the wall from generated grass, trees and adjacent terrain.
    const foot = {
      x: Math.floor(position.x),
      y: Math.floor(position.y),
      z: Math.floor(position.z),
    };
    for (let x = foot.x - 5; x <= foot.x + 5; x++) {
      for (let z = foot.z - 5; z <= foot.z + 5; z++) {
        for (let y = foot.y; y <= foot.y + 7; y++) {
          if (window.__mc.blockAt(x, y, z) !== 0) window.__mc.setBlock(x, y, z, 0);
        }
      }
    }
    const dx = -Math.sin(yaw);
    const dz = -Math.cos(yaw);
    const acrossX = Math.abs(dx) > Math.abs(dz);
    const axis = acrossX ? position.x : position.z;
    const step = acrossX ? dx : dz;
    const layer = Math.floor(axis + step * 3);
    const entry = (layer + (step < 0 ? 1 : 0) - axis) / step;
    const cell = {
      x: acrossX ? layer : Math.floor(position.x + dx * entry),
      y: Math.floor(position.y + 1.24),
      z: acrossX ? Math.floor(position.z + dz * entry) : layer,
    };
    for (let row = -2; row <= 3; row++) {
      for (let side = -2; side <= 2; side++) {
        const x = cell.x + (acrossX ? 0 : side);
        const z = cell.z + (acrossX ? side : 0);
        window.__mc.setBlock(x, cell.y + row, z, 3);
      }
    }
    window.__mc.setTime(0.98);
    window.__mc.setWeather(0);
    return cell;
  });
  const centered = await until(
    page,
    (expected) => {
      const hit = window.__mc.target();
      const crosshair = document.querySelector("#crosshair");
      return (
        hit?.x === expected.x &&
        hit.y === expected.y &&
        hit.z === expected.z &&
        crosshair?.getBoundingClientRect().width > 0
      );
    },
    target,
  );
  report(
    `${renderer} drill crosshair targets the wall directly ahead`,
    centered,
    centered
      ? ""
      : JSON.stringify({ target, actual: await page.evaluate(() => window.__mc.target()) }),
  );

  async function capture(enabled) {
    await page.evaluate(async (lampOn) => {
      window.__mc.setDrillLamp(lampOn);
      await new Promise((resolve) =>
        window.requestAnimationFrame(() => window.requestAnimationFrame(resolve)),
      );
    }, enabled);
    return page.screenshot({ encoding: "base64" });
  }
  const off = await capture(false);
  const on = await capture(true);
  const brightened = await page.evaluate(
    async ({ off, on }) => {
      const canvas = document.createElement("canvas");
      canvas.width = 128;
      canvas.height = 72;
      const ctx = canvas.getContext("2d", { willReadFrequently: true });
      async function pixels(data) {
        const image = new Image();
        image.src = `data:image/png;base64,${data}`;
        await image.decode();
        ctx.drawImage(image, 0, 0, 128, 72);
        return ctx.getImageData(44, 21, 40, 30).data;
      }
      const dark = await pixels(off);
      const lit = await pixels(on);
      let brighter = 0;
      for (let i = 0; i < lit.length; i += 4) {
        if (lit[i] - dark[i] > 24 && lit[i + 1] - dark[i + 1] > 20) brighter++;
      }
      return brighter;
    },
    { off, on },
  );
  report(
    `${renderer} headlamp visibly brightens the terrain`,
    brightened > 35,
    `${brightened} pixels brighter`,
  );
  await page.keyboard.press("KeyT");
  await page.keyboard.press("KeyT");
  await page.keyboard.press("KeyJ");
  const removed = await until(
    page,
    (cell) => window.__mc.drill().size === 1 && window.__mc.blockAt(cell.x, cell.y, cell.z) === 0,
    target,
  );
  report(
    `${renderer} the one-block drill clears the voxel under the crosshair`,
    centered && removed,
  );
}

/** Software rendering can be slow, and the game simulates in real time —
 * so instead of sleeping a fixed time and hoping enough frames ran, wait
 * for the thing itself, with a generous ceiling. */
async function until(page, predicate, arg, timeout = 25_000) {
  return page
    .waitForFunction(predicate, { timeout, polling: 100 }, arg)
    .then(() => true)
    .catch(() => false);
}

/** Holds forward (and jump, to hop ledges) until the player has covered
 * some ground, and reports the distance. */
async function walk(page) {
  const before = await page.evaluate(() => window.__mc.position());
  await page.keyboard.down("KeyW");
  await page.keyboard.down("Space");
  await until(
    page,
    (start) => {
      const p = window.__mc.position();
      return Math.hypot(p.x - start.x, p.z - start.z) > 1.5;
    },
    before,
  );
  await page.keyboard.up("Space");
  await page.keyboard.up("KeyW");
  const after = await page.evaluate(() => window.__mc.position());
  return Math.hypot(after.x - before.x, after.z - before.z);
}

/** Keep both taps inside the game's timing window even on a slow renderer. */
async function doubleTapJump(page) {
  return page.evaluate(() => {
    const options = { code: "Space", key: " ", bubbles: true, cancelable: true };
    for (let tap = 0; tap < 2; tap += 1) {
      document.dispatchEvent(new window.KeyboardEvent("keydown", options));
      document.dispatchEvent(new window.KeyboardEvent("keyup", options));
    }
    return window.__mc.flying();
  });
}

try {
  // =====================================================================
  // 1. Desktop, WebGL, pointer lock
  // =====================================================================
  const page = await openPage("desktop", pageUrl(2026));
  await waitForWorld(page, 40);
  const desktopReadyMs = elapsedMs(page.bootStart);
  const worldInfo = await page.evaluate(() => ({
    meshed: window.__mc.meshedChunks(),
    position: window.__mc.position(),
    renderer: window.__mc.renderer(),
  }));
  report(
    "world generates and meshes (WebGL2)",
    worldInfo.meshed >= 40 && worldInfo.renderer === "webgl",
    `${worldInfo.meshed} chunks meshed, player at y=${worldInfo.position.y.toFixed(1)}`,
  );

  const grounded = await page.evaluate(() => {
    const p = window.__mc.position();
    const below = window.__mc.blockAt(Math.floor(p.x), Math.floor(p.y) - 1, Math.floor(p.z));
    return { below, y: p.y };
  });
  report(
    "player rests on solid ground",
    !NOT_GROUND.includes(grounded.below) && grounded.y > 1,
    `y=${grounded.y.toFixed(2)}, block below=${grounded.below}`,
  );

  await saveScreenshot(page, "01-menu.png");
  const menuText = await page.evaluate(() => ({
    title: document.querySelector(".title")?.textContent ?? "",
    play: document.querySelector("#play-button")?.textContent ?? "",
  }));
  report(
    "the title menu shows the game's name and a play button",
    menuText.title.length > 0 && menuText.play === "Play",
    JSON.stringify(menuText),
  );

  // The world must be visible behind the menu, not a flat sky-only frame.
  await page.evaluate(() => document.querySelector("#overlay")?.classList.add("hidden"));
  await sleep(1500);
  await saveScreenshot(page, "02-world.png");
  const variety = await colorVariety(page);
  await page.evaluate(() => document.querySelector("#overlay")?.classList.remove("hidden"));
  report(
    "render shows real variety (terrain, not a blank frame)",
    variety > 12,
    `${variety} distinct quantized colors sampled`,
  );

  await page.click("#play-button");
  await sleep(800);
  const locked = await page.evaluate(() => document.pointerLockElement !== null);
  report("pointer lock engages from the play button", locked);
  await measureProfile(page, "desktop", desktopReadyMs);

  if (locked) {
    // ---- placing, on a solid neighboring column the test picks itself ----
    // Aiming at the top face of an adjacent column's surface block makes the
    // place cell sit outside the player's own body (placing into yourself is
    // correctly rejected). The neighbor is chosen by inspecting the world,
    // so the test doesn't depend on which way the terrain slopes.
    const neighbor = await page.evaluate((notGround) => {
      const p = window.__mc.position();
      const bx = Math.floor(p.x);
      const by = Math.floor(p.y);
      const bz = Math.floor(p.z);
      const candidates = [
        { dx: 1, dz: 0, yaw: -Math.PI / 2 }, // +X
        { dx: -1, dz: 0, yaw: Math.PI / 2 }, // -X
        { dx: 0, dz: -1, yaw: 0 }, // -Z (default facing)
        { dx: 0, dz: 1, yaw: Math.PI }, // +Z
      ];
      for (const c of candidates) {
        const surface = window.__mc.blockAt(bx + c.dx, by - 1, bz + c.dz);
        const above = window.__mc.blockAt(bx + c.dx, by, bz + c.dz);
        const higher = window.__mc.blockAt(bx + c.dx, by + 1, bz + c.dz);
        // A tuft of grass on top is fine: aiming at it replaces it, which
        // puts the new block in the very same cell.
        const clear = above === 0 || (above >= 10 && above <= 13);
        if (!notGround.includes(surface) && clear && higher === 0) {
          return { ...c, x: bx + c.dx, y: by - 1, z: bz + c.dz };
        }
      }
      return null;
    }, NOT_GROUND);
    report(
      "a flat neighboring column exists to place against",
      neighbor !== null,
      JSON.stringify(neighbor),
    );

    if (neighbor) {
      // Stage the camera at an absolute angle. A fixed sleep after a mouse
      // movement can read the previous camera frame on software WebGL.
      await page.evaluate((n) => window.__mc.setLook(n.yaw, (-55 * Math.PI) / 180), neighbor);
      const aimed = await until(
        page,
        (n) => {
          const hit = window.__mc.target();
          return hit?.x === n.x && hit.z === n.z && (hit.y === n.y || hit.y === n.y + 1);
        },
        neighbor,
        10000,
      );
      const placeTarget = await page.evaluate(() => window.__mc.target());
      const slotBlock = await page.evaluate(() => window.__mc.hotbar()[0]);
      if (aimed) {
        await page.mouse.down({ button: "right" });
        await page.mouse.up({ button: "right" });
      }
      const placed = await page.evaluate((n) => window.__mc.blockAt(n.x, n.y + 1, n.z), neighbor);
      report(
        "right click places the selected block on the neighbor's top face",
        aimed && placed === slotBlock,
        `aimed ${JSON.stringify(placeTarget)}, selected ${slotBlock}, cell above is now id ${placed}`,
      );
    }

    // The lane west of the seed 2026 spawn is flat and clear of the placed block.
    await page.evaluate(() => window.__mc.setLook(Math.PI / 2, 0));
    const walked = await walk(page);
    report(
      "walking forward moves the player through the world",
      walked > 1,
      `moved ${walked.toFixed(1)} blocks`,
    );

    // ---- breaking, straight down at the block under the player's feet ----
    await page.evaluate(() => window.__mc.setLook(0, -Math.PI / 2));
    await until(page, () => window.__mc.target() !== null, undefined, 10000);
    const target = await page.evaluate(() => window.__mc.target());
    report("crosshair targets a block when looking down", target !== null, JSON.stringify(target));
    if (target) {
      await page.mouse.down({ button: "left" });
      await page.mouse.up({ button: "left" });
      await sleep(600);
      const afterBreak = await page.evaluate((t) => window.__mc.blockAt(t.x, t.y, t.z), target);
      report(
        "left click breaks the targeted block",
        afterBreak === 0,
        `block ${JSON.stringify(target)} is now id ${afterBreak}`,
      );
    }

    // ---- creative inventory: E opens it, a click fills the hotbar slot ----
    const hotbarBefore = await page.evaluate(() => window.__mc.hotbar());
    await page.keyboard.press("KeyE");
    await sleep(400);
    const opened = await page.evaluate(() => window.__mc.inventoryOpen());
    report("E opens the block inventory", opened);
    if (opened) {
      await saveScreenshot(page, "03-inventory.png");
      // Pick a block that isn't in the selected slot yet (bricks, id 29).
      await page.click('.inventory-cell[data-block="29"]');
      await sleep(500);
      const state = await page.evaluate(() => ({
        hotbar: window.__mc.hotbar(),
        open: window.__mc.inventoryOpen(),
        mode: window.__mc.mode(),
      }));
      report(
        "choosing a block fills the selected slot and returns to the game",
        state.hotbar[0] === 29 && hotbarBefore[0] !== 29 && !state.open && state.mode !== "idle",
        `slot 1: ${hotbarBefore[0]} -> ${state.hotbar[0]}, open=${state.open}, mode=${state.mode}`,
      );
    }

    // ---- flight: double-tap jump takes off; then free movement up and down ----
    const tookOff = await doubleTapJump(page);
    report("double-tapping jump takes off", tookOff === true);

    // Move to open sky (trees may roof the spawn) and fly there.
    await page.evaluate(() => {
      const p = window.__mc.position();
      window.__mc.teleport(
        p.x,
        window.__mc.groundAt(Math.floor(p.x), Math.floor(p.z)) + 30,
        p.z,
        0,
        0,
      );
    });
    await sleep(300);
    const y0 = (await page.evaluate(() => window.__mc.position())).y;
    await page.keyboard.down("Space");
    await until(page, (from) => window.__mc.position().y > from + 4, y0);
    await page.keyboard.up("Space");
    const y1 = (await page.evaluate(() => window.__mc.position())).y;
    await page.keyboard.down("KeyC");
    await until(page, (from) => window.__mc.position().y < from - 4, y1);
    await page.keyboard.up("KeyC");
    const y2 = (await page.evaluate(() => window.__mc.position())).y;
    report(
      "in flight, jump climbs and C descends",
      y1 > y0 + 3 && y2 < y1 - 3,
      `y ${y0.toFixed(1)} -> ${y1.toFixed(1)} -> ${y2.toFixed(1)}`,
    );
    await saveScreenshot(page, "04-flying.png");

    // ---- pause, change a setting, reload: both are remembered ----
    await page.evaluate(() => document.exitPointerLock());
    await sleep(500);
    const paused = await page.evaluate(() => ({
      mode: window.__mc.mode(),
      play: document.querySelector("#play-button")?.textContent ?? "",
    }));
    report(
      "leaving pointer lock pauses to the menu, which now offers to resume",
      paused.mode === "idle" && paused.play === "Resume",
      JSON.stringify(paused),
    );
    await page.click("#settings-button");
    await sleep(200);
    await saveScreenshot(page, "05-settings.png");
    const fovBefore = (await page.evaluate(() => window.__mc.settings())).fov;
    await page.evaluate(() => {
      const sliders = document.querySelectorAll('[data-screen="settings"] input[type="range"]');
      const fov = sliders[1]; // view distance, then field of view
      fov.value = "88";
      fov.dispatchEvent(new Event("input", { bubbles: true }));
    });
    const fovAfter = (await page.evaluate(() => window.__mc.settings())).fov;
    report(
      "the settings panel changes a setting live",
      fovAfter === 88 && fovBefore !== 88,
      `fov ${fovBefore} -> ${fovAfter}`,
    );

    const posBefore = await page.evaluate(() => window.__mc.position());
    await page.reload({ waitUntil: "domcontentloaded" });
    await waitForWorld(page, 9);
    const restored = await page.evaluate(() => ({
      position: window.__mc.position(),
      fov: window.__mc.settings().fov,
      hotbar: window.__mc.hotbar(),
      flying: window.__mc.flying(),
    }));
    const drift = Math.hypot(
      restored.position.x - posBefore.x,
      restored.position.y - posBefore.y,
      restored.position.z - posBefore.z,
    );
    report(
      "a reload restores the player's position, hotbar and settings",
      drift < 1.5 && restored.fov === 88 && restored.hotbar[0] === 29 && restored.flying,
      `moved ${drift.toFixed(2)} blocks, fov=${restored.fov}, slot 1=${restored.hotbar[0]}, flying=${restored.flying}`,
    );
    const edited = target
      ? await page.evaluate((t) => window.__mc.blockAt(t.x, t.y, t.z), target)
      : -1;
    report("the reload also keeps the world edits", edited === 0, `broken block is id ${edited}`);
  }
  await page.close();

  // ---- the interface speaks French when asked to ----
  const frenchPage = await openPage("french", `${BASE_URL}?seed=2026&lang=fr&quality=low&view=3`);
  await waitForWorld(frenchPage, 5);
  const french = await frenchPage.evaluate(() => ({
    lang: document.documentElement.lang,
    play: document.querySelector("#play-button")?.textContent?.trim() ?? "",
    settings: document.querySelector("#settings-button")?.textContent?.trim() ?? "",
    slot: document.querySelector(".hotbar-slot")?.getAttribute("title") ?? "",
  }));
  report(
    "the interface is available in French (menu and block names)",
    french.lang === "fr" &&
      french.play === "Jouer" &&
      french.settings === "Réglages" &&
      french.slot === "herbe",
    JSON.stringify(french),
  );
  await saveScreenshot(frenchPage, "05b-french.png");
  await frenchPage.close();

  // =====================================================================
  // 2. Every graphics tier compiles its shaders and draws a real frame
  // =====================================================================
  for (const tier of ["medium", "high", "ultra"]) {
    const before = consoleErrors.length;
    const tierPage = await openPage(tier, pageUrl(7, `quality=${tier}&view=3&fullres=1`), {
      width: 640,
      height: 360,
    });
    await waitForWorld(tierPage, 5);
    await tierPage.evaluate(() => document.querySelector("#overlay")?.classList.add("hidden"));
    await sleep(4000);
    const tierVariety = await colorVariety(tierPage);
    await saveScreenshot(tierPage, `06-tier-${tier}.png`);
    const errors = consoleErrors.length - before;
    report(
      `the ${tier} tier compiles and renders`,
      tierVariety > 12 && errors === 0,
      `${tierVariety} colors, ${errors} console errors`,
    );
    await tierPage.close();
  }

  // =====================================================================
  // 3. Pointer lock refused -> drag-look fallback
  // =====================================================================
  // Simulates browsers/extensions that silently refuse pointer lock — the
  // exact "I click play and nothing happens" failure. The game must fall
  // back to drag-look and still be fully playable.
  const fallbackPage = await openPage("drag", pageUrl(303), undefined, () => {
    Element.prototype.requestPointerLock = () => Promise.reject(new Error("blocked by test"));
  });
  await waitForWorld(fallbackPage, 25);
  await fallbackPage.click("#play-button");
  await sleep(1200); // watchdog is 600ms
  const fallback = await fallbackPage.evaluate(() => ({
    mode: window.__mc.mode(),
    overlayHidden: document.querySelector("#overlay")?.classList.contains("hidden") ?? false,
  }));
  report(
    "pointer lock blocked -> drag-look fallback engages",
    fallback.mode === "drag" && fallback.overlayHidden,
    `mode=${fallback.mode}, overlay hidden=${String(fallback.overlayHidden)}`,
  );

  if (fallback.mode === "drag") {
    const dist = await walk(fallbackPage);
    report("movement works in drag-look mode", dist > 1, `moved ${dist.toFixed(1)} blocks`);

    // Drag with the left button must rotate the camera.
    const pitchBefore = await fallbackPage.evaluate(() => window.__mc.pitch());
    await fallbackPage.mouse.move(640, 360);
    await fallbackPage.mouse.down({ button: "left" });
    await fallbackPage.mouse.move(640, 500, { steps: 5 });
    await fallbackPage.mouse.up({ button: "left" });
    await sleep(400);
    const pitchAfter = await fallbackPage.evaluate(() => window.__mc.pitch());
    report(
      "left-drag looks around in fallback mode",
      Math.abs(pitchAfter - pitchBefore) > 0.05,
      `pitch ${pitchBefore.toFixed(2)} -> ${pitchAfter.toFixed(2)}`,
    );

    // A quick tap (no drag) must break the block under the crosshair.
    // Steepen the view with a real drag first (synthetic mousemoves are
    // ignored in drag mode unless the button is down — by design).
    await fallbackPage.mouse.move(640, 300);
    await fallbackPage.mouse.down({ button: "left" });
    await fallbackPage.mouse.move(640, 700, { steps: 8 });
    await fallbackPage.mouse.up({ button: "left" });
    await sleep(400);
    const tapTarget = await fallbackPage.evaluate(() => window.__mc.target());
    if (tapTarget) {
      await fallbackPage.mouse.move(640, 360);
      await fallbackPage.mouse.down({ button: "left" });
      await fallbackPage.mouse.up({ button: "left" });
      await sleep(500);
      const afterTap = await fallbackPage.evaluate(
        (t) => window.__mc.blockAt(t.x, t.y, t.z),
        tapTarget,
      );
      report("tap breaks a block in fallback mode", afterTap === 0, `block is now id ${afterTap}`);
    } else {
      report("tap breaks a block in fallback mode", false, "no target under crosshair");
    }
    await saveScreenshot(fallbackPage, "07-fallback-mode.png");
  }
  await fallbackPage.close();

  // =====================================================================
  // 4. No WebGL at all -> CPU raycaster
  // =====================================================================
  // Simulates machines where WebGL is unavailable entirely — a real player
  // hit exactly this. The game must boot into the CPU raycaster and be
  // fully playable: render, move, break.
  const cpuPage = await openPage("cpu", pageUrl(404), undefined, () => {
    const original = HTMLCanvasElement.prototype.getContext;
    HTMLCanvasElement.prototype.getContext = function patched(type, ...rest) {
      if (String(type).startsWith("webgl")) return null;
      return original.call(this, type, ...rest);
    };
  });
  await waitForWorld(cpuPage, 25, "loadedChunks");
  const cpuMode = await cpuPage.evaluate(() => window.__mc.renderer());
  report("no WebGL at all -> CPU raycaster engages", cpuMode === "cpu", `renderer=${cpuMode}`);

  if (cpuMode === "cpu") {
    await sleep(1500); // a few frames of rendering
    await cpuPage.evaluate(() => document.querySelector("#overlay")?.classList.add("hidden"));
    await sleep(800);
    await saveScreenshot(cpuPage, "08-cpu-renderer.png");
    const cpuVariety = await colorVariety(cpuPage);
    await cpuPage.evaluate(() => document.querySelector("#overlay")?.classList.remove("hidden"));
    report(
      "CPU render shows real variety (terrain, not a blank frame)",
      cpuVariety > 12,
      `${cpuVariety} distinct quantized colors sampled`,
    );

    await cpuPage.click("#play-button");
    await sleep(1000);
    const cpuDist = await walk(cpuPage);
    report("movement works on the CPU renderer", cpuDist > 1, `moved ${cpuDist.toFixed(1)} blocks`);

    await cpuPage.evaluate(() => {
      document.dispatchEvent(new MouseEvent("mousemove", { movementX: 0, movementY: 2000 }));
    });
    await sleep(500);
    const cpuTarget = await cpuPage.evaluate(() => window.__mc.target());
    if (cpuTarget) {
      await cpuPage.mouse.down({ button: "left" });
      await cpuPage.mouse.up({ button: "left" });
      await sleep(500);
      const afterCpuBreak = await cpuPage.evaluate(
        (t) => window.__mc.blockAt(t.x, t.y, t.z),
        cpuTarget,
      );
      report(
        "breaking works on the CPU renderer",
        afterCpuBreak === 0,
        `block is now id ${afterCpuBreak}`,
      );
    } else {
      report("breaking works on the CPU renderer", false, "no target under crosshair");
    }
    await saveScreenshot(cpuPage, "09-cpu-playing.png");
  }
  await cpuPage.close();

  // =====================================================================
  // 5. Phone: touchscreen only
  // =====================================================================
  // Proves the game detects a touch device, shows on-screen controls, and
  // is fully playable with thumb + drag + tap — no keyboard, no mouse.
  const mobilePage = await openPage("mobile", `${BASE_URL}?seed=505&view=4&lang=en`, {
    width: 390,
    height: 844,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  const touch = (type, x, y, id = 1) =>
    mobilePage.evaluate(
      (a) => {
        const target = document.elementFromPoint(a.x, a.y) ?? document.body;
        target.dispatchEvent(
          new PointerEvent(a.type, {
            pointerId: a.id,
            pointerType: "touch",
            clientX: a.x,
            clientY: a.y,
            bubbles: true,
            cancelable: true,
            isPrimary: true,
          }),
        );
      },
      { type, x, y, id },
    );
  /** A finger pressed on one of the on-screen buttons, found by class. */
  const press = (selector, type = "pointerdown") =>
    mobilePage.evaluate(
      (a) => {
        document.querySelector(a.selector)?.dispatchEvent(
          new PointerEvent(a.type, {
            pointerId: 9,
            pointerType: "touch",
            bubbles: true,
            cancelable: true,
            isPrimary: true,
          }),
        );
      },
      { selector, type },
    );

  await waitForWorld(mobilePage, 9);
  const phoneReadyMs = elapsedMs(mobilePage.bootStart);
  const phone = await mobilePage.evaluate(() => ({
    touch: window.__mc.touch(),
    quality: window.__mc.settings().quality,
    autoJump: window.__mc.settings().autoJump,
  }));
  report(
    "touch device is detected and gets phone-sized defaults",
    phone.touch === true && phone.quality !== "ultra" && phone.autoJump === true,
    JSON.stringify(phone),
  );
  await saveScreenshot(mobilePage, "10-mobile-menu.png");

  await mobilePage.click("#play-button");
  await mobilePage
    .waitForFunction(() => window.__mc.mode() !== "idle", { timeout: 5_000, polling: 100 })
    .catch(() => undefined);
  const active = await mobilePage.evaluate(() => window.__mc.mode());
  report("tapping play starts the game (drag mode) on touch", active === "drag", `mode=${active}`);
  await measureProfile(mobilePage, "phone", phoneReadyMs);

  await until(mobilePage, () => {
    const buttons = document.querySelector(".touch-buttons");
    return buttons !== null && getComputedStyle(buttons).display !== "none";
  });
  const controlsShown = await mobilePage.evaluate(() => {
    const shown = (selector) => {
      const el = document.querySelector(selector);
      return el ? getComputedStyle(el).display !== "none" : false;
    };
    return {
      actions: shown(".touch-buttons"),
      top: shown(".touch-top"),
      jump: shown(".touch-jump"),
      place: shown(".touch-place"),
      pause: shown(".touch-pause"),
    };
  });
  report(
    "on-screen jump, place, inventory and pause buttons are shown",
    Object.values(controlsShown).every(Boolean),
    JSON.stringify(controlsShown),
  );

  // A fortress is an in-world activity: its panel must be reachable
  // without stealing the phone's right-side aiming and top ride controls.
  const siegeMobile = await mobilePage.evaluate(() => {
    const panel = document.querySelector("#siege-panel");
    const controls = document.querySelector(".touch-top");
    const build = [...(panel?.querySelectorAll("button") ?? [])].find((button) =>
      button.textContent?.includes("Build"),
    );
    if (!panel || !controls) return { visible: false, build: false, overlap: true };
    const a = panel.getBoundingClientRect();
    const b = controls.getBoundingClientRect();
    return {
      visible: !panel.hidden && a.width > 0 && a.height > 0,
      build: !!build && !build.hidden,
      overlap: a.left < b.right && a.right > b.left && a.top < b.bottom && a.bottom > b.top,
    };
  });
  report(
    "fortress is offered inside Creative without covering phone controls",
    siegeMobile.visible && siegeMobile.build && !siegeMobile.overlap,
    JSON.stringify(siegeMobile),
  );

  // Joystick: press bottom-left, push up (forward), hold, release.
  const beforeMove = await mobilePage.evaluate(() => window.__mc.position());
  await touch("pointerdown", 110, 560, 1);
  await touch("pointermove", 110, 500, 1);
  await touch("pointermove", 110, 485, 1);
  await until(
    mobilePage,
    (start) => {
      const p = window.__mc.position();
      return Math.hypot(p.x - start.x, p.z - start.z) > 1.5;
    },
    beforeMove,
  );
  await touch("pointerup", 110, 485, 1);
  const afterMove = await mobilePage.evaluate(() => window.__mc.position());
  const moved = Math.hypot(afterMove.x - beforeMove.x, afterMove.z - beforeMove.z);
  report("the joystick moves the player", moved > 1, `moved ${moved.toFixed(1)} blocks`);

  // Look straight down with a long right-side drag (the pitch clamps), so
  // the crosshair lands on whatever the player is standing on, then tap.
  for (let step = 0; step < 9; step++) {
    await touch(step === 0 ? "pointerdown" : "pointermove", 300, 120 + step * 60, 2);
  }
  await touch("pointerup", 300, 600, 2);
  await until(mobilePage, () => window.__mc.target() !== null, undefined, 8_000);
  const mobileTarget = await mobilePage.evaluate(() => window.__mc.target());
  if (mobileTarget) {
    const { before, afterCancel, afterTap } = await mobilePage.evaluate(
      (a) => {
        const target = document.elementFromPoint(a.x, a.y) ?? document.body;
        const opts = {
          pointerType: "touch",
          pointerId: a.id,
          clientX: a.x,
          clientY: a.y,
          bubbles: true,
          cancelable: true,
          isPrimary: true,
        };
        const getBlock = () => window.__mc.blockAt(a.block.x, a.block.y, a.block.z);
        const before = getBlock();
        // Dispatch every pair together so the release is within the tap time limit.
        target.dispatchEvent(new PointerEvent("pointerdown", opts));
        target.dispatchEvent(new PointerEvent("pointercancel", opts));
        const afterCancel = getBlock();
        target.dispatchEvent(new PointerEvent("pointerdown", opts));
        target.dispatchEvent(new PointerEvent("pointerup", opts));
        return { before, afterCancel, afterTap: getBlock() };
      },
      { x: 300, y: 300, id: 3, block: mobileTarget },
    );
    report(
      "cancelling a look touch preserves the targeted block",
      before !== 0 && afterCancel === before,
      `block ${before} -> ${afterCancel}`,
    );
    report(
      "tap breaks the targeted block on touch",
      afterCancel !== 0 && afterTap === 0,
      `block ${afterCancel} -> ${afterTap}`,
    );
  } else {
    report(
      "cancelling a look touch preserves the targeted block",
      false,
      "no target under crosshair",
    );
    report("tap breaks the targeted block on touch", false, "no target under crosshair");
  }
  await saveScreenshot(mobilePage, "11-mobile-playing.png");

  await press(".touch-fly");
  await sleep(200);
  const mobileFlying = await mobilePage.evaluate(() => window.__mc.flying());
  report("the fly button toggles flight on touch", mobileFlying === true);

  await press(".touch-inventory");
  await sleep(300);
  const mobileInventory = await mobilePage.evaluate(() => window.__mc.inventoryOpen());
  report("the inventory button opens the block panel on touch", mobileInventory === true);
  await saveScreenshot(mobilePage, "12-mobile-inventory.png");
  await mobilePage.click('.inventory-cell[data-block="18"]'); // a lantern
  await sleep(300);

  await press(".touch-pause");
  await sleep(300);
  const mobilePaused = await mobilePage.evaluate(() => ({
    mode: window.__mc.mode(),
    hotbar: window.__mc.hotbar(),
  }));
  report(
    "the pause button returns to the menu on touch",
    mobilePaused.mode === "idle" && mobilePaused.hotbar.includes(18),
    `mode=${mobilePaused.mode}`,
  );
  // Reuse the same touch session to test responsive UI navigation at four device sizes.
  await auditTouchViewports(mobilePage, report, until);
  await mobilePage.close();

  const dragonPhone = await openPage(
    "mobile dragon",
    pageUrl(2026, "mode=creative&quality=low&view=3"),
    { width: 390, height: 844, isMobile: true, hasTouch: true },
  );
  await waitForWorld(dragonPhone, 9);
  await dragonPhone.tap("#play-button");
  const catsVisible = await until(dragonPhone, () => {
    const position = window.__mc.position();
    return window.__mc
      .creatures()
      .some(
        (creature) =>
          creature.kind === "cat" &&
          creature.coat === 0 &&
          Math.hypot(creature.position.x - position.x, creature.position.z - position.z) < 9,
      );
  });
  report("the orange cat is near the player in Creative mode", catsVisible);
  const approach = await dragonPhone.touchscreen.touchStart(95, 445);
  await approach.move(95, 394);
  const rideVisible = await until(dragonPhone, () => {
    const button = document.querySelector(".touch-ride");
    return window.__mc.dragon().ready && button?.getBoundingClientRect().width > 0;
  });
  await approach.end();
  report("the dragon mount button is available on a phone", rideVisible);
  if (rideVisible) {
    await dragonPhone.tap(".touch-ride");
    const mounted = await until(dragonPhone, () => window.__mc.dragon().mounted);
    report("tapping the dragon button puts the player in the saddle", mounted);
    if (mounted) {
      const onGround = await dragonPhone.evaluate(() => window.__mc.dragon().position.y);
      const holdFlight = async (button) => {
        const rect = await (await dragonPhone.$(button)).boundingBox();
        return dragonPhone.touchscreen.touchStart(
          rect.x + rect.width / 2,
          rect.y + rect.height / 2,
        );
      };
      const ascend = await holdFlight(".touch-jump");
      const airborne = await until(
        dragonPhone,
        (ground) => {
          const dragon = window.__mc.dragon();
          return dragon.flying && dragon.position.y > ground + 2;
        },
        onGround,
      );
      await ascend.end();
      report("holding ascent takes the dragon into the air", airborne);
      if (airborne) {
        const descend = await holdFlight(".touch-descend");
        const landed = await until(
          dragonPhone,
          () => window.__mc.dragon().grounded && !window.__mc.dragon().flying,
        );
        await descend.end();
        report("holding descent lands the dragon", landed);
        if (landed) {
          await dragonPhone.tap(".touch-ride");
          report(
            "the rider can dismount after landing on a phone",
            await until(dragonPhone, () => !window.__mc.dragon().mounted),
          );
        }
      }
    }
  }
  await dragonPhone.browserContext().close();

  // The drill is a separate creative vehicle: it must not steal the dragon's
  // historic ride button. Exercise real touchscreen controls and world edits.
  const drillPhone = await openPage("drill-phone", pageUrl(733, "quality=low&view=4"), {
    width: 390,
    height: 844,
    deviceScaleFactor: 1,
    isMobile: true,
    hasTouch: true,
  });
  await waitForWorld(drillPhone, 9);
  await drillPhone.tap("#play-button");
  const drillParking = await until(drillPhone, () => window.__mc.drill().exit !== null);
  report("the flying drill finds safe parking in Creative", drillParking);
  if (drillParking) {
    const boardVisible = await until(drillPhone, () => {
      const button = document.querySelector(".touch-drill-ride");
      return (
        button &&
        !button.hidden &&
        button.getBoundingClientRect().width > 0 &&
        /Reach the drill|Board drill/.test(button.textContent)
      );
    });
    report("the flying drill is reachable from the touch toolbar", boardVisible);
    if (boardVisible) {
      await drillPhone.tap(".touch-drill-ride");
      const mountedDrill = await until(drillPhone, () => window.__mc.drill().mounted);
      report("the pilot can board the flying drill on a touch screen", mountedDrill);
      if (mountedDrill) {
        const stage = await drillPhone.evaluate(() => {
          const { position: p, yaw } = window.__mc.drill();
          const cell = {
            x: Math.floor(p.x - Math.sin(yaw) * 2.15),
            y: Math.floor(p.y + 1.24),
            z: Math.floor(p.z - Math.cos(yaw) * 2.15),
          };
          window.__mc.setBlock(cell.x, cell.y, cell.z, 3);
          return cell;
        });
        await drillPhone.tap(".touch-drill");
        const excavated = await until(
          drillPhone,
          (cell) =>
            window.__mc.drill().drilling && window.__mc.blockAt(cell.x, cell.y, cell.z) === 0,
          stage,
        );
        report("the drill cuts a stone voxel with the touch boring control", excavated);
        await drillPhone.tap(".touch-drill-size");
        const resized = await until(drillPhone, () => window.__mc.drill().size === 5);
        report("the drill changes from a 3x3 to a 5x5 tunnel on touch", resized);
        await drillPhone.tap(".touch-drill");
        report(
          "the touch button stops continuous boring",
          await until(drillPhone, () => !window.__mc.drill().drilling),
        );
        const before = await drillPhone.evaluate(() => window.__mc.drill().position.y);
        const ascent = await drillPhone.$eval(".touch-jump", (button) => {
          const rect = button.getBoundingClientRect();
          return { x: rect.x + rect.width / 2, y: rect.y + rect.height / 2 };
        });
        const touch = await drillPhone.touchscreen.touchStart(ascent.x, ascent.y);
        const tookOff = await until(
          drillPhone,
          (y) => window.__mc.drill().flying && window.__mc.drill().position.y > y + 0.7,
          before,
        );
        await touch.end();
        report("the flying drill takes off with the touch ascent button", tookOff);
      }
    }
  }
  await drillPhone.browserContext().close();

  const drillDesktop = await openPage("drill-desktop", pageUrl(733, "quality=low&view=4"));
  await waitForWorld(drillDesktop, 9);
  await drillDesktop.click("#play-button");
  await until(drillDesktop, () => window.__mc.mode() !== "idle");
  await drillDesktop.keyboard.press("KeyY");
  const mountedOnDesktop = await until(drillDesktop, () => window.__mc.drill().mounted);
  report("Y reaches and boards the drill from the desktop spawn", mountedOnDesktop);
  if (mountedOnDesktop) {
    await drillDesktop.keyboard.press("KeyJ");
    const started = await until(drillDesktop, () => window.__mc.drill().drilling);
    await drillDesktop.mouse.click(800, 250);
    const latched = await drillDesktop.evaluate(() => window.__mc.drill().drilling);
    report("a mouse release preserves continuous boring started by J", started && latched);
    await drillDesktop.keyboard.press("KeyJ");
    const stoppedByKey = await until(drillDesktop, () => !window.__mc.drill().drilling);
    report("J stops the drill on desktop", stoppedByKey);

    const departure = await drillDesktop.evaluate(() => window.__mc.drill().position.y);
    await drillDesktop.keyboard.down("Space");
    const tookOff = await until(
      drillDesktop,
      (startY) => window.__mc.drill().flying && window.__mc.drill().position.y > startY + 1,
      departure,
    );
    await drillDesktop.keyboard.up("Space");
    const separateMounts =
      tookOff &&
      (await until(drillDesktop, () => {
        const { position, renderedPosition, mounted } = window.__mc.dragon();
        return (
          window.__mc.renderer() === "webgl" &&
          !mounted &&
          position !== null &&
          renderedPosition !== null &&
          Math.hypot(
            renderedPosition.x - position.x,
            renderedPosition.y - position.y,
            renderedPosition.z - position.z,
          ) < 0.01
        );
      }));
    report("the dragon stays at its own rendered position during drill flight", separateMounts);
  }
  await drillDesktop.browserContext().close();

  for (const renderer of ["webgl", "cpu"]) {
    const disableWebGL = () => {
      const original = HTMLCanvasElement.prototype.getContext;
      HTMLCanvasElement.prototype.getContext = function patched(type, ...rest) {
        if (String(type).startsWith("webgl")) return null;
        return original.call(this, type, ...rest);
      };
    };
    const lampPage = await openPage(
      `${renderer}-drill-lamp`,
      pageUrl(733, "quality=low&view=4"),
      undefined,
      renderer === "cpu" ? disableWebGL : undefined,
    );
    await waitForWorld(lampPage, 9);
    await lampPage.click("#play-button");
    await until(lampPage, () => window.__mc.mode() !== "idle");
    await lampPage.keyboard.press("KeyY");
    const mounted = await until(
      lampPage,
      (expected) => window.__mc.drill().mounted && window.__mc.renderer() === expected,
      renderer,
    );
    if (mounted) await checkDrillLamp(lampPage, renderer);
    else report(`${renderer} headlamp scenario can mount the drill`, false);
    await lampPage.browserContext().close();
  }

  // =====================================================================
  // 6. Installed build: boots with the network gone
  // =====================================================================
  const tablet = await openPage("tablet", pageUrl(505, "view=4"), {
    width: 1024,
    height: 768,
    deviceScaleFactor: 2,
    isMobile: true,
    hasTouch: true,
  });
  await waitForWorld(tablet, 9);
  const tabletReadyMs = elapsedMs(tablet.bootStart);
  await tablet.tap("#play-button");
  const tabletReady = await until(tablet, () => window.__mc.mode() === "drag", undefined);
  report("tablet starts via a touchscreen tap", tabletReady);
  await measureProfile(tablet, "tablet", tabletReadyMs);
  await tablet.browserContext().close();

  const offlinePage = await openPage("offline", new URL("privacy.html", BASE_URL).href);
  await offlinePage.evaluate(async () => {
    await window.caches.open("other-app-regression-cache");
  });
  await offlinePage.goto(pageUrl(606), { waitUntil: "domcontentloaded" });
  await waitForWorld(offlinePage, 5);
  const controlled = await offlinePage
    .evaluate(async () => {
      if (!("serviceWorker" in navigator)) return false;
      await navigator.serviceWorker.ready;
      // The first load isn't controlled until the worker claims the page.
      for (let i = 0; i < 50 && !navigator.serviceWorker.controller; i++) {
        await new Promise((r) => setTimeout(r, 100));
      }
      return navigator.serviceWorker.controller !== null;
    })
    .catch(() => false);
  report("the service worker installs and takes control", controlled === true);
  if (controlled) {
    const unrelatedCache = await offlinePage.evaluate(() =>
      window.caches.has("other-app-regression-cache"),
    );
    report("the service worker preserves unrelated origin caches", unrelatedCache);
    await offlinePage.setOfflineMode(true);
    await offlinePage.reload({ waitUntil: "domcontentloaded" }).catch(() => undefined);
    const offlineOk = await waitForWorld(offlinePage, 5)
      .then(() => true)
      .catch(() => false);
    report("the game boots and builds the world with no network", offlineOk);
    await offlinePage.setOfflineMode(false);
  }
  await offlinePage.close();

  // =====================================================================
  // 7. Adventure mode: dig for blocks, craft, keep a journal
  // =====================================================================
  const adventure = await openPage("adventure", `${pageUrl(707)}&mode=adventure`);
  await waitForWorld(adventure, 25);
  await adventure.click("#play-button");
  await sleep(800);
  const startMode = await adventure.evaluate(() => ({
    mode: window.__mc.gameMode(),
    bag: window.__mc.bag(),
    counts: document.querySelectorAll(".hotbar-count").length,
  }));
  report(
    "Adventure starts with an empty bag and counted hotbar slots",
    startMode.mode === "adventure" &&
      Object.keys(startMode.bag).length === 0 &&
      startMode.counts === 9,
    JSON.stringify(startMode),
  );
  report(
    "The First Night shows a first wood-gathering goal in Adventure",
    await until(adventure, () => {
      const card = document.querySelector("#first-night");
      return !card?.hidden && card?.textContent?.includes("tree trunk");
    }),
  );

  await adventure.evaluate(() => window.__mc.setLook(0, -Math.PI / 2));
  report(
    "Adventure explains the held mouse button when aiming at a block",
    await until(adventure, () => {
      const hint = document.querySelector("#dig-hint");
      return !hint?.hidden && hint?.textContent === "Hold left click to dig";
    }),
  );

  // Headless pointer lock can recenter the synthetic mouse. Hold the button
  // from inside the page so a CDP mouse move cannot shift this exact target.
  const ground = await adventure.evaluate(() => {
    const canvas = document.pointerLockElement;
    if (!canvas) return null;
    window.__mc.setLook(0, -Math.PI / 2);
    const target = window.__mc.target();
    if (!target) return null;
    const { x, y, z } = target;
    const id = window.__mc.blockAt(x, y, z);
    canvas.dispatchEvent(new MouseEvent("mousedown", { button: 0, buttons: 1, bubbles: true }));
    return { ...target, id, partWay: window.__mc.blockAt(x, y, z) };
  });
  const progressSeen = await until(adventure, () => {
    const bar = document.querySelector("#dig-progress");
    return !bar?.hidden && bar?.value > 0 && bar.value < 1;
  });
  const dug =
    ground !== null &&
    (await until(adventure, (g) => window.__mc.blockAt(g.x, g.y, g.z) === 0, ground));
  await adventure.evaluate(() => {
    document.dispatchEvent(new MouseEvent("mouseup", { button: 0, bubbles: true }));
  });
  const afterDig = await adventure.evaluate(() => window.__mc.bag());
  const gathered = Object.values(afterDig).reduce((a, b) => a + b, 0);
  report(
    "a visible progress bar advances while digging and hides on release",
    progressSeen &&
      (await until(adventure, () => document.querySelector("#dig-progress")?.hidden === true)),
  );
  report(
    "holding the button digs through the ground, and the blocks land in the bag",
    ground !== null &&
      !NOT_GROUND.includes(ground.id) &&
      ground.partWay === ground.id &&
      dug &&
      gathered >= 1,
    `target ${JSON.stringify(ground)}, dug=${dug}, bag ${JSON.stringify(afterDig)}`,
  );

  // Flight is a Creative thing.
  const tookFlight = await doubleTapJump(adventure);
  report("double-tapping jump does not take off in Adventure", tookFlight === false);

  const ore = await adventure.evaluate(() => {
    window.__mc.setLook(0, -Math.PI / 2);
    const target = window.__mc.target();
    if (target) window.__mc.setBlock(target.x, target.y, target.z, 20);
    return target;
  });
  const needsPick = await until(adventure, () =>
    document.querySelector("#dig-hint")?.textContent?.includes("Craft a shard pick"),
  );
  await adventure.evaluate(() => {
    document.pointerLockElement?.dispatchEvent(
      new MouseEvent("mousedown", { button: 0, buttons: 1, bubbles: true }),
    );
  });
  await sleep(2000);
  const oreStillIntact = await adventure.evaluate((target) => {
    document.dispatchEvent(new MouseEvent("mouseup", { button: 0, bubbles: true }));
    return target !== null && window.__mc.blockAt(target.x, target.y, target.z) === 20;
  }, ore);
  report("gold stays intact without a pick and the game explains why", needsPick && oreStillIntact);

  // Crafting: two logs in the bag, one becomes four planks.
  const aimingPitch = await adventure.evaluate(() => window.__mc.pitch());
  await adventure.evaluate(() => window.__mc.give(6, 2));
  await adventure.keyboard.press("KeyE");
  await sleep(400);
  await adventure.click('.tab[data-tab="craft"]');
  await sleep(200);
  await saveScreenshot(adventure, "13-crafting.png");
  const disabledBefore = await adventure.evaluate(
    () => document.querySelector('.recipe[data-recipe="lantern"]')?.disabled ?? null,
  );
  await adventure.click('.recipe[data-recipe="planks-oak"]');
  await sleep(300);
  const afterCraft = await adventure.evaluate(() => window.__mc.bag());
  report(
    "a recipe turns one log into four planks, and unaffordable recipes are disabled",
    afterCraft["6"] === 1 && afterCraft["14"] === 4 && disabledBefore === true,
    JSON.stringify(afterCraft),
  );

  await adventure.evaluate(() => window.__mc.give(15, 2));
  await adventure.click('.recipe[data-recipe="mining-pick"]');
  const tool = await adventure.evaluate(() => ({
    bag: window.__mc.bag(),
    disabled: document.querySelector('.recipe[data-recipe="mining-pick"]')?.disabled,
  }));
  report(
    "the pick recipe uses two planks and two stones and equips one pick",
    tool.bag["mining-pick"] === 1 &&
      tool.bag["14"] === 2 &&
      tool.bag["15"] === undefined &&
      tool.disabled === true,
    JSON.stringify(tool),
  );

  await adventure.click('.tab[data-tab="journal"]');
  await sleep(200);
  await saveScreenshot(adventure, "14-journal.png");
  const found = await adventure.evaluate(() => ({
    list: window.__mc.discoveries(),
    shown: document.querySelectorAll(".journal-entry.found").length,
  }));
  const inventoryPitch = await adventure.evaluate(() => {
    document.dispatchEvent(new MouseEvent("mousemove", { movementY: 120, bubbles: true }));
    return window.__mc.pitch();
  });
  report("moving the mouse in the inventory keeps the mining aim", inventoryPitch === aimingPitch);
  report(
    "the journal records the first dig and the first craft",
    found.list.includes("first-dig") && found.list.includes("craft") && found.shown >= 2,
    JSON.stringify(found.list),
  );

  await adventure.keyboard.press("KeyE");
  await sleep(300);
  const relocked = await until(adventure, () => document.pointerLockElement !== null);
  await adventure.evaluate(() => {
    document.pointerLockElement?.dispatchEvent(
      new MouseEvent("mousedown", { button: 0, buttons: 1, bubbles: true }),
    );
  });
  const minedGold = relocked && (await until(adventure, () => window.__mc.bag()["20"] === 1));
  await adventure.evaluate(() => {
    document.dispatchEvent(new MouseEvent("mouseup", { button: 0, bubbles: true }));
  });
  report("the equipped pick lets the player mine and collect the gold", minedGold);

  await adventure.evaluate(() => document.exitPointerLock());
  await sleep(400);
  await adventure.reload({ waitUntil: "domcontentloaded" });
  await waitForWorld(adventure, 9);
  const kept = await adventure.evaluate(() => ({
    bag: window.__mc.bag(),
    found: window.__mc.discoveries().length,
  }));
  report(
    "the bag, equipped pick, and journal survive a reload",
    kept.bag["14"] === 2 &&
      kept.bag["mining-pick"] === 1 &&
      kept.bag["20"] === 1 &&
      kept.found >= 2,
    JSON.stringify(kept),
  );
  await adventure.click("#play-button");
  const buildingGoal = await until(adventure, () =>
    document.querySelector("#first-night")?.textContent?.includes("Build a roof"),
  );
  report("The First Night resumes after crafting the pick", buildingGoal);
  await adventure.evaluate(() => {
    const game = window.__mc;
    const p = game.position();
    const x = Math.floor(p.x) + 5;
    const z = Math.floor(p.z) + 5;
    const y = game.groundAt(x, z) + 3;
    for (let dx = -1; dx <= 1; dx++) {
      for (let dz = -2; dz <= 1; dz++) {
        game.setBlock(x + dx, y - 1, z + dz, 14, true);
        game.setBlock(x + dx, y, z + dz, 0, true);
        game.setBlock(x + dx, y + 1, z + dz, 0, true);
        game.setBlock(x + dx, y + 2, z + dz, 14, true);
      }
    }
    for (const [dx, dz] of [
      [-1, 0],
      [1, 0],
      [0, -2],
    ]) {
      game.setBlock(x + dx, y, z + dz, 14, true);
      game.setBlock(x + dx, y + 1, z + dz, 14, true);
    }
    game.setBlock(x, y, z - 1, 38, true);
    game.teleport(x + 0.5, y + 0.02, z + 0.5, 0, -0.55);
    game.setTime(0.52);
  });
  report(
    "A player-built refuge with an open entrance qualifies before dusk",
    await until(adventure, () =>
      document.querySelector("#first-night")?.textContent?.includes("Shelter ready"),
    ),
  );
  await adventure.evaluate(() => window.__mc.setTime(0.83));
  const insideAtNight = await until(adventure, () =>
    document.querySelector("#first-night")?.textContent?.includes("Stay sheltered until dawn"),
  );
  if (insideAtNight) {
    await adventure.evaluate(() => {
      const canvas = document.pointerLockElement ?? document.querySelector("#app canvas");
      canvas?.dispatchEvent(new MouseEvent("mousedown", { button: 2, buttons: 2, bubbles: true }));
      document.dispatchEvent(new MouseEvent("mouseup", { button: 2, bubbles: true }));
    });
  }
  const gotMap =
    insideAtNight &&
    (await until(
      adventure,
      () => document.querySelector("#first-night-title")?.textContent?.includes("Watchers"),
      undefined,
      8_000,
    ));
  report("Sleeping in the refuge awards the directional map at dawn", gotMap);
  if (gotMap) {
    await adventure.reload({ waitUntil: "domcontentloaded" });
    await waitForWorld(adventure, 9);
    await adventure.click("#play-button");
    const keptMap = await until(adventure, () =>
      document.querySelector("#first-night-title")?.textContent?.includes("Watchers"),
    );
    const location = await adventure.evaluate(
      () => JSON.parse(window.localStorage.getItem("voxel-world:player:v2:707"))?.firstNight?.ruin,
    );
    const visited =
      keptMap &&
      location &&
      (await until(
        adventure,
        (ruin) => {
          window.__mc.teleport(ruin.x + 0.5, ruin.y + 1.02, ruin.z + 0.5, 0, 0);
          return window.__mc.blockAt(ruin.x - 1, ruin.y + 1, ruin.z - 1) === 35;
        },
        location,
      ));
    report(
      "The map survives reload and leads to mineable copper at a streamed ruin",
      visited && (await until(adventure, () => document.querySelector("#first-night")?.hidden)),
    );
  }
  await adventure.close();

  const pasture = await openPage("pasture", pageUrl(2026, "mode=adventure&quality=low&view=3"));
  await waitForWorld(pasture, 9);
  await pasture.click("#play-button");
  const cowNearby = () => window.__mc.creatures().some((creature) => creature.kind === "cow");
  let cowsFound = false;
  for (let site = 0; site < 3 && !cowsFound; site++) {
    await pasture.evaluate((skip) => {
      const api = window.__mc;
      const plain = api.locate(2, skip);
      if (plain) api.teleport(plain.x + 0.5, plain.h + 1.025, plain.z + 0.5, 0, 0);
      api.setTime(0.3);
    }, site);
    cowsFound = await until(pasture, cowNearby, undefined, 6_000);
  }
  report("brown cows appear in a daytime Adventure pasture", cowsFound);
  await pasture.evaluate(() => window.__mc.setTime(0.83));
  const minerFound = await until(pasture, () =>
    window.__mc
      .creatures()
      .some((creature) => creature.kind === "roamer" && creature.variant === "miner"),
  );
  report("the original miner zombie joins the nocturnal encounters", minerFound);
  await pasture.evaluate(() => window.__mc.setTime(0.1));
  report(
    "the miner zombie disappears at dawn while the cows remain",
    cowsFound &&
      minerFound &&
      (await until(pasture, () => {
        const group = window.__mc.creatures();
        return (
          group.some((creature) => creature.kind === "cow") &&
          group.every((creature) => creature.kind !== "roamer")
        );
      })),
  );
  await pasture.browserContext().close();

  // A real in-world fortress smoke test: place it through the same button
  // as a player, verify the crystal voxel, reload, then launch the first wave.
  // Distinct from tests of the menu or the pure siege state machine.
  const fortressPage = await openPage(
    "fortress",
    `${BASE_URL}?seed=2026&quality=low&view=3&lang=en`,
  );
  await waitForWorld(fortressPage, 9);
  await fortressPage.click("#play-button");
  await until(fortressPage, () => document.querySelector("#siege-panel")?.hidden === false);
  await fortressPage.evaluate(() => {
    window.confirm = () => true;
    document.querySelector("#siege-panel button")?.click();
  });
  const created = await until(
    fortressPage,
    () =>
      window.__mc.siege() !== null &&
      window.localStorage.getItem("voxel-world:fortress:v1:2026") !== null,
    undefined,
    30000,
  );
  report("fortress can be built from Creative within the existing world", created);
  const inspectDefenseLines = () =>
    fortressPage.evaluate(() => {
      const raw = window.localStorage.getItem("voxel-world:fortress:v1:2026");
      if (!raw) return;
      const { x, y, z } = JSON.parse(raw);
      window.__mc.teleport(x + 47.5, y + 8, z + 32.5, 0, 0);
    });
  if (created) {
    await inspectDefenseLines();
    const crystalReady = await until(
      fortressPage,
      () => {
        const raw = window.localStorage.getItem("voxel-world:fortress:v1:2026");
        if (!raw) return false;
        const site = JSON.parse(raw);

        return (
          site.layout === "ravine" &&
          window.__mc.blockAt(site.x + 47, site.y + 10, site.z + 62) === 21
        );
      },
      undefined,
      60000,
    );
    report("the generated fortress has a physical central crystal block", crystalReady);
    await fortressPage.reload({ waitUntil: "domcontentloaded" });
    await waitForWorld(fortressPage, 9);
    await inspectDefenseLines();
    const persisted = await until(
      fortressPage,
      () => {
        const raw = window.localStorage.getItem("voxel-world:fortress:v1:2026");
        if (!raw || window.__mc.siege() === null) return false;
        const site = JSON.parse(raw);

        return (
          site.layout === "ravine" &&
          window.__mc.blockAt(site.x + 47, site.y + 10, site.z + 62) === 21
        );
      },
      undefined,
      60000,
    );
    report("the fortress survives a reload in the same free world", persisted);
    await fortressPage.click("#play-button");
    await until(fortressPage, () => window.__mc.mode() !== "idle", undefined, 10000);
    // Starting via the normal shortcut opens the shop even with the mouse captured.
    await fortressPage.keyboard.press("KeyN");
    const siegeStarted = await until(
      fortressPage,
      () => window.__mc.siege()?.phase === "preparation",
      undefined,
      6000,
    );
    const siegeDebug = await fortressPage.evaluate(() => {
      const raw = window.localStorage.getItem("voxel-world:fortress:v1:2026");
      const site = raw ? JSON.parse(raw) : null;
      const position = window.__mc.position();
      const start = document.querySelector('#siege-panel [data-action="start"]');
      return {
        mode: window.__mc.mode(),
        phase: window.__mc.siege()?.phase,
        distance: site ? Math.hypot(position.x - (site.x + 47), position.z - (site.z + 47)) : null,
        startHidden: start?.hidden,
        pointerUnlocked: document.pointerLockElement === null,
        panelHidden: document.querySelector("#siege-panel")?.hidden,
      };
    });
    report(
      "players launch zombie waves from inside their free world",
      siegeStarted,
      JSON.stringify(siegeDebug),
    );
    if (siegeStarted) {
      const closedSiegeGates = await until(
        fortressPage,
        () => {
          const raw = window.localStorage.getItem("voxel-world:fortress:v1:2026");
          if (!raw) return false;
          const site = JSON.parse(raw);
          return (
            window.__mc.blockAt(site.x + 47, site.y + 3, site.z + 8) === 14 &&
            window.__mc.blockAt(site.x + 47, site.y + 6, site.z + 26) === 14 &&
            window.__mc.blockAt(site.x + 47, site.y + 9, site.z + 44) === 14 &&
            document
              .querySelector("#siege-panel .siege-status")
              ?.textContent.includes("1/4 First rampart") &&
            window.__mc.siege()?.front === "south"
          );
        },
        undefined,
        10000,
      );
      report("all three raised gates close and the first defense line is shown", closedSiegeGates);
      const shopVisible = await until(
        fortressPage,
        () =>
          document.querySelector("#siege-armory")?.open === true &&
          window.document.pointerLockElement === null &&
          document.querySelectorAll("#siege-armory [data-offer]").length === 5 &&
          window.__mc.siege()?.armory.coins === 100,
      );
      report("fortress armory is available during preparation with starting coins", shopVisible);
      if (shopVisible) {
        await fortressPage.click('#siege-armory [data-offer="sword"]');
        const purchased = await until(
          fortressPage,
          () =>
            window.__mc.siege()?.armory.swordTier === 1 && window.__mc.siege()?.armory.coins === 0,
        );
        report("buying a siege sword spends coins and increases its rank", purchased);
      }
      const shoppingPaused = await fortressPage.evaluate(() => {
        const before = window.__mc.siege()?.timer;
        window.__mc.advanceSiege(30);
        return (
          window.__mc.siege()?.phase === "preparation" && window.__mc.siege()?.timer === before
        );
      });
      report("the siege clock waits while the armory is open", shoppingPaused);
      await fortressPage.click("#siege-armory .siege-shop-resume");
      await fortressPage.keyboard.press("KeyU");
      const reopened = await until(
        fortressPage,
        () => document.querySelector("#siege-armory")?.open,
      );
      report("U reopens the armory without freeing the mouse with M", reopened);
      if (reopened) await fortressPage.click("#siege-armory .siege-shop-resume");
      await fortressPage.evaluate(() => window.__mc.advanceSiege(65, true));
      const betweenWaves = await until(
        fortressPage,
        () =>
          window.__mc.siege()?.phase === "intermission" &&
          document.querySelector("#siege-armory")?.open === true,
      );
      report("winning the first wave opens the armory between waves", betweenWaves);
      if (betweenWaves) {
        const beforeArrows = await fortressPage.evaluate(() => window.__mc.siege()?.arrows);
        await fortressPage.click('#siege-armory [data-offer="arrows"]');
        const boughtArrows = await until(
          fortressPage,
          (before) => window.__mc.siege()?.arrows === before + 32,
          beforeArrows,
        );
        report("arrows can be bought between waves", boughtArrows);
        await fortressPage.click("#siege-armory .siege-shop-resume");
      }
      await fortressPage.evaluate(() => {
        for (let tick = 0; tick < 1600; tick++) {
          window.__mc.advanceSiege(0.1);
          if (window.__mc.siege()?.retreatSeconds > 0) break;
        }
      });
      const retreatVisible = await until(
        fortressPage,
        () => {
          const summary = document.querySelector("#siege-panel .siege-status")?.textContent;
          return summary?.includes("Fall back:") && summary.includes("2/4 Middle bastion");
        },
        undefined,
        10000,
      );
      report(
        "the first breach shows the retreat timer and names the next defense line",
        retreatVisible,
      );
      await fortressPage.evaluate(() => window.__mc.advanceSiege(240));
      const resultsVisible = await until(fortressPage, () => {
        const summary = document.querySelector("#siege-result-details")?.textContent;
        return (
          window.__mc.siege()?.phase === "defeat" &&
          document.querySelector("#siege-result")?.open &&
          summary?.includes("Wave 2/10") &&
          summary.includes("Crystal 0/600 HP") &&
          window.__mc.siege()?.kills === 28
        );
      });
      report("defeat opens a recap with wave, crystal health and kills", resultsVisible);
      const restoredGates = await until(fortressPage, () => {
        const raw = window.localStorage.getItem("voxel-world:fortress:v1:2026");
        if (!raw) return false;
        const site = JSON.parse(raw);
        return (
          window.__mc.blockAt(site.x + 47, site.y + 3, site.z + 8) === 0 &&
          window.__mc.blockAt(site.x + 47, site.y + 6, site.z + 26) === 0 &&
          window.__mc.blockAt(site.x + 47, site.y + 9, site.z + 44) === 0
        );
      });
      report("finishing the siege opens all three gates without permanent damage", restoredGates);
      if (resultsVisible) {
        const savedFortress = await fortressPage.evaluate(() => ({
          fortress: window.localStorage.getItem("voxel-world:fortress:v1:2026"),
          edits: window.localStorage.getItem("voxel-world:edits:v2:2026"),
        }));
        await fortressPage.click('#siege-result [data-action="replay"]');
        const replayed = await until(
          fortressPage,
          ({ fortress, edits }) => {
            const r = window.__mc.siege();
            return (
              window.__mc.seed === 2026 &&
              r?.phase === "preparation" &&
              r.wave === 0 &&
              r.crystal === r.maxCrystal &&
              r.keepGate?.health === r.keepGate?.maxHealth &&
              r.armory.coins === 100 &&
              r.armory.swordTier === 0 &&
              r.arrows === 32 &&
              document.querySelector("#siege-result")?.open === false &&
              document.querySelector("#siege-armory")?.open === true &&
              window.localStorage.getItem("voxel-world:fortress:v1:2026") === fortress &&
              window.localStorage.getItem("voxel-world:edits:v2:2026") === edits
            );
          },
          savedFortress,
        );
        report("Play again resets the siege, keeps the world, and reopens preparation", replayed);
        await fortressPage.click("#siege-armory .siege-shop-resume");
        const combat = await fortressPage.evaluate(() => {
          window.__mc.advanceSiege(21);
          const enemy = window.__mc.siegeFight().enemy;
          if (!enemy) return null;
          const { x, y, z } = enemy.position;
          for (let bx = Math.floor(x) - 1; bx <= Math.floor(x) + 1; bx++) {
            for (let bz = Math.floor(z) - 5; bz <= Math.floor(z) + 1; bz++) {
              for (let by = Math.floor(y); by <= Math.floor(y) + 2; by++) {
                window.__mc.setBlock(bx, by, bz, 0);
              }
            }
          }
          window.__mc.teleport(x, y, z - 4, Math.PI, Math.atan2(-0.67, 4));
          window.dispatchEvent(new window.KeyboardEvent("keydown", { code: "KeyG", key: "g" }));
          window.__mc.advanceSiege(0.1);
          const drawn = window.__mc.siegeFight().draw > 0;
          window.__mc.advanceSiege(0.1);
          const flown = window.__mc.siegeFight().flying === 1;
          window.__mc.advanceSiege(0.2);
          const impact = window.__mc.siegeFight().enemy;
          return {
            drawn,
            flown,
            impact: impact?.health < enemy.health && impact.stuck === 1 && impact.flinch > 0,
          };
        });
        const bowRendered = await until(
          fortressPage,
          () => window.__mc.siegeFight().bowVisible && window.__mc.siegeFight().rendered > 0,
        );
        report(
          "the bow draws and releases a rendered arrow that lodges in a recoiling zombie",
          Boolean(combat?.drawn && combat.flown && combat.impact && bowRendered),
          JSON.stringify(combat),
        );
        const attacked = await fortressPage.evaluate(() => {
          const enemy = window.__mc.siegeFight().enemy;
          if (!enemy) return false;
          const before = window.__mc.siege();
          const { x, y, z } = enemy.position;
          window.__mc.teleport(x, y, z - 0.6, Math.PI, 0);
          window.__mc.advanceSiege(0.7);
          const after = window.__mc.siege();
          return after.defenderHealth < before.defenderHealth && after.crystal === before.crystal;
        });
        report("a nearby zombie hits the defender while crystal health stays the same", attacked);
      }
    }
    // Reuse the same saved fort on a touch viewport with native browser taps.
    await fortressPage.setViewport({
      width: 844,
      height: 390,
      deviceScaleFactor: 1,
      isMobile: true,
      hasTouch: true,
      isLandscape: true,
    });
    await fortressPage.reload({ waitUntil: "domcontentloaded" });
    await waitForWorld(fortressPage, 9);
    await inspectDefenseLines();
    await fortressPage.tap("#play-button");
    await fortressPage.waitForSelector('#siege-panel [data-action="start"]', { visible: true });
    await fortressPage.tap('#siege-panel [data-action="start"]');
    const touchShop = await until(fortressPage, () => {
      const dialog = document.querySelector("#siege-armory");
      const bounds = dialog?.getBoundingClientRect();
      return dialog?.open && bounds?.top >= 0 && bounds?.bottom <= window.innerHeight;
    });
    report("the armory fits and opens with touch on a landscape phone", touchShop);
    if (touchShop) {
      await fortressPage.tap('#siege-armory [data-offer="sword"]');
      await fortressPage.tap("#siege-armory .siege-shop-resume");
      const touchPurchase = await until(
        fortressPage,
        () =>
          window.__mc.siege()?.armory.swordTier === 1 &&
          document.querySelector("#siege-armory")?.open === false,
      );
      report("touch buys an upgrade and returns to the siege", touchPurchase);
      await fortressPage.setViewport({
        width: 768,
        height: 1024,
        deviceScaleFactor: 1,
        isMobile: true,
        hasTouch: true,
      });
      await fortressPage.waitForSelector('#siege-panel [aria-controls="siege-armory"]', {
        visible: true,
      });
      await fortressPage.tap('#siege-panel [aria-controls="siege-armory"]');
      report(
        "the visible armory button opens the shop on a portrait tablet",
        await until(fortressPage, () => document.querySelector("#siege-armory")?.open),
      );
      await fortressPage.tap("#siege-armory .siege-shop-resume");
      await fortressPage.evaluate(() => window.__mc.advanceSiege(21));
      const arrowsBefore = await fortressPage.evaluate(() => window.__mc.siege()?.arrows);
      await fortressPage.waitForSelector('#siege-panel [data-action="shoot"]', { visible: true });
      await fortressPage.tap('#siege-panel [data-action="shoot"]');
      report(
        "the tablet fire button uses the visible siege bow and spends one arrow",
        await until(
          fortressPage,
          (arrows) =>
            window.__mc.siegeFight().bowVisible && window.__mc.siege()?.arrows === arrows - 1,
          arrowsBefore,
        ),
      );
    }
  }
  await fortressPage.browserContext().close();

  // Named-world menu must preserve old saves and open a fresh Adventure world.
  const library = await openPage("world-library", pageUrl(991291, "quality=low&view=4"));
  await waitForWorld(library, 5);
  await library.click("#world-button");
  const legacyListed = await library.evaluate(
    () =>
      document.querySelectorAll(".world-card").length >= 1 &&
      document.querySelector(".world-card.current h3")?.textContent === "World 991291",
  );
  report("world library lists the current legacy-compatible save", legacyListed);
  await library.type('.world-screen input[aria-label="World name"]', "Family castle");
  await library.type(
    '.world-screen input[placeholder="Seed (optional, random if blank)"]',
    "991292",
  );
  await library.select('.world-screen select[aria-label="Game mode"]', "adventure");
  await library.click(".world-screen .seed-form .primary");
  const openedNew = await until(
    library,
    () => window.__mc?.seed === 991292 && window.__mc?.gameMode() === "adventure",
    undefined,
    15000,
  );
  report("creating a named Adventure world opens its unique seed", openedNew);
  if (openedNew) {
    await library.click("#world-button");
    const savesKept = await library.evaluate(() => {
      const registry = JSON.parse(window.localStorage.getItem("cube-family:world-registry:v1"));
      return (
        registry.worlds.some((w) => w.seed === 991291) &&
        registry.worlds.some((w) => w.seed === 991292 && w.name === "Family castle") &&
        document.querySelectorAll(".world-card").length >= 2 &&
        Boolean(window.localStorage.getItem("voxel-world:player:v2:991291"))
      );
    });
    report("world library keeps the earlier save after creating a second world", savesKept);
    const transfer = await library.evaluate(() => {
      const input = document.querySelector('.world-transfer input[type="file"]');
      if (!input) return false;
      const archive = {
        format: "cube-family-world",
        version: 1,
        world: { seed: 991293, name: "Restored forest", mode: "adventure" },
        saves: {
          player: JSON.stringify({
            x: 5,
            y: 70,
            z: 5,
            yaw: 0,
            pitch: 0,
            flying: false,
            time: 24,
            hotbar: [],
            slot: 0,
            mode: "adventure",
          }),
          edits: "{}",
          fortress: null,
        },
      };
      Object.defineProperty(input, "files", {
        configurable: true,
        value: [
          new window.File([JSON.stringify(archive)], "backup.json", { type: "application/json" }),
        ],
      });
      input.dispatchEvent(new Event("change", { bubbles: true }));
      return true;
    });
    const restored =
      transfer &&
      (await until(library, () => {
        const registry = JSON.parse(window.localStorage.getItem("cube-family:world-registry:v1"));
        return (
          registry.worlds.some(
            (world) => world.seed === 991293 && world.name === "Restored forest",
          ) &&
          window.localStorage.getItem("voxel-world:edits:v2:991293") === "{}" &&
          document.querySelectorAll(".world-card").length >= 3
        );
      }));
    report("importing a valid world backup adds a third playable world", Boolean(restored));
  }
  await library.browserContext().close();

  const saveErrors = await openPage("save-errors", pageUrl(991294, "quality=low&view=3"));
  await saveErrors.waitForFunction(() => Boolean(window.__mc));
  const fullWarning = await saveErrors.evaluate(() => {
    const setItem = window.Storage.prototype.setItem;
    window.Storage.prototype.setItem = function (key, value) {
      if (key === "voxel-world:edits:v2:991294") {
        throw new window.DOMException("test quota", "QuotaExceededError");
      }
      return setItem.call(this, key, value);
    };
    window.restoreTestStorage = () => (window.Storage.prototype.setItem = setItem);
    window.__mc.setBlock(0, 70, 0, 1, true);
    const warning = document.querySelector("#world-save-warning");
    return !warning?.hidden && warning?.textContent.includes("storage is full");
  });
  report("a failed block save shows a visible storage-full warning", fullWarning);
  await saveErrors.click("#world-button");
  const staleExportRejected = await saveErrors.evaluate(() => {
    const actions = document.querySelectorAll(".world-card.current .world-actions button");
    [...actions].find((button) => button.textContent.includes("Export"))?.click();
    return document.querySelector(".world-feedback")?.textContent.includes("Cannot export");
  });
  report("export rejects a stale copy of the active world", staleExportRejected);
  await saveErrors.evaluate(() => window.restoreTestStorage());
  const retried = await until(saveErrors, () => {
    const raw = window.localStorage.getItem("voxel-world:edits:v2:991294");
    return (
      Boolean(
        raw && Object.values(JSON.parse(raw)).some((cells) => Object.values(cells).includes(1)),
      ) && document.querySelector("#world-save-warning")?.hidden
    );
  });
  report("pending block changes save after storage recovers and the warning clears", retried);
  await saveErrors.browserContext().close();

  const corrupt = await openPage(
    "corrupt-save",
    pageUrl(991295, "quality=low&view=3"),
    { width: 1280, height: 720 },
    () => window.localStorage.setItem("voxel-world:player:v2:991295", "{incomplete"),
  );
  await corrupt.waitForFunction(() => Boolean(window.__mc));
  await corrupt.click("#world-button");
  const preserved = await corrupt.evaluate(() => {
    const actions = document.querySelectorAll(".world-card.current .world-actions button");
    [...actions].find((button) => button.textContent.includes("Export"))?.click();
    const warning = document.querySelector("#world-save-warning");
    return (
      !warning?.hidden &&
      warning?.textContent.includes("could not be read") &&
      window.localStorage.getItem("voxel-world:player:v2:991295") === "{incomplete"
    );
  });
  report("an unreadable player save is reported and preserved during an attempted save", preserved);
  await corrupt.browserContext().close();

  // Boot the real production build with local storage denied by the browser.
  // Only the test build should expose the debug API used above.
  const production = await openPage(
    "production",
    `${PRODUCTION_URL}?seed=606&quality=low&view=4&lang=en`,
    { width: 800, height: 600, hasTouch: true, isMobile: true },
    () => {
      Object.defineProperty(window, "localStorage", {
        get() {
          throw new Error("Storage blocked by test");
        },
      });
    },
  );
  await production.tap("#play-button");
  const productionStarted = await until(
    production,
    () => document.querySelector("#overlay")?.classList.contains("hidden") === true,
    undefined,
    10000,
  );
  const hasDebug = await production.evaluate(() => "__mc" in window);
  report("production is playable with local storage denied", productionStarted);
  const blockedWarning = await production.evaluate(() => {
    const warning = document.querySelector("#world-save-warning");
    const pause = document.querySelector(".touch-pause")?.getBoundingClientRect();
    const bounds = warning?.getBoundingClientRect();
    return (
      !warning?.hidden &&
      warning?.textContent.includes("storage is unavailable") &&
      bounds?.left >= 0 &&
      bounds?.right <= window.innerWidth &&
      bounds?.top > pause?.bottom
    );
  });
  report("the storage warning fits on touch without covering pause", blockedWarning);
  report("production does not expose the debug API", !hasDebug);
  await production.browserContext().close();

  report(
    "no external HTTP(S) requests observed by the game pages",
    externalRequests.size === 0,
    `${localRequests.size} distinct local paths/methods; external=${[...externalRequests].join(",") || "none"}`,
  );
  // ---- console stayed clean ----
  const realErrors = consoleErrors.filter((e) => !e.includes("favicon"));
  report("no console errors", realErrors.length === 0, realErrors.slice(0, 3).join(" | "));

  const failed = results.filter((r) => !r.ok).length;
  console.log(`\n${results.length - failed}/${results.length} checks passed`);
  process.exitCode = failed === 0 ? 0 : 1;
} finally {
  await browser.close();
}
