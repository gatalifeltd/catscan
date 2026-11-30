#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
// Copyable-command check, run by docs-check (lab and --public); standalone: node scripts/check-commands.mjs [--root DIR].
// The docs assume a global install (`npm install -g @catscan/cli`), so a bare `catscan <command>` runs as written.
// Everywhere else the form is `npx @catscan/cli <command>`: the project's copy, or our scoped package. `npx catscan` is
// refused on every reader-facing file: with no catscan installed, npx fetches the unscoped package of that name.
// Two places have no global catscan, and there a bare command fails:
//   CI     - a CI YAML file under examples/, or a yaml code block.
//   PW/MCP - the Playwright, MCP and upgrade pages and the matcher hints (packages/playwright/src/verdict.js): the reader may
//            have only @catscan/playwright or @catscan/mcp, so only `npx @catscan/cli <command>`.
// A command is `catscan <subcommand>` at a command start in a code block, an inline span or a CI file; the subcommands
// come from the CLI's own table (args.js COMMANDS). Not commands: an inline span that only names one
// (`catscan doctor`, unless the word before it is run, try, type or paste), the tool's own message prefix
// (`catscan pseudo: 7 strings ...`), and a package.json "scripts" entry. exampleCommands() hands the same parse to
// pack-smoke, which runs a sample of the docs' commands in a clean install.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { landPlan, readAllowlist, trackedFiles } from './public-paths.mjs';

