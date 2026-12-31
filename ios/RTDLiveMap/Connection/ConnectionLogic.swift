import Foundation
import CoreLocation

// "Will I make my connection?": the bus somebody is on, the one they want to catch, and whether the first gets there in
// time. A port of the pure functions of public/connection.mjs, with its constants, names and words, so the iPhone gives
// the same answers as the website. Every time here is one the relay already sends: the stops of a trip (the answer a
// bus's card lists) and the predicted times at a stop (the feed behind the minutes on the badges). Nothing is worked out
// from positions or the schedule. Never a wrong indication: old data, a stop RTD skips, a trip the file does not know or
// a time that is missing never gets a yes. Times are seconds since 1970, as everywhere else in the app.

enum Connection {
    static let maxTransferM = 250.0   // how far a stop may be from the one somebody gets off at to count as a connection
    static let maxMeetM = 400.0       // and when they picked the other bus themselves
    static let sameCornerM = 40.0     // stops this much alike in distance are as good as each other: the first one reached wins
    static let missShownS = 120.0     // a bus that leaves up to this long before they get there is still listed: predictions move
    static let closeS = -30.0         // a spare down to this is "close", not a miss: a prediction is not that exact
    static let longS = 20.0 * 60      // with this much to spare it is a wait more than a connection: listed, but quietly
    static let passedS = 90.0         // a call that leaves the feed this close to its time has happened; earlier, the feed just has no time
    static let walkMPerS = 1.25
    static let detour = 1.3           // streets are not straight lines
    static let crossS = 30.0          // the least it takes to get from one stop to another
    static let stationS = 60.0        // and from one gate to another at a station
    static let alongM = 60.0          // a route this close at alongStops of the stops ahead runs along the same street
    static let alongStops = 4
    static let sureS = 180.0          // to spare: "should make it"
    static let keptForS = 600.0       // a pair is kept this long past the other bus's time
    static let keptKey = "rtd-map-connection"
    static let waitS = 12.0           // no answer for this long: "No live times right now"
    static let overS = 5.0 * 60       // the card closes by itself this long after the other bus has left
    static let nearShown = 4

    // JavaScript's Math.round: halves go up.
    static func jsRound(_ value: Double) -> Double { (value + 0.5).rounded(.down) }

    // JavaScript's `a || b` on numbers: zero and a missing time are both "none".
    static func given(_ value: Double?) -> Double? {
        guard let value, value != 0, value.isFinite else { return nil }
        return value
    }
}

// MARK: Where it meets others

// A stop with its time and place, the way a walk is measured between two of them.
struct Spot: Equatable {
    var stopId: String
    var latitude: Double
    var longitude: Double
    var station = false
}

// One of the stops a trip still has ahead.
struct StopAhead: Equatable {
    var stopId: String
    var stopName: String
    var sequence: Int
    var latitude: Double
    var longitude: Double
    var eta: Double              // predicted arrival, or the timetable's
    var departure: Double?       // predicted departure, when there is one

    var spot: Spot { Spot(stopId: stopId, latitude: latitude, longitude: longitude) }
}

struct Reach: Equatable {
    var route: String
    var stop: StopAhead
    var place: NearPlace
    var at: Int
    var away: Double
    var along: Bool
}

struct ConnectionDep: Equatable {
    var trip: String
    var route: String
    var head: String
    var stopId: String
    var time: Double
    var spare: Double
    var walk: Double
    var stop: StopAhead
    var place: NearPlace
    var along: Bool
    var live: Bool
}

struct ConnectionGroup: Equatable {
    var route: String
    var head: String
    var deps: [ConnectionDep]
}

struct Meeting: Equatable {
    var stop: StopAhead
    var to: StopAhead
    var walk: Double
    var spare: Double
}

