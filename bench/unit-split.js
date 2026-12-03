#!/usr/bin/env node
// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
// TODO-117 measurement: `catscan fit --reasons unit-split` on the synthetic set laid out by Core Text
// (bench/unit-split/generate.swift, D9), fixed seed. Labels, dose and vital lines, prices, percents, data sizes and
// paragraphs in 10 locales, each with the locale's own separator; widths end the first row right after the number
// (or a sign before its amount), after another word, or the pair is joined by NBSP or narrow NBSP and moves
// together. Distractors: a number then a word, `<br>`-style stacks (`\n` in the text), times and dates.
// Truth is the layout's: Core Text's rows put the number's last character and the sign's first on different rows.
// Even screens are the dev half, odd ones held out (the gate). The rule was not tuned on the held-out half.
// Usage:
//   node bench/unit-split.js [--out <dir>] > results/unit-split.json     (exit 1 below the held-out gate)
//   node bench/unit-split.js --manifest [--out <dir>] > bench/unit-split/manifest.json
//   node bench/unit-split.js --check results/unit-split.json             (the gate of a recorded run, as the exit code)
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");
const { execFileSync, spawnSync } = require("child_process");
const { wilson } = require("./overlap/elements-lib");

const ROOT = path.resolve(__dirname, "..");
const CLI = path.join(ROOT, "bin/catscan.js");
const SEED = 117;
const SCREENS = 20; // per locale
const GATE = { precision: 0.97, recall: 0.90, min_positives: 30 };
const KINDS = ["unit", "percent", "currency"];
const NBSP = " ", NNBSP = " ";

// Per locale: [kind, label, number, sign, prefix?] templates in the locale's own format, distractors (a number then
// a word), and paragraph frames. `{s}` is the separator between number and sign.
const L = {
  en: { t: [["unit", "Dose:", "5", "mg"], ["unit", "Blood pressure", "120/80", "mmHg"], ["unit", "Temperature", "98.6", "°F"], ["unit", "Glucose", "5.4", "mmol/L"], ["unit", "Infusion rate", "25", "mL/h"], ["unit", "Storage", "256", "GB"], ["currency", "Total", "USD", "4.99", true], ["currency", "Fee", "4.99", "USD"], ["percent", "Battery", "80", "%"]],
    d: ["Episode 2 A new hope", "Take 2 tablets daily", "Size 5 in stock", "Chapter 3 of the guide", "Room 12 at the end"], p: "Take {x} in the morning with water" },
  de: { t: [["unit", "Dosis:", "5", "mg"], ["unit", "Blutdruck", "120/80", "mmHg"], ["unit", "Temperatur", "38,5", "°C"], ["unit", "Infusion", "25", "ml/h"], ["currency", "Preis", "9,99", "€"], ["percent", "Rabatt", "50", "%"], ["unit", "Speicher", "256", "MB"], ["unit", "Gewicht", "72", "kg"], ["percent", "MwSt.", "19", "%"]],
    d: ["Nehmen Sie 2 Tabletten", "Level 5 freigeschaltet", "Folge 3 Der Anfang", "Beginn 12:30 Uhr", "Termin am 3.12.2026 um"], p: "Nehmen Sie {x} morgens mit Wasser ein" },
  fr: { t: [["unit", "Dose :", "5", "mg"], ["unit", "Tension", "12/8", "cmHg"], ["unit", "Température", "38,5", "°C"], ["currency", "Prix", "9,99", "€"], ["percent", "Remise", "50", "%"], ["unit", "Poids", "72", "kg"], ["unit", "Volume", "250", "ml"], ["unit", "Stockage", "256", "Go"], ["percent", "TVA", "20", "%"]],
    d: ["Prenez 2 comprimés par jour", "Niveau 5 débloqué", "Épisode 3 Le début", "Chambre 12 au fond"], p: "Prenez {x} le matin avec de l'eau" },
  ru: { t: [["unit", "Доза:", "5", "мг"], ["unit", "Давление", "120/80", "мм рт. ст."], ["unit", "Температура", "36,6", "°C"], ["currency", "Цена", "100", "₽"], ["percent", "Скидка", "50", "%"], ["unit", "Вес", "72", "кг"], ["unit", "Объём", "250", "мл"], ["unit", "Память", "256", "ГБ"], ["percent", "Заряд", "80", "%"]],
    d: ["Принимать 2 таблетки в день", "Уровень 5 открыт", "Серия 3 Начало", "Начало 12:30 утра"], p: "Принимайте {x} утром с водой" },
  es: { t: [["unit", "Dosis:", "5", "mg"], ["unit", "Presión", "120/80", "mmHg"], ["unit", "Temperatura", "38,5", "°C"], ["currency", "Precio", "9,99", "€"], ["percent", "Descuento", "50", "%"], ["unit", "Peso", "72", "kg"], ["percent", "IVA", "21", "%"]],
    d: ["Tome 2 comprimidos al día", "Nivel 5 desbloqueado", "Episodio 3 El comienzo"], p: "Tome {x} por la mañana con agua" },
  it: { t: [["unit", "Dose:", "5", "mg"], ["unit", "Pressione", "120/80", "mmHg"], ["unit", "Temperatura", "38,5", "°C"], ["currency", "Prezzo", "9,99", "€"], ["percent", "Sconto", "50", "%"], ["unit", "Peso", "72", "kg"], ["percent", "IVA", "22", "%"]],
    d: ["Prendere 2 compresse al giorno", "Livello 5 sbloccato", "Episodio 3 Il ritorno"], p: "Prendere {x} al mattino con acqua" },
  "pt-BR": { t: [["unit", "Dose:", "5", "mg"], ["unit", "Pressão", "120/80", "mmHg"], ["currency", "Preço", "R$", "9,90", true], ["currency", "Total", "R$", "49,90", true], ["unit", "Peso", "72", "kg"], ["unit", "Temperatura", "38,5", "°C"]],
    d: ["Tome 2 comprimidos por dia", "Nível 5 desbloqueado", "Episódio 3 O começo"], p: "Tome {x} pela manhã com água" },
  pl: { t: [["unit", "Dawka:", "5", "mg"], ["unit", "Ciśnienie", "120/80", "mmHg"], ["currency", "Cena", "9,99", "zł"], ["percent", "Rabat", "50", "%"], ["unit", "Waga", "72", "kg"], ["percent", "VAT", "23", "%"], ["unit", "Temperatura", "38,5", "°C"]],
    d: ["Przyjmuj 2 tabletki dziennie", "Poziom 5 odblokowany", "Odcinek 3 Początek"], p: "Przyjmuj {x} rano z wodą" },
  tr: { t: [["unit", "Doz:", "5", "mg"], ["unit", "Tansiyon", "120/80", "mmHg"], ["currency", "Fiyat", "100", "TL"], ["unit", "Ağırlık", "72", "kg"], ["unit", "Ateş", "38,5", "°C"]],
    d: ["Günde 2 tablet alın", "Seviye 5 açıldı", "Bölüm 3 Başlangıç"], p: "Sabah {x} su ile alın" },
  ja: { t: [["unit", "用量", "5", "mg"], ["unit", "血圧", "120/80", "mmHg"], ["unit", "体温", "36.6", "°C"], ["unit", "容量", "256", "GB"], ["unit", "体重", "72", "kg"]],
    d: ["レベル 5 解放", "第 3 話 はじまり"], p: "毎朝 {x} を水で服用" },
};

