import XCTest
#if canImport(RTDLiveMap)
@testable import RTDLiveMap
#else
@testable import RidesCore
#endif

final class StopInferenceTests: XCTestCase {
    private func stop(_ id: Int, _ name: String, lat: Double, lon: Double, time: TimeInterval? = 100, predicted: Bool = true) -> Arrival {
        Arrival(id: id, stop: name, time: time, predicted: predicted, stopId: "S\(id)", latitude: lat, longitude: lon)
    }

    func testOneClearlyNearestStopIsInferredAndLabelled() throws {
        let rows = [stop(1, "Colfax & Speer", lat: 39.7403, lon: -104.9900), stop(2, "Colfax & Grant", lat: 39.7403, lon: -104.9800)]
        let found = try XCTUnwrap(StopInference.nearest(to: GeoPoint(latitude: 39.7404, longitude: -104.9901), among: rows))
        XCTAssertEqual(found.name, "Colfax & Speer")
        XCTAssertEqual(found.id, "S1")
        XCTAssertTrue(found.inferred)
    }

    func testTwoStopsEquallyNearIsLeftUnresolved() {
        let rows = [stop(1, "Colfax & Speer", lat: 39.7403, lon: -104.99000), stop(2, "Speer & Colfax", lat: 39.7403, lon: -104.98960)]
        XCTAssertNil(StopInference.nearest(to: GeoPoint(latitude: 39.7403, longitude: -104.98980), among: rows))
    }

    func testFarFromEveryStopIsUnresolved() {
        let rows = [stop(1, "Colfax & Speer", lat: 39.7403, lon: -104.9900)]
        XCTAssertNil(StopInference.nearest(to: GeoPoint(latitude: 39.7500, longitude: -104.9900), among: rows))
        XCTAssertNil(StopInference.nearest(to: GeoPoint(latitude: 39.7403, longitude: -104.9900), among: []))
    }

    func testRecordingFromTheCardKeepsWhatIsKnownAndOnlyThat() {
        let vehicle = Vehicle(id: "6142", route: "15", trip: "T9", longitude: -104.9901, latitude: 39.7404, reported: 990,
                              occupancy: nil, destination: "East Colfax", guessedRoute: "", atGarage: false, delay: 120,
                              uncertain: false, directionName: "Eastbound", freeRideTarget: "")
        let route = Route(label: "15", name: "East Colfax Avenue", isRail: false, colorKey: "15")
        var row = stop(1, "Colfax & Speer", lat: 39.7403, lon: -104.9900, time: 1_300)
        row.scheduled = 1_180
        let ride = RideRecording.make(vehicle: vehicle, route: route, rows: [row], now: Date(timeIntervalSince1970: 1_000))
        XCTAssertEqual(ride.vehicle, "6142")
        XCTAssertEqual(ride.origin, .tapped)
        XCTAssertEqual(ride.boardingStop?.name, "Colfax & Speer")
        XCTAssertEqual(ride.boardingStop?.inferred, true)
        XCTAssertNil(ride.leavingStop)
        XCTAssertEqual(ride.scheduledAt, Date(timeIntervalSince1970: 1_180))
        XCTAssertEqual(ride.predictedAt, Date(timeIntervalSince1970: 1_300))
        // With no stop list at all the stop stays unresolved but the place is kept.
        let bare = RideRecording.make(vehicle: vehicle, route: route, rows: nil, now: Date(timeIntervalSince1970: 1_000))
        XCTAssertNil(bare.boardingStop)
        XCTAssertNotNil(bare.place)
        XCTAssertFalse(bare.resolved)
    }

    func testAGuessedRouteIsRecordedAsAGuess() {
        let vehicle = Vehicle(id: "6312", route: "", trip: "", longitude: -104.99, latitude: 39.74, reported: 990, occupancy: nil,
                              destination: "Aurora", guessedRoute: "20", atGarage: false, delay: nil, uncertain: false)
        let ride = RideRecording.make(vehicle: vehicle, route: Route(label: "20", name: "", isRail: false, colorKey: "20"),
                                      rows: nil, now: Date(timeIntervalSince1970: 1_000))
        XCTAssertTrue(ride.routeGuessed)
        XCTAssertFalse(ride.resolved)
    }
}