const HERE = dirname(fileURLToPath(import.meta.url));
export const COMMANDS = createRequire(import.meta.url)(join(HERE, '..', 'packages/core-js/src/args.js')).COMMANDS;
export const PW_MCP = ['docs/recipes/playwright.md', 'docs/recipes/mcp.md', 'docs/recipes/upgrade.md', 'packages/playwright/README.md', 'packages/mcp/README.md'];
export const HINT_FILES = ['packages/playwright/src/verdict.js'];
// Reader-facing surfaces by landed path: in the lab the land plan has already dropped what never lands.
const SURFACE = /^(?:README\.md|GEMINI\.md|docs\/.+|examples\/.+|plugins\/.+|\.claude-plugin\/.+|packages\/[^/]+\/README\.md)$/;
const MARKDOWN = /\.(?:md|mdc|snippet)$/;
const CI_FILE = /^examples\/.+\.ya?ml$/;
// The resolver before `catscan`: npx -p @catscan/cli (with -y or a version pin) or plain npx with any flags.
const NPX_P = /npx (?:-y |--yes )?-p @catscan\/cli(?:@[\w.<>^~-]+)? $/;
const NPX = /npx (?:-[\w-]* )*$/;
// `npx catscan`, with any flags or version and through any runner, in any text: the unscoped package. So is `catscan-mcp`,
// the bin of @catscan/mcp. An MCP config splits the same command into a command and an args array.
const UNSCOPED_NAME = /catscan(?:-mcp)?(?:@[^\s`"']+)?(?![\w/@-]|\.\w)/.source;
const RUNNER = /(?<![\w@/.-])(?:npx|pnpx|bunx|bun x|pnpm dlx|yarn dlx|npm (?:exec|x))/.source;
const UNSCOPED = [
  new RegExp(`${RUNNER}\\s+(?:-[\\w-]*(?:=\\S+)?\\s+)*(?:(?:-p\\s+|--package[=\\s]\\s*))?["']?${UNSCOPED_NAME}`),
  new RegExp(`["']npx["'](?:\\s*,|\\s*,?\\s*["']?args["']?\\s*[:=])\\s*\\[?\\s*(?:["']-[\\w-]*["']\\s*,\\s*)*["']${UNSCOPED_NAME}["']`),
];
const TEXT = /\.(?:md|mdc|snippet|ya?ml|sh|json|c?js|mjs|ts|html)$/;
const RUNTIME = /^packages\/[^/]+\/(?:src|bin)\//;
// What may stand before a command: the line start, a prompt, a shell operator or keyword, a YAML run key or list dash,
// an opening quote.
const COMMAND_START = /(?:^|[\s([])(?:\$|>|&&|\|\||\||;|\(|\$\(|`|"|'|then|do|else|if|!|exec|time|xargs|sudo|env|\w+=\S*|-|\[|,|run:|script:|command:|cmd:|bash:|pwsh:)$|^$/;
// Second words that still make a span a command's name (`catscan results merge`); a new nested subcommand goes here.
const NESTED = ['merge', 'validate', 'baseline', 'known', 'xcuitest', 'uiautomator', 'maestro', 'playwright'];
const NAME = new RegExp(`^catscan \\S+(?: (?:${NESTED.join('|')}))?$`);
const VERB_BEFORE = /\b(?:[Rr]un|[Tt]ry|[Tt]ype|[Pp]aste)\s*$/;
const nameRe = (names) => new RegExp(`(?<![\\w@/.-])(?:(?<scoped>npx (?:-y |--yes )?@catscan/cli(?:@[^\\s\`]+)?)|catscan) (?<sub>${names.join('|')})(?![\\w-])`, 'g');
// Shell and YAML comments are prose: `# catscan languages lists them` names the command.
const stripComment = (line) => line.replace(/(^|\s)#(?!!).*$/, '$1');

// Every command in one code line: { form: bare | scoped | npx-p | unscoped, sub, cmd } where cmd runs from the resolver on.
function lineCommands(line, re, { scripts = false } = {}) {
  const code = stripComment(line);
  const out = [];
  for (const m of code.matchAll(re)) {
    const before = code.slice(0, m.index);
    const p = m.groups.scoped ? null : before.match(NPX_P) || before.match(NPX);
    const form = m.groups.scoped ? 'scoped' : !p ? 'bare' : p[0].includes('-p @catscan/cli') ? 'npx-p' : 'unscoped';
    const head = p ? before.slice(0, p.index) : before;
    if (!COMMAND_START.test(head.trimEnd())) continue;
    if (code[m.index + m[0].length] === ':') continue; // the tool's own message prefix
    if (scripts && /"[^"]+"\s*:\s*"$/.test(head)) continue; // a package.json script: npm puts the bin on PATH
    const rest = code.slice(p ? p.index : m.index);
    // A quoted command (`script: "catscan ..."`) loses its closing quote; a command's own last argument keeps it.
    const quoted = /["']$/.test(head.trimEnd());
    out.push({ form, sub: m.groups.sub, cmd: (quoted ? rest.replace(/["']\s*,?\s*$/, '') : rest).trim() });
  }
  return out;
}

// [{ line, kind: block | inline | file, fence, form, sub, cmd }] for one file; `file` is its landed path.
export function commandSites(text, file, names = COMMANDS) {
  const re = nameRe(names);
  const out = [];
  const lines = text.split('\n');
  if (!MARKDOWN.test(file)) {
    lines.forEach((l, i) => lineCommands(l, re).forEach((c) => out.push({ line: i + 1, kind: 'file', fence: null, ...c })));
    return out;
  }
  let fence = null;
  let info = '';
  let scripts = false;
  lines.forEach((l, i) => {
    const f = l.match(/^(?:\s|>|[-*+]\s|\d+\.\s)*(`{3,}|~{3,})\s*([\w-]*)(.*)$/);
    // A fence closes on its own character, at least as long and with no info string.
    if (f && (fence === null || (f[1].startsWith(fence) && !f[2] && !f[3].trim()))) {
      if (fence === null) { fence = f[1]; info = f[2].toLowerCase(); } else fence = null;
      scripts = false;
      return;
    }
    if (fence !== null) {
      if (/"scripts"\s*:\s*\{/.test(l)) scripts = true;
      const inline = /"scripts"\s*:\s*\{.*"[^"]+"\s*:\s*"catscan /.test(l);
      lineCommands(l, re, { scripts: scripts || inline }).forEach((c) => out.push({ line: i + 1, kind: 'block', fence: info, ...c }));
      if (scripts && /^\s*\}/.test(l)) scripts = false;
      return;
    }
    for (const s of l.matchAll(/(`+)(?!`)(.+?)(?<!`)\1(?!`)/g)) {
      const span = s[2].trim();
      if (NAME.test(span) && !VERB_BEFORE.test(l.slice(0, s.index))) continue; // the command's name in prose
      lineCommands(span, re).forEach((c) => out.push({ line: i + 1, kind: 'inline', fence: null, ...c }));
    }
  });
  return out;
}

// The rule a command breaks in its context, or null.
export function problem(site, file) {
  const ci = CI_FILE.test(file) || (site.kind === 'block' && /^ya?ml$/.test(site.fence));
  if (PW_MCP.includes(file) || HINT_FILES.includes(file)) {
    if (site.form !== 'scoped') return `a Playwright or MCP reader may have only that package: write \`npx @catscan/cli ${site.sub}\``;
  } else if (ci && site.form === 'bare') {
    return `CI has no global install: write \`npx @catscan/cli ${site.sub}\``;
  }
  return null;
}

function hintSites(text) {
  const re = nameRe(COMMANDS);
  const out = [];
  text.split('\n').forEach((l, i) => {
    if (/^\s*\/\//.test(l)) return;
    for (const m of l.matchAll(re)) {
      out.push({ line: i + 1, kind: 'file', fence: null, form: m.groups.scoped ? 'scoped' : 'bare', sub: m.groups.sub, cmd: m[0] });
    }
  });
  return out;
}

// [{ src, dest }] of the reader-facing files under root: the land plan in the lab, every file in an export.
export function surfaceFiles(root) {
  let pairs;
  // A fixture root may hold the allowlist without a .git: it is walked like an export.
  const git = existsSync(join(root, '.git'));
  if (git && existsSync(join(root, 'scripts/public-paths.txt'))) pairs = landPlan(readAllowlist(root), trackedFiles(root));
  else if (git) pairs = trackedFiles(root).map((f) => ({ src: f, dest: f }));
  else {
    const walk = (dir) => readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => {
      const rel = dir ? `${dir}/${e.name}` : e.name;
      if (e.isDirectory()) return e.name === 'node_modules' || e.name === '.git' ? [] : walk(rel);
      return [rel];
    });
    pairs = walk('').map((f) => ({ src: f, dest: f }));
  }
  return pairs.filter((p) => (SURFACE.test(p.dest) || RUNTIME.test(p.dest)) && TEXT.test(p.dest) && existsSync(join(root, p.src)));
}

const sitesOf = (root, { src, dest }) => {
  const text = readFileSync(join(root, src), 'utf8');
  if (!HINT_FILES.includes(dest) && !MARKDOWN.test(dest) && !CI_FILE.test(dest)) return [];
  return HINT_FILES.includes(dest) ? hintSites(text) : commandSites(text, dest);
};

export function commandProblems(root) {
  const problems = [];
  for (const f of surfaceFiles(root)) {
    readFileSync(join(root, f.src), 'utf8').split('\n').forEach((l, i) => {
      const u = UNSCOPED.map((re) => l.match(re)).find(Boolean);
      if (u) problems.push(`${f.src}:${i + 1}: \`${u[0]}\`: without catscan installed this fetches an unrelated npm package: write \`npx @catscan/cli\``);
    });
    for (const s of sitesOf(root, f)) {
      const p = problem(s, f.dest);
      if (p) problems.push(`${f.src}:${s.line}: \`${s.cmd.slice(0, 60)}\`: ${p}`);
    }
  }
  return problems;
}

// The code-block commands of the reader-facing Markdown: [{ file, line, form, cmd }].
export function exampleCommands(root) {
  return surfaceFiles(root).filter((f) => MARKDOWN.test(f.dest))
    .flatMap((f) => sitesOf(root, f).filter((s) => s.kind === 'block').map((s) => ({ file: f.dest, line: s.line, form: s.form, cmd: s.cmd })));
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  const i = process.argv.indexOf('--root');
  const root = i > 0 ? process.argv[i + 1] : execFileSync('git', ['rev-parse', '--show-toplevel'], { encoding: 'utf8' }).trim();
  const problems = commandProblems(root);
  if (problems.length) { console.error(problems.join('\n')); process.exit(1); }
  console.log('check-commands ok');
}
