// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
// The copyable-command guard: no `npx catscan` anywhere, no bare command in CI, only `npx @catscan/cli` on the Playwright
// and MCP pages, bare commands pass everywhere else; names, output prefixes and package.json scripts are not commands.
import { test } from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { spawnSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { commandProblems, commandSites, problem, COMMANDS } from "../check-commands.mjs";

const DOCS_CHECK = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "docs-check.mjs");
const F = "```";
const flagged = (text, file) => commandSites(text, file).filter((s) => problem(s, file)).map((s) => `${s.line}:${s.cmd}`);

// Value: protects=a CI step copied from the docs runs on a runner with no global install; fails_when=a bare command in a
// CI file or a yaml block passes; why_new=the guard is new; seam=none; no_claim=CI systems that preinstall catscan
test("CI: a bare command in a CI file or a yaml block fails, npx @catscan/cli passes", () => {
  assert.deepEqual(flagged("steps:\n  - run: catscan check shots\n", "examples/ci/x.yml"), ["2:catscan check shots"]);
  assert.deepEqual(flagged(`${F}yaml\n- run: npm ci && catscan doctor\n${F}\n`, "docs/recipes/ci.md"), ["2:catscan doctor"]);
  assert.deepEqual(flagged("steps:\n  - run: npx @catscan/cli check shots\n  - script: npx -y @catscan/cli@1.0.5 doctor\n", "examples/ci/x.yml"), []);
  for (const run of ['- run: FOO=1 catscan check x', '- run: sudo catscan check x', '- bash: catscan check x', 'script: ["catscan check x"]']) {
    assert.equal(flagged(`${run}\n`, "examples/ci/x.yml").length, 1, run);
  }
  assert.equal(flagged(`> ${F}yaml\n> - run: catscan doctor\n> ${F}\n`, "docs/recipes/ci.md").length, 1);
  assert.deepEqual(flagged(`${F}yml\n- run: catscan doctor\n${F}\n`, "docs/recipes/ci.md"), ["2:catscan doctor"]);
  assert.deepEqual(flagged("~~~yaml\n- run: catscan doctor\n~~~\n", "docs/recipes/ci.md"), ["2:catscan doctor"]);
  // A longer fence that shows a fence keeps its rule to its own close.
  assert.deepEqual(flagged(`${F}${"`"}yaml\n${F}\n- run: catscan doctor\n${F}${"`"}\n`, "docs/recipes/ci.md"), ["3:catscan doctor"]);
  assert.deepEqual(flagged("# catscan languages lists the locales\n- name: catscan check\n", "examples/ci/x.yml"), []);
});

// Value: protects=the terminal docs keep the bare form the global install runs; fails_when=a bare command outside CI and
// the Playwright/MCP pages is flagged; why_new=the guard is new; seam=none; no_claim=none
test("terminal docs: bare and npx @catscan/cli commands pass in shell blocks and inline", () => {
  assert.deepEqual(flagged(`${F}sh\ncatscan check shots --present Play\nnpx @catscan/cli doctor\n${F}\n`, "docs/cli.md"), []);
  assert.deepEqual(flagged("Run `catscan doctor --json` first.\n", "docs/cli.md"), []);
});

// Value: protects=a reader with only @catscan/playwright or @catscan/mcp can run the commands on those pages; fails_when=a
// bare or npx catscan command passes there; why_new=the guard is new; seam=none; no_claim=other pages
test("Playwright and MCP pages: a command without npx @catscan/cli fails in a block and inline", () => {
  assert.deepEqual(flagged(`${F}bash\ncatscan formats out --results r.json\n${F}\n`, "docs/recipes/playwright.md"), ["2:catscan formats out --results r.json"]);
  assert.deepEqual(flagged("Then run `npx catscan doctor`.\n", "docs/recipes/mcp.md"), ["1:npx catscan doctor"]);
  assert.deepEqual(flagged("Run `catscan doctor`.\n", "docs/recipes/upgrade.md"), ["1:catscan doctor"]);
  assert.deepEqual(flagged("Run `npx -p @catscan/cli catscan doctor`.\n", "docs/recipes/mcp.md"), ["1:npx -p @catscan/cli catscan doctor"]);
  assert.deepEqual(flagged("Run ``catscan doctor --json``.\n", "docs/recipes/mcp.md"), ["1:catscan doctor --json"]);
  assert.deepEqual(flagged(`${F}bash\nnpx @catscan/cli doctor\n${F}\nUse \`npx -y @catscan/cli@1.0.5 fit x\`.\n`, "packages/mcp/README.md"), []);
});

