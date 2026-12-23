import CryptoKit
import Foundation

/// The copy of the site an app opens, and how a newer one gets onto the phone.
///
/// The app carries the site inside it, so it opens with no signal from the first tap. Whenever it's opened, it asks the
/// site for its release list (`/app/release.json`, written by the site's own build: every file and its fingerprint). If
/// the site has moved on, the files that changed are fetched, each is checked against its fingerprint, and the new copy
/// is used the next time the app opens. So a change to the site reaches the app by itself, with no new build.
///
/// What keeps a bad release from stranding a phone:
///   - a copy is used only when every file in it matched; half a download is thrown away;
///   - a fetched copy has to say it painted (`markReady`). One that hasn't after three opens is dropped for good, and the
///     app goes back to the copy it shipped with;
///   - a new version of the app itself starts from the copy inside it;
///   - a release that needs newer native code (`shell`) is left alone until the app is updated.
///
/// Foundation and CryptoKit only, so `test/site-store.sh` can compile and run it on any Mac without Xcode.
public final class SiteStore {
    public struct File: Codable, Equatable {
        /// The path from the site's root: "/assets/index-abc.js".
        public let p: String
        /// SHA-256, lowercase hex.
        public let h: String
    }
    public struct Release: Codable {
        public let release: String
        /// The native code this copy needs (`Kit.shell` in capacitor.config.json); older apps skip it.
        public let shell: Int
        public let files: [File]
    }
    struct State: Codable {
        var binary = ""
        /// The fetched copy in use, and how many times it has opened without saying it painted.
        var current: String?
        var opens = 0
        /// A checked copy waiting for the next open.
        var next: String?
        /// Releases that never painted here. Never tried again.
        var bad: [String] = []
    }
    public enum Outcome: Equatable { case upToDate, waiting(String), needsNewerApp, failed(String) }
    struct Problem: Error { let why: String }

    static let triesBeforeBad = 3

    let site: URL
    let shell: Int
    let binary: String
    let shipped: URL
    let root: URL
    let fetch: (URL) async throws -> Data
    private let files = FileManager.default
    private let lock = NSLock()
    private var busy = false
    /// The folder this run of the app opened, so nothing deletes it while it's in use.
    private(set) var opened: URL?

    public init(site: URL, shell: Int, binary: String, shipped: URL, root: URL, fetch: @escaping (URL) async throws -> Data) {
        self.site = site
        self.shell = shell
        self.binary = binary
        self.shipped = shipped
        self.root = root
        self.fetch = fetch
    }

    // MARK: - Opening

    /// The folder to open now. Call once for each launch or swap: it counts the opens a copy has had.
    public func folderToOpen() -> URL {
        locked {
            var s = readState()
            if s.binary != binary {
                // A new version of the app carries a newer copy than anything fetched for the old one.
                s = State(binary: binary)
                clear(keeping: [])
            }
            if let n = s.next {
                s.next = nil
                if whole(n) { s.current = n; s.opens = 0 }
            }
            if let c = s.current {
                if !whole(c) {
                    s.current = nil
                } else if s.opens >= SiteStore.triesBeforeBad {
                    s.bad.append(c)
                    s.current = nil
                } else if s.opens >= 0 {
                    s.opens += 1
                }
            }
            write(s)
            let folder = s.current.map(folder) ?? shipped
            opened = folder
            clear(keeping: [s.current].compactMap { $0 })
            return folder
        }
    }

    /// The page painted: this copy is good.
    public func markReady() {
        locked {
            var s = readState()
            guard s.current != nil, s.opens != -1 else { return }
            s.opens = -1
            write(s)
        }
    }

    public func status() -> [String: Any] {
        locked {
            let s = readState()
            return ["release": s.current ?? shippedRelease()?.release ?? "", "from": s.current == nil ? "app" : "site", "next": s.next ?? "", "bad": s.bad, "shell": shell]
        }
    }

    /// A checked copy is waiting.
    public var hasNext: Bool { locked { readState().next != nil } }

    // MARK: - Fetching

    /// Ask the site what it's serving, and bring it here if it's new. One at a time; a second call while one runs is `upToDate`.
    public func check() async -> Outcome {
        guard begin() else { return .upToDate }
        defer { end() }
        do {
            let list = try JSONDecoder().decode(Release.self, from: try await fetch(site.appendingPathComponent("app/release.json")))
            guard SiteStore.plain(list.release), !list.files.isEmpty, list.files.contains(where: { $0.p == "/index.html" }) else { throw Problem(why: "the release list isn't one") }
            let s = locked { readState() }
            let running = s.current ?? shippedRelease()?.release
            if list.release == running {
                // The site went back to what's running: a newer copy that was waiting is no longer wanted.
                if s.next != nil { locked { var n = readState(); n.next = nil; write(n) } }
                return .upToDate
            }
            if s.bad.contains(list.release) { return .upToDate }
            if list.release == s.next { return .waiting(list.release) }
            if list.shell > shell { return .needsNewerApp }
            try await bring(list)
            locked { var n = readState(); n.next = list.release; write(n) }
            return .waiting(list.release)
        } catch let p as Problem {
            return .failed(p.why)
        } catch {
            return .failed(error.localizedDescription)
        }
    }

