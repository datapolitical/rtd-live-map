import Foundation

// The settings the rider can change, kept on the phone as the website keeps them (map.js loadOptions): one JSON
// object of true/false values; a value that is not true or false, or a missing one, is the default.

extension MapOptions {
    private static let names = ["showGarageVehicles", "combineBadges", "colourByDelay", "showDebugInfo"]

    init(text: String?) {
        self.init()
        guard let text, let data = text.data(using: .utf8),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any] else { return }
        func flag(_ name: String) -> Bool? {
            guard let number = object[name] as? NSNumber, CFGetTypeID(number) == CFBooleanGetTypeID() else { return nil }
            return number.boolValue
        }
        showGarageVehicles = flag("showGarageVehicles") ?? showGarageVehicles
        combineBadges = flag("combineBadges") ?? combineBadges
        colourByDelay = flag("colourByDelay") ?? colourByDelay
        showDebugInfo = flag("showDebugInfo") ?? showDebugInfo
    }

    var text: String {
        let object: [String: Bool] = [
            "showGarageVehicles": showGarageVehicles, "combineBadges": combineBadges,
            "colourByDelay": colourByDelay, "showDebugInfo": showDebugInfo
        ]
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return "{}" }
        return String(decoding: data, as: UTF8.self)
    }
}

// What the settings screen's "copy" gives: the app's version and what it is showing, for a bug report.
enum DebugInfo {
    static var version: String {
        let info = Bundle.main.infoDictionary
        let short = info?["CFBundleShortVersionString"] as? String ?? "?"
        let build = info?["CFBundleVersion"] as? String ?? "?"
        return "\(short) (\(build))"
    }

    @MainActor
    static func text(live: LiveModel, browse: BrowseModel, now: TimeInterval) -> String {
        let fleet = live.fleet
        var lines = ["RTD Live Map for iPhone \(version)"]
        lines.append("connection: \(live.link)\(live.confirmed ? ", confirmed" : "")")
        if let fleet {
            let age = fleet.age(at: now).map { "\($0) s" } ?? "unknown"
            lines.append("vehicles: \(fleet.vehicles.count), routes: \(fleet.routes.count), feed age: \(age), revision: \(fleet.sequence)")
        } else {
            lines.append("vehicles: none yet")
        }
        lines.append("route shown: \(browse.filter?.label ?? "none")")
        lines.append("stop open: \(browse.stop?.place.id ?? "none")")
        lines.append("expanded stations: \(browse.expanded.isEmpty ? "none" : browse.expanded.sorted().joined(separator: ", "))")
        lines.append("at a station: \(browse.atStation.filter { $0.value }.keys.sorted().joined(separator: ", "))")
        if let view = browse.view {
            lines.append(String(format: "map: %.2f m per point, minutes %@", view.metresPerPoint, view.showsMinutes ? "on" : "off"))
        }
        lines.append("settings: \(browse.options.text)")
        lines.append("stops file: \(browse.site.stops.value == nil ? "not loaded" : "loaded")")
        return lines.joined(separator: "\n")
    }
}
