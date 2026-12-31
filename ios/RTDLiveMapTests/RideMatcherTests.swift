import XCTest
#if canImport(RTDLiveMap)
@testable import RTDLiveMap
#else
@testable import RidesCore
#endif

final class RideMatcherTests: XCTestCase {
    let origin = GeoPoint(latitude: 39.7403, longitude: -105.0100)
    let step: TimeInterval = 10

    // Metres east of the origin.
    private func east(_ meters: Double, north: Double = 0) -> GeoPoint {
        GeoPoint(latitude: origin.latitude + north / 110_540,
                 longitude: origin.longitude + meters / (111_320 * cos(origin.latitude * .pi / 180)))
    }

    // The phone travels east at 8 m/s for `count` samples. `vehicles` maps an id to (metres ahead of the phone,
    // metres north, how old its own report is) over time.
    private func ride(count: Int = 12, accuracy: Double = 20,
                      vehicles: [String: (ahead: (Int) -> Double?, north: Double, age: TimeInterval)]) -> (samples: [RideSample], now: TimeInterval) {
        var samples = [RideSample]()
        for index in 0..<count {
            let time = 1_000.0 + Double(index) * step
            let meters = 8 * Double(index) * step
            var nearby = [String: RideSample.Nearby]()
            for (id, spec) in vehicles {
                guard let ahead = spec.ahead(index) else { continue }
                nearby[id] = RideSample.Nearby(point: east(meters + ahead, north: spec.north), reported: time - spec.age)
            }
            samples.append(RideSample(time: time, rider: east(meters), accuracy: accuracy, nearby: nearby))
        }
        return (samples, 1_000.0 + Double(count - 1) * step)
    }

    func testPhoneRidingAlongWithOneVehicleSuggestsIt() {
        let r = ride(vehicles: ["6142": ({ _ in 5 }, 3, 6)])
        guard case .suggest(let id, let since) = RideMatcher.evaluate(r.samples, now: r.now) else { return XCTFail("expected a suggestion") }
        XCTAssertEqual(id, "6142")
        XCTAssertEqual(since, 1_000)
    }

    func testDriveByIsNotARide() {
        // The bus passes the phone: close for two samples only.
        let r = ride(vehicles: ["6142": ({ $0 < 5 ? 400 - Double($0) * 90 : -200 }, 3, 6)])
        XCTAssertEqual(RideMatcher.evaluate(r.samples, now: r.now), .none(.noVehicleClose))
    }

    func testTwoBusesCloseTogetherIsAmbiguousAndSuggestsNothing() {
        let r = ride(vehicles: ["6142": ({ _ in 5 }, 3, 6), "6143": ({ _ in -12 }, 3, 9)])
        guard case .ambiguous(let ids) = RideMatcher.evaluate(r.samples, now: r.now) else { return XCTFail("expected ambiguity") }
        XCTAssertEqual(Set(ids), ["6142", "6143"])
    }

    func testAClearlyCloserBusBeatsAFartherOne() {
        let r = ride(vehicles: ["6142": ({ _ in 4 }, 2, 6), "6143": ({ _ in 40 }, 25, 9)])
        guard case .suggest(let id, _) = RideMatcher.evaluate(r.samples, now: r.now) else { return XCTFail("expected a suggestion") }
        XCTAssertEqual(id, "6142")
    }

    func testOldVehicleReportsProveNothing() {
        let r = ride(vehicles: ["6142": ({ _ in 5 }, 3, 300)])
        XCTAssertEqual(RideMatcher.evaluate(r.samples, now: r.now), .none(.oldVehicleReports))
        // A report with no time at all is the same.
        let undated = r.samples.map { sample -> RideSample in
            var copy = sample
            copy.nearby = copy.nearby.mapValues { RideSample.Nearby(point: $0.point, reported: nil) }
            return copy
        }
        XCTAssertEqual(RideMatcher.evaluate(undated, now: r.now), .none(.oldVehicleReports))
    }

    func testStandingBesideAParkedBusIsNotARide() {
        var samples = [RideSample]()
        for index in 0..<12 {
            let time = 1_000.0 + Double(index) * step
            samples.append(RideSample(time: time, rider: origin, accuracy: 15,
                                      nearby: ["6142": RideSample.Nearby(point: east(5), reported: time - 4)]))
        }
        XCTAssertEqual(RideMatcher.evaluate(samples, now: 1_110), .none(.notMoving))
    }

    func testVaguePhonePositionsAndShortRunsDoNotCount() {
        let vague = ride(accuracy: 500, vehicles: ["6142": ({ _ in 5 }, 3, 6)])
        XCTAssertEqual(RideMatcher.evaluate(vague.samples, now: vague.now), .none(.tooFewSamples))
        let brief = ride(count: 4, vehicles: ["6142": ({ _ in 5 }, 3, 6)])
        XCTAssertEqual(RideMatcher.evaluate(brief.samples, now: brief.now), .none(.tooFewSamples))
    }
}