/** A seeded generator, so a plan is the same every run. */
function rng(seed) { let s = BigInt(seed) + 1n; return () => { s = (s * 6364136223846793005n + 1442695040888963407n) & 0xffffffffffffffffn; return Number(s >> 11n) / 2 ** 53; }; }

function plan() {
  const r = rng(SEED);
  const pick = (a) => a[Math.floor(r() * a.length)];
  const shots = [];
  for (const [locale, def] of Object.entries(L)) {
    for (let n = 0; n < SCREENS; n++) {
      const items = [];
      for (let k = 0; k < 8; k++) {
        const size = 34 + Math.floor(r() * 14);
        const id = `e${k}`;
        const roll = r();
        let item;
        if (roll < 0.62) {
          // A pair: [kind, label, a, b, prefix]: suffix `a{s}b` is number then sign; prefix is sign then number.
          const [kind, label, a, b] = pick(def.t);
          const sep = r() < 0.75 ? " " : pick([NBSP, NNBSP]);
          const pair = `${a}${sep}${b}`;
          const para = r() < 0.25;
          const text = para ? def.p.replace("{x}", pair) : `${label} ${pair}`;
          const lead = text.slice(0, text.indexOf(pair));
          // The break: right after the first part (a positive when the separator is a plain space), or after the
          // first word (a negative unless the layout puts the boundary there anyway).
          const at = r() < 0.75 ? lead + a : text.split(" ")[0];
          item = { id, text, size, left: 40, breakAfter: at, kind };
        } else if (roll < 0.9) {
          const text = pick(def.d);
          const words = text.split(" ");
          item = { id, text, size, left: 40, breakAfter: words.slice(0, 1 + Math.floor(r() * Math.max(1, words.length - 1))).join(" "), kind: null };
        } else {
          // A designed stack: the line feed is in the text.
          const [kind, , a, b] = pick(def.t);
          item = { id, text: `${a}\n${b}`, size, left: 40, width: 600, kind };
        }
        items.push(item);
      }
      // The generator stacks the items by their laid-out height (no element overlaps the next) and sizes the screen.
      shots.push({ name: `${locale}-${String(n).padStart(2, "0")}`, locale, width: 900, height: 0, items });
    }
  }
  return shots;
}

