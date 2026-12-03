#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
"use strict";
// TODO-115 measurement: does the page source an Appium session returns by default convert to the same boxes as the
// workaround dump the capture guide used before (iOS `mobile: source {format: 'description'}`, Android the page source
// with every tag renamed to `node`)? Plain W3C WebDriver over fetch, so it needs no client library.
//
// Start an Appium server first (versions pinned, every one recorded in the output):
//   APPIUM_HOME=<dir> npx appium@4.0.2 driver install xcuitest@13.8.5
//   APPIUM_HOME=<dir> npx appium@4.0.2 driver install uiautomator2@10.4.2
//   APPIUM_HOME=<dir> npx appium@4.0.2 --port 4733
// Then build the sample apps with their planted defects and install them (examples/maestro: `xcodebuild ... FAULTS=1`,
// `./gradlew assembleDebug -PFAULTS=1`) on a simulator and an emulator on the host GPU (`emulator -gpu host`), and run:
//   node bench/appium-source.js --server http://127.0.0.1:4733 --appium-home <dir> \
//     --ios <udid> --android <serial> --out datasets/appium > results/appium-source.json
// Each platform opens, in German, the sample app (onboarding, then settings, whose German label is ellipsized) and the
// system Settings app (its first screen, then one swipe down). Each screenshot is then checked with `catscan truncated` and
// `catscan overlap` with either sidecar (a Vision run; `--no-vision` skips it). Exit 1 when any comparison differs or the
// planted cut label is not found from both dumps.
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execFileSync } = require("child_process");
const boxes = require("../packages/core-js/src/boxes");

const arg = (k, d = null) => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : d; };
const SERVER = arg("--server", "http://127.0.0.1:4723");
const OUT = arg("--out", "datasets/appium");
const CATSCAN = path.join(__dirname, "../bin/catscan.js");
const VISION = !process.argv.includes("--no-vision");

async function wd(method, url, body) {
  const r = await fetch(SERVER + url, { method, headers: { "content-type": "application/json" }, body: body ? JSON.stringify(body) : undefined });
  const j = await r.json();
  if (!r.ok) throw new Error(`${method} ${url}: ${JSON.stringify(j.value).slice(0, 400)}`);
  return j.value;
}

// Two apps: the sample app (a few elements, one planted cut label) and the system Settings app (a long real screen).
const APPS = {
  sample: { ios: { "appium:bundleId": "org.catscan.sample" }, android: { "appium:appPackage": "org.catscan.sample", "appium:appActivity": ".MainActivity" }, screens: ["onboarding", "settings"], next: "tap" },
  system: { ios: { "appium:bundleId": "com.apple.Preferences" }, android: { "appium:appPackage": "com.android.settings", "appium:appActivity": ".Settings" }, screens: ["settings", "settings-scrolled"], next: "swipe" },
};
const CAPS = {
  ios: (udid, app) => ({ platformName: "iOS", "appium:automationName": "XCUITest", "appium:udid": udid, ...APPS[app].ios, "appium:language": "de", "appium:locale": "de_DE", "appium:wdaLocalPort": 8137, "appium:newCommandTimeout": 300 }),
  android: (serial, app) => ({ platformName: "Android", "appium:automationName": "UiAutomator2", "appium:udid": serial, ...APPS[app].android, "appium:language": "de", "appium:locale": "DE", "appium:systemPort": 8237, "appium:newCommandTimeout": 300 }),
};

const sha = (b) => crypto.createHash("sha256").update(b).digest("hex");

/** The old workaround (capture guide before TODO-115): every tag but `hierarchy` and the declaration renamed to `node`. */
const renamed = (src) => src.replace(/<(\/?)(?!hierarchy\b|\?)[\w.$]+/g, "<$1node");