final class RideActivityFeedTests: XCTestCase {
    let now: TimeInterval = 10_000

    private func vehicle(seen: TimeInterval = 10, uncertain: Bool = false) -> Vehicle {
        Vehicle(id: "6142", route: "15", trip: "T9", longitude: -104.99, latitude: 39.74, reported: now - seen, occupancy: nil,
                destination: "East Colfax", guessedRoute: "", atGarage: false, delay: 600, uncertain: uncertain)
    }

    private func rows() -> [Arrival] {
        [Arrival(id: 1, stop: "Passed", time: now - 300, predicted: true),
         Arrival(id: 2, stop: "Colfax & Speer", time: now + 600, predicted: true, scheduled: now),
         Arrival(id: 3, stop: "Colfax & Grant", time: now + 900, predicted: false, scheduled: now + 900)]
    }

    func testFollowingAVehicleShowsItsNextStopWithBothTimes() {
        let state = RideActivityFeed.state(vehicle: vehicle(), rows: rows(), stopSequence: nil, tripReceived: now - 5, now: now)
        XCTAssertEqual(state.basis, .live)
        XCTAssertEqual(state.nextStop, "Colfax & Speer")
        XCTAssertEqual(state.predicted, Date(timeIntervalSince1970: now + 600))
        XCTAssertEqual(state.scheduled, Date(timeIntervalSince1970: now))
        // Its data is only as new as the older of the vehicle's report and the trip answer.
        XCTAssertEqual(state.reportedAt, Date(timeIntervalSince1970: now - 10))
    }

    func testChosenStopAndScheduleOnlyRows() {
        let chosen = RideActivityFeed.state(vehicle: vehicle(), rows: rows(), stopSequence: 3, tripReceived: now, now: now)
        XCTAssertEqual(chosen.basis, .scheduleOnly)
        XCTAssertNil(chosen.predicted)
        XCTAssertNil(chosen.nextStop)
    }

    func testMissingOrUndatedDataIsNeverLive() {
        XCTAssertEqual(RideActivityFeed.state(vehicle: nil, rows: rows(), stopSequence: nil, tripReceived: now, now: now).basis, .unavailable)
        XCTAssertEqual(RideActivityFeed.state(vehicle: vehicle(), rows: nil, stopSequence: nil, tripReceived: nil, now: now).basis, .unavailable)
        let undated = RideActivityFeed.state(vehicle: vehicle(uncertain: true), rows: rows(), stopSequence: nil, tripReceived: now, now: now)
        XCTAssertNil(undated.reportedAt)
        XCTAssertFalse(RideActivityDisplay.make(undated, isStale: false, now: Date(timeIntervalSince1970: now)).current)
        let old = RideActivityFeed.state(vehicle: vehicle(seen: 400), rows: rows(), stopSequence: nil, tripReceived: now, now: now)
        XCTAssertFalse(RideActivityDisplay.make(old, isStale: false, now: Date(timeIntervalSince1970: now)).current)
    }

    func testEndingWhenArrivedOrWhenTheVehicleIsLongGone() {
        XCTAssertNil(RideActivityFeed.finished(vehicle: vehicle(), fleetKnown: true, missingSince: nil, rows: rows(), stopSequence: 2, now: now))
        XCTAssertEqual(RideActivityFeed.finished(vehicle: vehicle(), fleetKnown: true, missingSince: nil, rows: rows(), stopSequence: 1, now: now), .arrived)
        XCTAssertNil(RideActivityFeed.finished(vehicle: nil, fleetKnown: true, missingSince: now - 100, rows: nil, stopSequence: nil, now: now))
        XCTAssertEqual(RideActivityFeed.finished(vehicle: nil, fleetKnown: true, missingSince: now - 700, rows: nil, stopSequence: nil, now: now), .vehicleGone)
        // No fleet yet is not the same as a vanished vehicle.
        XCTAssertNil(RideActivityFeed.finished(vehicle: nil, fleetKnown: false, missingSince: now - 700, rows: nil, stopSequence: nil, now: now))
    }
}

