import XCTest
#if canImport(RTDLiveMap)
@testable import RTDLiveMap
#else
@testable import RidesCore
#endif

// The banner's line about today's departure: on time, late, early, schedule only, old data, canceled, nothing found.
final class TripNowTests: XCTestCase {
    let now = Made.denver(2026, 12, 30, 7, 58)
    let expected = Made.denver(2026, 12, 30, 8, 10)

    private func at(_ hour: Int, _ minute: Int, _ second: Int = 0) -> Date {
        Made.denver(2026, 12, 30, hour, minute).addingTimeInterval(TimeInterval(second))
    }

    private func trip() -> LearnedTrip {
        let days = Made.weekdays(before: now, count: 10)
        return TripLearning.learn(from: Made.commute(on: days), now: now)[0]
    }

    private func departure(_ id: String, scheduled: Date?, predicted: Date?, canceled: Bool = false) -> TripDeparture {
        TripDeparture(tripId: id, route: "15", scheduled: scheduled, predicted: predicted, canceled: canceled)
    }

    private func observation(_ departures: [TripDeparture], age: TimeInterval = 5, clock: Date? = nil) -> StopObservation {
        StopObservation(stopKey: "id:S6", departures: departures, observedAt: (clock ?? now).addingTimeInterval(-age))
    }

    private func bus(_ tripId: String, reported age: TimeInterval? = 12, clock: Date? = nil) -> VehicleSighting {
        VehicleSighting(id: "6150", tripId: tripId, point: GeoPoint(latitude: 39.7404, longitude: -104.9975),
                        reportedAt: age.map { (clock ?? now).addingTimeInterval(-$0) }, isRail: false)
    }

    private func today(_ departures: [TripDeparture], age: TimeInterval = 5, sightings: [VehicleSighting],
                       clock: Date? = nil) -> TripNow {
        TripNowBuilder.make(trip: trip(), expected: expected, observation: observation(departures, age: age, clock: clock),
                            sightings: sightings, now: clock ?? now)
    }

    private func text(_ value: TripNow, at date: Date? = nil) -> TripNowText { TripNowText.make(value, at: date ?? now) }

    func testOnTimeShowsMinutesAwayAndTheVehiclesReportAge() {
        let result = text(today([departure("t1", scheduled: at(8, 10), predicted: at(8, 10))], sightings: [bus("t1")]))
        XCTAssertEqual(result.lead, "12 min")
        XCTAssertEqual(result.status, "On time")
        XCTAssertEqual(result.detail, "Predicted 8:10 AM · scheduled 8:10 AM")
        XCTAssertEqual(result.vehicle, "Bus 6150 reported 12 s ago")
        XCTAssertEqual(result.tone, .normal)
        XCTAssertTrue(result.current)
        XCTAssertNil(result.also)
    }

    func testLateSaysHowLateAndKeepsBothTimes() {
        let result = text(today([departure("t1", scheduled: at(8, 10), predicted: at(8, 14))], sightings: [bus("t1")]))
        XCTAssertEqual(result.lead, "16 min")
        XCTAssertEqual(result.status, "4 min late")
        XCTAssertEqual(result.detail, "Predicted 8:14 AM · scheduled 8:10 AM")
        XCTAssertEqual(result.tone, .late)
    }

    func testEarlySaysHowEarly() {
        let result = text(today([departure("t1", scheduled: at(8, 10), predicted: at(8, 8))], sightings: [bus("t1")]))
        XCTAssertEqual(result.status, "2 min early")
        XCTAssertEqual(result.tone, .early)
    }

    func testMinutesAwayCountDownAsTheClockMoves() {
        for (clock, want) in [(at(8, 1), "9 min"), (at(8, 9, 30), "1 min"), (at(8, 10, 5), "Due now")] {
            let value = today([departure("t1", scheduled: at(8, 10), predicted: at(8, 10))],
                              sightings: [bus("t1", clock: clock)], clock: clock)
            XCTAssertEqual(text(value, at: clock).lead, want)
        }
    }

    func testAnEarlierDepartureOfTheSameRouteIsOffered() {
        let result = text(today([departure("t1", scheduled: at(8, 10), predicted: at(8, 14)),
                                 departure("t0", scheduled: at(8, 3), predicted: at(8, 4))], sightings: [bus("t1")]))
        XCTAssertEqual(result.lead, "16 min", "the usual trip is still the one that fits the usual time")
        XCTAssertEqual(result.also, "Sooner: 8:04 AM (predicted)")
    }

    func testAnotherRouteIsNeverOffered() {
        var other = departure("x9", scheduled: at(8, 3), predicted: at(8, 4))
        other.route = "20"
        let result = text(today([departure("t1", scheduled: at(8, 10), predicted: at(8, 14)), other], sightings: [bus("t1")]))
        XCTAssertNil(result.also)
    }

    func testScheduleOnlyIsNeverPresentedAsLive() {
        let result = text(today([departure("t1", scheduled: at(8, 10), predicted: nil)], sightings: []))
        XCTAssertEqual(result.lead, "Scheduled 8:10 AM")
        XCTAssertEqual(result.status, "Schedule only")
        XCTAssertEqual(result.detail, "No live position yet")
        XCTAssertNil(result.vehicle)
        XCTAssertFalse(result.current)
        XCTAssertEqual(result.tone, .muted)
    }

