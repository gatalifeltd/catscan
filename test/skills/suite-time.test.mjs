// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
// suite-time.mjs contract (TODO-123 D1-D10): each scan kind fires on its pattern and stays silent on the fixed
// variant; only the probed cache shapes are read; budget mode is a lower-only duration ratchet.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, utimesSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';

const script = fileURLToPath(new URL('../../plugins/catscan/skills/test-speedup/scripts/suite-time.mjs', import.meta.url));

// Real paths, as Jest writes them (macOS tmpdir() is a symlink into /private).
function tree(files) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'suite-time-')));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), typeof text === 'string' ? text : JSON.stringify(text));
  }
  return root;
}
const cli = (args) => spawnSync(process.execPath, [script, ...args], { encoding: 'utf8' });
const scanJson = (root, ...args) => {
  const r = cli(['--root', root, '--json', ...args]);
  assert.ok(r.status === 0 || r.status === 1, r.stderr);
  return { ...JSON.parse(r.stdout), status: r.status };
};
const at = (out, kind) => out.findings.filter((f) => f.kind === kind).map((f) => `${f.path}:${f.line}`);
const VITEST = 'node_modules/.vite/vitest/da39a3ee5e6b4b0d3255bfef95601890afd80709/results.json';
// The shape Vitest 5.1.0 writes (probed 2026-12-04): durations in ms, one lastRun per run.
const vitest = (files, lastRun = Date.now()) => ({ version: 1, projects: { '': { files: Object.fromEntries(Object.entries(files).map(([f, s]) => [f, { failed: false, duration: s * 1000, lastRun }])) } } });

test('bytes-as-json-array: spread, Array.from and number[] params beside a boundary call; base64 is silent', () => {
  const root = tree({
    'e2e/shots.spec.ts': [
      "import { readFileSync } from 'node:fs';",
      'test("loads a save", async ({ page }) => {',
      "  const bytes = [...readFileSync('a.sav')];",
      '  await page.evaluate((b) => window.debug.loadSave(b), bytes);',
      '  await page.evaluate((b) => window.debug.loadSave(b), Array.from(pngBuffer));',
      '  await page.evaluate((b) => window.debug.write(b), [...encodeSave()]);',
      '});',
    ].join('\n'),
    'e2e/api.ts': 'export async function loadSave(page, bytes: number[]) { await page.evaluate((b) => b, bytes); }\n',
    'e2e/fixed.spec.ts': [
      "import { readFileSync } from 'node:fs';",
      "const b64 = readFileSync('a.sav').toString('base64');",
      'await page.evaluate((b) => window.debug.loadSave(b), b64);',
      'const names = Array.from(items); const all = [...rows];',
    ].join('\n'),
    'src/no-boundary.ts': 'export const copy = (buf) => [...buf];\n',
    'e2e/in-string.ts': "await page.evaluate(() => 1); const how = 'sends [...buf] as an array';\n",
    'e2e/after-regex.spec.js': "const esc = (s) => s.replace(/'/g, \"\\\\'\");\nconst bytes = fs.readFileSync(p);\nawait page.evaluate((b) => draw(b), [...bytes]);\n",
    'e2e/template.spec.js': "await page.evaluate((s) => s, `${[...pngBuffer]}`);\n",
  });
  const out = scanJson(root);
  assert.deepEqual(at(out, 'bytes-as-json-array'), ['e2e/after-regex.spec.js:3', 'e2e/api.ts:1', 'e2e/shots.spec.ts:3', 'e2e/shots.spec.ts:5', 'e2e/shots.spec.ts:6', 'e2e/template.spec.js:1']);
  assert.match(out.findings[0].fix, /base64/);
  assert.equal(out.status, 1);
});

