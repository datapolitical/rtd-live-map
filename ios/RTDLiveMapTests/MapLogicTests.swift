import XCTest
import CoreLocation
@testable import RTDLiveMap

// The map's rules, each checked against the web rule it copies (public/display.mjs, public/map.js).
final class MapLogicTests: XCTestCase {
    private func vehicle(_ id: String = "1", route: String = "15", guess: String = "", direction: String = "Eastbound",
                         end: String = "", reported: TimeInterval = 1000, uncertain: Bool = false) -> Vehicle {
        Vehicle(id: id, route: route, trip: route.isEmpty ? "" : "trip", longitude: -104.99, latitude: 39.74,
                reported: reported, occupancy: nil, destination: "", guessedRoute: guess, atGarage: false,
                delay: nil, uncertain: uncertain, directionName: direction, freeRideTarget: end)
    }

    // MARK: Location on open, and the opening zoom

    func testMinutesShowAtTheWebsZoom15AndCloserOnly() {
        func shows(_ metres: Double) -> Bool {
            ViewInfo(south: 0, north: 1, west: 0, east: 1, metresPerPoint: metres).showsMinutes
        }
        XCTAssertEqual(ViewInfo.minutesMetresPerPoint, 3.674)
        XCTAssertTrue(shows(3.674))
        XCTAssertTrue(shows(1.8))
        XCTAssertFalse(shows(3.675))
        XCTAssertFalse(shows(3.85))   // Chris's screenshot: 3.85 to 3.95 was outside
        XCTAssertFalse(shows(3.95))
        XCTAssertFalse(shows(0))      // no measurement yet
    }

    func testStreetFramingStaysInsideTheLimitEvenWhenMapKitGivesBackTenPercentMore() {
        XCTAssertLessThan(Framing.framedMetersPerPoint, ViewInfo.minutesMetresPerPoint)
        XCTAssertLessThanOrEqual(Framing.framedMetersPerPoint * 1.10, ViewInfo.minutesMetresPerPoint)
        // What was measured when the app asked for 3.674: 3.95 at worst, 1.075 times the ask.
        XCTAssertLessThanOrEqual(Framing.framedMetersPerPoint * 1.075, ViewInfo.minutesMetresPerPoint)
        // The "never zoom out" test still uses the web's zoom 15.
        XCTAssertFalse(Framing.isFarOut(metersPerPoint: 3.674))
        XCTAssertTrue(Framing.isFarOut(metersPerPoint: 5.2))   // the opening view is about 5 m/pt
    }

    func testOpenAskFollowsThePermissionAndSaysNothingWhenRefused() {
        XCTAssertEqual(OpenAsk.onOpen(.notDetermined), .askPermission)
        XCTAssertEqual(OpenAsk.onOpen(.authorizedWhenInUse), .readNow)
        XCTAssertEqual(OpenAsk.onOpen(.authorizedAlways), .readNow)
        XCTAssertEqual(OpenAsk.onOpen(.denied), .nothing)
        XCTAssertEqual(OpenAsk.onOpen(.restricted), .nothing)
    }

    func testFirstReadingMovesTheMapOnceUnlessTheRiderOrAnotherViewGotThereFirst() {
        var fresh = OpenFix()
        XCTAssertTrue(fresh.moves(riderMoved: false, framed: false))
        XCTAssertFalse(fresh.moves(riderMoved: false, framed: false), "only the first reading moves the map")
        var touched = OpenFix()   // the rider touched the map before the reading came: the map stays, and the chance is spent
        XCTAssertFalse(touched.moves(riderMoved: true, framed: false))
        XCTAssertFalse(touched.moves(riderMoved: false, framed: false))
        var framed = OpenFix()    // a usual-trip banner, a vehicle or a route already framed the map
        XCTAssertFalse(framed.moves(riderMoved: false, framed: true))
        XCTAssertFalse(framed.moves(riderMoved: false, framed: false))
    }

    // MARK: Direction

    func testServiceDirectionTakesTheFirstNamedCompassPoint() {
        XCTAssertEqual(ServiceDirection(name: "Eastbound"), .east)
        XCTAssertEqual(ServiceDirection(name: "Westbound"), .west)
        XCTAssertEqual(ServiceDirection(name: "Northbound"), .north)
        XCTAssertEqual(ServiceDirection(name: " southbound "), .south)
        XCTAssertEqual(ServiceDirection(name: "Northeast"), .east)   // east is checked first, as on the web
        XCTAssertNil(ServiceDirection(name: "Unknown"))
        XCTAssertNil(ServiceDirection(name: ""))
    }

