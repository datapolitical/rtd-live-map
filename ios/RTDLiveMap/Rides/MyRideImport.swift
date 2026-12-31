import Foundation

// Bringing a rider's ride history into the app from a CSV file.
//
// The rider hands the file to the app (the file picker, or the share sheet). This code only reads that file's text. It
// never opens a connection and never contacts RTD or anyone else. Everything here is a plain function of the text and
// the app's own stop list, so the tests run it with made-up files.
//
// What the app asks of a file (FileFormatWords, shown to the rider): a header row, then one ride per row, with the
// columns boarded_at (date and time with a UTC offset) and route. The order does not matter and other columns are fine.
// The app reads these when they are there: vehicle, stop_id (or stop_or_validator), latitude, longitude, scan_id.
//
// The shape of the file the MyRide export page makes (that file must keep importing exactly as it always did): one row
// per tap, oldest first, with the header
//   boarded_at,route,vehicle,latitude,longitude,stop_or_validator,product,media,result,trip_start,product_end,scan_id
// CRLF line ends, RFC 4180 quoting (a product name can hold line breaks inside quotes), an optional byte order mark,
// and a leading apostrophe on any cell that began with = + - @. A bus row holds RTD's stop id; a station platform
// tap has no route and no stop, and `vehicle` holds the name of the station's validator instead of a vehicle.

// MARK: Reading the text

enum CSVText {
    struct Table: Equatable {
        var rows: [[String]]
        var openQuote: Bool     // the text ended inside a quoted cell: the last row was cut off
    }

    // RFC 4180: cells split by commas, rows by CR LF (a bare LF or CR is accepted too), quotes around a cell that holds a
    // comma, a quote (doubled) or a line break. Works on unicode scalars, so a CR LF is two scalars and never one character.
    static func parse(_ text: String) -> Table {
        let scalars = Array(text.unicodeScalars)
        var rows = [[String]]()
        var row = [String]()
        var cell = String.UnicodeScalarView()
        var inQuotes = false
        var started = false         // something, even an empty pair of quotes, has begun this cell
        var at = 0
        if let first = scalars.first, first == "\u{FEFF}" { at = 1 }

        func endCell() {
            row.append(String(cell))
            cell = String.UnicodeScalarView()
            started = false
        }
        func endRow() {
            endCell()
            rows.append(row)
            row = []
        }

        while at < scalars.count {
            let c = scalars[at]
            if inQuotes {
                if c == "\"" {
                    if at + 1 < scalars.count, scalars[at + 1] == "\"" {
                        cell.append(c)
                        at += 1
                    } else {
                        inQuotes = false
                    }
                } else {
                    cell.append(c)
                }
            } else if c == "\"" {
                if started {
                    cell.append(c)      // a quote in the middle of a bare cell is just a quote
                } else {
                    inQuotes = true
                    started = true
                }
            } else if c == "," {
                endCell()
            } else if c == "\r" {
                if at + 1 < scalars.count, scalars[at + 1] == "\n" { at += 1 }
                endRow()
            } else if c == "\n" {
                endRow()
            } else {
                cell.append(c)
                started = true
            }
            at += 1
        }
        if inQuotes || started || !row.isEmpty { endRow() }
        return Table(rows: rows, openQuote: inQuotes)
    }
}

// MARK: Names the file does not give in the app's words

enum MyRideNames {
    // RTD's own codes for three routes; the public name is the other one. None of 400, 18 or 350 is a public route in
    // RTD's current route list (public/routes.mjs, from RTD's GTFS routes.txt, and the list in public/stops.json), so a
    // file of any shape that says 18 means the route RTD shows as 15L. Every other code is used exactly as the file gives
    // it, including codes nobody has identified and 83 (which has the branches 83D and 83L).
    static let routes: [String: String] = [
        "400": "0",
        "18": "15L",
        "350": "FF1"
    ]

