import XCTest
@testable import RTDLiveMap

final class RelayTests: XCTestCase {
    private func data(_ key: String) throws -> Data {
        let url = try XCTUnwrap(Bundle(for: RelayTests.self).url(forResource: "fleet-v2", withExtension: "json"))
        let sample = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(contentsOf: url)) as? [String: Any])
        return try JSONSerialization.data(withJSONObject: XCTUnwrap(sample[key]))
    }

    private func read(_ key: String, after previous: Fleet? = nil) async throws -> Fleet {
        guard case .fleet(let result) = try await Relay.decode(data(key), after: previous)
        else { throw FeedError.invalid }
        return result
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

    func testGapsIncludingHeartbeatRequireResync() async throws {
        let base = try await read("snapshot")
        let current = try await read("complete")
        let cases: [(String, Fleet?)] = [("update", nil), ("skip", base), ("tick", base), ("update", current)]
        for (key, previous) in cases {
            do {
                _ = try await Relay.decode(data(key), after: previous)
                XCTFail("Accepted a missing or wrong base")
            } catch FeedError.gap {}
        }
        guard case .tick = try await Relay.decode(data("tick"), after: current)
        else { return XCTFail("Heartbeat should match the recovered state") }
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
        } catch FeedError.invalid {}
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
        XCTAssertEqual(stops.map(\.stop), ["Broadway", "Lincoln"])
        XCTAssertEqual(stops.map(\.predicted), [true, false])
        XCTAssertEqual(stops.map(\.time), [1798586960, 1798587080])
    }
}
