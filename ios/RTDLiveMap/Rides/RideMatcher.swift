import Foundation

// Decides whether the phone has been riding along with one live vehicle long enough to ask the rider
// "Are you on this bus?". It only ever suggests; a ride is recorded when the rider says yes.
// Plain functions of recent samples, so the tests can replay a ride, a drive-by or two buses side by side.

struct RideSample: Equatable {
    struct Nearby: Equatable {
        var point: GeoPoint
        var reported: TimeInterval?      // when the vehicle's own report was made; nil when the feed gave no time
    }

    var time: TimeInterval               // when the phone's position arrived
    var rider: GeoPoint
    var accuracy: Double                 // metres, as the phone reports it
    var nearby: [String: Nearby]         // vehicles within a few hundred metres at that moment
}

enum RideMatch: Equatable {
    case suggest(vehicle: String, since: TimeInterval)
    case ambiguous([String])             // two or more vehicles fit: nothing is suggested
    case none(Why)

    enum Why: Equatable { case tooFewSamples, noVehicleClose, notMoving, oldVehicleReports }
}

struct MatchRules {
    var windowSeconds: TimeInterval = 150      // only the last two and a half minutes count
    var minSamples = 5
    var minSpan: TimeInterval = 60             // the samples cover at least this long
    var closeMeters = 55.0                     // the phone and the vehicle stay this close the whole time
    var minTravel = 250.0                      // and both have moved at least this far
    var maxReportAge: TimeInterval = 120       // a vehicle report older than this does not count
    var maxAccuracy = 100.0                    // a phone position less sure than this does not count
    var separation = 2.0                       // the best must be this much closer than the next to stand alone
}

enum RideMatcher {
    static func evaluate(_ samples: [RideSample], now: TimeInterval, rules: MatchRules = MatchRules()) -> RideMatch {
        let recent = samples.filter { now - $0.time <= rules.windowSeconds && $0.time <= now + 5 && $0.accuracy <= rules.maxAccuracy }
            .sorted { $0.time < $1.time }
        guard recent.count >= rules.minSamples else { return .none(.tooFewSamples) }
        guard let first = recent.first, let last = recent.last,
              last.time - first.time >= rules.minSpan else { return .none(.tooFewSamples) }
        guard first.rider.meters(to: last.rider) >= rules.minTravel else { return .none(.notMoving) }

        var ids = Set<String>()
        for sample in recent { ids.formUnion(sample.nearby.keys) }
        var fits = [(id: String, median: Double, since: TimeInterval)]()
        var sawOldReports = false
        for id in ids.sorted() {
            var distances = [Double]()
            var firstFix: GeoPoint?
            var lastFix: GeoPoint?
            var since = TimeInterval.infinity
            var withheld = false
            for sample in recent {
                guard let seen = sample.nearby[id] else { continue }
                guard let reported = seen.reported, sample.time - reported <= rules.maxReportAge else {
                    withheld = true   // an old or undated position proves nothing
                    continue
                }
                distances.append(sample.rider.meters(to: seen.point))
                firstFix = firstFix ?? seen.point
                lastFix = seen.point
                since = min(since, sample.time)
            }
            if withheld { sawOldReports = true }
            // It must be beside the phone in nearly every sample, not just passing it once.
            guard distances.count >= rules.minSamples, Double(distances.count) >= 0.8 * Double(recent.count),
                  let a = firstFix, let b = lastFix, a.meters(to: b) >= rules.minTravel else { continue }
            let close = distances.filter { $0 <= rules.closeMeters }.count
            guard Double(close) >= 0.9 * Double(distances.count) else { continue }
            fits.append((id, median(distances), since))
        }
        if fits.isEmpty { return .none(sawOldReports ? .oldVehicleReports : .noVehicleClose) }
        fits.sort { $0.median < $1.median }
        if fits.count > 1, fits[1].median < rules.separation * max(fits[0].median, 8) {
            return .ambiguous(fits.map(\.id))
        }
        return .suggest(vehicle: fits[0].id, since: fits[0].since)
    }

    static func median(_ values: [Double]) -> Double {
        let sorted = values.sorted()
        guard !sorted.isEmpty else { return 0 }
        return sorted[sorted.count / 2]
    }
}
