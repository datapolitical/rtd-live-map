import XCTest
#if canImport(RTDLiveMap)
@testable import RTDLiveMap
#else
@testable import RidesCore
#endif

// Every file, stop, station and ride in this file is made up. No real rider's history is used or needed.

private enum MadeFile {
    static let header = "boarded_at,route,vehicle,latitude,longitude,stop_or_validator,product,media,result,trip_start,product_end,scan_id"

    // 2026-12-DD at HH:MM:SS with Denver's winter offset.
    static func time(_ day: Int, _ hour: Int, _ minute: Int, _ second: Int = 0) -> String {
        String(format: "2026-12-%02dT%02d:%02d:%02d-07:00", day, hour, minute, second)
    }

    static let pass = "\"Made-up pass\r\nSecond line of the name\""

    static func row(_ time: String, route: String = "15", vehicle: String = "7001", lat: String = "39.7400", lon: String = "-104.9900",
                    stop: String = "90001", scan: String, product: String = MadeFile.pass) -> String {
        [time, route, vehicle, lat, lon, stop, product, "SMARTCARD", "NEW_FARE", "", "", scan].joined(separator: ",")
    }

    // A tap on a station platform: no route, no stop, and the validator's name where the vehicle goes.
    static func tap(_ time: String, validator: String, lat: String = "", lon: String = "", scan: String) -> String {
        row(time, route: "", vehicle: validator, lat: lat, lon: lon, stop: "", scan: scan)
    }

    static func file(_ rows: [String], header: String = MadeFile.header, bom: Bool = false, ending: String = "\r\n") -> String {
        (bom ? "\u{FEFF}" : "") + ([header] + rows).joined(separator: "\r\n") + ending
    }

    // A small made-up stop list: one bus stop with two ids, a station, Union Station, and two places with the same name.
    static let stops = ImportStops(places: [
        place("90001", "Colfax & Speer", ids: ["90001", "90011"], lat: 39.7403, lon: -104.9900),
        place("90003", "16th Street / Stout Station", ids: ["90003"], lat: 39.7458, lon: -104.9930),
        place("90004", "Union Station", ids: ["90004", "90005"], lat: 39.7531, lon: -105.0006),
        place("90006", "Evans Station", ids: ["90006"], lat: 39.6781, lon: -104.9926),
        place("90007", "Evans Station", ids: ["90007"], lat: 39.6800, lon: -104.9900)
    ])

    static func place(_ id: String, _ name: String, ids: [String], lat: Double, lon: Double) -> StopPlace {
        StopPlace(id: id, name: name, dir: "", latitude: lat, longitude: lon, ids: ids, gates: [:], routes: [], words: [])
    }
}

private func readMade(_ rows: [String], name: String = "rides-2026-12-30.csv", header: String = MadeFile.header,
                  stops: ImportStops = MadeFile.stops) throws -> ImportedFile {
    switch MyRideImport.read(text: MadeFile.file(rows, header: header), fileName: name, stops: stops) {
    case .success(let file): return file
    case .failure(let problem):
        XCTFail("The made-up file was refused: \(problem)")
        throw problem
    }
}

// MARK: - The text of the file

final class CSVTextTests: XCTestCase {
    func testQuotedCellsKeepLineBreaksCommasAndQuotes() {
        let table = CSVText.parse("a,\"b\r\nc\",\"d,e\",\"say \"\"hi\"\"\"\r\n1,2,3,4\r\n")
        XCTAssertEqual(table.rows.count, 2)
        XCTAssertEqual(table.rows[0], ["a", "b\r\nc", "d,e", "say \"hi\""])
        XCTAssertEqual(table.rows[1], ["1", "2", "3", "4"])
        XCTAssertFalse(table.openQuote)
    }

    func testALineBreakInsideQuotesIsNotARowEnd() {
        let table = CSVText.parse(MadeFile.file([MadeFile.row(MadeFile.time(29, 8, 15), scan: "1"),
                                                 MadeFile.row(MadeFile.time(29, 17, 40), scan: "2")]))
        XCTAssertEqual(table.rows.count, 3)                                  // the header and two rows, not five lines
        XCTAssertTrue(table.rows.allSatisfy { $0.count == 12 })
        XCTAssertEqual(table.rows[1][6], "Made-up pass\r\nSecond line of the name")
    }

    func testAByteOrderMarkIsDropped() {
        let table = CSVText.parse("\u{FEFF}a,b\r\n1,2")
        XCTAssertEqual(table.rows, [["a", "b"], ["1", "2"]])
    }

    func testEveryKindOfLineEndAndNoEndAtAll() {
        XCTAssertEqual(CSVText.parse("a,b\r\n1,2\n3,4\r5,6").rows, [["a", "b"], ["1", "2"], ["3", "4"], ["5", "6"]])
    }

    func testEmptyCellsAndATrailingComma() {
        XCTAssertEqual(CSVText.parse("a,,c,\r\n").rows, [["a", "", "c", ""]])
    }

    func testATextThatEndsInsideQuotesIsReported() {
        let table = CSVText.parse("a,b\r\n1,\"cut off")
        XCTAssertTrue(table.openQuote)
        XCTAssertEqual(table.rows.last, ["1", "cut off"])
    }
}

// MARK: - Reading a file into rides

final class MyRideImportTests: XCTestCase {
    func testAGoodFileMakesOneRidePerRowOldestFirst() throws {
        let file = try readMade([MadeFile.row(MadeFile.time(29, 8, 15), vehicle: "7001", scan: "1001"),
                             MadeFile.row(MadeFile.time(29, 17, 40), vehicle: "7002", scan: "1002"),
                             MadeFile.row(MadeFile.time(30, 7, 55), vehicle: "7003", scan: "1003")])
        XCTAssertEqual(file.rides.count, 3)
        XCTAssertEqual(file.summary.rows, 3)
        XCTAssertEqual(file.summary.rides, 3)
        XCTAssertEqual(file.summary.skippedCount, 0)
        XCTAssertEqual(file.rides.map(\.vehicle), ["7001", "7002", "7003"])
        XCTAssertEqual(file.summary.first, Made.denver(2026, 12, 29, 8, 15))
        XCTAssertEqual(file.summary.last, Made.denver(2026, 12, 30, 7, 55))
        XCTAssertTrue(file.rides.allSatisfy { $0.origin == .imported })
        XCTAssertFalse(file.summary.incomplete)
    }

    func testABusRideTakesOnlyWhatTheFileSays() throws {
        let file = try readMade([MadeFile.row(MadeFile.time(29, 8, 15), vehicle: "7001", stop: "90011", scan: "1001")])
        let ride = try XCTUnwrap(file.rides.first)
        XCTAssertEqual(ride.route, "15")
        XCTAssertEqual(ride.routeLabel, "15")
        XCTAssertEqual(ride.vehicle, "7001")
        XCTAssertEqual(ride.boardingStop?.name, "Colfax & Speer")
        XCTAssertEqual(ride.boardingStop?.id, "90011")          // the stop the file names, not the place's first id
        XCTAssertEqual(ride.boardingStop?.inferred, false)
        XCTAssertEqual(ride.direction, "")
        XCTAssertEqual(ride.destination, "")
        XCTAssertNil(ride.trip)
        XCTAssertNil(ride.leavingStop)
        XCTAssertEqual(ride.place, GeoPoint(latitude: 39.74, longitude: -104.99))
        XCTAssertEqual(ride.scanId, "1001")
        XCTAssertFalse(ride.isTrainTap)
        XCTAssertEqual(file.summary.stopsNamed, 1)
        XCTAssertEqual(file.summary.buses, 1)
    }

