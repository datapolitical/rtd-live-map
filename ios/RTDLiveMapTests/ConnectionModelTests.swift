import XCTest
import CoreLocation
@testable import RTDLiveMap

// The flow of "Will I make my connection?": picking the two buses, following them, what is kept on the phone and when it is
// deleted. No network: the app is given the sample fleet (LiveModel.example), whose link never reaches the relay, and the
// made-up stops and answers the screenshots use (SampleConnection).
@MainActor
final class ConnectionModelTests: XCTestCase {
    private var live: LiveModel?
    private var browse: BrowseModel?

    private func freshDefaults() throws -> UserDefaults {
        let name = "connection-model-tests-\(UUID().uuidString)"
        let defaults = try XCTUnwrap(UserDefaults(suiteName: name))
        addTeardownBlock { defaults.removePersistentDomain(forName: name) }
        return defaults
    }

    private var nowS: Double { Date().timeIntervalSince1970 }

    // A pair in real time, for the tests that look at what is kept.
    private func pair(arrive: Double, leave: Double) -> ConnectionPair {
        ConnectionFixture.pair(arrive: arrive, leave: leave)
    }

    // The model with the sample fleet and the sample stops, not yet following.
    private func makeModel(_ defaults: UserDefaults, kept: ConnectionPair? = nil, active: Bool = false) -> ConnectionModel {
        let connection = ConnectionModel(store: ConnectionStore(defaults: defaults))
        if let kept { ConnectionStore(defaults: defaults).save(kept) }
        let world = LiveModel.example()
        let site = SiteData()
        site.stops = .ready(SampleConnection.stopsFile())
        site.near = .ready(SampleConnection.near())
        let around = BrowseModel(live: world, site: site, store: defaults)
        live = world
        browse = around
        connection.attach(live: world, browse: around)
        if active { connection.setActive(true) }
        return connection
    }

    // Following one of the sample pairs, with that pair's made-up answers.
    private func following(_ name: String, _ defaults: UserDefaults) -> ConnectionModel {
        let connection = makeModel(defaults)
        connection.sample = { ms in SampleConnection.message(ms, name: name) }
        connection.startFollowing(SampleConnection.pair(name))
        connection.tick()
        return connection
    }

    private func card(_ connection: ConnectionModel) throws -> WatchCard {
        ConnectionWords.watch(pair: try XCTUnwrap(connection.pair), now: try XCTUnwrap(connection.now), next: connection.next,
                              reporting: connection.reporting, late: connection.late, moved: connection.moved)
    }

    // MARK: What is kept

    func testFollowingKeepsThePairOnThePhoneAndClosingDeletesIt() throws {
        let defaults = try freshDefaults()
        let store = ConnectionStore(defaults: defaults)
        let made = pair(arrive: nowS + 300, leave: nowS + 520)
        let connection = ConnectionModel(store: store)
        connection.startFollowing(made)
        XCTAssertEqual(connection.stage, .watch)
        XCTAssertEqual(store.load(nowMs: nowS * 1000), made)
        connection.close()
        XCTAssertEqual(connection.stage, .idle)
        XCTAssertNil(connection.pair)
        XCTAssertNil(store.load(nowMs: nowS * 1000))
        XCTAssertNil(defaults.string(forKey: Connection.keptKey), "nothing is left behind")
    }

    func testAKeptPairComesBackStraightToTheTwoBusesWhenTheAppOpensAgain() throws {
        let defaults = try freshDefaults()
        let made = pair(arrive: nowS + 300, leave: nowS + 520)
        let connection = makeModel(defaults, kept: made)
        XCTAssertEqual(connection.stage, .watch)
        XCTAssertEqual(connection.pair, made)
        XCTAssertEqual(connection.now?.state, .waiting, "the last known times, until an answer comes")
        let shown = try card(connection)
        XCTAssertTrue(shown.dimmed)
        XCTAssertEqual(shown.legs.map(\.time), [DenverClock.string(made.arrive), DenverClock.string(made.leave)])
    }

