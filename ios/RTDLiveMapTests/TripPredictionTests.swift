import XCTest
#if canImport(RTDLiveMap)
@testable import RTDLiveMap
#else
@testable import RidesCore
#endif

final class TripPredictionTests: XCTestCase {
    // Wednesday, December 30, 2026, two minutes before the 8:00 window opens for an 8:10 bus.
    let now = Made.denver(2026, 12, 30, 7, 58)

    private func learned(_ rides: [Ride], at date: Date? = nil, calendar: ServiceCalendar = ServiceCalendar()) -> [LearnedTrip] {
        TripLearning.learn(from: rides, now: date ?? now, calendar: calendar)
    }

    private func commute(days: Int = 10) -> [Ride] {
        Made.commute(on: Made.weekdays(before: now, count: days))
    }

    private func context(_ date: Date? = nil) -> PredictionContext { PredictionContext(now: date ?? now) }

    func testNormalCommuteOpensOnTheLikelyTrip() throws {
        let trips = learned(commute())
        XCTAssertEqual(trips.count, 1)
        XCTAssertEqual(trips[0].days, 10)
        XCTAssertEqual(trips[0].serviceDay, .weekday)
        XCTAssertEqual(trips[0].minuteOfDay, 8 * 60 + 10, accuracy: 3)
        guard case .open(let pick) = TripPrediction.predict(trips, context()) else { return XCTFail("expected to open") }
        XCTAssertEqual(pick.trip.route, "15")
        XCTAssertTrue(pick.why.contains("Route 15 eastbound from Colfax & Speer"), pick.why)
        XCTAssertTrue(pick.why.contains("8:1"), pick.why)
        // The banner already names the stop, so its shorter sentence leaves the stop out and keeps everything else.
        XCTAssertFalse(pick.shortWhy.contains("Colfax & Speer"), pick.shortWhy)
        XCTAssertTrue(pick.shortWhy.hasPrefix("You took Route 15 eastbound "), pick.shortWhy)
        XCTAssertEqual(pick.shortWhy, pick.why.replacingOccurrences(of: " from Colfax & Speer", with: ""))
    }

    func testNothingBeforeTheWindowOrOnTheWrongKindOfDay() {
        let trips = learned(commute())
        XCTAssertEqual(TripPrediction.predict(trips, context(Made.denver(2026, 12, 30, 6, 0))), .none(.nothingDueNow))
        XCTAssertEqual(TripPrediction.predict(trips, context(Made.denver(2026, 12, 26, 7, 58))), .none(.nothingDueNow))  // Saturday
        XCTAssertEqual(TripPrediction.predict(trips, context(Made.denver(2026, 12, 30, 9, 30))), .none(.nothingDueNow)) // long gone
    }

    func testSkippedDaysStillMakeAStrongMatch() {
        let days = Made.weekdays(before: now, count: 10).enumerated().filter { $0.offset % 2 == 1 }.map(\.element)
        let trips = learned(Made.commute(on: days))
        XCTAssertEqual(trips[0].days, 5)
        guard case .open = TripPrediction.predict(trips, context()) else { return XCTFail("five rides over two weeks is a routine") }
    }

    func testTooFewRidesIsNotARoutine() {
        let trips = learned(commute(days: 2))
        XCTAssertEqual(TripPrediction.predict(trips, context()), .none(.weakMatch))
        XCTAssertEqual(TripPrediction.predict([], context()), .none(.noLearnedTrips))
    }

    func testGuessedAndUnresolvedRidesAreNeverLearned() {
        let days = Made.weekdays(before: now, count: 8)
        var rides = Made.commute(on: days).map { ride -> Ride in var copy = ride; copy.routeGuessed = true; return copy }
        rides += days.map { Made.ride(route: "20", at: Denver.date(on: $0, minuteOfDay: 17 * 60), stop: nil) }
        XCTAssertTrue(learned(rides).isEmpty)
    }

    func testRecentRepeatsOutweighOldOnes() throws {
        let recent = Made.commute(on: Made.weekdays(before: now, count: 5), route: "15")
        let oldDays = Made.weekdays(before: Denver.addDays(now, -70), count: 20)
        let old = Made.commute(on: oldDays, route: "20", stop: "Colfax & Elati", stopId: "S4")
        let trips = learned(recent + old)
        XCTAssertEqual(trips.first?.route, "15")
        guard case .open(let pick) = TripPrediction.predict(trips, context()) else { return XCTFail("the recent routine should win") }
        XCTAssertEqual(pick.trip.route, "15")
    }

    func testCloseCallOffersTwo() {
        let days = Made.weekdays(before: now, count: 10)
        let a = Made.commute(on: days, minute: 8 * 60 + 10, route: "15", stop: "Colfax & Speer", stopId: "S6")
        let b = Made.commute(on: days, minute: 8 * 60 + 14, route: "0", stop: "Broadway & 13th", stopId: "S9", direction: "Northbound")
        let trips = learned(a + b)
        guard case .offerTwo(let first, let second) = TripPrediction.predict(trips, context()) else { return XCTFail("expected two") }
        XCTAssertNotEqual(first.trip.route, second.trip.route)
    }

