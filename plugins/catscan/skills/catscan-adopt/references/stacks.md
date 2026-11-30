# Stacks: capture and boxes per producer

`surfaces.md` says which surface a point gets; this file says how each stack below saves a screenshot and its element
dump. `<v>` as in `surfaces.md`. Every stack here uses the CLI step. Shots land in `shots/<locale>/<screen>.png`, the same
`<screen>` in every locale, never scaled or cropped; the dump sits beside its shot with the same base name.

| Producer (find-points) | Stack | Section | Boxes source |
| --- | --- | --- | --- |
| `cypress-screenshot` | Cypress | Web tools | `collect.cjs`, `boxes playwright` |
| `selenium-screenshot` | Selenium; the Appium clients for Python, Java, C# and Ruby share its calls | Web tools, or Appium for a mobile session | as the section says |
| `webdriverio-screenshot`, `webdriverio-visual` | WebdriverIO, in a browser or through Appium | Web tools, or Appium for a mobile session | as the section says |
| `android-uidevice` | UiAutomator and Espresso tests | Android UiDevice | window hierarchy, `boxes uiautomator --image` |
| `xcuitest-screenshot` | XCUITest | XCUITest | `debugDescription`, `boxes xcuitest` |

Open the runner's config before you pick a section: `platformName` iOS or Android with `appium:` capabilities means Appium;
a browser name means web. The label of `takeScreenshot()` without an import follows the variable's name, and Nightwatch's
`browser.saveScreenshot` reads the same as WebdriverIO's, so the config decides, never the label. A call that returns the
image (`takeScreenshot()`, `get_screenshot_as_png()`, `GetScreenshot()`, `getScreenshotAs(OutputType.FILE)`) is a point only
when a later line writes it to a file; that path is the shot.

## Web tools

Copy `<skill-dir>/scripts/collect.cjs` into the project's test folder in the point's diff; it runs in the page and needs
no package. Take the screenshot of the viewport, then run it at once, with no scroll or resize between the two.

Selenium (JavaScript, in the async test):

```js
const { mkdirSync, writeFileSync } = require('node:fs')
const { collect } = require('./collect.cjs')
mkdirSync('shots/de', { recursive: true })
writeFileSync('shots/de/home.png', await driver.takeScreenshot(), 'base64')
writeFileSync('shots/de/home.pw.json', JSON.stringify(await driver.executeScript(collect)))
```

