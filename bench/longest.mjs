#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
// TODO-122 T1: which share of the single-locale overflow findings one longest-translation run catches.
//
//   node bench/longest.mjs [--out datasets/longest] [--phase render|score|all] > results/longest.json
//
// Strings (generated, nothing downloaded): the UI keys of bench/untranslated/strings.json plus parallel CLDR
// strings drawn through Node Intl (language and region names; unit and relative-time phrases as i18next plural
// families with {{count}}), written as one i18next catalog per locale. Each string sits in UI containers sized
// from its English rendered width times a seeded factor (a UI built for English with slack): a one-row button
// with an ellipsis, a clipped one-row label, a two-row wrapping box, and rows of 2-3 labels sharing one width
// (TODO-122 D7). Pages render in Playwright Chromium on the host GPU in the system font. Every locale, and the
// longest catalog built three ways (`catscan pseudo --variant longest` with the built-in width model, with
// `--font` SF, and a letters-counted pick for comparison), is captured with element boxes and checked as the
// recipe does: `truncated --locale <l> --catalog <catalog> --boxes` and `fit --reasons wrapped --experimental`
// against the en screens (TODO-122 D4). Images stay in --out (gitignored); the results carry hashes and counts.
import { execFileSync, spawnSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";

const require = createRequire(import.meta.url);
const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..");
const CLI = path.join(ROOT, "bin/catscan.js");
const argv = process.argv.slice(2);
const opt = (name, d) => { const i = argv.indexOf(name); return i >= 0 ? argv[i + 1] : d; };
const OUT = path.resolve(ROOT, opt("--out", "datasets/longest"));
const PHASE = opt("--phase", "all");
const SEED = 122;
const FONT = "/System/Library/Fonts/SFNS.ttf"; // the system-ui font Chromium draws with on macOS
const SCRIPTS = {
  // Locales Vision reads (`catscan languages`): hu and bg go to Tesseract, which this measurement leaves out.
  latin: { locales: ["en", "de", "fr", "es", "it", "pt-BR", "pl", "tr", "nl", "sv", "fi", "cs", "ro"], out: "en-XL" },
  cyrillic: { locales: ["ru", "uk"], out: "ru-XL" },
};
const ALL = [...SCRIPTS.latin.locales, ...SCRIPTS.cyrillic.locales];
const VIEW = { width: 390, height: 844 }, DPR = 2, PER_SCREEN = 11, MAX_W = 358;
const COUNTS = [1, 2, 3, 5, 11, 22];
const KINDS = ["button", "label", "wrap"];

function rng(seed) {
  let s = seed >>> 0;
  return () => { s = (s + 0x6d2b79f5) >>> 0; let t = s; t = Math.imul(t ^ (t >>> 15), t | 1); t ^= t + Math.imul(t ^ (t >>> 7), t | 61); return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
}

// ---- strings ----------------------------------------------------------------------------------------

const UI = JSON.parse(fs.readFileSync(path.join(HERE, "untranslated/strings.json"), "utf8"));
const LANGS = ["de", "fr", "es", "it", "pt", "pl", "tr", "nl", "sv", "fi", "ja", "zh", "ko", "ar", "ru", "uk", "el", "he", "hi", "cs"];
const REGIONS = ["DE", "FR", "US", "GB", "BR", "CH", "AT", "NL", "SE", "FI", "CZ", "HU", "RO", "UA", "PL", "ZA", "NZ", "MX"];
const UNITS = ["kilometer-per-hour", "megabyte", "minute", "hour", "kilogram", "liter"];
const RT = ["day", "week", "month", "year"];
const SAMPLES = [...Array(201).keys(), 1000, 1000000, 0.5, 1.5];

/** {{count}} plural forms of `fmt(n)` for locale `l`, one per plural category. */
function pluralForms(l, fmt) {
  const pr = new Intl.PluralRules(l), nf = new Intl.NumberFormat(l);
  const out = {};
  for (const cat of pr.resolvedOptions().pluralCategories) {
    const n = SAMPLES.find((x) => pr.select(x) === cat);
    if (n === undefined) continue;
    const s = fmt(n), num = nf.format(n);
    if (s.includes(num)) out[cat] = s.replace(num, "{{count}}");
  }
  return out.other ? out : null;
}

function catalogOf(l) {
  const c = { ui: {}, lang: {}, region: {}, unit: {}, rt: {} };
  const ui = UI.locales[l];
  if (ui) UI.keys.forEach((k, i) => { c.ui[k.replace(/\./g, "_")] = ui[i]; });
  const dn = new Intl.DisplayNames([l], { type: "language" }), rn = new Intl.DisplayNames([l], { type: "region" });
  for (const x of LANGS) c.lang[x] = dn.of(x);
  for (const x of REGIONS) c.region[x] = rn.of(x);
  for (const u of UNITS) {
    const f = pluralForms(l, (n) => new Intl.NumberFormat(l, { style: "unit", unit: u, unitDisplay: "long" }).format(n));
    if (f) for (const [cat, s] of Object.entries(f)) c.unit[`${u.replace(/-/g, "_")}_${cat}`] = s;
  }
  const rtf = new Intl.RelativeTimeFormat(l, { numeric: "always" });
  for (const u of RT) {
    const f = pluralForms(l, (n) => rtf.format(n, u));
    if (f) for (const [cat, s] of Object.entries(f)) c.rt[`${u}_${cat}`] = s;
  }
  return c;
}

/** i18next lookup: `group.key` with plural suffix by the render locale's rules, falling back to en. */
function resolve(cats, locale, inst) {
  const pr = new Intl.PluralRules(locale);
  const get = (c) => {
    const g = c[inst.group] ?? {};
    if (inst.count === undefined) return g[inst.key];
    return g[`${inst.key}_${pr.select(inst.count)}`] ?? g[`${inst.key}_other`];
  };
  let s = get(cats.self);
  if (s === undefined) s = get(cats.en);
  return inst.count === undefined ? s : s.replace("{{count}}", new Intl.NumberFormat(locale).format(inst.count));
}

/** Instances: every key in each container kind, plus rows of 2-3 keys sharing one width. */
function instances(en) {
  const r = rng(SEED);
  const keys = [];
  for (const [group, o] of Object.entries(en)) {
    const plural = new Set();
    for (const k of Object.keys(o)) { const m = /^(.+)_(one|other)$/.exec(k); if (m && (group === "unit" || group === "rt")) plural.add(m[1]); }
    for (const k of Object.keys(o)) {
      const m = /^(.+)_(zero|one|two|few|many|other)$/.exec(k);
      if (m && plural.has(m[1])) { if (m[2] === "other") keys.push({ group, key: m[1], plural: true }); continue; }
      keys.push({ group, key: k });
    }
  }
  const list = [];
  for (const k of keys) {
    for (const kind of KINDS) {
      list.push({ id: `${kind}-${k.group}-${k.key}`, kind, group: k.group, key: k.key, count: k.plural ? COUNTS[Math.floor(r() * COUNTS.length)] : undefined, factor: 1 + r() * 0.8 });
    }
  }
  const shuffled = keys.map((k) => [r(), k]).sort((a, b) => a[0] - b[0]).map((x) => x[1]);
  for (let i = 0, row = 0; i < shuffled.length; row++) {
    const n = 2 + Math.floor(r() * 2), members = shuffled.slice(i, i + n);
    i += n;
    const factor = 1 + r() * 0.5;
    members.forEach((k, j) => list.push({ id: `row${row}-${j}`, kind: "row", row, group: k.group, key: k.key, count: k.plural ? COUNTS[Math.floor(r() * COUNTS.length)] : undefined, factor }));
  }
  // One container kind per screen, so a key is shown once per screen: catscan rightly skips a cut whose rest the
  // same screen shows elsewhere, which three copies of one string would trigger.
  const order = ["button", "label", "wrap", "row"];
  return list.map((x, i) => [order.indexOf(x.kind), i, x]).sort((a, b) => a[0] - b[0] || a[1] - b[1]).map((x) => x[2]);
}

// ---- rendering --------------------------------------------------------------------------------------

const esc = (s) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");
const CSS = `body{margin:0;padding:16px;font:17px system-ui;color:#111;background:#fff}
.s{display:flex;flex-direction:column;gap:14px;align-items:flex-start}
.button{box-sizing:border-box;padding:8px 12px;border:1px solid #2f6fd6;border-radius:8px;white-space:nowrap;overflow:hidden;text-overflow:ellipsis;color:#2f6fd6}
.label{box-sizing:border-box;white-space:nowrap;overflow:hidden}
.wrap{box-sizing:border-box;padding:4px;line-height:1.3;height:calc(2.6em + 8px);overflow:hidden;background:#f3f3f6}
.row{display:flex;gap:10px;box-sizing:border-box}
.row span{flex:0 1 auto;min-width:0;white-space:nowrap;overflow:hidden;text-overflow:ellipsis}`;

function pageHtml(lang, items, widths, texts) {
  const parts = [];
  for (let i = 0; i < items.length; i++) {
    const it = items[i];
    if (it.kind === "row") {
      const members = [it];
      while (items[i + 1]?.kind === "row" && items[i + 1].row === it.row) members.push(items[++i]);
      parts.push(`<div class="row" style="width:${widths[`row${it.row}`]}px">${members.map((m) => `<span id="${m.id}">${esc(texts[m.id])}</span>`).join("")}</div>`);
    } else parts.push(`<div id="${it.id}" class="${it.kind}" style="width:${widths[it.id]}px">${esc(texts[it.id])}</div>`);
  }
  return `<!doctype html><html lang="${lang}"><meta charset="utf-8"><style>${CSS}</style><div class="s">${parts.join("")}</div></html>`;
}

/** Screens: consecutive instances, a row never split. */
function screens(list) {
  const out = [];
  let cur = [];
  for (let i = 0; i < list.length; i++) {
    cur.push(list[i]);
    const rowGoesOn = list[i].kind === "row" && list[i + 1]?.kind === "row" && list[i + 1].row === list[i].row;
    const kindEnds = list[i + 1] && list[i + 1].kind !== list[i].kind;
    if ((cur.length >= PER_SCREEN && !rowGoesOn) || kindEnds) { out.push(cur); cur = []; }
  }
  if (cur.length) out.push(cur);
  return out;
}

const TRUTH = () => {
  const out = {};
  for (const el of document.querySelectorAll("[id]")) {
    const r = document.createRange();
    r.selectNodeContents(el);
    const tops = new Set([...r.getClientRects()].map((x) => Math.round(x.top)));
    out[el.id] = { over: el.scrollWidth > el.clientWidth + 1, clipped: el.scrollHeight > el.clientHeight + 1, rows: tops.size };
  }
  return out;
};

async function render(plan) {
  const { chromium } = require("@playwright/test");
  const { collect } = require("../packages/core-js/src/boxes/playwright-page");
  const boxes = require("../packages/core-js/src/boxes");
  const { chromiumArgs } = require("../packages/playwright/test/chromium-gpu.js");
  const browser = await chromium.launch({ args: chromiumArgs() });
  const tools = { playwright: require("@playwright/test/package.json").version, chromium: browser.version(), chromium_args: chromiumArgs() };
  const ctx = await browser.newContext({ viewport: VIEW, deviceScaleFactor: DPR });
  const page = await ctx.newPage();
  const truth = {};
  try {
    // English natural widths fix every container's size (a UI laid out for English).
    const en = plan.texts.en;
    await page.setContent(`<!doctype html><meta charset="utf-8"><style>${CSS} .m{white-space:nowrap;display:inline-block}</style>${plan.list.map((it) => `<span class="m" id="${it.id}">${esc(en[it.id])}</span><br>`).join("")}`);
    const natural = await page.evaluate(() => Object.fromEntries([...document.querySelectorAll(".m")].map((e) => [e.id, e.getBoundingClientRect().width])));
    const widths = {};
    const rows = {};
    for (const it of plan.list) {
      const pad = it.kind === "button" ? 26 : it.kind === "wrap" ? 8 : 0;
      if (it.kind === "row") { (rows[it.row] ??= { w: 0, n: 0, f: it.factor }); rows[it.row].w += natural[it.id]; rows[it.row].n++; continue; }
      widths[it.id] = Math.min(MAX_W, Math.ceil(natural[it.id] * it.factor + pad));
    }
    for (const [row, r] of Object.entries(rows)) widths[`row${row}`] = Math.min(MAX_W, Math.ceil(r.w * r.f + 10 * (r.n - 1)));
    plan.widths = widths;
    plan.natural = natural;
    for (const [dir, { lang, texts }] of Object.entries(plan.pages)) {
      truth[dir] = {};
      for (const [s, items] of plan.screens.entries()) {
        await page.setContent(pageHtml(lang, items, widths, texts));
        const png = path.join(OUT, "shots", dir, `s${String(s).padStart(2, "0")}.png`);
        fs.mkdirSync(path.dirname(png), { recursive: true });
        await page.screenshot({ path: png });
        Object.assign(truth[dir], await page.evaluate(TRUTH));
        const stem = png.replace(/\.png$/, "");
        fs.writeFileSync(`${stem}.pw.json`, JSON.stringify(await page.evaluate(collect)));
        fs.writeFileSync(`${stem}.boxes.json`, JSON.stringify(boxes.convert("playwright", `${stem}.pw.json`, png).boxes));
      }
    }
  } finally { await browser.close(); }
  return { tools, truth };
}

// ---- the longest catalogs ---------------------------------------------------------------------------

/** Letters counted (the comparison the spec rejects): per key, the most graphemes among the script's locales. */
function lettersCatalog(cats, locales, outLocale) {
  const seg = new Intl.Segmenter(undefined, { granularity: "grapheme" });
  const n = (s) => [...seg.segment(s)].length;
  const pr = new Intl.PluralRules(outLocale).resolvedOptions().pluralCategories;
  const out = {};
  for (const [group, o] of Object.entries(cats.en)) {
    out[group] = {};
    const fams = new Map();
    for (const k of Object.keys(o)) { const m = /^(.+)_(zero|one|two|few|many|other)$/.exec(k); if (m && (group === "unit" || group === "rt")) fams.set(m[1], true); else out[group][k] = null; }
    for (const k of Object.keys(out[group])) {
      let best = null;
      for (const l of locales) { const v = cats[l][group]?.[k]; if (v !== undefined && (best === null || n(v) > n(best))) best = v; }
      out[group][k] = best ?? o[k];
    }
    for (const stem of fams.keys()) {
      let best = null, bl = -1;
      for (const l of locales) {
        const forms = Object.entries(cats[l][group] ?? {}).filter(([k]) => k.startsWith(`${stem}_`));
        const m = Math.max(-1, ...forms.map(([, v]) => n(v)));
        if (forms.length && m > bl) { bl = m; best = Object.fromEntries(forms.map(([k, v]) => [k.slice(stem.length + 1), v])); }
      }
      for (const c of pr) {
        const rest = Object.entries(best).filter(([k]) => k === "other" || !pr.includes(k)).map(([, v]) => v);
        out[group][`${stem}_${c}`] = c !== "other" && best[c] ? best[c] : rest.sort((a, b) => n(b) - n(a))[0];
      }
    }
  }
  return out;
}

function cli(args, input) {
  const r = spawnSync(process.execPath, [CLI, ...args], { encoding: "utf8", maxBuffer: 1 << 30, input });
  return { code: r.status, out: r.stdout, err: r.stderr };
}

// ---- scoring ----------------------------------------------------------------------------------------

// A row of labels is scored as one unit (Vision reads `Deutsch... Russi...` as one line across its members). A
// finding with no element is given the elements its line box overlaps; one that overlaps none is counted, not scored.
const UNMAPPED = { n: 0 };
const unit = (id) => (/^row\d+-\d+$/.test(id) ? id.replace(/-\d+$/, "") : id);
const overlaps = (a, b) => a[0] < b[0] + b[2] && b[0] < a[0] + a[2] && a[1] < b[1] + b[3] && b[1] < a[1] + a[3];
/** Scoring units with a finding, from a `--json` run (one envelope per line). */
function flagged(out) {
  const ids = new Set();
  for (const line of out.split("\n")) {
    if (!line.trim()) continue;
    let env; try { env = JSON.parse(line); } catch { continue; }
    let els = null;
    for (const f of env.findings ?? []) {
      const id = f.element?.id ?? f.element;
      if (typeof id === "string") { ids.add(unit(id)); continue; }
      els ??= (() => { try { return JSON.parse(fs.readFileSync(path.resolve(ROOT, env.path).replace(/\.png$/, ".boxes.json"), "utf8")).elements; } catch { return []; } })();
      const hit = Array.isArray(f.box) ? els.filter((e) => overlaps(f.box, e.box)) : [];
      if (hit.length) for (const e of hit) ids.add(unit(e.id)); else UNMAPPED.n++;
    }
  }
  return ids;
}

function check(dir, locale, catalogFile) {
  const shots = path.join(OUT, "shots", dir);
  const t = cli(["truncated", shots, "--locale", locale, "--catalog", catalogFile, "--boxes", shots, "--json"]);
  if (t.code > 1) throw new Error(`truncated ${dir}: exit ${t.code}: ${t.err.slice(0, 400)}`);
  return { truncated: flagged(t.out) };
}

function wrapped(tree) {
  const root = path.join(OUT, "shots", tree);
  const r = cli(["fit", root, "--boxes", root, "--layout", "{locale}/{screen}", "--reasons", "wrapped", "--experimental", "--base-locale", "en", "--json"]);
  if (r.code > 1) throw new Error(`fit ${tree}: exit ${r.code}: ${r.err.slice(0, 400)}`);
  // Per locale dir: the envelopes name their image.
  const per = {};
  for (const line of r.out.split("\n")) {
    if (!line.trim()) continue;
    let o; try { o = JSON.parse(line); } catch { continue; }
    for (const env of Array.isArray(o) ? o : o.results ?? [o]) {
      const img = typeof env.path === "string" ? env.path : "";
      const loc = path.basename(path.dirname(img));
      for (const id of flagged(JSON.stringify(env))) (per[loc] ??= new Set()).add(id);
    }
  }
  return per;
}

const share = (F, L) => {
  const hit = [...F].filter((x) => L.has(x)).length;
  return { single: F.size, caught: hit, share: F.size ? Number((hit / F.size).toFixed(3)) : null, only_longest: [...L].filter((x) => !F.has(x)).length };
};
const kindOf = (id) => (id.startsWith("row") ? "row" : id.split("-")[0]);
const keyOf = (plan, id) => { const it = plan.byId[id]; return it ? `${it.group}.${it.key}` : id; };

function domSet(truth) {
  const s = new Set();
  for (const [id, t] of Object.entries(truth)) {
    const k = kindOf(id);
    if ((k === "button" || k === "label" || k === "row") && t.over) s.add(unit(id));
    if (k === "wrap" && (t.rows > 1 || t.clipped)) s.add(id);
  }
  return s;
}

function sha(file) { return crypto.createHash("sha256").update(fs.readFileSync(file)).digest("hex"); }

// ---- main -------------------------------------------------------------------------------------------

const cats = Object.fromEntries(ALL.map((l) => [l, catalogOf(l)]));
const catDir = path.join(OUT, "catalogs");
fs.mkdirSync(catDir, { recursive: true });
for (const l of ALL) fs.writeFileSync(path.join(catDir, `${l}.json`), JSON.stringify(cats[l], null, 2) + "\n");
const list = instances(cats.en);
const plan = { list, screens: screens(list), byId: Object.fromEntries(list.map((x) => [x.id, x])), texts: {}, pages: {} };
const textsFor = (self, locale) => Object.fromEntries(list.map((it) => [it.id, resolve({ self, en: cats.en }, locale, it)]));
plan.texts.en = textsFor(cats.en, "en");

// The longest catalogs: the generator (model and font) and the letters-counted comparison.
const longest = {};
for (const [script, { locales, out }] of Object.entries(SCRIPTS)) {
  const tr = locales.filter((l) => l !== "en");
  const dir = path.join(OUT, "longest", script);
  fs.mkdirSync(dir, { recursive: true });
  for (const v of ["model", "font"]) {
    const file = path.join(dir, `${v}`, `${out}.json`);
    const args = ["pseudo", path.join(catDir, "en.json"), "--variant", "longest", "--script", script, "--locale", out, "--out", file, "--force", "--json"];
    if (v === "font") args.push("--font", FONT);
    const r = cli(args);
    if (r.code !== 0) throw new Error(`pseudo ${script} ${v}: ${r.err}`);
    longest[`${script}/${v}`] = { file, summary: JSON.parse(r.out) };
  }
  const lf = path.join(dir, "letters", `${out}.json`);
  fs.mkdirSync(path.dirname(lf), { recursive: true });
  fs.writeFileSync(lf, JSON.stringify(lettersCatalog(cats, script === "latin" ? locales : tr, out), null, 2) + "\n");
  longest[`${script}/letters`] = { file: lf };
}

// Page trees: <script>/<locale> for every locale (en beside them as the fit reference), <script>-<variant>/{en,out}.
for (const [script, { locales, out }] of Object.entries(SCRIPTS)) {
  for (const l of new Set(["en", ...locales])) plan.pages[`${script}/${l}`] = { lang: l, texts: textsFor(cats[l], l) };
  for (const v of ["model", "font", "letters"]) {
    const c = JSON.parse(fs.readFileSync(longest[`${script}/${v}`].file, "utf8"));
    plan.pages[`${script}-${v}/en`] = { lang: "en", texts: plan.texts.en };
    plan.pages[`${script}-${v}/${out}`] = { lang: out, texts: textsFor(c, out) };
  }
}

let tools = {}, truth = {};
const truthFile = path.join(OUT, "truth.json");
if (PHASE === "render" || PHASE === "all") {
  ({ tools, truth } = await render(plan));
  fs.writeFileSync(truthFile, JSON.stringify({ tools, truth, widths: plan.widths }));
  if (PHASE === "render") { process.stderr.write(`rendered ${Object.keys(plan.pages).length} pages x ${plan.screens.length} screens into ${OUT}\n`); process.exit(0); }
} else ({ tools, truth } = JSON.parse(fs.readFileSync(truthFile, "utf8")));

const results = { seed: SEED, generated: "node bench/longest.mjs > results/longest.json", scripts: {} };
for (const [script, { locales, out }] of Object.entries(SCRIPTS)) {
  const singles = locales.filter((l) => l !== "en");
  const per = {}, dom = {};
  const fitSingle = wrapped(script);
  for (const l of singles) {
    const c = check(`${script}/${l}`, l, path.join(catDir, `${l}.json`));
    per[l] = new Set([...c.truncated, ...(fitSingle[l] ?? [])]);
    dom[l] = domSet(truth[`${script}/${l}`]);
  }
  const F = new Set(singles.flatMap((l) => [...per[l]]));
  const FD = new Set(singles.flatMap((l) => [...dom[l]]));
  const variants = {};
  for (const v of ["model", "font", "letters"]) {
    const tree = `${script}-${v}`;
    const c = check(`${tree}/${out}`, out, longest[`${script}/${v}`].file);
    const L = new Set([...c.truncated, ...(wrapped(tree)[out] ?? [])]);
    const LD = domSet(truth[`${tree}/${out}`]);
    const byKind = {};
    for (const k of ["button", "label", "wrap", "row"]) {
      const f = new Set([...F].filter((x) => kindOf(x) === k)), lk = new Set([...L].filter((x) => kindOf(x) === k));
      const fd = new Set([...FD].filter((x) => kindOf(x) === k)), ld = new Set([...LD].filter((x) => kindOf(x) === k));
      byKind[k] = { catscan: share(f, lk), dom: share(fd, ld) };
    }
    const keys = (s) => new Set([...s].map((x) => keyOf(plan, x)));
    variants[v] = {
      catscan: share(F, L), catscan_keys: share(keys(F), keys(L)), dom: share(FD, LD), by_kind: byKind,
      catscan_recall_on_dom: { single: share(FD, F).share, longest: share(LD, L).share },
      ...(longest[`${script}/${v}`].summary ? { picked: longest[`${script}/${v}`].summary.picked, skipped: longest[`${script}/${v}`].summary.skipped } : {}),
    };
  }
  results.scripts[script] = { locales: singles, runs_replaced: singles.length, instances: list.length, variants };
}
const images = Object.keys(plan.pages).length * plan.screens.length;
results.unmapped_findings = UNMAPPED.n;
results.dataset = {
  dir: path.relative(ROOT, OUT), images, screens_per_page: plan.screens.length, instances: list.length,
  catalogs: Object.fromEntries(ALL.map((l) => [l, sha(path.join(catDir, `${l}.json`))])),
};
results.tools = {
  ...tools, node: process.version, icu: process.versions.icu, cldr: process.versions.cldr,
  macos: `${execFileSync("sw_vers", ["-productVersion"], { encoding: "utf8" }).trim()} (${execFileSync("sw_vers", ["-buildVersion"], { encoding: "utf8" }).trim()})`, arch: os.arch(),
  xcode: execFileSync("xcodebuild", ["-version"], { encoding: "utf8" }).trim().split("\n").join(" "),
  swift: execFileSync("swift", ["--version"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).split("\n")[0].trim(),
  catscan: JSON.parse(fs.readFileSync(path.join(ROOT, "package.json"), "utf8")).version,
  font: { file: FONT, sha256: sha(FONT) },
};
results.gate = {
  rule: "latin model share >= 0.90 and model share >= letters share (TODO-122)",
  pass: (results.scripts.latin.variants.model.catscan.share ?? 0) >= 0.9 && (results.scripts.latin.variants.model.catscan.share ?? 0) >= (results.scripts.latin.variants.letters.catscan.share ?? 0),
};
process.stdout.write(JSON.stringify(results, null, 2) + "\n");
