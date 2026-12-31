import XCTest
#if canImport(RTDLiveMap)
@testable import RTDLiveMap
#else
@testable import RidesCore
#endif

final class AlertDecisionTests: XCTestCase {
    let now = Made.denver(2026, 12, 30, 7, 58)
    let expected = Made.denver(2026, 12, 30, 8, 10)

    private func trip() -> LearnedTrip {
        let days = Made.weekdays(before: now, count: 10)
        return TripLearning.learn(from: Made.commute(on: days), now: now)[0]
    }

    private func at(_ hour: Int, _ minute: Int) -> Date { Made.denver(2026, 12, 30, hour, minute) }

    private func departure(_ id: String, scheduled: Date?, predicted: Date?, route: String = "15", canceled: Bool = false) -> TripDeparture {
        TripDeparture(tripId: id, route: route, scheduled: scheduled, predicted: predicted, canceled: canceled)
    }

    private func observation(_ departures: [TripDeparture], age: TimeInterval = 20) -> StopObservation {
        StopObservation(stopKey: "id:S6", departures: departures, observedAt: now.addingTimeInterval(-age))
    }

    private func input(_ departures: [TripDeparture]?, age: TimeInterval = 20, tracked: String? = nil) -> AlertInput {
        var settings = AlertSettings()
        settings.notifications = true
        return AlertInput(trip: trip(), expected: expected, trackedTripId: tracked,
                          observation: departures.map { observation($0, age: age) }, now: now, settings: settings)
    }

    private func message(_ result: AlertResult) -> AlertMessage? {
        if case .send(let message) = result.decision { return message }
        return nil
    }

    func testEverythingIsOffUntilTheRiderTurnsItOn() {
        var off = input([departure("T1", scheduled: expected, predicted: at(8, 25))])
        off.settings.notifications = false
        XCTAssertEqual(AlertEngine.decide(off).decision, .hold(.turnedOff))
    }

    func testDelayThatChangesWhenToLeave() throws {
        let late = input([departure("T1", scheduled: expected, predicted: at(8, 22))])
        let result = AlertEngine.decide(late)
        let sent = try XCTUnwrap(message(result))
        XCTAssertEqual(sent.kind, .delay)
        XCTAssertTrue(sent.title.contains("12 min late"), sent.title)
        XCTAssertTrue(sent.body.contains("8:22 AM"), sent.body)
        XCTAssertEqual(result.matched?.tripId, "T1")
    }

    func testNoDuplicateAlerts() throws {
        var again = input([departure("T1", scheduled: expected, predicted: at(8, 22))])
        let first = try XCTUnwrap(message(AlertEngine.decide(again)))
        again.sent = [first.key]
        XCTAssertEqual(AlertEngine.decide(again).decision, .hold(.alreadySent))
        // A delay that grows into the next bucket is news.
        var worse = input([departure("T1", scheduled: expected, predicted: at(8, 31))])
        worse.sent = [first.key]
        XCTAssertNotNil(message(AlertEngine.decide(worse)))
    }

    func testSmallDelayIsOnTrackAndNeverSaysOnTime() {
        let result = AlertEngine.decide(input([departure("T1", scheduled: expected, predicted: at(8, 12))]))
        XCTAssertEqual(result.decision, .hold(.onTrack))
    }

    func testStaleFeedIsSilence() {
        let result = AlertEngine.decide(input([departure("T1", scheduled: expected, predicted: at(8, 30))], age: 400))
        XCTAssertEqual(result.decision, .hold(.staleData))
        let canceled = AlertEngine.decide(input([departure("T1", scheduled: expected, predicted: nil, canceled: true)], age: 400, tracked: "T1"))
        XCTAssertEqual(canceled.decision, .hold(.staleData))
    }

    func testNoDataAndNoPredictionAreSilence() {
        XCTAssertEqual(AlertEngine.decide(input(nil)).decision, .hold(.noObservation))
        XCTAssertEqual(AlertEngine.decide(input([])).decision, .hold(.noMatchingDeparture))
        XCTAssertEqual(AlertEngine.decide(input([departure("T1", scheduled: expected, predicted: nil)])).decision, .hold(.noPrediction))
    }

    func testCancellationNeedsTheFeedToSayCanceled() throws {
        let said = input([departure("T1", scheduled: expected, predicted: nil, canceled: true),
                          departure("T2", scheduled: at(8, 25), predicted: at(8, 26))], tracked: "T1")
        let sent = try XCTUnwrap(message(AlertEngine.decide(said)))
        XCTAssertEqual(sent.kind, .canceled)
        XCTAssertTrue(sent.body.contains("8:26 AM"), sent.body)
        // A trip that is simply missing from the answer is not a cancellation.
        let missing = input([departure("T2", scheduled: at(8, 25), predicted: at(8, 26))], tracked: "T1")
        XCTAssertNil(message(AlertEngine.decide(missing)))
    }

    func testBetterAlternativeIsOfferedWhenItLeavesSooner() throws {
        let both = input([departure("T1", scheduled: expected, predicted: at(8, 22)),
                          departure("T2", scheduled: at(8, 16), predicted: at(8, 16))])
        let sent = try XCTUnwrap(message(AlertEngine.decide(both)))
        XCTAssertEqual(sent.kind, .alternative)
        XCTAssertEqual(sent.tripId, "T2")
        XCTAssertTrue(sent.body.contains("8:16 AM"), sent.body)
    }

