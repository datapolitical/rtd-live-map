import Foundation

// What a Live Activity shows, as plain values and words. The app and the widget extension both compile this
// file, and the unit tests run it with made-up times. Nothing here reads a clock the caller did not hand in.
// The whole state, with the attributes, must stay under four kilobytes: every name in it is cut to a short length.

struct RideActivityState: Codable, Hashable {
    enum Basis: String, Codable, Hashable {
        case live            // the feed has a prediction for this stop
        case scheduleOnly    // only the timetable: no live position or prediction yet
        case unavailable     // the feed has nothing for this stop right now
    }

    // Why this stop is the one the minutes are for.
    enum StopRole: String, Codable, Hashable {
        case picked          // the rider picked it on the vehicle's card
        case nearYou         // the closest stop to the rider that the trip has not reached yet
        case next            // neither: the vehicle's next stop, labelled as such
    }

    var scheduled: Date?
    var predicted: Date?
    var reportedAt: Date?    // when the vehicle or prediction last reported
    var basis: Basis
    var stopName: String? = nil     // the rider's stop; nil for a usual trip's departure, whose stop is fixed (the attributes)
    var role: StopRole = .picked
    var stopsAway: Int? = nil       // stops left to the rider's stop, counting it; nil when not known
    var canceled = false
    var arrivedAt: Date? = nil      // set on the last update: the vehicle reached the rider's stop
    var handedOff = false           // the app ended the card itself: nothing will update it, so it shows a time, never minutes

    // How long after its last report the data stops counting as current: the same two minutes the map uses.
    static let freshSeconds: TimeInterval = 120

    // The time the card counts to: the prediction, else the timetable.
    var lastKnownTime: Date? { predicted ?? scheduled }

    // True while the card shows minutes: a live prediction with a report, not handed to iOS, not canceled. Every other card
    // shows a clock time ("Last known 8:06 AM", "Expected", "Scheduled") or plain words, which do not go wrong by themselves.
    var showsMinutes: Bool {
        basis == .live && predicted != nil && reportedAt != nil && !handedOff && !canceled && arrivedAt == nil
    }

    // The date the system should call this content old. A card with minutes is old two minutes after its last report, whatever
    // the stop's time is: the minutes are plain text, only as new as the moment the card was drawn, and nothing counts them
    // down. A card that shows a clock time keeps the later date: never before the stop's own time, so that the one draw
    // after it reads "Passed 8:06 AM", never a "Last known" that looks like a coming vehicle. The last update ("Arrived") is
    // never old. iOS may not draw the card at this date at all, so while the app runs and has no new answer it sends the old
    // card itself (RideActivities.flagOld).
    var staleDate: Date? {
        guard arrivedAt == nil else { return nil }
        if showsMinutes { return reportedAt.map { $0.addingTimeInterval(Self.freshSeconds) } }
        return passedDate
    }

    // The stale date for a card put up again at `now`: the two-minute date while it is still ahead; when the report is already
    // older than that the card shows a clock time until the app sends a new answer, and keeps the later date (a date that
    // has already passed is no use: a card started with one is not drawn at all).
    func staleDate(after now: Date) -> Date? {
        staleDate.flatMap { $0 > now ? $0 : nil } ?? passedDate.flatMap { $0 > now ? $0 : nil }
    }

    // The later date: two minutes after the report but never before the stop's time. For a card that shows a clock time, and
    // for a card whose report is already old when it is drawn again.
    var passedDate: Date? {
        guard arrivedAt == nil else { return nil }
        let report = reportedAt.map { $0.addingTimeInterval(Self.freshSeconds) }
        let passed = lastKnownTime.map { $0.addingTimeInterval(1) }
        guard let report else { return passed }
        guard let passed else { return report }
        return max(report, passed)
    }
}

// Words and shortened names.
enum RideWords {
    // "now" under a minute, then whole minutes (rounded down: "8 min" means at least eight), then hours.
    static func minutes(_ seconds: TimeInterval) -> String {
        if seconds < 60 { return "now" }
        let whole = Int(seconds / 60)
        if whole < 60 { return "\(whole) min" }
        let hours = whole / 60
        let rest = whole % 60
        return rest == 0 ? "\(hours) h" : "\(hours) h \(rest) min"
    }

    // The Dynamic Island's narrow slot: "8m", "now", "1h5m".
    static func compact(_ seconds: TimeInterval) -> String {
        if seconds < 60 { return "now" }
        let whole = Int(seconds / 60)
        if whole < 60 { return "\(whole)m" }
        let rest = whole % 60
        return rest == 0 ? "\(whole / 60)h" : "\(whole / 60)h\(rest)m"
    }

    static func stops(_ count: Int) -> String { count == 1 ? "1 stop away" : "\(count) stops away" }

    // A name cut to `limit` characters at a word when that keeps most of it, with an ellipsis. Never longer than `limit`.
    static func shorten(_ text: String, limit: Int) -> String {
        let clean = text.split(whereSeparator: { $0 == " " || $0 == "\n" }).joined(separator: " ")
        guard clean.count > limit, limit > 1 else { return clean }
        let head = String(clean.prefix(limit - 1))
        if let space = head.lastIndex(of: " "), head.distance(from: head.startIndex, to: space) >= (limit - 1) * 6 / 10 {
            return String(head[..<space]) + "\u{2026}"
        }
        return head.trimmingCharacters(in: .whitespaces) + "\u{2026}"
    }

