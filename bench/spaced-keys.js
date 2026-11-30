#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
// TODO-112: how often Vision puts a space beside the dot of a raw key, and what the pattern rule (no catalog) says then.
// Usage: node bench/spaced-keys.js [--datasets <dir>] [--detail <file>] > results/spaced-keys.json
// Synthetic leg: every key, and every decoy, is drawn alone under a heading in 10 fonts x 5 sizes with
// test/fixtures/generate.swift, then read twice: `catscan read` for the line, `catscan untranslated --locale en` for the
// verdict. Labeled by construction. Real leg (`--datasets`): the same over every real screen folder; the output keeps
// counts only, `--detail` writes the lines (never commit that file).
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync, spawnSync } = require("child_process");
const { versionInfo } = require("../packages/core-js/src/client");

const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "bin/catscan.js");
const FONTS = ["Times-Roman", "Times-Bold", "HelveticaNeue", "HelveticaNeue-Bold", "ArialMT", "Georgia", "Verdana", "AvenirNext-Regular", "AvenirNext-Heavy", "Futura-Medium"];
const SIZES = [14, 20, 30, 44, 64];
const KEYS = ["home.title", "tab.settings", "settings.privacy", "settings.language", "account.sign_in", "paywall.title",
  "paywall.cta_title", "cart.items", "profile.edit", "search.hint", "error.network", "common.cancel", "common.ok",
  "menu.play", "shop.buy", "level.complete", "game.over", "daily.bonus", "auth.login.title", "nav.back", "form.email_label", "help.faq", "home.shop.title", "nav.tab", "help.docs"];
// Lines a person writes: none is a key. The second half has a space before its dot as drawn.
const DECOYS = ["denken. machen. teilen", "www.spiegel.de", "readme.md", "version 2.4.1", "save and close.",
  "ASP .net", "asp .net", "save .pdf", "Node .js", "node .js", "Hi .there", "3 .5", "edit .env", "open .gitignore",
  "save .psd", "export .css", "a .zshrc file", "denken .machen .teilen", "hello . world", "fini .", "prix 3 .50",
  "bonjour .merci", "files .exe", "cat .bashrc", "type .help", "merci .beaucoup", "open .settings", "see .notes",
  "add .class", "toggle .active", "edit .profile"];
const args = process.argv.slice(2);
const opt = (n) => (args.includes(n) ? args[args.indexOf(n) + 1] : null);
// Dots with whitespace: before only, after only, both sides, several spaced dots.
const spacing = (t) => {
  const dots = [...t.matchAll(/(\s*)\.(\s*)/g)].filter((m) => m.index > 0 && m.index + m[0].length < t.length && (m[1] || m[2]));
  if (!dots.length) return "none";
  if (dots.length > 1) return "several";
  return dots[0][1] && dots[0][2] ? "both" : dots[0][1] ? "before" : "after";
};

function run(a) {
  const r = spawnSync(process.execPath, [CLI, ...a, "--json"], { encoding: "utf8", maxBuffer: 1 << 30 });
  if (![0, 1, 3, 4].includes(r.status)) throw new Error(`catscan ${a.join(" ")} exited ${r.status}: ${r.stderr}`);
  return r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l));
}

// Screens `untranslated` did not check (exit 4: a Vision error or timeout) are counted, never read as "no finding".
const errored = (e) => !e || e.verdict === "error";
const strip = (x) => x.toLowerCase().replace(/[^\p{L}\p{N}]/gu, "");
const detail = { synthetic: [], real: [] };

