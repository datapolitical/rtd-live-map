import Foundation
import XCTest
#if canImport(RTDLiveMap)
@testable import RTDLiveMap
#else
@testable import RidesCore
#endif

// The engine with a pretend calendar, search, planner, position, clock and notifications: no permission is asked.

final class FakeCalendar: MeetingCalendarSource {
    var state = MeetingAccess.granted
    var items = [MeetingEvent]()
    var reads = 0
    func access() -> MeetingAccess { state }
    func requestAccess() async -> Bool { state = .granted; return true }
    func calendars() -> [MeetingCalendarInfo] { [] }
    func events(from: Date, to: Date) -> [MeetingEvent] {
        reads += 1
        return items.filter { $0.start >= from && $0.start <= to }
    }
}

final class FakeFinder: MeetingPlaceFinding {
    var results = [String: [MeetingFoundPlace]]()
    var asked = [String]()
    func find(_ text: String) async -> [MeetingFoundPlace] { asked.append(text); return results[text] ?? [] }
}

final class FakePlanner: MeetingPlanning {
    var respond: (MeetingPlanRequest) -> Result<MeetingPlanAnswer, MeetingPlanFailure> = { _ in .failure(.unavailable) }
    var requests = [MeetingPlanRequest]()
    func plan(_ request: MeetingPlanRequest) async -> Result<MeetingPlanAnswer, MeetingPlanFailure> {
        requests.append(request)
        return respond(request)
    }
}

final class FakeLocator: MeetingLocating {
    var point: MeetingPoint? = MeetingPoint(lat: 39.738512, lon: -104.990512)
    func current(maxAge: TimeInterval) async -> MeetingPoint? { point }
}

final class FakeAlerts: MeetingAlerting {
    var scheduled = [(at: Date, text: MeetingAlertText, key: String)]()
    var cancels = 0
    func schedule(at: Date, text: MeetingAlertText, eventKey: String) async { scheduled.append((at, text, eventKey)) }
    func cancel() async { cancels += 1 }
}

final class FakeClock {
    var date: Date
    init(_ date: Date) { self.date = date }
    func advance(minutes: Double) { date = date.addingTimeInterval(minutes * 60) }
}

struct MeetingRig {
    let calendar = FakeCalendar()
    let finder = FakeFinder()
    let planner = FakePlanner()
    let locator = FakeLocator()
    let alerts = FakeAlerts()
    let store = MemoryMeetingStore(settings: { var s = MeetingSettings(); s.enabled = true; return s }())
    let clock = FakeClock(MeetingMade.now)
    let engine: MeetingEngine

    init() {
        let clock = self.clock
        engine = MeetingEngine(calendar: calendar, finder: finder, planner: planner, locator: locator, alerts: alerts, store: store,
                               now: { clock.date }, words: MeetingWords(zone: MeetingMade.denver))
    }

    var now: Date { clock.date }

    // A planner that answers like the relay would: trips relative to the request.
    func answer(early: (Double, Double)? = (10, 40), best: (Double, Double)? = (30, 68), tooLate: (Double, Double)? = (40, 72), live: Bool = true) {
        let base = MeetingMade.now
        func make(_ pair: (Double, Double)) -> MeetingTrip {
            MeetingMade.trip(leaves: base.addingTimeInterval(pair.0 * 60), arrives: base.addingTimeInterval(pair.1 * 60), live: live)
        }
        planner.respond = { request in
            guard request.arriveBy else { return .success(MeetingPlanAnswer(trips: [])) }
            return .success(MeetingPlanAnswer(trips: [early, best, tooLate].compactMap { $0 }.map(make)))
        }
    }
}