    func testOldStopDataSaysNotUpdatedInsteadOfCountingDown() {
        let result = text(today([departure("t1", scheduled: at(8, 10), predicted: at(8, 14))], age: 8 * 60, sightings: [bus("t1")]))
        XCTAssertEqual(result.lead, "Last known 8:14 AM")
        XCTAssertEqual(result.status, "Not updated")
        XCTAssertEqual(result.detail, "Last updated 8 min ago")
        XCTAssertFalse(result.current)
        XCTAssertEqual(result.tone, .warning)
    }

    func testAnOldVehicleReportSaysLastReported() {
        let result = text(today([departure("t1", scheduled: at(8, 10), predicted: at(8, 14))], sightings: [bus("t1", reported: 8 * 60)]))
        XCTAssertEqual(result.status, "Not updated")
        XCTAssertEqual(result.vehicle, "Bus 6150 last reported 8 min ago")
    }

    func testTheDataGrowsOldWhileTheBannerStaysOnScreen() {
        let value = today([departure("t1", scheduled: at(8, 10), predicted: at(8, 14))], sightings: [bus("t1")])
        XCTAssertTrue(text(value, at: at(7, 59)).current)
        XCTAssertEqual(text(value, at: at(8, 1)).status, "Not updated")
    }

    func testAVehicleWithNoReportTimeCountsAsOld() {
        let result = text(today([departure("t1", scheduled: at(8, 10), predicted: at(8, 14))], sightings: [bus("t1", reported: nil)]))
        XCTAssertEqual(result.status, "Not updated")
        XCTAssertEqual(result.detail, "Update time unknown")
        XCTAssertEqual(result.vehicle, "Bus 6150: report time unknown")
    }

    func testCanceledSaysSoAndOffersTheNextOne() {
        let result = text(today([departure("t1", scheduled: at(8, 10), predicted: nil, canceled: true),
                                 departure("t2", scheduled: at(8, 25), predicted: at(8, 26))], sightings: [bus("t1")]))
        XCTAssertEqual(result.lead, "Canceled")
        XCTAssertEqual(result.status, "")
        XCTAssertEqual(result.detail, "Check another trip")
        XCTAssertEqual(result.also, "Next: 8:26 AM (predicted)")
        XCTAssertNil(result.vehicle)
        XCTAssertEqual(result.tone, .warning)
    }

    func testDueNowOffersTheNextOne() {
        let clock = at(8, 11)
        let value = today([departure("t1", scheduled: at(8, 10), predicted: at(8, 10)),
                           departure("t2", scheduled: at(8, 25), predicted: nil)],
                          sightings: [bus("t1", clock: clock)], clock: clock)
        let result = text(value, at: clock)
        XCTAssertEqual(result.lead, "Due now")
        XCTAssertEqual(result.status, "")
        XCTAssertEqual(result.also, "Next: 8:25 AM (scheduled)")
    }

    func testNothingThatFitsTheUsualTimeSaysSoWithoutGuessing() {
        let result = text(today([departure("t9", scheduled: at(9, 30), predicted: at(9, 31))], sightings: []))
        XCTAssertEqual(result.lead, "No prediction")
        XCTAssertEqual(result.detail, "RTD has no time for this stop right now")
        XCTAssertFalse(result.current)
    }

    func testATrainIsNamedAsATrain() {
        var train = bus("t1")
        train.isRail = true
        train.id = "4001"
        let result = text(today([departure("t1", scheduled: at(8, 10), predicted: at(8, 10))], sightings: [train]))
        XCTAssertEqual(result.vehicle, "Train 4001 reported 12 s ago")
    }

    func testFramingTakesInTheStopAndTheVehicleWithRoom() throws {
        let stop = GeoPoint(latitude: 39.7404, longitude: -104.9877)
        let vehicle = GeoPoint(latitude: 39.7404, longitude: -104.9975)
        let region = try XCTUnwrap(TripFraming.region(stop: stop, vehicle: vehicle))
        XCTAssertEqual(region.center.longitude, -104.9926, accuracy: 0.0001)
        XCTAssertGreaterThan(region.longitudeSpan, abs(stop.longitude - vehicle.longitude) * 1.5)
        XCTAssertGreaterThanOrEqual(region.latitudeSpan, TripFraming.leastLatitude)
    }

    func testFramingNeverZoomsInPastAboutAKilometre() throws {
        let stop = GeoPoint(latitude: 39.7404, longitude: -104.9877)
        let region = try XCTUnwrap(TripFraming.region(stop: stop, vehicle: GeoPoint(latitude: 39.7405, longitude: -104.9878)))
        XCTAssertEqual(region.longitudeSpan, TripFraming.leastLongitude)
        XCTAssertEqual(region.latitudeSpan, TripFraming.leastLatitude)
    }

    func testFramingLeavesOutAVehicleFarAwayOrMissing() {
        let stop = GeoPoint(latitude: 39.7404, longitude: -104.9877)
        XCTAssertNil(TripFraming.region(stop: stop, vehicle: nil))
        XCTAssertNil(TripFraming.region(stop: stop, vehicle: GeoPoint(latitude: 39.9, longitude: -105.1)))
    }
}
