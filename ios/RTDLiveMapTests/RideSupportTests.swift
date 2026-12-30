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

    private func state(vehicle: Vehicle?, rows: [Arrival]?, picked: Int? = nil, received: TimeInterval? = nil) -> RideActivityState {
        RideActivityFeed.state(vehicle: vehicle, rows: rows, picked: picked, locked: nil, rider: nil, onBus: false,
                               tripReceived: received ?? now, now: now)
    }

    func testFollowingWithNoStopPickedCountsDownToTheNextStopAndSaysSo() {
        let result = state(vehicle: vehicle(), rows: rows(), received: now - 5)
        XCTAssertEqual(result.basis, .live)
        XCTAssertEqual(result.stopName, "Colfax & Speer")
        XCTAssertEqual(result.role, .next)
        XCTAssertEqual(result.stopsAway, 1)
        XCTAssertEqual(result.predicted, Date(timeIntervalSince1970: now + 600))
        XCTAssertEqual(result.scheduled, Date(timeIntervalSince1970: now))
        // Its data is only as new as the older of the vehicle's report and the trip answer.
        XCTAssertEqual(result.reportedAt, Date(timeIntervalSince1970: now - 10))
    }

    func testChosenStopAndScheduleOnlyRows() {
        let chosen = state(vehicle: vehicle(), rows: rows(), picked: 3)
        XCTAssertEqual(chosen.basis, .scheduleOnly)
        XCTAssertNil(chosen.predicted)
        XCTAssertEqual(chosen.stopName, "Colfax & Grant")
        XCTAssertEqual(chosen.role, .picked)
        XCTAssertEqual(chosen.stopsAway, 2)
    }

    func testMissingOrUndatedDataIsNeverLive() {
        XCTAssertEqual(state(vehicle: nil, rows: rows()).basis, .unavailable)
        XCTAssertEqual(RideActivityFeed.state(vehicle: vehicle(), rows: nil, picked: nil, locked: nil, rider: nil, onBus: false,
                                              tripReceived: nil, now: now).basis, .unavailable)
        let undated = state(vehicle: vehicle(uncertain: true), rows: rows())
        XCTAssertNil(undated.reportedAt)
        XCTAssertFalse(RideActivityDisplay.make(undated, isStale: false, now: Date(timeIntervalSince1970: now)).current)
        let old = state(vehicle: vehicle(seen: 400), rows: rows())
        XCTAssertFalse(RideActivityDisplay.make(old, isStale: false, now: Date(timeIntervalSince1970: now)).current)
    }

    func testEndingWhenArrivedOrWhenTheVehicleIsLongGone() {
        XCTAssertNil(RideActivityFeed.finished(vehicle: vehicle(), fleetKnown: true, missingSince: nil, rows: rows(), target: 2, now: now))
        XCTAssertEqual(RideActivityFeed.finished(vehicle: vehicle(), fleetKnown: true, missingSince: nil, rows: rows(), target: 1, now: now), .arrived)
        // Only the rider's own stop ends it: the vehicle's next stop moves on.
        XCTAssertNil(RideActivityFeed.finished(vehicle: vehicle(), fleetKnown: true, missingSince: nil, rows: rows(), target: nil, now: now))
        XCTAssertNil(RideActivityFeed.finished(vehicle: nil, fleetKnown: true, missingSince: now - 100, rows: nil, target: nil, now: now))
        XCTAssertEqual(RideActivityFeed.finished(vehicle: nil, fleetKnown: true, missingSince: now - 700, rows: nil, target: nil, now: now), .vehicleGone)
        // No fleet yet is not the same as a vanished vehicle.
        XCTAssertNil(RideActivityFeed.finished(vehicle: nil, fleetKnown: false, missingSince: now - 700, rows: nil, target: nil, now: now))
    }

    func testTheLastUpdateSaysArrivedAndIsNeverOld() {
        let live = state(vehicle: vehicle(), rows: rows(), picked: 2)
        let last = RideActivityFeed.arrived(live, at: Date(timeIntervalSince1970: now - 30), now: Date(timeIntervalSince1970: now))
        XCTAssertEqual(last.arrivedAt, Date(timeIntervalSince1970: now - 30))
        XCTAssertNil(last.staleDate)
        XCTAssertNil(last.stopsAway)
        // A time in the future (a late update) is never shown as the arrival.
        let early = RideActivityFeed.arrived(live, at: Date(timeIntervalSince1970: now + 90), now: Date(timeIntervalSince1970: now))
        XCTAssertEqual(early.arrivedAt, Date(timeIntervalSince1970: now))
    }

    func testTheLightFeedUpdatesTimesDropsStopsAwayAndIgnoresOldOrMissingAnswers() {
        let at = Date(timeIntervalSince1970: now)
        let live = RideActivityState(scheduled: at.addingTimeInterval(300), predicted: at.addingTimeInterval(600), reportedAt: at.addingTimeInterval(-30),
                                     basis: .live, stopName: "Colfax & Grant", role: .picked, stopsAway: 3)
        let fresh = StopObservation(stopKey: "S3", departures: [
            TripDeparture(tripId: "T9", route: "15", scheduled: at.addingTimeInterval(300), predicted: at.addingTimeInterval(720), canceled: false)],
                                    observedAt: at.addingTimeInterval(-5))
        let next = RideActivityFeed.background(from: fresh, tripId: "T9", previous: live, now: at)
        XCTAssertEqual(next?.predicted, at.addingTimeInterval(720))
        XCTAssertEqual(next?.reportedAt, at.addingTimeInterval(-5))
        XCTAssertNil(next?.stopsAway)           // no vehicle position in this feed: never left to look current
        XCTAssertEqual(next?.stopName, "Colfax & Grant")
        XCTAssertNil(RideActivityFeed.background(from: fresh, tripId: "OTHER", previous: live, now: at))
        XCTAssertNil(RideActivityFeed.background(from: nil, tripId: "T9", previous: live, now: at))
        let old = StopObservation(stopKey: "S3", departures: fresh.departures, observedAt: at.addingTimeInterval(-300))
        XCTAssertNil(RideActivityFeed.background(from: old, tripId: "T9", previous: live, now: at))
    }
}