    // The station validators on a train platform, as the file names them, and the station's name in the app's stop list.
    // Exact names only, never a guess. A validator that is not here (18th Stout, 25th Welton, 20th Welton, 27th Welton,
    // 18th California, and the numbered TRE-VAL validators) keeps the name the file gives it.
    static let stations: [String: String] = [
        "16th Stout": "16th Street / Stout Station",
        "DIA": "Denver Airport Station",
        "DUS-Commuter Rail": "Union Station",
        "10th Osage": "10th / Osage Station",
        "University": "University of Denver Station",
        "Louisiana Pearl": "Louisiana / Pearl Station",
        "Littleton Downtown": "Littleton / Downtown Station",
        "Old Town Arvada": "Olde Town Arvada",
        "Englewood": "Englewood Station",
        "Arapahoe": "Arapahoe at Village Center Station",
        "Belleview": "Belleview Station",
        "Evans": "Evans Station",
        "38th Blake": "38th / Blake Station",
        "61st Pena": "61st / Pena Station"
    ]
}

// The stops the importer may name, taken from the app's own stop list (the one stop cards use).
struct ImportStops {
    private let byStop: [String: StopPlace]
    private let byName: [String: StopPlace]

    init(places: [StopPlace]) {
        var ids = [String: StopPlace]()
        var names = [String: StopPlace]()
        var repeated = Set<String>()
        for place in places {
            for id in place.ids where ids[id] == nil { ids[id] = place }
            if names[place.name] == nil { names[place.name] = place } else { repeated.insert(place.name) }
        }
        // A name two places share is not a certain match for anything.
        for name in repeated { names[name] = nil }
        byStop = ids
        byName = names
    }

    init(_ file: StopsFile) { self.init(places: file.places) }

    static let empty = ImportStops(places: [])

    // The stop with this RTD stop id, or nil for an id the list no longer has (a retired stop).
    func stop(id: String) -> StopRef? {
        guard let place = byStop[id] else { return nil }
        return StopRef(name: place.name, id: id, latitude: place.latitude, longitude: place.longitude, inferred: false)
    }

    // The station a validator name stands for, by the explicit table only.
    func station(forValidator name: String) -> StopRef? {
        guard let listed = MyRideNames.stations[name], let place = byName[listed] else { return nil }
        return StopRef(name: place.name, id: place.id, latitude: place.latitude, longitude: place.longitude, inferred: false)
    }
}

// MARK: What reading gives back

enum SkipReason: String, CaseIterable, Hashable {
    case time           // boarded_at is not a date and time with an offset
    case short          // the row has too few cells to hold the columns the app needs
    case empty          // no route, no stop and no vehicle or station: nothing to say what was boarded
    case cutOff         // the file ended in the middle of this row

    var words: String {
        switch self {
        case .time: return "the time could not be read"
        case .short: return "the row was too short"
        case .empty: return "it names no route, vehicle, stop or station"
        case .cutOff: return "the file ends in the middle of it"
        }
    }
}

struct ImportSummary: Equatable {
    var rows = 0                                // rows with something in them, below the header
    var rides = 0                               // rides made from them
    var repeated = 0                            // rows that repeat an earlier row of the same file (same scan id)
    var skipped: [SkipReason: Int] = [:]        // rows that could not be read, by why
    var first: Date?
    var last: Date?
    var buses = 0                               // rides on a bus (the route may still be unknown)
    var stopsNamed = 0                          // bus rides whose stop id is in the app's stop list
    var stopsNotInList = 0                      // bus rides whose stop id is not: a stop RTD no longer uses
    var noStop = 0                              // bus rides with no stop id at all
    var trainTaps = 0                           // taps on a station platform
    var stationsMatched = 0                     // of those, the station is one in the app's list
    var incomplete = false                      // the file name says some months could not be read

    var skippedCount: Int { skipped.values.reduce(0, +) }
    var stationsUnmatched: Int { trainTaps - stationsMatched }
}

struct ImportedFile: Equatable {
    var rides: [Ride]
    var summary: ImportSummary
}

enum ImportProblem: Error, Equatable {
    case empty
    case notText
    case tooBig
    case unreadable
    case notRideList(missing: [String])
    case noRows
    case nothingReadable(rows: Int)