    func testTheTimeKeepsItsOffset() throws {
        let file = try readMade([MadeFile.row("2026-12-29T15:15:00Z", scan: "1"), MadeFile.row("2026-12-29T08:16:00.500-07:00", scan: "2")])
        XCTAssertEqual(file.rides.map { Denver.minuteOfDay($0.boardedAt) }, [8 * 60 + 15, 8 * 60 + 16])
        XCTAssertNil(MyRideImport.time("2026-12-29T08:15:00"))              // no offset: not a time to trust
        XCTAssertNil(MyRideImport.time("yesterday"))
        XCTAssertNil(MyRideImport.time("1969-12-29T08:15:00-07:00"))
    }

    func testAByteOrderMarkAndPlainLineFeedsAreAccepted() {
        let text = MadeFile.file([MadeFile.row(MadeFile.time(29, 8, 15), scan: "1")], bom: true)
            .replacingOccurrences(of: "\r\n", with: "\n")
        var bytes: [UInt8] = [0xEF, 0xBB, 0xBF]
        bytes += Array(text.utf8)
        guard case .success(let file) = MyRideImport.read(Data(bytes), fileName: "rides-2026-12-30.csv", stops: MadeFile.stops) else {
            return XCTFail("a file with a byte order mark and line feeds should be read")
        }
        XCTAssertEqual(file.rides.count, 1)
        // The same text in UTF-16 with its mark.
        guard let wide = MadeFile.file([MadeFile.row(MadeFile.time(29, 8, 15), scan: "1")]).data(using: .utf16),
              case .success(let again) = MyRideImport.read(wide, fileName: "x.csv", stops: MadeFile.stops) else {
            return XCTFail("a UTF-16 file with its mark should be read")
        }
        XCTAssertEqual(again.rides.count, 1)
    }

    func testTheGuardApostropheIsTakenOffAndOnlyThatOne() throws {
        XCTAssertEqual(MyRideImport.clean("'=SUM(1)"), "=SUM(1)")
        XCTAssertEqual(MyRideImport.clean("'+1"), "+1")
        XCTAssertEqual(MyRideImport.clean("'-104.99"), "-104.99")
        XCTAssertEqual(MyRideImport.clean("'@home"), "@home")
        XCTAssertEqual(MyRideImport.clean("'Tis"), "'Tis")                  // an apostrophe that is part of the text stays
        XCTAssertEqual(MyRideImport.clean("  15  "), "15")
        let file = try readMade([MadeFile.row(MadeFile.time(29, 8, 15), lat: "'+39.7400", lon: "'-104.9900", scan: "1")])
        XCTAssertEqual(file.rides.first?.place, GeoPoint(latitude: 39.74, longitude: -104.99))
    }

    func testTheColumnsAreFoundByNameInAnyOrder() throws {
        let header = "scan_id,vehicle,boarded_at,route,stop_or_validator,extra"
        let row = "9001,7001,\(MadeFile.time(29, 8, 15)),15,90001,ignored"
        let file = try readMade([row], header: header)
        XCTAssertEqual(file.rides.first?.vehicle, "7001")
        XCTAssertEqual(file.rides.first?.scanId, "9001")
        XCTAssertNil(file.rides.first?.place)                              // no latitude or longitude columns
    }

    func testMissingColumnsGiveAPlainMessageAndNothingElse() {
        let header = "boarded_at,vehicle,latitude,longitude,stop_or_validator,scan_id"        // no route column
        let result = MyRideImport.read(text: MadeFile.file(["x,y,z,1,2,3"], header: header), fileName: "a.csv", stops: MadeFile.stops)
        guard case .failure(let problem) = result else { return XCTFail("a file without a route column should be refused") }
        XCTAssertEqual(problem, .notRideList(missing: ["route"]))
        XCTAssertTrue(problem.message.contains("route"))
        XCTAssertTrue(problem.message.hasPrefix("This is not a ride list"))
        XCTAssertTrue(problem.message.hasSuffix("Nothing was added."))
        XCTAssertTrue(problem.explainsFormat)
        let noTime = MyRideImport.read(text: MadeFile.file([], header: "route,vehicle"), fileName: "a.csv", stops: .empty)
        XCTAssertEqual(noTime.failureValue, .notRideList(missing: ["boarded_at"]))
    }

    func testOnlyTheMessagesAboutTheFileShapePointToTheFormatSheet() {
        XCTAssertEqual(MyRideImport.neededColumns, ["boarded_at", "route"])
        XCTAssertTrue(ImportProblem.notRideList(missing: ["route"]).explainsFormat)
        XCTAssertTrue(ImportProblem.notText.explainsFormat)
        XCTAssertTrue(ImportProblem.nothingReadable(rows: 3).explainsFormat)
        for problem in [ImportProblem.empty, .tooBig, .unreadable, .noRows] { XCTAssertFalse(problem.explainsFormat) }
    }

    func testEmptyFilesAndFilesWithNoRows() {
        for text in ["", "\r\n\r\n", "   \r\n"] {
            XCTAssertEqual(MyRideImport.read(text: text, fileName: "a.csv", stops: .empty).failureValue, .empty, "'\(text)'")
        }
        XCTAssertEqual(MyRideImport.read(Data(), fileName: "a.csv", stops: .empty).failureValue, .empty)
        XCTAssertEqual(MyRideImport.read(text: MadeFile.file([]), fileName: "a.csv", stops: .empty).failureValue, .noRows)
    }

    func testFilesThatAreNotThisFormatNeverCrash() {
        XCTAssertEqual(MyRideImport.read(text: "{\"rides\": [1, 2, 3]}", fileName: "a.json", stops: .empty).failureValue,
                       .notRideList(missing: MyRideImport.neededColumns))
        let other = MyRideImport.read(text: "name,email\r\nA Person,a@example.com\r\n", fileName: "contacts.csv", stops: .empty)
        XCTAssertEqual(other.failureValue, .notRideList(missing: MyRideImport.neededColumns))
        XCTAssertEqual(MyRideImport.read(Data([0x80, 0x81, 0xFE, 0x00]), fileName: "a.bin", stops: .empty).failureValue, .notText)
        XCTAssertTrue(ImportProblem.notText.message.hasSuffix("Nothing was added."))
    }

    func testABadRowIsSkippedAndCountedNeverSilently() throws {
        let rows = [MadeFile.row(MadeFile.time(29, 8, 15), scan: "1"),
                    MadeFile.row("yesterday morning", scan: "2"),
                    MadeFile.time(29, 9, 0) + ",15",
                    MadeFile.row(MadeFile.time(29, 10, 0), route: "", vehicle: "", stop: "", scan: "4"),
                    MadeFile.row(MadeFile.time(29, 11, 0), scan: "5")]
        let file = try readMade(rows)
        XCTAssertEqual(file.rides.count, 2)
        XCTAssertEqual(file.summary.rows, 5)
        XCTAssertEqual(file.summary.skipped[.time], 1)
        XCTAssertEqual(file.summary.skipped[.short], 1)
        XCTAssertEqual(file.summary.skipped[.empty], 1)
        XCTAssertEqual(file.summary.skippedCount, 3)
        XCTAssertEqual(ImportWords.skipped(file.summary).count, 3)
        XCTAssertEqual(file.summary.rides + file.summary.skippedCount, file.summary.rows)
    }