test('critical-path-file: one file over summed time / workers fires; a balanced run and the older run do not', () => {
  const now = Date.now();
  const heavy = tree({ 'package.json': '{}', 'test/mapgen.test.ts': '', 'test/a.test.ts': '', 'test/b.test.ts': '', [VITEST]: vitest({ 'test/mapgen.test.ts': 600, 'test/a.test.ts': 100, 'test/b.test.ts': 100 }, now) });
  const out = scanJson(heavy, '--workers', '4', '--kind', 'critical-path-file');
  assert.deepEqual(at(out, 'critical-path-file'), ['test/mapgen.test.ts:1']);
  assert.match(out.findings[0].message, /ideal wall of 200\.0 s/);
  // A file from an older run is not part of the newest run, so it neither fires nor counts in the sum.
  const mixed = vitest({ 'test/a.test.ts': 30, 'test/b.test.ts': 30 }, now);
  mixed.projects[''].files['test/old.test.ts'] = { failed: false, duration: 900000, lastRun: now - 86400000 };
  const balanced = tree({ [VITEST]: mixed });
  assert.deepEqual(at(scanJson(balanced, '--workers', '2'), 'critical-path-file'), []);
});

test('critical-path-file reads the Jest perf-cache shape and labels it an estimate; unknown shapes are skipped', () => {
  const root = tree({ 'test/x.test.js': '', 'test/y.test.js': '', 'test/z.test.js': '' });
  const cache = mkdtempSync(join(tmpdir(), 'suite-time-jest-'));
  writeFileSync(join(cache, 'perf-cache-aa-bb'), JSON.stringify({ [join(root, 'test/x.test.js')]: [1, 120000], [join(root, 'test/y.test.js')]: [1, 5000], [join(root, 'test/z.test.js')]: [0, 5000], '/elsewhere/other.test.js': [1, 999999] }));
  writeFileSync(join(cache, 'perf-cache-cc-dd'), '[1,2]');
  mkdirSync(join(root, 'node_modules/.vite/vitest/abc'), { recursive: true });
  writeFileSync(join(root, 'node_modules/.vite/vitest/abc/results.json'), JSON.stringify({ version: '0.34', results: [['x', { duration: 1 }]] }));
  const out = scanJson(root, '--jest-cache', cache, '--workers', '3');
  assert.deepEqual(at(out, 'critical-path-file'), ['test/x.test.js:1']);
  assert.match(out.findings[0].message, /estimate, runs may be mixed/);
  assert.equal(out.skipped.length, 2);
  assert.ok(out.skipped.some((s) => /unknown Jest perf-cache shape/.test(s.reason)));
  assert.ok(out.skipped.some((s) => /unknown Vitest cache shape/.test(s.reason)));
});

test('comment-budget: a stated run time fires with the measured ratio; step timings and plain comments do not', () => {
  const root = tree({
    'package.json': '{}',
    [VITEST]: vitest({ 'test/mapgen.test.ts': 600 }),
    'test/mapgen.test.ts': '// 5,184 maps: about a minute on a laptop\ntest("maps", () => {});\n// parse is ~10 ms\n',
    'test/plain.test.ts': '// checks every map seed\ntest("x", () => { const s = "takes 2 min"; });\n',
    'test/apart.test.ts': '// the walk takes\nconst x = 1;\n// 5 minutes of fixtures were trimmed\n',
  });
  const out = scanJson(root, '--kind', 'comment-budget');
  assert.deepEqual(at(out, 'comment-budget'), ['test/mapgen.test.ts:1']);
  assert.match(out.findings[0].message, /measured 600\.0 s, 10\.0x the comment/);
});

