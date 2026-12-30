import XCTest
@testable import RTDLiveMap

final class RelayTests: XCTestCase {
    private func data(_ key: String) throws -> Data {
        let url = try XCTUnwrap(Bundle(for: RelayTests.self).url(forResource: "fleet-v2", withExtension: "json"))
        let sample = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        return try JSONSerialization.data(withJSONObject: XCTUnwrap(sample[key]))
    }

    private func read(_ key: String, after previous: Fleet? = nil) async throws -> Fleet {
        let frame = try await Relay.decode(data(key), after: previous)
        switch frame {
        case .snapshot(let result), .update(let result): return result
        default: throw FeedError.invalid
        }
    }

    func testPatchMatchesFullFleetAndPreservesRoutes() async throws {
        let base = try await read("snapshot")
        let patched = try await read("update", after: base)
        let full = try await read("complete", after: base)
        XCTAssertEqual(patched, full)
        XCTAssertEqual(patched.sequence, 421)
        let bus = try XCTUnwrap(patched.vehicles["6142"])
        XCTAssertEqual(bus.longitude, -104.98739, accuracy: 0.000001)
        XCTAssertEqual(bus.latitude, 39.73981, accuracy: 0.000001)
        XCTAssertEqual(bus.reported, 1798586907)
        XCTAssertEqual(bus.trip, "trip-a")
        XCTAssertEqual(bus.delayText, "4 min late")
        XCTAssertEqual(patched.route("15").name, "East Colfax Avenue")
        XCTAssertTrue(patched.route("A").isRail)
        XCTAssertEqual(patched.vehicles["4001"]?.reported, 1798586904)
        XCTAssertNil(patched.vehicles["6304"])
        XCTAssertNotNil(patched.vehicles["6110"])
        XCTAssertEqual(base.vehicles["6304"]?.isGuess, true)
        XCTAssertNil(base.vehicles["6304"]?.age(at: base.sourceTime))
        let cleared = try await read("skip", after: patched)
        XCTAssertNil(cleared.vehicles["6142"]?.tripToRequest)
        XCTAssertEqual(cleared.vehicles["6142"]?.route, "")
    }

    // The web's badge says the route's id: "FMR" for the Free MetroRide. The relay's short name is "MetroRide".
    func testBadgeLabelIsTheRouteIdAndTheSearchStillKnowsTheShortName() async throws {
        var message = try XCTUnwrap(JSONSerialization.jsonObject(with: data("snapshot")) as? [String: Any])
        var table = try XCTUnwrap(message["routes"] as? [String: Any])
        var rows = try XCTUnwrap(table["rows"] as? [[Any]])
        rows.append(["FMR", "MetroRide", "Free MetroRide", 3, "bus", "", NSNull()])
        rows.append(["METRORIDE", "MetroRide", "Free MetroRide", 3, "bus", "alias", "FMR"])
        table["rows"] = rows
        message["routes"] = table
        let frame = try await Relay.decode(JSONSerialization.data(withJSONObject: message), after: nil)
        guard case .snapshot(let fleet) = frame else { return XCTFail("not a snapshot") }
        XCTAssertEqual(fleet.route("FMR").label, "FMR")
        XCTAssertEqual(fleet.route("FMR").shortName, "MetroRide")
        XCTAssertEqual(fleet.route("FMR").name, "Free MetroRide")
        let catalog = RouteCatalog.build(routes: fleet.routes, vehicles: [])
        XCTAssertEqual(catalog.groups.first { $0.id == "FMR" }?.label, "FMR")
        XCTAssertTrue(catalog.groups.first { $0.id == "FMR" }?.keys.contains(Words.norm("MetroRide")) ?? false)
    }

    func testGapsIncludingHeartbeatRequireResync() async throws {
        let base = try await read("snapshot")
        let current = try await read("complete")
        let cases: [(String, Fleet?)] = [("update", nil), ("skip", base), ("update", current)]
        for (key, previous) in cases {
            do {
                _ = try await Relay.decode(data(key), after: previous)
                XCTFail("Accepted a missing or wrong base")
            } catch FeedError.gap {}
        }
        // A heartbeat carries the relay's revision; deciding whether it matches belongs to RelaySession.
        guard case .tick(let number) = try await Relay.decode(data("tick"), after: current)
        else { return XCTFail("Heartbeat should be read") }
        XCTAssertEqual(number, current.sequence)
        guard case .tick(let other) = try await Relay.decode(data("tick"), after: base)
        else { return XCTFail("Heartbeat should be read") }
        XCTAssertNotEqual(other, base.sequence)
        let recovered = try await read("skip", after: current)
        XCTAssertEqual(recovered.sequence, 422)
    }

    func testOldSourceIsNotRefreshedByAPollAndTheVehicleHasItsOwnAge() async throws {
        let fleet = try await read("snapshot")
        let time = fleet.sourceTime
        XCTAssertTrue(fleet.current(at: time + 10))
        XCTAssertTrue(try XCTUnwrap(fleet.vehicles["4001"]).needsCaution(at: time + 10))
        XCTAssertFalse(try XCTUnwrap(fleet.vehicles["6142"]).needsCaution(at: time + 10))
        XCTAssertFalse(fleet.current(at: time + 181))
        XCTAssertTrue(fleet.usable(at: time + 599))
        XCTAssertFalse(fleet.usable(at: time + 601))
        XCTAssertFalse(fleet.usable(at: time - 120))
        let next = try await read("complete")
        XCTAssertFalse(fleet.canReplace(next))
        XCTAssertTrue(next.canReplace(fleet))
        let reset = Fleet(sequence: 1, sourceTime: time + 30, vehicles: [:], routes: [:])
        XCTAssertTrue(reset.canReplace(next))
        let restored = try JSONDecoder().decode(Fleet.self, from: JSONEncoder().encode(fleet))
        XCTAssertEqual(restored, fleet)
    }