    func testNotTodaySilencesOnlyThatDay() {
        let trips = learned(commute())
        let key = trips[0].tripKey
        var silenced = context()
        silenced.dismissed = [DismissedTrip(key: key, minuteOfDay: trips[0].minuteOfDay, day: "2026-12-30")]
        XCTAssertEqual(TripPrediction.predict(trips, silenced), .none(.weakMatch))
        // Tomorrow it is back.
        var tomorrow = PredictionContext(now: Made.denver(2026, 12, 31, 7, 58))
        tomorrow.dismissed = silenced.dismissed
        guard case .open = TripPrediction.predict(trips, tomorrow) else { return XCTFail("not today must not last") }
    }

    func testNotTodayDoesNotSilenceTheEveningTrip() {
        let days = Made.weekdays(before: now, count: 10)
        let morning = Made.commute(on: days)
        let evening = Made.commute(on: days, minute: 17 * 60 + 30, route: "15", stop: "Colfax & Speer", stopId: "S6", direction: "Westbound")
        let trips = learned(morning + evening)
        var ask = PredictionContext(now: Made.denver(2026, 12, 30, 17, 20))
        ask.dismissed = [DismissedTrip(key: trips.first { $0.direction == "Eastbound" }!.tripKey, minuteOfDay: 490, day: "2026-12-30")]
        guard case .open(let pick) = TripPrediction.predict(trips, ask) else { return XCTFail("the evening trip is a different trip") }
        XCTAssertEqual(pick.trip.direction, "Westbound")
    }

    func testStopSuggestingBlocksEveryDay() {
        let trips = learned(commute())
        var blocked = context()
        blocked.blocked = [BlockedTrip(key: trips[0].tripKey, minuteOfDay: trips[0].minuteOfDay)]
        XCTAssertEqual(TripPrediction.predict(trips, blocked), .none(.weakMatch))
        blocked.now = Made.denver(2026, 12, 31, 7, 58)
        XCTAssertEqual(TripPrediction.predict(trips, blocked), .none(.weakMatch))
    }

    func testHolidayAndChangedScheduleDoNotUseTheWeekdayRoutine() {
        let trips = learned(commute())
        // Friday, December 25 runs Sunday service.
        XCTAssertEqual(TripPrediction.predict(trips, PredictionContext(now: Made.denver(2026, 12, 25, 7, 58))), .none(.nothingDueNow))
        var changed = PredictionContext(now: Made.denver(2026, 12, 31, 7, 58))
        changed.calendar.overrides["2026-12-31"] = .sunday
        XCTAssertEqual(TripPrediction.predict(trips, changed), .none(.nothingDueNow))
    }

    func testRiderAlreadyUsingTheMapIsNeverInterrupted() {
        var busy = context()
        busy.riderStarted = true
        XCTAssertEqual(TripPrediction.predict(learned(commute()), busy), .none(.riderStarted))
    }

    func testLocationRefusedStillWorksAndFarAwayIsWeaker() {
        let trips = learned(commute())
        var far = context()
        far.rider = GeoPoint(latitude: 39.99, longitude: -105.3)   // many kilometres away: a drive-by or another errand
        far.riderAccuracy = 30
        XCTAssertEqual(TripPrediction.predict(trips, far), .none(.weakMatch))
        var near = context()
        near.rider = GeoPoint(latitude: 39.7405, longitude: -104.9901)
        near.riderAccuracy = 30
        guard case .open(let pick) = TripPrediction.predict(trips, near) else { return XCTFail("near the stop should open") }
        XCTAssertLessThan(pick.distance ?? .infinity, 100)
        // A very rough fix says nothing either way.
        var rough = far
        rough.riderAccuracy = 2_000
        guard case .open = TripPrediction.predict(trips, rough) else { return XCTFail("a vague fix must not count against the trip") }
    }

    func testRoutineSurvivesDaylightSaving() {
        // Rides before and after the November 1 change, all at 8:10 on the wall clock.
        let after = Made.denver(2026, 11, 3, 7, 58)
        let rides = Made.commute(on: Made.weekdays(before: after, count: 10))
        let trips = TripLearning.learn(from: rides, now: after)
        XCTAssertEqual(trips.count, 1)
        guard case .open = TripPrediction.predict(trips, PredictionContext(now: after)) else { return XCTFail("DST must not shift the routine") }
    }

    func testDriveByRidesAreNotARoutine() {
        // One ride on each of two days from a stop: not enough to predict from.
        let rides = [Made.ride(at: Made.denver(2026, 12, 28, 8, 10)), Made.ride(at: Made.denver(2026, 12, 29, 8, 10))]
        XCTAssertEqual(TripPrediction.predict(learned(rides), context()), .none(.weakMatch))
    }
}