    func testAFileThatEndsInTheMiddleOfARowSkipsThatRow() throws {
        let text = MadeFile.file([MadeFile.row(MadeFile.time(29, 8, 15), scan: "1")], ending: "\r\n")
            + MadeFile.time(29, 9, 0) + ",15,7001,39.74,-104.99,90001,\"Made-up pass cut off"
        guard case .success(let file) = MyRideImport.read(text: text, fileName: "a.csv", stops: MadeFile.stops) else {
            return XCTFail("the whole rows before the cut should still be read")
        }
        XCTAssertEqual(file.rides.count, 1)
        XCTAssertEqual(file.summary.skipped[.cutOff], 1)
    }

    func testAFileWhoseEveryRowIsBadIsRefused() {
        let result = MyRideImport.read(text: MadeFile.file(["not a time,15,7001,1,2,90001,p,m,r,,,1", "also not,15,7001,1,2,90001,p,m,r,,,2"]),
                                       fileName: "a.csv", stops: MadeFile.stops)
        XCTAssertEqual(result.failureValue, .nothingReadable(rows: 2))
        XCTAssertTrue(ImportProblem.nothingReadable(rows: 2).message.contains("None of the 2 rows"))
    }

    func testTheNameSaysWhenSomeMonthsCouldNotBeRead() throws {
        XCTAssertTrue(MyRideImport.isIncomplete("rides-2026-12-30-INCOMPLETE.csv"))
        XCTAssertTrue(MyRideImport.isIncomplete("rides-2026-12-30-INCOMPLETE 2.csv"))
        XCTAssertFalse(MyRideImport.isIncomplete("rides-2026-12-30.csv"))
        let rows = [MadeFile.row(MadeFile.time(29, 8, 15), scan: "1")]
        let partial = try readMade(rows, name: "rides-2026-12-30-INCOMPLETE.csv")
        let whole = try readMade(rows)
        XCTAssertTrue(partial.summary.incomplete)
        XCTAssertFalse(whole.summary.incomplete)
    }

    // MARK: Routes and stops

    func testThreeRouteCodesAreRenamedAndOthersAreLeftAlone() throws {
        let codes = ["400", "18", "350", "232", "503", "83", "83D", "83L", "15"]
        let file = try readMade(codes.enumerated().map { MadeFile.row(MadeFile.time(29, 8, $0.offset), route: $0.element, vehicle: "70\($0.offset)", scan: "\($0.offset)") })
        XCTAssertEqual(file.rides.map(\.route), ["0", "15L", "FF1", "232", "503", "83", "83D", "83L", "15"])
        XCTAssertEqual(file.rides.map(\.routeLabel), file.rides.map(\.route))
        XCTAssertEqual(file.rides.map(\.colorKey), file.rides.map(\.route))
        XCTAssertEqual(MyRideNames.routes, ["400": "0", "18": "15L", "350": "FF1"])
    }

    func testARetiredStopHasNoStopButKeepsItsPlace() throws {
        let file = try readMade([MadeFile.row(MadeFile.time(29, 8, 15), stop: "99999", scan: "1"),
                             MadeFile.row(MadeFile.time(29, 9, 15), stop: "90001", scan: "2")])
        let retired = try XCTUnwrap(file.rides.first)
        XCTAssertNil(retired.boardingStop)
        XCTAssertEqual(retired.place, GeoPoint(latitude: 39.74, longitude: -104.99))
        XCTAssertFalse(retired.resolved)
        XCTAssertEqual(retired.route, "15")
        XCTAssertEqual(file.summary.stopsNotInList, 1)
        XCTAssertEqual(file.summary.stopsNamed, 1)
        XCTAssertEqual(file.summary.noStop, 0)
    }

    func testABusRowWithNoStopIdIsCounted() throws {
        let file = try readMade([MadeFile.row(MadeFile.time(29, 8, 15), stop: "", scan: "1")])
        XCTAssertNil(file.rides.first?.boardingStop)
        XCTAssertEqual(file.summary.noStop, 1)
    }

    func testNoCoordinatesMeansNoPlace() throws {
        let file = try readMade([MadeFile.row(MadeFile.time(29, 8, 15), lat: "", lon: "", scan: "1"),
                             MadeFile.row(MadeFile.time(29, 9, 15), lat: "0", lon: "0", scan: "2"),
                             MadeFile.row(MadeFile.time(29, 10, 15), lat: "abc", lon: "-104.99", scan: "3"),
                             MadeFile.row(MadeFile.time(29, 11, 15), lat: "139.7", lon: "-104.99", scan: "4"),
                             MadeFile.row(MadeFile.time(29, 12, 15), lat: "39.74", lon: "", scan: "5")])
        XCTAssertEqual(file.rides.count, 5)
        XCTAssertTrue(file.rides.allSatisfy { $0.place == nil })
        XCTAssertEqual(file.rides.first?.boardingStop?.name, "Colfax & Speer")      // the stop still comes from its id
    }

    // MARK: Station platform taps

    func testARailTapIsATrainRideWithTheLineUnknown() throws {
        let file = try readMade([MadeFile.tap(MadeFile.time(29, 8, 15), validator: "16th Stout", lat: "39.7458", lon: "-104.9930", scan: "1")])
        let tap = try XCTUnwrap(file.rides.first)
        XCTAssertTrue(tap.isTrainTap)
        XCTAssertEqual(tap.route, "")
        XCTAssertEqual(tap.routeLabel, "")
        XCTAssertEqual(tap.vehicle, "")                                    // the validator's name is not a vehicle
        XCTAssertEqual(tap.boardingStop?.name, "16th Street / Stout Station")
        XCTAssertEqual(tap.boardingStop?.id, "90003")
        XCTAssertEqual(tap.boardingStop?.inferred, false)
        XCTAssertEqual(tap.origin, .imported)
        XCTAssertEqual(file.summary.trainTaps, 1)
        XCTAssertEqual(file.summary.stationsMatched, 1)
        XCTAssertEqual(file.summary.buses, 0)
    }

    func testAStationThatIsNotInTheListKeepsTheNameTheFileGives() throws {
        let file = try readMade([MadeFile.tap(MadeFile.time(29, 8, 15), validator: "18th Stout", scan: "1"),
                             MadeFile.tap(MadeFile.time(29, 8, 20), validator: "TRE-VAL-0042", scan: "2"),
                             MadeFile.tap(MadeFile.time(29, 8, 25), validator: "25th Welton", scan: "3")])
        XCTAssertEqual(file.rides.map { $0.boardingStop?.name }, ["18th Stout", "TRE-VAL-0042", "25th Welton"])
        XCTAssertTrue(file.rides.allSatisfy { $0.boardingStop?.id == nil && $0.boardingStop?.point == nil && $0.isTrainTap })
        XCTAssertEqual(file.summary.trainTaps, 3)
        XCTAssertEqual(file.summary.stationsMatched, 0)
        XCTAssertEqual(file.summary.stationsUnmatched, 3)
    }

    func testStationNamesAreMatchedByTheExplicitTableOnly() throws {
        // "DUS-Commuter Rail" is in the table; "Union" and "union station" are not, and nothing is matched by likeness.
        let file = try readMade([MadeFile.tap(MadeFile.time(29, 8, 15), validator: "DUS-Commuter Rail", scan: "1"),
                             MadeFile.tap(MadeFile.time(29, 8, 16), validator: "Union", scan: "2"),
                             MadeFile.tap(MadeFile.time(29, 8, 17), validator: "union station", scan: "3"),
                             MadeFile.tap(MadeFile.time(29, 8, 18), validator: "16th stout", scan: "4")])
        XCTAssertEqual(file.rides.map { $0.boardingStop?.name }, ["Union Station", "Union", "union station", "16th stout"])
        XCTAssertEqual(file.summary.stationsMatched, 1)
    }