    func testOtherRoutesAreIgnored() {
        let other = input([departure("X1", scheduled: expected, predicted: at(8, 30), route: "20")])
        XCTAssertEqual(AlertEngine.decide(other).decision, .hold(.noMatchingDeparture))
    }

    func testQuietHoursAcrossMidnight() {
        XCTAssertTrue(AlertEngine.inQuietHours(at(23, 30), start: 22 * 60, end: 6 * 60))
        XCTAssertTrue(AlertEngine.inQuietHours(at(5, 59), start: 22 * 60, end: 6 * 60))
        XCTAssertFalse(AlertEngine.inQuietHours(at(6, 0), start: 22 * 60, end: 6 * 60))
        XCTAssertFalse(AlertEngine.inQuietHours(at(12, 0), start: 22 * 60, end: 6 * 60))
        XCTAssertFalse(AlertEngine.inQuietHours(at(3, 0), start: 0, end: 0))
        var quiet = input([departure("T1", scheduled: expected, predicted: at(8, 25))])
        quiet.settings.quietStart = 7 * 60
        quiet.settings.quietEnd = 9 * 60
        XCTAssertEqual(AlertEngine.decide(quiet).decision, .hold(.quietHours))
    }

    func testNotTodayBoardedAndNotDueYet() {
        var dismissed = input([departure("T1", scheduled: expected, predicted: at(8, 25))])
        dismissed.dismissedToday = true
        XCTAssertEqual(AlertEngine.decide(dismissed).decision, .hold(.notToday))
        var boarded = input([departure("T1", scheduled: expected, predicted: at(8, 25))])
        boarded.boarded = true
        XCTAssertEqual(AlertEngine.decide(boarded).decision, .hold(.riderBoarded))
        var early = input([departure("T1", scheduled: expected, predicted: at(8, 25))])
        early.now = at(5, 0)
        XCTAssertEqual(AlertEngine.decide(early).decision, .hold(.notDueYet))
    }

    func testScheduleOnlyDeparturesAreNotLateOrOnTime() {
        // Prediction missing everywhere: the engine must not call this on time.
        let result = AlertEngine.decide(input([departure("T1", scheduled: expected, predicted: nil)]))
        XCTAssertEqual(result.decision, .hold(.noPrediction))
    }
}

final class RideActivityTextTests: XCTestCase {
    let now = Made.denver(2026, 12, 30, 8, 0)

    func testLiveLateTripShowsCountdownAndBothTimes() {
        let state = RideActivityState(scheduled: Made.denver(2026, 12, 30, 8, 10), predicted: Made.denver(2026, 12, 30, 8, 22),
                                      reportedAt: now.addingTimeInterval(-20), basis: .live)
        let display = RideActivityDisplay.make(state, isStale: false, now: now)
        XCTAssertEqual(display.status, "12 min late")
        XCTAssertEqual(display.target, state.predicted)
        XCTAssertTrue(display.current)
        XCTAssertEqual(display.detail, "Predicted 8:22 AM · scheduled 8:10 AM")
    }

    func testOldDataIsNeverShownAsCurrent() {
        let state = RideActivityState(scheduled: Made.denver(2026, 12, 30, 8, 10), predicted: Made.denver(2026, 12, 30, 8, 12),
                                      reportedAt: now.addingTimeInterval(-300), basis: .live)
        for stale in [true, false] {   // stale by the system's clock, or by the report time alone
            let display = RideActivityDisplay.make(state, isStale: stale, now: now)
            XCTAssertNil(display.target, "no ticking countdown on old data")
            XCTAssertFalse(display.current)
            XCTAssertEqual(display.status, "Not updated")
            XCTAssertTrue(display.headline.hasPrefix("Last known"))
            XCTAssertEqual(display.detail, "Last updated 5 min ago")
        }
        var unknown = state
        unknown.reportedAt = nil
        XCTAssertFalse(RideActivityDisplay.make(unknown, isStale: false, now: now).current)
    }

    func testScheduleOnlyIsLabelledAndCanceledIsPlain() {
        let scheduled = RideActivityState(scheduled: Made.denver(2026, 12, 30, 8, 10), predicted: nil, reportedAt: nil, basis: .scheduleOnly)
        let display = RideActivityDisplay.make(scheduled, isStale: false, now: now)
        XCTAssertEqual(display.headline, "Scheduled 8:10 AM")
        XCTAssertEqual(display.status, "Schedule only")
        XCTAssertFalse(display.current)
        var canceled = scheduled
        canceled.canceled = true
        XCTAssertEqual(RideActivityDisplay.make(canceled, isStale: false, now: now).headline, "Canceled")
    }

    func testStaleDateIsTwoMinutesAfterTheReport() {
        let state = RideActivityState(scheduled: nil, predicted: nil, reportedAt: now, basis: .live)
        XCTAssertEqual(state.staleDate, now.addingTimeInterval(120))
    }

    func testRideLinkRoundTrip() throws {
        let url = try XCTUnwrap(RideLink.url(vehicle: "6142", trip: "trip 9/1", stopSequence: 10))
        XCTAssertEqual(RideLink.parse(url), RideLink.Target(vehicle: "6142", trip: "trip 9/1", stopSequence: 10))
        XCTAssertNil(RideLink.parse(URL(string: "https://example.com/ride?vehicle=1")!))
        XCTAssertNil(RideLink.parse(URL(string: "rtdlivemap://ride?trip=1")!))
    }
}
