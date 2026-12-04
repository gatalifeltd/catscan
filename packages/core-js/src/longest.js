// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
"use strict";
// TODO-122: `catscan pseudo --variant longest`. Per key, the widest real translation among the project's locales
// of one script, written as one more locale (en-XL), so one capture stands in for many when looking for overflow.
// pseudo.js owns the input checks, output paths and writing; this module finds the locales, picks and renders.
const fs = require("fs");
const path = require("path");
const { isDeepStrictEqual } = require("util");
const catalog = require("./catalog");
const pseudo = require("./pseudo");
const fontWidth = require("./font-width");
const { UsageError } = require("./args");

const usage = (code, message, hint) => new UsageError(code, message, hint);
const sh = (p) => pseudo.sh(p);
const PLURAL = ["zero", "one", "two", "few", "many", "other"];
const AVG = 0.55; // em of an average letter in the width model: a placeholder weighs PLACEHOLDER_WEIGHT of them

// D5: a locale's script is measured on its values. `han` covers kana too (Japanese mixes them).
const SCRIPTS = {
  latin: /\p{Script=Latin}/u, cyrillic: /\p{Script=Cyrillic}/u, greek: /\p{Script=Greek}/u, arabic: /\p{Script=Arabic}/u,
  hebrew: /\p{Script=Hebrew}/u, armenian: /\p{Script=Armenian}/u, georgian: /\p{Script=Georgian}/u, thai: /\p{Script=Thai}/u,
  devanagari: /\p{Script=Devanagari}/u, hangul: /\p{Script=Hangul}/u, han: /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}]/u,
};
const DEFAULT_LOCALE = { latin: "en-XL", cyrillic: "ru-XL", greek: "el-XL" };
const SCRIPT_SHARE = 0.9;

const { isLanguage } = pseudo;

/** A private-use region (XA-XZ: en-XA, ar-XB, en-XL; not XK, which apps use for Kosovo) or Microsoft's qps-*: never a real translation. */
const isPseudoLocale = (l) => /^qps(?:-|$)/i.test(l) || l.split(/[-_]/).slice(1).some((p) => /^X[A-Z]$/i.test(p) && !/^XK$/i.test(p));

// ---- values -----------------------------------------------------------------------------------------
// An entry is { forms: Map(category or "" -> raw value), plural, fmt, formatted }; a catalog is Map(key -> entry).

const plain = (raw, fmt, formatted = true) => ({ forms: new Map([["", raw]]), plural: false, fmt, formatted });

/** i18next JSON: leaf paths, with `x_one` / `x_other` siblings joined into one plural entry. */
function jsonEntries(obj) {
  const out = new Map();
  const walk = (v, p) => {
    if (Array.isArray(v)) { v.forEach((x, k) => walk(x, [...p, k])); return; }
    if (v && typeof v === "object") {
      const fams = families(v);
      for (const [k, x] of Object.entries(v)) {
        const f = fams.byKey.get(k);
        if (f) {
          if (f.first !== k) continue;
          const forms = new Map();
          for (const [cat, key] of f.forms) if (typeof v[key] === "string") forms.set(cat, v[key]);
          if (forms.size) out.set(JSON.stringify([...p, f.stem, FAMILY]), { forms, plural: true, fmt: "json", formatted: true });
          continue;
        }
        walk(x, [...p, k]);
      }
      return;
    }
    if (typeof v === "string") out.set(JSON.stringify(p), plain(v, "json"));
  };
  walk(obj, []);
  return out;
}

/** The plural families of one object level: `stem_other` exists. `x_ordinal_*` stays plain keys. */
function families(o) {
  const byStem = new Map();
  for (const k of Object.keys(o)) {
    const m = /^(.+)_(zero|one|two|few|many|other)$/.exec(k);
    if (!m || /_ordinal$/.test(m[1]) || typeof o[k] !== "string") continue;
    if (!byStem.has(m[1])) byStem.set(m[1], { stem: m[1], first: k, forms: new Map() });
    byStem.get(m[1]).forms.set(m[2], k);
  }
  const byKey = new Map();
  for (const f of byStem.values()) if (f.forms.has("other")) for (const k of f.forms.values()) byKey.set(k, f);
  return { byKey };
}

function stringsEntries(text) {
  const out = new Map();
  for (const [s, e, key] of pseudo.stringsSpans(text, {})) out.set(key, plain(text.slice(s, e), "strings"));
  return out;
}

const PLURALS = "plurals:";
// An i18next plural family `x_one`/`x_other` and a plain key `x` are different strings: the family's entry key ends here.
const FAMILY = "\u0000plural";