    func testAStationNameTwoPlacesShareIsNotACertainMatch() throws {
        // The made-up list has two places called "Evans Station", so "Evans" stays as the file gives it.
        let file = try readMade([MadeFile.tap(MadeFile.time(29, 8, 15), validator: "Evans", scan: "1")])
        XCTAssertEqual(file.rides.first?.boardingStop?.name, "Evans")
        XCTAssertNil(file.rides.first?.boardingStop?.id)
    }

    func testWithNoStopListNothingIsNamed() throws {
        let file = try readMade([MadeFile.row(MadeFile.time(29, 8, 15), scan: "1"),
                             MadeFile.tap(MadeFile.time(29, 8, 20), validator: "16th Stout", scan: "2")], stops: .empty)
        XCTAssertNil(file.rides[0].boardingStop)
        XCTAssertEqual(file.rides[1].boardingStop?.name, "16th Stout")
    }

    func testANumberInTheVehicleCellOfARowWithNoRouteIsStillAVehicle() throws {
        let file = try readMade([MadeFile.row(MadeFile.time(29, 8, 15), route: "", vehicle: "7009", stop: "", scan: "1")])
        let ride = try XCTUnwrap(file.rides.first)
        XCTAssertFalse(ride.isTrainTap)
        XCTAssertEqual(ride.vehicle, "7009")
        XCTAssertEqual(ride.route, "")
        XCTAssertEqual(file.summary.buses, 1)
    }

    // MARK: The same ride twice inside one file

    func testRowsWithTheSameScanIdAreOneRide() throws {
        let file = try readMade([MadeFile.row(MadeFile.time(29, 8, 15), scan: "1"),
                             MadeFile.row(MadeFile.time(29, 8, 15), scan: "1"),
                             MadeFile.row(MadeFile.time(29, 9, 15), scan: "2")])
        XCTAssertEqual(file.rides.count, 2)
        XCTAssertEqual(file.summary.repeated, 1)
        XCTAssertEqual(file.summary.rows, 3)
        XCTAssertEqual(ImportWords.notes(file.summary), ["1 row repeats another row in the file and is counted once."])
    }

    func testARowWithNoScanIdGetsOneMadeFromTheRowSoItIsStillNeverAddedTwice() throws {
        let rows = [MadeFile.row(MadeFile.time(29, 8, 15), scan: ""), MadeFile.tap(MadeFile.time(29, 8, 20), validator: "18th Stout", scan: "")]
        let first = try readMade(rows)
        XCTAssertTrue(first.rides.allSatisfy { $0.scanId?.hasPrefix("row:") == true })
        var book = RideBook()
        XCTAssertEqual(book.merge(imported: first.rides), 2)
        let again = try readMade(rows)
        XCTAssertEqual(book.merge(imported: again.rides), 0)
    }
}

private extension Result {
    var failureValue: Failure? {
        if case .failure(let error) = self { return error }
        return nil
    }
}

// MARK: - Imported rides in the book

final class ImportedRidesInTheBookTests: XCTestCase {
    private func rides(_ rows: [String]) throws -> [Ride] { try readMade(rows).rides }

    func testTheSameFileTwiceAddsNothingTheSecondTime() throws {
        let rows = [MadeFile.row(MadeFile.time(29, 8, 15), vehicle: "7001", scan: "1"),
                    MadeFile.row(MadeFile.time(29, 17, 40), vehicle: "7002", scan: "2"),
                    MadeFile.tap(MadeFile.time(30, 8, 0), validator: "16th Stout", scan: "3")]
        var book = RideBook()
        let firstRead = try rides(rows)
        let secondRead = try rides(rows)                                  // read again: new ride ids, same scan ids
        XCTAssertNotEqual(firstRead.map(\.id), secondRead.map(\.id))
        XCTAssertEqual(book.merge(imported: firstRead), 3)
        XCTAssertEqual(book.merge(imported: secondRead), 0)
        XCTAssertEqual(book.rides.count, 3)
        XCTAssertEqual(book.importedCount, 3)
    }

    func testANewerFileThatOverlapsAddsOnlyWhatIsNew() throws {
        let older = [MadeFile.row(MadeFile.time(28, 8, 15), vehicle: "7001", scan: "1"),
                     MadeFile.row(MadeFile.time(29, 8, 15), vehicle: "7002", scan: "2")]
        let newer = [older[1],
                     MadeFile.row(MadeFile.time(30, 8, 15), vehicle: "7003", scan: "3"),
                     MadeFile.tap(MadeFile.time(30, 9, 0), validator: "18th Stout", scan: "4")]
        var book = RideBook()
        let olderRides = try rides(older)
        let newerRides = try rides(newer)
        XCTAssertEqual(book.merge(imported: olderRides), 2)
        let split = book.split(imported: newerRides)
        XCTAssertEqual(split.already, 1)
        XCTAssertEqual(split.fresh.count, 2)
        XCTAssertEqual(book.merge(imported: newerRides), 2)
        XCTAssertEqual(book.rides.count, 4)
        XCTAssertEqual(book.rides.map(\.boardedAt), book.rides.map(\.boardedAt).sorted())
    }

    func testARideRecordedInTheAppWithinAMinuteOnTheSameVehicleIsNotAddedAgain() throws {
        var book = RideBook()
        book.add(Made.ride(vehicle: "7001", at: Made.denver(2026, 12, 29, 8, 15)))
        let file = try rides([MadeFile.row(MadeFile.time(29, 8, 15, 40), vehicle: "7001", scan: "1"),       // 40 seconds later
                              MadeFile.row(MadeFile.time(29, 8, 17, 0), vehicle: "7001", scan: "2"),        // two minutes later
                              MadeFile.row(MadeFile.time(29, 8, 15, 10), vehicle: "7002", scan: "3")])      // another vehicle
        let split = book.split(imported: file)
        XCTAssertEqual(split.already, 1)
        XCTAssertEqual(split.fresh.map(\.scanId), ["3", "2"])             // oldest first: 8:15:10 then 8:17:00
        XCTAssertEqual(book.merge(imported: file), 2)
    }

    func testTrainTapsNeverMeetEachOtherThroughTheSameVehicleRule() throws {
        let taps = try rides([MadeFile.tap(MadeFile.time(29, 8, 15, 0), validator: "16th Stout", scan: "1"),
                              MadeFile.tap(MadeFile.time(29, 8, 15, 20), validator: "18th Stout", scan: "2"),
                              MadeFile.tap(MadeFile.time(29, 8, 15, 20), validator: "18th Stout", scan: "3")])
        var book = RideBook()
        XCTAssertEqual(book.merge(imported: taps), 3)
        // A ride the app records, at the same minute, is not held back by them either.
        XCTAssertEqual(book.add(Made.ride(vehicle: "6142", at: Made.denver(2026, 12, 29, 8, 15))), .added)
        // And two rides with no vehicle added one after the other do not stop each other.
        var other = RideBook()
        var first = Made.ride(vehicle: "", at: Made.denver(2026, 12, 29, 8, 15))
        first.trainTap = true
        var second = first
        second.id = UUID()
        XCTAssertEqual(other.add(first), .added)
        XCTAssertEqual(other.add(second), .added)
    }

