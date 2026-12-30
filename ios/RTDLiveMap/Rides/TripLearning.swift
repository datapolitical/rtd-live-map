import Foundation

// Recurring trips, learned on the phone from the rides the rider recorded. A trip is a route, a direction and a
// boarding stop at a time of day on one kind of service day. Recent repeats count more than old ones.
// Nothing here looks at where the phone is or what the feed says: that is TripPrediction's job.

struct LearnedTrip: Identifiable, Equatable, Codable {
    var id: String { "\(route)|\(direction)|\(stopKey)|\(serviceDay.rawValue)|\(minuteOfDay / 15)" }
    var route: String
    var routeLabel: String
    var colorKey: String
    var direction: String
    var destination: String
    var stopKey: String
    var stopName: String
    var stopId: String?
    var stopPoint: GeoPoint?
    var serviceDay: ServiceDay
    var minuteOfDay: Int          // the middle of the boarding times
    var days: Int                 // different days it was ridden
    var score: Double             // those days, recent ones counting more
    var lastRide: Date
    var recentDays: Int           // days ridden in the last 28 days

    // The trip without its day or time group: what "Stop suggesting this trip" refers to.
    var tripKey: TripKey { TripKey(route: route, direction: direction, stopKey: stopKey) }
}

struct TripKey: Codable, Equatable, Hashable {
    var route: String
    var direction: String
    var stopKey: String
}

// The rider said "stop suggesting this trip": that route, direction and stop, around that time of day.
struct BlockedTrip: Codable, Equatable {
    var key: TripKey
    var minuteOfDay: Int
}

// The rider said "not today": that trip, around that time, on that Denver day only.
struct DismissedTrip: Codable, Equatable {
    var key: TripKey
    var minuteOfDay: Int
    var day: String
}

enum TripLearning {
    static let halfLifeDays = 21.0         // a ride this old counts half as much as one today
    static let clusterGapMinutes = 20      // boardings further apart than this are different trips
    static let sameTripMinutes = 30        // for matching a trip to a block or a "not today"

    static func learn(from rides: [Ride], now: Date, calendar: ServiceCalendar = ServiceCalendar()) -> [LearnedTrip] {
        struct Sample { let day: String; let minute: Int; let date: Date; let ride: Ride }
        var groups = [String: [Sample]]()
        // Rides brought in from a MyRide file are history: they never teach the app a usual trip (and so never
        // reach the alerts or the prediction, which read only learned trips).
        for ride in rides where ride.origin != .imported && ride.resolved && ride.boardedAt <= now {
            guard let stop = ride.boardingStop else { continue }
            let service = calendar.serviceDay(on: ride.boardedAt)
            let key = "\(ride.route)|\(ride.direction)|\(stop.key)|\(service.rawValue)"
            groups[key, default: []].append(Sample(day: Denver.key(ride.boardedAt), minute: Denver.minuteOfDay(ride.boardedAt),
                                                    date: ride.boardedAt, ride: ride))
        }
        var trips = [LearnedTrip]()
        for samples in groups.values {
            let sorted = samples.sorted { $0.minute < $1.minute }
            var clusters = [[Sample]]()
            for sample in sorted {
                if let last = clusters.last?.last, sample.minute - last.minute <= clusterGapMinutes {
                    clusters[clusters.count - 1].append(sample)
                } else {
                    clusters.append([sample])
                }
            }
            for cluster in clusters {
                // One count per day, the latest ride of that day.
                var perDay = [String: Sample]()
                for sample in cluster where (perDay[sample.day]?.date ?? .distantPast) < sample.date { perDay[sample.day] = sample }
                let days = Array(perDay.values)
                guard let newest = days.max(by: { $0.date < $1.date }), let stop = newest.ride.boardingStop else { continue }
                let minutes = days.map(\.minute).sorted()
                let middle = minutes[minutes.count / 2]
                let score = days.reduce(0.0) { total, sample in
                    let age = max(0, Double(Denver.daysBetween(sample.date, now)))
                    return total + pow(0.5, age / halfLifeDays)
                }
                let recent = days.filter { Denver.daysBetween($0.date, now) <= 28 }.count
                trips.append(LearnedTrip(
                    route: newest.ride.route, routeLabel: newest.ride.routeLabel, colorKey: newest.ride.colorKey,
                    direction: newest.ride.direction, destination: newest.ride.destination,
                    stopKey: stop.key, stopName: stop.name, stopId: stop.id, stopPoint: stop.point,
                    serviceDay: calendar.serviceDay(on: newest.date), minuteOfDay: middle,
                    days: days.count, score: score, lastRide: newest.date, recentDays: recent))
            }
        }
        return trips.sorted { $0.score != $1.score ? $0.score > $1.score : $0.id < $1.id }
    }

    static func matches(_ trip: LearnedTrip, key: TripKey, minute: Int) -> Bool {
        trip.tripKey == key && abs(trip.minuteOfDay - minute) <= sameTripMinutes
    }
}