    func testRejectsMalformedPatchWithoutMutatingBase() async throws {
        let base = try await read("snapshot")
        let bad = #"{"v":2,"kind":"update","at":1,"seq":421,"vehiclesAt":1,"gone":["6142"],"changed":[["bad"]]}"#
        do {
            _ = try await Relay.decode(Data(bad.utf8), after: base)
            XCTFail("Accepted a partial update")
        } catch FeedError.malformed(snapshot: false) {}
        XCTAssertNotNil(base.vehicles["6142"])
        let wrong = #"{"v":3,"kind":"tick","at":1,"seq":420}"#
        do {
            _ = try await Relay.decode(Data(wrong.utf8), after: base)
            XCTFail("Unsupported schema")
        } catch FeedError.wrongVersion {}
    }

    func testGzipPlainAndBrokenFrames() throws {
        // gzip of the two bytes "{}"
        let compressed = try XCTUnwrap(Data(base64Encoded: "H4sIAAAAAAAAA6uuBQBDv6ajAgAAAA=="))
        let plain = Data("{}".utf8)
        XCTAssertEqual(try Relay.unpack(compressed), plain)
        XCTAssertEqual(try Relay.unpack(plain), plain)
        XCTAssertThrowsError(try Relay.unpack(Data(compressed.dropLast(4))))
        XCTAssertThrowsError(try Relay.unpack(Data(repeating: 0, count: Relay.limit + 1)))
    }

    func testTripTimesAndOrder() async throws {
        guard case let .trip(trip, result) = try await Relay.decode(data("trip"), after: nil)
        else { return XCTFail("Missing trip") }
        XCTAssertEqual(trip, "trip-a")
        let stops = try XCTUnwrap(result)
        XCTAssertEqual(stops.map(\.stop), ["Broadway", "Lincoln", "Marion"])
        XCTAssertEqual(stops.map(\.predicted), [true, false, false])
        XCTAssertEqual(stops.map(\.time), [1798586960, 1798587080, nil])
        // Position and id, as tripStopsFrom gives them. A stop with neither keeps its place in the order.
        XCTAssertEqual(stops.map(\.stopId), ["100", "101", ""])
        XCTAssertEqual(stops[0].latitude, 39.7401)
        XCTAssertEqual(stops[0].longitude, -104.9877)
        XCTAssertEqual(stops[1].latitude, 39.7402)
        XCTAssertNil(stops[2].latitude)
        XCTAssertNil(stops[2].longitude)
        XCTAssertEqual(stops.upcoming(at: 1798586900).map(\.stop), ["Broadway", "Lincoln"])
        XCTAssertEqual(stops.path.count, 2)
    }

    func testDirectionComesFromTheServiceDirectionColumn() async throws {
        let base = try await read("snapshot")
        XCTAssertEqual(base.vehicles["6142"]?.directionName, "Eastbound")
        XCTAssertEqual(base.vehicles["6304"]?.directionName, "Unknown")
        XCTAssertNil(base.vehicles["6304"]?.serviceDirection)
        // The update row for 6142 names the direction again; the patch keeps it.
        let patched = try await read("update", after: base)
        XCTAssertEqual(patched.vehicles["6142"]?.serviceDirection, .east)
        XCTAssertEqual(patched.vehicles["6110"]?.serviceDirection, .east)
    }

    // A twelve-column row carries everything after column 12 from the last row; a longer row states it,
    // and null clears (public/relay.mjs).
    func testDirectionAndFreeRideEndCarryAndClear() async throws {
        let first = #"{"v":2,"kind":"snapshot","seq":1,"at":1000,"vehicles":{"at":100,"list":["#
            + #"["6301","FREE","t1",null,-104.99,39.75,0,100,1,"",null,null,"Union Station","Westbound",null,null,null,null,false,null,"union",null,false]]}}"#
        let base = try await decodeFleet(first, after: nil)
        XCTAssertEqual(base.vehicles["6301"]?.directionName, "Westbound")
        XCTAssertEqual(base.vehicles["6301"]?.freeRideTarget, "union")
        let short = #"{"v":2,"kind":"update","seq":2,"at":2000,"vehiclesAt":110,"changed":["#
            + #"["6301",null,null,null,10,10,0,0,1,"",null,null]]}"#
        let carried = try await decodeFleet(short, after: base)
        XCTAssertEqual(carried.vehicles["6301"]?.directionName, "Westbound")
        XCTAssertEqual(carried.vehicles["6301"]?.freeRideTarget, "union")
        let cleared = #"{"v":2,"kind":"update","seq":3,"at":3000,"vehiclesAt":120,"changed":["#
            + #"["6301",null,null,null,10,10,0,0,1,"",null,null,"Civic Center","Eastbound",null,null,null,null,false,null,null,null,false]]}"#
        let next = try await decodeFleet(cleared, after: carried)
        XCTAssertEqual(next.vehicles["6301"]?.directionName, "Eastbound")
        XCTAssertEqual(next.vehicles["6301"]?.freeRideTarget, "")
    }

    private func decodeFleet(_ text: String, after previous: Fleet?) async throws -> Fleet {
        switch try await Relay.decode(Data(text.utf8), after: previous) {
        case .snapshot(let result), .update(let result): return result
        default: throw FeedError.invalid
        }
    }
}