    func testTwoTapsOnOneVehicleInsideAFileStayTwoRides() throws {
        let file = try rides([MadeFile.row(MadeFile.time(29, 8, 15, 0), vehicle: "7001", scan: "1"),
                              MadeFile.row(MadeFile.time(29, 8, 15, 50), vehicle: "7001", scan: "2")])
        var book = RideBook()
        XCTAssertEqual(book.merge(imported: file), 2)                      // told apart by scan id, as the file tells them apart
    }

    func testTheOfferSaysWhatIsNewAndWhatIsAlreadyHere() throws {
        let file = try readMade([MadeFile.row(MadeFile.time(28, 8, 15), vehicle: "7001", scan: "1"),
                             MadeFile.row(MadeFile.time(29, 8, 15), vehicle: "7002", scan: "2"),
                             MadeFile.tap(MadeFile.time(30, 8, 15), validator: "16th Stout", scan: "3")])
        var book = RideBook()
        _ = book.merge(imported: [file.rides[0]])
        let offer = ImportOffer(fileName: "rides-2026-12-30.csv", file: file, book: book)
        XCTAssertEqual(offer.already, 1)
        XCTAssertEqual(offer.fresh.count, 2)
        XCTAssertEqual(offer.file.summary.rides, 3)
        let first = try XCTUnwrap(file.summary.first)
        let last = try XCTUnwrap(file.summary.last)
        XCTAssertEqual(ImportWords.date(first), "December 28, 2026")
        XCTAssertEqual(ImportWords.date(last), "December 30, 2026")
    }

    func testRemovingImportedRidesLeavesTheRidesRecordedInTheApp() throws {
        var book = RideBook()
        book.add(Made.ride(vehicle: "6142", at: Made.denver(2026, 12, 29, 8, 10)))
        var confirmed = Made.ride(vehicle: "6150", at: Made.denver(2026, 12, 28, 8, 10))
        confirmed.origin = .suggestionConfirmed
        book.add(confirmed)
        let imported = try rides([MadeFile.row(MadeFile.time(27, 8, 15), scan: "1"),
                                  MadeFile.tap(MadeFile.time(27, 9, 0), validator: "16th Stout", scan: "2")])
        _ = book.merge(imported: imported)
        XCTAssertEqual(book.rides.count, 4)
        XCTAssertEqual(book.removeImported(), 2)
        XCTAssertEqual(book.rides.map(\.vehicle), ["6150", "6142"])
        XCTAssertEqual(book.importedCount, 0)
        XCTAssertEqual(book.removeImported(), 0)
    }

    func testImportedRidesCountInTheCalendarAndTheDayView() throws {
        var book = RideBook()
        let imported = try rides([MadeFile.row(MadeFile.time(29, 8, 15), scan: "1"),
                                  MadeFile.tap(MadeFile.time(29, 17, 0), validator: "18th Stout", scan: "2"),
                                  MadeFile.row(MadeFile.time(30, 8, 15), vehicle: "7002", scan: "3")])
        _ = book.merge(imported: imported)
        XCTAssertEqual(book.countsByDay(), ["2026-12-29": 2, "2026-12-30": 1])
        XCTAssertEqual(book.rides(onDay: "2026-12-29").count, 2)
        XCTAssertEqual(book.rides(from: "2026-12-30", to: nil).count, 1)
        let grid = MonthGrid.make(year: 2026, month: 12, counts: book.countsByDay())
        let cells = grid.weeks.joined().compactMap { $0 }
        XCTAssertEqual(cells.first { $0.day == 29 }?.count, 2)
        XCTAssertEqual(cells.first { $0.day == 30 }?.count, 1)
        XCTAssertEqual(cells.first { $0.day == 28 }?.count, 0)
    }

    // MARK: Old saved files and new ones

    func testARidesFileSavedBeforeTheNewFieldsStillOpens() async throws {
        // Written by hand in the shape the app used before scanId and trainTap existed.
        let json = """
        {"version":1,"book":{"version":1,"rides":[{"id":"6F0D2F5A-3B7E-4C3A-9C1D-2A9B8E7D6C5B","boardedAt":788950800,\
        "route":"15","routeLabel":"15","colorKey":"15","vehicle":"6142","direction":"Eastbound","destination":"East Colfax",\
        "boardingStop":{"name":"Colfax & Speer","id":"S6","latitude":39.7403,"longitude":-104.99,"inferred":true},\
        "origin":"tapped","note":"","routeGuessed":false}]},"blocked":[],"dismissed":[]}
        """
        let folder = FileManager.default.temporaryDirectory.appending(path: "ride-import-old-\(UUID().uuidString)", directoryHint: .isDirectory)
        try FileManager.default.createDirectory(at: folder, withIntermediateDirectories: true)
        defer { try? FileManager.default.removeItem(at: folder) }
        try json.write(to: folder.appending(path: "rides.json"), atomically: true, encoding: .utf8)
        guard case .loaded(let file) = await RideDisk(folder: folder).load() else { return XCTFail("the old file should open") }
        let ride = try XCTUnwrap(file.book.rides.first)
        XCTAssertEqual(file.book.rides.count, 1)
        XCTAssertEqual(ride.vehicle, "6142")
        XCTAssertEqual(ride.boardingStop?.name, "Colfax & Speer")
        XCTAssertNil(ride.scanId)
        XCTAssertNil(ride.trainTap)
        XCTAssertFalse(ride.isTrainTap)
        // An old ride is not an imported one: it stays when imported rides are removed, and learns as before.
        var book = file.book
        XCTAssertEqual(book.removeImported(), 0)
        XCTAssertEqual(book.rides.count, 1)
    }

    func testAFileWithImportedRidesSurvivesSavingAndOpening() async throws {
        var book = RideBook()
        let imported = try rides([MadeFile.row(MadeFile.time(29, 8, 15), scan: "1001"),
                                  MadeFile.tap(MadeFile.time(29, 9, 0), validator: "16th Stout", scan: "1002")])
        _ = book.merge(imported: imported)
        let folder = FileManager.default.temporaryDirectory.appending(path: "ride-import-new-\(UUID().uuidString)", directoryHint: .isDirectory)
        defer { try? FileManager.default.removeItem(at: folder) }
        let disk = RideDisk(folder: folder)
        let saved = await disk.save(RideFile(book: book), revision: 1)
        XCTAssertTrue(saved)
        guard case .loaded(let file) = await disk.load() else { return XCTFail("the saved file should open") }
        XCTAssertEqual(file.book, book)
        XCTAssertEqual(file.book.rides.compactMap(\.scanId).sorted(), ["1001", "1002"])
        XCTAssertEqual(file.book.rides.filter(\.isTrainTap).count, 1)
    }

    // MARK: What imported rides must not do

