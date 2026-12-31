import XCTest
import CoreLocation
@testable import RTDLiveMap

// "Will I make my connection?": every case of test/connection.test.mjs, with the same made-up stops, times and numbers, so
// the iPhone gives the answers the website gives. Colfax runs east along 39.74: the 15 stops at A (Broadway), B (York) and
// C (Colorado). The 24 crosses at York, 40 m away; the 40 at Colorado. Trips 100-109: the 15 east; 199-208: the 24 to
// University, ending at 903; 208-217: the 24 to Smith Rd; 397-406: the 40.

enum ConnectionFixture {
    static let now = 1_700_000_000.0
    static let ms = now * 1000

    // The same file the web test decodes.
    static let stops: StopsFile = {
        let json = """
        {"v":1,"feed":"f","routes":["15","24","40","FREE"],"heads":["Aurora","University","Smith <Rd>","Southmoor"],
         "names":["York"],"dirs":[""],"places":[[0,0,3974036,-10496000,["902"],[1]]],
         "patterns":[[0,0,"z",[]],[1,1,"903",[]],[1,2,"904",[]],[2,3,"940",["942"]]],
         "trips":[100,10,0,90,10,1,0,10,2,180,10,3]}
        """
        let object = (try? JSONSerialization.jsonObject(with: Data(json.utf8))) as? [String: Any] ?? [:]
        return StopsFile.decode(object) ?? StopsFile(feed: "", places: [], runs: [], byStop: [:])
    }()

    static let near = NearFile(routes: ["15", "24", "40", "FREE"], places: [
        NearPlace(latitude: 39.74, longitude: -104.98, ids: ["a"], codes: [0, 6]),
        NearPlace(latitude: 39.74, longitude: -104.96, ids: ["b"], codes: [0]),
        NearPlace(latitude: 39.74036, longitude: -104.96, ids: ["902"], codes: [2]),
        NearPlace(latitude: 39.7415, longitude: -104.96, ids: ["905"], codes: [2]),      // the same way, further off
        NearPlace(latitude: 39.7397, longitude: -104.96, ids: ["911"], codes: [3]),
        NearPlace(latitude: 39.74, longitude: -104.94, ids: ["c"], codes: [0, 4])
    ])

    // One stop of a trip, `seconds` from now.
    static func call(_ stopId: String, _ name: String, _ sequence: Int, _ longitude: Double?, _ seconds: Double,
                     latitude: Double = 39.74, status: String = "SCHEDULED") -> Arrival {
        Arrival(id: sequence, stop: name, time: now + seconds, predicted: true, stopId: stopId, latitude: latitude,
                longitude: longitude, scheduled: nil, status: status, predictedArrival: now + seconds, predictedDeparture: nil)
    }

    static let mine: [Arrival] = [
        call("start", "Start", 1, -105, 5), call("a", "Broadway", 2, -104.98, 60),
        call("b", "York", 3, -104.96, 300), call("c", "Colorado", 4, -104.94, 600)
    ]
    static let ahead = Connection.stopsAhead(mine, nowMs: ms)
    static let reach = Connection.connectingStops(ahead: ahead, places: near.places, routes: near.routes, own: "15")

    static func times(_ list: [(String, Double)], skipped: [String] = []) -> StopTimes {
        StopTimes(times: list.map { StopCall(trip: $0.0, time: now + $0.1, route: nil) }, skipped: skipped)
    }

    static func message(_ perStop: [String: StopTimes]) -> StopsMessage {
        StopsMessage(at: ms, feed: now - 10, stops: perStop, problem: false, receivedAt: ms)
    }

    static func pair(arrive: Double = now + 300, leave: Double = now + 520, walk: Double = 42, gate: String = "",
                     rail: Bool = false) -> ConnectionPair {
        ConnectionPair(mine: ConnectionBus(trip: "100", route: "15", head: "Aurora", rail: rail),
                       theirs: ConnectionBus(trip: "200", route: "24", head: "University"),
                       at: PairStop(stopId: "b", stopName: "York <St>", latitude: 39.74, longitude: -104.96),
                       to: PairTo(stopId: "902", latitude: 39.74036, longitude: -104.96, station: false, gate: gate),
                       walk: walk, arrive: arrive, leave: leave)
    }

    // Where the pair stands for these answers.
    static func at(_ perStop: [String: StopTimes], pair made: ConnectionPair = ConnectionFixture.pair(), later: Double = 0) -> ConnectionNow {
        Connection.connectionNow(made, message(perStop), nowMs: ms + later)
    }
}

private typealias F = ConnectionFixture

final class ConnectionLogicTests: XCTestCase {
    private func clock(_ seconds: Double) -> String { DenverClock.string(seconds) }

    // MARK: Which bus somebody is on