function synthetic() {
  const gen = path.join(ROOT, ".build/synth");
  fs.mkdirSync(path.dirname(gen), { recursive: true });
  execFileSync("swiftc", ["-O", path.join(ROOT, "test/fixtures/generate.swift"), "-o", gen]);
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-spaced-keys-"));
  process.on("exit", () => fs.rmSync(dir, { recursive: true, force: true }));
  const shots = path.join(dir, "shots");
  fs.mkdirSync(shots);
  const screens = [];
  for (const [role, list] of [["key", KEYS], ["decoy", DECOYS]]) for (const text of list) for (const font of FONTS) for (const size of SIZES) {
    screens.push({ name: `${role}-${screens.length}.png`, role, text, font, size });
  }
  fs.writeFileSync(path.join(dir, "screens.json"), JSON.stringify(screens.map((s) => ({
    name: s.name, locale: "en", width: Math.round(120 + s.size * 14), height: Math.round(80 + s.size * 5),
    lines: [{ text: "Play", x: 40, y: 20, size: s.size * 2, font: s.font }, { text: s.text, x: 40, y: 30 + s.size * 3, size: s.size, font: s.font }],
  }))));
  execFileSync(gen, [path.join(dir, "screens.json"), shots], { stdio: "ignore" });
  const byName = (e) => Object.fromEntries(e.map((x) => [path.basename(x.path), x]));
  const read = byName(run(["read", shots, "--locale", "en"]));
  const untr = byName(run(["untranslated", shots, "--locale", "en"]));
  const out = { screens: screens.length, keys: 0, found: 0, read: 0, errors: 0, decoys: 0, decoy_flags: 0, by_spacing: {}, decoy_spacing: {} };
  for (const s of screens) {
    if (errored(untr[s.name])) { out.errors++; detail.synthetic.push({ error: s.text, code: untr[s.name]?.error?.code ?? "missing", font: s.font, size: s.size }); }
    const raw = (untr[s.name]?.findings || []).filter((f) => f.kind === "raw-key");
    const line = (read[s.name]?.lines || []).map((l) => l.text).find((l) => strip(l) === strip(s.text));
    const sp = line === undefined ? "misread" : !line.includes(".") ? "no-dot" : spacing(line.trim());
    if (s.role === "key") {
      out.keys++;
      if (line !== undefined) out.read++;
      const ok = raw.length > 0;
      if (ok) out.found++;
      const b = (out.by_spacing[sp] ??= { lines: 0, found: 0 });
      b.lines++;
      if (ok) b.found++;
      if (!ok || sp !== "none") detail.synthetic.push({ drawn: s.text, line: line ?? null, found: ok, font: s.font, size: s.size });
    } else {
      out.decoys++;
      const b = (out.decoy_spacing[sp] ??= { lines: 0, flagged: 0 });
      b.lines++;
      if (raw.length) {
        out.decoy_flags++;
        b.flagged++;
        detail.synthetic.push({ decoy: s.text, line: raw[0].line, font: s.font, size: s.size });
      }
    }
  }
  return out;
}

// Every folder that holds images is one run; its locale is the first path part that names one, else `en`;
// a folder in a language this Mac cannot read counts its images in `unread`, never as screens without findings.
function real(root) {
  const LOC = /^(en|de|fr|es|it|pl|pt-BR|ru|uk|tr|ja|ko|el|zh-Hans|zh-Hant|ar|he|th|vi|nl|sv|da|fi|nb|cs|hu|ro|id|ms|hi)$/;
  const folders = new Map();
  const walk = (d) => {
    for (const e of fs.readdirSync(d, { withFileTypes: true }).sort((a, b) => (a.name < b.name ? -1 : 1))) {
      const p = path.join(d, e.name);
      if (e.isDirectory()) walk(p);
      else if (/\.(png|jpe?g)$/i.test(e.name)) folders.set(d, (folders.get(d) || 0) + 1);
    }
  };
  walk(root);
  const out = {};
  for (const [d] of folders) {
    const rel = path.relative(root, d).split(path.sep);
    const locale = rel.find((x) => LOC.test(x)) || "en";
    const o = (out[rel[0]] ??= { screens: 0, unread: 0, lines: 0, with_dot: 0, spacing: {}, raw_keys: 0, errors: 0 });
    for (const e of run(["read", d, "--locale", locale])) {
      o.screens++;
      if (!e.lines) { o.unread++; continue; }
      for (const l of e.lines) {
        o.lines++;
        if (!l.text.includes(".")) continue;
        o.with_dot++;
        const sp = spacing(l.text.trim());
        o.spacing[sp] = (o.spacing[sp] || 0) + 1;
        if (["before", "both", "several"].includes(sp)) detail.real.push({ spacing: sp, path: path.relative(root, e.path), line: l.text });
      }
    }
    for (const e of run(["untranslated", d, "--locale", locale])) {
      if (errored(e)) { o.errors++; detail.real.push({ error: e.error?.code, path: path.relative(root, e.path) }); }
      for (const f of e.findings || []) if (f.kind === "raw-key") { o.raw_keys++; detail.real.push({ flag: f.line, path: path.relative(root, e.path) }); }
    }
  }
  return out;
}

const v = versionInfo();
const res = { script: "bench/spaced-keys.js", synthetic: synthetic() };
if (opt("--datasets")) res.real = real(path.resolve(opt("--datasets")));
res.tools = { catscan: v.catscan, macos: `${v.macos} (${v.macos_build})`, vision_revision: v.vision_revision, node: process.version };
if (opt("--detail")) fs.writeFileSync(opt("--detail"), JSON.stringify(detail, null, 1));
process.stdout.write(JSON.stringify(res, null, 2) + "\n");
