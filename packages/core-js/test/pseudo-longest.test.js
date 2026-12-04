// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
"use strict";
// TODO-122: `catscan pseudo --variant longest`. Fixtures are written per test into a temp project tree.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync } = require("child_process");
const pseudo = require("../src/pseudo");
const longest = require("../src/longest");
const fontWidth = require("../src/font-width");
const catalog = require("../src/catalog");
const { parse, UsageError } = require("../src/args");

const BIN = path.join(__dirname, "../../../bin/catscan.js");

function project(files) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-longest-"));
  for (const [f, body] of Object.entries(files)) {
    fs.mkdirSync(path.dirname(path.join(d, f)), { recursive: true });
    fs.writeFileSync(path.join(d, f), typeof body === "string" ? body : JSON.stringify(body, null, 2) + "\n");
  }
  return d;
}

const gen = (d, file, o = {}) => pseudo.generate({ file: path.join(d, file), variant: "longest", ...o });
const text = (r) => r.bytes.toString("utf8");
const cli = (args, cwd) => { const r = spawnSync(process.execPath, [BIN, "pseudo", ...args], { cwd, encoding: "utf8" }); return { code: r.status, out: r.stdout, err: r.stderr }; };
const code = (fn) => { try { fn(); } catch (e) { assert.ok(e instanceof UsageError, e.stack); return e.code; } return null; };

test("width is measured, not counted: three wide letters beat five narrow ones", () => {
  const d = project({ "locales/en.json": { a: "Ok" }, "locales/de.json": { a: "Wiiii" }, "locales/fr.json": { a: "Mmm" } });
  const r = gen(d, "locales/en.json");
  assert.equal(r.output, path.join(d, "locales/en-XL.json"));
  assert.deepEqual(JSON.parse(text(r)), { a: "Mmm" });
  assert.deepEqual(r.stats.picks.a, { locale: "fr", text: "Mmm" });
  assert.equal(r.stats.width, "model");
});

test("placeholders and markup must match the base; mismatching candidates are skipped and counted", () => {
  const d = project({
    "locales/en.json": { save: "Save {{name}}", link: "Read <0>terms</0>", n: "Hi" },
    "locales/de.json": { save: "{{name}} speichern", link: "Lies die <0>Bedingungen</0>", n: "Hallo" },
    "locales/pl.json": { save: "Zapisz wszystkie {{other}}", link: "Przeczytaj bardzo długie warunki", n: "Cześć" },
  });
  const r = gen(d, "locales/en.json");
  const out = JSON.parse(text(r));
  assert.equal(out.save, "{{name}} speichern");
  assert.equal(out.link, "Lies die <0>Bedingungen</0>");
  assert.deepEqual(r.stats.skipped, { "placeholder-mismatch": 1, "markup-mismatch": 1 });
});

test("unnumbered printf placeholders keep their order; positional ones may move", () => {
  const e = { fmt: "strings", formatted: true };
  const sig = (s) => longest.signature(s, e);
  assert.notDeepEqual(sig("%@ has %d"), sig("%d hat %@"));
  assert.deepEqual(sig("%1$@ has %2$d"), sig("%2$d hat %1$@"));
  assert.deepEqual(sig("%d left"), sig("noch %i"));
});

test("plural forms follow the output locale: en-XL keeps one/other, the widest Polish form becomes other", () => {
  const d = project({
    "locales/en.json": { files_one: "{{count}} file", files_other: "{{count}} files" },
    "locales/de.json": { files_one: "{{count}} Datei", files_other: "{{count}} Dateien" },
    "locales/pl.json": { files_one: "{{count}} plik", files_few: "{{count}} pliki", files_many: "{{count}} plikówwwwww", files_other: "{{count}} pliku" },
  });
  const out = JSON.parse(text(gen(d, "locales/en.json")));
  assert.deepEqual(out, { files_one: "{{count}} plik", files_other: "{{count}} plikówwwwww" });
});

test("a Cyrillic catalog takes only Cyrillic locales, never the Latin base, with Russian plural categories", () => {
  const d = project({
    "locales/en.json": { title: "Settings and more settings", files_one: "{{count}} file", files_other: "{{count}} files" },
    "locales/de.json": { title: "Einstellungen", files_one: "{{count}} Datei", files_other: "{{count}} Dateien" },
    "locales/ru.json": { title: "Настройки", files_one: "{{count}} файл", files_few: "{{count}} файла", files_many: "{{count}} файлов", files_other: "{{count}} файла" },
    "locales/uk.json": { title: "Налаштування", files_one: "{{count}} файл", files_other: "{{count}} файлу" },
  });
  const r = gen(d, "locales/en.json", { script: "cyrillic" });
  assert.equal(r.locale, "ru-XL");
  const out = JSON.parse(text(r));
  assert.equal(out.title, "Налаштування");
  assert.deepEqual(Object.keys(out).filter((k) => k.startsWith("files_")), ["files_one", "files_few", "files_many", "files_other"]);
  assert.deepEqual(r.stats.locales, ["ru", "uk"]);
  assert.deepEqual(r.warnings.map((w) => w.code), ["locales-excluded"]);
});

test("locales of another script are excluded with their share; one locale left warns few-locales", () => {
  const d = project({ "locales/en.json": { a: "Play" }, "locales/de.json": { a: "Spielen" }, "locales/ru.json": { a: "Играть" }, "locales/en-XA.json": { a: "[Ƥļáý öñé]" } });
  const r = gen(d, "locales/en.json");
  assert.deepEqual(r.warnings.map((w) => w.code), ["locales-excluded", "few-locales"]);
  assert.match(r.warnings[0].message, /ru \(0% latin, mostly cyrillic\)/);
  assert.deepEqual(r.stats.excluded.map((x) => [x.locale, x.reason]).sort(), [["en-XA", "pseudo"], ["ru", "script"]]);
});

test("usage errors: no candidates, unknown --locales entry, unknown script, a script with no default locale", () => {
  const lonely = project({ "locales/en.json": { a: "Play" } });
  assert.equal(code(() => gen(lonely, "locales/en.json")), "no-candidate-locales");
  const flat = project({ "strings/messages.json": { a: "Play" } });
  assert.equal(code(() => gen(flat, "strings/messages.json", { out: path.join(flat, "x.json") })), "no-candidate-locales");
  const d = project({ "locales/en.json": { a: "Play" }, "locales/de.json": { a: "Spielen" } });
  assert.equal(code(() => gen(d, "locales/en.json", { locales: "de,fr" })), "locale-not-found");
  assert.equal(code(() => gen(d, "locales/en.json", { script: "cyrilic" })), "unknown-script");
  assert.equal(code(() => gen(d, "locales/en.json", { script: "arabic" })), "locale-required");
});

test("namespaced JSON (locales/<lang>/<ns>.json) and --locales order", () => {
  const d = project({ "locales/en/common.json": { a: "Go" }, "locales/de/common.json": { a: "Los" }, "locales/fr/common.json": { a: "Aller" }, "locales/es/common.json": { a: "Ir" } });
  const r = gen(d, "locales/en/common.json", { locales: "es,de" });
  assert.equal(r.output, path.join(d, "locales/en-XL/common.json"));
  assert.deepEqual(r.stats.locales, ["es", "de"]);
  assert.deepEqual(JSON.parse(text(r)), { a: "Los" });
});

test(".strings in .lproj folders: values paired by key", () => {
  const d = project({
    "en.lproj/Localizable.strings": `/* c */\n"play" = "Play";\n"quit" = "Quit";\n`,
    "de.lproj/Localizable.strings": `"quit" = "Beenden";\n"play" = "Spielen";\n`,
    "Base.lproj/Localizable.strings": `"play" = "Play the whole game now";\n`,
  });
  const r = gen(d, "en.lproj/Localizable.strings");
  assert.equal(r.output, path.join(d, "en-XL.lproj/Localizable.strings"));
  assert.equal(text(r), `/* c */\n"play" = "Spielen";\n"quit" = "Beenden";\n`);
});

test("Android: strings, string-array items and plurals rebuilt for the output rules; re-read by the loader", () => {
  const res = (body) => `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n${body}</resources>\n`;
  const d = project({
    "app/src/main/res/values/strings.xml": res(`    <string name="play">Play</string>\n    <string-array name="modes">\n        <item>Easy</item>\n        <item>Hard</item>\n    </string-array>\n    <plurals name="lives">\n        <item quantity="one">%d life</item>\n        <item quantity="other">%d lives</item>\n    </plurals>\n    <string name="ref">@string/play</string>\n`),
    "app/src/main/res/values-de/strings.xml": res(`    <string name="play">Spielen</string>\n    <string-array name="modes">\n        <item>Leicht</item>\n        <item>Schwer</item>\n    </string-array>\n    <plurals name="lives">\n        <item quantity="one">%d Leben</item>\n        <item quantity="other">%d Leben</item>\n    </plurals>\n`),
    "app/src/main/res/values-pl/strings.xml": res(`    <plurals name="lives">\n        <item quantity="one">%d życie</item>\n        <item quantity="few">%d życia</item>\n        <item quantity="many">%d żyćżyćżyć</item>\n        <item quantity="other">%d życia</item>\n    </plurals>\n`),
    "app/src/main/res/values-night/strings.xml": res(`    <string name="play">Play at night, a long one</string>\n`),
  });
  const r = gen(d, "app/src/main/res/values/strings.xml");
  assert.equal(r.output, path.join(d, "app/src/debug/res/values-en-rXL/strings.xml"));
  const out = text(r);
  assert.match(out, /<string name="play">Spielen<\/string>/);
  assert.match(out, /<item>Leicht<\/item>\n        <item>Schwer<\/item>/);
  assert.match(out, /<plurals name="lives">\n        <item quantity="one">%d życie<\/item>\n        <item quantity="other">%d żyćżyćżyć<\/item>\n    <\/plurals>/);
  assert.match(out, /<string name="ref">@string\/play<\/string>/);
  assert.deepEqual(r.stats.locales, ["de", "pl"]);
  pseudo.write(r);
  const back = catalog.loadFile(r.output, "en-XL");
  assert.equal(back.format, "android");
  assert.ok(back.entries.size >= 3);
});

test(".xcstrings: en-XL added in place, plurals reshaped, a rerun regenerates it, a real locale stays refused", () => {
  const xc = {
    sourceLanguage: "en", version: "1.0",
    strings: {
      Play: { localizations: { de: { stringUnit: { state: "translated", value: "Spielen" } }, fr: { stringUnit: { state: "translated", value: "Jouer" } } } },
      "%lld coins": {
        localizations: {
          en: { variations: { plural: { one: { stringUnit: { state: "translated", value: "%lld coin" } }, other: { stringUnit: { state: "translated", value: "%lld coins" } } } } },
          pl: { variations: { plural: { one: { stringUnit: { state: "translated", value: "%lld moneta" } }, few: { stringUnit: { state: "translated", value: "%lld monety" } }, many: { stringUnit: { state: "translated", value: "%lld monetmonetmonet" } }, other: { stringUnit: { state: "translated", value: "%lld monety" } } } } },
        },
      },
    },
  };
  const d = project({ "Localizable.xcstrings": xc });
  const run = () => { const r = gen(d, "Localizable.xcstrings", { inPlace: true, force: true }); pseudo.write(r); return JSON.parse(fs.readFileSync(path.join(d, "Localizable.xcstrings"), "utf8")); };
  let data = run();
  assert.equal(data.strings.Play.localizations["en-XL"].stringUnit.value, "Spielen");
  assert.deepEqual(Object.keys(data.strings["%lld coins"].localizations["en-XL"].variations.plural), ["one", "other"]);
  assert.equal(data.strings["%lld coins"].localizations["en-XL"].variations.plural.other.stringUnit.value, "%lld monetmonetmonet");
  data = run(); // D2: no locale-exists on its own output
  assert.ok(data.strings.Play.localizations["en-XL"]);
  assert.equal(code(() => gen(d, "Localizable.xcstrings", { inPlace: true, locale: "de" })), "locale-exists");
});

const u16 = (...v) => { const b = Buffer.alloc(v.length * 2); v.forEach((x, i) => b.writeUInt16BE(x & 0xffff, i * 2)); return b; };
const u32 = (...v) => { const b = Buffer.alloc(v.length * 4); v.forEach((x, i) => b.writeUInt32BE(x, i * 4)); return b; };

