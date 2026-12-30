import Foundation

// What a Live Activity shows, as plain values and words. The app and the widget extension both compile this
// file, and the unit tests run it with made-up times. Nothing here reads a clock the caller did not hand in.

struct RideActivityState: Codable, Hashable {
    enum Basis: String, Codable, Hashable {
        case live            // the feed has a prediction for this stop
        case scheduleOnly    // only the timetable: no live position or prediction yet
        case unavailable     // the feed has nothing for this stop right now
    }

    var scheduled: Date?
    var predicted: Date?
    var reportedAt: Date?    // when the vehicle or prediction last reported
    var basis: Basis
    var nextStop: String?    // the stop the vehicle is heading for, when following a vehicle
    var canceled = false

    // How long after its last report the data stops counting as current: the same two minutes the map uses.
    static let freshSeconds: TimeInterval = 120

    // The date the system should call this content old. It never sits in the future past the freshness limit.
    var staleDate: Date? {
        reportedAt.map { $0.addingTimeInterval(Self.freshSeconds) }
    }
}

// The words and numbers on screen for one state at one moment.
struct RideActivityDisplay: Equatable {
    enum Tone: Equatable { case normal, late, early, warning, muted }

    var headline: String          // "4 min", "Last known 8:12 AM", "Canceled"
    var target: Date?             // the moment a live countdown runs to; nil when no countdown may be shown
    var status: String            // "3 min late", "Scheduled", "Not updated"
    var detail: String            // the line under it
    var tone: Tone
    var current: Bool             // false whenever the data is old, missing or only the timetable

    static func make(_ state: RideActivityState, isStale: Bool, now: Date) -> RideActivityDisplay {
        if state.canceled {
            return RideActivityDisplay(headline: "Canceled", target: nil, status: "Canceled",
                                       detail: "Check another trip", tone: .warning, current: false)
        }
        let age = state.reportedAt.map { max(0, now.timeIntervalSince($0)) }
        let old = isStale || (age ?? .infinity) > RideActivityState.freshSeconds

        switch state.basis {
        case .unavailable:
            return RideActivityDisplay(headline: "No prediction", target: nil, status: "No prediction",
                                       detail: "RTD has no time for this stop right now", tone: .muted, current: false)
        case .scheduleOnly:
            guard let scheduled = state.scheduled else {
                return RideActivityDisplay(headline: "No time", target: nil, status: "Schedule only",
                                           detail: "No live position yet", tone: .muted, current: false)
            }
            return RideActivityDisplay(headline: "Scheduled " + Denver.clock(scheduled), target: nil,
                                       status: "Schedule only", detail: "No live position yet",
                                       tone: .muted, current: false)
        case .live:
            guard let predicted = state.predicted else {
                return RideActivityDisplay(headline: "No prediction", target: nil, status: "No prediction",
                                           detail: "RTD has no time for this stop right now", tone: .muted, current: false)
            }
            if old {
                let when = age.map { "Last updated " + RideActivityDisplay.elapsed(Int($0)) + " ago" } ?? "Update time unknown"
                return RideActivityDisplay(headline: "Last known " + Denver.clock(predicted), target: nil,
                                           status: "Not updated", detail: when, tone: .warning, current: false)
            }
            if predicted <= now {
                return RideActivityDisplay(headline: "Due now", target: nil, status: "Due now",
                                           detail: "Predicted \(Denver.clock(predicted))", tone: .normal, current: true)
            }
            let late = state.scheduled.map { predicted.timeIntervalSince($0) }
            let minutes = late.map { Int(($0 / 60).rounded()) }
            var tone = Tone.normal
            var status = "Live"
            if let minutes {
                if minutes == 0 { status = "On time" }
                else if minutes > 0 { status = "\(minutes) min late"; tone = .late }
                else { status = "\(-minutes) min early"; tone = .early }
            }
            let detail = state.scheduled.map { "Predicted \(Denver.clock(predicted)) · scheduled \(Denver.clock($0))" }
                ?? "Predicted \(Denver.clock(predicted))"
            return RideActivityDisplay(headline: "", target: predicted, status: status, detail: detail,
                                       tone: tone, current: true)
        }
    }

    static func elapsed(_ seconds: Int) -> String {
        if seconds < 60 { return "\(seconds) s" }
        if seconds < 3600 { return "\(seconds / 60) min" }
        return "\(seconds / 3600) hr"
    }
}

// The link a Live Activity or notification carries, and how the app reads it back.
enum RideLink {
    static let scheme = "rtdlivemap"

    struct Target: Equatable {
        var vehicle: String
        var trip: String
        var stopSequence: Int?
        var place: String? = nil      // a learned trip's boarding stop, when the link is not for one vehicle
    }

    static func url(vehicle: String, trip: String, stopSequence: Int?, place: String? = nil) -> URL? {
        var parts = URLComponents()
        parts.scheme = scheme
        parts.host = "ride"
        var items = [URLQueryItem(name: "vehicle", value: vehicle), URLQueryItem(name: "trip", value: trip)]
        if let stopSequence { items.append(URLQueryItem(name: "stop", value: String(stopSequence))) }
        if let place, !place.isEmpty { items.append(URLQueryItem(name: "place", value: place)) }
        parts.queryItems = items
        return parts.url
    }

    static func parse(_ url: URL) -> Target? {
        guard url.scheme == scheme, url.host == "ride",
              let items = URLComponents(url: url, resolvingAgainstBaseURL: false)?.queryItems else { return nil }
        func value(_ name: String) -> String? { items.first { $0.name == name }?.value }
        let vehicle = value("vehicle") ?? ""
        let place = value("place").flatMap { $0.isEmpty ? nil : $0 }
        guard !vehicle.isEmpty || place != nil else { return nil }
        return Target(vehicle: vehicle, trip: value("trip") ?? "", stopSequence: value("stop").flatMap { Int($0) },
                      place: place)
    }
}
