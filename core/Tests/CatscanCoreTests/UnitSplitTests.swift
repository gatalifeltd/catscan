// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
import CoreGraphics
import XCTest
@testable import CatscanCore

/// TODO-117: the `unit-split` reason of `fit` on synthetic lines and elements (no Vision). Rows are 0.03 tall at
/// y 0.40, 0.44, 0.48 and 0.52.
final class UnitSplitTests: XCTestCase {
    func line(_ t: String, row: Int, x: Double = 0.30, w: Double = 0.30, conf: Double = 0.9) -> RecognizedLine {
        RecognizedLine(text: t, rect: CGRect(x: x, y: 0.40 + 0.04 * Double(row), width: w, height: 0.03), confidence: conf)
    }

    func el(_ text: String, id: String? = "dose", rows: Int = 2, offscreen: Bool = false) -> TruncationJob.Element {
        TruncationJob.Element(id: id, rect: CGRect(x: 0.25, y: 0.39, width: 0.5, height: 0.04 * Double(rows) + 0.01), text: text, offscreen: offscreen)
    }

    func run(_ e: TruncationJob.Element, _ rows: [String], locale: String = "de", reasons: Set<String> = ["unit-split"], allow: [String] = []) -> [Finding] {
        var j = FitJob()
        j.reasons = reasons
        j.allow = allow
        j.boxes = TruncationJob.Boxes(width: 100, height: 200, elements: [e])
        let lines = rows.enumerated().map { line($0.element, row: $0.offset) }
        return Fit.evaluate(j, lines: lines, width: 100, height: 200, path: "s.png", locale: locale).findings.filter { $0.reason == "unit-split" }
    }

    func split(_ text: String, _ rows: [String], locale: String = "de") -> [String] {
        run(el(text, rows: rows.count), rows, locale: locale).map { "\($0.split!) \($0.number!)|\($0.unit!) \($0.separator ?? "null")" }
    }

    func testKinds() {
        // Value: protects=each split kind (unit, percent, currency after and before the amount, Cyrillic and two-word units); fails_when=a kind or a script stops matching; why_new=new rule; seam=none; no_claim=Vision reading a lone sign row (measured)
        XCTAssertEqual(split("Dosis: 5 mg", ["Dosis: 5", "mg"]), ["unit 5|mg space"])
        XCTAssertEqual(split("Rabatt 50 %", ["Rabatt 50", "%"]), ["percent 50|% space"])
        XCTAssertEqual(split("Nur 9,99 € im Monat", ["Nur 9,99", "€ im Monat"]), ["currency 9,99|€ space"])
        XCTAssertEqual(split("Only $ 4.99", ["Only $", "4.99"], locale: "en"), ["currency 4.99|$ space"])
        XCTAssertEqual(split("Apenas R$ 9,90", ["Apenas R$", "9,90"], locale: "pt-BR"), ["currency 9,90|R$ space"])
        XCTAssertEqual(split("Druck 120/80 mmHg", ["Druck 120/80", "mmHg"]), ["unit 80|mmHg space"])
        XCTAssertEqual(split("Температура 36,6 °C", ["Температура 36,6", "°C"], locale: "ru"), ["unit 36,6|°C space"])
        XCTAssertEqual(split("Давление 120 мм рт. ст.", ["Давление 120", "мм рт. ст."], locale: "ru"), ["unit 120|мм рт. ст. space"])
        XCTAssertEqual(split("Total 100 EUR", ["Total 100", "EUR"], locale: "en"), ["currency 100|EUR space"])
        XCTAssertEqual(split("Speicher 1 234 MB", ["Speicher 1 234", "MB"]), ["unit 1 234|MB space"])
        // ja: Vision drops the space before the number; a number after a Han character is still a number.
        XCTAssertEqual(split("体重 72 kg", ["体重72", "kg"], locale: "ja"), ["unit 72|kg space"])
        XCTAssertEqual(split("毎朝 5 mgを水で服用", ["毎朝5", "mgを水で服用"], locale: "ja"), ["unit 5|mg space"])
        XCTAssertEqual(split("Fiyat 100 TL", ["Fiyat 100", "TL"], locale: "tr"), ["currency 100|TL space"])
    }

    func testSignRowAndLocaleTable() {
        // Value: protects=a currency-sign-only row kept (D11 via Formats.symbols), an ISO code before its amount, and zh-TW reading the zh-Hant CLDR table; fails_when=signOnly drops currency signs, trailingCurrency loses ISO codes, or tableKey sends zh-TW to another table (公斤 is only in zh-Hant/yue); why_new=testKinds covers only a `%` sign row, symbol prefixes and base-language tables; seam=none; no_claim=other locale mappings (nb, zh-HK) and Vision reading a lone `€`
        XCTAssertEqual(split("Preis 9,99 €", ["Preis 9,99", "€"]), ["currency 9,99|€ space"])
        XCTAssertEqual(split("Total EUR 100", ["Total EUR", "100"], locale: "en"), ["currency 100|EUR space"])
        XCTAssertEqual(split("體重 72 公斤", ["體重72", "公斤"], locale: "zh-TW"), ["unit 72|公斤 space"])
    }

