import Foundation

// When the app speaks up about a trip the rider is about to take, as plain functions. Missing or old data never
// becomes a cancellation or an "on time": it becomes silence. Everything is off until the rider turns it on.

struct AlertSettings: Codable, Equatable {
    var keepRides = false               // keep the rides the rider marks on this phone (asked once, on the first tap)
    var learnTrips = false              // learn recurring trips from recorded rides, and open on a likely one
    var suggestRides = false            // offer to record a ride when the phone moves along with one vehicle
    var notifications = false           // local notifications about the learned trips
    var automaticActivities = false     // start a Live Activity for the next likely trip
    var backgroundChecks = false        // region monitoring and significant changes; needs Always location
    var quietStart = 22 * 60            // minutes after midnight, Denver time
    var quietEnd = 6 * 60
    var delayMinutes = 5                // a delay of this much changes when to leave
}

// One trip's departure from the boarding stop, as the live feed and the schedule give it.
struct TripDeparture: Equatable {
    var tripId: String
    var route: String
    var scheduled: Date?
    var predicted: Date?
    var canceled: Bool                  // the feed says the trip is canceled or skips this stop
}

// What the relay said about one stop, and how old that was.
struct StopObservation: Equatable {
    var stopKey: String
    var departures: [TripDeparture]
    var observedAt: Date                // the relay's own clock for this answer

    static let freshSeconds: TimeInterval = 120   // the same two minutes the map uses for an old position

    func isFresh(at now: Date) -> Bool {
        let age = now.timeIntervalSince(observedAt)
        return age >= -60 && age <= Self.freshSeconds
    }
}

enum AlertKind: String, Equatable { case delay, canceled, alternative }

struct AlertMessage: Equatable {
    var kind: AlertKind
    var key: String                     // one per situation, so the same one is never sent twice
    var title: String
    var body: String
    var tripId: String
}

enum HoldReason: Equatable {
    case turnedOff, riderBoarded, notToday, notDueYet, quietHours
    case noObservation, staleData, noMatchingDeparture, noPrediction
    case onTrack, alreadySent
}

enum AlertDecision: Equatable {
    case send(AlertMessage)
    case hold(HoldReason)
}

struct AlertInput {
    var trip: LearnedTrip
    var expected: Date                  // today's usual boarding time
    var trackedTripId: String?          // the departure matched to this trip earlier today, if any
    var observation: StopObservation?
    var now: Date
    var settings: AlertSettings
    var sent: Set<String> = []          // keys of alerts already sent
    var boarded = false
    var dismissedToday = false
}

struct AlertResult: Equatable {
    var decision: AlertDecision
    var matched: TripDeparture?             // the departure taken to be the rider's, so the caller can remember its trip
}

enum AlertEngine {
    static let windowBefore = 60.0      // minutes before the usual time that checking starts
    static let windowAfter = 5.0
    static let matchBefore = 10.0       // a departure counts as this trip from this long before the usual time
    static let matchAfter = 30.0        // up to this long after it (a delayed bus)
    static let betterByMinutes = 3.0    // an alternative must leave at least this much sooner
    static let leaveBufferMinutes = 2.0 // an alternative must be at least this far off

    static func inQuietHours(_ date: Date, start: Int, end: Int) -> Bool {
        let minute = Denver.minuteOfDay(date)
        if start == end { return false }
        return start < end ? (minute >= start && minute < end) : (minute >= start || minute < end)
    }

