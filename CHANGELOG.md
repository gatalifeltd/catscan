# Changelog

All notable changes to catscan, newest first. catscan was developed privately before its first public version; earlier versions are not listed.

## [1.0.10] - 2026-12-04

### Added
- `--then` runs several checks on the same screenshots in one command (`catscan untranslated shots/de --locale de ... --then truncated --boxes shots/de --then formats`), and each image is read with Vision once instead of once per check. Each check prints what it prints alone and keeps its own `--results`, `--report` and `--junit` files; a check without paths takes the previous check's paths and input options; the exit code is the most severe check's. Every check is validated before any image is read. On 212 phone screenshots, `truncated`, `overlap` and `formats` as one chain made 2 Vision reads per image instead of 4 (overlap's stacked-text check needs its own read without language correction), with the same output.
- A `serve` process shares Vision reads: a request on the same image bytes, locale and read kind as an earlier one gets its read instead of a new one, with the same result. The Playwright matchers on an unchanged page and MCP tools on the same file read it once. `CATSCAN_READ_CACHE=<n>` sets how many reads a process keeps (default 64), `0` turns sharing off; `new Server({ readCache })` in `@catscan/core-js`.
- `catscan pseudo <base catalog> --variant longest` writes one more locale, `en-XL`, that holds for each key the widest real translation among the project's locales of one script (`ru-XL` for Cyrillic, `el-XL` for Greek). Capture the app once in `en-XL` and run `truncated` and `fit`: on a synthetic benchmark of 12 Latin locales, one `en-XL` run caught 91% of the cut and wrapped labels the 12 single-locale runs found (90% for Cyrillic), plus 6 rows that overflow only when every label takes its widest translation.
- Width is measured, not counted: `--font <file>` uses the app's `.ttf`, `.otf` or `.ttc` advances, else a built-in width model. `--locales` limits the candidates, `--script` picks another script, `--picks <file>` records which locale each key came from.
- Only safe text is picked: a translation whose placeholders, ICU variables or markup tags differ from the base is skipped and counted, `%d` and `%lld` count as different, and `.xcstrings` device variations and substitutions are checked too; an empty translation counts as none; plural forms follow the output locale's rules in `.xcstrings`, Android `<plurals>` and i18next `_one`/`_other` keys. A `%.*f` placeholder is one unit, so a plural form may leave it out but never keep only part of it, and an intentionally empty `zero` form stays empty.
- No output or picks path replaces a real translation, the source strings, another String Catalog or the `--font` file, with or without `--force`; a rerun replaces its own output and picks file, also when a namespace is named like a language (`nav`, `id`, `it`). That includes its own output named like a language (`Nav.json`) while its strings are still ones the base and its sibling locales hold; a file named for one of the project's languages or its region (`de-AT.json` beside `de`) is never replaced. A folder given as `--out` is refused before any work, with the file path to pass; a String Catalog copy that no longer matches its input names the strings that differ, and the hint never deletes first.
- A file beside the base that is no translation of it, an untranslated copy (`bak.json`) or a file whose keys are mostly not the base's (`new.json`), is left out and named in a warning with the `--locales` command that reads it anyway.
- An Android `<plurals>` keeps its comments and item attributes in the generated catalog.
- The Playwright example generates `en-XL.json` beside `en-XA.json` on every run.
- The test-speedup skill finds four more causes of slow suites with a new script, `suite-time.mjs`: bytes sent into a page or over IPC as a JSON number array (40-50x slower than base64), one unit test file that sets the suite's wall time, a run time written in a test comment, and one test that walks every configuration on one worker. Durations come from Vitest's and Jest's own caches, so the scan needs no test run. Its budget mode fails a file that grows past its recorded duration, so a slow file is caught when it happens instead of in a comment that drifted.

### Behavior changes
- `exit-code` pseudo-out-folder: `catscan pseudo` with a folder as `--out` is refused before any work with `output-write-failed` (exit 2, usage) and `--out <folder>/<catalog file>` in the hint. Before, it exited 2 with `output-exists`, and with `--force` 4 at the write with the system's EISDIR text and a hint about folder permissions. Opt out: none; pass a file path.
- `protocol` serve-protocol-25: `catscan-core serve` speaks protocol 25, takes `--read-cache <n>` and announces `read_cache` in its ready line. Opt out: none; upgrade a client that drives the core directly together with it.
- `default-on` layout-private-use-locales: under `--layout '{locale}/{screen}'`, a folder named for a private-use region of a known language (`en-XL`, `en-XA`) is that locale's screens; before, those screens were skipped, so a run that has them can now turn red. Opt out: none; keep such screens outside the layout.
- `cli` pseudo-namespace-layout: `catscan pseudo locales/en/ui.json` (a namespace named like a language tag) writes `locales/en-XA/ui.json` when `en` and another folder holding `ui.json` are language names (`src/en.json` beside `lib/en.json` stays flat); before, it was read as a flat catalog and written to `locales/en/en-XA.json`. Opt out: `--out <path>`.

### Docs
- The CLI reference has a section on several checks in one run; the README, the Maestro example and recipe, the pseudo and Playwright recipes and the catscan-adopt skill run their checks as one chain; the package READMEs say reads are shared.
- The CLI reference and the pseudo-localization recipe have a section on the longest-translation locale: which locales take part, width, safe values, plurals, the picks file and the `fit` catalog template; the CI recipe names `en-XL` as the quick first signal where capturing every locale is costly; BENCHMARKS has the measurement.

## [1.0.9] - 2026-12-03

### Maintenance
- Development dependencies only: the repository's own Jest test tooling resolves glob 15.0.0 and minimatch 11.0.10 through npm `overrides`, which clears the glob and minimatch advisories `npm audit` reported for it (GHSA-3g3m-2fjr-6pw4, GHSA-qxr8-q827-836c, GHSA-g3hv-75wg-m249, GHSA-c859-jr93-m5j4). A test runs the real Jest through each place it calls glob or minimatch. The published packages and their dependencies do not change.

## [1.0.8] - 2026-12-03

### Added
- `catscan fit --reasons unit-split` finds a number on one row of a label and its unit, `%` or currency sign on the next (`5` / `mg`, `120/80` / `mmHg`, `9,99` / `€`, `50` / `%`), or a currency sign that ends a row before its amount (`R$` / `9,90`). A dose, alarm limit or price read without its unit is misread, and German, French, Russian and other languages put a space there that a longer translation wraps at. It needs element boxes. Units are CLDR unit symbols in the screen's language and English plus common medical ones (`mcg`, `IU`, `mEq`, `bpm`); a line break the text asks for (a `<br>` between value and unit) is not reported. Each finding says what the string holds between the two parts (`separator`: a plain space, a no-break space, a thin space or nothing) and the fix: a no-break space, U+00A0 or U+202F. Severity `major`. It is experimental: on the synthetic set its precision is 0.990 and its recall 0.861, below the 0.90 bar, because Vision does not read a row that holds a sign alone ([BENCHMARKS](docs/BENCHMARKS.md#fit-unit-split)); run it with `--experimental` or name it in `--reasons`.
- The MCP tool `find_fit_issues` takes `unit-split` in `reasons`.
- The catscan-adopt skill proposes `unit-split` for apps that show doses, vital signs, prices or percentages.

### Behavior changes
- `default-on` fit-experimental-unit-split: A `fit --experimental --boxes` run, and the MCP tool `find_fit_issues` with boxes and no `reasons`, also report `unit-split`, so they can turn red. Opt out: name the reasons in `--reasons`, or list the element in `--allow`.
- `protocol` serve-protocol-24: `catscan-core serve` speaks protocol 24 and takes the `fit` reason `unit-split`. Opt out: none; upgrade a client that drives the core directly together with it.
- `output` fit-needs-boxes-names: the `wrap-needs-boxes` message names the reasons of the run that need element boxes (`wrapped and unit-split need element boxes`) and its hint keeps the run's `--reasons`. Opt out: none.

### Docs
- The CLI reference has a section on numbers split from their unit: what counts, the hint per separator and where the fix lives in strings and code. The README, the Playwright, MCP and catscan-adopt pages and the report legend name the new reason.

## [1.0.7] - 2026-12-03

### Added
- `catscan boxes xcuitest` reads the page source the Appium XCUITest driver returns by default (`driver.getPageSource()`, XML), and `catscan boxes uiautomator` reads the one the UiAutomator2 driver returns, whose tags are named after view classes. An Appium suite saves the page source as it is, with no `description` format on iOS and no tag rename on Android; dumps saved with the rename still convert. In the iOS page source an identifier equal to its label is reported as the label only, so that element has no `id`; the `description` format keeps it.

### Changed
- A dump with nothing to convert stops `catscan boxes` with `invalid-dump` and exit 2: an Android dump with no element that has bounds, an iOS dump with nothing below the Window, or an XCUITest or UiAutomator dump whose every element is off the screen or has no size. An Android page source saved without the tag rename used to convert to an empty file with exit 0, so the checks that read it checked nothing. The other platform's dump names the right converter, and every hint is a command to run or the capture to fix.

### Behavior changes
- `exit-code` boxes-empty-dump: `catscan boxes` exits 2 with `invalid-dump` for a dump that has no element to convert, where it wrote an empty boxes file and exited 0. Opt out: none; save the dump after the screen has loaded.

### Docs
- The README opens with the cut label a UI test cannot see, and two recipes take an existing suite to that finding in CI: [XCUITest](docs/recipes/xcuitest.md) and [Appium](docs/recipes/appium.md) (WebdriverIO, Python and Java, iOS and Android).
- The capture guide's Appium section saves the page source as the driver returns it, one folder per platform.

## [1.0.6] - 2026-12-01

### Fixed
- The MCP server works in Cursor. Cursor sends the open folders as plain paths where the MCP standard has `file://` URIs, catscan refused that reply, and as a Cursor plugin, started in the home folder, it answered every call with `no-roots`. It now takes both forms. In Cursor the open folders now come before `CATSCAN_MCP_ROOTS`, as in other clients that send roots; add a folder to the workspace to allow it.
- One workspace root that catscan cannot use no longer voids the others the client sent. It is named on the server's stderr.
- A client that does not announce changes to its workspace roots, such as Cursor or Claude Code, is asked for them on every call; the first answer was kept until the server restarted. When a client that gave roots fails to answer, or sends only roots catscan cannot use, that call is `no-roots` and can be retried.
- A relative path that exists in two or more workspace roots is an `ambiguous-path` error that names the files; the first root won. In a client with several open folders the first one could be another project.
- The `no-roots` message says why no workspace root is used: the client sends none, sent an empty list, sent none that catscan can use, or its reply failed. The hint starts with opening a project folder.

### Behavior changes
- `output` mcp-ambiguous-path: a relative path that exists in two or more allowed roots replies `ambiguous-path` instead of taking the first root. Opt out: pass the absolute path.
- `output` mcp-cursor-roots: in Cursor the open folders are used in place of `CATSCAN_MCP_ROOTS` and the server's working directory, so a path outside them replies `path-outside-root`. Opt out: none; add the folder to the workspace.
- `output` mcp-roots-asked-again: a client that does not announce changes to its workspace roots is asked for them on every call, and when a client that gave roots fails to answer or sends only roots catscan cannot use, that call replies `no-roots`. Opt out: none.

### Docs
- The MCP recipe says in which folder Claude Code, Codex and the Cursor plugin start the server and which of them send workspace roots. It said Cursor starts it in the project folder, which a plugin's server does not.

## [1.0.5] - 2026-11-30

### Added
- In Claude Code and Codex one install gives the agent the catscan MCP server and the skills. The `catscan` plugin now starts the server `npx -y @catscan/mcp@1.0.5` in Claude Code (the CLI and the desktop app's Code tab) and Codex, and the same folder is ready as a Cursor plugin (the Cursor Marketplace listing is pending). If you already have the plugin, updating it starts the server too; remove a `catscan` server you added by hand. Gemini CLI gets a catscan extension (`gemini extensions install https://github.com/gatalifeltd/catscan`) with the server and the screen-check text.
- The README and the MCP recipe have an Add to Cursor link and VS Code and VS Code Insiders install links for the server, and a config block each for Cline, Roo Code, Goose, OpenCode and Continue.
- The catscan-adopt skill finds the screenshots of Cypress, Selenium, WebdriverIO, Appium and Android UiDevice tests under their own names and wires them: how each one saves a screenshot and its element boxes, the page script for web tools, and which locales to run. `cy.screenshot` was listed as Playwright, Kotlin `device.takeScreenshot` as Detox, and the WebdriverIO and Selenium calls were not found.
- The catscan-upgrade skill also moves the pin in `.vscode/mcp.json`, `.roo/mcp.json`, `opencode.json` and `.continue/mcpServers/catscan.yaml`.

### Docs
- The README's Installation section gives two ways to install. In the terminal, `npm install -g @catscan/cli`, and every `catscan ...` command in the docs runs as written. In a project and in CI, `npm install --save-dev @catscan/cli`, and commands run as `npx @catscan/cli ...`, which uses the project's copy. Keep the global version the same as the project's.
- The first-run commands in the README, the CLI package README and the start page are written for the global install, and the CLI reference says to write `npx @catscan/cli` in place of `catscan` in a project.
- The Playwright, MCP and upgrade pages and the hints the matchers write use the same `npx @catscan/cli ...`, which also works when you installed only `@catscan/playwright` or `@catscan/mcp`: npx fetches the CLI. The upgrade page says how to check the versions in such a project, where `doctor` would check the fetched copy.
- No page tells you to run `npx catscan`: without catscan installed, npx looks that name up as an unrelated npm package. The docs check fails on it, on a bare `catscan <command>` in a CI example, and on another form on the Playwright and MCP pages. The package smoke test runs the first complete command of every doc page that has one in a code block, after a global install and after a project install of the CLI.
- The README and the capture guide show how catscan finds a label the app cut although the accessibility tree returns its full string.
- The CI page says which locales to run for which change, with no nightly schedule.
- The MCP recipe says how to remove a `catscan` server added by hand, which runs beside the plugin's server or replaces it, how to check that the server works, and what to try when it does not connect. A server that needs `env` settings is set up by hand.
- Every plugin, extension and MCP Registry description starts with the platform, saying that catscan runs on Apple silicon Macs only. On another host the server still starts, lists its tools and answers every call with `unsupported-platform`.
- The getting-started guide, the `@catscan/mcp` npm page and the catscan-upgrade skill use the plugin's server; the upgrade skill no longer re-adds a server the plugin manages.
- The capture guide has an Appium recipe for iOS and Android, run on a simulator and an emulator.
- Corrected capture steps: Android switches the locale with `cmd locale set-app-locales`, Cypress screenshots use `capture: 'viewport'`, WebdriverIO, Selenium and Cypress have the call that collects element boxes, XCUITest in CI sets the capture folder through `xcodebuild`, and the start page lists XCUITest, UiAutomator, Espresso and Appium.

### Changed
- Vision gets 90 s per image or video frame, up from 60 s, before `vision-timeout`. `CATSCAN_VISION_TIMEOUT` still overrides it, and a CI job timeout should stay above 720 s (3 x the deadline plus 150 s).

### Fixed
- `untranslated` reports a raw key that Vision reads with a space before its dot (`home.title` read as `home .title`); before, such a screen passed without a catalog. Without a catalog key, the line must be nothing but the key and lose the space when the image is read again with language correction off, so text written with that space (`type .help`, `edit .env`) is not reported in all but rare cases. That second read happens only on a screen with such a line; when it fails, times out or does not decide that line, the image is an error (exit 4: `recognition-failed` or `vision-timeout`). It does not run on Tesseract reads.

### Behavior changes
- `output` raw-key-space-before-dot: `untranslated` reports a line that is a key with one space before its dot (`home .title`) as `raw-key`, so a run that passed can now fail, or end in an error (exit 4) when the line cannot be read again. Opt out: `--allow` with the line.
- `output` vision-timeout-90: an image or video frame gets 90 s in Vision before `vision-timeout`, up from 60 s, so a stuck screen takes longer to fail. Opt out: `CATSCAN_VISION_TIMEOUT=60`.

## [1.0.4] - 2026-11-27

### Docs
- Every npm package has a README on its npm page: what the package is, how to install it, a minimal working example, the requirements and links to the full docs. `@catscan/cli-darwin-arm64` says it is installed by the other packages and is not meant to be installed directly.
- Each npm package's description says what the package does; those of `@catscan/cli`, `@catscan/mcp` and `@catscan/playwright` also say they run on Apple silicon Macs, locally or on macOS CI runners. The keywords add the repository topics that apply to each package, so the packages show up in npm search for UI, text and localization testing, screenshot testing, Playwright, MCP and coding agents.
- The README's Installation section says which package to install for each case: the CLI for screenshots and CI, `@catscan/playwright` for Playwright tests, and the MCP server or the plugin for coding agents. It also says that `doctor` only checks the machine.
- Web teams without Playwright (Cypress, Selenium, WebdriverIO) get a path: save screenshots with their tool, run the CLI on the folder, and for truncation and overlap run the page script through the tool's execute-script call and convert the result with `catscan boxes playwright`.
- Every command in the docs, the package READMEs and the Playwright matcher hints uses `npx -p @catscan/cli catscan`. It uses the project's installed CLI, and it also works where only `@catscan/playwright` or `@catscan/mcp` is installed.
- Smaller fixes: the first run no longer uses a Desktop glob; the Playwright example explains `readyText`; the MCP setup shows a concrete version; the Maestro recipe installs before its first command and clones the repository for its example; the agent-skills recipe no longer says the packages are unpublished.

## [1.0.3] - 2026-11-27

### Docs
- The README opens with what catscan checks (truncated and overlapping text, missing strings and raw keys, untranslated and wrong-language text, number, date and price formats), where it runs (locally on Apple silicon Macs, screenshots never leave the machine) and how Playwright tests and mobile test tools use it.
- The README "Works with" entry for Playwright names what the matchers check in browser-rendered text, Canvas and WebGL included: missing text, truncation, overlap and untranslated strings.

### Changed
- The repository's CI runs the full test suite on every macOS and Node line catscan supports (macOS 15 and 26, Node 22 and 26), and every release passes it before its packages are published to npm.

## [1.0.2] - 2026-11-26

### Fixed
- `@catscan/playwright`: an error message that holds a very long run of dots followed by other text no longer stalls the test run while catscan formats it; trailing dots are now trimmed in linear time.
- Release tooling: a malformed `VERSION` file is reported as a problem instead of crashing the version bump.
- Benchmark scripts escape locale names, heredoc words and Android string backslashes correctly.

## [1.0.1] - 2026-11-26

### Docs
- The README opens with a "Works with" section: Playwright, Maestro, XCUITest, UIAutomator and Espresso element dumps, screenshots from any tool, the ready CI files and the coding agents catscan supports.
- CONTRIBUTING says pull requests are turned off and issues are the way to report bugs, wrong OCR and feature requests.

### Fixed
- The repository's own unit tests run green from a fresh clone: two helper scripts the Maestro end-to-end and package smoke scripts import now ship with them, and tests that need maintainer-only files skip outside the maintainers' checkout.

## [1.0.0] - 2026-11-26

The first public release. From this version on, catscan follows semantic versioning. A breaking change to the CLI, its exit codes and JSON output, the results schema, the MCP tools or the library API comes only in a new major version.

### Added
- `@catscan/cli`: checks the text on app and game screenshots with Apple's Vision framework on the Neural Engine, on your Mac, and returns `PASS` or `FAIL`, an exit code for CI and `--json` for agents. Apple silicon, macOS 15 or later, Node 22 or later; the binary is signed and notarized.
- Checks: `check --present / --absent` with keys from JSON, `.strings`, `.xcstrings`, `strings.xml`, TypeScript and JavaScript catalogs; `untranslated` (untranslated strings, raw keys, unfilled placeholders, wrong language); `truncated` (ellipsis, clipped by view or screen edge, short of its catalog string, drawn past its element); `overlap` (text over text, over icons and controls, stacked screens); `formats` (numbers, dates, prices and store currencies); `contrast`; `pseudo` and `--pseudo`; `--text-size` for large system text; `video` for text in recordings. `fit` and busy-image contrast are experimental.
- Runs: coverage with `--expect-locales`, `--expect-screens` and `--expect-devices`; changed-only review with `--baseline`; `--known` to fail only on new findings; `results merge` for sharded runs; `boxes` for element boxes from UI tests; an offline HTML report with a locale x screen matrix.
- Readers: Vision first, Tesseract for the languages Vision cannot read when it is installed, and the agent's own model when catscan cannot decide; every result names its reader.
- `@catscan/playwright` matchers (`toShowText`, `toHaveNoTruncation`, `toHaveNoOverlap`, `toHaveNoUntranslated`), the `@catscan/mcp` server for coding agents, `@catscan/core-js` for Node, and the `catscan` agent plugin with the `screen-check`, `catscan-adopt`, `catscan-upgrade` and `test-speedup` skills.
- `catscan doctor` checks the install and says when a newer version is out; the check is off with `--offline`, `CATSCAN_NO_UPDATE_CHECK=1` or in CI.
