import Foundation

// The relay's small "card" answer: predicted times at a few stops. Decoding only, so it can be tested.
// Shape (public/arrival.mjs): { kind: "stops", at: ms, feed: s, stops: { id: { times: [[trip, s, route]], skipped: [trip] } } }
enum CardFeed {
    struct Answer: Equatable {
        struct Stop: Equatable {
            var times: [(trip: String, seconds: TimeInterval, route: String)]
            var skipped: [String]
            static func == (a: Stop, b: Stop) -> Bool {
                a.skipped == b.skipped && a.times.count == b.times.count
                    && zip(a.times, b.times).allSatisfy { $0.trip == $1.trip && $0.seconds == $1.seconds && $0.route == $1.route }
            }
        }
        var at: TimeInterval            // seconds; the relay's clock
        var feed: TimeInterval?         // seconds; RTD's own feed time
        var stops: [String: Stop]
    }

    static func decode(_ json: Data) -> Answer? {
        guard let top = try? JSONSerialization.jsonObject(with: json) as? [String: Any],
              top["kind"] as? String == "stops", top["problem"] == nil,
              let at = (top["at"] as? NSNumber)?.doubleValue, at.isFinite,
              let stops = top["stops"] as? [String: Any] else { return nil }
        var result = [String: Answer.Stop]()
        for (id, value) in stops {
            guard let stop = value as? [String: Any] else { continue }
            var times = [(trip: String, seconds: TimeInterval, route: String)]()
            for row in stop["times"] as? [[Any]] ?? [] {
                guard row.count >= 2, let trip = row[0] as? String, let seconds = (row[1] as? NSNumber)?.doubleValue,
                      seconds.isFinite else { continue }
                times.append((trip, seconds, row.count > 2 ? (row[2] as? String ?? "") : ""))
            }
            result[id] = Answer.Stop(times: times, skipped: stop["skipped"] as? [String] ?? [])
        }
        return Answer(at: at / 1000, feed: (top["feed"] as? NSNumber)?.doubleValue, stops: result)
    }

    // The answer for one place that may have several stop ids. The observation is only as new as the older of the
    // relay's answer and RTD's own feed, so an old feed makes the whole observation stale.
    static func observation(stopKey: String, stopIds: [String], answer: Answer) -> StopObservation {
        var departures = [TripDeparture]()
        for id in stopIds {
            guard let stop = answer.stops[id] else { continue }
            for time in stop.times {
                departures.append(TripDeparture(tripId: time.trip, route: time.route, scheduled: nil,
                                            predicted: Date(timeIntervalSince1970: time.seconds), canceled: false))
            }
            for trip in stop.skipped where !departures.contains(where: { $0.tripId == trip }) {
                departures.append(TripDeparture(tripId: trip, route: "", scheduled: nil, predicted: nil, canceled: true))
            }
        }
        let observed = min(answer.at, answer.feed ?? answer.at)
        return StopObservation(stopKey: stopKey, departures: departures, observedAt: Date(timeIntervalSince1970: observed))
    }
}
