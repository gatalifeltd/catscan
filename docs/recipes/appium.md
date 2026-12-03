# catscan with Appium

A label the app cuts to `Benachrichtigung...` still reads as `Benachrichtigungseinstellungen` in the page source, so
an Appium test that asserts on its text passes. catscan compares the text drawn on the screenshot with the string
the element holds and reports the cut. This recipe takes an existing Appium suite (iOS with the XCUITest driver,
Android with the UiAutomator2 driver) to that verdict in CI. It needs a Mac with Apple silicon for the check; the
Appium run itself can be anywhere that saves files the Mac can read.

## Install

```bash
npm install -g @catscan/cli
```

In a project or CI write `npx @catscan/cli` instead of `catscan`.

## 1. Save the screenshot and the page source

Start the session in the locale under test (`appium:language` and `appium:locale` capabilities). Once a screen has
settled, save its screenshot and the page source exactly as the driver returns it, one folder per platform and
locale, so the iOS and Android shots of a screen never overwrite each other.

WebdriverIO:

```js
import { mkdirSync, writeFileSync } from 'node:fs'

const dir = `shots/${driver.isIOS ? 'ios' : 'android'}/de`
mkdirSync(dir, { recursive: true })
await driver.saveScreenshot(`${dir}/settings.png`)
writeFileSync(`${dir}/settings.${driver.isIOS ? 'xcui' : 'uia'}.xml`, await driver.getPageSource())
```

Python (Appium Python client):

```python
import os

platform = driver.capabilities['platformName'].lower()
folder = f'shots/{platform}/de'
os.makedirs(folder, exist_ok=True)
driver.save_screenshot(f'{folder}/settings.png')
ext = 'xcui' if platform == 'ios' else 'uia'
with open(f'{folder}/settings.{ext}.xml', 'w', encoding='utf-8') as f:
    f.write(driver.page_source)
```

Java (Appium Java client): the same two calls, `driver.getScreenshotAs(OutputType.FILE)` and `driver.getPageSource()`,
written to the same names. The Java form was not run.

Use one stable screen name per screen (`settings`, `checkout`) in every locale. Do not run `adb shell uiautomator dump`
while the Appium session is open: it fails.

## 2. Convert the page sources

iOS page sources are in points and convert on their own; Android ones are in screen pixels and need the screenshot:

```bash
for f in shots/ios/de/*.xcui.xml; do catscan boxes xcuitest "$f" > "${f%.xcui.xml}.boxes.json" || break; done
for f in shots/android/de/*.uia.xml; do catscan boxes uiautomator "$f" --image "${f%.uia.xml}.png" > "${f%.uia.xml}.boxes.json" || break; done
```

Keep only the loop of each platform the suite runs: a loop over a folder that does not exist fails. `|| break` stops a loop at the first page source that fails. A page source catscan cannot use (the other platform's, or one taken before the screen loaded, with no elements)
stops `catscan boxes` with `invalid-dump`, exit 2, and a hint with the command or capture that fixes it.

## 3. Check

```bash
catscan truncated shots/ios/de --locale de --boxes shots/ios/de
catscan truncated shots/android/de --locale de --boxes shots/android/de
```

On the sample app's settings screen, whose German label the app ellipsizes on purpose, the iOS run prints:

```
FAIL  shots/ios/de/settings.png
  major/medium  truncated (ellipsis) "Benachrichtigung..." at [0.041, 0.1817, 0.3659, 0.0189] in notifications-label [0.0398, 0.1762, 0.3682, 0.024], expected "Benachrichtigungseinstellungen"
1 image: 0 pass, 1 fail (0.2 s)
catscan: counts: 0 pass, 1 fail, 0 needs-reader, 0 unsupported, 0 error
```

and the Android run the same finding with Android's boxes. The command exits 1.

`ellipsis` is a line that ends in an ellipsis its element's string does not have; `prefix` is a line that stops
short of that string with no ellipsis. Each finding names the element's id and the full string it expected. The same
sidecars feed `catscan overlap` (text over text or over an icon), `catscan fit` and `catscan contrast`
([cli.md](../cli.md#boxes)).

## In CI

Run the conversion and the check in a job on a Mac with Apple silicon ([CI recipe](ci.md#runners)), after the job
that runs the Appium suite and hands over the `shots/` folder. In the script, `set -e` makes the first failed
conversion stop the job; keep only the loop of each platform the suite runs:

```bash
set -e
for f in shots/ios/de/*.xcui.xml; do npx @catscan/cli boxes xcuitest "$f" > "${f%.xcui.xml}.boxes.json"; done
for f in shots/android/de/*.uia.xml; do npx @catscan/cli boxes uiautomator "$f" --image "${f%.uia.xml}.png" > "${f%.uia.xml}.boxes.json"; done
npx @catscan/cli truncated shots --locale de --boxes shots --junit catscan.xml
```

Exit 0 is a pass, 1 a finding, 2 a usage error such as a page source catscan cannot read, 4 an input it could not
read ([exit codes](../cli.md#exit-codes)). Given the `shots` folder, catscan finds each screenshot's sidecar at the
same path under `--boxes shots` (`shots/ios/de/settings.boxes.json`). `--junit` writes a report the CI's test tab shows.

## Troubleshooting

- **`invalid-dump: ... <hierarchy> is an Android page source`** (or `<AppiumAUT> is an iOS page source`): the file
  went to the other platform's converter. The hint is the right command.
- **`invalid-dump: ... no element with bounds`**, **`no element with a frame below the Window`** or **`no element on
  the screen`**: the page source was saved before the screen loaded. Save it after the wait for the screen's key element.
- **A finding names no element id where your test sets one:** on iOS the driver reports an identifier that equals its
  label as the label only. Save `driver.execute('mobile: source', { format: 'description' })` as
  `<screen>.xcui.txt` instead; `catscan boxes xcuitest` reads it too and keeps the id.
- **Page sources saved with a tag-rename workaround** still convert.

## Versions

Run on 2026-12-03 with Appium 4.0.2, XCUITest driver 13.8.5 (iOS 27.2 simulator), UiAutomator2 driver 10.4.2
(Android 16 emulator), WebdriverIO 10.2.0 and Appium Python client 6.7.0, on the sample apps in
[`examples/maestro/`](../../examples/maestro/) built with `FAULTS=1`. Real devices and the Java client were not run.