async function capture(platform, device, app) {
  // The first WebDriverAgent or UiAutomator2 start often fails and the next works (docs/gotchas/capture.md): one retry.
  const start = () => wd("POST", "/session", { capabilities: { alwaysMatch: CAPS[platform](device, app) } });
  const s = await start().catch((e) => { console.error(`retrying the session: ${e.message.slice(0, 160)}`); return start(); });
  const id = s.sessionId || s.id;
  const caps = s.capabilities || {};
  const files = [];
  try {
    for (const [n, name] of APPS[app].screens.entries()) {
      const screen = `${app}-${name}`;
      if (n > 0 && APPS[app].next === "swipe") {
        const r = await wd("GET", `/session/${id}/window/rect`);
        await wd("POST", `/session/${id}/actions`, { actions: [{ type: "pointer", id: "f", parameters: { pointerType: "touch" }, actions: [
          { type: "pointerMove", duration: 0, x: Math.round(r.width / 2), y: Math.round(r.height * 0.75) }, { type: "pointerDown", button: 0 },
          { type: "pointerMove", duration: 600, x: Math.round(r.width / 2), y: Math.round(r.height * 0.3) }, { type: "pointerUp", button: 0 }] }] });
      } else if (n > 0) {
        const by = (tag) => (platform === "ios" ? { using: "accessibility id", value: tag } : { using: "xpath", value: `//*[@resource-id="${tag}"]` });
        const next = await wd("POST", `/session/${id}/element`, by("next"));
        await wd("POST", `/session/${id}/element/${Object.values(next)[0]}/click`, {});
        await wd("POST", `/session/${id}/timeouts`, { implicit: 15000 });
        await wd("POST", `/session/${id}/element`, by("play"));
      }
      await new Promise((res) => setTimeout(res, 2000)); // settle
      const dir = path.join(OUT, platform);
      fs.mkdirSync(dir, { recursive: true });
      const png = Buffer.from(await wd("GET", `/session/${id}/screenshot`), "base64");
      const source = await wd("GET", `/session/${id}/source`);
      const old = platform === "ios" ? await wd("POST", `/session/${id}/execute/sync`, { script: "mobile: source", args: [{ format: "description" }] }) : renamed(source);
      const base = path.join(dir, screen);
      const f = { png: `${base}.png`, source: `${base}.${platform === "ios" ? "xcui.xml" : "uia.xml"}`, old: `${base}.${platform === "ios" ? "xcui.txt" : "renamed.uia.xml"}` };
      fs.writeFileSync(f.png, png); fs.writeFileSync(f.source, source); fs.writeFileSync(f.old, old);
      files.push({ screen, ...f });
    }
  } finally {
    await wd("DELETE", `/session/${id}`).catch(() => {});
  }
  return { caps: { platformVersion: caps.platformVersion || caps["appium:platformVersion"], deviceName: caps.deviceName || caps["appium:deviceName"] }, files };
}

/**
 * One catscan check on one screenshot with one sidecar: its finding lines, boxes stripped (they differ by design).
 * Exit 0 (pass) and 1 (findings) are verdicts; anything else is a failed run and fails the measurement (TODO-115 D6).
 */
function verdict(command, png, sidecar) {
  const r = require("child_process").spawnSync(process.execPath, [CATSCAN, command, png, "--locale", "de", "--boxes", sidecar], { encoding: "utf8" });
  if (r.status !== 0 && r.status !== 1) throw new Error(`catscan ${command} ${png} --boxes ${sidecar} exited ${r.status}: ${r.stderr.trim().slice(0, 400)}`);
  return { exit: r.status, findings: r.stdout.split("\n").filter((l) => /^\s+\S/.test(l)).map((l) => l.trim().replace(/\[[\d., ]+\]/g, "[]")) };
}

const key = (e) => `${e.text ?? ""}|${e.id ?? ""}`;
const FLAGS = ["graphic", "control", "panel", "scrolls", "enabled", "offscreen", "clips"];

/**
 * Elements of two boxes files matched by text and id in order. Edge deltas in points (iOS) or pixels: the XCUITest
 * driver's XML frame is the real frame widened to whole points (origin down, far edge up), so each edge moves up to
 * 1 pt and the new box contains the old one (`not_contained` counts the exceptions). Both boxes are normalized to 4
 * decimals, which adds up to 0.09 pt on an 874 pt screen: the bound is 1.1 and the containment slack 0.1.
 */
function compare(a, b, unit) {
  const left = [...b.elements];
  const out = { elements: [a.elements.length, b.elements.length], unmatched_new: [], unmatched_old: [], max_box_delta: 0, not_contained: 0, flag_diffs: [] };
  const edges = (bx) => [bx[0] * unit.width, bx[1] * unit.height, (bx[0] + bx[2]) * unit.width, (bx[1] + bx[3]) * unit.height];
  for (const e of a.elements) {
    const i = left.findIndex((o) => key(o) === key(e));
    if (i < 0) { out.unmatched_new.push(key(e)); continue; }
    const o = left.splice(i, 1)[0];
    const [n, w] = [edges(e.box), edges(o.box)];
    out.max_box_delta = Math.max(out.max_box_delta, Math.round(Math.max(...n.map((v, k) => Math.abs(v - w[k]))) * 100) / 100);
    if (n[0] > w[0] + 0.1 || n[1] > w[1] + 0.1 || n[2] < w[2] - 0.1 || n[3] < w[3] - 0.1) out.not_contained++;
    for (const f of FLAGS) if (e[f] !== o[f]) out.flag_diffs.push({ element: key(e), flag: f, new: e[f], old: o[f] });
  }
  out.unmatched_old = left.map(key);
  return out;
}

