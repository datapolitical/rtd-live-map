import Foundation

// The part of the alerts that is shared by the open app and a background wake-up: for each learned trip that is
// due, ask the feed once, let AlertEngine decide, remember what was sent. The feed is passed in, so the tests
// can run it with made-up observations and the app can run it with the relay.

struct AlertPlan: Codable, Equatable {
    var version = 1
    var settings = AlertSettings()
    var trips: [LearnedTrip] = []
    var blocked: [BlockedTrip] = []
    var dismissed: [DismissedTrip] = []
    var sentDay = ""                          // the Denver day the next three lists belong to
    var sent: [String] = []                   // keys of alerts already sent that day
    var tracked: [String: String] = [:]       // learned trip id -> the feed's trip matched to it that day
    var boarded: [String] = []                // learned trip ids the rider has boarded that day
}

enum TripCheck {
    struct Match: Equatable {
        var trip: LearnedTrip
        var expected: Date
        var departure: TripDeparture
        var observation: StopObservation
    }

    struct Outcome: Equatable {
        var messages: [AlertMessage] = []
        var matches: [Match] = []
        var fetched = 0
    }

    // A trip ridden once is not yet a habit: it is never checked.
    static let minimumDays = 2

    // The start of a Denver day: the lists that belong to one day are emptied when the day changes.
    static func normalized(_ start: AlertPlan, now: Date) -> AlertPlan {
        var plan = start
        let today = Denver.key(now)
        if plan.sentDay != today {
            plan.sentDay = today
            plan.sent = []
            plan.tracked = [:]
            plan.boarded = []
        }
        return plan
    }

    // The one rule for which learned trips are checked on a day: ridden on enough days, that kind of service day, not
    // blocked and, today only, not dismissed or boarded. `run` asks it about today and `watched` about each day it looks
    // at, so the list the rider sees can never disagree with what is really checked. `plan` is already `normalized`.
    static func isChecked(_ trip: LearnedTrip, plan: AlertPlan, on day: Date, now: Date, calendar: ServiceCalendar) -> Bool {
        guard trip.days >= minimumDays, trip.serviceDay == calendar.serviceDay(on: day) else { return false }
        if plan.blocked.contains(where: { TripLearning.matches(trip, key: $0.key, minute: $0.minuteOfDay) }) { return false }
        let today = Denver.key(now)
        guard Denver.key(day) == today else { return true }
        if plan.dismissed.contains(where: { $0.day == today && TripLearning.matches(trip, key: $0.key, minute: $0.minuteOfDay) }) { return false }
        return !plan.boarded.contains(trip.id)
    }

    // Minutes from `now` to the usual time. Negative once it has passed.
    private static func minutesToGo(_ expected: Date, now: Date) -> Double { expected.timeIntervalSince(now) / 60 }

    // Whether `now` is inside the checking window around a usual time: AlertEngine.windowBefore minutes before it until
    // AlertEngine.windowAfter minutes after.
    static func isDue(expected: Date, now: Date) -> Bool {
        let toGo = minutesToGo(expected, now: now)
        return toGo <= AlertEngine.windowBefore && toGo >= -AlertEngine.windowAfter
    }

    static func run(_ start: AlertPlan, now: Date, calendar: ServiceCalendar = ServiceCalendar(),
                    fetch: (LearnedTrip) async -> StopObservation?) async -> (plan: AlertPlan, outcome: Outcome) {
        var plan = normalized(start, now: now)
        var outcome = Outcome()
        for trip in plan.trips where isChecked(trip, plan: plan, on: now, now: now, calendar: calendar) {
            let expected = Denver.date(on: now, minuteOfDay: trip.minuteOfDay)
            guard isDue(expected: expected, now: now) else { continue }
            guard let observation = await fetch(trip) else { continue }
            outcome.fetched += 1
            let result = AlertEngine.decide(AlertInput(
                trip: trip, expected: expected, trackedTripId: plan.tracked[trip.id], observation: observation, now: now,
                settings: plan.settings, sent: Set(plan.sent), boarded: false, dismissedToday: false))
            var departure = result.matched
            if departure == nil, observation.isFresh(at: now) {
                departure = plan.tracked[trip.id].flatMap { id in observation.departures.first { $0.tripId == id } }
                    ?? AlertEngine.match(observation.departures, trip: trip, expected: expected)
            }
            if let departure {
                plan.tracked[trip.id] = departure.tripId
                outcome.matches.append(Match(trip: trip, expected: expected, departure: departure, observation: observation))
            }
            if case .send(let message) = result.decision {
                plan.sent.append(message.key)
                outcome.messages.append(message)
            }
        }
        return (plan, outcome)
    }
}

