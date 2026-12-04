// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
"use strict";
// TODO-121 T2: `--then` chains without Vision: the splitter, inheritance, usage errors before any read, a core that
// dies mid-chain, and the read-cache default. The chain's output against separate runs is in test/read-share.test.js.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const args = require("../src/args");
const { Server } = require("../src/client");

const CLI = path.join(__dirname, "../../../bin/catscan.js");
const FAKE = path.join(__dirname, "fixtures/fake-core.js");

/** Runs the CLI against a fake core that logs each start and request. */
function run(argv, mode = "ok") {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-chain-"));
  const log = path.join(dir, "log");
  const bin = path.join(dir, "core");
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" ${mode} "${log}"\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [CLI, ...argv], { cwd: dir, encoding: "utf8", env: { ...process.env, CATSCAN_CORE_BINARY: bin, CATSCAN_NO_UPDATE_CHECK: "1" } });
  const lines = fs.existsSync(log) ? fs.readFileSync(log, "utf8").split("\n").filter(Boolean) : [];
  return { ...r, dir, starts: lines.filter((l) => l.endsWith(" start")).length, requests: lines.filter((l) => / req /.test(l)).length };
}

test("splitChain: values and paths after -- are never separators", () => {
  // Value: protects=D8; fails_when=an option value or a path named --then splits the chain; why_new=new parser; seam=none; no_claim=none beyond protects
  assert.equal(args.splitChain(["check", "a.png", "--present", "x"]), null);
  assert.deepEqual(args.splitChain(["check", "a.png", "--present", "--then", "--then", "overlap"]), [["check", "a.png", "--present", "--then"], ["overlap"]]);
  assert.deepEqual(args.splitChain(["truncated", "a.png", "--locale=de", "--then", "formats", "--", "--then"]), [["truncated", "a.png", "--locale=de"], ["formats", "--", "--then"]]);
  assert.deepEqual(args.optionWords(["x", "--layout", "{locale}/{screen}", "--locale=de", "--", "--locale", "fr"], "--locale"), ["--locale=de"]);
  // A --then that is only a value or a path is a plain run, never a one-check chain.
  assert.equal(args.splitChain(["check", "a.png", "--present", "--then"]), null);
  assert.equal(args.splitChain(["video", "v.mp4", "--", "--then"]), null);
});

test("usage errors name their check and stop before any core starts", () => {
  // Value: protects=D9, D10, D20, D22, D23 (exit 2 with a try: command, no Vision time); fails_when=a bad later segment starts reading, or the error hides which check; why_new=new surface; seam=fake core; no_claim=Vision
  const cases = [
    [["truncated", "--then", "overlap"], /then-paths: the first check of a chain needs its paths - try: catscan truncated <path> --then \.\.\./],
    [["truncated", "a.png", "--then", "video", "t.mp4", "--present", "x"], /then-command: .*got video - try: catscan video t\.mp4 --present x$/m],
    [["truncated", "a.png", "--then", "overlp"], /then-command: .*got overlp - try: --then overlap/],
    [["truncated", "a.png", "--then"], /then-command: .*got nothing/],
    [["truncated", "a.png", "--json", "--then", "overlap", "--format", "text"], /then-format: check 1 asks for --format json and check 2 for text/],
    [["truncated", "a.png", "--results", "r.json", "--then", "overlap", "--baseline", "r.json"], /then-file-reuse: r\.json is written by check 1 of the chain \(--results\) and read by check 2 \(--baseline\) - try: .*catscan overlap --baseline r\.json a\.png/],
    [["truncated", "a.png", "--then", "overlap", "--bogus"], /unknown-option: check 2 of the chain \(overlap\): unknown option --bogus/],
    [["truncated", "a.png", "--then", "formats", "--then", "overlap", "--boxes", "nope.json"], /boxes-not-found: check 3 of the chain \(overlap\): /],
    // A check that is wrong only with what it inherits is still a usage error of that check, never an internal one.
    [["truncated", "a.png", "--then", "check"], /missing-check: check 2 of the chain \(check\): /],
  ];
  // D10: the default macOS volume ignores case, so these name one file.
  if (process.platform === "darwin") cases.push([["truncated", "a.png", "--results", "R.json", "--then", "overlap", "--results", "r.json"], /then-file-reuse: R\.json is written by check 1 of the chain \(--results\) and written by check 2 \(--results\)/]);
  if (process.platform === "darwin") cases.push([["truncated", "a.png", "--results", "R\u00e9.json", "--then", "overlap", "--results", "Re\u0301.json"], /then-file-reuse: /]);
  for (const [argv, re] of cases) {
    const r = run(argv);
    assert.equal(r.status, 2, `${argv.join(" ")}: ${r.stderr}`);
    assert.match(r.stderr, re, argv.join(" "));
    assert.equal(r.stdout, "", argv.join(" "));
    assert.equal(r.starts, 0, argv.join(" "));
  }
});