    func testBadgePointsTheWayTheRelayNamesAndNowhereWhenItDoesNot() {
        let now = 1010.0
        XCTAssertEqual(Marker.look(vehicle(direction: "Westbound"), at: now, selectedLine: "").direction, .west)
        XCTAssertNil(Marker.look(vehicle(direction: "Unknown"), at: now, selectedLine: "").direction)
        XCTAssertNil(Marker.look(vehicle(direction: ""), at: now, selectedLine: "").direction)
    }

    // MARK: FreeRide ends

    func testFreeRideEndFollowsTheRelayThenTheDirection() {
        // A routed FreeRide: the relay's end first, then east means Civic Center and west Union Station.
        XCTAssertEqual(Marker.freeEnd(vehicle(route: "FREE", end: "union")), .union)
        XCTAssertEqual(Marker.freeEnd(vehicle(route: "FREE", direction: "Eastbound", end: "union")), .union)
        XCTAssertEqual(Marker.freeEnd(vehicle(route: "FREE", end: "civic")), .civic)
        XCTAssertEqual(Marker.freeEnd(vehicle(route: "FREE", direction: "Eastbound")), .civic)
        XCTAssertEqual(Marker.freeEnd(vehicle(route: "FREE", direction: "Westbound")), .union)
        XCTAssertEqual(Marker.freeEnd(vehicle(route: "FREE", direction: "Westbound", end: "elsewhere")), .union)
        XCTAssertEqual(Marker.freeEnd(vehicle(route: "FREE", direction: "Northbound")), .unknown)
        XCTAssertEqual(Marker.freeEnd(vehicle(route: "FREE", direction: "")), .unknown)
        // A guessed FreeRide uses the relay's end only; its direction name is not enough.
        XCTAssertEqual(Marker.freeEnd(vehicle(route: "", guess: "FREE", direction: "Eastbound", end: "civic")), .civic)
        XCTAssertEqual(Marker.freeEnd(vehicle(route: "", guess: "FREE", direction: "Eastbound")), .unknown)
        XCTAssertEqual(Marker.freeEnd(vehicle(route: "", guess: "20", end: "union")), .unknown)
    }

    // MARK: Which badge

    func testEveryKindOfMarkerLooksLikeTheWebs() {
        let now = 1010.0
        func look(_ item: Vehicle) -> MarkerLook { Marker.look(item, at: now, selectedLine: "") }

        let routed = look(vehicle())
        XCTAssertEqual(routed.kind, .badge)
        XCTAssertFalse(routed.guessed)

        let free = look(vehicle(route: "FREE", direction: "Eastbound"))
        XCTAssertEqual(free.kind, .freeRide(.civic))
        XCTAssertFalse(free.guessed)
        XCTAssertNil(free.direction)

        let guessedBus = look(vehicle(route: "", guess: "20"))
        XCTAssertEqual(guessedBus.kind, .badge)
        XCTAssertTrue(guessedBus.guessed)

        let guessedFree = look(vehicle(route: "", guess: "FREE", end: "union"))
        XCTAssertEqual(guessedFree.kind, .freeRide(.union))
        XCTAssertTrue(guessedFree.guessed)

        // The relay is not sure of the end: the plain dot, ringed.
        let guessedUnknown = look(vehicle(route: "", guess: "FREE"))
        XCTAssertEqual(guessedUnknown.kind, .dot)
        XCTAssertTrue(guessedUnknown.guessed)

        // No route at all: a small dim dot with no ring.
        let none = look(vehicle(route: ""))
        XCTAssertEqual(none.kind, .dot)
        XCTAssertFalse(none.guessed)
    }

    // MARK: Lit and faded

    func testTheSelectedRoutesVehiclesStayLitAndTheRestFade() {
        let fifteen = vehicle("a", route: "15")
        let guessed = vehicle("b", route: "", guess: "15")
        let other = vehicle("c", route: "20")
        let none = vehicle("d", route: "")
        XCTAssertEqual([fifteen, guessed, other, none].map { Marker.light(of: $0, selectedLine: "") },
                       [.normal, .normal, .normal, .normal])
        XCTAssertEqual([fifteen, guessed, other, none].map { Marker.light(of: $0, selectedLine: "15") },
                       [.lit, .lit, .faded, .faded])
        let now = 1010.0
        XCTAssertEqual(Marker.look(other, at: now, selectedLine: "15").light, .faded)
        XCTAssertEqual(Marker.look(fifteen, at: now, selectedLine: "15").light, .lit)
        XCTAssertEqual(Marker.fadedAlpha, 0.9, accuracy: 0.0001)   // the web's opacity for a faded badge
    }