    func testAPairPastKeepingIsNotBroughtBackAndIsDeleted() throws {
        let defaults = try freshDefaults()
        let old = pair(arrive: nowS - 2500, leave: nowS - 2000)
        let connection = makeModel(defaults, kept: old)
        XCTAssertEqual(connection.stage, .idle)
        XCTAssertNil(connection.pair)
        XCTAssertNil(defaults.string(forKey: Connection.keptKey))
    }

    func testNothingKeptMeansNothingFollowed() throws {
        let connection = makeModel(try freshDefaults())
        XCTAssertEqual(connection.stage, .idle)
        XCTAssertFalse(connection.showsCard)
    }

    func testBackgroundStopsAskingAndComingBackAsksAgain() throws {
        let defaults = try freshDefaults()
        let made = pair(arrive: nowS + 300, leave: nowS + 520)
        let connection = makeModel(defaults, kept: made, active: true)
        XCTAssertEqual(connection.stage, .watch, "the app is open: straight to the two buses")
        connection.setActive(false)
        XCTAssertEqual(connection.stage, .watch, "kept while the app is away")
        XCTAssertEqual(ConnectionStore(defaults: defaults).load(nowMs: nowS * 1000), made)
        connection.setActive(true)
        XCTAssertEqual(connection.pair, made)
        XCTAssertEqual(connection.now?.state, .waiting)
    }

    // MARK: Which bus are you on

    func testWithNoPositionTheRiderTapsTheirBusAndThenTheOneToCatch() throws {
        let connection = makeModel(try freshDefaults())
        connection.begin()
        XCTAssertEqual(connection.stage, .mine, "no position: nothing is guessed")
        XCTAssertTrue(connection.near.isEmpty)
        XCTAssertTrue(connection.picked("6142"), "a tap on the map answers the question on the card")
        XCTAssertEqual(connection.stage, .theirs)
        XCTAssertEqual(connection.mine?.trip, SampleConnection.ownTrip)
        XCTAssertFalse(connection.guessed)
        XCTAssertTrue(connection.picked("6142"), "the bus they are on is no answer to the second question")
        XCTAssertEqual(connection.stage, .theirs)
    }

    func testExactlyOneBusBesideTheRiderIsTakenForTheirsAndTheyCanSayItIsNot() throws {
        let connection = makeModel(try freshDefaults())
        browse?.rider = RiderFix(latitude: 39.7430, longitude: -104.9996, accuracy: 5)   // a hundred metres from the Free MetroRide, and no other bus
        connection.begin()
        XCTAssertEqual(connection.stage, .theirs)
        XCTAssertTrue(connection.guessed)
        XCTAssertEqual(connection.mine?.route, "FMR")
        connection.notYours()
        XCTAssertEqual(connection.stage, .mine)
        XCTAssertFalse(connection.guessed)
        XCTAssertFalse(connection.near.contains { $0.id == "6350" }, "not offered again")
    }

    func testSeveralBusesBesideTheRiderAreAListNotAGuess() throws {
        let connection = makeModel(try freshDefaults())
        browse?.rider = SampleSite.colfaxRider
        connection.begin()
        XCTAssertEqual(connection.stage, .mine)
        XCTAssertTrue(connection.near.map(\.id).contains("6142"))
        XCTAssertGreaterThan(connection.near.count, 1)
        connection.chooseMine(try XCTUnwrap(live?.fleet?.vehicles["6142"]))
        XCTAssertEqual(connection.stage, .theirs)
    }

