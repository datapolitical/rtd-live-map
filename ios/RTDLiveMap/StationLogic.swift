import Foundation
import CoreLocation

// The station boxes: Union Station, Civic Center and Decatur-Federal. Plain functions and values from
// public/map.js (HUBS, pointInCatchment, hubAssignments) and public/departures.mjs, so the same examples run on the
// website and here.

struct Hub: Equatable {
    let id: String
    let name: String
    let latitude: Double
    let longitude: Double
    var markerLatitude: Double?
    var markerLongitude: Double?
    let queryRadiusM: Double
    var minVehicles = 1
    let catchment: [CLLocationCoordinate2D]

    static func == (a: Hub, b: Hub) -> Bool { a.id == b.id }

    var center: CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: latitude, longitude: longitude) }
    var marker: CLLocationCoordinate2D {
        CLLocationCoordinate2D(latitude: markerLatitude ?? latitude, longitude: markerLongitude ?? longitude)
    }

    // map.js hubMapLabel.
    var mapLabel: String { id == "union" ? "Union" : (id == "civic" ? "Civic" : (id == "decatur" ? "Decatur" : name)) }

    // The two stations where the rider can see what leaves next.
    var hasDepartures: Bool { id == "union" || id == "civic" }

    private static func points(_ list: [[Double]]) -> [CLLocationCoordinate2D] {
        list.map { CLLocationCoordinate2D(latitude: $0[0], longitude: $0[1]) }
    }

    // map.js HUBS: the drawn catchment polygon is also what decides whether a vehicle is at the station.
    static let all: [Hub] = [
        Hub(id: "union", name: "Union Station", latitude: 39.7528, longitude: -105.0001, queryRadiusM: 450,
            catchment: points([[39.75305, -104.99980], [39.75315, -105.00100], [39.75480, -105.00325],
                               [39.75570, -105.00355], [39.75605, -105.00280], [39.75525, -105.00180],
                               [39.75405, -104.99980]])),
        Hub(id: "civic", name: "Civic Center", latitude: 39.7393, longitude: -104.9902,
            markerLatitude: 39.7393, markerLongitude: -104.9869, queryRadiusM: 450,
            catchment: points([[39.74043, -104.98725], [39.74043, -104.98622], [39.74043, -104.98590],
                               [39.74180, -104.98590], [39.74180, -104.98693], [39.74166, -104.98738],
                               [39.74118, -104.98748], [39.74065, -104.98736]])),
        Hub(id: "decatur", name: "Decatur-Federal", latitude: 39.7372, longitude: -105.0242, queryRadiusM: 350,
            minVehicles: 3,
            catchment: points([[39.73680, -105.02615], [39.73822, -105.02620], [39.73835, -105.02245],
                               [39.73798, -105.02220], [39.73710, -105.02305], [39.73670, -105.02450]]))
    ]

    static func named(_ id: String) -> Hub? { all.first { $0.id == id } }
}

enum Stations {
    // map.js pointInCatchment: ray casting, a point on an edge counts as inside.
    static func contains(_ polygon: [CLLocationCoordinate2D], latitude lat: Double, longitude lng: Double) -> Bool {
        guard polygon.count >= 3 else { return false }
        var inside = false
        var j = polygon.count - 1
        for i in polygon.indices {
            let (latI, lngI) = (polygon[i].latitude, polygon[i].longitude)
            let (latJ, lngJ) = (polygon[j].latitude, polygon[j].longitude)
            let cross = (lng - lngI) * (latJ - latI) - (lat - latI) * (lngJ - lngI)
            let onSegment = abs(cross) <= 1e-10 && lng >= min(lngI, lngJ) && lng <= max(lngI, lngJ)
                && lat >= min(latI, latJ) && lat <= max(latI, latJ)
            if onSegment { return true }
            let crosses = (latI > lat) != (latJ > lat)
            if crosses && lng < ((lngJ - lngI) * (lat - latI)) / (latJ - latI) + lngI { inside.toggle() }
            j = i
        }
        return inside
    }

    static func contains(_ hub: Hub, _ vehicle: Vehicle) -> Bool {
        contains(hub.catchment, latitude: vehicle.latitude, longitude: vehicle.longitude)
    }

    // departures.mjs: the point-in-polygon the "at the station" rule uses (no edge rule).
    private static func inside(_ polygon: [CLLocationCoordinate2D], _ pos: CLLocationCoordinate2D) -> Bool {
        var c = false
        var j = polygon.count - 1
        for i in polygon.indices {
            let (yi, xi) = (polygon[i].latitude, polygon[i].longitude)
            let (yj, xj) = (polygon[j].latitude, polygon[j].longitude)
            if (xi > pos.longitude) != (xj > pos.longitude), pos.latitude < ((yj - yi) * (pos.longitude - xi)) / (xj - xi) + yi { c.toggle() }
            j = i
        }
        return c
    }