    // The messages that point to the file format sheet: the file is not what the app looks for.
    var explainsFormat: Bool {
        switch self {
        case .notText, .notRideList, .nothingReadable: return true
        case .empty, .tooBig, .unreadable, .noRows: return false
        }
    }

    // Plain words for the screen. Every one says nothing was added.
    var message: String {
        switch self {
        case .empty:
            return "This file is empty. Nothing was added."
        case .notText:
            return "This is not a ride list: the app cannot read it as text. Nothing was added."
        case .tooBig:
            return "This file is much too big to be a ride list. Nothing was added."
        case .unreadable:
            return "The app could not open this file. Try choosing it again. Nothing was added."
        case .notRideList(let missing):
            let names = missing.joined(separator: ", ")
            return "This is not a ride list: these columns are missing: \(names). Nothing was added."
        case .noRows:
            return "This ride list has no rides in it. Nothing was added."
        case .nothingReadable(let rows):
            return "None of the \(rows) \(rows == 1 ? "row" : "rows") in this file could be read. Nothing was added."
        }
    }
}

// MARK: The importer

enum MyRideImport {
    static let largestFile = 20_000_000
    // The only columns a file must have. The rest are read when they are there.
    static let neededColumns = ["boarded_at", "route"]
    // Every column that says something about a ride's row length: a row cut short before one of these is skipped.
    private static let rideColumns = ["boarded_at", "route", "vehicle", "stop_id", "stop_or_validator"]

    // The file's bytes. UTF-8 (with or without a byte order mark) or UTF-16 with its mark.
    static func read(_ data: Data, fileName: String, stops: ImportStops) -> Result<ImportedFile, ImportProblem> {
        guard !data.isEmpty else { return .failure(.empty) }
        guard data.count <= largestFile else { return .failure(.tooBig) }
        let bytes = [UInt8](data.prefix(2))
        let utf16 = bytes == [0xFF, 0xFE] || bytes == [0xFE, 0xFF]
        guard let text = String(data: data, encoding: utf16 ? .utf16 : .utf8) else { return .failure(.notText) }
        return read(text: text, fileName: fileName, stops: stops)
    }