    // MARK: Last known

    func testAVehicleIsLastKnownByItsOwnPositionAgeOnly() {
        let item = vehicle(reported: 1000)
        XCTAssertEqual(item.positionState(at: 1000), .current)
        XCTAssertEqual(item.positionState(at: 1119), .current)
        XCTAssertEqual(item.positionState(at: 1120), .old)      // two minutes: BAR_OLD_MS is inclusive
        XCTAssertEqual(item.positionState(at: 5000), .old)
        XCTAssertFalse(item.needsCaution(at: 1119))
        XCTAssertTrue(item.needsCaution(at: 1120))
        // A fix dated after the phone's clock counts as just now.
        XCTAssertEqual(item.positionState(at: 900), .current)
        XCTAssertEqual(item.age(at: 900), 0)
        // No fix time: not current, and not given an age.
        let unsure = vehicle(reported: 1000, uncertain: true)
        XCTAssertEqual(unsure.positionState(at: 1010), .unknown)
        XCTAssertNil(unsure.age(at: 1010))
        XCTAssertTrue(unsure.needsCaution(at: 1010))
        XCTAssertEqual(vehicle(reported: 0).positionState(at: 1010), .unknown)
    }

    func testReturningToTheAppDoesNotDimVehiclesThatAreStillFresh() {
        // After a short time away the fleet on screen keeps its vehicles. Each one is judged on its own report.
        let fresh = vehicle("a", reported: 2000)
        let stale = vehicle("b", reported: 1500)
        let now = 2060.0
        XCTAssertEqual(Marker.look(fresh, at: now, selectedLine: "").position, .current)
        XCTAssertEqual(Marker.look(stale, at: now, selectedLine: "").position, .old)
    }

    // MARK: Staying connected

    func testHiddenPolicyMatchesTheWeb() {
        XCTAssertEqual(Hidden.keepSeconds, 60)
        XCTAssertFalse(Hidden.shouldReconnect(socketOpen: true, silence: 5))
        XCTAssertFalse(Hidden.shouldReconnect(socketOpen: true, silence: 30))
        XCTAssertTrue(Hidden.shouldReconnect(socketOpen: true, silence: 31))
        XCTAssertTrue(Hidden.shouldReconnect(socketOpen: false, silence: 0))
    }

    // MARK: Tap through a stack

    func testTappingTheSameSpotStepsThroughTheStack() {
        var stack = StackCycle()
        let pile = ["a", "b", "c"]
        var result = stack.tap(hit: pile, selected: nil, sameSpot: false)
        XCTAssertEqual(result?.id, "a")
        XCTAssertEqual(result?.fresh, true)
        var chosen = "a"
        var seen = [String]()
        for _ in 0..<4 {
            result = stack.tap(hit: pile, selected: chosen, sameSpot: true)
            XCTAssertEqual(result?.fresh, false)
            chosen = result?.id ?? ""
            seen.append(chosen)
        }
        XCTAssertEqual(seen, ["b", "c", "a", "b"])
    }

    func testTappingSomewhereElseStartsANewPile() {
        var stack = StackCycle()
        _ = stack.tap(hit: ["a", "b"], selected: nil, sameSpot: false)
        let moved = stack.tap(hit: ["z"], selected: "a", sameSpot: false)
        XCTAssertEqual(moved?.id, "z")
        XCTAssertEqual(moved?.fresh, true)
        // A lone vehicle stays selected when tapped again.
        XCTAssertEqual(stack.tap(hit: ["z"], selected: "z", sameSpot: true)?.id, "z")
        // The pile's nearest is not the selected one and the finger moved: a new pile, nearest first.
        let fresh = stack.tap(hit: ["b", "a"], selected: "a", sameSpot: false)
        XCTAssertEqual(fresh?.id, "b")
        XCTAssertEqual(fresh?.fresh, true)
        XCTAssertNil(stack.tap(hit: [], selected: "a", sameSpot: true))
    }