final class MeetingEngineTests: XCTestCase {
    func testPlansAndSetsTheAlert() async {
        let rig = MeetingRig()
        let event = MeetingMade.event()
        rig.calendar.items = [event]
        rig.answer()
        let out = await rig.engine.run(.opened)
        XCTAssertTrue(out.asked)
        XCTAssertEqual(out.shown?.record.kind, .onTime)
        XCTAssertEqual(out.shown?.record.leave, MeetingMade.now.addingTimeInterval(30 * 60))
        XCTAssertEqual(out.shown?.title, "Museum visit")
        XCTAssertEqual(out.next?.start, event.start)
        XCTAssertEqual(rig.store.record?.eventKey, event.key)
        // One request: arrive by, 5 minutes before the start, from the rounded position.
        XCTAssertEqual(rig.planner.requests.count, 1)
        let request = rig.planner.requests[0]
        XCTAssertTrue(request.arriveBy)
        XCTAssertEqual(request.time, Int(event.start.timeIntervalSince1970) - 300)
        XCTAssertEqual(request.from, MeetingPoint(lat: 39.7385, lon: -104.9905))
        XCTAssertEqual(request.to, MeetingPoint(lat: 39.7476, lon: -104.9428))
        // The alert is 5 minutes before leaving, and names nothing.
        XCTAssertEqual(rig.alerts.scheduled.count, 1)
        XCTAssertEqual(rig.alerts.scheduled[0].at, MeetingMade.now.addingTimeInterval(25 * 60))
        XCTAssertEqual(rig.alerts.scheduled[0].key, event.key)
        XCTAssertEqual(rig.alerts.scheduled[0].text.title, "Time to leave")
        XCTAssertFalse(rig.alerts.scheduled[0].text.body.contains("Museum"))
        XCTAssertEqual(rig.store.alertMark?.eventKey, event.key)
    }