// MARK: What will be checked, for the settings page

// A stretch of time, from `start` until `end`.
struct CheckWindow: Equatable {
    var start: Date
    var end: Date
}

// One trip the app will check, and when: the next day it is checked and the window on that day.
struct WatchedTrip: Equatable, Identifiable {
    enum Silence: Equatable {
        case noStop         // no RTD stop id is saved for the stop, so there is nothing to ask the feed about
        case quietHours     // the whole window falls inside the rider's quiet hours
    }

    var id: String { trip.id }
    var trip: LearnedTrip
    var expected: Date              // the usual boarding time on its next day: that day is its next date
    var window: CheckWindow         // the app checks from the start until the end, within that one Denver day
    var sending: [CheckWindow]      // the parts of the window outside quiet hours; none when it is all quiet
    var silence: Silence?           // why it will never send, when it never will

    // Whether a check at `now` would ask the feed about this trip: the same test `TripCheck.run` makes.
    func isChecking(at now: Date) -> Bool { now >= window.start && now <= window.end }

    // When the first notification could go out.
    var firstSend: Date { sending.first?.start ?? window.start }
}

extension TripCheck {
    // How far ahead to look for a trip's next day: far enough to get past a holiday on its usual weekday.
    static let lookAheadDays = 14

    // Every trip the app would check, soonest first. For each trip, its next day is the first day from today on that
    // runs its kind of service and whose window has not ended; today does not count when the rider said "not today"
    // or boarded. A trip no day within `lookAheadDays` days fits is left out.
    static func watched(_ start: AlertPlan, now: Date, calendar: ServiceCalendar = ServiceCalendar()) -> [WatchedTrip] {
        let plan = normalized(start, now: now)
        let firstDay = Denver.startOfDay(now)
        var found = [WatchedTrip]()
        for trip in plan.trips {
            for offset in 0...lookAheadDays {
                let day = Denver.addDays(firstDay, offset)
                guard isChecked(trip, plan: plan, on: day, now: now, calendar: calendar) else { continue }
                let expected = Denver.date(on: day, minuteOfDay: trip.minuteOfDay)
                if offset == 0, minutesToGo(expected, now: now) < -AlertEngine.windowAfter { continue }
                // The checks of one day happen on that day: a window that reaches past midnight is cut there.
                let window = CheckWindow(
                    start: max(expected.addingTimeInterval(-AlertEngine.windowBefore * 60), day),
                    end: min(expected.addingTimeInterval(AlertEngine.windowAfter * 60), Denver.addDays(day, 1)))
                let sending = outsideQuietHours(window, day: day, start: plan.settings.quietStart, end: plan.settings.quietEnd)
                var silence: WatchedTrip.Silence?
                if (trip.stopId ?? "").isEmpty {
                    silence = .noStop
                } else if sending.isEmpty {
                    silence = .quietHours
                }
                found.append(WatchedTrip(trip: trip, expected: expected, window: window, sending: sending, silence: silence))
                break
            }
        }
        return found.sorted {
            if $0.firstSend != $1.firstSend { return $0.firstSend < $1.firstSend }
            if $0.expected != $1.expected { return $0.expected < $1.expected }
            return $0.trip.id < $1.trip.id
        }
    }

    // The parts of a window that are not in quiet hours. Quiet hours are a time of day, so on a day they are one stretch,
    // or two when they run past midnight. A part with no length is dropped. `AlertEngine.inQuietHours` is the rule.
    static func outsideQuietHours(_ window: CheckWindow, day: Date, start: Int, end: Int) -> [CheckWindow] {
        var quiet = [CheckWindow]()
        let midnight = Denver.startOfDay(day)
        let nextMidnight = Denver.addDays(midnight, 1)
        if start == end {
            quiet = []
        } else if start < end {
            quiet = [CheckWindow(start: Denver.date(on: day, minuteOfDay: start), end: Denver.date(on: day, minuteOfDay: end))]
        } else {
            quiet = [CheckWindow(start: midnight, end: Denver.date(on: day, minuteOfDay: end)),
                     CheckWindow(start: Denver.date(on: day, minuteOfDay: start), end: nextMidnight)]
        }
        var parts = [window]
        for cut in quiet {
            var next = [CheckWindow]()
            for part in parts {
                if cut.end <= part.start || cut.start >= part.end {
                    next.append(part)
                    continue
                }
                if part.start < cut.start { next.append(CheckWindow(start: part.start, end: cut.start)) }
                if cut.end < part.end { next.append(CheckWindow(start: cut.end, end: part.end)) }
            }
            parts = next
        }
        return parts.filter { $0.end > $0.start }.sorted { $0.start < $1.start }
    }
}

