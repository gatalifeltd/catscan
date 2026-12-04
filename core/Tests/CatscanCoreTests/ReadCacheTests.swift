// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
import CoreGraphics
import CoreText
import Foundation
import ImageIO
import Vision
import XCTest

@testable import CatscanCore

/// TODO-121: reads shared across requests on the same bytes and read settings.
final class ReadCacheTests: XCTestCase {
    let far = DispatchTime.now() + 60
    let timeout = Diagnostic("vision-timeout", "t")
    func key(_ d: String, locale: String = "en", correction: Bool = true) -> ReadCache.Key {
        ReadCache.Key(digest: d, languages: [locale, "en-US"], locale: locale, correction: correction)
    }
    func line(_ t: String) -> RecognizedLine { RecognizedLine(text: t, rect: .zero, confidence: 1) }

    func testHitMissAndLeastRecentlyUsedEviction() throws {
        // Value: protects=D2, D14 (a read is reused only for the same key; the oldest-used entry goes first); fails_when=the key drops a field or eviction drops the wrong entry; why_new=new class; seam=none; no_claim=Vision
        let c = ReadCache(capacity: 2)
        var made = 0
        let read = { (t: String) in { () -> [RecognizedLine] in made += 1; return [self.line(t)] } }
        XCTAssertEqual(try c.lines(key("a"), deadline: far, timeout: timeout, read: read("a")).map(\.text), ["a"])
        XCTAssertEqual(try c.lines(key("a"), deadline: far, timeout: timeout, read: read("x")).map(\.text), ["a"])
        // Each read setting is its own read.
        _ = try c.lines(key("a", correction: false), deadline: far, timeout: timeout, read: read("a2"))
        XCTAssertEqual(made, 2)
        _ = try c.lines(key("a"), deadline: far, timeout: timeout, read: read("x")) // a is now newer than a2
        _ = try c.lines(key("b"), deadline: far, timeout: timeout, read: read("b")) // evicts a2
        XCTAssertEqual(try c.lines(key("a"), deadline: far, timeout: timeout, read: read("x")).map(\.text), ["a"])
        XCTAssertEqual(try c.lines(key("a", correction: false), deadline: far, timeout: timeout, read: read("a3")).map(\.text), ["a3"])
        XCTAssertEqual(try c.lines(key("a", locale: "de"), deadline: far, timeout: timeout, read: read("de")).map(\.text), ["de"])
        XCTAssertEqual(made, 5)
        XCTAssertEqual(c.shared, 3)
    }

    func testFailedReadIsNotStoredAndWaitersReadForThemselves() throws {
        // Value: protects=D5 (a failed read is never shared; the waiter reads for itself, as a separate run would); fails_when=a failure is cached or handed to waiters; why_new=new class; seam=none; no_claim=Vision
        let c = ReadCache(capacity: 4)
        struct Boom: Error {}
        let started = DispatchSemaphore(value: 0), release = DispatchSemaphore(value: 0)
        var waiterGot: [RecognizedLine]? = nil
        let done = DispatchSemaphore(value: 0)
        DispatchQueue.global().async {
            _ = try? c.lines(self.key("k"), deadline: self.far, timeout: self.timeout) { () throws -> [RecognizedLine] in
                started.signal()
                release.wait()
                throw Boom()
            }
            done.signal()
        }
        started.wait()
        DispatchQueue.global().async {
            waiterGot = try? c.lines(self.key("k"), deadline: self.far, timeout: self.timeout) { [self.line("own")] }
            done.signal()
        }
        Thread.sleep(forTimeInterval: 0.1)
        release.signal()
        done.wait()
        done.wait()
        XCTAssertEqual(waiterGot?.map(\.text), ["own"])
    }

    func testInFlightReadIsSharedAndAWaiterKeepsItsOwnDeadline() throws {
        // Value: protects=D5 (one Vision read for concurrent requests; a waiter fails vision-timeout at its own deadline); fails_when=both read, or a waiter overruns its deadline; why_new=new class; seam=none; no_claim=Vision
        let c = ReadCache(capacity: 4)
        let started = DispatchSemaphore(value: 0), release = DispatchSemaphore(value: 0), done = DispatchSemaphore(value: 0)
        var reads = 0
        DispatchQueue.global().async {
            _ = try? c.lines(self.key("k"), deadline: self.far, timeout: self.timeout) { () throws -> [RecognizedLine] in
                reads += 1
                started.signal()
                release.wait()
                return [self.line("shared")]
            }
            done.signal()
        }
        started.wait()
        let t0 = Date()
        XCTAssertThrowsError(try c.lines(key("k"), deadline: .now() + 0.2, timeout: timeout) { [self.line("never")] }) {
            XCTAssertEqual(($0 as? Diagnostic)?.code, "vision-timeout")
        }
        XCTAssertLessThan(Date().timeIntervalSince(t0), 2)
        var got: [String]? = nil
        DispatchQueue.global().async {
            got = try? c.lines(self.key("k"), deadline: self.far, timeout: self.timeout) { [self.line("own")] }.map(\.text)
            done.signal()
        }
        Thread.sleep(forTimeInterval: 0.1)
        release.signal()
        done.wait()
        done.wait()
        XCTAssertEqual(got, ["shared"])
        XCTAssertEqual(reads, 1)
    }

