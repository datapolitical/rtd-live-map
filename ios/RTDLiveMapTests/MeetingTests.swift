import Foundation
import XCTest
#if canImport(RTDLiveMap)
@testable import RTDLiveMap
#else
@testable import RidesCore
#endif

// Calendar trips: made-up events at public places only. Nothing here is a real calendar.

enum MeetingMade {
    static let denver = TimeZone(identifier: "America/Denver")!
    static let museum = MeetingPoint(lat: 39.7476, lon: -104.9428)     // Denver Museum of Nature & Science
    static let home = MeetingPoint(lat: 39.7385, lon: -104.9905)       // a corner on Colfax Avenue

    static func at(_ year: Int, _ month: Int, _ day: Int, _ hour: Int, _ minute: Int = 0, zone: TimeZone = denver) -> Date {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = zone
        return calendar.date(from: DateComponents(year: year, month: month, day: day, hour: hour, minute: minute))!
    }

    static let now = at(2026, 12, 8, 13, 0)

    static func event(_ id: String = "e1", title: String = "Museum visit", in minutes: Double = 75, from now: Date = MeetingMade.now,
                      place: String = "Denver Museum of Nature & Science", point: MeetingPoint? = MeetingMade.museum,
                      calendar: String = "work") -> MeetingEvent {
        let start = now.addingTimeInterval(minutes * 60)
        return MeetingEvent(id: id, title: title, start: start, end: start.addingTimeInterval(3600), calendarId: calendar,
                            locationText: place, point: point)
    }

    static func leg(_ mode: String = "BUS", from: Date, to: Date, live: Bool = true, route: String? = "15", trip: String? = "96142",
                    stop: String = "Colfax & Josephine", stopId: String? = "10101", meters: Double = 0) -> MeetingLeg {
        MeetingLeg(mode: mode, start: from.timeIntervalSince1970, end: to.timeIntervalSince1970, live: live, meters: meters,
                   route: mode == "WALK" ? nil : route, trip: mode == "WALK" ? nil : trip, serviceDate: nil,
                   from: MeetingStopPoint(name: stop, lat: 39.7405, lon: -104.9969, stop: stopId),
                   to: MeetingStopPoint(name: "Colfax & Speer", lat: 39.7403, lon: -104.9900, stop: "10150"))
    }

    // A walk to the stop, then `transfers + 1` vehicles that share the rest of the time.
    static func trip(leaves: Date, arrives: Date, route: String? = "15", live: Bool = true, walk: Double = 400, transfers: Int = 0,
                     mode: String = "BUS", origin: MeetingPoint = MeetingMade.home) -> MeetingTrip {
        let boards = leaves.addingTimeInterval(240)
        let rides = transfers + 1
        let each = arrives.timeIntervalSince(boards) / Double(rides)
        var legs = [leg("WALK", from: leaves, to: boards, live: false, meters: walk)]
        legs[0].from = MeetingStopPoint(name: "Start", lat: origin.lat, lon: origin.lon)
        for index in 0..<rides {
            legs.append(leg(mode, from: boards.addingTimeInterval(each * Double(index)), to: boards.addingTimeInterval(each * Double(index + 1)),
                            live: live, route: route))
        }
        return MeetingTrip(start: leaves.timeIntervalSince1970, end: arrives.timeIntervalSince1970, walkMeters: walk, legs: legs)
    }

    static func walkOnly(leaves: Date, minutes: Double) -> MeetingTrip {
        let arrives = leaves.addingTimeInterval(minutes * 60)
        return MeetingTrip(start: leaves.timeIntervalSince1970, end: arrives.timeIntervalSince1970, walkMeters: minutes * 80,
                           legs: [leg("WALK", from: leaves, to: arrives, live: false, meters: minutes * 80)])
    }

    static func record(_ event: MeetingEvent = MeetingMade.event(), kind: MeetingPlanKind = .onTime, trip: MeetingTrip? = nil,
                       receivedAt: Date = MeetingMade.now, lateBy: Double? = nil) -> MeetingPlanRecord {
        let planned = trip ?? MeetingMade.trip(leaves: event.start.addingTimeInterval(-45 * 60), arrives: event.start.addingTimeInterval(-8 * 60))
        return MeetingPlanRecord(eventId: event.id, eventStart: event.start, destination: event.point ?? museum, kind: kind,
                                 trip: kind == .noTrip || kind == .outsideArea || kind == .unavailable ? nil : planned,
                                 receivedAt: receivedAt, lateBy: lateBy)
    }
}

final class MeetingPickerTests: XCTestCase {
    let now = MeetingMade.now

    func testPicksOnlyEventsWorthATrip() {
        var allDay = MeetingMade.event("allday"); allDay.allDay = true
        var canceled = MeetingMade.event("canceled"); canceled.canceled = true
        var declined = MeetingMade.event("declined"); declined.declined = true
        let started = MeetingMade.event("started", in: -5)
        let tooFar = MeetingMade.event("far", in: 25 * 60)
        let off = MeetingMade.event("off", calendar: "birthdays")
        let closed = MeetingMade.event("closed")
        let noPlace = MeetingMade.event("noplace", place: "", point: nil)
        let video = MeetingMade.event("video", place: "https://example.com/j/123456789", point: nil)
        let later = MeetingMade.event("later", in: 200)
        let soon = MeetingMade.event("soon", in: 30)
        var settings = MeetingSettings(); settings.excludedCalendars = ["birthdays"]
        let all = [allDay, canceled, declined, started, tooFar, off, closed, noPlace, video, later, soon]
        let picked = MeetingPicker.candidates(all, now: now, settings: settings, dismissed: [closed.key])
        XCTAssertEqual(picked.map { $0.id }, ["soon", "later"])
    }