// Value: protects=the matcher hints a test failure prints; fails_when=a hint without npx @catscan/cli passes the repo check;
// why_new=the guard is new; seam=none; no_claim=hints built at run time
test("matcher hints: the real verdict.js passes, a bare hint in it would fail", (t) => {
  const root = path.join(path.dirname(fileURLToPath(import.meta.url)), "..", "..");
  const r = spawnSync(process.execPath, [path.join(root, "scripts/check-commands.mjs"), "--root", root], { encoding: "utf8" });
  assert.equal(r.status, 0, r.stderr);
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-hints-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  fs.mkdirSync(path.join(tmp, "packages/playwright/src"), { recursive: true });
  fs.writeFileSync(path.join(tmp, "packages/playwright/src/verdict.js"), '// catscan doctor in a comment\nconst h = "rerun; if it repeats, run catscan doctor";\n');
  const b = spawnSync(process.execPath, [path.join(root, "scripts/check-commands.mjs"), "--root", tmp], { encoding: "utf8" });
  assert.equal(b.status, 1);
  assert.doesNotMatch(b.stderr, /verdict\.js:1:/);
  assert.match(b.stderr, /verdict\.js:2: `catscan doctor`: a Playwright or MCP reader/);
});

// Value: protects=the three non-commands stay allowed where a command would fail; fails_when=a scripts entry, a bare
// name or the tool's message prefix is flagged, or a non-scripts JSON value or a "run" name passes; why_new=exceptions;
// seam=none; no_claim=yarn and pnpm scripts
test("exceptions: package.json scripts, a command's name, the tool's output prefix", () => {
  const pw = "docs/recipes/playwright.md";
  assert.deepEqual(flagged(`${F}json\n{\n  "scripts": {\n    "test:text": "catscan check shots"\n  }\n}\n${F}\n`, pw), []);
  assert.equal(flagged(`${F}json\n{\n  "scripts": {\n    "a": "x"\n  },\n  "b": "catscan check shots"\n}\n${F}\n`, pw).length, 1);
  assert.deepEqual(flagged(`${F}json\n{ "scripts": { "test:text": "catscan check shots" } }\n${F}\n`, pw), []);
  assert.deepEqual(flagged(`${F}json\n{\n  "steps": {\n    "x": "catscan check shots"\n  }\n}\n${F}\n`, pw), ["4:catscan check shots"]);
  assert.deepEqual(flagged("### `catscan pseudo`\n\n`catscan doctor` exits 0; `catscan results baseline` approves.\n", pw), []);
  assert.deepEqual(flagged("Run `catscan results baseline` once; `catscan check shots` fails.\n", pw), ["1:catscan results baseline", "1:catscan check shots"]);
  assert.deepEqual(flagged(`${F}\ncatscan pseudo: 7 strings transformed -> en-XA.json\n${F}\n`, pw), []);
  // The subcommands are the CLI's own table, so a new command is covered the day it ships.
  assert.ok(COMMANDS.includes("check") && COMMANDS.includes("pseudo"));
});

// Value: protects=pack-smoke runs the docs' commands whole; fails_when=a last quoted argument loses its quote, so the shell
// fails before catscan starts, or a quoted command keeps one; why_new=the extractor; seam=none; no_claim=multi-line commands
test("a command keeps its own quoted argument, and a quoted command loses its closing quote", () => {
  const cmds = (text, file) => commandSites(text, file).map((s) => s.cmd);
  assert.deepEqual(cmds(`${F}bash\ncatscan check shots --present "Play"\n${F}\n`, "docs/cli.md"), ['catscan check shots --present "Play"']);
  assert.deepEqual(cmds('steps:\n  - script: "npx @catscan/cli doctor"\n', "examples/ci/x.yml"), ["npx @catscan/cli doctor"]);
  // A line that opens with a fence but carries text is not a close.
  assert.deepEqual(flagged(`${F}yaml\n${F} {.yaml}\n- run: catscan doctor\n${F}\n`, "docs/recipes/ci.md"), ["3:catscan doctor"]);
});