test('serial-configurations: a navigating loop inside one test fires; tests generated per configuration do not', () => {
  const root = tree({
    'e2e/walk.spec.ts': [
      'test("the walk", async ({ page }) => {',
      '  for (const cfg of CONFIGS) {',
      '    await page.setViewportSize(cfg.size);',
      '    await page.goto(`/screens?scale=${cfg.scale}`);',
      '  }',
      '  LOCALES.forEach(async (l) => { await page.goto(`/${l}`); });',
      '});',
    ].join('\n'),
    'e2e/split.spec.ts': [
      "test.describe.configure({ mode: 'parallel' });",
      'for (const cfg of CONFIGS) {',
      '  test(`walk ${cfg.name}`, async ({ page }) => { await page.goto(cfg.url); });',
      '}',
      'test("clicks", async ({ page }) => { for (const b of buttons) await b.click(); });',
    ].join('\n'),
  });
  assert.deepEqual(at(scanJson(root), 'serial-configurations'), ['e2e/walk.spec.ts:2', 'e2e/walk.spec.ts:6']);
});

test('--kind scopes findings and exit status; PATH limits the file scan; no cache is a skipped line', () => {
  const root = tree({ 'e2e/a.spec.ts': 'await page.evaluate((b) => b, [...buf]);\n// about a minute\n', 'helpers/b.ts': 'await page.evaluate((b) => b, [...bytes]);\n' });
  const only = scanJson(root, '--kind', 'serial-configurations');
  assert.equal(only.findings.length, 0);
  assert.equal(only.status, 0);
  assert.deepEqual(at(scanJson(root, '--kind', 'bytes-as-json-array', join(root, 'helpers')), 'bytes-as-json-array'), ['helpers/b.ts:1']);
  assert.ok(scanJson(root).skipped.some((s) => /no duration cache/.test(s.reason)));
});

test('PATH that matches nothing exits 2; --ignore takes ./ paths', () => {
  const root = tree({ 'e2e/a.spec.ts': 'await page.evaluate((b) => b, [...buf]);\n' });
  const r = cli(['--root', root, '--kind', 'bytes-as-json-array', 'no/such/helper.ts']);
  assert.equal(r.status, 2);
  assert.match(r.stderr, /matches no JS or TS file/);
  assert.equal(scanJson(root, '--ignore', './e2e').findings.length, 0);
  assert.equal(cli(['--root', root, '--kind', 'bytes-as-json-array', '.']).status, 1); // the root itself is a scope
  writeFileSync(join(root, 'e2e/big.spec.js'), `// ${'x'.repeat(1100000)}\n`);
  const big = cli(['--root', root, '--kind', 'bytes-as-json-array', 'e2e/big.spec.js']);
  assert.equal(big.status, 2);
  assert.match(big.stderr, /could not scan e2e\/big\.spec\.js \(over 1 MB\)/);
  const ignoredOnly = cli(['--root', root, '--ignore', 'e2e', '--kind', 'bytes-as-json-array', 'e2e/a.spec.ts']);
  assert.equal(ignoredOnly.status, 2); // a scope the ignore list empties scans nothing
  assert.equal(cli(['--root', root, '--workers', '0.5']).status, 2);
});

test('usage errors exit 2 and name the fix', () => {
  for (const [args, re] of [[['--kind', 'nope'], /kinds: bytes-as-json-array/], [['--bogus'], /unknown option --bogus/], [['--raise', '--budget', 'b.json'], /--raise needs --write/], [['--write'], /--write needs --budget/], [['--workers', '0'], /positive number/], [['--root', '/nonexistent-suite-time'], /is not a directory/], [['--budget', 'b.json', '--max-age-min', 'x'], /positive number/], [['--budget', 'b.json', '--floor-s', '-1'], /number of seconds/]]) {
    const r = cli(args);
    assert.equal(r.status, 2, args.join(' '));
    assert.match(r.stderr, re);
  }
  assert.equal(cli(['--help']).status, 0);
});