extension Connection {
    // The stops a trip still has ahead, in order, each with its `eta`. Left out: one RTD skips, one without a place, and
    // the trip's first, where nobody gets off.
    static func stopsAhead(_ times: [Arrival]?, nowMs: Double) -> [StopAhead] {
        let rows = times ?? []
        guard let first = rows.map(\.id).min() else { return [] }
        var found: [StopAhead] = []
        for row in rows {
            guard let eta = given(given(row.predictedArrival) ?? given(row.scheduled)), eta >= nowMs / 1000,
                  row.id != first, row.status != "SKIPPED",
                  let latitude = row.latitude, let longitude = row.longitude, latitude.isFinite, longitude.isFinite else { continue }
            found.append(StopAhead(stopId: row.stopId, stopName: row.stop, sequence: row.id, latitude: latitude,
                                   longitude: longitude, eta: eta, departure: given(row.predictedDeparture)))
        }
        return found.enumerated().sorted { a, b in
            a.element.sequence != b.element.sequence ? a.element.sequence < b.element.sequence : a.offset < b.offset
        }.map(\.element)
    }

    // Seconds to get from one stop to another. Zero at the same one.
    static func walkSeconds(_ from: Spot, _ to: Spot) -> Double {
        if from.stopId == to.stopId { return 0 }
        let walk = Geo.metres(from.latitude, from.longitude, to.latitude, to.longitude) * detour / walkMPerS
        return jsRound(max(to.station ? stationS : crossS, walk))
    }

    // Where each other route and direction can be caught from the stops ahead, in the order somebody gets there, with
    // those that run along the same street (seldom what anybody changes to) after the ones that cross it. Of the places a
    // route has within maxTransferM the closest wins, and of those alike the first one reached. `places` and `routes` are
    // near-stops.json's.
    static func connectingStops(ahead: [StopAhead], places: [NearPlace], routes: [String], own: String) -> [Reach] {
        var beside: [Int: Set<Int>] = [:]                          // the same route and direction -> the stops ahead it also calls at
        var best: [Int: (route: String, stop: StopAhead, place: NearPlace, at: Int, away: Double)] = [:]
        var order: [Int] = []                                      // the codes in the order they were first found
        let names = routes.map { Rider.route($0) }
        let dLat = maxTransferM / 111_000
        for (at, stop) in ahead.enumerated() {
            for place in places {
                let sameStop = place.ids.contains(stop.stopId)
                if abs(place.latitude - stop.latitude) > dLat, !sameStop { continue }
                let away = sameStop ? 0 : Geo.metres(place.latitude, place.longitude, stop.latitude, stop.longitude)
                if away > maxTransferM { continue }
                for code in place.codes {
                    guard names.indices.contains(code >> 1), code >= 0 else { continue }
                    let route = names[code >> 1]
                    if route.isEmpty || route == own || Departures.freeRoutes.contains(route) { continue }
                    if away <= alongM { beside[code, default: []].insert(at) }
                    if let before = best[code], away > before.away - (at > before.at ? sameCornerM : 0) { continue }
                    if best[code] == nil { order.append(code) }
                    best[code] = (route, stop, place, at, away)
                }
            }
        }
        let found = order.enumerated().compactMap { index, code -> (index: Int, reach: Reach)? in
            guard let r = best[code] else { return nil }
            let along = (beside[code]?.count ?? 0) >= alongStops
            return (index, Reach(route: r.route, stop: r.stop, place: r.place, at: r.at, away: r.away, along: along))
        }
        return found.sorted { a, b in
            if a.reach.along != b.reach.along { return !a.reach.along }
            if a.reach.at != b.reach.at { return a.reach.at < b.reach.at }
            if a.reach.away != b.reach.away { return a.reach.away < b.reach.away }
            if a.reach.route != b.reach.route { return Words.before(a.reach.route, b.reach.route) }
            return a.index < b.index
        }.map { $0.reach }
    }

    // The stop ids to watch for these connections (only `route`'s when one is picked), the first reached first, at most
    // the relay's limit.
    static func idsToWatch(_ reach: [Reach], route: String? = nil) -> [String] {
        var ids: [String] = []
        for r in reach where route == nil || r.route == route {
            for id in r.place.ids where ids.count < Arrivals.maxWatchIds && !ids.contains(id) { ids.append(id) }
        }
        return ids
    }

