import Foundation

// Every sentence the feature shows, as plain functions of a plan and a clock, so the tests can read them.

struct MeetingAlertText: Equatable {
    var title: String
    var body: String
}

struct MeetingBannerText: Equatable {
    enum Kind: Equatable { case trip, late, problem }
    var kind: Kind
    var headline: String
    var detail: String
    var routeLabel: String?        // for the badge
    var routeIsRail = false
    var live = false
    var offersMaps = false         // show "Open in Apple Maps"
    var accessibility: String
}

struct MeetingLegLine: Equatable {
    var symbol: String             // an SF Symbol name
    var text: String
    var detail: String?
}

struct MeetingWords {
    let zone: TimeZone
    private var calendar: Calendar

    // Times are in the phone's own time zone. The zone is a parameter so the tests can pin one.
    init(zone: TimeZone = .current) {
        self.zone = zone
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        calendar.locale = Locale(identifier: "en_US_POSIX")
        self.calendar = calendar
    }

    // Freshness: a number is live only when the first vehicle's leg is live and the answer is under 2 minutes old.
    static let liveFor: TimeInterval = 120
    static let oldAfter: TimeInterval = 600

    static func age(of record: MeetingPlanRecord, now: Date) -> TimeInterval { now.timeIntervalSince(record.receivedAt) }

    static func isLive(_ record: MeetingPlanRecord, now: Date) -> Bool {
        guard record.hasTrip, let leg = record.trip?.firstTransit, leg.live else { return false }
        let age = age(of: record, now: now)
        return age >= 0 && age < liveFor
    }

    // Day and time

    func clock(_ date: Date) -> String {
        let parts = calendar.dateComponents([.hour, .minute], from: date)
        let hour = parts.hour ?? 0
        let shown = hour % 12 == 0 ? 12 : hour % 12
        return "\(shown):" + String(format: "%02d", parts.minute ?? 0) + (hour < 12 ? " am" : " pm")
    }