test("a check without paths inherits the previous check's inputs; what it gives replaces only that item", () => {
  // Value: protects=D11, D19 (a path of its own keeps the inherited --locale; its own --locale wins); fails_when=adding a path drops --locale or an option is inherited over the segment's own; why_new=new behavior; seam=fake core; no_claim=what the checks find
  const r = run(["truncated", "a.png", "--locale", "de", "--layout", "{screen}.{locale}", "--then", "overlap", "--then", "formats", "b.png", "--then", "check", "--present", "x", "--locale", "fr"], "die");
  const heads = r.stdout.split("\n").filter((l) => l.startsWith("== "));
  assert.deepEqual(heads, [
    "== catscan truncated a.png --locale de --layout '{screen}.{locale}' ==",
    "== catscan overlap --locale de --layout '{screen}.{locale}' a.png ==",
    "== catscan formats b.png --locale de --layout '{screen}.{locale}' ==",
    "== catscan check --present x --locale fr --layout '{screen}.{locale}' b.png ==",
  ]);
});

test("inherited options go before a check's own --, and a check is validated with what it inherits", () => {
  // Value: protects=D11, D19 (an inherited --locale never becomes a path after --; a --catalog '{locale}' template sees the inherited locale); fails_when=inherited words are appended after -- or the check is parsed before inheriting; why_new=review finding; seam=fake core; no_claim=what the checks find
  const heads = (argv) => run(argv, "die").stdout.split("\n").filter((l) => l.startsWith("== "));
  assert.deepEqual(heads(["truncated", "a.png", "--locale", "de", "--then", "overlap", "--", "-w.png"]), [
    "== catscan truncated a.png --locale de ==",
    "== catscan overlap --locale de -- -w.png ==",
  ]);
  assert.deepEqual(heads(["truncated", "a.png", "--locale", "de", "--then", "untranslated", "--catalog", "{locale}.json"]), [
    "== catscan truncated a.png --locale de ==",
    "== catscan untranslated --catalog '{locale}.json' --locale de a.png ==",
  ]);
  assert.deepEqual(heads(["truncated", "a.png", "--locale", "de", "--then", "untranslated", "b.png", "--catalog", "{locale}.json"]), [
    "== catscan truncated a.png --locale de ==",
    "== catscan untranslated b.png --catalog '{locale}.json' --locale de ==",
  ]);
  // The chain's --format also goes before a check's own --: both checks print JSON, the second on -w.png.
  const r = run(["truncated", "a.png", "--json", "--then", "overlap", "--", "-w.png"]);
  assert.deepEqual(r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l).path), ["a.png", "-w.png"]);
});

test("--expect-locales and --expect-locales-from are one inherited item; stdin over the cap is image-too-large in every check", () => {
  // Value: protects=D19 (a check giving one expected-locale option does not also inherit the other), D12 (stdin's outcome, error too, is read once); fails_when=either flag is inherited past the other, or a later check reads the tail an image-too-large left; why_new=review finding; seam=fake core; no_claim=Vision
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-chain-"));
  fs.writeFileSync(path.join(dir, "fr.json"), "{}");
  const heads = run(["truncated", "a.png", "--layout", "{locale}/{screen}", "--expect-locales", "de", "--then", "overlap", "--expect-locales-from", dir], "die").stdout.split("\n").filter((l) => l.startsWith("== "));
  assert.deepEqual(heads, [
    "== catscan truncated a.png --layout '{locale}/{screen}' --expect-locales de ==",
    `== catscan overlap --expect-locales-from ${dir} --layout '{locale}/{screen}' a.png ==`,
  ]);
  const bin = path.join(dir, "core");
  fs.writeFileSync(bin, `#!/bin/sh\nexec "${process.execPath}" "${FAKE}" ok "${path.join(dir, "log")}"\n`, { mode: 0o755 });
  const r = spawnSync(process.execPath, [CLI, "check", "-", "--present", "x", "--then", "check", "--present", "y"], { cwd: dir, input: Buffer.alloc(48 * 1024 * 1024), maxBuffer: 1 << 26, encoding: "utf8", env: { ...process.env, CATSCAN_CORE_BINARY: bin, CATSCAN_NO_UPDATE_CHECK: "1" } });
  assert.equal(r.status, 4, r.stderr);
  assert.equal(r.stderr.match(/image-too-large: The image on stdin/g)?.length, 2, r.stderr);
});