    // What can be caught, from the relay's `stops` message: one line per route and destination in the order somebody gets
    // to them, those along the same street and then those with only a long wait last. Nil while there is no fresh message.
    // `stops` is stops.json, decoded.
    static func connections(reach: [Reach], message: StopsMessage?, nowMs: Double, stops: StopsFile?, trip own: String,
                            route: String? = nil, liveTrips: Set<String> = []) -> [ConnectionGroup]? {
        guard let message, let nowS = Arrivals.relayNowS(message, nowMs: nowMs) else { return nil }
        var byTrip: [String: ConnectionDep] = [:]      // a bus that calls at two of the places is listed once, where it is easiest to catch
        var tripOrder: [String] = []
        for r in reach {
            if let route, r.route != route { continue }
            for id in r.place.ids {
                let entry = message.stops[id]
                let walk = walkSeconds(r.stop.spot, Spot(stopId: id, latitude: r.place.latitude, longitude: r.place.longitude,
                                                         station: r.place.ids.count > 2))
                for call in entry?.times ?? [] {
                    let trip = call.trip
                    if trip == own || call.time < nowS || entry?.skipped.contains(trip) == true { continue }
                    // not known, another line, or nobody boards there
                    guard let what = stops?.tripOf(trip), Rider.route(what.route) == r.route,
                          !what.closed.contains(id), what.last != id else { continue }
                    let spare = jsRound(call.time - r.stop.eta - walk)
                    if spare < -missShownS { continue }
                    if let before = byTrip[trip], before.spare >= 0 || spare <= before.spare { continue }
                    if byTrip[trip] == nil { tripOrder.append(trip) }
                    byTrip[trip] = ConnectionDep(trip: trip, route: r.route, head: what.head, stopId: id, time: call.time, spare: spare,
                                                 walk: walk, stop: r.stop, place: r.place, along: r.along, live: liveTrips.contains(trip))
                }
            }
        }
        let deps = tripOrder.enumerated().compactMap { index, trip in byTrip[trip].map { (index: index, dep: $0) } }
            .sorted { $0.dep.time != $1.dep.time ? $0.dep.time < $1.dep.time : $0.index < $1.index }.map { $0.dep }
        var groups: [ConnectionGroup] = []
        var at: [String: Int] = [:]
        for dep in deps {
            let key = "\(dep.route)|\(dep.head)"
            if let index = at[key] {
                groups[index].deps.append(dep)
            } else {
                at[key] = groups.count
                groups.append(ConnectionGroup(route: dep.route, head: dep.head, deps: [dep]))
            }
        }
        var reached: [String: Double] = [:]            // the two sides of one crossing have one name and count as one stop here
        for r in reach where !((reached[r.stop.stopName] ?? .infinity) <= r.stop.eta) { reached[r.stop.stopName] = r.stop.eta }
        func reachedAt(_ group: ConnectionGroup) -> Double { reached[group.deps[0].stop.stopName] ?? .infinity }
        func wait(_ group: ConnectionGroup) -> Bool { !group.deps.contains { $0.spare < longS } }   // nothing but a long wait: after everything else
        func along(_ group: ConnectionGroup) -> Bool { group.deps.allSatisfy(\.along) }
        return groups.enumerated().sorted { a, b in
            let x = a.element, y = b.element
            if wait(x) != wait(y) { return !wait(x) }
            if along(x) != along(y) { return !along(x) }
            if reachedAt(x) != reachedAt(y) { return reachedAt(x) < reachedAt(y) }
            if x.deps[0].time != y.deps[0].time { return x.deps[0].time < y.deps[0].time }
            return a.offset < b.offset
        }.map(\.element)
    }