    // MARK: Selecting, following and stops

    func testFollowingStartsOnSelectionAndEndsWhenTheRiderMovesTheMap() {
        var state = Selection()
        XCTAssertFalse(state.following)
        state.select("6142")
        XCTAssertEqual(state.vehicle, "6142")
        XCTAssertTrue(state.following)
        state.riderMoved()
        XCTAssertFalse(state.following)
        XCTAssertEqual(state.vehicle, "6142")
        state.recenter()
        XCTAssertTrue(state.following)
        state.select(nil)
        XCTAssertNil(state.vehicle)
        XCTAssertFalse(state.following)
        state.recenter()
        XCTAssertFalse(state.following)
    }

    func testPickingAStopStopsFollowingAndBackToBusFollowsAgain() {
        var state = Selection()
        XCTAssertFalse(state.pick(stop: 3, fromMap: false))   // nothing selected
        state.select("6142")
        XCTAssertTrue(state.pick(stop: 7, fromMap: false))
        XCTAssertEqual(state.stop, 7)
        XCTAssertFalse(state.following)
        // The list's picked stop is also the way back; the map's is not.
        XCTAssertTrue(state.pick(stop: 7, fromMap: true))
        XCTAssertEqual(state.stop, 7)
        XCTAssertFalse(state.pick(stop: 7, fromMap: false))
        XCTAssertNil(state.stop)
        XCTAssertTrue(state.following)
        XCTAssertTrue(state.pick(stop: 8, fromMap: true))
        state.backToBus()
        XCTAssertNil(state.stop)
        XCTAssertTrue(state.following)
        // Selecting another vehicle forgets the stop.
        _ = state.pick(stop: 9, fromMap: false)
        state.select("4001")
        XCTAssertNil(state.stop)
    }

    func testThePickedStopIsDroppedOnceTheBusHasPassedIt() {
        var state = Selection()
        state.select("6142")
        _ = state.pick(stop: 5, fromMap: false)
        state.dropStop(ifMissingFrom: [5, 6, 7])
        XCTAssertEqual(state.stop, 5)
        state.dropStop(ifMissingFrom: [6, 7])
        XCTAssertNil(state.stop)
    }

    func testUpcomingStopsAreThoseNotYetReachedAndTheLineKeepsEveryPosition() {
        let rows = [
            Arrival(id: 3, stop: "C", time: nil, predicted: false),
            Arrival(id: 2, stop: "B", time: 150, predicted: true, latitude: 39.7, longitude: -105.0),
            Arrival(id: 1, stop: "A", time: 90, predicted: true, latitude: 39.6, longitude: -105.1),
            Arrival(id: 4, stop: "D", time: 200, predicted: false, latitude: 39.8, longitude: -104.9)
        ]
        XCTAssertEqual(rows.upcoming(at: 100).map(\.stop), ["B", "D"])
        XCTAssertEqual(rows.upcoming(at: 150).map(\.stop), ["B", "D"])
        XCTAssertEqual(rows.upcoming(at: 151).map(\.stop), ["D"])
        XCTAssertEqual(rows.path.map(\.latitude), [39.6, 39.7, 39.8])   // in order, past stops included
    }

    // MARK: Moving the map

    func testPanOnlyWhenThePointLeavesTheUsableArea() {
        let bounds = CGSize(width: 400, height: 800)
        let insets = UIEdgeInsets(top: 100, left: 40, bottom: 50, right: 40)
        XCTAssertNil(Framing.pan(point: CGPoint(x: 200, y: 400), bounds: bounds, insets: insets))
        XCTAssertNil(Framing.pan(point: CGPoint(x: 40, y: 750), bounds: bounds, insets: insets))
        XCTAssertEqual(Framing.pan(point: CGPoint(x: 200, y: 60), bounds: bounds, insets: insets), CGVector(dx: 0, dy: -40))
        XCTAssertEqual(Framing.pan(point: CGPoint(x: 390, y: 400), bounds: bounds, insets: insets), CGVector(dx: 30, dy: 0))
        XCTAssertEqual(Framing.pan(point: CGPoint(x: 10, y: 790), bounds: bounds, insets: insets), CGVector(dx: -30, dy: 40))
        XCTAssertNil(Framing.pan(point: CGPoint(x: 10, y: 10), bounds: .zero, insets: insets))
    }