test("a file written through a symlinked folder is the same file for then-file-reuse", () => {
  // Value: protects=D10 (one check never overwrites another's file through a link); fails_when=paths are compared as text only; why_new=review finding; seam=fake core; no_claim=hard links
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-chain-"));
  fs.mkdirSync(path.join(dir, "out"));
  fs.symlinkSync(path.join(dir, "out"), path.join(dir, "link"));
  const r = run(["truncated", "a.png", "--results", path.join(dir, "out/r.json"), "--then", "overlap", "--results", path.join(dir, "link/r.json")]);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /then-file-reuse: /);
  assert.equal(r.starts, 0);
});

test("-h, --help and -- given as an option's value, or a path after --, are not options of the chain", () => {
  // Value: protects=D9 (a chain never answers help instead of running when -h is a value; a `--present --` value is not the end of options); fails_when=the chain scans raw words for -h or --; why_new=review finding; seam=fake core; no_claim=what the checks find
  for (const argv of [["check", "a.png", "--absent", "-h", "--then", "overlap"], ["truncated", "a.png", "--then", "overlap", "--", "--help"]]) {
    const r = run(argv, "die");
    assert.notEqual(r.status, 0, argv.join(" "));
    assert.ok(r.starts > 0, argv.join(" "));
  }
  const r = run(["truncated", "a.png", "--locale", "de", "--then", "check", "--present", "--"], "die");
  assert.deepEqual(r.stdout.split("\n").filter((l) => l.startsWith("== ")), [
    "== catscan truncated a.png --locale de ==",
    "== catscan check --present -- --locale de a.png ==",
  ]);
});

test("under --format github the chain's own usage errors are escaped", () => {
  // Value: protects=spec 15 D6 in a chain (a newline in a path never starts a workflow command); fails_when=chain() writes before setting the escape; why_new=review finding; seam=fake core; no_claim=GitHub's parser
  const bad = "r\n::error::x.json";
  const r = run(["truncated", "a.png", "--format", "github", "--results", bad, "--then", "overlap", "--results", bad]);
  assert.equal(r.status, 2, r.stderr);
  assert.match(r.stderr, /then-file-reuse: r%0A::error::x\.json/);
  assert.doesNotMatch(r.stderr, /^::error::/m);
});

test("a core that dies in one check leaves the next check a new one; the exit code is the most severe", () => {
  // Value: protects=D13 and the exit order; fails_when=later checks reuse a dead core or the chain stops; why_new=new behavior; seam=fake core; no_claim=Vision
  const r = run(["truncated", "a.png", "--then", "overlap"], "die");
  assert.equal(r.status, 5, r.stderr);
  assert.equal(r.starts, 2);
  assert.equal(r.stdout.split("\n").filter((l) => l.startsWith("== ")).length, 2);
  const github = run(["truncated", "a.png", "--format", "github", "--then", "overlap"], "die");
  assert.equal(github.stdout.split("\n").filter((l) => l.startsWith("== ")).length, 0, "no header outside text output");
  // A check with no format of its own takes the chain's (D22), wherever --json is given.
  const json = run(["truncated", "a.png", "--then", "overlap", "--json"], "die");
  assert.equal(json.status, 5, json.stderr);
  assert.doesNotMatch(json.stderr, /then-format/);
  assert.equal(json.stdout.split("\n").filter((l) => l.startsWith("== ")).length, 0);
});

test("the read cache default comes from CATSCAN_READ_CACHE and reaches serve", () => {
  // Value: protects=D24 (the opt-out for Playwright, MCP and the library); fails_when=the env is ignored or a bad value passes through; why_new=new option; seam=none; no_claim=the core's use of it (ReadCacheTests)
  assert.equal(Server.readCacheDefault({}), 64);
  assert.equal(Server.readCacheDefault({ CATSCAN_READ_CACHE: "0" }), 0);
  assert.equal(Server.readCacheDefault({ CATSCAN_READ_CACHE: "200" }), 200);
  for (const bad of ["-1", "x", "1e3", "200000", ""]) assert.equal(Server.readCacheDefault({ CATSCAN_READ_CACHE: bad }), 64, bad);
  const s = new Server({ bin: process.execPath, args: null, readCache: 7 });
  assert.deepEqual(s.args.slice(-2), ["--read-cache", "7"]);
  s.proc.kill("SIGKILL");
});
