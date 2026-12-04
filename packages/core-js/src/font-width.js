// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
"use strict";
// TODO-122 D1: text width in em for picking the widest translation. With a font file, the sum of glyph advances
// (`cmap` formats 4 and 12, `hmtx`); no shaping, kerning or ligatures, which change every translation of one key
// alike. Without one, a hand-written model by character class (not derived from any font). Node only, so the
// generator still runs on the Linux host of an Android or web build job.
const fs = require("fs");
const { UsageError } = require("./args");

const MARK = /\p{M}/u;
const FULL = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}　-〿！-｠]/u;

/** The built-in model: em widths of a plain sans serif, by character class. */
function modelChar(c) {
  if (MARK.test(c)) return 0;
  if (FULL.test(c)) return 1;
  if (c === " " || c === " ") return 0.28;
  if (/[iljI|!.,:;'`]/.test(c)) return 0.27;
  if (/[ftr()[\]{}\-/\\"]/.test(c)) return 0.36;
  if (/[mM]/.test(c)) return 0.86;
  if (/[wW]/.test(c)) return c === "w" ? 0.78 : 0.95;
  if (/[æœÆŒ]/.test(c)) return 0.86;
  if (/\d/.test(c)) return 0.56;
  if (/\p{Lu}/u.test(c)) return 0.68;
  if (/\p{L}/u.test(c)) return 0.55;
  return 0.45;
}

function modelWidth(s) {
  let w = 0;
  for (const c of s.normalize("NFD")) w += modelChar(c);
  return w;
}

const bad = (code, message, hint) => new UsageError(code, message, hint);

/** cmap subtable -> Map(codepoint -> glyph). Formats 4 and 12, the ones every TrueType and CFF font carries. */
function readCmap(b, off) {
  const n = b.readUInt16BE(off + 2);
  const subs = [];
  for (let k = 0; k < n; k++) {
    const p = off + 4 + k * 8;
    subs.push({ platform: b.readUInt16BE(p), encoding: b.readUInt16BE(p + 2), at: off + b.readUInt32BE(p + 4) });
  }
  const rank = (s) => {
    const f = b.readUInt16BE(s.at);
    if (f === 12 && (s.platform === 3 || s.platform === 0)) return 3;
    if (f === 4 && (s.platform === 3 || s.platform === 0)) return 2;
    return 0;
  };
  const best = subs.filter((s) => rank(s) > 0).sort((a, z) => rank(z) - rank(a))[0];
  if (!best) return null;
  const map = new Map();
  const f = b.readUInt16BE(best.at);
  // A broken table (overlapping groups, thousands of full-range segments) never runs past this much work.
  let work = 0;
  const WORK = 0x220000;
  if (f === 12) {
    const groups = b.readUInt32BE(best.at + 12);
    for (let g = 0; g < groups; g++) {
      const p = best.at + 16 + g * 12;
      const start = b.readUInt32BE(p), end = b.readUInt32BE(p + 4), glyph = b.readUInt32BE(p + 8);
      for (let c = start; c <= end && c < 0x110000 && work++ < WORK; c++) map.set(c, glyph + (c - start));
    }
    return map;
  }
  const segs = b.readUInt16BE(best.at + 6) / 2;
  const ends = best.at + 14, starts = ends + segs * 2 + 2, deltas = starts + segs * 2, ranges = deltas + segs * 2;
  for (let s = 0; s < segs; s++) {
    const end = b.readUInt16BE(ends + s * 2), start = b.readUInt16BE(starts + s * 2);
    const delta = b.readInt16BE(deltas + s * 2), ro = b.readUInt16BE(ranges + s * 2);
    for (let c = start; c <= end && c !== 0xffff && work++ < WORK; c++) {
      let g;
      if (ro === 0) g = (c + delta) & 0xffff;
      else {
        const gp = ranges + s * 2 + ro + (c - start) * 2;
        g = gp + 1 < b.length ? b.readUInt16BE(gp) : 0;
        if (g) g = (g + delta) & 0xffff;
      }
      if (g) map.set(c, g);
    }
  }
  return map;
}

/** Parses the first font of a .ttf, .otf or .ttc into { unitsPerEm, advance(codepoint) | null }. */
function readFont(file) {
  let b;
  try { b = fs.readFileSync(file); } catch (e) {
    throw bad("font-not-readable", `cannot read the font ${file}: ${e.code || e.message}`, "pass the app's .ttf or .otf file, or leave --font out to use the built-in width model");
  }
  const tag = b.subarray(0, 4).toString("latin1");
  if (tag === "wOFF" || tag === "wOF2") {
    throw bad("font-not-supported", `${file} is a ${tag === "wOFF" ? "WOFF" : "WOFF2"} web font; --font reads .ttf, .otf and .ttc`, "pass the font's .ttf or .otf file (the one the web font was made from)");
  }
  try {
    let at = 0;
    if (tag === "ttcf") at = b.readUInt32BE(12);
    const n = b.readUInt16BE(at + 4);
    const tables = {};
    for (let k = 0; k < n; k++) {
      const p = at + 12 + k * 16;
      tables[b.subarray(p, p + 4).toString("latin1")] = b.readUInt32BE(p + 8);
    }
    if (!(tables.head !== undefined && tables.hhea !== undefined && tables.hmtx !== undefined && tables.cmap !== undefined)) throw new Error("tables");
    const upem = b.readUInt16BE(tables.head + 18);
    const nh = b.readUInt16BE(tables.hhea + 34);
    const cmap = readCmap(b, tables.cmap);
    if (!upem || !nh || !cmap || tables.hmtx + nh * 4 > b.length) throw new Error("tables");
    const adv = (g) => b.readUInt16BE(tables.hmtx + Math.min(g, nh - 1) * 4);
    return { unitsPerEm: upem, advance: (cp) => { const g = cmap.get(cp); return g ? adv(g) / upem : null; } };
  } catch (e) {
    if (e instanceof UsageError) throw e;
    throw bad("font-not-supported", `${file} is not a TrueType or OpenType font catscan can read (no head, hhea, hmtx and cmap tables)`, "pass the app's .ttf or .otf file, or leave --font out to use the built-in width model");
  }
}

/** `{ width(text) -> em, source }`: the font's advances when given, the model for characters it lacks. */
function measurer(fontFile) {
  if (!fontFile) return { width: modelWidth, source: "model" };
  const font = readFont(fontFile);
  const width = (s) => {
    let w = 0;
    for (const c of s.normalize("NFC")) {
      const a = font.advance(c.codePointAt(0));
      w += a ?? modelWidth(c);
    }
    return w;
  };
  return { width, source: "font" };
}

module.exports = { measurer, modelWidth, readFont };
