// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
// The root package.json `overrides` pin glob and minimatch under Jest (TODO-120 D1). Each test drives one Jest call site
// of the overridden packages through the real Jest in a temp project and asserts a result that an empty match would
// change: test-exclude's minimatch (coverage instrumentation), jest-config's `projects` glob, @jest/reporters'
// coverageThreshold glob keys and jest-runtime's missing-module sibling hint. glob itself calls minimatch.
import { after, test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join, relative } from 'node:path';
import { fileURLToPath } from 'node:url';

const repo = fileURLToPath(new URL('../../', import.meta.url));
// Colors would prefix the stderr lines the threshold test filters; NODE_ENV=production makes npm omit dev deps.
const env = { ...process.env, CI: '1', FORCE_COLOR: '0', NO_COLOR: '1' };
delete env.JEST_WORKER_ID;
delete env.NODE_ENV;

const roots = [];
after(() => roots.forEach((r) => rmSync(r, { recursive: true, force: true })));
function fixture(files) {
  const root = realpathSync(mkdtempSync(join(tmpdir(), 'jest-overrides-')));
  roots.push(root);
  symlinkSync(join(repo, 'node_modules'), join(root, 'node_modules'), 'dir');
  for (const [p, text] of Object.entries(files)) {
    mkdirSync(dirname(join(root, p)), { recursive: true });
    writeFileSync(join(root, p), text);
  }
  return root;
}
function jest(root, ...args) {
  const out = join(root, 'out.json');
  const r = spawnSync(process.execPath, [join(repo, 'node_modules/jest/bin/jest.js'), '--watchman=false', '-i', '--json', '--outputFile', out, ...args], { cwd: root, env, encoding: 'utf8' });
  let report = null;
  try { report = JSON.parse(readFileSync(out, 'utf8')); } catch {}
  return { r, report };
}
const files = (root, report) => report.testResults.map((t) => relative(root, t.name)).sort();

test('npm resolves every glob and minimatch in the tree to the root overrides', () => {
  const { overrides } = JSON.parse(readFileSync(join(repo, 'package.json'), 'utf8'));
  const r = spawnSync('npm', ['ls', 'glob', 'minimatch', '--all', '--include=dev', '--json'], { cwd: repo, env, encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const found = { glob: new Set(), minimatch: new Set() };
  const walk = (deps = {}) => Object.entries(deps).forEach(([name, node]) => {
    if (name in found) found[name].add(node.version);
    walk(node.dependencies);
  });
  walk(JSON.parse(r.stdout).dependencies);
  assert.deepEqual({ glob: [...found.glob], minimatch: [...found.minimatch] }, { glob: [overrides.glob], minimatch: [overrides.minimatch] });
});

test('jest-config: a `projects` glob expands to every matching project and both run', () => {
  const root = fixture({
    'jest.config.cjs': "module.exports = { rootDir: __dirname, cacheDirectory: __dirname + '/.cache', projects: ['<rootDir>/packages/*'] };",
    'packages/one/jest.config.cjs': "module.exports = { displayName: 'one', cacheDirectory: __dirname + '/../../.cache' };",
    'packages/two/jest.config.cjs': "module.exports = { displayName: 'two', cacheDirectory: __dirname + '/../../.cache' };",
    'packages/one/one.test.js': "test('one', () => expect(1).toBe(1));",
    'packages/two/two.test.js': "test('two', () => expect(2).toBe(2));",
  });
  const { r, report } = jest(root, '-c', join(root, 'jest.config.cjs'));
  assert.equal(r.status, 0, r.stderr);
  assert.deepEqual(files(root, report), ['packages/one/one.test.js', 'packages/two/two.test.js']);
});

test('coverage: test-exclude leaves node_modules uninstrumented, and a coverageThreshold glob key fails only its matched file', () => {
  const root = fixture({
    'jest.config.cjs': `module.exports = {
      rootDir: __dirname, cacheDirectory: __dirname + '/.cache', collectCoverage: true,
      collectCoverageFrom: ['src/**/*.js'], coveragePathIgnorePatterns: [], transformIgnorePatterns: [],
      coverageReporters: ['json'], coverageDirectory: __dirname + '/coverage',
      coverageThreshold: { './src/low-*.js': { lines: 90 }, './src/high-*.js': { lines: 90 } },
    };`,
    'src/high-a.js': 'module.exports = (x) => x + 1;\n',
    'src/low-a.js': 'module.exports = (x) => {\n  if (x > 0) {\n    return 1;\n  }\n  const y = x - 1;\n  return y * 2;\n};\n',
    'src/untested.js': 'module.exports = () => 0;\n',
    'src/node_modules/dep.js': 'module.exports = () => 2;\n',
    'a.test.js': "const high = require('./src/high-a'); const low = require('./src/low-a'); const dep = require('./src/node_modules/dep');\ntest('calls', () => { expect(high(1)).toBe(2); expect(low(1)).toBe(1); expect(dep()).toBe(2); });\n",
  });
  const { r, report } = jest(root, '-c', join(root, 'jest.config.cjs'));
  assert.equal(report.numPassedTests, 1, r.stderr);
  const covered = Object.keys(JSON.parse(readFileSync(join(root, 'coverage/coverage-final.json'), 'utf8'))).map((f) => relative(root, f)).sort();
  assert.deepEqual(covered, ['src/high-a.js', 'src/low-a.js', 'src/untested.js']);
  assert.equal(r.status, 1, 'the low-* threshold fails the run');
  const thresholdLines = r.stderr.split('\n').filter((l) => /^Jest: Coverage|Coverage data for/.test(l)).map((l) => l.replaceAll(root + '/', ''));
  assert.deepEqual(thresholdLines, ['Jest: Coverage for lines (60%) does not meet "src/low-a.js" threshold (90%)']);
});

test('jest-runtime: a missing module names the sibling it found with another extension', () => {
  const root = fixture({
    'jest.config.cjs': "module.exports = { rootDir: __dirname, cacheDirectory: __dirname + '/.cache' };",
    'helper.data': 'x\n',
    'b.test.js': "test('missing', () => { require('./helper'); });\n",
  });
  const { report } = jest(root, '-c', join(root, 'jest.config.cjs'));
  const message = report.testResults[0].assertionResults[0].failureMessages.join('\n');
  assert.match(message, /Cannot find module '\.\/helper'/);
  assert.match(message, /However, Jest was able to find:\n\s*'\.\/helper\.data'/);
});