// MARK: The words on the settings page

// Everything the "Trips you'll be notified about" section says, in one place so the tests can read it. The numbers come from
// the rules themselves (the window, the days a trip needs, how close in time rides must be), so the words cannot drift.
enum TripAlertWords {
    static let header = "Trips you'll be notified about"

    // Why the list is empty.
    enum Empty: Equatable { case learningOff, allStopped, notYet }

    static func emptyReason(learnTrips: Bool, trips: [LearnedTrip]) -> Empty {
        if !learnTrips { return .learningOff }
        if trips.contains(where: { $0.days >= TripCheck.minimumDays }) { return .allStopped }
        return .notYet
    }

    static func empty(_ reason: Empty) -> String {
        switch reason {
        case .learningOff:
            return "None. \u{201C}Learn my usual trips\u{201D} is turned off, so the app is not learning trips."
        case .allStopped:
            return "None. Every trip that qualifies is on your Not suggested list (Usual trips page), so none is checked."
        case .notYet:
            return "None yet. A trip is listed once you have recorded it in this app on \(TripCheck.minimumDays) different days, on the same route and direction from the same stop, at about the same time (within \(TripLearning.clusterGapMinutes) minutes). Weekday, Saturday, and Sunday or holiday rides count separately. Imported rides, and rides with no known stop or route, don't count."
        }
    }

    // "Weekdays around 5:10 PM", "Sundays and holidays around 9:40 AM".
    static func usual(_ trip: LearnedTrip) -> String {
        let kind = trip.serviceDay.title
        let capitalized = String(kind.prefix(1)).uppercased() + String(kind.dropFirst())
        return "\(capitalized) around \(Denver.clock(minutes: trip.minuteOfDay))"
    }

    // "Thu, Dec 31", on the Denver calendar.
    static func date(_ date: Date) -> String {
        let days = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"]
        let months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"]
        let parts = Denver.calendar.dateComponents([.month, .day, .weekday], from: date)
        guard let month = parts.month, let day = parts.day, let weekday = parts.weekday,
              days.indices.contains(weekday - 1), months.indices.contains(month - 1) else { return "" }
        return "\(days[weekday - 1]), \(months[month - 1]) \(day)"
    }

    // "4:10 to 5:15 PM", or "11:10 AM to 12:15 PM" when the two are on different sides of noon.
    static func times(_ window: CheckWindow) -> String {
        let first = Denver.clock(window.start)
        let last = Denver.clock(window.end)
        let suffix = String(last.suffix(3))
        return (first.hasSuffix(suffix) ? String(first.dropLast(3)) : first) + " to " + last
    }

    // What the row says under the stop: when the next check is, or why there will never be a notification.
    static func line(for item: WatchedTrip, settings: AlertSettings) -> String {
        switch item.silence {
        case .noStop?:
            return "Never checked: the app has no RTD stop number for this stop."
        case .quietHours?:
            return "\(date(item.expected)), \(times(item.window)) falls in your quiet hours (\(Denver.clock(minutes: settings.quietStart)) to \(Denver.clock(minutes: settings.quietEnd))), so nothing is sent."
        case nil:
            return "Next check: \(date(item.expected)), " + item.sending.map { times($0) }.joined(separator: " and ")
        }
    }

    // What decides whether the checks can happen when the app is closed.
    enum Checking: Equatable { case denied, whileOpen, closedToo }

    static func checking(notificationsDenied: Bool, backgroundChecks: Bool, locationAlways: Bool) -> Checking {
        if notificationsDenied { return .denied }
        return backgroundChecks && locationAlways ? .closedToo : .whileOpen
    }

    private static func minutes(_ value: Double) -> String {
        value == 60 ? "an hour" : "\(Int(value)) \(Int(value) == 1 ? "minute" : "minutes")"
    }

    static func footer(delayMinutes: Int, checking: Checking) -> String {
        let rule = "The app checks each trip from \(minutes(AlertEngine.windowBefore)) before its usual time until \(minutes(AlertEngine.windowAfter)) after. It sends a notification only when the bus is running \(delayMinutes) minutes or more late (the notice says if a sooner bus is coming), or when RTD's feed lists it as canceled or skipping your stop. If nothing is wrong, nothing is sent. Times inside your quiet hours are left out, because nothing is sent then."
        switch checking {
        case .denied:
            return rule + " Nothing will be sent, because notifications are turned off for this app in iPhone Settings."
        case .whileOpen:
            return rule + " Checks run only while the app is open."
        case .closedToo:
            return rule + " With the app closed, it checks when you arrive near one of these stops or travel a long way, not at a set time."
        }
    }
}