test('budget: write, pass, over, stale, missing, unbudgeted, orphan, no cache; --write lowers only unless --raise', () => {
  const now = Date.now();
  const root = tree({ 'package.json': '{}', 'test/a.test.ts': '', 'test/b.test.ts': '', [VITEST]: vitest({ 'test/a.test.ts': 20, 'test/b.test.ts': 4 }, now) });
  const file = join(root, 'budget.json');
  const run = (...a) => cli(['--root', root, '--budget', file, ...a]);
  assert.equal(run('--write').status, 0);
  assert.deepEqual(JSON.parse(readFileSync(file, 'utf8')), { 'test/a.test.ts': 20, 'test/b.test.ts': 4 });
  assert.equal(run().status, 0);
  const rewrite = (files, at = now) => writeFileSync(join(root, VITEST), JSON.stringify(vitest(files, at)));
  rewrite({ 'test/a.test.ts': 45, 'test/b.test.ts': 4 }); // over max(20 x 2, 20 + 10) = 40
  let r = run();
  assert.equal(r.status, 1);
  assert.match(r.stdout, /test\/a\.test\.ts: budget-over: runs 45\.0 s.*owner's call/);
  assert.equal(run('--write').status, 0); // lower-only: a slower file keeps its budget
  assert.equal(JSON.parse(readFileSync(file, 'utf8'))['test/a.test.ts'], 20);
  assert.equal(run('--write', '--raise').status, 0);
  assert.equal(JSON.parse(readFileSync(file, 'utf8'))['test/a.test.ts'], 45);
  rewrite({ 'test/a.test.ts': 10, 'test/b.test.ts': 4 }, now - 3 * 3600000);
  assert.match(run().stdout, /budget-stale.*run the unit suite/);
  rewrite({ 'test/a.test.ts': 10, 'test/c.test.ts': 1 });
  writeFileSync(join(root, 'test/c.test.ts'), '');
  r = run();
  assert.match(r.stdout, /test\/b\.test\.ts: budget-missing-entry/);
  assert.match(r.stdout, /test\/c\.test\.ts: budget-unbudgeted.*--write adds it/);
  assert.match(r.stdout, /faster: test\/a\.test\.ts/);
  writeFileSync(file, JSON.stringify({ 'test/gone.test.ts': 3 }));
  assert.match(run().stdout, /test\/gone\.test\.ts: budget-orphan.*drops it/);
  const empty = tree({ 'test/a.test.ts': '' });
  writeFileSync(join(empty, 'b.json'), '{}');
  r = cli(['--root', empty, '--budget', join(empty, 'b.json')]);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /budget-no-cache/);
});

test('budget: a Jest cache counts by file mtime', () => {
  const root = tree({ 'test/x.test.js': '' });
  const cache = mkdtempSync(join(tmpdir(), 'suite-time-jest-'));
  const p = join(cache, 'perf-cache-aa-bb');
  writeFileSync(p, JSON.stringify({ [join(root, 'test/x.test.js')]: [1, 8000] }));
  writeFileSync(join(root, 'b.json'), JSON.stringify({ 'test/x.test.js': 8 }));
  const run = () => cli(['--root', root, '--budget', join(root, 'b.json'), '--jest-cache', cache]);
  assert.equal(run().status, 0);
  const old = (Date.now() - 4 * 3600000) / 1000;
  utimesSync(p, old, old);
  assert.match(run().stdout, /budget-stale/);
  // Jest status 0 is a failed or crashed file: it never sets a budget.
  writeFileSync(p, JSON.stringify({ [join(root, 'test/x.test.js')]: [0, 100] }));
  const w = cli(['--root', root, '--budget', join(root, 'b.json'), '--jest-cache', cache, '--write']);
  assert.equal(w.status, 1);
  assert.match(w.stdout, /budget-failed-run/);
  assert.deepEqual(JSON.parse(readFileSync(join(root, 'b.json'), 'utf8')), { 'test/x.test.js': 8 });
  // --write names each budget it drops for a deleted file.
  writeFileSync(p, JSON.stringify({ [join(root, 'test/x.test.js')]: [1, 7000] }));
  writeFileSync(join(root, 'b.json'), JSON.stringify({ 'test/x.test.js': 8, 'test/gone.test.js': 3 }));
  assert.match(cli(['--root', root, '--budget', join(root, 'b.json'), '--jest-cache', cache, '--write']).stdout, /dropped: test\/gone\.test\.js/);
});