    static func read(text: String, fileName: String, stops: ImportStops) -> Result<ImportedFile, ImportProblem> {
        let table = CSVText.parse(text)
        var rows = table.rows.filter { !isBlank($0) }
        guard !rows.isEmpty else { return .failure(.empty) }
        let header = rows.removeFirst().map(headerName)
        var column = [String: Int]()
        for (index, name) in header.enumerated() where column[name] == nil { column[name] = index }
        let missing = neededColumns.filter { column[$0] == nil }
        guard missing.isEmpty else { return .failure(.notRideList(missing: missing)) }
        guard !rows.isEmpty else { return .failure(.noRows) }
        let needed = (rideColumns.compactMap { column[$0] }.max() ?? 0) + 1

        var summary = ImportSummary()
        summary.incomplete = isIncomplete(fileName)
        var rides = [Ride]()
        var seen = Set<String>()

        for (index, cells) in rows.enumerated() {
            summary.rows += 1
            if table.openQuote && index == rows.count - 1 {
                summary.skipped[.cutOff, default: 0] += 1
                continue
            }
            guard cells.count >= needed else {
                summary.skipped[.short, default: 0] += 1
                continue
            }
            func cell(_ name: String) -> String {
                guard let at = column[name], at < cells.count else { return "" }
                return clean(cells[at])
            }
            let stamp = cell("boarded_at")
            guard let when = time(stamp) else {
                summary.skipped[.time, default: 0] += 1
                continue
            }
            let route = cell("route")
            let vehicle = cell("vehicle")
            // stop_id is another name for stop_or_validator; when both are there, stop_id wins if it is filled in.
            let stopId = cell("stop_id").isEmpty ? cell("stop_or_validator") : cell("stop_id")
            let scan = cell("scan_id")
            let key = scan.isEmpty ? "row:" + [stamp, route, vehicle, stopId].joined(separator: "|") : scan
            let point = coordinate(cell("latitude"), cell("longitude"))

            let ride: Ride
            if route.isEmpty && stopId.isEmpty && !vehicle.isEmpty && !isVehicleNumber(vehicle) {
                // A tap on a station platform: `vehicle` holds the validator's name. The line is not in the file.
                let station = stops.station(forValidator: vehicle)
                let boarding = station ?? StopRef(name: vehicle, id: nil, latitude: nil, longitude: nil, inferred: false)
                ride = Ride(boardedAt: when, route: "", routeLabel: "", colorKey: "", vehicle: "", trip: nil,
                            direction: "", destination: "", boardingStop: boarding, leavingStop: nil, place: point,
                            scheduledAt: nil, predictedAt: nil, origin: .imported, scanId: key, trainTap: true)
            } else if route.isEmpty && stopId.isEmpty && vehicle.isEmpty {
                summary.skipped[.empty, default: 0] += 1
                continue
            } else {
                let code = MyRideNames.routes[route] ?? route
                let stop = stopId.isEmpty ? nil : stops.stop(id: stopId)
                ride = Ride(boardedAt: when, route: code, routeLabel: code, colorKey: code, vehicle: vehicle, trip: nil,
                            direction: "", destination: "", boardingStop: stop, leavingStop: nil, place: point,
                            scheduledAt: nil, predictedAt: nil, origin: .imported, scanId: key)
            }

            guard seen.insert(key).inserted else {
                summary.repeated += 1
                continue
            }
            if ride.isTrainTap {
                summary.trainTaps += 1
                if let stop = ride.boardingStop, stop.id != nil { summary.stationsMatched += 1 }
            } else {
                summary.buses += 1
                if ride.boardingStop != nil { summary.stopsNamed += 1 }
                else if stopId.isEmpty { summary.noStop += 1 }
                else { summary.stopsNotInList += 1 }
            }
            rides.append(ride)
        }

        guard !rides.isEmpty else { return .failure(.nothingReadable(rows: summary.rows)) }
        rides.sort { $0.boardedAt < $1.boardedAt }
        summary.rides = rides.count
        summary.first = rides.first?.boardedAt
        summary.last = rides.last?.boardedAt
        return .success(ImportedFile(rides: rides, summary: summary))
    }

    // MARK: Small pieces

    // A vehicle number is digits. Anything else in the vehicle cell of a row with no route and no stop is a validator's name.
    static func isVehicleNumber(_ text: String) -> Bool {
        !text.isEmpty && text.allSatisfy { $0.isASCII && $0.isNumber }
    }

    // "rides-2026-12-30-INCOMPLETE.csv": some months could not be read when the file was made. The word is
    // looked for anywhere in the name, so a copy the phone renamed ("...-INCOMPLETE 2.csv") still warns.
    static func isIncomplete(_ fileName: String) -> Bool {
        fileName.lowercased().contains("-incomplete")
    }

    private static func isBlank(_ row: [String]) -> Bool {
        row.allSatisfy { $0.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty }
    }

    private static func headerName(_ raw: String) -> String {
        raw.replacingOccurrences(of: "\u{FEFF}", with: "").trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
    }

    // A cell that began with = + - @ was written with a leading apostrophe so a spreadsheet would not run it as a formula.
    // The apostrophe goes; one that is followed by anything else belongs to the text.
    static func clean(_ raw: String) -> String {
        var text = raw.trimmingCharacters(in: .whitespacesAndNewlines)
        if text.hasPrefix("'"), let second = text.dropFirst().first, "=+-@".contains(second) { text.removeFirst() }
        return text
    }