/** A minimal TrueType font: unitsPerEm 1000, glyph 1 = 1000, glyph 2 = 250; by default cmap format 4 maps A to 1, B to 2. */
function tinyFont(cmapTable) {
  const head = Buffer.alloc(54); head.writeUInt32BE(0x00010000, 0); head.writeUInt16BE(1000, 18);
  const hhea = Buffer.alloc(36); hhea.writeUInt32BE(0x00010000, 0); hhea.writeUInt16BE(3, 34);
  const hmtx = u16(500, 0, 1000, 0, 250, 0);
  const sub = Buffer.concat([u16(4, 32, 0, 4, 4, 1, 0), u16(66, 0xffff), u16(0), u16(65, 0xffff), u16(1 - 65, 1), u16(0, 0)]);
  const cmap = cmapTable ?? Buffer.concat([u16(0, 1, 3, 1), Buffer.from([0, 0, 0, 12]), sub]);
  const tables = [["cmap", cmap], ["head", head], ["hhea", hhea], ["hmtx", hmtx]];
  let off = 12 + tables.length * 16;
  const dir = [], bodies = [];
  for (const [tag, b] of tables) {
    const rec = Buffer.alloc(16); rec.write(tag, 0, "latin1"); rec.writeUInt32BE(off, 8); rec.writeUInt32BE(b.length, 12);
    dir.push(rec); const padded = Buffer.concat([b, Buffer.alloc((4 - (b.length % 4)) % 4)]); bodies.push(padded); off += padded.length;
  }
  return Buffer.concat([u16(1, 0, tables.length, 64, 2, 0), ...dir, ...bodies]);
}

test("--font: advances from cmap and hmtx (a .ttc too); characters the font lacks use the model; WOFF refused", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-font-"));
  const ttf = path.join(d, "t.ttf");
  fs.writeFileSync(ttf, tinyFont());
  const m = fontWidth.measurer(ttf);
  assert.equal(m.source, "font");
  assert.equal(m.width("AB"), 1.25);
  assert.equal(m.width("Ax"), 1 + fontWidth.modelWidth("x"));
  const ttc = path.join(d, "t.ttc");
  const font = tinyFont();
  const hdr = Buffer.alloc(16); hdr.write("ttcf", 0, "latin1"); hdr.writeUInt32BE(0x00010000, 4); hdr.writeUInt32BE(1, 8); hdr.writeUInt32BE(16, 12);
  // Table offsets in a TTC count from the file start: shift them by the header.
  const shifted = Buffer.from(font);
  for (let k = 0; k < 4; k++) shifted.writeUInt32BE(shifted.readUInt32BE(12 + k * 16 + 8) + 16, 12 + k * 16 + 8);
  fs.writeFileSync(ttc, Buffer.concat([hdr, shifted]));
  assert.equal(fontWidth.measurer(ttc).width("BB"), 0.5);
  const woff = path.join(d, "t.woff2"); fs.writeFileSync(woff, Buffer.from("wOF2xxxxxxxx"));
  assert.equal(code(() => fontWidth.measurer(woff)), "font-not-supported");
  assert.equal(code(() => fontWidth.measurer(path.join(d, "none.ttf"))), "font-not-readable");
  const junk = path.join(d, "j.ttf"); fs.writeFileSync(junk, Buffer.alloc(64));
  assert.equal(code(() => fontWidth.measurer(junk)), "font-not-supported");
  // The font decides the pick: A is wide in it, narrow letters elsewhere.
  const p = project({ "locales/en.json": { a: "x" }, "locales/de.json": { a: "AA" }, "locales/fr.json": { a: "BBBBBB" } });
  assert.deepEqual(JSON.parse(text(gen(p, "locales/en.json", { font: ttf }))), { a: "AA" });
});

// Value: protects=widths from real fonts, whose preferred cmap is format 12 and whose format-4 segments may index the glyph array; fails_when=the group parse is off by an offset, format 4 wins over 12, or idRangeOffset is read from the wrong address; why_new=the tiny font above is format 4 with idRangeOffset 0 only; seam=none; no_claim=CFF outlines, shaping
test("--font: cmap format 12 wins over format 4, and a format-4 segment with an idRangeOffset reads the glyph array", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-font-"));
  // Format 4: "0" -> 1 by idDelta; then A -> 2, B -> 1 through the glyph array (the second segment, so its own
  // idRangeOffset address counts: offset 4 from it reaches glyphIdArray).
  const f4 = Buffer.concat([u16(4, 44, 0, 6, 4, 1, 2), u16(48, 66, 0xffff), u16(0), u16(48, 65, 0xffff), u16(1 - 48, 0, 1), u16(0, 4, 0), u16(2, 1)]);
  // Format 12, one group: A..B -> 2..3 (glyph 3 is past numberOfHMetrics, so it takes the last advance, 250).
  const f12 = Buffer.concat([u16(12, 0), u32(28, 0, 1), u32(65, 66, 2)]);
  const only4 = path.join(d, "f4.ttf");
  fs.writeFileSync(only4, tinyFont(Buffer.concat([u16(0, 1, 3, 1), u32(12), f4])));
  assert.deepEqual(["0", "A", "B"].map(fontWidth.measurer(only4).width), [1, 0.25, 1]);
  const both = path.join(d, "both.ttf");
  fs.writeFileSync(both, tinyFont(Buffer.concat([u16(0, 2, 3, 1), u32(20), u16(3, 10), u32(20 + f4.length), f4, f12])));
  assert.deepEqual([fontWidth.measurer(both).width("A"), fontWidth.measurer(both).width("B")], [0.25, 0.25]);
});

// Value: protects=leftover pseudo text (a real-named locale that is really en-XA, or one stray pseudo value) never becomes the widest translation; fails_when=either looksPseudo check is dropped; why_new=the other exclusion test only excludes by locale name; seam=none; no_claim=RTL-marker pseudo
test("pseudo text is never a candidate: a locale that is mostly pseudo is excluded, a stray pseudo value is skipped", () => {
  const p = project({
    "locales/en.json": { a: "Play", b: "Quit" },
    // catscan's own en-XA output: wider than every real translation here.
    "locales/fr.json": { a: "[Pláý thé whölé gámé öñé twö]", b: "[Qüít thé whölé gámé öñé twö]" },
    "locales/de.json": { a: "Spielen", b: "[Qüít thé whölé gámé öñé twö]" },
    "locales/es.json": { a: "Jugar", b: "Salir" },
  });
  const r = gen(p, "locales/en.json");
  assert.deepEqual(JSON.parse(text(r)), { a: "Spielen", b: "Salir" });
  assert.ok(r.stats.excluded.some((x) => x.locale === "fr" && x.reason === "pseudo"));
  assert.deepEqual(r.stats.locales.slice().sort(), ["de", "es"]);
});

// Value: protects=--locale beats the script default and the output follows that locale's plural rules; fails_when=generate ignores o.locale for longest or reshapes plurals by en; why_new=no other test passes --locale with longest except the refused real locale; seam=none; no_claim=Android qualifier form
test("--locale names the output: pl-XL gets Polish plural categories", () => {
  const p = project({
    "locales/en.json": { n_one: "{{count}} coin", n_other: "{{count}} coins" },
    "locales/pl.json": { n_one: "{{count}} moneta", n_few: "{{count}} monety", n_many: "{{count}} monet", n_other: "{{count}} monety" },
    "locales/de.json": { n_one: "{{count}} Münze", n_other: "{{count}} Münzen" },
  });
  const r = gen(p, "locales/en.json", { locale: "pl-XL" });
  assert.equal(r.output, path.join(p, "locales/pl-XL.json"));
  assert.deepEqual(Object.keys(JSON.parse(text(r))).sort(), ["n_few", "n_many", "n_one", "n_other"]);
});

test("options: --expand with longest and longest-only flags elsewhere are usage errors", () => {
  assert.throws(() => parse(["pseudo", "en.json", "--variant", "longest", "--expand", "30"]), (e) => e.code === "option-not-valid");
  for (const f of ["--font", "--locales", "--script", "--picks"]) {
    assert.throws(() => parse(["pseudo", "en.json", f, "x"]), (e) => e.code === "option-not-valid", f);
  }
  assert.equal(parse(["pseudo", "en.json", "--variant", "longest", "--locales", "de,fr"]).locales, "de,fr");
});

test("CLI: writes en-XL and the picks file, prints the summary and the check commands; --json carries picks", () => {
  const d = project({ "locales/en.json": { menu: { play: "Play" } }, "locales/de.json": { menu: { play: "Spielen" } }, "locales/fi.json": { menu: { play: "Pelaa" } } });
  const r = cli(["locales/en.json", "--variant", "longest", "--picks", "out/picks.json"], d);
  assert.equal(r.code, 0, r.err);
  assert.match(r.err, /catscan pseudo: 1 key, widest of 2 latin locales and en \(de 1\).* -> locales\/en-XL\.json \(picks: out\/picks\.json\)/);
  assert.match(r.err, /catscan truncated shots\/en-XL --locale en-XL --catalog locales\/en-XL\.json/);
  assert.match(r.err, /--reasons wrapped --experimental/);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(d, "out/picks.json"), "utf8")).picks, { "menu.play": { locale: "de", text: "Spielen" } });
  const j = cli(["locales/en.json", "--variant", "longest", "--force", "--json"], d);
  const o = JSON.parse(j.out);
  assert.equal(o.variant, "longest");
  assert.equal(o.locale, "en-XL");
  assert.deepEqual(o.locales, ["de", "fi"]);
  assert.deepEqual(o.picks["menu.play"], { locale: "de", text: "Spielen" });
  const bad = cli(["locales/en.json", "--variant", "longest", "--force", "--locales", "xx"], d);
  assert.equal(bad.code, 2);
  assert.match(bad.err, /locale-not-found: .*found: de, fi/);
});

// Value: protects=the base competing in its own script and standing in for keys no locale translates (no_translation, summary); fails_when=build drops the base-wins comparison or stops counting untranslated keys; why_new=every other fixture has a candidate wider than the base or a base of another script; seam=none; no_claim=width model values
test("the base wins when it is the widest of its script, and fills keys no locale translates", () => {
  const d = project({
    "locales/en.json": { long: "Settings and preferences", only: "Only here", a: "Go" },
    "locales/de.json": { long: "Optionen", a: "Los" },
    "locales/fr.json": { long: "Choix", a: "Aller" },
  });
  const r = gen(d, "locales/en.json");
  assert.deepEqual(JSON.parse(text(r)), { long: "Settings and preferences", only: "Only here", a: "Aller" });
  assert.deepEqual(r.stats.picks.long, { locale: "en", text: "Settings and preferences" });
  assert.equal(r.stats.no_translation, 1);
  assert.deepEqual(r.stats.picked, { en: 2, fr: 1 });
  assert.match(pseudo.summary(r), /\(en 2, fr 1\), 1 with no translation, width from the built-in model -> /);
});

// Value: protects=script auto-detection from the base text and its default output locale; fails_when=chooseScript stops reading the base (always latin) or defaultLocale maps cyrillic wrong; why_new=existing tests pass --script or use a Latin base; seam=none; no_claim=mixed-script bases near the 90% share
test("a Cyrillic base picks cyrillic and ru-XL by itself; Latin siblings are excluded", () => {
  const d = project({ "locales/ru.json": { title: "Настройки" }, "locales/uk.json": { title: "Налаштування" }, "locales/be.json": { title: "Налады" }, "locales/de.json": { title: "Einstellungen" } });
  const r = gen(d, "locales/ru.json");
  assert.equal(r.locale, "ru-XL");
  assert.equal(r.output, path.join(d, "locales/ru-XL.json"));
  assert.equal(r.stats.script, "cyrillic");
  assert.deepEqual(r.stats.locales, ["be", "uk"]);
  assert.deepEqual(r.stats.excluded.map((x) => [x.locale, x.reason]), [["de", "script"]]);
  assert.deepEqual(JSON.parse(text(r)), { title: "Налаштування" });
});

// Value: protects=the JSON writer rebuilding the whole file: arrays by index, non-string values, indentation, and i18next ordinal keys kept as plain keys; fails_when=writeJson drops or reorders non-string values, loses the 4-space indent, or folds _ordinal_* into cardinal plural families (en cardinal has no two/few, so those keys vanish); why_new=existing JSON fixtures are flat 2-space string maps; seam=none; no_claim=arrays of objects
test("JSON: arrays pick per index, non-strings and indentation survive, ordinal keys stay as they are", () => {
  const en = { tips: ["Tap", "Swipe"], max: 3, beta: true, none: null, place_ordinal_one: "{{count}}st", place_ordinal_two: "{{count}}nd", place_ordinal_few: "{{count}}rd", place_ordinal_other: "{{count}}th" };
  const d = project({
    "locales/en.json": JSON.stringify(en, null, 4) + "\n",
    "locales/de.json": { tips: ["Tippen", "Wischen"], place_ordinal_other: "{{count}}." },
    "locales/fr.json": { tips: ["Toucher", "Glisser"] },
  });
  const r = gen(d, "locales/en.json");
  assert.equal(text(r), JSON.stringify({ ...en, tips: ["Toucher", "Wischen"] }, null, 4) + "\n");
  assert.deepEqual(r.stats.picks["tips.1"], { locale: "de", text: "Wischen" });
});