    private func bus(_ id: String, metresEast: Double, trip: String? = nil, reported: Double = F.now, garage: Bool = false,
                     direction: String = "Eastbound") -> Vehicle {
        Vehicle(id: id, route: "15", trip: trip ?? "t\(id)", longitude: -104.98 + metresEast / 85_600, latitude: 39.74,
                reported: reported, occupancy: nil, destination: "", guessedRoute: "", atGarage: garage, delay: nil,
                uncertain: false, directionName: direction)
    }

    // The website also puts the one going the other way last when the rider is moving; the app is given no heading, so
    // here only the distance counts (the first of the web test's two orders).
    func testTheBusSomebodyIsOnIsTheOneBesideThemAndAnOldPositionReachesFurther() {
        let fix = RiderFix(latitude: 39.74, longitude: -104.98, accuracy: 10)
        let list = [
            bus("far", metresEast: 300), bus("old", metresEast: 300, reported: F.now - 40), bus("near", metresEast: 20),
            bus("back", metresEast: 5, direction: "Westbound"), bus("none", metresEast: 1, trip: ""),
            bus("yard", metresEast: 1, garage: true)
        ]
        XCTAssertEqual(Connection.nearVehicles(list, at: fix, nowMs: F.ms).map(\.id), ["back", "near", "old"],
                       "standing still, only the distance counts")
        XCTAssertEqual(Connection.nearVehicles([], at: fix, nowMs: F.ms), [])
    }

    func testAtMostFourBusesAreOfferedAndTheNearestComeFirst() {
        let fix = RiderFix(latitude: 39.74, longitude: -104.98, accuracy: 10)
        let crowd = (0..<7).map { bus("b\($0)", metresEast: Double($0) * 5 + 1) }
        XCTAssertEqual(Connection.nearVehicles(Array(crowd.reversed()), at: fix, nowMs: F.ms).map(\.id), ["b0", "b1", "b2", "b3"])
    }

    // MARK: Where it meets others

    func testTheStopsAheadNotOnePassedSkippedOrWithoutAPlaceNorTheOneTheTripStartsAt() {
        XCTAssertEqual(F.ahead.map(\.stopId), ["a", "b", "c"])
        let other = Connection.stopsAhead([
            F.mine[0], F.mine[1], F.call("b", "York", 3, -104.96, 300, status: "SKIPPED"),
            F.call("x", "Nowhere", 5, nil, 700), F.call("y", "Gone", 6, -104.9, -5)
        ], nowMs: F.ms)
        XCTAssertEqual(other.map(\.stopId), ["a"])
        XCTAssertEqual(Connection.stopsAhead(nil, nowMs: F.ms), [])
    }

    func testEachOtherRouteAndDirectionAtItsClosestStopInTheOrderTheyAreReached() {
        XCTAssertEqual(F.reach.map { "\($0.route)|\($0.stop.stopId)|\($0.place.ids[0])" }, ["24|b|911", "24|b|902", "40|c|c"],
                       "not the own route, not the free one, not the further stop")
        XCTAssertEqual(Connection.idsToWatch(F.reach), ["911", "902", "c"])
        XCTAssertEqual(Connection.idsToWatch(F.reach, route: "40"), ["c"])
        let crowded = Reach(route: "1", stop: F.ahead[0],
                            place: NearPlace(latitude: 39.74, longitude: -104.98, ids: (0..<60).map { "s\($0)" }, codes: []),
                            at: 0, away: 0, along: false)
        XCTAssertEqual(Connection.idsToWatch([crowded]).count, 40, "the relay's limit")
    }

    func testTheWalkNoneAtTheSameStopNeverLessThanACrossingAMinuteBetweenAStationsGates() {
        let a = Spot(stopId: "a", latitude: 39.74, longitude: -104.98)
        XCTAssertEqual(Connection.walkSeconds(a, a), 0)
        XCTAssertEqual(Connection.walkSeconds(a, Spot(stopId: "b", latitude: 39.74, longitude: -104.98)), 30)
        XCTAssertEqual(Connection.walkSeconds(a, Spot(stopId: "b", latitude: 39.74, longitude: -104.98, station: true)), 60)
        XCTAssertEqual(Connection.walkSeconds(a, Spot(stopId: "b", latitude: 39.742, longitude: -104.98)), 232)
    }

    private func shown(_ list: [ConnectionGroup]?) -> [String] {
        (list ?? []).map { group in
            "\(group.route)|\(group.head)|" + group.deps.map { "\($0.trip):\(Int($0.spare))" }.joined(separator: ",")
        }
    }