    func testEventExactlyAtTheHorizonIsIn() {
        let edge = MeetingMade.event("edge", in: 24 * 60)
        XCTAssertEqual(MeetingPicker.candidates([edge], now: now, settings: MeetingSettings(), dismissed: []).count, 1)
    }

    func testRepeatingEventKeysDifferByDay() {
        let today = MeetingMade.event("series", in: 60)
        let tomorrow = MeetingMade.event("series", in: 60 + 24 * 60)
        XCTAssertNotEqual(today.key, tomorrow.key)
        XCTAssertEqual(MeetingEvent.start(ofKey: today.key), today.start)
        XCTAssertNil(MeetingEvent.start(ofKey: "no-at-sign"))
    }

    func testOnlineOnlyText() {
        for text in ["https://zoom.us/j/123456789", "Zoom Meeting", "Microsoft Teams Meeting", "Google Meet", "Phone call", "Join: https://meet.google.com/abc-defg-hij",
                     "Zoom 123 456 7890", "Webex", "Online", "Conference call, dial-in 303 555 0100"] {
            XCTAssertTrue(MeetingOnline.isOnlineOnly(text), text)
        }
        for text in ["Denver Museum of Nature & Science", "2001 Colorado Blvd, Denver", "Union Station", "Meet at Union Station",
                     "Conference Room 3, 1600 Broadway", "Room 4B + https://zoom.us/j/1 and 1600 Broadway", ""] {
            XCTAssertFalse(MeetingOnline.isOnlineOnly(text), text)
        }
    }

    func testAnEventWithCoordinatesNeverCountsAsOnline() {
        var event = MeetingMade.event("pin", place: "Zoom", point: MeetingMade.museum)
        event.onlineOnly = true
        XCTAssertTrue(MeetingPicker.hasPlace(event))
        event.point = nil
        XCTAssertFalse(MeetingPicker.hasPlace(event))
    }

    func testPlaceQueryDropsLinksAndJoinsLines() {
        XCTAssertEqual(MeetingPlaceText.query("Denver Museum of Nature & Science\n2001 Colorado Blvd\nhttps://example.com/map"),
                       "Denver Museum of Nature & Science, 2001 Colorado Blvd")
        XCTAssertNil(MeetingPlaceText.query("  \n https://example.com "))
    }

    func testPlaceChoiceAcceptsOnlyOnePlace() {
        let museum = MeetingFoundPlace(name: "Museum", point: MeetingMade.museum)
        let near = MeetingFoundPlace(name: "Museum entrance", point: MeetingPoint(lat: 39.7480, lon: -104.9430))
        let far = MeetingFoundPlace(name: "Other", point: MeetingPoint(lat: 39.6000, lon: -104.8000))
        let elsewhere = MeetingFoundPlace(name: "Portland", point: MeetingPoint(lat: 45.52, lon: -122.68))
        XCTAssertEqual(MeetingPlaceChoice.confident([museum]), museum)
        XCTAssertEqual(MeetingPlaceChoice.confident([museum, near]), museum)
        XCTAssertNil(MeetingPlaceChoice.confident([museum, far]))
        XCTAssertNil(MeetingPlaceChoice.confident([elsewhere]))
        XCTAssertNil(MeetingPlaceChoice.confident([]))
        XCTAssertEqual(MeetingPlaceChoice.confident([elsewhere, museum]), museum)
    }
}

final class MeetingTripChoiceTests: XCTestCase {
    let now = MeetingMade.now
    var start: Date { now.addingTimeInterval(75 * 60) }

    func trip(_ leaves: Double, _ arrives: Double, transfers: Int = 0, walk: Double = 400) -> MeetingTrip {
        MeetingMade.trip(leaves: now.addingTimeInterval(leaves * 60), arrives: now.addingTimeInterval(arrives * 60), walk: walk, transfers: transfers)
    }

    func testLatestLeaveThatArrivesInTimeWins() {
        let early = trip(10, 40), best = trip(30, 66), tooLate = trip(40, 71)
        XCTAssertEqual(MeetingTripChoice.bestArrival([early, tooLate, best], eventStart: start, now: now), best)
    }

    func testArrivingExactlyFiveMinutesEarlyCounts() {
        let exact = trip(30, 70), oneSecondLate = MeetingMade.trip(leaves: now.addingTimeInterval(35 * 60), arrives: now.addingTimeInterval(70 * 60 + 1))
        XCTAssertEqual(MeetingTripChoice.bestArrival([exact], eventStart: start, now: now), exact)
        XCTAssertNil(MeetingTripChoice.bestArrival([oneSecondLate], eventStart: start, now: now))
    }

    func testWithinThreeMinutesFewerTransfersThenLessWalking() {
        let withTransfer = trip(31, 60, transfers: 1), direct = trip(29, 62), longWalk = trip(29, 62, walk: 900)
        XCTAssertEqual(MeetingTripChoice.bestArrival([withTransfer, direct], eventStart: start, now: now), direct)
        XCTAssertEqual(MeetingTripChoice.bestArrival([longWalk, direct], eventStart: start, now: now), direct)
        let muchEarlier = trip(20, 50)
        XCTAssertEqual(MeetingTripChoice.bestArrival([withTransfer, muchEarlier], eventStart: start, now: now), withTransfer)
    }

