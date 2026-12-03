# catscan with XCUITest

A label the app cuts to `Benachrichtigung...` still reads as `Benachrichtigungseinstellungen` through
`XCUIElement.label`, so a UI test that asserts on its text passes. catscan compares the text drawn on the
screenshot with the string the element holds and reports the cut. This recipe adds one helper to an existing XCUITest
suite and takes it to that verdict in CI, on a Mac with Apple silicon.

## Install

```bash
npm install -g @catscan/cli
```

In a project or CI write `npx @catscan/cli` instead of `catscan`.

## 1. Save the screenshot and the element dump

Add this helper to the UI test target. It writes the screenshot and `debugDescription` (every element with its frame
and label) into the folder `CATSCAN_CAPTURE_DIR` names, and does nothing when the variable is not set:

```swift
func capture(_ app: XCUIApplication, _ screen: String) throws {
    guard let dir = ProcessInfo.processInfo.environment["CATSCAN_CAPTURE_DIR"] else { return }
    let base = URL(fileURLWithPath: dir).appendingPathComponent(screen)
    try FileManager.default.createDirectory(at: base.deletingLastPathComponent(), withIntermediateDirectories: true)
    try XCUIScreen.main.screenshot().pngRepresentation.write(to: base.appendingPathExtension("png"))
    try app.debugDescription.write(to: base.appendingPathExtension("xcui.txt"), atomically: true, encoding: .utf8)
}
```

Launch the app in the locale under test and call the helper once the screen has settled, after your existing wait for
its key element:

```swift
let app = XCUIApplication()
app.launchArguments += ["-AppleLanguages", "(de)", "-AppleLocale", "de_DE"]
app.launch()
app.buttons["next"].tap()
XCTAssertTrue(app.buttons["play"].waitForExistence(timeout: 10))
try capture(app, "settings")
```

Run the tests with the folder set; the `TEST_RUNNER_` prefix passes the variable to the test runner:

```bash
TEST_RUNNER_CATSCAN_CAPTURE_DIR="$PWD/shots/ios/de" xcodebuild test -scheme <your scheme> -destination 'platform=iOS Simulator,name=iPhone 17'
```

In Xcode, set `CATSCAN_CAPTURE_DIR` in the scheme instead (Edit Scheme > Test > Arguments > Environment Variables).

## 2. Convert the dumps

```bash
for f in shots/ios/de/*.xcui.txt; do catscan boxes xcuitest "$f" > "${f%.xcui.txt}.boxes.json" || break; done
```

`|| break` stops the loop at the first dump that fails. A dump catscan cannot use (one taken before the screen loaded, with nothing below the Window) stops `catscan boxes`
with `invalid-dump`, exit 2, and a hint naming the fix.

## 3. Check

```bash
catscan truncated shots/ios/de --locale de --boxes shots/ios/de
```

On the sample app's settings screen, whose German label the app ellipsizes on purpose:

```
FAIL  shots/ios/de/settings.png
  major/medium  truncated (ellipsis) "Benachrichtigung..." at [0.041, 0.1817, 0.3659, 0.0189] in notifications-label [0.0398, 0.177, 0.3664, 0.0232], expected "Benachrichtigungseinstellungen"
1 image: 0 pass, 1 fail (0.2 s)
catscan: counts: 0 pass, 1 fail, 0 needs-reader, 0 unsupported, 0 error
```

The command exits 1.

`ellipsis` is a line that ends in an ellipsis its element's string does not have; `prefix` is a line that stops
short of that string with no ellipsis. Each finding names the element's identifier and the full string it expected.
The same sidecars feed `catscan overlap`, `catscan fit` and `catscan contrast` ([cli.md](../cli.md#boxes)).

## In CI

On a Mac with Apple silicon ([CI recipe](ci.md#runners)), in one job: the tests, then the conversion and the check.
`set -e` makes the first failed step stop the job:

```bash
set -e
TEST_RUNNER_CATSCAN_CAPTURE_DIR="$PWD/shots/ios/de" xcodebuild test -scheme <your scheme> -destination 'platform=iOS Simulator,name=iPhone 17'
for f in shots/ios/de/*.xcui.txt; do npx @catscan/cli boxes xcuitest "$f" > "${f%.xcui.txt}.boxes.json"; done
npx @catscan/cli truncated shots/ios/de --locale de --boxes shots/ios/de --junit catscan.xml
```

Exit 0 is a pass, 1 a finding, 2 a usage error such as a dump catscan cannot read, 4 an input it could not read
([exit codes](../cli.md#exit-codes)). One locale per folder: repeat the test run with `-AppleLanguages` and the folder
of each locale you capture ([which locales](ci.md)).

## Troubleshooting

- **No files appear:** the variable did not reach the test runner. From the command line it needs the
  `TEST_RUNNER_` prefix; in Xcode it belongs to the scheme's Test action.
- **`invalid-dump: ... no element with a frame below the Window`** (or **`no element on the screen`**): the dump was taken before the screen loaded.
  Call `capture` after the wait for the screen's key element.
- **Appium instead of XCUITest:** see the [Appium recipe](appium.md); `catscan boxes xcuitest` reads the Appium
  XCUITest driver's page source too.

## Versions

Run on 2026-12-03 with Xcode 27.2 on an iOS 27.2 simulator, against the SwiftUI sample app in
[`examples/maestro/`](../../examples/maestro/) built with `FAULTS=1`. Real devices were not run.