    func testOnlyAWideViewZoomsInAndNeverOut() {
        XCTAssertTrue(Framing.isFarOut(metersPerPoint: 10))
        XCTAssertFalse(Framing.isFarOut(metersPerPoint: Framing.streetMetersPerPoint))
        XCTAssertFalse(Framing.isFarOut(metersPerPoint: 1))
    }

    // MARK: Location

    func testOnlyARealDenialIsTreatedAsUnavailable() {
        func code(_ value: CLError.Code) -> NSError { NSError(domain: kCLErrorDomain, code: value.rawValue) }
        XCTAssertEqual(LocationFailure.classify(code(.denied)), .denied)
        XCTAssertEqual(LocationFailure.classify(code(.locationUnknown)), .retry)
        XCTAssertEqual(LocationFailure.classify(code(.network)), .retry)
        XCTAssertEqual(LocationFailure.classify(code(.headingFailure)), .quiet)
        XCTAssertEqual(LocationFailure.classify(code(.rangingFailure)), .quiet)
        XCTAssertEqual(LocationFailure.classify(NSError(domain: NSURLErrorDomain, code: -1009)), .quiet)
        XCTAssertEqual(LocationFailure.classify(CLError(.denied)), .denied)
        XCTAssertEqual(LocationFailure.classify(CLError(.locationUnknown)), .retry)
    }

    // MARK: Stored vehicles and the clock

    func testDirectionSurvivesTheCache() throws {
        let item = vehicle(route: "FREE", direction: "Westbound", end: "union")
        let restored = try JSONDecoder().decode(Vehicle.self, from: JSONEncoder().encode(item))
        XCTAssertEqual(restored, item)
        XCTAssertEqual(restored.directionName, "Westbound")
        XCTAssertEqual(restored.freeRideTarget, "union")
    }

    func testClockShowsDenverTime() {
        let text = DenverClock.string(0)   // midnight UTC is 5 PM the day before in Denver
        XCTAssertTrue(text.hasPrefix("5:00"), text)
        XCTAssertTrue(text.contains("PM"), text)
    }

    // MARK: A train's plain number (the relay names a train "number~tag")

    func testATrainIdWithATagGivesThePlainNumber() {
        XCTAssertEqual(vehicle("7001~x9", route: "A").number, "7001")
        XCTAssertEqual(Vehicle.plainNumber("7001~x9"), "7001")
        XCTAssertEqual(Vehicle.plainNumber("7001~x9~y"), "7001")
        // The id itself is not touched: it is still the key for every lookup.
        XCTAssertEqual(vehicle("7001~x9", route: "A").id, "7001~x9")
    }

    func testThePublicFeedsLongTrainIdGivesThePlainNumber() {
        XCTAssertEqual(Vehicle.plainNumber("20261230_101E_31"), "31")
        XCTAssertEqual(Vehicle.plainNumber("20261230_113G_113G_21"), "21")
        XCTAssertEqual(Vehicle.plainNumber("20261230_101E_31~x9"), "31")
        XCTAssertEqual(vehicle("20261230_101E_31", route: "E").number, "31")
        XCTAssertEqual(vehicle("20261230_101E_31", route: "E").id, "20261230_101E_31")
        // Not that form: unchanged.
        XCTAssertEqual(Vehicle.plainNumber("2026123_101E_31"), "2026123_101E_31")
        XCTAssertEqual(Vehicle.plainNumber("20261230_31"), "20261230_31")
        XCTAssertEqual(Vehicle.plainNumber("20261230-101E-31"), "20261230-101E-31")
        XCTAssertEqual(Vehicle.plainNumber("2026123x_101E_31"), "2026123x_101E_31")
        XCTAssertEqual(Vehicle.plainNumber("6142"), "6142")
    }

    func testABusIdIsUnchanged() {
        XCTAssertEqual(vehicle("6142").number, "6142")
        XCTAssertEqual(Vehicle.plainNumber("6142"), "6142")
        XCTAssertEqual(Vehicle.plainNumber(""), "")
        XCTAssertEqual(Vehicle.plainNumber("0a1b2c3d-1111-2222-3333-444455556666"), "0a1b2c3d-1111-2222-3333-444455556666")
    }