// Which stop the Lock Screen counts down to: picked, else near the rider, else the vehicle's next stop; and what
// happens when the rider switches.
final class RiderStopTests: XCTestCase {
    let now: TimeInterval = 10_000
    let rider = GeoPoint(latitude: 39.7400, longitude: -104.9900)

    // Id 1 is right at the rider but passed. Id 3 is 100 m away, id 2 (the vehicle's next stop) 200 m, id 4 far.
    private func rows() -> [Arrival] {
        [Arrival(id: 1, stop: "Passed", time: now - 300, predicted: true, stopId: "S1", latitude: 39.7400, longitude: -104.9900),
         Arrival(id: 2, stop: "Next one", time: now + 240, predicted: true, stopId: "S2", latitude: 39.7418, longitude: -104.9900),
         Arrival(id: 3, stop: "Near you", time: now + 480, predicted: true, stopId: "S3", latitude: 39.7409, longitude: -104.9900),
         Arrival(id: 4, stop: "Far", time: now + 900, predicted: true, stopId: "S4", latitude: 39.7600, longitude: -104.9900)]
    }

    private func choose(picked: Int? = nil, locked: Int? = nil, rider: GeoPoint?, onBus: Bool = false) -> RiderStop.Choice? {
        RiderStop.choose(rows: rows(), picked: picked, locked: locked, rider: rider, onBus: onBus, now: now)
    }

    func testAStopPickedOnTheCardWins() {
        let choice = choose(picked: 4, rider: rider)
        XCTAssertEqual(choice?.row.id, 4)
        XCTAssertEqual(choice?.role, .picked)
    }

    func testWithoutAPickTheClosestStopNotYetReachedIsUsed() {
        let choice = choose(rider: rider)
        XCTAssertEqual(choice?.row.id, 3)            // not the passed stop at 0 m, not the next stop at 200 m
        XCTAssertEqual(choice?.role, .nearYou)
    }

