import CryptoKit
import Foundation

/* SiteStore, on a Mac, against a made-up site in memory. Run by site-store.sh. */

var failed = 0
func check(_ name: String, _ ok: Bool, _ more: String = "") {
    print("\(ok ? "PASS" : "FAIL")  \(name)\(ok || more.isEmpty ? "" : "  (\(more))")")
    if !ok { failed += 1 }
}
let fm = FileManager.default
let base = fm.temporaryDirectory.appendingPathComponent("site-store-\(UUID().uuidString)", isDirectory: true)
let siteURL = URL(string: "https://example.test")!

final class Site {
    var files: [String: Data] = [:]
    var release = ""
    var shell = 1
    var asked: [String] = []
    var down = false
    var lies: Set<String> = []
    func put(_ release: String, _ f: [String: String], shell: Int = 1) { self.release = release; self.shell = shell; files = f.mapValues { Data($0.utf8) } }
    func list() -> Data {
        let l = files.map { ["p": $0.key, "h": SiteStore.hex(SHA256.hash(data: $0.value))] }.sorted { $0["p"]! < $1["p"]! }
        return try! JSONSerialization.data(withJSONObject: ["release": release, "shell": shell, "files": l] as [String: Any])
    }
    func get(_ u: URL) async throws -> Data {
        if down { throw URLError(.notConnectedToInternet) }
        if u.path == "/app/release.json" { return list() }
        asked.append(u.path)
        guard let d = files[u.path] else { throw URLError(.fileDoesNotExist) }
        return lies.contains(u.path) ? Data("a captive portal's login page".utf8) : d
    }
}

func phone(_ name: String, _ site: Site, binary: String = "1.0 (1)", shell: Int = 1) -> SiteStore {
    let home = base.appendingPathComponent(name, isDirectory: true)
    let shipped = home.appendingPathComponent("shipped", isDirectory: true)
    if !fm.fileExists(atPath: shipped.path) {
        try! fm.createDirectory(at: shipped, withIntermediateDirectories: true)
        for (p, d) in site.files { let f = shipped.appendingPathComponent(String(p.dropFirst())); try! fm.createDirectory(at: f.deletingLastPathComponent(), withIntermediateDirectories: true); try! d.write(to: f) }
        try! site.list().write(to: shipped.appendingPathComponent(SiteStore.listName))
    }
    return SiteStore(site: siteURL, shell: shell, binary: binary, shipped: shipped, root: home.appendingPathComponent("fetched", isDirectory: true), fetch: site.get)
}
func page(_ u: URL) -> String { (try? String(contentsOf: u.appendingPathComponent("index.html"), encoding: .utf8)) ?? "none" }

