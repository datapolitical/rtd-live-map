import XCTest
import CoreLocation
@testable import RTDLiveMap

// The rules the app shares with the website, run on the same examples (shared/fixtures/rules.json). The answers in that file
// are what the web modules give (test/ios-rules.test.mjs runs them there), so a rule that differs here fails here.
final class RulesTests: XCTestCase {
    private static let root = URL(fileURLWithPath: #filePath)
        .deletingLastPathComponent().deletingLastPathComponent().deletingLastPathComponent()

    private func data(_ path: String) throws -> Data {
        try Data(contentsOf: Self.root.appendingPathComponent(path))
    }

    private func object(_ path: String) throws -> [String: Any] {
        try XCTUnwrap(JSONSerialization.jsonObject(with: data(path)) as? [String: Any])
    }

    private func rules() throws -> [String: Any] { try object("shared/fixtures/rules.json") }

    // Canonical text of a JSON value: the same for the same data, whatever the key order or number type.
    private func text(_ value: Any) -> String {
        guard JSONSerialization.isValidJSONObject(value) || value is NSNull || value is String || value is NSNumber else {
            return "\(value)"
        }
        let wrapped = JSONSerialization.isValidJSONObject(value) ? value : [value]
        let data = (try? JSONSerialization.data(withJSONObject: wrapped, options: [.sortedKeys])) ?? Data()
        return String(decoding: data, as: UTF8.self)
    }

    private func cases(_ section: String) throws -> [[String: Any]] {
        let all = try XCTUnwrap(rules()["sections"] as? [String: Any])
        return try XCTUnwrap(all[section] as? [[String: Any]])
    }

    // Runs every example of a section; `answer` turns an input into the same shape of answer the file holds.
    private func check(_ section: String, _ answer: ([String: Any]) async throws -> Any) async throws {
        let list = try cases(section)
        XCTAssertFalse(list.isEmpty, "no examples for \(section)")
        for item in list {
            let name = item["name"] as? String ?? "?"
            let input = item["input"] as? [String: Any] ?? [:]
            let got = try await answer(input)
            XCTAssertEqual(text(got), text(item["expect"] ?? NSNull()), "\(section): \(name)")
        }
    }

    // MARK: Files and messages

    private func stopsFile() throws -> StopsFile { try XCTUnwrap(StopsFile.decode(data("shared/fixtures/stops-sample.json"))) }
    private func nearFile() throws -> NearFile { try XCTUnwrap(NearFile.decode(data("shared/fixtures/near-stops-sample.json"))) }
    private func stationFile() throws -> StationTrips { try XCTUnwrap(StationTrips.decode(data("shared/fixtures/station-trips-sample.json"))) }

    private func number(_ value: Any?) -> Double? { (value as? NSNumber)?.doubleValue }

    // JSON's null for a missing value.
    private func orNull(_ value: Any?) -> Any { value ?? NSNull() }

    private func coordinate(_ value: Any?) -> CLLocationCoordinate2D? {
        guard let pair = value as? [NSNumber], pair.count == 2 else { return nil }
        return CLLocationCoordinate2D(latitude: pair[0].doubleValue, longitude: pair[1].doubleValue)
    }

    // A relay `stops` message from an example: times are seconds from now.
    private func message(_ spec: [String: Any], nowMs: Double) throws -> StopsMessage {
        let at = nowMs - (number(spec["ageMs"]) ?? 0)
        var stops: [String: Any] = [:]
        for (id, value) in (spec["stops"] as? [String: Any]) ?? [:] {
            let entry = value as? [String: Any] ?? [:]
            let times: [[Any]] = ((entry["times"] as? [[Any]]) ?? []).map { row in
                var made: [Any] = [row[0], nowMs / 1000 + (number(row[1]) ?? 0)]
                if row.count > 2 { made.append(row[2]) }
                return made
            }
            stops[id] = ["times": times, "skipped": entry["skipped"] ?? [String]()]
        }
        var wire: [String: Any] = ["kind": "stops", "at": at, "feed": at / 1000 - (number(spec["feedAgeS"]) ?? 8), "stops": stops]
        if spec["problem"] as? Bool == true { wire["problem"] = true }
        return try XCTUnwrap(StopsMessage(object: wire))
    }

    private func row(_ d: Departure) -> [Any] {
        [d.trip, d.route, d.head, d.gate, d.stop, Int(d.seconds.rounded()), d.live]
    }

    private func lines(_ list: [Departure], byGate: Bool) -> [[Any]] {
        Departures.group(list, byGate: byGate).map { [$0.route, $0.head, $0.gate, $0.deps.map(\.trip)] }
    }

    // MARK: Stops

    func testStopSearchOrderIsTheWebs() async throws {
        let file = try stopsFile()
        try await check("stopSearch") { input in
            let rows = StopSearch.search(file, input["query"] as? String ?? "", near: self.coordinate(input["near"]))
            return rows.map { [$0.place.id, $0.rank, self.orNull($0.number), $0.place.subText(routes: 6)] as [Any] }
        }
    }

    func testSearchOrdersRoutesBusesAndStopsAsTheWebDoes() async throws {
        let file = try stopsFile()
        let snapshot = try XCTUnwrap(rules()["findSnapshot"])
        let bytes = try JSONSerialization.data(withJSONObject: snapshot)
        guard case .snapshot(let fleet) = try await Relay.decode(bytes, after: nil) else { return XCTFail("snapshot not read") }
        try await check("find") { input in
            let query = input["query"] as? String ?? ""
            let stops = StopSearch.search(file, query, near: self.coordinate(input["near"]))
            let rows = Find.results(query: query, routes: fleet.routes, vehicles: Array(fleet.vehicles.values), stops: stops,
                                    counted: { !$0.atGarage })
            return rows.map { row -> String in
                if case .route(let route) = row { return route.pickable ? row.key : row.key + ":none" }
                return row.key
            }
        }
    }

    func testDeparturesAtAStopAreTheWebs() async throws {
        let file = try stopsFile()
        try await check("stopDepartures") { input in
            let nowMs = self.number(input["nowMs"]) ?? 0
            let place = try XCTUnwrap(file.place(forStop: input["place"] as? String ?? ""))
            let message = try self.message(input["message"] as? [String: Any] ?? [:], nowMs: nowMs)
            let live = Set((input["live"] as? [String]) ?? [])
            guard let list = Departures.at(place: place, file: file, message: message, nowMs: nowMs, liveTrips: live) else {
                return NSNull()
            }
            return ["list": list.map(self.row), "lines": self.lines(list, byGate: true)] as [String: Any]
        }
    }

    func testDeparturesAtAStationAreTheWebs() async throws {
        let station = try stationFile()
        try await check("stationDepartures") { input in
            let nowMs = self.number(input["nowMs"]) ?? 0
            let message = try self.message(input["message"] as? [String: Any] ?? [:], nowMs: nowMs)
            let result = station.departures(stopIds: (input["stopIds"] as? [String]) ?? [], message: message, nowMs: nowMs,
                                            liveTrips: Set((input["live"] as? [String]) ?? []),
                                            inStation: Set((input["inStation"] as? [String]) ?? []))
            guard let result else { return NSNull() }
            return ["list": result.list.map(self.row), "unknown": result.unknown,
                    "lines": self.lines(result.list, byGate: false)] as [String: Any]
        }
    }

    func testMinutesWordsAreTheWebs() async throws {
        try await check("minutesText") { input in
            ((input["seconds"] as? [NSNumber]) ?? []).map { Rider.minutes($0.doubleValue) }
        }
        try await check("minutesLabel") { input in
            ((input["seconds"] as? [NSNumber]) ?? []).map { seconds -> Any in
                guard let sign = Arrivals.minutesLabel(seconds.doubleValue, stopId: "x") else { return NSNull() }
                return [sign.label, sign.soon] as [Any]
            }
        }
    }

    // MARK: Near the rider

    private func chosen(_ choice: NearChoice) -> [String: Any] {
        ["mode": choice.mode == .near ? "near" : "fallback", "ids": choice.ids,
         "places": choice.ordered.map { place -> [Any] in
             [place.ids[0], Int(place.distance.rounded()), self.orNull(place.own.map { Array($0).sorted() })]
         }]
    }

    func testStopsChosenNearTheRiderAreTheWebs() async throws {
        let near = try nearFile()
        try await check("choosePlaces") { input in
            var previous: NearChoice?
            var out: [[String: Any]] = []
            for step in (input["steps"] as? [[String: Any]]) ?? [] {
                let pos = try XCTUnwrap(self.coordinate(step["pos"]))
                let result = Arrivals.choose(near.places, at: pos, previous: previous, routes: near.routes)
                previous = result
                out.append(self.chosen(result))
            }
            return out
        }
    }

    func testMinutesOnABusAreTheWebs() async throws {
        let near = try nearFile()
        try await check("arrivalFor") { input in
            let nowMs = self.number(input["nowMs"]) ?? 0
            let pos = try XCTUnwrap(self.coordinate(input["pos"]))
            let result = Arrivals.choose(near.places, at: pos, previous: nil, routes: near.routes)
            let message = try self.message(input["message"] as? [String: Any] ?? [:], nowMs: nowMs)
            return ((input["trips"] as? [String]) ?? []).map { trip -> Any in
                guard let sign = Arrivals.arrivalFor(trip, places: result.ordered, message: message, nowMs: nowMs) else { return NSNull() }
                return [sign.label, sign.soon, self.orNull(sign.stopId), Int((sign.distance ?? 0).rounded())] as [Any]
            }
        }
    }

    func testWhichBusesGetMinutesIsTheWebs() async throws {
        try await check("pickBubbles") { input in
            let candidates = ((input["candidates"] as? [[String: Any]]) ?? []).map {
                (key: $0["key"] as? String ?? "", distance: self.number($0["distance"]) ?? 0, seconds: self.number($0["seconds"]) ?? 0)
            }
            let winners = Arrivals.pickBubbles(candidates, previous: Set((input["previous"] as? [String]) ?? []),
                                               max: Int(self.number(input["max"]) ?? 12))
            return winners.sorted()
        }
    }

    // MARK: Delay

    private func vehicle(delay: Double?) -> Vehicle {
        Vehicle(id: "d", route: "15", trip: "trip-d", longitude: -104.99, latitude: 39.74, reported: 1000, occupancy: nil,
                destination: "", guessedRoute: "", atGarage: false, delay: delay, uncertain: false)
    }

    func testDelayBandsAndWordsAreTheWebs() async throws {
        try await check("delay") { input in
            ((input["seconds"] as? [Any]) ?? []).map { value -> [Any] in
                let item = self.vehicle(delay: self.number(value))
                return [self.orNull(item.delayMinutes), self.orNull(item.delayBand?.rawValue), item.delayText?.lowercased() ?? ""]
            }
        }
        try await check("delayColours") { _ in
            func pair(_ band: DelayBand?) -> [String] {
                let hex = DelayBand.hex(band)
                return ["#" + hex.fill.lowercased(), "#" + hex.ink.lowercased()]
            }
            return ["ontime": pair(.ontime), "late": pair(.late), "early": pair(.early), "unknown": pair(nil)]
        }
    }

    // MARK: Stations

    func testStationCatchmentsAreTheOnesTheMapDraws() throws {
        let hubs = try XCTUnwrap(rules()["hubs"] as? [String: [String: Any]])
        XCTAssertEqual(Set(hubs.keys), Set(Hub.all.map(\.id)))
        for hub in Hub.all {
            let expected = try XCTUnwrap(hubs[hub.id])
            XCTAssertEqual(hub.name, expected["name"] as? String, hub.id)
            XCTAssertEqual(hub.minVehicles, (expected["minVehicles"] as? NSNumber)?.intValue, hub.id)
            XCTAssertEqual(hub.latitude, number(expected["lat"]) ?? .nan, accuracy: 1e-9, hub.id)
            XCTAssertEqual(hub.longitude, number(expected["lng"]) ?? .nan, accuracy: 1e-9, hub.id)
            let points = (expected["catchment"] as? [[NSNumber]]) ?? []
            XCTAssertEqual(hub.catchment.count, points.count, hub.id)
            for (mine, theirs) in zip(hub.catchment, points) {
                XCTAssertEqual(mine.latitude, theirs[0].doubleValue, accuracy: 1e-9, hub.id)
                XCTAssertEqual(mine.longitude, theirs[1].doubleValue, accuracy: 1e-9, hub.id)
            }
        }
    }

    func testAtTheStationIsTheWebs() async throws {
        let hubs = try XCTUnwrap(rules()["hubs"] as? [String: [String: Any]])
        try await check("atStation") { input in
            let name = input["hub"] as? String ?? ""
            let polygon = ((hubs[name]?["catchment"] as? [[NSNumber]]) ?? []).map {
                CLLocationCoordinate2D(latitude: $0[0].doubleValue, longitude: $0[1].doubleValue)
            }
            var at = false
            return ((input["steps"] as? [[String: Any]]) ?? []).map { step -> Bool in
                at = Stations.nextAtStation(previous: at, position: self.coordinate(step["pos"]),
                                            accuracy: self.number(step["accuracy"]), polygon: polygon)
                return at
            }
        }
    }

    func testStationBoxesFoldAndOpenAsTheWebs() async throws {
        try await check("boxClock") { input in
            var clock = BoxClock()
            return ((input["ops"] as? [[String: Any]]) ?? []).map { op -> [Any] in
                let now = self.number(op["now"]) ?? 0
                switch op["op"] as? String {
                case "update": clock.update("union", auto: op["auto"] as? Bool ?? false, now: now)
                case "touch": clock.touch("union", now: now)
                case "open": clock.open("union", now: now)
                case "fold": clock.fold("union")
                default: break
                }
                return [clock.isMinimized("union"), clock.isManual("union"), self.orNull(clock.nextDue(now: now))]
            }
        }
    }

    // MARK: Saved stops

    func testSavedStopsAreKeptAsTheWebKeepsThem() async throws {
        let file = try stopsFile()
        try await check("saved") { input in
            var saved = SavedStopList(text: input["initial"] as? String)
            return ((input["ops"] as? [[String: Any]]) ?? []).map { op -> [String: Any] in
                if let id = op["toggle"] as? String, let place = file.place(forStop: id) { saved.toggle(place) }
                if let id = op["remove"] as? String { saved.remove(id) }
                var stored: Any = NSNull()
                if let text = saved.text, let data = text.data(using: .utf8),
                   let parsed = try? JSONSerialization.jsonObject(with: data) { stored = parsed }
                return ["list": saved.stops.map { [$0.id, $0.name, $0.sub] }, "stored": stored]
            }
        }
    }

    // MARK: Recovery of the connection

    private let vehicleRow: [Any] = ["a", "15", "trip-a", NSNull(), -104.99, 39.74, 90, 1000, 1, "s", NSNull(), 4, "Union Station"]

    private func frame(_ step: [String: Any]) throws -> Data {
        let seq: Any = step["seq"] ?? NSNull()
        let old = step["old"] as? Bool == true
        let wire: [String: Any]
        switch step["in"] as? String ?? "" {
        case "snapshot":
            wire = ["v": 2, "kind": "snapshot", "seq": seq, "at": 5000, "vehicles": ["at": old ? 100 : 1000, "list": [vehicleRow]]]
        case "update":
            wire = ["v": 2, "kind": "update", "seq": seq, "at": 6000, "vehiclesAt": old ? 110 : 1010, "changed": [Any](), "seen": [Any]()]
        case "bad-update":
            wire = ["v": 2, "kind": "update", "seq": seq, "at": 6000, "vehiclesAt": 1, "changed": "nope"]
        case "tick":
            var tick: [String: Any] = ["v": 2, "kind": "tick", "at": 6000]
            if !(seq is NSNull) { tick["seq"] = seq }
            wire = tick
        case "junk": wire = ["hello": true]
        case "trip": wire = ["type": "trip", "tripId": "t", "stops": [Any]()]
        default: return Data("not json".utf8)
        }
        return try JSONSerialization.data(withJSONObject: wire)
    }

    func testRecoveryOfTheConnectionIsTheWebs() async throws {
        try await check("recovery") { input in
            var session = RelaySession()
            var base: Fleet?
            var waiting: [Int] = []           // the syncs whose five seconds have not run out
            var out: [[String: Any]] = []
            for step in (input["steps"] as? [[String: Any]]) ?? [] {
                var actions: [RelaySession.Action] = []
                if step["in"] as? String == "timer" {
                    if !waiting.isEmpty { actions = session.repairTimedOut(waiting.removeFirst()) }
                } else {
                    var result: Result<Frame, FeedError> = .success(.ignore)
                    do { result = .success(try await Relay.decode(self.frame(step), after: base)) } catch let error as FeedError { result = .failure(error) }
                    let outcome = try session.receive(result, now: 1030)
                    if let fleet = outcome.draw { base = fleet }
                    if session.seq == nil { base = nil }
                    actions = outcome.actions
                }
                var sent: [String] = []
                var alive = 0
                var reconnect = false
                for action in actions {
                    switch action {
                    case .ack(let seq): sent.append("ack \(seq)")
                    case .sync(let seq):
                        sent.append("sync \(seq.map { String($0) } ?? "null")")
                        waiting.append(session.syncCount)
                    case .alive: alive += 1
                    case .reconnect: reconnect = true
                    }
                    if reconnect { break }
                }
                var made: [String: Any] = [:]
                if !sent.isEmpty { made["sent"] = sent }
                if alive > 0 { made["alive"] = alive }
                if reconnect { made["reconnect"] = true }
                if step["checkHeld"] as? Bool == true { made["held"] = session.held }
                out.append(made)
                if reconnect {
                    session = RelaySession()
                    base = nil
                    waiting = []
                }
            }
            return out
        }
    }

    // A badge from an example: its true point and its box as offsets from it, the pointer's box if it has one.
    private func slideItem(_ value: [String: Any]) -> BadgeSlide.Item {
        func tip(_ box: Any?) -> BadgeSlide.Box? {
            guard let box = box as? [String: Any] else { return nil }
            return BadgeSlide.Box(left: number(box["left"]) ?? 0, right: number(box["right"]) ?? 0,
                                  top: number(box["top"]) ?? 0, bottom: number(box["bottom"]) ?? 0)
        }
        return BadgeSlide.Item(key: value["key"] as? String ?? "", x: number(value["x"]) ?? 0, y: number(value["y"]) ?? 0,
                               left: number(value["left"]) ?? 0, right: number(value["right"]) ?? 0,
                               top: number(value["top"]) ?? 0, bottom: number(value["bottom"]) ?? 0,
                               fixed: value["fixed"] as? Bool ?? false, seconds: number(value["seconds"]) ?? 0,
                               tip: tip(value["tip"]))
    }

    func testBadgeSlideIsTheWebs() async throws {
        try await check("badgeSlide") { input in
            var axes: [String: Int] = [:]
            var out: [[[Any]]] = []
            for step in (input["steps"] as? [[String: Any]]) ?? [] {
                let items = ((step["items"] as? [[String: Any]]) ?? []).map { self.slideItem($0) }
                let result = BadgeSlide.slide(items, cap: self.number(step["cap"]) ?? BadgeSlide.capPx, axes: axes)
                axes = result.axes
                out.append(result.offsets.sorted { $0.key < $1.key }.map { [$0.key, $0.value.dx, $0.value.dy] as [Any] })
            }
            return out
        }
    }

    func testStackOrderIsTheWebs() async throws {
        try await check("stackOrder") { input in
            let items = ((input["items"] as? [[String: Any]]) ?? []).map { self.slideItem($0) }
            let slid = BadgeSlide.slide(items)
            return BadgeSlide.stackOrder(items, offsets: slid.offsets).sorted { $0.key < $1.key }.map { [$0.key, $0.value] as [Any] }
        }
    }

    // MARK: The station strip

    func testFoldedStationsShareALine() {
        func section(_ index: Int, folded: Bool) -> StripSection {
            StripSection(hub: Hub.all[index], vehicles: [], departures: nil, folded: folded, foldedByOther: false, open: !folded)
        }
        func ids(_ sections: [StripSection]) -> [[String]] { StripLine.lines(sections).map { $0.sections.map(\.id) } }
        XCTAssertEqual(ids([section(0, folded: true), section(1, folded: true)]), [["union", "civic"]])
        XCTAssertEqual(ids([section(0, folded: false), section(1, folded: true), section(2, folded: true)]), [["union"], ["civic", "decatur"]])
        XCTAssertEqual(ids([section(0, folded: true), section(1, folded: false), section(2, folded: true)]), [["union"], ["civic"], ["decatur"]])
        XCTAssertEqual(ids([]), [])
    }

    func testStationSignsOnTheMap() {
        XCTAssertEqual(Hub.all.map(\.mapLabel), ["Union", "Civic", "Decatur"])
    }
}