    // departures.mjs distanceToCatchmentM: metres from a point to a catchment polygon, 0 inside it.
    static func distanceToCatchmentM(_ pos: CLLocationCoordinate2D, _ polygon: [CLLocationCoordinate2D]) -> Double {
        if inside(polygon, pos) { return 0 }
        let kx = 111_320 * cos(pos.latitude * Double.pi / 180)
        let ky = 111_320.0
        var best = Double.infinity
        var j = polygon.count - 1
        for i in polygon.indices {
            let ax = (polygon[j].longitude - pos.longitude) * kx
            let ay = (polygon[j].latitude - pos.latitude) * ky
            let bx = (polygon[i].longitude - pos.longitude) * kx
            let by = (polygon[i].latitude - pos.latitude) * ky
            let dx = bx - ax
            let dy = by - ay
            let len = dx * dx + dy * dy
            let t = len > 0 ? max(0, min(1, -(ax * dx + ay * dy) / len)) : 0
            best = min(best, hypot(ax + t * dx, ay + t * dy))
            j = i
        }
        return best
    }

    static let atEnterM = 120.0       // "at the station": inside the catchment or this close to it
    static let atLeaveM = 180.0       // and not "away" until this far, so the box does not flip back and forth
    static let maxAccuracyM = 100.0   // a position less sure than this changes nothing

    // departures.mjs nextAtStation: no position means away; a poor fix changes nothing.
    static func nextAtStation(previous: Bool, position: CLLocationCoordinate2D?, accuracy: Double?,
                              polygon: [CLLocationCoordinate2D]) -> Bool {
        guard let position else { return false }
        if let accuracy, accuracy.isFinite, accuracy > maxAccuracyM { return previous }
        let d = distanceToCatchmentM(position, polygon)
        return previous ? d <= atLeaveM : d <= atEnterM
    }

    // map.js hubAssignments: a vehicle inside the catchment of a hub whose centre is on screen belongs to that hub.
    static func assignments(_ vehicles: [Vehicle], hubInView: (Hub) -> Bool) -> [String: Hub] {
        var result: [String: Hub] = [:]
        let visible = Hub.all.filter(hubInView)
        for vehicle in vehicles {
            if let hub = visible.first(where: { contains($0, vehicle) }) { result[vehicle.id] = hub }
        }
        return result
    }

    // map.js hubIsVisible: Decatur only counts with several vehicles there.
    static func isVisible(_ hub: Hub, count: Int) -> Bool { count >= hub.minVehicles }

    // map.js sortHubVehicles: rail first, then by route, same-route vehicles adjacent; no route last.
    static func sorted(_ vehicles: [Vehicle], routes: [String: Route]) -> [Vehicle] {
        vehicles.sorted { a, b in
            let ra = a.line
            let rb = b.line
            if ra.isEmpty != rb.isEmpty { return !ra.isEmpty }
            if ra.isEmpty { return a.id < b.id }
            let railA = routes[ra]?.isRail ?? false
            let railB = routes[rb]?.isRail ?? false
            if railA != railB { return railA }
            let order = Words.natural(ra, rb)
            return order != .orderedSame ? order == .orderedAscending : a.id < b.id
        }
    }
}

// MARK: The box's timer

// departures.mjs createBoxClock, per station. Away from a station every box starts folded to the slim line and stays so
// until it is tapped; a tapped box folds again once 15 s have passed without a touch. Nothing else opens it: not time,
// not the map moving, not its station being off screen for a long while. At the station (`auto: false`, departures
// listed) the box is open with no timer, unless it was folded by hand; when the rider leaves, it stays open 15 s and
// then folds like a tapped box. Every time is passed in, so a test needs no timers.
struct BoxClock {
    static let minimizeMs = 15_000.0

    private struct State {
        var openedAt: Double?
        var minimized = true
        var manual = false
        var atStation = false
    }
    private var all: [String: State] = [:]

    mutating func update(_ id: String, auto: Bool, now: Double) {
        var s = all[id] ?? State()
        defer { all[id] = s }
        if !auto {
            // Departures are listed: no timer, and a box that folded itself while the times were missing opens again.
            s.atStation = true
            if !s.manual { s.minimized = false }
            s.openedAt = nil
            return
        }
        if s.atStation {
            // Just left the station, or its times went missing: an open box counts 15 s from now.
            s.atStation = false
            if !s.minimized { s.openedAt = now }
        }
        if !s.minimized, let opened = s.openedAt, now - opened >= Self.minimizeMs { s.minimized = true }
    }

    // A touch or scroll in the box restarts its countdown.
    mutating func touch(_ id: String, now: Double) {
        var s = all[id] ?? State()
        if !s.minimized { s.openedAt = now }
        all[id] = s
    }

