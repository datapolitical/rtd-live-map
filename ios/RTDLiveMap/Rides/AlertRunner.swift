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

    static func run(_ start: AlertPlan, now: Date, calendar: ServiceCalendar = ServiceCalendar(),
                    fetch: (LearnedTrip) async -> StopObservation?) async -> (plan: AlertPlan, outcome: Outcome) {
        var plan = start
        var outcome = Outcome()
        let today = Denver.key(now)
        if plan.sentDay != today {
            plan.sentDay = today
            plan.sent = []
            plan.tracked = [:]
            plan.boarded = []
        }
        let service = calendar.serviceDay(on: now)
        for trip in plan.trips where trip.serviceDay == service && trip.days >= minimumDays {
            let expected = Denver.date(on: now, minuteOfDay: trip.minuteOfDay)
            let toGo = expected.timeIntervalSince(now) / 60
            guard toGo <= AlertEngine.windowBefore, toGo >= -AlertEngine.windowAfter else { continue }
            if plan.blocked.contains(where: { TripLearning.matches(trip, key: $0.key, minute: $0.minuteOfDay) }) { continue }
            let dismissed = plan.dismissed.contains { $0.day == today && TripLearning.matches(trip, key: $0.key, minute: $0.minuteOfDay) }
            if dismissed || plan.boarded.contains(trip.id) { continue }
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
