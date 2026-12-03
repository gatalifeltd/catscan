#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
"use strict";
// TODO-117 "Measurement", real screens (adapted from bench/wrapping-real.js): every app folder of the lab sets
// (<set>/<app>/<locale>/<screen>.png) is run through `catscan fit --reasons unit-split --experimental --layout
// '{locale}/{screen}'` with sidecars reconverted from their dumps. Every flag is listed for review; `--reviewed <file>`
// marks each flag (by path hash, element hash and after_row) as a real split, an OCR row error or a design stack, and
// gives false alarms per 100 judged screens (gate: at most 2).
// Paths and texts can name a product, so the output names screens and elements by hash only (nothing proprietary in
// git); `--review-out <file>` writes the readable list for the reviewer outside the repo.
// Usage: node bench/unit-split-real.js --real <set>... [--reviewed <file>] [--review-out <file>] > results/unit-split-real.json
// (exit 1 when the gate is missed); node bench/unit-split-real.js --check results/unit-split-real.json checks a recorded run.
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { spawnSync, execFileSync } = require("child_process");

const ROOT = path.resolve(__dirname, "..");
const argv = process.argv.slice(2);
const args = (k) => argv.flatMap((a, i) => (a === k ? [argv[i + 1]] : []));
const hash = (s) => crypto.createHash("sha256").update(s).digest("hex").slice(0, 12);
const DUMPS = [[".xcui.txt", "xcuitest"], [".uia.xml", "uiautomator"], [".maestro.json", "maestro"]];
const REASONS = ["unit-split"];

function wilson(k, n) {
  if (!n) return [0, 1];
  const z = 1.96, p = k / n, d = 1 + (z * z) / n, c = p + (z * z) / (2 * n), m = z * Math.sqrt((p * (1 - p)) / n + (z * z) / (4 * n * n));
  return [Math.max(0, (c - m) / d), Math.min(1, (c + m) / d)].map((x) => Math.round(x * 10000) / 10000);
}

function pngs(dir) {
  const out = [];
  const walk = (x) => { for (const e of fs.readdirSync(x, { withFileTypes: true })) { const f = path.join(x, e.name); if (e.isDirectory()) walk(f); else if (/\.png$/i.test(e.name)) out.push(f); } };
  walk(dir);
  return out.sort();
}