    func testFromTheBusCardTheirsIsKnownAndTheListOfWhatCanBeCaughtFollows() throws {
        let defaults = try freshDefaults()
        let connection = makeModel(defaults)
        connection.sample = { ms in SampleConnection.message(ms, name: "plenty") }
        connection.begin(with: try XCTUnwrap(live?.fleet?.vehicles["6142"]))
        XCTAssertEqual(connection.stage, .theirs, "from the vehicle's own button there is no first question")
        XCTAssertFalse(connection.guessed)
        connection.tick()
        guard case .groups(let groups) = connection.list else { return XCTFail("no list: \(connection.list)") }
        let rows = ConnectionWords.rows(groups, route: nil)
        XCTAssertEqual(rows.map(\.route), ["20", "0"], "one row per route and destination, the soonest time on the row first")
        XCTAssertEqual(rows.map(\.trip), ["96263", "96202"])
        XCTAssertEqual(rows[0].left, "no time to spare")
        XCTAssertEqual(rows[1].left, "7 min to spare")
        XCTAssertEqual(connection.routes, ["0", "20"], "the buttons are in number order, not the order the rider gets to them")
        connection.pick(trip: "96202")
        XCTAssertEqual(connection.stage, .watch)
        XCTAssertEqual(connection.pair?.theirs.trip, "96202")
        XCTAssertEqual(connection.pair?.mine.trip, SampleConnection.ownTrip)
        XCTAssertNotNil(ConnectionStore(defaults: defaults).load(nowMs: nowS * 1000), "kept the moment it was picked")
    }

    func testTheRouteButtonsAreInNumberOrderEvenWhenTheRiderReachesTheHigherNumberFirst() throws {
        let connection = makeModel(try freshDefaults())
        // The same sample stops with the two routes' names swapped: the 20 is now caught at the earlier stop, the 0 at the later one.
        let sample = SampleConnection.near()
        browse?.site.near = .ready(NearFile(routes: ["15", "20", "0"], places: sample.places))
        let epoch = SampleConnection.epoch
        connection.sample = { ms in
            StopsMessage(at: ms, feed: ms / 1000 - 8, stops: [
                "20009": StopTimes(times: [StopCall(trip: "96263", time: epoch + 1000, route: "20")]),
                "20010": StopTimes(times: [StopCall(trip: "96202", time: epoch + 700, route: "0")])
            ], problem: false, receivedAt: ms)
        }
        connection.begin(with: try XCTUnwrap(live?.fleet?.vehicles["6142"]))
        connection.tick()
        guard case .groups(let groups) = connection.list else { return XCTFail("no list: \(connection.list)") }
        XCTAssertEqual(groups.map(\.route), ["20", "0"], "reached in this order, which only decides which stops are watched first")
        XCTAssertEqual(connection.routes, ["0", "20"], "the buttons are in number order")
        XCTAssertEqual(ConnectionWords.rows(groups, route: nil).map(\.route), ["0", "20"], "the lines by the time on each one")
    }

    // MARK: Following both: each sample state says what the screenshot should

    func testPlentyOfTimeSaysYouShouldMakeItWithSevenMinutes() throws {
        let connection = following("plenty", try freshDefaults())
        XCTAssertEqual(connection.now?.state, .coming)
        XCTAssertEqual(connection.now?.spare, 420)
        let shown = try card(connection)
        XCTAssertEqual(shown.word, "You should make it")
        XCTAssertEqual(shown.sub, "7 min to spare")
        XCTAssertEqual(shown.tone, .good)
        XCTAssertNil(shown.nextLabel, "with time enough the one after is not in the way")
        XCTAssertEqual(shown.legs.map(\.route), ["15", "0"])
        XCTAssertFalse(shown.dimmed)
    }

    func testInDoubtItSaysSoAndOffersTheNextOne() throws {
        let connection = following("doubt", try freshDefaults())
        XCTAssertEqual(connection.now?.state, .coming)
        XCTAssertEqual(connection.now?.spare, 30)
        let shown = try card(connection)
        XCTAssertEqual(shown.word, "It will be close")
        XCTAssertEqual(shown.sub, "no time to spare")
        XCTAssertEqual(shown.tone, .close)
        XCTAssertEqual(connection.next?.trip, "96264")
        XCTAssertEqual(shown.nextLabel, "Next 20: \(DenverClock.string(try XCTUnwrap(connection.next).time))")
    }