    func testOtherwiseTheNextStopIsUsedAndLabelledAsSuch() {
        for choice in [choose(rider: nil), choose(rider: rider, onBus: true),
                       choose(rider: GeoPoint(latitude: 39.7700, longitude: -104.9900))] {
            XCTAssertEqual(choice?.row.id, 2)
            XCTAssertEqual(choice?.role, .next)
        }
        let state = RideActivityFeed.state(vehicle: nil, rows: rows(), picked: nil, locked: nil, rider: nil, onBus: false, tripReceived: now, now: now)
        XCTAssertEqual(state.basis, .unavailable)    // no vehicle, no countdown
    }

    func testWalkingDistanceIsTheMapsNearDistance() {
        XCTAssertEqual(RiderStop.walkM, 400)
        // 445 m north of stop 3 is outside it; stop 2 is then 345 m away from there and is the closest within reach.
        let edge = GeoPoint(latitude: 39.7409 + 0.0040, longitude: -104.9900)
        XCTAssertEqual(choose(rider: edge)?.row.id, 2)
    }

    func testSwitchingStopsReplacesTheTargetAndALockedStopStays() {
        XCTAssertEqual(choose(rider: rider)?.row.id, 3)                       // near you
        XCTAssertEqual(choose(picked: 4, rider: rider)?.row.id, 4)            // then a stop is picked: it replaces it
        XCTAssertEqual(choose(picked: nil, locked: 3, rider: nil)?.row.id, 3) // pick cleared: the locked stop stays, even with no fix
        XCTAssertEqual(choose(picked: nil, locked: 3, rider: GeoPoint(latitude: 39.7700, longitude: -104.99))?.row.id, 3)
        // A locked stop stays after the vehicle passed it: that is the arrival, not a new target.
        let passed = [Arrival(id: 3, stop: "Near you", time: now - 200, predicted: true), Arrival(id: 4, stop: "Far", time: now + 600, predicted: true)]
        XCTAssertEqual(RiderStop.choose(rows: passed, picked: nil, locked: 3, rider: nil, onBus: false, now: now)?.row.id, 3)
    }

    func testStopsAwayCountsStopsNotYetReachedUpToTheTarget() {
        let all = rows()
        XCTAssertEqual(RiderStop.stopsAway(rows: all, target: all[1], now: now), 1)
        XCTAssertEqual(RiderStop.stopsAway(rows: all, target: all[2], now: now), 2)
        XCTAssertEqual(RiderStop.stopsAway(rows: all, target: all[3], now: now), 3)
        XCTAssertNil(RiderStop.stopsAway(rows: all, target: all[0], now: now))
    }
}

final class RideCardTextTests: XCTestCase {
    let now = Date(timeIntervalSince1970: 10_000)
    let info = RideInfo(routeLabel: "20", fillHex: "0F6FB0", inkHex: "FFFFFF", isRail: false,
                        destination: "Colfax & Billings", stopName: "", vehicleId: "6142")

    private func live(_ seconds: TimeInterval, late minutes: Double = 5, role: RideActivityState.StopRole = .picked,
                      away: Int? = 3, reported: TimeInterval = -9, stop: String = "16th & California") -> RideActivityState {
        let predicted = now.addingTimeInterval(seconds)
        return RideActivityState(scheduled: predicted.addingTimeInterval(-minutes * 60), predicted: predicted,
                                 reportedAt: now.addingTimeInterval(reported), basis: .live, stopName: stop, role: role, stopsAway: away)
    }

    func testMinutesAreWholeMinutesInWordsAndNowUnderAMinute() {
        XCTAssertEqual(RideWords.minutes(0), "now")
        XCTAssertEqual(RideWords.minutes(59), "now")
        XCTAssertEqual(RideWords.minutes(60), "1 min")
        XCTAssertEqual(RideWords.minutes(479), "7 min")
        XCTAssertEqual(RideWords.minutes(480), "8 min")
        XCTAssertEqual(RideWords.minutes(3600), "1 h")
        XCTAssertEqual(RideWords.minutes(3900), "1 h 5 min")
        XCTAssertEqual(RideWords.compact(480), "8m")
        XCTAssertEqual(RideWords.compact(30), "now")
        XCTAssertEqual(RideWords.stops(1), "1 stop away")
        XCTAssertEqual(RideWords.stops(3), "3 stops away")
    }

