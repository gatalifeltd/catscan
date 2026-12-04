# catscan

catscan checks rendered UI text in web pages, app and game screenshots, and screen recordings. It catches truncated and overlapping text, missing strings and raw keys, untranslated and wrong-language text, and wrong number, date and price formats, across 61 locales (about 55 languages; [full list](#benchmarks)).

A label the app cuts to `Einstellun...` passes a test that reads the accessibility tree: XCUITest, UiAutomator and Appium still return the full string `Einstellungen`. catscan compares the text drawn on the screenshot with that full string and reports the cut, the one finding a UI test cannot make on its own. Add it to an existing suite with the [XCUITest](docs/recipes/xcuitest.md) or [Appium](docs/recipes/appium.md) recipe ([how it works](docs/truncation-capture.md#a-cut-label-the-accessibility-tree-calls-complete)).

For web apps, [`@catscan/playwright`](docs/recipes/playwright.md) adds visual text assertions directly to your Playwright tests, including text drawn in Canvas and WebGL. For mobile apps and games, the CLI checks the screenshots and recordings your existing test tools already capture (Maestro, XCUITest, Espresso). Coding agents (Claude Code, Codex, Cursor) get the same verdicts through the MCP server and [agent skills](#agent-skills): a few dozen tokens instead of the screenshot.

catscan runs locally on Apple silicon Macs, using Apple Vision on the Neural Engine. It returns actionable PASS/FAIL verdicts instead of raw OCR, and it never sends your screenshots anywhere.

![catscan in a terminal checks a phone cart screen that shows a raw key, a cut-off button label, text drawn over an icon and a French line on an English screen](docs/media/catscan-demo.gif)

## Works with

- **Playwright:** [`@catscan/playwright`](docs/recipes/playwright.md) adds visual text assertions to your web tests. It checks browser-rendered text, including Canvas and WebGL, for missing text, truncation, overlap and untranslated strings.
- **Maestro:** check every screen of a flow after the run ([recipe](docs/recipes/maestro.md), [example project](examples/maestro/)); `catscan boxes maestro` turns a `maestro hierarchy` dump into element boxes.
- **XCUITest, UIAutomator and Espresso:** `catscan boxes xcuitest` and `catscan boxes uiautomator` turn the element dump your test saves into boxes for the truncation and overlap checks ([XCUITest recipe](docs/recipes/xcuitest.md), [capture guide](docs/truncation-capture.md)).
- **Appium:** save the page source next to each screenshot, as the iOS or Android driver returns it, and convert it with `catscan boxes` ([Appium recipe](docs/recipes/appium.md)).
- **Cypress, Selenium, WebdriverIO and other web tools:** save viewport screenshots (`cy.screenshot({ capture: 'viewport' })`, `browser.saveScreenshot()`), then run `npx @catscan/cli check`, `untranslated` or `truncated` on the folder. For the truncation and overlap boxes, run the plain DOM page script from the [capture guide](docs/truncation-capture.md#playwright-web) through the tool's execute-script call, save its result as `<screen>.pw.json` next to the PNG and convert it with `npx @catscan/cli boxes playwright`.
- **Any other tool:** catscan checks PNG, JPEG and HEIC screenshots, and MP4 and MOV recordings, however they were made.
- **CI:** ready files for GitHub Actions, GitLab, CircleCI, Bitrise, Codemagic and Azure Pipelines in [`examples/ci/`](examples/ci/); Jenkins, Buildkite and any CI that reads JUnit XML through `--junit`. The job runs on an Apple silicon Mac ([CI recipes](docs/recipes/ci.md)).
- **Coding agents:** Claude Code, Codex, Cursor, VS Code, Gemini CLI, Cline, Roo Code, Goose, OpenCode, Continue and any agent that reads `AGENTS.md` ([Agent skills](#agent-skills)).

## How it works

Your tests already take screenshots. catscan reads them with Apple's Vision framework on the Neural Engine, in about 25 ms an image, and checks what it read against what should be there: the strings in your catalogs, the locale of the run, the element boxes your test dumped, the phone the screen was taken on. Each check returns `PASS` or `FAIL`, an exit code for CI and `--json` for agents. Screenshots never leave the machine.

catscan says in every result which reader read the screen: Vision first, [Tesseract](docs/recipes/tesseract.md) for the languages Vision cannot read, and [the agent's own model](#when-catscan-cannot-decide) when catscan cannot decide.

## What it catches

| The problem | The check |
| --- | --- |
| A string is missing, or a string that must never show is on screen | [`catscan check --present / --absent`](docs/cli.md), keys from your catalogs (JSON, `.strings`, `.xcstrings`, `strings.xml`, TypeScript or JavaScript) with `@key` ([catalogs](docs/cli.md#catalogs)) |
| Untranslated strings, raw keys, unfilled `{placeholders}`, a line in the wrong language | [`catscan untranslated`](docs/cli.md#untranslated) |
| Text cut off with an ellipsis, by its view or by the screen edge, short of its catalog string, or drawn past its element | [`catscan truncated`](docs/cli.md#truncated) |
| Text over text, text over an icon or control, sheets drawn over each other | [`catscan overlap`](docs/cli.md#overlap) |
| Wrong number, date and price formats, a price in a currency the store does not charge | [`catscan formats`](docs/cli.md#formats) |
| Experimental: text under the camera cutout, rounded corners or home indicator, a one-line label that wraps, or a number split from its unit (`5` / `mg`, `9,99` / `€`) | [`catscan fit`](docs/cli.md#fit) with the phone's [`--device-profile`](docs/recipes/device-profile.md) (`fit --list-devices`) |
| Low contrast, text over a busy image (experimental) | [`catscan contrast`](docs/cli.md#contrast) |
| Hardcoded strings and labels too short for translation, before anything is translated | [`catscan pseudo`](docs/recipes/pseudo.md) and `--pseudo` |
| Overflow in many locales from one capture: each key's widest real translation as one locale | [`catscan pseudo --variant longest`](docs/recipes/pseudo.md#one-run-for-many-locales-the-longest-translation) |
| Screens that break at large system text | [`--text-size`](docs/recipes/large-text.md) |
| A locale, screen or device missing from the run | [`--expect-locales`, `--expect-screens`, `--expect-devices`](docs/results.md#coverage) and the [HTML report](docs/report.md) |
| Text that flashes by in a recording | [`catscan video`](docs/cli.md#video) |
| Re-reviewing every screen of every build | [`--baseline`](docs/results.md#changed-only-review): review only what changed |
| Old findings failing every run | [`--known`](docs/results.md#known-findings): fail only on new ones |
| Minor or uncertain findings failing the build | [`--min-severity`, `--min-certainty`](docs/cli.md#severity-and-certainty): every finding carries a severity and a certainty; gate only on what you choose |
| Failures that should show in the pull request or the CI test tab | [`--format github`, `--junit`, `--gitlab-codequality`](docs/cli.md#ci-reports) |
| Element boxes from your UI tests, results from sharded runs, one page to review a run | [`catscan boxes`](docs/truncation-capture.md), [`catscan results merge`](docs/results.md), [`catscan report`](docs/report.md); the languages this Mac reads: [`catscan languages`](docs/cli.md#languages); every command: [CLI reference](docs/cli.md) |

## Agent skills

catscan runs on Apple silicon Macs only. In Claude Code and Codex one install gives the agent the catscan MCP server and the skills; other agents get what their line names:

- **Claude Code** (CLI and the desktop app's Code tab): `claude plugin marketplace add gatalifeltd/catscan`, then `claude plugin install catscan@catscan`.
- **Codex:** `codex plugin marketplace add gatalifeltd/catscan`, then `codex plugin add catscan@catscan`.
- **Cursor:** [![Add to Cursor](https://cursor.com/deeplink/mcp-install-dark.svg)](https://cursor.com/install-mcp?name=catscan&config=eyJjb21tYW5kIjoibnB4IiwiYXJncyI6WyIteSIsIkBjYXRzY2FuL21jcEAxLjAuMTAiXX0=) adds the server; copy the [rule file](examples/agents/cursor/catscan.mdc) to `.cursor/rules/` and the [skill folders](plugins/catscan/skills/). When the Cursor Marketplace lists the `catscan` plugin, that one install brings the server and the skills.
- **VS Code:** the server: [Install in VS Code](https://vscode.dev/redirect?url=vscode%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522catscan%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522%2540catscan%252Fmcp%25401.0.10%2522%255D%257D), [Install in VS Code Insiders](https://vscode.dev/redirect?url=vscode-insiders%3Amcp%2Finstall%3F%257B%2522name%2522%253A%2522catscan%2522%252C%2522command%2522%253A%2522npx%2522%252C%2522args%2522%253A%255B%2522-y%2522%252C%2522%2540catscan%252Fmcp%25401.0.10%2522%255D%257D).
- **Gemini CLI:** `gemini extensions install https://github.com/gatalifeltd/catscan` (the server and the screen-check text).
- **Cline, Roo Code, Goose, OpenCode, Continue:** a config block for each in the [MCP recipe](docs/recipes/mcp.md#other-agents).

If you added the `catscan` server by hand before, remove that entry: it runs beside the plugin's server or replaces it, and plugin updates do not move it ([how](docs/recipes/mcp.md#set-up)).

| Skill | What it does for you | Try it |
| --- | --- | --- |
| `screen-check` | The agent asks catscan about a screenshot or recording instead of opening the image. [Recipe](docs/recipes/mcp.md#instruction-files) | `Does screenshots/login.png show "Sign in"? Ask catscan, do not open the image.` |
| `catscan-adopt` | Finds where your tests should check screen text, proposes the diffs, applies the batches you approve and proves each check with a mutation. [Recipe](docs/recipes/catscan-adopt.md) | `Wire catscan checks into this project's tests. Start with a dry run.` |
| `test-speedup` | Makes the suite and its CI faster without weakening what it proves. Needs no Mac: macOS or Linux, and ChatGPT in report-only mode. [Recipe](docs/recipes/test-speedup.md) | `Speed up this test suite without weakening what it proves.` |
| `catscan-upgrade` | Moves every place your project holds catscan to one version and shows the behavior changes and finding changes before you keep it. [Recipe](docs/recipes/upgrade.md) | `Run the catscan-upgrade skill.` |

## Installation

Apple silicon Mac, macOS 15 or later, Node 22 or later.

In the terminal, install the command globally; every `catscan ...` command in these docs then runs as written:

```bash
npm install -g @catscan/cli
catscan doctor
```

In a project and in CI, add it to the project and run it with `npx @catscan/cli ...`, which uses the project's copy:

```bash
npm install --save-dev @catscan/cli
npx @catscan/cli doctor
```

Keep the global version the same as the project's (`catscan --version`, `npx @catscan/cli --version`). `doctor` only checks this machine (Node, macOS, the signed binary, Vision); it runs no check on your screens. Pick the package for where you work; each one installs the catscan binary:

- **CLI and CI:** `@catscan/cli`, as above ([`docs/cli.md`](docs/cli.md), [CI recipes](docs/recipes/ci.md)).
- **Playwright tests:** `npm install --save-dev @catscan/playwright` ([recipe](docs/recipes/playwright.md)).
- **Coding agents:** the `catscan` plugin brings the MCP server `npx -y @catscan/mcp@1.0.10` with the [agent skills](#agent-skills), the Gemini CLI extension brings it with the screen-check text; to set the server up by hand, see the [recipe](docs/recipes/mcp.md).

## First run

Take a screenshot with Cmd+Shift+4. Type `catscan read `, drag the screenshot into the terminal (it pastes the quoted path) and press Return. Then check a word it printed:

```bash
catscan check <dragged path> --present "<a word you saw>"
```

`PASS` and exit 0 mean catscan read it. Then point it at a folder of per-locale screenshots:

```bash
catscan untranslated shots/de --locale de --base locales/en.json --catalog locales/de.json \
  --then truncated --boxes shots/de --report catscan-report.html
```

`--then` adds a check on the same screenshots and reads each one with Vision once ([several checks in one run](docs/cli.md#several-checks-in-one-run)).

The report is one offline page: a locale x screen matrix where a missing screenshot shows as `missing`, and the failing screenshots with their boxes drawn ([`docs/report.md`](docs/report.md)). Next: the recipe for your stack in [`docs/start-here.md`](docs/start-here.md).

![catscan HTML report: a 5-screen by 5-locale coverage matrix with severity badges and one missing cell, filters, failed screenshots with boxes](docs/img/report.png)

## Entry points

The CLI is the one place checks run. The other three are adapters: each calls the same checks and returns the same verdicts, shaped for where you already work.

| Entry point | Use it when |
| --- | --- |
| **CLI** `@catscan/cli` | you run checks on screenshot folders, in CI or by hand ([`docs/cli.md`](docs/cli.md), [CI recipes](docs/recipes/ci.md), [Maestro](docs/recipes/maestro.md)) |
| **Playwright matchers** `@catscan/playwright` | your web tests should assert screen text inline: `toShowText`, `toHaveNoTruncation`, `toHaveNoOverlap`, `toHaveNoUntranslated`, canvas and WebGL text included ([recipe](docs/recipes/playwright.md)) |
| **MCP server** `@catscan/mcp` | a coding agent should get a verdict of a few dozen tokens instead of opening the screenshot ([recipe](docs/recipes/mcp.md)) |
| **Agent skills**, the `catscan` plugin | an agent should do the work around the checks: [Agent skills](#agent-skills) |

## When catscan cannot decide

catscan uses readers as a ladder and says in every result which one read the screen:

1. **Vision on the Neural Engine.** The default: local, fast, free.
2. **Tesseract** for the 22 languages Vision cannot read or drops letters in (Greek, Hebrew, Croatian and more), when you install it. Weaker and slower; without it these checks are `needs-reader` (exit 3) with the install command. [`docs/recipes/tesseract.md`](docs/recipes/tesseract.md).
3. **The agent's own model.** On `needs-reader`, `unsupported`, an error, or a failed check with no useful `closest` line, the instruction files tell the agent to open the image itself.

## Benchmarks

catscan has measured 61 locales, about 55 languages when script and regional variants count once (no/nb/nn, sr/sr-Latn, zh-Hans/zh-Hant, yue-Hans/yue-Hant, ar/ars): 38 read by Vision and 23 by the Tesseract fallback. Every per-locale accuracy number is measured on synthetic images drawn by Core Text, not on device screenshots; real-screenshot numbers are the study rows. Seven locales measure under the 98% gate and are listed under the table with their numbers. A Vision locale at 96% or more stays on Vision (cs at 96.67% does, as a partial locale); only a locale below 96% would move to Tesseract, and the public gate stays 98%. Every check's own numbers: [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md).

<!-- bench:start -->
Generated by `npm run bench:table`; do not edit by hand. **reproducible** rows come from the public synthetic benchmark in `bench/results/27.2/` and `bench/results/27.2.1/` (the later folder's record per locale), which anyone can rerun on an Apple-silicon Mac; per-language numbers are in [`docs/BENCHMARKS.md`](docs/BENCHMARKS.md#languages). **study** rows are quoted from the dated feasibility study over private screenshots, which cannot be published or rerun.

| Metric | Engine | Value | Source | Measured on |
| --- | --- | --- | --- | --- |
| Check accuracy, median / lowest | Vision (38 locales) | 99.58% / 96.67% (cs) | reproducible | Apple M5, macOS 27.2 (26B123), 2026-11-09; Apple M5, macOS 27.2.1 (26B131), 2026-11-11 |
| Fit recall, lowest | Vision (38 locales) | 0.867 (cs) | reproducible | Apple M5, macOS 27.2 (26B123), 2026-11-09; Apple M5, macOS 27.2.1 (26B131), 2026-11-11 |
| CER, median | Vision (38 locales) | 0.002 | reproducible | Apple M5, macOS 27.2 (26B123), 2026-11-09; Apple M5, macOS 27.2.1 (26B131), 2026-11-11 |
| Truncation precision / recall, pooled | Vision (38 locales) | 0.989 / 0.871 | reproducible | Apple M5, macOS 27.2 (26B123), 2026-11-09; Apple M5, macOS 27.2.1 (26B131), 2026-11-11 |
| Median ms per image | Vision (38 locales) | 25 (under load) | reproducible | Apple M5, macOS 27.2 (26B123), 2026-11-09; Apple M5, macOS 27.2.1 (26B131), 2026-11-11 |
| Check accuracy, median / lowest | Tesseract fallback (23 locales) | 99.27% / 84.31% (fa) | reproducible | Apple M5, macOS 27.2 (26B123), 2026-11-09; Apple M5, macOS 27.2.1 (26B131), 2026-11-11 |
| Fit recall, lowest | Tesseract fallback (23 locales) | 0.372 (fa) | reproducible | Apple M5, macOS 27.2 (26B123), 2026-11-09; Apple M5, macOS 27.2.1 (26B131), 2026-11-11 |
| CER, median | Tesseract fallback (23 locales) | 0.005 | reproducible | Apple M5, macOS 27.2 (26B123), 2026-11-09; Apple M5, macOS 27.2.1 (26B131), 2026-11-11 |
| Truncation precision / recall, pooled | Tesseract fallback (23 locales) | 1.000 / 0.810 | reproducible | Apple M5, macOS 27.2 (26B123), 2026-11-09; Apple M5, macOS 27.2.1 (26B131), 2026-11-11 |
| Median ms per image | Tesseract fallback (23 locales) | 105 (under load) | reproducible | Apple M5, macOS 27.2 (26B123), 2026-11-09; Apple M5, macOS 27.2.1 (26B131), 2026-11-11 |
| Overlap with element boxes (`--boxes`), precision / recall, overlaps of 4 px and more: text over text; text over an icon or image | Vision (12 languages) | 0.908 / 0.622; 0.913 / 0.778 | [reproducible](docs/BENCHMARKS.md#overlap-from-element-boxes) | Apple M5, macOS 27.2.1 (26B131), 2026-11-16 |
| Overlap without boxes (OCR only), precision / recall, overlaps of 4 px and more (experimental: under the gate) | Vision (12 languages) | 1.000 / 0.025 | [reproducible](docs/BENCHMARKS.md#overlap-without-boxes) | Apple M5, macOS 27.2.1 (26B131), 2026-11-11 |
| Line recall on real screenshots, pooled | Vision / Tesseract (474 screenshots, 8 locales) | 98.50 / 74.23% | [study](docs/BENCHMARKS.md#real-screenshots) | Apple M5, macOS 27.2 (26B123), feasibility study, 2026-10-29 |
| Check accuracy on real screenshots | Vision, Tesseract for Greek (189 checks) | 99.47% | [study](docs/BENCHMARKS.md#real-screenshots) | Apple M5, macOS 27.2 (26B123), feasibility study, 2026-10-30 |
| Median ms per full-resolution phone screenshot, idle | Vision / Tesseract | 58 / 230 ms | [study](docs/BENCHMARKS.md#real-screenshots) | Apple M5, macOS 27.2 (26B123), feasibility study, 2026-10-29 |
| Energy per screenshot above idle | Vision / Tesseract | about 0.3 / 1.1 J | [study](docs/BENCHMARKS.md#energy) | Apple M5, macOS 27.2 (26B123), feasibility study, 2026-10-30 |
| Check accuracy, LLM APIs | 6 Claude and GPT models | 98.41-100% | [study](docs/BENCHMARKS.md#llm-apis) | Apple M5, macOS 27.2 (26B123), feasibility study, 2026-10-30 |
| Median ms per check, LLM APIs | 6 Claude and GPT models | 1300-3220 ms | [study](docs/BENCHMARKS.md#llm-apis) | Apple M5, macOS 27.2 (26B123), feasibility study, 2026-10-30 |
| USD per 1000 checks, LLM APIs (list prices of 2026-10-30) | 6 Claude and GPT models | 0.19-8.45 | [study](docs/BENCHMARKS.md#llm-apis) | Apple M5, macOS 27.2 (26B123), feasibility study, 2026-10-30 |
| Median ms per check, coding agents | Codex, Cursor (3 models) | 8620-15490 ms | [study](docs/BENCHMARKS.md#coding-agents) | Apple M5, macOS 27.2 (26B123), feasibility study, 2026-10-30 |
| Agent tokens, one check verdict vs the screenshot | catscan | 36x fewer | [study](docs/BENCHMARKS.md#agent-tokens) | Apple M5, macOS 27.2 (26B123), feasibility study, 2026-10-29 |
| e2e suite slowdown with OCR running beside it | Vision | under 1% | [study](docs/BENCHMARKS.md#beside-an-e2e-suite) | Apple M5, macOS 27.2 (26B123), feasibility study, 2026-10-29 |

**Coverage** (generated): 61 locales recorded, every number measured on synthetic images drawn by Core Text, not on device screenshots. Vision (38): ar, ars, ca, cs, da, de, en, es, eu, fi, fil, fr, gl, hi, id, it, ja, ko, lb, mr, ms, nb, nl, nn, no, pl, pt-BR, ro, ru, sv, th, tr, uk, vi, yue-Hans, yue-Hant, zh-Hans, zh-Hant. Tesseract fallback (23): be, bg, bs, cy, el, et, fa, ga, he, hr, hu, hy, is, ka, lt, lv, mk, mt, sk, sl, sq, sr, sr-Latn.

**Under the 98% gate:** fa 84.31% (Tesseract, partial), hy 96.56% (Tesseract, partial), cs 96.67% (Vision, partial), sq 97.15% (Tesseract, partial), mt 97.50% (Tesseract, partial), ars 97.67% (Vision, partial), mr 97.85% (Vision, partial). Every other locale measures at or above 98% check accuracy.

**Recorded twice, the later record counts:** ar, da, nl, no, nb, sv, fi (`27.2.1` over `27.2`).

- Rerun (full, about 1.5 h on an M5): `npm run bench -- --record`, then `npm run bench:table`. Timing depends on the chip and load; the summary prints your numbers next to the reference run.
- Rerun (quick, a few minutes, compared with the recorded quick run): `npm run bench -- --quick`.
- Check that this table matches the committed results (Node only): `npm run bench:check`.
<!-- bench:end -->

## Updating

Move every `@catscan/` package, CI pin, MCP config and skill together: `catscan-upgrade` does it and shows which findings change ([`docs/recipes/upgrade.md`](docs/recipes/upgrade.md)). `catscan doctor` tells you when a newer version is out.

## Commercial services

Need help fitting catscan into your QA or localization pipeline, or a check it does not have yet? Write to [sales@gatalife.com](mailto:sales@gatalife.com).

## License

Apache-2.0: [`LICENSE`](LICENSE) and [`NOTICE`](NOTICE). Release notes: [`CHANGELOG.md`](CHANGELOG.md). Bugs and
requests: [GitHub issues](https://github.com/gatalifeltd/catscan/issues); how to contribute, report a vulnerability
and use the name: [`CONTRIBUTING.md`](https://github.com/gatalifeltd/catscan/blob/main/CONTRIBUTING.md),
[`SECURITY.md`](https://github.com/gatalifeltd/catscan/blob/main/SECURITY.md) and
[`TRADEMARKS.md`](https://github.com/gatalifeltd/catscan/blob/main/TRADEMARKS.md).