// Value: protects=Android locale discovery from region and BCP 47 qualifiers, with non-locale and pseudo folders left out; fails_when=androidLocale stops mapping values-pt-rBR / values-b+sr+Latn or accepts values-land / values-en-rXA as translations; why_new=the Android fixture only has plain values-de / values-pl; seam=none; no_claim=script subtags beyond Latn
test("Android: values-pt-rBR and values-b+sr+Latn are locales; values-land and the pseudo values-en-rXA are not", () => {
  const res = (s) => `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="play">${s}</string>\n</resources>\n`;
  const d = project({
    "res/values/strings.xml": res("Play"),
    "res/values-pt-rBR/strings.xml": res("Jogar agora"),
    "res/values-b+sr+Latn/strings.xml": res("Igraj"),
    "res/values-land/strings.xml": res("Play in landscape, wide"),
    "res/values-en-rXA/strings.xml": res("[Ƥļáý öñé ţŵö]"),
  });
  const r = gen(d, "res/values/strings.xml", { out: path.join(d, "out/strings.xml") });
  assert.deepEqual(r.stats.locales, ["pt-BR", "sr-Latn"]);
  assert.deepEqual(r.stats.excluded, [{ locale: "en-XA", reason: "pseudo" }]);
  assert.match(text(r), /<string name="play">Jogar agora<\/string>/);
});

// Value: protects=.xcstrings width over device variations and the shouldTranslate=false filter; fails_when=entryWidth measures only the first form (a short iPhone value hides a long Mac one) or en-XL is written for keys marked not to translate; why_new=the .xcstrings fixture has only plain and plural units; seam=none; no_claim=substitution-only widths
test(".xcstrings: device variations count toward width and are copied whole; shouldTranslate false gets no en-XL", () => {
  const su = (value) => ({ stringUnit: { state: "translated", value } });
  const d = project({
    "Localizable.xcstrings": {
      sourceLanguage: "en", version: "1.0",
      strings: {
        Hi: { localizations: { de: su("Hallo zusammen"), fr: { variations: { device: { iphone: su("Salut"), mac: su("Bonjour à toutes et à tous") } } } } },
        Logo: { shouldTranslate: false, localizations: { de: su("Logo und Marke, lang") } },
      },
    },
  });
  const r = gen(d, "Localizable.xcstrings", { inPlace: true, force: true });
  pseudo.write(r);
  const data = JSON.parse(fs.readFileSync(path.join(d, "Localizable.xcstrings"), "utf8"));
  const xl = data.strings.Hi.localizations["en-XL"];
  assert.equal(r.stats.picks.Hi.locale, "fr");
  assert.equal(xl.variations.device.mac.stringUnit.value, "Bonjour à toutes et à tous");
  assert.equal(xl.variations.device.iphone.stringUnit.value, "Salut");
  assert.equal(data.strings.Logo.localizations["en-XL"], undefined);
});

// ---- review fixes (TODO-122 ship review) ------------------------------------------------------------------

// Value: protects=the user's catalogs from a --picks path that names one of them, and a picks write that fails from leaving a new catalog behind; fails_when=the picks guard or the write order goes; why_new=--picks had no path checks; seam=pseudo.write; no_claim=symlinked picks paths
test("--picks never names a catalog, keeps output-exists, and a failed picks write leaves no catalog", () => {
  const p = project({ "locales/en.json": { a: "Play" }, "locales/de.json": { a: "Spielen" }, "locales/fr.json": { a: "Jouer" }, "out/old.json": "{}" });
  const at = (f) => path.join(p, f);
  for (const f of ["locales/en.json", "locales/de.json", "locales/en-XL.json"]) assert.equal(code(() => gen(p, "locales/en.json", { picks: at(f), force: true })), "picks-is-catalog", f);
  assert.equal(code(() => gen(p, "locales/en.json", { picks: at("out/old.json") })), "output-exists");
  assert.equal(code(() => gen(p, "locales/en.json", { picks: at("out") })), "output-write-failed");
  assert.equal(code(() => gen(p, "locales/en.json", { picks: at("out/old.json"), force: true })), null);
  const r = gen(p, "locales/en.json", { picks: at("out/old.json/picks.json") });
  assert.throws(() => pseudo.write(r), (e) => e.code === "output-write-failed" && /picks file/.test(e.message));
  assert.equal(fs.existsSync(at("locales/en-XL.json")), false);
});

// Value: protects=a broken sibling catalog is a usage error naming its file, not an internal crash; fails_when=sibling parse or read errors go unwrapped; why_new=only valid siblings were tested; seam=none; no_claim=.strings decode errors
test("a malformed sibling catalog is invalid-catalog naming the file", () => {
  const p = project({ "locales/en.json": { a: "Play" }, "locales/de.json": '{ "a": "Spielen", }' });
  assert.throws(() => gen(p, "locales/en.json"), (e) => e.code === "invalid-catalog" && e.message.includes("de.json"));
});

// Value: protects=Kosovo (XK) translations stay candidates and a real sq-XK localization stays refused; fails_when=isPseudoLocale takes every X? region; why_new=XK is the one X? region in real use; seam=none; no_claim=other user-assigned codes
test("XK is a real region: sq-XK is a candidate, en-XA is not", () => {
  assert.equal(longest.isPseudoLocale("sq-XK"), false);
  assert.equal(longest.isPseudoLocale("en-XA"), true);
  const p = project({ "locales/en.json": { a: "Play" }, "locales/sq-XK.json": { a: "Luaj tani lojën" }, "locales/de.json": { a: "Spielen" } });
  assert.deepEqual(JSON.parse(text(gen(p, "locales/en.json"))), { a: "Luaj tani lojën" });
});

// Value: protects=no candidate form can add or retype a placeholder (Codex), a plural family never fills a plain key of its stem, --locales repeats count once; fails_when=only the other form is checked, family and plain keys share an entry, or --locales is not deduped; why_new=the earlier placeholder test checks the main form only; seam=none; no_claim=ICU select arguments
test("every form is checked: a one form with a new placeholder is skipped, a one form without the count is kept", () => {
  const p = project({
    "locales/en.json": { n_one: "{{count}} coin", n_other: "{{count}} coins", plain: "Coins" },
    "locales/de.json": { n_one: "{{name}} Münze", n_other: "{{count}} Münzen und mehr", plain_one: "Münze", plain_other: "Münzen und noch mehr" },
    "locales/fr.json": { n_one: "une pièce", n_other: "{{count}} pièces", plain: "Pièces" },
  });
  const r = gen(p, "locales/en.json");
  assert.deepEqual(JSON.parse(text(r)), { n_one: "une pièce", n_other: "{{count}} pièces", plain: "Pièces" });
  assert.deepEqual(r.stats.skipped, { "placeholder-mismatch": 1 });
  const one = gen(p, "locales/en.json", { locales: "fr,FR" });
  assert.deepEqual(one.stats.locales, ["fr"]);
  assert.ok(one.warnings.some((x) => x.code === "few-locales"));
});

// Value: protects=Android resources: a <string> and a <plurals> of one name stay apart, formatted="false" text never lands in a formatted string; fails_when=entries are keyed by bare name or formatted is not compared; why_new=fixtures had unique names and no formatted attribute; seam=none; no_claim=string-array formatted
test("Android: <string> and <plurals> of one name stay apart; a formatted=false candidate is skipped", () => {
  const res = (body) => `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n${body}</resources>\n`;
  const p = project({
    "app/src/main/res/values/strings.xml": res(`    <string name="minutes">Minutes</string>\n    <plurals name="minutes">\n        <item quantity="one">%d minute</item>\n        <item quantity="other">%d minutes</item>\n    </plurals>\n    <string name="pct">Done</string>\n`),
    "app/src/main/res/values-de/strings.xml": res(`    <string name="minutes">Minuten</string>\n    <plurals name="minutes">\n        <item quantity="one">%d Minute</item>\n        <item quantity="other">%d Minuten</item>\n    </plurals>\n    <string name="pct" formatted="false">100% fertig und mehr</string>\n`),
    "app/src/main/res/values-fr/strings.xml": res(`    <string name="pct">Terminé</string>\n`),
  });
  const r = gen(p, "app/src/main/res/values/strings.xml");
  const out = text(r);
  assert.match(out, /<string name="minutes">Minuten<\/string>/);
  assert.match(out, /<item quantity="other">%d Minuten<\/item>/);
  assert.match(out, /<string name="pct">Terminé<\/string>/);
  assert.equal(r.stats.keys, 3);
  assert.equal(r.stats.skipped["placeholder-mismatch"], 1);
  assert.ok(r.stats.picks["plurals:minutes"] && r.stats.picks.minutes);
});

// Value: protects=locales/en/ui.json (a namespace that looks like a language tag) reads locales/de/ui.json and writes locales/en-XL/ui.json; fails_when=jsonLayout prefers the flat reading; why_new=namespaced fixtures used long names; seam=none; no_claim=deeper namespace folders
test("a namespace that looks like a language tag is namespaced when another locale holds it", () => {
  const p = project({ "locales/en/ui.json": { a: "Play" }, "locales/en/app.json": { b: "Quit" }, "locales/de/ui.json": { a: "Spielen" }, "locales/fr/ui.json": { a: "Jouer" } });
  const r = gen(p, "locales/en/ui.json");
  assert.equal(r.output, path.join(p, "locales/en-XL/ui.json"));
  assert.deepEqual(r.stats.locales, ["de", "fr"]);
  assert.equal(pseudo.jsonLayout(path.join(p, "locales/en/app.json")), "flat");
});

// Value: protects=the stringsdict-skipped warning on the longest variant; fails_when=longest returns before the warning; why_new=only the accent path warned; seam=none; no_claim=reading .stringsdict
test(".strings with a .stringsdict beside it warns on --variant longest too", () => {
  const p = project({ "en.lproj/Localizable.strings": `"play" = "Play";\n`, "en.lproj/Localizable.stringsdict": "<plist/>", "de.lproj/Localizable.strings": `"play" = "Spielen";\n`, "fr.lproj/Localizable.strings": `"play" = "Jouer";\n` });
  assert.ok(gen(p, "en.lproj/Localizable.strings").warnings.some((x) => x.code === "stringsdict-skipped"));
});

// Value: protects=a font whose hmtx runs past the file is font-not-supported, not an internal RangeError on the first width; a format-12 group over all of Unicode stays bounded; fails_when=the hmtx bound check or the map cap goes; why_new=fixtures were well-formed; seam=none; no_claim=other truncated tables
test("--font: a truncated hmtx is font-not-supported; a format-12 group over all code points is bounded", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-font-"));
  const bad = tinyFont(); bad.writeUInt16BE(0xffff, bad.readUInt32BE(12 + 2 * 16 + 8) + 34); // hhea numberOfHMetrics past the hmtx table
  const f = path.join(d, "bad.ttf"); fs.writeFileSync(f, bad);
  assert.equal(code(() => fontWidth.measurer(f)), "font-not-supported");
  const wide = Buffer.concat([u16(12, 0), u32(28, 0, 1), u32(0, 0xffffffff, 1)]);
  const big = path.join(d, "big.ttf"); fs.writeFileSync(big, tinyFont(Buffer.concat([u16(0, 1, 3, 10), u32(12), wide])));
  assert.equal(fontWidth.measurer(big).width("A"), 0.25); // glyph 0x42, past numberOfHMetrics: the last advance
});

// Value: protects=.xcstrings candidates in Xcode's usual shapes: substitutions (%#@files@ with %arg forms) and a plural translation of a plain source; fails_when=substitution texts are compared with the main value or a plural candidate is refused for a plain base; why_new=pass-2 review reproduced both regressions; seam=none; no_claim=device variations
test(".xcstrings: a substitution candidate and a plural translation of a plain source stay candidates", () => {
  const u = (value) => ({ stringUnit: { state: "translated", value } });
  const sub = (one, other) => ({ stringUnit: { state: "translated", value: "%#@files@" }, substitutions: { files: { argNum: 1, formatSpecifier: "lld", variations: { plural: { one: u(one), other: u(other) } } } } });
  const xc = {
    sourceLanguage: "en", version: "1.0",
    strings: {
      "%lld files": { localizations: { en: sub("%arg file", "%arg files"), de: sub("%arg Datei", "%arg Dateien und Ordner"), fr: sub("%arg fichier", "%arg fichiers") } },
      "%lld items": { localizations: { de: u("%lld Dinge"), pl: { variations: { plural: { one: u("%lld element"), few: u("%lld elementy"), many: u("%lld elementów i więcej"), other: u("%lld elementu") } } } } },
    },
  };
  const d = project({ "Localizable.xcstrings": xc });
  const r = gen(d, "Localizable.xcstrings", { inPlace: true, force: true });
  assert.deepEqual(r.stats.skipped, {});
  assert.equal(r.stats.picks["%lld files"].locale, "de");
  assert.equal(r.stats.picks["%lld items"].locale, "pl");
});