    func testTheAgreedLayoutForARiderStop() {
        let text = RideCardText.make(info: info, state: live(485), isStale: false, now: now)
        XCTAssertEqual(text.title, "to Colfax & Billings")
        XCTAssertEqual(text.stopLine, "16th & California")
        XCTAssertEqual(text.big, "8 min")
        XCTAssertNotNil(text.bigDate)
        XCTAssertEqual(text.status, "5 min late \u{00B7} 3 stops away")
        XCTAssertEqual(text.compact, "8m")
        XCTAssertTrue(text.current)
    }

    func testTheVehiclesNextStopIsLabelledAndHasNoStopsAway() {
        let text = RideCardText.make(info: info, state: live(120, late: 0, role: .next, away: 1, stop: "17th St & Market St"),
                                     isStale: false, now: now)
        XCTAssertEqual(text.stopLine, "Next stop: 17th St & Market St")
        XCTAssertEqual(text.status, "On time")
        XCTAssertEqual(text.big, "2 min")
    }

    func testEarlyAndNowWording() {
        XCTAssertEqual(RideCardText.make(info: info, state: live(40, late: -2, away: nil), isStale: false, now: now).status, "2 min early")
        let soon = RideCardText.make(info: info, state: live(40, late: 0, away: 1), isStale: false, now: now)
        XCTAssertEqual(soon.big, "now")
        XCTAssertNil(soon.bigDate)
    }

    func testOldDataNeverLooksCurrent() {
        // Flagged stale by the system.
        let flagged = RideCardText.make(info: info, state: live(485), isStale: true, now: now)
        XCTAssertEqual(flagged.big, "Last known")
        XCTAssertNil(flagged.bigDate)
        XCTAssertFalse(flagged.current)
        // Not flagged, but the report is older than two minutes (updates stopped while the phone slept).
        let aged = RideCardText.make(info: info, state: live(485, reported: -400), isStale: false, now: now)
        XCTAssertEqual(aged.big, "Last known")
        XCTAssertTrue(aged.status.hasPrefix("Not updated"))
        XCTAssertFalse(aged.big.contains("min") && !aged.big.contains("Last"))
        // Age is only mentioned when the data is old.
        XCTAssertFalse(RideCardText.make(info: info, state: live(485), isStale: false, now: now).status.contains("ago"))
        XCTAssertEqual(live(485).staleDate, now.addingTimeInterval(-9 + 120))
    }

    func testScheduleOnlyNeverShowsMinutes() {
        let state = RideActivityState(scheduled: now.addingTimeInterval(120), predicted: nil, reportedAt: nil, basis: .scheduleOnly,
                                      stopName: "16th & California", role: .picked)
        let text = RideCardText.make(info: info, state: state, isStale: false, now: now)
        XCTAssertEqual(text.big, "Scheduled")
        XCTAssertNil(text.bigDate)
        XCTAssertFalse(text.current)
    }

    func testCanceledAndArrived() {
        var state = live(485)
        state.canceled = true
        XCTAssertEqual(RideCardText.make(info: info, state: state, isStale: false, now: now).big, "Canceled")
        let arrived = RideActivityFeed.arrived(live(30), at: now.addingTimeInterval(-20), now: now)
        let text = RideCardText.make(info: info, state: arrived, isStale: true, now: now)
        XCTAssertEqual(text.big, "Arrived")
        XCTAssertFalse(text.small.isEmpty)
    }