    private static let weekdays = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"]
    private static let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]

    // "tomorrow", "Friday", "Jan 5", or nil for the same day as the reference.
    func dayWord(_ date: Date, from reference: Date) -> String? {
        let days = calendar.dateComponents([.day], from: calendar.startOfDay(for: reference), to: calendar.startOfDay(for: date)).day ?? 0
        switch days {
        case 0: return nil
        case 1: return "tomorrow"
        case -1: return "yesterday"
        default:
            if abs(days) < 7 { return Self.weekdays[max(0, min(6, calendar.component(.weekday, from: date) - 1))] }
            let parts = calendar.dateComponents([.month, .day], from: date)
            return "\(Self.months[max(0, min(11, (parts.month ?? 1) - 1))]) \(parts.day ?? 1)"
        }
    }

    // "2:14 pm", or "tomorrow 8:05 am" when it is not on the reference day.
    func stamp(_ date: Date, from reference: Date) -> String {
        dayWord(date, from: reference).map { "\($0) \(clock(date))" } ?? clock(date)
    }

    static func minutes(_ seconds: Double) -> Int { max(1, Int((seconds / 60).rounded())) }

    // The trip in words

    // "15 from Colfax & Josephine", "A train from Union Station", "Walk 12 min".
    func route(_ trip: MeetingTrip) -> String {
        guard let leg = trip.firstTransit else { return "Walk \(Self.minutes(trip.end - trip.start)) min" }
        let name: String
        if let route = leg.route, !route.isEmpty {
            name = leg.isRail ? "\(route) train" : route
        } else {
            name = leg.isRail ? "Train" : "Bus"
        }
        return leg.from.name.isEmpty ? name : "\(name) from \(leg.from.name)"
    }

    func freshness(_ record: MeetingPlanRecord, now: Date) -> String {
        if Self.isLive(record, now: now) { return "live" }
        let age = Self.age(of: record, now: now)
        if age >= Self.oldAfter { return "old answer from \(clock(record.receivedAt))" }
        if age >= Self.liveFor { return "scheduled · as of \(clock(record.receivedAt))" }
        return "scheduled"
    }

    func banner(_ shown: MeetingShown, now: Date) -> MeetingBannerText {
        let record = shown.record
        let name = shown.title.map { "\($0) · " } ?? ""
        switch record.kind {
        case .onTime, .walk:
            guard let trip = record.trip else { return problem("No trip found for this event", name: name) }
            let leave = trip.startDate
            let when = now >= leave ? "Leave now" : "Leave \(stamp(leave, from: now))"
            let arrives = "arrives \(stamp(trip.endDate, from: leave))"
            let headline = "\(when) · \(route(trip).lowercasedFirst(if: trip.isWalkOnly)) · \(arrives)"
            let live = Self.isLive(record, now: now)
            let detail = trip.isWalkOnly ? (shown.title ?? "Walk") : "\(name)\(freshness(record, now: now))"
            return MeetingBannerText(kind: .trip, headline: headline, detail: detail, routeLabel: trip.firstTransit.map { $0.route ?? ($0.isRail ? "Rail" : "Bus") },
                                     routeIsRail: trip.firstTransit?.isRail ?? false, live: live, offersMaps: false,
                                     accessibility: spoken(headline, detail))
        case .late:
            guard let trip = record.trip else { return problem("No trip found for this event", name: name) }
            let late = record.lateBy ?? 0
            let headline = late > 0 ? "Can't make it in time. Gets there \(Self.minutes(late)) min late."
                                    : "Can't make it in time. Gets there \(Self.minutes(-late)) min before it starts."
            let when = now >= trip.startDate ? "Leave now" : "Leave \(stamp(trip.startDate, from: now))"
            let detail = "\(name)\(when) · \(route(trip).lowercasedFirst(if: trip.isWalkOnly)) · \(freshness(record, now: now))"
            return MeetingBannerText(kind: .late, headline: headline, detail: detail, routeLabel: nil, live: Self.isLive(record, now: now),
                                     offersMaps: true, accessibility: spoken(headline, detail))
        case .noTrip:
            return problem("No bus or train trip found for this event", name: name)
        case .outsideArea:
            return problem("This place is outside the area the app plans", name: name)
        case .unavailable:
            return problem("The trip planner isn't answering", name: name)
        }
    }

    private func problem(_ text: String, name: String) -> MeetingBannerText {
        let detail = name.isEmpty ? "Try Apple Maps" : String(name.dropLast(3))
        return MeetingBannerText(kind: .problem, headline: text, detail: detail, routeLabel: nil, live: false, offersMaps: true,
                                 accessibility: spoken(text, detail))
    }

    private func spoken(_ headline: String, _ detail: String) -> String {
        "Calendar trip. " + (headline + ". " + detail).replacingOccurrences(of: " · ", with: ", ")
    }

    // The alert. The event's title and place are in it only when the rider turned that on.
    func alert(_ shown: MeetingShown, showNames: Bool, now: Date) -> MeetingAlertText {
        let record = shown.record
        let title = (showNames ? shown.title : nil).map { "Time to leave for \($0)" } ?? "Time to leave"
        guard let trip = record.trip else { return MeetingAlertText(title: title, body: "Check the map for your trip.") }
        var parts = ["Leave \(stamp(trip.startDate, from: now))", route(trip).lowercasedFirst(if: trip.isWalkOnly)]
        if !trip.isWalkOnly && !Self.isLive(record, now: now) { parts[1] += " (scheduled)" }
        if showNames, let place = shown.placeName, !place.isEmpty { parts.append(place) }
        return MeetingAlertText(title: title, body: parts.joined(separator: " · "))
    }

    // The steps on the trip detail.
    func legLines(_ trip: MeetingTrip) -> [MeetingLegLine] {
        trip.legs.map { leg in
            let minutes = Self.minutes(leg.end - leg.start)
            if !leg.isTransit {
                let to = leg.to.stop != nil && !leg.to.name.isEmpty ? " to \(leg.to.name)" : ""
                return MeetingLegLine(symbol: "figure.walk", text: "Walk \(minutes) min\(to)", detail: nil)
            }
            let label = (leg.route.map { $0.isEmpty ? nil : $0 } ?? nil) ?? (leg.isRail ? "Train" : "Bus")
            let head = leg.isRail && leg.route != nil ? "\(label) train" : label
            let line = "\(head) · \(clock(Date(timeIntervalSince1970: leg.start))) \(leg.from.name)"
            let arrive = "gets off \(clock(Date(timeIntervalSince1970: leg.end))) \(leg.to.name)"
            return MeetingLegLine(symbol: leg.isRail ? "tram.fill" : "bus.fill", text: line, detail: leg.live ? "\(arrive) · live" : "\(arrive) · scheduled")
        }
    }

    // Settings screen wording for lead times.
    static func lead(_ minutes: Int) -> String { minutes == 0 ? "At leave time" : "\(minutes) min before" }
}

private extension String {
    // "Walk 12 min" inside a sentence reads "walk 12 min".
    func lowercasedFirst(if condition: Bool) -> String {
        guard condition, let first = first else { return self }
        return first.lowercased() + dropFirst()
    }
}