    static let stopLimit = 44
    static let destinationLimit = 40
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

// The Lock Screen card and the Dynamic Island, as words: what each line says right now.
//   [20]  to Colfax & Billings        8 min
//         16th & California         8:06 AM
//         5 min late · 3 stops away
struct RideCardText: Equatable {
    var title: String             // "to Colfax & Billings"
    var stopLine: String          // the rider's stop; "Next stop: ..." when it is only the vehicle's next stop
    var big: String               // "8 min", "now", "8:06 AM" (a card nothing updates), "Scheduled", "Canceled", "Arrived"
    var small: String             // under the big text: the time, "8:06 AM"; "Last known" or "Expected" under a clock time
    var status: String            // "5 min late · 3 stops away"; empty when there is nothing to say
    var compact: String           // the island's trailing text, "8m"; empty when an icon is used
    var compactIcon: String?
    var tone: RideActivityDisplay.Tone
    var current: Bool             // false whenever the data is old, missing or only the timetable

    static func make(info: RideInfo, state: RideActivityState, isStale: Bool, now: Date) -> RideCardText {
        let title = info.destination.isEmpty ? "Route \(info.routeLabel)"
            : "to " + RideWords.shorten(info.destination, limit: RideWords.destinationLimit)
        let name = RideWords.shorten((state.stopName ?? info.stopName), limit: RideWords.stopLimit)
        let stopLine: String
        if name.isEmpty { stopLine = "Finding your stop" }
        else if state.stopName != nil, state.role == .next { stopLine = "Next stop: " + name }
        else { stopLine = name }
        func card(_ big: String, small: String = "", status: String = "", compact: String = "", icon: String? = nil,
                  tone: RideActivityDisplay.Tone, current: Bool) -> RideCardText {
            RideCardText(title: title, stopLine: stopLine, big: big, small: small, status: status,
                         compact: compact, compactIcon: icon, tone: tone, current: current)
        }
        // The stop's time has gone by and nothing has updated the card since: it says so and never counts down.
        func passed(_ time: Date) -> RideCardText {
            card("Passed", small: Denver.clock(time), status: "Not updated", icon: "clock", tone: .muted, current: false)
        }

        if let arrived = state.arrivedAt {
            return card("Arrived", small: Denver.clock(arrived), icon: "checkmark.circle", tone: .normal, current: false)
        }
        if state.canceled {
            return card("Canceled", status: "Check another trip", icon: "xmark.circle", tone: .warning, current: false)
        }
        let age = state.reportedAt.map { max(0, now.timeIntervalSince($0)) }
        let old = isStale || (age ?? .infinity) > RideActivityState.freshSeconds
        switch state.basis {
        case .unavailable:
            return card("No time", status: "No time from RTD", icon: "questionmark.circle", tone: .muted, current: false)
        case .scheduleOnly:
            // Only the timetable: never minutes, whatever the clock says. Once its time has gone by with no report
            // since, it is a time that passed.
            if old, let scheduled = state.scheduled, scheduled <= now { return passed(scheduled) }
            let when = state.scheduled.map { Denver.clock($0) } ?? ""
            return card("Scheduled", small: when, status: "No live position yet", icon: "calendar", tone: .muted, current: false)
        case .live:
            guard let predicted = state.predicted else {
                return card("No time", status: "No time from RTD", icon: "questionmark.circle", tone: .muted, current: false)
            }
            if old {
                if predicted <= now { return passed(predicted) }
                // Old data is never minutes: the minutes would be wrong by the time anyone reads them. It is the time RTD last gave.
                // When the report was made is a clock time too, never "2 min ago": the card is plain text that nothing draws again,
                // so "ago" would stand still while the clock moved on (it said "2 min ago" eight minutes later).
                let note = state.reportedAt.map { "Not updated \u{00B7} as of " + Denver.clock($0) } ?? "Not updated \u{00B7} update time unknown"
                return card(Denver.clock(predicted), small: "Last known", status: note, icon: "clock.badge.exclamationmark",
                            tone: .warning, current: false)
            }
            let seconds = predicted.timeIntervalSince(now)
            var parts: [String] = []
            var tone = RideActivityDisplay.Tone.normal
            if let scheduled = state.scheduled {
                let minutes = Int((predicted.timeIntervalSince(scheduled) / 60).rounded())
                if minutes == 0 { parts.append("On time") }
                else if minutes > 0 { parts.append("\(minutes) min late"); tone = .late }
                else { parts.append("\(-minutes) min early"); tone = .early }
            }
            if state.role != .next, let away = state.stopsAway, away >= 1 { parts.append(RideWords.stops(away)) }
            if state.handedOff {
                // The app ended this card itself and nothing will draw it again before its stale date: minutes would stand
                // still and be wrong. It shows when the vehicle is expected, as a clock time.
                if predicted <= now { return passed(predicted) }
                return card(Denver.clock(predicted), small: "Expected", status: parts.isEmpty ? "Live" : parts.joined(separator: " \u{00B7} "),
                            icon: "clock", tone: tone, current: false)
            }
            return card(RideWords.minutes(seconds), small: Denver.clock(predicted),
                        status: parts.isEmpty ? "Live" : parts.joined(separator: " \u{00B7} "), compact: RideWords.compact(seconds),
                        tone: tone, current: true)
        }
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