// Value: protects=a --picks spelling that reaches the output through a symlinked folder is refused, a failed catalog write removes its picks file, a failed picks write makes no output folder; fails_when=the guard compares only resolved strings, or write() keeps a stale picks file or makes the folder first; why_new=pass-2 review (Codex, Red Team, specialist); seam=pseudo.write; no_claim=hard links to a new file
test("--picks: a symlinked alias of the output is refused; write leaves nothing half done", () => {
  const p = project({ "locales/en.json": { a: "Play" }, "locales/de.json": { a: "Spielen" }, "locales/fr.json": { a: "Jouer" } });
  fs.symlinkSync(path.join(p, "locales"), path.join(p, "alias"));
  assert.equal(code(() => gen(p, "locales/en.json", { picks: path.join(p, "alias/en-XL.json") })), "picks-is-catalog");
  // The catalog cannot be written (a file where its folder must be): the picks file goes too.
  const q = project({ "locales/en/ui.json": { a: "Play" }, "locales/de/ui.json": { a: "Spielen" }, "locales/fr/ui.json": { a: "Jouer" }, "locales/en-XL": "not a folder" });
  const r = gen(q, "locales/en/ui.json", { picks: path.join(q, "out/picks.json") });
  assert.throws(() => pseudo.write(r));
  assert.equal(fs.existsSync(path.join(q, "out/picks.json")), false);
  // The picks file cannot be written: no output folder appears.
  const z = project({ "locales/en/ui.json": { a: "Play" }, "locales/de/ui.json": { a: "Spielen" }, "locales/fr/ui.json": { a: "Jouer" }, "out": "a file" });
  assert.throws(() => pseudo.write(gen(z, "locales/en/ui.json", { picks: path.join(z, "out/picks.json") })));
  assert.equal(fs.existsSync(path.join(z, "locales/en-XL")), false);
});

// ---- review fixes, pass 3 (TODO-122) ----------------------------------------------------------------------

// Value: protects=i18next JSON: a plain key next to a plural family of its stem keeps its own text, _zero stays its own key, a __proto__ key survives, non-language siblings and the output locale are never candidates; fails_when=the family marker, the zero split, defineProperty or isLanguage goes; why_new=pass-3 review reproduced each; seam=none; no_claim=nested namespaces
test("JSON: plain key beside a plural family, _zero kept, __proto__ kept, app.json is no locale, --locale de is the output", () => {
  const p = project({
    "locales/en.json": '{"message": "Message", "message_one": "{{count}} message", "message_other": "{{count}} messages", "items_zero": "No items", "items_one": "{{count}} item", "items_other": "{{count}} items", "__proto__": "Proto"}\n',
    "locales/de.json": '{"message": "Nachricht", "message_one": "{{count}} Nachricht", "message_other": "{{count}} Nachrichten", "items_zero": "Noch keine Artikel im Warenkorb vorhanden", "items_one": "{{count}} Artikel", "items_other": "{{count}} Artikel", "__proto__": "Prototyp"}\n',
    "locales/fr.json": '{"message": "Message", "items_one": "{{count}} article", "items_other": "{{count}} articles"}\n',
    "locales/app.json": '{"message": "A very long stale copy of every label"}\n',
  });
  const r = gen(p, "locales/en.json");
  const out = JSON.parse(text(r));
  assert.equal(out.message, "Nachricht");
  assert.equal(out.message_other, "{{count}} Nachrichten");
  assert.equal(out.items_zero, "Noch keine Artikel im Warenkorb vorhanden");
  assert.equal(out.items_other, "{{count}} Artikel"); // de's family is widest; its zero text stays in items_zero
  assert.ok(Object.prototype.hasOwnProperty.call(out, "__proto__") && out.__proto__ === "Prototyp");
  assert.ok(r.stats.picks["message (plural)"]);
  assert.ok(r.stats.excluded.some((x) => x.locale === "app" && x.reason === "name"));
  assert.ok(gen(p, "locales/en.json", { locale: "de", out: path.join(p, "out/de.json") }).stats.excluded.some((x) => x.locale === "de" && x.reason === "output"));
});

// Value: protects=an ICU branch can not bring a variable or tag the base never has; fails_when=branch contents are not compared; why_new=Codex pass 3; seam=none; no_claim=nested select inside plural
test("ICU: a branch with a new variable is skipped, other branches may differ", () => {
  const p = project({
    "locales/en.json": { t: "Files", n: "{count, plural, one {# file} other {# files}}" },
    "locales/de.json": { t: "Dateien", n: "{count, plural, one {# Datei von {owner}} other {# Dateien von {owner}}}" },
    "locales/pl.json": { t: "Pliki", n: "{count, plural, one {# plik} few {# pliki} many {# plików i folderów} other {# pliku}}" },
  });
  const r = gen(p, "locales/en.json");
  assert.equal(r.stats.picks.n.locale, "pl");
  assert.equal(r.stats.skipped["placeholder-mismatch"], 1);
});

// Value: protects=Android discovery reads values-* only, not values-car or res/raw, and follows a symlinked values-de; the next step pairs fit by a {locale} template (or by id on Android); fails_when=androidLocale accepts other folders, listDir uses Dirent, or next() passes the en-XL file alone to fit; why_new=pass-3 review; seam=none; no_claim=fit itself
test("Android folders: values-car and raw are no locales, a symlinked values-de is; next pairs fit by a {locale} template", () => {
  assert.equal(longest.androidLocale("values-car"), null);
  assert.equal(longest.androidLocale("raw"), null);
  assert.equal(longest.androidLocale("values-de"), "de");
  const res = (s) => `<?xml version="1.0" encoding="utf-8"?>\n<resources>\n    <string name="play">${s}</string>\n</resources>\n`;
  const p = project({
    "app/src/main/res/values/strings.xml": res("Play"),
    "elsewhere/values-de/strings.xml": res("Spielen"),
    "app/src/main/res/values-fr/strings.xml": res("Jouer"),
    "app/src/main/res/values-car/strings.xml": res("Play this game in the car right now"),
    "app/src/main/res/raw/strings.xml": res("Raw text that is very long indeed"),
  });
  fs.symlinkSync(path.join(p, "elsewhere/values-de"), path.join(p, "app/src/main/res/values-de"));
  const r = gen(p, "app/src/main/res/values/strings.xml");
  assert.deepEqual(r.stats.locales.slice().sort(), ["de", "fr"]);
  assert.ok(!/--catalog/.test(r.next[2].command) && /pair by id/.test(r.next[2].step));
  const j = project({ "locales/en.json": { a: "Play" }, "locales/de.json": { a: "Spielen" }, "locales/fr.json": { a: "Jouer" } });
  const jr = gen(j, "locales/en.json");
  assert.match(jr.next[2].command, new RegExp(`--catalog '${path.join(j, "locales").replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}/\\{locale\\}\\.json'`));
});

// Value: protects=a --force run whose catalog write fails puts the old picks file back; fails_when=write() deletes instead of restoring; why_new=pass-3 review (Codex, adversarial); seam=pseudo.write; no_claim=concurrent writers
test("--force: a failed catalog write restores the picks file it replaced", () => {
  const q = project({ "locales/en/ui.json": { a: "Play" }, "locales/de/ui.json": { a: "Spielen" }, "locales/fr/ui.json": { a: "Jouer" }, "locales/en-XL": "not a folder", "out/picks.json": "old picks\n" });
  const r = gen(q, "locales/en/ui.json", { picks: path.join(q, "out/picks.json"), force: true });
  assert.throws(() => pseudo.write(r));
  assert.equal(fs.readFileSync(path.join(q, "out/picks.json"), "utf8"), "old picks\n");
});

// Value: protects=a cmap with thousands of full-range format-4 segments ends quickly; fails_when=the work cap goes; why_new=pass-3 review; seam=none; no_claim=CFF
test("--font: a format-4 table of full-range segments is bounded", () => {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-font-"));
  const n = 2000;
  const ends = [], starts = [], deltas = [], ranges = [];
  for (let k = 0; k < n - 1; k++) { ends.push(0xfffe); starts.push(0); deltas.push(1); ranges.push(0); }
  ends.push(0xffff); starts.push(0xffff); deltas.push(1); ranges.push(0);
  const f4 = Buffer.concat([u16(4, 16 + n * 8, 0, n * 2, 0, 0, 0), u16(...ends), u16(0), u16(...starts), u16(...deltas), u16(...ranges)]);
  const f = path.join(d, "slow.ttf"); fs.writeFileSync(f, tinyFont(Buffer.concat([u16(0, 1, 3, 1), u32(12), f4])));
  const t0 = Date.now();
  fontWidth.measurer(f);
  assert.ok(Date.now() - t0 < 5000);
});

// ---- review fixes, pass 4 (TODO-122) ----------------------------------------------------------------------

// Value: protects=an ICU variable new to any plural form (not only other) is refused, lv-XL keeps the picked _zero, a __proto__ key keeps its pick, a Base.lproj base gets no --base-locale Base; fails_when=the per-form inner check, the zero category path, the null-prototype picks or the case-insensitive base check goes; why_new=pass-4 review (Codex, specialist); seam=none; no_claim=ICU select
test("pass 4: every plural form's ICU branches, lv-XL _zero, __proto__ picks, Base.lproj next step", () => {
  const p = project({
    "locales/en.json": { t: "Files", n_one: "{count, plural, other {# file}}", n_other: "{count, plural, other {# files}}" },
    "locales/de.json": { t: "Dateien", n_one: "{count, plural, other {# Datei von {owner} und mehr}}", n_other: "{count, plural, other {# Dateien}}" },
    "locales/fr.json": { t: "Fichiers", n_one: "{count, plural, other {# fichier}}", n_other: "{count, plural, other {# fichiers}}" },
  });
  const r = gen(p, "locales/en.json");
  assert.equal(r.stats.picks["n"].locale, "fr");
  assert.equal(r.stats.skipped["placeholder-mismatch"], 1);
  const z = project({
    "locales/en.json": '{"items_zero": "No items", "items_one": "{{count}} item", "items_other": "{{count}} items", "__proto__": "Proto"}\n',
    "locales/de.json": '{"items_zero": "Keine Artikel im Warenkorb", "items_one": "{{count}} Artikel", "items_other": "{{count}} Artikel", "__proto__": "Prototyp"}\n',
    "locales/fr.json": '{"items_one": "{{count}} article", "items_other": "{{count}} articles", "__proto__": "Proto"}\n',
  });
  const lv = gen(z, "locales/en.json", { locale: "lv-XL" });
  assert.equal(JSON.parse(text(lv)).items_zero, "Keine Artikel im Warenkorb");
  assert.ok(Object.prototype.hasOwnProperty.call(lv.stats.picks, "__proto__"));
  assert.equal(lv.stats.picks.__proto__.locale, "de");
  const b = project({ "Base.lproj/Localizable.strings": `"play" = "Play";\n`, "de.lproj/Localizable.strings": `"play" = "Spielen jetzt";\n`, "fr.lproj/Localizable.strings": `"play" = "Jouer";\n` });
  assert.ok(!/--base-locale/.test(gen(b, "Base.lproj/Localizable.strings").next[2].command));
});

// Value: protects=a sibling translation and the measured font from being overwritten by --out or --picks under --force; fails_when=the output-is-catalog check or the font in the picks guard goes; why_new=final-head review found both paths open; seam=pseudo.generate; no_claim=xcstrings, which writes into its own file
test("--out never names another locale's catalog, and --picks never names the font (final review)", () => {
  const p = project({ "locales/en.json": { a: "Play" }, "locales/de.json": { a: "Spielen" }, "locales/fr.json": { a: "Jouer" }, "locales/en-XL.json": "{}" });
  const at = (f) => path.join(p, f);
  assert.equal(code(() => gen(p, "locales/en.json", { out: at("locales/de.json"), force: true })), "output-is-catalog");
  assert.equal(code(() => gen(p, "locales/en.json", { out: at("locales/en-XL.json"), force: true })), null);
  fs.writeFileSync(at("app.ttf"), tinyFont());
  assert.equal(code(() => gen(p, "locales/en.json", { font: at("app.ttf"), picks: at("app.ttf"), force: true })), "picks-is-catalog");
});

