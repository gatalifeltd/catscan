// SPDX-License-Identifier: Apache-2.0
// Copyright 2026 GATALIFE LTD
import CryptoKit
import Foundation

/// TODO-121: Vision reads a `serve` process keeps, so several checks on one image read it once. A read is named by
/// the input's bytes and the arguments of `Engine.recognize` (D2); entries are dropped oldest-used first.
public final class ReadCache {
    struct Key: Hashable {
        let digest: String
        let languages: [String]
        let locale: String
        let correction: Bool
    }

    /// Entries kept; 0 turns sharing off (every request reads).
    public let capacity: Int
    let cond = NSCondition()
    var entries: [Key: [RecognizedLine]] = [:]
    var order: [Key] = [] // least recently used first
    var inFlight: Set<Key> = []
    /// For `CATSCAN_READ_STATS` and the tests: Vision reads made (`Engine.read`), and requests given a stored or in-flight read.
    public private(set) var reads = 0
    public private(set) var shared = 0

    public init(capacity: Int) { self.capacity = max(0, capacity) }

    /// D3: a file is hashed (and decoded) only up to this size; a larger one is read from its path and not cached.
    public static let maxBytes = 256 * 1024 * 1024

    public static func digest(_ data: Data) -> String {
        SHA256.hash(data: data).map { String(format: "%02x", $0) }.joined()
    }

    func countRead() { cond.withLock { reads += 1 } }

    /// The lines of `key`: stored, read by another request in flight (D5: waited for until `deadline` only, then
    /// `timeout`), or read now with `read`. A failed read is never stored; its waiters then read for themselves.
    func lines(_ key: Key, deadline: DispatchTime, timeout: Diagnostic, read: () throws -> [RecognizedLine]) throws -> [RecognizedLine] {
        cond.lock()
        while true {
            if let l = entries[key] {
                order.removeAll { $0 == key }
                order.append(key)
                shared += 1
                cond.unlock()
                return l
            }
            if !inFlight.contains(key) { break }
            let now = DispatchTime.now().uptimeNanoseconds
            let left = deadline.uptimeNanoseconds > now ? Double(deadline.uptimeNanoseconds - now) / 1e9 : 0
            if left <= 0 || !cond.wait(until: Date().addingTimeInterval(left)) {
                if entries[key] == nil && inFlight.contains(key) {
                    cond.unlock()
                    throw timeout
                }
            }
        }
        inFlight.insert(key)
        cond.unlock()
        let got: [RecognizedLine]
        do { got = ReadCache.serialized(try read()) } catch {
            cond.withLock {
                inFlight.remove(key)
                cond.broadcast()
            }
            throw error
        }
        cond.withLock {
            inFlight.remove(key)
            entries[key] = got
            order.append(key)
            while order.count > capacity { entries[order.removeFirst()] = nil }
            cond.broadcast()
        }
        return got
    }

    /// D4: concurrent jobs share these lines, and Vision does not document `VNRecognizedText` as thread-safe, so the
    /// character-box calls of one read go through one lock.
    static func serialized(_ lines: [RecognizedLine]) -> [RecognizedLine] {
        let gate = NSLock()
        return lines.map { l in
            var c = l
            if let f = l.rangeBox { c.rangeBox = { r in gate.withLock { f(r) } } }
            return c
        }
    }
}
