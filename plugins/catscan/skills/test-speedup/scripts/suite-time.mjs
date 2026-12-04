#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
// suite-time v1 (catscan test-speedup skill). Node built-ins only; imports the comment blanker and the file
// list from its sibling gpu-guard.mjs, so a project copies both files into one tools directory. Scan mode lists
// four suite-time patterns: binary data sent across a process boundary as a JSON number array, one test file
// that sets the unit suite's wall time, a run time written in a comment, and one test that walks every
// configuration serially. Budget mode is a per-file duration ratchet over the runners' own duration caches.
import { readdirSync, readFileSync, realpathSync, statSync, writeFileSync, existsSync } from 'node:fs';
import { availableParallelism } from 'node:os';
import { join, relative, resolve, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { blankJsComments, listFiles } from './gpu-guard.mjs';

export const VERSION = 1;
export const KINDS = ['bytes-as-json-array', 'critical-path-file', 'comment-budget', 'serial-configurations'];
const SELF = fileURLToPath(import.meta.url);
const MAX_BYTES = 1024 * 1024;
const JS_FILE = /\.(?:[cm]?[jt]sx?)$/;
const TEST_FILE = /(^|\/)(tests?|e2e|__tests__)\/|\.(test|spec)\.[cm]?[jt]sx?$/;
// A file smaller than this never counts as the critical path: on a small suite the ratio is noise.
const MIN_CRITICAL_S = 10;
const MIN_BUDGET_S = 5;

const USAGE = `usage: node suite-time.mjs [--root DIR] [--kind K]... [--workers N] [--jest-cache DIR]... [--ignore PATH]... [--json] [PATH...]
       node suite-time.mjs --budget FILE [--write [--raise]] [--factor F] [--floor-s S] [--max-age-min M] [--root DIR] [--jest-cache DIR]...
  Scan mode lists suite-time patterns; exit 0 clean, 1 findings, 2 usage error. Kinds:
    bytes-as-json-array    bytes spread into a number array in a file that crosses a process boundary
    critical-path-file     one test file longer than summed file time / workers (min ${MIN_CRITICAL_S} s)
    comment-budget         a run time of ${MIN_BUDGET_S} s or more written in a test file's comment
    serial-configurations  a loop inside one test that navigates per configuration
  --root DIR        project root (default: current directory)
  --kind K          only this kind, for the findings and the exit status (repeatable)
  --workers N       workers for the ideal wall (default availableParallelism() - 1, Vitest's default)
  --jest-cache DIR  Jest cacheDirectory holding perf-cache-* files (repeatable; npx jest --showConfig)
  --ignore PATH     skip files under this path, relative to the root (repeatable)
  PATH...           scan only these files or directories (the cache kinds still read every cache)
  Vitest caches are found at node_modules/.vite/vitest/*/results.json under the root and each package.
  Budget mode fails when a cached file runs over max(budget x F, budget + S) (defaults 2 and 10), when no
  cache exists, an entry is missing or older than M minutes (default 120), a cached file has no budget or a
  budget names a deleted file or the last run of a file failed. A file in several projects counts its slowest
  run and fails if any failed. The check needs a full, unsharded run: a partial run leaves files out. --write records the budgets (never from a failed
  run) and only lowers them unless --raise is given. Jest stamps its cache file, not each entry: run the full suite
  from an empty cacheDirectory before the check.
  suite-time v${VERSION}, catscan test-speedup skill (references/guards.md, Duration budget).`;

// ---------- duration caches ----------

const toPosix = (p) => p.split(sep).join('/');
// Jest keys its cache by real paths (macOS /var is /private/var), so the root is compared as a real path too.
const realRoot = (p) => { try { return realpathSync(resolve(p)); } catch { return resolve(p); } };

function vitestCacheFiles(root, files) {
  const dirs = new Set(['']);
  for (const f of files) if (f === 'package.json' || f.endsWith('/package.json')) dirs.add(f.slice(0, -'package.json'.length).replace(/\/$/, ''));
  const out = [];
  for (const d of dirs) {
    const base = join(root, d, 'node_modules', '.vite', 'vitest');
    let entries = [];
    try { entries = readdirSync(base, { withFileTypes: true }); } catch { continue; }
    for (const e of entries) {
      const p = join(base, e.name, 'results.json');
      if (e.isDirectory() && existsSync(p)) out.push({ path: p, base: join(root, d) });
    }
  }
  return out;
}

/** Reads the duration caches; returns { entries: [{ file, seconds, at, failed, source, group }], outside, skipped }.
 * `at` is the run time in ms (Vitest lastRun, Jest cache file mtime). Only probed shapes are parsed. Entries for
 * paths inside a nested git checkout, or no longer on disk and not in the file list, count in `outside`; a
 * gitignored file the runner ran (a generated test) is kept. */
export function readCaches({ root, files, jestCaches = [] }) {
  const known = new Set(files);
  const all = [];
  const entries = all;
  const skipped = [];
  for (const { path, base } of vitestCacheFiles(root, files)) {
    let data;
    try { data = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { skipped.push({ path, reason: `does not parse: ${e.message}` }); continue; }
    if (data?.version !== 1 || typeof data.projects !== 'object' || data.projects === null) {
      skipped.push({ path, reason: 'unknown Vitest cache shape (read: version 1 with projects, Vitest 5)' });
      continue;
    }
    for (const [project, p] of Object.entries(data.projects)) {
      for (const [rel, r] of Object.entries(p?.files ?? {})) {
        if (typeof r?.duration !== 'number') continue;
        entries.push({ file: toPosix(relative(root, resolve(base, rel))), seconds: r.duration / 1000, at: r.lastRun ?? 0, failed: r.failed === true, source: path, group: `${path}#${project}` });
      }
    }
  }
  for (const dir of jestCaches) {
    let names = [];
    try { names = readdirSync(dir).filter((n) => n.startsWith('perf-cache-')); } catch (e) { skipped.push({ path: dir, reason: `not readable: ${e.code ?? e.message}` }); continue; }
    if (!names.length) skipped.push({ path: dir, reason: 'no perf-cache-* files (run Jest once with this cacheDirectory)' });
    for (const n of names) {
      const path = join(dir, n);
      let data;
      try { data = JSON.parse(readFileSync(path, 'utf8')); } catch (e) { skipped.push({ path, reason: `does not parse: ${e.message}` }); continue; }
      if (typeof data !== 'object' || data === null || Array.isArray(data)) { skipped.push({ path, reason: 'unknown Jest perf-cache shape' }); continue; }
      const at = statSync(path).mtimeMs;
      for (const [abs, v] of Object.entries(data)) {
        if (!Array.isArray(v) || typeof v[1] !== 'number') continue;
        const rel = toPosix(relative(root, abs));
        if (rel.startsWith('..') || resolve(abs) !== abs) continue; // another project sharing the OS temp cache (keys are real paths)
        entries.push({ file: rel, seconds: v[1] / 1000, at, failed: v[0] === 0, source: path, group: `jest:${dir}` });
      }
    }
  }
  const nested = (file) => {
    const parts = file.split('/').slice(0, -1);
    for (let i = 1; i <= parts.length; i++) if (existsSync(join(root, ...parts.slice(0, i), '.git'))) return true;
    return false;
  };
  const inside = all.filter((e) => !e.file.startsWith('..') && (known.has(e.file) || (existsSync(join(root, e.file)) && !nested(e.file))));
  return { entries: inside, outside: all.length - inside.length, skipped };
}

// The newest entry per file wins; for Vitest only the newest run of each project counts as one run.
function latestRun(entries) {
  const newest = new Map();
  for (const e of entries) if (!e.group.startsWith('jest:')) newest.set(e.group, Math.max(newest.get(e.group) ?? 0, e.at));
  return entries.filter((e) => e.group.startsWith('jest:') || e.at === newest.get(e.group));
}

// One result per file. A file that runs in several projects (Vitest `projects`, Jest configs) takes its slowest
// time, its oldest stamp and fails if any project failed, so one project cannot hide another. This fails closed
// on a leftover cache of a removed config too; `failedIn` and `oldestIn` name the cache file so the user can
// delete a leftover instead of the tool guessing which entries are current.
function byFile(entries) {
  const m = new Map();
  for (const e of entries) {
    const o = m.get(e.file);
    if (!o) { m.set(e.file, { ...e, failedIn: e.failed ? e.source : null, oldestIn: e.source }); continue; }
    if (e.failed && !o.failed) o.failedIn = e.source;
    o.failed ||= e.failed;
    o.seconds = Math.max(o.seconds, e.seconds);
    if (e.at < o.at) { o.at = e.at; o.oldestIn = e.source; }
  }
  return m;
}

// ---------- source scans ----------

// Code with string contents blanked, so brackets inside them do not count. A ' or " string ends at a newline
// (JS allows none), so a quote in a regex literal or JSX text blanks one line at most; `${...}` stays code.
function structural(code) {
  let out = '';
  for (let i = 0; i < code.length; i++) {
    const c = code[i];
    if (c !== '"' && c !== "'" && c !== '`') { out += c; continue; }
    out += c;
    let j = i + 1;
    while (j < code.length && code[j] !== c) {
      if (c !== '`' && code[j] === '\n') break;
      if (code[j] === '\\') { out += ' '; j++; if (j < code.length) out += code[j] === '\n' ? '\n' : ' '; j++; continue; }
      if (c === '`' && code[j] === '$' && code[j + 1] === '{') {
        let depth = 0;
        for (; j < code.length; j++) {
          out += code[j];
          if (code[j] === '{') depth++;
          else if (code[j] === '}' && --depth === 0) { j++; break; }
        }
        continue;
      }
      out += code[j] === '\n' ? '\n' : ' ';
      j++;
    }
    if (j < code.length) out += code[j];
    i = j;
  }
  return out;
}

function matchClose(s, open) {
  const pair = { '(': ')', '{': '}', '[': ']' }[s[open]];
  let depth = 0;
  for (let i = open; i < s.length; i++) {
    if (s[i] === s[open]) depth++;
    else if (s[i] === pair && --depth === 0) return i;
  }
  return -1;
}

const lineAt = (s, index) => s.slice(0, index).split('\n').length;

const BOUNDARY = /\.(?:evaluate|evaluateHandle|exposeFunction|exposeBinding|addInitScript)\s*\(|\bipc(?:Renderer|Main)\.\w+\s*\(|\bwebContents\.send\s*\(|\.postMessage\s*\(/;
const BYTE_NAME = /bytes?|buf|buffer|png|jpe?g|image|img|save|blob|u8|uint8|binary/i;
const SOURCE = String.raw`(new\s+(?:Uint8Array|Buffer)\b|Buffer\.from\s*\(|[\w$]+\s*\.\s*readFileSync\s*\(|readFileSync\s*\(|[\w$.]*[\w$]+(?:\s*\([^()]*\))?)`;
const SPREAD = new RegExp(String.raw`\[\s*\.\.\.\s*` + SOURCE, 'g');
const FROM = new RegExp(String.raw`\bArray\.from\s*\(\s*` + SOURCE, 'g');
const PARAM = /\b(?:bytes?|data|buf|buffer)\w*\??\s*:\s*(?:number\s*\[\s*\]|Array\s*<\s*number\s*>)/gi;

function isByteSource(src) {
  if (/^(?:new\s|Buffer\.from|[\w$]+\s*\.\s*readFileSync|readFileSync)/.test(src)) return true;
  const name = src.replace(/\s*\([^()]*\)$/, '').split('.').pop();
  return BYTE_NAME.test(name);
}

function scanBytes(code) {
  if (!BOUNDARY.test(code)) return [];
  const mask = structural(code); // a match that starts inside a string is not code
  const inCode = (i) => mask[i] === code[i];
  const out = [];
  for (const re of [SPREAD, FROM]) {
    re.lastIndex = 0;
    for (let m; (m = re.exec(code));) if (inCode(m.index) && isByteSource(m[1])) out.push({ line: lineAt(code, m.index), what: `${m[0].replace(/\s+/g, ' ').trim()} turns bytes into a JSON number array in a file that sends data across a process boundary` });
  }
  PARAM.lastIndex = 0;
  for (let m; (m = PARAM.exec(code));) if (inCode(m.index)) out.push({ line: lineAt(code, m.index), what: `${m[0].replace(/\s+/g, ' ')} takes bytes as a number array` });
  return out;
}

const TIME = /(?:\b(?:about|around|roughly|approx(?:imately|\.)?|under|takes?|took|budget|within|at most|less than)\b:?[ \t]{0,3}|~[ \t]?)(an?|one|half an?|\d+(?:\.\d+)?)[ \t]?(ms|milliseconds?|s|secs?|seconds?|m|mins?|minutes?|h|hours?)\b/gi;
function seconds(count, unit) {
  const n = /^half/i.test(count) ? 0.5 : /^(an?|one)$/i.test(count) ? 1 : Number(count);
  const u = unit.toLowerCase();
  const scale = /^(ms|milliseconds?)$/.test(u) ? 0.001 : /^(s|secs?|seconds?)$/.test(u) ? 1 : /^(m|mins?|minutes?)$/.test(u) ? 60 : 3600;
  return n * scale;
}

// Comment text only: the characters blankJsComments turned into spaces.
function commentsOnly(raw, blanked) {
  let out = '';
  for (let i = 0; i < raw.length; i++) out += raw[i] === '\n' ? '\n' : blanked[i] === raw[i] ? ' ' : raw[i];
  return out;
}

function scanCommentBudget(raw, blanked) {
  const text = commentsOnly(raw, blanked);
  const out = [];
  TIME.lastIndex = 0;
  for (let m; (m = TIME.exec(text));) {
    const stated = seconds(m[1], m[2]);
    // Under MIN_BUDGET_S a comment times a step (a parse, a frame), not the file.
    if (stated >= MIN_BUDGET_S) out.push({ line: lineAt(text, m.index), phrase: m[0].trim(), stated });
  }
  return out;
}

const TEST_CALL = /\b(?:test|it)(?:\.(?:only|skip|slow|fixme|fail|concurrent))?\s*\(/g;
const LOOP = /\bfor\s*(?:await\s*)?\(\s*(?:const|let|var)\s+[^;)]*?\bof\b|\.forEach\s*\(/g;
const NAVIGATE = /\.(?:goto|reload|setViewportSize|newPage|newContext)\s*\(/;

function scanSerial(code) {
  const s = structural(code);
  const out = [];
  TEST_CALL.lastIndex = 0;
  for (let t; (t = TEST_CALL.exec(s));) {
    const open = t.index + t[0].length - 1;
    const close = matchClose(s, open);
    if (close < 0) continue;
    const body = s.slice(open, close);
    if (!/=>|function/.test(body)) continue; // test.describe.configure and similar, not a test with a body
    LOOP.lastIndex = 0;
    for (let l; (l = LOOP.exec(body));) {
      const at = open + l.index;
      const paren = l[0].startsWith('.') ? at + l[0].length - 1 : s.indexOf('(', at);
      const headEnd = matchClose(s, paren);
      if (headEnd < 0) continue;
      let loopBody;
      if (l[0].startsWith('.')) loopBody = s.slice(paren, headEnd);
      else {
        const brace = s.slice(headEnd + 1).search(/\S/) + headEnd + 1;
        loopBody = s[brace] === '{' ? s.slice(brace, matchClose(s, brace)) : s.slice(headEnd + 1, s.indexOf(';', headEnd) + 1);
      }
      if (/\bawait\b/.test(loopBody) && NAVIGATE.test(loopBody)) out.push({ line: lineAt(s, at), what: 'one test loops over configurations and navigates for each, so they run serially on one worker' });
    }
    TEST_CALL.lastIndex = close;
  }
  return out;
}

// ---------- scan mode ----------

const FIX = {
  'bytes-as-json-array': 'send base64 (bytes.toString(\'base64\'), decode in the page) or serve the bytes on an HTTP route the test server has; type the test API parameter as string (references/web-e2e.md, Bytes into the page)',
  'critical-path-file': 'split the file so its parts run on several workers, then measure the suite before and after (references/unit-and-cache.md, Critical-path file)',
  'comment-budget': 'replace the comment with the duration budget: node suite-time.mjs --budget <file> after the unit suite (references/guards.md, Duration budget)',
  'serial-configurations': 'with more than one worker, generate one test per configuration in a parallel describe or in separate files, and measure; with one worker keep the loop (references/web-e2e.md, Configurations)',
};

const under = (path, list) => list.some((p) => p === '' || path === p || path.startsWith(`${p.replace(/\/$/, '')}/`));

/** Scans `root`; returns { findings, skipped, notes, caches }. */
export function scan({ root = '.', kinds = KINDS, workers = Math.max(1, availableParallelism() - 1), jestCaches = [], ignore = [], paths = [] } = {}) {
  const abs = realRoot(root);
  const notes = [];
  const findings = [];
  const skipped = [];
  const files = listFiles(abs, notes, 'suite-time').sort();
  const want = new Set(kinds);
  const self = toPosix(relative(abs, SELF));
  const caches = readCaches({ root: abs, files, jestCaches });
  skipped.push(...caches.skipped);
  const runs = latestRun(caches.entries);
  const durations = byFile(runs);
  if (!caches.entries.length && (want.has('critical-path-file') || want.has('comment-budget'))) {
    skipped.push({ path: abs, reason: 'no duration cache: no node_modules/.vite/vitest/*/results.json and no --jest-cache perf-cache-* files; run the unit suite once (for Jest pass its cacheDirectory from npx jest --showConfig)' });
  }
  const norm = (p) => toPosix(relative(abs, realRoot(resolve(abs, p))));
  const scoped = paths.map(norm);
  const ignored = ignore.map(norm);
  const considered = [];
  for (const path of files) {
    if (!JS_FILE.test(path) || path === self || under(path, ignored) || (scoped.length && !under(path, scoped))) continue;
    if (path.split('/').some((d) => d === 'node_modules')) continue;
    let raw;
    try {
      if (!statSync(join(abs, path)).isFile()) continue;
      considered.push(path);
      if (statSync(join(abs, path)).size > MAX_BYTES) { skipped.push({ path, reason: 'over 1 MB' }); continue; }
      raw = readFileSync(join(abs, path), 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') continue; // deleted in the tree, still in the git index: nothing to scan
      skipped.push({ path, reason: `not readable: ${e.code ?? e.message}` });
      continue;
    }
    const code = blankJsComments(raw);
    if (want.has('bytes-as-json-array')) for (const f of scanBytes(code)) findings.push({ path, line: f.line, kind: 'bytes-as-json-array', message: f.what });
    if (!TEST_FILE.test(path)) continue;
    if (want.has('comment-budget')) {
      const d = durations.get(path);
      for (const b of scanCommentBudget(raw, code)) {
        const measured = d ? `; measured ${d.seconds.toFixed(1)} s, ${(d.seconds / b.stated).toFixed(1)}x the comment` : '; no cached duration for this file';
        findings.push({ path, line: b.line, kind: 'comment-budget', message: `a comment states a run time ("${b.phrase}")${measured}` });
      }
    }
    if (want.has('serial-configurations')) for (const f of scanSerial(code)) findings.push({ path, line: f.line, kind: 'serial-configurations', message: f.what });
  }
  if (want.has('critical-path-file')) {
    const groups = new Map();
    for (const e of runs) {
      const key = e.group.startsWith('jest:') ? e.group : e.source;
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(e);
    }
    for (const [key, list] of groups) {
      const total = list.reduce((a, e) => a + e.seconds, 0);
      const ideal = total / workers;
      const top = list.reduce((a, e) => (e.seconds > a.seconds ? e : a));
      if (list.length < 2 || top.seconds < MIN_CRITICAL_S || top.seconds <= ideal) continue;
      const est = key.startsWith('jest:') ? ' (estimate, runs may be mixed)' : '';
      findings.push({ path: top.file, line: 1, kind: 'critical-path-file', message: `runs ${top.seconds.toFixed(1)} s; summed file time ${total.toFixed(1)} s over ${workers} workers is an ideal wall of ${ideal.toFixed(1)} s${est}; ${list.length} files in the run` });
    }
  }
  for (const f of findings) f.fix = FIX[f.kind];
  findings.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : a.line - b.line));
  // A guard scoped to paths that select no file (none there, or all ignored) would pass on an empty scan.
  const unmatched = paths.filter((p, i) => !considered.some((f) => under(f, [scoped[i]])));
  // A scoped file the scan could not read was never checked: the guard must not pass on it.
  const skippedScoped = scoped.length ? skipped.filter((k) => !k.path.startsWith('/') && under(k.path, scoped)) : [];
  return { findings, skipped, notes, unmatched, skippedScoped, caches: [...new Set(caches.entries.map((e) => e.source))] };
}

// ---------- budget mode ----------

/** Checks or writes a duration budget; returns { failures, lower, dropped, written }. `cmd` is the command line that
 * reran this check (root and caches included), so the next steps it prints work as printed. */
export function budget({ root = '.', file, write = false, raise = false, factor = 2, floorS = 10, maxAgeMin = 120, jestCaches = [], now = Date.now(), cmd = `node suite-time.mjs --budget ${file}` }) {
  const abs = realRoot(root);
  const notes = [];
  const files = listFiles(abs, notes, 'suite-time');
  const { entries, outside, skipped } = readCaches({ root: abs, files, jestCaches });
  const failures = skipped.map((s) => ({ kind: 'budget-cache-unreadable', path: s.path, message: s.reason, next: 'fix or delete that cache file, run the unit suite, then rerun the check' }));
  const current = byFile(latestRun(entries));
  const done = (extra = {}) => ({ failures, lower: [], dropped: [], written: false, notes, ...extra });
  let old = {};
  if (existsSync(file)) {
    let bad;
    try { old = JSON.parse(readFileSync(file, 'utf8')); } catch (e) { bad = e.message; }
    if (!bad && (typeof old !== 'object' || old === null || Array.isArray(old))) bad = 'not a JSON object of path: seconds';
    if (!bad) for (const [p, v] of Object.entries(old)) if (typeof v !== 'number' || !Number.isFinite(v) || v < 0) { bad = `budget for ${p} is ${JSON.stringify(v)}, not a number of seconds`; break; }
    if (bad) return done({ failures: [{ kind: 'budget-file-unreadable', path: file, message: bad, next: `fix it, or delete it and run ${cmd} --write` }] });
  }
  const exists = (p) => existsSync(join(abs, p));
  if (!entries.length && outside) {
    failures.push({ kind: 'budget-no-match', path: abs, message: `${outside} cached files, none in this project's file list`, next: 'pass the --root the runner used' });
    return done();
  }
  if (!entries.length) {
    failures.push({ kind: 'budget-no-cache', path: abs, message: 'no Vitest results.json or Jest perf-cache found', next: 'run the unit suite, then rerun (for Jest pass --jest-cache <cacheDirectory>)' });
    return done();
  }
  const live = [...current].filter(([p]) => exists(p));
  if (!live.length) {
    failures.push({ kind: 'budget-no-match', path: abs, message: `${current.size} cached files, none under this root`, next: 'pass the --root the runner used' });
    return done();
  }
  // A failed or crashed file's time is not a measurement: it must never set, lower or pass a budget.
  for (const [p, e] of live) if (e.failed) failures.push({ kind: 'budget-failed-run', path: p, message: `the last run of this file failed (${e.failedIn})`, next: `make the suite pass, then rerun ${cmd}${write ? ' --write' : ''}; if that cache file is left from a removed config, delete it` });
  if (write) {
    if (failures.length) return done();
    const next = {};
    const dropped = [];
    for (const [p, b] of Object.entries(old)) if (exists(p)) next[p] = b; else dropped.push(p);
    for (const [p, e] of live) {
      const s = Math.round(e.seconds * 10) / 10;
      next[p] = p in next && !raise ? Math.min(next[p], s) : s;
    }
    const sorted = Object.fromEntries(Object.keys(next).sort().map((k) => [k, next[k]]));
    writeFileSync(file, `${JSON.stringify(sorted, null, 2)}\n`);
    return done({ dropped, written: true });
  }
  const writeCmd = `${cmd} --write`;
  const lower = [];
  for (const [p, b] of Object.entries(old)) {
    if (!exists(p)) { failures.push({ kind: 'budget-orphan', path: p, message: 'budget for a file that no longer exists', next: `${writeCmd} drops it` }); continue; }
    const e = current.get(p);
    if (!e) { failures.push({ kind: 'budget-missing-entry', path: p, message: 'no cached duration for a budgeted file', next: 'run the full unit suite, then rerun the check' }); continue; }
    if (e.failed) continue; // reported above
    const age = (now - e.at) / 60000;
    if (age > maxAgeMin) { failures.push({ kind: 'budget-stale', path: p, message: `cached duration is ${Math.round(age)} min old (limit ${maxAgeMin}; ${e.oldestIn})`, next: 'run the unit suite, then rerun the check; if that cache file is left from a removed config, delete it' }); continue; }
    const cap = Math.max(b * factor, b + floorS);
    if (e.seconds > cap) failures.push({ kind: 'budget-over', path: p, message: `runs ${e.seconds.toFixed(1)} s, budget ${b} s, limit ${cap.toFixed(1)} s`, next: 'make the file faster or split it; raising the budget is the owner\'s call (--write --raise)' });
    else if (e.seconds < b / factor) lower.push({ path: p, seconds: e.seconds, budget: b });
  }
  for (const [p] of live) if (!(p in old)) failures.push({ kind: 'budget-unbudgeted', path: p, message: 'cached test file has no budget', next: `${writeCmd} adds it` });
  return { failures, lower, dropped: [], written: false, notes, writeCmd };
}

// ---------- CLI ----------

function parseArgs(argv) {
  const o = { root: '.', kinds: [], workers: null, jestCaches: [], jestCacheArgs: [], ignore: [], paths: [], json: false, help: false, budget: null, write: false, raise: false, factor: 2, floorS: 10, maxAgeMin: 120 };
  const num = (a, v) => { const n = Number(v); if (!Number.isFinite(n) || n <= 0) throw new Error(`${a} needs a positive number, got ${v}`); return n; };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--help' || a === '-h') o.help = true;
    else if (a === '--json') o.json = true;
    else if (a === '--write') o.write = true;
    else if (a === '--raise') o.raise = true;
    else if (['--root', '--kind', '--workers', '--jest-cache', '--ignore', '--budget', '--factor', '--floor-s', '--max-age-min'].includes(a)) {
      const v = argv[++i];
      if (v === undefined || v.startsWith('--')) throw new Error(`${a} needs a value`);
      if (a === '--root') o.root = v;
      else if (a === '--kind') { if (!KINDS.includes(v)) throw new Error(`unknown kind ${v}; kinds: ${KINDS.join(', ')}`); o.kinds.push(v); }
      else if (a === '--workers') { o.workers = Math.floor(num(a, v)); if (o.workers < 1) throw new Error(`--workers needs a whole number of 1 or more, got ${v}`); }
      else if (a === '--jest-cache') { o.jestCaches.push(resolve(v)); o.jestCacheArgs.push(v); }
      else if (a === '--ignore') o.ignore.push(v);
      else if (a === '--budget') o.budget = v;
      else if (a === '--factor') o.factor = num(a, v);
      else if (a === '--floor-s') { o.floorS = Number(v); if (!Number.isFinite(o.floorS) || o.floorS < 0) throw new Error(`--floor-s needs a number of seconds, got ${v}`); }
      else o.maxAgeMin = num(a, v);
    } else if (a.startsWith('-')) throw new Error(`unknown option ${a}`);
    else o.paths.push(a);
  }
  if (o.raise && !o.write) throw new Error('--raise needs --write');
  if ((o.write || o.raise) && !o.budget) throw new Error('--write needs --budget FILE');
  if (o.budget && (o.kinds.length || o.paths.length)) throw new Error('--budget takes no --kind or PATH');
  return o;
}

export function main(argv = process.argv.slice(2)) {
  let o;
  try {
    o = parseArgs(argv);
    if (!o.help) {
      let isDir = false;
      try { isDir = statSync(o.root).isDirectory(); } catch {}
      if (!isDir) throw new Error(`--root ${o.root} is not a directory`);
    }
  } catch (e) {
    process.stderr.write(`suite-time: ${e.message}\n${USAGE}\n`);
    return 2;
  }
  if (o.help) { process.stdout.write(`${USAGE}\n`); return 0; }
  if (o.budget) {
    const q = (v) => (/^[\w./@:+-]+$/.test(v) ? v : `'${v.replace(/'/g, "'\\''")}'`);
    const cmd = ['node', q(process.argv[1] ? relative(process.cwd(), process.argv[1]) || SELF : 'suite-time.mjs'), '--budget', q(o.budget), ...(o.root !== '.' ? ['--root', q(o.root)] : []), ...o.jestCacheArgs.flatMap((d) => ['--jest-cache', q(d)])].join(' ');
    const r = budget({ root: o.root, file: resolve(o.budget), write: o.write, raise: o.raise, factor: o.factor, floorS: o.floorS, maxAgeMin: o.maxAgeMin, jestCaches: o.jestCaches, cmd });
    for (const n of r.notes) process.stderr.write(`${n}\n`);
    if (o.json) process.stdout.write(`${JSON.stringify({ failures: r.failures, lower: r.lower, written: r.written }, null, 2)}\n`);
    else {
      const out = r.failures.map((f) => `${f.path}: ${f.kind}: ${f.message}; next: ${f.next}`);
      for (const d of r.dropped) out.push(`dropped: ${d}: the file no longer exists`);
      for (const l of r.lower) out.push(`faster: ${l.path}: ${l.seconds.toFixed(1)} s against a budget of ${l.budget} s; lower it with ${cmd} --write`);
      out.push(r.written ? `suite-time: wrote ${o.budget}` : `suite-time: budget ${r.failures.length ? 'FAILED' : 'ok'}, ${r.failures.length} failures, ${r.lower.length} faster`);
      process.stdout.write(`${out.join('\n')}\n`);
    }
    return r.failures.length ? 1 : 0;
  }
  const r = scan({ root: o.root, kinds: o.kinds.length ? o.kinds : KINDS, workers: o.workers ?? undefined, jestCaches: o.jestCaches, ignore: o.ignore, paths: o.paths });
  for (const n of r.notes) process.stderr.write(`${n}\n`);
  if (r.skippedScoped.length) {
    process.stderr.write(`suite-time: could not scan ${r.skippedScoped.map((k) => `${k.path} (${k.reason})`).join(', ')}; a scoped guard must read every file it names\n`);
    return 2;
  }
  if (r.unmatched.length) {
    process.stderr.write(`suite-time: ${r.unmatched.join(', ')} matches no JS or TS file under ${o.root}; a guard scoped to nothing would always pass\n`);
    return 2;
  }
  if (o.json) process.stdout.write(`${JSON.stringify({ findings: r.findings, skipped: r.skipped, caches: r.caches }, null, 2)}\n`);
  else {
    const out = r.findings.map((f) => `${f.path}:${f.line}: ${f.kind}: ${f.message}; fix: ${f.fix}`);
    for (const s of r.skipped) out.push(`skipped: ${s.path}: ${s.reason}`);
    out.push(`suite-time: ${r.findings.length} findings, ${r.caches.length} duration caches, ${r.skipped.length} skipped`);
    process.stdout.write(`${out.join('\n')}\n`);
  }
  return r.findings.length ? 1 : 0;
}

// Entry point check on real paths: Node resolves the main module through symlinks (macOS /var -> /private/var).
const isMain = () => { try { return realpathSync(process.argv[1]) === realpathSync(SELF); } catch { return false; } };
if (process.argv[1] && isMain()) process.exitCode = main();