/** One app folder: sidecars reconverted into a mirror tree, then one fit run over all its locales. */
function runApp(set, app) {
  const dir = path.join(set, app);
  const side = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-unit-split-real-"));
  const shots = pngs(dir);
  let withSide = 0;
  for (const png of shots) {
    const base = png.replace(/\.png$/i, ""), rel = path.relative(dir, base);
    const src = DUMPS.find(([e]) => fs.existsSync(base + e));
    if (!src) continue;
    const r = spawnSync(process.execPath, [path.join(ROOT, "bin/catscan.js"), "boxes", src[1], base + src[0], ...(src[1] === "xcuitest" ? [] : ["--image", png])], { encoding: "utf8" });
    if (r.status !== 0) continue;
    fs.mkdirSync(path.dirname(path.join(side, rel)), { recursive: true });
    fs.writeFileSync(path.join(side, rel + ".boxes.json"), r.stdout);
    withSide++;
  }
  const r = spawnSync(process.execPath, [path.join(ROOT, "bin/catscan.js"), "fit", dir, "--json", "--experimental", "--reasons", "unit-split", "--boxes", side, "--layout", "{locale}/{screen}"],
    { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  const envs = r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  return { dir, shots: shots.length, withSide, envs };
}

/** The gate on a results object: at most 2 false alarms per 100 judged screens, every flag reviewed, and every screen
 * run (an errored screen, or one fit gave no result for, fails it instead of leaving the denominator). */
function gateFails(out) {
  const fails = [];
  for (const s of out.sets) {
    if (s.errors) fails.push(`${s.set}: ${s.errors} screens errored`);
    if (!(s.results >= s.screens)) fails.push(`${s.set}: ${s.results} results for ${s.screens} screens`);
  }
  for (const [r, x] of Object.entries(out.per_reason)) {
    if (x.unreviewed) fails.push(`${r}: ${x.unreviewed} flags unreviewed`);
    if (x.false_alarms_per_100 === null || x.false_alarms_per_100 > 2) fails.push(`${r}: ${x.false_alarms_per_100} false alarms per 100`);
  }
  return fails;
}

function main() {
  // `--check <results.json>`: the gate of a recorded run, as the exit code.
  if (args("--check")[0]) {
    const fails = gateFails(JSON.parse(fs.readFileSync(args("--check")[0], "utf8")));
    if (fails.length) { process.stderr.write(`gate missed: ${fails.join(", ")}\n`); process.exitCode = 1; }
    return;
  }
  const sets = args("--real");
  if (!sets.length) { process.stderr.write("usage: node bench/unit-split-real.js --real <set>... [--reviewed <file>] [--review-out <file>]\n"); process.exit(2); }
  const reviewed = args("--reviewed")[0] ? JSON.parse(fs.readFileSync(args("--reviewed")[0], "utf8")) : null;
  const marks = new Map((reviewed?.flags || []).map((f) => [`${f.path}|${f.element}|${f.after_row}`, f.mark]));
  const engines = new Set();
  const out = { todo: "TODO-117", script: "bench/unit-split-real.js", sets: [], screens: 0, judged_screens: 0, flags: [], review: [] };
  for (const set of sets) {
    const apps = fs.readdirSync(set, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort();
    const s = { set: path.basename(set), apps: apps.length, screens: 0, results: 0, with_sidecars: 0, errors: 0 };
    for (const app of apps) {
      const a = runApp(set, app);
      s.screens += a.shots;
      s.with_sidecars += a.withSide;
      s.results += a.envs.length;
      for (const e of a.envs) {
        if (e.verdict === "error") { s.errors++; continue; }
        engines.add(e.engine);
        if (e.reasons_run?.length) out.judged_screens++;
        const rel = path.relative(set, e.path);
        for (const f of e.findings || []) {
          const id = { path: hash(`${path.basename(set)}/${rel}`), element: hash(f.element?.id ?? f.line), reason: f.reason, after_row: f.after_row, split: f.split, separator: f.separator, rows: f.rows, locale: e.locale };
          id.mark = marks.get(`${id.path}|${id.element}|${id.after_row}`) ?? null;
          out.flags.push(id);
          out.review.push({ ...id, file: e.path, line: f.line, element_id: f.element?.id ?? null, box: f.box, number: f.number, unit: f.unit });
        }
      }
    }
    out.screens += s.screens;
    out.sets.push(s);
  }
  // Gate: false alarms per 100 judged screens; an OCR row error or a design stack counts as false.
  out.per_reason = {};
  for (const r of REASONS) {
    const fl = out.flags.filter((f) => f.reason === r);
    const unreviewed = fl.filter((f) => f.mark === null).length;
    const real = fl.filter((f) => f.mark === "real").length;
    const fa = fl.length - real - unreviewed;
    out.per_reason[r] = { flags: fl.length, real, false_alarms: fa, unreviewed, precision: fl.length && !unreviewed ? Math.round((real / fl.length) * 10000) / 10000 : null,
      false_alarms_per_100: out.judged_screens ? Math.round((fa / out.judged_screens) * 10000) / 100 : null };
  }
  const fails = gateFails(out);
  out.pass = !fails.length;
  out.fails = fails;
  const reviewOut = args("--review-out")[0];
  if (reviewOut) fs.writeFileSync(reviewOut, JSON.stringify(out.review, null, 2) + "\n");
  delete out.review;
  const v = (c) => { try { return execFileSync(c[0], c.slice(1), { encoding: "utf8" }).trim().split("\n")[0]; } catch { return null; } };
  out.tools = { macos: `${v(["sw_vers", "-productVersion"])} (${v(["sw_vers", "-buildVersion"])})`, swift: v(["swift", "--version"]), node: process.version, catscan: require(path.join(ROOT, "package.json")).version, engine: [...engines].sort() };
  out.date = new Date().toISOString().slice(0, 10);
  process.stdout.write(JSON.stringify(out, null, 2) + "\n");
  if (!out.pass) process.exitCode = 1;
}

if (require.main === module) main();
module.exports = { gateFails };