final class CardFeedTests: XCTestCase {
    private func json(at: Double, feed: Double?, stops: String) -> Data {
        Data("{\"kind\":\"stops\",\"at\":\(at),\"feed\":\(feed.map { String($0) } ?? "null"),\"stops\":\(stops)}".utf8)
    }

    func testDecodesTimesAndSkippedTrips() throws {
        let data = json(at: 5_000_000, feed: 4_990, stops: "{\"S6\":{\"times\":[[\"T1\",5100,\"15\"],[\"T2\",5400,\"15\"]],\"skipped\":[\"T0\"]},\"S7\":{}}")
        let answer = try XCTUnwrap(CardFeed.decode(data))
        XCTAssertEqual(answer.at, 5_000)
        let seen = CardFeed.observation(stopKey: "id:S6", stopIds: ["S6", "S7"], answer: answer)
        XCTAssertEqual(seen.departures.map(\.tripId), ["T1", "T2", "T0"])
        XCTAssertEqual(seen.departures.last?.canceled, true)
        XCTAssertEqual(seen.departures.first?.predicted, Date(timeIntervalSince1970: 5_100))
        // RTD's own feed time is older than the relay's answer: the observation is as old as the feed.
        XCTAssertEqual(seen.observedAt, Date(timeIntervalSince1970: 4_990))
    }

    func testProblemsAndOtherMessagesAreIgnored() {
        XCTAssertNil(CardFeed.decode(Data("{\"kind\":\"stops\",\"problem\":\"x\",\"at\":1,\"stops\":{}}".utf8)))
        XCTAssertNil(CardFeed.decode(Data("{\"kind\":\"tick\",\"at\":1}".utf8)))
        XCTAssertNil(CardFeed.decode(Data("not json".utf8)))
    }

    func testAnOldRtdFeedMakesTheObservationStale() throws {
        let answer = try XCTUnwrap(CardFeed.decode(json(at: 5_000_000, feed: 4_000, stops: "{\"S6\":{\"times\":[[\"T1\",5100,\"15\"]]}}")))
        let seen = CardFeed.observation(stopKey: "id:S6", stopIds: ["S6"], answer: answer)
        XCTAssertFalse(seen.isFresh(at: Date(timeIntervalSince1970: 5_000)))
    }
}

final class TripCheckTests: XCTestCase {
    // Wednesday 2026-12-16, 8:05 AM Denver: a weekday, ordinary service.
    let now = Denver.date(on: Denver.date(fromKey: "2026-12-16")!, minuteOfDay: 8 * 60 + 5)
    let usual = 8 * 60 + 12

    private func trip(days: Int = 5, route: String = "15") -> LearnedTrip {
        LearnedTrip(route: route, routeLabel: route, colorKey: route, direction: "Eastbound", destination: "East Colfax",
                    stopKey: "id:S6", stopName: "Colfax & Speer", stopId: "S6", stopPoint: nil, serviceDay: .weekday,
                    minuteOfDay: usual, days: days, score: 4, lastRide: now.addingTimeInterval(-86_400), recentDays: 4)
    }

    private func observation(late minutes: Double, at: Date? = nil) -> StopObservation {
        let expected = Denver.date(on: now, minuteOfDay: usual)
        return StopObservation(stopKey: "id:S6", departures: [
            TripDeparture(tripId: "T9", route: "15", scheduled: expected, predicted: expected.addingTimeInterval(minutes * 60), canceled: false)
        ], observedAt: at ?? now.addingTimeInterval(-20))
    }

