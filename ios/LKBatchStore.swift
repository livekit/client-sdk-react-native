import Foundation

/**
 * A directory of batches, mirroring the Rust core's `FileCache` so that a React Native app keeps
 * the caching semantics an iOS or Android app gets: a batch is written before the network is
 * tried, survives the process, and is removed only once the collector has taken it.
 *
 * Batch ids sort oldest-first as plain strings. File metadata supplies the size and age.
 * Writes go to a temporary name and are renamed into place, so a crash never leaves half a batch
 * readable. A batch larger than the byte budget returns its own id as evicted. Admitted batches
 * are pruned oldest-first according to the byte, count and age budgets.
 */
@objc(LKBatchStore)
public class LKBatchStore: NSObject {
    private static let lock = NSRecursiveLock()
    private let directory: URL
    private let purgeMarker: URL
    private let maxBytes: Int
    private let maxBatches: Int
    private let maxAge: TimeInterval

    @objc public convenience init(maxBytes: Int, maxBatches: Int, maxAgeSeconds: Double) {
        let caches = FileManager.default.urls(for: .cachesDirectory, in: .userDomainMask)[0]
        let support = FileManager.default.urls(for: .applicationSupportDirectory, in: .userDomainMask)[0]
        self.init(directory: caches.appendingPathComponent("livekit-telemetry", isDirectory: true),
                  purgeMarker: support.appendingPathComponent("livekit-telemetry-purge"),
                  maxBytes: maxBytes, maxBatches: maxBatches, maxAgeSeconds: maxAgeSeconds)
    }

    init(directory: URL, purgeMarker: URL, maxBytes: Int, maxBatches: Int, maxAgeSeconds: Double) {
        self.directory = directory
        self.purgeMarker = purgeMarker
        self.maxBytes = maxBytes
        self.maxBatches = maxBatches
        maxAge = maxAgeSeconds
        super.init()
        Self.lock.lock()
        defer { Self.lock.unlock() }
        guard (try? finishPurge()) != nil else { return }
        for name in (try? names()) ?? [] where name.hasSuffix(".tmp") { try? FileManager.default.removeItem(at: directory.appendingPathComponent(name)) }
        _ = prune()
    }

    /// Stores a batch and returns the ids evicted to stay inside the budgets. Throws when the
    /// batch could not be written, so a caller never believes a lost batch is stored.
    @objc public func put(id: String, body: Data) throws -> [String] {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        try finishSplit()
        guard let destination = url(id) else { throw CocoaError(.fileWriteInvalidFileName) }
        guard body.count <= maxBytes else { return [id] }
        // The system may purge Caches while the app is not running.
        try FileManager.default.createDirectory(at: directory, withIntermediateDirectories: true)
        let temporary = directory.appendingPathComponent("\(id).tmp")
        do {
            try body.write(to: temporary)
            try FileManager.default.moveItem(at: temporary, to: destination)
        } catch {
            try? FileManager.default.removeItem(at: temporary)
            throw error
        }
        return prune()
    }

    func pending() throws -> [String] {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        try finishSplit()
        return try names().filter { !$0.hasSuffix(".tmp") && $0 != ".split" }.sorted()
    }

    private func names() throws -> [String] {
        do {
            return try FileManager.default.contentsOfDirectory(atPath: directory.path)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            return []
        }
    }

    func read(id: String) throws -> Data? {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        try finishSplit()
        guard let source = url(id) else { throw CocoaError(.fileReadInvalidFileName) }
        do {
            return try Data(contentsOf: source)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            return nil
        }
    }

    func remove(id: String) throws {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        try finishSplit()
        guard let target = url(id) else { throw CocoaError(.fileWriteInvalidFileName) }
        try removeIfPresent(target)
    }

    /// The batch's file, or nil for an id that would escape the directory.
    private func url(_ id: String) -> URL? {
        guard !id.isEmpty, id != ".", !id.contains("/"), !id.contains(".."),
              id != ".split", id != ".split.tmp", id != ".parent" else { return nil }
        return directory.appendingPathComponent(id)
    }

    /// Record the purge outside the disposable cache before attempting any deletion.
    @objc public func clear() -> Bool {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        let fs = FileManager.default
        do {
            try fs.createDirectory(at: purgeMarker.deletingLastPathComponent(), withIntermediateDirectories: true)
            try Data().write(to: purgeMarker, options: .atomic)
        } catch {
            // Even when the OS refuses the intent, attempt immediate deletion.
            return (try? removeIfPresent(directory)) != nil
        }
        return (try? finishPurge()) != nil
    }

