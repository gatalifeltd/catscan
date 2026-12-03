// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
import CoreGraphics
import Foundation

/// TODO-117: the `unit-split` reason of `fit`: a number ends one row of an element and its unit, percent sign or
/// currency sign starts the next (`5` / `mg`), or a currency sign ends a row and its amount starts the next
/// (`R$` / `9,90`). Rows are TODO-074's judged rows with sign-only rows kept (D11).
enum UnitSplit {
    static let percent: Set<String> = ["%", "‰", "‱", "٪", "％"]
    static let degrees = ["°C", "°F", "℃", "℉", "°"]

    /// D11: a row that is one sign alone (`%`, `€`, `°C`) is kept when judging for this reason.
    static func signOnly(_ s: String) -> Bool {
        let t = Formats.fold(s).trimmingCharacters(in: .whitespaces)
        return percent.contains(t) || degrees.contains(t) || Formats.symbols[t] != nil
    }

    // MARK: Unit symbols

    private static let lock = NSLock()
    nonisolated(unsafe) private static var cache: [String: [String]] = [:]

    static func tableKey(_ locale: String) -> String {
        let b = TextMatch.base(locale)
        if b == "zh" { return locale.lowercased().contains("hant") || locale.lowercased().hasSuffix("tw") || locale.lowercased().hasSuffix("hk") ? "zh-Hant" : "zh-Hans" }
        return b == "nb" ? "no" : b
    }

    /// The locale's CLDR symbols, the en ones (SI symbols in Latin script on any screen) and the hand list, longest first.
    static func units(_ locale: String) -> [String] {
        let key = tableKey(locale)
        lock.lock(); defer { lock.unlock() }
        if let c = cache[key] { return c }
        let all = Set((UnitTables.symbols[key] ?? []) + (UnitTables.symbols["en"] ?? []) + UnitTables.hand)
        let sorted = all.sorted { $0.count != $1.count ? $0.count > $1.count : $0 < $1 }
        cache[key] = sorted
        return sorted
    }

    // MARK: Tokens

