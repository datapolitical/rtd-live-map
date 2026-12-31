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

    func testARideRecordedFromATaggedTrainStoresThePlainNumber() {
        let train = Vehicle(id: "7001~x9", route: "A", trip: "T4", longitude: -104.9901, latitude: 39.7404, reported: 990,
                            occupancy: nil, destination: "Made-up terminal", guessedRoute: "", atGarage: false, delay: nil,
                            uncertain: false, directionName: "Westbound", freeRideTarget: "")
        let ride = RideRecording.make(vehicle: train, route: Route(label: "A", name: "Made-up line", isRail: true, colorKey: "A"),
                                      rows: nil, now: Date(timeIntervalSince1970: 1_000))
        XCTAssertEqual(ride.vehicle, "7001")
        XCTAssertFalse(ride.detailWords.contains("~"))
        XCTAssertFalse(ride.originWords.contains("~"))
    }

    func testARideRecordedFromATrainInTheLongFormStoresThePlainNumber() {
        let train = Vehicle(id: "20261230_113G_113G_21", route: "G", trip: "T5", longitude: -104.9901, latitude: 39.7404, reported: 990,
                            occupancy: nil, destination: "Made-up terminal", guessedRoute: "", atGarage: false, delay: nil,
                            uncertain: false, directionName: "Eastbound", freeRideTarget: "")
        let ride = RideRecording.make(vehicle: train, route: Route(label: "G", name: "Made-up line", isRail: true, colorKey: "G"),
                                      rows: nil, now: Date(timeIntervalSince1970: 1_000))
        XCTAssertEqual(ride.vehicle, "21")
        XCTAssertFalse(ride.detailWords.contains("2026"))
        XCTAssertFalse(ride.originWords.contains("2026"))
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
    }

    func testOldDataNeverLooksCurrent() {
        // Flagged stale by the system.
        // Old data is never minutes: the big text is the time RTD last gave, with "Last known" under it.
        let flagged = RideCardText.make(info: info, state: live(485), isStale: true, now: now)
        XCTAssertEqual(flagged.big, Denver.clock(now.addingTimeInterval(485)))
        XCTAssertEqual(flagged.small, "Last known")
        XCTAssertFalse(flagged.current)
        // Not flagged, but the report is older than two minutes (updates stopped while the phone slept).
        let aged = RideCardText.make(info: info, state: live(485, reported: -400), isStale: false, now: now)
        XCTAssertEqual(aged.big, Denver.clock(now.addingTimeInterval(485)))
        XCTAssertEqual(aged.small, "Last known")
        XCTAssertTrue(aged.status.hasPrefix("Not updated"))
        XCTAssertFalse(aged.big.contains("min"))
        // When the report was made is said as a clock time ("as of 8:23 AM"), never as how long ago: the card is plain text that
        // nothing draws again, so "2 min ago" would stand still while the clock moved on.
        let reported = now.addingTimeInterval(-400)
        XCTAssertEqual(aged.status, "Not updated \u{00B7} as of " + Denver.clock(reported))
        XCTAssertEqual(flagged.status, "Not updated \u{00B7} as of " + Denver.clock(now.addingTimeInterval(-9)))
        XCTAssertFalse(aged.status.contains("ago"))
        XCTAssertFalse(flagged.status.contains("ago"))
        // The same report, eight minutes later: the words do not change, because they say when and not how long.
        XCTAssertEqual(RideCardText.make(info: info, state: live(485, reported: -400), isStale: false, now: now.addingTimeInterval(480)).status,
                       aged.status)
        // It is only mentioned when the data is old.
        let fresh = RideCardText.make(info: info, state: live(485), isStale: false, now: now).status
        XCTAssertFalse(fresh.contains("ago"))
        XCTAssertFalse(fresh.contains("as of"))
        // No report time at all: it says so.
        var unreported = live(485)
        unreported.reportedAt = nil
        XCTAssertEqual(RideCardText.make(info: info, state: unreported, isStale: true, now: now).status, "Not updated \u{00B7} update time unknown")
        // A card with minutes is old two minutes after the report, whatever the stop's own time is: the minutes are plain text.
        XCTAssertEqual(live(40).staleDate, now.addingTimeInterval(-9 + 120))
        XCTAssertEqual(live(485).staleDate, now.addingTimeInterval(-9 + 120))
        XCTAssertEqual(live(3000).staleDate, now.addingTimeInterval(-9 + 120), "not the stop's time, however far off")
    }

    // The stale date follows what the card shows. Minutes: two minutes after the report. A clock time (handed to iOS, only the
    // timetable) may keep the later date, never before the stop's time, so its one draw after that says "Passed".
    func testTheStaleDateIsTwoMinutesAfterTheReportOnlyForACardThatShowsMinutes() throws {
        let fresh = live(485)
        XCTAssertTrue(fresh.showsMinutes)
        XCTAssertEqual(fresh.staleDate, fresh.reportedAt?.addingTimeInterval(120))
        let freshStale = try XCTUnwrap(fresh.staleDate)
        let freshStop = try XCTUnwrap(fresh.predicted)
        XCTAssertLessThan(freshStale, freshStop, "before the stop's time")
        // The card the app ended itself shows a clock time: the later date.
        var handed = live(485)
        handed.handedOff = true
        XCTAssertFalse(handed.showsMinutes)
        XCTAssertEqual(handed.staleDate, now.addingTimeInterval(486))
        // A late vehicle whose time is soon: still two minutes after the report, and the later date is the same one.
        XCTAssertEqual(live(40).staleDate, now.addingTimeInterval(111))
        XCTAssertEqual(live(40).passedDate, now.addingTimeInterval(111))
        // Only the timetable, or no prediction at all: not minutes.
        let timetable = RideActivityState(scheduled: now.addingTimeInterval(600), predicted: nil, reportedAt: now.addingTimeInterval(-9),
                                          basis: .scheduleOnly, stopName: "16th & California", role: .picked)
        XCTAssertFalse(timetable.showsMinutes)
        XCTAssertEqual(timetable.staleDate, now.addingTimeInterval(601))
        // The last update is never old.
        var arrived = live(485)
        arrived.arrivedAt = now
        XCTAssertNil(arrived.staleDate)
        XCTAssertNil(arrived.passedDate)
    }

    // A card put up again at `now` is never given a stale date that has already passed (such a card is not drawn at all).
    func testACardPutUpAgainGetsADateThatIsStillAhead() {
        let fresh = live(485, reported: -30)
        XCTAssertEqual(fresh.staleDate(after: now), now.addingTimeInterval(90), "its report is still new")
        let old = live(485, reported: -400)
        XCTAssertEqual(old.staleDate, now.addingTimeInterval(-280), "the two minutes went by long ago")
        XCTAssertEqual(old.staleDate(after: now), now.addingTimeInterval(486), "it shows a clock time: the later date")
        let gone = live(-1800, reported: -2000)
        XCTAssertNil(gone.staleDate(after: now), "nothing ahead at all")
    }

    // Both ways the app finds out a card is old agree with the stale date: at the stale date the report is exactly two minutes
    // old and not yet old; a second later the app's own check calls it old.
    func testTheAppsOwnCheckAgreesWithTheStaleDate() throws {
        let state = live(485)
        let stale = try XCTUnwrap(state.staleDate)
        XCTAssertFalse(RideActivityFeed.looksOld(state, now: stale))
        XCTAssertTrue(RideActivityFeed.looksOld(state, now: stale.addingTimeInterval(1)))
        XCTAssertEqual(RideCardText.make(info: info, state: state, isStale: false, now: stale.addingTimeInterval(1)).small, "Last known")
        XCTAssertTrue(RideCardText.make(info: info, state: state, isStale: false, now: stale).current, "two minutes old is still current")
        XCTAssertFalse(RideCardText.make(info: info, state: state, isStale: false, now: stale.addingTimeInterval(1)).current)
    }

    // A card the app ended itself (handed to iOS to remove) is never drawn again before its stale date, so minutes would
    // stand still. It shows when the vehicle is expected, as a clock time, and no number of minutes anywhere.
    func testACardTheAppCanNoLongerUpdateShowsAClockTimeNotMinutes() {
        var state = live(485)
        state.handedOff = true
        let text = RideCardText.make(info: info, state: state, isStale: false, now: now)
        XCTAssertEqual(text.big, Denver.clock(now.addingTimeInterval(485)))
        XCTAssertEqual(text.small, "Expected")
        XCTAssertFalse(text.current)
        XCTAssertFalse(text.big.contains("min"))
        // Its time has gone by: passed, never "now".
        var gone = live(-30, reported: -5)
        gone.handedOff = true
        XCTAssertEqual(RideCardText.make(info: info, state: gone, isStale: false, now: now).big, "Passed")
    }

    func testACardLeftUpPastItsStopTimeSaysPassedNotACountdownOrLastKnown() throws {
        let gone = live(-1800, reported: -2000)
        let flagged = RideCardText.make(info: info, state: gone, isStale: true, now: now)
        XCTAssertEqual(flagged.big, "Passed")
        XCTAssertEqual(flagged.small, Denver.clock(try XCTUnwrap(gone.predicted)))
        XCTAssertEqual(flagged.status, "Not updated")
        XCTAssertFalse(flagged.current)
        // Not flagged by the system, but the last report is old: the same.
        XCTAssertEqual(RideCardText.make(info: info, state: gone, isStale: false, now: now).big, "Passed")
        // The stop's time still ahead: an old report stays "Last known", as a clock time.
        XCTAssertEqual(RideCardText.make(info: info, state: live(485), isStale: true, now: now).small, "Last known")
        // Current data whose time has just gone by is a late vehicle, not a passed one.
        XCTAssertEqual(RideCardText.make(info: info, state: live(-30, reported: -5), isStale: false, now: now).big, "now")
        // The arrival itself is still "Arrived".
        let arrived = RideActivityFeed.arrived(gone, at: now.addingTimeInterval(-1800), now: now)
        XCTAssertEqual(RideCardText.make(info: info, state: arrived, isStale: true, now: now).big, "Arrived")
    }

    func testATimetableOnlyTimeThatHasPassedWithNoReportSinceIsPassed() {
        func timetable(_ seconds: TimeInterval, reported: TimeInterval?) -> RideActivityState {
            RideActivityState(scheduled: now.addingTimeInterval(seconds), predicted: nil,
                              reportedAt: reported.map { now.addingTimeInterval($0) }, basis: .scheduleOnly,
                              stopName: "16th & California", role: .picked)
        }
        XCTAssertEqual(RideCardText.make(info: info, state: timetable(-600, reported: nil), isStale: true, now: now).big, "Passed")
        XCTAssertEqual(RideCardText.make(info: info, state: timetable(300, reported: nil), isStale: false, now: now).big, "Scheduled")
        // A vehicle that is reporting right now and has no prediction yet is late, not gone.
        XCTAssertEqual(RideCardText.make(info: info, state: timetable(-60, reported: -10), isStale: false, now: now).big, "Scheduled")
        // With no report at all the timetable time is when the card is drawn again.
        XCTAssertEqual(timetable(300, reported: nil).staleDate, now.addingTimeInterval(301))
    }

    func testScheduleOnlyNeverShowsMinutes() {
        let state = RideActivityState(scheduled: now.addingTimeInterval(120), predicted: nil, reportedAt: nil, basis: .scheduleOnly,
                                      stopName: "16th & California", role: .picked)
        let text = RideCardText.make(info: info, state: state, isStale: false, now: now)
        XCTAssertEqual(text.big, "Scheduled")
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

    // The card's minutes are plain text, so a card is sent again when the minute it reads changes, and not before.
    func testTheCardIsSentAgainWhenTheMinuteItReadsChanges() {
        let sent = Date(timeIntervalSince1970: 1_800_000_000)
        func state(_ seconds: TimeInterval, basis: RideActivityState.Basis = .live) -> RideActivityState {
            RideActivityState(scheduled: sent.addingTimeInterval(seconds - 300), predicted: sent.addingTimeInterval(seconds),
                              reportedAt: sent, basis: basis, stopName: "16th & California", role: .picked, stopsAway: 3)
        }
        let eight = state(485)                                   // reads "8 min" when sent
        XCTAssertFalse(FollowPolicy.minuteChanged(eight, since: sent, now: sent.addingTimeInterval(4)))     // 481 s: still 8
        XCTAssertTrue(FollowPolicy.minuteChanged(eight, since: sent, now: sent.addingTimeInterval(6)))      // 479 s: 7
        XCTAssertTrue(FollowPolicy.minuteChanged(eight, since: .distantPast, now: sent))                      // never sent: send
        // Into "now" and out of the hours.
        XCTAssertTrue(FollowPolicy.minuteChanged(state(70), since: sent, now: sent.addingTimeInterval(15)))
        XCTAssertFalse(FollowPolicy.minuteChanged(state(70), since: sent.addingTimeInterval(15), now: sent.addingTimeInterval(40)))
        // Nothing to say about minutes: a timetable-only card, a handed-off card, a canceled one.
        XCTAssertFalse(FollowPolicy.minuteChanged(state(485, basis: .scheduleOnly), since: sent, now: sent.addingTimeInterval(90)))
        var handed = eight
        handed.handedOff = true
        XCTAssertFalse(FollowPolicy.minuteChanged(handed, since: sent, now: sent.addingTimeInterval(90)))
        var canceled = eight
        canceled.canceled = true
        XCTAssertFalse(FollowPolicy.minuteChanged(canceled, since: sent, now: sent.addingTimeInterval(90)))
        // With a look every 30 seconds the card is never more than one minute too high: between sends the minute it
        // reads is at most one above the clock's.
        var drawnAt = sent
        for second in stride(from: 0, through: 480, by: 30) {
            let clock = sent.addingTimeInterval(Double(second))
            if FollowPolicy.minuteChanged(eight, since: drawnAt, now: clock) { drawnAt = clock }
            let read = Int(eight.predicted!.timeIntervalSince(drawnAt) / 60)
            let truth = Int(max(0, eight.predicted!.timeIntervalSince(clock)) / 60)
            XCTAssertGreaterThanOrEqual(read, truth)
            XCTAssertLessThanOrEqual(read - truth, 1, "at \(second) s")
        }
    }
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

    func testTheCardIsHandedToIosWhenBackgroundFollowingEndsWhileTheAppIsHidden() {
        XCTAssertTrue(FollowPolicy.handsCardToSystem(reason: .timeLimit, foreground: false))
        XCTAssertTrue(FollowPolicy.handsCardToSystem(reason: .permission, foreground: false))
        // On screen the app can still update it; going to the background hands it over then.
        XCTAssertFalse(FollowPolicy.handsCardToSystem(reason: .timeLimit, foreground: true))
        XCTAssertFalse(FollowPolicy.handsCardToSystem(reason: .permission, foreground: true))
        // The other reasons end the card themselves.
        for reason in [FollowPolicy.Reason.arrived, .unfollowed, .dismissed, .tripEnded] {
            XCTAssertFalse(FollowPolicy.handsCardToSystem(reason: reason, foreground: false))
        }
    }

    func testGoingToTheBackgroundHandsTheCardOverUnlessBackgroundFollowingKeepsTheAppRunning() {
        XCTAssertTrue(FollowPolicy.handsCardOnBackground(hasCard: true, backgroundRunning: false))   // location refused or off
        XCTAssertFalse(FollowPolicy.handsCardOnBackground(hasCard: true, backgroundRunning: true))
        XCTAssertFalse(FollowPolicy.handsCardOnBackground(hasCard: false, backgroundRunning: false))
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

// The list on the settings page: every trip the app will check, and when. It is worked out by `TripCheck.watched` from the
// same plan, and with the same eligibility rule, that `TripCheck.run` uses. Everything here is made up.
final class WatchedTripsTests: XCTestCase {
    // Wednesday 2026-12-30, 10:00 AM Denver. Thursday Dec 31 is a weekday, Friday Jan 1 is a holiday (Sunday service).
    let now = Made.denver(2026, 12, 30, 10, 0)

    private func trip(_ minute: Int, service: ServiceDay = .weekday, days: Int = 5, route: String = "15",
                      stopId: String? = "S6") -> LearnedTrip {
        LearnedTrip(route: route, routeLabel: route, colorKey: route, direction: "Eastbound", destination: "East Colfax",
                    stopKey: stopId.map { "id:\($0)" } ?? "name:colfax & speer", stopName: "Colfax & Speer", stopId: stopId,
                    stopPoint: nil, serviceDay: service, minuteOfDay: minute, days: days, score: 4,
                    lastRide: now.addingTimeInterval(-86_400), recentDays: 4)
    }

    private func plan(_ trips: [LearnedTrip]) -> AlertPlan {
        var plan = AlertPlan()
        plan.settings.notifications = true
        plan.trips = trips
        return plan
    }

    private func clock(_ hour: Int, _ minute: Int = 0) -> Int { hour * 60 + minute }

    private func first(_ plan: AlertPlan, at date: Date? = nil) throws -> WatchedTrip {
        try XCTUnwrap(TripCheck.watched(plan, now: date ?? now).first)
    }

    private func day(_ item: WatchedTrip) -> String { Denver.key(item.expected) }

    private func at(_ date: Date, _ hour: Int, _ minute: Int = 0) -> Date { Denver.date(on: date, minuteOfDay: hour * 60 + minute) }

    // MARK: Which day is next

    func testATripLaterTodayIsCheckedTodayFromAnHourBeforeUntilFiveMinutesAfter() throws {
        let item = try first(plan([trip(clock(17, 10))]))
        XCTAssertEqual(day(item), "2026-12-30")
        XCTAssertEqual(item.window, CheckWindow(start: Made.denver(2026, 12, 30, 16, 10), end: Made.denver(2026, 12, 30, 17, 15)))
        XCTAssertEqual(item.sending, [item.window])
        XCTAssertNil(item.silence)
    }

    func testATripWhoseWindowIsOverTodayMovesToTheNextWeekday() throws {
        let p = plan([trip(clock(8, 10))])
        // The window ends at 8:15 AM and is still open at that minute.
        XCTAssertEqual(day(try first(p, at: Made.denver(2026, 12, 30, 8, 15))), "2026-12-30")
        let over = try first(p, at: Made.denver(2026, 12, 30, 8, 16))
        XCTAssertEqual(day(over), "2026-12-31")
        XCTAssertEqual(over.window, CheckWindow(start: Made.denver(2026, 12, 31, 7, 10), end: Made.denver(2026, 12, 31, 8, 15)))
        // The window is over the moment it is over for `run` too.
        XCTAssertTrue(TripCheck.isDue(expected: at(now, 8, 10), now: Made.denver(2026, 12, 30, 8, 15)))
        XCTAssertFalse(TripCheck.isDue(expected: at(now, 8, 10), now: Made.denver(2026, 12, 30, 8, 16)))
    }

    func testSaturdayAndSundayTripsFindTheirOwnDays() throws {
        let saturday = try first(plan([trip(clock(9, 40), service: .saturday)]))
        XCTAssertEqual(day(saturday), "2027-01-02")
        // Jan 1, 2027 is a holiday: Sunday service, so a Sunday trip is checked on a Friday.
        let sunday = try first(plan([trip(clock(9, 40), service: .sunday)]))
        XCTAssertEqual(day(sunday), "2027-01-01")
    }

    func testAHolidayIsSkippedByWeekdayTripsAndLandsOnSundayTrips() throws {
        let afterNewYearsEve = Made.denver(2026, 12, 31, 18, 0)
        // Fri Jan 1 is a holiday, Sat Jan 2 and Sun Jan 3 are the weekend: the next weekday is Monday Jan 4.
        XCTAssertEqual(day(try first(plan([trip(clock(8, 10))]), at: afterNewYearsEve)), "2027-01-04")
        let afterChristmasEve = Made.denver(2026, 12, 24, 18, 0)
        XCTAssertEqual(day(try first(plan([trip(clock(8, 10))]), at: afterChristmasEve)), "2026-12-28")
        XCTAssertEqual(day(try first(plan([trip(clock(8, 10), service: .sunday)]), at: afterChristmasEve)), "2026-12-25")
        XCTAssertEqual(day(try first(plan([trip(clock(8, 10), service: .saturday)]), at: afterChristmasEve)), "2026-12-26")
    }

    func testAServiceCalendarOverrideMovesTheDay() throws {
        var calendar = ServiceCalendar()
        calendar.overrides["2026-12-31"] = .sunday
        let items = TripCheck.watched(plan([trip(clock(8, 10))]), now: Made.denver(2026, 12, 30, 18, 0), calendar: calendar)
        XCTAssertEqual(items.map(day), ["2027-01-04"])
    }

    func testNotTodayMovesTodaysTripToTheNextDay() throws {
        var p = plan([trip(clock(17, 10))])
        let t = p.trips[0]
        p.dismissed = [DismissedTrip(key: t.tripKey, minuteOfDay: clock(17, 10), day: "2026-12-30")]
        XCTAssertEqual(day(try first(p)), "2026-12-31")
        // "Not today" said on another day does not matter.
        p.dismissed = [DismissedTrip(key: t.tripKey, minuteOfDay: clock(17, 10), day: "2026-12-29")]
        XCTAssertEqual(day(try first(p)), "2026-12-30")
    }

    func testABoardedTripMovesToTheNextDayButOnlyForTheDayItWasBoarded() throws {
        var p = plan([trip(clock(17, 10))])
        p.sentDay = "2026-12-30"
        p.boarded = [p.trips[0].id]
        XCTAssertEqual(day(try first(p)), "2026-12-31")
        // A boarded list left over from yesterday is cleared by the new day, as `run` clears it.
        p.sentDay = "2026-12-29"
        XCTAssertEqual(day(try first(p)), "2026-12-30")
    }

    func testBlockedTripsAndTripsRiddenOnceAreNotListed() throws {
        var p = plan([trip(clock(17, 10)), trip(clock(17, 20), route: "20"), trip(clock(12, 0), days: 1, route: "0"),
                      trip(clock(13, 0), days: TripCheck.minimumDays, route: "A")])
        // "Stop suggesting" within 30 minutes of 5:10 PM on route 15 leaves that trip out; route 20's 5:20 PM trip is another trip.
        p.blocked = [BlockedTrip(key: p.trips[0].tripKey, minuteOfDay: clock(17, 25))]
        let items = TripCheck.watched(p, now: now)
        XCTAssertEqual(items.map(\.trip.route), ["A", "20"])
    }

    // MARK: Quiet hours

    func testQuietHoursCutTheStartOfAWindowThatReachesBackIntoTheNight() throws {
        // Quiet from 10 PM to 6 AM. A 6:30 AM trip is checked from 5:30, but only 6:00 to 6:35 can send.
        let item = try first(plan([trip(clock(6, 30))]), at: Made.denver(2026, 12, 30, 7, 0))
        XCTAssertEqual(item.window, CheckWindow(start: Made.denver(2026, 12, 31, 5, 30), end: Made.denver(2026, 12, 31, 6, 35)))
        XCTAssertEqual(item.sending, [CheckWindow(start: Made.denver(2026, 12, 31, 6, 0), end: Made.denver(2026, 12, 31, 6, 35))])
        XCTAssertNil(item.silence)
    }

    func testQuietHoursCutTheEndOfAWindow() throws {
        let item = try first(plan([trip(clock(22, 30))]))
        XCTAssertEqual(item.sending, [CheckWindow(start: Made.denver(2026, 12, 30, 21, 30), end: Made.denver(2026, 12, 30, 22, 0))])
        XCTAssertNil(item.silence)
    }

    func testAWindowEntirelyInQuietHoursNeverSends() throws {
        for minute in [clock(23, 0), clock(23, 58), clock(0, 30), clock(3, 0), clock(5, 0)] {
            let item = try first(plan([trip(minute)]))
            XCTAssertTrue(item.sending.isEmpty, "\(minute)")
            XCTAssertEqual(item.silence, .quietHours, "\(minute)")
        }
    }

    func testAWindowCutByQuietHoursThatRunAcrossMidnightIsChosenByTheRidersTimes() throws {
        var p = plan([trip(clock(0, 30)), trip(clock(1, 30), route: "20")])
        p.settings.quietStart = clock(23)
        p.settings.quietEnd = clock(1)
        // 12:30 AM: the window is cut at midnight (0:00 to 0:35), all of it inside 11 PM to 1 AM.
        // 1:30 AM: the window is 0:30 to 1:35, and 1:00 to 1:35 is outside quiet hours.
        let items = TripCheck.watched(p, now: now)
        let late = try XCTUnwrap(items.first { $0.trip.route == "15" })
        XCTAssertEqual(late.window, CheckWindow(start: Made.denver(2026, 12, 31, 0, 0), end: Made.denver(2026, 12, 31, 0, 35)))
        XCTAssertEqual(late.silence, .quietHours)
        let early = try XCTUnwrap(items.first { $0.trip.route == "20" })
        XCTAssertEqual(early.sending, [CheckWindow(start: Made.denver(2026, 12, 31, 1, 0), end: Made.denver(2026, 12, 31, 1, 35))])
    }

    func testQuietHoursInTheMiddleOfAWindowLeaveTwoParts() throws {
        var p = plan([trip(clock(18, 0))])
        p.settings.quietStart = clock(17, 30)
        p.settings.quietEnd = clock(17, 40)
        let item = try first(p)
        XCTAssertEqual(item.sending, [CheckWindow(start: Made.denver(2026, 12, 30, 17, 0), end: Made.denver(2026, 12, 30, 17, 30)),
                                      CheckWindow(start: Made.denver(2026, 12, 30, 17, 40), end: Made.denver(2026, 12, 30, 18, 5))])
        XCTAssertEqual(TripAlertWords.line(for: item, settings: p.settings), "Next check: Wed, Dec 30, 5:00 to 5:30 PM and 5:40 to 6:05 PM")
    }

    func testEqualQuietTimesMeanNoQuietHours() throws {
        var p = plan([trip(clock(23, 0))])
        p.settings.quietStart = clock(22)
        p.settings.quietEnd = clock(22)
        let item = try first(p)
        XCTAssertEqual(item.sending, [item.window])
        XCTAssertNil(item.silence)
    }

    func testTheCutMatchesTheAlertEngineMinuteByMinute() {
        let quietTimes = [(clock(22), clock(6)), (clock(23), clock(1)), (clock(13), clock(14)), (clock(17, 30), clock(17, 40)), (clock(7), clock(7))]
        for (start, end) in quietTimes {
            for minute in stride(from: 0, to: 24 * 60, by: 25) {
                var p = plan([trip(minute)])
                p.settings.quietStart = start
                p.settings.quietEnd = end
                guard let item = TripCheck.watched(p, now: now).first else { return XCTFail("no item") }
                var t = item.window.start
                while t < item.window.end {
                    let sends = item.sending.contains { $0.start <= t && t < $0.end }
                    XCTAssertEqual(sends, !AlertEngine.inQuietHours(t, start: start, end: end), "\(start)-\(end) trip \(minute) at \(t)")
                    t = t.addingTimeInterval(60)
                }
            }
        }
    }

    // MARK: A trip with no stop

    func testATripWithNoStopIdIsListedAsNeverChecked() async throws {
        for missing in [nil, ""] as [String?] {
            let item = try first(plan([trip(clock(17, 10), stopId: missing)]))
            XCTAssertEqual(item.silence, .noStop)
            XCTAssertEqual(TripAlertWords.line(for: item, settings: AlertSettings()), "Never checked: the app has no RTD stop number for this stop.")
            // The stop feed is never asked: with no stop id there is nothing to send, and the client answers nil at once.
            let answer = await CardFeedClient.observe(stopKey: item.trip.stopKey, stopIds: [item.trip.stopId].compactMap { $0 })
            XCTAssertNil(answer)
        }
        // A trip with a stop is not marked.
        XCTAssertNil(try first(plan([trip(clock(17, 10))])).silence)
    }

    // MARK: Order

    func testTheListIsSoonestFirst() {
        let items = TripCheck.watched(plan([
            trip(clock(9, 0), service: .saturday, route: "D"),
            trip(clock(6, 30), route: "C"),
            trip(clock(17, 10), route: "B"),
            trip(clock(12, 0), route: "A")]), now: now)
        // Today 11:00 (12:00 trip), today 4:10 PM, Thursday 6:00 AM (cut by quiet hours), Saturday 8:00 AM.
        XCTAssertEqual(items.map(\.trip.route), ["A", "B", "C", "D"])
    }

    // MARK: The list and the checks agree

    func testRunAsksExactlyAboutTheTripsTheListSaysAreInTheirWindow() async {
        let trips = [trip(clock(8, 10), route: "1"), trip(clock(8, 30), route: "2"), trip(clock(17, 10), route: "3"),
                     trip(clock(23, 58), route: "4"), trip(clock(0, 30), route: "5"), trip(clock(9, 0), service: .saturday, route: "6"),
                     trip(clock(10, 0), service: .sunday, route: "7"), trip(clock(12, 0), days: 1, route: "8"),
                     trip(clock(12, 5), route: "9", stopId: nil), trip(clock(14, 0), route: "10"), trip(clock(15, 0), route: "11"),
                     trip(clock(16, 0), route: "12"), trip(clock(2, 30), route: "13"), trip(clock(6, 30), route: "14"),
                     trip(clock(22, 30), route: "15"), trip(clock(1, 5), service: .saturday, route: "16"),
                     trip(clock(18, 0), days: TripCheck.minimumDays, route: "17")]
        // 10 is blocked, 11 is dismissed on whichever day is being tried, 12 is boarded on it.
        let blocked = BlockedTrip(key: trips[9].tripKey, minuteOfDay: clock(14, 10))
        // Weekday, a holiday, Saturday, Sunday, and the days clocks change.
        let days = [Made.denver(2026, 12, 30), Made.denver(2027, 1, 1), Made.denver(2027, 1, 2), Made.denver(2027, 1, 3),
                    Made.denver(2027, 3, 14), Made.denver(2027, 11, 7)]
        var sawOne = 0
        for dayStart in days {
            var p = plan(trips)
            p.blocked = [blocked]
            p.dismissed = [DismissedTrip(key: trips[10].tripKey, minuteOfDay: clock(15, 0), day: Denver.key(dayStart))]
            p.sentDay = Denver.key(dayStart)
            p.boarded = [trips[11].id]
            for minute in stride(from: 0, to: 24 * 60, by: 5) {
                let t = Denver.date(on: dayStart, minuteOfDay: minute)
                var asked = Set<String>()
                _ = await TripCheck.run(p, now: t) { trip in asked.insert(trip.id); return nil }
                let listed = TripCheck.watched(p, now: t)
                    .filter { Denver.key($0.expected) == Denver.key(t) && $0.isChecking(at: t) }
                    .map(\.trip.id)
                XCTAssertEqual(asked, Set(listed), "\(Denver.key(t)) \(minute)")
                if !asked.isEmpty { sawOne += 1 }
            }
        }
        XCTAssertGreaterThan(sawOne, 100)
    }

    // MARK: The words

    func testTheRowReadsLikeTheAppsOtherWords() throws {
        let weekday = try first(plan([trip(clock(17, 10))]), at: Made.denver(2026, 12, 30, 18, 0))
        XCTAssertEqual(TripAlertWords.usual(weekday.trip), "Weekdays around 5:10 PM")
        XCTAssertEqual(TripAlertWords.line(for: weekday, settings: AlertSettings()), "Next check: Thu, Dec 31, 4:10 to 5:15 PM")
        XCTAssertEqual(TripAlertWords.usual(trip(clock(9, 40), service: .saturday)), "Saturdays around 9:40 AM")
        XCTAssertEqual(TripAlertWords.usual(trip(clock(9, 40), service: .sunday)), "Sundays and holidays around 9:40 AM")
        let noon = try first(plan([trip(clock(12, 10))]))
        XCTAssertEqual(TripAlertWords.line(for: noon, settings: AlertSettings()), "Next check: Wed, Dec 30, 11:10 AM to 12:15 PM")
        let cut = try first(plan([trip(clock(6, 30))]), at: Made.denver(2026, 12, 30, 7, 0))
        XCTAssertEqual(TripAlertWords.line(for: cut, settings: AlertSettings()), "Next check: Thu, Dec 31, 6:00 to 6:35 AM")
    }

    func testARowInQuietHoursSaysSoAndThatNothingIsSent() throws {
        let item = try first(plan([trip(clock(23, 0))]))
        XCTAssertEqual(TripAlertWords.line(for: item, settings: AlertSettings()),
                       "Wed, Dec 30, 10:00 to 11:05 PM falls in your quiet hours (10:00 PM to 6:00 AM), so nothing is sent.")
    }

    func testTheFooterSaysWhatTheCodeDoes() {
        let rule = " You get a notification only if the bus is 7 or more minutes late, canceled or skipping your stop. Quiet hours are left out."
        XCTAssertEqual(TripAlertWords.footer(delayMinutes: 7, checking: .denied),
                       "Nothing will be sent: notifications are turned off for this app in iPhone Settings.")
        XCTAssertEqual(TripAlertWords.footer(delayMinutes: 7, checking: .whileOpen),
                       "The app checks at these times only while it is open." + rule)
        XCTAssertEqual(TripAlertWords.footer(delayMinutes: 7, checking: .closedToo),
                       "The app checks at these times while it is open. When it is closed, it checks only if you arrive near one of these stops or travel a long way." + rule)
    }

    func testTheFooterVariantFollowsTheSettings() {
        typealias W = TripAlertWords
        XCTAssertEqual(W.checking(notificationsDenied: true, backgroundChecks: true, locationAlways: true), .denied)
        XCTAssertEqual(W.checking(notificationsDenied: false, backgroundChecks: false, locationAlways: true), .whileOpen)
        XCTAssertEqual(W.checking(notificationsDenied: false, backgroundChecks: true, locationAlways: false), .whileOpen)
        XCTAssertEqual(W.checking(notificationsDenied: false, backgroundChecks: true, locationAlways: true), .closedToo)
    }

    func testTheEmptyStateTakesItsNumbersFromTheRules() {
        let text = TripAlertWords.empty(.notYet)
        XCTAssertTrue(text.hasPrefix("None yet. Record the same trip from the same stop on \(TripCheck.minimumDays) different days"), text)
        XCTAssertTrue(text.contains("Weekdays, Saturdays and Sundays count separately."), text)
        XCTAssertTrue(text.contains("Imported rides"), text)
        XCTAssertEqual(TripAlertWords.emptyReason(learnTrips: false, trips: []), .learningOff)
        XCTAssertEqual(TripAlertWords.emptyReason(learnTrips: true, trips: []), .notYet)
        XCTAssertEqual(TripAlertWords.emptyReason(learnTrips: true, trips: [trip(clock(8), days: 1)]), .notYet)
        XCTAssertEqual(TripAlertWords.emptyReason(learnTrips: true, trips: [trip(clock(8), days: 2)]), .allStopped)
    }

    // The empty state's claims about which rides make a trip, checked against TripLearning itself.
    func testTheEmptyStateIsTrueToTripLearning() {
        let days = Made.weekdays(before: now, count: 2)
        func listed(_ rides: [Ride]) -> Int { TripLearning.learn(from: rides, now: now).filter { $0.days >= TripCheck.minimumDays }.count }
        let wait = TripLearning.clusterGapMinutes
        let usual = clock(8, 10)
        func rides(_ minutes: [Int], stop: String = "Colfax & Speer", stopId: String = "S6", route: String = "15",
                   direction: String = "Eastbound", origin: RideOrigin = .tapped) -> [Ride] {
            zip(days, minutes).map { day, minute in
                Made.ride(route: route, at: Denver.date(on: day, minuteOfDay: minute), stop: stop, stopId: stopId,
                          direction: direction, origin: origin)
            }
        }
        // Two different days, same route, direction and stop, within the gap: a trip.
        XCTAssertEqual(listed(rides([usual, usual + wait])), 1)
        // Further apart than that: two trips, each ridden once.
        XCTAssertEqual(listed(rides([usual, usual + wait + 1])), 0)
        // A different stop, route or direction on the second day: not the same trip.
        let moved = [rides([usual, usual])[0], rides([usual, usual], stop: "Colfax & Grant", stopId: "S7")[1]]
        XCTAssertEqual(listed(moved), 0)
        let mixed = [rides([usual, usual])[0], rides([usual, usual], route: "20")[1]]
        XCTAssertEqual(listed(mixed), 0)
        let turned = [rides([usual, usual])[0], rides([usual, usual], direction: "Westbound")[1]]
        XCTAssertEqual(listed(turned), 0)
        // The same day twice is one day.
        let once = [rides([usual, usual])[0], rides([usual + 5, usual])[0]]
        XCTAssertEqual(listed(once), 0)
        // Imported rides do not count, and neither does a ride with no stop or with a guessed route.
        XCTAssertEqual(listed(rides([usual, usual], origin: .imported)), 0)
        var noStop = rides([usual, usual])
        noStop[1].boardingStop = nil
        XCTAssertEqual(listed(noStop), 0)
        var guessed = rides([usual, usual])
        guessed[1].routeGuessed = true
        XCTAssertEqual(listed(guessed), 0)
        // A weekday ride and a Saturday ride are different kinds of day.
        let saturday = Made.ride(at: Made.denver(2026, 12, 26, 8, 10))
        XCTAssertEqual(listed([rides([usual, usual])[0], saturday]), 0)
    }

    func testNothingTheListSaysNamesATool() {
        let item = WatchedTrip(trip: trip(clock(17, 10)), expected: now, window: CheckWindow(start: now, end: now), sending: [], silence: .noStop)
        var words = [TripAlertWords.header, TripAlertWords.line(for: item, settings: AlertSettings()), TripAlertWords.usual(item.trip)]
        for reason in [TripAlertWords.Empty.learningOff, .allStopped, .notYet] { words.append(TripAlertWords.empty(reason)) }
        for checking in [TripAlertWords.Checking.denied, .whileOpen, .closedToo] { words.append(TripAlertWords.footer(delayMinutes: 5, checking: checking)) }
        for text in words {
            let lower = text.lowercased()
            XCTAssertFalse(lower.contains("myride"), text)
            XCTAssertFalse(lower.contains("web page"), text)
            XCTAssertFalse(lower.contains("masabi"), text)
        }
    }
}

// When a card ends without the app able to update it: the clock alone, a feed that answers late or not at all, a late
// vehicle whose time keeps moving, the removal time handed to iOS, and what a relaunch does.
final class RideEndingTests: XCTestCase {
    let now = Date(timeIntervalSince1970: 10_000)

    private func state(_ seconds: TimeInterval, role: RideActivityState.StopRole = .picked, reported: TimeInterval = -10,
                       canceled: Bool = false) -> RideActivityState {
        let predicted = now.addingTimeInterval(seconds)
        return RideActivityState(scheduled: predicted.addingTimeInterval(-120), predicted: predicted,
                                 reportedAt: now.addingTimeInterval(reported), basis: .live, stopName: "Colfax & Speer",
                                 role: role, stopsAway: 2, canceled: canceled)
    }

    private func answer(_ seconds: TimeInterval?, at age: TimeInterval = 5, trip: String = "T9") -> StopObservation {
        let departures = seconds.map { [TripDeparture(tripId: trip, route: "15", scheduled: nil,
                                                      predicted: now.addingTimeInterval($0), canceled: false)] } ?? []
        return StopObservation(stopKey: "S3", departures: departures, observedAt: now.addingTimeInterval(-age))
    }

    // MARK: The clock alone

    func testTheRidersStopEndsAsArrivedWhenItsLastKnownTimeIsMoreThanFiveMinutesPast() {
        XCTAssertNil(RideActivityFeed.overdue(state(-300), now: now))
        XCTAssertEqual(RideActivityFeed.overdue(state(-301), now: now), .arrived)
        XCTAssertNil(RideActivityFeed.overdue(state(60), now: now))
        var near = state(-301)
        near.role = .nearYou
        XCTAssertEqual(RideActivityFeed.overdue(near, now: now), .arrived)
        // A canceled trip never arrives; it just ends.
        XCTAssertEqual(RideActivityFeed.overdue(state(-301, canceled: true), now: now), .vehicleGone)
    }

    func testOnlyTheVehiclesNextStopWaitsTenMinutes() {
        XCTAssertNil(RideActivityFeed.overdue(state(-600, role: .next), now: now))
        XCTAssertEqual(RideActivityFeed.overdue(state(-601, role: .next), now: now), .vehicleGone)
    }

    func testTheTimetableTimeCountsWhenThereIsNoPredictionAndNoTimeMeansNoBackstop() {
        let timetable = RideActivityState(scheduled: now.addingTimeInterval(-400), predicted: nil, reportedAt: nil,
                                          basis: .scheduleOnly, stopName: "Colfax & Speer", role: .picked)
        XCTAssertEqual(RideActivityFeed.overdue(timetable, now: now), .arrived)
        let nothing = RideActivityState(scheduled: nil, predicted: nil, reportedAt: nil, basis: .unavailable)
        XCTAssertNil(RideActivityFeed.overdue(nothing, now: now))
    }

    func testAnOldReportIsRecognised() {
        XCTAssertFalse(RideActivityFeed.looksOld(state(300, reported: -120), now: now))
        XCTAssertTrue(RideActivityFeed.looksOld(state(300, reported: -121), now: now))
        XCTAssertTrue(RideActivityFeed.looksOld(RideActivityState(scheduled: nil, predicted: nil, reportedAt: nil, basis: .live), now: now))
    }

    // MARK: One look at the light feed

    func testNoAnswerAtAllEndsTheRidersStopAfterFiveMinutesAndNotBefore() {
        let early = RideActivityFeed.afterPoll(observation: nil, tripId: "T9", previous: state(-240), now: now)
        XCTAssertEqual(early, .wait)
        let late = RideActivityFeed.afterPoll(observation: nil, tripId: "T9", previous: state(-360), now: now)
        // Past the two minutes a gone vehicle's card stays, so it goes at once.
        XCTAssertEqual(late, .arrived(state(-360), at: now.addingTimeInterval(-360), after: 0))
    }

    func testAnOldAnswerIsNoAnswer() {
        let old = answer(-200, at: 400)
        XCTAssertEqual(RideActivityFeed.afterPoll(observation: old, tripId: "T9", previous: state(-240), now: now), .wait)
        XCTAssertEqual(RideActivityFeed.afterPoll(observation: old, tripId: "T9", previous: state(-400), now: now),
                       .arrived(state(-400), at: now.addingTimeInterval(-400), after: 0))
    }

    func testTheNextStopWaitsTenMinutesWithOrWithoutAnAnswer() {
        XCTAssertEqual(RideActivityFeed.afterPoll(observation: nil, tripId: "T9", previous: state(-540, role: .next), now: now), .wait)
        XCTAssertEqual(RideActivityFeed.afterPoll(observation: nil, tripId: "T9", previous: state(-660, role: .next), now: now), .tripEnded)
        // The feed goes on listing the trip with the same time in the past: the clock still ends it.
        let listing = answer(-660)
        XCTAssertEqual(RideActivityFeed.afterPoll(observation: listing, tripId: "T9", previous: state(-660, role: .next), now: now), .tripEnded)
        // Listed with a time only a little past: shown, not ended.
        guard case .push(let shown) = RideActivityFeed.afterPoll(observation: answer(-120), tripId: "T9",
                                                                 previous: state(-120, role: .next), now: now) else {
            return XCTFail("a next stop a little past is still shown")
        }
        XCTAssertEqual(shown.predicted, now.addingTimeInterval(-120))
    }

    func testAFreshAnswerWithTheStopsTimeGoneByEndsItAsArrivedAndKeepsTheCardForTheRestOfTwoMinutes() {
        let result = RideActivityFeed.afterPoll(observation: answer(-90), tripId: "T9", previous: state(100), now: now)
        guard case .arrived(let last, let time, let after) = result else { return XCTFail("expected arrived, got \(result)") }
        XCTAssertEqual(time, now.addingTimeInterval(-90))
        XCTAssertEqual(last.predicted, time)
        XCTAssertEqual(after, 30)
        // A fresh answer that no longer lists the trip says the same.
        XCTAssertEqual(RideActivityFeed.afterPoll(observation: answer(nil), tripId: "T9", previous: state(-90), now: now),
                       .arrived(state(-90), at: now.addingTimeInterval(-90), after: 30))
        // Not yet a minute past: still shown as due.
        guard case .push = RideActivityFeed.afterPoll(observation: answer(-30), tripId: "T9", previous: state(100), now: now) else {
            return XCTFail("within the minute it is still shown")
        }
    }

    func testALateVehicleWhoseTimeKeepsMovingLaterIsNeverEndedEarly() {
        // Predicted five minutes ago, and every look finds the prediction a little later than the clock: it is always pushed.
        var previous = state(-400)
        for step in 0..<12 {
            let clock = now.addingTimeInterval(TimeInterval(step) * 60)
            let moved = StopObservation(stopKey: "S3", departures: [TripDeparture(tripId: "T9", route: "15", scheduled: nil,
                                        predicted: clock.addingTimeInterval(150), canceled: false)],
                                        observedAt: clock.addingTimeInterval(-5))
            let result = RideActivityFeed.afterPoll(observation: moved, tripId: "T9", previous: previous, now: clock)
            guard case .push(let next) = result else { return XCTFail("step \(step) ended a late vehicle: \(result)") }
            XCTAssertEqual(next.predicted, clock.addingTimeInterval(150))
            previous = next
        }
        // The same vehicle with the feed down: nothing moves the time, so five minutes after it the clock ends it.
        let silent = now.addingTimeInterval(11 * 60 + 150 + 301)
        XCTAssertEqual(RideActivityFeed.afterPoll(observation: nil, tripId: "T9", previous: previous, now: silent),
                       .arrived(previous, at: previous.predicted!, after: 0))
    }

    func testACanceledTripEndsPlainlyAfterFiveMinutes() {
        XCTAssertEqual(RideActivityFeed.afterPoll(observation: nil, tripId: "T9", previous: state(-200, canceled: true), now: now), .wait)
        XCTAssertEqual(RideActivityFeed.afterPoll(observation: nil, tripId: "T9", previous: state(-301, canceled: true), now: now), .tripEnded)
    }

    // MARK: Handing the card to iOS

    func testTheRemovalTimeIsTwoMinutesAfterTheStopsTime() {
        XCTAssertEqual(RideActivityFeed.ending(for: state(600), now: now), .at(now.addingTimeInterval(720)))
        // The timetable when there is no prediction; the arrival when it has happened.
        let timetable = RideActivityState(scheduled: now.addingTimeInterval(900), predicted: nil, reportedAt: nil,
                                          basis: .scheduleOnly, stopName: "Colfax & Speer", role: .picked)
        XCTAssertEqual(RideActivityFeed.ending(for: timetable, now: now), .at(now.addingTimeInterval(1020)))
        let arrived = RideActivityFeed.arrived(state(600), at: now.addingTimeInterval(-60), now: now)
        XCTAssertEqual(RideActivityFeed.ending(for: arrived, now: now), .at(now.addingTimeInterval(60)))
    }

    func testACardWhoseTimeAndGraceHavePassedIsRemovedAtOnce() {
        XCTAssertEqual(RideActivityFeed.ending(for: state(-119), now: now), .at(now.addingTimeInterval(1)))
        XCTAssertEqual(RideActivityFeed.ending(for: state(-120), now: now), .immediately)
        XCTAssertEqual(RideActivityFeed.ending(for: state(-3000), now: now), .immediately)
    }

    func testTheRemovalTimeStaysInsideTheFourHoursIosAllows() {
        XCTAssertLessThan(RideActivityFeed.dismissalWindow, 4 * 3600)
        XCTAssertEqual(RideActivityFeed.ending(for: state(6 * 3600), now: now), .at(now.addingTimeInterval(RideActivityFeed.dismissalWindow)))
        XCTAssertEqual(RideActivityFeed.ending(for: state(3 * 3600), now: now), .at(now.addingTimeInterval(3 * 3600 + 120)))
    }

    func testACardWithNoTimeAtAllIsStillGivenARemovalTime() {
        let nothing = RideActivityState(scheduled: nil, predicted: nil, reportedAt: nil, basis: .unavailable)
        XCTAssertEqual(RideActivityFeed.ending(for: nothing, now: now), .at(now.addingTimeInterval(RideActivityFeed.unknownTimeHold)))
    }

    func testEndingTheCardItselfIsNotTheRiderDismissingIt() {
        // The system reports "ended" for the app's own end; only the card going away ends the following.
        XCTAssertFalse(RideActivityFeed.endsFollowing(.ended, handedOff: true))
        XCTAssertTrue(RideActivityFeed.endsFollowing(.dismissed, handedOff: true))
        XCTAssertTrue(RideActivityFeed.endsFollowing(.ended, handedOff: false))
        XCTAssertTrue(RideActivityFeed.endsFollowing(.dismissed, handedOff: false))
    }

    // MARK: Coming back

    func testAnActiveCardLongPastItsStopIsEndedAtOnceOnRelaunch() {
        XCTAssertEqual(RideActivityFeed.relaunch(state: state(-400), handedOffUntil: nil, now: now), .endNow)
        XCTAssertEqual(RideActivityFeed.relaunch(state: state(-200), handedOffUntil: nil, now: now), .keep)
        XCTAssertEqual(RideActivityFeed.relaunch(state: state(300), handedOffUntil: nil, now: now), .keep)
        XCTAssertEqual(RideActivityFeed.relaunch(state: state(-601, role: .next), handedOffUntil: nil, now: now), .endNow)
        XCTAssertEqual(RideActivityFeed.relaunch(state: state(-500, role: .next), handedOffUntil: nil, now: now), .keep)
    }

    func testACardTheAppEndedIsReplacedByANewOneOnlyBeforeItsRemovalTime() {
        let until = now.addingTimeInterval(600)
        XCTAssertEqual(RideActivityFeed.relaunch(state: state(480), handedOffUntil: until, now: now), .resume)
        XCTAssertEqual(RideActivityFeed.relaunch(state: state(-60), handedOffUntil: until, now: now), .resume)
        XCTAssertEqual(RideActivityFeed.relaunch(state: state(480), handedOffUntil: now, now: now), .endNow)
        XCTAssertEqual(RideActivityFeed.relaunch(state: state(480), handedOffUntil: now.addingTimeInterval(-1), now: now), .endNow)
    }

    // MARK: What the phone keeps

    func testTheRidersStopIsKeptAndErased() throws {
        let defaults = try XCTUnwrap(UserDefaults(suiteName: "RideEndingTests"))
        defaults.removePersistentDomain(forName: "RideEndingTests")
        defer { defaults.removePersistentDomain(forName: "RideEndingTests") }
        XCTAssertNil(FollowMemoryStore.load(defaults))
        let memory = FollowMemory(activityId: "A1", stopSequence: 12, locked: 14, onBus: true, removal: now.addingTimeInterval(600))
        FollowMemoryStore.save(memory, to: defaults)
        XCTAssertEqual(FollowMemoryStore.load(defaults), memory)
        let bare = FollowMemory(activityId: "A2", stopSequence: nil, locked: nil)
        FollowMemoryStore.save(bare, to: defaults)
        XCTAssertEqual(FollowMemoryStore.load(defaults), bare)
        XCTAssertFalse(try XCTUnwrap(FollowMemoryStore.load(defaults)).onBus)
        FollowMemoryStore.clear(defaults)
        XCTAssertNil(FollowMemoryStore.load(defaults))
    }
}
