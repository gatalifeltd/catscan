// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
"use strict";
// TODO-117 integration (real Vision): a de screen with a dose label drawn on two rows (`Dosis: 5` / `mg`), a vital
// drawn as a designed stack (`120` / `mmHg`, a line feed in its text) and a price with `€` alone on the second row;
// sidecars written from the drawn rows. `fit --reasons unit-split` flags the dose and the price, not the stack.
const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { execFileSync } = require("child_process");
const Ajv = require("ajv");
const { ROOT, setup, cli } = require("./helpers");

setup();
const validate = new Ajv({ allErrors: true, strict: false }).compile(require("../core/schema/result.schema.json"));
const DIR = fs.mkdtempSync(path.join(os.tmpdir(), "catscan-unit-split-"));
const W = 1000, H = 1400;
const ELS = {
  dose: { rows: ["Dosis: 5", "mg"], text: "Dosis: 5 mg", top: 200 },
  vital: { rows: ["120", "mmHg"], text: "120\nmmHg", top: 600 },
  price: { rows: ["Nur 9,99", "€"], text: "Nur 9,99 €", top: 1000 },
};
const gen = path.join(DIR, "gen");
execFileSync("swiftc", ["-O", path.join(ROOT, "bench/safe-area/generate.swift"), "-o", gen]);
const shots = path.join(DIR, "shots");
{
  const items = [];
  for (const [id, e] of Object.entries(ELS)) e.rows.forEach((t, k) => items.push({ id: `${id}#${k}`, text: t, size: 56, left: 120, top: e.top + k * 80 }));
  fs.writeFileSync(path.join(DIR, "de.json"), JSON.stringify([{ name: "dose", locale: "de", width: W, height: H, background: "plain", seed: 1, items }]));
  execFileSync(gen, [path.join(DIR, "de.json"), shots]);
  fs.rmSync(path.join(shots, "dose.truth.json"));
  const drawn = JSON.parse(fs.readFileSync(path.join(shots, "dose.boxes.json"), "utf8")).elements;
  const elements = Object.entries(ELS).map(([id, e]) => {
    const bs = drawn.filter((d) => d.id.startsWith(`${id}#`)).map((d) => d.box);
    const x0 = Math.min(...bs.map((b) => b[0])), y0 = Math.min(...bs.map((b) => b[1]));
    const y1 = Math.max(...bs.map((b) => b[1] + b[3]));
    return { id, text: e.text, box: [x0, y0, 0.85 - x0, y1 - y0] };
  });
  fs.writeFileSync(path.join(shots, "dose.boxes.json"), JSON.stringify({ image: { width: W, height: H }, elements }));
}

test("fit unit-split: a dose and a price split from their unit, a designed stack not flagged", () => {
  // Value: protects=the whole path (sidecar, sign-only row kept, separator from the element text, envelope, text line); fails_when=the split is missed, the `€` row is dropped, the stack is flagged, or the envelope breaks the schema; why_new=new reason; seam=none (real binary); no_claim=the gate (bench/unit-split.js)
  const r = cli(["fit", shots, "--json", "--boxes", shots, "--locale", "de", "--reasons", "unit-split", "--experimental"]);
  assert.equal(r.code, 1, r.stderr);
  for (const e of r.json) assert.ok(validate(e), JSON.stringify(validate.errors));
  assert.deepEqual(r.json[0].findings.map((f) => [f.element.id, f.split, f.number, f.unit, f.separator, f.after_row]),
    [["dose", "unit", "5", "mg", "space", 1], ["price", "currency", "9,99", "€", "space", 1]]);
  assert.deepEqual(r.json[0].reasons_run, ["unit-split"]);
  const t = cli(["fit", shots, "--boxes", shots, "--locale", "de", "--reasons", "unit-split", "--experimental"]);
  assert.match(t.stdout, /fit \(unit-split\) "Dosis: 5 \/ mg" in \[dose\] at \[[^\]]+\]: 5 and mg on different rows; join them with a no-break space/);
});

test("fit unit-split: without boxes the run says so and keeps --reasons in the hint", () => {
  // Value: protects=D10, D20 on the real CLI (exit 2, message names unit-split, hint keeps the selection); fails_when=the run passes silently or the hint drops --reasons; why_new=new reason; seam=none; no_claim=none
  const r = cli(["fit", shots, "--reasons", "unit-split"]);
  assert.equal(r.code, 2);
  assert.match(r.stderr, /wrap-needs-boxes: unit-split needs element boxes - try: catscan fit \S+ --boxes \S+ --reasons unit-split/);
});