    private static let plain: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime]
        return formatter
    }()

    private static let fractional: ISO8601DateFormatter = {
        let formatter = ISO8601DateFormatter()
        formatter.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return formatter
    }()

    // "2026-12-30T08:15:00-07:00": a date and time with an offset. Anything else is not a time the app can trust.
    static func time(_ text: String) -> Date? {
        guard let date = plain.date(from: text) ?? fractional.date(from: text) else { return nil }
        let year = Denver.calendar.component(.year, from: date)
        return (2000...2100).contains(year) ? date : nil
    }

    // Both numbers, on Earth, and not the 0, 0 a phone reports when it has no position.
    static func coordinate(_ latitude: String, _ longitude: String) -> GeoPoint? {
        guard let lat = Double(latitude), let lon = Double(longitude),
              lat.isFinite, lon.isFinite, abs(lat) <= 90, abs(lon) <= 180, !(lat == 0 && lon == 0) else { return nil }
        return GeoPoint(latitude: lat, longitude: lon)
    }
}

// MARK: What the rider is shown before anything is added

struct ImportOffer {
    let fileName: String
    let file: ImportedFile
    let fresh: [Ride]       // rides in the file that are not on this iPhone yet
    let already: Int        // rides in the file that are

    init(fileName: String, file: ImportedFile, book: RideBook) {
        self.fileName = fileName
        self.file = file
        let split = book.split(imported: file.rides)
        fresh = split.fresh
        already = split.already
    }
}

enum ImportWords {
    // "December 30, 2026", on the Denver calendar like every day in the app.
    static func date(_ date: Date) -> String {
        let parts = Denver.calendar.dateComponents([.year, .month, .day], from: date)
        let months = ["January", "February", "March", "April", "May", "June", "July", "August", "September",
                      "October", "November", "December"]
        guard let year = parts.year, let month = parts.month, let day = parts.day, months.indices.contains(month - 1) else { return "" }
        return "\(months[month - 1]) \(day), \(year)"
    }

    static func rides(_ count: Int) -> String { "\(count) \(count == 1 ? "ride" : "rides")" }
    static func rows(_ count: Int) -> String { "\(count) \(count == 1 ? "row" : "rows")" }

    // One line for each reason rows were skipped: "2 rows: the time could not be read."
    static func skipped(_ summary: ImportSummary) -> [String] {
        SkipReason.allCases.compactMap { reason in
            guard let count = summary.skipped[reason], count > 0 else { return nil }
            return "\(rows(count)): \(reason.words)."
        }
    }

    // What sits under the rows of numbers on the preview: why rows were skipped and any repeats.
    static func notes(_ summary: ImportSummary) -> [String] {
        var lines = skipped(summary)
        if summary.repeated > 0 {
            lines.append(summary.repeated == 1
                         ? "1 row repeats another row in the file and is counted once."
                         : "\(summary.repeated) rows repeat other rows in the file and are counted once.")
        }
        return lines
    }

    static let warningIncomplete = "The name of this file says INCOMPLETE, so some rides may be missing from it. You can add what is here now and add a newer file later: rides already on this iPhone are not added twice."

    static let nothingNew = "Every ride in this file is already on this iPhone, so there is nothing to add."

    // Under the Add and Cancel buttons. `keepIsOff` adds the one setting that adding turns on.
    static func addFooter(keepIsOff: Bool) -> String {
        var text = "The file is read on this iPhone and sent nowhere. Added rides are kept on this iPhone only. They show in the calendar, the day view and the statistics. They are not used for usual trips, alerts or predictions. The file has no direction or destination, so those stay empty. A train tap shows as Train, because the file does not say which line."
        if keepIsOff { text += " Adding turns on \u{201C}Keep my rides on this iPhone\u{201D}." }
        return text
    }

    static func settingsFooter(imported: Int) -> String {
        let have = imported == 0 ? "No imported rides are on this iPhone." : "\(imported) imported \(imported == 1 ? "ride is" : "rides are") on this iPhone."
        return "Choose a file of your rides. The info button shows the format. The file is read on this iPhone and sent nowhere. \(have)"
    }