// Value: protects=every real translation from the longest catalog, whichever option points the output at it; fails_when=realCatalogAt or the --out/--font check goes; why_new=the final-head review overwrote de.json through --locale de, another namespace and the font; seam=pseudo.generate; no_claim=xcstrings, which writes into its own file
test("no output path replaces a real translation or the font, --force or not, through --locale, --out, a symlink or a relative path", () => {
  const p = project({ "locales/en/ui.json": { a: "Play" }, "locales/de/ui.json": { a: "Spielen" }, "locales/fr/ui.json": { a: "Jouer" }, "locales/de/errors.json": { b: "Fehler" } });
  const at = (f) => path.join(p, f);
  const flat = project({ "locales/en.json": { a: "Play" }, "locales/de.json": { a: "Spielen" }, "locales/fr.json": { a: "Jouer" } });
  assert.equal(code(() => gen(flat, "locales/en.json", { locale: "de", force: true })), "output-is-catalog");
  assert.equal(code(() => gen(flat, "locales/en.json", { locale: "de", out: path.join(flat, "locales/de.json"), force: true })), "output-is-catalog");
  assert.equal(code(() => gen(p, "locales/en/ui.json", { out: at("locales/de/errors.json"), force: true })), "output-is-catalog");
  fs.symlinkSync(at("locales"), at("alias"));
  assert.equal(code(() => gen(p, "locales/en/ui.json", { out: at("alias/de/errors.json"), force: true })), "output-is-catalog");
  const cwd = process.cwd();
  try { process.chdir(p); assert.equal(code(() => gen(p, "locales/en/ui.json", { out: "locales/de/errors.json", force: true })), "output-is-catalog"); } finally { process.chdir(cwd); }
  fs.writeFileSync(at("app.ttf"), tinyFont());
  assert.equal(code(() => gen(p, "locales/en/ui.json", { font: at("app.ttf"), out: at("app.ttf"), force: true })), "output-is-catalog");
  // A locale folder behind a symlink to a folder named otherwise, and a case variant of a real catalog's name.
  fs.mkdirSync(at("translations/german"), { recursive: true });
  fs.writeFileSync(at("translations/german/errors.json"), JSON.stringify({ b: "Fehler" }));
  fs.symlinkSync(at("translations/german"), at("locales/it"));
  assert.equal(code(() => gen(p, "locales/en/ui.json", { out: at("locales/it/errors.json"), force: true })), "output-is-catalog");
  // Case variants exist only on a case-insensitive volume (the macOS default); there the file on disk decides.
  if (fs.existsSync(at("locales/DE/errors.json"))) {
    assert.equal(code(() => gen(p, "locales/en/ui.json", { out: at("locales/DE/errors.json"), force: true })), "output-is-catalog");
    assert.equal(code(() => gen(flat, "locales/en.json", { out: path.join(flat, "locales/FR.json"), force: true })), "output-is-catalog");
    const a = project({ "res/values/strings.xml": `<resources><string name="a">Play</string></resources>`, "res/values-de/strings.xml": `<resources><string name="a">Spielen</string></resources>`, "res/values-fr/strings.xml": `<resources><string name="a">Jouer</string></resources>` });
    assert.equal(code(() => gen(a, "res/values/strings.xml", { out: path.join(a, "res/Values-DE/strings.xml"), force: true })), "output-is-catalog");
    fs.mkdirSync(at("build/IT"), { recursive: true });
    fs.writeFileSync(at("build/IT/out.json"), "{}");
    assert.equal(code(() => gen(p, "locales/en/ui.json", { out: at("build/IT/out.json"), force: true })), null);
  }
  // A rerun's own pseudo output and a new file stay writable; so does an existing file with no locale in its place.
  fs.writeFileSync(at("out.json"), "{}");
  assert.equal(code(() => gen(p, "locales/en/ui.json", { out: at("out.json"), force: true })), null);
  pseudo.write(gen(p, "locales/en/ui.json"));
  assert.equal(code(() => gen(p, "locales/en/ui.json", { force: true })), null);
  assert.equal(code(() => gen(p, "locales/en/ui.json", { out: at("out/de.json") })), null);
  assert.equal(JSON.parse(fs.readFileSync(at("locales/de/errors.json"), "utf8")).b, "Fehler");
});

// Value: protects=mixed-case standard locale names (pt-BR, zh-Hans, values-pt-rBR) from the overwrite guard's name test; fails_when=the guard tests a lowercased or language-only name; why_new=Captain check before READY; seam=pseudo.generate; no_claim=uppercase names stored on disk (DE.json), a PR note
for (const [name, files, base, out] of [
  ["<lang>-<REGION>.json", { "locales/en.json": { a: "Play" }, "locales/de.json": { a: "Spielen" }, "locales/pt-BR.json": { a: "Jogar" } }, "locales/en.json", "locales/pt-BR.json"],
  ["<lang>-<Script>.lproj", { "en.lproj/Localizable.strings": `"a" = "Play";\n`, "de.lproj/Localizable.strings": `"a" = "Spielen";\n`, "zh-Hans.lproj/Localizable.strings": `"a" = "玩";\n` }, "en.lproj/Localizable.strings", "zh-Hans.lproj/Localizable.strings"],
  ["values-<lang>-r<REGION>", { "res/values/strings.xml": `<resources><string name="a">Play</string></resources>`, "res/values-de/strings.xml": `<resources><string name="a">Spielen</string></resources>`, "res/values-pt-rBR/strings.xml": `<resources><string name="a">Jogar</string></resources>` }, "res/values/strings.xml", "res/values-pt-rBR/strings.xml"],
]) {
  test(`the overwrite guard refuses an existing ${name} catalog under --force`, () => {
    const p = project(files);
    assert.equal(code(() => gen(p, base, { out: path.join(p, out), force: true })), "output-is-catalog");
  });
}

// Value: protects=real translations and source strings from --picks and from an .xcstrings run's --out, and keeps a rerun in a folder named like a language writable; fails_when=picksGuard skips realCatalogAt, the output check runs only for file layouts, values/ or Base.lproj count as no catalog, or the folder decides before a locale-shaped file name; why_new=final read-only review; seam=pseudo.generate; no_claim=uppercase names stored on disk
test("the overwrite guard covers --picks, .xcstrings outputs and the source folders, and lets a rerun in src/ replace its own output", () => {
  const p = project({ "locales/en/ui.json": { a: "Play" }, "locales/de/ui.json": { a: "Spielen" }, "locales/fr/ui.json": { a: "Jouer" }, "locales/de/common.json": { c: "Gemeinsam" } });
  assert.equal(code(() => gen(p, "locales/en/ui.json", { picks: path.join(p, "locales/de/common.json"), force: true })), "picks-is-catalog");
  const su = (value) => ({ stringUnit: { state: "translated", value } });
  const x = project({ "Loc.xcstrings": { sourceLanguage: "en", version: "1.0", strings: { hi: { localizations: { de: su("Hallo zusammen"), fr: su("Salut") } } } }, "locales/de.json": { hello: "Hallo" } });
  assert.equal(code(() => gen(x, "Loc.xcstrings", { out: path.join(x, "locales/de.json"), force: true })), "output-is-catalog");
  const a = project({ "res/values/strings.xml": `<resources><string name="a">Play</string></resources>`, "res/values-de/strings.xml": `<resources><string name="a">Spielen</string></resources>`, "res/values-fr/strings.xml": `<resources><string name="a">Jouer</string></resources>`, "res/values/other.xml": `<resources><string name="keep">Source text</string></resources>` });
  assert.equal(code(() => gen(a, "res/values/strings.xml", { out: path.join(a, "res/values/other.xml"), force: true })), "output-is-catalog");
  const b = project({ "en.lproj/Localizable.strings": `"a" = "Play";\n`, "de.lproj/Localizable.strings": `"a" = "Spielen";\n`, "fr.lproj/Localizable.strings": `"a" = "Jouer";\n`, "Base.lproj/Main.strings": `"t" = "Title";\n` });
  assert.equal(code(() => gen(b, "en.lproj/Localizable.strings", { out: path.join(b, "Base.lproj/Main.strings"), force: true })), "output-is-catalog");
  const s = project({ "src/en.json": { a: "Play" }, "src/de.json": { a: "Spielen" }, "src/fr.json": { a: "Jouer" } });
  pseudo.write(gen(s, "src/en.json"));
  assert.equal(code(() => gen(s, "src/en.json", { force: true })), null);
});

// ---- TODO-124 ------------------------------------------------------------------------------------

// Value: protects=the --force rerun of the default namespaced or .lproj output whose namespace or table is a language code, and a pseudo-named symlink to a real locale folder stays refused; fails_when=a real file name decides before a pseudo folder, or a pseudo spelling clears every spelling; why_new=TODO-124 F0, the stem-first rule refused nav/id/it; seam=pseudo.generate; no_claim=none beyond protects
test("a --force rerun replaces its own output when the namespace or table is a language code, and a pseudo-named symlink to a real locale is still refused (TODO-124 F0)", () => {
  for (const ns of ["nav", "id", "it"]) {
    const p = project({ [`locales/en/${ns}.json`]: { a: "Play" }, [`locales/de/${ns}.json`]: { a: "Spielen" }, [`locales/fr/${ns}.json`]: { a: "Jouer" } });
    pseudo.write(gen(p, `locales/en/${ns}.json`));
    assert.equal(code(() => gen(p, `locales/en/${ns}.json`, { force: true })), null, ns);
  }
  const s = project({ "en.lproj/it.strings": `"a" = "Play";\n`, "de.lproj/it.strings": `"a" = "Spielen";\n`, "fr.lproj/it.strings": `"a" = "Jouer";\n` });
  pseudo.write(gen(s, "en.lproj/it.strings"));
  assert.equal(code(() => gen(s, "en.lproj/it.strings", { force: true })), null);
  const q = project({ "locales/en/nav.json": { a: "Play" }, "locales/de/nav.json": { a: "Spielen" }, "locales/fr/nav.json": { a: "Jouer" } });
  fs.symlinkSync(path.join(q, "locales/de"), path.join(q, "locales/en-XL"));
  assert.equal(code(() => gen(q, "locales/en/nav.json", { force: true })), "output-is-catalog");
  assert.equal(JSON.parse(fs.readFileSync(path.join(q, "locales/de/nav.json"), "utf8")).a, "Spielen");
  // Under a pseudo folder, a file named for a real locale is the rerun's own only when the base has that namespace.
  const r = project({ "locales/en/ui.json": { a: "Play" }, "locales/de/ui.json": { a: "Spielen" }, "locales/fr/ui.json": { a: "Jouer" }, "locales/en-XL/de.json": { a: "Deutsch" } });
  assert.equal(code(() => gen(r, "locales/en/ui.json", { out: path.join(r, "locales/en-XL/de.json"), force: true })), "output-is-catalog");
  assert.equal(JSON.parse(fs.readFileSync(path.join(r, "locales/en-XL/de.json"), "utf8")).a, "Deutsch");
  const f = project({ "locales/en.json": { a: "Play" }, "locales/de.json": { a: "Spielen" }, "locales/fr.json": { a: "Jouer" }, "locales/en-XL/de.json": { a: "Deutsch" } });
  assert.equal(code(() => gen(f, "locales/en.json", { out: path.join(f, "locales/en-XL/de.json"), force: true })), "output-is-catalog");
  const n = project({ "locales/en/de.json": { a: "Play" }, "locales/de/de.json": { a: "Spielen" }, "locales/fr/de.json": { a: "Jouer" } });
  pseudo.write(gen(n, "locales/en/de.json"));
  assert.equal(code(() => gen(n, "locales/en/de.json", { force: true })), null);
});

// Value: protects=no blank label in a cross-script longest catalog, in the main value or any plural form; fails_when=an empty or whitespace translation competes; why_new=TODO-124 F1, a silent false pass; seam=pseudo.generate; no_claim=none beyond protects
test("an empty or blank translation never wins: the key keeps the base text and counts as untranslated (TODO-124 F1)", () => {
  const p = project({
    "locales/en.json": { a: "Save", b: "Open", n_one: "File", n_other: "Files" },
    "locales/ru.json": { a: "", b: "Открыть", n_one: "", n_few: "Файла", n_many: "Файлов очень много", n_other: "Файла" },
    "locales/uk.json": { a: "  ", b: "Відкрити", n_one: "Файл", n_few: "Файли", n_many: "Файлів", n_other: "Файлу" },
  });
  const r = gen(p, "locales/en.json", { script: "cyrillic" });
  const out = JSON.parse(text(r));
  assert.equal(out.a, "Save");
  assert.equal(r.stats.picks.a.locale, "en");
  assert.equal(r.stats.no_translation, 1);
  for (const k of ["n_one", "n_few", "n_many", "n_other"]) assert.match(out[k], /\S/, k);
  assert.equal(out.n_one, "Файл");
});