    // Where to change to a bus picked by hand, from both trips' stops ahead, or nil when they come no closer than
    // maxMeetM. Of the spots alike in distance, the first with a minute to spare; with none, the one with the most.
    static func meetingOf(_ mine: [StopAhead], _ theirs: [StopAhead], closed: Set<String> = []) -> Meeting? {
        var pairs: [(stop: StopAhead, to: StopAhead, away: Double)] = []
        let boards = theirs.dropLast().filter { !closed.contains($0.stopId) }   // at its last stop everybody gets off
        for stop in mine {
            for to in boards {
                let away = stop.stopId == to.stopId ? 0 : Geo.metres(stop.latitude, stop.longitude, to.latitude, to.longitude)
                if away <= maxMeetM { pairs.append((stop, to, away)) }
            }
        }
        guard let closest = pairs.map { $0.away }.min() else { return nil }
        let good = pairs.filter { $0.away <= closest + sameCornerM }.map { pair -> Meeting in
            let walk = walkSeconds(pair.stop.spot, pair.to.spot)
            return Meeting(stop: pair.stop, to: pair.to, walk: walk,
                           spare: jsRound((pair.to.departure ?? pair.to.eta) - pair.stop.eta - walk))
        }
        if let enough = good.first(where: { $0.spare >= 60 }) { return enough }
        var best: Meeting?
        for meeting in good where best == nil || meeting.spare > best!.spare { best = meeting }
        return best
    }
}

// MARK: Both of them, from then on

struct ConnectionBus: Equatable {
    var trip: String
    var route: String
    var head = ""
    var rail = false
}

struct PairStop: Equatable {
    var stopId: String
    var stopName: String
    var latitude: Double
    var longitude: Double
}

struct PairTo: Equatable {
    var stopId: String
    var latitude: Double
    var longitude: Double
    var station = false
    var gate = ""
}

// The two buses and where they meet, with the times last known. `arrive` and `leave` are seconds.
struct ConnectionPair: Equatable {
    var mine: ConnectionBus
    var theirs: ConnectionBus
    var at: PairStop
    var to: PairTo
    var walk: Double
    var arrive: Double
    var leave: Double
}

struct ConnectionNow: Equatable {
    enum State: String { case coming, there, left, skipped, unknown, waiting }
    enum Who: String { case mine, theirs }
    var state: State
    var who: Who?
    var arrive: Double
    var leave: Double
    var spare: Double
    var wait: Double?        // only for `there`: seconds until the other bus leaves
}

struct NextBus: Equatable {
    var trip: String
    var time: Double
}

enum ConnectionTone: String { case good, close, bad, plain }

struct Verdict: Equatable {
    var text: String
    var left: String
    var tone: ConnectionTone
}

extension Connection {
    // A trip's time at a stop in the message: the one closest to when it was last expected there (a loop calls twice).
    private static func callAt(_ message: StopsMessage, _ stopId: String, _ trip: String, _ expected: Double) -> (skipped: Bool, time: Double?) {
        let entry = message.stops[stopId]
        if entry?.skipped.contains(trip) == true { return (true, nil) }
        let times = (entry?.times ?? []).filter { $0.trip == trip }.map(\.time)
        var best: Double?
        for time in times where best == nil || abs(time - expected) < abs(best! - expected) { best = time }
        return (false, best)
    }

