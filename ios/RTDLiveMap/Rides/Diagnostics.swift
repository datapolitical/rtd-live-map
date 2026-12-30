import Foundation
import Combine

// What a rider can copy and paste when the map is slow: how long the first vehicles took, how long coming back
// took, and how old the selected vehicle's report is. No location, no rides, no names.
@MainActor
final class Diagnostics: ObservableObject {
    struct Resume: Identifiable, Equatable {
        let id = UUID()
        let seconds: Double
        let vehicles: Int
    }

    @Published private(set) var firstShown: Double?       // seconds from the map opening to any vehicles on screen
    @Published private(set) var firstCurrent: Double?     // and to vehicles reported within the last 3 minutes
    @Published private(set) var firstCurrentCount = 0
    @Published private(set) var resumes: [Resume] = []
    @Published private(set) var follows: [String] = []    // start, stop and why, for following while the phone is locked
    @Published private(set) var polls = 0                 // light-feed updates while locked, since the app opened

    private let opened = ProcessInfo.processInfo.systemUptime
    private var returned: Double?
    private var sawBackground = false

    func noteFleet(_ fleet: Fleet?) {
        guard let fleet else { return }
        let uptime = ProcessInfo.processInfo.systemUptime
        let now = Date().timeIntervalSince1970
        if firstShown == nil { firstShown = uptime - opened }
        guard fleet.current(at: now) else { return }
        if firstCurrent == nil {
            firstCurrent = uptime - opened
            firstCurrentCount = fleet.inService.count
        }
        if let returned {
            resumes.append(Resume(seconds: uptime - returned, vehicles: fleet.inService.count))
            if resumes.count > 5 { resumes.removeFirst(resumes.count - 5) }
            self.returned = nil
        }
    }

    func noteBackground() { sawBackground = true }

    func noteFollow(_ text: String, at date: Date = Date()) {
        follows.append("\(Denver.clock(date)) \(text)")
        if follows.count > 8 { follows.removeFirst(follows.count - 8) }
    }

    func notePoll(at date: Date) { polls += 1 }

    func noteActive() {
        guard sawBackground else { return }
        sawBackground = false
        returned = ProcessInfo.processInfo.systemUptime
    }

    static var build: String {
        let info = Bundle.main.infoDictionary
        let version = info?["CFBundleShortVersionString"] as? String ?? "?"
        let number = info?["CFBundleVersion"] as? String ?? "?"
        #if DEBUG
        return "\(version) (\(number)) debug"
        #else
        return "\(version) (\(number))"
        #endif
    }

    private func seconds(_ value: Double?) -> String {
        value.map { String(format: "%.2f s", $0) } ?? "not yet"
    }

    func report(feed: String, selectedAge: Int?, selectedNote: String?) -> String {
        var lines = ["RTD Live Map diagnostics", "Build: \(Self.build)"]
        lines.append("Map opened to first vehicles on screen: \(seconds(firstShown))")
        lines.append("Map opened to first current vehicles: \(seconds(firstCurrent))"
                     + (firstCurrent == nil ? "" : " (\(firstCurrentCount) in service)"))
        if resumes.isEmpty {
            lines.append("Coming back from the background: no case yet")
        } else {
            lines.append("Coming back from the background, to current vehicles:")
            for item in resumes { lines.append("  \(seconds(item.seconds)) (\(item.vehicles) in service)") }
        }
        lines.append("Feed: \(feed)")
        if follows.isEmpty {
            lines.append("Following while locked: not used yet")
        } else {
            lines.append("Following while locked (\(polls) light updates):")
            for item in follows { lines.append("  \(item)") }
        }
        if let selectedAge {
            lines.append("Selected vehicle: last reported \(selectedAge) s ago")
        } else {
            lines.append("Selected vehicle: " + (selectedNote ?? "none selected"))
        }
        lines.append("Nothing about your location or rides is in this report.")
        return lines.joined(separator: "\n")
    }
}