    func testImportedRidesNeverTeachTheAppAUsualTrip() throws {
        let now = Made.denver(2026, 12, 30, 9, 0)
        // A commute made of imported rides with a stop, a route and many days is not learned.
        var commute = Made.commute(on: Made.weekdays(before: now, count: 8))
        XCTAssertFalse(TripLearning.learn(from: commute, now: now).isEmpty, "the same rides, recorded in the app, are learned")
        commute = commute.map { ride in
            var imported = ride
            imported.origin = .imported
            return imported
        }
        XCTAssertTrue(TripLearning.learn(from: commute, now: now).isEmpty)
        // Mixed with a real commute, only the rides recorded in the app count.
        let mine = Made.commute(on: Made.weekdays(before: now, count: 5), minute: 17 * 60 + 30, route: "20", stop: "Evening Stop", stopId: "S9")
        let learned = TripLearning.learn(from: commute + mine, now: now)
        XCTAssertFalse(learned.isEmpty)
        XCTAssertTrue(learned.allSatisfy { $0.route == "20" })
        // The same trips as from the rides recorded in the app alone (the score is a sum whose last digit can differ by order).
        let alone = TripLearning.learn(from: mine, now: now)
        XCTAssertEqual(learned.map(\.id), alone.map(\.id))
        XCTAssertEqual(learned.map(\.days), alone.map(\.days))
        XCTAssertEqual(learned.map(\.minuteOfDay), alone.map(\.minuteOfDay))
        for (a, b) in zip(learned, alone) { XCTAssertEqual(a.score, b.score, accuracy: 1e-9) }
        // And rides that come straight from a file, with their stops named, are not learned either.
        // December days all sit on Denver's winter offset, -07:00.
        let weekdays = Made.weekdays(before: now, count: 6)
        let rows = weekdays.enumerated().map { index, day in
            MadeFile.row(Denver.key(day) + "T08:10:00-07:00", vehicle: "70\(index)", scan: "\(index)")
        }
        let fromFile = try rides(rows)
        XCTAssertEqual(fromFile.count, 6)
        XCTAssertTrue(fromFile.allSatisfy { $0.resolved })               // complete enough to learn from, were they not imported
        XCTAssertTrue(TripLearning.learn(from: fromFile, now: now).isEmpty)
        // The same rides marked as ones recorded in the app would be learned: the origin is the only thing that stops them.
        let asTapped = fromFile.map { ride -> Ride in
            var copy = ride
            copy.origin = .tapped
            return copy
        }
        XCTAssertFalse(TripLearning.learn(from: asTapped, now: now).isEmpty)
    }

    func testAStationIsNeverCountedAsAVehicleInTheStatistics() throws {
        let imported = try rides([MadeFile.row(MadeFile.time(29, 8, 15), vehicle: "7001", scan: "1"),
                                  MadeFile.row(MadeFile.time(29, 17, 40), vehicle: "7002", scan: "2"),
                                  MadeFile.tap(MadeFile.time(29, 12, 0), validator: "16th Stout", scan: "3"),
                                  MadeFile.tap(MadeFile.time(29, 12, 30), validator: "18th Stout", scan: "4"),
                                  MadeFile.tap(MadeFile.time(29, 13, 0), validator: "TRE-VAL-0042", scan: "5")])
        let stats = RideStats.make(from: imported)
        XCTAssertEqual(stats.boardings, 5)                                 // every tap is a boarding
        XCTAssertEqual(stats.vehicles, ["7001", "7002"])                   // but only buses are vehicles
        XCTAssertFalse(stats.vehicles.contains("16th Stout"))
        XCTAssertEqual(stats.ridingDays, 1)
        XCTAssertEqual(stats.routes.map(\.route), ["15"])                  // a train tap names no route
        XCTAssertEqual(stats.routes.first?.count, 2)
        XCTAssertTrue(stats.places.contains { $0.name == "Colfax & Speer" && $0.count == 2 && $0.exact })
        XCTAssertTrue(stats.places.contains { $0.name == "16th Street / Stout Station" && $0.count == 1 })
    }
}

// MARK: - Words on the screens

final class ImportedRideWordsTests: XCTestCase {
    private func imported() throws -> [Ride] {
        try readMade([MadeFile.row(MadeFile.time(29, 8, 15), vehicle: "7001", scan: "1"),
                  MadeFile.row(MadeFile.time(29, 9, 15), lat: "", lon: "", stop: "99999", scan: "2"),
                  MadeFile.row(MadeFile.time(29, 10, 15), route: "", vehicle: "7009", stop: "", scan: "3"),
                  MadeFile.tap(MadeFile.time(29, 11, 15), validator: "16th Stout", scan: "4"),
                  MadeFile.tap(MadeFile.time(29, 12, 15), validator: "18th Stout", scan: "5")]).rides
    }

    func testNoLineEverReadsEmpty() throws {
        for ride in try imported() {
            XCTAssertFalse(ride.badgeLabel.isEmpty)
            XCTAssertFalse(ride.stopWords.isEmpty)
            XCTAssertFalse(ride.detailWords.isEmpty)
            XCTAssertFalse(ride.originWords.isEmpty)
            for text in [ride.stopWords, ride.detailWords, ride.originWords] {
                XCTAssertFalse(text.hasSuffix("Vehicle"), text)
                XCTAssertFalse(text.hasSuffix("Vehicle "), text)
                XCTAssertFalse(text.contains(" · ·"), text)
                XCTAssertFalse(text.hasSuffix(" · "), text)
            }
        }
    }

    func testEachKindOfImportedRideIsDescribedPlainly() throws {
        let rides = try imported()
        XCTAssertEqual(rides[0].badgeLabel, "15")
        XCTAssertEqual(rides[0].stopWords, "Boarded at Colfax & Speer")
        XCTAssertEqual(rides[0].detailWords, "Vehicle 7001 · imported")
        XCTAssertEqual(rides[1].stopWords, "Boarding stop not known")        // a retired stop
        XCTAssertEqual(rides[2].badgeLabel, "?")                            // no route in the file
        XCTAssertEqual(rides[3].badgeLabel, "Train")
        XCTAssertEqual(rides[3].stopWords, "Boarded at 16th Street / Stout Station")
        XCTAssertEqual(rides[3].detailWords, "Train, line not known · imported")
        XCTAssertEqual(rides[4].stopWords, "Boarded at 18th Stout")          // the validator's name, as the file gives it
        XCTAssertEqual(rides[3].originWords, "Train tap · imported · the file does not say which line")
        XCTAssertEqual(rides[0].originWords, "Vehicle 7001 · imported")
    }

    func testARideWithNoVehicleSaysSo() {
        var ride = Made.ride(vehicle: "", at: Made.denver(2026, 12, 29, 8, 15))
        ride.origin = .imported
        XCTAssertEqual(ride.detailWords, "Vehicle not known · Eastbound · imported")
        XCTAssertEqual(ride.originWords, "Vehicle not known · imported")
    }

    func testRidesRecordedInTheAppReadAsTheyAlwaysDid() {
        let ride = Made.ride(vehicle: "6142", at: Made.denver(2026, 12, 29, 8, 15))
        XCTAssertEqual(ride.badgeLabel, "15")
        XCTAssertEqual(ride.stopWords, "Boarded at Colfax & Speer (worked out from the bus's position)")
        XCTAssertEqual(ride.detailWords, "Vehicle 6142 · Eastbound")
        XCTAssertEqual(ride.originWords, "Vehicle 6142 · marked by you")
        var asked = ride
        asked.origin = .suggestionConfirmed
        XCTAssertEqual(asked.originWords, "Vehicle 6142 · marked after the app asked")
        var bare = ride
        bare.boardingStop = nil
        bare.routeLabel = ""
        XCTAssertEqual(bare.stopWords, "Boarding stop not worked out")
        XCTAssertEqual(bare.badgeLabel, "?")
    }