    func testATripThatAlreadyLeftIsIgnored() {
        let gone = trip(-5, 30)
        XCTAssertNil(MeetingTripChoice.bestArrival([gone], eventStart: start, now: now))
        let justLeft = trip(-0.5, 30)
        XCTAssertNotNil(MeetingTripChoice.bestArrival([justLeft], eventStart: start, now: now))
    }

    func testWalkingAloneIsAnAnswer() {
        let walk = MeetingMade.walkOnly(leaves: now.addingTimeInterval(40 * 60), minutes: 25)
        XCTAssertTrue(walk.isWalkOnly)
        XCTAssertEqual(MeetingTripChoice.bestArrival([walk], eventStart: start, now: now), walk)
    }

    func testEarliestAndHowLate() {
        let slow = trip(5, 100), quick = trip(10, 90), late = trip(8, 92, transfers: 1)
        let chosen = MeetingTripChoice.earliest([slow, quick, late], now: now)
        XCTAssertEqual(chosen, quick)
        XCTAssertEqual(MeetingTripChoice.lateBy(quick, eventStart: start), 15 * 60, accuracy: 0.5)
        XCTAssertNil(MeetingTripChoice.earliest([], now: now))
    }
}

final class MeetingReplyTests: XCTestCase {
    func data(_ text: String) -> Data { Data(text.utf8) }

    func testAnswerIsRead() throws {
        let body = """
        {"v":1,"at":1790000000,"trips":[{"start":1790000100,"end":1790002000,"duration":1900,"walkMeters":420,
         "legs":[{"mode":"WALK","start":1790000100,"end":1790000300,"live":false,"meters":420,"route":null,"trip":null,"serviceDate":null,
                  "from":{"name":"Start","lat":39.7385,"lon":-104.9905,"stop":null},"to":{"name":"Colfax & Josephine","lat":39.7405,"lon":-104.9969,"stop":"10101"}},
                 {"mode":"BUS","start":1790000400,"end":1790002000,"live":true,"meters":5000,"route":"15","trip":"116039984","serviceDate":"2026-12-08",
                  "from":{"name":"Colfax & Josephine","lat":39.7405,"lon":-104.9969,"stop":"10101"},"to":{"name":"Museum","lat":39.7476,"lon":-104.9428,"stop":null}}]}]}
        """
        let answer = try MeetingPlanReply.interpret(status: 200, body: data(body), retryAfterHeader: nil).get()
        XCTAssertEqual(answer.trips.count, 1)
        XCTAssertEqual(answer.trips[0].firstTransit?.route, "15")
        XCTAssertEqual(answer.trips[0].firstTransit?.trip, "116039984")
        XCTAssertEqual(answer.trips[0].firstTransit?.from.stop, "10101")
        XCTAssertEqual(answer.trips[0].transfers, 0)
        XCTAssertTrue(answer.trips[0].firstTransit?.live ?? false)
    }