    // Tapped open (from the slim line, or arriving at the station).
    mutating func open(_ id: String, now: Double) {
        var s = all[id] ?? State()
        s.minimized = false
        s.manual = false
        s.openedAt = now
        all[id] = s
    }

    // Folded by hand.
    mutating func fold(_ id: String) {
        var s = all[id] ?? State()
        s.minimized = true
        s.manual = true
        all[id] = s
    }

    // A box nobody has touched is the slim line.
    func isMinimized(_ id: String) -> Bool { all[id]?.minimized ?? true }
    func isManual(_ id: String) -> Bool { all[id]?.manual ?? false }

    // Milliseconds until the next box is due to fold, or nil.
    func nextDue(now: Double) -> Double? {
        var due: Double?
        for s in all.values where !s.minimized {
            if let opened = s.openedAt {
                let left = max(0, opened + Self.minimizeMs - now)
                due = min(due ?? .infinity, left)
            }
        }
        return due
    }
}


// MARK: Departures at a station

struct StationTrips {
    struct Known: Equatable { let route: String; let head: String; let gate: String }

    let stations: [String: [String]]
    let byKey: [String: Known]
    let ends: Set<String>
    let feed: String

    // departures.mjs decodeStationTrips: nil unless the file is the format the website publishes.
    static func decode(_ data: Data) -> StationTrips? {
        guard let file = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              (file["v"] as? NSNumber)?.intValue == 1, let trips = file["trips"] as? [[Any]],
              let routes = file["routes"] as? [String], let heads = file["heads"] as? [String] else { return nil }
        let gates = file["gates"] as? [String: String] ?? [:]
        var byKey: [String: Known] = [:]
        byKey.reserveCapacity(trips.count)
        for row in trips {
            guard row.count >= 4, let trip = row[0] as? String, let stop = row[1] as? String,
                  let r = (row[2] as? NSNumber)?.intValue, let h = (row[3] as? NSNumber)?.intValue,
                  routes.indices.contains(r), heads.indices.contains(h) else { return nil }
            byKey["\(trip)|\(stop)"] = Known(route: Rider.route(routes[r]), head: Rider.head(heads[h]), gate: gates[stop] ?? "")
        }
        return StationTrips(stations: file["stations"] as? [String: [String]] ?? [:], byKey: byKey,
                            ends: Set(file["ends"] as? [String] ?? []), feed: file["feed"] as? String ?? "")
    }

    static let leftGraceS = 300.0
    static let restingItems = 8

    // departures.mjs stationDepartures: the departures at one station, soonest first, from the stops message for the
    // station's stop ids. Nil when the message is not fresh, or when most of the trips the feed has there are not in
    // the file (it is out of date): the box then lists the vehicles instead. `unknown`: trips the file does not name.
    func departures(stopIds: [String], message: StopsMessage?, nowMs: Double, liveTrips: Set<String> = [],
                    inStation: Set<String> = [], maxMinutes: Int = 120) -> (list: [Departure], unknown: Int)? {
        guard let nowS = Arrivals.relayNowS(message, nowMs: nowMs), let message else { return nil }
        var list: [Departure] = []
        var unknown = 0
        var knownCount = 0
        var seen = Set<String>()
        for stop in stopIds {
            guard let entry = message.stops[stop] else { continue }
            let skipped = Set(entry.skipped)
            for call in entry.times {
                guard let known = byKey["\(call.trip)|\(stop)"] else {
                    if !ends.contains(call.trip) { unknown += 1 }
                    continue
                }
                knownCount += 1
                let key = "\(call.trip)|\(stop)|\(call.time)"
                if skipped.contains(call.trip) || seen.contains(key) { continue }
                var seconds = call.time - nowS
                if seconds < 0 {
                    // gone, unless its bus is still in the station
                    if !(inStation.contains(call.trip) && seconds > -Self.leftGraceS) { continue }
                    seconds = 0
                }
                if seconds > Double(maxMinutes) * 60 { continue }
                seen.insert(key)
                list.append(Departure(trip: call.trip, route: known.route, head: known.head, gate: known.gate,
                                      stop: stop, seconds: seconds, live: liveTrips.contains(call.trip)))
            }
        }
        if unknown > knownCount { return nil }
        let sorted = list.enumerated().sorted { a, b in
            a.element.seconds != b.element.seconds ? a.element.seconds < b.element.seconds : a.offset < b.offset
        }.map(\.element)
        return (sorted, unknown)
    }

    // departures.mjs restingItems: the first eight lines and how many are left.
    static func resting(_ groups: [DepartureGroup]) -> (shown: [DepartureGroup], more: Int) {
        let shown = Array(groups.prefix(restingItems))
        return (shown, groups.count - shown.count)
    }
}