function androidEntries(text) {
  const out = new Map();
  for (const sp of pseudo.androidSpans(text, {})) {
    const raw = text.slice(sp.start, sp.end);
    if (/^\s*"?\s*[@?]/.test(raw)) continue; // a resource reference, not text
    if (sp.quantity) {
      // R.string.x and R.plurals.x are distinct resources, so a <plurals> is keyed apart from a <string> of its name.
      const k = PLURALS + sp.key;
      if (!out.has(k)) out.set(k, { forms: new Map(), plural: true, fmt: "android", formatted: sp.formatted });
      out.get(k).forms.set(sp.quantity, raw);
    } else out.set(sp.index !== undefined ? `${sp.key}[${sp.index}]` : sp.key, plain(raw, "android", sp.formatted));
  }
  return out;
}

/** `.xcstrings`: one entry per key and localization; `loc` keeps the whole localization for the output. */
function xcEntries(data, name) {
  const out = new Map();
  for (const [key, entry] of Object.entries(data.strings)) {
    if (!entry || typeof entry !== "object" || entry.shouldTranslate === false) continue;
    const locs = entry.localizations && typeof entry.localizations === "object" ? entry.localizations : {};
    const n = Object.keys(locs).find((x) => x.toLowerCase() === name.toLowerCase());
    const loc = n ? locs[n] : name.toLowerCase() === sourceOf(data).toLowerCase() ? { stringUnit: { state: "translated", value: key } } : null;
    if (!loc) continue;
    const forms = new Map();
    const pl = loc.variations?.plural;
    if (pl && typeof pl === "object") for (const [cat, v] of Object.entries(pl)) { if (typeof v?.stringUnit?.value === "string") forms.set(cat, v.stringUnit.value); }
    // Substitution forms and device variations count toward width; the main value is checked for placeholders.
    const all = [];
    pseudo.units(loc, (u) => all.push(u.value));
    if (!forms.size && typeof loc.stringUnit?.value === "string") forms.set("", loc.stringUnit.value);
    if (!forms.size && all.length) forms.set("", all[0]);
    if (!forms.size) continue;
    out.set(key, { forms, plural: forms.size > 1 || !forms.has(""), fmt: "xcstrings", formatted: true, all, nonZero: nonZero(loc), loc, slots: slots(loc) });
  }
  return out;
}

/** Every unit value of a localization except plural `zero` forms (TODO-125 F25). */
function nonZero(loc) {
  const out = [];
  const walk = (l, d) => {
    if (!l || typeof l !== "object" || d > 64) return;
    if (typeof l.stringUnit?.value === "string") out.push(l.stringUnit.value);
    if (l.variations && typeof l.variations === "object") {
      for (const [kind, vs] of Object.entries(l.variations)) if (vs && typeof vs === "object") for (const [k, v] of Object.entries(vs)) if (!(kind === "plural" && k === "zero")) walk(v, d + 1);
    }
    if (l.substitutions && typeof l.substitutions === "object") for (const sub of Object.values(l.substitutions)) walk(sub, d + 1);
  };
  walk(loc, 0);
  return out;
}

/**
 * TODO-124 F4 (D6): a localization's values by the placeholder set they share: `main` (the value, its device variations
 * and plural forms) and one list per substitution name, each with the form it is compared by (`other`, else the first).
 */
function slots(loc) {
  const main = { values: [], head: null }, subs = new Map();
  const walk = (l, into, d) => {
    if (!l || typeof l !== "object" || d > 64) return;
    into.head ??= typeof l.variations?.plural?.other?.stringUnit?.value === "string" ? l.variations.plural.other.stringUnit.value : null;
    if (typeof l.stringUnit?.value === "string") into.values.push(l.stringUnit.value);
    if (l.variations && typeof l.variations === "object") for (const kind of Object.values(l.variations)) if (kind && typeof kind === "object") for (const v of Object.values(kind)) walk(v, into, d + 1);
    if (l.substitutions && typeof l.substitutions === "object") {
      for (const [n, sub] of Object.entries(l.substitutions)) {
        // The argument a substitution reads and its type are part of its placeholder (review pass 1).
        if (!subs.has(n)) subs.set(n, { values: [], head: null, arg: sub && typeof sub === "object" ? `${sub.argNum ?? ""}:${typeof sub.formatSpecifier === "string" ? printfType(`%${sub.formatSpecifier}`) : ""}` : "" });
        walk(sub, subs.get(n), d + 1);
      }
    }
  };
  walk(loc, main, 0);
  for (const sl of [main, ...subs.values()]) sl.head ??= sl.values[0] ?? "";
  return { main, subs };
}

const sourceOf = (data) => (typeof data.sourceLanguage === "string" ? data.sourceLanguage : "en");

// ---- discovery --------------------------------------------------------------------------------------

/** `values-de` -> de, `values-pt-rBR` -> pt-BR, `values-b+sr+Latn` -> sr-Latn; other qualifiers -> null. */
function androidLocale(dir) {
  if (!/^values-/.test(dir)) return null;
  const q = dir.replace(/^values-/, "");
  if (/^car$/.test(q)) return null; // the car UI mode, not Carib
  let m = /^([a-z]{2,3})(?:-r([A-Z]{2}|\d{3}))?$/.exec(q);
  if (m) return m[2] ? `${m[1]}-${m[2]}` : m[1];
  m = /^b\+([a-z]{2,3}(?:\+[A-Za-z0-9]{2,8})*)$/.exec(q);
  return m ? m[1].split("+").join("-") : null;
}

const ANY_CASE = /^[a-z]{2,3}(?:[-_][a-z0-9]{2,8})*$/i;

/**
 * TODO-124 F6: the language of any values-* folder, with qualifiers after it (values-de-land, values-b+sr+Latn-night
 * -> de, sr-Latn), "" for one with none (values-land holds the source strings), null for no values-* folder.
 * siblings() keeps the strict androidLocale, so a qualified folder is never a candidate.
 */
function androidFolderLocale(dir) {
  if (!/^values-/.test(dir)) return null;
  const m = /^values-([a-z]{2,3}(?:-r(?:[A-Z]{2}|\d{3}))?|b\+[a-z]{2,3}(?:\+[A-Za-z0-9]{2,8})*)(?:-.*)?$/.exec(dir);
  return (m && androidLocale(`values-${m[1]}`)) || "";
}

/** `p` with its folder and file names as listed in their folders (DE/ -> de/ on a case-insensitive volume). */
function storedCase(p) {
  const abs = path.resolve(p), dir = path.dirname(abs), up = path.dirname(dir);
  const pick = (d, n) => {
    let all;
    try { all = fs.readdirSync(d); } catch { return n; }
    return all.includes(n) ? n : all.find((x) => x.toLowerCase() === n.toLowerCase()) ?? n;
  };
  return path.join(up, pick(up, path.basename(dir)), pick(dir, path.basename(abs)));
}

/**
 * The real translation an existing file at `p` holds by its place in a catalog layout (a <lang>/, <lang>.lproj or
 * values-<lang> folder, else a <lang>.<ext> name), or null: a new file, a pseudo locale, or no language at all.
 */
function realCatalogAt(p, baseDir) {
  try { if (!fs.statSync(p).isFile()) return null; } catch { return null; }
  // Both spellings: the path as given (locales/de/ui.json through a symlink to translations/german) and the one on
  // disk, which realpath.native gives in its stored case (DE.json or Values-de/ on a case-insensitive volume).
  // TODO-124 F7 (D8): a file name or .lproj folder is a locale in any case (DE.json); a plain folder only in a locale's
  // own case, so build/IT stays writable.
  const real = (t, anyCase) => !!t && (anyCase ? ANY_CASE : pseudo.LOCALE_NAME).test(t) && isLanguage(t);
  let disk = null;
  try { disk = fs.realpathSync.native(p); } catch { /* checked by statSync above */ }
  const pseudoName = (t) => ANY_CASE.test(t) && isPseudoLocale(t);
  // The stored case of the path as given too: locales/DE/ui.json names the symlinked de/ folder, whose target has
  // another name.
  for (const at of [path.resolve(p), storedCase(p), disk].filter(Boolean)) {
    const stem = path.basename(at, path.extname(at)), parent = path.basename(path.dirname(at));
    const lproj = /\.lproj$/i.test(parent), android = androidFolderLocale(parent);
    const folder = android || (lproj ? parent.replace(/\.lproj$/i, "") : parent);
    // TODO-124 F0 (D3): a pseudo file name (src/en-XL.json) or folder (en-XL/nav.json) is a rerun's own output in this
    // spelling; another spelling (a symlinked en-XL/ pointing at de/) can still name a real catalog. Under a pseudo
    // folder, a file named for a real locale is the rerun's own only when the base has that namespace or table
    // (locales/en/de.json beside the base); else en-XL/de.json may be a German catalog (review pass 1, ruling B).
    if (pseudoName(stem)) continue;
    if (pseudoName(folder)) {
      if (real(stem, true) && !(baseDir && fs.existsSync(path.join(baseDir, path.basename(at))))) return stem;
      continue;
    }
    if (real(stem, true)) return stem;
    if (parent === "values" || android === "" || /^base\.lproj$/i.test(parent)) return "base"; // the app's source strings
    if (real(folder, lproj || !!android)) return folder;
  }
  return null;
}

/** The path with every existing ancestor resolved through symlinks, so two spellings of a new file compare equal. */
function canonical(p) {
  let at = path.resolve(p);
  const rest = [];
  for (;;) {
    try { return path.join(fs.realpathSync(at), ...rest); } catch { /* not there yet: try its folder */ }
    const up = path.dirname(at);
    if (up === at) return path.resolve(p);
    rest.unshift(path.basename(at));
    at = up;
  }
}
// macOS and Windows volumes are case-insensitive by default.
const fold = (s) => (process.platform === "darwin" || process.platform === "win32" ? s.toLowerCase() : s);
const samePath = (a, b) => pseudo.sameFile(a, b) || fold(canonical(a)) === fold(canonical(b));

// stat, not Dirent: a symlinked locale file or folder counts as what it points to.
const listDir = (d) => {
  let names;
  try { names = fs.readdirSync(d); } catch { return []; }
  return names.map((name) => {
    let st = null;
    try { st = fs.statSync(path.join(d, name)); } catch { /* a dangling link */ }
    return { name, isFile: () => !!st?.isFile(), isDirectory: () => !!st?.isDirectory() };
  });
};

/** [{ locale, file }] of the base catalog's siblings in a layout catscan knows, and the base's own name. */
function siblings(file, format) {
  const dir = path.dirname(file), base = path.basename(file), parent = path.basename(dir);
  const ext = path.extname(base), stem = path.basename(base, ext);
  if (format === "json") {
    const layout = pseudo.jsonLayout(file);
    if (layout === "flat") {
      return { base: stem, list: listDir(dir).filter((e) => e.isFile() && path.extname(e.name) === ext && pseudo.LOCALE_NAME.test(path.basename(e.name, ext)) && e.name !== base).map((e) => ({ locale: path.basename(e.name, ext), file: path.join(dir, e.name) })) };
    }
    if (layout === "namespaced") {
      const root = path.dirname(dir);
      return { base: parent, list: listDir(root).filter((e) => e.isDirectory() && e.name !== parent && pseudo.LOCALE_NAME.test(e.name) && fs.existsSync(path.join(root, e.name, base))).map((e) => ({ locale: e.name, file: path.join(root, e.name, base) })) };
    }
    return null;
  }
  if (format === "strings") {
    if (!/\.lproj$/i.test(parent)) return null;
    const root = path.dirname(dir);
    return { base: parent.replace(/\.lproj$/i, ""), list: listDir(root).filter((e) => e.isDirectory() && /\.lproj$/i.test(e.name) && e.name !== parent && !/^base\.lproj$/i.test(e.name) && fs.existsSync(path.join(root, e.name, base))).map((e) => ({ locale: e.name.replace(/\.lproj$/i, ""), file: path.join(root, e.name, base) })) };
  }
  if (format === "android") {
    if (parent !== "values") return null;
    const root = path.dirname(dir);
    return { base: "base", list: listDir(root).filter((e) => e.isDirectory() && androidLocale(e.name) && fs.existsSync(path.join(root, e.name, base))).map((e) => ({ locale: androidLocale(e.name), file: path.join(root, e.name, base) })) };
  }
  return null;
}

function readText(file) {
  let buf;
  try { buf = fs.readFileSync(file); } catch (e) {
    throw usage("catalog-not-found", `cannot read the catalog ${file}: ${e.code || e.message}`, "check the file's permissions, or leave its locale out with --locales");
  }
  return catalog.decode(buf, file, path.extname(file).toLowerCase() === ".strings");
}

function entriesOf(format, text, file) {
  if (format === "json") {
    let data;
    try { data = JSON.parse(text); } catch (e) {
      throw usage("invalid-catalog", `${file}: ${e.message}`, "fix the catalog file, or leave its locale out with --locales");
    }
    return jsonEntries(data);
  }
  if (format === "strings") return stringsEntries(text);
  if (format === "android") return androidEntries(text);
  throw new Error(`no reader for ${format} (${file})`);
}

// ---- width and safety -------------------------------------------------------------------------------

function tokWidth(tokens, w) {
  let n = 0;
  for (const tk of tokens) {
    if (tk.t === "text") n += w(tk.s);
    else if (tk.t === "keep") n += tk.ph ? pseudo.PLACEHOLDER_WEIGHT * AVG : tk.w === tk.s.length ? w(tk.s) : tk.w * AVG;
    else n += Math.max(0, ...tk.pieces.filter(Array.isArray).map((p) => tokWidth(p, w)));
  }
  return n;
}

const tokens = (raw, e) => pseudo.tokenize(raw, e.fmt, e.formatted !== false);

/**
 * An unnumbered printf placeholder's conversion and argument size (TODO-124 F3, D2): `%d`, `%hd`, `%ld` and `%lld`
 * read different widths (`long` is 32-bit on watchOS arm64_32), `%lld`, `%qd` and `%jd` one, `%f` and `%lf` one.
 */
function printfType(s) {
  const m = /(hh|h|ll|l|q|j|z|t|L)?([A-Za-z@])$/.exec(s);
  if (!m) return "?";
  const conv = /[diu]/.test(m[2]) ? "d" : m[2], len = m[1] ?? "";
  if (/[doxXc]/.test(conv)) return ({ hh: "hh", h: "h", "": "", l: "l", z: "l", t: "l" }[len] ?? "ll") + conv;
  if (/[fFeEgGaA]/.test(conv)) return (len === "L" ? "L" : "") + conv;
  return len + conv;
}

/** D8: positional and named placeholders as a multiset, unnumbered printf ones in order by type, tag names. */
function signature(raw, e) {
  const named = [], ordered = [], tags = [], inner = new Set();
  // Inside ICU branches, each language has its own branches: what they use is compared as a set (a translation may
  // not use a variable or tag the base never has).
  const branch = (toks) => {
    for (const tk of toks) {
      if (tk.t === "icu") { const m = /^\{\s*([^\s,{}]+)/.exec(tk.pieces[0] ?? ""); inner.add(`icu:${m ? m[1] : "?"}`); for (const p of tk.pieces) if (Array.isArray(p)) branch(p); continue; }
      if (tk.t !== "keep") continue;
      if (tk.ph) inner.add(tk.s.replace(/\s+/g, ""));
      else { const t = /^(?:<|&lt;)\/?([\w:.-]+)/.exec(tk.s); if (t) inner.add(`<${t[1].toLowerCase()}>`); }
    }
  };
  const walk = (toks) => {
    for (const tk of toks) {
      if (tk.t === "icu") { const m = /^\{\s*([^\s,{}]+)/.exec(tk.pieces[0] ?? ""); named.push(`icu:${m ? m[1] : "?"}`); for (const p of tk.pieces) if (Array.isArray(p)) branch(p); continue; }
      if (tk.t !== "keep") continue;
      if (tk.ph) {
        // A `*` width or precision reads one more int argument before the value (review pass 3). The ints and the
        // value are one unit, so a plural form may drop the whole placeholder but never split it (TODO-125 F26, D4).
        if (/^%(?!\d+\$)/.test(tk.s) && !/^%#@/.test(tk.s)) ordered.push("*".repeat((tk.s.match(/\*/g) ?? []).length) + printfType(tk.s));
        else named.push(tk.s.replace(/\s+/g, ""));
        continue;
      }
      const t = /^(?:<|&lt;)\/?([\w:.-]+)/.exec(tk.s);
      if (t) tags.push(t[1].toLowerCase());
    }
  };
  walk(tokens(raw, e));
  return { named: named.sort().join("\u0000"), ordered: ordered.join("\u0000"), tags: tags.sort().join("\u0000"), inner };
}

// TODO-125 F25 (D5): an empty `zero` form is a choice (show nothing for 0), not a missing translation.
const blank = (e) => (e.nonZero ?? [...e.forms].filter(([c]) => c !== "zero").map(([, v]) => v)).some((v) => !/\S/.test(e.fmt === "android" ? v.replace(/^\s*"([^]*)"\s*$/, "$1") : v));

const mainForm = (e) => e.forms.get("other") ?? e.forms.get("") ?? e.forms.values().next().value;

const unformatted = (e) => String(e.formatted).toLowerCase() === "false";

function mismatch(base, cand) {
  // Android formatted="false" text may hold a bare %, which a formatted string turns into a format call.
  if (base.fmt === "android" && unformatted(base) !== unformatted(cand)) return "placeholder-mismatch";
  const a = signature(mainForm(base), base), b = signature(mainForm(cand), cand);
  if (a.named !== b.named || a.ordered !== b.ordered) return "placeholder-mismatch";
  if (a.tags !== b.tags) return "markup-mismatch";
  for (const x of b.inner) if (!a.inner.has(x)) return x.startsWith("<") ? "markup-mismatch" : "placeholder-mismatch";
  for (const v of cand.forms.values()) { const why = formMismatch(a, v, cand); if (why) return why; }
  // TODO-124 F4 (D6): an .xcstrings device variation is the main value's too; a substitution (`%#@files@`) has its
  // own placeholders, compared with the base's substitution of that name.
  if (cand.slots && base.slots) {
    for (const v of cand.slots.main.values) { const why = formMismatch(a, v, cand); if (why) return why; }
    // A translation that keeps `%#@files@` but drops the `files` substitution leaves it unresolved (review pass 3).
    for (const n of base.slots.subs.keys()) if (!cand.slots.subs.has(n)) return "placeholder-mismatch";
    for (const [n, sl] of cand.slots.subs) {
      const bs = base.slots.subs.get(n);
      if (!bs) return "placeholder-mismatch";
      const sa = signature(bs.head, base), sb = signature(sl.head, cand);
      if (bs.arg !== sl.arg || sa.named !== sb.named || sa.ordered !== sb.ordered) return "placeholder-mismatch";
      if (sa.tags !== sb.tags) return "markup-mismatch";
      for (const v of sl.values) { const why = formMismatch(sa, v, cand); if (why) return why; }
    }
  }
  return null;
}

/**
 * Every other plural form may drop placeholders (a "one" form without the count) but never add or retype one: its
 * named ones are a sub-multiset of the main form's (signature `a`), its unnumbered ones a prefix in order and type.
 */
function formMismatch(a, v, e) {
  const s = signature(v, e);
  for (const x of s.inner) if (!a.inner.has(x)) return x.startsWith("<") ? "markup-mismatch" : "placeholder-mismatch";
  if (s.ordered && !(a.ordered === s.ordered || a.ordered.startsWith(s.ordered + "\u0000"))) return "placeholder-mismatch";
  const left = a.named ? a.named.split("\u0000") : [];
  for (const n of s.named ? s.named.split("\u0000") : []) {
    const i = left.indexOf(n);
    if (i < 0) return "placeholder-mismatch";
    left.splice(i, 1);
  }
  return null;
}

function entryWidth(e, w) {
  const vals = e.all ?? [...e.forms.values()];
  return Math.max(0, ...vals.map((v) => tokWidth(tokens(v, e), w)));
}

/** D6, D12: the output locale's categories; `other` takes the widest form the output rules never select. */
function reshape(forms, cats, widthOf) {
  const out = new Map();
  for (const c of cats) if (c !== "other" && forms.has(c)) out.set(c, forms.get(c));
  const rest = [...forms.entries()].filter(([c]) => c === "other" || !cats.includes(c));
  if (rest.length) out.set("other", rest.reduce((a, b) => (widthOf(b[1]) > widthOf(a[1]) ? b : a))[1]);
  for (const c of cats) if (!out.has(c)) out.set(c, out.get("other") ?? forms.values().next().value);
  return new Map(cats.map((c) => [c, out.get(c)]));
}

function categories(locale) {
  let c;
  try { c = new Intl.PluralRules(locale).resolvedOptions().pluralCategories; } catch { c = ["one", "other"]; }
  return PLURAL.filter((x) => c.includes(x));
}

// ---- script -----------------------------------------------------------------------------------------

function scriptShares(entries) {
  const n = {};
  let total = 0;
  const count = (toks) => {
    for (const tk of toks) {
      // TODO-124 F9: an ICU message's text is in its branches.
      if (tk.t === "icu") { for (const p of tk.pieces) if (Array.isArray(p)) count(p); continue; }
      if (tk.t !== "text") continue;
      for (const c of tk.s) {
        if (!/\p{L}/u.test(c)) continue;
        total++;
        for (const [s, re] of Object.entries(SCRIPTS)) if (re.test(c)) { n[s] = (n[s] || 0) + 1; break; }
      }
    }
  };
  // An .xcstrings value may hold its text only in substitutions and device variations (`e.all`).
  for (const e of entries.values()) for (const v of e.all ?? e.forms.values()) count(tokens(v, e));
  return { n, total };
}

function topScript(entries) {
  const { n, total } = scriptShares(entries);
  const [s, k] = Object.entries(n).sort((a, b) => b[1] - a[1])[0] ?? [null, 0];
  return { script: s, share: total ? k / total : 0 };
}

const shareOf = (entries, script) => { const { n, total } = scriptShares(entries); return total ? (n[script] || 0) / total : 0; };

function closest(name, list) {
  const d = (a, b) => {
    const m = Array.from({ length: a.length + 1 }, (_, i) => [i, ...Array(b.length).fill(0)]);
    for (let j = 1; j <= b.length; j++) m[0][j] = j;
    for (let i = 1; i <= a.length; i++) for (let j = 1; j <= b.length; j++) m[i][j] = Math.min(m[i - 1][j] + 1, m[i][j - 1] + 1, m[i - 1][j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1));
    return m[a.length][b.length];
  };
  const best = list.map((x) => [x, d(name.toLowerCase(), x)]).sort((a, b) => a[1] - b[1])[0];
  return best && best[1] <= 3 ? best[0] : null;
}

/**
 * TODO-125 F11 (D3, D17): why a sibling catalog is no translation of the base, or null. `keys`: more than half of its
 * own keys are not the base's (an app config such as new.json); a partial translation lacks base keys but adds few.
 * `copy`: another language whose shared values are at least COPY_SHARE the base's own (an old backup such as bak.json),
 * over at least COPY_MIN shared keys, since a small real catalog may share most of its words (OK, the app name); the
 * same language (en-GB beside en) and a base whose language is unknown (Android values/, Base.lproj) are never a copy.
 */
const KEYS_SHARE = 0.5, COPY_SHARE = 0.9, COPY_MIN = 5;
function notATranslation(entries, baseEntries, locale, baseName) {
  const own = [...entries.keys()];
  if (!own.length) return null;
  if (own.filter((k) => !baseEntries.has(k)).length / own.length > KEYS_SHARE) return "keys";
  const lang = (l) => l.split(/[-_]/)[0].toLowerCase();
  if (baseName.toLowerCase() === "base" || lang(locale) === lang(baseName)) return null;
  const shared = own.filter((k) => baseEntries.has(k));
  const same = shared.filter((k) => isDeepStrictEqual([...entries.get(k).forms], [...baseEntries.get(k).forms])).length;
  return shared.length >= COPY_MIN && same / shared.length >= COPY_SHARE ? "copy" : null;
}

/** The script the catalog is built for: `--script`, else the base catalog's own. */
function chooseScript(format, text, file, want) {
  if (want) {
    const s = want.toLowerCase();
    if (!SCRIPTS[s]) {
      const c = closest(s, Object.keys(SCRIPTS));
      throw usage("unknown-script", `--script must be one of ${Object.keys(SCRIPTS).join(", ")}, not ${want}${c ? `; did you mean ${c}?` : ""}`, `--script ${c || "latin"}`);
    }
    return s;
  }
  const entries = format === "xcstrings" ? xcEntries(JSON.parse(text), sourceOf(JSON.parse(text))) : entriesOf(format, text, file);
  return topScript(entries).script ?? "latin";
}

function defaultLocale(script, file) {
  const l = DEFAULT_LOCALE[script];
  if (!l) throw usage("locale-required", `--script ${script} has no default output locale; name one`, `catscan pseudo ${file} --variant longest --script ${script} --locale <lang>-XL`);
  return l;
}

/** `p` is the picks file a run of `file` into `output` for `locale` wrote (its own fields name them). */
function ownPicks(p, file, output, locale) {
  let j;
  try { j = JSON.parse(fs.readFileSync(p, "utf8")); } catch { return false; }
  return !!j && typeof j === "object" && typeof j.catalog === "string" && typeof j.output === "string" && typeof j.locale === "string" &&
    j.locale.toLowerCase() === locale.toLowerCase() && !!j.picks && typeof j.picks === "object" && samePath(j.catalog, file) && samePath(j.output, output);
}

/**
 * TODO-125 F23 (D12): whether the existing file `out` is a longest output of the base `file`: not a sibling catalog,
 * not in a locale's folder (locales/de/, de.lproj/, values-de/: a real catalog of another namespace may hold the same
 * strings), not a copy of the catalog its own name is (public/de.json equal to the de sibling), the base's keys
 * exactly, and every value one that the base or a sibling holds for that key (review pass 1).
 */
function longestOutputOf(out, format, text, file) {
  const sib = siblings(file, format);
  if (!sib || sib.list.some((x) => samePath(x.file, out))) return false;
  // A name or folder of one of this project's own locales (the base's or a sibling's) is that locale's catalog:
  // public/en.json, public/de.json filled with base text, other/de/ui.json. Any other name (Nav.json, src/) is judged
  // by its content (review pass 2). By language, so a regional catalog of a project language (public/de-AT.json equal
  // to de, public/en-GB.json equal to en) is that locale's too (review pass 3).
  const lang = (l) => l.split(/[-_]/)[0].toLowerCase();
  const own = new Set([sib.base, ...sib.list.map((x) => x.locale)].map(lang));
  const parent = path.basename(path.dirname(path.resolve(out)));
  if (/\.lproj$/i.test(parent) || /^values(?:-|$)/i.test(parent) || own.has(lang(parent))) return false;
  if (own.has(lang(path.basename(out, path.extname(out))))) return false;
  let mine;
  try { mine = entriesOf(format, readText(out), out); } catch { return false; }
  const base = entriesOf(format, text, file);
  if (mine.size !== base.size || [...mine.keys()].some((k) => !base.has(k))) return false;
  const all = [base];
  for (const x of sib.list) { try { all.push(entriesOf(format, readText(x.file), x.file)); } catch { all.push(new Map()); /* unreadable: holds no values */ } }
  const vals = (e) => new Set(e.all ?? e.forms.values());
  return [...mine].every(([k, e]) => [...vals(e)].every((v) => all.some((m) => m.has(k) && vals(m.get(k)).has(v))));
}

/** Why the existing file `out` is not a copy of the catalog `text` apart from its `locale` localizations, or null. */
function notACopy(out, text, locale) {
  const real = (d) => !isPseudoLocale(locale) && Object.values(d?.strings ?? {}).some((e) => Object.keys(e?.localizations ?? {}).some((k) => k.toLowerCase() === locale.toLowerCase()));
  let other;
  try { other = JSON.parse(fs.readFileSync(out, "utf8")); } catch (e) { return `it does not read as a String Catalog (${e.code || e.message})`; }
  const strip = (d) => {
    const c = structuredClone(d);
    for (const e of Object.values(c?.strings ?? {})) {
      const l = e?.localizations;
      if (!l || typeof l !== "object") continue;
      // Only a pseudo locale is this run's own: a real one (--locale de) in the file is a translation (review pass 4).
      if (isPseudoLocale(locale)) for (const k of Object.keys(l)) if (k.toLowerCase() === locale.toLowerCase()) delete l[k];
      if (!Object.keys(l).length) delete e.localizations;
    }
    return c;
  };
  const a = strip(other), b = strip(JSON.parse(text));
  if (isDeepStrictEqual(a, b)) return null;
  // TODO-125 F19, F20 (D7): say which strings differ, or that the copy holds a real translation of the output locale.
  if (real(other) && !real(JSON.parse(text))) return `it holds ${locale} localizations, and a rerun never replaces a real locale's`;
  const sa = a?.strings ?? {}, sb = b?.strings ?? {};
  const keys = [...new Set([...Object.keys(sa), ...Object.keys(sb)])].filter((k) => !isDeepStrictEqual(sa[k], sb[k])).sort();
  if (!keys.length) return "its catalog settings differ";
  return `${keys.length} string${keys.length === 1 ? "" : "s"} differ${keys.length === 1 ? "s" : ""} (${keys.slice(0, 3).join(", ")}${keys.length > 3 ? ", ..." : ""})`;
}

// ---- build ------------------------------------------------------------------------------------------

/**
 * The longest catalog's text and its stats. `ctx` is { file, format, text, output, locale, script, font, locales }
 * from pseudo.generate, after its output checks.
 */
function build(ctx) {
  const { file, format, text, locale, script } = ctx;
  const m = fontWidth.measurer(ctx.font);
  // Ruling B: only a namespaced base (locales/en/<ns>.json) or a .lproj table has namespaces; a flat base's folder
  // holds the other locales (locales/de.json), never an `en` namespace named de (review pass 2).
  const nsBase = (format === "json" && pseudo.jsonLayout(file) === "namespaced") || format === "strings" ? path.dirname(file) : null;
  const picksGuard = (catalogs) => {
    if (!ctx.picks) return;
    const p = ctx.picks, hint = "write it beside the screenshots, such as --picks out/picks.json";
    // The font too: with --force the picks write would replace it (TODO-122 final review).
    if ([file, ctx.output, ctx.font, ...catalogs].some((f) => f && samePath(p, f))) throw usage("picks-is-catalog", `--picks ${p} is a file this run reads or writes`, hint);
    // TODO-124 F8 (D9): in a folder named like a language (src/), this run's own picks file is still replaceable.
    const hit = realCatalogAt(p, nsBase);
    if (hit && !ownPicks(p, file, ctx.output, locale)) throw usage("picks-is-catalog", `--picks ${p} holds the ${hit} catalog by its place and is not this run's picks file`, `${hint}; remove it only if it is a picks file another catscan run wrote`);
    let st = null;
    try { st = fs.statSync(p); } catch { /* a new file */ }
    if (st && !st.isFile()) throw usage("output-write-failed", `--picks ${p} is not a file`, hint);
    if (st && !ctx.force) throw usage("output-exists", `${p} already exists`, `catscan pseudo ${file} --variant longest --picks ${p} --force`);
  };
  if (ctx.output && ctx.font && samePath(ctx.output, ctx.font)) throw usage("output-is-catalog", `--out ${ctx.output} is the --font file this run reads`, `catscan pseudo ${file} --variant longest --font ${ctx.font} (or --out <another path>)`);
  // An output path holding a real translation (a sibling, another namespace or table, --locale de's own catalog, the
  // source strings) is refused for every format, --force or not (TODO-122 final review); an in-place .xcstrings run
  // writes its input, and a rerun's pseudo output is what --force replaces.
  // An .xcstrings output holds every locale, so its file and folder names say nothing: notACopy below decides
  // (src/Copy.xcstrings and Mac.xcstrings stay replaceable by their own rerun; review pass 3).
  // TODO-125 F23 (D12, D19): a name never proves ownership, content does: an existing output whose strings all come
  // from this base and its siblings is a longest output of this base (Nav.json from an earlier run), never a catalog.
  const real = ctx.output && format !== "xcstrings" && !samePath(ctx.output, file) && realCatalogAt(ctx.output, nsBase);
  const hit = real && !longestOutputOf(ctx.output, format, text, file) ? real : null;
  if (hit) throw usage("output-is-catalog", `the longest catalog would overwrite the ${hit} catalog ${ctx.output}`, `catscan pseudo ${file} --variant longest (it writes a pseudo locale such as en-XL), or --out <a path that is no locale's catalog>`);
  // TODO-124 F5 (D7): an .xcstrings output holds every locale, so an existing one is replaced only when it is this
  // catalog's own copy (equal apart from the output locale); another String Catalog never is.
  if (format === "xcstrings" && ctx.output && !samePath(ctx.output, file) && fs.existsSync(ctx.output)) {
    const why = notACopy(ctx.output, text, locale);
    if (why) {
      const next = isPseudoLocale(locale) ? `catscan pseudo ${sh(file)} --variant longest --in-place` : `catscan pseudo ${sh(file)} --variant longest --locale ${locale} --out ${sh(ctx.output.replace(/(\.xcstrings)?$/i, "-longest$1"))}`;
      throw usage("output-is-catalog", `--out ${ctx.output} is not a copy of ${file}: ${why}`, `${next} (or --out another path; remove ${sh(ctx.output)} only after checking it is an older longest copy)`);
    }
  }
  const w = m.width;
  let found, baseName, baseEntries, xcData = null;
  if (format === "xcstrings") {
    xcData = JSON.parse(text);
    baseName = sourceOf(xcData);
    const names = new Set();
    for (const e of Object.values(xcData.strings)) for (const n of Object.keys(e?.localizations ?? {})) if (n.toLowerCase() !== baseName.toLowerCase()) names.add(n);
    found = [...names].map((n) => ({ locale: n, entries: () => xcEntries(xcData, n) }));
    baseEntries = xcEntries(xcData, baseName);
    picksGuard([]);
  } else {
    const sib = siblings(file, format);
    if (!sib) throw usage("no-candidate-locales", `${file} is not in a layout where catscan finds the other locales (locales/<lang>.json, locales/<lang>/<ns>.json, <lang>.lproj/<name>.strings, res/values-<lang>/<name>.xml)`, "pass the base catalog from such a layout; catscan pseudo --variant longest reads its sibling locales");
    baseName = sib.base;
    picksGuard(sib.list.map((x) => x.file));
    found = sib.list.map((x) => ({ locale: x.locale, entries: () => entriesOf(format, readText(x.file), x.file) }));
    baseEntries = entriesOf(format, text, file);
  }
  const excluded = [];
  found = found.filter((f) => {
    if (f.locale.toLowerCase() === locale.toLowerCase()) { excluded.push({ locale: f.locale, reason: "output" }); return false; }
    if (isPseudoLocale(f.locale)) { excluded.push({ locale: f.locale, reason: "pseudo" }); return false; }
    if (!isLanguage(f.locale)) { excluded.push({ locale: f.locale, reason: "name" }); return false; }
    return true;
  });
  if (ctx.locales) {
    const want = [...new Map(ctx.locales.split(",").map((s) => s.trim()).filter(Boolean).map((l) => [l.toLowerCase(), l])).values()];
    const missing = want.filter((l) => !found.some((f) => f.locale.toLowerCase() === l.toLowerCase()));
    if (missing.length) throw usage("locale-not-found", `--locales names ${missing.join(", ")}, which ${missing.length === 1 ? "has" : "have"} no catalog next to ${file}; found: ${found.map((f) => f.locale).sort().join(", ") || "none"}`, `--locales ${found.map((f) => f.locale).sort().slice(0, 3).join(",") || "<lang>"}`);
    found = want.map((l) => found.find((f) => f.locale.toLowerCase() === l.toLowerCase()));
  } else found.sort((a, b) => a.locale.localeCompare(b.locale));

  const cands = [];
  for (const f of found) {
    const entries = f.entries();
    const share = shareOf(entries, script);
    if (share < SCRIPT_SHARE) {
      const top = topScript(entries);
      excluded.push({ locale: f.locale, reason: "script", script: top.script, share: Number(share.toFixed(2)) });
      continue;
    }
    if (entries.size && [...entries.values()].filter((e) => pseudo.looksPseudo(mainForm(e))).length / entries.size >= 0.9) { excluded.push({ locale: f.locale, reason: "pseudo" }); continue; }
    // A String Catalog's localizations are translations by construction; --locales names a file on purpose.
    const not = format !== "xcstrings" && !ctx.locales && notATranslation(entries, baseEntries, f.locale, baseName);
    if (not) { excluded.push({ locale: f.locale, reason: not }); continue; }
    cands.push({ locale: f.locale, entries });
  }
  if (!cands.length) {
    const why = excluded.length ? `; excluded: ${excluded.map((x) => `${x.locale} (${x.reason === "script" ? `${Math.round(x.share * 100)}% ${script}` : { output: "the output locale", name: "not a language name", copy: `an untranslated copy of ${baseName}`, keys: `not a translation of ${baseName}` }[x.reason] ?? "pseudo locale"})`).join(", ")}` : "";
    // A copy or a keys mismatch is read anyway when named (review pass 3).
    const odd = excluded.filter((x) => x.reason === "copy" || x.reason === "keys").map((x) => x.locale);
    throw usage("no-candidate-locales", `no translated ${script} locale next to ${file}${why}`, odd.length ? `catscan pseudo ${sh(file)} --variant longest --locales ${odd.join(",")}` : found.length || excluded.length ? `pick another script with --script (${[...new Set(excluded.map((x) => x.script).filter(Boolean))].join(", ") || "latin"}), or check the locale files` : "add the translated catalogs next to the base one, in the same layout");
  }

  const cats = categories(locale);
  const baseInScript = shareOf(baseEntries, script) >= SCRIPT_SHARE;
  const picks = Object.create(null), picked = {}, skipped = {}; // a catalog key may be __proto__
  let noTranslation = 0;
  const chosen = new Map(); // key -> { locale, entry }
  const bump = (o, k) => { o[k] = (o[k] || 0) + 1; };
  for (const [key, be] of baseEntries) {
    let best = null, bestW = -1, any = false;
    for (const c of cands) {
      const e = c.entries.get(key);
      // TODO-124 F1 (D4): a blank value or form (i18next-parser writes "" for a missing key) is no translation.
      if (!e || blank(e)) continue;
      any = true;
      if (pseudo.looksPseudo(mainForm(e))) continue;
      const why = mismatch(be, e);
      if (why) { bump(skipped, why); continue; }
      const ew = entryWidth(e, w);
      if (ew > bestW) { best = { locale: c.locale, entry: e }; bestW = ew; }
    }
    if (!any) noTranslation++;
    // The base competes only when it is text of this script (an English base never enters ru-XL).
    if (!best || (baseInScript && entryWidth(be, w) > bestW)) best = { locale: baseName, entry: be };
    chosen.set(key, best);
    bump(picked, best.locale);
    let shown;
    if (format === "json") {
      const at = JSON.parse(key), fam = at[at.length - 1] === FAMILY;
      if (fam) at.pop();
      shown = at.join(".") + (fam && baseEntries.has(JSON.stringify(at)) ? " (plural)" : "");
    } else {
      const bare = format === "android" && key.startsWith(PLURALS) ? key.slice(PLURALS.length) : null;
      shown = bare !== null && !baseEntries.has(bare) ? bare : key;
    }
    picks[shown] = { locale: best.locale, text: mainForm(best.entry) };
  }

  const widthOf = (e) => (v) => tokWidth(tokens(v, e), w);
  let out;
  if (format === "xcstrings") out = writeXc(xcData, text, chosen, locale, cats, widthOf);
  else if (format === "json") out = writeJson(text, chosen, cats, widthOf);
  else if (format === "strings") out = writeStrings(text, chosen);
  else out = writeAndroid(text, chosen, cats, widthOf);

  const warnings = [];
  if (excluded.some((x) => x.reason === "script")) {
    const ex = excluded.filter((x) => x.reason === "script");
    warnings.push({ code: "locales-excluded", message: `${ex.map((x) => `${x.locale} (${Math.round(x.share * 100)}% ${script}${x.script ? `, mostly ${x.script}` : ""})`).join(", ")} ${ex.length === 1 ? "is" : "are"} not ${script} text, so ${ex.length === 1 ? "it is" : "they are"} not in ${locale}`, hint: `build another catalog for ${ex.length === 1 ? "it" : "them"}: --script ${[...new Set(ex.map((x) => x.script).filter(Boolean))][0] ?? "<script>"} --locale <lang>-XL` });
  }
  // TODO-125 D9: a file left out as no translation is named, with the command that reads it anyway.
  const odd = excluded.filter((x) => x.reason === "copy" || x.reason === "keys");
  if (odd.length) {
    const what = odd.map((x) => `${x.locale} (${x.reason === "copy" ? `an untranslated copy of ${baseName}` : `most keys are not ${baseName}'s`})`).join(", ");
    warnings.push({ code: "locales-excluded", message: `${what} ${odd.length === 1 ? "is" : "are"} not a translation of ${baseName}, so ${odd.length === 1 ? "it is" : "they are"} not in ${locale}`, hint: `catscan pseudo ${sh(file)} --variant longest --locales ${[...cands.map((c) => c.locale), ...odd.map((x) => x.locale)].join(",")}` });
  }
  if (cands.length < 2) warnings.push({ code: "few-locales", message: `only ${cands.length} translated ${script} locale (${cands.map((c) => c.locale).join(", ")}) next to the base, so ${locale} shows that locale's own text`, hint: "capture that locale directly; the longest catalog pays off from two locales up" });

  return {
    text: out, warnings,
    stats: {
      script, width: m.source, locales: cands.map((c) => c.locale), base_locale: baseName, keys: chosen.size, picked, skipped,
      no_translation: noTranslation, excluded, picks,
    },
  };
}

function writeStrings(text, chosen) {
  let out = text;
  for (const [s, e, key] of [...pseudo.stringsSpans(text, {})].reverse()) {
    const c = chosen.get(key);
    if (c) out = out.slice(0, s) + mainForm(c.entry) + out.slice(e);
  }
  return out;
}

function writeAndroid(text, chosen, cats, widthOf) {
  let out = text;
  const spans = pseudo.androidSpans(text, {}, true);
  const plurals = spans.filter((sp) => sp.container === "plurals");
  const inside = (sp) => plurals.some((p) => sp.start >= p.start && sp.end <= p.end && sp !== p);
  for (const sp of [...spans].reverse()) {
    if (sp.container === "string-array" || inside(sp)) continue;
    if (sp.container === "plurals") {
      const c = chosen.get(PLURALS + sp.key);
      if (!c) continue;
      const forms = c.entry.plural ? reshape(c.entry.forms, cats, widthOf(c.entry)) : new Map(cats.map((k) => [k, mainForm(c.entry)]));
      // TODO-125 F13 (D15): edit the items in place, so comments and item attributes survive; a reference item
      // (@string/x) is replaced like text, an item the output locale never selects goes, a missing one is added.
      let body = text.slice(sp.start, sp.end);
      // Every <item> element outside comments, a self-closing one (<item quantity="zero"/>) and a `</item >` close too:
      // androidSpans lists only items with content, and a commented-out item is no item (review pass 1).
      // Comments are blanked to spaces of the same length first, so an `<item` inside one starts no match, and a
      // quoted attribute value may hold `>` (review pass 2).
      // CDATA too: its text may hold a literal `</item>` (review pass 3).
      const masked = body.replace(/<!--[^]*?-->|<!\[CDATA\[[^]*?\]\]>/g, (c) => " ".repeat(c.length));
      const els = [];
      for (const m of masked.matchAll(/<item\b((?:[^>"']|"[^"]*"|'[^']*')*?)(\/>|>[^]*?(<\/item\s*>))/g)) {
        const q = /\bquantity\s*=\s*["']([^"']*)["']/.exec(m[1])?.[1];
        els.push({ start: m.index, end: m.index + m[0].length, attrs: m[1], self: m[2] === "/>", close: m[3], q });
      }
      const ind = (/\n([ \t]*)<item\b/.exec(body) || [, "        "])[1];
      const have = new Set(els.map((x) => x.q));
      const add = [...forms].filter(([q]) => !have.has(q)).map(([q, v]) => `\n${ind}<item quantity="${q}">${v}</item>`).join("");
      for (let i = els.length - 1; i >= 0; i--) {
        const el = els[i];
        const rep = !forms.has(el.q) ? null : el.self ? `<item${el.attrs.replace(/\s*\/\s*$/, "")}>${forms.get(el.q)}</item>` : `<item${el.attrs}>${forms.get(el.q)}${el.close}`;
        const from = rep === null ? el.start - (/[ \t]*\n?[ \t]*$/.exec(body.slice(0, el.start))?.[0].length ?? 0) : el.start;
        body = body.slice(0, from) + (rep ?? "") + (i === els.length - 1 ? add : "") + body.slice(el.end);
      }
      if (!els.length) body = add + (/\s*$/.exec(body)?.[0] || "\n    ");
      out = out.slice(0, sp.start) + body + out.slice(sp.end);
      continue;
    }
    const key = sp.index !== undefined ? `${sp.key}[${sp.index}]` : sp.key;
    const c = chosen.get(key);
    if (c && !c.entry.plural) out = out.slice(0, sp.start) + mainForm(c.entry) + out.slice(sp.end);
  }
  return out;
}

function writeJson(text, chosen, cats, widthOf) {
  const base = JSON.parse(text);
  const build = (v, p) => {
    if (Array.isArray(v)) return v.map((x, k) => build(x, [...p, k]));
    if (v && typeof v === "object") {
      const fams = families(v);
      const o = {};
      // A key named __proto__ is data: defineProperty keeps it an own key instead of setting the prototype.
      const set = (obj, k, val) => Object.defineProperty(obj, k, { value: val, enumerable: true, writable: true, configurable: true });
      for (const [k, x] of Object.entries(v)) {
        const f = fams.byKey.get(k);
        if (!f) { set(o, k, build(x, [...p, k])); continue; }
        if (f.first !== k) continue;
        const c = chosen.get(JSON.stringify([...p, f.stem, FAMILY]));
        const forms = c ? (c.entry.plural ? c.entry.forms : new Map([["other", mainForm(c.entry)]])) : new Map([...f.forms].map(([cat, key]) => [cat, v[key]]));
        // i18next reads `_zero` for a count of 0 in every language, so it stays its own key and never competes for other.
        const zero = forms.get("zero") ?? (f.forms.has("zero") ? v[f.forms.get("zero")] : undefined);
        const rest = cats.includes("zero") ? forms : new Map([...forms].filter(([cat]) => cat !== "zero"));
        // A blank zero the base lacks would hide the base's own count-0 text (review pass 3).
        if (zero !== undefined && !cats.includes("zero") && (f.forms.has("zero") || String(zero).trim())) set(o, `${f.stem}_zero`, zero);
        for (const [cat, val] of reshape(rest.size ? rest : forms, cats, c ? widthOf(c.entry) : (s) => s.length)) set(o, `${f.stem}_${cat}`, val);
      }
      return o;
    }
    if (typeof v === "string") { const c = chosen.get(JSON.stringify(p)); return c ? mainForm(c.entry) : v; }
    return v;
  };
  const indent = (/^[{[]\s*\n([ \t]+)/.exec(text) || [, "  "])[1];
  return JSON.stringify(build(base, []), null, indent) + (text.endsWith("\n") ? "\n" : "");
}

function writeXc(data, text, chosen, locale, cats, widthOf) {
  const re = (loc, e) => {
    if (!loc || typeof loc !== "object") return;
    const pl = loc.variations?.plural;
    if (pl && typeof pl === "object") {
      const forms = new Map(Object.entries(pl).filter(([, v]) => typeof v?.stringUnit?.value === "string").map(([c, v]) => [c, v.stringUnit.value]));
      if (forms.size) {
        const shaped = reshape(forms, cats, widthOf(e));
        loc.variations.plural = Object.fromEntries([...shaped].map(([c, v]) => [c, { stringUnit: { state: "translated", value: v } }]));
      }
    }
    if (loc.variations?.device) for (const v of Object.values(loc.variations.device)) re(v, e);
    if (loc.substitutions) for (const s of Object.values(loc.substitutions)) re(s, e);
  };
  for (const [key, entry] of Object.entries(data.strings)) {
    const c = chosen.get(key);
    if (!c) continue;
    const loc = structuredClone(c.entry.loc);
    pseudo.units(loc, (u) => { u.state = "translated"; });
    re(loc, c.entry);
    const locs = entry.localizations && typeof entry.localizations === "object" ? entry.localizations : {};
    const locKey = Object.keys(locs).find((n) => n.toLowerCase() === locale.toLowerCase()) ?? locale;
    const merged = { ...locs, [locKey]: loc };
    entry.localizations = Object.fromEntries(Object.keys(merged).sort().map((k) => [k, merged[k]]));
  }
  return pseudo.xcodeJson(data) + (text.endsWith("\n") ? "\n" : "");
}

// ---- output -----------------------------------------------------------------------------------------

function summary(r) {
  const s = r.stats;
  const per = Object.entries(s.picked).sort((a, b) => b[1] - a[1]).map(([l, n]) => `${l} ${n}`).join(", ");
  const sk = Object.entries(s.skipped).sort().map(([k, n]) => `${n} ${k}`).join(", ");
  return `catscan pseudo: ${s.keys} key${s.keys === 1 ? "" : "s"}, widest of ${s.locales.length} ${s.script} locale${s.locales.length === 1 ? "" : "s"} and ${s.base_locale} (${per})` +
    `${sk ? `, candidates skipped: ${sk}` : ""}${s.no_translation ? `, ${s.no_translation} with no translation` : ""}, width from ${s.width === "font" ? "the font" : "the built-in model"} -> ${r.output}${r.picksFile ? ` (picks: ${r.picksFile})` : ""}`;
}

/**
 * The `fit --catalog` for the base and the longest locale together: one template, so the base screen's elements
 * pair with the base text and the en-XL ones with theirs. Android's debug values-* folder has no template.
 */
function catalogTemplate(r) {
  const out = r.output, dir = path.dirname(out), base = path.basename(out);
  if (r.format === "xcstrings") return out;
  if (r.format === "android") return null;
  if (r.format === "strings") return path.join(path.dirname(dir), "{locale}.lproj", base);
  return path.basename(dir) === r.locale ? path.join(path.dirname(dir), "{locale}", base) : path.join(dir, "{locale}" + path.extname(base));
}

/** The capture and check steps for the longest catalog: `truncated`, then `fit wrapped` with the base screens. */
function next(r, setup) {
  const q = (s) => (/[\s{}]/.test(s) ? `'${s}'` : s);
  const tmpl = catalogTemplate(r);
  const baseLocale = r.format !== "xcstrings" && r.stats.base_locale && !/^(en|base)$/i.test(r.stats.base_locale) ? ` --base-locale ${r.stats.base_locale}` : "";
  return [
    setup,
    { step: `capture the screens in ${r.locale}, then check them`, command: `catscan truncated shots/${r.locale} --locale ${r.locale} --catalog ${q(r.output)}` },
    { step: `with element boxes and the base-locale screens beside them, labels that wrap${tmpl ? "" : " (elements pair by id)"}`, command: `catscan fit shots --boxes shots --layout '{locale}/{screen}' --reasons wrapped --experimental${baseLocale}${tmpl ? ` --catalog ${q(tmpl)}` : ""}` },
  ];
}

function writePicks(r, writeAtomic) {
  if (!r.picksFile) return;
  const body = JSON.stringify({ catalog: r.input, output: r.output, locale: r.locale, picks: r.stats.picks }, null, 2) + "\n";
  try { fs.mkdirSync(path.dirname(path.resolve(r.picksFile)), { recursive: true }); } catch (e) {
    throw usage("output-write-failed", `cannot write the picks file ${r.picksFile}: ${e.code || e.message}`, "check that the folder is writable, or pass another --picks path");
  }
  writeAtomic(r.picksFile, Buffer.from(body), "output-write-failed", "the picks file", "check that the folder is writable, or pass another --picks path");
}

module.exports = { build, summary, next, writePicks, chooseScript, defaultLocale, isPseudoLocale, siblings, androidLocale, signature, reshape, categories, SCRIPTS };