/** Truth per boundary: the pair's parts end one row and start the next, with no line feed between them in the text. */
function truthOf(item, t) {
  const out = [];
  const def = L[item.locale];
  for (let k = 0; k + 1 < t.rows.length; k++) {
    if (!item.kind) continue;
    if (/\n/.test(t.text)) continue;
    for (const [kind, , a, b] of def.t) {
      if (t.rows[k].endsWith(a) && t.rows[k + 1].startsWith(b) && t.text.includes(a) && t.text.includes(b)) { out.push({ k, kind }); break; }
    }
  }
  return out;
}

function tools() {
  const v = (c) => { try { return execFileSync(c[0], c.slice(1), { encoding: "utf8" }).trim().split("\n")[0]; } catch { return null; } };
  return { macos: `${v(["sw_vers", "-productVersion"])} (${v(["sw_vers", "-buildVersion"])})`, xcode: v(["xcodebuild", "-version"]), swift: v(["swift", "--version"]), node: process.version,
    catscan: require(path.join(ROOT, "package.json")).version, cldr_units: "49.0.0" };
}

function generate(out) {
  const shots = plan();
  const bin = path.join(out, "gen");
  fs.mkdirSync(out, { recursive: true });
  execFileSync("swiftc", ["-O", path.join(__dirname, "unit-split/generate.swift"), "-o", bin]);
  for (const half of ["dev", "held"]) {
    for (const locale of Object.keys(L)) {
      const mine = shots.filter((s, i) => s.locale === locale && (Number(s.name.slice(-2)) % 2 === 0) === (half === "dev"));
      const p = path.join(out, `${half}-${locale}.json`);
      fs.writeFileSync(p, JSON.stringify(mine));
      execFileSync(bin, [p, path.join(out, half, locale)]);
    }
  }
  return shots;
}

function score(out, half, shots, engines) {
  const dir = path.join(out, half);
  const r = spawnSync(process.execPath, [CLI, "fit", dir, "--json", "--boxes", dir, "--layout", "{locale}/{screen}", "--reasons", "unit-split", "--experimental"], { encoding: "utf8", maxBuffer: 512 * 1024 * 1024 });
  const envs = r.stdout.split("\n").filter(Boolean).map((l) => JSON.parse(l));
  if (!envs.length) throw new Error(`fit gave no envelopes: ${r.stderr.slice(0, 500)}`);
  const c = { tp: 0, fp: 0, fn: 0, kinds: Object.fromEntries(KINDS.map((k) => [k, { tp: 0, fp: 0, fn: 0 }])), locales: {}, unread_sign_rows: 0, errors: 0, items: 0, boundaries: 0 };
  for (const e of envs) {
    if (e.verdict === "error") { c.errors++; continue; }
    engines.add(e.engine);
    const name = path.basename(e.path, ".png");
    const shot = shots.find((s) => s.name === name);
    const truth = JSON.parse(fs.readFileSync(e.path.replace(/\.png$/, ".truth.json"), "utf8"));
    const lc = (c.locales[shot.locale] ??= { tp: 0, fp: 0, fn: 0 });
    for (const t of truth) {
      const item = { ...shot.items.find((x) => x.id === t.id), locale: shot.locale };
      c.items++;
      c.boundaries += Math.max(0, t.rows.length - 1);
      const pos = truthOf(item, t);
      const got = (e.findings || []).filter((f) => f.reason === "unit-split" && f.element?.id === t.id);
      for (const p of pos) {
        const hit = got.find((f) => f.after_row === p.k + 1);
        if (hit) { c.tp++; c.kinds[p.kind].tp++; lc.tp++; } else {
          c.fn++; c.kinds[p.kind].fn++; lc.fn++;
          // D7: the lower row is the sign alone; a miss here is Vision not reading that row.
          if (L[shot.locale].t.some(([, , , b]) => t.rows[p.k + 1] === b) || L[shot.locale].t.some(([, , a]) => t.rows[p.k + 1] === a)) c.unread_sign_rows++;
        }
      }
      for (const f of got) {
        if (!pos.some((p) => p.k + 1 === f.after_row)) { c.fp++; lc.fp++; if (c.kinds[f.split]) c.kinds[f.split].fp++; }
      }
    }
  }
  const stat = (x) => {
    const p = x.tp + x.fp ? x.tp / (x.tp + x.fp) : null, rc = x.tp + x.fn ? x.tp / (x.tp + x.fn) : null;
    return { ...x, positives: x.tp + x.fn, precision: p === null ? null : Math.round(p * 10000) / 10000, recall: rc === null ? null : Math.round(rc * 10000) / 10000,
      precision_wilson: wilson(x.tp, x.tp + x.fp), recall_wilson: wilson(x.tp, x.tp + x.fn) };
  };
  const overall = stat({ tp: c.tp, fp: c.fp, fn: c.fn });
  const expected = shots.filter((s) => (Number(s.name.slice(-2)) % 2 === 0) === (half === "dev")).length;
  return { shots: expected, screens: envs.length, errors: c.errors, elements: c.items, boundaries: c.boundaries, overall, per_split: Object.fromEntries(KINDS.map((k) => [k, stat(c.kinds[k])])),
    per_locale: Object.fromEntries(Object.entries(c.locales).map(([k, v]) => [k, stat(v)])), unread_sign_rows: c.unread_sign_rows };
}

