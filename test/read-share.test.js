// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
"use strict";
// TODO-121: several checks from one read. A `--then` chain against the same checks run one by one: the same output
// byte for byte (timing aside), half the Vision reads; stdin shared; the serve flag and ready line.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const { spawn } = require("child_process");
const { BIN, setup, cli } = require("./helpers");
const { PROTOCOL } = require("../packages/core-js/src/client");

const dir = setup();
const STATS = { CATSCAN_READ_STATS: "1" };
const SHOTS = ["01-en-phone.png", "02-en-small.png"];
const CHECKS = [["truncated"], ["overlap"], ["formats"]];

/** ms and the totals line's seconds are the only timing in the output (D16). */
const untimed = (s) => s.replace(/"ms":\d+/g, '"ms":0').replace(/ \(\d+\.\d s\)$/gm, " (0.0 s)");
const stats = (stderr) => [...stderr.matchAll(/^catscan-core: reads (\d+), shared (\d+)$/gm)].map((m) => [Number(m[1]), Number(m[2])]);
const withoutStats = (stderr) => stderr.replace(/^catscan-core: reads \d+, shared \d+\n/gm, "");

for (const format of ["text", "json"]) {
  test(`chain: each check prints what it prints alone (${format}), from half the Vision reads`, () => {
    // Value: protects=TODO-121 constraint and D15, D16, D18 (per-check output and exit codes unchanged; 4 reads per image become 2); fails_when=a shared read changes a finding, the order, a warning or the exit code, or reads are not shared; why_new=new behavior; seam=CATSCAN_READ_STATS; no_claim=every rule family (bench/read-share.js runs the D1 set)
    const fmt = format === "json" ? ["--json"] : [];
    const alone = CHECKS.map((c) => cli([...c, ...SHOTS, "--locale", "en", ...fmt], { env: STATS }));
    const chained = cli([...CHECKS[0], ...SHOTS, "--locale", "en", ...fmt, ...CHECKS.slice(1).flatMap((c) => ["--then", ...c])], { env: STATS });
    const heads = format === "text" ? CHECKS.map((c, i) => `== catscan ${c[0]} ${i ? "--locale en " : ""}${i ? SHOTS.join(" ") : `${SHOTS.join(" ")} --locale en`} ==\n`) : CHECKS.map(() => "");
    assert.equal(untimed(chained.stdout), untimed(alone.map((r, i) => heads[i] + r.stdout).join("")));
    assert.equal(withoutStats(chained.stderr), alone.map((r) => withoutStats(r.stderr)).join(""));
    const rank = [5, 4, 2, 3, 1, 0];
    assert.equal(chained.code, rank.find((c) => alone.some((r) => r.code === c)));
    const sep = alone.map((r) => stats(r.stderr)[0]);
    assert.deepEqual(sep.map(([reads]) => reads), [2, 4, 2], "truncated 1, overlap 2 (stacked), formats 1 per image");
    assert.deepEqual(stats(chained.stderr), [[4, 4]], "one corrected and one uncorrected read per image, the rest shared");
  });
}

test("chain: stdin is read once and given to every check", () => {
  // Value: protects=D12; fails_when=the second check gets an empty stdin; why_new=new behavior; seam=none; no_claim=a large stdin image
  const png = fs.readFileSync(path.join(dir, "02-en-small.png"));
  const r = cli(["check", "-", "--present", "GAME OVER", "--then", "check", "--present", "Press start", "--json"], { input: png, env: STATS });
  assert.equal(r.code, 0, r.stderr);
  assert.deepEqual(r.json.map((e) => [e.path, e.verdict]), [["-", "pass"], ["-", "pass"]]);
  assert.deepEqual(stats(r.stderr), [[1, 1]]);
});

test("serve: --read-cache in the ready line; 0 reads every time", async () => {
  // Value: protects=D7, D24 (protocol 25 announces the capacity; 0 turns sharing off); fails_when=the flag is ignored or the ready line misses it; why_new=new flag; seam=CATSCAN_READ_STATS; no_claim=none beyond protects
  for (const [n, reads, shared] of [["0", 2, 0], ["5", 1, 1]]) {
    const p = spawn(BIN, ["serve", "--read-cache", n], { env: { ...process.env, ...STATS } });
    let out = "", err = "";
    p.stdout.on("data", (d) => { out += d; });
    p.stderr.on("data", (d) => { err += d; });
    const req = { command: "check", path: path.join(dir, "02-en-small.png"), present: ["GAME OVER"], locale: "en" };
    p.stdin.end(`${JSON.stringify({ id: "a", ...req })}\n${JSON.stringify({ id: "b", ...req })}\n`);
    await new Promise((r) => p.on("close", r));
    const [ready, a, b] = out.split("\n").filter(Boolean).map(JSON.parse);
    assert.equal(ready.protocol, PROTOCOL);
    assert.equal(ready.read_cache, Number(n));
    assert.deepEqual([a.verdict, b.verdict], ["pass", "pass"]);
    assert.deepEqual(stats(err), [[reads, shared]], `--read-cache ${n}`);
  }
});