    func testSearchingATrainNumberFindsTheTrainAndTheRowKeepsTheRawId() {
        let routes = ["A": Route(label: "A", name: "Made-up line", isRail: true, colorKey: "A"),
                      "B": Route(label: "B", name: "Other made-up line", isRail: true, colorKey: "B"),
                      "15": Route(label: "15", name: "East Colfax Avenue", isRail: false, colorKey: "15")]
        // Two trains on different lines sharing a number, and a bus.
        let vehicles = [vehicle("7001~x9", route: "A"), vehicle("7001~y2", route: "B"), vehicle("6142", route: "15")]
        let found = Find.searchBuses(vehicles, "7001", routes: routes)
        XCTAssertEqual(Set(found.map(\.vehicleId)), ["7001~x9", "7001~y2"])
        XCTAssertEqual(found.map(\.number), ["7001", "7001"])
        XCTAssertEqual(found.map(\.kind), ["Train", "Train"])
        XCTAssertEqual(Set(found.map(\.routeId)), ["A", "B"])
        // A prefix finds the same trains, and the bus is found as before.
        XCTAssertEqual(Set(Find.searchBuses(vehicles, "70", routes: routes).map(\.vehicleId)), ["7001~x9", "7001~y2"])
        XCTAssertEqual(Find.searchBuses(vehicles, "6142", routes: routes).map(\.vehicleId), ["6142"])
        // The rows the search sheet shows key on the raw id, so a tap still finds the vehicle in the fleet.
        let rows = Find.results(query: "7001", routes: routes, vehicles: vehicles)
        XCTAssertEqual(Set(rows.map(\.key)), ["bus:7001~x9", "bus:7001~y2"])
    }

    func testSearchingFindsATrainInTheLongFormAndKeepsItsRawId() {
        let routes = ["E": Route(label: "E", name: "Made-up line", isRail: true, colorKey: "E"),
                      "G": Route(label: "G", name: "Other made-up line", isRail: true, colorKey: "G")]
        let vehicles = [vehicle("20261230_101E_31", route: "E"), vehicle("20261230_113G_113G_21", route: "G")]
        let found = Find.searchBuses(vehicles, "31", routes: routes)
        XCTAssertEqual(found.map(\.vehicleId), ["20261230_101E_31"])
        XCTAssertEqual(found.map(\.number), ["31"])
        XCTAssertEqual(found.map(\.kind), ["Train"])
        XCTAssertEqual(Find.searchBuses(vehicles, "21", routes: routes).map(\.vehicleId), ["20261230_113G_113G_21"])
        XCTAssertEqual(Find.results(query: "31", routes: routes, vehicles: vehicles).map(\.key), ["bus:20261230_101E_31"])
    }

    #if DEBUG
    // The sample the screenshots use has to contain what they are meant to show.
    func testSampleFleetHasEveryKindOfMarker() throws {
        let now = 1_800_000_000.0
        let fleet = SampleFleet.fleet(now: now)
        XCTAssertGreaterThanOrEqual(fleet.vehicles.count, 38)
        XCTAssertEqual(fleet.inService.count, fleet.vehicles.count - 4)   // one parked at a garage, three in Platte's yard
        let looks = fleet.inService.map { Marker.look($0, at: now, selectedLine: "") }
        XCTAssertTrue(looks.contains { $0.kind == .freeRide(.union) && !$0.guessed })
        XCTAssertTrue(looks.contains { $0.kind == .freeRide(.civic) && !$0.guessed })
        XCTAssertTrue(looks.contains { $0.kind == .freeRide(.unknown) })
        XCTAssertTrue(looks.contains { $0.kind == .freeRide(.civic) && $0.guessed })
        XCTAssertTrue(looks.contains { $0.kind == .badge && $0.guessed })
        XCTAssertTrue(looks.contains { $0.kind == .dot && !$0.guessed })
        XCTAssertTrue(looks.contains { $0.position == .old })
        XCTAssertTrue(looks.contains { $0.position == .unknown })
        for direction in [ServiceDirection.east, .west, .north, .south] {
            XCTAssertTrue(looks.contains { $0.direction == direction })
        }
        let rows = SampleFleet.stops(now: now)
        XCTAssertEqual(rows.path.count, rows.count)
        XCTAssertFalse(rows.upcoming(at: now).isEmpty)
        XCTAssertLessThan(rows.upcoming(at: now).count, rows.count)   // some stops are behind the bus
        XCTAssertNotNil(fleet.vehicles["6142"]?.tripToRequest)
    }
    #endif
}