/** The gate (D21) on a results object. Every screen of both halves must be scored: an errored or missing screen fails
 * it, so recall is never measured on the screens that happened to run. */
function gateFails(res) {
  const fails = [];
  for (const half of ["dev", "held_out"]) {
    const s = res[half];
    if (s.errors) fails.push(`${half}: ${s.errors} screens errored`);
    if (!(s.screens >= s.shots)) fails.push(`${half}: ${s.screens} of ${s.shots} screens scored`);
  }
  const h = res.held_out;
  if (h.overall.precision === null || h.overall.precision < GATE.precision) fails.push(`precision ${h.overall.precision}`);
  if (h.overall.recall === null || h.overall.recall < GATE.recall) fails.push(`recall ${h.overall.recall}`);
  for (const k of KINDS) {
    const s = h.per_split[k];
    if (s.positives < GATE.min_positives) fails.push(`${k}: ${s.positives} positives`);
    else if (s.precision !== null && s.precision < GATE.precision) fails.push(`${k} precision ${s.precision}`);
    if (s.positives >= GATE.min_positives && s.recall < GATE.recall) fails.push(`${k} recall ${s.recall}`);
  }
  return fails;
}

function main() {
  const argv = process.argv.slice(2);
  // `--check <results.json>`: the gate of a recorded run, as the exit code.
  if (argv.includes("--check")) {
    const fails = gateFails(JSON.parse(fs.readFileSync(argv[argv.indexOf("--check") + 1], "utf8")));
    if (fails.length) { process.stderr.write(`gate missed: ${fails.join(", ")}\n`); process.exitCode = 1; }
    return;
  }
  const out = argv.includes("--out") ? argv[argv.indexOf("--out") + 1] : fs.mkdtempSync(path.join(os.tmpdir(), "catscan-unit-split-"));
  const shots = generate(out);
  if (argv.includes("--manifest")) {
    const files = [];
    for (const half of ["dev", "held"]) for (const locale of Object.keys(L)) for (const f of fs.readdirSync(path.join(out, half, locale)).sort()) {
      files.push({ path: `${half}/${locale}/${f}`, sha256: crypto.createHash("sha256").update(fs.readFileSync(path.join(out, half, locale, f))).digest("hex") });
    }
    process.stdout.write(JSON.stringify({ todo: "TODO-117", script: "bench/unit-split.js", generator: "bench/unit-split/generate.swift", seed: SEED, screens: shots.length, locales: Object.keys(L), tools: tools(), files }, null, 1) + "\n");
    return;
  }
  const engines = new Set();
  const res = { todo: "TODO-117", script: "bench/unit-split.js", manifest: "bench/unit-split/manifest.json", seed: SEED, gate: GATE, dev: score(out, "dev", shots, engines), held_out: score(out, "held", shots, engines) };
  const fails = gateFails(res);
  res.pass = !fails.length;
  res.fails = fails;
  res.tools = { ...tools(), engine: [...engines].sort() };
  res.date = new Date().toISOString().slice(0, 10);
  process.stdout.write(JSON.stringify(res, null, 2) + "\n");
  if (!res.pass) process.exitCode = 1;
}

if (require.main === module) main();
module.exports = { plan, truthOf, generate, gateFails, L };