    func testEmptyTripsIsAnAnswer() throws {
        XCTAssertEqual(try MeetingPlanReply.interpret(status: 200, body: data(#"{"v":1,"at":5,"trips":[]}"#), retryAfterHeader: nil).get().trips, [])
    }

    func testErrorsAreNamed() {
        func failure(_ status: Int, _ body: String, _ header: String? = nil) -> MeetingPlanFailure? {
            if case .failure(let failure) = MeetingPlanReply.interpret(status: status, body: data(body), retryAfterHeader: header) { return failure }
            return nil
        }
        XCTAssertEqual(failure(400, #"{"v":1,"error":"bad-request"}"#), .badRequest)
        XCTAssertEqual(failure(405, #"{"v":1,"error":"method"}"#), .method)
        XCTAssertEqual(failure(422, #"{"v":1,"error":"outside-area"}"#), .outsideArea)
        XCTAssertEqual(failure(429, #"{"v":1,"error":"busy","retryAfter":30}"#), .busy(retryAfter: 30))
        XCTAssertEqual(failure(429, #"{"v":1,"error":"busy"}"#, "45"), .busy(retryAfter: 45))
        XCTAssertEqual(failure(503, #"{"v":1,"error":"planner-unavailable"}"#), .unavailable)
    }

    func testAnythingElseMeansThePlannerIsNotThere() {
        func failure(_ status: Int, _ body: String) -> MeetingPlanFailure? {
            if case .failure(let failure) = MeetingPlanReply.interpret(status: status, body: data(body), retryAfterHeader: nil) { return failure }
            return nil
        }
        XCTAssertEqual(failure(404, "<html>Not found</html>"), .unavailable)
        XCTAssertEqual(failure(404, ""), .unavailable)
        XCTAssertEqual(failure(200, "not json"), .unavailable)
        XCTAssertEqual(failure(200, #"{"v":2,"trips":[]}"#), .unavailable)
        XCTAssertEqual(failure(500, #"{"oops":true}"#), .unavailable)
        XCTAssertEqual(failure(200, #"{"v":1,"at":1,"trips":[{"nonsense":1}]}"#), .unavailable)
    }

    func testRequestCarriesOnlyPointsTimeAndCount() throws {
        let when = Date(timeIntervalSince1970: 1_790_000_000.4)
        let request = MeetingPlanRequest.make(from: MeetingPoint(lat: 39.738512345, lon: -104.990512345), to: MeetingPoint(lat: 39.74768, lon: -104.94284),
                                              arriveBy: true, time: when)
        let json = try JSONSerialization.jsonObject(with: JSONEncoder().encode(request)) as? [String: Any]
        XCTAssertEqual(Set(json?.keys.map { $0 } ?? []), ["v", "from", "to", "arriveBy", "time", "n"])
        XCTAssertEqual(json?["v"] as? Int, 1)
        XCTAssertEqual(json?["n"] as? Int, 3)
        XCTAssertEqual(json?["time"] as? Int, 1_790_000_000)
        XCTAssertEqual(json?["arriveBy"] as? Bool, true)
        let from = json?["from"] as? [String: Double]
        XCTAssertEqual(from?["lat"], 39.7385)
        XCTAssertEqual(from?["lon"], -104.9905)
        XCTAssertEqual((json?["to"] as? [String: Double])?["lat"], 39.7477)
    }
}

final class MeetingWordsTests: XCTestCase {
    let words = MeetingWords(zone: MeetingMade.denver)
    let now = MeetingMade.at(2026, 12, 8, 13, 0)

    func shown(_ record: MeetingPlanRecord, title: String? = "Museum visit") -> MeetingShown {
        MeetingShown(record: record, title: title, placeName: "Denver Museum of Nature & Science")
    }

    func testClockIsTwelveHourLowercase() {
        XCTAssertEqual(words.clock(MeetingMade.at(2026, 12, 8, 14, 14)), "2:14 pm")
        XCTAssertEqual(words.clock(MeetingMade.at(2026, 12, 8, 0, 5)), "12:05 am")
        XCTAssertEqual(words.clock(MeetingMade.at(2026, 12, 8, 12, 0)), "12:00 pm")
        XCTAssertEqual(words.clock(MeetingMade.at(2026, 12, 8, 23, 59)), "11:59 pm")
    }

    func testTheClockFollowsTheZoneGiven() {
        let moment = MeetingMade.at(2026, 12, 8, 14, 14)
        XCTAssertEqual(MeetingWords(zone: TimeZone(identifier: "America/New_York")!).clock(moment), "4:14 pm")
        XCTAssertEqual(MeetingWords(zone: TimeZone(identifier: "America/Los_Angeles")!).clock(moment), "1:14 pm")
    }

    func testBannerReadsLikeTheBrief() {
        let event = MeetingMade.event(in: 90)
        let leaves = MeetingMade.at(2026, 12, 8, 14, 14), arrives = MeetingMade.at(2026, 12, 8, 14, 41)
        let record = MeetingMade.record(event, trip: MeetingMade.trip(leaves: leaves, arrives: arrives), receivedAt: now.addingTimeInterval(-20))
        let text = words.banner(shown(record), now: now)
        XCTAssertEqual(text.headline, "Leave 2:14 pm · 15 from Colfax & Josephine · arrives 2:41 pm")
        XCTAssertEqual(text.detail, "Museum visit · live")
        XCTAssertEqual(text.routeLabel, "15")
        XCTAssertTrue(text.live)
        XCTAssertFalse(text.accessibility.contains("·"))
        XCTAssertTrue(text.accessibility.hasPrefix("Calendar trip. Leave 2:14 pm"))
    }

    func testLiveOnlyWhenTheFirstVehicleIsLiveAndTheAnswerIsFresh() {
        let leaves = now.addingTimeInterval(30 * 60), arrives = now.addingTimeInterval(60 * 60)
        let liveTrip = MeetingMade.trip(leaves: leaves, arrives: arrives, live: true)
        let scheduledTrip = MeetingMade.trip(leaves: leaves, arrives: arrives, live: false)
        func word(_ trip: MeetingTrip, age: Double) -> String {
            words.freshness(MeetingMade.record(trip: trip, receivedAt: now.addingTimeInterval(-age)), now: now)
        }
        XCTAssertEqual(word(liveTrip, age: 0), "live")
        XCTAssertEqual(word(liveTrip, age: 119), "live")
        XCTAssertEqual(word(liveTrip, age: 120), "scheduled · as of \(words.clock(now.addingTimeInterval(-120)))")
        XCTAssertEqual(word(liveTrip, age: 599), "scheduled · as of \(words.clock(now.addingTimeInterval(-599)))")
        XCTAssertEqual(word(liveTrip, age: 600), "old answer from \(words.clock(now.addingTimeInterval(-600)))")
        XCTAssertEqual(word(scheduledTrip, age: 5), "scheduled")
        XCTAssertEqual(word(liveTrip, age: -30), "scheduled")      // a clock that went backwards is never "live"
    }

    func testOnlyTheFirstVehicleDecidesLive() {
        let leaves = now.addingTimeInterval(30 * 60)
        var trip = MeetingMade.trip(leaves: leaves, arrives: leaves.addingTimeInterval(1800), live: true, transfers: 1)
        let second = trip.legs.lastIndex { $0.isTransit }!
        trip.legs[second].live = false
        XCTAssertTrue(MeetingWords.isLive(MeetingMade.record(trip: trip, receivedAt: now), now: now))
        let first = trip.legs.firstIndex { $0.isTransit }!
        trip.legs[first].live = false
        XCTAssertFalse(MeetingWords.isLive(MeetingMade.record(trip: trip, receivedAt: now), now: now))
    }

    func testLeaveNowOnceTheTimeHasCome() {
        let leaves = now.addingTimeInterval(-60)
        let record = MeetingMade.record(trip: MeetingMade.trip(leaves: leaves, arrives: leaves.addingTimeInterval(1800)), receivedAt: now)
        XCTAssertTrue(words.banner(shown(record), now: now).headline.hasPrefix("Leave now · 15 from"))
    }

    func testAcrossMidnightNamesTheDay() {
        let night = MeetingMade.at(2026, 12, 8, 23, 30)
        let leaves = MeetingMade.at(2026, 12, 9, 0, 20), arrives = MeetingMade.at(2026, 12, 9, 0, 50)
        let event = MeetingMade.event(in: 90, from: night)
        let record = MeetingMade.record(event, trip: MeetingMade.trip(leaves: leaves, arrives: arrives), receivedAt: night)
        let text = words.banner(shown(record), now: night)
        XCTAssertTrue(text.headline.hasPrefix("Leave tomorrow 12:20 am · 15 from"), text.headline)
        XCTAssertTrue(text.headline.hasSuffix("arrives 12:50 am"), text.headline)
        // Leaving before midnight and arriving after it says so for the arrival only.
        let leavesLate = MeetingMade.at(2026, 12, 8, 23, 50), arrivesNext = MeetingMade.at(2026, 12, 9, 0, 20)
        let both = MeetingMade.record(event, trip: MeetingMade.trip(leaves: leavesLate, arrives: arrivesNext), receivedAt: night)
        let overnight = words.banner(shown(both), now: night)
        XCTAssertTrue(overnight.headline.hasPrefix("Leave 11:50 pm · "), overnight.headline)
        XCTAssertTrue(overnight.headline.hasSuffix("arrives tomorrow 12:20 am"), overnight.headline)
    }

    func testAcrossTheSpringForwardChange() {
        // 2027-03-14: the clock jumps from 2:00 to 3:00 am in Denver. A 1:30 am to 3:10 am trip is 40 minutes of real time.
        let before = MeetingMade.at(2027, 3, 14, 0, 30)
        let leaves = MeetingMade.at(2027, 3, 14, 1, 30), arrives = MeetingMade.at(2027, 3, 14, 3, 10)
        XCTAssertEqual(arrives.timeIntervalSince(leaves), 40 * 60, accuracy: 1)
        let event = MeetingMade.event(in: 150, from: before)
        let record = MeetingMade.record(event, trip: MeetingMade.trip(leaves: leaves, arrives: arrives), receivedAt: before)
        let text = words.banner(shown(record), now: before)
        XCTAssertTrue(text.headline.hasPrefix("Leave 1:30 am · "), text.headline)
        XCTAssertTrue(text.headline.hasSuffix("arrives 3:10 am"), text.headline)
        // The evening before is "tomorrow" even though that day is 23 hours long.
        let evening = MeetingMade.at(2027, 3, 13, 22, 0)
        XCTAssertEqual(words.dayWord(leaves, from: evening), "tomorrow")
        XCTAssertNil(words.dayWord(MeetingMade.at(2027, 3, 14, 23, 0), from: MeetingMade.at(2027, 3, 14, 0, 30)))
    }

    func testAcrossTheFallBackChange() {
        // 2026-11-01: the hour from 1:00 to 2:00 am happens twice. Same-day words must not slip by a day.
        let early = MeetingMade.at(2026, 11, 1, 0, 30)
        let late = MeetingMade.at(2026, 11, 1, 23, 30)
        XCTAssertNil(words.dayWord(late, from: early))
        XCTAssertEqual(words.dayWord(MeetingMade.at(2026, 11, 2, 0, 10), from: early), "tomorrow")
        let firstOne = early.addingTimeInterval(30 * 60)          // 1:00 am daylight time
        let secondOne = firstOne.addingTimeInterval(3600)         // 1:00 am again, standard time
        XCTAssertEqual(words.clock(firstOne), "1:00 am")
        XCTAssertEqual(words.clock(secondOne), "1:00 am")
        XCTAssertEqual(words.clock(secondOne.addingTimeInterval(3600)), "2:00 am")
    }

    func testFarDaysUseTheWeekdayOrDate() {
        XCTAssertEqual(words.dayWord(MeetingMade.at(2026, 12, 11, 9), from: now), "Friday")
        XCTAssertEqual(words.dayWord(MeetingMade.at(2026, 12, 20, 9), from: now), "Dec 20")
    }

    func testWalkingAlone() {
        let leaves = MeetingMade.at(2026, 12, 8, 14, 0)
        let record = MeetingMade.record(kind: .walk, trip: MeetingMade.walkOnly(leaves: leaves, minutes: 12), receivedAt: now)
        let text = words.banner(shown(record), now: now)
        XCTAssertEqual(text.headline, "Leave 2:00 pm · walk 12 min · arrives 2:12 pm")
        XCTAssertNil(text.routeLabel)
        XCTAssertFalse(text.live)
    }

    func testCantMakeItInTime() {
        let leaves = MeetingMade.at(2026, 12, 8, 13, 5), arrives = MeetingMade.at(2026, 12, 8, 14, 27)
        let record = MeetingMade.record(kind: .late, trip: MeetingMade.trip(leaves: leaves, arrives: arrives), receivedAt: now, lateBy: 12 * 60)
        let text = words.banner(shown(record), now: now)
        XCTAssertEqual(text.kind, .late)
        XCTAssertEqual(text.headline, "Can't make it in time. Gets there 12 min late.")
        XCTAssertTrue(text.detail.contains("Leave 1:05 pm · 15 from Colfax & Josephine"), text.detail)
        XCTAssertTrue(text.offersMaps)
        let early = MeetingMade.record(kind: .late, trip: MeetingMade.trip(leaves: leaves, arrives: arrives), receivedAt: now, lateBy: -2 * 60)
        XCTAssertEqual(words.banner(shown(early), now: now).headline, "Can't make it in time. Gets there 2 min before it starts.")
    }

    func testProblemsOfferAppleMaps() {
        for kind in [MeetingPlanKind.noTrip, .outsideArea, .unavailable] {
            let text = words.banner(shown(MeetingMade.record(kind: kind)), now: now)
            XCTAssertEqual(text.kind, .problem)
            XCTAssertTrue(text.offersMaps, "\(kind)")
        }
    }

    func testAlertKeepsNamesOutUnlessAsked() {
        let leaves = MeetingMade.at(2026, 12, 8, 14, 14)
        let live = MeetingMade.record(trip: MeetingMade.trip(leaves: leaves, arrives: leaves.addingTimeInterval(1620), live: true), receivedAt: now)
        let quiet = words.alert(shown(live), showNames: false, now: now)
        XCTAssertEqual(quiet.title, "Time to leave")
        XCTAssertEqual(quiet.body, "Leave 2:14 pm · 15 from Colfax & Josephine")
        XCTAssertFalse((quiet.title + quiet.body).contains("Museum"))
        let loud = words.alert(shown(live), showNames: true, now: now)
        XCTAssertEqual(loud.title, "Time to leave for Museum visit")
        XCTAssertTrue(loud.body.hasSuffix("Denver Museum of Nature & Science"))
        let old = MeetingMade.record(trip: MeetingMade.trip(leaves: leaves, arrives: leaves.addingTimeInterval(1620), live: false), receivedAt: now)
        XCTAssertTrue(words.alert(shown(old), showNames: false, now: now).body.hasSuffix("(scheduled)"))
    }

    func testLegLines() {
        let leaves = MeetingMade.at(2026, 12, 8, 14, 0)
        let lines = words.legLines(MeetingMade.trip(leaves: leaves, arrives: leaves.addingTimeInterval(1800)))
        XCTAssertEqual(lines.count, 2)
        XCTAssertEqual(lines[0].symbol, "figure.walk")
        XCTAssertTrue(lines[0].text.hasPrefix("Walk 4 min"))
        XCTAssertEqual(lines[1].symbol, "bus.fill")
        XCTAssertTrue(lines[1].text.hasPrefix("15 · 2:04 pm Colfax & Josephine"), lines[1].text)
        XCTAssertTrue(lines[1].detail?.hasSuffix("live") ?? false)
    }

    func testRailReadsAsATrain() {
        let leaves = MeetingMade.at(2026, 12, 8, 14, 0)
        let trip = MeetingMade.trip(leaves: leaves, arrives: leaves.addingTimeInterval(1800), route: "A", mode: "RAIL")
        XCTAssertEqual(words.route(trip), "A train from Colfax & Josephine")
    }
}

final class MeetingRulesTests: XCTestCase {
    let now = MeetingMade.now

    func decide(_ reason: MeetingRefreshReason = .opened, event: MeetingEvent = MeetingMade.event(), record: MeetingPlanRecord?? = nil,
                lastCycle: Date? = nil, retryUntil: Date? = nil, at: Date? = nil, location: MeetingPoint = MeetingMade.home) -> MeetingAskWhy? {
        let moment = at ?? now
        let kept = record ?? MeetingMade.record(event, receivedAt: moment.addingTimeInterval(-30))
        return MeetingRefreshRule.decide(now: moment, reason: reason, eventKey: event.key, eventStart: event.start, record: kept,
                                         lastCycle: lastCycle, retryUntil: retryUntil, location: location)
    }

    func testFirstPlan() {
        XCTAssertEqual(decide(record: .some(nil)), .firstPlan)
    }

    func testOpeningTheAppAsks() {
        XCTAssertEqual(decide(.opened), .forced)
        XCTAssertEqual(decide(.background), .forced)
        XCTAssertEqual(decide(.wake), .forced)
        XCTAssertEqual(decide(.calendarChanged), .forced)
    }

    func testTheTimerAloneDoesNotAskOutsideTheLastNinetyMinutes() {
        XCTAssertNil(decide(.timer, event: MeetingMade.event(in: 200)))
    }

    func testInTheLastNinetyMinutesAboutEveryFiveMinutes() {
        let event = MeetingMade.event(in: 80)
        XCTAssertNil(decide(.timer, event: event, record: .some(MeetingMade.record(event, receivedAt: now.addingTimeInterval(-200)))))
        XCTAssertEqual(decide(.timer, event: event, record: .some(MeetingMade.record(event, receivedAt: now.addingTimeInterval(-300)))), .periodic)
    }

    func testNeverMoreThanOncePerMinute() {
        XCTAssertNil(decide(.opened, lastCycle: now.addingTimeInterval(-59)))
        XCTAssertEqual(decide(.opened, lastCycle: now.addingTimeInterval(-60)), .forced)
        XCTAssertNil(decide(.enabled, record: .some(nil), lastCycle: now.addingTimeInterval(-10)))
    }

    func testRetryAfterIsObeyed() {
        XCTAssertNil(decide(.opened, retryUntil: now.addingTimeInterval(30)))
        XCTAssertEqual(decide(.opened, retryUntil: now.addingTimeInterval(-1)), .forced)
    }

    func testAnotherEventAsksAgain() {
        let old = MeetingMade.record(MeetingMade.event("other"), receivedAt: now)
        XCTAssertEqual(decide(.timer, record: .some(old)), .eventChanged)
    }

    func testBigMoveBeforeLeavingAsks() {
        let event = MeetingMade.event(in: 200)
        let kept = MeetingMade.record(event, receivedAt: now.addingTimeInterval(-60))
        let origin = kept.trip!.legs[0].from.point
        let farAway = MeetingPoint(lat: origin.lat + 0.01, lon: origin.lon)      // about 1.1 km
        XCTAssertEqual(decide(.timer, event: event, record: .some(kept), location: farAway), .moved)
        XCTAssertNil(decide(.timer, event: event, record: .some(kept), location: MeetingPoint(lat: origin.lat + 0.002, lon: origin.lon)))
    }

    func testBackgroundDates() {
        XCTAssertEqual(MeetingRefreshRule.nextBackground(now: now, eventStart: now.addingTimeInterval(2 * 3600)), now.addingTimeInterval(900))
        XCTAssertEqual(MeetingRefreshRule.nextBackground(now: now, eventStart: now.addingTimeInterval(10 * 3600)), now.addingTimeInterval(3600))
        XCTAssertEqual(MeetingRefreshRule.nextBackground(now: now, eventStart: nil), now.addingTimeInterval(7200))
    }

    // The map going to the bus by itself

    func openRecord(leavesIn: Double, age: Double = 30) -> MeetingPlanRecord {
        let event = MeetingMade.event(in: leavesIn + 40)
        let leaves = now.addingTimeInterval(leavesIn * 60)
        return MeetingMade.record(event, trip: MeetingMade.trip(leaves: leaves, arrives: leaves.addingTimeInterval(1800)), receivedAt: now.addingTimeInterval(-age))
    }

    func testMapMovesOnceInTheWindow() {
        let record = openRecord(leavesIn: 20)
        XCTAssertTrue(MeetingOpenRule.mayMove(now: now, record: record, alreadyOpened: [], context: MeetingOpenContext()))
        XCTAssertFalse(MeetingOpenRule.mayMove(now: now, record: record, alreadyOpened: [record.eventKey], context: MeetingOpenContext()))
        XCTAssertTrue(MeetingOpenRule.mayMove(now: now, record: openRecord(leavesIn: 45), alreadyOpened: [], context: MeetingOpenContext()))
        XCTAssertFalse(MeetingOpenRule.mayMove(now: now, record: openRecord(leavesIn: 46), alreadyOpened: [], context: MeetingOpenContext()))
        XCTAssertTrue(MeetingOpenRule.mayMove(now: now, record: openRecord(leavesIn: -10), alreadyOpened: [], context: MeetingOpenContext()))
        XCTAssertFalse(MeetingOpenRule.mayMove(now: now, record: openRecord(leavesIn: -50), alreadyOpened: [], context: MeetingOpenContext()))
    }

    func testMapStaysPutWhenTheRiderIsBusy() {
        let record = openRecord(leavesIn: 20)
        for context in [MeetingOpenContext(followingBus: true), MeetingOpenContext(followingConnection: true),
                        MeetingOpenContext(somethingOpen: true), MeetingOpenContext(touched: true)] {
            XCTAssertFalse(MeetingOpenRule.mayMove(now: now, record: record, alreadyOpened: [], context: context), "\(context)")
        }
    }

    func testMapStaysPutForAnOldAnswerOrNoTrip() {
        XCTAssertFalse(MeetingOpenRule.mayMove(now: now, record: openRecord(leavesIn: 20, age: 16 * 60), alreadyOpened: [], context: MeetingOpenContext()))
        XCTAssertFalse(MeetingOpenRule.mayMove(now: now, record: MeetingMade.record(kind: .unavailable), alreadyOpened: [], context: MeetingOpenContext()))
        XCTAssertFalse(MeetingOpenRule.mayMove(now: now, record: nil, alreadyOpened: [], context: MeetingOpenContext()))
    }

    func testTargetIsTheBusWhenItIsOnTheMap() {
        let record = MeetingMade.record()
        XCTAssertEqual(MeetingTargetPick.target(for: record, vehicleTrips: ["6142": "96142", "6150": "1"]), .vehicle("6142"))
        XCTAssertEqual(MeetingTargetPick.target(for: record, vehicleTrips: ["6142": "RTD:96142"]), .vehicle("6142"))
        XCTAssertEqual(MeetingTargetPick.target(for: record, vehicleTrips: ["6150": "1"]), .stop(number: "10101", point: MeetingPoint(lat: 39.7405, lon: -104.9969)))
        XCTAssertEqual(MeetingTargetPick.target(for: record, vehicleTrips: [:]), .stop(number: "10101", point: MeetingPoint(lat: 39.7405, lon: -104.9969)))
    }

    func testTargetWithoutATripIdOrStop() {
        var trip = MeetingMade.trip(leaves: now, arrives: now.addingTimeInterval(1800))
        let index = trip.legs.firstIndex { $0.isTransit }!
        trip.legs[index].trip = nil
        trip.legs[index].from.stop = nil
        let target = MeetingTargetPick.target(for: MeetingMade.record(trip: trip), vehicleTrips: ["6142": "96142"])
        XCTAssertEqual(target, .point(MeetingPoint(lat: 39.7405, lon: -104.9969)))
        let walk = MeetingMade.record(kind: .walk, trip: MeetingMade.walkOnly(leaves: now, minutes: 10))
        XCTAssertEqual(MeetingTargetPick.target(for: walk, vehicleTrips: [:]), .point(MeetingMade.museum))
    }

    // The alert

    func testAlertIsScheduledLeadMinutesBeforeLeaving() {
        let record = openRecord(leavesIn: 20)
        XCTAssertEqual(MeetingAlertDecision.decide(now: now, record: record, leadMinutes: 5, mark: nil),
                       .schedule(at: now.addingTimeInterval(15 * 60), leave: now.addingTimeInterval(20 * 60)))
    }

    func testAlertInsideTheLeadWindowGoesAtOnceThenNotAgain() {
        let record = openRecord(leavesIn: 3)
        let first = MeetingAlertDecision.decide(now: now, record: record, leadMinutes: 5, mark: nil)
        XCTAssertEqual(first, .schedule(at: now.addingTimeInterval(2), leave: now.addingTimeInterval(3 * 60)))
        let mark = MeetingAlertMark(eventKey: record.eventKey, leave: now.addingTimeInterval(3 * 60).timeIntervalSince1970, fireAt: now.addingTimeInterval(2).timeIntervalSince1970)
        let later = now.addingTimeInterval(30)
        XCTAssertEqual(MeetingAlertDecision.decide(now: later, record: record, leadMinutes: 5, mark: mark), .keep)
        // A plan that slips by 5 minutes or more is worth a new alert.
        let slipped = openRecord(leavesIn: 9)
        XCTAssertEqual(MeetingAlertDecision.decide(now: later, record: slipped, leadMinutes: 5, mark: mark),
                       .schedule(at: now.addingTimeInterval(9 * 60 - 5 * 60), leave: now.addingTimeInterval(9 * 60)))
    }

    func testNoAlertWithoutATripInTime() {
        XCTAssertEqual(MeetingAlertDecision.decide(now: now, record: MeetingMade.record(kind: .unavailable), leadMinutes: 5, mark: nil), .cancel)
        XCTAssertEqual(MeetingAlertDecision.decide(now: now, record: nil, leadMinutes: 5, mark: nil), .cancel)
        let late = MeetingMade.record(kind: .late, lateBy: 600)
        XCTAssertEqual(MeetingAlertDecision.decide(now: now, record: late, leadMinutes: 5, mark: nil), .cancel)
        XCTAssertEqual(MeetingAlertDecision.decide(now: now, record: openRecord(leavesIn: -1), leadMinutes: 5, mark: nil), .cancel)
    }
}

final class MeetingStoreTests: XCTestCase {
    func fill(_ store: MeetingStoring) {
        var settings = MeetingSettings()
        settings.enabled = true
        settings.leadMinutes = 10
        settings.showNames = true
        store.settings = settings
        store.record = MeetingMade.record()
        store.dismissed = ["a@1"]
        store.opened = ["b@2"]
        store.lastCycle = MeetingMade.now
        store.retryUntil = MeetingMade.now
        store.alertMark = MeetingAlertMark(eventKey: "a@1", leave: 1, fireAt: 2)
    }

    func check(_ store: MeetingStoring) {
        fill(store)
        XCTAssertEqual(store.settings.leadMinutes, 10)
        XCTAssertEqual(store.record?.eventId, "e1")
        XCTAssertEqual(store.record?.trip?.legs.count, 2)
        store.erase()
        XCTAssertEqual(store.settings, MeetingSettings())
        XCTAssertFalse(store.settings.enabled)
        XCTAssertNil(store.record)
        XCTAssertTrue(store.dismissed.isEmpty)
        XCTAssertTrue(store.opened.isEmpty)
        XCTAssertNil(store.lastCycle)
        XCTAssertNil(store.retryUntil)
        XCTAssertNil(store.alertMark)
    }

    func testMemoryStoreErasesEverything() { check(MemoryMeetingStore()) }

    func testDefaultsStoreRoundTripsAndErasesEverything() {
        let name = "meeting-tests-\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: name)!
        defer { defaults.removePersistentDomain(forName: name) }
        check(UserDefaultsMeetingStore(defaults: defaults))
        let leftovers = defaults.dictionaryRepresentation().keys.filter { $0.hasPrefix("meetings.") }
        XCTAssertEqual(leftovers, [])
    }

    func testRecordKeepsNoTitleOrPlaceWords() throws {
        let store = MemoryMeetingStore()
        store.record = MeetingMade.record()
        let data = try JSONEncoder().encode(store.record)
        let text = String(decoding: data, as: UTF8.self)
        XCTAssertFalse(text.contains("Museum visit"))
        XCTAssertFalse(text.contains("Nature & Science"))
        XCTAssertTrue(text.contains("eventId"))
    }

    func testOldSettingsStillLoad() throws {
        let settings = try JSONDecoder().decode(MeetingSettings.self, from: Data(#"{"enabled":true}"#.utf8))
        XCTAssertTrue(settings.enabled)
        XCTAssertEqual(settings.leadMinutes, 5)
        XCTAssertFalse(settings.showNames)
        XCTAssertEqual(settings.excludedCalendars, [])
    }

    func testPruneDropsKeysFromDaysAgo() {
        let store = MemoryMeetingStore()
        let old = MeetingMade.event("old", in: -3 * 24 * 60), fresh = MeetingMade.event("fresh", in: 60)
        store.dismissed = [old.key, fresh.key, "garbage"]
        store.opened = [old.key]
        store.prune(now: MeetingMade.now)
        XCTAssertEqual(store.dismissed, [fresh.key, "garbage"])
        XCTAssertTrue(store.opened.isEmpty)
    }
}