    static func decide(_ input: AlertInput) -> AlertResult {
        func hold(_ reason: HoldReason, _ matched: TripDeparture? = nil) -> AlertResult {
            AlertResult(decision: .hold(reason), matched: matched)
        }
        let settings = input.settings
        guard settings.notifications else { return hold(.turnedOff) }
        if input.boarded { return hold(.riderBoarded) }
        if input.dismissedToday { return hold(.notToday) }
        let toGo = input.expected.timeIntervalSince(input.now) / 60
        guard toGo <= windowBefore, toGo >= -windowAfter else { return hold(.notDueYet) }
        if inQuietHours(input.now, start: settings.quietStart, end: settings.quietEnd) { return hold(.quietHours) }
        guard let observation = input.observation else { return hold(.noObservation) }
        guard observation.isFresh(at: input.now) else { return hold(.staleData) }

        let departures = observation.departures
        var matched: TripDeparture?
        if let tracked = input.trackedTripId { matched = departures.first { $0.tripId == tracked } }
        if matched == nil { matched = match(departures, trip: input.trip, expected: input.expected) }
        guard let found = matched else { return hold(.noMatchingDeparture) }
        let day = Denver.key(input.now)

        // A trip the feed itself marks as canceled, seen in fresh data. Never inferred from a missing departure.
        if found.canceled {
            let key = "canceled|\(day)|\(found.tripId)"
            if input.sent.contains(key) { return hold(.alreadySent, found) }
            let next = nextBest(departures, after: found, trip: input.trip, now: input.now)
            var body = "The feed lists your usual \(Denver.clock(minutes: input.trip.minuteOfDay)) departure from \(input.trip.stopName) as canceled or skipping this stop."
            if let next, let time = next.predicted ?? next.scheduled { body += " Next: \(Denver.clock(time))." }
            return AlertResult(decision: .send(AlertMessage(kind: .canceled, key: key,
                title: "Route \(input.trip.routeLabel): canceled or skipping your stop", body: body, tripId: found.tripId)), matched: found)
        }
        guard let predicted = found.predicted else { return hold(.noPrediction, found) }
        let reference = found.scheduled ?? input.expected
        let late = predicted.timeIntervalSince(reference) / 60
        guard late >= Double(settings.delayMinutes), predicted > input.now else { return hold(.onTrack, found) }

        let bucket = Int(late) / max(1, settings.delayMinutes)
        let better = alternative(departures, than: found, predicted: predicted, trip: input.trip, now: input.now)
        if let better, let time = better.predicted {
            let key = "alternative|\(day)|\(found.tripId)|\(better.tripId)"
            if input.sent.contains(key) { return hold(.alreadySent, found) }
            return AlertResult(decision: .send(AlertMessage(kind: .alternative, key: key,
                title: "A sooner Route \(input.trip.routeLabel) leaves \(Denver.clock(time))",
                body: "Your usual bus is now expected \(Denver.clock(predicted)) at \(input.trip.stopName). The one at \(Denver.clock(time)) leaves sooner.",
                tripId: better.tripId)), matched: found)
        }
        let key = "delay|\(day)|\(found.tripId)|\(bucket)"
        if input.sent.contains(key) { return hold(.alreadySent, found) }
        return AlertResult(decision: .send(AlertMessage(kind: .delay, key: key,
            title: "Route \(input.trip.routeLabel) is running about \(Int(late.rounded())) min late",
            body: "Now expected \(Denver.clock(predicted)) at \(input.trip.stopName). It usually leaves \(Denver.clock(reference)).",
            tripId: found.tripId)), matched: found)
    }

    // The departure on the trip's route closest to the usual time, in the window where it could be the one.
    // `includingCanceled` is for the screens that tell the rider their usual trip is canceled; the alerts never ask for it.
    static func match(_ departures: [TripDeparture], trip: LearnedTrip, expected: Date,
                      includingCanceled: Bool = false) -> TripDeparture? {
        var best: (TripDeparture, Double)?
        for departure in departures where departure.route == trip.route && (includingCanceled || !departure.canceled) {
            let hasSchedule = departure.scheduled != nil
            guard let reference = departure.scheduled ?? departure.predicted else { continue }
            let offset = reference.timeIntervalSince(expected) / 60
            let after = hasSchedule ? matchBefore : matchAfter
            guard offset >= -matchBefore, offset <= after else { continue }
            if best == nil || abs(offset) < best!.1 { best = (departure, abs(offset)) }
        }
        return best?.0
    }

    private static func nextBest(_ departures: [TripDeparture], after gone: TripDeparture, trip: LearnedTrip, now: Date) -> TripDeparture? {
        departures.filter {
            $0.route == trip.route && $0.tripId != gone.tripId && !$0.canceled && ($0.predicted ?? .distantPast) > now
        }.min { ($0.predicted ?? .distantFuture) < ($1.predicted ?? .distantFuture) }
    }

    static func alternative(_ departures: [TripDeparture], than found: TripDeparture, predicted: Date,
                                    trip: LearnedTrip, now: Date) -> TripDeparture? {
        departures.filter { other in
            guard other.route == trip.route, other.tripId != found.tripId, !other.canceled,
                  let time = other.predicted else { return false }
            return time.timeIntervalSince(now) / 60 >= leaveBufferMinutes
                && predicted.timeIntervalSince(time) / 60 >= betterByMinutes
        }.min { ($0.predicted ?? .distantFuture) < ($1.predicted ?? .distantFuture) }
    }
}
