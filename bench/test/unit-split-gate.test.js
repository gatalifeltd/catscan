// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
"use strict";
// TODO-117 measurement gates (no Vision): `--check` re-evaluates a recorded run's gate and exits 1 when it is missed,
// and a screen that errored or gave no result fails the gate instead of dropping out of the denominator.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");

const ROOT = path.resolve(__dirname, "../..");
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-unit-split-gate-"));
const check = (script, res) => {
  const f = path.join(DIR, `${Math.random().toString(36).slice(2)}.json`);
  fs.writeFileSync(f, JSON.stringify(res));
  return spawnSync(process.execPath, [path.join(ROOT, "bench", script), "--check", f], { encoding: "utf8" });
};

const kind = { positives: 60, precision: 0.99, recall: 0.95 };
const half = () => ({ shots: 100, screens: 100, errors: 0, overall: { precision: 0.99, recall: 0.95 }, per_split: { unit: { ...kind }, percent: { ...kind }, currency: { ...kind } } });
const synthetic = (edit = () => {}) => { const r = { dev: half(), held_out: half() }; edit(r); return r; };

test("unit-split synthetic gate: a passing run exits 0; an errored screen, a missing screen or a missed bar exits 1", () => {
  // Value: protects=the gate cannot pass without scoring every screen (pre-landing review); fails_when=an errored or missing screen is skipped and the run passes on the rest, or a missed bar exits 0; why_new=review finding; seam=--check on a recorded results object; no_claim=the scoring itself (bench/unit-split.js on Vision)
  assert.equal(check("unit-split.js", synthetic()).status, 0);
  const errored = check("unit-split.js", synthetic((r) => { r.held_out.errors = 1; }));
  assert.equal(errored.status, 1);
  assert.match(errored.stderr, /held_out: 1 screens errored/);
  assert.match(check("unit-split.js", synthetic((r) => { r.dev.screens = 99; })).stderr, /dev: 99 of 100 screens scored/);
  assert.equal(check("unit-split.js", synthetic((r) => { r.dev.screens = 99; })).status, 1);
  const missed = check("unit-split.js", synthetic((r) => { r.held_out.overall.recall = 0.86; }));
  assert.equal(missed.status, 1);
  assert.match(missed.stderr, /recall 0\.86/);
});

const set = (edit = {}) => ({ set: "s", screens: 10, results: 10, errors: 0, ...edit });
const real = (sets, per = { flags: 0, unreviewed: 0, false_alarms_per_100: 0 }) => ({ sets, per_reason: { "unit-split": per } });

test("unit-split real-screen gate: a passing run exits 0; an errored screen, a missing result or too many false alarms exits 1", () => {
  // Value: protects=the real-screen gate sets the exit code and counts every screen (pre-landing review); fails_when=a failed gate exits 0, or an errored or missing screen leaves the denominator silently; why_new=review finding; seam=--check on a recorded results object; no_claim=the review marks themselves
  assert.equal(check("unit-split-real.js", real([set()])).status, 0);
  const errored = check("unit-split-real.js", real([set({ errors: 1 })]));
  assert.equal(errored.status, 1);
  assert.match(errored.stderr, /s: 1 screens errored/);
  assert.equal(check("unit-split-real.js", real([set({ results: 9 })])).status, 1);
  assert.equal(check("unit-split-real.js", real([set()], { flags: 9, unreviewed: 0, false_alarms_per_100: 3 })).status, 1);
  assert.equal(check("unit-split-real.js", real([set()], { flags: 1, unreviewed: 1, false_alarms_per_100: 0 })).status, 1);
});