    func testLongNamesShortenToOneLineAndTheStateStaysSmall() throws {
        let long = String(repeating: "Extraordinarily Long Boulevard & ", count: 6)
        let state = live(485, stop: RideWords.shorten(long, limit: RideWords.stopLimit))
        let longInfo = RideInfo(routeLabel: "20", fillHex: "0F6FB0", inkHex: "FFFFFF", isRail: false, destination: long, stopName: "", vehicleId: "6142")
        let text = RideCardText.make(info: longInfo, state: state, isStale: false, now: now)
        XCTAssertLessThanOrEqual(text.title.count, 3 + RideWords.destinationLimit)
        XCTAssertLessThanOrEqual(text.stopLine.count, RideWords.stopLimit)
        XCTAssertTrue(text.title.hasSuffix("\u{2026}"))
        let attributes = RideActivityAttributes(kind: .vehicle, routeLabel: "20", fillHex: "0F6FB0", inkHex: "FFFFFF", isRail: false,
                                                destination: RideWords.shorten(long, limit: 80), stopName: "", vehicleId: "6142",
                                                tripId: String(repeating: "T", count: 60), stopSequence: 12, scheduledStart: false, place: nil)
        let size = try JSONEncoder().encode(state).count + JSONEncoder().encode(attributes).count
        XCTAssertLessThan(size, 4096)
        XCTAssertEqual(RideWords.shorten("Short", limit: 44), "Short")
    }
}

// When the background session (coarse location, light feed) starts and stops.
final class FollowPolicyTests: XCTestCase {
    let start = Date(timeIntervalSince1970: 50_000)

    func testItStartsOnlyFromTheForegroundWhileFollowingAVehicleWithLocationAllowed() {
        XCTAssertTrue(FollowPolicy.shouldStart(followingVehicle: true, running: false, allowed: true, foreground: true))
        XCTAssertFalse(FollowPolicy.shouldStart(followingVehicle: false, running: false, allowed: true, foreground: true))
        XCTAssertFalse(FollowPolicy.shouldStart(followingVehicle: true, running: true, allowed: true, foreground: true))
        XCTAssertFalse(FollowPolicy.shouldStart(followingVehicle: true, running: false, allowed: false, foreground: true))
        XCTAssertFalse(FollowPolicy.shouldStart(followingVehicle: true, running: false, allowed: true, foreground: false))
    }

    func testItKeepsRunningUntilAReasonToStop() {
        XCTAssertNil(FollowPolicy.stopReason(followingVehicle: true, end: nil, startedAt: start, now: start, allowed: true))
        XCTAssertNil(FollowPolicy.stopReason(followingVehicle: true, end: nil, startedAt: start,
                                             now: start.addingTimeInterval(7199), allowed: true))
    }

    func testTheTwoHourLimitIsHard() {
        XCTAssertEqual(FollowPolicy.hardLimit, 7200)
        XCTAssertEqual(FollowPolicy.stopReason(followingVehicle: true, end: nil, startedAt: start,
                                               now: start.addingTimeInterval(7200), allowed: true), .timeLimit)
    }

    func testItStopsForEachReasonTheRiderOrTheTripCanEndFollowing() {
        func reason(_ end: RideActivities.EndReason?) -> FollowPolicy.Reason? {
            FollowPolicy.stopReason(followingVehicle: false, end: end, startedAt: start, now: start, allowed: true)
        }
        XCTAssertEqual(reason(.arrived), .arrived)
        XCTAssertEqual(reason(.tripEnded), .tripEnded)
        XCTAssertEqual(reason(.dismissed), .dismissed)
        XCTAssertEqual(reason(.unfollowed), .unfollowed)
        XCTAssertEqual(reason(nil), .unfollowed)
        XCTAssertEqual(FollowPolicy.stopReason(followingVehicle: true, end: nil, startedAt: start, now: start, allowed: false), .permission)
    }

    func testTheLightFeedIsAskedEveryMinuteAndEveryHalfMinuteNearTheStop() {
        XCTAssertEqual(FollowPolicy.pollInterval(secondsToStop: nil), 60)
        XCTAssertEqual(FollowPolicy.pollInterval(secondsToStop: 1800), 60)
        XCTAssertEqual(FollowPolicy.pollInterval(secondsToStop: 601), 60)
        XCTAssertEqual(FollowPolicy.pollInterval(secondsToStop: 600), 30)
        XCTAssertEqual(FollowPolicy.pollInterval(secondsToStop: -20), 30)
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