    /// The number that ends a row: digits with `.`, `,`, `'` and 3-digit space groups (the `formats` grammar); not after
    /// a Latin, Greek or Cyrillic letter (`X5`), a digit run of another token, or `:` (a time, D8). After a Han, kana or
    /// Hangul character it is a number: Vision drops the space in `体重 72` and ja writes `体重72`.
    /// A minus sign (`-5 °C`, `$` / `-5.00`) belongs to the number.
    static let trailingRE = try! NSRegularExpression(pattern: #"(?<![\p{Script=Latin}\p{Script=Greek}\p{Script=Cyrillic}\p{N}:.,'’_])([-−]?\d+(?:[.,'’]\d+| \d{3})*)$"#)
    static let leadingRE = try! NSRegularExpression(pattern: #"^([-−]?\d+(?:[.,'’]\d+| \d{3})*)(?![\p{N}:])"#)
    /// D8: a numeric date (`3.12.2026`, `12/03/26`, `2026-12-03`) is not an amount.
    static let dateRE = try! NSRegularExpression(pattern: #"(?:^|\s)\d{1,4}[./-]\d{1,2}[./-]\d{1,4}\.?$"#)
    /// A date at the start of a row (`03.12.2026,`, `2026/12/03(水)`, `2026-12-03T10:00`), not a price range (`1.20-1.50`)
    /// or an amount with a unit (`10/20/30 %`, `10.5/12/15`): no digit, no `.`, `,` or `/` with a digit, and no percent
    /// or currency sign follows it. A `-` may follow: `03.12.2026-05.12.2026` is a date range.
    static let leadingDateRE = try! NSRegularExpression(pattern: #"^\d{1,4}[./-]\d{1,2}[./-]\d{1,4}(?!\p{N}|[.,/]\p{N}|\s*[%‰‱٪％\p{Sc}])"#)

    static func first(_ re: NSRegularExpression, _ s: String) -> String? {
        let ns = s as NSString
        guard let m = re.firstMatch(in: s, range: NSRange(location: 0, length: ns.length)) else { return nil }
        return ns.substring(with: m.range(at: 1))
    }

    /// A letter that continues a word in a spaced script. Han, kana, Thai, Lao, Khmer and Myanmar letters do not:
    /// those scripts write no space after a unit (`5 mgを`).
    static func isLetter(_ c: Character?) -> Bool {
        guard let c, c.isLetter, let v = c.unicodeScalars.first?.value else { return false }
        let unspaced: [ClosedRange<UInt32>] = [0x0E00...0x0EFF, 0x1000...0x109F, 0x1780...0x17FF, 0x3040...0x30FF, 0x3400...0x4DBF, 0x4E00...0x9FFF, 0xF900...0xFAFF, 0xFF66...0xFF9F]
        return !unspaced.contains { $0.contains(v) }
    }

    /// Currency abbreviations that `formats` does not read as symbols but labels write after an amount.
    static let extraCurrency = ["TL", "руб.", "руб", "грн.", "грн"]

    /// Whether a currency sign at the end of a row closes an amount written before it (D29). A decimal part has one or two
    /// digits (`4,99`), so a count grouped in thousands (`1,000`) is not one. The ISO and decimal checks run first: the
    /// locale check builds a formatter.
    static func closesPrice(_ sign: String, before: String, locale: String) -> Bool {
        guard let amount = first(trailingRE, before.trimmingCharacters(in: .whitespaces)) else { return false }
        return Formats.isoCodes.contains(sign)
            || amount.range(of: #"[.,]\d{1,2}$"#, options: .regularExpression) != nil
            || Formats.currencySuffix(Locale(identifier: locale))
    }

    /// A currency sign followed by an amount (`$9.99`, `€ 5`) starts the next price, not the end of this one (`Pack of 3`
    /// / `$9.99` is not a split).
    static func amountFollows(_ rest: Substring) -> Bool {
        let r = rest.drop(while: { $0.isWhitespace })
        let digits = "-\u{2212}".contains(r.first ?? " ") ? r.dropFirst() : r
        // A decimal digit of any script, as `\d` in the number patterns reads it (`$٩.٩٩`); not `½` or `²`.
        return digits.first?.unicodeScalars.first?.properties.numericType == .decimal
    }

    /// The unit, percent or currency sign that starts a row, as a whole token (TODO-117 "Token boundary").
    static func leadingSign(_ head: String, locale: String) -> (kind: String, sign: String)? {
        guard let c0 = head.first else { return nil }
        if percent.contains(String(c0)) { return ("percent", String(c0)) }
        for d in degrees where head.hasPrefix(d) && !isLetter(head.dropFirst(d.count).first) { return ("unit", d) }
        for k in Formats.symbolKeys + extraCurrency where head.hasPrefix(k) {
            if k.last!.isLetter && isLetter(head.dropFirst(k.count).first) { continue }
            if amountFollows(head.dropFirst(k.count)) { return nil }
            return ("currency", k)
        }
        if head.count >= 3 {
            let iso = String(head.prefix(3))
            if Formats.isoCodes.contains(iso), iso.allSatisfy({ $0.isUppercase }), !isLetter(head.dropFirst(3).first) {
                return amountFollows(head.dropFirst(3)) ? nil : ("currency", iso)
            }
        }
        for u in units(locale) where u.count <= head.count {
            let cand = String(head.prefix(u.count))
            let rest = head.dropFirst(u.count)
            let letters = u.filter(\.isLetter).count
            if letters == 1 && u.count == 1 {
                // A one-letter symbol (`g`, `m`, `A`, `В`): case-sensitive, and the whole row or followed by a non-letter
                // other than a space (`g/dl`, `m²`); `2` / `A new hope` is not a split.
                guard cand == u else { continue }
                if let n = rest.first, n.isLetter || n.isWhitespace { continue }
                return ("unit", u)
            }
            guard cand.compare(u, options: letters >= 2 ? [.caseInsensitive] : []) == .orderedSame else { continue }
            if u.last!.isLetter && isLetter(rest.first) { continue }
            return ("unit", cand) // as read (`ML`, `mL`), for the hint and the search in the text
        }
        return nil
    }

    /// A currency symbol or ISO code that ends a row (`$`, `R$`, `EUR`), for the prefix split.
    static func trailingCurrency(_ tail: String) -> String? {
        for k in Formats.symbolKeys where tail.hasSuffix(k) {
            if k.first!.isLetter && isLetter(tail.dropLast(k.count).last) { continue }
            return k
        }
        if tail.count >= 3 {
            let iso = String(tail.suffix(3))
            if Formats.isoCodes.contains(iso), iso.allSatisfy({ $0.isUppercase }), !isLetter(tail.dropLast(3).last) { return iso }
        }
        return nil
    }

    struct Match: Equatable {
        var split: String
        var number: String
        var sign: String
        var prefix: Bool // the sign comes first (`$` / `4.99`)
    }

    /// The split at one boundary, from the end of the upper row and the start of the lower one.
    /// Matching reads the folded rows (fullwidth digits and signs as ASCII); number and sign are reported as read. `fold`
    /// keeps the UTF-16 length, so a folded part's UTF-16 length locates it in the raw row.
    static func match(tail rawTail: String, head rawHead: String, locale: String) -> Match? {
        let rt = rawTail.trimmingCharacters(in: .whitespaces) as NSString, rh = rawHead.trimmingCharacters(in: .whitespaces) as NSString
        let tail = Formats.fold(rt as String), head = Formats.fold(rh as String)
        let start = { (s: String) in rh.substring(to: (s as NSString).length) }
        let end = { (s: String) in rt.substring(from: rt.length - (s as NSString).length) }
        let date = dateRE.firstMatch(in: tail, range: NSRange(location: 0, length: (tail as NSString).length)) != nil
        if let n = first(trailingRE, tail), !date,
           let (kind, sign) = leadingSign(head, locale: locale) {
            return Match(split: kind, number: end(n), sign: start(sign), prefix: false)
        }
        // The mirror of `amountFollows`: a sign after an amount closes that price (`4,99 €` / `30 Tage`) when the sign is an
        // ISO code, the amount has a decimal part, or the locale writes the sign after the amount; in a sign-first locale
        // `Buy 2 $` / `5` stays a split. A date at the start of the next row is not an amount (D8).
        if let sign = trailingCurrency(tail), let n = first(leadingRE, head),
           !closesPrice(sign, before: String(tail.dropLast(sign.count)), locale: locale),
           leadingDateRE.firstMatch(in: head, range: NSRange(location: 0, length: (head as NSString).length)) == nil {
            return Match(split: "currency", number: start(n), sign: end(sign), prefix: true)
        }
        return nil
    }

    // MARK: Separator (D6, D13, D19)

    enum Separator: Equatable { case found(String?), designed }

    static func escaped(_ s: String) -> String {
        NSRegularExpression.escapedPattern(for: s).replacingOccurrences(of: " ", with: #"\s"#)
    }

    /// What the element's `text` holds between number and sign at this boundary: the boundary's own occurrence, counted
    /// in reading order over the joined rows; `designed` for a line break the layout asked for. The search runs on folded
    /// text (`５` / `mg` finds `５\nmg` or `5 mg`); `fold` keeps the UTF-16 length, so the gap is read from the raw text,
    /// where a no-break space is still one.
    static func separator(_ m: Match, text: String, rows: [String], after k: Int) -> Separator {
        let ws = #"([\s\x{2060}]*)"#
        // A minus may be written `-`, U+2212, U+2010, U+2011 or U+2013 in the text whatever the read shows.
        let read = Formats.fold(m.number)
        let digits = read.drop { "-\u{2212}\u{2010}\u{2011}\u{2013}".contains($0) }
        let number = (digits.count < read.count ? #"[-\x{2212}\x{2010}\x{2011}\x{2013}]?"# : "") + escaped(String(digits))
        let sign = escaped(Formats.fold(m.sign))
        let pattern = m.prefix ? sign + ws + number : number + ws + sign
        guard let re = try? NSRegularExpression(pattern: pattern, options: [.caseInsensitive]) else { return .found(nil) }
        let joined = Formats.fold(rows.joined(separator: " ")), folded = Formats.fold(text)
        let boundary = (rows[0...k].joined(separator: " ") as NSString).length
        let index = re.matches(in: joined, range: NSRange(location: 0, length: (joined as NSString).length)).filter { $0.range.location < boundary }.count - 1
        let hits = re.matches(in: folded, range: NSRange(location: 0, length: (folded as NSString).length))
        guard index >= 0, index < hits.count else { return .found(nil) }
        let gap = (text as NSString).substring(with: hits[index].range(at: 1))
        if gap.contains(where: \.isNewline) { return .designed } // `\r\n` is one Character
        if gap.isEmpty { return .found("none") }
        if gap.contains("\u{2009}") { return .found("thin") }
        if gap.contains("\u{202F}") { return .found("nnbsp") }
        if gap.contains("\u{00A0}") || gap.contains("\u{2060}") { return .found("nbsp") }
        return .found("space")
    }

    // MARK: Findings

    static func findings(_ rows: [Wrapping.Row], element e: TruncationJob.Element, locale: String) -> [Finding] {
        guard rows.count >= 2, let text = e.text else { return [] }
        var out: [Finding] = []
        let texts = rows.map(\.text)
        for k in 0..<(rows.count - 1) {
            guard let m = match(tail: texts[k], head: texts[k + 1], locale: locale) else { continue }
            let sep = separator(m, text: text, rows: texts, after: k)
            guard case .found(let s) = sep else { continue }
            let pair = [rows[k], rows[k + 1]]
            var f = Finding(kind: "fit", box: Geometry.box(pair.map(\.rect).reduce(CGRect.null) { $0.union($1) }), line: texts.joined(separator: " / "))
            f.reason = "unit-split"
            f.element = Finding.Element(id: e.id, box: Geometry.box(e.rect))
            f.rows = rows.count
            f.afterRow = k + 1
            f.split = m.split
            f.number = m.number
            f.unit = m.sign
            f.separator = s
            f.confidence = Geometry.round2(pair.flatMap(\.lines).map(\.confidence).min() ?? 0)
            out.append(f)
        }
        return out
    }
}