    func testWhatCanBeCaughtALinePerRouteAndDestinationWithTheTimeToSpareAfterTheWalk() {
        let answer = F.message([
            "902": F.times([("200", 520), ("201", 1500), ("202", 150), ("203", 250), ("777", 700)]),   // 202 is long gone by then; nobody knows 777
            "911": F.times([("210", 400)], skipped: ["210"]),                                           // canceled
            "c": F.times([("400", 700), ("100", 600)])
        ])
        let list = Connection.connections(reach: F.reach, message: answer, nowMs: F.ms, stops: F.stops, trip: "100", liveTrips: ["200"])
        XCTAssertEqual(shown(list), ["24|University|203:-92,200:178,201:1158", "40|Southmoor|400:100"])
        XCTAssertEqual(list?[0].deps[1].live, true)
        XCTAssertEqual(list?[1].deps[0].live, false)
        let waits = Connection.connections(reach: F.reach, message: F.message(["902": F.times([("200", 3000)]), "c": F.times([("400", 700)])]),
                                           nowMs: F.ms, stops: F.stops, trip: "100")
        XCTAssertEqual(waits?.map(\.route), ["40", "24"], "a long wait is listed last, though it is reached first")
        XCTAssertNil(Connection.connections(reach: F.reach, message: F.message([:]), nowMs: F.ms + 60_000, stops: F.stops, trip: "100"),
                     "an old answer is no answer")
        let narrowed = Connection.connections(reach: F.reach, message: F.message(["902": F.times([("200", 520)])]), nowMs: F.ms,
                                              stops: F.stops, trip: "100", route: "40")
        XCTAssertEqual(narrowed?.count, 0)
        XCTAssertNil(Connection.connections(reach: F.reach, message: nil, nowMs: F.ms, stops: F.stops, trip: "100"))
    }

    func testNobodyBoardsWhereATripEndsOrWhereItIsClosed() {
        func place(_ id: String) -> Reach {
            Reach(route: id == "903" ? "24" : "40", stop: F.ahead[1],
                  place: NearPlace(latitude: 39.74, longitude: -104.96, ids: [id], codes: []), at: 1, away: 0, along: false)
        }
        let answer = F.message(["903": F.times([("200", 900)]), "942": F.times([("400", 900)])])
        let list = Connection.connections(reach: [place("903"), place("942")], message: answer, nowMs: F.ms, stops: F.stops, trip: "100")
        XCTAssertEqual(list?.count, 0)
    }

    func testABusPickedOnTheMapWhereTheTwoMeetTheFirstSpotWithAMinuteToSpare() {
        func theirs(_ offset: Double) -> [StopAhead] {
            Connection.stopsAhead([
                F.call("s0", "Start", 1, -104.96, -300, latitude: 39.75),
                F.call("902", "York & Colfax", 2, -104.96, offset, latitude: 39.74036),
                F.call("903", "End", 3, -104.96, offset + 300, latitude: 39.70)
            ], nowMs: F.ms)
        }
        let meet = Connection.meetingOf(F.ahead, theirs(520))
        XCTAssertEqual(meet?.stop.stopId, "b")
        XCTAssertEqual(meet?.to.stopId, "902")
        XCTAssertEqual(meet?.walk, 42)
        XCTAssertEqual(meet?.spare, 178)
        XCTAssertNil(Connection.meetingOf(F.ahead, theirs(520), closed: ["902"]))
        XCTAssertNil(Connection.meetingOf(F.ahead, []))
        // The same road: a bus right behind is caught at the next stop; one that is ahead all the way, where it comes
        // closest to working.
        let behind = [
            F.call("a", "Broadway", 2, -104.98, 180), F.call("b", "York", 3, -104.96, 420),
            F.call("c", "Colorado", 4, -104.94, 720), F.call("d", "Far", 5, -104.9, 900)
        ]
        let following = Connection.stopsAhead([F.mine[0]] + behind, nowMs: F.ms)
        XCTAssertEqual(Connection.meetingOf(F.ahead, following)?.stop.stopId, "a")
        let earlier: [Double] = [40, 20, 30, 0]
        let faster = behind.enumerated().map { index, row in
            StopAhead(stopId: row.stopId, stopName: row.stop, sequence: row.id, latitude: row.latitude ?? 0, longitude: row.longitude ?? 0,
                      eta: F.ahead[min(index, 2)].eta - earlier[index], departure: nil)
        }
        XCTAssertEqual(Connection.meetingOf(F.ahead, faster)?.stop.stopId, "b")
    }

    // MARK: Following both

