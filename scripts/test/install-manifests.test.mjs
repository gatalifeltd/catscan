// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
// TODO-110: every agent install (plugin, extension, registry entry, install link) starts the same pinned server, and
// every listing names the platform first. Version moves are release.test.mjs's; this file checks the shapes agree.
import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { ROOT, SERVER_JSON, PLUGIN_JSON, MARKETPLACE_JSON, PLUGIN_MCP_JSON, CURSOR_PLUGIN_JSON, CURSOR_MARKETPLACE_JSON, GEMINI_EXTENSION_JSON } from "../release-lib.mjs";

const read = (f) => fs.readFileSync(path.join(ROOT, f), "utf8");
const json = (f) => JSON.parse(read(f));
const VERSION = read("VERSION").trim();
const SERVER = { command: "npx", args: ["-y", `@catscan/mcp@${VERSION}`] };
const LINK_FILES = ["README.md", "docs/recipes/mcp.md"];

/** The server configs that the Cursor and VS Code install links in `text` carry, decoded. */
function links(text) {
  const cursor = [...text.matchAll(/https:\/\/cursor\.com\/install-mcp\?name=([^&]+)&config=([A-Za-z0-9+/=%]+)/g)]
    .map((m) => ({ name: m[1], ...JSON.parse(Buffer.from(decodeURIComponent(m[2]), "base64").toString("utf8")) }));
  const vscode = [...text.matchAll(/https:\/\/vscode\.dev\/redirect\?url=([^)\s"]+)/g)].map((m) => {
    const inner = decodeURIComponent(m[1]);
    const at = inner.match(/^(vscode|vscode-insiders):mcp\/install\?(.+)$/);
    assert.ok(at, `not an MCP install link: ${inner}`);
    return { scheme: at[1], ...JSON.parse(decodeURIComponent(at[2])) };
  });
  return { cursor, vscode };
}

test("the plugin, the Gemini extension and every install link start npx -y @catscan/mcp@VERSION", () => {
  // Value: protects=one server command everywhere (spec constraint); fails_when=a manifest or link is hand-edited,
  // unpinned or left behind by a bump; why_new=versionProblems checks only the version text, not command and args;
  // seam=none; no_claim=that each agent accepts the file (checked by hand per platform).
  assert.deepEqual(json(PLUGIN_MCP_JSON), { mcpServers: { catscan: SERVER } });
  assert.deepEqual(json(GEMINI_EXTENSION_JSON).mcpServers, { catscan: SERVER });
  const pkg = json(SERVER_JSON).packages;
  assert.deepEqual(pkg.map((p) => [p.identifier, p.version, p.runtimeHint, p.transport.type]), [["@catscan/mcp", VERSION, "npx", "stdio"]]);
  for (const f of LINK_FILES) {
    const { cursor, vscode } = links(read(f));
    assert.ok(cursor.length >= 1, `${f}: no Add to Cursor link`);
    for (const c of cursor) assert.deepEqual(c, { name: "catscan", ...SERVER }, f);
    assert.deepEqual([...new Set(vscode.map((v) => v.scheme))].sort(), ["vscode", "vscode-insiders"], `${f}: VS Code and Insiders links`);
    for (const { scheme, ...v } of vscode) assert.deepEqual(v, { name: "catscan", ...SERVER }, `${f} ${scheme}`);
  }
});

test("the Cursor plugin is the Claude plugin's folder: same name, version, description, server file and skills", () => {
  // Value: protects=D1/D2 (one folder, copies checked); fails_when=one manifest is edited alone or the mcpServers path
  // breaks; why_new=no check read the Cursor manifest; seam=none; no_claim=Cursor's own loader.
  const claude = json(PLUGIN_JSON);
  const cursor = json(CURSOR_PLUGIN_JSON);
  for (const k of ["name", "version", "description", "license"]) assert.equal(cursor[k], claude[k], k);
  assert.equal(cursor.version, VERSION);
  const root = path.dirname(path.dirname(CURSOR_PLUGIN_JSON));
  assert.equal(path.join(root, cursor.mcpServers), PLUGIN_MCP_JSON);
  assert.ok(fs.existsSync(path.join(ROOT, root, "skills/screen-check/SKILL.md")));
  const gemini = json(GEMINI_EXTENSION_JSON);
  assert.deepEqual([gemini.name, gemini.version], [claude.name, VERSION]);
  assert.ok(fs.existsSync(path.join(ROOT, gemini.contextFileName)), "contextFileName exists");
  for (const m of [json(MARKETPLACE_JSON), json(CURSOR_MARKETPLACE_JSON)]) {
    const entry = m.plugins.find((p) => p.name === claude.name);
    assert.equal(entry.description, claude.description);
    assert.equal(path.normalize(entry.source), root);
  }
});

test("every listing states the platform before anything else", () => {
  // Value: protects=platform limit up front in every catalog; fails_when=a description is rewritten feature-first;
  // why_new=new listings; seam=none; no_claim=catalog-side truncation.
  const descriptions = {
    [PLUGIN_JSON]: json(PLUGIN_JSON).description,
    [CURSOR_PLUGIN_JSON]: json(CURSOR_PLUGIN_JSON).description,
    [GEMINI_EXTENSION_JSON]: json(GEMINI_EXTENSION_JSON).description,
    [SERVER_JSON]: json(SERVER_JSON).description,
    [MARKETPLACE_JSON]: json(MARKETPLACE_JSON).description,
    [CURSOR_MARKETPLACE_JSON]: json(CURSOR_MARKETPLACE_JSON).description,
  };
  for (const [f, d] of Object.entries(descriptions)) {
    assert.match(d.split(/[.:]/)[0], /Apple silicon Macs/, `${f}: first clause names the platform`);
  }
  assert.ok(descriptions[SERVER_JSON].length <= 100, "the MCP Registry caps description at 100 characters");
});
