import XCTest
#if canImport(RTDLiveMap)
@testable import RTDLiveMap
#else
@testable import RidesCore
#endif

final class DenverTimeTests: XCTestCase {
    func testDayKeyUsesDenverNotUTC() {
        // 11:30 PM on Dec 29 in Denver is already Dec 30 in UTC.
        let late = Made.denver(2026, 12, 29, 23, 30)
        XCTAssertEqual(Denver.key(late), "2026-12-29")
        XCTAssertEqual(Denver.minuteOfDay(late), 23 * 60 + 30)
    }

    func testWallClockSurvivesDaylightSavingChanges() {
        // Spring forward: Sunday March 8, 2026. Fall back: Sunday November 1, 2026.
        for (year, month, day) in [(2026, 3, 8), (2026, 11, 1), (2026, 3, 9)] {
            let moment = Denver.date(on: Made.denver(year, month, day), minuteOfDay: 8 * 60 + 10)
            XCTAssertEqual(Denver.minuteOfDay(moment), 8 * 60 + 10, "\(year)-\(month)-\(day)")
            XCTAssertEqual(Denver.clock(moment), "8:10 AM")
        }
        // A day that gains an hour is still one calendar day apart.
        XCTAssertEqual(Denver.daysBetween(Made.denver(2026, 11, 1, 0, 30), Made.denver(2026, 11, 2, 0, 30)), 1)
        XCTAssertEqual(Denver.daysBetween(Made.denver(2026, 3, 7, 23, 0), Made.denver(2026, 3, 8, 1, 0)), 1)
    }

    func testClockText() {
        XCTAssertEqual(Denver.clock(minutes: 0), "12:00 AM")
        XCTAssertEqual(Denver.clock(minutes: 12 * 60 + 5), "12:05 PM")
        XCTAssertEqual(Denver.clock(minutes: 17 * 60 + 30), "5:30 PM")
    }

    func testServiceDays() {
        let calendar = ServiceCalendar()
        XCTAssertEqual(calendar.serviceDay(on: Made.denver(2026, 12, 30)), .weekday)   // Wednesday
        XCTAssertEqual(calendar.serviceDay(on: Made.denver(2026, 12, 26)), .saturday)
        XCTAssertEqual(calendar.serviceDay(on: Made.denver(2026, 12, 27)), .sunday)
    }

    func testHolidaysRunSundayService() {
        let calendar = ServiceCalendar()
        for (month, day) in [(1, 1), (5, 25), (9, 7), (11, 26), (12, 25)] {
            XCTAssertEqual(calendar.serviceDay(on: Made.denver(2026, month, day)), .sunday, "\(month)/\(day)")
        }
        XCTAssertEqual(calendar.serviceDay(on: Made.denver(2026, 7, 4)), .saturday)    // a Saturday: the weekday governs
        XCTAssertEqual(calendar.serviceDay(on: Made.denver(2026, 5, 26)), .weekday)    // the day after Memorial Day
        XCTAssertEqual(calendar.serviceDay(on: Made.denver(2026, 11, 27)), .weekday)   // the day after Thanksgiving
    }

    func testChangedScheduleOverride() {
        var calendar = ServiceCalendar()
        calendar.overrides["2026-12-31"] = .sunday   // a day the rider knows runs a different timetable
        XCTAssertEqual(calendar.serviceDay(on: Made.denver(2026, 12, 31)), .sunday)
        XCTAssertEqual(calendar.serviceDay(on: Made.denver(2027, 1, 4)), .weekday)
    }
}

final class RideBookTests: XCTestCase {
    func testAddSortsAndRejectsDoubleTap() {
        var book = RideBook()
        let later = Made.ride(vehicle: "6143", at: Made.denver(2026, 12, 29, 17, 30))
        let earlier = Made.ride(vehicle: "6142", at: Made.denver(2026, 12, 29, 8, 10))
        XCTAssertEqual(book.add(later), .added)
        XCTAssertEqual(book.add(earlier), .added)
        XCTAssertEqual(book.rides.map(\.vehicle), ["6142", "6143"])
        // The same vehicle again ten minutes later is the same ride.
        let again = Made.ride(vehicle: "6142", at: Made.denver(2026, 12, 29, 8, 20))
        XCTAssertEqual(book.add(again), .duplicate(earlier.id))
        XCTAssertEqual(book.rides.count, 2)
        // But the same vehicle on the evening run is a second ride.
        XCTAssertEqual(book.add(Made.ride(vehicle: "6142", at: Made.denver(2026, 12, 29, 17, 40))), .added)
    }