    // Where a followed pair stands. Returns the state, the times now and the seconds between getting there and the other
    // one leaving:
    //   coming   both are on their way
    //   there    theirs is still to come and they are at the stop
    //   left     the other bus has gone; `spare` as it was last known
    //   skipped  RTD says a bus will not stop there (`who`: mine or theirs)
    //   unknown  RTD gives no time for one of them now (`who`)
    //   waiting  no fresh answer from the relay
    static func connectionNow(_ pair: ConnectionPair, _ message: StopsMessage?, nowMs: Double) -> ConnectionNow {
        let nowS = Arrivals.relayNowS(message, nowMs: nowMs)
        let walk = pair.walk
        var arrive = pair.arrive
        var leave = pair.leave
        func result(_ state: ConnectionNow.State, _ who: ConnectionNow.Who? = nil) -> ConnectionNow {
            ConnectionNow(state: state, who: who, arrive: arrive, leave: leave, spare: jsRound(leave - arrive - walk), wait: nil)
        }
        guard let message, let nowS else { return result(.waiting) }
        let mine = callAt(message, pair.at.stopId, pair.mine.trip, arrive)
        let theirs = callAt(message, pair.to.stopId, pair.theirs.trip, leave)
        func passed(_ time: Double?, _ last: Double) -> Bool {
            guard let time else { return last <= nowS + passedS }
            return time < nowS - passedS
        }
        let mineDone = !mine.skipped && passed(mine.time, arrive)
        arrive = mine.time ?? arrive
        if theirs.skipped { return result(.skipped, .theirs) }
        if passed(theirs.time, leave) { return result(.left) }
        guard let theirTime = theirs.time else { return result(.unknown, .theirs) }
        leave = theirTime
        if mineDone {
            var there = result(.there)
            there.wait = max(0, jsRound(leave - nowS))
            return there
        }
        if mine.skipped { return result(.skipped, .mine) }
        if mine.time == nil { return result(.unknown, .mine) }
        return result(.coming)
    }

    // How a spare reads: the words, the shorter words for a list, and the tone (good, close or bad). The one place the
    // bands are. This must stay the same as verdictOf in public/connection.mjs.
    static func verdictOf(_ spare: Double) -> Verdict {
        let minutes = Int((abs(spare) / 60).rounded(.down))
        let left: String
        if spare < 0 {
            left = "about \(max(1, Int(jsRound(-spare / 60)))) min short"
        } else if minutes > 0 {
            left = "\(minutes) min to spare"
        } else {
            left = "no time to spare"
        }
        if spare >= sureS { return Verdict(text: "You should make it", left: left, tone: .good) }
        if spare >= 60 { return Verdict(text: "You'll probably make it", left: left, tone: .good) }
        if spare >= closeS { return Verdict(text: "It will be close", left: spare < 0 ? "no time to spare" : left, tone: .close) }
        return Verdict(text: "You'll probably miss it", left: left, tone: .bad)
    }

    // The next bus of the same route and destination at the same stop, after the one being followed, or nil.
    static func nextAfter(_ pair: ConnectionPair, _ message: StopsMessage?, nowMs: Double, stops: StopsFile?) -> NextBus? {
        guard Arrivals.relayNowS(message, nowMs: nowMs) != nil, let stops, let message else { return nil }
        let entry = message.stops[pair.to.stopId] ?? StopTimes()
        var best: StopCall?
        for call in entry.times where call.time > pair.leave && call.trip != pair.theirs.trip && !entry.skipped.contains(call.trip) {
            guard let what = stops.tripOf(call.trip), Rider.route(what.route) == pair.theirs.route, what.head == pair.theirs.head else { continue }
            if best == nil || call.time < best!.time { best = call }
        }
        return best.map { NextBus(trip: $0.trip, time: $0.time) }
    }

    // The part of a line still ahead of a bus at `at`: from the bus, through the points after the piece it is nearest to.
    static func lineAhead(_ line: [CLLocationCoordinate2D], at: CLLocationCoordinate2D) -> [CLLocationCoordinate2D] {
        if line.count < 2 { return [] }
        let east = cos(at.latitude * Double.pi / 180)
        func xy(_ p: CLLocationCoordinate2D) -> (Double, Double) { ((p.longitude - at.longitude) * east, p.latitude - at.latitude) }
        var best = Double.infinity
        var next = 1
        for i in 1..<line.count {
            let (ax, ay) = xy(line[i - 1])
            let (bx, by) = xy(line[i])
            let dx = bx - ax
            let dy = by - ay
            let square = dx * dx + dy * dy
            let t = max(0, min(1, -(ax * dx + ay * dy) / (square == 0 ? 1 : square)))
            let away = hypot(ax + t * dx, ay + t * dy)
            if away < best { best = away; next = i }
        }
        return [at] + Array(line[next...])
    }
}

// MARK: Which bus somebody is on