    func testCachedCharacterBoxesAreSerialized() throws {
        // Value: protects=D4 (two jobs never call one Vision observation's boundingBox(for:) at once); fails_when=the lock is dropped; why_new=new class; seam=none; no_claim=Vision's own thread safety
        let c = ReadCache(capacity: 1)
        let lock = NSLock()
        var inside = 0, most = 0
        var l = line("abc")
        l.rangeBox = { _ in
            lock.withLock { inside += 1; most = max(most, inside) }
            Thread.sleep(forTimeInterval: 0.01)
            lock.withLock { inside -= 1 }
            return .zero
        }
        let got = try c.lines(key("k"), deadline: far, timeout: timeout) { [l] }
        let text = got[0].text
        DispatchQueue.concurrentPerform(iterations: 8) { _ in _ = got[0].rangeBox?(text.startIndex..<text.endIndex) }
        XCTAssertEqual(most, 1)
    }

    // MARK: Engine

    static func draw(_ lines: [String]) throws -> Data {
        let ctx = try XCTUnwrap(CGContext(
            data: nil, width: 600, height: 300, bitsPerComponent: 8, bytesPerRow: 0,
            space: CGColorSpace(name: CGColorSpace.sRGB)!, bitmapInfo: CGImageAlphaInfo.noneSkipLast.rawValue))
        ctx.setFillColor(CGColor(gray: 1, alpha: 1))
        ctx.fill(CGRect(x: 0, y: 0, width: 600, height: 300))
        for (i, t) in lines.enumerated() {
            let font = CTFontCreateWithName("Helvetica" as CFString, 36, nil)
            ctx.textPosition = CGPoint(x: 30, y: 300 - 70 - Double(i) * 70)
            CTLineDraw(CTLineCreateWithAttributedString(NSAttributedString(string: t, attributes: [NSAttributedString.Key(kCTFontAttributeName as String): font])), ctx)
        }
        let img = try XCTUnwrap(ctx.makeImage())
        let data = NSMutableData()
        let dest = try XCTUnwrap(CGImageDestinationCreateWithData(data, "public.png" as CFString, 1, nil))
        CGImageDestinationAddImage(dest, img, nil)
        XCTAssertTrue(CGImageDestinationFinalize(dest))
        return data as Data
    }

    func jobs(_ data: Data) -> [Job] {
        var t = Job(command: "truncated")
        t.truncated = TruncationJob()
        var o = Job(command: "overlap")
        var oj = OverlapJob()
        oj.stacked = true
        oj.geometry = false
        o.overlap = oj
        var f = Job(command: "formats")
        f.formats = FormatsJob()
        let u = Job(command: "untranslated")
        return [t, o, f, u].map { var j = $0; j.image = data; j.name = "shot.png"; j.locale = "en"; return j }
    }

    func encoded(_ e: Envelope) -> String {
        var c = e
        c.ms = 0
        return String(decoding: JSONLine.encode(c), as: UTF8.self)
    }

    func testChecksOnOneImageShareReadsAndMatchSeparateRuns() throws {
        // Value: protects=TODO-121 constraint (each check's envelope from a shared read equals a separate run's, ms aside; truncated, overlap, formats and untranslated read the image once, overlap's second read once); fails_when=a check mutates shared lines, the key misses a setting, or decode differs by input path; why_new=new behavior; seam=perform (existing); no_claim=every rule family on real screenshots (bench/read-share.js covers D1)
        let data = try ReadCacheTests.draw(["Continue to checkout", "Total 4.99 USD"])
        let separate = jobs(data).map { encoded(Engine().run($0)) }
        let e = Engine()
        e.readCache = ReadCache(capacity: 8)
        let real = e.perform
        var corrected = 0, uncorrected = 0
        e.perform = { r, i in
            if r.usesLanguageCorrection { corrected += 1 } else { uncorrected += 1 }
            try real(r, i)
        }
        let shared = jobs(data).map { encoded(e.run($0)) }
        XCTAssertEqual(shared, separate)
        XCTAssertEqual(corrected, 1)
        XCTAssertEqual(uncorrected, 1)
        XCTAssertEqual(e.readCache.reads, 2)
        XCTAssertEqual(e.readCache.shared, 3)
    }

    func testRewrittenFileIsReadAgainAndCacheOffReadsEveryTime() throws {
        // Value: protects=D3 (a path rewritten between requests gets its own read; capacity 0 shares nothing); fails_when=the key comes from the path or a second read of the file; why_new=new behavior; seam=perform (existing); no_claim=a rewrite during one decode
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("catscan-readcache-\(UUID().uuidString)")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: dir) }
        let file = dir.appendingPathComponent("shot.png")
        let e = Engine()
        e.readCache = ReadCache(capacity: 8)
        var job = Job(command: "check")
        job.path = file.path
        job.locale = "en"
        job.present = ["Continue"]
        try ReadCacheTests.draw(["Continue"]).write(to: file)
        XCTAssertEqual(e.run(job).verdict, "pass")
        XCTAssertEqual(e.run(job).verdict, "pass")
        XCTAssertEqual(e.readCache.reads, 1)
        try ReadCacheTests.draw(["Cancel"]).write(to: file)
        XCTAssertEqual(e.run(job).verdict, "fail")
        XCTAssertEqual(e.readCache.reads, 2)
        let off = Engine()
        off.readCache = ReadCache(capacity: 0)
        XCTAssertEqual(off.run(job).verdict, "fail")
        XCTAssertEqual(off.run(job).verdict, "fail")
        XCTAssertEqual(off.readCache.reads, 2)
        XCTAssertEqual(off.readCache.shared, 0)
    }
}