// Value: protects=unnumbered printf placeholders keep their argument size; fails_when=the length modifier is dropped; why_new=TODO-124 F3 reverses TODO-122's %ld == %d assertion (D2); seam=none; no_claim=none beyond protects
test("unnumbered printf placeholders compare by argument size (TODO-124 F3)", () => {
  const e = { fmt: "strings", formatted: true };
  const sig = (s) => longest.signature(s, e);
  assert.notDeepEqual(sig("%lld left"), sig("noch %d"));
  assert.notDeepEqual(sig("%ld left"), sig("noch %lld")); // long is 32-bit on watchOS arm64_32
  assert.deepEqual(sig("%zd"), sig("%ld"));
  assert.deepEqual(sig("%qd"), sig("%lld"));
  assert.deepEqual(sig("%jd"), sig("%lld"));
  assert.notDeepEqual(sig("%hd"), sig("%d"));
  assert.deepEqual(sig("%5.2f"), sig("%lf"));
  assert.notDeepEqual(sig("%Lf"), sig("%f"));
  assert.notDeepEqual(sig("%.*f km"), sig("%.1f km")); // `*` reads an int argument first
  assert.deepEqual(sig("%.*f km"), sig("%.*f Kilometer"));
  const p = project({ "en.lproj/L.strings": `"n" = "%lld files";\n`, "de.lproj/L.strings": `"n" = "%d Dateien insgesamt";\n`, "fr.lproj/L.strings": `"n" = "%lld fichiers";\n` });
  const r = gen(p, "en.lproj/L.strings");
  assert.equal(r.stats.picks.n.locale, "fr");
  assert.deepEqual(r.stats.skipped, { "placeholder-mismatch": 1 });
});

// Value: protects=.xcstrings device variations and substitutions from carrying a placeholder the base lacks; fails_when=only the main value is checked; why_new=TODO-124 F4; seam=pseudo.generate; no_claim=none beyond protects
test(".xcstrings device variations and substitutions are placeholder-checked (TODO-124 F4)", () => {
  const su = (value) => ({ stringUnit: { state: "translated", value } });
  const sub = (one, other) => ({ substitutions: { files: { argNum: 1, formatSpecifier: "lld", variations: { plural: { one: su(one), other: su(other) } } } } });
  const p = project({ "L.xcstrings": { sourceLanguage: "en", version: "1.0", strings: {
    hi: { localizations: { en: su("Hi"), de: { variations: { device: { iphone: su("Hallo"), mac: su("Hallo %@ zusammen, willkommen") } } }, fr: su("Salut") } },
    "%#@files@": { localizations: {
      en: { ...su("%#@files@"), ...sub("%lld file", "%lld files") },
      de: { ...su("%#@files@"), ...sub("%lld Datei", "%lld Dateien und %@ weitere") },
      fr: { ...su("%#@files@"), ...sub("%lld fichier", "%lld fichiers") },
    } },
  } } });
  const r = gen(p, "L.xcstrings", { out: path.join(p, "Out.xcstrings") });
  assert.equal(r.stats.picks.hi.locale, "fr");
  assert.equal(r.stats.picks["%#@files@"].locale, "fr");
  assert.deepEqual(r.stats.skipped, { "placeholder-mismatch": 2 });
});

// Value: protects=another String Catalog from an .xcstrings run's --out --force, while a rerun replaces its own copy; fails_when=the output check skips .xcstrings content; why_new=TODO-124 F5; seam=pseudo.generate; no_claim=none beyond protects
test("an .xcstrings --out replaces only an exact copy of its input, never another String Catalog (TODO-124 F5)", () => {
  const su = (value) => ({ stringUnit: { state: "translated", value } });
  const p = project({
    "L.xcstrings": { sourceLanguage: "en", version: "1.0", strings: { hi: { localizations: { de: su("Hallo zusammen"), fr: su("Salut") } } } },
    "Other.xcstrings": { sourceLanguage: "en", version: "1.0", strings: { hi: { localizations: { de: su("Hallo"), it: su("Ciao") } } } },
  });
  const at = (f) => path.join(p, f);
  assert.equal(code(() => gen(p, "L.xcstrings", { out: at("Other.xcstrings"), force: true })), "output-is-catalog");
  assert.equal(JSON.parse(fs.readFileSync(at("Other.xcstrings"), "utf8")).strings.hi.localizations.it.stringUnit.value, "Ciao");
  pseudo.write(gen(p, "L.xcstrings", { out: at("Copy.xcstrings") }));
  assert.equal(code(() => gen(p, "L.xcstrings", { out: at("Copy.xcstrings"), force: true })), null);
  // A key with no localizations yet (source text only) still makes an exact copy; a file that is no JSON is refused.
  const q = project({ "L.xcstrings": { sourceLanguage: "en", version: "1.0", strings: { hi: { localizations: { de: su("Hallo zusammen"), fr: su("Salut") } }, "New text": {} } } });
  pseudo.write(gen(q, "L.xcstrings", { out: path.join(q, "Copy.xcstrings") }));
  assert.equal(code(() => gen(q, "L.xcstrings", { out: path.join(q, "Copy.xcstrings"), force: true })), null);
  fs.writeFileSync(path.join(q, "Bad.xcstrings"), "{");
  assert.equal(code(() => gen(q, "L.xcstrings", { out: path.join(q, "Bad.xcstrings"), force: true })), "output-is-catalog");
  assert.equal(fs.readFileSync(path.join(q, "Bad.xcstrings"), "utf8"), "{");
});

// Value: protects=Android translations in qualified folders (values-de-land, values-b+sr+Latn-night) and the source strings in values-land; fails_when=the guard reads folders with the strict candidate parser only; why_new=TODO-124 F6; seam=pseudo.generate; no_claim=no emulator run
test("the overwrite guard reads Android folders with extra qualifiers (TODO-124 F6)", () => {
  const xml = (s) => `<resources><string name="a">${s}</string></resources>`;
  const a = project({ "res/values/strings.xml": xml("Play"), "res/values-de/strings.xml": xml("Spielen"), "res/values-fr/strings.xml": xml("Jouer"), "res/values-de-land/strings.xml": xml("Spielen quer"), "res/values-b+sr+Latn-night/strings.xml": xml("Igraj"), "res/values-land/strings.xml": xml("Play wide") });
  for (const f of ["res/values-de-land/strings.xml", "res/values-b+sr+Latn-night/strings.xml", "res/values-land/strings.xml"]) {
    assert.equal(code(() => gen(a, "res/values/strings.xml", { out: path.join(a, f), force: true })), "output-is-catalog", f);
  }
  assert.deepEqual(gen(a, "res/values/strings.xml", { out: path.join(a, "out/strings.xml") }).stats.locales, ["de", "fr"]);
});

// Value: protects=catalogs whose names are stored uppercase (DE.json, DE.lproj) and an uppercase spelling of a symlinked locale folder; fails_when=the guard tests names case-sensitively or only the symlink target; why_new=TODO-124 F7; seam=pseudo.generate; no_claim=case-sensitive volumes, where the names do not collide
test("the overwrite guard reads names stored uppercase and an uppercase spelling of a symlinked locale folder (TODO-124 F7)", (t) => {
  const p = project({ "locales/en.json": { a: "Play" }, "locales/DE.json": { a: "Spielen" }, "locales/fr.json": { a: "Jouer" } });
  if (!fs.existsSync(path.join(p, "locales/EN.json"))) { t.skip("case-sensitive volume"); return; }
  assert.equal(code(() => gen(p, "locales/en.json", { out: path.join(p, "locales/DE.json"), force: true })), "output-is-catalog");
  const s = project({ "en.lproj/L.strings": `"a" = "Play";\n`, "DE.lproj/L.strings": `"a" = "Spielen";\n`, "fr.lproj/L.strings": `"a" = "Jouer";\n` });
  assert.equal(code(() => gen(s, "en.lproj/L.strings", { out: path.join(s, "DE.lproj/L.strings"), force: true })), "output-is-catalog");
  const n = project({ "locales/en/ui.json": { a: "Play" }, "locales/fr/ui.json": { a: "Jouer" }, "translations/german/ui.json": { a: "Spielen" } });
  fs.symlinkSync(path.join(n, "translations/german"), path.join(n, "locales/de"));
  assert.equal(code(() => gen(n, "locales/en/ui.json", { out: path.join(n, "locales/DE/ui.json"), force: true })), "output-is-catalog");
  assert.equal(JSON.parse(fs.readFileSync(path.join(n, "translations/german/ui.json"), "utf8")).a, "Spielen");
});

// Value: protects=a --picks --force rerun in a folder named like a language (src/), and a real catalog shaped like a picks file; fails_when=the folder rule alone decides, or the picks shape alone clears it; why_new=TODO-124 F8; seam=pseudo.generate; no_claim=none beyond protects
test("a --picks rerun replaces its own picks file in src/, never a catalog that only looks like one (TODO-124 F8)", () => {
  const p = project({ "src/en.json": { a: "Play" }, "src/de.json": { a: "Spielen" }, "src/fr.json": { a: "Jouer" } });
  const picks = path.join(p, "src/picks.json");
  pseudo.write(gen(p, "src/en.json", { picks }));
  assert.equal(code(() => gen(p, "src/en.json", { picks, force: true })), null);
  const q = project({ "locales/en/ui.json": { a: "Play" }, "locales/de/ui.json": { a: "Spielen" }, "locales/fr/ui.json": { a: "Jouer" }, "locales/de/meta.json": { catalog: "Katalog", output: "Ausgabe", locale: "en-XL", picks: { a: "Auswahl" } } });
  assert.equal(code(() => gen(q, "locales/en/ui.json", { picks: path.join(q, "locales/de/meta.json"), force: true })), "picks-is-catalog");
});

// Value: protects=catalogs whose text sits inside ICU messages from a script-share refusal; fails_when=scriptShares skips ICU branches; why_new=TODO-124 F9; seam=pseudo.generate; no_claim=none beyond protects
test("an ICU-only catalog gets its script from the branch text (TODO-124 F9)", () => {
  const p = project({
    "locales/en.json": { n: "{count, plural, one {# file} other {# files}}" },
    "locales/de.json": { n: "{count, plural, one {# Datei} other {# Dateien insgesamt}}" },
    "locales/fr.json": { n: "{count, plural, one {# fichier} other {# fichiers}}" },
  });
  const r = gen(p, "locales/en.json");
  assert.equal(r.stats.picks.n.locale, "de");
});

// Value: protects=an .xcstrings substitution's argument, type, every plural form and markup from a translation that differs; fails_when=only the substitution's head text is compared; why_new=TODO-124 review pass 1 (adversarial); seam=pseudo.generate; no_claim=none beyond protects
test(".xcstrings substitutions are compared by argument, type, every form and markup (TODO-124 review)", () => {
  const su = (value) => ({ stringUnit: { state: "translated", value } });
  const sub = (one, other, o = {}) => ({ substitutions: { [o.name ?? "files"]: { argNum: o.argNum ?? 1, formatSpecifier: o.spec ?? "lld", variations: { plural: { one: su(one), other: su(other) } } } } });
  const key = (de) => ({ localizations: {
    en: { ...su("%#@files@"), ...sub("%lld file", "%lld <b>files</b>") },
    de: { ...su("%#@files@"), ...de },
    fr: { ...su("%#@files@"), ...sub("%lld fichier", "%lld <b>fichiers</b>") },
  } });
  const strings = {
    one: key(sub("%lld Datei %@", "%lld <b>Dateien insgesamt</b>")),
    spec: key(sub("%lld Datei", "%lld <b>Dateien insgesamt</b>", { spec: "@" })),
    arg: key(sub("%lld Datei", "%lld <b>Dateien insgesamt</b>", { argNum: 2 })),
    tag: key(sub("%lld Datei", "%lld Dateien insgesamt und mehr")),
    extra: key({ ...sub("%lld Datei", "%lld <b>Dateien insgesamt</b>"), substitutions: { ...sub("%lld Datei", "%lld <b>Dateien insgesamt</b>").substitutions, more: { argNum: 2, formatSpecifier: "@", variations: { plural: { other: su("%@") } } } } }),
  };
  for (const k of Object.keys(strings)) strings[k] = { ...strings[k] };
  const p = project({ "L.xcstrings": { sourceLanguage: "en", version: "1.0", strings: Object.fromEntries(Object.entries(strings).map(([k, v]) => [`${k} %#@files@`, v])) } });
  const r = gen(p, "L.xcstrings", { out: path.join(p, "Out.xcstrings") });
  for (const k of Object.keys(strings)) assert.equal(r.stats.picks[`${k} %#@files@`].locale, "fr", k);
});

