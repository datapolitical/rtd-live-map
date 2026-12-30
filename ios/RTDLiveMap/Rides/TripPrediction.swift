import Foundation

// Which learned trip, if any, the rider is probably about to take. A pure function of the learned trips, the
// clock, the service calendar and (when allowed) where the phone is, so it can be replayed with made-up days.

struct PredictionContext {
    var now: Date
    var calendar = ServiceCalendar()
    var rider: GeoPoint?                // only when the rider allowed location and a fix exists
    var riderAccuracy: Double = 0
    var blocked: [BlockedTrip] = []
    var dismissed: [DismissedTrip] = []
    var riderStarted = false            // the rider has already used the map since it opened
}

struct Candidate: Equatable, Identifiable {
    var id: String { trip.id }
    let trip: LearnedTrip
    let expected: Date                  // today's usual boarding time
    let rank: Double
    let distance: Double?               // metres from the phone to the boarding stop, when both are known

    // The sentence under the trip: why it was picked, in the rider's own terms.
    var why: String { reason(naming: true) }

    // The same sentence without the stop's name, for the banner that already names the stop above it.
    var shortWhy: String { reason(naming: false) }

    private func reason(naming: Bool) -> String {
        let usual = Denver.clock(minutes: trip.minuteOfDay)
        let place = naming ? " from " + (trip.stopName.isEmpty ? "this stop" : trip.stopName) : ""
        let direction = trip.direction.isEmpty ? "" : " " + trip.direction.lowercased()
        if trip.recentDays > 0 {
            let count = trip.recentDays == 1 ? "once" : "\(trip.recentDays) times"
            return "You took Route \(trip.routeLabel)\(direction)\(place) \(count) in the last 4 weeks, usually around \(usual) on \(trip.serviceDay.title)."
        }
        return "You took Route \(trip.routeLabel)\(direction)\(place) on \(trip.days) \(trip.days == 1 ? "day" : "days"), usually around \(usual) on \(trip.serviceDay.title)."
    }
}

enum NoPrediction: Equatable {
    case riderStarted      // never move the map under a rider who is using it
    case noLearnedTrips
    case nothingDueNow
    case weakMatch
}

enum Prediction: Equatable {
    case open(Candidate)
    case offerTwo(Candidate, Candidate)
    case none(NoPrediction)
}

enum TripPrediction {
    static let leadMinutes = 40.0           // a trip is in play from this long before its usual time
    static let lagMinutes = 8.0             // and until this long after
    static let considerable = 1.5           // the least rank worth showing at all
    static let strong = 2.5                 // the least rank to open on without asking
    static let clearLead = 1.7              // the best must beat the next by this factor to open alone

    static func predict(_ trips: [LearnedTrip], _ context: PredictionContext) -> Prediction {
        if context.riderStarted { return .none(.riderStarted) }
        if trips.isEmpty { return .none(.noLearnedTrips) }
        let today = Denver.key(context.now)
        let service = context.calendar.serviceDay(on: context.now)
        var found = [Candidate]()
        var due = false
        for trip in trips where trip.serviceDay == service {
            let expected = Denver.date(on: context.now, minuteOfDay: trip.minuteOfDay)
            let early = expected.timeIntervalSince(context.now) / 60      // minutes until the usual time
            guard early <= leadMinutes, early >= -lagMinutes else { continue }
            due = true
            if context.blocked.contains(where: { TripLearning.matches(trip, key: $0.key, minute: $0.minuteOfDay) }) { continue }
            if context.dismissed.contains(where: { $0.day == today && TripLearning.matches(trip, key: $0.key, minute: $0.minuteOfDay) }) { continue }
            let distance = distance(context, to: trip)
            let rank = trip.score * proximity(minutesEarly: early) * nearness(distance)
            if trip.days >= 2, rank >= considerable {
                found.append(Candidate(trip: trip, expected: expected, rank: rank, distance: distance))
            }
        }
        found.sort { $0.rank != $1.rank ? $0.rank > $1.rank : $0.id < $1.id }
        guard let best = found.first else { return .none(due ? .weakMatch : .nothingDueNow) }
        let second = found.dropFirst().first
        if best.rank >= strong, best.trip.days >= 3, best.trip.recentDays >= 2,
           second.map({ best.rank >= clearLead * $0.rank }) ?? true {
            return .open(best)
        }
        if let second, best.rank >= 2.0, second.rank >= 0.6 * best.rank { return .offerTwo(best, second) }
        return .none(.weakMatch)
    }

    // Full weight from 25 minutes before the usual time to 3 minutes after it, fading to 0.6 at the edges.
    static func proximity(minutesEarly early: Double) -> Double {
        if early > 25 { return 1 - 0.4 * (early - 25) / (leadMinutes - 25) }
        if early < -3 { return 1 - 0.4 * (-3 - early) / (lagMinutes - 3) }
        return 1
    }

    // The phone near the boarding stop makes the trip likelier; far away, a drive-by or another errand, less.
    static func nearness(_ meters: Double?) -> Double {
        guard let meters else { return 1 }
        if meters <= 400 { return 1.3 }
        if meters <= 1500 { return 1 }
        if meters <= 5000 { return 0.6 }
        return 0.2
    }

    private static func distance(_ context: PredictionContext, to trip: LearnedTrip) -> Double? {
        guard let rider = context.rider, context.riderAccuracy <= 200, let stop = trip.stopPoint else { return nil }
        return rider.meters(to: stop)
    }
}