    private func bring(_ list: Release) async throws {
        let part = root.appendingPathComponent("part-\(list.release)", isDirectory: true)
        try? files.removeItem(at: part)
        try files.createDirectory(at: part, withIntermediateDirectories: true)
        do {
            // Anything this phone already holds is copied, not fetched: most releases change a handful of files.
            let have = opened ?? shipped
            for f in list.files {
                guard SiteStore.safe(f.p) else { throw Problem(why: "a path that isn't a plain file: \(f.p)") }
                let to = part.appendingPathComponent(String(f.p.dropFirst()))
                try files.createDirectory(at: to.deletingLastPathComponent(), withIntermediateDirectories: true)
                let here = have.appendingPathComponent(String(f.p.dropFirst()))
                if SiteStore.print(of: here) == f.h {
                    try files.copyItem(at: here, to: to)
                    continue
                }
                let data = try await fetch(site.appendingPathComponent(String(f.p.dropFirst())))
                guard SiteStore.hex(SHA256.hash(data: data)) == f.h else { throw Problem(why: "\(f.p) doesn't match its fingerprint") }
                try data.write(to: to)
            }
            try JSONEncoder().encode(list).write(to: part.appendingPathComponent(SiteStore.listName))
            let to = folder(list.release)
            try? files.removeItem(at: to)
            try files.moveItem(at: part, to: to)
        } catch {
            try? files.removeItem(at: part)
            throw error
        }
    }

    // MARK: - On disk

    static let listName = "app-release.json"

    func folder(_ release: String) -> URL { root.appendingPathComponent("site-\(release)", isDirectory: true) }

    /// Every file the copy's own list names is there. Contents were checked when it came; this catches a folder the
    /// phone or a restore emptied.
    private func whole(_ release: String) -> Bool {
        let at = folder(release)
        guard let d = try? Data(contentsOf: at.appendingPathComponent(SiteStore.listName)), let list = try? JSONDecoder().decode(Release.self, from: d), !list.files.isEmpty else { return false }
        return list.files.allSatisfy { files.fileExists(atPath: at.appendingPathComponent(String($0.p.dropFirst())).path) }
    }

    /// The release list that shipped inside the app (build-www.mjs puts it there).
    private func shippedRelease() -> Release? {
        (try? Data(contentsOf: shipped.appendingPathComponent(SiteStore.listName))).flatMap { try? JSONDecoder().decode(Release.self, from: $0) }
    }

    /// Clear every fetched copy but the ones in use.
    private func clear(keeping: [String]) {
        let keep = Set(keeping.map { folder($0).lastPathComponent } + [opened?.lastPathComponent].compactMap { $0 })
        for f in (try? files.contentsOfDirectory(at: root, includingPropertiesForKeys: nil)) ?? [] {
            let n = f.lastPathComponent
            if (n.hasPrefix("site-") || n.hasPrefix("part-")) && !keep.contains(n) { try? files.removeItem(at: f) }
        }
    }

    private var stateFile: URL { root.appendingPathComponent("state.json") }
    private func readState() -> State { (try? Data(contentsOf: stateFile)).flatMap { try? JSONDecoder().decode(State.self, from: $0) } ?? State() }
    private func write(_ s: State) {
        try? files.createDirectory(at: root, withIntermediateDirectories: true)
        try? JSONEncoder().encode(s).write(to: stateFile, options: .atomic)
    }

    // MARK: - Small rules

    /// A release's name goes in a folder name, so it's letters, digits and dashes only.
    static func plain(_ s: String) -> Bool { !s.isEmpty && s.count <= 64 && s.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || $0 == "-") } }
    /// A plain path under the site's root: no "..", nothing empty, nothing hidden, no query.
    static func safe(_ p: String) -> Bool {
        guard p.hasPrefix("/"), p.count <= 300 else { return false }
        let parts = p.dropFirst().split(separator: "/", omittingEmptySubsequences: false)
        return !parts.isEmpty && parts.allSatisfy { part in
            !part.isEmpty && !part.hasPrefix(".") && part.allSatisfy { $0.isASCII && ($0.isLetter || $0.isNumber || "-_.@+".contains($0)) }
        }
    }
    static func hex<D: Sequence>(_ d: D) -> String where D.Element == UInt8 { d.map { String(format: "%02x", $0) }.joined() }
    static func print(of file: URL) -> String? { (try? Data(contentsOf: file, options: .mappedIfSafe)).map { hex(SHA256.hash(data: $0)) } }

    private func begin() -> Bool { locked { if busy { return false }; busy = true; return true } }
    private func end() { locked { busy = false } }
    private func locked<T>(_ work: () -> T) -> T { lock.lock(); defer { lock.unlock() }; return work() }
}