    func testFollowingBothEveryAnswerMovesTheTimesAndNeitherIsGuessedAt() {
        let coming = F.at(["b": F.times([("100", 400)]), "902": F.times([("200", 500)])])
        XCTAssertEqual(coming, ConnectionNow(state: .coming, who: nil, arrive: F.now + 400, leave: F.now + 500, spare: 58, wait: nil))
        let loop = F.at(["b": F.times([("100", 400), ("100", 2000)]), "902": F.times([("200", 500)])])
        XCTAssertEqual(loop.arrive, F.now + 400, "a loop's second visit is not the one")
        let there = F.at(["b": F.times([]), "902": F.times([("200", 200)])], pair: F.pair(arrive: F.now + 20))
        XCTAssertEqual(there.state, .there, "their own stop has gone from the feed at about its time")
        XCTAssertEqual(there.wait, 200)
        XCTAssertEqual(F.at(["902": F.times([("200", 500)])]).state, .unknown, "gone five minutes early is not there")
        XCTAssertEqual(F.at(["902": F.times([("200", 500)])]).who, .mine)
        XCTAssertEqual(F.at(["b": F.times([("100", 300)])], pair: F.pair(leave: F.now + 30)).state, .left)
        XCTAssertEqual(F.at(["b": F.times([("100", 300)])]).who, .theirs)
        let theirsSkipped = F.at(["b": F.times([("100", 300)]), "902": StopTimes(times: [], skipped: ["200"])])
        XCTAssertEqual(theirsSkipped.state, .skipped)
        XCTAssertEqual(theirsSkipped.who, .theirs)
        let mineSkipped = F.at(["b": StopTimes(times: [], skipped: ["100"]), "902": F.times([("200", 500)])])
        XCTAssertEqual(mineSkipped.state, .skipped)
        XCTAssertEqual(mineSkipped.who, .mine)
        XCTAssertEqual(F.at(["b": F.times([("100", 400)]), "902": F.times([("200", 500)])], later: 60_000).state, .waiting,
                       "old data gives no answer")
        XCTAssertEqual(Connection.connectionNow(F.pair(), nil, nowMs: F.ms).state, .waiting)
    }

    func testTheWordsForASpareAndTheEdgesOfEachBand() {
        func say(_ spare: Double) -> String {
            let v = Connection.verdictOf(spare)
            return "\(v.text): \(v.left) (\(v.tone.rawValue))"
        }
        XCTAssertEqual(say(240), "You should make it: 4 min to spare (good)")
        XCTAssertEqual(say(180), "You should make it: 3 min to spare (good)")
        XCTAssertEqual(say(179), "You'll probably make it: 2 min to spare (good)")
        XCTAssertEqual(say(60), "You'll probably make it: 1 min to spare (good)")
        XCTAssertEqual(say(59), "It will be close: no time to spare (close)")
        XCTAssertEqual(say(0), "It will be close: no time to spare (close)")
        XCTAssertEqual(say(-30), "It will be close: no time to spare (close)")
        XCTAssertEqual(say(-31), "You'll probably miss it: about 1 min short (bad)")
        XCTAssertEqual(say(-130), "You'll probably miss it: about 2 min short (bad)")
    }

    func testTheNextOneOfTheSameLineNotAnotherDestinationACanceledOneOrTheOneBeingFollowed() {
        let answer = F.message(["902": F.times([("200", 520), ("210", 600), ("201", 900), ("202", 800), ("203", 100)], skipped: ["202"])])
        XCTAssertEqual(Connection.nextAfter(F.pair(), answer, nowMs: F.ms, stops: F.stops), NextBus(trip: "201", time: F.now + 900))
        XCTAssertNil(Connection.nextAfter(F.pair(), answer, nowMs: F.ms, stops: nil))
        XCTAssertNil(Connection.nextAfter(F.pair(), answer, nowMs: F.ms + 60_000, stops: F.stops), "an old answer offers nothing")
    }

    // MARK: What the phone keeps