    func testRequestsCarryNothingAboutTheEvent() async throws {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event(title: "Quiet Meeting With Someone", place: "Denver Museum of Nature & Science")]
        rig.answer()
        _ = await rig.engine.run(.opened)
        let text = String(decoding: try JSONEncoder().encode(rig.planner.requests[0]), as: UTF8.self)
        XCTAssertFalse(text.contains("Quiet"))
        XCTAssertFalse(text.contains("Museum"))
        XCTAssertFalse(text.contains("e1"))
    }

    func testAlertNamesTheEventOnlyWhenAsked() async {
        let rig = MeetingRig()
        rig.store.settings.showNames = true
        rig.calendar.items = [MeetingMade.event()]
        rig.answer()
        _ = await rig.engine.run(.opened)
        XCTAssertEqual(rig.alerts.scheduled.first?.text.title, "Time to leave for Museum visit")
    }

    func testNothingArrivesInTimeAsksAgainFromNow() async {
        let rig = MeetingRig()
        let event = MeetingMade.event()
        rig.calendar.items = [event]
        let base = MeetingMade.now
        rig.planner.respond = { request in
            if request.arriveBy { return .success(MeetingPlanAnswer(trips: [])) }
            return .success(MeetingPlanAnswer(trips: [MeetingMade.trip(leaves: base.addingTimeInterval(5 * 60), arrives: base.addingTimeInterval(87 * 60))]))
        }
        let out = await rig.engine.run(.opened)
        XCTAssertEqual(rig.planner.requests.map { $0.arriveBy }, [true, false])
        XCTAssertEqual(rig.planner.requests[1].time, Int(MeetingMade.now.timeIntervalSince1970))
        XCTAssertEqual(out.shown?.record.kind, .late)
        XCTAssertEqual(out.shown?.record.lateBy ?? 0, 12 * 60, accuracy: 0.5)
        XCTAssertTrue(rig.alerts.scheduled.isEmpty)
    }

    func testNoTripAtAll() async {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event()]
        rig.planner.respond = { _ in .success(MeetingPlanAnswer(trips: [])) }
        let out = await rig.engine.run(.opened)
        XCTAssertEqual(out.shown?.record.kind, .noTrip)
        XCTAssertNil(out.shown?.record.trip)
        XCTAssertTrue(rig.alerts.scheduled.isEmpty)
    }

    func testWalkingAloneIsReportedAsWalk() async {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event()]
        let walk = MeetingMade.walkOnly(leaves: MeetingMade.now.addingTimeInterval(40 * 60), minutes: 25)
        rig.planner.respond = { _ in .success(MeetingPlanAnswer(trips: [walk])) }
        let out = await rig.engine.run(.opened)
        XCTAssertEqual(out.shown?.record.kind, .walk)
        XCTAssertEqual(rig.alerts.scheduled.count, 1)
    }

    func testAlreadyThereNeedsNoTrip() async {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event()]
        rig.locator.point = MeetingPoint(lat: 39.7480, lon: -104.9430)      // about 50 m away
        rig.answer()
        let out = await rig.engine.run(.opened)
        XCTAssertTrue(out.here)
        XCTAssertNil(out.shown)
        XCTAssertTrue(rig.planner.requests.isEmpty)
    }

    func testPlanAndAlertAreDroppedOnceTheRiderIsThere() async {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event()]
        rig.answer()
        _ = await rig.engine.run(.opened)
        XCTAssertNotNil(rig.store.record)
        rig.clock.advance(minutes: 2)
        rig.locator.point = MeetingPoint(lat: 39.7478, lon: -104.9429)
        let out = await rig.engine.run(.opened)
        XCTAssertTrue(out.here)
        XCTAssertNil(rig.store.record)
        XCTAssertNil(rig.store.alertMark)
        XCTAssertEqual(rig.alerts.cancels, 1)
    }

    func testBusyRelayIsObeyed() async {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event()]
        rig.planner.respond = { _ in .failure(.busy(retryAfter: 120)) }
        var out = await rig.engine.run(.opened)
        XCTAssertEqual(rig.planner.requests.count, 1)
        XCTAssertEqual(out.retryUntil, MeetingMade.now.addingTimeInterval(120))
        rig.clock.advance(minutes: 1.5)
        rig.answer()
        out = await rig.engine.run(.opened)
        XCTAssertEqual(rig.planner.requests.count, 1, "still inside the wait")
        rig.clock.advance(minutes: 1)
        out = await rig.engine.run(.opened)
        XCTAssertEqual(rig.planner.requests.count, 2)
        XCTAssertEqual(out.shown?.record.kind, .onTime)
        XCTAssertNil(rig.store.retryUntil)
    }

    func testBusyWaitIsCapped() async {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event()]
        rig.planner.respond = { _ in .failure(.busy(retryAfter: 86_400)) }
        _ = await rig.engine.run(.opened)
        XCTAssertEqual(rig.store.retryUntil, MeetingMade.now.addingTimeInterval(900))
    }

    func testNeverAsksTwiceInAMinute() async {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event()]
        rig.answer()
        _ = await rig.engine.run(.opened)
        rig.clock.advance(minutes: 0.5)
        let again = await rig.engine.run(.opened)
        XCTAssertEqual(rig.planner.requests.count, 1)
        XCTAssertFalse(again.asked)
        XCTAssertNotNil(again.shown, "the last answer still shows")
        rig.clock.advance(minutes: 0.6)
        let third = await rig.engine.run(.opened)
        XCTAssertTrue(third.asked)
    }

    func testAnOldAnswerStaysWhenThePlannerStopsAnswering() async {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event()]
        rig.answer()
        _ = await rig.engine.run(.opened)
        let kept = rig.store.record
        rig.clock.advance(minutes: 6)
        rig.planner.respond = { _ in .failure(.unavailable) }
        let out = await rig.engine.run(.opened)
        XCTAssertTrue(out.asked)
        XCTAssertEqual(out.shown?.record, kept)
        XCTAssertEqual(rig.store.record, kept)
        let text = MeetingWords(zone: MeetingMade.denver).banner(out.shown!, now: rig.now)
        XCTAssertTrue(text.detail.contains("scheduled · as of"), text.detail)
    }

    func testUnavailableWithNothingKeptShowsTheBackup() async {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event()]
        let out = await rig.engine.run(.opened)
        XCTAssertEqual(out.shown?.record.kind, .unavailable)
        XCTAssertTrue(MeetingWords(zone: MeetingMade.denver).banner(out.shown!, now: rig.now).offersMaps)
    }

    func testOutsideTheAreaIsRemembered() async {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event()]
        rig.planner.respond = { _ in .failure(.outsideArea) }
        let out = await rig.engine.run(.opened)
        XCTAssertEqual(out.shown?.record.kind, .outsideArea)
    }

    func testSwitchedOffOrRefusedTouchesNothing() async {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event()]
        rig.answer()
        rig.store.settings.enabled = false
        var out = await rig.engine.run(.opened)
        XCTAssertFalse(out.enabled)
        XCTAssertEqual(rig.calendar.reads, 0)
        rig.store.settings.enabled = true
        rig.calendar.state = .refused
        out = await rig.engine.run(.opened)
        XCTAssertEqual(out.access, .refused)
        XCTAssertEqual(rig.calendar.reads, 0)
        XCTAssertTrue(rig.planner.requests.isEmpty)
    }

    func testDismissingRemovesThePlanAndTheAlertForThatEventOnly() async {
        let rig = MeetingRig()
        let first = MeetingMade.event("first", in: 75), second = MeetingMade.event("second", in: 200)
        rig.calendar.items = [first, second]
        rig.answer()
        _ = await rig.engine.run(.opened)
        await rig.engine.dismiss(eventKey: first.key)
        XCTAssertNil(rig.store.record)
        XCTAssertNil(rig.store.alertMark)
        XCTAssertEqual(rig.alerts.cancels, 1)
        rig.clock.advance(minutes: 2)
        let out = await rig.engine.run(.opened)
        XCTAssertEqual(out.next?.key, second.key)
    }

    func testAMovedEventReplacesTheAlert() async {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event("meet", in: 75)]
        rig.answer()
        _ = await rig.engine.run(.opened)
        XCTAssertEqual(rig.alerts.scheduled.count, 1)
        rig.clock.advance(minutes: 2)
        rig.calendar.items = [MeetingMade.event("meet", in: 135, from: MeetingMade.now)]       // same id, an hour later
        rig.planner.respond = { request in
            let leaves = Date(timeIntervalSince1970: Double(request.time) - 40 * 60)
            return .success(MeetingPlanAnswer(trips: [MeetingMade.trip(leaves: leaves, arrives: Date(timeIntervalSince1970: Double(request.time) - 60))]))
        }
        let out = await rig.engine.run(.calendarChanged)
        XCTAssertEqual(rig.alerts.cancels, 1)
        XCTAssertEqual(rig.alerts.scheduled.count, 2)
        XCTAssertEqual(out.shown?.record.eventStart, MeetingMade.now.addingTimeInterval(135 * 60))
        XCTAssertGreaterThan(rig.alerts.scheduled[1].at, rig.alerts.scheduled[0].at)
    }

    func testACanceledEventRemovesItsAlert() async {
        let rig = MeetingRig()
        var event = MeetingMade.event()
        rig.calendar.items = [event]
        rig.answer()
        _ = await rig.engine.run(.opened)
        event.canceled = true
        rig.calendar.items = [event]
        rig.clock.advance(minutes: 2)
        let out = await rig.engine.run(.calendarChanged)
        XCTAssertNil(out.shown)
        XCTAssertNil(rig.store.record)
        XCTAssertEqual(rig.alerts.cancels, 1)
    }

    func testPlaceIsLookedUpWhenThereIsNoPin() async {
        let rig = MeetingRig()
        var event = MeetingMade.event(point: nil)
        event.locationText = "Denver Museum of Nature & Science\n2001 Colorado Blvd"
        rig.calendar.items = [event]
        rig.finder.results["Denver Museum of Nature & Science, 2001 Colorado Blvd"] = [MeetingFoundPlace(name: "Museum", point: MeetingMade.museum)]
        rig.answer()
        var out = await rig.engine.run(.opened)
        XCTAssertEqual(out.shown?.record.destination, MeetingMade.museum)
        XCTAssertEqual(rig.finder.asked.count, 1)
        rig.clock.advance(minutes: 2)
        out = await rig.engine.run(.opened)
        XCTAssertEqual(rig.finder.asked.count, 1, "found once, then remembered")
    }

    func testAPlaceThatCannotBeFoundIsListedAndTheNextEventIsUsed() async {
        let rig = MeetingRig()
        var vague = MeetingMade.event("vague", title: "Lunch", in: 40, place: "The usual place", point: nil)
        vague.locationText = "The usual place"
        let good = MeetingMade.event("good", in: 100)
        rig.calendar.items = [vague, good]
        rig.finder.results["The usual place"] = [MeetingFoundPlace(name: "A", point: MeetingMade.museum),
                                                  MeetingFoundPlace(name: "B", point: MeetingPoint(lat: 39.6, lon: -104.8))]
        rig.answer()
        var out = await rig.engine.run(.opened)
        XCTAssertEqual(out.missing.map { $0.key }, [vague.key])
        XCTAssertEqual(out.missing.first?.title, "Lunch")
        XCTAssertEqual(out.next?.key, good.key)
        rig.clock.advance(minutes: 2)
        out = await rig.engine.run(.opened)
        XCTAssertEqual(rig.finder.asked.count, 1, "no new search for 15 minutes")
        XCTAssertEqual(out.missing.count, 1)
    }

    func testNoPositionKeepsWhatItHas() async {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event()]
        rig.answer()
        _ = await rig.engine.run(.opened)
        rig.clock.advance(minutes: 2)
        rig.locator.point = nil
        let out = await rig.engine.run(.opened)
        XCTAssertFalse(out.asked)
        XCTAssertNotNil(out.shown)
        XCTAssertEqual(rig.planner.requests.count, 1)
    }

    func testAnEventAcrossMidnightAsksForTheRightMoment() async {
        let rig = MeetingRig()
        let night = MeetingMade.at(2026, 12, 8, 23, 30)
        rig.clock.date = night
        let event = MeetingMade.event(in: 60, from: night)          // 12:30 am the next day
        rig.calendar.items = [event]
        rig.answer(early: nil, best: nil, tooLate: nil)
        rig.planner.respond = { request in
            .success(MeetingPlanAnswer(trips: [MeetingMade.trip(leaves: Date(timeIntervalSince1970: Double(request.time) - 40 * 60), arrives: Date(timeIntervalSince1970: Double(request.time) - 5 * 60))]))
        }
        let out = await rig.engine.run(.opened)
        XCTAssertEqual(rig.planner.requests[0].time, Int(MeetingMade.at(2026, 12, 9, 0, 25).timeIntervalSince1970))
        let text = MeetingWords(zone: MeetingMade.denver).banner(out.shown!, now: night)
        XCTAssertTrue(text.headline.hasPrefix("Leave 11:45 pm"), text.headline)
        XCTAssertTrue(text.headline.hasSuffix("arrives tomorrow 12:20 am"), text.headline)
    }

    func testTurningOffErasesEverythingAndCancelsTheAlert() async {
        let rig = MeetingRig()
        rig.calendar.items = [MeetingMade.event()]
        rig.answer()
        _ = await rig.engine.run(.opened)
        XCTAssertNotNil(rig.store.record)
        await rig.engine.shutDown()
        XCTAssertNil(rig.store.record)
        XCTAssertNil(rig.store.alertMark)
        XCTAssertFalse(rig.store.settings.enabled)
        XCTAssertEqual(rig.alerts.cancels, 1)
        XCTAssertTrue(rig.store.dismissed.isEmpty)
    }

    func testAnEventAtThePlaceWithNoPositionStillListsNothingExtra() async {
        let rig = MeetingRig()
        rig.calendar.items = []
        let out = await rig.engine.run(.opened)
        XCTAssertNil(out.next)
        XCTAssertNil(out.shown)
        XCTAssertTrue(out.missing.isEmpty)
        XCTAssertTrue(rig.planner.requests.isEmpty)
    }
}
