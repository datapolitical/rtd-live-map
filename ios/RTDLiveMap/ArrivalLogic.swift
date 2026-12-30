import Foundation
import CoreLocation

// Arrival minutes ("4m") on buses: which stops count for the rider and what a bus's minutes are. Plain functions,
// the rules of public/arrival.mjs and its constants. Never a wrong indication: no prediction, a stale feed, a
// canceled or skipped call, a guessed route or a position without a real fix time all mean no minutes.

enum Geo {
    // arrival.mjs metres: a flat approximation, good to a few metres over a city.
    static func metres(_ aLat: Double, _ aLng: Double, _ bLat: Double, _ bLng: Double) -> Double {
        let dy = (aLat - bLat) * 111_320
        let dx = (aLng - bLng) * 111_320 * cos(((aLat + bLat) / 2) * Double.pi / 180)
        return hypot(dx, dy)
    }
}

// What the relay's second socket sends for the stops it was asked to watch:
// { kind: "stops", at, feed, stops: { id: { times: [[trip, seconds, route]], skipped: [...] } }, problem? }.
struct StopCall: Equatable {
    let trip: String
    let time: Double       // epoch seconds
    let route: String?
}

struct StopTimes: Equatable {
    var times: [StopCall] = []
    var skipped: [String] = []
}

struct StopsMessage: Equatable {
    var at: Double                  // the relay's clock, milliseconds
    var feed: Double                // RTD's own feed time, seconds
    var stops: [String: StopTimes]
    var problem = false
    var receivedAt: Double?         // when this phone got it, milliseconds

    init(at: Double, feed: Double, stops: [String: StopTimes], problem: Bool = false, receivedAt: Double? = nil) {
        self.at = at
        self.feed = feed
        self.stops = stops
        self.problem = problem
        self.receivedAt = receivedAt
    }

    init?(object m: [String: Any], receivedAt: Double? = nil) {
        guard m["kind"] as? String == "stops", let at = (m["at"] as? NSNumber)?.doubleValue else { return nil }
        self.at = at
        feed = (m["feed"] as? NSNumber)?.doubleValue ?? 0
        problem = m["problem"] != nil && !(m["problem"] is NSNull) && (m["problem"] as? NSNumber)?.boolValue != false
        self.receivedAt = receivedAt
        var result: [String: StopTimes] = [:]
        for (id, value) in (m["stops"] as? [String: Any]) ?? [:] {
            guard let entry = value as? [String: Any] else { continue }
            var item = StopTimes()
            for row in (entry["times"] as? [[Any]]) ?? [] {
                guard row.count >= 2, let trip = row[0] as? String, let time = (row[1] as? NSNumber)?.doubleValue else { continue }
                item.times.append(StopCall(trip: trip, time: time, route: row.count > 2 ? row[2] as? String : nil))
            }
            item.skipped = (entry["skipped"] as? [String]) ?? []
            result[id] = item
        }
        stops = result
    }

    init?(json: Any, receivedAt: Double? = nil) {
        guard let object = json as? [String: Any] else { return nil }
        self.init(object: object, receivedAt: receivedAt)
    }
}

// near-stops.json: places the rider can walk to, each with the routes and directions that call there.
struct NearPlace: Equatable {
    let latitude: Double
    let longitude: Double
    let ids: [String]
    let codes: [Int]   // route index * 2 + direction
}

struct NearFile: Equatable {
    let routes: [String]
    let places: [NearPlace]

    // arrival.mjs decodePlaces.
    static func decode(_ data: Data) -> NearFile? {
        guard let file = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              (file["v"] as? NSNumber)?.intValue == 1, let groups = file["groups"] as? [[Any]] else { return nil }
        var places: [NearPlace] = []
        for row in groups {
            guard row.count >= 3, let lat = (row[0] as? NSNumber)?.doubleValue, let lng = (row[1] as? NSNumber)?.doubleValue,
                  let ids = row[2] as? [String] else { return nil }
            let codes = row.count > 3 ? ((row[3] as? [NSNumber]) ?? []).map(\.intValue) : []
            places.append(NearPlace(latitude: lat / 1e5, longitude: lng / 1e5, ids: ids, codes: codes))
        }
        return NearFile(routes: file["routes"] as? [String] ?? [], places: places)
    }
}