@main struct Run {
    static func main() async {
        let A = ["/index.html": "A", "/assets/a.js": "a", "/data/tx.json": "big"]
        let B = ["/index.html": "B", "/assets/b.js": "b", "/data/tx.json": "big"]

        do {
            let site = Site(); site.put("r-a", A)
            let p = phone("plain", site)
            check("first open is the copy in the app", page(p.folderToOpen()) == "A")
            check("same release: nothing to do", await p.check() == .upToDate && site.asked.isEmpty)
            site.put("r-b", B)
            check("a new release comes down", await p.check() == .waiting("r-b"))
            check("only what changed is fetched", site.asked.sorted() == ["/assets/b.js", "/index.html"], site.asked.joined(separator: " "))
            check("asking again fetches nothing more", await p.check() == .waiting("r-b") && site.asked.count == 2)
            let q = phone("plain", site)
            check("the next open is the new copy", page(q.folderToOpen()) == "B")
            q.markReady()
            check("status says it came from the site", q.status()["from"] as? String == "site" && q.status()["release"] as? String == "r-b")
            for _ in 0..<6 { _ = phone("plain", site).folderToOpen() }
            check("a copy that painted stays, however often it opens", page(phone("plain", site).folderToOpen()) == "B")
            site.down = true
            let r = phone("plain", site)
            check("no signal: it still opens", page(r.folderToOpen()) == "B")
            if case .failed = await r.check() { check("no signal: the check fails quietly", true) } else { check("no signal: the check fails quietly", false) }
            site.down = false
            site.put("r-c", ["/index.html": "C", "/data/tx.json": "big"])
            let t = phone("plain", site); _ = t.folderToOpen(); _ = await t.check()
            let u = phone("plain", site)
            check("the one after replaces it", page(u.folderToOpen()) == "C")
            let left = (try? fm.contentsOfDirectory(atPath: base.appendingPathComponent("plain/fetched").path))?.sorted() ?? []
            check("old copies are cleared", left == ["site-r-c", "state.json"], left.joined(separator: " "))
        }
        do {
            let site = Site(); site.put("r-a", A)
            let p = phone("bad", site); _ = p.folderToOpen()
            site.put("r-b", B); _ = await p.check()
            var saw: [String] = []
            for _ in 0..<5 { saw.append(page(phone("bad", site).folderToOpen())) }
            check("a copy that never paints is dropped after three opens", saw == ["B", "B", "B", "A", "A"], saw.joined())
            let q = phone("bad", site); _ = q.folderToOpen()
            check("and is never tried again", await q.check() == .upToDate && !q.hasNext)
            site.put("r-c", ["/index.html": "C"])
            check("the release after it is", await q.check() == .waiting("r-c") && page(phone("bad", site).folderToOpen()) == "C")
        }
        do {
            let site = Site(); site.put("r-a", A)
            let p = phone("lie", site); _ = p.folderToOpen()
            site.put("r-b", B); site.lies = ["/assets/b.js"]
            check("a file that isn't what the list says stops it", await p.check() == .failed("/assets/b.js doesn't match its fingerprint"))
            check("and leaves nothing behind", page(phone("lie", site).folderToOpen()) == "A")
            site.lies = []
            check("a clean try later works", await phone("lie", site).check() == .waiting("r-b"))
        }
        do {
            let site = Site(); site.put("r-a", A)
            let p = phone("shell", site); _ = p.folderToOpen()
            site.put("r-b", B, shell: 2)
            check("a release that needs newer native code waits for the app", await p.check() == .needsNewerApp && page(phone("shell", site).folderToOpen()) == "A")
        }
        do {
            let site = Site(); site.put("r-a", A)
            let p = phone("binary", site); _ = p.folderToOpen()
            site.put("r-b", B); _ = await p.check(); _ = phone("binary", site).folderToOpen()
            check("a new version of the app opens its own copy", page(phone("binary", site, binary: "1.0 (2)").folderToOpen()) == "A")
        }
        do {
            let site = Site(); site.put("r-a", A)
            let p = phone("back", site); _ = p.folderToOpen()
            site.put("r-b", B); _ = await p.check()
            site.put("r-a", A)
            check("the site rolls back: the waiting copy is dropped", await p.check() == .upToDate && page(phone("back", site).folderToOpen()) == "A")
        }
        do {
            let site = Site(); site.put("r-a", A)
            let p = phone("torn", site); _ = p.folderToOpen()
            site.put("r-b", B); _ = await p.check(); let q = phone("torn", site); _ = q.folderToOpen(); q.markReady()
            try? fm.removeItem(at: base.appendingPathComponent("torn/fetched/site-r-b/assets/b.js"))
            check("a copy with a file missing is never opened", page(phone("torn", site).folderToOpen()) == "A")
        }
        do {
            let site = Site(); site.put("r-a", A)
            let p = phone("path", site); _ = p.folderToOpen()
            for bad in ["/../../evil.js", "/.hidden", "/a//b.js", "/a?b.js", "no-slash.js"] {
                site.put("r-x", ["/index.html": "X", bad: "x"])
                if case .failed = await p.check() { check("refuses the path \(bad)", true) } else { check("refuses the path \(bad)", false) }
            }
            site.put("../r", B)
            if case .failed = await p.check() { check("refuses a release name that isn't plain", true) } else { check("refuses a release name that isn't plain", false) }
            site.put("r-y", ["/assets/only.js": "x"])
            if case .failed = await p.check() { check("refuses a list with no page in it", true) } else { check("refuses a list with no page in it", false) }
        }
        try? fm.removeItem(at: base)
        print(failed == 0 ? "site-store: every check passed" : "site-store: \(failed) failed")
        exit(failed == 0 ? 0 : 1)
    }
}