extension Connection {
    // arrival.mjs nearVehicles, without a heading: the buses so close to the rider that they are on one. An old position
    // reaches further (a bus moves up to 10 m a second for a minute), as does a fix that is not exact.
    static func nearVehicles(_ vehicles: [Vehicle], at fix: RiderFix, nowMs: Double) -> [Vehicle] {
        var found: [(vehicle: Vehicle, away: Double)] = []
        for vehicle in vehicles where Arrivals.mayCarry(vehicle) {
            let away = Geo.metres(fix.latitude, fix.longitude, vehicle.latitude, vehicle.longitude)
            let age = vehicle.reported > 0 ? min(60, max(0, nowMs / 1000 - vehicle.reported)) : 0
            if away > 60 + min(max(fix.accuracy, 0), 100) + age * 10 { continue }
            found.append((vehicle, away))
        }
        return found.enumerated().sorted { a, b in
            a.element.away != b.element.away ? a.element.away < b.element.away : a.element.vehicle.id < b.element.vehicle.id
        }.prefix(nearShown).map { $0.element.vehicle }
    }

    // The headsign without the route's own name in front of it ("15 - Colfax" and "A-Line to Airport" read as the place).
    static func destinationLabel(_ vehicle: Vehicle) -> String {
        let text = vehicle.destination.trimmingCharacters(in: .whitespacesAndNewlines)
        let route = NSRegularExpression.escapedPattern(for: vehicle.route)
        guard !route.isEmpty,
              let strip = try? NSRegularExpression(pattern: "^\(route)\\s*(?:[-\u{2013}\u{2014}]?\\s*line\\s+|[-\u{2013}\u{2014}]\\s*)", options: .caseInsensitive)
        else { return text }
        let stripped = strip.stringByReplacingMatches(in: text, range: NSRange(text.startIndex..., in: text), withTemplate: "")
            .trimmingCharacters(in: .whitespacesAndNewlines)
        return stripped.isEmpty ? text : stripped
    }

    // What the app keeps of a vehicle somebody is on or wants; nil for one with no trip, whose stops are not known.
    static func busOf(_ vehicle: Vehicle, rail: Bool = false) -> ConnectionBus? {
        guard let trip = vehicle.tripToRequest else { return nil }
        return ConnectionBus(trip: trip, route: Rider.route(vehicle.route), head: destinationLabel(vehicle), rail: rail)
    }

    // The vehicle a followed bus is now. The id is only where to look first: a train keeps the same id from one trip to
    // the next, so a vehicle with that id on another trip is not the followed one any more. Then any other vehicle on the
    // trip; nil when none is reporting it.
    static func followed(trip: String, hint: String?, in vehicles: [String: Vehicle]) -> Vehicle? {
        guard !trip.isEmpty else { return nil }
        if let hint, let vehicle = vehicles[hint], vehicle.trip == trip { return vehicle }
        return vehicles.values.filter { $0.trip == trip }.min { $0.id < $1.id }
    }
}

// MARK: What a restart keeps

// The pair kept on the phone while it is followed, in the website's shape: { "v": 1, "pair": { ... } }.
enum ConnectionKept {
    private static func busObject(_ bus: ConnectionBus) -> [String: Any] {
        ["trip": bus.trip, "route": bus.route, "head": bus.head, "rail": bus.rail]
    }

    static func text(_ pair: ConnectionPair) -> String {
        var at: [String: Any] = [:]
        at["stopId"] = pair.at.stopId
        at["stopName"] = pair.at.stopName
        at["lat"] = pair.at.latitude
        at["lng"] = pair.at.longitude
        var to: [String: Any] = [:]
        to["stopId"] = pair.to.stopId
        to["lat"] = pair.to.latitude
        to["lng"] = pair.to.longitude
        to["station"] = pair.to.station
        to["gate"] = pair.to.gate
        var inner: [String: Any] = [:]
        inner["mine"] = busObject(pair.mine)
        inner["theirs"] = busObject(pair.theirs)
        inner["at"] = at
        inner["to"] = to
        inner["walk"] = pair.walk
        inner["arrive"] = pair.arrive
        inner["leave"] = pair.leave
        let object: [String: Any] = ["v": 1, "pair": inner]
        guard let data = try? JSONSerialization.data(withJSONObject: object, options: [.sortedKeys]) else { return "" }
        return String(decoding: data, as: UTF8.self)
    }