    func testALateBusIsSentOnceAndRemembered() async {
        var plan = AlertPlan()
        plan.settings.notifications = true
        plan.trips = [trip()]
        let first = await TripCheck.run(plan, now: now) { _ in self.observation(late: 9) }
        XCTAssertEqual(first.outcome.messages.count, 1)
        XCTAssertEqual(first.outcome.matches.first?.departure.tripId, "T9")
        XCTAssertEqual(first.plan.tracked[trip().id], "T9")
        let again = await TripCheck.run(first.plan, now: now.addingTimeInterval(60)) { _ in self.observation(late: 9) }
        XCTAssertTrue(again.outcome.messages.isEmpty)
    }

    func testDismissedBlockedBoardedAndSingleRideTripsAreNeverAsked() async {
        var plan = AlertPlan()
        plan.settings.notifications = true
        let t = trip()
        plan.trips = [t, trip(days: 1, route: "20")]
        plan.dismissed = [DismissedTrip(key: t.tripKey, minuteOfDay: usual, day: Denver.key(now))]
        var asked = 0
        let result = await TripCheck.run(plan, now: now) { _ in asked += 1; return self.observation(late: 9) }
        XCTAssertEqual(asked, 0)
        XCTAssertTrue(result.outcome.messages.isEmpty)
        // "Not today" on another day does not silence today.
        plan.dismissed = [DismissedTrip(key: t.tripKey, minuteOfDay: usual, day: "2026-12-15")]
        plan.trips = [t]
        let today = await TripCheck.run(plan, now: now) { _ in asked += 1; return self.observation(late: 9) }
        XCTAssertEqual(asked, 1)
        XCTAssertEqual(today.outcome.messages.count, 1)
        plan.dismissed = []
        plan.blocked = [BlockedTrip(key: t.tripKey, minuteOfDay: usual + 10)]
        let blocked = await TripCheck.run(plan, now: now) { _ in asked += 1; return self.observation(late: 9) }
        XCTAssertEqual(asked, 1)
        XCTAssertTrue(blocked.outcome.messages.isEmpty)
    }

    func testOldFeedDataSendsNothingAndTheNewDayStartsClean() async {
        var plan = AlertPlan()
        plan.settings.notifications = true
        plan.trips = [trip()]
        plan.sentDay = "2026-12-15"
        plan.sent = ["delay|2026-12-15|T1|1"]
        let old = await TripCheck.run(plan, now: now) { _ in self.observation(late: 9, at: self.now.addingTimeInterval(-600)) }
        XCTAssertTrue(old.outcome.messages.isEmpty)
        XCTAssertTrue(old.outcome.matches.isEmpty)
        XCTAssertEqual(old.plan.sentDay, "2026-12-16")
        XCTAssertTrue(old.plan.sent.isEmpty)
    }

    func testAutomaticActivitiesGetTheMatchEvenWithNotificationsOff() async {
        var plan = AlertPlan()
        plan.settings.automaticActivities = true
        plan.trips = [trip()]
        let result = await TripCheck.run(plan, now: now) { _ in self.observation(late: 2) }
        XCTAssertTrue(result.outcome.messages.isEmpty)
        XCTAssertEqual(result.outcome.matches.count, 1)
    }

    func testWeekendTripsAreNotCheckedOnAWeekday() async {
        var plan = AlertPlan()
        plan.settings.notifications = true
        var saturday = trip()
        saturday.serviceDay = .saturday
        plan.trips = [saturday]
        var asked = 0
        _ = await TripCheck.run(plan, now: now) { _ in asked += 1; return nil }
        XCTAssertEqual(asked, 0)
    }

    func testRideLinkForALearnedTripCarriesTheStop() throws {
        let url = try XCTUnwrap(RideLink.url(vehicle: "", trip: "", stopSequence: nil, place: "id:S6"))
        XCTAssertEqual(RideLink.parse(url)?.place, "id:S6")
        XCTAssertEqual(RideLink.parse(url)?.vehicle, "")
    }
}