    func testKeptOverARestartUntilItIsOverAndAnythingElseUnderTheNameIsNotRead() throws {
        let pair = F.pair()
        XCTAssertEqual(ConnectionKept.pair(ConnectionKept.text(pair), nowMs: F.ms), pair)
        XCTAssertNil(ConnectionKept.pair(ConnectionKept.text(pair), nowMs: F.ms + 1_200_000))
        // Kept until ten minutes after the later of the two times (leave is 520 s on), not a second more.
        XCTAssertNotNil(ConnectionKept.pair(ConnectionKept.text(pair), nowMs: F.ms + 1_119_000))
        XCTAssertNil(ConnectionKept.pair(ConnectionKept.text(pair), nowMs: F.ms + 1_120_000))
        var object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(ConnectionKept.text(pair).utf8)) as? [String: Any])
        var inner = try XCTUnwrap(object["pair"] as? [String: Any])
        func text(arrive: Any) throws -> String {
            inner["arrive"] = arrive
            object["pair"] = inner
            return String(decoding: try JSONSerialization.data(withJSONObject: object), as: UTF8.self)
        }
        let wordForArrive = try text(arrive: "x")
        let flagForArrive = try text(arrive: true)
        let junk: [String?] = [nil, "", "{", "{\"v\":2}", "{\"v\":1,\"pair\":{}}", wordForArrive, flagForArrive]
        for item in junk { XCTAssertNil(ConnectionKept.pair(item, nowMs: F.ms), String(describing: item)) }
        XCTAssertEqual(Connection.keptKey, "rtd-map-connection", "the website looks for it by the same name")
    }

    func testWhatIsKeptIsTheTwoBusesTheStopAndTheTimesAndNothingElse() throws {
        let object = try XCTUnwrap(JSONSerialization.jsonObject(with: Data(ConnectionKept.text(F.pair()).utf8)) as? [String: Any])
        XCTAssertEqual(Set(object.keys), ["v", "pair"])
        let inner = try XCTUnwrap(object["pair"] as? [String: Any])
        XCTAssertEqual(Set(inner.keys), ["mine", "theirs", "at", "to", "walk", "arrive", "leave"])
        XCTAssertEqual(Set((try XCTUnwrap(inner["mine"] as? [String: Any])).keys), ["trip", "route", "head", "rail"])
    }

    func testTheStoreSavesLoadsAndDeletesWhenOver() throws {
        let name = "connection-tests-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        defer { defaults.removePersistentDomain(forName: name) }
        let store = ConnectionStore(defaults: defaults)
        XCTAssertNil(store.load(nowMs: F.ms))
        store.save(F.pair())
        XCTAssertNotNil(defaults.string(forKey: Connection.keptKey))
        XCTAssertEqual(store.load(nowMs: F.ms), F.pair())
        XCTAssertNil(store.load(nowMs: F.ms + 1_200_000), "past keeping")
        XCTAssertNil(defaults.string(forKey: Connection.keptKey), "and deleted, not left behind")
        store.save(F.pair())
        store.clear()
        XCTAssertNil(store.load(nowMs: F.ms))
        defaults.set("not a pair", forKey: Connection.keptKey)
        XCTAssertNil(store.load(nowMs: F.ms))
        XCTAssertNil(defaults.string(forKey: Connection.keptKey), "what cannot be read is deleted too")
    }

    // MARK: The cards

    private func card(_ state: ConnectionNow.State, who: ConnectionNow.Who? = nil, spare: Double = 178, wait: Double? = nil,
                      walk: Double = 60, gate: String = "", rail: Bool = false, next: NextBus? = nil, reporting: Bool = true,
                      late: Bool = false, moved: Bool = false) -> WatchCard {
        ConnectionWords.watch(pair: F.pair(walk: walk, gate: gate, rail: rail),
                              now: ConnectionNow(state: state, who: who, arrive: F.now + 300, leave: F.now + 520, spare: spare, wait: wait),
                              next: next, reporting: reporting, late: late, moved: moved)
    }

    func testTheComingCardSaysTheAnswerThenOneLinePerBus() {
        let coming = card(.coming)
        XCTAssertEqual(coming.word, "You'll probably make it")
        XCTAssertEqual(coming.sub, "2 min to spare")
        XCTAssertEqual(coming.tone, .good)
        XCTAssertEqual(coming.legs.count, 2)
        XCTAssertEqual([coming.legs[0].route, coming.legs[0].what, coming.legs[0].more, coming.legs[0].time],
                       ["15", "gets to York <St>", "", clock(F.now + 300)])
        XCTAssertEqual([coming.legs[1].route, coming.legs[1].what, coming.legs[1].more, coming.legs[1].time],
                       ["24", "leaves", "1 min walk", clock(F.now + 520)])
        XCTAssertNil(coming.nextLabel)
        XCTAssertFalse(coming.showBoth)
        XCTAssertFalse(coming.dimmed)
        XCTAssertTrue(coming.spoken.hasPrefix("You'll probably make it. 2 min to spare."), "the answer is read first")
    }

    func testTheOtherBusSaysWhichGateWhenThereIsOne() {
        XCTAssertEqual(card(.coming, spare: 90, gate: "Gate C").legs[1].what, "leaves Gate C")
        XCTAssertEqual(card(.coming, spare: 90).legs[1].what, "leaves")
    }

    func testABusNotOnTheMapYetIsSaidSo() {
        XCTAssertEqual(card(.coming, reporting: false).legs[1].more, "1 min walk \u{00B7} not on the map yet")
    }

    func testTheNextOneIsOfferedOnlyInDoubtAndShowBothOnlyAfterTheMapWasMoved() {
        let next = NextBus(trip: "201", time: F.now + 900)
        XCTAssertEqual(card(.coming, next: next).nextLabel, "Next 24: \(clock(F.now + 900))")
        XCTAssertEqual(card(.coming, next: next).nextTrip, "201")
        XCTAssertNil(card(.coming, spare: 200, next: next).nextLabel, "with time enough the one after is not in the way")
        XCTAssertFalse(card(.coming).showBoth)
        XCTAssertTrue(card(.coming, moved: true).showBoth)
        XCTAssertFalse(card(.left, moved: true).showBoth)
    }

    func testYoureThereSaysWhenTheOtherBusLeavesAndNoLongerListsYours() {
        let there = card(.there, wait: 200)
        XCTAssertEqual(there.word, "You're there")
        XCTAssertEqual(there.sub, "The 24 leaves in 3 min")
        XCTAssertEqual(there.tone, .good)
        XCTAssertEqual(there.legs.map(\.route), ["24"], "their own bus is no longer listed")
        XCTAssertEqual(there.legs.first?.time, clock(F.now + 520))
        let now = card(.there, wait: 20)
        XCTAssertEqual(now.sub, "The 24 is leaving now")
        XCTAssertEqual(now.tone, .close)
    }

    func testTheOtherBusHasLeftSaysSoAndNothingElse() {
        let left = card(.left)
        XCTAssertEqual(left.word, "The 24 has left")
        XCTAssertEqual(left.sub, "")
        XCTAssertTrue(left.legs.isEmpty)
    }

    func testASkippedStopOrAMissingTimeNamesWhoItIs() {
        XCTAssertEqual(card(.skipped, who: .mine).word, "Your bus won't stop there")
        XCTAssertEqual(card(.skipped, who: .mine, rail: true).word, "Your train won't stop there")
        XCTAssertEqual(card(.skipped, who: .mine).sub, "RTD skips this stop")
        XCTAssertEqual(card(.skipped, who: .theirs).word, "The 24 isn't coming")
        XCTAssertEqual(card(.skipped, who: .theirs).sub, "RTD skips this stop or canceled it")
        XCTAssertEqual(card(.unknown, who: .mine).word, "Can't tell right now")
        XCTAssertEqual(card(.unknown, who: .mine).sub, "RTD gives no time for your bus")
        XCTAssertEqual(card(.unknown, who: .theirs).sub, "RTD gives no time for the 24")
    }

    func testOpenedAgainTheLastKnownTimesAndNoAnswerYet() {
        let waiting = card(.waiting)
        XCTAssertEqual(waiting.word, "Updating…")
        XCTAssertEqual(waiting.sub, "Getting live times")
        XCTAssertTrue(waiting.dimmed)
        XCTAssertEqual(waiting.legs.map(\.time), [clock(F.now + 300), clock(F.now + 520)], "opened again: the last known times")
        XCTAssertFalse(waiting.word.contains("make it"))
        XCTAssertFalse(waiting.sub.contains("to spare"))
        let late = card(.waiting, late: true)
        XCTAssertEqual(late.word, "No live times right now")
        XCTAssertEqual(late.legs.map(\.time), ["\u{2013}", "\u{2013}"], "no times at all once it is late")
    }

    func testNoYesIsEverSaidWithoutAnAnswer() {
        for state in [ConnectionNow.State.unknown, .left, .skipped] {
            let said = card(state, who: .mine)
            XCTAssertFalse(said.word.contains("make it"), "\(state)")
            XCTAssertFalse(said.sub.contains("to spare"), "\(state)")
            XCTAssertTrue(said.legs.allSatisfy { $0.time == "\u{2013}" }, "\(state): no time is given without an answer")
        }
        for late in [false, true] {
            let said = card(.waiting, late: late)
            XCTAssertFalse(said.word.contains("make it"), "waiting, late \(late)")
            XCTAssertFalse(said.sub.contains("to spare"), "waiting, late \(late)")
            XCTAssertEqual(said.tone, .plain)
        }
    }

    private func group() -> ConnectionGroup {
        func dep(_ trip: String, _ seconds: Double, _ spare: Double) -> ConnectionDep {
            ConnectionDep(trip: trip, route: "24", head: "Smith <Rd>", stopId: "902", time: F.now + seconds, spare: spare, walk: 42,
                          stop: F.ahead[1], place: F.near.places[2], along: false, live: false)
        }
        return ConnectionGroup(route: "24", head: "Smith <Rd>", deps: [dep("210", 500, -60), dep("211", 900, 300)])
    }

    func testTheListHasOneLinePerDestinationTheOneThereIsTimeFor() {
        let rows = ConnectionWords.rows([group()], route: nil)
        XCTAssertEqual(rows.map(\.trip), ["211"])
        XCTAssertEqual(rows.first?.head, "Smith <Rd>")
        XCTAssertEqual(rows.first?.left, "5 min to spare")
        XCTAssertEqual(rows.first?.when, "\(clock(F.now + 900)) at York")
        XCTAssertEqual(rows.first?.tone, .good)
        XCTAssertEqual(ConnectionWords.rows([group()], route: "24").map(\.trip), ["210", "211"], "a picked route shows the ones after it too")
        XCTAssertEqual(ConnectionWords.rows([group()], route: "24").first?.tone, .bad)
    }

    // The same names the website's test uses, in the order a rider looks for a route.
    private static let numbered = ["0", "0L", "1", "6", "8", "10", "12", "15L", "16", "19", "20", "24", "28", "32", "38", "40", "43", "44",
                                   "48", "52", "65", "73", "83D", "83L", "121", "153", "A", "B", "N", "W"]
    private static let scrambled = ["1", "28", "19", "48", "32", "121", "W", "44", "38", "43", "0", "A", "153", "83L", "15L", "0L", "83D", "N",
                                    "6", "8", "10", "12", "16", "20", "24", "40", "52", "65", "73", "B"]

    func testTheRouteButtonsAreInNumberOrderHoweverTheRoutesWereReached() {
        XCTAssertEqual(Set(Self.scrambled), Set(Self.numbered), "none is lost or added")
        XCTAssertEqual(Connection.inRouteOrder(Self.scrambled), Self.numbered)
        XCTAssertEqual(Connection.inRouteOrder(Self.scrambled.reversed()), Self.numbered)
        XCTAssertEqual(Connection.inRouteOrder(["83L", "83D", "0L", "0", "121", "N", "A"]), ["0", "0L", "83D", "83L", "121", "A", "N"])
    }

    private func dep(_ route: String, _ head: String, _ trip: String, at time: Double, spare: Double) -> ConnectionDep {
        ConnectionDep(trip: trip, route: route, head: head, stopId: "902", time: time, spare: spare, walk: 42,
                      stop: F.ahead[1], place: F.near.places[2], along: false, live: false)
    }

    func testTheListIsByTheTimeOnEachLineNotByAnOldRule() {
        let base = (F.now / 60).rounded(.down) * 60      // the start of a minute: a line prints only the minute
        // The 28 has a bus about to be missed, then one with 49 min to spare; the 43 has one with 5 min. The line shown for the 28
        // is its next bus, so the 43 comes first.
        let g28 = ConnectionGroup(route: "28", head: "Federal", deps: [dep("28", "Federal", "t28a", at: base + 200, spare: -100),
                                                                        dep("28", "Federal", "t28b", at: base + 3200, spare: 49 * 60 + 5)])
        let g43 = ConnectionGroup(route: "43", head: "Wadsworth", deps: [dep("43", "Wadsworth", "t43a", at: base + 560, spare: 5 * 60 + 5)])
        let rows = ConnectionWords.rows([g28, g43], route: nil)
        XCTAssertEqual(rows.map(\.trip), ["t43a", "t28b"])
        XCTAssertEqual(rows.map(\.left), ["5 min to spare", "49 min to spare"])
        XCTAssertEqual(rows.map(\.long), [false, true], "a long wait is still drawn quietly")
        XCTAssertEqual(ConnectionWords.rows([g43, g28], route: nil).map(\.trip), ["t43a", "t28b"], "the order the lines come in does not matter")
    }

    func testAtTheSameMinuteTheNumberComesFirstThenTheDestination() {
        let base = (F.now / 60).rounded(.down) * 60
        let deps = [dep("24", "University", "t24", at: base + 905, spare: 60), dep("8", "Zuni", "t8z", at: base + 910, spare: 60),
                    dep("8", "Alameda", "t8a", at: base + 915, spare: 60), dep("1", "Late", "t1", at: base + 965, spare: 60)]
        let groups = deps.map { ConnectionGroup(route: $0.route, head: $0.head, deps: [$0]) }
        XCTAssertEqual(ConnectionWords.rows(groups, route: nil).map(\.trip), ["t8a", "t8z", "t24", "t1"], "one printed minute: number, then destination")
    }

    func testAPickedRoutesLinesAreInTimeOrderWhateverTheDestination() {
        let base = (F.now / 60).rounded(.down) * 60
        let university = ConnectionGroup(route: "24", head: "University", deps: [dep("24", "University", "u1", at: base + 605, spare: 100),
                                                                                 dep("24", "University", "u2", at: base + 1505, spare: 900)])
        let smith = ConnectionGroup(route: "24", head: "Smith Rd", deps: [dep("24", "Smith Rd", "s1", at: base + 1005, spare: 400),
                                                                           dep("24", "Smith Rd", "s2", at: base + 1205, spare: 600)])
        XCTAssertEqual(ConnectionWords.rows([university, smith], route: "24").map(\.trip), ["u1", "s1", "s2", "u2"])
    }

    func testTheWordsWhenThereIsNothingToPickFrom() {
        XCTAssertEqual(ConnectionWords.theirsNote(.unavailable, route: nil), "Live times aren't available right now.")
        XCTAssertEqual(ConnectionWords.theirsNote(.looking, route: nil), "Looking for connections\u{2026}")
        XCTAssertEqual(ConnectionWords.theirsNote(.groups([]), route: nil), "RTD's live feed has no connections ahead.")
        XCTAssertEqual(ConnectionWords.theirsNote(.groups([]), route: "24"), "RTD's live feed has no 24 you could catch.")
        XCTAssertNil(ConnectionWords.theirsNote(.groups([group()]), route: nil))
        XCTAssertEqual(ConnectionWords.mineSub(near: false, located: false), "Tap it on the map.")
        XCTAssertEqual(ConnectionWords.mineSub(near: false, located: true), "None is right beside you. Tap yours on the map.")
        XCTAssertEqual(ConnectionWords.mineSub(near: true, located: true), "Or tap it on the map.")
        let mine = ConnectionBus(trip: "100", route: "15", head: "Aurora")
        XCTAssertEqual(ConnectionWords.theirsSub(mine: mine, guessed: true), "You're on the 15 to Aurora.")
        XCTAssertEqual(ConnectionWords.theirsSub(mine: mine, guessed: false), "You're on the 15 to Aurora. Pick it here or tap it on the map.")
    }

    // MARK: The map

    private func points(_ list: [CLLocationCoordinate2D]) -> [[Double]] { list.map { [$0.latitude, $0.longitude] } }
    private func at(_ latitude: Double, _ longitude: Double) -> CLLocationCoordinate2D { CLLocationCoordinate2D(latitude: latitude, longitude: longitude) }

    func testTheLineOnTheMapIsOnlyWhatABusHasStillToDrive() {
        let line = [at(39.7, -105), at(39.71, -105), at(39.72, -105), at(39.72, -104.99)]
        XCTAssertEqual(points(Connection.lineAhead(line, at: at(39.714, -105.0001))),
                       [[39.714, -105.0001], [39.72, -105], [39.72, -104.99]])
        XCTAssertEqual(points(Connection.lineAhead(line, at: at(39.69, -105))), [[39.69, -105]] + points(Array(line.dropFirst())),
                       "not on its way yet")
        XCTAssertEqual(points(Connection.lineAhead(line, at: at(39.72, -104.98))), [[39.72, -104.98], [39.72, -104.99]], "past the end")
        XCTAssertEqual(points(Connection.lineAhead([at(39.7, -105)], at: at(39.7, -105))), [])
    }

    func testARouteAlongTheSameStreetComesAfterTheOnesThatCrossIt() {
        let street = (0..<5).map { index in
            StopAhead(stopId: "s\(index)", stopName: "Stop \(index)", sequence: index + 2, latitude: 39.74,
                      longitude: -105 + Double(index) * 0.01, eta: F.now + Double(index + 1) * 60, departure: nil)
        }
        let places = street.enumerated().map { index, stop in
            NearPlace(latitude: stop.latitude, longitude: stop.longitude, ids: [stop.stopId], codes: index == 3 ? [0, 2] : [0])
        }
        let reach = Connection.connectingStops(ahead: street, places: places, routes: ["15", "40"], own: "15L")
        XCTAssertEqual(reach.map { "\($0.route)|\($0.stop.stopId)|\($0.along)" }, ["40|s3|false", "15|s0|true"])
        let short = Connection.connectingStops(ahead: Array(street.dropFirst(2)), places: places, routes: ["15", "40"], own: "15L")
        XCTAssertEqual(short.first?.route, "15", "a short stretch in common is no matter")
    }

    // MARK: Telling a rider

    func testTheAnswerIsReadOutWhenItChangesInKindNeverOnANewMinute() {
        var announcer = ConnectionAnnouncer()
        XCTAssertFalse(announcer.hear("You should make it", settled: true), "the first one is just what is on the card")
        XCTAssertFalse(announcer.hear("You should make it", settled: true), "a new minute is not news")
        XCTAssertFalse(announcer.hear("Updating\u{2026}", settled: false), "not for the moments of no answer")
        XCTAssertFalse(announcer.hear("You should make it", settled: true))
        XCTAssertTrue(announcer.hear("It will be close", settled: true))
        XCTAssertFalse(announcer.hear("It will be close", settled: true))
        announcer.reset()
        XCTAssertFalse(announcer.hear("The 24 has left", settled: true))
    }

    // MARK: A train keeps its id from one trip to the next

    private func vehicle(_ id: String, trip: String) -> Vehicle {
        Vehicle(id: id, route: "A", trip: trip, longitude: -104.99, latitude: 39.74, reported: F.now, occupancy: nil, destination: "",
                guessedRoute: "", atGarage: false, delay: nil, uncertain: false)
    }

    func testATrainWhoseIdMovesOnToANewTripIsNotTheFollowedOneAnyMore() {
        let followed = "500"
        // The train was on trip 500; now the same id is on trip 600, and nothing reports 500.
        let moved = ["7001~x9": vehicle("7001~x9", trip: "600")]
        XCTAssertNil(Connection.followed(trip: followed, hint: "7001~x9", in: moved))
        // Another vehicle is reporting 500: that is the one now.
        let other = moved.merging(["7002~y1": vehicle("7002~y1", trip: followed)]) { a, _ in a }
        XCTAssertEqual(Connection.followed(trip: followed, hint: "7001~x9", in: other)?.id, "7002~y1")
        // Still on 500: the id is found at once.
        let still = ["7001~x9": vehicle("7001~x9", trip: followed), "7002~y1": vehicle("7002~y1", trip: followed)]
        XCTAssertEqual(Connection.followed(trip: followed, hint: "7002~y1", in: still)?.id, "7002~y1")
        // No id to look first: the trip alone, the lowest id when two report it.
        XCTAssertEqual(Connection.followed(trip: followed, hint: nil, in: still)?.id, "7001~x9")
        XCTAssertNil(Connection.followed(trip: "", hint: "7001~x9", in: still))
        XCTAssertNil(Connection.followed(trip: followed, hint: nil, in: [:]))
    }

    func testARiderIsToldATrainsPlainNumberWhileTheIdStaysTheKey() {
        let train = vehicle("20261230_101E_31", trip: "500")
        XCTAssertEqual(train.number, "31")
        XCTAssertEqual(train.id, "20261230_101E_31")
        XCTAssertEqual(ConnectionWords.mineRowSub(train), "31")
    }
}