    private static func number(_ value: Any?) -> Double? {
        guard let value = value as? NSNumber, CFGetTypeID(value) != CFBooleanGetTypeID() else { return nil }
        let result = value.doubleValue
        return result.isFinite ? result : nil
    }

    private static func word(_ value: Any?) -> String? {
        guard let text = value as? String, !text.isEmpty else { return nil }
        return text
    }

    // The pair a phone kept, or nil when there is none, it cannot be read or it is over (past the later of the two times
    // by keptForS). Stricter than the website only in asking for the place of the other stop too.
    static func pair(_ text: String?, nowMs: Double) -> ConnectionPair? {
        guard let text, let data = text.data(using: .utf8),
              let object = (try? JSONSerialization.jsonObject(with: data)) as? [String: Any],
              number(object["v"]) == 1, let raw = object["pair"] as? [String: Any],
              let mine = raw["mine"] as? [String: Any], let theirs = raw["theirs"] as? [String: Any],
              let at = raw["at"] as? [String: Any], let to = raw["to"] as? [String: Any],
              let arrive = number(raw["arrive"]), let leave = number(raw["leave"]), let walk = number(raw["walk"]),
              let atLat = number(at["lat"]), let atLng = number(at["lng"]), let toLat = number(to["lat"]), let toLng = number(to["lng"]),
              let mineTrip = word(mine["trip"]), let theirTrip = word(theirs["trip"]), let atId = word(at["stopId"]),
              let toId = word(to["stopId"]), let mineRoute = word(mine["route"]), let theirRoute = word(theirs["route"]),
              let atName = word(at["stopName"]),
              nowMs / 1000 < max(arrive, leave) + Connection.keptForS else { return nil }
        return ConnectionPair(
            mine: ConnectionBus(trip: mineTrip, route: mineRoute, head: mine["head"] as? String ?? "", rail: mine["rail"] as? Bool ?? false),
            theirs: ConnectionBus(trip: theirTrip, route: theirRoute, head: theirs["head"] as? String ?? "", rail: theirs["rail"] as? Bool ?? false),
            at: PairStop(stopId: atId, stopName: atName, latitude: atLat, longitude: atLng),
            to: PairTo(stopId: toId, latitude: toLat, longitude: toLng, station: to["station"] as? Bool ?? false, gate: to["gate"] as? String ?? ""),
            walk: walk, arrive: arrive, leave: leave)
    }
}

// The pair on the phone, in the app's own preferences. Nothing about it is sent anywhere. It is deleted when the rider
// closes the card, the other bus has left for good, or it is past keeping.
struct ConnectionStore {
    var defaults: UserDefaults = .standard

    func save(_ pair: ConnectionPair) {
        defaults.set(ConnectionKept.text(pair), forKey: Connection.keptKey)
    }

    func load(nowMs: Double) -> ConnectionPair? {
        guard let text = defaults.string(forKey: Connection.keptKey) else { return nil }
        if let pair = ConnectionKept.pair(text, nowMs: nowMs) { return pair }
        clear()
        return nil
    }

    func clear() { defaults.removeObject(forKey: Connection.keptKey) }
}

// MARK: What VoiceOver is told

// The answer is read out when it changes in kind (a new word: "You should make it" to "It will be close"), never on a
// new minute, and not for the moments of "Updating…" in between.
struct ConnectionAnnouncer: Equatable {
    private(set) var last: String?

    mutating func hear(_ word: String, settled: Bool) -> Bool {
        guard settled else { return false }
        defer { last = word }
        guard let last else { return false }
        return last != word
    }

    mutating func reset() { last = nil }
}
