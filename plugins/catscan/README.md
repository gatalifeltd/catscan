# catscan plugin

catscan runs on Apple silicon Macs only (macOS 15 or later, Node 22 or later). On another host the server starts,
lists its tools and answers every call with `unsupported-platform`.

In Claude Code and Codex one install gives the agent the catscan MCP server and four skills. The server runs locally over stdio with
`npx` at the plugin's version; screenshots never leave the Mac. The agent checks the text in screenshots and screen
recordings (missing, truncated, overlapping, untranslated, wrong locale formats) from a short verdict instead of
loading the image.

| Skill | What it does |
| --- | --- |
| `screen-check` | the agent asks catscan about a screenshot or recording instead of opening the image |
| `catscan-adopt` | wires catscan checks into a project's existing tests, each proven by a text mutation |
| `test-speedup` | makes a test suite and its CI faster without weakening what it proves |
| `catscan-upgrade` | moves every place a project holds catscan to one version |

## Install

- Claude Code: `claude plugin marketplace add gatalifeltd/catscan`, then `claude plugin install catscan@catscan`.
- Codex: `codex plugin marketplace add gatalifeltd/catscan`, then `codex plugin add catscan@catscan`.
- Cursor: when the Cursor Marketplace lists the `catscan` plugin, that one install brings the server and the skills; until then
  use the Add to Cursor link in the [MCP recipe](https://github.com/gatalifeltd/catscan/blob/main/docs/recipes/mcp.md#by-hand)
  and copy `examples/agents/cursor/catscan.mdc` to `.cursor/rules/` and the skill folders from `plugins/catscan/skills/`.

If you added a `catscan` MCP server by hand before, remove it: it runs beside the plugin's
server or replaces it, and plugin updates do not move it. Then ask:
`Does screenshots/login.png show "Sign in"? Ask catscan, do not open the image.`

Setup checks, other agents and every tool: [MCP recipe](https://github.com/gatalifeltd/catscan/blob/main/docs/recipes/mcp.md).
Issues: https://github.com/gatalifeltd/catscan/issues. License: Apache-2.0.