    func testFullwidthAndSignedNumbers() {
        // Value: protects=fullwidth rows matched on folded text, reported as read, and their designed break skipped; a minus belongs to the number; fails_when=the separator search misses fullwidth text (a `５\nmg` stack flagged with null), number/unit come back folded, or `-5` / `$ -5.00` is cut or missed; why_new=review finding (pre-landing, outside voice); seam=none; no_claim=Vision reading fullwidth digits
        XCTAssertEqual(split("５\nmg", ["５", "mg"], locale: "ja"), [])
        XCTAssertEqual(split("毎朝 ５ mg", ["毎朝５", "mg"], locale: "ja"), ["unit ５|mg space"])
        XCTAssertEqual(split("毎朝 ５\u{00A0}mg", ["毎朝５", "mg"], locale: "ja"), ["unit ５|mg nbsp"])
        XCTAssertEqual(split("Temperatur -5 °C", ["Temperatur -5", "°C"]), ["unit -5|°C space"])
        XCTAssertEqual(split("Saldo $ -5.00", ["Saldo $", "-5.00"], locale: "en"), ["currency -5.00|$ space"])
        // A minus written U+2212 or U+2011 in the text, read as `-`: the separator is still found, a designed break skipped.
        XCTAssertEqual(split("Temperatur \u{2212}5\n°C", ["Temperatur -5", "°C"]), [])
        XCTAssertEqual(split("Saldo $ \u{2011}5.00", ["Saldo $", "-5.00"], locale: "en"), ["currency -5.00|$ space"])
        // A sign that starts the next price is not the end of this number (final review).
        XCTAssertEqual(split("Pack of 3 $9.99", ["Pack of 3", "$9.99"], locale: "en"), [])
        XCTAssertEqual(split("Kaufe 2 € 5 je Stück", ["Kaufe 2", "€ 5 je Stück"]), [])
        XCTAssertEqual(split("Total 2 EUR 100", ["Total 2", "EUR 100"], locale: "en"), [])
        // A hyphen that starts text is not an amount (the split is found); a minus before digits is.
        XCTAssertEqual(split("Nur 5 € - Angebot", ["Nur 5", "€ - Angebot"]), ["currency 5|€ space"])
        XCTAssertEqual(split("Saldo 3 $ -5.00", ["Saldo 3", "$ -5.00"], locale: "en"), [])
        XCTAssertEqual(split("Pack of 3 $٩.٩٩", ["Pack of 3", "$٩.٩٩"], locale: "en"), [])
        XCTAssertEqual(split("Nur 5 € ½ Preis", ["Nur 5", "€ ½ Preis"]), ["currency 5|€ space"])
        // A sign after an amount closes that price; a date that starts the next row is not an amount (final review).
        XCTAssertEqual(split("Nur 4,99 € 30 Tage testen", ["Nur 4,99 €", "30 Tage testen"]), [])
        XCTAssertEqual(split("Total 2 EUR 100 items", ["Total 2 EUR", "100 items"], locale: "en"), [])
        XCTAssertEqual(split("Summe € 03.12.2026", ["Summe €", "03.12.2026"]), [])
        // A price range is not a date; in a sign-first locale a count before `$` does not close a price.
        XCTAssertEqual(split("Only $ 1.20-1.50", ["Only $", "1.20-1.50"], locale: "en"), ["currency 1.20|$ space"])
        XCTAssertEqual(split("Buy 2 $ 5 tickets", ["Buy 2 $", "5 tickets"], locale: "en"), ["currency 5|$ space"])
        XCTAssertEqual(split("Zahlbar € 03.12.2026, fällig", ["Zahlbar €", "03.12.2026, fällig"]), [])
        XCTAssertEqual(split("Due EUR 2026-12-03T10:00", ["Due EUR", "2026-12-03T10:00"], locale: "en"), [])
        XCTAssertEqual(split("Total 4,99 € 2 items", ["Total 4,99 €", "2 items"], locale: "en"), [])
        XCTAssertEqual(split("Pack of 1,000 $ 9.99", ["Pack of 1,000 $", "9.99"], locale: "en"), ["currency 9.99|$ space"])
        XCTAssertEqual(split("Only $ 10/20/30%", ["Only $", "10/20/30%"], locale: "en"), ["currency 10|$ space"])
        XCTAssertEqual(split("Only $ 10/20/30 %", ["Only $", "10/20/30 %"], locale: "en"), ["currency 10|$ space"])
        XCTAssertEqual(split("Only $ 10/20/30٪", ["Only $", "10/20/30٪"], locale: "en"), ["currency 10|$ space"])
        XCTAssertEqual(split("Only $ 10.5/12/15", ["Only $", "10.5/12/15"], locale: "en"), ["currency 10.5|$ space"])
        XCTAssertEqual(split("Summe € 03.12.2026-05.12.2026", ["Summe €", "03.12.2026-05.12.2026"]), [])
        XCTAssertEqual(split("Due $ 2026-12-03)", ["Due $", "2026-12-03)"], locale: "en"), [])
        XCTAssertEqual(split("価格 ¥ 2026/12/03(水)", ["価格 ¥", "2026/12/03(水)"], locale: "ja"), [])
        XCTAssertEqual(split("Цена руб. 03.12.2026г.", ["Цена руб.", "03.12.2026г."], locale: "ru"), [])
        XCTAssertEqual(split("Apenas R$ 9,90", ["Apenas R$", "9,90"], locale: "pt-BR"), ["currency 9,90|R$ space"])
        // A number followed by a combining mark is reported without the mark (UTF-16 slicing).
        XCTAssertEqual(UnitSplit.match(tail: "Nur $", head: "5\u{20E3} Tage", locale: "de")?.number, "5")
    }

