// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
// Synthetic screens for bench/unit-split.js (TODO-117 "Measurement", D9): each element's text is laid out by Core Text
// (CTFramesetter, Apple's text engine, the one UIKit and SwiftUI labels use) in a box of a given width, so the line
// breaks are native. Writes <name>.png, <name>.boxes.json (one element per text, its frame box) and <name>.truth.json
// (each element's rows, the substrings of its text that Core Text put on each line).
// Usage: swiftc -O bench/unit-split/generate.swift -o <bin> && <bin> <plan.json> <outdir>
import CoreGraphics
import CoreText
import Foundation
import ImageIO
import UniformTypeIdentifiers

struct Item: Decodable {
    let id: String
    let text: String
    let size: Double
    let left: Double
    let width: Double? // the frame width in pixels; or
    let breakAfter: String? // the frame width that ends the first line right after this prefix of the text
}
struct Shot: Decodable { let name: String; let locale: String; let width: Int; let height: Int; let items: [Item] }
struct TruthItem: Encodable { let id: String; let text: String; let rows: [String]; let width: Double }
struct Element: Encodable { let id: String; let box: [Double]; let text: String }
struct Boxes: Encodable { let image: [String: Int]; let elements: [Element] }

let fonts: [String: String] = ["ja": "Hiragino Sans", "zh": "PingFang SC", "ko": "Apple SD Gothic Neo"]
let a = CommandLine.arguments
let shots = try JSONDecoder().decode([Shot].self, from: Data(contentsOf: URL(fileURLWithPath: a[1])))
let out = URL(fileURLWithPath: a[2])
try FileManager.default.createDirectory(at: out, withIntermediateDirectories: true)

func attributed(_ s: String, _ locale: String, _ size: Double) -> NSAttributedString {
    let f = CTFontCreateWithName((fonts[String(locale.prefix(2))] ?? "Helvetica Neue") as CFString, size, nil)
    return NSAttributedString(string: s, attributes: [kCTFontAttributeName as NSAttributedString.Key: f,
                                                      kCTForegroundColorAttributeName as NSAttributedString.Key: CGColor(red: 0.08, green: 0.08, blue: 0.1, alpha: 1)])
}

/// The frame width of an item: given, or the one that ends the first line right after `breakAfter`.
func frameWidth(_ it: Item, _ locale: String) -> Double {
    guard let p = it.breakAfter else { return it.width ?? 300 }
    let l = CTLineCreateWithAttributedString(attributed(p, locale, it.size))
    return Double(CTLineGetTypographicBounds(l, nil, nil, nil)) + 1
}

/// The laid-out height of an item at its width (the frame is tall enough for any text here).
func laidHeight(_ it: Item, _ locale: String) -> Double {
    let fs = CTFramesetterCreateWithAttributedString(attributed(it.text, locale, it.size))
    let s = CTFramesetterSuggestFrameSizeWithConstraints(fs, CFRange(location: 0, length: 0), nil, CGSize(width: frameWidth(it, locale), height: 100_000), nil)
    return Double(s.height)
}

for shot in shots {
    // Items are stacked by their laid-out height with a gap, so no element overlaps the next.
    var tops: [Double] = []
    var y = 40.0
    for it in shot.items { tops.append(y); y += laidHeight(it, shot.locale) + it.size * 1.2 }
    let W = shot.width, H = Int(ceil(y + 20))
    let ctx = CGContext(data: nil, width: W, height: H, bitsPerComponent: 8, bytesPerRow: 0, space: CGColorSpace(name: CGColorSpace.sRGB)!,
                        bitmapInfo: CGImageAlphaInfo.premultipliedLast.rawValue)!
    ctx.setFillColor(CGColor(red: 1, green: 1, blue: 1, alpha: 1)); ctx.fill(CGRect(x: 0, y: 0, width: W, height: H))
    var truth: [TruthItem] = [], elements: [Element] = []
    for (n, it) in shot.items.enumerated() {
        let attr = attributed(it.text, shot.locale, it.size)
        let width = frameWidth(it, shot.locale)
        let top = tops[n]
        let fs = CTFramesetterCreateWithAttributedString(attr)
        let frameH = Double(H) - top
        let rect = CGRect(x: it.left, y: 0, width: width, height: frameH) // bottom-left origin: the frame's top is at H - top
        let frame = CTFramesetterCreateFrame(fs, CFRange(location: 0, length: 0), CGPath(rect: rect, transform: nil), nil)
        CTFrameDraw(frame, ctx)
        let lines = CTFrameGetLines(frame) as! [CTLine]
        var origins = [CGPoint](repeating: .zero, count: lines.count)
        CTFrameGetLineOrigins(frame, CFRange(location: 0, length: 0), &origins)
        let ns = it.text as NSString
        var rows: [String] = []
        var bottom = top
        for (k, l) in lines.enumerated() {
            let r = CTLineGetStringRange(l)
            rows.append(ns.substring(with: NSRange(location: r.location, length: r.length)).trimmingCharacters(in: .whitespacesAndNewlines))
            var descent: CGFloat = 0
            _ = CTLineGetTypographicBounds(l, nil, &descent, nil)
            bottom = Double(H) - Double(origins[k].y) + Double(descent) // origins are relative to the frame's bottom (y 0)
        }
        truth.append(TruthItem(id: it.id, text: it.text, rows: rows, width: width))
        // The element: the frame's width and the laid-out lines' height, plus 6 px padding.
        let x0 = max(0, it.left - 6), y0 = max(0, top - 6), x1 = min(Double(W), it.left + width + 6), y1 = min(Double(H), bottom + 6)
        elements.append(Element(id: it.id, box: [x0 / Double(W), y0 / Double(H), (x1 - x0) / Double(W), (y1 - y0) / Double(H)].map { ($0 * 10000).rounded() / 10000 }, text: it.text))
    }
    let img = ctx.makeImage()!
    let dest = CGImageDestinationCreateWithURL(out.appendingPathComponent("\(shot.name).png") as CFURL, UTType.png.identifier as CFString, 1, nil)!
    CGImageDestinationAddImage(dest, img, nil)
    CGImageDestinationFinalize(dest)
    let enc = JSONEncoder()
    enc.outputFormatting = [.sortedKeys]
    try enc.encode(Boxes(image: ["width": W, "height": H], elements: elements)).write(to: out.appendingPathComponent("\(shot.name).boxes.json"))
    try enc.encode(truth).write(to: out.appendingPathComponent("\(shot.name).truth.json"))
}
