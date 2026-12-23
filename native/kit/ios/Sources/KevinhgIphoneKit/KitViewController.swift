import Capacitor
import UIKit

/// The app's one screen: the site, from the copy on the phone (SiteStore), kept in step with the live one.
///
/// `plugins.Kit` in capacitor.config.json sets it up:
///   site   "https://vote.kevinhg.com", where the site lives
///   shell  1, raised when the site starts to need native code that older apps don't have
/// With no `site`, the app is an ordinary Capacitor app: it opens what it shipped with, or the address in `server.url`.
open class KitViewController: CAPBridgeViewController {
    /// A newer copy is swapped in when someone comes back after this long, never while they're in the middle of something.
    static let away: TimeInterval = 30 * 60
    static let between: TimeInterval = 10 * 60

    private(set) var store: SiteStore?
    private var left: Date?
    private var asked: Date?

    override open func instanceDescriptor() -> InstanceDescriptor {
        let d = super.instanceDescriptor()
        let kit = d.pluginConfigurations["Kit"] as? [String: Any]
        guard let s = kit?["site"] as? String, let site = URL(string: s), site.scheme == "https",
              let library = FileManager.default.urls(for: .libraryDirectory, in: .userDomainMask).first else { return d }
        let info = Bundle.main.infoDictionary
        let binary = "\(info?["CFBundleShortVersionString"] as? String ?? "") (\(info?["CFBundleVersion"] as? String ?? ""))"
        let store = SiteStore(site: site, shell: kit?["shell"] as? Int ?? 1, binary: binary, shipped: d.appLocation,
                              // NoCloud: the system leaves it alone, and it isn't in the phone's backup. It's all on the site.
                              root: library.appendingPathComponent("NoCloud/site", isDirectory: true), fetch: KitViewController.fetch)
        self.store = store
        d.appLocation = store.folderToOpen()
        return d
    }

    override open func capacitorDidLoad() {
        super.capacitorDidLoad()
        // Safari has the edge swipe for Back, and so does a site on the Home Screen. A web view has it only when asked.
        webView?.allowsBackForwardNavigationGestures = true
        // The page's own colour (the asset catalog's "Page", light and dark) behind it, so nothing flashes white as it opens.
        if let page = UIColor(named: "Page") {
            webView?.backgroundColor = page
            webView?.scrollView.backgroundColor = page
        }
        let note = NotificationCenter.default
        note.addObserver(self, selector: #selector(gone), name: UIApplication.didEnterBackgroundNotification, object: nil)
        note.addObserver(self, selector: #selector(back), name: UIApplication.willEnterForegroundNotification, object: nil)
        // Once the page has had the network to itself.
        DispatchQueue.main.asyncAfter(deadline: .now() + 3) { [weak self] in self?.look() }
    }

    @objc private func gone() { left = Date() }
    @objc private func back() {
        if let l = left, Date().timeIntervalSince(l) >= KitViewController.away, let s = store, s.hasNext {
            setServerBasePath(path: s.folderToOpen().path)
        }
        left = nil
        look()
    }

    /// Ask the site if there's something newer, at most every ten minutes.
    func look() {
        guard let s = store, asked.map({ Date().timeIntervalSince($0) >= KitViewController.between }) ?? true else { return }
        asked = Date()
        Task.detached(priority: .utility) {
            let said = await s.check()
            CAPLog.print("Kit: \(said)")
        }
    }

    /// One file from the site, whole or not at all.
    static func fetch(_ url: URL) async throws -> Data {
        var r = URLRequest(url: url, cachePolicy: .reloadRevalidatingCacheData, timeoutInterval: 30)
        r.httpShouldHandleCookies = false
        let (data, answer) = try await URLSession.shared.data(for: r)
        guard let h = answer as? HTTPURLResponse, h.statusCode == 200, h.url?.host == url.host else { throw URLError(.badServerResponse) }
        return data
    }
}