Selenium in another language: pass the string `const module = {};` + the text of `collect.cjs` + `return collect();` to
`execute_script` (Python, Ruby), `executeScript` (Java, Kotlin) or `ExecuteScript` (C#) and write the returned object as JSON.

WebdriverIO (`browser.saveScreenshot` writes the file):

```js
import { mkdirSync, writeFileSync } from 'node:fs'
import { collect } from './collect.cjs'
mkdirSync('shots/de', { recursive: true })
await browser.saveScreenshot('shots/de/home.png')
writeFileSync('shots/de/home.pw.json', JSON.stringify(await browser.execute(collect)))
```

Cypress (its default capture is the full page, which matches no viewport box, so `capture: 'viewport'` is required):

```js
const { collect } = require('../collect.cjs')
let png
cy.screenshot('de/home', { capture: 'viewport', overwrite: true, onAfterScreenshot: (_el, shot) => { png = shot.path } })
cy.window().then((win) => win.eval(`(${collect})()`)).then((dump) =>
  cy.writeFile(png.replace(/\.png$/, '.pw.json'), JSON.stringify(dump)))
```

Cypress saves under `<screenshotsFolder>/<spec path>/`, and that path is shorter when one spec runs alone, so the dump takes
the path Cypress reports, and each `<spec path>/de` folder is checked with
`--locale de`. Without `overwrite: true` Cypress adds ` (1)` to a repeated name.

Convert and check, per locale folder:

```sh
for f in shots/de/*.pw.json; do npx @catscan/cli@<v> boxes playwright "$f" > "${f%.pw.json}.boxes.json"; done
npx @catscan/cli@<v> truncated shots/de --locale de --boxes shots/de --results catscan-truncated-de.json
```

`overlap`, `fit` and `contrast` take the same `--boxes`. A screenshot of one element, or of the full page, gets no boxes:
check it without `--boxes`. A visual comparison (`webdriverio-visual`) stays as it is; the catscan check goes beside it on a
shot saved by `saveScreenshot`. Every Chromium the change launches on macOS gets `--use-angle=metal`.

Run on headless Chrome 158 (Selenium 4.54.0, WebdriverIO 10.2.0, Cypress 16.4.0, JavaScript): each capture gave the cut
label as a `truncated` finding. Selenium in other languages was not run.

## Appium

Start the session in the locale under test (`appium:language`, `appium:locale`). Once the screen has settled (longer
after a rotation), save the screenshot and the dump. iOS (XCUITest driver): the `description` format is the dump catscan
reads, the default page source XML is not:

```js
import { mkdirSync, writeFileSync } from 'node:fs'
mkdirSync('shots/de', { recursive: true })
await driver.saveScreenshot('shots/de/settings.png')
writeFileSync('shots/de/settings.xcui.txt', await driver.execute('mobile: source', { format: 'description' }))
```

Android (UiAutomator2 driver): the page source names its tags after view classes and catscan reads `node` tags, so rename
them; a `dump-no-text` warning means they were not renamed. Never run `adb shell uiautomator dump` while the session is
open, it fails:

```js
import { mkdirSync, writeFileSync } from 'node:fs'
mkdirSync('shots/de', { recursive: true })
await driver.saveScreenshot('shots/de/settings.png')
const dump = (await driver.getPageSource()).replace(/<(\/?)(?!hierarchy\b|\?)[\w.$]+/g, '<$1node')
writeFileSync('shots/de/settings.uia.xml', dump)
```

The examples are WebdriverIO's. Other clients have the same steps under their own names: in Python `driver.save_screenshot(path)`,
`driver.execute_script('mobile: source', {'format': 'description'})` and `driver.page_source`; in Java `getScreenshotAs`,
`executeScript` and `getPageSource`. The tag rename is the same regular expression with
the client language's replacement: `r'<\1node'` in Python, `'<\1node'` in Ruby, `"<$1node"` in Java and C#. Convert as in
XCUITest (`.xcui.txt`) and Android UiDevice (`.uia.xml`). Run with WebdriverIO on an iOS simulator and an Android emulator; real devices and the other clients were not run.

## Android UiDevice

```kotlin
dir.mkdirs()
check(device.takeScreenshot(File(dir, "$screen.png")))
device.dumpWindowHierarchy(File(dir, "$screen.uia.xml"))
```

`dir` is `File(targetContext.getExternalFilesDir(null), "catscan/de")`, one folder per locale, so no locale pulls another's files. A Gradle connected test task can uninstall the app when
it ends, and its files go with it: install both APKs, run them with `adb shell am instrument`, then pull. Switch the
locale with the suite's own setup or `adb shell cmd locale set-app-locales <package> --locales de` (API 33 or later).
Empty that folder before a rerun of the same locale. Not run as written here.

```sh
adb pull /sdcard/Android/data/<package>/files/catscan/de/. shots/de/
for f in shots/de/*.uia.xml; do npx @catscan/cli@<v> boxes uiautomator "$f" --image "${f%.uia.xml}.png" > "${f%.uia.xml}.boxes.json"; done
```

## XCUITest

`XCUIScreen.main.screenshot()` beside `app.debugDescription` written to `<screen>.xcui.txt`, in one helper that writes to
the folder `CATSCAN_CAPTURE_DIR` names (`TEST_RUNNER_CATSCAN_CAPTURE_DIR="$PWD/shots/de" xcodebuild test ...`), with the app
launched by `-AppleLanguages "(de)" -AppleLocale de_DE`. Convert: `boxes xcuitest <screen>.xcui.txt` (no `--image`). Not run as written here.

## Which locales to run

Check the shots a run already takes; propose no schedule of its own. Where capturing a locale is slow (simulators,
emulators, devices), the plan says which locales run when, and `--expect-locales` lists those:

| What changed | Locales to capture |
| --- | --- |
| One locale's strings | That locale |
| Layout, components, fonts | The base locale, a pseudo locale, the language with the longest strings, one locale per script shipped |
| A release candidate | Every locale |
