#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
// TODO-121 measurement: truncated, overlap and formats on each locale folder of the D1 set, as three CLI runs and as
// one `--then` chain. Records wall time per image, the core's Vision reads (CATSCAN_READ_STATS), the core's peak RSS,
// and whether every JSON line of the chain equals the separate runs' (ms aside).
// Usage: node bench/read-share.js <datasets dir> > results/read-share.json
"use strict";
const crypto = require("crypto");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync, execFileSync } = require("child_process");
const { binaryPath } = require("../packages/core-js/src/client");

const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "bin/catscan.js");
const datasets = path.resolve(process.argv[2] || path.join(ROOT, "datasets"));
const LOCALES = ["el", "es", "fr", "ja", "pl", "pt-BR", "ru"];
const CHECKS = ["truncated", "overlap", "formats"];
const now = () => Number(process.hrtime.bigint()) / 1e6;

// The core under /usr/bin/time -l, so each run reports the core's peak RSS.
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-read-share-"));
const core = binaryPath();
const wrapper = path.join(tmp, "core");
const timeLog = path.join(tmp, "time");
fs.writeFileSync(wrapper, `#!/bin/sh\nexec /usr/bin/time -l -o "${timeLog}" "${core}" "$@"\n`, { mode: 0o755 });

function run(argv) {
  fs.rmSync(timeLog, { force: true });
  const t0 = now();
  const r = spawnSync(process.execPath, [CLI, ...argv], {
    encoding: "utf8", maxBuffer: 1 << 28,
    env: { ...process.env, CATSCAN_CORE_BINARY: wrapper, CATSCAN_READ_STATS: "1", CATSCAN_NO_UPDATE_CHECK: "1" },
  });
  const ms = now() - t0;
  const st = r.stderr.match(/^catscan-core: reads (\d+), shared (\d+)$/m);
  const rss = fs.existsSync(timeLog) ? Number((fs.readFileSync(timeLog, "utf8").match(/(\d+)\s+maximum resident set size/) || [])[1]) : null;
  const lines = r.stdout.split("\n").filter(Boolean).map((l) => l.replace(/"ms":\d+/, '"ms":0'));
  return { code: r.status, ms, reads: st ? Number(st[1]) : null, shared: st ? Number(st[2]) : null, rssBytes: rss, lines };
}

const loadBefore = os.loadavg();
const manifest = [];
const rows = [];
for (const loc of LOCALES) {
  const dir = path.join(datasets, "d1", loc);
  const files = fs.readdirSync(dir).filter((f) => /\.png$/i.test(f)).sort();
  for (const f of files) {
    const b = fs.readFileSync(path.join(dir, f));
    manifest.push({ path: `d1/${loc}/${f}`, bytes: b.length, sha256: crypto.createHash("sha256").update(b).digest("hex") });
  }
  const separate = CHECKS.map((c) => run([c, dir, "--locale", loc, "--json"]));
  const chain = run([CHECKS[0], dir, "--locale", loc, "--json", ...CHECKS.slice(1).flatMap((c) => ["--then", c])]);
  const expected = separate.flatMap((r) => r.lines);
  const differing = expected.filter((l, i) => chain.lines[i] !== l).length + Math.abs(expected.length - chain.lines.length);
  rows.push({
    // A locale Vision cannot read goes to the Tesseract fallback, whose reads are not shared (TODO-121 D17).
    locale: loc, images: files.length, reader: separate[0].reads > 0 ? "vision" : "tesseract",
    separate: { ms: Math.round(separate.reduce((n, r) => n + r.ms, 0)), reads: separate.reduce((n, r) => n + r.reads, 0), codes: separate.map((r) => r.code), peak_rss_bytes: Math.max(...separate.map((r) => r.rssBytes)) },
    chain: { ms: Math.round(chain.ms), reads: chain.reads, shared: chain.shared, code: chain.code, peak_rss_bytes: chain.rssBytes },
    identical: differing === 0, differing_lines: differing,
  });
}
fs.rmSync(tmp, { recursive: true, force: true });

const vision = rows.filter((r) => r.reader === "vision");
const images = vision.reduce((n, r) => n + r.images, 0);
const sum = (f) => vision.reduce((n, r) => n + f(r), 0);
const versions = JSON.parse(execFileSync(core, ["version", "--json"], { encoding: "utf8" }));
const out = {
  script: "node bench/read-share.js <datasets dir>",
  date: new Date().toISOString().slice(0, 10),
  tools: {
    catscan: versions.catscan, macos: versions.macos, macos_build: versions.macos_build, vision_revision: versions.vision_revision,
    chip: versions.host?.chip ?? null, node: process.version,
    xcode: execFileSync("xcodebuild", ["-version"], { encoding: "utf8" }).split("\n")[0],
    swift: execFileSync("swift", ["--version"], { encoding: "utf8" }).split("\n")[0],
  },
  // TODO-121 D27: times are published only from a run on an otherwise idle Mac.
  load_average: { before: loadBefore.map((x) => +x.toFixed(2)), after: os.loadavg().map((x) => +x.toFixed(2)) },
  checks: CHECKS, images: rows.reduce((n, r) => n + r.images, 0),
  // Times and reads over the Vision locales only; identity over every locale.
  summary: {
    identical: rows.every((r) => r.identical),
    vision_images: images,
    tesseract_locales: rows.filter((r) => r.reader === "tesseract").map((r) => r.locale),
    reads_per_image: { separate: +(sum((r) => r.separate.reads) / images).toFixed(2), chain: +(sum((r) => r.chain.reads) / images).toFixed(2) },
    ms_per_image: { separate: Math.round(sum((r) => r.separate.ms) / images), chain: Math.round(sum((r) => r.chain.ms) / images) },
    chain_share_of_time: +(sum((r) => r.chain.ms) / sum((r) => r.separate.ms)).toFixed(3),
    peak_rss_bytes: { separate: Math.max(...rows.map((r) => r.separate.peak_rss_bytes)), chain: Math.max(...rows.map((r) => r.chain.peak_rss_bytes)) },
  },
  rows,
  manifest,
};
process.stdout.write(JSON.stringify(out, null, 2) + "\n");