    func testARideSavedWithATagMatchesTheSameTrainWithoutIt() {
        var book = RideBook()
        // Saved before the app cut a train's id to its number: the saved text stays as it is.
        let old = Made.ride(route: "A", vehicle: "7001~x9", at: Made.denver(2026, 12, 29, 8, 10))
        XCTAssertEqual(book.add(old), .added)
        XCTAssertEqual(book.rides.first?.vehicle, "7001~x9")
        XCTAssertEqual(old.vehicleNumber, "7001")
        // Looked up by the relay's id or by the plain number: both find it.
        XCTAssertEqual(book.ridesOnVehicle("7001~x9").map(\.id), [old.id])
        XCTAssertEqual(book.ridesOnVehicle("7001").map(\.id), [old.id])
        XCTAssertTrue(book.ridesOnVehicle("7002").isEmpty)
        // A ride saved the new way, ten minutes later, is the same ride; the evening run is a second one.
        XCTAssertEqual(book.add(Made.ride(route: "A", vehicle: "7001", at: Made.denver(2026, 12, 29, 8, 20))), .duplicate(old.id))
        XCTAssertEqual(book.add(Made.ride(route: "A", vehicle: "7001", at: Made.denver(2026, 12, 29, 17, 40))), .added)
        XCTAssertEqual(book.ridesOnVehicle("7001~x9").count, 2)
        // A MyRide row with the plain number is already here too.
        let imported = [Made.ride(route: "A", vehicle: "7001", at: Made.denver(2026, 12, 29, 8, 10), origin: .imported)]
        XCTAssertEqual(book.split(imported: imported).already, 1)
        // What the rider reads and the vehicle count use the plain number.
        XCTAssertEqual(old.detailWords, "Vehicle 7001 · Eastbound")
        XCTAssertEqual(old.originWords, "Vehicle 7001 · marked by you")
        XCTAssertEqual(RideStats.make(from: book.rides).vehicles, ["7001"])
    }

    func testARideSavedWithTheLongTrainIdMatchesTheNumber() {
        var book = RideBook()
        let old = Made.ride(route: "E", vehicle: "20261230_101E_31", at: Made.denver(2026, 12, 29, 8, 10))
        XCTAssertEqual(book.add(old), .added)
        XCTAssertEqual(old.vehicleNumber, "31")
        XCTAssertEqual(book.ridesOnVehicle("31").map(\.id), [old.id])
        XCTAssertEqual(book.ridesOnVehicle("20261230_101E_31").map(\.id), [old.id])
        XCTAssertEqual(book.ridesOnVehicle("31~x9").map(\.id), [old.id])
        XCTAssertEqual(book.add(Made.ride(route: "E", vehicle: "31", at: Made.denver(2026, 12, 29, 8, 20))), .duplicate(old.id))
        XCTAssertEqual(old.detailWords, "Vehicle 31 · Eastbound")
    }

    func testEditDeleteAndDeleteAll() {
        var book = RideBook()
        var ride = Made.ride(at: Made.denver(2026, 12, 29, 8, 10))
        book.add(ride)
        ride.note = "Left early"
        ride.boardingStop = nil
        book.update(ride)
        XCTAssertEqual(book.rides.first?.note, "Left early")
        XCTAssertNil(book.rides.first?.boardingStop)
        book.add(Made.ride(vehicle: "7000", at: Made.denver(2026, 12, 28, 8, 10)))
        book.remove(ride.id)
        XCTAssertEqual(book.rides.map(\.vehicle), ["7000"])
        book.removeAll()
        XCTAssertTrue(book.rides.isEmpty)
    }

    func testImportedRidesAreMergedOnceAndMarked() {
        var book = RideBook()
        book.add(Made.ride(vehicle: "6142", at: Made.denver(2026, 12, 29, 8, 10)))
        let imported = [Made.ride(vehicle: "6142", at: Made.denver(2026, 12, 29, 8, 10), origin: .imported),
                        Made.ride(vehicle: "6150", at: Made.denver(2026, 12, 28, 8, 10), origin: .imported)]
        XCTAssertEqual(book.merge(imported: imported), 1)
        XCTAssertEqual(book.rides.count, 2)
    }