    private func removeIfPresent(_ url: URL) throws {
        do {
            try FileManager.default.removeItem(at: url)
        } catch let error as CocoaError where error.code == .fileNoSuchFile {
            return
        }
    }

    private func finishPurge() throws {
        do {
            _ = try FileManager.default.attributesOfItem(atPath: purgeMarker.path)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            return
        }
        try removeIfPresent(directory)
        try removeIfPresent(purgeMarker)
    }

    /// Commits the replacement parts together, without pruning a different owner's batches to make room.
    func replace(id: String, parts: [String: Data]) -> Bool {
        Self.lock.lock()
        defer { Self.lock.unlock() }
        let fs = FileManager.default
        let staging = directory.appendingPathComponent(".split.tmp", isDirectory: true)
        do {
            try finishSplit()
            let ids = try fs.contentsOfDirectory(atPath: directory.path).filter { !$0.hasSuffix(".tmp") }
            guard ids.contains(id), url(id) != nil, !parts.isEmpty,
                  ids.count - 1 + parts.count <= maxBatches,
                  parts.keys.allSatisfy({ url($0) != nil && !$0.hasSuffix(".tmp") && !ids.contains($0) }) else { return false }
            var bytes = parts.values.reduce(0) { $0 + $1.count }
            for other in ids where other != id {
                let attributes = try fs.attributesOfItem(atPath: directory.appendingPathComponent(other).path)
                guard let size = attributes[.size] as? NSNumber else { return false }
                bytes += size.intValue
            }
            guard bytes <= maxBytes else { return false }
            if fs.fileExists(atPath: staging.path) { try fs.removeItem(at: staging) }
            try fs.createDirectory(at: staging, withIntermediateDirectories: false)
            try Data(id.utf8).write(to: staging.appendingPathComponent(".parent"))
            for (key, body) in parts {
                try body.write(to: staging.appendingPathComponent(key))
            }
            try fs.moveItem(at: staging, to: directory.appendingPathComponent(".split"))
        } catch {
            try? fs.removeItem(at: staging)
            return false
        }
        // The rename committed the split. Interrupted moves are finished before the next read.
        try? finishSplit()
        return true
    }

    private func finishSplit() throws {
        try finishPurge()
        let fs = FileManager.default
        let journal = directory.appendingPathComponent(".split", isDirectory: true)
        guard fs.fileExists(atPath: journal.path) else { return }
        let parent: String
        do {
            parent = try String(contentsOf: journal.appendingPathComponent(".parent"), encoding: .utf8)
        } catch let error as CocoaError where error.code == .fileReadNoSuchFile || error.code == .fileNoSuchFile {
            // Cache eviction can remove the transaction metadata. Keep it until the normal TTL.
            let attributes = try fs.attributesOfItem(atPath: journal.path)
            guard let modified = attributes[.modificationDate] as? Date,
                  modified < Date().addingTimeInterval(-maxAge) else { throw error }
            try fs.removeItem(at: journal)
            return
        }
        guard let original = url(parent) else { throw CocoaError(.fileReadCorruptFile) }
        for key in try fs.contentsOfDirectory(atPath: journal.path) where key != ".parent" {
            guard let target = url(key) else { throw CocoaError(.fileReadCorruptFile) }
            try fs.moveItem(at: journal.appendingPathComponent(key), to: target)
        }
        if fs.fileExists(atPath: original.path) { try fs.removeItem(at: original) }
        try fs.moveItem(at: journal, to: directory.appendingPathComponent(".split.tmp"))
        try? fs.removeItem(at: directory.appendingPathComponent(".split.tmp"))
    }

    /// Drops what is too old, then the oldest until the rest fits. Returns what it dropped.
    private func prune() -> [String] {
        var evicted: [String] = []
        var sizes: [(id: String, bytes: Int)] = []
        var total = 0
        let cutoff = Date().addingTimeInterval(-maxAge)

        for id in (try? pending()) ?? [] {
            let path = directory.appendingPathComponent(id)
            let attributes = try? FileManager.default.attributesOfItem(atPath: path.path)
            let modified = attributes?[.modificationDate] as? Date ?? Date()
            let bytes = (attributes?[.size] as? NSNumber)?.intValue ?? 0
            if modified < cutoff, (try? remove(id: id)) != nil {
                evicted.append(id)
                continue
            }
            sizes.append((id, bytes))
            total += bytes
        }

        var index = 0
        var count = sizes.count
        while index < sizes.count && count > 1 && (total > maxBytes || count > maxBatches) {
            let oldest = sizes[index]
            if (try? remove(id: oldest.id)) != nil {
                evicted.append(oldest.id)
                total -= oldest.bytes
                count -= 1
            }
            index += 1
        }
        return evicted
    }
}