    func testGettingThereSaysWhenTheOtherBusLeavesAndShowsOnlyIt() throws {
        let connection = following("there", try freshDefaults())
        XCTAssertEqual(connection.now?.state, .there)
        let shown = try card(connection)
        XCTAssertEqual(shown.word, "You're there")
        XCTAssertTrue(shown.sub.hasPrefix("The 0 leaves in "), shown.sub)
        XCTAssertEqual(shown.legs.map(\.route), ["0"])
    }

    func testTheOtherBusLeavingSaysSoAndTheWholeMapComesBack() throws {
        let connection = following("left", try freshDefaults())
        XCTAssertEqual(connection.now?.state, .left)
        let shown = try card(connection)
        XCTAssertEqual(shown.word, "The 0 has left")
        XCTAssertTrue(shown.legs.isEmpty)
        let fleet = try XCTUnwrap(live?.fleet)
        var scene = MapScene()
        scene.vehicles = Array(fleet.vehicles.values)
        let out = connection.focused(scene, fleet: fleet, now: nowS)
        XCTAssertEqual(out.vehicles.count, fleet.vehicles.count, "nothing hidden once it is over")
        XCTAssertFalse(connection.focusing)
    }

    // MARK: The map

    func testFollowedTheMapShowsOnlyTheTwoBusesAndTheStop() throws {
        let connection = following("plenty", try freshDefaults())
        let fleet = try XCTUnwrap(live?.fleet)
        var scene = MapScene()
        scene.vehicles = Array(fleet.vehicles.values)
        XCTAssertTrue(connection.focusing)
        let out = connection.focused(scene, fleet: fleet, now: nowS)
        XCTAssertEqual(Set(out.vehicles.map(\.id)), ["6142", "6202"])
        XCTAssertTrue(out.counts.isEmpty)
        XCTAssertTrue(out.outlines.isEmpty)
        XCTAssertEqual(out.foundStop?.id, "S9", "the stop where they meet")
        XCTAssertTrue(out.minutesOn)
    }

    func testOnceTheRiderIsThereOnlyTheOtherBusStaysOnTheMap() throws {
        let connection = following("there", try freshDefaults())
        let fleet = try XCTUnwrap(live?.fleet)
        var scene = MapScene()
        scene.vehicles = Array(fleet.vehicles.values)
        XCTAssertEqual(connection.focused(scene, fleet: fleet, now: nowS).vehicles.map(\.id), ["6202"])
    }

    func testMovingTheMapByHandOffersShowBothAndShowBothTakesItBack() throws {
        let connection = following("plenty", try freshDefaults())
        XCTAssertFalse(connection.moved)
        XCTAssertFalse(try card(connection).showBoth)
        connection.handMoved()
        XCTAssertTrue(connection.moved)
        XCTAssertTrue(try card(connection).showBoth)
        connection.showBoth()
        XCTAssertFalse(connection.moved)
        XCTAssertNotNil(connection.command, "the map is asked to fit the two buses again")
    }

    // MARK: Changing it

    func testChangeGoesBackToThePickWithTheSameBusAndForgetsTheOldPair() throws {
        let defaults = try freshDefaults()
        let connection = following("plenty", defaults)
        connection.change()
        XCTAssertEqual(connection.stage, .theirs)
        XCTAssertEqual(connection.mine?.trip, SampleConnection.ownTrip)
        XCTAssertNil(connection.pair)
        XCTAssertNil(defaults.string(forKey: Connection.keptKey))
    }

    func testFollowingTheNextOneKeepsTheSameStopAndMovesTheTime() throws {
        let defaults = try freshDefaults()
        let connection = following("doubt", defaults)
        let upcoming = try XCTUnwrap(connection.next)
        connection.followNext(upcoming)
        XCTAssertEqual(connection.pair?.theirs.trip, "96264")
        XCTAssertEqual(connection.pair?.leave, upcoming.time)
        XCTAssertEqual(connection.pair?.to.stopId, "20010", "the same stop")
        XCTAssertEqual(ConnectionStore(defaults: defaults).load(nowMs: nowS * 1000)?.theirs.trip, "96264")
    }
}