struct ChosenPlace: Equatable {
    let index: Int
    let latitude: Double
    let longitude: Double
    let ids: [String]
    let distance: Double
    let own: Set<String>?   // the route names it was chosen for; nil in the fallback
}

struct NearChoice: Equatable {
    enum Mode { case near, fallback }
    var mode: Mode
    var choice: [Int: Int]     // route and direction code -> place index
    var base: [Int]
    var ordered: [ChosenPlace]
    var ids: [String]
}

struct MinutesSign: Equatable {
    let seconds: Double
    let label: String
    let soon: Bool
    let stopId: String?
    var distance: Double?
}

enum Arrivals {
    static let maxBubbles = 12
    static let nearRouteM = 400.0
    static let nearestPlaces = 4
    static let maxWalkM = 800.0
    static let keepMarginM = 30.0
    static let maxWatchIds = 40
    static let maxMinutes = 10
    static let soonMinutes = 2
    static let minZoom = 15            // closer than this the badges crowd and no minutes are drawn
    static let staleFeedS = 120.0
    static let staleMessageS = 40.0

    // arrival.mjs choosePlaces: each route and direction gets its nearest place within nearRouteM of the rider; with
    // none that close, the four closest places within maxWalkM. `previous` keeps a chosen place until another is
    // keepMarginM closer, so a few metres of GPS drift never swaps a stop.
    static func choose(_ places: [NearPlace], at pos: CLLocationCoordinate2D, previous: NearChoice? = nil,
                       routes: [String]? = nil) -> NearChoice {
        var within: [(index: Int, d: Double)] = []
        for (i, place) in places.enumerated() {
            let d = Geo.metres(place.latitude, place.longitude, pos.latitude, pos.longitude)
            if d <= maxWalkM + keepMarginM { within.append((i, d)) }
        }
        within.sort { $0.d != $1.d ? $0.d < $1.d : $0.index < $1.index }
        var dist: [Int: Double] = [:]
        for w in within { dist[w.index] = w.d }

        var best: [Int: (index: Int, d: Double)] = [:]
        for w in within {
            if w.d > nearRouteM { break }
            for code in places[w.index].codes where best[code] == nil { best[code] = w }
        }
        let before = previous?.choice ?? [:]
        var choice: [Int: Int] = [:]
        for code in Set(best.keys).union(before.keys) {
            let old = before[code]
            let oldD = old.flatMap { dist[$0] }
            let fresh = best[code]
            if let old, let oldD, oldD <= nearRouteM + keepMarginM, fresh == nil || oldD <= fresh!.d + keepMarginM {
                choice[code] = old
            } else if let fresh {
                choice[code] = fresh.index
            }
        }
        func watchIds(_ ordered: [ChosenPlace]) -> [String] {
            var ids: [String] = []
            for place in ordered {
                for id in place.ids where ids.count < maxWatchIds && !ids.contains(id) { ids.append(id) }
            }
            return ids
        }
        if !choice.isEmpty {
            var own: [Int: Set<String>] = [:]
            for (code, index) in choice {
                if own[index] == nil { own[index] = [] }
                if let routes, routes.indices.contains(code >> 1) { own[index]?.insert(routes[code >> 1]) }
            }
            let ordered = own.map { index, names in
                ChosenPlace(index: index, latitude: places[index].latitude, longitude: places[index].longitude,
                            ids: places[index].ids, distance: dist[index] ?? 0, own: routes == nil ? nil : names)
            }.sorted { $0.distance != $1.distance ? $0.distance < $1.distance : $0.index < $1.index }
            return NearChoice(mode: .near, choice: choice, base: [], ordered: ordered, ids: watchIds(ordered))
        }

        // Fallback: the four closest places within maxWalkM.
        let fresh = within.filter { $0.d <= maxWalkM }.prefix(nearestPlaces)
        let limit = fresh.count == nearestPlaces ? fresh[fresh.startIndex + nearestPlaces - 1].d : maxWalkM
        var base: [Int] = []
        for index in previous?.base ?? [] {
            if let d = dist[index], d <= min(maxWalkM + keepMarginM, limit + keepMarginM), base.count < nearestPlaces { base.append(index) }
        }
        for w in fresh where base.count < nearestPlaces && !base.contains(w.index) { base.append(w.index) }
        let ordered = base.map { index in
            ChosenPlace(index: index, latitude: places[index].latitude, longitude: places[index].longitude,
                        ids: places[index].ids,
                        distance: dist[index] ?? Geo.metres(places[index].latitude, places[index].longitude, pos.latitude, pos.longitude),
                        own: nil)
        }.sorted { $0.distance != $1.distance ? $0.distance < $1.distance : $0.index < $1.index }
        return NearChoice(mode: .fallback, choice: [:], base: base, ordered: ordered, ids: watchIds(ordered))
    }