// Value: protects=no reader is sent to the unscoped npm name; fails_when=npx catscan with any flag, or through another
// runner, passes in a doc, a script, a CI file or a runtime string, or the scoped forms are flagged; why_new=the name is
// not ours; seam=none; no_claim=a command split over two lines
test("npx catscan is refused on every reader-facing file", (t) => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-unscoped-"));
  t.after(() => fs.rmSync(tmp, { recursive: true, force: true }));
  const bad = { "README.md": "Use `npx catscan ...` in a project.", "docs/a.md": "npx -y catscan check x", "docs/b.md": "npx --no -- catscan --version",
    "examples/ci/x.yml": "- run: npx catscan check x", "examples/maestro/run.sh": "npx catscan check x", "plugins/p/scripts/a.mjs": "// pnpm dlx catscan check",
    "packages/core-js/src/a.js": 'const h = "run npx catscan doctor";',
    "docs/c.md": "npx catscan@latest check x", "docs/d.md": "npx catscan@1.0.5 doctor", "docs/e.md": "Run npx catscan.", "docs/f.md": "npx --yes=true catscan doctor",
    "docs/g.md": "npx --package=catscan catscan doctor", "docs/h.md": "npm x catscan doctor", "docs/i.md": "bun x catscan doctor", "docs/j.md": "npx -p catscan catscan doctor",
    "docs/k.md": "npx -y catscan-mcp", "docs/l.json": '{ "command": "npx", "args": ["-y", "catscan"] }', "docs/m.md": 'spawn("npx", ["catscan", "check"])',
    "docs/n.json": '"command": "npx", "args": ["-y", "catscan-mcp@1.0.5"]' };
  const ok = { "docs/ok.md": "npx @catscan/cli check x\nnpx -y @catscan/mcp@1.0.5\nnpx -p @catscan/cli catscan check x\nclaude mcp add catscan -- npx -y @catscan/mcp\nnpx catscan.dev\nnpx catscan-other\nthe npx cache; catscan check x\n",
    "node_modules/x/README.md": "npx catscan check", "docs/node_modules/x/a.md": "npx catscan check", "docs/ok.json": '{ "catscan": { "command": "npx", "args": ["-y", "@catscan/mcp@1.0.5"] } }' };
  for (const [f, text] of Object.entries({ ...bad, ...ok })) {
    fs.mkdirSync(path.dirname(path.join(tmp, f)), { recursive: true });
    fs.writeFileSync(path.join(tmp, f), `${text}\n`);
  }
  const hit = commandProblems(tmp).filter((p) => p.includes("unrelated npm package")).map((p) => p.split(":")[0]);
  assert.deepEqual(hit.sort(), Object.keys(bad).sort());
  // A run of flags is matched in linear time.
  fs.writeFileSync(path.join(tmp, "docs/ok.md"), `npx ${"--a ".repeat(5000)}x\n`);
  const t0 = Date.now();
  commandProblems(tmp);
  assert.ok(Date.now() - t0 < 2000, "a long run of flags is slow");
});

// Value: protects=docs-check runs the guard on a land export; fails_when=--public skips it; why_new=docs-check wiring;
// seam=none; no_claim=lab-only files
test("docs-check --public fails on a bare command in a CI example of an export", (t) => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-commands-"));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  fs.mkdirSync(path.join(root, "examples/ci"), { recursive: true });
  fs.writeFileSync(path.join(root, "README.md"), "# x\n");
  fs.writeFileSync(path.join(root, "examples/ci/github.yml"), "steps:\n  - run: catscan doctor\n");
  const bare = /examples\/ci\/github\.yml:2: `catscan doctor`/;
  const r = spawnSync(process.execPath, [DOCS_CHECK, "--public", "--root", root], { encoding: "utf8" });
  assert.equal(r.status, 1);
  assert.match(r.stderr, /examples\/ci\/github\.yml:2: `catscan doctor`: CI has no global install: write `npx @catscan\/cli doctor`/);
  // A git checkout without the lab's allowlist: its tracked files are scanned.
  for (const a of [["init", "-q"], ["add", "-A"]]) assert.equal(spawnSync("git", a, { cwd: root }).status, 0);
  assert.match(spawnSync(process.execPath, [DOCS_CHECK, "--public", "--root", root], { encoding: "utf8" }).stderr, bare);
});