// Value: protects=en-XL from an unresolved %#@name@ and a crash-prone %.1f where the base has %.*f, and an .xcstrings copy's own rerun in src/ or named Mac.xcstrings; fails_when=a missing substitution or a * width passes, or the layout rule judges an .xcstrings output; why_new=TODO-124 review pass 3 (Codex, red team, specialist); seam=pseudo.generate; no_claim=none beyond protects
test("a dropped substitution and a * width are mismatches; an .xcstrings copy's rerun is judged by its content only (TODO-124 review pass 3)", () => {
  const su = (value) => ({ stringUnit: { state: "translated", value } });
  const sub = (one, other) => ({ substitutions: { files: { argNum: 1, formatSpecifier: "lld", variations: { plural: { one: su(one), other: su(other) } } } } });
  const p = project({ "L.xcstrings": { sourceLanguage: "en", version: "1.0", strings: { "%#@files@": { localizations: {
    en: { ...su("%#@files@"), ...sub("%lld file", "%lld files") },
    de: su("%#@files@ und noch viel mehr Text"),
    fr: { ...su("%#@files@"), ...sub("%lld fichier", "%lld fichiers") },
  } } } } });
  assert.equal(gen(p, "L.xcstrings", { out: path.join(p, "Out.xcstrings") }).stats.picks["%#@files@"].locale, "fr");
  for (const out of ["src/Copy.xcstrings", "Mac.xcstrings"]) {
    pseudo.write(gen(p, "L.xcstrings", { out: path.join(p, out) }));
    assert.equal(code(() => gen(p, "L.xcstrings", { out: path.join(p, out), force: true })), null, out);
  }
  // A copy that holds a real locale's translations is never replaced, even when that locale is the output (pass 4).
  const de = JSON.parse(fs.readFileSync(path.join(p, "L.xcstrings"), "utf8"));
  de.strings["%#@files@"].localizations.it = { ...su("%#@files@"), ...sub("%lld file italiano", "%lld file italiani") };
  fs.writeFileSync(path.join(p, "it.xcstrings"), JSON.stringify(de));
  assert.equal(code(() => gen(p, "L.xcstrings", { locale: "it", out: path.join(p, "it.xcstrings"), force: true })), "output-is-catalog");
  const s = project({ "en.lproj/L.strings": `"k" = "%.*f km from %@";\n`, "de.lproj/L.strings": `"k" = "%.1f Kilometer entfernt von %@";\n`, "fr.lproj/L.strings": `"k" = "%.*f kilomètres de %@";\n` });
  assert.equal(gen(s, "en.lproj/L.strings").stats.picks.k.locale, "fr");
});

// Value: protects=a non-translation JSON beside the base (bak.json, new.json) from winning picks, while partial translations and en-GB stay; fails_when=every locale-named sibling is a candidate; why_new=TODO-125 F11; seam=pseudo.generate; no_claim=none beyond protects
test("a sibling that is an untranslated copy or holds other keys is excluded and named; --locales reads it anyway (TODO-125 F11)", () => {
  const en = Object.fromEntries("abcdefghij".split("").map((k) => [k, `Item ${k}`]));
  const p = project({
    "locales/en.json": { ...en, a: "Play" },
    "locales/de.json": { ...Object.fromEntries(Object.keys(en).map((k) => [k, `Eintrag ${k}`])), a: "Spielen" },
    "locales/bak.json": { ...en, a: "Play the whole game now" }, // an old English copy: 9 of 10 values are en's
    "locales/new.json": { theme: "dark", lang: "en", a: "Play the newest version" }, // app config
    "locales/fr.json": { a: "Jouer" }, // partly translated
    "locales/en-GB.json": { ...en, a: "Play" },
  });
  const r = gen(p, "locales/en.json");
  const ex = Object.fromEntries(r.stats.excluded.map((x) => [x.locale, x.reason]));
  assert.deepEqual(ex, { bak: "copy", new: "keys" });
  assert.deepEqual(r.stats.locales.sort(), ["de", "en-GB", "fr"]);
  assert.equal(JSON.parse(text(r)).a, "Spielen");
  const w = r.warnings.find((x) => x.code === "locales-excluded");
  assert.match(w.message, /bak.*new|new.*bak/);
  assert.match(w.hint, /--locales /);
  assert.deepEqual(gen(p, "locales/en.json", { locales: "bak,de" }).stats.locales, ["bak", "de"]);
  const q = project({ "locales/en.json": en, "locales/bak.json": en });
  const e = (() => { try { gen(q, "locales/en.json"); } catch (x) { return x; } })();
  assert.equal(e.code, "no-candidate-locales");
  assert.match(e.message, /bak \(an untranslated copy of en\)/);
});

// Value: protects=a translation whose zero form is intentionally empty; fails_when=any blank form drops the candidate; why_new=TODO-125 F25 (D5, D13); seam=pseudo.generate; no_claim=none beyond protects
test("an intentionally blank zero form keeps the candidate and stays blank; another blank form still drops it (TODO-125 F25)", () => {
  const p = project({
    "locales/en.json": { n_zero: "No files", n_one: "File", n_other: "Files" },
    "locales/de.json": { n_zero: "", n_one: "Datei", n_other: "Dateien insgesamt" },
    "locales/fr.json": { n_zero: "Aucun", n_one: "", n_other: "Fichiers en tout et pour tout" },
  });
  const r = gen(p, "locales/en.json");
  const out = JSON.parse(text(r));
  assert.equal(r.stats.picks.n.locale, "de");
  assert.equal(out.n_zero, "");
  assert.equal(out.n_other, "Dateien insgesamt");
});

// Value: protects=a %.*f value from a form or translation that drops or splits its precision argument; fails_when=`*` adds a separate ordered entry; why_new=TODO-125 F26 (D4); seam=longest.signature; no_claim=none beyond protects
test("a printf placeholder with a * argument is one unit: a form may drop it whole, never split it (TODO-125 F26)", () => {
  const e = { fmt: "strings", formatted: true };
  const sig = (s) => longest.signature(s, e);
  assert.notDeepEqual(sig("%.*f km").ordered, sig("%d %f km").ordered);
  const p = project({
    "locales/en.json": { d_one: "%.*f km", d_other: "%.*f km" },
    "locales/de.json": { d_one: "%d Kilometer weit entfernt", d_other: "%.*f Kilometer" },
    "locales/fr.json": { d_one: "un kilomètre", d_other: "%.*f km" },
    "locales/it.json": { d_one: "%d %f chilometri in tutto e per tutto", d_other: "%d %f chilometri in tutto e per tutto" },
  });
  const r = gen(p, "locales/en.json");
  assert.equal(r.stats.picks.d.locale, "fr");
  assert.deepEqual(r.stats.skipped, { "placeholder-mismatch": 2 });
});

// Value: protects=comments, item attributes and reference items inside an Android <plurals> in the generated catalog; fails_when=the plurals body is rebuilt from scratch; why_new=TODO-125 F13 (D15); seam=pseudo.generate; no_claim=no emulator run
test("an Android <plurals> keeps its comments and item attributes; items are edited in place (TODO-125 F13)", () => {
  const p = project({
    "src/main/res/values/strings.xml": `<resources xmlns:tools="http://schemas.android.com/tools">\n    <plurals name="n" tools:ignore="MissingQuantity">\n        <!-- shown in the inbox -->\n        <item quantity="one" tools:ignore="Typos">%d file</item>\n        <item quantity="other">@string/files</item>\n    </plurals>\n    <string name="files">files</string>\n</resources>\n`,
    "src/main/res/values-de/strings.xml": `<resources>\n    <plurals name="n">\n        <item quantity="one">%d Datei</item>\n        <item quantity="other">%d Dateien im Posteingang</item>\n    </plurals>\n    <string name="files">Dateien</string>\n</resources>\n`,
    "src/main/res/values-fr/strings.xml": `<resources>\n    <plurals name="n">\n        <item quantity="one">%d fichier</item>\n        <item quantity="many">%d de fichiers</item>\n        <item quantity="other">%d fichiers</item>\n    </plurals>\n    <string name="files">fichiers</string>\n</resources>\n`,
  });
  const out = text(gen(p, "src/main/res/values/strings.xml"));
  assert.match(out, /<!-- shown in the inbox -->/);
  assert.match(out, /<plurals name="n" tools:ignore="MissingQuantity">/);
  assert.match(out, /<item quantity="one" tools:ignore="Typos">%d Datei<\/item>/);
  assert.match(out, /<item quantity="other">%d Dateien im Posteingang<\/item>/);
  assert.doesNotMatch(out, /@string\/files<\/item>/);
  assert.equal((out.match(/<item /g) || []).length, 2);
  // A category the output locale needs and the base lacks is added after the last item, at its indent.
  const q = project({
    "src/main/res/values/strings.xml": `<resources>\n    <plurals name="n">\n        <item quantity="other">%d files</item>\n    </plurals>\n</resources>\n`,
    "src/main/res/values-de/strings.xml": `<resources>\n    <plurals name="n">\n        <item quantity="one">%d Datei</item>\n        <item quantity="other">%d Dateien insgesamt</item>\n    </plurals>\n</resources>\n`,
  });
  assert.match(text(gen(q, "src/main/res/values/strings.xml")), /<item quantity="other">%d Dateien insgesamt<\/item>\n {8}<item quantity="one">%d Datei<\/item>\n {4}<\/plurals>/);
});

// Value: protects=an in-place .xcstrings rerun from keeping an old pseudo value once its translation is gone; fails_when=an unchosen key keeps its -XL localization; why_new=TODO-125 F14 (D6, D14, D18): a rerun re-picks every translatable key, a shouldTranslate:false key keeps its localization; seam=pseudo.generate; no_claim=none beyond protects
test("an in-place .xcstrings rerun re-picks a key whose translation was removed and leaves shouldTranslate:false keys alone (TODO-125 F14)", () => {
  const su = (value) => ({ stringUnit: { state: "translated", value } });
  const p = project({ "L.xcstrings": { sourceLanguage: "en", version: "1.0", strings: {
    bye: { localizations: { de: su("Auf Wiedersehen allerseits"), fr: su("Au revoir") } },
    fixed: { shouldTranslate: false, localizations: { "en-XL": su("Kept as it is") } },
  } } });
  const f = path.join(p, "L.xcstrings");
  pseudo.write(gen(p, "L.xcstrings", { inPlace: true }));
  const c = JSON.parse(fs.readFileSync(f, "utf8"));
  assert.equal(c.strings.bye.localizations["en-XL"].stringUnit.value, "Auf Wiedersehen allerseits");
  delete c.strings.bye.localizations.de;
  fs.writeFileSync(f, JSON.stringify(c));
  pseudo.write(gen(p, "L.xcstrings", { inPlace: true, force: true }));
  const d = JSON.parse(fs.readFileSync(f, "utf8"));
  assert.equal(d.strings.bye.localizations["en-XL"].stringUnit.value, "Au revoir");
  assert.equal(d.strings.fixed.localizations["en-XL"].stringUnit.value, "Kept as it is");
});

// Value: protects=the agent-facing refusal for a folder given as --out; fails_when=the write fails with EISDIR and a permissions hint; why_new=TODO-125 F21 (D1, D11); seam=pseudo.generate; no_claim=none beyond protects
test("a folder given as --out is refused before any work, with the file path to pass instead (TODO-125 F21)", () => {
  const p = project({ "locales/en.json": { a: "Play" }, "locales/de.json": { a: "Spielen" }, "locales/fr.json": { a: "Jouer" }, "out dir/.keep": "" });
  const dir = path.join(p, "out dir");
  for (const [variant, name] of [["longest", "en-XL.json"], ["accent", "en-XA.json"]]) {
    const e = (() => { try { pseudo.generate({ file: path.join(p, "locales/en.json"), variant, out: dir, force: true }); } catch (x) { return x; } })();
    assert.equal(e.code, "output-write-failed", variant);
    assert.match(e.message, /is a folder/);
    assert.doesNotMatch(e.message, /EISDIR/);
    assert.ok(e.hint.includes(`--out '${path.join(dir, name)}'`), e.hint);
  }
});

// Value: protects=a rerun into its own output named like a language (Nav.json) while a real catalog by that name stays protected; fails_when=ownership is judged by the file name alone; why_new=TODO-125 F23 (D12, D19); seam=pseudo.generate; no_claim=case-sensitive volume not run
test("a --force rerun replaces its own longest output named like a language; a real catalog by that name is still refused (TODO-125 F23)", () => {
  const p = project({ "locales/en.json": { a: "Play", b: "Quit" }, "locales/de.json": { a: "Spielen", b: "Beenden" }, "locales/fr.json": { a: "Jouer", b: "Quitter" } });
  const at = (f) => path.join(p, f);
  for (const f of ["Nav.json", "New.json", "Car.json", "build/it.json"]) {
    pseudo.write(gen(p, "locales/en.json", { out: at(f) }));
    assert.equal(code(() => gen(p, "locales/en.json", { out: at(f), force: true })), null, f);
  }
  fs.writeFileSync(at("nav.json"), JSON.stringify({ a: "Táá'ígíí", b: "Ádaah" }));
  assert.equal(code(() => gen(p, "locales/en.json", { out: at("nav.json"), force: true })), "output-is-catalog");
  assert.equal(code(() => gen(p, "locales/en.json", { out: at("locales/de.json"), force: true })), "output-is-catalog");
});

