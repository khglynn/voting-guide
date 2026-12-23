import Capacitor
import UIKit

/// What the page can ask of the app: `Capacitor.Plugins.Kit`.
///   ready()   the page painted, so this copy of the site is good. Every page calls it, or a fetched copy is dropped
///             after three opens (SiteStore)
///   status()  which copy is open, and whether a newer one is waiting
///   print()   the phone's own print sheet, which also saves a PDF. `window.print()` does nothing in an app
@objc(KitPlugin)
public class KitPlugin: CAPPlugin, CAPBridgedPlugin {
    public let identifier = "KitPlugin"
    public let jsName = "Kit"
    public let pluginMethods: [CAPPluginMethod] = [
        CAPPluginMethod(name: "ready", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "status", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "check", returnType: CAPPluginReturnPromise),
        CAPPluginMethod(name: "print", returnType: CAPPluginReturnPromise)
    ]
    private var store: SiteStore? { (bridge?.viewController as? KitViewController)?.store }

    @objc func ready(_ call: CAPPluginCall) {
        store?.markReady()
        call.resolve()
    }

    @objc func status(_ call: CAPPluginCall) {
        call.resolve((store?.status() ?? [:]) as PluginCallResultData)
    }

    /// Look for a newer copy now, and say what happened. The Simulator run uses it.
    @objc func check(_ call: CAPPluginCall) {
        guard let s = store else { call.resolve(["said": "none"]); return }
        Task { call.resolve(["said": "\(await s.check())"]) }
    }

    @objc func print(_ call: CAPPluginCall) {
        DispatchQueue.main.async { [weak self] in
            guard let web = self?.bridge?.webView else { call.reject("no page to print"); return }
            let p = UIPrintInteractionController.shared
            let info = UIPrintInfo(dictionary: nil)
            info.outputType = .general
            info.jobName = call.getString("name") ?? "Print"
            p.printInfo = info
            p.printFormatter = web.viewPrintFormatter()
            p.present(animated: true) { _, done, _ in call.resolve(["done": done]) }
        }
    }
}