    func testTokenBoundary() {
        // Value: protects=whole-token signs and the one-letter rule (D12, "Token boundary"); fails_when=a word that starts like a unit, or a one-letter word, is flagged; why_new=new rule; seam=none; no_claim=every word of every language
        XCTAssertEqual(split("Vorrat 5 mgmt", ["Vorrat 5", "mgmt"]), [])
        XCTAssertEqual(split("Episode 2 A new hope", ["Episode 2", "A new hope"], locale: "en"), [])
        XCTAssertEqual(split("Take 5 g/dl", ["Take 5", "g/dl"], locale: "en"), ["unit 5|g space"])
        XCTAssertEqual(split("Take 5 g of protein", ["Take 5", "g of protein"], locale: "en"), [])
        XCTAssertEqual(split("Take 5 g", ["Take 5", "g"], locale: "en"), ["unit 5|g space"])
        XCTAssertEqual(split("Dosis 5 MG", ["Dosis 5", "MG"]), ["unit 5|MG space"])
        XCTAssertEqual(split("Take 2 tablets", ["Take 2", "tablets"], locale: "en"), [])
        XCTAssertEqual(split("Ends in 3 days", ["Ends in 3", "days"], locale: "en"), [])
        XCTAssertEqual(split("Size 5 in stock", ["Size 5", "in stock"], locale: "en"), [])
        XCTAssertEqual(split("Bar 2 bar", ["Bar 2", "bar"], locale: "en"), [])
        // A time and a date are not amounts (D8).
        XCTAssertEqual(split("Start 12:30 h", ["Start 12:30", "h"]), [])
        XCTAssertEqual(split("Am 3.12.2026 h", ["Am 3.12.2026", "h"]), [])
        // A number inside a word is not a number.
        XCTAssertEqual(split("Modell X5 mm", ["Modell X5", "mm"]), [])
    }

    func testSeparator() {
        // Value: protects=separator classes and the boundary's own occurrence (D6, D13, D19), designed stacks skipped; fails_when=the hint names the wrong fix, a repeated pair reads the wrong gap, or a <br> stack is flagged; why_new=new rule; seam=UnitSplit.separator; no_claim=dump text fidelity
        XCTAssertEqual(split("Dosis: 5\u{00A0}mg", ["Dosis: 5", "mg"]), ["unit 5|mg nbsp"])
        XCTAssertEqual(split("Rabais 50\u{202F}%", ["Rabais 50", "%"], locale: "fr"), ["percent 50|% nnbsp"])
        XCTAssertEqual(split("Rabais 50\u{2009}%", ["Rabais 50", "%"], locale: "fr"), ["percent 50|% thin"])
        XCTAssertEqual(split("Dosis: 5mg", ["Dosis: 5", "mg"]), ["unit 5|mg none"])
        XCTAssertEqual(split("Dosis: 5 mg", ["Dosis: 5", "mg"]), ["unit 5|mg space"])
        // A designed stack: the text has a line feed at the break.
        XCTAssertEqual(split("120\nmmHg", ["120", "mmHg"]), [])
        XCTAssertEqual(split("120\r\nmmHg", ["120", "mmHg"]), [])
        // The boundary's own occurrence: the first `5 mg` is on one row with NBSP, the split one has a plain space.
        XCTAssertEqual(split("5\u{00A0}mg und 5 mg", ["5 mg und 5", "mg"]), ["unit 5|mg space"])
        // Not found verbatim (OCR spelling differs): null.
        let f = run(el("Dosis: 5,0 mg"), ["Dosis: 5.0", "mg"])
        XCTAssertEqual(f.count, 0) // rows do not join the text: not judged (D4)
        XCTAssertEqual(UnitSplit.separator(.init(split: "unit", number: "5", sign: "mg", prefix: false), text: "Dosis fünf mg", rows: ["Dosis: 5", "mg"], after: 0), .found(nil))
    }