// Value: protects=a clear way out of the String Catalog copy refusals; fails_when=the message hides which strings differ or the hint deletes first; why_new=TODO-125 F19, F20 (D7, D11, D16); seam=pseudo.generate; no_claim=none beyond protects
test("a String Catalog copy refusal names the differing keys or the real locale, and the hint never deletes first (TODO-125 F19, F20)", () => {
  const su = (value) => ({ stringUnit: { state: "translated", value } });
  const cat = (extra) => ({ sourceLanguage: "en", version: "1.0", strings: { hi: { localizations: { de: su("Hallo zusammen"), fr: su("Salut") } }, ...extra } });
  const p = project({ "L.xcstrings": cat({}) });
  const out = path.join(p, "Copy.xcstrings");
  pseudo.write(gen(p, "L.xcstrings", { out }));
  fs.writeFileSync(path.join(p, "L.xcstrings"), JSON.stringify(cat({ bye: { localizations: { de: su("Tschüss") } }, play: { localizations: { fr: su("Jouer") } } })));
  const e = (() => { try { gen(p, "L.xcstrings", { out, force: true }); } catch (x) { return x; } })();
  assert.equal(e.code, "output-is-catalog");
  assert.match(e.message, /2 strings differ.*bye.*play/);
  assert.match(e.hint, /^catscan pseudo \S+ --variant longest --in-place/);
  assert.doesNotMatch(e.hint, /^rm /);
  // A real output locale (--locale it) in the copy is a translation, never this run's own (TODO-124 D14).
  const q = project({ "L.xcstrings": cat({}) });
  const o2 = path.join(q, "It.xcstrings");
  pseudo.write(gen(q, "L.xcstrings", { out: o2, locale: "it" }));
  const f = (() => { try { gen(q, "L.xcstrings", { out: o2, force: true, locale: "it" }); } catch (x) { return x; } })();
  assert.equal(f?.code, "output-is-catalog");
  assert.match(f.message, /holds it localizations, and a rerun never replaces a real locale.s/);
});

// Value: protects=every item of an Android <plurals>: a self-closing item, a `</item >` close and a commented-out item; fails_when=only items with content are seen, or the close is found by its exact spelling; why_new=TODO-125 review pass 1; seam=pseudo.generate; no_claim=no aapt2 run
test("Android <plurals> items are found however they are written: self-closing, `</item >`, commented out (TODO-125 review pass 1)", () => {
  const xml = (items) => `<resources>\n    <plurals name="n">\n${items}\n    </plurals>\n</resources>\n`;
  const de = xml(`        <item quantity="one">%d Datei</item>\n        <item quantity="other">%d Dateien insgesamt</item>`);
  const p = project({
    "src/main/res/values/strings.xml": xml(`        <item quantity="zero">no files</item >\n        <item quantity="one">%d file</item>\n        <item quantity="other">%d files</item>`),
    "src/main/res/values-de/strings.xml": de,
  });
  const a = text(gen(p, "src/main/res/values/strings.xml"));
  assert.doesNotMatch(a, /quantity="zero"/);
  assert.match(a, /<item quantity="one">%d Datei<\/item>\n {8}<item quantity="other">%d Dateien insgesamt<\/item>\n {4}<\/plurals>/);
  const q = project({ "src/main/res/values/strings.xml": xml(`        <item quantity="zero"/>\n        <item quantity="one">%d file</item>\n        <item quantity="other">%d files</item>`), "src/main/res/values-de/strings.xml": de });
  assert.doesNotMatch(text(gen(q, "src/main/res/values/strings.xml")), /quantity="zero"/);
  const lv = text(gen(q, "src/main/res/values/strings.xml", { locale: "lv-XL" }));
  assert.equal((lv.match(/quantity="zero"/g) || []).length, 1, lv);
  assert.match(lv, /<item quantity="zero">[^<]+<\/item>/);
  const c = project({
    "src/main/res/values/strings.xml": xml(`        <item quantity="one">%d file</item>\n        <item quantity="other">%d files</item>\n        <!-- <item quantity="few">old</item> -->`),
    "src/main/res/values-pl/strings.xml": xml(`        <item quantity="one">%d plik</item>\n        <item quantity="few">%d pliki</item>\n        <item quantity="many">%d plików razem</item>\n        <item quantity="other">%d pliku</item>`),
  });
  const pl = text(gen(c, "src/main/res/values/strings.xml", { locale: "pl-XL" }));
  assert.match(pl.replace(/<!--[^]*?-->/g, ""), /quantity="few">%d pliki</); // outside the comment
  assert.equal((pl.match(/quantity="few"/g) || []).length, 2); // the commented-out one and the real one
});

// Value: protects=a small real translation and a real catalog outside the siblings from the F11 and F23 rules; fails_when=the copy rule counts a handful of shared words or the content check ignores the folder or the file's own locale; why_new=TODO-125 review pass 1; seam=pseudo.generate; no_claim=none beyond protects
test("a small translation sharing most words stays a candidate; a real catalog in a locale folder or a copy of its own locale is never replaced (TODO-125 review pass 1)", () => {
  const p = project({ "locales/en.json": { ok: "OK", app: "Catscan", go: "Go" }, "locales/de.json": { ok: "OK", app: "Catscan", go: "Los geht's" } });
  assert.deepEqual(gen(p, "locales/en.json").stats.locales, ["de"]);
  const q = project({
    "src/locales/en.json": { a: "Play", b: "Quit" }, "src/locales/de.json": { a: "Spielen", b: "Beenden" }, "src/locales/fr.json": { a: "Jouer", b: "Quitter" },
    "public/locales/de.json": { a: "Spielen", b: "Beenden" }, "other/de/ui.json": { a: "Spielen", b: "Quitter" },
  });
  const at = (f) => path.join(q, f);
  assert.equal(code(() => gen(q, "src/locales/en.json", { out: at("public/locales/de.json"), force: true })), "output-is-catalog");
  assert.equal(code(() => gen(q, "src/locales/en.json", { out: at("other/de/ui.json"), force: true })), "output-is-catalog");
});

// Value: protects=an .xcstrings translation with an intentionally empty zero form, and one with an empty one form dropped; fails_when=nonZero() walks zero forms or skips the others; why_new=TODO-125 coverage audit (the F25 test is JSON only); seam=pseudo.generate; no_claim=Xcode rendering
test("an .xcstrings blank zero form keeps the translation; a blank one form drops it (TODO-125 F25)", () => {
  const su = (value) => ({ stringUnit: { state: "translated", value } });
  const pl = (forms) => ({ variations: { plural: Object.fromEntries(Object.entries(forms).map(([k, v]) => [k, su(v)])) } });
  const p = project({ "L.xcstrings": { sourceLanguage: "en", version: "1.0", strings: { "%lld files": { localizations: {
    en: pl({ one: "%lld file", other: "%lld files" }),
    de: pl({ zero: "", one: "%lld Datei", other: "%lld Dateien insgesamt" }),
    fr: pl({ zero: "aucun", one: "", other: "%lld fichiers en tout et pour tout" }),
  } } } } });
  assert.equal(gen(p, "L.xcstrings", { out: path.join(p, "Out.xcstrings") }).stats.picks["%lld files"].locale, "de");
});

// Value: protects=the Android item scan and the --out content check against the review pass 2 cases; fails_when=a comment or a quoted `>` breaks the item scan, a src/ rerun is refused, or a project locale's name or folder is judged by content; why_new=TODO-125 review pass 2; seam=pseudo.generate; no_claim=no aapt2 run
test("a comment holding <item> or a quoted > hides no item; a rerun into src/ works; a project locale's own name is never replaced (TODO-125 review pass 2)", () => {
  const xml = (items) => `<resources xmlns:tools="http://schemas.android.com/tools">\n    <plurals name="n">\n${items}\n    </plurals>\n</resources>\n`;
  const p = project({
    "src/main/res/values/strings.xml": xml(`        <!-- one <item> per quantity -->\n        <item quantity="one" tools:comment="a > b">%d file</item>\n        <item quantity="other">%d files</item>`),
    "src/main/res/values-de/strings.xml": xml(`        <item quantity="one">%d Datei</item>\n        <item quantity="other">%d Dateien insgesamt</item>`),
  });
  const a = text(gen(p, "src/main/res/values/strings.xml"));
  assert.equal((a.match(/quantity="one"/g) || []).length, 1, a);
  assert.match(a, /<item quantity="one" tools:comment="a > b">%d Datei<\/item>/);
  assert.match(a, /<!-- one <item> per quantity -->/);
  const q = project({ "src/locales/en.json": { a: "Play", b: "Quit" }, "src/locales/de.json": { a: "Spielen", b: "Beenden" }, "src/locales/fr.json": { a: "Jouer", b: "Quitter" } });
  const at = (f) => path.join(q, f);
  for (const f of ["src/longest.json", "src/Nav.json"]) {
    pseudo.write(gen(q, "src/locales/en.json", { out: at(f) }));
    assert.equal(code(() => gen(q, "src/locales/en.json", { out: at(f), force: true })), null, f);
  }
  fs.mkdirSync(at("public"));
  fs.writeFileSync(at("public/en.json"), JSON.stringify({ a: "Play", b: "Quit" }));
  fs.writeFileSync(at("public/de.json"), JSON.stringify({ a: "Spielen", b: "Quit" }));
  for (const f of ["public/en.json", "public/de.json"]) assert.equal(code(() => gen(q, "src/locales/en.json", { out: at(f), force: true })), "output-is-catalog", f);
});

// Value: protects=the review pass 3 cases: a regional catalog of a project language, the refusal naming its locale,
// CDATA in a plural item, a --locales hint when every sibling is no translation, and a blank JSON zero the base lacks;
// fails_when=a regional copy is replaced, the message says "true", a CDATA `</item>` ends the item, the hint omits
// --locales, or an empty _zero hides the base's count-0 text; why_new=TODO-125 review pass 3; seam=pseudo.generate;
// no_claim=no aapt2 or i18next run
test("a regional catalog of a project language is never replaced; refusals name the locale; CDATA, --locales hint, blank zero (TODO-125 review pass 3)", () => {
  const q = project({ "src/locales/en.json": { a: "Play", b: "Quit" }, "src/locales/de.json": { a: "Spielen", b: "Beenden" }, "src/locales/fr.json": { a: "Jouer", b: "Quitter" }, "public/de-AT.json": { a: "Spielen", b: "Beenden" }, "public/en-GB.json": { a: "Play", b: "Quit" }, "public/de-AT/ui.json": { a: "Spielen", b: "Beenden" } });
  for (const f of ["public/de-AT.json", "public/en-GB.json"]) assert.equal(code(() => gen(q, "src/locales/en.json", { out: path.join(q, f), force: true })), "output-is-catalog", f);
  const e = (() => { try { gen(q, "src/locales/en.json", { out: path.join(q, "src/locales/de.json"), force: true }); } catch (x) { return x; } })();
  assert.equal(e?.code, "output-is-catalog");
  assert.match(e.message, /would overwrite the de catalog/);

  const xml = (items) => `<resources>\n    <plurals name="n">\n${items}\n    </plurals>\n</resources>\n`;
  const p = project({
    "src/main/res/values/strings.xml": xml(`        <item quantity="one"><![CDATA[%d file </item> x]]></item>\n        <item quantity="other">%d files</item>`),
    "src/main/res/values-de/strings.xml": xml(`        <item quantity="one">%d Datei</item>\n        <item quantity="other">%d Dateien insgesamt</item>`),
  });
  const a = text(gen(p, "src/main/res/values/strings.xml"));
  assert.equal((a.match(/quantity="one"/g) || []).length, 1, a);
  assert.match(a, /<item quantity="one">%d Datei<\/item>/);
  assert.doesNotMatch(a, /x\]\]>/);

  const en = Object.fromEntries("abcdefghij".split("").map((k) => [k, `Item ${k}`]));
  const b = project({ "locales/en.json": en, "locales/bak.json": { ...en, a: "Play the whole game now" } });
  const n = (() => { try { gen(b, "locales/en.json"); } catch (x) { return x; } })();
  assert.equal(n?.code, "no-candidate-locales");
  assert.match(n.hint, /--variant longest --locales bak$/);

  const z = project({
    "locales/en.json": { x_one: "{{count}} item", x_other: "{{count}} items" },
    "locales/lv.json": { x_zero: "", x_one: "{{count}} vienums ļoti garš un plašs", x_other: "{{count}} vienumi ļoti gari un plaši" },
    "locales/de.json": { x_one: "{{count}} Element", x_other: "{{count}} Elemente" },
  });
  const out = JSON.parse(text(gen(z, "locales/en.json")));
  assert.equal("x_zero" in out, false, JSON.stringify(out));
  assert.match(out.x_other, /vienumi/);
});