test('budget: a bad budget file, a failed run, no cache on --write and a foreign root all fail', () => {
  const now = Date.now();
  const root = tree({ 'package.json': '{}', 'test/a.test.ts': '', [VITEST]: vitest({ 'test/a.test.ts': 900 }, now) });
  const file = join(root, 'budget.json');
  const run = (...a) => cli(['--root', root, '--budget', file, ...a]);
  for (const bad of ['{"test/a.test.ts":"20"}', '{"test/a.test.ts":"fast"}', 'null', '[1]', '{bad']) {
    writeFileSync(file, bad);
    const r = run();
    assert.equal(r.status, 1, bad);
    assert.match(r.stdout, /budget-file-unreadable/, bad);
  }
  // A failed file's time never sets or lowers a budget and never passes the check.
  writeFileSync(file, JSON.stringify({ 'test/a.test.ts': 60 }));
  const failed = vitest({ 'test/a.test.ts': 0.1 }, now);
  failed.projects[''].files['test/a.test.ts'].failed = true;
  writeFileSync(join(root, VITEST), JSON.stringify(failed));
  let r = run('--write');
  assert.equal(r.status, 1);
  assert.match(r.stdout, /budget-failed-run.*make the suite pass/);
  assert.equal(JSON.parse(readFileSync(file, 'utf8'))['test/a.test.ts'], 60);
  r = run();
  assert.equal(r.status, 1);
  assert.doesNotMatch(r.stdout, /faster:/);
  // The printed next step carries the --root of the run.
  writeFileSync(join(root, VITEST), JSON.stringify(vitest({ 'test/a.test.ts': 10, 'test/b.test.ts': 1 }, now)));
  writeFileSync(join(root, 'test/b.test.ts'), '');
  assert.match(run().stdout, new RegExp(`--root ${root.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')} --write adds it`));
  // An unknown cache shape is a failure in budget mode.
  writeFileSync(join(root, VITEST), JSON.stringify({ version: '0.34', results: [] }));
  assert.match(run().stdout, /budget-cache-unreadable/);
  const empty = tree({ 'test/a.test.ts': '' });
  r = cli(['--root', empty, '--budget', join(empty, 'b.json'), '--write']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /budget-no-cache/);
  assert.throws(() => readFileSync(join(empty, 'b.json')));
  const foreign = tree({ 'package.json': '{}', [VITEST]: vitest({ 'other/x.test.ts': 5 }, now) });
  r = cli(['--root', foreign, '--budget', join(foreign, 'b.json'), '--write']);
  assert.equal(r.status, 1);
  assert.match(r.stdout, /budget-no-match.*--root the runner used/);
});

test('budget: a file in two Vitest projects fails if either project failed or ran over; foreign cache paths are not budgeted', () => {
  const now = Date.now();
  const two = (a, b) => ({ version: 1, projects: { node: { files: { 'test/a.test.ts': a } }, browser: { files: { 'test/a.test.ts': b } } } });
  const root = tree({ 'package.json': '{}', 'test/a.test.ts': '', 'budget.json': '{"test/a.test.ts":20}', [VITEST]: two({ failed: false, duration: 20000, lastRun: now }, { failed: true, duration: 100, lastRun: now }) });
  const run = (...a) => cli(['--root', root, '--budget', join(root, 'budget.json'), ...a]);
  assert.match(run().stdout, /test\/a\.test\.ts: budget-failed-run/);
  writeFileSync(join(root, VITEST), JSON.stringify(two({ failed: false, duration: 20000, lastRun: now }, { failed: false, duration: 90000, lastRun: now })));
  assert.match(run().stdout, /budget-over: runs 90\.0 s/);
  // A Jest cache shared with a nested checkout the project does not list: its paths never enter the budget.
  const jest = mkdtempSync(join(tmpdir(), 'suite-time-jest-'));
  mkdirSync(join(root, '.wt/test'), { recursive: true });
  writeFileSync(join(root, '.wt/.git'), 'gitdir: elsewhere\n'); // a linked worktree's marker
  writeFileSync(join(root, '.wt/test/a.test.js'), '');
  writeFileSync(join(jest, 'perf-cache-aa-bb'), JSON.stringify({ [join(root, '.wt/test/a.test.js')]: [1, 5000] }));
  writeFileSync(join(root, VITEST), JSON.stringify(two({ failed: false, duration: 20000, lastRun: now }, { failed: false, duration: 20000, lastRun: now })));
  assert.equal(run('--jest-cache', jest, '--write').status, 0);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(join(root, 'budget.json'), 'utf8'))), ['test/a.test.ts']);
});