    func testSignRowsAndOtherReasons() {
        // Value: protects=D11 sign-only rows judged for unit-split only; wrapped/orphan judging unchanged; fails_when=a `%` row is dropped for unit-split, or kept for wrapped; why_new=new rule; seam=Wrapping.judge keepSigns; no_claim=none beyond protects
        let e = el("Rabatt 50 %")
        let lines = [line("Rabatt 50", row: 0), line("%", row: 1, w: 0.03)]
        XCTAssertEqual(Wrapping.judge([e], lines: lines, locale: "de", keepSigns: true).first?.rows.count, 2)
        XCTAssertTrue(Wrapping.judge([e], lines: lines, locale: "de").isEmpty) // as before: "%" dropped, rows do not join
        var j = FitJob()
        j.reasons = ["wrapped", "orphan", "unit-split"]
        j.boxes = TruncationJob.Boxes(width: 100, height: 200, elements: [TruncationJob.Element(id: "x", rect: e.rect, text: e.text, control: true)])
        let out = Fit.evaluate(j, lines: lines, width: 100, height: 200, path: "s.png", locale: "de")
        XCTAssertEqual(out.findings.map(\.reason), ["unit-split"])
    }

    func testSkipsAndBoundaries() {
        // Value: protects=offscreen, --allow, several boundaries in a paragraph, after_row; fails_when=a skipped element is flagged or two splits collapse; why_new=new rule; seam=none; no_claim=none beyond protects
        XCTAssertTrue(run(el("Dosis: 5 mg", offscreen: true), ["Dosis: 5", "mg"]).isEmpty)
        XCTAssertTrue(run(el("Dosis: 5 mg"), ["Dosis: 5", "mg"], allow: ["dose"]).isEmpty)
        let p = run(el("Nehmen Sie 5 mg morgens und 10 ml abends mit Wasser ein", rows: 4),
                    ["Nehmen Sie 5", "mg morgens und 10", "ml abends mit", "Wasser ein"])
        XCTAssertEqual(p.map(\.afterRow), [1, 2])
        XCTAssertEqual(p.map(\.unit), ["mg", "ml"])
        XCTAssertEqual(p.first?.rows, 4)
        XCTAssertEqual(p.first?.line, "Nehmen Sie 5 / mg morgens und 10 / ml abends mit / Wasser ein")
    }

    func testOutputAndTable() throws {
        // Value: protects=finding JSON fields (TODO-117 "Finding") and the unit table contents and denylist (D4, D12); fails_when=a field is dropped or renamed, or a word enters the table; why_new=new output; seam=none; no_claim=CLDR completeness
        let f = try XCTUnwrap(run(el("Dosis: 5 mg"), ["Dosis: 5", "mg"]).first)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(f)) as? [String: Any])
        XCTAssertEqual(Set(json.keys), ["kind", "box", "line", "reason", "element", "rows", "after_row", "split", "number", "unit", "separator", "confidence"])
        XCTAssertEqual(json["after_row"] as? Int, 1)
        XCTAssertEqual(json["line"] as? String, "Dosis: 5 / mg")
        XCTAssertEqual(f.box?.count, 4)
        // Value: protects=a null separator still emits the key (schema requires `separator`, nullable); fails_when=encode becomes encodeIfPresent and a not-found pair drops the field; why_new=only a "space" finding was encoded; seam=none; no_claim=when the core emits null (testSeparator)
        var n = f
        n.separator = nil
        let nj = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(n)) as? [String: Any])
        XCTAssertTrue(nj["separator"] is NSNull)
        for u in ["mg", "mmHg", "°C", "kg", "ml"] { XCTAssertTrue(UnitSplit.units("de").contains(u), u) }
        for u in ["мг", "мм рт. ст."] { XCTAssertTrue(UnitSplit.units("ru").contains(u), u) }
        for u in ["mcg", "IU", "bpm", "mEq"] { XCTAssertTrue(UnitSplit.units("en").contains(u), u) }
        let all = Set(UnitTables.symbols.values.flatMap { $0 }.map { $0.lowercased() })
        for w in ["in", "bar", "st", "pt", "cup", "ha", "at", "a"] { XCTAssertFalse(all.contains(w), w) }
    }
}