    // arrival.mjs pickBubbles: the buses that get minutes, at most `max`, the closest stop first, ties by soonest arrival.
    // A bus that had them keeps them unless another is more than keepMarginM closer.
    static func pickBubbles(_ candidates: [(key: String, distance: Double, seconds: Double)],
                            previous: Set<String> = [], max limit: Int = maxBubbles) -> Set<String> {
        func rank(_ c: (key: String, distance: Double, seconds: Double)) -> Double {
            c.distance - (previous.contains(c.key) ? keepMarginM : 0)
        }
        let sorted = candidates.sorted { a, b in
            if rank(a) != rank(b) { return rank(a) < rank(b) }
            if a.seconds != b.seconds { return a.seconds < b.seconds }
            return a.key < b.key
        }
        return Set(sorted.prefix(limit).map(\.key))
    }

    // arrival.mjs relayNowS: the relay's clock in seconds, carried forward by the time since its message arrived
    // here, or nil when the message is not fresh enough to show.
    static func relayNowS(_ message: StopsMessage?, nowMs: Double) -> Double? {
        guard let message, !message.problem else { return nil }
        let ageMs = nowMs - (message.receivedAt ?? message.at)
        let nowS = (message.at + ageMs) / 1000
        guard ageMs <= staleMessageS * 1000, ageMs >= -5000 else { return nil }
        guard nowS - message.feed <= staleFeedS else { return nil }
        return nowS
    }

    // arrival.mjs minutesLabel.
    static func minutesLabel(_ seconds: Double, stopId: String? = nil, maxMinutes limit: Int = maxMinutes) -> MinutesSign? {
        guard seconds >= 0, seconds <= Double(limit) * 60 + 30 else { return nil }
        let minutes = Int((seconds / 60 + 0.5).rounded(.down))
        if minutes > limit { return nil }
        return MinutesSign(seconds: seconds, label: seconds < 60 ? "now" : "\(minutes)m",
                           soon: seconds <= Double(soonMinutes) * 60, stopId: stopId, distance: nil)
    }

    // arrival.mjs arrivalFor: minutes for a bus on `trip`, from a stops message and the chosen places, nearest first.
    static func arrivalFor(_ trip: String, places: [ChosenPlace], message: StopsMessage?, nowMs: Double,
                           maxMinutes limit: Int = maxMinutes) -> MinutesSign? {
        guard !trip.isEmpty, let message, let nowS = relayNowS(message, nowMs: nowMs) else { return nil }
        for place in places {
            for id in place.ids where message.stops[id]?.skipped.contains(trip) == true { return nil }
        }
        for place in places {
            var soonest: (time: Double, id: String)?
            for id in place.ids {
                for call in message.stops[id]?.times ?? [] {
                    if call.trip != trip || !(call.time >= nowS) { continue }
                    if let own = place.own, let route = call.route, !own.contains(route) { continue }
                    if soonest == nil || call.time < soonest!.time { soonest = (call.time, id) }
                }
            }
            if let soonest {
                guard var sign = minutesLabel(soonest.time - nowS, stopId: soonest.id, maxMinutes: limit) else { return nil }
                sign.distance = place.distance
                return sign
            }
        }
        return nil
    }

    // arrival.mjs mayCarryBubble: RTD's own trip and route, a real position fix, not a guess, not parked.
    static func mayCarry(_ vehicle: Vehicle) -> Bool {
        !vehicle.trip.isEmpty && !vehicle.route.isEmpty && !vehicle.uncertain && !vehicle.atGarage
    }
}