    func testDayQueriesUseDenverDays() {
        var book = RideBook()
        book.add(Made.ride(vehicle: "1", at: Made.denver(2026, 12, 29, 23, 50)))
        book.add(Made.ride(vehicle: "2", at: Made.denver(2026, 12, 30, 0, 5)))
        XCTAssertEqual(book.rides(onDay: "2026-12-29").map(\.vehicle), ["1"])
        XCTAssertEqual(book.rides(onDay: "2026-12-30").map(\.vehicle), ["2"])
        XCTAssertEqual(book.countsByDay(), ["2026-12-29": 1, "2026-12-30": 1])
        XCTAssertEqual(book.rides(from: "2026-12-30", to: nil).count, 1)
        XCTAssertEqual(book.rides(from: nil, to: "2026-12-29").count, 1)
    }

    func testFileRoundTrip() throws {
        var book = RideBook()
        book.add(Made.ride(at: Made.denver(2026, 12, 29, 8, 10)))
        let data = try JSONEncoder().encode(book)
        XCTAssertEqual(try JSONDecoder().decode(RideBook.self, from: data), book)
    }
}

final class RideStatsTests: XCTestCase {
    func testCountsDaysRoutesVehiclesAndPlaces() {
        var rides = Made.commute(on: Made.weekdays(before: Made.denver(2026, 12, 30), count: 4))
        rides.append(Made.ride(route: "A", vehicle: "4001", at: Made.denver(2026, 12, 29, 17, 40), stop: "Union Station", stopId: "U1",
                               direction: "Westbound", point: GeoPoint(latitude: 39.7531, longitude: -105.0006)))
        rides.append(Made.ride(route: "", vehicle: "6320", at: Made.denver(2026, 12, 29, 12, 0), stop: nil, guessed: true))
        let stats = RideStats.make(from: rides)
        XCTAssertEqual(stats.boardings, 6)
        XCTAssertEqual(stats.ridingDays, 4)                       // Dec 29 holds three rides but is one day
        XCTAssertEqual(stats.routes.map(\.route), ["15", "A"])     // the guess is not counted as a route
        XCTAssertEqual(stats.routes.first?.count, 4)
        XCTAssertEqual(stats.vehicles.count, Set(rides.map(\.vehicle)).count)
        XCTAssertEqual(stats.places.first?.name, "Colfax & Speer")
        XCTAssertEqual(stats.places.first?.count, 4)
        XCTAssertTrue(stats.places.contains { !$0.exact })        // the unresolved ride is plotted where the bus was
    }

    func testRanges() {
        let now = Made.denver(2026, 12, 30, 9, 0)
        XCTAssertEqual(StatsRange.thisMonth.bounds(now: now).first, "2026-12-01")
        XCTAssertEqual(StatsRange.thisYear.bounds(now: now).first, "2026-01-01")
        XCTAssertEqual(StatsRange.last30Days.bounds(now: now).first, "2026-12-01")
        XCTAssertNil(StatsRange.all.bounds(now: now).last)
        let swapped = StatsRange.custom("2026-12-10", "2026-12-02").bounds(now: now)
        XCTAssertEqual(swapped.first, "2026-12-02")
        XCTAssertEqual(swapped.last, "2026-12-10")
    }

    func testMonthGrid() {
        let grid = MonthGrid.make(year: 2026, month: 12, counts: ["2026-12-29": 2])
        XCTAssertEqual(grid.weeks.count, 5)
        XCTAssertTrue(grid.weeks.allSatisfy { $0.count == 7 })
        XCTAssertNil(grid.weeks[0][1])                        // December 1, 2026 is a Tuesday: two blanks first
        XCTAssertEqual(grid.weeks[0][2]?.day, 1)
        XCTAssertEqual(grid.weeks.flatMap { $0 }.compactMap { $0 }.count, 31)
        XCTAssertEqual(grid.weeks.flatMap { $0 }.compactMap { $0 }.first { $0.day == 29 }?.count, 2)
        XCTAssertEqual(MonthGrid.title(year: 2026, month: 12), "December 2026")
        XCTAssertEqual(MonthGrid.shifted(year: 2026, month: 12, by: 1).year, 2027)
        XCTAssertEqual(MonthGrid.shifted(year: 2026, month: 1, by: -1).month, 12)
        XCTAssertEqual(DayTitle.text(forKey: "2026-12-30"), "Wednesday, December 30")
    }
}