const run = (c, a, env) => { try { return execFileSync(c, a, { encoding: "utf8", env: { ...process.env, ...env }, stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { return null; } };

// The versions come from the running server and the drivers installed in APPIUM_HOME, never from an unpinned npx call.
const pkg = (home, name) => { try { return JSON.parse(fs.readFileSync(`${home}/node_modules/${name}/package.json`, "utf8")).version; } catch { return null; } };

async function versions(appiumHome) {
  const status = await fetch(SERVER + "/status", { signal: AbortSignal.timeout(5000) }).then((r) => r.json()).catch(() => ({}));
  return {
    macos: run("sw_vers", ["-productVersion"]), xcode: (run("xcodebuild", ["-version"]) || "").split("\n")[0], node: process.version,
    appium: status.value?.build?.version || null,
    xcuitest_driver: pkg(appiumHome, "appium-xcuitest-driver"), uiautomator2_driver: pkg(appiumHome, "appium-uiautomator2-driver"),
  };
}

(async () => {
  const report = { tools: await versions(arg("--appium-home", process.env.APPIUM_HOME || path.join(require("os").homedir(), ".appium"))), platforms: {} };
  for (const platform of ["ios", "android"]) {
    const device = arg(`--${platform}`);
    if (!device) continue;
    const files = [];
    let caps;
    for (const app of Object.keys(APPS)) { const c = await capture(platform, device, app); caps = c.caps; files.push(...c.files); }
    if (platform === "android") Object.assign(caps, { emulator_gpu: "host", avd: run("adb", ["-s", device, "emu", "avd", "name"])?.split(/\r?\n/)[0] || null });
    else caps.simulator = Object.values(JSON.parse(run("xcrun", ["simctl", "list", "devices", "-j"]) || '{"devices":{}}').devices).flat().find((d) => d.udid === device)?.name || null;
    const screens = files.map((f) => {
      const src = platform === "ios" ? "xcuitest" : "uiautomator";
      const image = platform === "android" ? f.png : null;
      const a = boxes.convert(src, f.source, image).boxes;
      const b = boxes.convert(src, f.old, image).boxes;
      const newSidecar = f.source.replace(/\.[^.]+\.xml$/, ".boxes.json"), oldSidecar = f.old.replace(/(\.renamed)?\.[^.]+\.(xml|txt)$/, ".old.boxes.json");
      fs.writeFileSync(newSidecar, JSON.stringify(a, null, 2) + "\n");
      fs.writeFileSync(oldSidecar, JSON.stringify(b, null, 2) + "\n");
      const verdicts = VISION ? Object.fromEntries(["truncated", "overlap"].map((c) => [c, { new: verdict(c, f.png, newSidecar), old: verdict(c, f.png, oldSidecar) }])) : null;
      const unit = platform === "ios" ? { width: a.image.width / (a.scale || 1), height: a.image.height / (a.scale || 1) } : a.image;
      return {
        screen: f.screen, identical: JSON.stringify(a) === JSON.stringify(b), texts: a.elements.filter((e) => e.text).length, ...compare(a, b, unit),
        ...(verdicts ? { verdicts, same_verdict: Object.values(verdicts).every((v) => JSON.stringify(v.new) === JSON.stringify(v.old)) } : {}),
        files: Object.fromEntries(["png", "source", "old"].map((k) => [k, { path: path.relative(process.cwd(), f[k]), bytes: fs.statSync(f[k]).size, sha256: sha(fs.readFileSync(f[k])) }])),
      };
    });
    report.platforms[platform] = { device: caps, screens };
  }
  // The planted cut label must be found from both dumps, or the run proves nothing about truncation.
  const all = Object.values(report.platforms).flatMap((p) => p.screens);
  const planted = all.filter((s) => s.screen === "sample-settings").map((s) => s.verdicts && ["new", "old"].every((k) => s.verdicts.truncated[k].findings.some((l) => /\btruncated \(ellipsis\) "Benachrichtigung/.test(l))));
  report.planted_truncation_found = VISION ? planted.length > 0 && planted.every(Boolean) : null;
  // An identifier equal to its label has no id in the XML (TODO-115 D3): one such element is matched by text alone.
  report.pass = all.every((s) => s.unmatched_new.every((k) => s.unmatched_old.includes(`${k.split("|")[0]}|${k.split("|")[0]}`)) && s.unmatched_new.length === s.unmatched_old.length && s.flag_diffs.length === 0 && s.max_box_delta <= 1.1 && s.not_contained === 0 && (!VISION || s.same_verdict)) && report.planted_truncation_found !== false;
  process.stdout.write(JSON.stringify(report, null, 2) + "\n");
  if (!report.pass) process.exitCode = 1;
})().catch((e) => { console.error(e.message); process.exit(1); });