    func testTheFooterTextsStayPlainAndSayWhereTheFileStays() {
        XCTAssertTrue(ImportWords.settingsFooter(imported: 0).contains("No imported rides"))
        XCTAssertTrue(ImportWords.settingsFooter(imported: 1).contains("1 imported ride is on this iPhone"))
        XCTAssertTrue(ImportWords.settingsFooter(imported: 5).contains("5 imported rides are on this iPhone"))
        XCTAssertTrue(ImportWords.settingsFooter(imported: 0).contains("read on this iPhone and sent nowhere"))
        XCTAssertTrue(ImportWords.addFooter(keepIsOff: false).contains("The file is read on this iPhone and sent nowhere"))
        XCTAssertTrue(ImportWords.problemFooter.contains("sent nowhere"))
        XCTAssertEqual(ImportWords.removed(0), "There were no imported rides")
        XCTAssertEqual(ImportWords.removed(1), "Removed 1 imported ride")
        XCTAssertEqual(ImportWords.removed(5), "Removed 5 imported rides")
        XCTAssertTrue(ImportWords.addFooter(keepIsOff: true).contains("Keep my rides on this iPhone"))
        XCTAssertFalse(ImportWords.addFooter(keepIsOff: false).contains("Keep my rides on this iPhone"))
        XCTAssertTrue(ImportWords.warningIncomplete.contains("INCOMPLETE"))
        XCTAssertTrue(ImportWords.warningIncomplete.contains("some rides may be missing"))
        XCTAssertTrue(ImportWords.warningIncomplete.contains("add a newer file later"))
        XCTAssertTrue(ImportWords.warningIncomplete.contains("not added twice"))
    }
}

// The train-tap badge and the way a shared file reaches the app.
final class TrainTapBadgeTests: XCTestCase {
    func testTheContrastMathMatchesTheKnownExtremes() {
        XCTAssertEqual(TrainTapColors.contrast(0x000000, 0xFFFFFF), 21, accuracy: 0.001)
        XCTAssertEqual(TrainTapColors.contrast(0xFFFFFF, 0xFFFFFF), 1, accuracy: 0.001)
        XCTAssertEqual(TrainTapColors.contrast(0xFFFFFF, 0x000000), 21, accuracy: 0.001)
    }

    func testTrainTapTextReadsAgainstItsGroundAtFourAndAHalfToOne() {
        XCTAssertGreaterThanOrEqual(TrainTapColors.contrast(TrainTapColors.ink, TrainTapColors.fill), 4.5)
    }

    func testTheOldBrownPairWasBelowTheLine() {
        // The colours a route with no key used to get: tan text on brown. Kept as a record of why the badge changed.
        XCTAssertLessThan(TrainTapColors.contrast(0xB99A73, 0x594631), 4.5)
    }

    func testTheAppAsksForACopyOfAFileAnotherAppSharesWithIt() throws {
        let info = try XCTUnwrap(Bundle.main.infoDictionary)
        let types = try XCTUnwrap(info["CFBundleDocumentTypes"] as? [[String: Any]])
        XCTAssertEqual(types.first?["CFBundleTypeName"] as? String, "Ride list")
        XCTAssertEqual(info["LSSupportsOpeningDocumentsInPlace"] as? Bool, false)
    }
}

// MARK: - A file of any shape that has the two columns

final class GenericRideFileTests: XCTestCase {
    private func read(_ text: String, name: String = "rides.csv") -> Result<ImportedFile, ImportProblem> {
        MyRideImport.read(text: text, fileName: name, stops: MadeFile.stops)
    }

    private func readOK(_ text: String, name: String = "rides.csv") throws -> ImportedFile {
        switch read(text, name: name) {
        case .success(let file): return file
        case .failure(let problem):
            XCTFail("The made-up file was refused: \(problem)")
            throw problem
        }
    }

    func testAFileWithOnlyTheTwoNeededColumnsImports() throws {
        let file = try readOK("boarded_at,route\r\n\(MadeFile.time(29, 8, 15)),15\r\n\(MadeFile.time(29, 17, 40)),15L\r\n")
        XCTAssertEqual(file.rides.map(\.route), ["15", "15L"])
        XCTAssertEqual(file.rides.map(\.boardedAt), [Made.denver(2026, 12, 29, 8, 15), Made.denver(2026, 12, 29, 17, 40)])
        XCTAssertTrue(file.rides.allSatisfy { $0.vehicle.isEmpty && $0.boardingStop == nil && $0.place == nil && !$0.isTrainTap })
        XCTAssertTrue(file.rides.allSatisfy { $0.origin == .imported && $0.scanId?.hasPrefix("row:") == true })
        XCTAssertEqual(file.summary.rides, 2)
        XCTAssertEqual(file.summary.buses, 2)
        XCTAssertEqual(file.summary.noStop, 2)
        XCTAssertEqual(file.summary.skippedCount, 0)
    }

    func testAMinimalFileWithNoLineEndAtTheEndAndWithLFOnly() throws {
        let file = try readOK("boarded_at,route\n\(MadeFile.time(29, 8, 15)),15")
        XCTAssertEqual(file.rides.count, 1)
    }

    func testAMinimalRowThatIsJustATimeIsTooShortAndARowWithNoRouteSaysNothing() throws {
        let file = try readOK("boarded_at,route\r\n\(MadeFile.time(29, 8, 15)),15\r\n\(MadeFile.time(29, 9, 15))\r\n\(MadeFile.time(29, 10, 15)),\r\n")
        XCTAssertEqual(file.rides.count, 1)
        XCTAssertEqual(file.summary.skipped[.short], 1)
        XCTAssertEqual(file.summary.skipped[.empty], 1)
    }

    func testStopIdIsAnotherNameForStopOrValidator() throws {
        let file = try readOK("boarded_at,route,vehicle,stop_id\r\n\(MadeFile.time(29, 8, 15)),15,7001,90011\r\n")
        let ride = try XCTUnwrap(file.rides.first)
        XCTAssertEqual(ride.boardingStop?.name, "Colfax & Speer")
        XCTAssertEqual(ride.boardingStop?.id, "90011")
        XCTAssertEqual(ride.vehicle, "7001")
        XCTAssertEqual(file.summary.stopsNamed, 1)
    }

    func testStopIdWinsWhenFilledAndStopOrValidatorIsUsedWhenItIsEmpty() throws {
        let text = ["boarded_at,route,stop_or_validator,stop_id",
                    "\(MadeFile.time(29, 8, 15)),15,90003,90001",          // both: stop_id
                    "\(MadeFile.time(29, 9, 15)),15,90003,",               // stop_id empty: the other column
                    "\(MadeFile.time(29, 10, 15)),15,,90003"].joined(separator: "\r\n")      // only stop_id
        let file = try readOK(text)
        XCTAssertEqual(file.rides.map { $0.boardingStop?.name },
                       ["Colfax & Speer", "16th Street / Stout Station", "16th Street / Stout Station"])
    }

    func testColumnsInAnotherOrderWithOtherColumnsInBetween() throws {
        let text = ["note,scan_id,route,latitude,boarded_at,longitude,stop_id,vehicle",
                    "hello,abc-1,15L,39.7400,\(MadeFile.time(29, 8, 15)),-104.9900,90001,7001"].joined(separator: "\r\n")
        let file = try readOK(text)
        let ride = try XCTUnwrap(file.rides.first)
        XCTAssertEqual(ride.route, "15L")
        XCTAssertEqual(ride.vehicle, "7001")
        XCTAssertEqual(ride.scanId, "abc-1")
        XCTAssertEqual(ride.boardingStop?.name, "Colfax & Speer")
        XCTAssertEqual(ride.place, GeoPoint(latitude: 39.74, longitude: -104.99))
        XCTAssertEqual(ride.boardedAt, Made.denver(2026, 12, 29, 8, 15))
    }