test('budget: a generated test outside the file list still counts; a leftover cache of a removed project does not', () => {
  const now = Date.now();
  const root = tree({ 'test/x.test.js': '', 'b.json': '{"test/x.test.js":5}' });
  mkdirSync(join(root, '.gen'), { recursive: true }); // a dot folder the file list skips, like a gitignored output
  writeFileSync(join(root, '.gen/y.test.js'), '');
  const jest = mkdtempSync(join(tmpdir(), 'suite-time-jest-'));
  const fresh = join(jest, 'perf-cache-new-aa');
  writeFileSync(fresh, JSON.stringify({ [join(root, 'test/x.test.js')]: [1, 5000], [join(root, '.gen/y.test.js')]: [0, 300] }));
  const run = (...a) => cli(['--root', root, '--budget', join(root, 'b.json'), '--jest-cache', jest, ...a]);
  assert.match(run().stdout, /\.gen\/y\.test\.js: budget-failed-run/); // never silently dropped
  writeFileSync(fresh, JSON.stringify({ [join(root, 'test/x.test.js')]: [1, 5000] }));
  const left = join(jest, 'perf-cache-old-bb');
  writeFileSync(left, JSON.stringify({ [join(root, 'test/x.test.js')]: [0, 100] }));
  const day = (now - 86400000) / 1000;
  utimesSync(left, day, day);
  // A day-old file of a removed config fails closed and names the cache file to delete.
  assert.match(run().stdout, /budget-failed-run: the last run of this file failed \(.*perf-cache-old-bb\).*delete it/);
  // Two entries of one run close in time: the oldest stamp decides staleness.
  const near = (m) => (now - m * 60000) / 1000;
  writeFileSync(left, JSON.stringify({ [join(root, 'test/x.test.js')]: [1, 5000] }));
  utimesSync(left, near(125), near(125));
  utimesSync(fresh, near(115), near(115));
  assert.match(run().stdout, /budget-stale/);
});

test('a Vitest cache path that leaves the root is never counted', () => {
  const now = Date.now();
  const parent = realpathSync(mkdtempSync(join(tmpdir(), 'suite-time-up-')));
  writeFileSync(join(parent, 'outside.test.ts'), '');
  const root = join(parent, 'proj');
  mkdirSync(join(root, 'test'), { recursive: true });
  writeFileSync(join(root, 'package.json'), '{}');
  writeFileSync(join(root, 'test/a.test.ts'), '');
  mkdirSync(dirname(join(root, VITEST)), { recursive: true });
  writeFileSync(join(root, VITEST), JSON.stringify(vitest({ 'test/a.test.ts': 3, '../outside.test.ts': 2 }, now)));
  const file = join(root, 'b.json');
  assert.equal(cli(['--root', root, '--budget', file, '--write']).status, 0);
  assert.deepEqual(Object.keys(JSON.parse(readFileSync(file, 'utf8'))), ['test/a.test.ts']);
});