    // The rest of the words on the import screens, kept here so the tests can read every one.
    static let sectionTitle = "Import ride history"
    static let removeTitle = "Remove imported rides"
    static let infoButtonLabel = "File format"
    static let idle = "No file is open. In Trip suggestions and alerts, tap \u{201C}Import ride history\u{201D} and choose the file."
    static let reading = "Reading the file on this iPhone"
    static let readingFooter = "Nothing is sent anywhere."
    static let problemFooter = "The file is read on this iPhone and sent nowhere."
    static let formatLink = "See the file format"
    static let doneFooter = "You can take imported rides off again in Trip suggestions and alerts with \u{201C}Remove imported rides\u{201D}. Rides you recorded in this app stay."
    static let removeMessage = "Only imported rides are removed. Rides you recorded in this app stay. This cannot be undone."

    static func removed(_ count: Int) -> String {
        count == 0 ? "There were no imported rides" : "Removed \(count) imported \(count == 1 ? "ride" : "rides")"
    }
}

// MARK: Words for a ride that may lack some of its details

extension Ride {
    // What the badge says: the route, "Train" for a station tap, "?" when nothing is known.
    var badgeLabel: String {
        if !routeLabel.isEmpty { return routeLabel }
        return isTrainTap ? "Train" : "?"
    }

    // The line under the time: where the ride began. Never an empty label.
    var stopWords: String {
        guard let stop = boardingStop else {
            return origin == .imported ? "Boarding stop not known" : "Boarding stop not worked out"
        }
        var text = "Boarded at " + stop.name
        if stop.inferred { text += " (worked out from the bus's position)" }
        if let leaving = leavingStop { text += " · left at " + leaving.name + (leaving.inferred ? " (worked out)" : "") }
        return text
    }

    // The small line: the vehicle, the direction when there is one, and where the ride came from.
    var detailWords: String {
        var parts = [String]()
        if isTrainTap {
            parts.append("Train, line not known")
        } else if vehicle.isEmpty {
            parts.append("Vehicle not known")
        } else {
            parts.append("Vehicle \(vehicleNumber)")
        }
        if !direction.isEmpty { parts.append(direction) }
        if origin == .imported { parts.append("imported") }
        return parts.joined(separator: " · ")
    }

    // The note on a ride's edit screen.
    var originWords: String {
        switch origin {
        case .imported:
            if isTrainTap { return "Train tap · imported · the file does not say which line" }
            return (vehicle.isEmpty ? "Vehicle not known" : "Vehicle \(vehicleNumber)") + " · imported"
        case .suggestionConfirmed:
            return "Vehicle \(vehicleNumber) · marked after the app asked"
        case .tapped:
            return "Vehicle \(vehicleNumber) · marked by you"
        }
    }
}

// MARK: What the file format sheet says

// The sheet behind the info button on the Trip suggestions and alerts page (FileFormatSheet). It asks for the two columns every file needs and
// shows a file that imports as it stands (the tests import it). The columns the app also reads when they are there are
// not listed on purpose.
enum FileFormatWords {
    static let title = "File format"
    static let overview = "A CSV file with one ride per row. The first row holds the column names. The order doesn\u{2019}t matter. Other columns are fine."
    static let neededHeader = "Needed"
    struct Column: Identifiable {
        let name: String
        let words: String
        var id: String { name }
    }

    static let columns = [
        Column(name: "boarded_at", words: "The date and time, with the UTC offset, such as 2026-12-30T08:15:00-07:00."),
        Column(name: "route", words: "The route, as RTD shows it, such as 15, 15L or FF1.")
    ]
    static let exampleHeader = "Example"
    static let example = [
        "boarded_at,route",
        "2026-12-28T08:15:00-07:00,15",
        "2026-12-28T17:40:00-07:00,15L",
        "2026-12-29T08:12:00-07:00,FF1"
    ].joined(separator: "\n")
    static let copy = "Copy"
    static let copied = "Copied"
    static let done = "Done"

    // Every line of the sheet, for the tests.
    static var everything: [String] {
        [title, overview, neededHeader] + columns.flatMap { [$0.name, $0.words] } + [exampleHeader, example, copy, copied, done]
    }
}