    func testTheSameFileWithNoScanIdIsNeverAddedTwice() throws {
        let text = "boarded_at,route\r\n\(MadeFile.time(29, 8, 15)),15\r\n\(MadeFile.time(29, 17, 40)),15L\r\n"
        let first = try readOK(text).rides
        let second = try readOK(text).rides                                   // read again: new ride ids, same keys
        XCTAssertNotEqual(first.map(\.id), second.map(\.id))
        XCTAssertEqual(first.map(\.scanId), second.map(\.scanId))
        var book = RideBook()
        XCTAssertEqual(book.merge(imported: first), 2)
        XCTAssertEqual(book.merge(imported: second), 0)
        XCTAssertEqual(book.rides.count, 2)
        // A repeated row in one file counts once.
        let doubled = try readOK(text + "\(MadeFile.time(29, 8, 15)),15\r\n")
        XCTAssertEqual(doubled.rides.count, 2)
        XCTAssertEqual(doubled.summary.repeated, 1)
    }

    func testTheRowKeyDoesNotChangeForTheFileTheExportPageMakes() throws {
        let file = try readMade([MadeFile.row(MadeFile.time(29, 8, 15), vehicle: "7001", stop: "90001", scan: "")])
        XCTAssertEqual(file.rides.first?.scanId, "row:" + [MadeFile.time(29, 8, 15), "15", "7001", "90001"].joined(separator: "|"))
    }

    func testTheThreeRenamedRouteCodesAreRenamedInAnyFileBecauseNoneIsAPublicRouteToday() throws {
        let file = try readOK("route,boarded_at\r\n400,\(MadeFile.time(29, 8, 15))\r\n18,\(MadeFile.time(29, 9, 15))\r\n350,\(MadeFile.time(29, 10, 15))\r\n")
        XCTAssertEqual(file.rides.map(\.route), ["0", "15L", "FF1"])
    }

    func testTheExampleOnTheFormatSheetImports() throws {
        let file = try readOK(FileFormatWords.example, name: "example.csv")
        XCTAssertEqual(file.summary.rows, 3)
        XCTAssertEqual(file.rides.count, 3)
        XCTAssertEqual(file.summary.skippedCount, 0)
        XCTAssertEqual(file.rides.map(\.route), ["15", "15L", "FF1"])
        XCTAssertEqual(file.rides.first?.boardedAt, Made.denver(2026, 12, 28, 8, 15))
        XCTAssertEqual(file.rides.last?.boardedAt, Made.denver(2026, 12, 29, 8, 12))
        XCTAssertFalse(file.summary.incomplete)
        // As the offer on an empty phone: all three are new. Pasted into a file with a line end or with CRLF, the same.
        XCTAssertEqual(ImportOffer(fileName: "example.csv", file: file, book: RideBook()).fresh.count, 3)
        let withLineEnd = try readOK(FileFormatWords.example + "\n")
        let withCRLF = try readOK(FileFormatWords.example.replacingOccurrences(of: "\n", with: "\r\n") + "\r\n")
        XCTAssertEqual(withLineEnd.rides.count, 3)
        XCTAssertEqual(withCRLF.rides.count, 3)
        // And as bytes, the way the picker hands it over.
        guard case .success(let again) = MyRideImport.read(Data(FileFormatWords.example.utf8), fileName: "example.csv", stops: .empty) else {
            return XCTFail("the example as bytes should import")
        }
        XCTAssertEqual(again.rides.count, 3)
    }

    func testTheFormatSheetAsksForTheTwoNeededColumnsAndLeavesTheOptionalOnesOut() {
        XCTAssertEqual(FileFormatWords.columns.map(\.name), MyRideImport.neededColumns)
        XCTAssertEqual(FileFormatWords.example.components(separatedBy: "\n").first, MyRideImport.neededColumns.joined(separator: ","))
        XCTAssertEqual(FileFormatWords.title, "File format")
        XCTAssertTrue(FileFormatWords.overview.contains("Other columns are fine."))
        XCTAssertFalse(FileFormatWords.overview.contains("ignored"))
        XCTAssertTrue(FileFormatWords.columns[0].words.contains("2026-12-30T08:15:00-07:00"))
        XCTAssertTrue(FileFormatWords.columns[1].words.contains("15L"))
        let everything = FileFormatWords.everything.joined(separator: "\n").lowercased()
        for optional in ["vehicle", "stop_id", "stop_or_validator", "latitude", "longitude", "scan_id", "optional"] {
            XCTAssertFalse(everything.contains(optional), optional)
        }
        XCTAssertEqual(ImportWords.infoButtonLabel, "File format")
        XCTAssertEqual(ImportWords.sectionTitle, "Import ride history")
        XCTAssertTrue(ImportWords.idle.contains("\u{201C}Import ride history\u{201D}"))
        XCTAssertEqual(ImportWords.removeTitle, "Remove imported rides")
    }

    func testNoWordOnAnyImportScreenNamesAToolOrAWebPage() throws {
        var words = FileFormatWords.everything
        words += [ImportWords.sectionTitle, ImportWords.removeTitle, ImportWords.infoButtonLabel, ImportWords.idle, ImportWords.reading,
                  ImportWords.readingFooter, ImportWords.problemFooter, ImportWords.formatLink, ImportWords.doneFooter,
                  ImportWords.removeMessage, ImportWords.warningIncomplete, ImportWords.nothingNew]
        words += [ImportWords.addFooter(keepIsOff: true), ImportWords.addFooter(keepIsOff: false)]
        words += [0, 1, 5].flatMap { [ImportWords.settingsFooter(imported: $0), ImportWords.removed($0)] }
        words += [ImportProblem.empty, .notText, .tooBig, .unreadable, .notRideList(missing: ["boarded_at", "route"]), .noRows,
                  .nothingReadable(rows: 1), .nothingReadable(rows: 4)].map(\.message)
        words += SkipReason.allCases.map(\.words)
        let made = try readMade([MadeFile.row(MadeFile.time(29, 8, 15), vehicle: "7001", scan: "1"),
                                 MadeFile.row(MadeFile.time(29, 9, 15), lat: "", lon: "", stop: "99999", scan: "2"),
                                 MadeFile.row(MadeFile.time(29, 9, 15), route: "", vehicle: "", stop: "", scan: "3"),
                                 MadeFile.row("not a time", scan: "4"),
                                 MadeFile.tap(MadeFile.time(29, 11, 15), validator: "16th Stout", scan: "5"),
                                 MadeFile.tap(MadeFile.time(29, 12, 15), validator: "18th Stout", scan: "6"),
                                 MadeFile.row(MadeFile.time(29, 8, 15), vehicle: "7001", scan: "1")], name: "rides-INCOMPLETE.csv")
        for ride in made.rides { words += [ride.badgeLabel, ride.stopWords, ride.detailWords, ride.originWords] }
        words += ImportWords.notes(made.summary)
        var bare = made.rides[0]
        bare.vehicle = ""
        words += [bare.detailWords, bare.originWords]
        XCTAssertGreaterThan(words.count, 40)
        for text in words {
            let lower = text.lowercased()
            XCTAssertFalse(lower.contains("myride"), text)
            XCTAssertFalse(lower.contains("web page"), text)
            XCTAssertFalse(lower.contains("webpage"), text)
            XCTAssertFalse(lower.contains("masabi"), text)
        }
    }
}
